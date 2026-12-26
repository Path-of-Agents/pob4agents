// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ownValue, readOptionalNumber } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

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

describe("@pob4agents/lua-bridge CoW undo suppression, statSet rollback, and uncapped unique scanning", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("suppresses AddUndoState across 50 CoW rounds, preserves redo stacks, restores AddUndoState, and isolates statSet/statSetCalcs", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cow-undo-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
package.path = ${JSON.stringify(`${luaDir}/?.lua;`)} .. package.path
local function make_tab(extra)
  local t = extra or {}
  t.undo = { "initial_undo" }
  t.redo = { "saved_redo" }
  t.modFlag = false
  function t:AddUndoState()
    self.undo[#self.undo + 1] = "snap_" .. tostring(#self.undo + 1)
    self.redo = {}
    self.modFlag = true
  end
  return t
end

local itemsTab = make_tab({
  items = {},
  itemOrderList = {},
  slots = { ["Jewel 13511"] = { selItemId = 0, nodeId = 13511 } },
  activeItemSet = { weaponSet = 1, ["Jewel 13511"] = { pbURL = "" } },
  PopulateSlots = function() end,
  UpdateSockets = function() end,
})
local incGem = {
  nameSpec = "Incinerate",
  skillId = "IncineratePlayer",
  statSet = { IncineratePlayer = 1 },
  statSetCalcs = { IncineratePlayer = 1 },
}
local skillsTab = make_tab({
  socketGroupList = { { enabled = true, gemList = { incGem } } },
  ProcessSocketGroup = function() end,
})
local configTab = make_tab({
  input = { enemyIsBoss = "Pinnacle" },
  BuildModList = function() end,
})
local spec = make_tab({
  curClassId = 7, curAscendClassId = 1, treeVersion = "1_0",
  allocMode = 0, attributeIndex = 1,
  allocNodes = {}, nodes = {}, jewels = {}, masterySelections = {}, hashOverrides = {},
  BuildAllDependsAndPaths = function() end,
})
local treeTab = make_tab({ activeSpec = 1, specList = { spec } })
local fake_build = {
  characterLevel = 90, characterLevelAutoMode = false,
  mainSocketGroup = 1, modFlag = false, buildFlag = false,
  itemsTab = itemsTab, skillsTab = skillsTab, configTab = configTab,
  spec = spec, treeTab = treeTab,
  calcsTab = { input = { skill_number = 1 }, mainOutput = {} },
}

package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
  frame = function() end,
}

local cow = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local orig_items_add = itemsTab.AddUndoState

-- Run 50 CoW rounds exercising undo suppression, empty jewel socket retention, and statSet rollback
for r = 1, 50 do
  local snap = cow.rpc_handlers.cow_snapshot({ isolateDerivedStats = {} })
  itemsTab:AddUndoState()
  skillsTab:AddUndoState()
  configTab:AddUndoState()
  spec:AddUndoState()
  treeTab:AddUndoState()
  itemsTab.activeItemSet["Jewel 13511"].selItemId = 99
  if r % 2 == 0 then
    -- In-place statSet mutation
    skillsTab.socketGroupList[1].gemList[1].statSet.IncineratePlayer = 2
    skillsTab.socketGroupList[1].gemList[1].statSetCalcs.IncineratePlayer = 2
  else
    -- Fresh-table statSet mutation
    skillsTab.socketGroupList[1].gemList[1].statSet = { IncineratePlayer = 2 }
    skillsTab.socketGroupList[1].gemList[1].statSetCalcs = { IncineratePlayer = 2 }
  end
  cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = true, rebuild = false })
end

local undoAfterCow = {
  items = #itemsTab.undo,
  skills = #skillsTab.undo,
  config = #configTab.undo,
  spec = #spec.undo,
  tree = #treeTab.undo,
  specRedo = #spec.redo,
  itemsRedo = #itemsTab.redo,
  itemsModFlag = itemsTab.modFlag,
}
local jewelPbUrl = itemsTab.activeItemSet["Jewel 13511"] and itemsTab.activeItemSet["Jewel 13511"].pbURL or nil
local jewelSelId = itemsTab.activeItemSet["Jewel 13511"] and itemsTab.activeItemSet["Jewel 13511"].selItemId or nil
local restoredStatSet = skillsTab.socketGroupList[1].gemList[1].statSet.IncineratePlayer
local restoredStatSetCalcs = skillsTab.socketGroupList[1].gemList[1].statSetCalcs.IncineratePlayer

-- After drop=true, AddUndoState MUST be restored so normal edits work again
local addUndoRestored = (itemsTab.AddUndoState == orig_items_add)
itemsTab:AddUndoState()
local undoAfterNormalEdit = #itemsTab.undo

-- Sparse build with a nil hole before treeTab (spec = nil) must still suppress treeTab undo,
-- read treeTab.modFlag past the nil hole, and restore treeTab.AddUndoState on pcall cleanup
local savedSpec = fake_build.spec
fake_build.spec = nil
local origTreeAdd = treeTab.AddUndoState
local sawTreeSuppressedPastNilHole = false
treeTab.modFlag = nil
setmetatable(treeTab, {
  __index = function(t, k)
    if k == "modFlag" then
      sawTreeSuppressedPastNilHole = (rawget(t, "AddUndoState") ~= origTreeAdd)
      return false
    end
    return nil
  end,
})
local okHole = pcall(cow.rpc_handlers.cow_snapshot, { isolateDerivedStats = {} })
setmetatable(treeTab, nil)
treeTab.modFlag = false
fake_build.spec = savedSpec
local sparseHoleOk = (not okHole) and sawTreeSuppressedPastNilHole and (treeTab.AddUndoState == origTreeAdd)

io.stdout:write(dkjson.encode({
  undoAfterCow = undoAfterCow,
  jewelPbUrl = jewelPbUrl,
  jewelSelId = jewelSelId,
  restoredStatSet = restoredStatSet,
  restoredStatSetCalcs = restoredStatSetCalcs,
  addUndoRestored = addUndoRestored,
  undoAfterNormalEdit = undoAfterNormalEdit,
  sparseHoleOk = sparseHoleOk,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "cow-undo-statset", body);
      assert.deepEqual(ownValue(res, "undoAfterCow"), {
        items: 1,
        skills: 1,
        config: 1,
        spec: 1,
        tree: 1,
        specRedo: 1,
        itemsRedo: 1,
        itemsModFlag: false,
      });
      assert.equal(ownValue(res, "jewelPbUrl"), "");
      assert.equal(ownValue(res, "jewelSelId"), undefined);
      assert.equal(ownValue(res, "restoredStatSet"), 1);
      assert.equal(ownValue(res, "restoredStatSetCalcs"), 1);
      assert.equal(ownValue(res, "addUndoRestored"), true);
      assert.equal(ownValue(res, "undoAfterNormalEdit"), 2);
      assert.equal(ownValue(res, "sparseHoleOk"), true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("evaluates all >300 legal unique candidates past alphabetical position 300 when maxScan is omitted", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unique-350-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
local udb_list = {}
for i = 1, 349 do
  local title = string.format("A%03d Filler Unique", i)
  udb_list["k_" .. i] = {
    title = title,
    baseName = "Iron Ring",
    base = { name = "Iron Ring", type = "Ring" },
    raw = "Rarity: UNIQUE\\n" .. title .. "\\nIron Ring",
    _bonus = 10,
  }
end
udb_list["k_zzz"] = {
  title = "Zzz Late Alphabet Winner",
  baseName = "Iron Ring",
  base = { name = "Iron Ring", type = "Ring" },
  raw = "Rarity: UNIQUE\\nZzz Late Alphabet Winner\\nIron Ring",
  _bonus = 9999,
}
_G.launch = { main = { uniqueDB = { loading = false, list = udb_list } } }
local build = {
  itemsTab = {
    slots = { ["Ring 1"] = {} },
    IsItemValidForSlot = function(_, item, slot_name)
      return slot_name == "Ring 1" and item.base and item.base.type == "Ring"
    end,
  },
  calcsTab = {
    GetMiscCalculator = function()
      return function(arg)
        return { CombinedDPS = 1000 + ((arg.repItem and arg.repItem._bonus) or 0), TotalEHP = 5000 }
      end, { CombinedDPS = 1000, TotalEHP = 5000 }
    end,
  },
}
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return build end,
  frame = function() end,
  with_batch_gc = function(fn) return fn(function() end) end,
}
local k = dofile(${JSON.stringify(`${luaDir}/unique_rank_kernel.lua`)})
local res = k.rpc_handlers.rank_uniques_slot({ slot = "Ring 1", top = 5, evalSanctified = false })
io.stdout:write(dkjson.encode({
  scannedCount = res.scannedCount,
  topName = res.results[1] and res.results[1].name or nil,
  topDeltaDps = res.results[1] and res.results[1].deltaDps or nil,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "unique-350-scan", body);
      assert.equal(readOptionalNumber(res, "scannedCount"), 350);
      assert.equal(ownValue(res, "topName"), "Zzz Late Alphabet Winner");
      assert.equal(readOptionalNumber(res, "topDeltaDps"), 9999);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("snapshots and restores distinct configSet.input and configTab.input tables independently across normal return and injected calc error", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dehyd-cfg-targets-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
package.path = ${JSON.stringify(`${luaDir}/?.lua;`)} .. package.path
local csInput = {
  enemyIsBoss = "Pinnacle",
  onlyInConfigSet = "keep_cs",
  conflictKey = "cs_val",
  explicitFalse = false,
  usePowerCharges = false,
}
local ctInput = {
  enemyIsBoss = "None",
  onlyInConfigTab = "keep_ct",
  conflictKey = "ct_val",
  explicitFalse = false,
  ctFalse = false,
}
local fake_build = {
  configTab = {
    activeConfigSetId = 1,
    configSets = { [1] = { input = csInput } },
    input = ctInput,
    BuildModList = function() end,
  },
  itemsTab = { slots = {}, activeItemSet = {}, modFlag = false },
  calcsTab = { BuildOutput = function() end },
}
local throwOnCall = 0
local callCount = 0
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    callCount = callCount + 1
    if throwOnCall > 0 and callCount == throwOnCall then
      error("injected scenario calc failure", 0)
    end
    local dps = (csInput.enemyIsBoss == "None") and 300 or 100
    return { player = { output = { FullDPS = dps, TotalEHP = 5000 } } }
  end,
}
package.loaded.pob_host = {
  now_ms = function() return 1 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
}

local function snapshot_eq(t, expected)
  local n1, n2 = 0, 0
  for k, v in pairs(t) do
    n1 = n1 + 1
    if expected[k] ~= v then return false end
  end
  for _ in pairs(expected) do n2 = n2 + 1 end
  return n1 == n2
end

local expectedCs = {
  enemyIsBoss = "Pinnacle",
  onlyInConfigSet = "keep_cs",
  conflictKey = "cs_val",
  explicitFalse = false,
  usePowerCharges = false,
}
local expectedCt = {
  enemyIsBoss = "None",
  onlyInConfigTab = "keep_ct",
  conflictKey = "ct_val",
  explicitFalse = false,
  ctFalse = false,
}

local df = dofile(${JSON.stringify(`${luaDir}/dehydration_and_fixup.lua`)})
local res = df.rpc_handlers.eval_honest_dehydration({})
local normalCsSameRef = (fake_build.configTab.configSets[1].input == csInput)
local normalCtSameRef = (fake_build.configTab.input == ctInput)
local normalCsExact = snapshot_eq(csInput, expectedCs)
local normalCtExact = snapshot_eq(ctInput, expectedCt)

-- Now inject a calc error mid-scenario and verify BOTH tables and references are restored verbatim
callCount = 0
throwOnCall = 3
local okErr = pcall(df.rpc_handlers.eval_honest_dehydration, {})
local errCsSameRef = (fake_build.configTab.configSets[1].input == csInput)
local errCtSameRef = (fake_build.configTab.input == ctInput)
local errCsExact = snapshot_eq(csInput, expectedCs)
local errCtExact = snapshot_eq(ctInput, expectedCt)

io.stdout:write(dkjson.encode({
  normalCsSameRef = normalCsSameRef,
  normalCtSameRef = normalCtSameRef,
  normalCsExact = normalCsExact,
  normalCtExact = normalCtExact,
  okErr = okErr,
  errCsSameRef = errCsSameRef,
  errCtSameRef = errCtSameRef,
  errCsExact = errCsExact,
  errCtExact = errCtExact,
  asLoadedDps = res.scenarios.asLoaded.dps,
  fullBuffedDps = res.scenarios.fullBuffedCeiling.dps,
  rawDps = res.scenarios.Raw.dps,
  dpsInflationRatio = res.dpsInflationRatio,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "dehyd-cfg-targets", body);
      assert.equal(ownValue(res, "normalCsSameRef"), true);
      assert.equal(ownValue(res, "normalCtSameRef"), true);
      assert.equal(ownValue(res, "normalCsExact"), true);
      assert.equal(ownValue(res, "normalCtExact"), true);
      assert.equal(ownValue(res, "okErr"), false);
      assert.equal(ownValue(res, "errCsSameRef"), true);
      assert.equal(ownValue(res, "errCtSameRef"), true);
      assert.equal(ownValue(res, "errCsExact"), true);
      assert.equal(ownValue(res, "errCtExact"), true);
      assert.equal(ownValue(res, "asLoadedDps"), 100);
      assert.equal(ownValue(res, "fullBuffedDps"), 300);
      assert.equal(ownValue(res, "rawDps"), 300);
      assert.equal(ownValue(res, "dpsInflationRatio"), 1);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("restores Charm/Flask slot active flags and modFlag unconditionally when unique_rank_kernel eval errors", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unique-err-restore-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = `
_G.launch = {
  main = {
    uniqueDB = {
      loading = false,
      list = {
        k1 = {
          title = "Exploding Charm",
          baseName = "Ruby Charm",
          base = { name = "Ruby Charm", type = "Charm", charm = {} },
          raw = "Rarity: UNIQUE\\nExploding Charm\\nRuby Charm",
        },
      },
    },
  },
}
local sl = { active = false, controls = { activate = { state = false } } }
local aset = { ["Charm 1"] = { selItemId = 1, active = false } }
local build = {
  itemsTab = { slots = { ["Charm 1"] = sl }, activeItemSet = aset, modFlag = false },
  calcsTab = {
    GetMiscCalculator = function()
      return function()
        error("simulated charm calc explosion", 0)
      end, { CombinedDPS = 1000, TotalEHP = 5000 }
    end,
  },
}
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return build end,
  frame = function() end,
  with_batch_gc = function(fn) return fn(function() end) end,
}
local k = dofile(${JSON.stringify(`${luaDir}/unique_rank_kernel.lua`)})
local res = k.rpc_handlers.rank_uniques_slot({ slot = "Charm 1", top = 5, evalSanctified = false })
io.stdout:write(dkjson.encode({
  scanned = res.scannedCount,
  results = #res.results,
  slActive = sl.active,
  ctrlState = sl.controls.activate.state,
  asetActive = aset["Charm 1"].active,
  modFlag = build.itemsTab.modFlag,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "unique-err-restore", body);
      assert.equal(readOptionalNumber(res, "scanned"), 1);
      assert.equal(readOptionalNumber(res, "results"), 0);
      assert.equal(ownValue(res, "slActive"), false);
      assert.equal(ownValue(res, "ctrlState"), false);
      assert.equal(ownValue(res, "asetActive"), false);
      assert.equal(ownValue(res, "modFlag"), false);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
