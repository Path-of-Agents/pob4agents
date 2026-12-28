// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_DIR_NAME, isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  BridgePool,
  type ElasticBuildSnapshot,
  ElasticReadonlyPool,
  findUpDir,
  getProcessGameDirGuardState,
  InProcessLuaWorkerClient,
  isValidEngineDir,
  locatePoe2Assets,
} from "../src/index.js";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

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

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return value;
}

function shaJson(value: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}

function assertNodePowerFullRowExactOrder(
  serialReport: readonly unknown[],
  parallelReport: readonly unknown[],
  label: string,
): void {
  assert.equal(parallelReport.length, serialReport.length, `${label}: row count mismatch`);
  for (let i = 0; i < serialReport.length; i += 1) {
    const a = serialReport[i];
    const b = parallelReport[i];
    assert.ok(isRecord(a) && isRecord(b), `${label}[${i}]: row must be record`);
    assert.equal(b.id, a.id, `${label}[${i}]: id order mismatch`);
    assert.equal(b.name, a.name, `${label}[${i}].name`);
    assert.equal(b.nameZh, a.nameZh, `${label}[${i}].nameZh`);
    assert.equal(b.type, a.type, `${label}[${i}].type`);
    assert.equal(b.allocated, a.allocated, `${label}[${i}].allocated`);
    assert.equal(b.allocMode, a.allocMode, `${label}[${i}].allocMode`);
    assert.equal(b.isAttribute, a.isAttribute, `${label}[${i}].isAttribute`);
    assertClose(b.power, a.power, `${label}[${i}](${String(a.id)}).power`, 1e-12);
    assert.equal(b.powerStr, a.powerStr, `${label}[${i}](${String(a.id)}).powerStr`);
    assertClose(b.pathPower, a.pathPower, `${label}[${i}](${String(a.id)}).pathPower`, 1e-12);
    assert.equal(b.pathPowerStr, a.pathPowerStr, `${label}[${i}](${String(a.id)}).pathPowerStr`);
    assert.equal(b.pathDist, a.pathDist, `${label}[${i}](${String(a.id)}).pathDist`);
    assert.deepEqual(b.sd, a.sd, `${label}[${i}](${String(a.id)}).sd`);
    assert.equal(b.x, a.x, `${label}[${i}](${String(a.id)}).x`);
    assert.equal(b.y, a.y, `${label}[${i}](${String(a.id)}).y`);
  }
  assert.equal(
    shaJson(parallelReport),
    shaJson(serialReport),
    `${label}: full report JSON/SHA must be bit-identical`,
  );
}

describe("ElasticReadonlyPool live engine equivalence and worker_threads concurrency", () => {
  it("boots concurrent LuaJIT replicas with zero CWD race and restores CWD on close", {
    skip: LIVE_ENGINE_DIR === "" || LIVE_ASSETS === null ? "Live PoE2 engine not installed" : false,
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
    const isWin = process.platform === "win32";
    const w1 = isWin
      ? new InProcessLuaWorkerClient("wt-boot-1", baseOpts)
      : new BridgeClient({ ...baseOpts, slotName: "posix-boot-1" });
    const w2 = isWin
      ? new InProcessLuaWorkerClient("wt-boot-2", baseOpts)
      : new BridgeClient({ ...baseOpts, slotName: "posix-boot-2" });
    try {
      await Promise.all([w1.start(), w2.start()]);
      assert.equal(w1.isAlive(), true);
      assert.equal(w2.isAlive(), true);
      if (isWin) {
        assert.equal(getProcessGameDirGuardState().activeRefCount, 2);
      }

      const [v1, v2] = await Promise.all([w1.call("version", {}), w2.call("version", {})]);
      assert.equal(v1.game ?? "poe2", v2.game ?? "poe2");
    } finally {
      await Promise.all([w1.close(), w2.close()]);
      if (isWin) {
        assert.equal(getProcessGameDirGuardState().activeRefCount, 0);
      }
      assert.equal(
        path.resolve(process.cwd()).toLowerCase(),
        path.resolve(origCwd).toLowerCase(),
        "process.cwd() must be preserved/restored once all concurrent replicas close",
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

      // 2. eval_node_paths boundary candidate counts (24, 25, 26, 27) -> exact order & stats
      for (const boundaryCount of [24, 25, 26, 27] as const) {
        const pathCands = allIds.slice(0, boundaryCount).map((id, idx) => ({
          key: `cand_${boundaryCount}_${idx}_${id}`,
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
        assert.equal(pPaths.length, boundaryCount, `boundary=${boundaryCount} length`);
        assert.equal(pPaths.length, sPaths.length);
        for (let i = 0; i < sPaths.length; i += 1) {
          const a = sPaths[i];
          const b = pPaths[i];
          assert.ok(isRecord(a) && isRecord(b));
          assert.equal(b.key, a.key);
          if (isRecord(a.outputStats) && isRecord(b.outputStats)) {
            assertClose(
              b.outputStats.CombinedDPS,
              a.outputStats.CombinedDPS,
              `path[${boundaryCount}:${i}].dps`,
            );
            assertClose(
              b.outputStats.TotalEHP,
              a.outputStats.TotalEHP,
              `path[${boundaryCount}:${i}].ehp`,
            );
          }
        }
        assert.deepEqual(pPaths, sPaths, `eval_node_paths boundary=${boundaryCount} row diff`);
        assert.equal(
          shaJson(pPaths),
          shaJson(sPaths),
          `eval_node_paths boundary=${boundaryCount} JSON/SHA mismatch`,
        );
      }

      // 3. node_power (maxDepth: 4 AND full-scan maxDepth: 0 -> FULL-ROW + EXACT-ORDER equality)
      for (const depth of [4, 0] as const) {
        const serialNp = await primary.call("node_power", { maxDepth: depth }, 60_000);
        const parallelNp = await elastic.executeBatchCall(
          primary,
          snapProvider,
          "node_power",
          { maxDepth: depth },
          60_000,
        );
        const sRep = Array.isArray(serialNp.report) ? serialNp.report : [];
        const pRep = Array.isArray(parallelNp.report) ? parallelNp.report : [];
        assert.ok(sRep.length >= 1000, `node_power(maxDepth=${depth}) expected full tree report`);
        assertNodePowerFullRowExactOrder(sRep, pRep, `node_power(maxDepth=${depth})`);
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

  it("deep-copies and restores nested configTab.input tables across rank_supports shadowConfigs passes and errors", {
    skip: LIVE_ENGINE_DIR === "" || LIVE_ASSETS === null ? "Live PoE2 engine not installed" : false,
    timeout: 60_000,
  }, () => {
    const luaDir = LIVE_ASSETS?.luaDir.replace(/\\/g, "/") ?? "";
    const luaCode = `
local H = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
package.loaded["pob_host"] = H
_G.__POB_LUA_DIR = ${JSON.stringify(luaDir)}

local orig_nested = { tags = { "fire", "cold" }, deep = { threshold = 42 } }
local orig_cfg_in = { enemyIsBoss = "None", nestedMap = orig_nested }
local fail_on_second_shadow = false
local shadow_calls = 0

local fake_gem_data = {
  id = "Metadata/Items/Gems/SupportGemTest",
  grantedEffectId = "SupportTest",
  name = "Test Support",
  grantedEffect = { id = "SupportTest", support = true },
}
local sg = {
  enabled = true,
  includeInFullDPS = false,
  gemList = {
    { gemId = "Active1", skillId = "Active1", nameSpec = "Spark", level = 20, quality = 0, enabled = true, grantedEffect = { id = "Active1", support = false } },
  },
}
local fake_build = {
  mainSocketGroup = 1,
  data = { gems = { [fake_gem_data.id] = fake_gem_data }, skills = {}, gemForSkill = {} },
  skillsTab = {
    socketGroupList = { sg },
    ProcessSocketGroup = function() end,
    UpdateSocketGroups = function() end,
    FindSkillGem = function(_, n) if n == "Test Support" then return 1, fake_gem_data end end,
  },
  configTab = {
    input = orig_cfg_in,
    BuildModList = function(self)
      shadow_calls = shadow_calls + 1
      -- Simulate PoB2/shadow pass mutating nested tables in-place ONLY while shadow override is active!
      if (self.input.enemyIsBoss == "Pinnacle" or self.input.triggerBoom == true) and type(self.input.nestedMap) == "table" then
        self.input.nestedMap.mutatedFlag = true
        if type(self.input.nestedMap.tags) == "table" then
          self.input.nestedMap.tags[1] = "POISONED"
        end
        if type(self.input.nestedMap.deep) == "table" then
          self.input.nestedMap.deep.threshold = 999
        end
      end
      if fail_on_second_shadow and self.input.triggerBoom == true then
        error("simulated_shadow_boom", 0)
      end
    end,
  },
  calcsTab = {
    input = { skill_number = 1 },
    mainOutput = { CombinedDPS = 1000, TotalEHP = 2000, SpiritUnreserved = 100, ManaCost = 10 },
    mainEnv = { player = { activeSkillList = {} } },
  },
}
H.get_build = function() return fake_build end
H.frame = function() end
local SRK = dofile(${JSON.stringify(`${luaDir}/support_rank_kernel.lua`)})

-- Case 1: Normal shadowConfigs pass mutating nested tables in-place.
local res = SRK.rpc_handlers.rank_supports({
  groupIndex = 1,
  metric = "dps",
  candidates = { { name = "Test Support", gemId = fake_gem_data.id, grantedEffectId = "SupportTest" } },
  shadowConfigs = {
    { name = "SHADOW_BOSS", configOverrides = { enemyIsBoss = "Pinnacle" } },
  },
})

local after_normal_tag1 = fake_build.configTab.input.nestedMap.tags[1]
local after_normal_thresh = fake_build.configTab.input.nestedMap.deep.threshold
local after_normal_flag = fake_build.configTab.input.nestedMap.mutatedFlag
local after_normal_boss = fake_build.configTab.input.enemyIsBoss

-- Case 2: Error thrown mid-shadow pass MUST still deep-restore nested tables.
fail_on_second_shadow = true
local ok_err, err_msg = pcall(SRK.rpc_handlers.rank_supports, {
  groupIndex = 1,
  metric = "dps",
  candidates = { { name = "Test Support", gemId = fake_gem_data.id, grantedEffectId = "SupportTest" } },
  shadowConfigs = {
    { name = "SHADOW_BOOM", configOverrides = { triggerBoom = true } },
  },
})

local after_err_tag1 = fake_build.configTab.input.nestedMap.tags[1]
local after_err_thresh = fake_build.configTab.input.nestedMap.deep.threshold
local after_err_flag = fake_build.configTab.input.nestedMap.mutatedFlag
local after_err_boom = fake_build.configTab.input.triggerBoom

io.stdout:write(dkjson.encode({
  verified = res.verified == true,
  shadowCalls = shadow_calls,
  normalTag1 = after_normal_tag1,
  normalThresh = after_normal_thresh,
  normalFlag = after_normal_flag ~= nil,
  normalBoss = after_normal_boss,
  okErr = ok_err,
  errHasBoom = tostring(err_msg):find("simulated_shadow_boom", 1, true) ~= nil,
  errTag1 = after_err_tag1,
  errThresh = after_err_thresh,
  errFlag = after_err_flag ~= nil,
  errBoom = after_err_boom ~= nil,
}), "\\n")
io.stdout:flush()
`;
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-shadow-deep-"));
    const out = runLuajitHarness(LIVE_ENGINE_DIR, tmpRuntime, "shadow-deepcopy", luaCode);
    assert.equal(out.verified, true);
    assert.ok(typeof out.shadowCalls === "number" && out.shadowCalls >= 2);
    assert.equal(out.normalTag1, "fire");
    assert.equal(out.normalThresh, 42);
    assert.equal(out.normalFlag, false);
    assert.equal(out.normalBoss, "None");
    assert.equal(out.okErr, false);
    assert.equal(out.errHasBoom, true);
    assert.equal(out.errTag1, "fire");
    assert.equal(out.errThresh, 42);
    assert.equal(out.errFlag, false);
    assert.equal(out.errBoom, false);
  });
});
