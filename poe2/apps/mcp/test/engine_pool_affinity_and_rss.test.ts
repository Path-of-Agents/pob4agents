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
  parseProcStatmRssBytes,
  parseProcStatusVmRssBytes,
  readProcessRssBytes,
} from "@pob4agents/platform";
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

const BUILD_C_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" className="Ranger" ascendClassName="Deadeye" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="10,20,30,40" /></Tree>',
  '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
  "</PathOfBuilding2>",
].join("\n");

function createDeferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makePoolWorker(
  workerId: string,
  hooks: {
    readonly pid?: number | null;
    readonly onImport?: (workerId: string) => void;
    readonly onClose?: (workerId: string) => void;
  } = {},
): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;

  const call: EngineCaller = async (method) => {
    reqCount += 1;
    if (method === "import_code") {
      hooks.onImport?.(workerId);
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
      return { allocatedNodes: [10, 20] };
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
    getWorkerPid: () => (alive ? (hooks.pid ?? null) : null),
    isAlive: () => alive,
    async close() {
      alive = false;
      hooks.onClose?.(workerId);
    },
  };
}

describe("Worker RSS parsing and McpEnginePool idle RSS recycling, queue timeout, and affinity", () => {
  it("parses Linux /proc status VmRSS and statm resident pages and handles invalid inputs safely", async () => {
    const statusSample = [
      "Name:\tluajit",
      "State:\tS (sleeping)",
      "VmPeak:\t912340 kB",
      "VmRSS:\t  736256 kB",
      "Threads:\t1",
    ].join("\n");
    assert.equal(parseProcStatusVmRssBytes(statusSample), 736_256 * 1024);
    assert.equal(parseProcStatusVmRssBytes(statusSample.replaceAll("\n", "\r\n")), 736_256 * 1024);
    assert.equal(parseProcStatusVmRssBytes("Name:\tluajit\nThreads:\t1\n"), null);

    assert.equal(parseProcStatmRssBytes("240000 184064 5120 200 0 180000 0\n"), 184_064 * 4096);
    assert.equal(parseProcStatmRssBytes("240000 100 0 0 0 0 0", 65_536), 100 * 65_536);
    assert.equal(parseProcStatmRssBytes("240000 100 0 0 0 0 0", 0), null);
    assert.equal(parseProcStatmRssBytes("240000 100 0 0 0 0 0", -4096), null);
    assert.equal(parseProcStatmRssBytes("bad-input"), null);

    assert.equal(await readProcessRssBytes(0), null);
    assert.equal(await readProcessRssBytes(-5), null);
  });

  it("retires idle workers exceeding maxIdleWorkerRssBytes without disturbing busy workers and rescans after overlapping runs", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-rss-"));
    const rssLimit = 512 * 1024 * 1024;
    let nextPid = 4200;
    let reportedRss = 400 * 1024 * 1024;
    const closedWorkers: string[] = [];
    const worker1Closed = createDeferred<void>();
    const worker2Closed = createDeferred<void>();
    const rssCheck1Settled = createDeferred<void>();
    let rssCheckCalls = 0;
    let holdRssRead: ReturnType<typeof createDeferred<number | null>> | null = null;
    let rssReadStarted: ReturnType<typeof createDeferred<void>> | null = null;
    let rssReadSettled: ReturnType<typeof createDeferred<void>> | null = null;

    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 2,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      maxIdleWorkerRssBytes: rssLimit,
      readWorkerRssBytes: async () => {
        rssCheckCalls += 1;
        const settledLatch = rssReadSettled;
        try {
          if (holdRssRead !== null) {
            rssReadStarted?.resolve();
            return await holdRssRead.promise;
          }
          return reportedRss;
        } finally {
          if (rssCheckCalls === 1) {
            rssCheck1Settled.resolve();
          }
          settledLatch?.resolve();
        }
      },
      workerFactory: (id) => {
        nextPid += 1;
        return makePoolWorker(id, {
          pid: nextPid,
          onClose: (closedId) => {
            closedWorkers.push(closedId);
            if (closedId === "mcp-worker-1") {
              worker1Closed.resolve();
            } else if (closedId === "mcp-worker-2") {
              worker2Closed.resolve();
            }
          },
        });
      },
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 8,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });

      // 1. RSS below ceiling -> worker stays alive and is reused.
      const w1 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      await rssCheck1Settled.promise;
      assert.equal(w1, "mcp-worker-1");
      assert.deepEqual(closedWorkers, []);

      // 2. If slot becomes busy again while RSS read is pending, high RSS does NOT retire busy slot.
      holdRssRead = createDeferred<number | null>();
      rssReadStarted = createDeferred<void>();
      rssReadSettled = createDeferred<void>();
      const w2 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(w2, "mcp-worker-1");
      await rssReadStarted.promise;

      const inFlightEntered = createDeferred<void>();
      const releaseInFlight = createDeferred<void>();
      const busyRun = pool.withLoadedBuild(recA, async (w) => {
        inFlightEntered.resolve();
        await releaseInFlight.promise;
        return w.slotName;
      });
      await inFlightEntered.promise;
      holdRssRead.resolve(720 * 1024 * 1024);
      holdRssRead = null;
      rssReadStarted = null;
      await rssReadSettled.promise;
      rssReadSettled = null;
      assert.deepEqual(closedWorkers, []);

      // 3. Once busyRun finishes and slot becomes idle with RSS > threshold -> worker-1 is retired.
      reportedRss = 700 * 1024 * 1024;
      releaseInFlight.resolve();
      assert.equal(await busyRun, "mcp-worker-1");
      await worker1Closed.promise;
      assert.deepEqual(closedWorkers, ["mcp-worker-1"]);

      // 4. Overlapping slow low-RSS check while a second request inflates RSS and releases must
      //    schedule a rescan in finally and retire worker-2 without missing the spike.
      holdRssRead = createDeferred<number | null>();
      rssReadStarted = createDeferred<void>();
      const wSlowStart = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(wSlowStart, "mcp-worker-2");
      await rssReadStarted.promise;

      const checksBeforeOverlap = rssCheckCalls;
      // Req2 runs and finishes while check #1 for worker-2 is still in flight -> marks rescan.
      reportedRss = 760 * 1024 * 1024;
      const wOverlap = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(wOverlap, "mcp-worker-2");
      assert.equal(rssCheckCalls, checksBeforeOverlap);

      // Resolving check #1 with stale low RSS (300 MiB) triggers rescan check #2 (760 MiB) -> retires worker-2.
      const pendingSlow = holdRssRead;
      holdRssRead = null;
      rssReadStarted = null;
      pendingSlow.resolve(300 * 1024 * 1024);
      await worker2Closed.promise;
      assert.equal(rssCheckCalls, checksBeforeOverlap + 1);
      assert.deepEqual(closedWorkers, ["mcp-worker-1", "mcp-worker-2"]);

      // 5. Subsequent request cleanly spawns worker-3.
      reportedRss = 256 * 1024 * 1024;
      const wNext = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(wNext, "mcp-worker-3");
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evicts queued waiters once their total deadline expires and returns POE2-REQUEST-TIMEOUT", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-qtimeout-"));
    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 4,
      requestTimeoutMs: 100,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) => makePoolWorker(id),
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 8,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });

      const firstEntered = createDeferred<void>();
      const releaseFirst = createDeferred<void>();
      const p1 = pool.withLoadedBuild(
        recA,
        async () => {
          firstEntered.resolve();
          await releaseFirst.promise;
          return "first-ok";
        },
        { timeoutMs: 5_000 },
      );
      await firstEntered.promise;

      let queuedCallbackRan = false;
      const p2 = pool.withLoadedBuild(recA, async () => {
        queuedCallbackRan = true;
        return "should-never-run";
      });
      assert.equal(pool.stats().active, 1);
      assert.equal(pool.stats().queued, 1);

      await assert.rejects(
        () => p2,
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-REQUEST-TIMEOUT",
      );
      assert.equal(pool.stats().queued, 0);
      assert.equal(queuedCallbackRan, false);

      releaseFirst.resolve();
      assert.equal(await p1, "first-ok");
      assert.equal(pool.stats().active, 0);
    } finally {
      await pool.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins alternating A/B builds to separate slots on poolSize=2 with zero redundant reloads, LRU-evicts on C, and bounds waiter affinity skips", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-pool-affinity-"));
    let importCount = 0;
    const pool = new McpEnginePool({
      poolSize: 2,
      maxQueueDepth: 8,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) =>
        makePoolWorker(id, {
          onImport: () => {
            importCount += 1;
          },
        }),
    });

    try {
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 8,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });
      const recB = cache.put({
        userId: "u2",
        code: xmlToShareCode(BUILD_B_XML),
        xml: BUILD_B_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "B",
      });
      const recC = cache.put({
        userId: "u3",
        code: xmlToShareCode(BUILD_C_XML),
        xml: BUILD_C_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "C",
      });

      // Alternating A -> B -> A -> B -> A -> B must spawn 2 slots and perform exactly 2 imports total.
      const wA1 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      const wB1 = await pool.withLoadedBuild(recB, async (w) => w.slotName);
      const wA2 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      const wB2 = await pool.withLoadedBuild(recB, async (w) => w.slotName);
      const wA3 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(wA1, "mcp-worker-1");
      assert.equal(wB1, "mcp-worker-2");
      assert.equal(wA2, "mcp-worker-1");
      assert.equal(wB2, "mcp-worker-2");
      assert.equal(wA3, "mcp-worker-1");
      assert.equal(importCount, 2);

      // Build A was most recently used (wA3), so Build C must LRU-evict worker-2 (B) and keep A warm.
      const wC = await pool.withLoadedBuild(recC, async (w) => w.slotName);
      assert.equal(wC, "mcp-worker-2");
      assert.equal(importCount, 3);

      const wA4 = await pool.withLoadedBuild(recA, async (w) => w.slotName);
      assert.equal(wA4, "mcp-worker-1");
      assert.equal(importCount, 3);
    } finally {
      await pool.close();
    }

    // Waiter affinity handoff on poolSize=1 prefers matching buildKey up to MAX_AFFINITY_SKIPS=2,
    // then serves the skipped head waiter to prevent starvation.
    const poolSingle = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 8,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: dir,
      workerFactory: (id) => makePoolWorker(id),
    });
    try {
      const cache = new BuildCacheStore({
        dataDir: path.join(dir, "single"),
        maxEntries: 8,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const recA = cache.put({
        userId: "u1",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "A",
      });
      const recB = cache.put({
        userId: "u2",
        code: xmlToShareCode(BUILD_B_XML),
        xml: BUILD_B_XML,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "B",
      });

      const order: string[] = [];
      const a0Entered = createDeferred<void>();
      const releaseA0 = createDeferred<void>();
      const pA0 = poolSingle.withLoadedBuild(recA, async () => {
        order.push("A0");
        a0Entered.resolve();
        await releaseA0.promise;
      });
      await a0Entered.promise;

      const pB1 = poolSingle.withLoadedBuild(recB, async () => {
        order.push("B1");
      });
      const pA1 = poolSingle.withLoadedBuild(recA, async () => {
        order.push("A1");
      });
      const pA2 = poolSingle.withLoadedBuild(recA, async () => {
        order.push("A2");
      });
      const pA3 = poolSingle.withLoadedBuild(recA, async () => {
        order.push("A3");
      });

      releaseA0.resolve();
      await Promise.all([pA0, pB1, pA1, pA2, pA3]);
      // A1 and A2 bypass B1 (2 skips = cap), then B1 runs before A3 (zero starvation).
      assert.deepEqual(order, ["A0", "A1", "A2", "B1", "A3"]);
    } finally {
      await poolSingle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
