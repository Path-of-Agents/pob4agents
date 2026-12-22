// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  detectSocketOccupancyFromItems,
  evaluatePruneBranchesLive,
  generateItemAblationVariants,
  preparePruneBranchInventory,
  type RuntimeTreeTopology,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { isRecord, readStringOr } from "@pob4agents/core";
import {
  checkCandidateConflict,
  type EquippedGemInfo,
} from "../src/supports/rank_supports_conflicts.js";

describe("Item affix ablation strips matching Rune headers and maintains Implicits count", () => {
  it("removes the paired Rune header on single-rune items and decrements Implicits", () => {
    const raw = [
      "Rarity: RARE",
      "Iron Greathammer",
      "Expert Great Hammer",
      "Sockets: S",
      "Rune: Greater Iron Rune",
      "Implicits: 1",
      "{enchant}{rune}20% increased Physical Damage",
      "Adds 40 to 80 Physical Damage",
    ].join("\n");

    const variants = generateItemAblationVariants(raw, true);
    const runeVar = variants.find((v) => v.lineText.includes("{enchant}{rune}"));
    assert.ok(runeVar !== undefined);
    assert.equal(runeVar.section, "implicit");
    assert.equal(runeVar.ablatedRaw.includes("Rune: Greater Iron Rune"), false);
    assert.equal(runeVar.ablatedRaw.includes("{enchant}{rune}"), false);
    assert.ok(runeVar.ablatedRaw.includes("Implicits: 0"));
    assert.ok(runeVar.ablatedRaw.includes("Adds 40 to 80 Physical Damage"));
  });

  it("removes only the single matching Rune header on multi-rune items (including duplicates) and preserves non-rune enchants", () => {
    const raw = [
      "Rarity: RARE",
      "Titan Maul",
      "Expert Great Hammer",
      "Sockets: S S S",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Rune: Soul Core of Azcapa",
      "Implicits: 4",
      "{enchant}{rune}20% increased Physical Damage",
      "{enchant}{rune}20% increased Physical Damage",
      "{enchant}{rune}+15 to Spirit",
      "{enchant}Allocates Crushing Blow",
      "Adds 50 to 90 Physical Damage",
    ].join("\n");

    const variants = generateItemAblationVariants(raw, true);
    const runeVars = variants.filter((v) => v.lineText.includes("{rune}"));
    assert.equal(runeVars.length, 3);

    // Ablating the 1st Greater Iron Rune removes only 1 of the 2 Greater Iron Rune headers.
    const firstVar = runeVars[0];
    assert.ok(firstVar !== undefined);
    const firstIronHeaders = firstVar.ablatedRaw
      .split("\n")
      .filter((ln) => ln.trim() === "Rune: Greater Iron Rune");
    assert.equal(firstIronHeaders.length, 1);
    assert.ok(firstVar.ablatedRaw.includes("Rune: Soul Core of Azcapa"));
    assert.ok(firstVar.ablatedRaw.includes("Implicits: 3"));

    // Ablating Soul Core of Azcapa removes ONLY Soul Core of Azcapa, keeping both Iron Runes!
    const azcapaVar = runeVars[2];
    assert.ok(azcapaVar !== undefined);
    assert.equal(azcapaVar.ablatedRaw.includes("Rune: Soul Core of Azcapa"), false);
    assert.equal(
      azcapaVar.ablatedRaw.split("\n").filter((ln) => ln.trim() === "Rune: Greater Iron Rune")
        .length,
      2,
    );
    assert.ok(azcapaVar.ablatedRaw.includes("Implicits: 3"));

    // Non-rune {enchant} ablation keeps ALL 3 Rune: headers untouched!
    const nonRuneEnchant = variants.find((v) => v.lineText === "{enchant}Allocates Crushing Blow");
    assert.ok(nonRuneEnchant !== undefined);
    assert.equal(
      nonRuneEnchant.ablatedRaw.split("\n").filter((ln) => ln.trim().startsWith("Rune:")).length,
      3,
    );
    assert.ok(nonRuneEnchant.ablatedRaw.includes("Implicits: 3"));
  });

  it("skips deleting Rune headers and emits a warning on ambiguous non-1:1 multi-rune or merged rune lines, while still stripping a single multi-line Rune header", () => {
    // 2 distinct Rune headers (A, B) with 3 {rune} mod lines (A1, B1, B2) -> ambiguous non-1:1!
    const multiLineRaw = [
      "Rarity: RARE",
      "Twin Rune Maul",
      "Expert Great Hammer",
      "Sockets: S S",
      "Rune: Rune A",
      "Rune: Rune B",
      "Implicits: 3",
      "{enchant}{rune}10% increased Attack Speed",
      "{enchant}{rune}+20 to Strength",
      "{enchant}{rune}+20 to Dexterity",
      "Adds 30 to 60 Physical Damage",
    ].join("\n");
    const multiVars = generateItemAblationVariants(multiLineRaw, true).filter((v) =>
      v.lineText.includes("{rune}"),
    );
    assert.equal(multiVars.length, 3);
    for (const v of multiVars) {
      assert.ok(v.ablatedRaw.includes("Rune: Rune A"), v.ablatedRaw);
      assert.ok(v.ablatedRaw.includes("Rune: Rune B"), v.ablatedRaw);
      assert.ok(v.ablatedRaw.includes("Implicits: 2"), v.ablatedRaw);
      assert.ok(v.warning?.includes("do not map 1:1"));
    }

    // 2 identical Rune headers merged into 1 combined {rune} line -> homogeneous rune stack:
    // unambiguously strip all matching identical Rune headers so PoB2 does not regenerate them!
    const mergedRaw = [
      "Rarity: RARE",
      "Merged Maul",
      "Expert Great Hammer",
      "Sockets: S S",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Implicits: 1",
      "{enchant}{rune}40% increased Physical Damage",
    ].join("\n");
    const mergedVars = generateItemAblationVariants(mergedRaw, true);
    assert.equal(mergedVars.length, 1);
    const mv = mergedVars[0];
    assert.ok(mv !== undefined);
    assert.equal(
      mv.ablatedRaw.split("\n").filter((ln) => ln.trim() === "Rune: Greater Iron Rune").length,
      0,
    );
    assert.equal(mv.warning, undefined);

    // 1 single Rune header with 2 {rune} lines -> unambiguous single header, removed cleanly!
    const singleMultiRaw = [
      "Rarity: RARE",
      "Single Dual-Line Maul",
      "Expert Great Hammer",
      "Sockets: S",
      "Rune: Soul Core of Dualism",
      "Implicits: 2",
      "{enchant}{rune}+15 to Strength",
      "{enchant}{rune}+15 to Intelligence",
    ].join("\n");
    const singleMultiVars = generateItemAblationVariants(singleMultiRaw, true);
    assert.equal(singleMultiVars.length, 2);
    for (const v of singleMultiVars) {
      assert.equal(v.ablatedRaw.includes("Rune: Soul Core of Dualism"), false);
      assert.equal(v.warning, undefined);
    }
  });
});

describe("Lineage support buildUnique conflict matching across vs within skill groups", () => {
  const uhtredAuguryEquipped: EquippedGemInfo = {
    groupIndex: 2,
    gemIndex: 3,
    name: "Uhtred's Augury",
    nameLow: "uhtred's augury",
    gemIdLow: "metadata/items/gems/uhtredsaugury",
    skillIdLow: "supportuhtredsaugury",
    familiesLow: new Set(["uhtred", "lineage"]),
    isSupport: true,
    isLineage: true,
    isGlobalReservation: false,
  };

  it("allows different Lineage gems from the same family across different skill groups", () => {
    const conflict = checkCandidateConflict(
      {
        gemId: "Metadata/Items/Gems/UhtredsExodus",
        skillId: "SupportUhtredsExodus",
        name: "Uhtred's Exodus",
        gemFamily: "Uhtred",
        isLineage: true,
      },
      [],
      [uhtredAuguryEquipped],
      new Set(),
    );
    assert.equal(conflict, null);
  });

  it("blocks exact same Lineage gem across different skill groups and same-family Lineage gems in the same group", () => {
    const crossGroupDup = checkCandidateConflict(
      {
        gemId: "Metadata/Items/Gems/UhtredsAugury",
        skillId: "SupportUhtredsAugury",
        name: "Uhtred's Augury",
        gemFamily: "Uhtred",
        isLineage: true,
      },
      [],
      [uhtredAuguryEquipped],
      new Set(),
    );
    assert.ok(crossGroupDup !== null);
    assert.equal(crossGroupDup.reason, "build_unique_support_conflict");
    assert.equal(crossGroupDup.conflictGroupIndex, 2);

    const sameGroupFam = checkCandidateConflict(
      {
        gemId: "Metadata/Items/Gems/UhtredsExodus",
        skillId: "SupportUhtredsExodus",
        name: "Uhtred's Exodus",
        gemFamily: "Uhtred",
        isLineage: true,
      },
      [{ ...uhtredAuguryEquipped, groupIndex: 1 }],
      [uhtredAuguryEquipped],
      new Set(),
    );
    assert.ok(sameGroupFam !== null);
    assert.equal(sameGroupFam.reason, "same_group_family_conflict");
  });
});

function buildPruneParityFixture(failRedTextProbe = false) {
  const makeTopoNode = (
    nodeId: number,
    name: string,
    kind: "start" | "small" | "notable" | "jewel",
    neighbors: readonly number[],
    stats: readonly string[] = [],
  ) => ({
    nodeId,
    name,
    x: nodeId * 10,
    y: 10,
    isJewelSocket: kind === "jewel",
    isKeystone: false,
    isNotable: kind === "notable",
    isSmall: kind === "small",
    isClassStart: kind === "start",
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: nodeId,
    stats,
    neighbors,
  });

  const nodes = new Map([
    [1, makeTopoNode(1, "Warrior Start", "start", [2])],
    [2, makeTopoNode(2, "Bridge Node", "small", [1, 44683, 500, 600, 700])],
    [44683, makeTopoNode(44683, "Shadow Start", "start", [2])],
    [500, makeTopoNode(500, "Jewel Socket", "jewel", [2])],
    [
      600,
      makeTopoNode(
        600,
        "Spell Duration Notable",
        "notable",
        [2],
        ["18% increased Skill Effect Duration"],
      ),
    ],
    [700, makeTopoNode(700, "Stray Twig", "small", [2])],
  ]);
  const topology: RuntimeTreeTopology = {
    source: "injected",
    treeVersion: "1_0",
    nodes,
    jewelSockets: [...nodes.values()].filter((n) => n.isJewelSocket),
    keystones: [],
    classStartNodeIds: [1, 44683],
  };
  const graph = topologyToTreeGraph(topology, [1000]).graph;
  const allocatedNodes = [1, 2, 500, 600, 700];
  const baseStats = { CombinedDPS: 100_000, TotalEHP: 40_000 };
  const itemsPayload = {
    slots: [{ name: "Jewel 500", nodeId: 500, selItemId: 10 }],
    items: [
      {
        id: 10,
        name: "Heart of the Well",
        baseName: "Diamond",
        rarity: "UNIQUE",
        raw: "Rarity: UNIQUE\nHeart of the Well\nDiamond\nImplicits: 0",
      },
    ],
  };

  const worker: AnalyzerWorker = {
    slotName: "main",
    lastGoodCode: "",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 0,
    getCaps: () => ({ evalNodePaths: true, evalUnallocatedNotables: true }),
    async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
      if (method === "get_tree_state") {
        return {
          allocatedNodes,
          alternateClassStartNodes: [44683],
          overrides: {},
          sockets: [{ nodeId: 500, charm: false, itemId: 10 }],
        };
      }
      if (method === "get_build_info") {
        return {
          level: 93,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          points: { used: 116, usedMax: 123 },
        };
      }
      if (method === "list_items") return itemsPayload;
      if (method === "list_skills") return { mainSocketGroup: 1, groups: [] };
      if (method === "list_specs") return { activeSpec: 1, specs: [] };
      if (method === "get_weapon_set_state") return { activeWeaponSet: 1, nodeModes: {} };
      if (method === "node_power") return { report: [] };
      if (method === "red_text_probe") {
        if (failRedTextProbe) {
          throw new Error("probe timeout");
        }
        return {
          items: [{ line: "Skill Effect Duration scales unsimulated trigger window" }],
          passives: [],
        };
      }
      if (method === "eval_node_paths") {
        const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
        return {
          baseStats,
          useFullDPS: false,
          evaluatedCount: rawCands.length,
          elapsedMs: 1,
          results: rawCands.map((c) => {
            const nodeIds =
              isRecord(c) && Array.isArray(c.nodeIds)
                ? c.nodeIds.filter((n): n is number => typeof n === "number")
                : [];
            return {
              key: isRecord(c) ? readStringOr(c, "key") : "",
              mode: isRecord(c) ? readStringOr(c, "mode") || "remove" : "remove",
              nodeCount: nodeIds.length,
              outputStats: baseStats,
              deltas: {},
            };
          }),
        };
      }
      return {};
    },
  };
  return { topology, graph, allocatedNodes, itemsPayload, worker };
}

describe("Shared tree plan vs tree prune single source of truth parity", () => {
  it("produces identical safe and protected prune sets for Split Personality bridges, occupied unique jewels, and red-text notables", async () => {
    const { topology, graph, allocatedNodes, itemsPayload, worker } = buildPruneParityFixture();
    const plan = await buildTreePlan(worker, { topologyOverride: topology, graphOverride: graph });
    const socketOcc = detectSocketOccupancyFromItems(
      {
        ok: true,
        game: "poe2",
        slots: itemsPayload.slots,
        items: itemsPayload.items,
        activeItemSetId: 1,
        itemSets: [],
        pob2Version: "0.26.0",
        gamePatch: "1.0.0",
        versionStamp: plan.versionStamp,
      },
      topology,
      allocatedNodes,
    );
    const inv = preparePruneBranchInventory({
      graph,
      treeState: { allocatedNodes, alternateClassStartNodes: [44683] },
      characterLevel: 93,
      socketOcc,
      maxClusterSize: 14,
      includeLongOccupiedSocketDetours: true,
    });
    const pruneRun = await evaluatePruneBranchesLive(worker, {
      graph,
      inventory: inv,
      socketOcc,
      limit: 8,
    });

    assert.deepEqual(
      plan.prune.safe.map((b) => b.key),
      ["rm:700"],
    );
    assert.deepEqual(
      pruneRun.pruneRanked.safe.map((b) => b.key),
      plan.prune.safe.map((b) => b.key),
    );
    assert.deepEqual(
      pruneRun.pruneRanked.protected.map((b) => b.key),
      plan.prune.protected.map((b) => b.key),
    );
    assert.equal(plan.healthHints.unallocatedPoints, 0);
    assert.equal(pruneRun.redTextProtectionDegraded, false);
    assert.deepEqual(pruneRun.pruneWarnings, []);
  });

  it("surfaces [red-text-prune-degraded] warning in both tree plan and prune pipeline when red_text_probe fails", async () => {
    const { topology, graph, allocatedNodes, itemsPayload, worker } = buildPruneParityFixture(true);
    const degradedPlan = await buildTreePlan(worker, {
      topologyOverride: topology,
      graphOverride: graph,
    });
    assert.ok(
      (degradedPlan.warnings ?? []).some((w) => w.includes("[red-text-prune-degraded]")),
      String(degradedPlan.warnings),
    );
    const socketOcc = detectSocketOccupancyFromItems(
      {
        ok: true,
        game: "poe2",
        slots: itemsPayload.slots,
        items: itemsPayload.items,
        activeItemSetId: 1,
        itemSets: [],
        pob2Version: "0.26.0",
        gamePatch: "1.0.0",
        versionStamp: degradedPlan.versionStamp,
      },
      topology,
      allocatedNodes,
    );
    const inv = preparePruneBranchInventory({
      graph,
      treeState: { allocatedNodes, alternateClassStartNodes: [44683] },
      characterLevel: 93,
      socketOcc,
      maxClusterSize: 14,
      includeLongOccupiedSocketDetours: true,
    });
    const degradedPrune = await evaluatePruneBranchesLive(worker, {
      graph,
      inventory: inv,
      socketOcc,
      limit: 8,
    });
    assert.equal(degradedPrune.redTextProtectionDegraded, true);
    assert.ok(
      degradedPrune.pruneWarnings.some((w) => w.includes("[red-text-prune-degraded]")),
      String(degradedPrune.pruneWarnings),
    );
  });
});
