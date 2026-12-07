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

const MINIMAL_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140"/>
  </Tree>
  <Skills activeSkillSet="1"/>
  <Items activeItemSet="1"/>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

function buildRealCalcSetupOverlapLua(luaDir: string): string {
  return `
local bit = require("bit")
_G.AND64 = bit.band
_G.OR64 = bit.bor
_G.XOR64 = bit.bxor
_G.ConPrintf = function() end
_G.launch = { devMode = false }
package.path = game_dir .. "/lua/?/init.lua;" .. (package.path or "")
package.preload["lcurl.safe"] = function() return {} end
package.preload["lua-utf8"] = function() return string end
_G.GlobalCache = { cachedData = { MAIN = {}, CALCS = {}, CALCULATOR = {} } }
_G.data = { highPrecisionMods = {} }
_G.LoadModule = function(name, ...)
  if name == "Modules/ModParser" then return function() return {} end, {} end
  local rel = name:match("%.lua$") and name or (name .. ".lua")
  local chunk, err = loadfile(game_dir .. "/" .. rel)
  if not chunk then error("LoadModule failed for " .. rel .. ": " .. tostring(err), 0) end
  return chunk(...)
end
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return nil end,
}

LoadModule("Modules/Common")
LoadModule("Data/Global")
LoadModule("Modules/ModTools")
LoadModule("Classes/ModStore")
LoadModule("Classes/ModList")
LoadModule("Modules/CalcTools")

local calcs = {}
LoadModule("Modules/CalcSetup", calcs)
_G.calcs = calcs

local normal_node = { id = 1001, type = "Normal", isAttribute = false, allocMode = 0, modList = new("ModList") }
local attr_node = { id = 1002, type = "Normal", isAttribute = true, allocMode = 0, modList = new("ModList") }
local notable_node = { id = 1003, type = "Notable", isAttribute = false, allocMode = 0, modList = new("ModList") }
normal_node.modList:NewMod("AttackSpeed", "INC", 2, "Tree:1001")
attr_node.modList:NewMod("Str", "BASE", 5, "Tree:1002")
notable_node.modList:NewMod("CritChance", "INC", 10, "Tree:1003")

local covered = { [1001] = normal_node, [1002] = attr_node, [1003] = notable_node }

local function mk_rad(sock_id, hash, base_name, fn)
  return {
    type = "Other",
    nodeId = sock_id,
    jewelHash = hash,
    item = { baseName = base_name },
    nodes = covered,
    data = {},
    func = fn,
  }
end

-- Socket 1 has 2 entries in radiusJewelList (multi-mod Time-Lost jewel) to verify same-socket dedup.
local rad1_a = mk_rad(5001, "tl_1", "Time-Lost Ruby", function(n, out)
  if n.type == "Normal" and not n.isAttribute then
    out:NewMod("AttackSpeed", "INC", 3, "Tree:5001")
  elseif n.type == "Normal" and n.isAttribute then
    out:NewMod("Str", "BASE", 2, "Tree:5001")
  elseif n.type == "Notable" then
    out:NewMod("CritChance", "INC", 10, "Tree:5001")
  end
end)
local rad1_b = mk_rad(5001, "tl_1", "Time-Lost Ruby", function(n, out)
  if n.type == "Normal" and not n.isAttribute then
    out:NewMod("FireResist", "BASE", 4, "Tree:5001")
  end
end)
local rad2 = mk_rad(5002, "tl_2", "Time-Lost Emerald", function(n, out)
  if n.type == "Normal" and not n.isAttribute then
    out:NewMod("AttackSpeed", "INC", 5, "Tree:5002")
  elseif n.type == "Normal" and n.isAttribute then
    out:NewMod("Str", "BASE", 3, "Tree:5002")
  elseif n.type == "Notable" then
    out:NewMod("CritChance", "INC", 15, "Tree:5002")
  end
end)
local rad3 = mk_rad(5003, "tl_3", "Time-Lost Sapphire", function(n, out)
  if n.type == "Normal" and not n.isAttribute then
    out:NewMod("AttackSpeed", "INC", 7, "Tree:5003")
  elseif n.type == "Normal" and n.isAttribute then
    out:NewMod("Str", "BASE", 6, "Tree:5003")
  elseif n.type == "Notable" then
    out:NewMod("CritChance", "INC", 20, "Tree:5003")
  end
end)

local function eval_case(rads, inc_small)
  GlobalCache.cachedData.MAIN.radiusJewelData = nil
  local env = {
    mode = "MAIN",
    allocNodes = covered,
    explodeSources = {},
    radiusJewelList = rads,
    build = {
      spec = { nodes = { [5001] = { allocMode = 0 }, [5002] = { allocMode = 0 }, [5003] = { allocMode = 0 } } },
      itemsTab = { activeItemSet = { useSecondWeaponSet = false } },
    },
  }
  local n_ml = calcs.buildModListForNode(env, normal_node, inc_small or 0, false)
  local a_ml = calcs.buildModListForNode(env, attr_node, inc_small or 0, false)
  local no_ml = calcs.buildModListForNode(env, notable_node, inc_small or 0, false)
  return {
    smallAs = n_ml:Sum("INC", nil, "AttackSpeed"),
    smallFire = n_ml:Sum("BASE", nil, "FireResist"),
    attrStr = a_ml:Sum("BASE", nil, "Str"),
    notableCrit = no_ml:Sum("INC", nil, "CritChance"),
  }
end

local before_3 = eval_case({ rad1_a, rad1_b, rad2, rad3 }, 0)

local shields = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
shields.ensure_hooks()
-- Verify idempotent second call does not double-wrap.
shields.ensure_hooks()

local diag_initial = shields.get_diagnostics().timeLostOverlapShield
local after_1 = eval_case({ rad1_a, rad1_b }, 0)
local trig_after_1 = shields.get_diagnostics().timeLostOverlapShield.triggeredCount
local after_2 = eval_case({ rad1_a, rad1_b, rad2 }, 0)
local trig_after_2 = shields.get_diagnostics().timeLostOverlapShield.triggeredCount
local after_3 = eval_case({ rad1_a, rad1_b, rad2, rad3 }, 0)
local trig_after_3 = shields.get_diagnostics().timeLostOverlapShield.triggeredCount
local after_3_scaled = eval_case({ rad1_a, rad1_b, rad2, rad3 }, 100)

io.stdout:write(dkjson.encode({
  before3 = before_3,
  diagInitial = diag_initial,
  after1 = after_1,
  trigAfter1 = trig_after_1,
  after2 = after_2,
  trigAfter2 = trig_after_2,
  after3 = after_3,
  trigAfter3 = trig_after_3,
  after3Scaled = after_3_scaled,
  normalOrigLen = #normal_node.modList,
  attrOrigLen = #attr_node.modList,
  notableOrigLen = #notable_node.modList,
}), "\\n")
io.stdout:flush()
`;
}

function buildNativeFixedAutoRetireLua(luaDir: string): string {
  return `
local bit = require("bit")
_G.AND64 = bit.band
_G.OR64 = bit.bor
_G.XOR64 = bit.bxor
_G.ConPrintf = function() end
_G.launch = { devMode = false }
package.path = game_dir .. "/lua/?/init.lua;" .. (package.path or "")
package.preload["lcurl.safe"] = function() return {} end
package.preload["lua-utf8"] = function() return string end
_G.GlobalCache = { cachedData = { MAIN = {} } }
_G.LoadModule = function(name, ...)
  if name == "Modules/ModParser" then return function() return {} end, {} end
  local rel = name:match("%.lua$") and name or (name .. ".lua")
  local chunk, err = loadfile(game_dir .. "/" .. rel)
  if not chunk then error("LoadModule failed for " .. rel .. ": " .. tostring(err), 0) end
  return chunk(...)
end
package.loaded.pob_host = {
  now_ms = function() return 0 end,
  get_build = function() return nil end,
}

LoadModule("Modules/Common")
LoadModule("Data/Global")
LoadModule("Modules/ModTools")
LoadModule("Classes/ModStore")
LoadModule("Classes/ModList")
LoadModule("Modules/CalcTools")

-- Simulate upstream PR #2619 native fix: deduplicate by rad.nodeId without breaking out of loop.
local calcs = {}
local function refresh_cache(env)
  local normal_node = { type = "Normal" }
  local attr_node = { type = "Normal", isAttribute = true }
  local notable_node = { type = "Notable" }
  local rjd = {}
  GlobalCache.cachedData[env.mode].radiusJewelData = rjd
  for _, rad in pairs(env.radiusJewelList) do
    if not rjd[rad.nodeId] then
      rjd[rad.nodeId] = {
        hash = rad.jewelHash,
        smallModList = new("ModList"),
        attributeModList = new("ModList"),
        notableModList = new("ModList"),
      }
    end
    rad.func(normal_node, rjd[rad.nodeId].smallModList, rad.data)
    rad.func(attr_node, rjd[rad.nodeId].attributeModList, rad.data)
    rad.func(notable_node, rjd[rad.nodeId].notableModList, rad.data)
  end
end

function calcs.buildModListForNode(env, node)
  local modList = new("ModList")
  modList:AddList(node.modList)
  if #env.radiusJewelList > 0 and not GlobalCache.cachedData[env.mode].radiusJewelData then
    refresh_cache(env)
  end
  local applied = {}
  for _, rad in pairs(env.radiusJewelList) do
    if rad.type == "Other" and rad.nodes[node.id] and rad.nodes[node.id].type ~= "Mastery" then
      if (rad.item.baseName:find("Time%-Lost") or rad.item.baseName:find("Timeless Jewel"))
        and (node.type == "Normal" or node.type == "Notable")
        and not applied[rad.nodeId] then
        applied[rad.nodeId] = true
        local cache = GlobalCache.cachedData[env.mode].radiusJewelData[rad.nodeId]
        if node.type == "Normal" and node.isAttribute and cache and #cache.attributeModList > 0 then
          modList:CopyList(cache.attributeModList)
        elseif node.type == "Normal" and not node.isAttribute and cache and #cache.smallModList > 0 then
          modList:CopyList(cache.smallModList)
        elseif node.type == "Notable" and cache and #cache.notableModList > 0 then
          modList:CopyList(cache.notableModList)
        end
      end
    end
  end
  return modList
end
_G.calcs = calcs

local shields = dofile(${JSON.stringify(`${luaDir}/poe2_shields.lua`)})
shields.ensure_hooks()
local diag = shields.get_diagnostics().timeLostOverlapShield

local node = { id = 2001, type = "Normal", isAttribute = false, allocMode = 0, modList = new("ModList") }
node.modList:NewMod("AttackSpeed", "INC", 2, "Tree:2001")
local covered = { [2001] = node }
local env = {
  mode = "MAIN",
  allocNodes = covered,
  explodeSources = {},
  radiusJewelList = {
    {
      type = "Other", nodeId = 6001, jewelHash = "h1", item = { baseName = "Time-Lost Ruby" },
      nodes = covered, data = {},
      func = function(n, out) if n.type == "Normal" and not n.isAttribute then out:NewMod("AttackSpeed", "INC", 3, "Tree:6001") end end,
    },
    {
      type = "Other", nodeId = 6002, jewelHash = "h2", item = { baseName = "Time-Lost Emerald" },
      nodes = covered, data = {},
      func = function(n, out) if n.type == "Normal" and not n.isAttribute then out:NewMod("AttackSpeed", "INC", 5, "Tree:6002") end end,
    },
    {
      type = "Other", nodeId = 6003, jewelHash = "h3", item = { baseName = "Time-Lost Sapphire" },
      nodes = covered, data = {},
      func = function(n, out) if n.type == "Normal" and not n.isAttribute then out:NewMod("AttackSpeed", "INC", 7, "Tree:6003") end end,
    },
  },
}
local res = calcs.buildModListForNode(env, node, 0, false)
io.stdout:write(dkjson.encode({
  diag = diag,
  diagAfter = shields.get_diagnostics().timeLostOverlapShield,
  smallAs = res:Sum("INC", nil, "AttackSpeed"),
}), "\\n")
io.stdout:flush()
`;
}

describe("@pob4agents/lua-bridge Time-Lost overlapping radius jewel shield (#2619)", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("stacks 1, 2, and 3 overlapping Time-Lost jewels on real PoB2 CalcSetup.lua without swallowing or double-counting", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tl-overlap-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "tl-overlap",
        buildRealCalcSetupOverlapLua(luaDir),
      );

      // Confirm upstream CalcSetup.lua dropped sockets 2 & 3 before the shield was installed.
      const before3 = ownValue(out, "before3");
      assert.equal(isRecord(before3), true);
      if (isRecord(before3)) {
        assert.equal(ownValue(before3, "smallAs"), 5); // 2 base + 3 socket1 only
        assert.equal(ownValue(before3, "attrStr"), 7); // 5 base + 2 socket1 only
        assert.equal(ownValue(before3, "notableCrit"), 20); // 10 base + 10 socket1 only
      }

      const diagInit = ownValue(out, "diagInitial");
      assert.equal(isRecord(diagInit), true);
      if (isRecord(diagInit)) {
        assert.equal(ownValue(diagInit, "installed"), true);
        assert.equal(ownValue(diagInit, "nativeFixed"), false);
        assert.equal(ownValue(diagInit, "triggeredCount"), 0);
      }

      // 1 multi-mod Time-Lost jewel: no overlap trigger, no duplicate counting of sock 1.
      const after1 = ownValue(out, "after1");
      assert.equal(isRecord(after1), true);
      if (isRecord(after1)) {
        assert.equal(ownValue(after1, "smallAs"), 5); // 2 + 3
        assert.equal(ownValue(after1, "smallFire"), 4); // 4 (not 8)
        assert.equal(ownValue(after1, "attrStr"), 7); // 5 + 2
        assert.equal(ownValue(after1, "notableCrit"), 20); // 10 + 10
      }
      assert.equal(ownValue(out, "trigAfter1"), 0);

      // 2 overlapping Time-Lost jewels: strict additive increment (+5 AS, +3 Str, +15 Crit).
      const after2 = ownValue(out, "after2");
      assert.equal(isRecord(after2), true);
      if (isRecord(after2)) {
        assert.equal(ownValue(after2, "smallAs"), 10); // 2 + 3 + 5
        assert.equal(ownValue(after2, "smallFire"), 4);
        assert.equal(ownValue(after2, "attrStr"), 10); // 5 + 2 + 3
        assert.equal(ownValue(after2, "notableCrit"), 35); // 10 + 10 + 15
      }
      assert.equal(ownValue(out, "trigAfter2"), 3); // 3 nodes evaluated (Normal, Attribute, Notable)

      // 3 overlapping Time-Lost jewels: strict additive increment (+7 AS, +6 Str, +20 Crit).
      const after3 = ownValue(out, "after3");
      assert.equal(isRecord(after3), true);
      if (isRecord(after3)) {
        assert.equal(ownValue(after3, "smallAs"), 17); // 2 + 3 + 5 + 7
        assert.equal(ownValue(after3, "smallFire"), 4);
        assert.equal(ownValue(after3, "attrStr"), 16); // 5 + 2 + 3 + 6
        assert.equal(ownValue(after3, "notableCrit"), 55); // 10 + 10 + 15 + 20
      }
      assert.equal(ownValue(out, "trigAfter3"), 6);

      // With +100% SmallPassiveSkillEffect (Hulking Form), all 3 jewels' Normal mods scale 2x cleanly.
      const after3Scaled = ownValue(out, "after3Scaled");
      assert.equal(isRecord(after3Scaled), true);
      if (isRecord(after3Scaled)) {
        assert.equal(ownValue(after3Scaled, "smallAs"), 34); // (2 + 3 + 5 + 7) * 2
        assert.equal(ownValue(after3Scaled, "smallFire"), 8); // 4 * 2
      }

      // Original node.modList tables remain completely unmutated.
      assert.equal(ownValue(out, "normalOrigLen"), 1);
      assert.equal(ownValue(out, "attrOrigLen"), 1);
      assert.equal(ownValue(out, "notableOrigLen"), 1);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("auto-retires with nativeFixed=true and zero double-counting when upstream #2619 is fixed", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tl-native-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const out = runLuajitHarness(
        liveEngineDir,
        runtimeDir,
        "tl-native",
        buildNativeFixedAutoRetireLua(luaDir),
      );
      const diag = ownValue(out, "diag");
      assert.equal(isRecord(diag), true);
      if (isRecord(diag)) {
        assert.equal(ownValue(diag, "installed"), false);
        assert.equal(ownValue(diag, "nativeFixed"), true);
        assert.equal(ownValue(diag, "triggeredCount"), 0);
      }
      const diagAfter = ownValue(out, "diagAfter");
      assert.equal(isRecord(diagAfter), true);
      if (isRecord(diagAfter)) {
        assert.equal(ownValue(diagAfter, "triggeredCount"), 0);
      }
      // Exactly 2 + 3 + 5 + 7 = 17 (NOT 29 from double-applying sockets 2 & 3).
      assert.equal(ownValue(out, "smallAs"), 17);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("exposes timeLostOverlapShield in live BridgeClient get_engine_diagnostics", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tl-bridge-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "tl_diag",
      startupTimeoutMs: 30_000,
    });
    try {
      await client.start();
      await client.call(
        "import_code",
        { code: xmlToShareCode(MINIMAL_RANGER_XML), mode: "replace" },
        20_000,
      );
      const diag = await client.call("get_engine_diagnostics", {}, 10_000);
      const tlShield = ownValue(diag, "timeLostOverlapShield");
      assert.equal(
        isRecord(tlShield),
        true,
        "expected timeLostOverlapShield in get_engine_diagnostics",
      );
      if (isRecord(tlShield)) {
        assert.equal(typeof ownValue(tlShield, "installed"), "boolean");
        assert.equal(typeof ownValue(tlShield, "nativeFixed"), "boolean");
        assert.equal(typeof ownValue(tlShield, "triggeredCount"), "number");
        assert.equal(
          ownValue(tlShield, "installed") === true || ownValue(tlShield, "nativeFixed") === true,
          true,
        );
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
