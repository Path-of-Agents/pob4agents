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

function makeOverlappingWitchXml(treeVersion: string, nodeIds: readonly number[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="${treeVersion}" classId="1" ascendClassId="0" nodes="${nodeIds.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Withered Wand
Implicits: 0
+20 to Intelligence
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"><Input name="enemyIsBoss" string="Pinnacle"/></ConfigSet></Config>
</PathOfBuilding2>`;
}

function discoverOverlappingSockets(topoRaw: Readonly<Record<string, unknown>>): {
  readonly socket1: number;
  readonly socket2: number;
  readonly nodeIds: readonly number[];
} {
  interface NodeRec {
    readonly id: number;
    readonly neighbors: readonly number[];
    readonly isJewelSocket: boolean;
    readonly isNotable: boolean;
    readonly isAscendancy: boolean;
    readonly isClassStart: boolean;
    readonly name: string;
    readonly x: number;
    readonly y: number;
  }
  const byId = new Map<number, NodeRec>();
  const rawNodes = Array.isArray(topoRaw.nodes) ? topoRaw.nodes : [];
  for (const item of rawNodes) {
    if (!isRecord(item) || typeof item.id !== "number") continue;
    const rawNb = ownValue(item, "neighbors");
    const neighbors = Array.isArray(rawNb)
      ? rawNb
          .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
          .map(Math.trunc)
      : [];
    byId.set(Math.trunc(item.id), {
      id: Math.trunc(item.id),
      neighbors,
      isJewelSocket: item.isJewelSocket === true,
      isNotable: item.isNotable === true,
      isAscendancy: item.isAscendancy === true || typeof item.ascendancyName === "string",
      isClassStart: item.isClassStart === true || item.classStartIndex !== undefined,
      name: typeof item.name === "string" ? item.name : "",
      x: typeof item.x === "number" ? item.x : 0,
      y: typeof item.y === "number" ? item.y : 0,
    });
  }
  const adj = new Map<number, Set<number>>();
  for (const n of byId.values()) {
    if (n.isAscendancy) continue;
    for (const nb of n.neighbors) {
      const nbNode = byId.get(nb);
      if (nbNode === undefined || nbNode.isAscendancy) continue;
      let s1 = adj.get(n.id);
      if (s1 === undefined) {
        s1 = new Set<number>();
        adj.set(n.id, s1);
      }
      s1.add(nb);
      let s2 = adj.get(nb);
      if (s2 === undefined) {
        s2 = new Set<number>();
        adj.set(nb, s2);
      }
      s2.add(n.id);
    }
  }
  const startId = byId.has(54447)
    ? 54447
    : ([...byId.values()].find((n) => n.isClassStart && n.name.toLowerCase() === "witch")?.id ?? 0);
  assert.ok(startId > 0, "expected Witch class start node in topology");
  const parent = new Map<number, number | null>([[startId, null]]);
  const queue: number[] = [startId];
  const sockets: NodeRec[] = [];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cur = queue[qi];
    if (cur === undefined) continue;
    const node = byId.get(cur);
    if (node?.isJewelSocket === true) {
      sockets.push(node);
    }
    for (const nb of adj.get(cur) ?? []) {
      if (!parent.has(nb)) {
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  let bestPair: readonly [NodeRec, NodeRec] | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sockets.length; i += 1) {
    const a = sockets[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < sockets.length; j += 1) {
      const b = sockets[j];
      if (b === undefined) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0 && d < bestDist) {
        bestDist = d;
        bestPair = [a, b];
      }
    }
  }
  assert.ok(
    bestPair !== null && bestDist < 7000,
    `expected 2 nearby jewel sockets, min dist=${bestDist}`,
  );
  const [s1, s2] = bestPair;
  const alloc = new Set<number>();
  const addPath = (target: number): void => {
    for (let cur: number | null = target; cur !== null; cur = parent.get(cur) ?? null) {
      alloc.add(cur);
    }
  };
  addPath(s1.id);
  addPath(s2.id);
  // Allocate >= 4 shared smalls + >= 1 notable inside both sockets' Very Large effective radius.
  let veryLargeRadius = 3700;
  const rawRadii = ownValue(topoRaw, "jewelRadii");
  if (Array.isArray(rawRadii)) {
    for (const entry of rawRadii) {
      if (
        isRecord(entry) &&
        entry.label === "Very Large" &&
        typeof entry.effectiveOuter === "number" &&
        entry.effectiveOuter > 0
      ) {
        veryLargeRadius = Math.max(100, entry.effectiveOuter - 50);
        break;
      }
    }
  }
  let extraSmall = 0;
  let extraNotable = 0;
  for (const n of byId.values()) {
    if (n.isAscendancy || n.isJewelSocket || n.isClassStart || !parent.has(n.id)) continue;
    const d1 = Math.hypot(n.x - s1.x, n.y - s1.y);
    const d2 = Math.hypot(n.x - s2.x, n.y - s2.y);
    if (d1 <= veryLargeRadius && d2 <= veryLargeRadius) {
      if (n.isNotable && extraNotable < 2) {
        addPath(n.id);
        extraNotable += 1;
      } else if (!n.isNotable && extraSmall < 5) {
        addPath(n.id);
        extraSmall += 1;
      }
    }
  }
  return { socket1: s1.id, socket2: s2.id, nodeIds: [...alloc] };
}

function linkOrCopyDir(src: string, dst: string): void {
  try {
    fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
  } catch {
    fs.cpSync(src, dst, { recursive: true });
  }
}

/**
 * Stage a lightweight temp engine view where `PoE2/Modules/Data.lua` sets Very Large
 * `outer = 4600` (effective `3864` with 1.0's 0.84x multiplier / `5520` with 0.5's 1.2x multiplier)
 * so real 0_5 regular sockets 7960 & 26196 naturally overlap on shared allocated Small + Notable
 * passives through real PassiveTree + ModParser (without tripping upstream Data.lua:650 clipping).
 */
function stageOverlappingRadiusEngine(fullEngineDir: string, dstEngineDir: string): void {
  const srcGame = path.join(fullEngineDir, "PoE2");
  const dstGame = path.join(dstEngineDir, "PoE2");
  fs.mkdirSync(dstGame, { recursive: true });
  for (const entry of fs.readdirSync(srcGame, { withFileTypes: true })) {
    const srcPath = path.join(srcGame, entry.name);
    const dstPath = path.join(dstGame, entry.name);
    if (entry.name.toLowerCase() === "modules" && entry.isDirectory()) {
      fs.mkdirSync(dstPath, { recursive: true });
      for (const modEntry of fs.readdirSync(srcPath, { withFileTypes: true })) {
        const mSrc = path.join(srcPath, modEntry.name);
        const mDst = path.join(dstPath, modEntry.name);
        if (modEntry.name.toLowerCase() === "data.lua" && modEntry.isFile()) {
          const origData = fs.readFileSync(mSrc, "utf8");
          const patchedData = origData.replace(
            /\{\s*inner\s*=\s*0,\s*outer\s*=\s*1500,\s*col\s*=\s*"\^xC100FF",\s*label\s*=\s*"Very Large"\s*\}/,
            '{ inner = 0, outer = 4600, col = "^xC100FF", label = "Very Large" }',
          );
          assert.notEqual(patchedData, origData, "expected Very Large jewelRadius in Data.lua");
          fs.writeFileSync(mDst, patchedData, "utf8");
        } else if (modEntry.isDirectory()) {
          linkOrCopyDir(mSrc, mDst);
        } else {
          fs.copyFileSync(mSrc, mDst);
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      linkOrCopyDir(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
  linkOrCopyDir(path.join(fullEngineDir, "Data"), path.join(dstEngineDir, "Data"));
}

function makeTimeLostJewelRaw(opts: {
  readonly title: string;
  readonly base: string;
  readonly smallSpellPct: number;
  readonly notableSpellPct: number;
  readonly smallFireRes: number;
}): string {
  return [
    "Rarity: RARE",
    opts.title,
    opts.base,
    "Radius: Very Large",
    "Implicits: 0",
    "Upgrades Radius to Very Large",
    `Small Passive Skills in Radius also grant ${opts.smallSpellPct}% increased Spell Damage`,
    `Notable Passive Skills in Radius also grant ${opts.notableSpellPct}% increased Spell Damage`,
    `Small Passive Skills in Radius also grant +${opts.smallFireRes}% to Fire Resistance`,
  ].join("\n");
}

function readNumField(obj: unknown, key: string): number {
  assert.equal(isRecord(obj), true, `expected record when reading ${key}`);
  if (!isRecord(obj)) return 0;
  const val = ownValue(obj, key);
  assert.equal(typeof val === "number" && Number.isFinite(val), true, `expected finite ${key}`);
  return typeof val === "number" ? val : 0;
}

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
package.loaded["Modules.CalcBase"] = calcs
LoadModule("Modules/CalcSetup", calcs)
_G.calcs = calcs
local has_reuse_abi = (type(debug) == "table" and type(debug.getinfo) == "function" and (debug.getinfo(calcs.buildModListForNode, "u").nparams or 0) >= 5)
local function call_build_node(env, node, inc_small, include_ks)
  if has_reuse_abi then
    return calcs.buildModListForNode(env, node, nil, inc_small, include_ks)
  end
  return calcs.buildModListForNode(env, node, inc_small, include_ks)
end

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
  local n_ml = call_build_node(env, normal_node, inc_small or 0, false)
  local a_ml = call_build_node(env, attr_node, inc_small or 0, false)
  local no_ml = call_build_node(env, notable_node, inc_small or 0, false)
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

  it("stacks 2 real ModParser-parsed overlapping Time-Lost jewels end-to-end across get_stats, direct_calc, eval_scenario_envelope, and stale jewelHash edits", {
    skip: !hasRealEngine,
  }, async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tl-bridge-"));
    const runtimeDir = path.join(tmpRoot, "runtime");
    const stagedEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(runtimeDir, { recursive: true });
    stageOverlappingRadiusEngine(liveEngineDir, stagedEngineDir);
    const client = new BridgeClient({
      engineDir: stagedEngineDir,
      runtimeDir,
      slotName: "tl_e2e",
      startupTimeoutMs: 30_000,
    });
    try {
      await client.start();
      const topo = await client.call("get_tree_topology", { version: "0_5" }, 20_000);
      const { socket1, socket2, nodeIds } = discoverOverlappingSockets(topo);
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeOverlappingWitchXml("0_5", nodeIds)), mode: "replace" },
        20_000,
      );

      // Baseline (0 Time-Lost jewels)
      const stats0 = ownValue(await client.call("get_stats", {}, 15_000), "stats");
      const baseFireRes = readNumField(stats0, "FireResistTotal");
      const baseDps = readNumField(stats0, "CombinedDPS");
      assert.ok(baseDps > 0, `expected positive baseline Spark DPS, got ${baseDps}`);

      // Equip ONLY Jewel 1 in socket1 to measure exact standalone delta1.
      const jewel1Raw = makeTimeLostJewelRaw({
        title: "Chrono Shard One",
        base: "Time-Lost Sapphire",
        smallSpellPct: 10,
        notableSpellPct: 20,
        smallFireRes: 4,
      });
      await client.call("add_item", { slotName: `Jewel ${socket1}`, raw: jewel1Raw }, 15_000);
      const stats1 = ownValue(await client.call("get_stats", {}, 15_000), "stats");
      const fire1 = readNumField(stats1, "FireResistTotal");
      const dps1 = readNumField(stats1, "CombinedDPS");
      const delta1 = fire1 - baseFireRes;
      assert.ok(
        delta1 > 0,
        `expected Jewel 1 to raise FireResistTotal (${fire1} > ${baseFireRes})`,
      );
      assert.ok(dps1 > baseDps, `expected Jewel 1 to raise CombinedDPS (${dps1} > ${baseDps})`);

      const env1Res = await client.callRaw("eval_scenario_envelope", {}, 20_000);
      const env1Scenarios = ownValue(env1Res, "scenarios");
      const env1PinDps = readNumField(
        isRecord(env1Scenarios) ? ownValue(env1Scenarios, "PinnacleSustained") : undefined,
        "combinedDps",
      );
      assert.ok(
        Math.abs(env1PinDps - dps1) < 1e-2,
        `expected 1-jewel eval_scenario_envelope PinnacleSustained DPS (${env1PinDps}) == get_stats (${dps1})`,
      );

      // Measure standalone Jewel 2 delta2 by unequipping Jewel 1 first, then re-equip both.
      await client.call("unequip_slot", { slotName: `Jewel ${socket1}` }, 15_000);
      await client.call(
        "add_item",
        {
          slotName: `Jewel ${socket2}`,
          raw: makeTimeLostJewelRaw({
            title: "Chrono Shard Two",
            base: "Time-Lost Emerald",
            smallSpellPct: 12,
            notableSpellPct: 25,
            smallFireRes: 6,
          }),
        },
        15_000,
      );
      const statsOnly2 = ownValue(await client.call("get_stats", {}, 15_000), "stats");
      const delta2 = readNumField(statsOnly2, "FireResistTotal") - baseFireRes;
      assert.ok(
        delta2 >= 18,
        `expected Jewel 2 standalone delta2 >= 18 across 3+ smalls, got ${delta2}`,
      );

      // Equip Jewel 1 alongside Jewel 2 (overlapping on shared smalls + notable).
      await client.call("add_item", { slotName: `Jewel ${socket1}`, raw: jewel1Raw }, 15_000);
      const stats2 = ownValue(await client.call("get_stats", {}, 15_000), "stats");
      const fire2 = readNumField(stats2, "FireResistTotal");
      const dps2 = readNumField(stats2, "CombinedDPS");
      // Exact additive equality proves neither jewel was swallowed nor double-counted.
      assert.equal(
        fire2,
        baseFireRes + delta1 + delta2,
        `expected exact additive FireResistTotal (${baseFireRes} + ${delta1} + ${delta2}), got ${fire2}`,
      );
      assert.ok(
        dps2 > dps1,
        `expected overlapping Jewel 2 to strictly increase CombinedDPS (${dps2} > ${dps1})`,
      );

      const diag2 = await client.call("get_engine_diagnostics", {}, 10_000);
      const tlShield = ownValue(diag2, "timeLostOverlapShield");
      assert.equal(isRecord(tlShield), true, "expected timeLostOverlapShield in diagnostics");
      if (isRecord(tlShield)) {
        const installed = ownValue(tlShield, "installed");
        const nativeFixed = ownValue(tlShield, "nativeFixed");
        const triggeredCount = readNumField(tlShield, "triggeredCount");
        assert.equal(installed === true || nativeFixed === true, true);
        if (installed === true) {
          assert.ok(
            triggeredCount > 0,
            `expected triggeredCount > 0 on overlapping Time-Lost build, got ${triggeredCount}`,
          );
        }
      }

      // direct_calc and eval_scenario_envelope (which uses package.loaded["Modules.Calcs"]) must agree with get_stats.
      const direct2 = ownValue(await client.call("direct_calc", {}, 15_000), "stats");
      assert.ok(
        Math.abs(readNumField(direct2, "CombinedDPS") - dps2) < 1e-2,
        "expected direct_calc CombinedDPS to match get_stats with 2 overlapping Time-Lost jewels",
      );
      assert.equal(readNumField(direct2, "FireResistTotal"), fire2);

      const env2Res = await client.callRaw("eval_scenario_envelope", {}, 20_000);
      const env2Scenarios = ownValue(env2Res, "scenarios");
      const env2PinDps = readNumField(
        isRecord(env2Scenarios) ? ownValue(env2Scenarios, "PinnacleSustained") : undefined,
        "combinedDps",
      );
      assert.ok(
        Math.abs(env2PinDps - dps2) < 1e-2,
        `expected 2-jewel eval_scenario_envelope PinnacleSustained DPS (${env2PinDps}) == get_stats (${dps2})`,
      );
      assert.ok(
        env2PinDps > env1PinDps,
        `expected eval_scenario_envelope PinnacleSustained DPS to increase with overlapping Jewel 2 (${env2PinDps} > ${env1PinDps})`,
      );

      // Mutate Jewel 2 in-place to verify ensure_cache_fresh invalidates stale jewelHash and recalculates.
      await client.call(
        "add_item",
        {
          slotName: `Jewel ${socket2}`,
          raw: makeTimeLostJewelRaw({
            title: "Chrono Shard Two Upgraded",
            base: "Time-Lost Emerald",
            smallSpellPct: 24,
            notableSpellPct: 50,
            smallFireRes: 11,
          }),
        },
        15_000,
      );
      const stats3 = ownValue(await client.call("get_stats", {}, 15_000), "stats");
      const fire3 = readNumField(stats3, "FireResistTotal");
      const dps3 = readNumField(stats3, "CombinedDPS");
      const expectedDelta2Upgraded = (delta2 / 6) * 11;
      assert.equal(
        fire3,
        baseFireRes + delta1 + expectedDelta2Upgraded,
        `expected exact stale jewelHash refresh FireResistTotal (${baseFireRes + delta1 + expectedDelta2Upgraded}), got ${fire3}`,
      );
      assert.ok(
        dps3 > dps2,
        `expected stale jewelHash refresh to increase CombinedDPS (${dps3} > ${dps2})`,
      );
      const env3Res = await client.callRaw("eval_scenario_envelope", {}, 20_000);
      const env3Scenarios = ownValue(env3Res, "scenarios");
      const env3PinDps = readNumField(
        isRecord(env3Scenarios) ? ownValue(env3Scenarios, "PinnacleSustained") : undefined,
        "combinedDps",
      );
      assert.ok(
        Math.abs(env3PinDps - dps3) < 1e-2,
        `expected updated eval_scenario_envelope PinnacleSustained DPS (${env3PinDps}) == get_stats (${dps3})`,
      );
    } finally {
      await client.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
