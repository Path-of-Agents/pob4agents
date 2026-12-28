// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  acquireProcessGameDir,
  computeElasticLaneCount,
  DEFAULT_MIN_FREE_MEM_BYTES,
  DEFAULT_MIN_PARALLEL_CANDIDATES,
  type ElasticBuildSnapshot,
  ElasticReadonlyPool,
  getProcessGameDirGuardState,
  HARD_MAX_TOTAL_LANES,
  type ReadonlyReplicaClient,
} from "../src/index.js";

const GIB = 1024 * 1024 * 1024;

interface FakeReplicaStats {
  readonly replicaId: string;
  importCodes: string[];
  locales: string[];
  rpcCalls: Array<{ readonly method: string; readonly params: Readonly<Record<string, unknown>> }>;
  closed: boolean;
}

function makeFakeReplica(
  replicaId: string,
  options: {
    readonly failStart?: boolean | undefined;
    readonly failOnCall?: number | undefined;
    readonly delayMs?: number | undefined;
    readonly handler?: (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ) => Record<string, unknown>;
  } = {},
): { readonly client: ReadonlyReplicaClient; readonly tracker: FakeReplicaStats } {
  const tracker: FakeReplicaStats = {
    replicaId,
    importCodes: [],
    locales: [],
    rpcCalls: [],
    closed: false,
  };
  let alive = false;
  let locale: string | undefined = "en";
  let callCount = 0;

  const client: ReadonlyReplicaClient = {
    replicaId,
    isAlive: () => alive && !tracker.closed,
    async start() {
      if (options.failStart) {
        throw new Error(`simulated spawn failure on ${replicaId}`);
      }
      alive = true;
    },
    async call(method, params, timeoutMs) {
      return client.callRaw(method, params, timeoutMs);
    },
    async callRaw(method, params = {}) {
      if (options.delayMs !== undefined && options.delayMs > 0) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
      if (method === "import_code") {
        const code = typeof params.code === "string" ? params.code : "";
        tracker.importCodes.push(code);
        return { ok: true };
      }
      callCount += 1;
      tracker.rpcCalls.push({ method, params });
      if (options.failOnCall !== undefined && callCount === options.failOnCall) {
        alive = false;
        throw new Error(`simulated replica crash on ${replicaId} call #${callCount}`);
      }
      if (options.handler !== undefined) {
        return options.handler(method, params);
      }
      return { ok: true };
    },
    async setLocale(lang) {
      locale = lang;
      tracker.locales.push(lang);
      return { ok: true, lang };
    },
    getCaps: () => ({ evalNodePaths: true, evalUnallocatedNotables: true }),
    getLocale: () => locale,
    async close() {
      alive = false;
      tracker.closed = true;
    },
  };
  return { client, tracker };
}

function makeEvalNodePathsHandler(
  buildTag: () => string,
): (method: string, params: Readonly<Record<string, unknown>>) => Record<string, unknown> {
  return (method, params) => {
    if (method === "eval_node_paths") {
      const cands = Array.isArray(params.candidates) ? params.candidates : [];
      const results = cands.map((raw) => {
        const key =
          typeof raw === "object" && raw !== null && "key" in raw && typeof raw.key === "string"
            ? raw.key
            : "unknown";
        const idx = Number.parseInt(key.replace(/\D+/g, ""), 10) || 0;
        return {
          key,
          mode: "add",
          nodeCount: 1,
          outputStats: { CombinedDPS: 1000 + idx * 10, buildTag: buildTag() === "B" ? 2 : 1 },
          deltas: { CombinedDPS: idx * 10 },
        };
      });
      return {
        useFullDPS: false,
        baseStats: { CombinedDPS: 1000 },
        results,
        evaluatedCount: results.length,
        elapsedMs: 5,
      };
    }
    if (method === "eval_unallocated_notables") {
      const ids = Array.isArray(params.nodeIds)
        ? params.nodeIds.filter((n): n is number => typeof n === "number")
        : [];
      const nodes = ids.map((id) => ({
        id,
        name: `Node_${id}`,
        kind: "notable",
        anointable: true,
        dps: 1000 + id,
        dpsDelta: id,
        dpsPct: id / 10,
        ehp: 5000,
        ehpDelta: 0,
        ehpPct: 0,
      }));
      return {
        useFullDPS: false,
        dpsKey: "CombinedDPS",
        baseDps: 1000,
        baseEhp: 5000,
        nodes,
        evaluatedCount: nodes.length,
        skippedLockedCount: 1,
        errorCount: 0,
        elapsedMs: 4,
      };
    }
    if (method === "eval_compare_slots") {
      const entries = Array.isArray(params.entries) ? params.entries : [];
      return {
        game: "poe2",
        normalizedConfig: params.normalizeConfig === true,
        activeWeaponSet: 1,
        primaryDpsKey: "CombinedDPS",
        baseDps: 1000,
        baseEhp: 5000,
        results: entries.map((e) => {
          const slot =
            typeof e === "object" && e !== null && "slot" in e && typeof e.slot === "string"
              ? e.slot
              : "";
          return { slot, valid: true, deltaDpsPct: slot.length };
        }),
        elapsedMs: 3,
      };
    }
    if (method === "rank_supports") {
      const cands = Array.isArray(params.candidates) ? params.candidates : [];
      const makeRows = (mult: number) =>
        cands.map((c) => {
          const name =
            typeof c === "object" && c !== null && "name" in c && typeof c.name === "string"
              ? c.name
              : "";
          return {
            name,
            effective: true,
            dps: 1000 + name.length * mult,
            dpsPct: name.length * mult,
          };
        });
      const out: Record<string, unknown> = {
        game: "poe2",
        verified: true,
        drift: [],
        evaluatedCount: cands.length,
        results: makeRows(1),
        elapsedMs: 6,
      };
      if (Array.isArray(params.shadowConfigs) && params.shadowConfigs.length > 0) {
        const shadows: Record<string, unknown> = {};
        for (const sh of params.shadowConfigs) {
          if (
            typeof sh === "object" &&
            sh !== null &&
            "name" in sh &&
            typeof sh.name === "string"
          ) {
            shadows[sh.name] = {
              baseline: {
                dpsKey: "CombinedDPS",
                dps: 900,
                ehp: 5000,
                spiritUnreserved: 10,
                manaCost: 20,
              },
              results: makeRows(sh.name === "SHADOW_BOSS" ? 0.5 : 0.8),
            };
          }
        }
        out.shadowResults = shadows;
      }
      return out;
    }
    return { ok: true };
  };
}

describe("ElasticReadonlyPool policy gates and lifecycle", () => {
  it("enforces candidate >= 24, freemem >= 2.5 GiB, and hard cap <= 3 total lanes", () => {
    assert.equal(DEFAULT_MIN_PARALLEL_CANDIDATES, 24);
    assert.equal(DEFAULT_MIN_FREE_MEM_BYTES, Math.trunc(2.5 * GIB));
    assert.equal(HARD_MAX_TOTAL_LANES, 3);

    assert.equal(computeElasticLaneCount(23, 8 * GIB, { availableParallelism: 16 }), 1);
    assert.equal(
      computeElasticLaneCount(24, Math.trunc(2.49 * GIB), { availableParallelism: 16 }),
      1,
    );
    assert.equal(computeElasticLaneCount(24, 3 * GIB, { availableParallelism: 16 }), 2);
    assert.equal(computeElasticLaneCount(48, 3 * GIB, { availableParallelism: 16 }), 3);
    assert.equal(
      computeElasticLaneCount(900, 64 * GIB, { availableParallelism: 32, maxTotalLanes: 8 }),
      3,
    );
    assert.equal(computeElasticLaneCount(900, 64 * GIB, { disabled: true }), 1);
  });

  it("spawns ZERO replicas when candidates < 24 or free memory < 2.5 GiB", async () => {
    const spawned: FakeReplicaStats[] = [];
    const handler = makeEvalNodePathsHandler(() => "A");
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
      locale: "en",
    });

    const poolSmall = new ElasticReadonlyPool({
      replicaFactory: (id) => {
        const fake = makeFakeReplica(id, { handler });
        spawned.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 80,
    });
    try {
      const smallCands = Array.from({ length: 23 }, (_, i) => ({
        key: `c_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      const resSmall = await poolSmall.executeBatchCall(primary, snap, "eval_node_paths", {
        candidates: smallCands,
      });
      assert.equal(Array.isArray(resSmall.results) ? resSmall.results.length : 0, 23);
      assert.equal(spawned.length, 0);
      assert.equal(poolSmall.getStats().spawnedTotal, 0);
    } finally {
      await poolSmall.closeAll();
    }

    const poolLowMem = new ElasticReadonlyPool({
      replicaFactory: (id) => {
        const fake = makeFakeReplica(id, { handler });
        spawned.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => Math.trunc(2.4 * GIB),
      getAvailableParallelism: () => 16,
      idleTtlMs: 80,
    });
    try {
      const bigCands = Array.from({ length: 60 }, (_, i) => ({
        key: `c_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      await poolLowMem.executeBatchCall(primary, snap, "eval_node_paths", {
        candidates: bigCands,
      });
      assert.equal(spawned.length, 0);
      assert.equal(poolLowMem.getStats().spawnedTotal, 0);
    } finally {
      await poolLowMem.closeAll();
    }
  });

  it("shards across 3 lanes, preserves exact order, reuses warm replicas, and retires after idle TTL", async () => {
    const trackers: FakeReplicaStats[] = [];
    const handler = makeEvalNodePathsHandler(() => "A");
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
      locale: "en",
    });

    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => {
        const fake = makeFakeReplica(id, { handler });
        trackers.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 60,
    });
    try {
      const cands = Array.from({ length: 60 }, (_, i) => ({
        key: `c_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      const res1 = await pool.executeBatchCall(primary, snap, "eval_node_paths", {
        candidates: cands,
      });
      const rows1 = Array.isArray(res1.results) ? res1.results : [];
      assert.equal(rows1.length, 60);
      for (let i = 0; i < 60; i += 1) {
        const row = rows1[i];
        assert.equal(
          typeof row === "object" && row !== null && "key" in row ? row.key : "",
          `c_${i}`,
        );
      }
      assert.equal(trackers.length, 2, "60 candidates must cap at 2 replicas (3 total lanes)");
      assert.equal(trackers[0]?.importCodes.length, 1);
      assert.equal(trackers[1]?.importCodes.length, 1);

      // Immediate second call with identical build revision reuses warm replicas with zero import_code!
      await pool.executeBatchCall(primary, snap, "eval_node_paths", { candidates: cands });
      assert.equal(trackers.length, 2);
      assert.equal(trackers[0]?.importCodes.length, 1);
      assert.equal(trackers[1]?.importCodes.length, 1);

      // Wait for idle TTL expiry (60ms -> wait 140ms) and confirm close() ran on both replicas.
      await new Promise((r) => setTimeout(r, 140));
      assert.equal(pool.getStats().liveReplicas, 0);
      assert.equal(pool.getStats().retiredByIdleTotal, 2);
      assert.equal(trackers[0]?.closed, true);
      assert.equal(trackers[1]?.closed, true);
    } finally {
      await pool.closeAll();
    }
  });

  it("recycles replicas cleanly when build revision or code mutates (zero cross-build contamination)", async () => {
    const trackers: FakeReplicaStats[] = [];
    let currentTag: "A" | "B" = "A";
    let currentRev = 1;
    const handler = makeEvalNodePathsHandler(() => currentTag);
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: currentRev,
      code: currentTag === "A" ? "CODE_A" : "CODE_B",
      locale: "en",
    });

    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => {
        const fake = makeFakeReplica(id, { handler });
        trackers.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 5_000,
    });
    try {
      const cands = Array.from({ length: 48 }, (_, i) => ({
        key: `c_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      await pool.executeBatchCall(primary, snap, "eval_node_paths", { candidates: cands });
      assert.equal(trackers.length, 2);
      assert.equal(trackers[0]?.closed, false);

      // Mutate build revision + code -> old replicas must be closed (lua_close) and replaced!
      currentTag = "B";
      currentRev = 2;
      await pool.executeBatchCall(primary, snap, "eval_node_paths", { candidates: cands });
      assert.equal(trackers.length, 4);
      assert.equal(trackers[0]?.closed, true);
      assert.equal(trackers[1]?.closed, true);
      assert.deepEqual(trackers[2]?.importCodes, ["CODE_B"]);
      assert.deepEqual(trackers[3]?.importCodes, ["CODE_B"]);
      assert.equal(pool.getStats().recycledForRevisionTotal, 2);
    } finally {
      await pool.closeAll();
    }
  });

  it("degrades gracefully to primary serial execution on replica crash/spawn failure", async () => {
    const trackers: FakeReplicaStats[] = [];
    const handler = makeEvalNodePathsHandler(() => "A");
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
      locale: "en",
    });

    let seq = 0;
    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => {
        seq += 1;
        const fake = makeFakeReplica(id, {
          handler,
          failStart: seq === 1,
          failOnCall: seq === 2 ? 1 : undefined,
        });
        trackers.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 5_000,
    });
    try {
      const nodeIds = Array.from({ length: 50 }, (_, i) => i + 100);
      const res = await pool.executeBatchCall(primary, snap, "eval_unallocated_notables", {
        nodeIds,
      });
      const nodes = Array.isArray(res.nodes) ? res.nodes : [];
      assert.equal(nodes.length, 50);
      for (let i = 0; i < 50; i += 1) {
        const row = nodes[i];
        assert.equal(typeof row === "object" && row !== null && "id" in row ? row.id : -1, i + 100);
      }
      assert.equal(pool.getStats().fallbackShardTotal, 2);
      assert.equal(pool.getStats().liveReplicas, 0, "both failed replicas must be retired");
      assert.equal(trackers[0]?.closed, true);
      assert.equal(trackers[1]?.closed, true);
    } finally {
      await pool.closeAll();
    }
  });

  it("merges eval_compare_slots (24 entries) and rank_supports with inline shadowResults deterministically", async () => {
    const handler = makeEvalNodePathsHandler(() => "A");
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
    });

    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => makeFakeReplica(id, { handler }).client,
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 5_000,
    });
    try {
      const compareEntries = Array.from({ length: 24 }, (_, i) => ({
        slot: `Slot_${String(i).padStart(2, "0")}`,
        replacements: [],
      }));
      const cmpRes = await pool.executeBatchCall(primary, snap, "eval_compare_slots", {
        entries: compareEntries,
        normalizeConfig: true,
      });
      const cmpRows = Array.isArray(cmpRes.results) ? cmpRes.results : [];
      assert.equal(cmpRows.length, 24);
      assert.equal(
        typeof cmpRows[23] === "object" && cmpRows[23] !== null && "slot" in cmpRows[23]
          ? cmpRows[23].slot
          : "",
        "Slot_23",
      );

      const supCands = Array.from({ length: 48 }, (_, i) => ({ name: `Support_${i}` }));
      const supRes = await pool.executeBatchCall(primary, snap, "rank_supports", {
        groupIndex: 1,
        metric: "dps",
        candidates: supCands,
        shadowConfigs: [
          { name: "SHADOW_SUBZERO_RES", configOverrides: { enemyFireResist: -20 } },
          { name: "SHADOW_BOSS", configOverrides: { enemyIsBoss: "Pinnacle" } },
        ],
      });
      const supRows = Array.isArray(supRes.results) ? supRes.results : [];
      assert.equal(supRows.length, 48);
      assert.equal(supRes.verified, true);
      const shadows =
        typeof supRes.shadowResults === "object" && supRes.shadowResults !== null
          ? supRes.shadowResults
          : {};
      const bossShadow =
        "SHADOW_BOSS" in shadows &&
        typeof shadows.SHADOW_BOSS === "object" &&
        shadows.SHADOW_BOSS !== null
          ? shadows.SHADOW_BOSS
          : null;
      const bossRows =
        bossShadow !== null && "results" in bossShadow && Array.isArray(bossShadow.results)
          ? bossShadow.results
          : [];
      assert.equal(bossRows.length, 48);
      assert.equal(
        typeof bossRows[47] === "object" && bossRows[47] !== null && "name" in bossRows[47]
          ? bossRows[47].name
          : "",
        "Support_47",
      );
    } finally {
      await pool.closeAll();
    }
  });

  it("drops forbidden prototype-pollution shadow names (__proto__, constructor, prototype) during rank_supports merge", async () => {
    const handler = (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ): Record<string, unknown> => {
      if (method !== "rank_supports") return { ok: true };
      const cands = Array.isArray(params.candidates) ? params.candidates : [];
      const rows = cands.map((c) => ({
        name: typeof c === "object" && c !== null && "name" in c ? c.name : "",
        deltaDps: 10,
      }));
      const shadowResults: Record<string, unknown> = {};
      for (const bad of ["__proto__", "constructor", "prototype", "SHADOW_BOSS"]) {
        Object.defineProperty(shadowResults, bad, {
          value: { baseline: { dps: 1000 }, results: rows },
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return { verified: true, drift: [], results: rows, shadowResults, elapsedMs: 5 };
    };
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => handler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
    });
    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => makeFakeReplica(id, { handler }).client,
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 5_000,
    });
    try {
      const supCands = Array.from({ length: 24 }, (_, i) => ({ name: `Sup_${i}` }));
      const res = await pool.executeBatchCall(primary, snap, "rank_supports", {
        groupIndex: 1,
        candidates: supCands,
      });
      const shadows =
        typeof res.shadowResults === "object" && res.shadowResults !== null
          ? res.shadowResults
          : {};
      assert.equal(Object.hasOwn(shadows, "__proto__"), false);
      assert.equal(Object.hasOwn(shadows, "constructor"), false);
      assert.equal(Object.hasOwn(shadows, "prototype"), false);
      assert.equal(Object.hasOwn(shadows, "SHADOW_BOSS"), true);
      assert.equal(Object.getPrototypeOf(shadows), Object.prototype);
      assert.equal(Object.hasOwn(Object.prototype, "baseline"), false);
    } finally {
      await pool.closeAll();
    }
  });

  it("detects under-returning shard row counts and falls back cleanly to primary serial without undefined holes", async () => {
    const fullHandler = makeEvalNodePathsHandler(() => "A");
    const truncatedReplicaHandler = (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ): Record<string, unknown> => {
      const full = fullHandler(method, params);
      if (method === "eval_node_paths" && Array.isArray(full.results)) {
        // Deliberately truncate replica shard to only 2 rows to simulate corrupt/partial response!
        return { ...full, results: full.results.slice(0, 2) };
      }
      return full;
    };
    let primaryFullCalls = 0;
    const primary = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => {
        if (m === "eval_node_paths" && Array.isArray(p.candidates) && p.candidates.length === 30) {
          primaryFullCalls += 1;
        }
        return fullHandler(m, p);
      },
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
    });
    const pool = new ElasticReadonlyPool({
      replicaFactory: (id) => makeFakeReplica(id, { handler: truncatedReplicaHandler }).client,
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 5_000,
    });
    try {
      const cands = Array.from({ length: 30 }, (_, i) => ({
        key: `cand_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      const res = await pool.executeBatchCall(primary, snap, "eval_node_paths", {
        candidates: cands,
      });
      const rows = Array.isArray(res.results) ? res.results : [];
      assert.equal(rows.length, 30);
      assert.equal(res.evaluatedCount, 30);
      for (let i = 0; i < 30; i += 1) {
        const row = rows[i];
        assert.notEqual(row, undefined, `row ${i} must not be an undefined hole`);
        assert.equal(
          typeof row === "object" && row !== null && "key" in row ? row.key : "",
          `cand_${i}`,
        );
      }
      assert.equal(primaryFullCalls, 1, "must fall back to full serial call on primary");
      assert.ok(pool.getStats().fallbackShardTotal >= 1);
      assert.equal(pool.getStats().liveReplicas, 0, "corrupt replica must be retired");
    } finally {
      await pool.closeAll();
    }
  });

  it("refcounts acquireProcessGameDir idempotently and restores original CWD after final release", () => {
    const origCwd = process.cwd();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cwd-guard-"));
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cwd-guard2-"));
    try {
      const lease1 = acquireProcessGameDir(tmpDir);
      const lease2 = acquireProcessGameDir(tmpDir);
      assert.equal(getProcessGameDirGuardState().activeRefCount, 2);
      assert.throws(
        () => acquireProcessGameDir(tmpDir2),
        /Cannot concurrently mount two different/,
      );

      lease1.release();
      lease1.release(); // idempotent double-release
      assert.equal(getProcessGameDirGuardState().activeRefCount, 1);

      lease2.release();
      assert.equal(getProcessGameDirGuardState().activeRefCount, 0);
      assert.equal(path.resolve(process.cwd()).toLowerCase(), path.resolve(origCwd).toLowerCase());
    } finally {
      if (path.resolve(process.cwd()).toLowerCase() !== path.resolve(origCwd).toLowerCase()) {
        process.chdir(origCwd);
      }
      fs.rmdirSync(tmpDir);
      fs.rmdirSync(tmpDir2);
    }
  });
});
