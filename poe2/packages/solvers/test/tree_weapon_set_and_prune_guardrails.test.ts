// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeGraph,
  computeTreeHealthHints,
  enumeratePrunableBranches,
  evaluatePoe2PruneGuardrails,
  extractRedTextMechanicTags,
  findLoadBearingBridgeNodes,
  MANIFOLD_MASTER_NODE_ID,
  planWeaponSetAllocation,
  rankEvaluatedPruneBranches,
  type TreeNode,
} from "@pob4agents/solvers";

function makeNode(
  id: number,
  name: string,
  neighbors: readonly number[],
  extra: Partial<TreeNode> = {},
): TreeNode {
  return {
    id,
    name,
    kind: "small",
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    isJewelSocket: false,
    groupId: 1,
    stats: [],
    neighbors,
    ...extra,
  };
}

describe("Weapon-set 2-set ascendancy cap and Shared U WS_k connectivity", () => {
  it("hard-caps Titan to 2 weapon sets even when WS3 candidates or weaponSetCount=3 are passed", () => {
    const graph = buildTreeGraph([
      makeNode(1, "Warrior Start", [10, 20, 30], { kind: "start", isClassStart: true }),
      makeNode(10, "Slam Notable", [1], { kind: "notable" }),
      makeNode(20, "Defence Notable", [1], { kind: "notable" }),
      makeNode(30, "Hybrid Notable", [1], { kind: "notable" }),
      makeNode(MANIFOLD_MASTER_NODE_ID, "Manifold Master", [], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
      }),
    ]);

    const titanPlan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1],
      candidates: [
        { nodeId: 10, preferredSet: 1, metricGain: 10, metricName: "CombinedDPS" },
        { nodeId: 20, preferredSet: 2, metricGain: 8, metricName: "TotalEHP" },
        { nodeId: 30, preferredSet: 3, metricGain: 12, metricName: "balanced" },
      ],
      characterLevel: 93,
      weaponSetCount: 3,
      unlockContext: { ascendancyName: "Titan", allocatedNodeIds: new Set([1]) },
    });

    assert.equal(titanPlan.weaponSetCount, 2);
    assert.equal(titanPlan.ws3NodeIds, undefined);
    assert.equal(titanPlan.ws3PointsUsed, undefined);
    assert.deepEqual(titanPlan.ws1NodeIds, [10]);
    assert.deepEqual(titanPlan.ws2NodeIds, [20]);
    assert.ok(titanPlan.rejectedNodeIds.includes(30));
    assert.ok(titanPlan.warnings.some((w) => w.includes("50042")));

    // Master at Arms WITHOUT #50042 in shared is also capped at 2 sets.
    const maaLocked = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1],
      candidates: [{ nodeId: 30, preferredSet: 3, metricGain: 12, metricName: "balanced" }],
      characterLevel: 93,
      weaponSetCount: 3,
      unlockContext: { ascendancyName: "Master at Arms", allocatedNodeIds: new Set([1]) },
    });
    assert.equal(maaLocked.weaponSetCount, 2);
    assert.equal(maaLocked.ws3NodeIds, undefined);

    // Master at Arms WITH #50042 in shared unlocks WS3 cleanly.
    const maaUnlocked = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1, MANIFOLD_MASTER_NODE_ID],
      candidates: [
        { nodeId: 10, preferredSet: 1, metricGain: 10, metricName: "CombinedDPS" },
        { nodeId: 20, preferredSet: 2, metricGain: 8, metricName: "TotalEHP" },
        { nodeId: 30, preferredSet: 3, metricGain: 12, metricName: "balanced" },
      ],
      characterLevel: 93,
      unlockContext: {
        ascendancyName: "Master at Arms",
        allocatedNodeIds: new Set([1, MANIFOLD_MASTER_NODE_ID]),
      },
    });
    assert.equal(maaUnlocked.weaponSetCount, 3);
    assert.deepEqual(maaUnlocked.ws3NodeIds, [30]);
  });

  it("filters out disconnected weapon-set candidates instead of emitting disconnected WS allocations", () => {
    const graph = buildTreeGraph([
      makeNode(1, "Start", [2], { kind: "start", isClassStart: true }),
      makeNode(2, "Connected Trunk", [1, 3]),
      makeNode(3, "Valid WS1 Notable", [2], { kind: "notable" }),
      // Disconnected island in sharedNodeIds (900 -- 901) unreachable from class start 1!
      makeNode(900, "Floating Island Node", [901]),
      makeNode(901, "Floating WS1 Trap", [900], { kind: "notable" }),
    ]);

    const plan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1, 2, 900],
      candidates: [
        { nodeId: 3, preferredSet: 1, metricGain: 5, metricName: "CombinedDPS" },
        { nodeId: 901, preferredSet: 1, metricGain: 50, metricName: "CombinedDPS" },
      ],
      characterLevel: 93,
      unlockContext: { ascendancyName: "Titan", allocatedNodeIds: new Set([1, 2, 900]) },
    });

    assert.deepEqual(plan.ws1NodeIds, [3]);
    assert.equal(plan.ws1NodeIds.includes(901), false);
    assert.ok(plan.rejectedNodeIds.includes(901));
    assert.equal(plan.ws1Connected, true);
  });

  it("blocks unrooted Shared nodes from being traversed or overwritten by weapon sets (strict Shared vs WS disjointness)", () => {
    // Line graph: root(1) - A(2) - B(3) - C(4), Shared = {1, 3} (B is unrooted Shared).
    // WS1 candidate C(4) must NOT pass through B(3) or overwrite allocModes[3] from 0 to 1.
    const graph = buildTreeGraph([
      makeNode(1, "Start", [2], { kind: "start", isClassStart: true }),
      makeNode(2, "Node A", [1, 3]),
      makeNode(3, "Unrooted Shared B", [2, 4]),
      makeNode(4, "Candidate C", [3], { kind: "notable" }),
    ]);

    const plan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1, 3],
      candidates: [{ nodeId: 4, preferredSet: 1, metricGain: 15, metricName: "CombinedDPS" }],
      characterLevel: 93,
      unlockContext: { ascendancyName: "Titan", allocatedNodeIds: new Set([1, 3]) },
    });

    assert.equal(plan.allocModes[3], 0);
    assert.equal(plan.ws1NodeIds.includes(3), false);
    assert.equal(plan.ws1NodeIds.includes(4), false);
    assert.ok(plan.rejectedNodeIds.includes(4));
    for (const sid of plan.sharedNodeIds) {
      assert.equal(plan.ws1NodeIds.includes(sid), false);
      assert.equal(plan.ws2NodeIds.includes(sid), false);
    }
  });

  it("sums deduplicated metricGain across surviving path pass-through candidate nodes in both top-level and weaponSets summaries", () => {
    // Line graph: root(1) - A(2) - B(3); WS1 candidates A=2 and B=10.
    // B is chosen first and pulls A along its path, so surviving WS1 nodes {2, 3} must sum to 12.
    const graph = buildTreeGraph([
      makeNode(1, "Start", [2], { kind: "start", isClassStart: true }),
      makeNode(2, "Pass-Through A", [1, 3]),
      makeNode(3, "Target Notable B", [2], { kind: "notable" }),
    ]);

    const plan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: [1],
      candidates: [
        { nodeId: 2, preferredSet: 1, metricGain: 2, metricName: "CombinedDPS" },
        { nodeId: 3, preferredSet: 1, metricGain: 10, metricName: "CombinedDPS" },
      ],
      characterLevel: 93,
      unlockContext: { ascendancyName: "Titan", allocatedNodeIds: new Set([1]) },
    });

    assert.deepEqual(plan.ws1NodeIds, [2, 3]);
    assert.equal(plan.ws1TotalGain, 12);
    assert.equal(plan.weaponSets[0]?.totalGain, 12);
    assert.equal(plan.weaponSets[0]?.used, 2);
  });
});

describe("Tree prune LOCKED_BRIDGE, occupied unique jewel, red-text notable, and attribute-req guardrails", () => {
  it("locks Split Personality / alternate-start bridges as LOCKED_BRIDGE, protects occupied unique jewels and red-text notables, and catches #45278 req jumps", () => {
    // ClassStart(1) -- BridgeA(2) -- BridgeB(3) -- AltStart(44683)
    // BridgeB(3) -- SplitPersonalitySocket(23788)
    // BridgeA(2) -- HeartOfTheWellSocket(500) (occupied unique jewel)
    // BridgeA(2) -- RedTextNotable(600) (Spell + Cooldown Recovery Rate)
    // BridgeA(2) -- GenuineTwig(700)
    const graph = buildTreeGraph(
      [
        makeNode(1, "Warrior Start", [2], { kind: "start", isClassStart: true }),
        makeNode(2, "Bridge Attribute A", [1, 3, 500, 600, 700]),
        makeNode(3, "Bridge Attribute B", [2, 44683, 23788]),
        makeNode(44683, "Shadow Alternate Start", [3], { kind: "start", isClassStart: true }),
        makeNode(23788, "Jewel Socket (Split Personality)", [3], {
          kind: "jewel",
          isJewelSocket: true,
        }),
        makeNode(500, "Jewel Socket (Heart of the Well)", [2], {
          kind: "jewel",
          isJewelSocket: true,
        }),
        makeNode(600, "Chronomantic Mastery", [2], {
          kind: "notable",
          stats: ["20% increased Spell Damage", "12% increased Cooldown Recovery Rate"],
        }),
        makeNode(700, "Genuine Stray Twig", [2]),
      ],
      [1000],
    );
    const allocatedIds = [1, 2, 3, 23788, 500, 600, 700];
    const altStarts = new Set([44683]);
    const occupiedSockets = new Set([23788, 500]);
    const occupiedUniqueSockets = new Set([23788, 500]);
    const occupiedNames = new Map<number, string>([
      [23788, "Split Personality"],
      [500, "Heart of the Well"],
    ]);

    const bridges = findLoadBearingBridgeNodes({
      graph,
      allocatedIds,
      alternateStartNodeIds: altStarts,
      occupiedSocketIds: occupiedSockets,
      splitPersonalitySocketIds: new Set([23788]),
    });
    assert.equal(bridges.has(2), true);
    assert.equal(bridges.has(3), true);
    assert.equal(bridges.has(700), false);

    const branches = enumeratePrunableBranches({
      graph,
      allocatedIds,
      characterLevel: 93,
      alternateStartNodeIds: altStarts,
      occupiedSocketIds: occupiedSockets,
      splitPersonalitySocketIds: new Set([23788]),
      includeOccupiedSockets: true,
    });
    const baseStats = { CombinedDPS: 100_000, TotalEHP: 40_000 };
    const evalMap = new Map(branches.map((b) => [b.key, { outputStats: baseStats }]));
    const activeRedTextTags = extractRedTextMechanicTags([
      "Triggered Spells have 25% increased Cooldown Recovery Rate",
    ]);

    const ranked = rankEvaluatedPruneBranches({
      branches,
      baseStats,
      evalResultsByKey: evalMap,
      limit: 20,
      graph,
      lockedBridgeNodeIds: bridges,
      occupiedUniqueSocketIds: occupiedUniqueSockets,
      occupiedSocketNames: occupiedNames,
      activeRedTextTags,
    });

    // ONLY Genuine Stray Twig (#700) is safe!
    assert.deepEqual(
      ranked.safe.map((b) => b.key),
      ["rm:700"],
    );

    // Bridge nodes, occupied unique jewels, and red-text notable MUST be protected!
    const protUnique = ranked.protected.find((b) => b.nodeIds.includes(500));
    assert.ok(protUnique !== undefined);
    assert.equal(protUnique.priorityTier, "protected");
    assert.ok(protUnique.guardrails.protectionReasons.includes("jewel"));
    assert.ok(protUnique.guardrails.violations.some((v) => v.includes("Heart of the Well")));

    const protRedText = ranked.protected.find((b) => b.nodeIds.includes(600));
    assert.ok(protRedText !== undefined);
    assert.equal(protRedText.priorityTier, "protected");
    assert.ok(protRedText.guardrails.protectionReasons.includes("red_text"));

    // Health hints must NOT flag bridge nodes as dead twigs, only genuine #700!
    const hints = computeTreeHealthHints({
      allocatedNodes: allocatedIds,
      graph,
      alternateStartNodeIds: altStarts,
      occupiedSocketIds: occupiedSockets,
    });
    assert.deepEqual(hints.deadTwigIds, [700]);

    // #45278 reduced Attribute Requirements guardrail: existing -1 Dex deficit worsening to -11 MUST be blocked!
    const reqJump = evaluatePoe2PruneGuardrails(
      { CombinedDPS: 100_000, TotalEHP: 40_000, Dex: 93, ReqDex: 94 },
      { CombinedDPS: 100_000, TotalEHP: 40_000, Dex: 93, ReqDex: 104 },
      1,
    );
    assert.equal(reqJump.safe, false);
    assert.ok(reqJump.protectionReasons.includes("attr"));
    assert.ok(reqJump.violations.some((v) => v.includes("Dex deficit (93/104)")));
  });
});

describe("Level-capped passive point health hints (Lv91 / Lv93 / Lv100)", () => {
  it("caps unallocated passive points by (charLevel - 1) + questPoints and avoids false positives when charLevel is missing", () => {
    // Lv91: max = (91 - 1) + 24 = 114; PoB2 usedMax=123 must NOT falsely report 9 unallocated points!
    const lv91Full = computeTreeHealthHints({
      points: { used: 114, usedMax: 123 },
      charLevel: 91,
      allocatedNodes: [],
    });
    assert.equal(lv91Full.unallocatedPoints, 0);
    assert.equal(lv91Full.hasIssues, false);

    // Lv93: max = (93 - 1) + 24 = 116; PoB2 usedMax=123 must NOT falsely report 7 unallocated points!
    const lv93Full = computeTreeHealthHints({
      points: { used: 116, usedMax: 123 },
      charLevel: 93,
      allocatedNodes: [],
    });
    assert.equal(lv93Full.unallocatedPoints, 0);
    assert.equal(lv93Full.hasIssues, false);

    // Lv93 with genuine unallocated points (112/116 -> 4 unallocated).
    const lv93Missing = computeTreeHealthHints({
      points: { used: 112, usedMax: 123 },
      charLevel: 93,
      allocatedNodes: [],
    });
    assert.equal(lv93Missing.unallocatedPoints, 4);
    assert.equal(lv93Missing.hasIssues, true);

    // Lv100: max = (100 - 1) + 24 = 123; 118/123 -> 5 unallocated.
    const lv100Missing = computeTreeHealthHints({
      points: { used: 118, usedMax: 123 },
      charLevel: 100,
      allocatedNodes: [],
    });
    assert.equal(lv100Missing.unallocatedPoints, 5);
    assert.equal(lv100Missing.hasIssues, true);

    // Missing charLevel: safe fallback reports 0 rather than false positive.
    const unknownLevel = computeTreeHealthHints({
      points: { used: 116, usedMax: 123 },
      allocatedNodes: [],
    });
    assert.equal(unknownLevel.unallocatedPoints, 0);
    assert.equal(unknownLevel.hasIssues, false);
  });
});
