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
  readonly extraBodyModLine?: string | undefined;
}): string {
  const bodyExtra = opts.extraBodyModLine ? `\n${opts.extraBodyModLine}` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Druid" ascendClassName="Oracle" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="11" ascendClassId="1" nodes="${opts.nodes.join(",")}"/>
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

      const baseTreeState = await client.call("get_tree_state", {}, 15_000);
      if (ownValue(erDiag, "overrideActive") === true) {
        assert.equal(ownValue(baseTreeState, "entwinedRealitiesOverrideActive"), true);
      }

      // 2. Bilateral boundary check:
      //    - #34248 (d=1243.41) & #31925 (d=1108.32) in (966, 1260] MUST stay allocated & apply stats
      //    - #38596 (d=1306.27) in (1260, 1380] MUST be pruned (pre-1.0 1380 must NOT be used)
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
      assert.equal(
        jumpAlloc.has(NODE_OUTSIDE_VERY_LARGE_PRE_1_0),
        false,
        "node #38596 (d=1306.27 in (1260,1380]) must be pruned (strict 1260 cutoff)",
      );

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
      assert.equal(
        gearOnlyAlloc.has(NODE_IN_VERY_LARGE_REGEN),
        false,
        "gear-only Mind Over Matter keystone must NOT allow Entwined Realities jump",
      );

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

  it("auto-retires cleanly via cross-platform LuaJIT harness when upstream already parses Very Large (radiusIndex = 4)", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-entwined-retire-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const bodyLua = `
local ER = dofile(${JSON.stringify(`${luaDir}/poe2_entwined_realities_shield.lua`)})
local MEDIUM = "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"
local VERY_LARGE = "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree"

-- Case A: Upstream already parses Very Large -> radiusIndex = 4 (auto-retire!)
_G.data = { jewelRadius = { { outer = 1000 }, { outer = 1150 }, { outer = 1300 }, { outer = 1500 } } }
local upstream_vl_calls = 0
local orig_vl_entry = { { { flags = 0, keywordFlags = 0, name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } }, nil }
_G.modLib = {
  parseModCache = { [VERY_LARGE] = orig_vl_entry },
  parseMod = function(line)
    upstream_vl_calls = upstream_vl_calls + 1
    if line == VERY_LARGE then
      return { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } }, nil
    end
    return nil, line
  end,
}
local mock_tree_vl = {
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle",
      sd = { VERY_LARGE },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 4, to = { "Notable", "Normal" } } } },
    },
  },
}
local mock_spec_cls_a = { BuildAllDependsAndPaths = function() end }
local mock_build_a = { spec = { tree = mock_tree_vl, nodes = mock_tree_vl.nodes, allocNodes = { [32905] = mock_tree_vl.nodes[32905] } } }
local shield_a = ER.create(function() return mock_spec_cls_a end, { get_build = function() return mock_build_a end })
shield_a.ensure_hooks()
local diag_a = shield_a.get_diagnostics()
local tree_state_a = {}
shield_a.attach_diagnostics("get_tree_state", tree_state_a)

-- Case B: Upstream parses Medium -> radiusIndex = 2 (active 1.0.1 override to radiusIndex = 4, zero global jewelRadius mutation)
_G.modLib = {
  parseModCache = {
    [MEDIUM] = { { { flags = 0, keywordFlags = 0, name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } }, nil },
  },
  parseMod = function(line)
    if line == MEDIUM then
      return { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } }, nil
    end
    return nil, line
  end,
}
local mock_tree_med = {
  nodes = {
    [32905] = {
      id = 32905, stringId = "AscendancyDruid1Notable1", name = "Entwined Realities", ascendancyName = "Oracle",
      sd = { MEDIUM },
      modList = { { name = "AllocateFromNodeRadius", type = "LIST", value = { from = "Keystone", radiusIndex = 2, to = { "Notable", "Normal" } } } },
    },
  },
  ProcessStats = function(self, node)
    local mods = _G.modLib.parseMod(node.sd[1])
    node.modList = mods or {}
  end,
}
local mock_spec_cls_b = { BuildAllDependsAndPaths = function() end }
local mock_build_b = { spec = { tree = mock_tree_med, nodes = mock_tree_med.nodes, allocNodes = { [32905] = mock_tree_med.nodes[32905] } } }
local shield_b = ER.create(function() return mock_spec_cls_b end, { get_build = function() return mock_build_b end })
shield_b.ensure_hooks()
local diag_b = shield_b.get_diagnostics()
local parsed_med = _G.modLib.parseMod(MEDIUM)
local parsed_vl = _G.modLib.parseMod(VERY_LARGE)
local tree_state_b = {}
shield_b.attach_diagnostics("get_tree_state", tree_state_b)

io.stdout:write(dkjson.encode({
  caseA = {
    overrideActive = diag_a.overrideActive,
    overrideSnake = diag_a.entwined_realities_override_active,
    retired = diag_a.retired,
    reason = diag_a.reason,
    modCount = #mock_tree_vl.nodes[32905].modList,
    radiusIndex = mock_tree_vl.nodes[32905].modList[1].value.radiusIndex,
    treeStateFlag = tree_state_a.entwinedRealitiesOverrideActive,
  },
  caseB = {
    overrideActive = diag_b.overrideActive,
    overrideSnake = diag_b.entwined_realities_override_active,
    retired = diag_b.retired,
    upstreamRadius = diag_b.upstreamRadiusIndex,
    effectiveRadius = diag_b.effectiveRadiusIndex,
    nodeModCount = #mock_tree_med.nodes[32905].modList,
    nodeRadius = mock_tree_med.nodes[32905].modList[1].value.radiusIndex,
    parsedMedRadius = parsed_med and parsed_med[1] and parsed_med[1].value.radiusIndex or nil,
    parsedVlRadius = parsed_vl and parsed_vl[1] and parsed_vl[1].value.radiusIndex or nil,
    treeStateFlag = tree_state_b.entwinedRealitiesOverrideActive,
    globalMedOuter = _G.data.jewelRadius[2].outer,
  },
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(LIVE_ENGINE_DIR, runtimeDir, "entwined-retire", bodyLua);
      const caseA = ownValue(res, "caseA");
      const caseB = ownValue(res, "caseB");
      assert.ok(isRecord(caseA));
      assert.ok(isRecord(caseB));

      assert.equal(ownValue(caseA, "overrideActive"), false);
      assert.equal(ownValue(caseA, "overrideSnake"), false);
      assert.equal(ownValue(caseA, "retired"), true);
      assert.equal(ownValue(caseA, "reason"), "upstream_very_large");
      assert.equal(ownValue(caseA, "modCount"), 1);
      assert.equal(ownValue(caseA, "radiusIndex"), 4);
      assert.equal(ownValue(caseA, "treeStateFlag"), undefined);

      assert.equal(ownValue(caseB, "overrideActive"), true);
      assert.equal(ownValue(caseB, "overrideSnake"), true);
      assert.equal(ownValue(caseB, "retired"), false);
      assert.equal(ownValue(caseB, "upstreamRadius"), 2);
      assert.equal(ownValue(caseB, "effectiveRadius"), 4);
      assert.equal(ownValue(caseB, "nodeModCount"), 1);
      assert.equal(ownValue(caseB, "nodeRadius"), 4);
      assert.equal(ownValue(caseB, "parsedMedRadius"), 4);
      assert.equal(ownValue(caseB, "parsedVlRadius"), 4);
      assert.equal(ownValue(caseB, "treeStateFlag"), true);
      assert.equal(ownValue(caseB, "globalMedOuter"), 1150);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
