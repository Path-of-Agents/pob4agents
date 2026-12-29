// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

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
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildTimelessCowHarnessLua(luaDir: string): string {
  return `
package.path = ${JSON.stringify(`${luaDir}/?.lua;`)} .. package.path

local baseJewel = {
  id = 10,
  title = "Undying Hate",
  base = { subType = "Timeless", type = "Jewel" },
  raw = "Rarity: UNIQUE\\nUndying Hate\\nTimeless Jewel\\nRadius: Very Large\\nHistoric",
  jewelData = { conqueredBy = { id = 1234, conqueror = { type = "abyss", id = 1 } }, limitDisabled = nil },
}
local strTemplate = { id = 500, dn = "Strength", isAttribute = true, sd = { "+5 to Strength" } }
local intTemplate = { id = 500, dn = "Intelligence", isAttribute = true, sd = { "+5 to Intelligence" } }
local liveAttrNode = {
  id = 500, dn = "Strength", isAttribute = true, alloc = true, allocMode = 0,
  sd = { "+5 to Strength", " ", "+3 to Tribute" },
}
local buildDependsCalls = 0
local replaceCalls = 0
local observedLimitDisabledDuringBuild = "not_called"

local spec = {
  curClassId = 7, curAscendClassId = 1, treeVersion = "1_0",
  allocMode = 0, attributeIndex = 1,
  allocNodes = { [500] = liveAttrNode, [13511] = { id = 13511, alloc = true, allocMode = 0 } },
  nodes = { [500] = liveAttrNode, [13511] = { id = 13511, alloc = true, allocMode = 0 } },
  jewels = { [13511] = 10 },
  masterySelections = {},
  hashOverrides = { [500] = strTemplate },
  tree = { nodes = { [500] = strTemplate }, sockets = { [13511] = true }, ProcessStats = function() end },
  ReplaceNode = function(self, live, target)
    replaceCalls = replaceCalls + 1
    live.dn = target.dn
    live.sd = {}
    for i = 1, #target.sd do live.sd[i] = target.sd[i] end
  end,
  BuildAllDependsAndPaths = function()
    buildDependsCalls = buildDependsCalls + 1
    observedLimitDisabledDuringBuild = baseJewel.jewelData.limitDisabled
  end,
}
local itemsTab = {
  items = { [10] = baseJewel },
  itemOrderList = { 10 },
  slots = {
    ["Jewel 13511"] = { selItemId = 10, active = true, nodeId = 13511, slotName = "Jewel 13511" },
    ["Jewel 13512"] = { selItemId = 0, active = true, nodeId = 13512, slotName = "Jewel 13512" },
  },
  activeItemSet = {
    weaponSet = 1,
    ["Jewel 13511"] = { selItemId = 10 },
    ["Jewel 13512"] = { selItemId = 0 },
  },
  PopulateSlots = function() end,
  UpdateSockets = function() end,
}
local fake_build = {
  characterLevel = 90, characterLevelAutoMode = false,
  mainSocketGroup = 1, modFlag = false, buildFlag = false,
  itemsTab = itemsTab,
  skillsTab = { socketGroupList = {} },
  configTab = { input = {} },
  spec = spec,
  treeTab = { activeSpec = 1, specList = { spec } },
  calcsTab = { input = { skill_number = 1 }, mainOutput = {} },
}

package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
  frame = function() end,
  with_batch_gc = function(fn) return fn(function() end) end,
  make_obj = function(_, raw)
    local is_timeless = type(raw) == "string" and (raw:find("Timeless Jewel", 1, true) ~= nil or raw:find("Undying Hate", 1, true) ~= nil)
    return {
      raw = raw,
      title = is_timeless and "Undying Hate" or "Rare Jewel",
      baseName = is_timeless and "Timeless Jewel" or "Ruby",
      base = { type = "Jewel", subType = is_timeless and "Timeless" or nil },
      jewelData = is_timeless and { conqueredBy = { id = 9999, conqueror = { type = "abyss", id = 1 } } } or {},
      BuildModList = function() end,
    }
  end,
}

local cow = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local snap = cow.rpc_handlers.cow_snapshot({ isolateDerivedStats = {} })

-- Case A: No-op restore when conquered live node has trailing " " + "+3 to Tribute" must NOT false-dirty.
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = false, rebuild = false })
local noopBuildCalls = buildDependsCalls
local noopReplaceCalls = replaceCalls

-- Case A2: Single-line "+3 to Tribute" trailing entry (without blank spacer) also must NOT false-dirty.
liveAttrNode.sd = { "+5 to Strength", "+3 to Tribute" }
local snapSingle = cow.rpc_handlers.cow_snapshot({ isolateDerivedStats = {} })
cow.rpc_handlers.cow_restore({ snapId = snapSingle.snapId, drop = true, rebuild = false })
local noopSingleBuildCalls = buildDependsCalls

liveAttrNode.sd = { "+5 to Strength", " ", "+3 to Tribute" }

-- Case B: Equipping 2nd Historic jewel mutates baseJewel.jewelData.limitDisabled = true;
-- cow_restore MUST restore limitDisabled = nil BEFORE BuildAllDependsAndPaths() runs.
baseJewel.jewelData.limitDisabled = true
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = false, rebuild = false })
local limitAfterRestore = baseJewel.jewelData.limitDisabled
local limitSeenByBuild = observedLimitDisabledDuringBuild
local limitTriggeredBuild = buildDependsCalls > noopSingleBuildCalls

-- Case C: Real Str -> Int attribute switch (even with +3 to Tribute appended) MUST still trigger restore.
local callsBeforeSwitch = buildDependsCalls
local replacesBeforeSwitch = replaceCalls
spec.hashOverrides[500] = intTemplate
liveAttrNode.dn = "Intelligence"
liveAttrNode.sd = { "+5 to Intelligence", " ", "+3 to Tribute" }
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = true, rebuild = false })
local switchTriggeredRestore = (buildDependsCalls > callsBeforeSwitch) and (replaceCalls > replacesBeforeSwitch)
local dnAfterSwitchRestore = liveAttrNode.dn

-- Case D: compare_slots_kernel routes Timeless Jewels through lua_cow instead of calc_func.
local calcFuncCalls = 0
local nextItemId = 100
itemsTab.AddItem = function(self, it)
  nextItemId = nextItemId + 1
  it.id = nextItemId
  self.items[it.id] = it
end
itemsTab.IsItemValidForSlot = function() return true end
itemsTab.slots["Jewel 13511"].SetSelItemId = function(self, id) self.selItemId = id end
itemsTab.slots["Jewel 13512"].SetSelItemId = function(self, id) self.selItemId = id end
fake_build.calcsTab.GetMiscCalculator = function()
  local function calc_func()
    calcFuncCalls = calcFuncCalls + 1
    return { CombinedDPS = 1200, TotalEHP = 5000, Life = 2000, Spirit = 100 }
  end
  return calc_func, { CombinedDPS = 1000, TotalEHP = 5000, Life = 2000, Spirit = 100 }
end
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    return { player = { output = { CombinedDPS = 1500, TotalEHP = 6000, Life = 2100, Spirit = 120 }, modDB = {} } }
  end,
}
package.loaded.poe2_item_skill_carry_shield = {
  snapshot_item_groups = function() return nil end,
  reconcile_after_commit = function() return nil, nil, false end,
}

local cmp = dofile(${JSON.stringify(`${luaDir}/compare_slots_kernel.lua`)})
local cmpRes = cmp.rpc_handlers.eval_compare_slots({
  entries = {
    {
      slot = "Jewel 13511",
      replacements = { { slotName = "Jewel 13511", itemText = "Rarity: RARE\\nTest Ruby\\nRuby\\n+10 to Strength" } },
    },
    {
      slot = "Jewel 13512",
      replacements = { { slotName = "Jewel 13512", itemText = "Rarity: UNIQUE\\nUndying Hate\\nTimeless Jewel\\nRadius: Very Large\\nHistoric" } },
    },
    {
      slot = "Jewel 13512",
      replacements = { { slotName = "Jewel 13512", itemText = "Rarity: RARE\\nControl Ruby\\nRuby\\n+10 to Strength" } },
    },
  },
})

io.stdout:write(dkjson.encode({
  noopBuildCalls = noopBuildCalls,
  noopReplaceCalls = noopReplaceCalls,
  noopSingleBuildCalls = noopSingleBuildCalls,
  limitAfterRestoreIsNil = (limitAfterRestore == nil),
  limitSeenByBuildIsNil = (limitSeenByBuild == nil),
  limitTriggeredBuild = limitTriggeredBuild,
  switchTriggeredRestore = switchTriggeredRestore,
  dnAfterSwitchRestore = dnAfterSwitchRestore,
  cmpModes = {
    cmpRes.results[1].evalMode,
    cmpRes.results[2].evalMode,
    cmpRes.results[3].evalMode,
  },
  calcFuncCalls = calcFuncCalls,
}), "\\n")
io.stdout:flush()
`;
}

function buildNilTitleAndTributeProvenanceHarnessLua(luaDir: string): string {
  return `
package.path = ${JSON.stringify(`${luaDir}/?.lua;`)} .. package.path

-- 1. P2-2: Symmetric Tribute provenance in cow_spec_snapshot.lua (unallocated hashOverrides nodes so allocAttrSig never masks it)
local buildDependsCalls = 0
local replaceCalls = 0
local tmplWithTribute = { id = 601, dn = "Strength", isAttribute = true, sd = { "+5 to Strength", " ", "+3 to Tribute" } }
local liveWithTribute = { id = 601, dn = "Strength", isAttribute = true, sd = { "+5 to Strength", " ", "+3 to Tribute" } }
local tmplClean = { id = 602, dn = "Dexterity", isAttribute = true, sd = { "+5 to Dexterity" } }
local liveDynamicTribute = { id = 602, dn = "Dexterity", isAttribute = true, sd = { "+5 to Dexterity", " ", "+3 to Tribute" } }
local tmplGain = { id = 603, dn = "Intelligence", isAttribute = true, sd = { "+5 to Intelligence" } }
local liveGain = { id = 603, dn = "Intelligence", isAttribute = true, sd = { "+5 to Intelligence" } }

local spec = {
  curClassId = 7, curAscendClassId = 1, treeVersion = "1_0",
  allocMode = 0, attributeIndex = 1,
  allocNodes = {},
  nodes = { [601] = liveWithTribute, [602] = liveDynamicTribute, [603] = liveGain },
  jewels = {},
  masterySelections = {},
  hashOverrides = { [601] = tmplWithTribute, [602] = tmplClean, [603] = tmplGain },
  tree = { nodes = { [601] = tmplWithTribute, [602] = tmplClean, [603] = tmplGain }, sockets = {}, ProcessStats = function() end },
  ReplaceNode = function(self, live, target)
    replaceCalls = replaceCalls + 1
    live.dn = target.dn
    live.sd = {}
    for i = 1, #target.sd do live.sd[i] = target.sd[i] end
  end,
  BuildAllDependsAndPaths = function()
    buildDependsCalls = buildDependsCalls + 1
  end,
}

-- 2. P2-1: compare_slots_kernel.lua with title == nil and only name / baseName / raw identifying Timeless Jewel
local calcFuncCalls = 0
local nextItemId = 200
local itemsTab = {
  items = {
    [21] = { id = 21, title = nil, name = "Heroic Tragedy", baseName = "Ruby", raw = "Rarity: RARE", base = { type = "Jewel" }, jewelData = {} },
    [22] = { id = 22, title = nil, name = nil, baseName = "Timeless Jewel", raw = "Rarity: RARE", base = { type = "Jewel" }, jewelData = {} },
    [23] = { id = 23, title = nil, name = nil, baseName = nil, raw = "Rarity: UNIQUE\\nUndying Hate\\nHistoric", base = { type = "Jewel" }, jewelData = {} },
    [24] = { id = 24, title = nil, name = "Plain Ruby", baseName = "Ruby", raw = "Rarity: RARE\\nPlain Ruby\\nRuby", base = { type = "Jewel" }, jewelData = {} },
  },
  itemOrderList = { 21, 22, 23, 24 },
  slots = {
    ["Jewel 1"] = { selItemId = 21, active = true, nodeId = 1, slotName = "Jewel 1", SetSelItemId = function(self, id) self.selItemId = id end },
    ["Jewel 2"] = { selItemId = 22, active = true, nodeId = 2, slotName = "Jewel 2", SetSelItemId = function(self, id) self.selItemId = id end },
    ["Jewel 3"] = { selItemId = 23, active = true, nodeId = 3, slotName = "Jewel 3", SetSelItemId = function(self, id) self.selItemId = id end },
    ["Jewel 4"] = { selItemId = 24, active = true, nodeId = 4, slotName = "Jewel 4", SetSelItemId = function(self, id) self.selItemId = id end },
  },
  activeItemSet = {
    weaponSet = 1,
    ["Jewel 1"] = { selItemId = 21 },
    ["Jewel 2"] = { selItemId = 22 },
    ["Jewel 3"] = { selItemId = 23 },
    ["Jewel 4"] = { selItemId = 24 },
  },
  PopulateSlots = function() end,
  UpdateSockets = function() end,
  IsItemValidForSlot = function() return true end,
  AddItem = function(self, it)
    nextItemId = nextItemId + 1
    it.id = nextItemId
    self.items[it.id] = it
  end,
}
local fake_build = {
  characterLevel = 90, characterLevelAutoMode = false,
  mainSocketGroup = 1, modFlag = false, buildFlag = false,
  itemsTab = itemsTab,
  skillsTab = { socketGroupList = {} },
  configTab = { input = {} },
  spec = spec,
  treeTab = { activeSpec = 1, specList = { spec } },
  calcsTab = {
    input = { skill_number = 1 },
    mainOutput = {},
    GetMiscCalculator = function()
      return function()
        calcFuncCalls = calcFuncCalls + 1
        return { CombinedDPS = 1200, TotalEHP = 5000, Life = 2000, Spirit = 100 }
      end, { CombinedDPS = 1000, TotalEHP = 5000, Life = 2000, Spirit = 100 }
    end,
  },
}

package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  get_build = function() return fake_build end,
  frame = function() end,
  with_batch_gc = function(fn) return fn(function() end) end,
  make_obj = function(_, raw)
    if raw == "CAND_NAME_ONLY" then
      return { title = nil, name = "Heroic Tragedy", baseName = "Ruby", raw = "Rarity: RARE", base = { type = "Jewel" }, jewelData = {}, BuildModList = function() end }
    elseif raw == "CAND_BASENAME_ONLY" then
      return { title = nil, name = nil, baseName = "Timeless Jewel", raw = "Rarity: RARE", base = { type = "Jewel" }, jewelData = {}, BuildModList = function() end }
    elseif raw == "CAND_RAW_ONLY" then
      return { title = nil, name = nil, baseName = nil, raw = "Rarity: UNIQUE\\nUndying Hate\\nHistoric", base = { type = "Jewel" }, jewelData = {}, BuildModList = function() end }
    end
    return { title = nil, name = "Plain Ruby", baseName = "Ruby", raw = raw, base = { type = "Jewel" }, jewelData = {}, BuildModList = function() end }
  end,
}
package.loaded["Modules.Calcs"] = {
  buildOutput = function()
    return { player = { output = { CombinedDPS = 1500, TotalEHP = 6000, Life = 2100, Spirit = 120 }, modDB = {} } }
  end,
}
package.loaded.poe2_item_skill_carry_shield = {
  snapshot_item_groups = function() return nil end,
  reconcile_after_commit = function() return nil, nil, false end,
}

local cow = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local snap = cow.rpc_handlers.cow_snapshot({ isolateDerivedStats = {} })

-- (a) & (b): Both (template+live containing +3 to Tribute) and (clean template + dynamic live +3 to Tribute) stay clean no-op.
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = false, rebuild = false })
local noopAfterBoth = buildDependsCalls
local noopReplaceAfterBoth = replaceCalls

-- (c1): Live genuinely GAINS +3 to Tribute relative to clean initial snapshot -> MUST mark dirty & restore to clean sd.
liveGain.sd = { "+5 to Intelligence", " ", "+3 to Tribute" }
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = false, rebuild = false })
local gainTriggered = buildDependsCalls > noopAfterBoth
local gainRestoredSdLen = #liveGain.sd

-- (c2): Live genuinely LOSES +3 to Tribute relative to conquered initial snapshot -> MUST mark dirty & rebuild.
local callsBeforeLoss = buildDependsCalls
local replacesBeforeLoss = replaceCalls
liveDynamicTribute.sd = { "+5 to Dexterity" }
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = true, rebuild = false })
local lossTriggered = (buildDependsCalls > callsBeforeLoss) and (replaceCalls > replacesBeforeLoss)

-- Run compare_slots_kernel across all 6 title==nil Timeless cases (3 existing + 3 candidate) + 1 plain control.
local cmp = dofile(${JSON.stringify(`${luaDir}/compare_slots_kernel.lua`)})
local cmpRes = cmp.rpc_handlers.eval_compare_slots({
  entries = {
    { slot = "Jewel 1", replacements = { { slotName = "Jewel 1", itemText = "CAND_PLAIN" } } },
    { slot = "Jewel 2", replacements = { { slotName = "Jewel 2", itemText = "CAND_PLAIN" } } },
    { slot = "Jewel 3", replacements = { { slotName = "Jewel 3", itemText = "CAND_PLAIN" } } },
    { slot = "Jewel 4", replacements = { { slotName = "Jewel 4", itemText = "CAND_NAME_ONLY" } } },
    { slot = "Jewel 4", replacements = { { slotName = "Jewel 4", itemText = "CAND_BASENAME_ONLY" } } },
    { slot = "Jewel 4", replacements = { { slotName = "Jewel 4", itemText = "CAND_RAW_ONLY" } } },
    { slot = "Jewel 4", replacements = { { slotName = "Jewel 4", itemText = "CAND_PLAIN" } } },
  },
})

local modes = {}
for i = 1, #cmpRes.results do modes[i] = cmpRes.results[i].evalMode end

io.stdout:write(dkjson.encode({
  noopAfterBoth = noopAfterBoth,
  noopReplaceAfterBoth = noopReplaceAfterBoth,
  gainTriggered = gainTriggered,
  gainRestoredSdLen = gainRestoredSdLen,
  lossTriggered = lossTriggered,
  modes = modes,
  calcFuncCalls = calcFuncCalls,
}), "\\n")
io.stdout:flush()
`;
}

describe("@pob4agents/lua-bridge Timeless Jewel CoW limitDisabled, Tribute override no-op, and compare routing", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("restores item.jewelData.limitDisabled before BuildAllDependsAndPaths, ignores +3 to Tribute in overrides_differ, and forces CoW in compare_slots_kernel", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-cow-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = buildTimelessCowHarnessLua(luaDir);
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "timeless-cow", body);
      assert.equal(ownValue(res, "noopBuildCalls"), 0);
      assert.equal(ownValue(res, "noopReplaceCalls"), 0);
      assert.equal(ownValue(res, "noopSingleBuildCalls"), 0);
      assert.equal(ownValue(res, "limitAfterRestoreIsNil"), true);
      assert.equal(ownValue(res, "limitSeenByBuildIsNil"), true);
      assert.equal(ownValue(res, "limitTriggeredBuild"), true);
      assert.equal(ownValue(res, "switchTriggeredRestore"), true);
      assert.equal(ownValue(res, "dnAfterSwitchRestore"), "Strength");
      assert.deepEqual(ownValue(res, "cmpModes"), ["lua_cow", "lua_cow", "calc_func"]);
      assert.equal(ownValue(res, "calcFuncCalls"), 1);
      assert.equal(isRecord(res), true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("handles nil item.title across name/baseName/raw in compare_slots_kernel and symmetric Tribute provenance in cow_spec_snapshot", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-p2-lua-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const body = buildNilTitleAndTributeProvenanceHarnessLua(luaDir);
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "timeless-p2", body);
      assert.equal(ownValue(res, "noopAfterBoth"), 0);
      assert.equal(ownValue(res, "noopReplaceAfterBoth"), 0);
      assert.equal(ownValue(res, "gainTriggered"), true);
      assert.equal(ownValue(res, "gainRestoredSdLen"), 1);
      assert.equal(ownValue(res, "lossTriggered"), true);
      assert.deepEqual(ownValue(res, "modes"), [
        "lua_cow",
        "lua_cow",
        "lua_cow",
        "lua_cow",
        "lua_cow",
        "lua_cow",
        "calc_func",
      ]);
      assert.equal(ownValue(res, "calcFuncCalls"), 1);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
