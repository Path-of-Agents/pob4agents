// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AnalyzerWorker, BridgeLoadClient } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";
import {
  BuildCacheStore,
  McpEnginePool,
  type McpEngineWorker,
  McpGuardError,
} from "../src/index.js";

const BUILD_A_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Witch" ascendClassName="Infernalist" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20" /></Tree>',
  '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
  "</PathOfBuilding2>",
].join("\n");

const BUILD_B_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="95" className="Monk" ascendClassName="Invoker" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20,30" /></Tree>',
  '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
  "</PathOfBuilding2>",
].join("\n");

function makeTestWorker(
  workerId: string,
  hooks: {
    readonly onImport?: () => void;
    readonly onClose?: () => void;
    readonly customCall?: (method: string) => Promise<Record<string, unknown>> | undefined;
  } = {},
): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;

  const call: EngineCaller = async (method) => {
    reqCount += 1;
    if (hooks.customCall !== undefined) {
      const override = hooks.customCall(method);
      if (override !== undefined) {
        return override;
      }
    }
    if (method === "import_code") {
      hooks.onImport?.();
      alive = true;
      return { ok: true };
    }
    if (method === "get_build_info") {
      return { level: 92, className: "Witch", ascendClassName: "Infernalist", treeVersion: "0_5" };
    }
    if (method === "save_xml") {
      return { xml: BUILD_A_XML };
    }
    if (method === "get_tree_state") {
      return { allocatedNodes: [10, 20, 30] };
    }
    if (method === "red_text_probe") {
      return {
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [],
        foxIdolUnsimulated: [],
      };
    }
    if (method === "get_notes") {
      return { notes: "test notes" };
    }
    return { ok: true };
  };

  const analyzerWorker: AnalyzerWorker = {
    slotName: workerId,
    get lastGoodCode() {
      return lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      hasLoadedBuild = v;
    },
    pobVersion: "0.5.5-test",
    engineDir: "/fake/engine",
    isAlive: () => alive,
    getGeneration: () => 1,
    getRequestCount: () => reqCount,
    getCaps: () => ({ cowSnapshot: true }),
    call,
    async callBatch(calls) {
      const out: Record<string, unknown>[] = [];
      for (const c of calls) {
        out.push(await call(c.method, c.params ?? {}));
      }
      return out;
    },
  };

  const loadClient: BridgeLoadClient = {
    call,
    getCaps: () => ({ cowSnapshot: true }),
    recordLoadedBuild(code) {
      lastGoodCode = code;
      hasLoadedBuild = true;
    },
  };

  return {
    workerId,
    analyzerWorker,
    loadClient,
    isAlive: () => alive,
    async close() {
      alive = false;
      hooks.onClose?.();
    },
  };
}

describe("McpEnginePool scheduling, bounded queue, timeout, and build reload skipping", () => {
  it("skips redundant reload for consecutive calls on same build, reloads on switch or unverified what_if", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-reload-"));
    let importCount = 0;
    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 4,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) =>
        makeTestWorker(id, {
          onImport: () => {
            importCount += 1;
          },
        }),
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: { level: 92 },
        sourceKind: "xml",
        sourceLabel: "A",
      });
      const recB = cache.put({
        userId: "u2",
        code: xmlToShareCode(BUILD_B_XML),
        xml: BUILD_B_XML,
        buildInfo: { level: 95 },
        sourceKind: "xml",
        sourceLabel: "B",
      });

      // First call loads A; second call on same A skips import_code.
      await pool.withLoadedBuild(recA, async (w) => w.call("get_notes", {}));
      assert.equal(importCount, 1);
      await pool.withLoadedBuild(recA, async (w) => w.call("get_notes", {}));
      assert.equal(importCount, 1);

      // Switching to B triggers reload.
      await pool.withLoadedBuild(recB, async (w) => w.call("get_notes", {}));
      assert.equal(importCount, 2);

      // Unverified what_if invalidates loadedBuildKey so next call on B reloads clean baseline.
      await pool.withLoadedBuild(recB, async () => ({ verified: false }), {
        verifyCleanResult: (res) => res.verified,
      });
      assert.equal(importCount, 2);
      await pool.withLoadedBuild(recB, async (w) => w.call("get_notes", {}));
      assert.equal(importCount, 3);
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces poolSize=1 concurrency and rejects queue overflow with POE2-POOL-BUSY", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-busy-"));
    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 1,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) => makeTestWorker(id),
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const rec = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });

      let releaseFirst: (() => void) | undefined;
      let firstEntered: (() => void) | undefined;
      const firstReady = new Promise<void>((r) => {
        firstEntered = r;
      });
      const firstHold = new Promise<void>((r) => {
        releaseFirst = r;
      });

      let maxConcurrent = 0;
      let current = 0;
      const p1 = pool.withLoadedBuild(rec, async () => {
        current += 1;
        maxConcurrent = Math.max(maxConcurrent, current);
        firstEntered?.();
        await firstHold;
        current -= 1;
        return "first";
      });
      await firstReady;

      // Second request takes the 1 queue slot.
      const p2 = pool.withLoadedBuild(rec, async () => {
        current += 1;
        maxConcurrent = Math.max(maxConcurrent, current);
        current -= 1;
        return "second";
      });
      assert.equal(pool.stats().active, 1);
      assert.equal(pool.stats().queued, 1);

      // Third request overflows maxQueueDepth=1 -> immediate POE2-POOL-BUSY.
      await assert.rejects(
        () => pool.withLoadedBuild(rec, async () => "third"),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-POOL-BUSY",
      );

      releaseFirst?.();
      assert.deepEqual(await Promise.all([p1, p2]), ["first", "second"]);
      assert.equal(maxConcurrent, 1);
      assert.equal(pool.stats().active, 0);
      assert.equal(pool.stats().queued, 0);
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborts timed-out zombie leases, blocks rollback RPCs, and isolates the next tenant on a fresh worker", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-timeout-"));
    const createdWorkerIds: string[] = [];
    const closedWorkerIds: string[] = [];
    const callsByWorker = new Map<string, string[]>();
    let releaseHungRpc: (() => void) | undefined;
    let zombieRollbackBlocked = false;

    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 2,
      requestTimeoutMs: 120,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) => {
        createdWorkerIds.push(id);
        callsByWorker.set(id, []);
        return makeTestWorker(id, {
          onClose: () => {
            closedWorkerIds.push(id);
          },
          customCall: (method) => {
            callsByWorker.get(id)?.push(method);
            if (id === "mcp-worker-1" && method === "eval_honest_dehydration") {
              return new Promise<Record<string, unknown>>((resolve) => {
                releaseHungRpc = () => resolve({ dpsInflationRatio: 1.0 });
              });
            }
            return undefined;
          },
        });
      },
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "tenant-a",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });
      const recB = cache.put({
        userId: "tenant-b",
        code: xmlToShareCode(BUILD_B_XML),
        xml: BUILD_B_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "B",
      });

      const hungPromise = pool.withLoadedBuild(recA, async (worker) => {
        try {
          await worker.call("eval_honest_dehydration", {});
          return "should-not-finish";
        } catch {
          // Simulate CoW rollback microtask firing after lease timeout.
          try {
            await worker.call("cow_restore", { snapId: "snap-1", clearDerivedStats: [] });
          } catch (rollbackErr) {
            if (
              rollbackErr instanceof McpGuardError &&
              rollbackErr.code === "POE2-REQUEST-TIMEOUT"
            ) {
              zombieRollbackBlocked = true;
            }
          }
          return "aborted";
        }
      });

      // Queue tenant B right behind hung tenant A.
      const tenantBPromise = pool.withLoadedBuild(recB, async (worker) => {
        await worker.call("get_notes", {});
        return worker.slotName;
      });

      await assert.rejects(
        () => hungPromise,
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-REQUEST-TIMEOUT",
      );

      // Release hung RPC so zombie catch block runs; rollback RPC must be blocked before reaching worker-1.
      releaseHungRpc?.();
      const tenantBWorkerId = await tenantBPromise;
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(zombieRollbackBlocked, true);
      assert.deepEqual(closedWorkerIds, ["mcp-worker-1"]);
      assert.equal(tenantBWorkerId, "mcp-worker-2");
      assert.deepEqual(createdWorkerIds, ["mcp-worker-1", "mcp-worker-2"]);
      assert.ok(!(callsByWorker.get("mcp-worker-1") ?? []).includes("cow_restore"));
      assert.ok(!(callsByWorker.get("mcp-worker-2") ?? []).includes("cow_restore"));
      assert.equal(pool.stats().active, 0);
      assert.equal(pool.stats().queued, 0);
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recovers queue on workerFactory failure in releaseSlot and blocks post-close lease RPCs", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-resilience-"));
    try {
      const cache1 = new BuildCacheStore({
        dataDir: path.join(dir, "c1"),
        maxEntries: 4,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache1.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });

      // 1. releaseSlot catches createFreshSlot() error without swallowing original error or hanging next waiters.
      let spawnIdx = 0;
      const pool2 = new McpEnginePool({
        poolSize: 1,
        maxQueueDepth: 4,
        requestTimeoutMs: 100,
        engineDir: "/fake/engine",
        runtimeDir: dir,
        workerFactory: (id) => {
          spawnIdx += 1;
          if (spawnIdx === 2) {
            throw new Error("worker spawn boom");
          }
          return makeTestWorker(id, {
            customCall: (method) => {
              if (id === "mcp-worker-1" && method === "get_notes") {
                return new Promise<Record<string, unknown>>(() => {});
              }
              return undefined;
            },
          });
        },
      });
      try {
        const pHang = pool2.withLoadedBuild(recA, async (worker) => worker.call("get_notes", {}));
        const pFailSpawn = pool2.withLoadedBuild(recA, async (worker) => worker.slotName);
        const pRecover = pool2.withLoadedBuild(recA, async (worker) => worker.slotName);

        await assert.rejects(
          () => pHang,
          (err: unknown) => err instanceof McpGuardError && err.code === "POE2-REQUEST-TIMEOUT",
        );
        await assert.rejects(
          () => pFailSpawn,
          (err: unknown) => err instanceof Error && err.message === "worker spawn boom",
        );
        assert.equal(await pRecover, "mcp-worker-3");
        assert.equal(pool2.stats().active, 0);
        assert.equal(pool2.stats().queued, 0);
      } finally {
        await pool2.close();
      }

      // 2. Lease liveness blocks subsequent RPCs when pool.close() is called mid-flight.
      let releaseMidFlight: (() => void) | undefined;
      let signalEntered: (() => void) | undefined;
      const enteredMidFlight = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      let inUserCallback = false;
      let postCloseRpcBlocked = false;
      const postCloseCalls: string[] = [];
      const pool3 = new McpEnginePool({
        poolSize: 1,
        maxQueueDepth: 2,
        requestTimeoutMs: 5_000,
        engineDir: "/fake/engine",
        runtimeDir: dir,
        workerFactory: (id) =>
          makeTestWorker(id, {
            customCall: (method) => {
              if (inUserCallback) {
                postCloseCalls.push(method);
              }
              if (inUserCallback && method === "get_notes") {
                signalEntered?.();
                return new Promise<Record<string, unknown>>((resolve) => {
                  releaseMidFlight = () => resolve({ notes: "ok" });
                });
              }
              return undefined;
            },
          }),
      });
      const midFlightPromise = pool3.withLoadedBuild(recA, async (worker) => {
        inUserCallback = true;
        try {
          await worker.call("get_notes", {});
        } catch {
          // Expected after pool.close() invalidates the lease.
        }
        try {
          await worker.call("eval_honest_dehydration", {});
        } catch (err) {
          if (err instanceof McpGuardError && err.code === "POE2-ENGINE-UNAVAILABLE") {
            postCloseRpcBlocked = true;
          }
        }
        return "done";
      });
      await enteredMidFlight;
      await pool3.close();
      releaseMidFlight?.();
      await midFlightPromise.catch(() => {});
      assert.equal(postCloseRpcBlocked, true);
      assert.ok(!postCloseCalls.includes("eval_honest_dehydration"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs importBuild red-text probe before committing to BuildCacheStore so probe timeout never evicts cache", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-probe-"));
    const cacheProbe = new BuildCacheStore({
      dataDir: dir,
      maxEntries: 1,
      maxTotalBytes: 1024 * 1024,
      ttlMs: 60_000,
    });
    const existing = cacheProbe.put({
      userId: "u1",
      code: xmlToShareCode(BUILD_A_XML),
      xml: BUILD_A_XML,
      buildInfo: {},
      sourceKind: "xml",
      sourceLabel: "existing",
    });
    let onLoadedCalled = false;
    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 1,
      requestTimeoutMs: 110,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) =>
        makeTestWorker(id, {
          customCall: (method) => {
            if (method === "red_text_probe") {
              return new Promise<Record<string, unknown>>(() => {});
            }
            return undefined;
          },
        }),
    });
    try {
      await assert.rejects(
        () =>
          pool.importBuild(xmlToShareCode(BUILD_B_XML), BUILD_B_XML, (res) => {
            onLoadedCalled = true;
            return cacheProbe.put({
              userId: "u1",
              code: res.effectiveCode,
              xml: BUILD_B_XML,
              buildInfo: res.buildInfo,
              sourceKind: "xml",
              sourceLabel: "new-build",
            });
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-REQUEST-TIMEOUT",
      );
      assert.equal(onLoadedCalled, false);
      assert.equal(cacheProbe.stats().entries, 1);
      assert.equal(cacheProbe.get("u1", existing.buildId).buildId, existing.buildId);
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
