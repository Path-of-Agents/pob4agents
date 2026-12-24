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
} from "@pob4agents/lua-bridge";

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

async function assertGlobalJewelRadii(client: BridgeClient): Promise<void> {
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
}

function assertOfflineTreeParity(
  baseNodes: readonly number[],
  withoutErNodes: readonly number[],
  gearOnlyNodes: readonly number[],
): void {
  const graph = loadTreeGraphFromTree(LIVE_ENGINE_DIR, "1_0");
  assert.ok(graph !== null, "loadTreeGraphFromTree must load 1_0 tree");
  const checkOpts = { className: "Druid", classId: 11, ascendClassName: "Oracle" } as const;

  const discValid = findDisconnectedPassiveNodes(
    [...baseNodes, NODE_IN_VERY_LARGE_REGEN, NODE_IN_VERY_LARGE_EDGE],
    graph,
    checkOpts,
  );
  assert.equal(discValid.disconnectedNodesDropped, 0);
  assert.deepEqual(discValid.droppedNodeIds, []);

  const discOutside = findDisconnectedPassiveNodes(
    [...baseNodes, NODE_OUTSIDE_VERY_LARGE_PRE_1_0],
    graph,
    checkOpts,
  );
  assert.deepEqual(discOutside.droppedNodeIds, [NODE_OUTSIDE_VERY_LARGE_PRE_1_0]);

  const discNoEr = findDisconnectedPassiveNodes(withoutErNodes, graph, checkOpts);
  assert.deepEqual(discNoEr.droppedNodeIds, [NODE_IN_VERY_LARGE_EDGE, NODE_IN_VERY_LARGE_REGEN]);

  const discNoKeystone = findDisconnectedPassiveNodes(gearOnlyNodes, graph, checkOpts);
  assert.deepEqual(discNoKeystone.droppedNodeIds, [NODE_IN_VERY_LARGE_REGEN]);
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
      assert.equal(
        jumpAlloc.has(NODE_OUTSIDE_VERY_LARGE_PRE_1_0),
        false,
        "node #38596 (d=1306.27 in (1260,1380]) must be pruned (strict 1260 cutoff even when radius override is retired on v0.28.0+)",
      );
      const diagAfterJump = await client.call("get_engine_diagnostics", {}, 15_000);
      const erDiagAfterJump = ownValue(diagAfterJump, "entwinedRealitiesShield");
      assert.ok(isRecord(erDiagAfterJump));
      assert.equal(ownValue(erDiagAfterJump, "orphanPruneGuardActive"), true);
      if (upstreamNativeVl) {
        assert.equal(ownValue(erDiagAfterJump, "overrideActive"), false);
        assert.equal(ownValue(erDiagAfterJump, "retired"), true);
        assert.equal(ownValue(jumpTreeState, "entwinedRealitiesOverrideActive"), undefined);
        assert.ok(
          typeof ownValue(erDiagAfterJump, "unallocKeystoneOrphansPruned") === "number" &&
            Number(ownValue(erDiagAfterJump, "unallocKeystoneOrphansPruned")) >= 1,
          "v0.28.0 decoupled orphan guard must record pruning #38596",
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
      assert.equal(
        gearOnlyAlloc.has(NODE_IN_VERY_LARGE_REGEN),
        false,
        "gear-only Mind Over Matter keystone must NOT allow Entwined Realities jump",
      );

      // 5. Global jewel radii MUST stay untouched (exact PoE2 1.0 calibrated values: 840 / 966 / 1092 / 1260)
      await assertGlobalJewelRadii(client);

      // 6. Offline TreeGraphData parity against real engine TreeData/1_0/tree.lua
      assertOfflineTreeParity(baseNodes, withoutErNodes, gearOnlyNodes);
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
            assert.equal(ownValue(erDiag, "orphanPruneGuardActive"), true);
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
        for (const id of opts.expectDropped) {
          assert.equal(
            alloc.has(id),
            false,
            `ver=${opts.ver}: expected node #${id} dropped in engine`,
          );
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
});
