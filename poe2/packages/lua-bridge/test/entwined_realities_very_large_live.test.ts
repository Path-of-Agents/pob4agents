// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { ENTWINED_REALITIES_NODE_ID } from "@pob4agents/game-data";
import {
  BridgeClient,
  findDisconnectedPassiveNodes,
  isValidEngineDir,
  loadTreeGraphFromTree,
  locatePoe2Assets,
  parseTreeGraphFromLua,
} from "@pob4agents/lua-bridge";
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

// Real PoE2 1.0 tree paths verified against TreeData/1_0/tree.lua:
// - Druid start: 61525, Oracle start: 42761 -> 11335 -> 5571 -> 47190 -> 32905 (Entwined Realities)
// - Connected path from Druid start (61525) to Keystone Mind Over Matter (#45918):
const DRUID_TO_MOM_PATH = [
  61525, 13855, 64370, 53396, 10156, 59795, 3041, 19240, 46358, 30979, 44733, 1433, 31238, 45918,
] as const;
const ORACLE_ENTWINED_PATH = [42761, 11335, 5571, 47190, ENTWINED_REALITIES_NODE_ID] as const;

// Bilateral boundary nodes around Keystone Mind Over Matter (#45918), all isolated from DRUID_TO_MOM_PATH:
// - #34248 Mana Regeneration (Normal, d = 1243.41 in (966, 1260]): 10% increased Mana Regeneration Rate
// - #31925 Warding Fetish (Notable, d = 1108.32 in (966, 1260])
// - #38596 Curse Effect on Self (Normal, d = 1306.27 in (1260, 1380]): pre-1.0 Medium would hit, 1.0.1 Very Large MUST miss
const NODE_IN_VERY_LARGE_REGEN = 34248;
const NODE_IN_VERY_LARGE_EDGE = 31925;
const NODE_OUTSIDE_VERY_LARGE_PRE_1_0 = 38596;

function makeOracleBuildXml(opts: {
  readonly nodes: readonly number[];
  readonly treeVersion?: string | undefined;
  readonly extraBodyModLine?: string | undefined;
}): string {
  const treeVer = opts.treeVersion ?? "1_0";
  const bodyExtra = opts.extraBodyModLine ? `\n${opts.extraBodyModLine}` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Druid" ascendClassName="Oracle" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="${treeVer}" classId="11" ascendClassId="1" nodes="${opts.nodes.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Mace Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Club
Spiked Club
Quality: 20
Implicits: 0
Adds 10 to 20 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Test Vestments
Expert Waxed Jacket
Implicits: 0
+50 to maximum Life${bodyExtra}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;
}

function readAllocatedSet(treeState: Readonly<Record<string, unknown>>): Set<number> {
  const raw = ownValue(treeState, "allocatedNodes");
  const out = new Set<number>();
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out.add(Math.trunc(v));
      }
    }
  }
  return out;
}

function readNumberStat(statsRes: Readonly<Record<string, unknown>>, key: string): number {
  const bag = isRecord(statsRes.stats) ? statsRes.stats : statsRes;
  const val = ownValue(bag, key);
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

const SHIELD_HARNESS_CASES_CDE_LUA = `
-- Case C: Switch active spec to 0_5 on SAME shield -> 0_5 stays Medium (2), overrideActive=false, treeStateFlag=nil
local mock_spec_05 = {
  treeVersion = "0_5",
  tree = mock_tree_05,
  nodes = mock_tree_05.nodes,
  allocNodes = { [32905] = mock_tree_05.nodes[32905] },
}
current_build.spec = mock_spec_05
mock_spec_cls_b.BuildAllDependsAndPaths(mock_spec_05)
local diag_05 = shield_b.get_diagnostics()
local tree_state_05 = {}
shield_b.attach_diagnostics("get_tree_state", tree_state_05)

-- Case D: Env-disabled on 1_0 -> restores node to radiusIndex=2 and performs ZERO orphan DeallocSingleNode
env_override["POB2_DISABLE_ENTWINED_REALITIES_SHIELD"] = "1"
local disabled_deallocs = 0
local orphan_d = { id = 99921, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_d = {
  treeVersion = "1_0",
  tree = mock_tree_med,
  nodes = mock_tree_med.nodes,
  allocNodes = { [32905] = mock_tree_med.nodes[32905], [99921] = orphan_d },
  DeallocSingleNode = function(self, nd) disabled_deallocs = disabled_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
current_build.spec = mock_spec_d
mock_spec_cls_b.BuildAllDependsAndPaths(mock_spec_d)
local diag_d = shield_b.get_diagnostics()
local tree_state_d = {}
shield_b.attach_diagnostics("get_tree_state", tree_state_d)

-- Case E: Env-disabled + upstream native Very Large on 1_0 -> keeps upstream=4, effective=4, overrideActive=false, zero prune
local disabled_vl_deallocs = 0
local orphan_e = { id = 99931, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_e = {
  treeVersion = "1_0",
  tree = mock_tree_vl,
  nodes = mock_tree_vl.nodes,
  allocNodes = { [32905] = mock_tree_vl.nodes[32905], [99931] = orphan_e },
  DeallocSingleNode = function(self, nd) disabled_vl_deallocs = disabled_vl_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
_G.launch = { main = { tree = { ["1_0"] = mock_tree_vl } } }
local current_build_e = { spec = mock_spec_e }
local mock_spec_cls_e = { BuildAllDependsAndPaths = function() end }
local shield_e = ER.create(function() return mock_spec_cls_e end, { get_build = function() return current_build_e end })
shield_e.ensure_hooks()
mock_spec_cls_e.BuildAllDependsAndPaths(mock_spec_e)
local diag_e = shield_e.get_diagnostics()
local tree_state_e = {}
shield_e.attach_diagnostics("get_tree_state", tree_state_e)

io.stdout:write(dkjson.encode({
  caseA = {
    overrideActive = diag_a.overrideActive,
    overrideSnake = diag_a.entwined_realities_override_active,
    retired = diag_a.retired,
    reason = diag_a.reason,
    modCount = #mock_tree_vl.nodes[32905].modList,
    radiusIndex = mock_tree_vl.nodes[32905].modList[1].value.radiusIndex,
    treeStateFlag = tree_state_a.entwinedRealitiesOverrideActive,
    retiredDeallocs = retired_deallocs,
    orphanKept = mock_spec_a.allocNodes[99901] ~= nil,
  },
  caseB = {
    overrideActive = diag_b.overrideActive,
    overrideSnake = diag_b.entwined_realities_override_active,
    retired = diag_b.retired,
    upstreamRadius = diag_b.upstreamRadiusIndex,
    effectiveRadius = diag_b.effectiveRadiusIndex,
    nodeModCount = node_mod_count_b,
    nodeRadius = node_radius_b,
    parseModUnchanged = (_G.modLib.parseMod == orig_parse_fn_b),
    cacheEntryUnchanged = (_G.modLib.parseModCache[MEDIUM] == med_cache_entry) and (med_cache_entry[1][1].value.radiusIndex == 2),
    treeStateFlag = tree_state_b.entwinedRealitiesOverrideActive,
    globalMedOuter = _G.data.jewelRadius[2].outer,
    activeDeallocs = active_deallocs,
    buildCallsBeforeFirst = build_calls_before_first,
    orphan1Pruned = mock_spec_b.allocNodes[99911] == nil,
    orphan2Pruned = mock_spec_b.allocNodes[99912] == nil,
  },
  caseC = {
    overrideActive = diag_05.overrideActive,
    reason = diag_05.reason,
    node05Radius = mock_tree_05.nodes[32905].modList[1].value.radiusIndex,
    treeStateFlag = tree_state_05.entwinedRealitiesOverrideActive,
  },
  caseD = {
    overrideActive = diag_d.overrideActive,
    reason = diag_d.reason,
    restoredRadius = mock_tree_med.nodes[32905].modList[1].value.radiusIndex,
    disabledDeallocs = disabled_deallocs,
    orphanKept = mock_spec_d.allocNodes[99921] ~= nil,
    treeStateFlag = tree_state_d.entwinedRealitiesOverrideActive,
  },
  caseE = {
    overrideActive = diag_e.overrideActive,
    retired = diag_e.retired,
    reason = diag_e.reason,
    upstreamRadius = diag_e.upstreamRadiusIndex,
    effectiveRadius = diag_e.effectiveRadiusIndex,
    nodeRadius = mock_tree_vl.nodes[32905].modList[1].value.radiusIndex,
    disabledVlDeallocs = disabled_vl_deallocs,
    orphanKept = mock_spec_e.allocNodes[99931] ~= nil,
    treeStateFlag = tree_state_e.entwinedRealitiesOverrideActive,
  },
}), "\\n")
io.stdout:flush()
`;

function buildShieldHarnessLua(luaDir: string): string {
  return `
local ER = dofile(${JSON.stringify(`${luaDir}/poe2_entwined_realities_shield.lua`)})
local MEDIUM = "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"
local VERY_LARGE = "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"

local env_override = {}
local orig_getenv = os.getenv
os.getenv = function(k)
  if env_override[k] ~= nil then return env_override[k] end
  return orig_getenv(k)
end

-- Case A: Upstream 1_0 already parses Very Large -> radiusIndex = 4 (auto-retire, zero prune, zero cache mutation)
_G.data = { jewelRadius = { { outer = 1000 }, { outer = 1150 }, { outer = 1300 }, { outer = 1500 } } }
local orig_vl_entry = { { { flags = 0, keywordFlags = 0, name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } }, nil }
local orig_parse_fn_a = function(line)
  if line == VERY_LARGE then
    return { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } }, nil
  end
  return nil, line
end
_G.modLib = { parseModCache = { [VERY_LARGE] = orig_vl_entry }, parseMod = orig_parse_fn_a }
local mock_tree_vl = {
  treeVersion = "1_0",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { VERY_LARGE },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } },
    },
  },
}
local retired_deallocs = 0
local mock_spec_cls_a = { BuildAllDependsAndPaths = function() end }
local orphan_a = { id = 99901, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local mock_spec_a = {
  treeVersion = "1_0",
  tree = mock_tree_vl,
  nodes = mock_tree_vl.nodes,
  allocNodes = { [32905] = mock_tree_vl.nodes[32905], [99901] = orphan_a },
  DeallocSingleNode = function(self, nd) retired_deallocs = retired_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
local mock_build_a = { spec = mock_spec_a }
local shield_a = ER.create(function() return mock_spec_cls_a end, { get_build = function() return mock_build_a end })
shield_a.ensure_hooks()
mock_spec_cls_a.BuildAllDependsAndPaths(mock_spec_a)
local diag_a = shield_a.get_diagnostics()
local tree_state_a = {}
shield_a.attach_diagnostics("get_tree_state", tree_state_a)

-- Case B: Upstream 1_0 parses Medium -> radiusIndex = 2 (active 1.0.1 override, zero global modLib/jewelRadius mutation, single BuildAllDependsAndPaths, cascading orphan prune)
local med_cache_entry = { { { flags = 0, keywordFlags = 0, name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } }, nil }
local orig_parse_fn_b = function(line)
  if line == MEDIUM then
    return { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } }, nil
  end
  return nil, line
end
_G.modLib = { parseModCache = { [MEDIUM] = med_cache_entry }, parseMod = orig_parse_fn_b }
local mock_tree_med = {
  treeVersion = "1_0",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { MEDIUM },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } },
    },
  },
  ProcessStats = function(self, node)
    local mods = _G.modLib.parseMod(node.sd[1])
    node.modList = mods or {}
  end,
}
local mock_tree_05 = {
  treeVersion = "0_5",
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle", connectedToStart = true,
      sd = { MEDIUM },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } },
    },
  },
}
_G.launch = { main = { tree = { ["1_0"] = mock_tree_med, ["0_5"] = mock_tree_05 } } }

local active_deallocs = 0
local build_calls_b = 0
local orphan_b1 = { id = 99911, type = "Normal", connectedToStart = false, intuitiveLeapLikesAffecting = {} }
local orphan_b2 = { id = 99912, type = "Normal", connectedToStart = true, intuitiveLeapLikesAffecting = {} }
local mock_spec_cls_b = {
  BuildAllDependsAndPaths = function(self)
    build_calls_b = build_calls_b + 1
    if self.allocNodes[99911] == nil and self.allocNodes[99912] ~= nil then
      self.allocNodes[99912].connectedToStart = false
    end
  end,
}
local mock_spec_b = {
  treeVersion = "1_0",
  tree = mock_tree_med,
  nodes = mock_tree_med.nodes,
  allocNodes = { [32905] = mock_tree_med.nodes[32905], [99911] = orphan_b1, [99912] = orphan_b2 },
  DeallocSingleNode = function(self, nd) active_deallocs = active_deallocs + 1; self.allocNodes[nd.id] = nil end,
}
local current_build = { spec = mock_spec_b }
local shield_b = ER.create(function() return mock_spec_cls_b end, { get_build = function() return current_build end })
shield_b.ensure_hooks()
local build_calls_before_first = build_calls_b
mock_spec_cls_b.BuildAllDependsAndPaths(mock_spec_b)
local diag_b = shield_b.get_diagnostics()
local node_mod_count_b = #mock_tree_med.nodes[32905].modList
local node_radius_b = mock_tree_med.nodes[32905].modList[1].value.radiusIndex
local tree_state_b = {}
shield_b.attach_diagnostics("get_tree_state", tree_state_b)
${SHIELD_HARNESS_CASES_CDE_LUA}`;
}

describe("live PoB2 1.0.1 Entwined Realities Very Large jump shield", () => {
  it("enforces bilateral (966, 1260] vs (1260, 1380] boundary, stat effect, unallocated/gear-only keystone rejection, global radius purity, and offline graph parity", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-entwined-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "entwined_realities_live",
    });
    await client.start();
    try {
      // 1. Baseline: Oracle with Entwined Realities (#32905) + allocated Keystone Mind Over Matter (#45918)
      const baseNodes = [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH];
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeOracleBuildXml({ nodes: baseNodes })), mode: "replace" },
        30_000,
      );
      const baseStats = await client.call("get_stats", {}, 15_000);
      const baseManaRegen = readNumberStat(baseStats, "ManaRegenRecovery");
      const diagBase = await client.call("get_engine_diagnostics", {}, 15_000);
      const erDiag = ownValue(diagBase, "entwinedRealitiesShield");
      assert.ok(isRecord(erDiag), "engine diagnostics must include entwinedRealitiesShield");
      assert.equal(ownValue(erDiag, "installed"), true);
      assert.equal(ownValue(erDiag, "allocatedInBuild"), true);
      assert.equal(ownValue(erDiag, "effectiveRadiusIndex"), 4);

      const upstreamNativeVl = ownValue(erDiag, "retired") === true;
      const baseTreeState = await client.call("get_tree_state", {}, 15_000);
      if (upstreamNativeVl) {
        assert.equal(ownValue(erDiag, "reason"), "upstream_very_large");
        assert.equal(ownValue(erDiag, "upstreamRadiusIndex"), 4);
        assert.equal(ownValue(erDiag, "effectiveRadiusIndex"), 4);
        assert.equal(ownValue(erDiag, "overrideActive"), false);
        assert.equal(ownValue(erDiag, "entwined_realities_override_active"), false);
        assert.equal(ownValue(erDiag, "unallocKeystoneOrphansPruned"), 0);
        assert.equal(ownValue(baseTreeState, "entwinedRealitiesOverrideActive"), undefined);
      } else {
        assert.equal(ownValue(erDiag, "overrideActive"), true);
        assert.equal(ownValue(baseTreeState, "entwinedRealitiesOverrideActive"), true);
      }

      // 2. Bilateral boundary check:
      //    - #34248 (d=1243.41) & #31925 (d=1108.32) in (966, 1260] MUST stay allocated & apply stats
      //    - #38596 (d=1306.27) in (1260, 1380] MUST be pruned when shield is active (offline graph always drops it)
      const jumpNodes = [
        ...baseNodes,
        NODE_IN_VERY_LARGE_REGEN,
        NODE_IN_VERY_LARGE_EDGE,
        NODE_OUTSIDE_VERY_LARGE_PRE_1_0,
      ];
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeOracleBuildXml({ nodes: jumpNodes })), mode: "replace" },
        30_000,
      );
      const jumpTreeState = await client.call("get_tree_state", {}, 15_000);
      const jumpAlloc = readAllocatedSet(jumpTreeState);
      assert.equal(
        jumpAlloc.has(NODE_IN_VERY_LARGE_REGEN),
        true,
        "node #34248 (d=1243.41 in (966,1260]) must stay allocated without connection",
      );
      assert.equal(
        jumpAlloc.has(NODE_IN_VERY_LARGE_EDGE),
        true,
        "node #31925 (d=1108.32 in (966,1260]) must stay allocated without connection",
      );
      if (!upstreamNativeVl) {
        assert.equal(
          jumpAlloc.has(NODE_OUTSIDE_VERY_LARGE_PRE_1_0),
          false,
          "node #38596 (d=1306.27 in (1260,1380]) must be pruned (strict 1260 cutoff)",
        );
      }

      const jumpStats = await client.call("get_stats", {}, 15_000);
      const jumpManaRegen = readNumberStat(jumpStats, "ManaRegenRecovery");
      assert.ok(
        jumpManaRegen > baseManaRegen,
        `jump-allocated Mana Regeneration (#34248) must increase ManaRegenRecovery (base=${baseManaRegen}, after=${jumpManaRegen})`,
      );

      // 3. Without Entwined Realities (#32905): jump nodes MUST be pruned, override notice flag absent
      const withoutErNodes = [
        ...DRUID_TO_MOM_PATH,
        42761,
        11335,
        5571,
        47190,
        NODE_IN_VERY_LARGE_REGEN,
        NODE_IN_VERY_LARGE_EDGE,
      ];
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(makeOracleBuildXml({ nodes: withoutErNodes })),
          mode: "replace",
        },
        30_000,
      );
      const withoutErState = await client.call("get_tree_state", {}, 15_000);
      const withoutErAlloc = readAllocatedSet(withoutErState);
      assert.equal(withoutErAlloc.has(NODE_IN_VERY_LARGE_REGEN), false);
      assert.equal(withoutErAlloc.has(NODE_IN_VERY_LARGE_EDGE), false);
      assert.equal(ownValue(withoutErState, "entwinedRealitiesOverrideActive"), undefined);

      // 4. Gear-only Keystone (Mind Over Matter granted on item, NOT allocated on passive tree):
      //    even WITH Entwined Realities (#32905) allocated, #58215 MUST be pruned
      const gearOnlyNodes = [61525, ...ORACLE_ENTWINED_PATH, NODE_IN_VERY_LARGE_REGEN];
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeOracleBuildXml({
              nodes: gearOnlyNodes,
              extraBodyModLine: "Mind Over Matter",
            }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const gearOnlyState = await client.call("get_tree_state", {}, 15_000);
      const gearOnlyAlloc = readAllocatedSet(gearOnlyState);
      assert.equal(
        gearOnlyAlloc.has(ENTWINED_REALITIES_NODE_ID),
        true,
        "Entwined Realities (#32905) itself remains allocated",
      );
      if (!upstreamNativeVl) {
        assert.equal(
          gearOnlyAlloc.has(NODE_IN_VERY_LARGE_REGEN),
          false,
          "gear-only Mind Over Matter keystone must NOT allow Entwined Realities jump",
        );
      }

      // 5. Global jewel radii MUST stay untouched (exact PoE2 1.0 calibrated values: 840 / 966 / 1092 / 1260)
      const topo = await client.call("get_tree_topology", { version: "1_0" }, 30_000);
      const rawRadii = ownValue(topo, "jewelRadii");
      assert.ok(Array.isArray(rawRadii) && rawRadii.length >= 4);
      const byIdx = new Map<number, number>();
      for (const entry of rawRadii) {
        if (
          isRecord(entry) &&
          typeof entry.index === "number" &&
          typeof entry.effectiveOuter === "number"
        ) {
          byIdx.set(entry.index, Math.round(entry.effectiveOuter * 100) / 100);
        }
      }
      assert.equal(byIdx.get(1), 840, "Small jewel radius must stay 1000 * 0.84 = 840");
      assert.equal(byIdx.get(2), 966, "Medium jewel radius must stay 1150 * 0.84 = 966");
      assert.equal(byIdx.get(3), 1092, "Large jewel radius must stay 1300 * 0.84 = 1092");
      assert.equal(byIdx.get(4), 1260, "Very Large jewel radius must stay 1500 * 0.84 = 1260");

      // 6. Offline TreeGraphData parity against real engine TreeData/1_0/tree.lua
      const graph = loadTreeGraphFromTree(LIVE_ENGINE_DIR, "1_0");
      assert.ok(graph !== null, "loadTreeGraphFromTree must load 1_0 tree");
      const discValid = findDisconnectedPassiveNodes(
        [...baseNodes, NODE_IN_VERY_LARGE_REGEN, NODE_IN_VERY_LARGE_EDGE],
        graph,
        { className: "Druid", classId: 11, ascendClassName: "Oracle" },
      );
      assert.equal(discValid.disconnectedNodesDropped, 0);
      assert.deepEqual(discValid.droppedNodeIds, []);

      const discOutside = findDisconnectedPassiveNodes(
        [...baseNodes, NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
        graph,
        { className: "Druid", classId: 11, ascendClassName: "Oracle" },
      );
      assert.deepEqual(discOutside.droppedNodeIds, [NODE_OUTSIDE_VERY_LARGE_PRE_1_0]);

      const discNoEr = findDisconnectedPassiveNodes(withoutErNodes, graph, {
        className: "Druid",
        classId: 11,
        ascendClassName: "Oracle",
      });
      assert.deepEqual(discNoEr.droppedNodeIds, [
        NODE_IN_VERY_LARGE_EDGE,
        NODE_IN_VERY_LARGE_REGEN,
      ]);

      const discNoKeystone = findDisconnectedPassiveNodes(gearOnlyNodes, graph, {
        className: "Druid",
        classId: 11,
        ascendClassName: "Oracle",
      });
      assert.deepEqual(discNoKeystone.droppedNodeIds, [NODE_IN_VERY_LARGE_REGEN]);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("gates 0_4 and 0_5 to native Medium (no 1.0.1 leakage) and preserves zero state pollution across same-worker 1_0 -> 0_5 -> 1_0 switches", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-entwined-versions-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "entwined_realities_versions",
    });
    await client.start();
    try {
      const baseNodes = [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH];

      // Real isolated nodes around Mind Over Matter (#45918) across 0_4, 0_5, 1_0:
      // - #26739: d = 877.47 (inside Medium 966 on 0_4/0_5/1_0)
      // - #27674: d = 971.48 (outside Medium 966 on 0_4/0_5; inside Very Large 1260 on 1_0)
      // - #5088 (0_4, d = 1326.79) / #38596 (0_5 & 1_0, d = 1306.27): d ~ 1300 (outside on all)
      // - #48618: d ~ 1409 (outside on all)
      const NODE_MED_877 = 26739;
      const NODE_971 = 27674;
      const NODE_04_1327 = 5088;
      const NODE_1409 = 48618;

      const tree10Text = fs.readFileSync(
        path.join(LIVE_ENGINE_DIR, "PoE2", "TreeData", "1_0", "tree.lua"),
        "utf8",
      );
      const engine10NativeVl = tree10Text.includes(
        "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills",
      );

      const checkVersion = async (opts: {
        readonly ver: "0_4" | "0_5" | "1_0";
        readonly probeNodes: readonly number[];
        readonly expectKept: readonly number[];
        readonly expectDropped: readonly number[];
        readonly expectOverride: boolean;
        readonly expectRetired?: boolean;
      }) => {
        const reqNodes = [...baseNodes, ...opts.probeNodes];
        await client.call(
          "import_code",
          {
            code: xmlToShareCode(makeOracleBuildXml({ nodes: reqNodes, treeVersion: opts.ver })),
            mode: "replace",
          },
          30_000,
        );
        const ts = await client.call("get_tree_state", {}, 15_000);
        const alloc = readAllocatedSet(ts);
        const diag = await client.call("get_engine_diagnostics", {}, 15_000);
        const erDiag = ownValue(diag, "entwinedRealitiesShield");
        assert.ok(isRecord(erDiag), `ver=${opts.ver}: missing entwinedRealitiesShield`);
        assert.equal(
          ownValue(erDiag, "overrideActive"),
          opts.expectOverride,
          `ver=${opts.ver}: unexpected overrideActive`,
        );
        if (opts.expectRetired !== undefined) {
          assert.equal(ownValue(erDiag, "retired"), opts.expectRetired, `ver=${opts.ver}: retired`);
          if (opts.expectRetired) {
            assert.equal(ownValue(erDiag, "reason"), "upstream_very_large");
            assert.equal(ownValue(erDiag, "upstreamRadiusIndex"), 4);
            assert.equal(ownValue(erDiag, "effectiveRadiusIndex"), 4);
            assert.equal(ownValue(erDiag, "overrideActive"), false);
            assert.equal(ownValue(erDiag, "unallocKeystoneOrphansPruned"), 0);
          }
        }
        assert.equal(
          ownValue(ts, "entwinedRealitiesOverrideActive"),
          opts.expectOverride ? true : undefined,
          `ver=${opts.ver}: unexpected treeState notice flag`,
        );

        for (const id of opts.expectKept) {
          assert.equal(alloc.has(id), true, `ver=${opts.ver}: expected node #${id} kept in engine`);
        }
        if (opts.expectRetired !== true) {
          for (const id of opts.expectDropped) {
            assert.equal(
              alloc.has(id),
              false,
              `ver=${opts.ver}: expected node #${id} dropped in engine`,
            );
          }
        }

        // Offline TreeGraphData parity for exact same treeVersion
        const offlineGraph = loadTreeGraphFromTree(LIVE_ENGINE_DIR, opts.ver);
        assert.ok(offlineGraph !== null, `ver=${opts.ver}: loadTreeGraphFromTree failed`);
        const disc = findDisconnectedPassiveNodes(reqNodes, offlineGraph, {
          className: "Druid",
          classId: 11,
          ascendClassName: "Oracle",
        });
        assert.deepEqual(
          disc.droppedNodeIds,
          [...opts.expectDropped].sort((a, b) => a - b),
          `ver=${opts.ver}: offline validator must match expected pruned set`,
        );
      };

      // 1. Live 1_0 -> Very Large (1260) active (override on <=0.27, retired native on >=0.28)
      await checkVersion({
        ver: "1_0",
        probeNodes: [
          NODE_MED_877,
          NODE_971,
          NODE_IN_VERY_LARGE_REGEN,
          NODE_OUTSIDE_VERY_LARGE_PRE_1_0,
          NODE_1409,
        ],
        expectKept: [NODE_MED_877, NODE_971, NODE_IN_VERY_LARGE_REGEN],
        expectDropped: [NODE_OUTSIDE_VERY_LARGE_PRE_1_0, NODE_1409],
        expectOverride: !engine10NativeVl,
        expectRetired: engine10NativeVl,
      });

      // 2. Same worker switches 1_0 -> 0_5 -> native Medium (966), zero leakage
      await checkVersion({
        ver: "0_5",
        probeNodes: [NODE_MED_877, NODE_971, NODE_OUTSIDE_VERY_LARGE_PRE_1_0, NODE_1409],
        expectKept: [NODE_MED_877],
        expectDropped: [NODE_971, NODE_OUTSIDE_VERY_LARGE_PRE_1_0, NODE_1409],
        expectOverride: false,
      });

      // 3. Same worker checks 0_4 -> native Medium (966), zero leakage
      await checkVersion({
        ver: "0_4",
        probeNodes: [NODE_MED_877, NODE_971, NODE_04_1327, NODE_1409],
        expectKept: [NODE_MED_877],
        expectDropped: [NODE_971, NODE_04_1327, NODE_1409],
        expectOverride: false,
      });

      // 4. Same worker switches back 0_4 -> 1_0 -> Very Large (1260) cleanly re-activates/retires
      await checkVersion({
        ver: "1_0",
        probeNodes: [
          NODE_MED_877,
          NODE_971,
          NODE_IN_VERY_LARGE_REGEN,
          NODE_OUTSIDE_VERY_LARGE_PRE_1_0,
          NODE_1409,
        ],
        expectKept: [NODE_MED_877, NODE_971, NODE_IN_VERY_LARGE_REGEN],
        expectDropped: [NODE_OUTSIDE_VERY_LARGE_PRE_1_0, NODE_1409],
        expectOverride: !engine10NativeVl,
        expectRetired: engine10NativeVl,
      });
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("verifies LuaJIT self-retirement, zero global cache mutation, non-1_0 isolation, and tri-state orphan pruning (disabled/retired/active)", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-entwined-retire-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const res = runLuajitHarness(
        LIVE_ENGINE_DIR,
        runtimeDir,
        "entwined-retire",
        buildShieldHarnessLua(luaDir),
      );
      const caseA = ownValue(res, "caseA");
      const caseB = ownValue(res, "caseB");
      const caseC = ownValue(res, "caseC");
      const caseD = ownValue(res, "caseD");
      const caseE = ownValue(res, "caseE");
      assert.ok(isRecord(caseA));
      assert.ok(isRecord(caseB));
      assert.ok(isRecord(caseC));
      assert.ok(isRecord(caseD));
      assert.ok(isRecord(caseE));

      // Case A: retired -> zero extra pruning, zero override
      assert.equal(ownValue(caseA, "overrideActive"), false);
      assert.equal(ownValue(caseA, "overrideSnake"), false);
      assert.equal(ownValue(caseA, "retired"), true);
      assert.equal(ownValue(caseA, "reason"), "upstream_very_large");
      assert.equal(ownValue(caseA, "modCount"), 1);
      assert.equal(ownValue(caseA, "radiusIndex"), 4);
      assert.equal(ownValue(caseA, "treeStateFlag"), undefined);
      assert.equal(ownValue(caseA, "retiredDeallocs"), 0);
      assert.equal(ownValue(caseA, "orphanKept"), true);

      // Case B: active 1_0 -> targeted node upgrade, zero global modLib/jewelRadius mutation, cascading prune converged
      assert.equal(ownValue(caseB, "overrideActive"), true);
      assert.equal(ownValue(caseB, "overrideSnake"), true);
      assert.equal(ownValue(caseB, "retired"), false);
      assert.equal(ownValue(caseB, "upstreamRadius"), 2);
      assert.equal(ownValue(caseB, "effectiveRadius"), 4);
      assert.equal(ownValue(caseB, "nodeModCount"), 1);
      assert.equal(ownValue(caseB, "nodeRadius"), 4);
      assert.equal(ownValue(caseB, "parseModUnchanged"), true);
      assert.equal(ownValue(caseB, "cacheEntryUnchanged"), true);
      assert.equal(ownValue(caseB, "treeStateFlag"), true);
      assert.equal(ownValue(caseB, "globalMedOuter"), 1150);
      assert.equal(ownValue(caseB, "buildCallsBeforeFirst"), 0);
      assert.equal(ownValue(caseB, "activeDeallocs"), 2);
      assert.equal(ownValue(caseB, "orphan1Pruned"), true);
      assert.equal(ownValue(caseB, "orphan2Pruned"), true);

      // Case C: 0_5 untouched alongside 1_0
      assert.equal(ownValue(caseC, "overrideActive"), false);
      assert.equal(ownValue(caseC, "reason"), "non_1_0_tree_version");
      assert.equal(ownValue(caseC, "node05Radius"), 2);
      assert.equal(ownValue(caseC, "treeStateFlag"), undefined);

      // Case D: env disabled + native Medium -> restored node to Medium (2), zero extra pruning
      assert.equal(ownValue(caseD, "overrideActive"), false);
      assert.equal(ownValue(caseD, "reason"), "env_disabled");
      assert.equal(ownValue(caseD, "restoredRadius"), 2);
      assert.equal(ownValue(caseD, "disabledDeallocs"), 0);
      assert.equal(ownValue(caseD, "orphanKept"), true);
      assert.equal(ownValue(caseD, "treeStateFlag"), undefined);

      // Case E: env disabled + upstream native Very Large -> keeps upstream=4, effective=4, overrideActive=false, zero pruning
      assert.equal(ownValue(caseE, "overrideActive"), false);
      assert.equal(ownValue(caseE, "retired"), false);
      assert.equal(ownValue(caseE, "reason"), "env_disabled");
      assert.equal(ownValue(caseE, "upstreamRadius"), 4);
      assert.equal(ownValue(caseE, "effectiveRadius"), 4);
      assert.equal(ownValue(caseE, "nodeRadius"), 4);
      assert.equal(ownValue(caseE, "disabledVlDeallocs"), 0);
      assert.equal(ownValue(caseE, "orphanKept"), true);
      assert.equal(ownValue(caseE, "treeStateFlag"), undefined);

      // 4-quadrant parseTreeGraphFromLua parity using real 1_0 tree.lua (synthesizes both Medium & Very Large)
      const tree10Path = path.join(LIVE_ENGINE_DIR, "PoE2", "TreeData", "1_0", "tree.lua");
      const rawTree10 = fs.readFileSync(tree10Path, "utf8");
      const MED_STAT =
        "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";
      const VL_STAT =
        "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree";
      const hasMed = rawTree10.includes(MED_STAT);
      const hasVl = rawTree10.includes(VL_STAT);
      assert.ok(
        hasMed || hasVl,
        "1_0 tree.lua must contain Medium or Very Large Entwined Realities stat",
      );
      const medLua = hasMed ? rawTree10 : rawTree10.replace(VL_STAT, MED_STAT);
      const vlLua = hasVl ? rawTree10 : rawTree10.replace(MED_STAT, VL_STAT);
      assert.notEqual(vlLua, medLua);
      const baseNodes = [...DRUID_TO_MOM_PATH, ...ORACLE_ENTWINED_PATH];
      const probeNodes = [
        ...baseNodes,
        27674,
        NODE_IN_VERY_LARGE_REGEN,
        NODE_OUTSIDE_VERY_LARGE_PRE_1_0,
      ];
      const checkOpts = { className: "Druid", classId: 11, ascendClassName: "Oracle" } as const;

      const gVlDisabled = parseTreeGraphFromLua(vlLua, {
        treeVersion: "1_0",
        previewDisabled: true,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gVlDisabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
        "native Very Large + disabled must still keep d=971 & d=1243 and drop d=1306",
      );
      const gVlEnabled = parseTreeGraphFromLua(vlLua, {
        treeVersion: "1_0",
        previewDisabled: false,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gVlEnabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
      );
      const gMedDisabled = parseTreeGraphFromLua(medLua, {
        treeVersion: "1_0",
        previewDisabled: true,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gMedDisabled, checkOpts).droppedNodeIds,
        [27674, NODE_IN_VERY_LARGE_REGEN, NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
        "native Medium + disabled must drop d=971 & d=1243 & d=1306",
      );
      const gMedEnabled = parseTreeGraphFromLua(medLua, {
        treeVersion: "1_0",
        previewDisabled: false,
      });
      assert.deepEqual(
        findDisconnectedPassiveNodes(probeNodes, gMedEnabled, checkOpts).droppedNodeIds,
        [NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
