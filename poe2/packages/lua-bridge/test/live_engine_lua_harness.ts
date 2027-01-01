// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isRecord, isUnknownArray, ownValue } from "@pob4agents/core";
import { buildEngineLaunchSpec, locatePoe2Assets } from "@pob4agents/lua-bridge";

export function runLuajitHarness(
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

function verifyTopologyNoBuildRadiiRestore(
  engineDir: string,
  runtimeDir: string,
  luaDir: string,
): void {
  const topoNoBuildBody = `
local radii_log = {}
_G.latestTreeVersion = "0_5"
_G.data = { setJewelRadiiGlobally = function(v) radii_log[#radii_log + 1] = v end }
local fake_tree_04 = { nodes = { [2] = { dn = "N2", type = "Normal", x = 1, y = 1 } }, groups = {} }
_G.launch = {
  main = {
    tree = {},
    LoadTree = function(self, ver)
      data.setJewelRadiiGlobally(ver)
      if ver == "0_4" then self.tree[ver] = fake_tree_04; return fake_tree_04 end
      return nil
    end,
  },
}
package.loaded.pob_host = {
  get_build = function() return nil end,
}
local ttk = dofile(${JSON.stringify(`${luaDir}/tree_topology_kernel.lua`)})
local r = ttk.rpc_handlers.get_tree_topology({ version = "0_4" })
io.stdout:write(dkjson.encode({ ver = r.treeVersion, radiiLog = radii_log }), "\\n")
io.stdout:flush()
`;
  const topoNoBuild = runLuajitHarness(engineDir, runtimeDir, "topo-nobuild", topoNoBuildBody);
  assert.equal(ownValue(topoNoBuild, "ver"), "0_4");
  assert.deepEqual(ownValue(topoNoBuild, "radiiLog"), ["0_4", "0_5"]);
}

function verifyDeepAuditAndTopologyEdgeCases(
  engineDir: string,
  runtimeDir: string,
  luaDir: string,
): void {
  // 4. deep_audit_probe.lua omits canUseBonded when mod_db == nil, emits bool when present,
  // and handles WS1/WS2 populated booleans without Lua `and/or` falsy fallback traps.
  const deepAuditBondedBody = `
local mode = os.getenv("POB2_TEST_MODDB_MODE") or "nil"
local swap_mode = os.getenv("POB2_TEST_SWAP_MODE") or "ws1_only"
package.loaded["Modules.Calcs"] = {
  buildOutput = function(b)
    local sw = b.itemsTab and b.itemsTab.activeItemSet and b.itemsTab.activeItemSet.useSecondWeaponSet
    if swap_mode == "ws2_active_ws1_empty" and not sw then
      return { player = { output = { Spirit = 0, SpiritUnreserved = -30, Str = 10, ReqStr = 100 } } }
    end
    return { player = { output = { Spirit = 100, SpiritUnreserved = 40, Str = 100, ReqStr = 50 } } }
  end,
}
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
    local slots = { ["Weapon 1"] = { selItemId = 1 } }
    local aset = { useSecondWeaponSet = false }
    if swap_mode == "ws2_active_ws1_empty" then
      slots = { ["Weapon 1 Swap"] = { selItemId = 2 } }
      aset = { useSecondWeaponSet = true }
    end
    return {
      calcsTab = { mainEnv = { player = { output = {}, modDB = mod_db } }, BuildOutput = function() end },
      itemsTab = { items = {}, slots = slots, activeItemSet = aset },
      spec = { allocNodes = {}, curAscendClassName = "Shaman", treeVersion = "0_5" },
      configTab = {},
      skillsTab = { socketGroupList = {} },
    }
  end,
}
local da_mod = dofile(${JSON.stringify(`${luaDir}/deep_audit_probe.lua`)})
local res = da_mod.rpc_handlers.deep_audit_probe({})
io.stdout:write(dkjson.encode({ bonded = res.bondedRunes, swap = res.weaponSetSwapAudit }), "\\n")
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
  const bondedNil = ownValue(daNil, "bonded");
  const bondedFalse = ownValue(daFalse, "bonded");
  const bondedTrue = ownValue(daTrue, "bonded");
  assert.ok(isRecord(bondedNil) && isRecord(bondedFalse) && isRecord(bondedTrue));
  assert.equal(Object.hasOwn(bondedNil, "canUseBonded"), false);
  assert.equal(ownValue(bondedFalse, "canUseBonded"), false);
  assert.equal(ownValue(bondedTrue, "canUseBonded"), true);

  // WS1 populated + WS2 empty: ws2.populated must be false (must NOT fall back to ws1_pop=true).
  const swapWs1Only = ownValue(daNil, "swap");
  assert.ok(isRecord(swapWs1Only));
  const ws1Obj = ownValue(swapWs1Only, "ws1");
  const ws2Obj = ownValue(swapWs1Only, "ws2");
  assert.ok(isRecord(ws1Obj) && isRecord(ws2Obj));
  assert.equal(ownValue(ws1Obj, "populated"), true);
  assert.equal(ownValue(ws2Obj, "populated"), false);

  // Active WS2 populated + WS1 empty: oth_pop must be false (no false swap deficit alerts).
  const daWs2Only = runLuajitHarness(engineDir, runtimeDir, "da-ws2-only", deepAuditBondedBody, {
    POB2_TEST_MODDB_MODE: "false",
    POB2_TEST_SWAP_MODE: "ws2_active_ws1_empty",
  });
  const swapWs2Only = ownValue(daWs2Only, "swap");
  assert.ok(isRecord(swapWs2Only));
  assert.equal(ownValue(swapWs2Only, "ws1Populated"), false);
  assert.equal(ownValue(swapWs2Only, "ws2Populated"), true);
  assert.equal(ownValue(swapWs2Only, "introducesNewAttrDeficit"), false);
  assert.equal(ownValue(swapWs2Only, "introducesSpiritDeficit"), false);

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
  verifyTopologyNoBuildRadiiRestore(engineDir, runtimeDir, luaDir);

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
          {
            socketGroup = sg2,
            activeEffect = { grantedEffect = { name = "Wind Dancer", id = "WindDancerPlayer" }, level = 20, srcInstance = {} },
            skillData = { SpiritReservedBase = 30, SpiritReservedPercent = 0, spiritReservationFlat = 30 },
            skillModList = { Sum = function() return 0 end },
            effectList = {
              { grantedEffect = { support = true, name = "Cannibalism I", id = "SupCann", levels = { [1] = { spiritReservationFlat = 15 } } }, level = 1 },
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
  assert.ok(isUnknownArray(entries) && entries.length === 3);
  const e0 = entries[0];
  const e1 = entries[1];
  const e2 = entries[2];
  assert.ok(isRecord(e0) && isRecord(e1) && isRecord(e2));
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
  assert.equal(e2.reservedFlat, 30);
  assert.equal(e2.totalGroupReservedFlat, 30);
  assert.ok(isUnknownArray(e2.supports) && e2.supports.length === 0);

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
  verifySpiritBreakdownShieldFallbacks(engineDir, runtimeDir, luaDir);
}

function verifySpiritBreakdownShieldFallbacks(
  engineDir: string,
  runtimeDir: string,
  luaDir: string,
): void {
  // dehydration_and_fixup.lua fallback shield: records mainOutputShield fault when CALCS buildOutput throws or returns nil.
  const spiritShieldBody = `
local mode = os.getenv("POB2_TEST_CALCS_MODE") or "throw"
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    if mode == "nil_out" then return { player = { output = nil } } end
    error("simulated CALCS spirit crash", 0)
  end,
}
local fake_build = {
  itemsTab = { slots = {}, activeItemSet = {} },
  spec = {},
  skillsTab = { socketGroupList = {} },
  calcsTab = {},
}
package.loaded.pob_host = {
  now_ms = function() return 1 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
}
local shields = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
package.loaded.poe2_shields = shields
local mod = dofile(${JSON.stringify(`${luaDir}/dehydration_and_fixup.lua`)})
local res = mod.rpc_handlers.get_spirit_breakdown({})
local diag = shields.get_diagnostics()
io.stdout:write(dkjson.encode({
  spiritTotal = res.spiritTotal,
  shieldTriggered = diag.mainOutputShield.triggered,
  lastError = diag.mainOutputShield.lastError,
  mainOutputIsTable = type(fake_build.calcsTab.mainOutput) == "table",
}), "\\n")
io.stdout:flush()
`;
  const shieldThrow = runLuajitHarness(engineDir, runtimeDir, "sp-sh-throw", spiritShieldBody, {
    POB2_TEST_CALCS_MODE: "throw",
  });
  assert.equal(ownValue(shieldThrow, "spiritTotal"), 0);
  assert.equal(ownValue(shieldThrow, "shieldTriggered"), true);
  assert.match(String(ownValue(shieldThrow, "lastError") ?? ""), /simulated CALCS spirit crash/);
  assert.equal(ownValue(shieldThrow, "mainOutputIsTable"), true);

  const shieldNil = runLuajitHarness(engineDir, runtimeDir, "sp-sh-nil", spiritShieldBody, {
    POB2_TEST_CALCS_MODE: "nil_out",
  });
  assert.equal(ownValue(shieldNil, "spiritTotal"), 0);
  assert.equal(ownValue(shieldNil, "shieldTriggered"), true);
  assert.equal(ownValue(shieldNil, "mainOutputIsTable"), true);

  // dehydration_and_fixup.lua eval_honest_dehydration: measures asLoaded (primary baseline for inflationRatio),
  // strips active charms (including activeItemSet + modFlag) during dehydrated scenarios, preserves legacy Raw
  // as fullBuffedCeiling, and restores cleanly.
  const dehydrationCharmBody = `
local observed = {}
local charm1 = { active = true }
local charm2 = { active = false }
local aset = { ["Charm 1"] = { selItemId = 1, active = true }, ["Charm 2"] = { selItemId = 2, active = false } }
local cfgIn = { enemyIsBoss = "Pinnacle" }
local fake_build = {
  configTab = { input = cfgIn, BuildModList = function() end },
  itemsTab = { slots = { ["Charm 1"] = charm1, ["Charm 2"] = charm2 }, activeItemSet = aset, modFlag = false },
  calcsTab = { BuildOutput = function() end },
}
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    observed[#observed + 1] = { c1 = charm1.active, c2 = charm2.active, a1 = aset["Charm 1"].active, modFlag = fake_build.itemsTab.modFlag }
    local mult = (cfgIn.enemyIsBoss == "None") and 2 or 1
    return { player = { output = { FullDPS = (charm1.active and 200 or 100) * mult, TotalEHP = 5000 } } }
  end,
}
package.loaded.pob_host = {
  now_ms = function() return 1 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
}
local mod = dofile(${JSON.stringify(`${luaDir}/dehydration_and_fixup.lua`)})
local res = mod.rpc_handlers.eval_honest_dehydration({})
io.stdout:write(dkjson.encode({
  observed = observed,
  restoredC1 = charm1.active,
  restoredC2 = charm2.active,
  restoredA1 = aset["Charm 1"].active,
  restoredModFlag = fake_build.itemsTab.modFlag,
  baselineMode = res.baselineMode,
  dpsInflationRatio = res.dpsInflationRatio,
  conditionDependencyDpsRatio = res.conditionDependencyDpsRatio,
  scenarioDeltaDpsRatio = res.scenarioDeltaDpsRatio,
  asLoadedDps = res.scenarios.asLoaded.dps,
  sameEnemyDps = res.scenarios.SameEnemySustained.dps,
  rawDps = res.scenarios.Raw.dps,
  pinDps = res.scenarios.PinnacleSustained.dps,
  fullBuffedDps = res.scenarios.fullBuffedCeiling.dps,
}), "\\n")
io.stdout:flush()
`;
  const charmRes = runLuajitHarness(engineDir, runtimeDir, "dehyd-charms", dehydrationCharmBody);
  assert.deepEqual(ownValue(charmRes, "observed"), [
    { c1: true, c2: false, a1: true, modFlag: false },
    { c1: false, c2: false, a1: false, modFlag: true },
    { c1: false, c2: false, a1: false, modFlag: true },
    { c1: false, c2: false, a1: false, modFlag: true },
    { c1: false, c2: false, a1: false, modFlag: true },
    { c1: true, c2: false, a1: true, modFlag: true },
  ]);
  assert.equal(ownValue(charmRes, "restoredC1"), true);
  assert.equal(ownValue(charmRes, "restoredC2"), false);
  assert.equal(ownValue(charmRes, "restoredA1"), true);
  assert.equal(ownValue(charmRes, "restoredModFlag"), false);
  assert.equal(ownValue(charmRes, "baselineMode"), "asLoaded");
  assert.equal(ownValue(charmRes, "dpsInflationRatio"), 2);
  assert.equal(ownValue(charmRes, "conditionDependencyDpsRatio"), 2);
  assert.equal(ownValue(charmRes, "scenarioDeltaDpsRatio"), 1);
  assert.equal(ownValue(charmRes, "asLoadedDps"), 200);
  assert.equal(ownValue(charmRes, "sameEnemyDps"), 100);
  assert.equal(ownValue(charmRes, "pinDps"), 100);
  assert.equal(ownValue(charmRes, "fullBuffedDps"), 400);
  assert.equal(ownValue(charmRes, "rawDps"), 400);
}

export function verifyIsolatedLuaEdgeCases(engineDir: string, runtimeDir: string): void {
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
