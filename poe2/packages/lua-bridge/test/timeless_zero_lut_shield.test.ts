// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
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

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

// Connected 1_0 passive tree paths verified against TreeData/1_0/tree.lua:
// Ranger start (50459) -> Staggering Wounds (61104) -> Jewel Socket 60735
const RANGER_TO_60735 = [
  50459, 13828, 1140, 15507, 48401, 61312, 21280, 30047, 18882, 29941, 28268, 61104, 60735,
] as const;

// Monk start (44683) -> Attribute 59538 -> 34912 -> 4664 -> 43938 -> 37688 -> 34449 -> 27834 -> 63659 -> Socket 61834
// Plus branch off 34912 -> 62496 -> 8644 -> 27417 (Mystic Brew) and branch off 11604 -> Socket 32671
const MONK_TO_61834_AND_32671 = [
  44683, 10364, 55342, 17248, 53960, 8975, 61196, 56045, 11604, 17088, 16387, 51741, 57821, 31765,
  59538, 34912, 4664, 43938, 37688, 34449, 27834, 63659, 61834, 62496, 8644, 27417, 29408, 31888,
  34300, 32671,
] as const;

const HEROIC_TRAGEDY_5998_RAW = `Rarity: UNIQUE
Heroic Tragedy
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Remembrancing 5998 songworthy deeds by the line of Olroth
Passives in radius are Conquered by the Kalguur
Historic`;

const UNDYING_HATE_8205_RAW = `Rarity: UNIQUE
Undying Hate
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Glorifying the defilement of 8205 souls in tribute to Amanamu
Passives in radius are Conquered by the Abyssals
One Conquered Notable Passive Skill becomes Grand Tribute
One Conquered Notable Passive Skill becomes Ephemeral Contact
Historic`;

function makeHeroicTragedyXml(withJewel: boolean): string {
  const jewelItem = withJewel ? `    <Item id="3">${HEROIC_TRAGEDY_5998_RAW}\n</Item>\n` : "";
  const socketXml = withJewel ? `      <Socket nodeId="60735" itemId="3"/>\n` : "";
  const slotXml = withJewel ? `      <Slot name="Jewel 60735" itemId="3"/>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="2" ascendClassId="0" nodes="${RANGER_TO_60735.join(",")}">
      <Sockets>
${socketXml}      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Bow Shot" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Bow
Shortbow
Implicits: 0
Adds 10 to 20 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Test Robe
Tattered Robe
Implicits: 0
+100 to maximum Energy Shield
</Item>
${jewelItem}    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
${slotXml}    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function makeUndyingHateXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="0" nodes="${MONK_TO_61834_AND_32671.join(",")}">
      <Overrides>
        <AttributeOverride strNodes="59538" dexNodes="" intNodes=""/>
      </Overrides>
      <Sockets>
        <Socket nodeId="61834" itemId="3"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Quarterstaff Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Staff
Wrapped Quarterstaff
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Test Garb
Expert Waxed Jacket
Implicits: 0
+80 to maximum Life
</Item>
    <Item id="3">${UNDYING_HATE_8205_RAW}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Jewel 61834" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function readNum(res: Readonly<Record<string, unknown>>, key: string): number {
  const bag = isRecord(res.stats) ? res.stats : res;
  const v = ownValue(bag, key);
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function readNodeOverride(
  treeState: Readonly<Record<string, unknown>>,
  nodeId: number,
): Readonly<Record<string, unknown>> | null {
  const overrides = ownValue(treeState, "overrides");
  if (!isRecord(overrides)) return null;
  const entry = ownValue(overrides, String(nodeId));
  return isRecord(entry) ? entry : null;
}

function readStringArray(rec: Readonly<Record<string, unknown>>, key: string): string[] {
  const v = ownValue(rec, key);
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

function buildAutoRetireHarnessLua(luaDir: string): string {
  return `
_G.data = {}
local nativeParseCalls = 0
local nativeParseMod = function(line)
  nativeParseCalls = nativeParseCalls + 1
  if type(line) == "string" and line:lower():match("^one conquered notable passive skill becomes (.+)$") then
    return { { name = "ConqueredNotableOverride", type = "LIST", value = "grand tribute" } }, nil
  end
  return nil, nil
end
_G.modLib = {
  parseMod = nativeParseMod,
  parseModCache = {},
  createMod = function(name, typ, val) return { name = name, type = typ, value = val } end,
}
local origBuildDepends = function() return "native" end
local incompleteTree = {
  treeVersion = "1_0",
  legion = {
    nodes = { [1] = { id = "abyss_notable_1", dn = "N1" } },
  },
  ProcessStats = function(_self, nd) nd.modList = nd.modList or {} end,
}
local nativeTree = {
  treeVersion = "1_0",
  legion = {
    nodes = { [1] = { id = "abyss_notable_1", dn = "N1" } },
    nodesById = { abyss_notable_1 = { id = "abyss_notable_1", dn = "N1" }, AbyssJewelHistoricOverrideNotable_T_T_11 = { id = "AbyssJewelHistoricOverrideNotable_T_T_11", dn = "Grand Tribute" } },
    overrides = { { id = "AbyssJewelHistoricOverrideNotable_T_T_11", dn = "Grand Tribute" } },
    overrideIdsByName = { ["grand tribute"] = "AbyssJewelHistoricOverrideNotable_T_T_11" },
  },
}
_G.PassiveSpecClass = { BuildAllDependsAndPaths = origBuildDepends }
local currentTree = nil
local TJ = dofile(${JSON.stringify(`${luaDir}/poe2_timeless_shield.lua`)})
local sh = TJ.create(nil, { get_build = function() return currentTree and { spec = { tree = currentTree } } or nil end })

-- Step 1: Boot with active_tree == nil -> Layer B must NOT permanently retire!
sh.ensure_hooks()
local diagStep1 = sh.get_diagnostics()

-- Step 2: Load tree WITHOUT legion.overrides -> Layer B must activate and inject 25 overrides!
currentTree = incompleteTree
sh.ensure_hooks()
local diagStep2 = sh.get_diagnostics()
local step2InjectedCount = #(incompleteTree.legion.overrides or {})

-- Step 3: Load tree WITH native legion.overrides + overrideIdsByName -> Layer B must retire cleanly!
currentTree = nativeTree
sh.ensure_hooks()
local diagStep3 = sh.get_diagnostics()
local specRet = _G.PassiveSpecClass.BuildAllDependsAndPaths({})

-- Also verify fresh instance directly on nativeTree keeps PassiveSpecClass untouched.
_G.PassiveSpecClass = { BuildAllDependsAndPaths = origBuildDepends }
local shFresh = TJ.create(nil, { get_build = function() return { spec = { tree = nativeTree } } end })
shFresh.ensure_hooks()
local diagFresh = shFresh.get_diagnostics()

io.stdout:write(dkjson.encode({
  step1Retired = diagStep1.layerB.retired,
  step1Reason = diagStep1.layerB.reason,
  step2Active = diagStep2.layerB.active,
  step2Retired = diagStep2.layerB.retired,
  step2InjectedCount = step2InjectedCount,
  step3Retired = diagStep3.layerB.retired,
  step3Active = diagStep3.layerB.active,
  step3Reason = diagStep3.layerB.reason,
  step3SpecPassThrough = (specRet == "native"),
  layerAActive = diagFresh.layerA.active,
  layerBRetired = diagFresh.layerB.retired,
  layerBActive = diagFresh.layerB.active,
  layerBReason = diagFresh.layerB.reason,
  modParserUnchanged = (_G.modLib.parseMod == nativeParseMod),
  specUnchanged = (_G.PassiveSpecClass.BuildAllDependsAndPaths == origBuildDepends),
  hasReadLUT = (type(_G.data.readLUT) == "function"),
  hasReadOverrideLUT = (type(_G.data.readOverrideLUT) == "function"),
}), "\\n")
io.stdout:flush()
`;
}

function buildGuardFailClosedHarnessLua(luaDir: string): string {
  return `
_G.data = {}
local TJ = dofile(${JSON.stringify(`${luaDir}/poe2_timeless_shield.lua`)})
local TD = TJ.DATA

-- 1. Build a valid 1_0 tree mock, then mutate version to 1_1 and a second copy with shifted jewelSlots
local function makeValidTree()
  local sockets, nodes, jewelSlots = {}, {}, {}
  for sid, meta in pairs(TD.SOCKETS) do
    sockets[sid] = { id = sid, type = "Socket" }
    nodes[sid] = { id = sid, type = "Socket" }
    jewelSlots[meta.slot + 1] = sid
    for i = 1, #meta.candidates do
      local cid = meta.candidates[i]
      nodes[cid] = { id = cid, type = "Notable" }
    end
  end
  return { treeVersion = "1_0", sockets = sockets, nodes = nodes, jewelSlots = jewelSlots }
end

local activeTree = makeValidTree()
local sh = TJ.create(nil, { get_build = function() return { spec = { tree = activeTree } } end })
sh.ensure_hooks()

local validOk = sh.validate_tree(activeTree)
local validLut = data.readLUT(5998, 60735, 61104, 6)
local validWarnNil = (_G.__pob2_timeless_guard_warning == nil)

-- Case A: mutate treeVersion in place on SAME activeTree table (1_0 -> 1_1 -> 1_0) to verify cache invalidation
activeTree.treeVersion = "1_1"
local v11Ok, v11Reason = sh.validate_tree(activeTree)
local v11Lut = data.readLUT(5998, 60735, 61104, 6)
local v11Ovr = data.readOverrideLUT(8205, 61834, "AbyssJewelHistoricOverrideNotable_T_T_11", nil, 7)
local v11Warn = _G.__pob2_timeless_guard_warning

-- Restore SAME table back to 1_0 -> cache must invalidate and pass again!
activeTree.treeVersion = "1_0"
local recoverOk = sh.validate_tree(activeTree)
local recoverLut = data.readLUT(5998, 60735, 61104, 6)
local recoverWarnNil = (_G.__pob2_timeless_guard_warning == nil)

-- Case B: mutate jewelSlots in place on SAME activeTree table -> fail closed, then restore
local origSlot5 = activeTree.jewelSlots[5]
activeTree.jewelSlots[5] = 99999
local shiftOk, shiftReason = sh.validate_tree(activeTree)
local shiftLut = data.readLUT(5998, 60735, 61104, 6)
local shiftWarn = _G.__pob2_timeless_guard_warning
activeTree.jewelSlots[5] = origSlot5
local shiftRecoverOk = sh.validate_tree(activeTree)

-- Case C (P3-2): readLUTPool shallow copy immutability
local pool7a = data.readLUTPool(7)
local origPoolFirst = pool7a[1]
pool7a[1] = "MUTATED_SENTINEL"
local pool7b = data.readLUTPool(7)
local poolCopySafe = (pool7b[1] == origPoolFirst and TD.POOLS[7][1] == origPoolFirst)

-- Case D (P3-1): unmapped socket diagnostics (known empty-region 17788 vs unknown 999999, deduped by socketId+op+jewelType)
local emptyRes = data.readLUT(8205, 17788, 63659, 7)
local warnsAfterEmpty = #sh.get_warnings()
local unknownRes = data.readLUT(8205, 999999, 63659, 7)
local _dupUnknown7 = data.readLUT(8205, 999999, 63659, 7)
local _unknown6 = data.readLUT(5998, 999999, 61104, 6)
local warnsAfterUnknown = sh.get_warnings()
local diagNow = sh.get_diagnostics()

-- Case E (P1): verify poe2_shields.attach_diagnostics("get_tree_state", ...) attaches engineWarnings on drifted tree
_G.__POB_LUA_DIR = ${JSON.stringify(luaDir)}
package.loaded["pob_host"] = {
  get_build = function() return { spec = { tree = activeTree, nodes = {} } } end,
  now_ms = function() return 0 end,
}
local SH = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
SH.ensure_hooks()
activeTree.treeVersion = "1_1"
data.readLUT(5998, 60735, 61104, 6)
local attachedState = SH.attach_diagnostics("get_tree_state", { overrides = {} })
local attachedHasDriftWarn = false
for _, w in ipairs(attachedState.engineWarnings or {}) do
  if type(w) == "table" and w.code == "timeless_tree_fingerprint_mismatch" then
    attachedHasDriftWarn = true
  end
end

io.stdout:write(dkjson.encode({
  validOk = validOk,
  validLut = validLut,
  validWarnNil = validWarnNil,
  v11Ok = v11Ok,
  v11Reason = v11Reason,
  v11LutIsNil = (v11Lut == nil),
  v11OvrIsNil = (v11Ovr == nil),
  v11WarnCode = v11Warn and v11Warn.code or nil,
  recoverOk = recoverOk,
  recoverLut = recoverLut,
  recoverWarnNil = recoverWarnNil,
  shiftOk = shiftOk,
  shiftReason = shiftReason,
  shiftLutIsNil = (shiftLut == nil),
  shiftWarnCode = shiftWarn and shiftWarn.code or nil,
  shiftRecoverOk = shiftRecoverOk,
  poolCopySafe = poolCopySafe,
  emptyResIsNil = (emptyRes == nil),
  warnsAfterEmpty = warnsAfterEmpty,
  unknownResIsNil = (unknownRes == nil),
  unknownWarnCode = warnsAfterUnknown[1] and warnsAfterUnknown[1].code or nil,
  unmappedCount = #(diagNow.unmappedSockets or {}),
  emptyKnownFlag = diagNow.unmappedSockets and diagNow.unmappedSockets[1] and diagNow.unmappedSockets[1].knownEmptyRegion or false,
  unknownKnownFlag = diagNow.unmappedSockets and diagNow.unmappedSockets[2] and diagNow.unmappedSockets[2].knownEmptyRegion or false,
  attachedHasDriftWarn = attachedHasDriftWarn,
}), "\\n")
io.stdout:flush()
`;
}

function buildDesecratedAndIdempotencyHarnessLua(luaDir: string): string {
  return `
local TJ = dofile(${JSON.stringify(`${luaDir}/poe2_timeless_shield.lua`)})
local TD = TJ.DATA
_G.data = {}
_G.modLib = {
  parseMod = function() return nil, nil end,
  parseModCache = {},
  createMod = function(name, typ, val) return { name = name, type = typ, value = val } end,
}

-- Minimal PassiveTree + PassiveSpec mock verifying desecratedNodes + repeated BuildAllDependsAndPaths idempotency
local sockets, treeNodes, jewelSlots = {}, {}, {}
for sid, meta in pairs(TD.SOCKETS) do
  sockets[sid] = { id = sid, type = "Socket" }
  treeNodes[sid] = { id = sid, type = "Socket" }
  jewelSlots[meta.slot + 1] = sid
  for i = 1, #meta.candidates do
    local cid = meta.candidates[i]
    treeNodes[cid] = { id = cid, type = "Notable", dn = "Orig_" .. cid, sd = { "+10% Damage" }, modList = {} }
  end
end
treeNodes[59538] = { id = 59538, type = "Normal", isAttribute = true, dn = "Attribute", sd = { "+5 to any Attribute" }, modList = {} }

local attrTemplate = { id = 59538, type = "Normal", isAttribute = true, dn = "Strength", sd = { "+5 to Strength" }, modList = {} }
local tree = {
  treeVersion = "1_0",
  sockets = sockets,
  nodes = treeNodes,
  jewelSlots = jewelSlots,
  legion = { nodes = { [1] = { id = "abyss_notable_27", dn = "Mystic Brew", sd = { "3% increased Flask Effect Duration per 25 Tribute" }, modList = {} } } },
  ProcessStats = function(_self, nd) nd.modList = nd.modList or {} end,
}

local cb = { id = 8205, conqueror = { type = "abyss", id = 1 } }
local item = {
  id = 3, type = "Jewel", jewelRadiusIndex = 4,
  jewelData = { conqueredBy = cb, conqueredNotableOverrides = { "grand tribute", "ephemeral contact" } },
}
local inRad = { [63659] = true, [37688] = true, [27417] = true, [59538] = true }
local specNodes = {
  [61834] = { id = 61834, type = "Socket", alloc = true, dn = "Jewel Socket", nodesInRadius = { [4] = inRad } },
  [63659] = { id = 63659, type = "Notable", alloc = true, dn = "Clever Construction", sd = { "orig" } },
  [37688] = { id = 37688, type = "Notable", alloc = true, dn = "Devastating Devices", sd = { "orig" } },
  [27417] = { id = 27417, type = "Notable", alloc = false, dn = "Explosives Expert", sd = { "orig" } },
  [52245] = { id = 52245, type = "Notable", alloc = true, dn = "FutureUnknownOrig", sd = { "orig" } },
  [59538] = { id = 59538, type = "Normal", isAttribute = true, alloc = true, dn = "Strength", sd = { "+5 to Strength" } },
}

_G.ItemClass = {
  BuildModListForSlotNum = function(_self, _base, _slot)
    return {
      List = function(_ml, _cfg, name)
        if name == "ConqueredNotableOverride" then
          return { "grand tribute", { value = "ephemeral contact" } }
        end
        return {}
      end,
    }
  end,
}

_G.PassiveSpecClass = {
  ReplaceNode = function(_self, old, newNode)
    old.dn = newNode.dn
    old.sd = newNode.sd
    old.modList = newNode.modList
  end,
  ReconnectNodeToClassStart = function() end,
  BuildAllDependsAndPaths = function(self)
    -- Mirrors v0.28.1 PassiveSpec: reset from tree/hashOverrides, mark conqueredBy, add +3 to Tribute once via fresh table
    for id, nd in pairs(self.nodes) do
      nd.conqueredBy = nil
      if tree.nodes[id] then self:ReplaceNode(nd, tree.nodes[id]) end
      if inRad[id] then nd.conqueredBy = cb end
    end
    -- Simulate an unknown future 3rd conqueror type on 52245 (must NOT default to jewel_type=7)
    self.nodes[52245].conqueredBy = { id = 8205, conqueror = { type = "future_third", id = 99 } }
    self.nodes[52245].conqueredSocket = 61834
    self:ReplaceNode(self.nodes[59538], attrTemplate)
    local newSd = {}
    for i = 1, #self.nodes[59538].sd do newSd[i] = self.nodes[59538].sd[i] end
    newSd[#newSd + 1] = " "
    newSd[#newSd + 1] = "+3 to Tribute"
    self.nodes[59538].sd = newSd
  end,
}

local spec = setmetatable({
  tree = tree,
  nodes = specNodes,
  allocNodes = { [61834] = specNodes[61834], [63659] = specNodes[63659], [37688] = specNodes[37688], [52245] = specNodes[52245], [59538] = specNodes[59538] },
  jewels = { [61834] = 3 },
  build = { itemsTab = { items = { [3] = item } } },
}, { __index = _G.PassiveSpecClass })

local sh = TJ.create(nil, { get_build = function() return { spec = spec } end })
sh.ensure_hooks()

-- P3-5: verify ItemClass:BuildModListForSlotNum handles both string and { value = string } in modList:List
local probeJewel = setmetatable({ type = "Jewel", jewelData = {} }, { __index = _G.ItemClass })
probeJewel:BuildModListForSlotNum({}, 1)

spec:BuildAllDependsAndPaths()
spec:BuildAllDependsAndPaths()
spec:BuildAllDependsAndPaths()

-- P1: verify attach_diagnostics enriches string & numeric keys, backfills allocated socket/notable, never fabricates unallocated 27417
local mockState = {
  overrides = {
    ["63659"] = { why = "conquered", name = "Grand Tribute" },
    [37688] = { why = "conquered", name = "Ephemeral Contact" },
  },
}
sh.attach_diagnostics("get_tree_state", mockState)

local tributeLines = 0
for _, line in ipairs(spec.nodes[59538].sd or {}) do
  if line:find("+3 to Tribute", 1, true) then tributeLines = tributeLines + 1 end
end

io.stdout:write(dkjson.encode({
  n63659 = spec.nodes[63659].dn,
  n37688 = spec.nodes[37688].dn,
  n27417 = spec.nodes[27417].dn,
  n52245UnknownKeptOrig = (spec.nodes[52245].dn == "Orig_52245"),
  desecrated63659 = (spec.desecratedNodes[63659] == spec.nodes[63659]),
  desecrated37688 = (spec.desecratedNodes[37688] == spec.nodes[37688]),
  desecrated27417 = (spec.desecratedNodes[27417] ~= nil),
  socketConquerorType = spec.nodes[61834].conquerorType,
  tributeLinesAfter3Calls = tributeLines,
  attrBaseKept = (spec.nodes[59538].sd[1] == "+5 to Strength"),
  itemListOverridesCount = #(probeJewel.jewelData.conqueredNotableOverrides or {}),
  itemListOverride2 = probeJewel.jewelData.conqueredNotableOverrides and probeJewel.jewelData.conqueredNotableOverrides[2] or nil,
  diag63659Desec = mockState.overrides["63659"].desecrated == true,
  diag63659Orig = mockState.overrides["63659"].originalName,
  diag37688Desec = mockState.overrides[37688].desecrated == true,
  diag61834SocketType = mockState.overrides["61834"] and mockState.overrides["61834"].conquerorType or nil,
  diag27417NotFabricated = (mockState.overrides["27417"] == nil),
}), "\\n")
io.stdout:flush()
`;
}

describe("PoE2 Zero-LUT TinyMT32 Timeless Jewel shield", () => {
  it("resolves Heroic Tragedy 5998 in socket 60735 to Natural Energies with live ES and Lightning Resist changes", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-ht-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_ht_live",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeHeroicTragedyXml(false)), mode: "replace" },
        30_000,
      );
      const baseStats = await client.call("get_stats", {}, 15_000);
      const baseEs = readNum(baseStats, "EnergyShield");
      const baseLightRes = readNum(baseStats, "LightningResist");

      await client.call(
        "import_code",
        { code: xmlToShareCode(makeHeroicTragedyXml(true)), mode: "replace" },
        30_000,
      );
      const htTree = await client.call("get_tree_state", {}, 15_000);
      const n61104 = readNodeOverride(htTree, 61104);
      const s60735 = readNodeOverride(htTree, 60735);
      assert.ok(n61104 !== null, "node 61104 (Staggering Wounds) must appear in overrides");
      assert.equal(ownValue(n61104, "why"), "conquered");
      assert.equal(ownValue(n61104, "name"), "Natural Energies");
      assert.equal(ownValue(n61104, "conquerorType"), "kalguur");
      assert.equal(ownValue(n61104, "originalName"), "Staggering Wounds");
      assert.equal(ownValue(n61104, "nodeType"), "Notable");
      assert.ok(s60735 !== null && ownValue(s60735, "conquerorType") === "kalguur");
      assert.equal(ownValue(s60735, "nodeType"), "Socket");

      const htStats = await client.call("get_stats", {}, 15_000);
      const htEs = readNum(htStats, "EnergyShield");
      const htLightRes = readNum(htStats, "LightningResist");
      assert.equal(
        htLightRes - baseLightRes,
        10,
        `Natural Energies must add +10% Lightning Resistance (base=${baseLightRes}, after=${htLightRes})`,
      );
      assert.ok(
        htEs > baseEs,
        `Natural Energies 40% increased ES must raise EnergyShield (base=${baseEs}, after=${htEs})`,
      );

      const diag = await client.call("get_engine_diagnostics", {}, 15_000);
      const tjDiag = ownValue(diag, "timelessZeroLutShield");
      assert.ok(isRecord(tjDiag), "diagnostics must report timelessZeroLutShield");
      const layerA = ownValue(tjDiag, "layerA");
      const layerB = ownValue(tjDiag, "layerB");
      assert.ok(isRecord(layerA) && ownValue(layerA, "active") === true);
      assert.ok(isRecord(layerB) && ownValue(layerB, "active") === true);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("resolves Undying Hate 8205 overrides, Tribute, honest red-text exposure, and exact CoW restore after 2nd Historic jewel", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-uh-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_uh_live",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeUndyingHateXml()), mode: "replace" },
        30_000,
      );
      const treeState = await client.call("get_tree_state", {}, 15_000);
      const n63659 = readNodeOverride(treeState, 63659);
      const n37688 = readNodeOverride(treeState, 37688);
      const n27417 = readNodeOverride(treeState, 27417);
      const n59538 = readNodeOverride(treeState, 59538);
      const s61834 = readNodeOverride(treeState, 61834);
      assert.ok(n63659 !== null && ownValue(n63659, "name") === "Grand Tribute");
      assert.equal(ownValue(n63659, "conquerorType"), "abyss");
      assert.equal(ownValue(n63659, "desecrated"), true);
      assert.equal(ownValue(n63659, "originalName"), "Clever Construction");
      assert.equal(ownValue(n63659, "nodeType"), "Notable");
      assert.ok(n37688 !== null && ownValue(n37688, "name") === "Ephemeral Contact");
      assert.equal(ownValue(n37688, "conquerorType"), "abyss");
      assert.equal(ownValue(n37688, "desecrated"), true);
      assert.equal(ownValue(n37688, "originalName"), "Devastating Devices");
      assert.ok(n27417 !== null && ownValue(n27417, "name") === "Mystic Brew");
      assert.equal(ownValue(n27417, "conquerorType"), "abyss");
      assert.equal(ownValue(n27417, "desecrated"), undefined);
      assert.equal(ownValue(n27417, "originalName"), "Explosives Expert");
      assert.ok(s61834 !== null && ownValue(s61834, "conquerorType") === "abyss");
      assert.equal(ownValue(s61834, "nodeType"), "Socket");
      assert.ok(n59538 !== null, "conquered attribute node 59538 must be present");
      const attrStats = readStringArray(n59538, "stats");
      assert.ok(
        attrStats.some((s) => s.includes("+5 to Strength")),
        `attribute node 59538 must preserve +5 to Strength, got ${JSON.stringify(attrStats)}`,
      );
      assert.equal(
        attrStats.filter((s) => s.includes("+3 to Tribute")).length,
        1,
        `attribute node 59538 must have exactly one +3 to Tribute line, got ${JSON.stringify(attrStats)}`,
      );

      const baseStats = await client.call("get_stats", {}, 15_000);
      const baseTribute = readNum(baseStats, "Tribute");
      const baseDps = readNum(baseStats, "CombinedDPS");
      const baseEhp = readNum(baseStats, "TotalEHP");
      assert.equal(baseTribute, 38, `expected exact 38 Tribute (1x3 + 7x5), got ${baseTribute}`);

      // Honest red-text boundary: unparsed "if you have at least 100 Tribute" lines must stay exposed
      const redProbe = await client.call("red_text_probe", {}, 15_000);
      const redJson = JSON.stringify(redProbe);
      assert.ok(
        redJson.includes("if you have at least 100 Tribute"),
        "red_text_probe must transparently expose unparsed 100 Tribute condition",
      );

      // CoW snapshot -> equip 2nd Historic jewel into socket 32671 (triggers Historic limitDisabled)
      // and replace socket 61834 with Heroic Tragedy (disrupting Tribute & overrides) -> cow_restore -> exact match
      const snap = await client.call("cow_snapshot", { isolateDerivedStats: ["Tribute"] }, 15_000);
      const snapIdRaw = ownValue(snap, "snapId");
      assert.equal(typeof snapIdRaw, "string");
      const snapId = typeof snapIdRaw === "string" ? snapIdRaw : "";

      await client.call(
        "add_item",
        { raw: HEROIC_TRAGEDY_5998_RAW, slotName: "Jewel 32671" },
        15_000,
      );
      await client.call(
        "add_item",
        { raw: HEROIC_TRAGEDY_5998_RAW, slotName: "Jewel 61834" },
        15_000,
      );
      const midStats = await client.call("get_stats", {}, 15_000);
      const midTribute = readNum(midStats, "Tribute");
      assert.equal(
        midTribute,
        0,
        "replacing Undying Hate with 2nd Historic jewel must drop Tribute -> 0",
      );
      const midTree = await client.call("get_tree_state", {}, 15_000);
      const mid63659 = readNodeOverride(midTree, 63659);
      assert.ok(
        mid63659 === null || ownValue(mid63659, "name") !== "Grand Tribute",
        "Grand Tribute override must not persist after replacing Undying Hate",
      );

      await client.call(
        "cow_restore",
        { snapId, clearDerivedStats: ["Tribute"], drop: true },
        15_000,
      );
      const restoredStats = await client.call("get_stats", {}, 15_000);
      const restoredTree = await client.call("get_tree_state", {}, 15_000);
      assert.equal(readNum(restoredStats, "Tribute"), baseTribute);
      assert.equal(readNum(restoredStats, "CombinedDPS"), baseDps);
      assert.equal(readNum(restoredStats, "TotalEHP"), baseEhp);
      const r63659 = readNodeOverride(restoredTree, 63659);
      const r37688 = readNodeOverride(restoredTree, 37688);
      const r27417 = readNodeOverride(restoredTree, 27417);
      assert.ok(r63659 !== null && ownValue(r63659, "name") === "Grand Tribute");
      assert.ok(r37688 !== null && ownValue(r37688, "name") === "Ephemeral Contact");
      assert.ok(r27417 !== null && ownValue(r27417, "name") === "Mystic Brew");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("retires Layer B cleanly when upstream PR #3194 symbols exist, fails closed on tree-version or socket-order drift, and keeps repeated BuildAllDependsAndPaths idempotent", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-unit-lua-"));
    try {
      const luaDir = locatePoe2Assets().luaDir.replaceAll("\\", "/");

      const retireRes = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "timeless-auto-retire",
        buildAutoRetireHarnessLua(luaDir),
      );
      assert.equal(ownValue(retireRes, "step1Retired"), false);
      assert.equal(ownValue(retireRes, "step1Reason"), "awaiting_tree_probe");
      assert.equal(ownValue(retireRes, "step2Active"), true);
      assert.equal(ownValue(retireRes, "step2Retired"), false);
      assert.equal(ownValue(retireRes, "step2InjectedCount"), 25);
      assert.equal(ownValue(retireRes, "step3Retired"), true);
      assert.equal(ownValue(retireRes, "step3Active"), false);
      assert.equal(ownValue(retireRes, "step3Reason"), "upstream_pr3194_native");
      assert.equal(ownValue(retireRes, "step3SpecPassThrough"), true);
      assert.equal(ownValue(retireRes, "layerAActive"), true);
      assert.equal(ownValue(retireRes, "layerBRetired"), true);
      assert.equal(ownValue(retireRes, "layerBActive"), false);
      assert.equal(ownValue(retireRes, "layerBReason"), "upstream_pr3194_native");
      assert.equal(ownValue(retireRes, "modParserUnchanged"), true);
      assert.equal(ownValue(retireRes, "specUnchanged"), true);
      assert.equal(ownValue(retireRes, "hasReadLUT"), true);
      assert.equal(ownValue(retireRes, "hasReadOverrideLUT"), true);

      const guardRes = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "timeless-guard",
        buildGuardFailClosedHarnessLua(luaDir),
      );
      assert.equal(ownValue(guardRes, "validOk"), true);
      assert.equal(ownValue(guardRes, "validLut"), "kalguur_notable35");
      assert.equal(ownValue(guardRes, "validWarnNil"), true);
      assert.equal(ownValue(guardRes, "v11Ok"), false);
      assert.equal(ownValue(guardRes, "v11Reason"), "tree_version_mismatch");
      assert.equal(ownValue(guardRes, "v11LutIsNil"), true);
      assert.equal(ownValue(guardRes, "v11OvrIsNil"), true);
      assert.equal(ownValue(guardRes, "v11WarnCode"), "timeless_tree_fingerprint_mismatch");
      assert.equal(ownValue(guardRes, "recoverOk"), true);
      assert.equal(ownValue(guardRes, "recoverLut"), "kalguur_notable35");
      assert.equal(ownValue(guardRes, "recoverWarnNil"), true);
      assert.equal(ownValue(guardRes, "shiftOk"), false);
      assert.equal(ownValue(guardRes, "shiftReason"), "jewel_slot_order_mismatch");
      assert.equal(ownValue(guardRes, "shiftLutIsNil"), true);
      assert.equal(ownValue(guardRes, "shiftWarnCode"), "timeless_tree_fingerprint_mismatch");
      assert.equal(ownValue(guardRes, "shiftRecoverOk"), true);
      assert.equal(ownValue(guardRes, "poolCopySafe"), true);
      assert.equal(ownValue(guardRes, "emptyResIsNil"), true);
      assert.equal(ownValue(guardRes, "warnsAfterEmpty"), 0);
      assert.equal(ownValue(guardRes, "unknownResIsNil"), true);
      assert.equal(ownValue(guardRes, "unknownWarnCode"), "timeless_unmapped_socket");
      assert.equal(ownValue(guardRes, "unmappedCount"), 3);
      assert.equal(ownValue(guardRes, "emptyKnownFlag"), true);
      assert.equal(ownValue(guardRes, "unknownKnownFlag"), false);
      assert.equal(ownValue(guardRes, "attachedHasDriftWarn"), true);

      const idemRes = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "timeless-idem",
        buildDesecratedAndIdempotencyHarnessLua(luaDir),
      );
      assert.equal(ownValue(idemRes, "n63659"), "Grand Tribute");
      assert.equal(ownValue(idemRes, "n37688"), "Ephemeral Contact");
      assert.equal(ownValue(idemRes, "n27417"), "Mystic Brew");
      assert.equal(ownValue(idemRes, "n52245UnknownKeptOrig"), true);
      assert.equal(ownValue(idemRes, "desecrated63659"), true);
      assert.equal(ownValue(idemRes, "desecrated37688"), true);
      assert.equal(ownValue(idemRes, "desecrated27417"), false);
      assert.equal(ownValue(idemRes, "socketConquerorType"), "abyss");
      assert.equal(ownValue(idemRes, "tributeLinesAfter3Calls"), 1);
      assert.equal(ownValue(idemRes, "attrBaseKept"), true);
      assert.equal(ownValue(idemRes, "itemListOverridesCount"), 2);
      assert.equal(ownValue(idemRes, "itemListOverride2"), "ephemeral contact");
      assert.equal(ownValue(idemRes, "diag63659Desec"), true);
      assert.equal(ownValue(idemRes, "diag63659Orig"), "Orig_63659");
      assert.equal(ownValue(idemRes, "diag37688Desec"), true);
      assert.equal(ownValue(idemRes, "diag61834SocketType"), "abyss");
      assert.equal(ownValue(idemRes, "diag27417NotFabricated"), true);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
