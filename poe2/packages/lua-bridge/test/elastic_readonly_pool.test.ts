// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import type { WorkerThreadLike } from "../src/bridge/inprocess_worker_client.js";
import {
  acquireProcessGameDir,
  computeElasticLaneCount,
  DEFAULT_MIN_FREE_MEM_BYTES,
  DEFAULT_MIN_PARALLEL_CANDIDATES,
  type ElasticBuildSnapshot,
  ElasticReadonlyPool,
  getProcessGameDirGuardState,
  HARD_MAX_TOTAL_LANES,
  InProcessLuaWorkerClient,
  type ReadonlyReplicaClient,
} from "../src/index.js";
import { normalizeDirKey } from "../src/win/process_dir_guard.js";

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
    const origCwd = fs.realpathSync(process.cwd());
    const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cwd-guard-")));
    const tmpDir2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cwd-guard2-")));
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

  it("normalizes Windows drive roots, UNC paths, POSIX roots, and repeated trailing slashes in O(n) without regex backtracking", () => {
    const drive = "X";
    const expectedRoot = `${drive.toLowerCase()}:/`;
    assert.equal(normalizeDirKey(`${drive}:\\`, "win32"), expectedRoot);
    assert.equal(normalizeDirKey(`${drive}:///`, "win32"), expectedRoot);
    assert.equal(normalizeDirKey(`${drive}:\\PoB2\\\\\\`, "win32"), `${expectedRoot}pob2`);
    assert.equal(normalizeDirKey("\\\\Server\\Share\\", "win32"), "//server/share");
    assert.equal(normalizeDirKey("\\\\Server\\Share\\Sub///", "win32"), "//server/share/sub");
    assert.equal(normalizeDirKey("//SERVER/SHARE///", "win32"), "//server/share");
    assert.equal(normalizeDirKey("/", "linux"), "/");
    assert.equal(normalizeDirKey("///", "linux"), "/");
    assert.equal(normalizeDirKey("/var/data/////", "linux"), "/var/data");
    assert.equal(normalizeDirKey(`/opt/poe2${"/".repeat(50_000)}`, "linux"), "/opt/poe2");
  });

  it("serializes concurrent timeout close() and closeAll() behind one closingPromise without early CWD restore", async () => {
    const origCwd = fs.realpathSync(process.cwd());
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wt-close-race-")));
    const otherGameDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wt-other-dir-")),
    );
    const engineDir = path.join(tmpRoot, "engine");
    const gameDir = path.join(engineDir, "PoE2");
    const runtimeDir = path.join(tmpRoot, "runtime");
    const luaDir = path.join(tmpRoot, "lua");
    const dataBridgeDir = path.join(engineDir, "Data", "bridge");
    fs.mkdirSync(gameDir, { recursive: true });
    fs.mkdirSync(dataBridgeDir, { recursive: true });
    fs.mkdirSync(luaDir, { recursive: true });
    fs.writeFileSync(path.join(gameDir, "Launch.lua"), "-- mock\n", "utf8");
    fs.writeFileSync(path.join(dataBridgeDir, "bridge.lua"), "-- mock\n", "utf8");
    fs.writeFileSync(path.join(luaDir, "headless_runner.lua"), "-- mock\n", "utf8");

    let terminateCalls = 0;
    let shutdownPosts = 0;
    let autoResolveTerminate = false;
    const terminateGate: { release: (() => void) | null } = { release: null };
    const terminateEntered: { resolve: (() => void) | null } = { resolve: null };
    const terminateEnteredPromise = new Promise<void>((resolve) => {
      terminateEntered.resolve = resolve;
    });

    class DelayedExitMockWorker extends EventEmitter implements WorkerThreadLike {
      postMessage(value: unknown): void {
        if (!isRecord(value) || typeof value.kind !== "string") return;
        if (
          value.kind === "rpc" &&
          typeof value.reqId === "number" &&
          typeof value.line === "string"
        ) {
          const parsed: unknown = JSON.parse(value.line);
          const method = isRecord(parsed) && typeof parsed.method === "string" ? parsed.method : "";
          if (method === "version") {
            const reqId = value.reqId;
            queueMicrotask(() => {
              this.emit("message", {
                kind: "rpc_result",
                reqId,
                rawJson: JSON.stringify({
                  id: reqId,
                  ok: true,
                  result: { game: "poe2", caps: {} },
                }),
              });
            });
          }
          // Intentionally hang on 'eval_node_paths' to trigger RPC timeout -> void this.close()
          return;
        }
        if (value.kind === "shutdown") {
          shutdownPosts += 1;
        }
      }

      terminate(): Promise<number> {
        terminateCalls += 1;
        terminateEntered.resolve?.();
        if (autoResolveTerminate) {
          this.emit("exit", 0);
          return Promise.resolve(0);
        }
        return new Promise<number>((resolve) => {
          terminateGate.release = () => {
            this.emit("exit", 0);
            resolve(0);
          };
        });
      }
    }

    let mockWorker: DelayedExitMockWorker | null = null;
    const client = new InProcessLuaWorkerClient("race-replica", {
      engineDir,
      runtimeDir,
      luaDir,
      env: { ...process.env, POB2_ENGINE_CMD: "mock-luajit {runner_lua}" },
      shutdownWaitMs: 30,
      workerFactory: () => {
        const w = new DelayedExitMockWorker();
        mockWorker = w;
        queueMicrotask(() => {
          w.emit("message", {
            kind: "ready",
            bootEvents: [
              JSON.stringify({ event: "gate_result", data: { ok: true } }),
              JSON.stringify({ event: "hello", data: { ok: true } }),
            ],
            stderrTail: [],
          });
        });
        return w;
      },
    });

    const pool = new ElasticReadonlyPool({
      replicaFactory: () => client,
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 60_000,
    });

    try {
      await client.start();
      assert.equal(getProcessGameDirGuardState().activeRefCount, 1);
      assert.equal(
        normalizeDirKey(process.cwd()),
        normalizeDirKey(gameDir),
        "CWD must be mounted to gameDir while worker is alive",
      );

      // Trigger RPC timeout -> internally fires `void this.close()`
      await assert.rejects(client.callRaw("eval_node_paths", { candidates: [] }, 40), /timed out/i);

      // Immediately race a second concurrent close() (as ElasticReadonlyPool.closeAll() does)
      let close2Settled = false;
      const close2 = client.close().then(() => {
        close2Settled = true;
      });
      const poolClose = pool.closeAll();

      // Wait deterministically until performClose enters worker.terminate() (zero wall-clock race).
      await terminateEnteredPromise;
      assert.equal(close2Settled, false, "concurrent close() must NOT resolve before worker exits");
      assert.equal(
        getProcessGameDirGuardState().activeRefCount,
        1,
        "dirLease must NOT be released before worker exit/terminate completes",
      );
      assert.equal(
        normalizeDirKey(process.cwd()),
        normalizeDirKey(gameDir),
        "CWD must NOT be restored before worker exits",
      );
      assert.throws(
        () => acquireProcessGameDir(otherGameDir),
        /Cannot concurrently mount two different/,
        "different gameDir must still fail while worker close is in flight",
      );
      assert.equal(shutdownPosts, 1, "shutdown message must only be posted once");
      assert.equal(terminateCalls, 1, "terminate() must only be called once");
      assert.ok(mockWorker !== null && terminateGate.release !== null);

      // Complete worker exit -> both concurrent close() calls resolve and dirLease releases ONCE.
      terminateGate.release();
      await Promise.all([close2, poolClose]);

      assert.equal(close2Settled, true);
      assert.equal(getProcessGameDirGuardState().activeRefCount, 0);
      assert.equal(normalizeDirKey(process.cwd()), normalizeDirKey(origCwd));
      assert.equal(terminateCalls, 1);
    } finally {
      autoResolveTerminate = true;
      terminateGate.release?.();
      await pool.closeAll();
      await client.close();
      if (normalizeDirKey(process.cwd()) !== normalizeDirKey(origCwd)) {
        process.chdir(origCwd);
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmdirSync(otherGameDir);
    }
  });

  it("holds replicas through plan.merge() so a merge failure never retires a replica leased by another batch", async () => {
    const fullHandler = makeEvalNodePathsHandler(() => "A");
    const trackers: FakeReplicaStats[] = [];

    const primaryGate: { release: (() => void) | null } = { release: null };
    let batchAReplicaDone: (() => void) | null = null;
    const batchAReplicaDonePromise = new Promise<void>((r) => {
      batchAReplicaDone = r;
    });

    const pool = new ElasticReadonlyPool({
      maxTotalLanes: 3,
      replicaFactory: (id) => {
        const isFirstReplica = trackers.length === 0;
        const fake = makeFakeReplica(id, {
          handler: (method, params) => {
            const full = fullHandler(method, params);
            if (isFirstReplica && method === "eval_node_paths" && Array.isArray(full.results)) {
              batchAReplicaDone?.();
              // Under-return on Batch A's replica so Batch A's plan.merge() throws!
              return { ...full, results: full.results.slice(0, 1) };
            }
            return full;
          },
        });
        trackers.push(fake.tracker);
        return fake.client;
      },
      getFreeMemoryBytes: () => 8 * GIB,
      getAvailableParallelism: () => 16,
      idleTtlMs: 60_000,
    });

    const primaryA = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => {
        const cands = Array.isArray(p.candidates) ? p.candidates : [];
        if (m === "eval_node_paths" && cands.length < 24) {
          // Hold Batch A's primary shard open until Batch B has started and leased its own replica!
          await new Promise<void>((resolve) => {
            primaryGate.release = resolve;
          });
        }
        return fullHandler(m, p);
      },
    };
    const primaryB = {
      callRaw: async (m: string, p: Readonly<Record<string, unknown>> = {}) => fullHandler(m, p),
    };
    const snap = async (): Promise<ElasticBuildSnapshot> => ({
      slotName: "main",
      buildRevision: 1,
      code: "CODE_A",
    });

    try {
      const candsA = Array.from({ length: 24 }, (_, i) => ({
        key: `a_${i}`,
        mode: "add",
        nodeIds: [i + 1],
      }));
      const candsB = Array.from({ length: 24 }, (_, i) => ({
        key: `b_${i}`,
        mode: "add",
        nodeIds: [i + 100],
      }));

      // Start Batch A (2 lanes: primaryA + replica-1). Wait until replica-1 finishes its shard.
      const batchAPromise = pool.executeBatchCall(primaryA, snap, "eval_node_paths", {
        candidates: candsA,
      });
      await batchAReplicaDonePromise;

      // Batch A's replica-1 finished its RPC, but Batch A is still awaiting primaryA + plan.merge().
      // Start Batch B concurrently: it MUST lease replica-2 (NOT replica-1!).
      const batchBPromise = pool.executeBatchCall(primaryB, snap, "eval_node_paths", {
        candidates: candsB,
      });
      const resB = await batchBPromise;
      assert.equal(
        trackers.length,
        2,
        "Batch B must lease a separate replica while Batch A owns replica-1",
      );
      assert.equal(Array.isArray(resB.results) ? resB.results.length : 0, 24);

      // Now unblock Batch A's primary -> plan.merge() throws -> Batch A retires ONLY replica-1.
      assert.ok(primaryGate.release !== null);
      primaryGate.release();
      const resA = await batchAPromise;
      assert.equal(Array.isArray(resA.results) ? resA.results.length : 0, 24);

      assert.equal(trackers[0]?.closed, true, "Batch A's corrupt replica-1 must be retired");
      assert.equal(
        trackers[1]?.closed,
        false,
        "Batch B's healthy replica-2 must NOT be retired by Batch A's merge catch",
      );
      assert.equal(pool.getStats().liveReplicas, 1);
    } finally {
      await pool.closeAll();
    }
  });
});
