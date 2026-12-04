// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  buildEngineLaunchSpec,
  isValidEngineDir,
  loadTreeNodeCatalog,
  locatePoe2Assets,
  type SnapshotWorker,
  statDrift,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import { digestFromStats, verifyBuildRestored } from "../src/snapshot/index.js";

// Ranger start (50459) plus 4 connected normal passive nodes so points.used === 4 (> 0).
const LIVE_POE2_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function asSnapshotWorker(client: BridgeClient): SnapshotWorker {
  return {
    slotName: client.slotName,
    get lastGoodCode() {
      return client.lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      client.lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return client.hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      client.hasLoadedBuild = v;
    },
    isAlive: () => client.isAlive(),
    getGeneration: () => client.getGeneration(),
    getRequestCount: () => client.getRequestCount(),
    getCaps: () => client.getCaps(),
    call: (method, params, timeoutMs) => client.call(method, params, timeoutMs),
    callBatch: (calls, timeoutMs) => client.callBatch(calls, timeoutMs),
  };
}

function runLuajitHarness(
  engineDir: string,
  runtimeDir: string,
  slotTag: string,
  bodyLua: string,
  extraEnv: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
  const harnessDir = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-lua-harness-${slotTag}-`));
  try {
    const assets = locatePoe2Assets();
    const luaDir = assets.luaDir.replaceAll("\\", "/");
    const runnerScript = `
local game_dir = (arg and arg[1] or "."):gsub("\\\\", "/")
_G.__POB_LUA_DIR = ${JSON.stringify(luaDir)}
package.path = game_dir .. "/lua/?.lua;" .. game_dir .. "/?.lua;" .. ${JSON.stringify(`${luaDir}/?.lua;`)} .. (package.path or "")
local dkjson = require("dkjson")
${bodyLua}
`;
    fs.writeFileSync(path.join(harnessDir, "headless_runner.lua"), runnerScript, "utf8");
    const spec = buildEngineLaunchSpec({
      engineDir,
      runtimeDir,
      luaDir: harnessDir,
      slotName: slotTag,
      env: { ...process.env, ...extraEnv },
    });
    const out = execFileSync(spec.exe, [...spec.args], {
      cwd: spec.cwd,
      env: spec.env,
      encoding: "utf8",
      timeout: 20_000,
    }).trim();
    const parsed: unknown = JSON.parse(out);
    assert.equal(isRecord(parsed), true, `expected JSON object from harness ${slotTag}`);
    return isRecord(parsed) ? parsed : {};
  } finally {
    fs.rmSync(harnessDir, { recursive: true, force: true });
  }
}

function verifyIsolatedLuaEdgeCases(engineDir: string, runtimeDir: string): void {
  const assets = locatePoe2Assets();
  const luaDir = assets.luaDir.replaceAll("\\", "/");

  // 1. red_text_probe.lua omits canUseBonded when mod_db == nil, emits bool when present.
  const redTextBody = `
local mode = os.getenv("POB2_TEST_MODDB_MODE") or "nil"
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function()
    local mod_db = nil
    if mode == "true" then
      mod_db = { Flag = function() return true end, Override = function() return nil end, Sum = function() return 0 end }
    elseif mode == "false" then
      mod_db = { Flag = function() return false end, Override = function() return nil end, Sum = function() return 0 end }
    end
    return {
      calcsTab = { mainEnv = { player = { output = {}, modDB = mod_db } } },
      itemsTab = { items = {}, slots = {}, activeItemSet = {} },
      spec = { allocNodes = {} },
      configTab = {},
      skillsTab = { socketGroupList = {} },
    }
  end,
}
local probe_mod = dofile(${JSON.stringify(`${luaDir}/red_text_probe.lua`)})
io.stdout:write(dkjson.encode(probe_mod.rpc_handlers.red_text_probe({})), "\\n")
io.stdout:flush()
`;
  const whenNil = runLuajitHarness(engineDir, runtimeDir, "rt-nil", redTextBody, {
    POB2_TEST_MODDB_MODE: "nil",
  });
  const whenTrue = runLuajitHarness(engineDir, runtimeDir, "rt-true", redTextBody, {
    POB2_TEST_MODDB_MODE: "true",
  });
  const whenFalse = runLuajitHarness(engineDir, runtimeDir, "rt-false", redTextBody, {
    POB2_TEST_MODDB_MODE: "false",
  });
  assert.equal(Object.hasOwn(whenNil, "canUseBonded"), false);
  assert.equal(ownValue(whenTrue, "canUseBonded"), true);
  assert.equal(ownValue(whenFalse, "canUseBonded"), false);

  // 2. fast_calc_cow.lua clears mainEnv/calcsEnv outputs (slots 3 & 4) even when calcsOutput (slot 2) is nil.
  const nilHoleBody = `
local main_env_out = { Tribute = 99, Life = 1200 }
local calcs_env_out = { Tribute = 88, Life = 1200 }
local main_out = { Tribute = 77, Life = 1200 }
local fake_build = {
  calcsTab = {
    mainOutput = main_out,
    calcsOutput = nil,
    mainEnv = { player = { output = main_env_out }, weaponSetEnvs = { stale = true } },
    calcsEnv = { player = { output = calcs_env_out }, weaponSetEnvs = { stale = true } },
  },
  spec = {},
  configTab = {},
}
package.loaded.pob_host = {
  json_obj = function(t) return t or {} end,
  frame = function() end,
  get_build = function() return fake_build end,
}
local cow_mod = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local res_no_base = cow_mod.rpc_handlers.clear_derived_cache({ stats = { "Tribute" }, rebuild = false })
main_out.Tribute = 15
local res_stale = cow_mod.rpc_handlers.clear_derived_cache({ stats = { "Tribute" }, baseline = {}, rebuild = false })
main_out.Tribute = 15
local res_mismatch = cow_mod.rpc_handlers.clear_derived_cache({
  stats = { "Tribute" },
  baseline = { Tribute = 0 },
  rebuild = false,
})
-- Re-seed Tribute and clear once more without modifying main_out afterward so mainOutCleared reflects wipe.
main_out.Tribute = 77
cow_mod.rpc_handlers.clear_derived_cache({ stats = { "Tribute" }, rebuild = false })
io.stdout:write(dkjson.encode({
  mainOutCleared = main_out.Tribute == nil,
  mainEnvOutCleared = main_env_out.Tribute == nil,
  calcsEnvOutCleared = calcs_env_out.Tribute == nil,
  lifePreserved = main_env_out.Life == 1200 and calcs_env_out.Life == 1200,
  noBaseHasMatches = res_no_base.matchesBaseline ~= nil,
  staleMatched = res_stale.matchesBaseline,
  mismatchMatched = res_mismatch.matchesBaseline,
}), "\\n")
io.stdout:flush()
`;
  const nilHole = runLuajitHarness(engineDir, runtimeDir, "cow-nil-hole", nilHoleBody);
  assert.equal(ownValue(nilHole, "mainOutCleared"), true);
  assert.equal(ownValue(nilHole, "mainEnvOutCleared"), true);
  assert.equal(ownValue(nilHole, "calcsEnvOutCleared"), true);
  assert.equal(ownValue(nilHole, "lifePreserved"), true);
  assert.equal(ownValue(nilHole, "noBaseHasMatches"), false);
  assert.equal(ownValue(nilHole, "staleMatched"), true);
  assert.equal(ownValue(nilHole, "mismatchMatched"), false);

  // 3. direct_calc_kernel.lua restores spec.nodes[*].finalModList, wipes GlobalCache, and records mainOutputShield faults.
  const rollbackBody = `
local orig_final = { tag = "original_final" }
local base_mod = { tag = "base_mod" }
local node_a = { modList = base_mod, finalModList = orig_final }
local node_b = { modList = base_mod, finalModList = nil }
local wipe_count = 0
_G.wipeGlobalCache = function() wipe_count = wipe_count + 1 end
local mode = os.getenv("POB2_TEST_DC_MODE") or "throw"
local fake_build = {
  calcsTab = {
    calcs = {
      buildOutput = function()
        if mode == "nil_out" then return { player = { output = nil } } end
        error("simulated #2529 crash", 0)
      end,
    },
  },
  spec = { nodes = { [1] = node_a, [2] = node_b } },
}
package.loaded.pob_host = {
  now_ms = function() return 1 end,
  json_obj = function(t) return t or {} end,
  frame = function() end,
  get_build = function() return fake_build end,
}
local shields = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
package.loaded.poe2_shields = shields
local dc_mod = dofile(${JSON.stringify(`${luaDir}/direct_calc_kernel.lua`)})
local ok, err = pcall(dc_mod.rpc_handlers.direct_calc, {})
local diag = shields.get_diagnostics()
io.stdout:write(dkjson.encode({
  failed = not ok,
  errMsg = tostring(err),
  restoredNodeA = node_a.finalModList == orig_final,
  restoredNodeB = node_b.finalModList == nil,
  wipeCount = wipe_count,
  shieldTriggered = diag.mainOutputShield.triggered,
  shieldCount = diag.mainOutputShield.triggerCount,
  mainOutputIsTable = type(fake_build.calcsTab.mainOutput) == "table",
}), "\\n")
io.stdout:flush()
`;
  const dcRollback = runLuajitHarness(engineDir, runtimeDir, "dc-rollback", rollbackBody, {
    POB2_TEST_DC_MODE: "throw",
  });
  assert.equal(ownValue(dcRollback, "failed"), true);
  assert.match(String(ownValue(dcRollback, "errMsg") ?? ""), /simulated #2529 crash/);
  assert.equal(ownValue(dcRollback, "restoredNodeA"), true);
  assert.equal(ownValue(dcRollback, "restoredNodeB"), true);
  assert.equal(ownValue(dcRollback, "wipeCount"), 2);
  assert.equal(ownValue(dcRollback, "shieldTriggered"), true);
  assert.equal(ownValue(dcRollback, "mainOutputIsTable"), true);

  const dcNilOut = runLuajitHarness(engineDir, runtimeDir, "dc-nil-out", rollbackBody, {
    POB2_TEST_DC_MODE: "nil_out",
  });
  assert.equal(ownValue(dcNilOut, "failed"), false);
  assert.equal(ownValue(dcNilOut, "shieldTriggered"), true);
  assert.equal(ownValue(dcNilOut, "mainOutputIsTable"), true);

  verifyDeepAuditAndTopologyEdgeCases(engineDir, runtimeDir, luaDir);
  verifySpiritBreakdownAndWs2EdgeCases(engineDir, runtimeDir, luaDir);
}

function verifyDeepAuditAndTopologyEdgeCases(
  engineDir: string,
  runtimeDir: string,
  luaDir: string,
): void {
  // 4. deep_audit_probe.lua omits canUseBonded when mod_db == nil, emits bool when present.
  const deepAuditBondedBody = `
local mode = os.getenv("POB2_TEST_MODDB_MODE") or "nil"
package.loaded["Modules.Calcs"] = { buildOutput = function() return { player = { output = {} } } end }
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  get_build = function()
    local mod_db = nil
    if mode == "true" then
      mod_db = { Flag = function() return true end, Override = function() return nil end, Sum = function() return 0 end }
    elseif mode == "false" then
      mod_db = { Flag = function() return false end, Override = function() return nil end, Sum = function() return 0 end }
    end
    return {
      calcsTab = { mainEnv = { player = { output = {}, modDB = mod_db } }, BuildOutput = function() end },
      itemsTab = { items = {}, slots = {}, activeItemSet = nil },
      spec = { allocNodes = {}, curAscendClassName = "Shaman", treeVersion = "0_5" },
      configTab = {},
      skillsTab = { socketGroupList = {} },
    }
  end,
}
local da_mod = dofile(${JSON.stringify(`${luaDir}/deep_audit_probe.lua`)})
local res = da_mod.rpc_handlers.deep_audit_probe({})
io.stdout:write(dkjson.encode(res.bondedRunes), "\\n")
io.stdout:flush()
`;
  const daNil = runLuajitHarness(engineDir, runtimeDir, "da-nil", deepAuditBondedBody, {
    POB2_TEST_MODDB_MODE: "nil",
  });
  const daFalse = runLuajitHarness(engineDir, runtimeDir, "da-false", deepAuditBondedBody, {
    POB2_TEST_MODDB_MODE: "false",
  });
  const daTrue = runLuajitHarness(engineDir, runtimeDir, "da-true", deepAuditBondedBody, {
    POB2_TEST_MODDB_MODE: "true",
  });
  assert.equal(Object.hasOwn(daNil, "canUseBonded"), false);
  assert.equal(ownValue(daFalse, "canUseBonded"), false);
  assert.equal(ownValue(daTrue, "canUseBonded"), true);

  // 5. tree_topology_kernel.lua restores global jewel radii on cross-version LoadTree (success & error).
  const topoReadonlyBody = `
local radii_log = {}
local load_calls = 0
_G.data = { setJewelRadiiGlobally = function(v) radii_log[#radii_log + 1] = v end }
local fake_tree_05 = { nodes = { [1] = { dn = "N1", type = "Normal", x = 0, y = 0 } }, groups = {} }
local fake_tree_04 = { nodes = { [2] = { dn = "N2", type = "Normal", x = 1, y = 1 } }, groups = {} }
_G.launch = {
  main = {
    tree = {},
    LoadTree = function(self, ver)
      load_calls = load_calls + 1
      data.setJewelRadiiGlobally(ver)
      if ver == "0_4" then self.tree[ver] = fake_tree_04; return fake_tree_04 end
      if ver == "boom" then error("load exploded", 0) end
      return nil
    end,
  },
}
package.loaded.pob_host = {
  get_build = function() return { spec = { treeVersion = "0_5", tree = fake_tree_05 } } end,
}
local ttk = dofile(${JSON.stringify(`${luaDir}/tree_topology_kernel.lua`)})
local r1 = ttk.rpc_handlers.get_tree_topology({ version = "0_4" })
local r2 = ttk.rpc_handlers.get_tree_topology({ version = "0_4" })
local ok_err = pcall(ttk.rpc_handlers.get_tree_topology, { version = "boom" })
io.stdout:write(dkjson.encode({
  ver1 = r1.treeVersion,
  ver2 = r2.treeVersion,
  loadCalls = load_calls,
  boomFailed = not ok_err,
  radiiLog = radii_log,
}), "\\n")
io.stdout:flush()
`;
  const topoRo = runLuajitHarness(engineDir, runtimeDir, "topo-ro", topoReadonlyBody);
  assert.equal(ownValue(topoRo, "ver1"), "0_4");
  assert.equal(ownValue(topoRo, "ver2"), "0_4");
  assert.equal(ownValue(topoRo, "loadCalls"), 2);
  assert.equal(ownValue(topoRo, "boomFailed"), true);
  assert.deepEqual(ownValue(topoRo, "radiiLog"), ["0_4", "0_5", "boom", "0_5"]);

  // 6. tree_topology_kernel.lua surfaces setJewelRadiiGlobally restore errors (both success & error paths).
  const topoRestoreErrBody = `
local fake_tree_05 = { nodes = { [1] = { dn = "N1", type = "Normal", x = 0, y = 0 } }, groups = {} }
local fake_tree_04 = { nodes = { [2] = { dn = "N2", type = "Normal", x = 1, y = 1 } }, groups = {} }
_G.data = {
  setJewelRadiiGlobally = function(v)
    if v == "0_5" then error("radii restore boom", 0) end
  end,
}
_G.launch = {
  main = {
    tree = {},
    LoadTree = function(_self, ver)
      data.setJewelRadiiGlobally(ver)
      if ver == "0_4" then return fake_tree_04 end
      if ver == "boom" then error("load exploded", 0) end
      return nil
    end,
  },
}
package.loaded.pob_host = {
  get_build = function() return { spec = { treeVersion = "0_5", tree = fake_tree_05 } } end,
}
local ttk = dofile(${JSON.stringify(`${luaDir}/tree_topology_kernel.lua`)})
local ok_load, err_load = pcall(ttk.rpc_handlers.get_tree_topology, { version = "0_4" })
local ok_both, err_both = pcall(ttk.rpc_handlers.get_tree_topology, { version = "boom" })
io.stdout:write(dkjson.encode({
  loadOk = ok_load,
  loadErr = tostring(err_load),
  bothOk = ok_both,
  bothErr = tostring(err_both),
}), "\\n")
io.stdout:flush()
`;
  const topoRestoreErr = runLuajitHarness(engineDir, runtimeDir, "topo-re-err", topoRestoreErrBody);
  assert.equal(ownValue(topoRestoreErr, "loadOk"), false);
  assert.match(
    String(ownValue(topoRestoreErr, "loadErr") ?? ""),
    /failed to restore jewel radii for 0_5.*radii restore boom/,
  );
  assert.equal(ownValue(topoRestoreErr, "bothOk"), false);
  assert.match(
    String(ownValue(topoRestoreErr, "bothErr") ?? ""),
    /load exploded.*failed to restore jewel radii for 0_5.*radii restore boom/,
  );
}

function verifySpiritBreakdownAndWs2EdgeCases(
  engineDir: string,
  runtimeDir: string,
  luaDir: string,
): void {
  // dehydration_and_fixup.lua: separate percent Spirit from supports & tighten ws2Populated.
  const spiritLuaBody = `
local ws_mode = os.getenv("POB2_TEST_WS_MODE") or "empty"
local sg1 = { enabled = true, label = "Companion: Quadrilla", slot = "" }
local sg2 = { enabled = true, label = "Companion: Scaled", slot = "" }
local sg3 = { enabled = true, label = "WS2 Skill", slot = "", set1 = false, set2 = true }
local sg_list = { sg1, sg2 }
if ws_mode == "ws2_skill" then sg_list[#sg_list + 1] = sg3 end
local slots = {}
if ws_mode == "swap_item" then slots["Weapon 1 Swap"] = { selItemId = 9 } end
local u2_nodes = (ws_mode == "tree_only") and 6 or 0
local fake_build = {
  itemsTab = { slots = slots, activeItemSet = {} },
  spec = { CountAllocNodes = function() return 0, 0, 0, 0, 0, u2_nodes end },
  skillsTab = { socketGroupList = sg_list },
  calcsTab = {
    calcsEnv = {
      player = {
        output = { Spirit = 200, SpiritReserved = 165, SpiritUnreserved = 35 },
        breakdown = { SpiritReserved = { reservations = {} } },
        activeSkillList = {
          {
            socketGroup = sg1,
            activeEffect = { grantedEffect = { name = "Companion: Quadrilla", id = "Companion" }, level = 20, srcInstance = {} },
            skillData = { SpiritReservedBase = 85, SpiritReservedPercent = 30 },
            effectList = {
              { grantedEffect = { support = true, name = "Precision I", id = "SupPrec", levels = { [1] = { spiritReservationFlat = 10 } } }, level = 1 },
              { grantedEffect = { support = true, name = "Herbalism I", id = "SupHerb", levels = { [1] = { spiritReservationFlat = 15 } } }, level = 1 },
            },
          },
          {
            socketGroup = sg2,
            activeEffect = { grantedEffect = { name = "Companion: Scaled", id = "CompanionScaled" }, level = 20, srcInstance = {} },
            skillData = { SpiritReservedBase = 80, SpiritReservedPercent = 30 },
            effectList = {
              { grantedEffect = { support = true, name = "Precision I", id = "SupPrec", levels = { [1] = { spiritReservationFlat = 10 } } }, level = 1 },
              { grantedEffect = { support = true, name = "Herbalism I", id = "SupHerb", levels = { [1] = { spiritReservationFlat = 15 } } }, level = 1 },
            },
          },
        },
      },
    },
  },
}
package.loaded["Modules.Calcs"] = { buildOutput = function() return nil end }
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
}
local mod = dofile(${JSON.stringify(`${luaDir}/dehydration_and_fixup.lua`)})
io.stdout:write(dkjson.encode(mod.rpc_handlers.get_spirit_breakdown({})), "\\n")
io.stdout:flush()
`;
  const emptyWs = runLuajitHarness(engineDir, runtimeDir, "sp-empty", spiritLuaBody, {
    POB2_TEST_WS_MODE: "empty",
  });
  assert.equal(ownValue(emptyWs, "ws2Populated"), false);
  assert.equal(ownValue(emptyWs, "ws2TreeConfigured"), false);
  const entries = ownValue(emptyWs, "entries");
  assert.ok(isUnknownArray(entries) && entries.length === 2);
  const e0 = entries[0];
  const e1 = entries[1];
  assert.ok(isRecord(e0) && isRecord(e1));
  assert.equal(e0.reservedFlat, 60);
  assert.equal(e0.totalGroupReservedFlat, 85);
  assert.ok(isUnknownArray(e0.supports) && e0.supports.length === 2);
  assert.equal(isRecord(e0.supports[0]) ? e0.supports[0].reservedFlat : -1, 10);
  assert.equal(isRecord(e0.supports[1]) ? e0.supports[1].reservedFlat : -1, 15);
  assert.equal(e1.reservedFlat, 60);
  assert.equal(e1.totalGroupReservedFlat, 80);
  assert.ok(isUnknownArray(e1.supports) && e1.supports.length === 2);
  assert.equal(isRecord(e1.supports[0]) ? e1.supports[0].reservedFlat : -1, 8);
  assert.equal(isRecord(e1.supports[1]) ? e1.supports[1].reservedFlat : -1, 12);

  const treeOnlyWs = runLuajitHarness(engineDir, runtimeDir, "sp-tree", spiritLuaBody, {
    POB2_TEST_WS_MODE: "tree_only",
  });
  assert.equal(ownValue(treeOnlyWs, "ws2Populated"), false);
  assert.equal(ownValue(treeOnlyWs, "ws2TreeConfigured"), true);

  const swapItemWs = runLuajitHarness(engineDir, runtimeDir, "sp-swap", spiritLuaBody, {
    POB2_TEST_WS_MODE: "swap_item",
  });
  assert.equal(ownValue(swapItemWs, "ws2Populated"), true);
  assert.equal(ownValue(swapItemWs, "ws2TreeConfigured"), false);

  const ws2SkillWs = runLuajitHarness(engineDir, runtimeDir, "sp-skill", spiritLuaBody, {
    POB2_TEST_WS_MODE: "ws2_skill",
  });
  assert.equal(ownValue(ws2SkillWs, "ws2Populated"), true);
}

async function verifyCowDerivedIsolation(
  client: BridgeClient,
  worker: SnapshotWorker,
): Promise<void> {
  const baseStatsRes = await client.call("get_stats", {}, 20_000);
  const baseStats = isRecord(baseStatsRes.stats) ? baseStatsRes.stats : {};
  const baseTribute = readOptionalNumber(baseStats, "Tribute") ?? 0;
  const baseDevotion = readOptionalNumber(baseStats, "Devotion") ?? 0;
  const baseLife = readOptionalNumber(baseStats, "Life") ?? 0;
  assert.ok(baseLife > 0, `expected positive baseline Life, got ${baseLife}`);

  const snapRes = await client.call(
    "cow_snapshot",
    { isolateDerivedStats: ["Tribute", "Devotion"] },
    15_000,
  );
  const snapId = readOptionalString(snapRes, "snapId");
  assert.ok(snapId && snapId.length > 0, "expected non-empty snapId");

  await client.call("set_build_field", { field: "level", value: 95 }, 15_000);
  await client.call(
    "set_custom_mods",
    { text: "+15 to Tribute\n+10 to Devotion", list: [] },
    15_000,
  );
  const mutatedStatsRes = await client.call("get_stats", {}, 20_000);
  const mutatedStats = isRecord(mutatedStatsRes.stats) ? mutatedStatsRes.stats : {};
  assert.equal(readOptionalNumber(mutatedStats, "Tribute"), baseTribute + 15);
  assert.equal(readOptionalNumber(mutatedStats, "Devotion"), baseDevotion + 10);

  const restoreRes = await client.call(
    "cow_restore",
    { snapId, clearDerivedStats: ["Tribute", "Devotion"], drop: true },
    20_000,
  );
  assert.equal(readOptionalBoolean(restoreRes, "ok"), true);

  const clearRes = await client.call(
    "clear_derived_cache",
    {
      stats: ["Tribute", "Devotion"],
      baseline: { Tribute: baseTribute, Devotion: baseDevotion },
    },
    20_000,
  );
  assert.equal(readOptionalBoolean(clearRes, "ok"), true);
  assert.equal(readOptionalBoolean(clearRes, "matchesBaseline"), true);
  const clearedValues = isRecord(clearRes.values) ? clearRes.values : {};
  assert.equal(readOptionalNumber(clearedValues, "Tribute"), baseTribute);
  assert.equal(readOptionalNumber(clearedValues, "Devotion"), baseDevotion);

  const cowTx = await withCowSnapshot(
    worker,
    async (w) => {
      await w.call("set_build_field", { field: "level", value: 94 });
      await w.call("set_custom_mods", { text: "+12 to Tribute", list: [] });
      return { mutated: true };
    },
    { apply: false },
  );
  assert.equal(cowTx.verified, true);
  assert.equal(cowTx.restoreFallback, undefined);
}

async function verifyDirectCalcParity(client: BridgeClient, worker: SnapshotWorker): Promise<void> {
  const freshStatsRes = await client.call("get_stats", {}, 20_000);
  const freshInfoRes = await client.call("get_build_info", {}, 20_000);
  const directRes = await client.call("direct_calc", {}, 20_000);

  const expectedStats = isRecord(freshStatsRes.stats) ? freshStatsRes.stats : {};
  const directStats = isRecord(directRes.stats) ? directRes.stats : {};
  assert.deepEqual(statDrift(expectedStats, directStats), []);
  assert.equal(readOptionalNumber(directRes, "count"), readOptionalNumber(freshStatsRes, "count"));

  const directPoints = isRecord(directRes.points) ? directRes.points : {};
  const infoPoints = isRecord(freshInfoRes.points) ? freshInfoRes.points : {};
  const directUsed = readOptionalNumber(directPoints, "used") ?? 0;
  const infoUsed = readOptionalNumber(infoPoints, "used") ?? 0;
  assert.ok(directUsed > 0, `expected non-zero allocated passive points, got ${directUsed}`);
  assert.equal(directUsed, infoUsed);

  const directSkillFlags = isRecord(directRes.skillFlags) ? directRes.skillFlags : undefined;
  assert.ok(directSkillFlags !== undefined, "expected skillFlags object from direct_calc");
  assert.ok(
    Object.keys(directSkillFlags).length > 0,
    "expected non-empty skillFlags from PoB2 statSet.skillFlags",
  );
  assert.equal(ownValue(directSkillFlags, "attack"), true);
  assert.equal(ownValue(directSkillFlags, "projectile"), true);
  assert.equal(ownValue(directSkillFlags, "hit"), true);

  const digestWithFlags = digestFromStats(expectedStats, {
    buildInfo: freshInfoRes,
    skillFlags: directSkillFlags,
  });
  const verifiedDirect = await verifyBuildRestored(worker, digestWithFlags);
  assert.equal(verifiedDirect.verified, true, verifiedDirect.detail);
}

async function verifyRuntimeTreeTopology(
  client: BridgeClient,
  liveEngineDir: string,
): Promise<void> {
  const topoRes = await client.call("get_tree_topology", {}, 30_000);
  const treeVer = readOptionalString(topoRes, "treeVersion");
  assert.ok(treeVer && treeVer.length > 0, "expected non-empty treeVersion");
  const rawNodes = ownValue(topoRes, "nodes");
  assert.equal(isUnknownArray(rawNodes), true, "expected nodes array");
  const nodeList = isUnknownArray(rawNodes) ? rawNodes : [];
  assert.ok(nodeList.length > 1000, `expected >1000 tree nodes, got ${nodeList.length}`);
  assert.equal(readOptionalNumber(topoRes, "nodeCount"), nodeList.length);

  const nodeMap = new Map<number, Readonly<Record<string, unknown>>>();
  const jewelSocketIds: number[] = [];
  let keystoneCount = 0;
  let classStartCount = 0;
  for (const item of nodeList) {
    assert.equal(isRecord(item), true);
    if (!isRecord(item)) continue;
    const id = readOptionalNumber(item, "id");
    assert.ok(id !== undefined && Number.isInteger(id) && id > 0);
    const x = readOptionalNumber(item, "x");
    const y = readOptionalNumber(item, "y");
    assert.ok(x !== undefined && Number.isFinite(x));
    assert.ok(y !== undefined && Number.isFinite(y));
    assert.equal(typeof ownValue(item, "name"), "string");
    assert.notEqual(readOptionalString(item, "type"), "OnlyImage");
    assert.equal(typeof ownValue(item, "isJewelSocket"), "boolean");
    assert.equal(typeof ownValue(item, "isKeystone"), "boolean");
    assert.equal(typeof ownValue(item, "isNotable"), "boolean");
    assert.equal(typeof ownValue(item, "isClassStart"), "boolean");
    assert.equal(typeof ownValue(item, "isAscendancyStart"), "boolean");
    assert.equal(typeof ownValue(item, "isAscendancy"), "boolean");
    assert.equal(typeof ownValue(item, "group"), "number");
    assert.equal(isUnknownArray(ownValue(item, "stats")), true);
    assert.equal(isUnknownArray(ownValue(item, "neighbors")), true);
    nodeMap.set(id, item);
    if (readOptionalBoolean(item, "isJewelSocket") === true) jewelSocketIds.push(id);
    if (readOptionalBoolean(item, "isKeystone") === true) keystoneCount += 1;
    if (readOptionalBoolean(item, "isClassStart") === true) classStartCount += 1;
  }
  assert.ok(jewelSocketIds.length > 0, "expected jewel sockets in runtime topology");
  assert.ok(keystoneCount > 0, "expected keystones in runtime topology");
  assert.ok(classStartCount >= 6, `expected class start nodes, got ${classStartCount}`);

  for (const [id, rec] of nodeMap) {
    const nbs = ownValue(rec, "neighbors");
    if (!isUnknownArray(nbs)) continue;
    for (const nb of nbs) {
      assert.equal(typeof nb === "number" && nodeMap.has(nb) && nb !== id, true);
    }
  }

  const diskCatalog = loadTreeNodeCatalog(liveEngineDir, treeVer);
  if (diskCatalog !== null) {
    const diskJewelSockets: number[] = [];
    for (const meta of diskCatalog.values()) {
      if (meta.isJewelSocket && !meta.isAscendancy && meta.name.toLowerCase() !== "charm socket") {
        diskJewelSockets.push(meta.nodeId);
      }
    }
    assert.deepEqual(
      [...jewelSocketIds].sort((a, b) => a - b),
      diskJewelSockets.sort((a, b) => a - b),
    );
  }

  const topoRepeat = await client.call("get_tree_topology", {}, 20_000);
  assert.equal(readOptionalNumber(topoRepeat, "nodeCount"), nodeList.length);

  // Explicit nonexistent tree version must reject rather than silently falling back to spec.tree.
  await assert.rejects(
    () => client.call("get_tree_topology", { version: "nonexistent_99_9" }, 20_000),
    /PoB2 passive tree unavailable for version nonexistent_99_9/,
  );
}

describe("@pob4agents/lua-bridge Live LuaJIT Engine RPCs", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("verifies clear_derived_cache, direct_calc, get_tree_topology, and red_text_probe on real LuaJIT", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-rpcs-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-rpcs",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const caps = client.getCaps();
      assert.equal(caps.cowSnapshot, true);
      assert.equal(caps.clearDerivedCache, true);
      assert.equal(caps.directCalc, true);
      assert.equal(caps.treeTopology, true);

      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const worker = asSnapshotWorker(client);
      await verifyCowDerivedIsolation(client, worker);
      await verifyDirectCalcParity(client, worker);
      await verifyRuntimeTreeTopology(client, liveEngineDir);

      const liveProbe = await client.call("red_text_probe", {}, 20_000);
      assert.equal(ownValue(liveProbe, "canUseBonded"), false);

      verifyIsolatedLuaEdgeCases(liveEngineDir, runtimeDir);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("verifies zh_translate.lua lazy dictionary and TW-fallback loading on real LuaJIT", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zh-lazy-"));
    try {
      const dataRoot = path.join(runtimeDir, "data");
      const cnDir = path.join(dataRoot, "poe2", "zh-rCN");
      const twDir = path.join(dataRoot, "poe2", "zh-rTW");
      fs.mkdirSync(cnDir, { recursive: true });
      fs.mkdirSync(twDir, { recursive: true });
      fs.writeFileSync(
        path.join(cnDir, "ui.json"),
        JSON.stringify({ entries: { "CN Direct": "简中直出" } }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(twDir, "pob_manual.json"),
        JSON.stringify({ entries: { "TW Fallback Entry": "繁體後備詞條" } }),
        "utf8",
      );

      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const posixDataRoot = dataRoot.replaceAll("\\", "/");
      const body = `
package.loaded.pob_host = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
local zt = dofile(${JSON.stringify(`${luaDir}/zh_translate.lua`)})
zt.install_pre_bridge(${JSON.stringify(posixDataRoot)}, { lang = "zh-CN" })
local after_install = zt.get_locale()
local cn_hit = zt.translate_display("CN Direct")
local after_cn = zt.set_locale("zh-CN")
local tw_hit = zt.translate_display("TW Fallback Entry")
local after_tw = zt.set_locale("zh-CN")
local en_state = zt.set_locale("en")
local en_pass = zt.translate_display("CN Direct")
io.stdout:write(dkjson.encode({
  loadedAfterInstall = after_install.dictLoaded,
  cnHit = cn_hit,
  loadedAfterCn = after_cn.dictLoaded,
  twFallbackAfterCn = after_cn.twFallback == true,
  twHit = tw_hit,
  twFallbackAfterTw = after_tw.twFallback == true,
  enTranslate = en_state.translate,
  enPass = en_pass,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "zh-lazy", body);
      assert.equal(ownValue(res, "loadedAfterInstall"), false);
      assert.equal(ownValue(res, "cnHit"), "简中直出");
      assert.equal(ownValue(res, "loadedAfterCn"), true);
      assert.equal(ownValue(res, "twFallbackAfterCn"), false);
      assert.equal(typeof ownValue(res, "twHit"), "string");
      assert.notEqual(ownValue(res, "twHit"), "TW Fallback Entry");
      assert.equal(ownValue(res, "twFallbackAfterTw"), true);
      assert.equal(ownValue(res, "enTranslate"), false);
      assert.equal(ownValue(res, "enPass"), "CN Direct");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("emits localized *Zh under zh-CN and updates get_tree_topology cache on set_locale zh-TW / en", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-zh-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-zh-locale",
      lang: "zh-CN",
      env: { ...process.env, POB2_LANG: "zh-CN" },
    });
    const indexNodes = (topo: Readonly<Record<string, unknown>>) => {
      const out = new Map<number, { readonly name: string; readonly nameZh: string | undefined }>();
      const raw = ownValue(topo, "nodes");
      assert.equal(isUnknownArray(raw), true);
      if (!isUnknownArray(raw)) return out;
      for (const item of raw) {
        if (!isRecord(item)) continue;
        const id = readOptionalNumber(item, "id");
        const name = readOptionalString(item, "name");
        if (id !== undefined && name !== undefined) {
          out.set(id, { name, nameZh: readOptionalString(item, "nameZh") });
        }
      }
      return out;
    };
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      assert.equal(client.getCaps().localeSwitch, true);
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const infoCn = await client.call("get_build_info", {}, 20_000);
      const clsEn = readOptionalString(infoCn, "className");
      const clsCn = readOptionalString(infoCn, "classNameZh");
      assert.ok(clsCn !== undefined && clsCn.length > 0 && clsCn !== clsEn);

      const cnNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));
      assert.ok(cnNodes.size > 100);

      const twSet = await client.call("set_locale", { lang: "zh-TW" }, 20_000);
      assert.equal(readOptionalString(twSet, "lang"), "zh-TW");
      const twNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));

      let diffNodeId: number | null = null;
      for (const [id, cn] of cnNodes) {
        const tw = twNodes.get(id);
        if (
          cn.nameZh !== undefined &&
          cn.nameZh.length > 0 &&
          cn.nameZh !== cn.name &&
          tw?.nameZh !== undefined &&
          tw.nameZh.length > 0 &&
          tw.nameZh !== tw.name &&
          tw.nameZh !== cn.nameZh
        ) {
          diffNodeId = id;
          break;
        }
      }
      assert.notEqual(
        diffNodeId,
        null,
        "expected get_tree_topology to return distinct zh-CN vs zh-TW nameZh after set_locale",
      );

      await client.call("set_locale", { lang: "en" }, 20_000);
      const enNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));
      assert.equal(enNodes.get(diffNodeId ?? -1)?.nameZh, undefined);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
