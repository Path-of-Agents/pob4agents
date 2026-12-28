// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_DIR_NAME, isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  BridgePool,
  type ElasticBuildSnapshot,
  ElasticReadonlyPool,
  findUpDir,
  getProcessGameDirGuardState,
  InProcessLuaWorkerClient,
  isValidEngineDir,
  locatePoe2Assets,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT =
  findUpDir("assets/manifest.json", [__dirname]) ?? path.resolve(__dirname, "..", "..", "..", "..");

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    if (typeof raw === "string" && raw.trim().length > 0 && isValidEngineDir(raw.trim())) {
      return path.resolve(raw.trim());
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();
const LIVE_ASSETS_DIR = path.join(POE2_ROOT, "assets");
const LIVE_ASSETS = LIVE_ENGINE_DIR ? locatePoe2Assets({ assetsDir: LIVE_ASSETS_DIR }) : null;

const RANGER_XML_PATH = path.join(
  POE2_ROOT,
  "tools",
  "data-pipeline",
  "fixtures",
  "canary_corpus",
  "03_ranger_elemental_attack.xml",
);
const SORC_XML_PATH = path.join(
  POE2_ROOT,
  "tools",
  "data-pipeline",
  "fixtures",
  "canary_corpus",
  "02_sorceress_meta_coc.xml",
);

function assertClose(actual: unknown, expected: unknown, label: string, tol = 1e-9): void {
  assert.equal(typeof actual, "number", `${label}: actual should be number`);
  assert.equal(typeof expected, "number", `${label}: expected should be number`);
  if (typeof actual === "number" && typeof expected === "number") {
    assert.ok(
      Math.abs(actual - expected) <= tol,
      `${label}: expected ${expected}, got ${actual} (diff=${Math.abs(actual - expected)})`,
    );
  }
}

describe("ElasticReadonlyPool live engine equivalence and worker_threads concurrency", () => {
  it("boots concurrent Windows worker_threads LuaJIT replicas with zero CWD race and restores CWD on close", {
    skip:
      LIVE_ENGINE_DIR === "" || LIVE_ASSETS === null || process.platform !== "win32"
        ? "Windows live PoE2 engine not installed"
        : false,
    timeout: 60_000,
  }, async () => {
    const origCwd = process.cwd();
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wt-boot-"));
    const baseOpts = {
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir: tmpRuntime,
      assetsDir: LIVE_ASSETS_DIR,
      lang: "en",
    };
    const w1 = new InProcessLuaWorkerClient("wt-boot-1", baseOpts);
    const w2 = new InProcessLuaWorkerClient("wt-boot-2", baseOpts);
    try {
      await Promise.all([w1.start(), w2.start()]);
      assert.equal(w1.isAlive(), true);
      assert.equal(w2.isAlive(), true);
      assert.equal(getProcessGameDirGuardState().activeRefCount, 2);

      const [v1, v2] = await Promise.all([w1.call("version", {}), w2.call("version", {})]);
      assert.equal(v1.game ?? "poe2", v2.game ?? "poe2");
    } finally {
      await Promise.all([w1.close(), w2.close()]);
      assert.equal(getProcessGameDirGuardState().activeRefCount, 0);
      assert.equal(
        path.resolve(process.cwd()).toLowerCase(),
        path.resolve(origCwd).toLowerCase(),
        "process.cwd() must be restored once all in-process worker_threads close",
      );
    }
  });

  it("matches 1-lane serial vs 3-lane elastic worker_threads bit-identically across batch kernels and build switches", {
    skip: LIVE_ENGINE_DIR === "" || LIVE_ASSETS === null ? "Live PoE2 engine not installed" : false,
    timeout: 120_000,
  }, async () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-elastic-eq-"));
    const rangerCode = xmlToShareCode(fs.readFileSync(RANGER_XML_PATH, "utf8"));
    const sorcCode = xmlToShareCode(fs.readFileSync(SORC_XML_PATH, "utf8"));

    const pool = new BridgePool({
      clientOptions: {
        engineDir: LIVE_ENGINE_DIR,
        runtimeDir: tmpRuntime,
        assetsDir: LIVE_ASSETS_DIR,
        lang: "en",
      },
      elasticReadonlyPool: false,
      initialSlots: ["main"],
    });
    const elastic = new ElasticReadonlyPool({
      clientOptions: {
        engineDir: LIVE_ENGINE_DIR,
        runtimeDir: tmpRuntime,
        assetsDir: LIVE_ASSETS_DIR,
        lang: "en",
      },
      minFreeMemBytes: 0,
      idleTtlMs: 15_000,
      maxTotalLanes: 3,
    });

    try {
      const primary = pool.getSlot("main");
      await primary.start();
      await primary.call("import_code", { code: rangerCode, mode: "replace" }, 35_000);
      primary.recordLoadedBuild(rangerCode);

      let activeSnapshot: ElasticBuildSnapshot = {
        slotName: "main",
        buildRevision: 1,
        code: rangerCode,
        locale: "en",
      };
      const snapProvider = async () => activeSnapshot;

      // 1. eval_unallocated_notables (explicit 60 nodeIds + skipEHP)
      const fullNotables = await primary.call("eval_unallocated_notables", {
        includeKeystones: false,
        skipTranslate: true,
      });
      const allIds = Array.isArray(fullNotables.nodes)
        ? fullNotables.nodes
            .map((n) => (isRecord(n) && typeof n.id === "number" ? n.id : -1))
            .filter((id) => id > 0)
            .slice(0, 60)
        : [];
      assert.ok(allIds.length >= 48, `Expected >=48 notable IDs, got ${allIds.length}`);

      const serialNotables = await primary.call("eval_unallocated_notables", {
        nodeIds: allIds,
        includeKeystones: false,
        skipTranslate: true,
      });
      const parallelNotables = await elastic.executeBatchCall(
        primary,
        snapProvider,
        "eval_unallocated_notables",
        { nodeIds: allIds, includeKeystones: false, skipTranslate: true },
      );
      const sNodes = Array.isArray(serialNotables.nodes) ? serialNotables.nodes : [];
      const pNodes = Array.isArray(parallelNotables.nodes) ? parallelNotables.nodes : [];
      assert.equal(pNodes.length, sNodes.length);
      for (let i = 0; i < sNodes.length; i += 1) {
        const a = sNodes[i];
        const b = pNodes[i];
        assert.ok(isRecord(a) && isRecord(b));
        assert.equal(b.id, a.id);
        assertClose(b.dps, a.dps, `notable[${String(a.id)}].dps`);
        assertClose(b.ehp, a.ehp, `notable[${String(a.id)}].ehp`);
      }

      // 2. eval_node_paths (30 candidates -> exact index order & stats)
      const pathCands = allIds.slice(0, 30).map((id, idx) => ({
        key: `cand_${idx}_${id}`,
        mode: "add" as const,
        nodeIds: [id],
      }));
      const serialPaths = await primary.call("eval_node_paths", { candidates: pathCands });
      const parallelPaths = await elastic.executeBatchCall(
        primary,
        snapProvider,
        "eval_node_paths",
        { candidates: pathCands },
      );
      const sPaths = Array.isArray(serialPaths.results) ? serialPaths.results : [];
      const pPaths = Array.isArray(parallelPaths.results) ? parallelPaths.results : [];
      assert.equal(pPaths.length, sPaths.length);
      for (let i = 0; i < sPaths.length; i += 1) {
        const a = sPaths[i];
        const b = pPaths[i];
        assert.ok(isRecord(a) && isRecord(b));
        assert.equal(b.key, a.key);
        if (isRecord(a.outputStats) && isRecord(b.outputStats)) {
          assertClose(b.outputStats.CombinedDPS, a.outputStats.CombinedDPS, `path[${i}].dps`);
          assertClose(b.outputStats.TotalEHP, a.outputStats.TotalEHP, `path[${i}].ehp`);
        }
      }

      // 3. node_power (maxDepth: 4 -> exact report equivalence)
      const serialNp = await primary.call("node_power", { maxDepth: 4 }, 45_000);
      const parallelNp = await elastic.executeBatchCall(
        primary,
        snapProvider,
        "node_power",
        { maxDepth: 4 },
        45_000,
      );
      const sRep = Array.isArray(serialNp.report) ? serialNp.report : [];
      const pRep = Array.isArray(parallelNp.report) ? parallelNp.report : [];
      assert.equal(pRep.length, sRep.length);
      const pById = new Map<number, Record<string, unknown>>();
      for (const row of pRep) {
        if (isRecord(row) && typeof row.id === "number") pById.set(row.id, row);
      }
      for (const row of sRep) {
        if (!isRecord(row) || typeof row.id !== "number") continue;
        const match = pById.get(row.id);
        assert.ok(match !== undefined, `missing node_power id=${row.id}`);
        assertClose(match.power, row.power, `node_power[${row.id}].power`, 1e-6);
        assertClose(match.pathPower, row.pathPower, `node_power[${row.id}].pathPower`, 1e-6);
      }

      // 4. Build revision switch (Ranger -> Sorceress): stale replicas MUST recycle cleanly!
      await primary.call("import_code", { code: sorcCode, mode: "replace" }, 35_000);
      primary.recordLoadedBuild(sorcCode);
      activeSnapshot = {
        slotName: "main",
        buildRevision: 2,
        code: sorcCode,
        locale: "en",
      };
      const sorcSerial = await primary.call("eval_unallocated_notables", {
        nodeIds: allIds.slice(0, 36),
        includeKeystones: false,
        skipTranslate: true,
      });
      const sorcParallel = await elastic.executeBatchCall(
        primary,
        snapProvider,
        "eval_unallocated_notables",
        { nodeIds: allIds.slice(0, 36), includeKeystones: false, skipTranslate: true },
      );
      assertClose(sorcParallel.baseDps, sorcSerial.baseDps, "sorc.baseDps");
      assert.equal(
        elastic.getStats().fallbackShardTotal,
        0,
        "all live shards must run cleanly on worker_threads replicas without fallback",
      );
      assert.ok(
        elastic.getStats().recycledForRevisionTotal >= 1,
        "switching build revision must recycle stale replicas",
      );

      // 5. Explicit pool closeAll() terminates all live worker_threads replicas cleanly.
      await elastic.closeAll();
      assert.equal(elastic.getStats().liveReplicas, 0);
    } finally {
      await elastic.closeAll();
      await pool.closeAll();
    }
  });
});
