// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, isUnknownArray, ownValue } from "@pob4agents/core";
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

function buildTimelostMockCoreLua(): string {
  return `
local function make_list()
  local list = {}
  function list:NewMod(name, mod_type, value, source)
    self[#self + 1] = { name = name, type = mod_type, value = value, source = source }
  end
  function list:AddList(other)
    if type(other) ~= "table" then return end
    for i = 1, #other do self[#self + 1] = other[i] end
  end
  function list:CopyList(other)
    if type(other) ~= "table" then return end
    for i = 1, #other do
      local cp = {}
      for k, v in pairs(other[i]) do cp[k] = v end
      self[#self + 1] = cp
    end
  end
  function list:Sum(mod_type, _cfg, name)
    local total = 0
    for i = 1, #self do
      local m = self[i]
      if type(m) == "table" and m.type == mod_type and m.name == name and type(m.value) == "number" then
        total = total + m.value
      end
    end
    return total
  end
  function list:Reset()
    for i = #self, 1, -1 do self[i] = nil end
  end
  return list
end

local function make_timelost_core(env, node, out, inc_small)
  local mode_cache = _G.GlobalCache.cachedData[env.mode]
  if #env.radiusJewelList > 0 and not mode_cache.radiusJewelData then
    local rjd = {}
    mode_cache.radiusJewelData = rjd
    for _, rad in pairs(env.radiusJewelList) do
      if not rjd[rad.nodeId] then
        rjd[rad.nodeId] = {
          hash = rad.jewelHash,
          smallModList = make_list(),
          attributeModList = make_list(),
          notableModList = make_list(),
        }
      end
      rad.func({ type = "Normal", isAttribute = false }, rjd[rad.nodeId].smallModList, rad.data)
      rad.func({ type = "Normal", isAttribute = true }, rjd[rad.nodeId].attributeModList, rad.data)
      rad.func({ type = "Notable", isAttribute = false }, rjd[rad.nodeId].notableModList, rad.data)
    end
  end
  out:AddList(node.modList)
  -- Upstream bug: breaks after first matching Time-Lost socket.
  for _, rad in pairs(env.radiusJewelList) do
    if rad.type == "Other" and rad.nodes[node.id] then
      local cache = mode_cache.radiusJewelData and mode_cache.radiusJewelData[rad.nodeId]
      if cache then
        if node.type == "Normal" and not node.isAttribute then
          out:CopyList(cache.smallModList)
        elseif node.type == "Notable" then
          out:CopyList(cache.notableModList)
        end
        break
      end
    end
  end
  if type(inc_small) == "number" and inc_small > 0 and node.type == "Normal" then
    local mult = 1 + inc_small / 100
    for i = 1, #out do
      if type(out[i].value) == "number" then out[i].value = out[i].value * mult end
    end
  end
  return out
end
`;
}

function buildTimelostDualAbiLua(luaDir: string): string {
  return `${buildTimelostMockCoreLua()}
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return nil end,
}

local TL = dofile(${JSON.stringify(`${luaDir}/poe2_timelost_overlap_shield.lua`)})

local function make_env_and_node(mode_name)
  local node = { id = 1001, type = "Normal", isAttribute = false, allocMode = 0, modList = make_list() }
  node.modList:NewMod("AttackSpeed", "INC", 2, "Tree:1001")
  local covered = { [1001] = node }
  local function mk_rad(sock_id, val, hash)
    return {
      type = "Other", nodeId = sock_id, jewelHash = hash,
      item = { baseName = "Time-Lost Emerald" },
      nodes = covered, data = {},
      func = function(n, out)
        if n.type == "Normal" and not n.isAttribute then
          out:NewMod("AttackSpeed", "INC", val, "Tree:" .. sock_id)
        end
      end,
    }
  end
  local env = {
    mode = mode_name,
    allocNodes = covered,
    explodeSources = {},
    radiusJewelList = { mk_rad(5001, 3, "h1"), mk_rad(5002, 5, "h2") },
    build = {
      spec = { nodes = { [5001] = { allocMode = 0 }, [5002] = { allocMode = 0 } } },
      itemsTab = { activeItemSet = { weaponSet = 1 } },
    },
  }
  return env, node
end

-- Case 1: PoB2 0.25.0 5-arg ABI (env, node, reuse, incSmallPassiveSkill, includeKeystoneMods)
_G.GlobalCache = { cachedData = { M25 = {} } }
local seen25 = {}
local calcs25 = {}
function calcs25.buildModListForNode(env, node, reuse, incSmallPassiveSkill, includeKeystoneMods)
  if reuse ~= nil and type(reuse) ~= "table" then
    error("0.25.0 reuse must be table or nil, got " .. type(reuse), 0)
  end
  if env.mode ~= "__pob2_2619_probe" and node.id ~= -1 then
    seen25[#seen25 + 1] = {
      reuseWasTable = type(reuse) == "table",
      incSmall = incSmallPassiveSkill,
      includeKeystone = includeKeystoneMods,
    }
  end
  local out = reuse or make_list()
  if reuse then out:Reset() end
  return make_timelost_core(env, node, out, incSmallPassiveSkill)
end

local shield25 = TL.create()
local wrapped25 = shield25.wrap_calcs(calcs25)
local env25, node25 = make_env_and_node("M25")
local reuse_tbl = make_list()
reuse_tbl:NewMod("Stale", "BASE", 999, "Stale")
local res25 = calcs25.buildModListForNode(env25, node25, reuse_tbl, 50, true)
local keystone_node = { id = 2002, type = "Keystone", modList = make_list() }
local early_reuse = make_list()
calcs25.buildModListForNode(env25, keystone_node, early_reuse, 25, true)

-- Case 2: Vararg-wrapped 0.25.0 5-arg ABI (forces runtime pcall fallback instead of debug.getinfo nparams)
_G.GlobalCache = { cachedData = { M25V = {} } }
local calcs25_vararg = {}
local function impl25_strict(env, node, reuse, incSmallPassiveSkill, includeKeystoneMods)
  if reuse ~= nil and type(reuse) ~= "table" then
    error("0.25.0 vararg reuse must be table or nil, got " .. type(reuse), 0)
  end
  local out = reuse or make_list()
  if reuse then out:Reset() end
  return make_timelost_core(env, node, out, incSmallPassiveSkill), includeKeystoneMods
end
calcs25_vararg.buildModListForNode = function(...)
  local r = impl25_strict(...)
  return r
end
local shield25v = TL.create()
local wrapped25v = shield25v.wrap_calcs(calcs25_vararg)
local env25v, node25v = make_env_and_node("M25V")
local res25v = calcs25_vararg.buildModListForNode(env25v, node25v, nil, 0, true)

-- Case 3: PoB2 0.24.0 4-arg ABI (env, node, incSmallPassiveSkill, includeKeystoneMods)
_G.GlobalCache = { cachedData = { M24 = {} } }
local seen24 = {}
local calcs24 = {}
function calcs24.buildModListForNode(env, node, incSmallPassiveSkill, includeKeystoneMods)
  if type(incSmallPassiveSkill) ~= "number" then
    error("0.24.0 incSmallPassiveSkill must be number, got " .. type(incSmallPassiveSkill), 0)
  end
  if env.mode ~= "__pob2_2619_probe" and node.id ~= -1 then
    seen24[#seen24 + 1] = {
      incSmall = incSmallPassiveSkill,
      includeKeystone = includeKeystoneMods,
    }
  end
  return make_timelost_core(env, node, make_list(), incSmallPassiveSkill)
end

local shield24 = TL.create()
local wrapped24 = shield24.wrap_calcs(calcs24)
local env24, node24 = make_env_and_node("M24")
local res24 = calcs24.buildModListForNode(env24, node24, 100, true)

io.stdout:write(dkjson.encode({
  wrapped25 = wrapped25,
  diag25 = shield25.get_diagnostics(),
  res25As = res25:Sum("INC", nil, "AttackSpeed"),
  res25SameReuseRef = (res25 == reuse_tbl),
  res25StaleCleared = res25:Sum("BASE", nil, "Stale"),
  seen25 = seen25,
  wrapped25v = wrapped25v,
  res25vAs = res25v:Sum("INC", nil, "AttackSpeed"),
  wrapped24 = wrapped24,
  diag24 = shield24.get_diagnostics(),
  res24As = res24:Sum("INC", nil, "AttackSpeed"),
  seen24 = seen24,
}), "\\n")
io.stdout:flush()
`;
}

function buildWeaponSetDualAbiLua(luaDir: string): string {
  return `
local WS = require("weapon_set_abi")

-- 1. Direct weapon_set_abi invariants on 0.25.0 and legacy activeItemSet shapes
local aset25 = { weaponSet = 3 }
local itab25 = { GetWeaponSetCount = function() return 3 end, slots = {} }
local cap25 = WS.capture_active_weapon_set(aset25, itab25)
WS.write_active_weapon_set(aset25, 2, itab25)
local after_write25_ws = aset25.weaponSet
local after_write25_legacy_nil = (aset25.useSecondWeaponSet == nil)
local restored25 = WS.restore_active_weapon_set(aset25, cap25)
local after_restore25_ws = aset25.weaponSet
local after_restore25_legacy_nil = (aset25.useSecondWeaponSet == nil)

local aset24 = { useSecondWeaponSet = false }
local cap24 = WS.capture_active_weapon_set(aset24, {})
WS.write_active_weapon_set(aset24, 2, {})
local after_write24_sw = aset24.useSecondWeaponSet
local after_write24_v25_nil = (aset24.weaponSet == nil)
WS.restore_active_weapon_set(aset24, cap24)
local after_restore24_sw = aset24.useSecondWeaponSet

-- 2. Shared mock 0.25.0 build exercised across all 7 Lua bridge modules
local current_build
local function make_v025_build()
  local aset = {
    weaponSet = 3,
    ["Weapon 1"] = { selItemId = 1, active = false },
    ["Weapon 1 Swap"] = { selItemId = 2, active = false },
    ["Weapon 1 Set 3"] = { selItemId = 3, active = false },
  }
  local item1 = {
    id = 1, name = "Alpha Wand", rarity = "UNIQUE", raw = "Rarity: UNIQUE\\nAlpha Wand",
    enchantModLines = {}, runeModLines = {}, implicitModLines = {},
    explicitModLines = { { line = "Alpha unparsed ws1 line", extra = "Alpha unparsed ws1 line" } },
  }
  local item2 = {
    id = 2, name = "Beta Wand", rarity = "UNIQUE", raw = "Rarity: UNIQUE\\nBeta Wand",
    enchantModLines = {}, runeModLines = {}, implicitModLines = {},
    explicitModLines = { { line = "Beta unparsed ws2 line", extra = "Beta unparsed ws2 line" } },
  }
  local item3 = {
    id = 3, name = "Gamma Wand", rarity = "UNIQUE", raw = "Rarity: UNIQUE\\nGamma Wand",
    enchantModLines = {}, runeModLines = {}, implicitModLines = {},
    explicitModLines = { { line = "Gamma unparsed ws3 line", extra = "Gamma unparsed ws3 line" } },
  }
  local items_tab = {
    activeItemSetId = 1,
    itemSetOrderList = { 1 },
    activeItemSet = aset,
    GetWeaponSetCount = function() return 3 end,
    items = { [1] = item1, [2] = item2, [3] = item3 },
    itemOrderList = { 1, 2, 3 },
    slots = {
      ["Weapon 1"] = { selItemId = 1, active = false },
      ["Weapon 1 Swap"] = { selItemId = 2, active = false },
      ["Weapon 1 Set 3"] = { selItemId = 3, active = false },
    },
    sockets = {},
    AddUndoState = function() end,
    PopulateSlots = function() end,
    UpdateSockets = function() end,
  }
  local n1 = { id = 11, alloc = true, allocMode = 1, dn = "N1", type = "Normal", sd = {}, mods = {} }
  local n2 = { id = 12, alloc = true, allocMode = 2, dn = "N2", type = "Normal", sd = {}, mods = {} }
  local n3 = { id = 13, alloc = true, allocMode = 3, dn = "N3", type = "Normal", sd = {}, mods = {} }
  local spec = {
    curClassId = 1, curAscendClassId = 0, curClassName = "Witch", curAscendClassName = "",
    treeVersion = "1_0", allocMode = 3, attributeIndex = 1,
    nodes = { [11] = n1, [12] = n2, [13] = n3 },
    allocNodes = { [11] = n1, [12] = n2, [13] = n3 },
    allocExtendedNodes = {}, jewels = {}, masterySelections = {}, hashOverrides = {},
    allocatedNotableCount = 0, allocatedKeystoneCount = 0,
    CountAllocNodes = function() return 3, 0, 0, 0, 1, 1, 1 end,
    BuildAllDependsAndPaths = function() end,
  }
  local skills_tab = {
    activeSkillSetId = 1, skillSetOrderList = { 1 },
    socketGroupList = {
      { enabled = true, label = "Main", slot = "Weapon 1 Set 3", set1 = false, set2 = false, set3 = true,
        gemList = { { enabled = true, nameSpec = "Spark", enableGlobal1 = false, enableGlobal2 = false, enableGlobal3 = true } } },
    },
    weaponSetValidityCache = {},
  }
  local config_tab = { activeConfigSetId = 1, configSetOrderList = { 1 }, input = {}, BuildModList = function() end }
  local calcs_tab = {
    input = { skill_number = 1 },
    mainEnv = { player = { output = { Spirit = 100, SpiritUnreserved = 60, CharmLimit = 0 }, modDB = nil, activeSkillList = {} } },
    mainOutput = { CombinedDPS = 1000, Spirit = 100, SpiritUnreserved = 60 },
    BuildOutput = function() end,
    PowerBuilder = function() end,
  }
  return {
    characterLevel = 90, characterLevelAutoMode = false, mainSocketGroup = 1, outputRevision = 1,
    treeTab = { activeSpec = 1, specList = { spec }, BuildPowerReportList = function() return {} end },
    spec = spec, itemsTab = items_tab, skillsTab = skills_tab, configTab = config_tab, calcsTab = calcs_tab,
  }
end

current_build = make_v025_build()
_G.data = { powerStatList = { { stat = "CombinedDPS", label = "Combined DPS" } }, misc = {} }
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  frame = function() end,
  get_build = function() return current_build end,
}
package.loaded["Modules.Calcs"] = {
  buildOutput = function(b)
    local ws = b.itemsTab.activeItemSet.weaponSet
    if ws == 3 then
      return { player = { output = { Spirit = 120, SpiritUnreserved = 80, Str = 100, ReqStr = 50, CombinedDPS = 3000 }, activeSkillList = {} } }
    elseif ws == 2 then
      return { player = { output = { Spirit = 100, SpiritUnreserved = 50, Str = 100, ReqStr = 50, CombinedDPS = 2000 }, activeSkillList = {} } }
    end
    return { player = { output = { Spirit = 100, SpiritUnreserved = 60, Str = 100, ReqStr = 50, CombinedDPS = 1000 }, activeSkillList = {} } }
  end,
}

local ap = dofile(${JSON.stringify(`${luaDir}/agent_probes.lua`)})
local cow = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local da = dofile(${JSON.stringify(`${luaDir}/deep_audit_probe.lua`)})
local df = dofile(${JSON.stringify(`${luaDir}/dehydration_and_fixup.lua`)})
local npk = dofile(${JSON.stringify(`${luaDir}/node_power_kernel.lua`)})
local rtp = dofile(${JSON.stringify(`${luaDir}/red_text_probe.lua`)})

local probe_res = ap.rpc_handlers.agent_probe_build({})
local ws_state = cow.rpc_handlers.get_weapon_set_state({})
local da_res = da.rpc_handlers.deep_audit_probe({})
local da_after_ws = current_build.itemsTab.activeItemSet.weaponSet
local da_after_legacy_nil = (current_build.itemsTab.activeItemSet.useSecondWeaponSet == nil)
local spirit_res = df.rpc_handlers.get_spirit_breakdown({})
local np_res = npk.rpc_handlers.node_power({ stat = "CombinedDPS" })
local rt_res = rtp.rpc_handlers.red_text_probe({})

-- Exercise CoW snapshot/restore + set_weapon_swap + set_alloc_mode on 0.25.0
local snap = cow.rpc_handlers.cow_snapshot({})
local swap1 = cow.rpc_handlers.set_weapon_swap({ weaponSet = 1 })
local alloc3 = cow.rpc_handlers.set_alloc_mode({ mode = 3 }, function(m) return { delegated = m, allocMode = current_build.spec.allocMode } end)
current_build.itemsTab.activeItemSet["Weapon 2 Set 3"] = { selItemId = 99, active = false }
cow.rpc_handlers.cow_restore({ snapId = snap.snapId, drop = true })
local cow_restored_ws = current_build.itemsTab.activeItemSet.weaponSet
local cow_restored_legacy_nil = (current_build.itemsTab.activeItemSet.useSecondWeaponSet == nil)
local cow_removed_extra_set3_slot = (current_build.itemsTab.activeItemSet["Weapon 2 Set 3"] == nil)

io.stdout:write(dkjson.encode({
  direct = {
    afterWrite25Ws = after_write25_ws,
    afterWrite25LegacyNil = after_write25_legacy_nil,
    restored25 = restored25,
    afterRestore25Ws = after_restore25_ws,
    afterRestore25LegacyNil = after_restore25_legacy_nil,
    afterWrite24Sw = after_write24_sw,
    afterWrite24V25Nil = after_write24_v25_nil,
    afterRestore24Sw = after_restore24_sw,
  },
  agentProbeWs = probe_res.weaponSet,
  wsState = {
    activeWeaponSet = ws_state.activeWeaponSet,
    useSecondWeaponSet = ws_state.useSecondWeaponSet,
    weaponSet1Used = ws_state.weaponSet1Used,
    weaponSet2Used = ws_state.weaponSet2Used,
    weaponSet3Used = ws_state.weaponSet3Used,
  },
  deepAuditSwap = da_res.weaponSetSwapAudit,
  deepAuditRestoredWs = da_after_ws,
  deepAuditLegacyNil = da_after_legacy_nil,
  spiritWs = {
    ws2Populated = spirit_res.ws2Populated,
    ws3Populated = spirit_res.ws3Populated,
    ws3TreeConfigured = spirit_res.ws3TreeConfigured,
  },
  nodePowerWs = np_res.weaponSet,
  redText = {
    activeWeaponSet = rt_res.activeWeaponSet,
    items = rt_res.items,
  },
  cow = {
    swap1ActiveWs = swap1.activeWeaponSet,
    alloc3Mode = alloc3.allocMode,
    restoredWs = cow_restored_ws,
    restoredLegacyNil = cow_restored_legacy_nil,
    removedExtraSet3Slot = cow_removed_extra_set3_slot,
  },
}), "\\n")
io.stdout:flush()
`;
}

function buildStandardV025EmptySet3Lua(luaDir: string): string {
  return `
local WS = require("weapon_set_abi")
local mod_db_std = {
  Flag = function(_, _, name) return false end,
  Override = function() return nil end,
  Sum = function() return 0 end,
  More = function() return 1 end,
}
_G.calcLib = { mod = function() return 1 end }
local mod_db_extra = { Flag = function(_, _, name) return name == "AdditionalWeaponSet" end }
local aset = {
  weaponSet = 1,
  ["Weapon 1"] = { selItemId = 1, active = false },
  ["Weapon 1 Swap"] = { selItemId = 0, active = false },
  ["Weapon 1 Set 3"] = { selItemId = 0, active = false },
  ["Weapon 2 Set 3"] = { selItemId = 0, active = false },
}
local itab = {
  activeItemSetId = 1, itemSetOrderList = { 1 }, activeItemSet = aset,
  GetWeaponSetCount = function(_, mdb)
    return (type(mdb) == "table" and mdb:Flag(nil, "AdditionalWeaponSet")) and 3 or 2
  end,
  items = { [1] = { id = 1, name = "Alpha Wand", rarity = "RARE", raw = "Rarity: RARE\\nAlpha Wand" } },
  itemOrderList = { 1 },
  slots = {
    ["Weapon 1"] = { selItemId = 1, active = false },
    ["Weapon 1 Swap"] = { selItemId = 0, active = false },
    ["Weapon 1 Set 3"] = { selItemId = 0, active = false },
    ["Weapon 2 Set 3"] = { selItemId = 0, active = false },
  },
  sockets = {},
}
local itab_no_fn = { activeItemSet = aset, slots = itab.slots }
local cnt_with_std_moddb = WS.get_weapon_set_count(aset, itab, mod_db_std)
local cnt_with_extra_moddb = WS.get_weapon_set_count(aset, itab, mod_db_extra)
local cnt_without_fn_empty_slots = WS.get_weapon_set_count(aset, itab_no_fn, nil)

local build = {
  characterLevel = 90, mainSocketGroup = 1, outputRevision = 1,
  treeTab = { activeSpec = 1, specList = {}, BuildPowerReportList = function() return {} end },
  spec = {
    curClassId = 1, curAscendClassId = 0, curClassName = "Witch", curAscendClassName = "",
    treeVersion = "1_0", allocMode = 0, attributeIndex = 1,
    nodes = {}, allocNodes = {}, jewels = {}, hashOverrides = {},
    CountAllocNodes = function() return 0, 0, 0, 0, 0, 0, 0 end,
  },
  itemsTab = itab,
  skillsTab = { activeSkillSetId = 1, skillSetOrderList = { 1 }, socketGroupList = {} },
  configTab = { activeConfigSetId = 1, configSetOrderList = { 1 }, input = {}, BuildModList = function() end },
  calcsTab = {
    input = { skill_number = 1 },
    mainEnv = { player = { output = { Spirit = 100, SpiritUnreserved = 100 }, modDB = mod_db_std, activeSkillList = {} } },
    mainOutput = { CombinedDPS = 1000, Spirit = 100, SpiritUnreserved = 100 },
    BuildOutput = function() end,
    PowerBuilder = function() end,
  },
}
_G.data = { powerStatList = { { stat = "CombinedDPS", label = "Combined DPS" } }, misc = {} }
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  json_obj = function(t) return t or {} end,
  frame = function() end,
  get_build = function() return build end,
}
local measured_sets = {}
package.loaded["Modules.Calcs"] = {
  buildOutput = function(b, mode)
    if mode == "MAIN" then
      measured_sets[#measured_sets + 1] = b.itemsTab.activeItemSet.weaponSet
    end
    return { player = { output = { Spirit = 100, SpiritUnreserved = 100, Str = 50, ReqStr = 10, CombinedDPS = 1000 }, activeSkillList = {} } }
  end,
}

local da = dofile(${JSON.stringify(`${luaDir}/deep_audit_probe.lua`)})
local ap = dofile(${JSON.stringify(`${luaDir}/agent_probes.lua`)})
local cow = dofile(${JSON.stringify(`${luaDir}/fast_calc_cow.lua`)})
local npk = dofile(${JSON.stringify(`${luaDir}/node_power_kernel.lua`)})

local da_res = da.rpc_handlers.deep_audit_probe({})
local ap_res = ap.rpc_handlers.agent_probe_build({})
local ws_state = cow.rpc_handlers.get_weapon_set_state({})
local np_res = npk.rpc_handlers.node_power({ stat = "CombinedDPS" })

io.stdout:write(dkjson.encode({
  cntWithStdModDb = cnt_with_std_moddb,
  cntWithExtraModDb = cnt_with_extra_moddb,
  cntWithoutFnEmptySlots = cnt_without_fn_empty_slots,
  measuredSets = measured_sets,
  hasWs3Block = da_res.weaponSetSwapAudit.ws3 ~= nil,
  hasWs3Populated = da_res.weaponSetSwapAudit.ws3Populated ~= nil,
  apHasWs3Used = ap_res.weaponSet.weaponSet3Used ~= nil,
  wsStateHasWs3Used = ws_state.weaponSet3Used ~= nil,
  npHasWs3Used = np_res.weaponSet.weaponSet3Used ~= nil,
}), "\\n")
io.stdout:flush()
`;
}

describe("@pob4agents/lua-bridge PoB2 0.25.0 dual-ABI compatibility", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("supports both 4-arg (0.24.0) and 5-arg reuse (0.25.0) buildModListForNode ABIs in poe2_timelost_overlap_shield.lua", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-025-tl-abi-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "tl-dual-abi",
        buildTimelostDualAbiLua(luaDir),
      );

      assert.equal(ownValue(out, "wrapped25"), true);
      // (2 base + 3 sock1 + 5 sock2) * 1.5 = 15
      assert.equal(ownValue(out, "res25As"), 15);
      assert.equal(ownValue(out, "res25SameReuseRef"), true);
      assert.equal(ownValue(out, "res25StaleCleared"), 0);
      const seen25 = ownValue(out, "seen25");
      assert.equal(isUnknownArray(seen25) && seen25.length === 2, true);
      if (isUnknownArray(seen25) && isRecord(seen25[0]) && isRecord(seen25[1])) {
        assert.equal(ownValue(seen25[0], "reuseWasTable"), true);
        assert.equal(ownValue(seen25[0], "incSmall"), 50);
        assert.equal(ownValue(seen25[0], "includeKeystone"), true);
        assert.equal(ownValue(seen25[1], "reuseWasTable"), true);
        assert.equal(ownValue(seen25[1], "incSmall"), 25);
        assert.equal(ownValue(seen25[1], "includeKeystone"), true);
      }

      // Vararg fallback detection for 0.25.0 5-arg ABI
      assert.equal(ownValue(out, "wrapped25v"), true);
      assert.equal(ownValue(out, "res25vAs"), 10);

      // Legacy 0.24.0 4-arg ABI
      assert.equal(ownValue(out, "wrapped24"), true);
      // (2 base + 3 sock1 + 5 sock2) * 2.0 = 20
      assert.equal(ownValue(out, "res24As"), 20);
      const seen24 = ownValue(out, "seen24");
      assert.equal(isUnknownArray(seen24) && seen24.length === 1, true);
      if (isUnknownArray(seen24) && isRecord(seen24[0])) {
        assert.equal(ownValue(seen24[0], "incSmall"), 100);
        assert.equal(ownValue(seen24[0], "includeKeystone"), true);
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("bridges activeItemSet.weaponSet (1|2|3) and Set 3 slots across all 7 Lua bridge modules without legacy pollution", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-025-ws-abi-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "ws-dual-abi",
        buildWeaponSetDualAbiLua(luaDir),
      );

      const direct = ownValue(out, "direct");
      assert.equal(isRecord(direct), true);
      if (isRecord(direct)) {
        assert.equal(ownValue(direct, "afterWrite25Ws"), 2);
        assert.equal(ownValue(direct, "afterWrite25LegacyNil"), true);
        assert.equal(ownValue(direct, "restored25"), true);
        assert.equal(ownValue(direct, "afterRestore25Ws"), 3);
        assert.equal(ownValue(direct, "afterRestore25LegacyNil"), true);
        assert.equal(ownValue(direct, "afterWrite24Sw"), true);
        assert.equal(ownValue(direct, "afterWrite24V25Nil"), true);
        assert.equal(ownValue(direct, "afterRestore24Sw"), false);
      }

      const apWs = ownValue(out, "agentProbeWs");
      assert.equal(isRecord(apWs), true);
      if (isRecord(apWs)) {
        assert.equal(ownValue(apWs, "activeWeaponSet"), 3);
        assert.equal(ownValue(apWs, "weaponSet1Used"), 1);
        assert.equal(ownValue(apWs, "weaponSet2Used"), 1);
        assert.equal(ownValue(apWs, "weaponSet3Used"), 1);
      }

      const wsState = ownValue(out, "wsState");
      assert.equal(isRecord(wsState), true);
      if (isRecord(wsState)) {
        assert.equal(ownValue(wsState, "activeWeaponSet"), 3);
        assert.equal(ownValue(wsState, "useSecondWeaponSet"), false);
        assert.equal(ownValue(wsState, "weaponSet3Used"), 1);
      }

      const daSwap = ownValue(out, "deepAuditSwap");
      assert.equal(isRecord(daSwap), true);
      if (isRecord(daSwap)) {
        assert.equal(ownValue(daSwap, "checked"), true);
        assert.equal(ownValue(daSwap, "activeWeaponSet"), 3);
        assert.equal(ownValue(daSwap, "ws3Populated"), true);
        assert.equal(ownValue(daSwap, "ws3TreeConfigured"), true);
        const ws3 = ownValue(daSwap, "ws3");
        assert.equal(isRecord(ws3) && ownValue(ws3, "dps"), 3000);
      }
      assert.equal(ownValue(out, "deepAuditRestoredWs"), 3);
      assert.equal(ownValue(out, "deepAuditLegacyNil"), true);

      const spiritWs = ownValue(out, "spiritWs");
      assert.equal(isRecord(spiritWs), true);
      if (isRecord(spiritWs)) {
        assert.equal(ownValue(spiritWs, "ws2Populated"), true);
        assert.equal(ownValue(spiritWs, "ws3Populated"), true);
        assert.equal(ownValue(spiritWs, "ws3TreeConfigured"), true);
      }

      const npWs = ownValue(out, "nodePowerWs");
      assert.equal(isRecord(npWs), true);
      if (isRecord(npWs)) {
        assert.equal(ownValue(npWs, "activeWeaponSet"), 3);
        assert.equal(ownValue(npWs, "useSecondWeaponSet"), false);
        assert.equal(ownValue(npWs, "weaponSet3Used"), 1);
      }

      const rt = ownValue(out, "redText");
      assert.equal(isRecord(rt), true);
      if (isRecord(rt)) {
        assert.equal(ownValue(rt, "activeWeaponSet"), 3);
        const items = ownValue(rt, "items");
        assert.equal(isUnknownArray(items) && items.length === 3, true);
        if (isUnknownArray(items)) {
          const bySlot = new Map<string, Record<string, unknown>>();
          for (const entry of items) {
            if (isRecord(entry) && typeof entry.slot === "string") {
              bySlot.set(entry.slot, entry);
            }
          }
          assert.equal(bySlot.get("Weapon 1")?.weaponSet, 1);
          assert.equal(bySlot.get("Weapon 1")?.inWeaponSetActive, false);
          assert.equal(bySlot.get("Weapon 1 Swap")?.weaponSet, 2);
          assert.equal(bySlot.get("Weapon 1 Swap")?.inWeaponSetActive, false);
          assert.equal(bySlot.get("Weapon 1 Set 3")?.weaponSet, 3);
          assert.equal(bySlot.get("Weapon 1 Set 3")?.inWeaponSetActive, true);
        }
      }

      const cowRes = ownValue(out, "cow");
      assert.equal(isRecord(cowRes), true);
      if (isRecord(cowRes)) {
        assert.equal(ownValue(cowRes, "swap1ActiveWs"), 1);
        assert.equal(ownValue(cowRes, "alloc3Mode"), 3);
        assert.equal(ownValue(cowRes, "restoredWs"), 3);
        assert.equal(ownValue(cowRes, "restoredLegacyNil"), true);
        assert.equal(ownValue(cowRes, "removedExtraSet3Slot"), true);
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("skips empty Set 3 measurement and omits ws3 blocks on standard 0.25.0 builds with empty Set 3 slots", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-025-empty-set3-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "ws-empty-set3",
        buildStandardV025EmptySet3Lua(luaDir),
      );
      assert.equal(ownValue(out, "cntWithStdModDb"), 2);
      assert.equal(ownValue(out, "cntWithExtraModDb"), 3);
      assert.equal(ownValue(out, "cntWithoutFnEmptySlots"), 2);
      assert.deepEqual(ownValue(out, "measuredSets"), [1, 2]);
      assert.equal(ownValue(out, "hasWs3Block"), false);
      assert.equal(ownValue(out, "hasWs3Populated"), false);
      assert.equal(ownValue(out, "apHasWs3Used"), false);
      assert.equal(ownValue(out, "wsStateHasWs3Used"), false);
      assert.equal(ownValue(out, "npHasWs3Used"), false);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
