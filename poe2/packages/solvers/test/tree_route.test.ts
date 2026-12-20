// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeGraph,
  solveTreeRoute,
  steinerShortestPath,
  type TreeGraph,
  type TreeNode,
  validateTreeRoute,
} from "../src/index.js";

function makeNode(
  id: number,
  neighbors: readonly number[],
  extra: Partial<TreeNode> = {},
): TreeNode {
  return {
    id,
    name: extra.name ?? `N${id}`,
    kind: extra.kind ?? "small",
    isAscendancy: extra.isAscendancy ?? false,
    isClassStart: extra.isClassStart ?? false,
    isAscendancyStart: extra.isAscendancyStart ?? false,
    isJewelSocket: extra.isJewelSocket ?? false,
    groupId: extra.groupId ?? 1,
    stats: extra.stats ?? [],
    neighbors,
    ...extra,
  };
}

/**
 * Synthetic diamond/ladder graph with:
 * - Main start #1 connected to #2 (shared stem)
 * - Upper lane #2 -> #3 -> #4 (WS1 target) and #3 -> #5 (WS2 target, colliding on #3!)
 * - Alt lane #2 -> #6 -> #5 (disjoint detour for WS2 around #3!)
 * - Third lane #2 -> #7 -> #8 (WS3 target)
 * - Special nodes off #2: #90 (Keystone), #91 (Jewel Socket), #92 (containJewelSocket),
 *   #93 (isMultipleChoice), #94 (isBlighted anoint-only, 0 neighbors), #95 (locked Oracle node)
 * - Ascendancy A (Master at Arms): start #500 -> #501 -> #502 (connected to #1 in raw tree.lua too!)
 * - Ascendancy B (Titan): start #600 -> #601
 */
function buildTestGraph(): TreeGraph {
  const nodes: TreeNode[] = [
    makeNode(1, [2, 500, 600], { kind: "start", isClassStart: true, name: "DUELIST" }),
    makeNode(2, [1, 3, 6, 7, 90, 91, 92, 93, 95]),
    makeNode(3, [2, 4, 5]),
    makeNode(4, [3], { kind: "notable", name: "WS1 Notable" }),
    makeNode(5, [3, 60], { kind: "notable", name: "WS2 Notable" }),
    makeNode(6, [2, 60]),
    makeNode(60, [6, 5]),
    makeNode(7, [2, 8]),
    makeNode(8, [7], { kind: "notable", name: "WS3 Notable" }),
    makeNode(90, [2], { kind: "keystone", name: "Keystone Node" }),
    makeNode(91, [2], { kind: "jewel", isJewelSocket: true, name: "Jewel Socket" }),
    makeNode(92, [2], {
      kind: "notable",
      containJewelSocket: true,
      name: "Crystalline Phylactery",
    }),
    makeNode(93, [2], { kind: "notable", isMultipleChoice: true, name: "Traditions of Combat" }),
    makeNode(94, [], { kind: "notable", isBlighted: true, name: "Kaom's Blessing" }),
    makeNode(95, [2], {
      kind: "notable",
      name: "Locked Oracle Node",
      unlockConstraint: { ascendancy: "Oracle", nodes: [5571] },
    }),
    makeNode(500, [1, 501], {
      kind: "ascendancyStart",
      isAscendancy: true,
      isAscendancyStart: true,
      ascendancyName: "Master at Arms",
      name: "Master at Arms",
    }),
    makeNode(501, [500, 502], {
      kind: "ascendancy",
      isAscendancy: true,
      ascendancyName: "Master at Arms",
    }),
    makeNode(502, [501], {
      kind: "ascendancy",
      isAscendancy: true,
      ascendancyName: "Master at Arms",
      name: "Manifold Master",
    }),
    makeNode(600, [1, 601], {
      kind: "ascendancyStart",
      isAscendancy: true,
      isAscendancyStart: true,
      ascendancyName: "Titan",
      name: "Titan",
    }),
    makeNode(601, [600], {
      kind: "ascendancy",
      isAscendancy: true,
      ascendancyName: "Titan",
    }),
  ];
  return buildTreeGraph(nodes);
}

describe("@pob4agents/solvers multi-WS tree routing and steiner constraints", () => {
  it("routes disjoint WS1/WS2/WS3 around overlapping corridor via deterministic permutation rerouting", () => {
    const graph = buildTestGraph();
    const res = solveTreeRoute({
      graph,
      rootIds: [1],
      ascendancyName: "Master at Arms",
      sharedTargets: [2, 502],
      ws1Targets: [4],
      ws2Targets: [5],
      ws3Targets: [8],
      wsCap: 30,
    });
    assert.equal(res.ok, true);
    assert.equal(res.validation.valid, true);
    assert.deepEqual(res.shared, [1, 2, 500, 501, 502]);
    assert.deepEqual(res.ws1, [3, 4]);
    assert.deepEqual(res.ws2, [5, 6, 60]);
    assert.deepEqual(res.ws3, [7, 8]);
    assert.deepEqual(res.bridgeCandidates, [3]);
    assert.equal(res.points.sharedPoints, 1); // #2 only (#1 start, #500 ascStart, #501/#502 asc)
    assert.equal(res.points.ascendancyPoints, 2); // #501, #502
    assert.equal(res.points.ws1Points, 2);
    assert.equal(res.points.ws2Points, 3);
    assert.equal(res.points.ws3Points, 2);
    assert.equal(res.points.totalPassivePoints, 4); // 1 shared + max(2,3,2)
  });

  it("auto-promotes a mandatory chokepoint bridge only when autoPromoteBridges=true", () => {
    // Chokepoint graph: 1 -> 2 -> 3 -> 4 (WS1) and 3 -> 5 (WS2), no detour around #3.
    const graph = buildTreeGraph([
      makeNode(1, [2], { kind: "start", isClassStart: true }),
      makeNode(2, [1, 3]),
      makeNode(3, [2, 4, 5]),
      makeNode(4, [3], { kind: "notable" }),
      makeNode(5, [3], { kind: "notable" }),
    ]);
    const strictRes = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2],
      ws1Targets: [4],
      ws2Targets: [5],
      wsCap: 24,
    });
    assert.equal(strictRes.ok, false);
    assert.deepEqual(strictRes.bridgeCandidates, [3]);
    assert.equal(strictRes.promotedBridges.length, 0);
    assert.ok(strictRes.unreachable.ws1.length > 0 || strictRes.unreachable.ws2.length > 0);

    const promotedRes = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2],
      ws1Targets: [4],
      ws2Targets: [5],
      wsCap: 24,
      autoPromoteBridges: true,
    });
    assert.equal(promotedRes.ok, true);
    assert.deepEqual(promotedRes.promotedBridges, [3]);
    assert.deepEqual(promotedRes.shared, [1, 2, 3]);
    assert.deepEqual(promotedRes.ws1, [4]);
    assert.deepEqual(promotedRes.ws2, [5]);
  });

  it("rejects WS-ineligible nodes (keystone, jewel, containJewelSocket, multipleChoice, blighted, ascendancy, forbid) and cross-WS duplicates", () => {
    const graph = buildTestGraph();
    const res = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2],
      ws1Targets: [90, 91, 92, 4],
      ws2Targets: [93, 94, 501, 4],
      ws3Targets: [8],
      forbidNodeIds: [8],
      wsCap: 30,
    });
    assert.equal(res.ok, false);
    assert.ok(res.conflicts.some((c) => c.nodeId === 4 && c.kind === "duplicate_ws_target"));
    const byId = new Map(res.ineligible.map((e) => [e.nodeId, e.reason]));
    assert.equal(byId.get(90), "keystone");
    assert.equal(byId.get(91), "jewel_socket");
    assert.equal(byId.get(92), "jewel_socket");
    assert.equal(byId.get(93), "multiple_choice");
    assert.equal(byId.get(94), "anoint_only");
    assert.equal(byId.get(501), "ascendancy");
    assert.equal(byId.get(8), "forbidden");
  });

  it("fails closed when mixing incompatible ascendancy targets", () => {
    const graph = buildTestGraph();
    const res = solveTreeRoute({
      graph,
      rootIds: [1],
      ascendancyName: "Master at Arms",
      sharedTargets: [2, 502, 601],
      wsCap: 30,
    });
    assert.equal(res.ok, false);
    assert.ok(res.conflicts.some((c) => c.nodeId === 601 && c.kind === "ascendancy_mismatch"));
    assert.equal(res.shared.includes(601), false);
  });

  it("validateTreeRoute detects WS cross-talk (WS2 connected only through WS1) and over-cap", () => {
    const graph = buildTestGraph();
    // #5 connects to #2 via #3 (which is in WS1, NOT shared!) -> PoB2 drops #5!
    const val = validateTreeRoute({
      graph,
      rootIds: [1],
      shared: [1, 2],
      ws1: [3, 4],
      ws2: [5],
      wsCap: 1,
    });
    assert.equal(val.valid, false);
    assert.deepEqual(val.disconnectedWs2, [5]);
    assert.deepEqual(val.droppedIfLoaded, [5]);
    assert.deepEqual(val.overCap, [{ set: 1, used: 2, cap: 1, overBy: 1 }]);
  });

  it("steinerShortestPath enforces forbidNodeIds and weaponSetEligibleOnly", () => {
    const graph = buildTestGraph();
    // Normal steiner from [1, 2] to [5] picks shortest path via #3 or #6 (2 pts).
    // Forbidding #3 forces detour through #6.
    const detour = steinerShortestPath(graph, [1, 2], [5], undefined, undefined, {
      forbidNodeIds: new Set([3]),
    });
    assert.deepEqual(detour.addedNodeIds, [5, 6, 60]);

    // With weaponSetEligibleOnly, keystone #90 and jewel socket #91 are unreachable!
    const wsOnly = steinerShortestPath(graph, [1, 2], [90, 91, 4], undefined, undefined, {
      weaponSetEligibleOnly: true,
    });
    assert.deepEqual(wsOnly.connectedTargets, [4]);
    assert.deepEqual(wsOnly.unreachableTargets, [90, 91]);
    assert.deepEqual(wsOnly.addedNodeIds, [3, 4]);
  });

  it("enforces unlockConstraint on sharedTargets via fixed-point propagation and never self-exempts in validateTreeRoute", () => {
    const graph = buildTreeGraph([
      makeNode(1, [2], { kind: "start", isClassStart: true }),
      makeNode(2, [1, 95], { kind: "small" }),
      makeNode(95, [2], {
        kind: "notable",
        unlockConstraint: { ascendancy: "Oracle", nodes: [701] },
      }),
      makeNode(700, [701], {
        kind: "ascendancyStart",
        isAscendancy: true,
        isAscendancyStart: true,
        ascendancyName: "Oracle",
      }),
      makeNode(701, [700], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Oracle",
      }),
    ]);

    // Without Oracle ascendancy or prerequisite #701, #95 stays locked & unreachable even in sharedTargets.
    const blocked = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [95],
      wsCap: 24,
    });
    assert.equal(blocked.ok, false);
    assert.deepEqual(blocked.unreachable.shared, [95]);
    assert.equal(blocked.shared.includes(95), false);

    // validateTreeRoute rejects #95 in shared when Oracle/#701 missing (never self-exempts!).
    const badVal = validateTreeRoute({
      graph,
      rootIds: [1],
      shared: [1, 2, 95],
      wsCap: 24,
    });
    assert.equal(badVal.valid, false);
    assert.ok(
      badVal.ineligible.some((e) => e.nodeId === 95 && e.set === 0 && e.reason === "locked"),
    );

    // With Oracle ascendancy + prerequisite #701 in sharedTargets, fixed-point unlocks #95 cleanly!
    const unlocked = solveTreeRoute({
      graph,
      rootIds: [1],
      ascendancyName: "Oracle",
      sharedTargets: [701, 95],
      wsCap: 24,
    });
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    assert.ok(unlocked.shared.includes(701) && unlocked.shared.includes(95));
  });

  it("rejects disconnected non-start --from nodes alongside classStart, supports Abyssal Lich alias, inferred MaA weaponSetCount, and isFreeAllocate exclusion", () => {
    const graph = buildTreeGraph([
      makeNode(1, [2], { kind: "start", isClassStart: true }),
      makeNode(2, [1], { kind: "small" }),
      makeNode(88, [89], { kind: "small" }),
      makeNode(89, [88], { kind: "notable" }),
      makeNode(500, [501, 502, 503], {
        kind: "ascendancyStart",
        isAscendancy: true,
        isAscendancyStart: true,
        ascendancyName: "Master at Arms",
      }),
      makeNode(501, [500], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
        isFreeAllocate: true,
      }),
      makeNode(502, [500], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
        name: "Manifold Master",
      }),
      makeNode(503, [500], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
        name: "Other MaA Notable",
      }),
      makeNode(600, [601], {
        kind: "ascendancyStart",
        isAscendancy: true,
        isAscendancyStart: true,
        ascendancyName: "Lich",
      }),
      makeNode(601, [600], {
        kind: "ascendancy",
        isAscendancy: true,
        ascendancyName: "Abyssal Lich",
      }),
    ]);

    // Isolated non-start #88 passed alongside classStart #1 must fail validation and NOT seed #89.
    const iso = solveTreeRoute({
      graph,
      rootIds: [1, 88],
      sharedTargets: [89],
      wsCap: 24,
    });
    assert.equal(iso.ok, false);
    assert.ok(iso.unreachable.shared.includes(89));
    assert.ok(iso.validation.disconnectedShared.includes(88));

    // Master at Arms without Manifold Master stays at weaponSetCount=2 (with wsCap=24).
    const maaNoManifold = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2, 501, 503],
      wsCap: 24,
    });
    assert.equal(maaNoManifold.ok, true);
    assert.equal(maaNoManifold.points.weaponSetCount, 2);
    assert.equal(maaNoManifold.points.ascendancyPoints, 1);

    // Master at Arms with Manifold Master reports weaponSetCount=3 and excludes isFreeAllocate #501 from ascendancyPoints.
    const maa = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2, 501, 502],
      wsCap: 24,
    });
    assert.equal(maa.ok, true);
    assert.equal(maa.points.weaponSetCount, 3);
    assert.equal(maa.points.ascendancyPoints, 1);

    // Abyssal Lich shares Lich ascendancy start (#600).
    const lich = solveTreeRoute({
      graph,
      rootIds: [1],
      ascendancyName: "Abyssal Lich",
      sharedTargets: [2, 601],
      wsCap: 24,
    });
    assert.equal(lich.ok, true);
    assert.ok(lich.shared.includes(600) && lich.shared.includes(601));
  });

  it("validates standalone isQuestReward nodes and enforces isOnlyWeaponSet WS-only rules", () => {
    const graph = buildTreeGraph([
      makeNode(1, [2], { kind: "start", isClassStart: true }),
      makeNode(2, [1, 3], { kind: "small" }),
      makeNode(3, [2], { kind: "notable" }),
      makeNode(7753, [], {
        kind: "small",
        name: "Uhtred's Boon",
        isQuestReward: true,
        isFreeAllocate: true,
      }),
      makeNode(32805, [], {
        kind: "notable",
        name: "Weapon Mastery: Ruin",
        isAscendancy: true,
        ascendancyName: "Master at Arms",
        isOnlyWeaponSet: true,
        isFreeAllocate: true,
        isHideConnection: true,
      }),
    ]);

    // Quest reward node in shared + Weapon Mastery node in WS1: valid, free of connectivity and point cap
    const validDual = validateTreeRoute({
      graph,
      rootIds: [1],
      shared: [1, 2, 7753],
      ws1: [3, 32805],
      wsCap: 1,
    });
    assert.equal(validDual.valid, true, JSON.stringify(validDual));
    assert.deepEqual(validDual.disconnectedShared, []);
    assert.deepEqual(validDual.disconnectedWs1, []);
    assert.deepEqual(validDual.overCap, []);

    // Quest reward node in WS1 is rejected; isOnlyWeaponSet node in shared is rejected
    const invalidPools = validateTreeRoute({
      graph,
      rootIds: [1],
      shared: [1, 2, 32805],
      ws1: [7753],
      wsCap: 24,
    });
    assert.equal(invalidPools.valid, false);
    assert.ok(
      invalidPools.ineligible.some(
        (e) => e.nodeId === 32805 && e.set === 0 && e.reason === "only_weapon_set",
      ),
    );
    assert.ok(
      invalidPools.ineligible.some(
        (e) => e.nodeId === 7753 && e.set === 1 && e.reason === "quest_reward",
      ),
    );

    // solveTreeRoute accepts standalone #7753 in sharedTargets and #32805 in ws1Targets cleanly (0 unreachable, 0 point cost)
    const solvedDual = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2, 7753],
      ws1Targets: [3, 32805],
      wsCap: 1,
    });
    assert.equal(solvedDual.ok, true, JSON.stringify(solvedDual));
    assert.ok(solvedDual.shared.includes(7753));
    assert.ok(solvedDual.ws1.includes(32805));
    assert.deepEqual(solvedDual.unreachable.shared, []);
    assert.deepEqual(solvedDual.unreachable.ws1, []);
    assert.equal(solvedDual.points.sharedPoints, 1);
    assert.equal(solvedDual.points.ws1Points, 1);

    // solveTreeRoute rejects #32805 in sharedTargets with only_weapon_set
    const solvedBadShared = solveTreeRoute({
      graph,
      rootIds: [1],
      sharedTargets: [2, 32805],
      wsCap: 24,
    });
    assert.equal(solvedBadShared.ok, false);
    assert.ok(
      solvedBadShared.ineligible.some(
        (e) => e.nodeId === 32805 && e.set === 0 && e.reason === "only_weapon_set",
      ),
    );

    // Steiner must never traverse through a quest-reward node even if synthetic edges exist
    const shortcutGraph = buildTreeGraph([
      makeNode(1, [2, 7753], { kind: "start", isClassStart: true }),
      makeNode(2, [1, 3], { kind: "small" }),
      makeNode(3, [2, 4], { kind: "small" }),
      makeNode(4, [3, 7753], { kind: "notable" }),
      makeNode(7753, [1, 4], {
        kind: "small",
        name: "Uhtred's Boon",
        isQuestReward: true,
        isFreeAllocate: true,
      }),
    ]);
    const noShortcut = solveTreeRoute({
      graph: shortcutGraph,
      rootIds: [1],
      sharedTargets: [4],
      wsCap: 24,
    });
    assert.equal(noShortcut.ok, true);
    assert.equal(noShortcut.shared.includes(7753), false);
    assert.ok(noShortcut.shared.includes(2) && noShortcut.shared.includes(3));
  });
});
