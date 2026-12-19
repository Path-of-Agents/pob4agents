// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NodeUnlockConstraint, NodeUnlockContext } from "@pob4agents/game-data";
import {
  buildMinimalWheelPackages,
  buildTreeGraph,
  parseRuneInstillCatalog,
  planWeaponSetAllocation,
  rankInstillationsOffline,
  rankWheels,
  steinerShortestPath,
  type TreeNode,
} from "../src/index.js";

function makeNode(
  id: number,
  name: string,
  kind: TreeNode["kind"],
  neighbors: readonly number[],
  extra: Partial<TreeNode> = {},
): TreeNode {
  return {
    id,
    name,
    kind,
    isAscendancy: kind === "ascendancy" || kind === "ascendancyStart",
    isClassStart: kind === "start",
    isAscendancyStart: kind === "ascendancyStart",
    isJewelSocket: kind === "jewel",
    groupId: extra.groupId ?? 1,
    stats: extra.stats ?? ["+15 to Maximum Rage"],
    neighbors,
    ...extra,
  };
}

describe("solvers unlockConstraint governance", () => {
  const oracleConstraint: NodeUnlockConstraint = { ascendancy: "Oracle", nodes: [5571] };
  const chaliceConstraint: NodeUnlockConstraint = { nodes: [19195, 4914, 56156] };

  // Graph:
  //   1 (start) -- 2 (small) -- 45422 (Oracle hidden notable, bridge!) -- 900 (normal notable)
  //   2 (small) -- 3 (small) -- 4 (small) -- 900 (normal notable) [longer legal path]
  //   2 (small) -- 4914 (Deep Chalice) -- 60267 (The Cup Runneth Over, needs 19195+4914+56156)
  //   2 (small) -- 19195 (Grounded Chalice)
  //   2 (small) -- 56156 (Tempered Chalice)
  //   2 (small) -- 20677 (Oath) -- 10451 (Teachings, needs 20677) -- 49819 (Commandments, needs 10451)
  const graph = buildTreeGraph([
    makeNode(1, "Start", "start", [2], { groupId: 0 }),
    makeNode(2, "Travel", "small", [1, 45422, 3, 4914, 19195, 56156, 20677], { groupId: 10 }),
    makeNode(45422, "Anger Management", "notable", [2, 900], {
      groupId: 541,
      unlockConstraint: oracleConstraint,
    }),
    makeNode(3, "Detour A", "small", [2, 4], { groupId: 20 }),
    makeNode(4, "Detour B", "small", [3, 900], { groupId: 20 }),
    makeNode(900, "Legal Notable", "notable", [45422, 4], { groupId: 20 }),
    makeNode(19195, "Grounded Chalice", "notable", [2], { groupId: 30 }),
    makeNode(4914, "Deep Chalice", "notable", [2, 60267], { groupId: 30 }),
    makeNode(56156, "Tempered Chalice", "notable", [2], { groupId: 30 }),
    makeNode(60267, "The Cup Runneth Over", "notable", [4914], {
      groupId: 30,
      unlockConstraint: chaliceConstraint,
    }),
    makeNode(20677, "Oath of the Brotherhood", "notable", [2, 10451], { groupId: 40 }),
    makeNode(10451, "Teachings of the Brotherhood", "notable", [20677, 49819], {
      groupId: 40,
      unlockConstraint: { nodes: [20677] },
    }),
    makeNode(49819, "Commandments of Silence", "notable", [10451], {
      groupId: 40,
      unlockConstraint: { nodes: [10451] },
    }),
  ]);

  it("blocks locked Oracle and conditional nodes in wheels, Steiner, and weapon-set without routing through them", () => {
    const allocatedIds = [1, 2, 4914];
    const duelistCtx: NodeUnlockContext = {
      ascendancyName: "Master at Arms",
      allocatedNodeIds: new Set(allocatedIds),
    };

    const pkgs = buildMinimalWheelPackages({
      graph,
      allocatedIds,
      maxPoints: 10,
      unlockContext: duelistCtx,
    });
    const allPkgNodeIds = new Set(pkgs.flatMap((p) => [...p.notableIds, ...p.pathNodeIds]));
    assert.equal(allPkgNodeIds.has(45422), false);
    assert.equal(allPkgNodeIds.has(60267), false);
    assert.equal(allPkgNodeIds.has(10451), false);
    assert.equal(allPkgNodeIds.has(49819), false);

    // Legal notable 900 MUST route via [3, 4, 900], NEVER shortcutting through locked 45422!
    const pkg900 = pkgs.find((p) => p.notableIds.includes(900));
    assert.ok(pkg900 !== undefined);
    assert.deepEqual(pkg900.pathNodeIds, [3, 4, 900]);

    const gainMap = new Map<number, number>([
      [45422, 99],
      [60267, 88],
      [10451, 77],
      [900, 12],
    ]);
    const ranked = rankWheels({
      graph,
      allocatedIds,
      metricName: "CombinedDPS",
      nodeMetricGain: gainMap,
      unlockContext: duelistCtx,
    });
    assert.equal(
      ranked.some((w) => w.notableIds.includes(45422)),
      false,
    );
    assert.equal(
      ranked.some((w) => w.notableIds.includes(60267)),
      false,
    );
    assert.equal(
      ranked.some((w) => w.pathNodeIds.includes(45422)),
      false,
    );

    // Steiner treats locked nodes as unreachable and routes legal 900 around locked 45422.
    const stLocked = steinerShortestPath(
      graph,
      allocatedIds,
      [45422, 60267, 900],
      undefined,
      duelistCtx,
    );
    assert.deepEqual(stLocked.unreachableTargets, [45422, 60267]);
    assert.deepEqual(stLocked.connectedTargets, [900]);
    assert.deepEqual(stLocked.addedNodeIds, [3, 4, 900]);

    // Weapon-set planner rejects locked candidates and routes legal 900 around locked 45422.
    const wsPlan = planWeaponSetAllocation({
      graph,
      sharedNodeIds: allocatedIds,
      candidates: [
        { nodeId: 45422, preferredSet: 1, metricGain: 99, metricName: "CombinedDPS" },
        { nodeId: 60267, preferredSet: 1, metricGain: 88, metricName: "CombinedDPS" },
        { nodeId: 900, preferredSet: 1, metricGain: 12, metricName: "CombinedDPS" },
      ],
      characterLevel: 88,
      unlockContext: duelistCtx,
    });
    assert.equal(wsPlan.rejectedNodeIds.includes(45422), true);
    assert.equal(wsPlan.rejectedNodeIds.includes(60267), true);
    assert.equal(wsPlan.ws1NodeIds.includes(45422), false);
    assert.deepEqual(wsPlan.ws1NodeIds, [3, 4, 900]);
  });

  it("unlocks Oracle hidden nodes when Oracle + 5571 and unlocks 60267 when all 3 chalices are allocated", () => {
    const oracleAlloc = [1, 2, 5571];
    const oracleCtx: NodeUnlockContext = {
      ascendancyName: "Oracle",
      allocatedNodeIds: new Set(oracleAlloc),
    };
    const oracleSteiner = steinerShortestPath(graph, oracleAlloc, [45422], undefined, oracleCtx);
    assert.deepEqual(oracleSteiner.connectedTargets, [45422]);
    assert.deepEqual(oracleSteiner.addedNodeIds, [45422]);

    // Oracle WITHOUT 5571 still blocks 45422.
    const oracleLockedSteiner = steinerShortestPath(graph, [1, 2], [45422], undefined, {
      ascendancyName: "Oracle",
      allocatedNodeIds: new Set([1, 2]),
    });
    assert.deepEqual(oracleLockedSteiner.unreachableTargets, [45422]);

    // Non-Oracle with all 3 chalices unlocks 60267!
    const chaliceAlloc = [1, 2, 19195, 4914, 56156];
    const chaliceCtx: NodeUnlockContext = {
      ascendancyName: "Master at Arms",
      allocatedNodeIds: new Set(chaliceAlloc),
    };
    const chaliceSteiner = steinerShortestPath(graph, chaliceAlloc, [60267], undefined, chaliceCtx);
    assert.deepEqual(chaliceSteiner.connectedTargets, [60267]);
    assert.deepEqual(chaliceSteiner.addedNodeIds, [60267]);
  });

  it("filters locked unlockConstraint entries out of rankInstillationsOffline", () => {
    const parsedCatalog = parseRuneInstillCatalog({
      version: "1.0",
      runes: [],
      emotions: [
        {
          short: "Greed",
          legacy_name: "Distilled Greed",
          live_name: "Liquid Greed",
          metadata_id: "Metadata/Items/Currency/DistilledEmotionGreed",
          tier_level: 1,
          zh_cn: "贪婪",
          zh_tw: "貪婪",
        },
      ],
      excluded_jewel_emotions: [],
      instills: [
        {
          name: "Anger Management",
          zh_cn: "怒气掌控",
          node_id: 45422,
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["+15 to Maximum Rage", "30% increased Attack Damage"],
        },
        {
          name: "The Cup Runneth Over",
          zh_cn: "满溢之杯",
          node_id: 60267,
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["25% increased Damage"],
        },
        {
          name: "Legal Notable",
          zh_cn: "常规大点",
          node_id: 900,
          recipe: ["Greed", "Greed", "Greed"],
          stats: ["15% increased Attack Damage"],
        },
      ],
      spirit_supports: [],
      gold_respec_prices: [],
    });
    assert.equal(parsedCatalog.ok, true);
    if (!parsedCatalog.ok) return;
    const catalog = parsedCatalog.value;
    const constraints = new Map<number, NodeUnlockConstraint>([
      [45422, oracleConstraint],
      [60267, chaliceConstraint],
    ]);

    const offlineLocked = rankInstillationsOffline({
      catalog,
      metric: "CombinedDPS",
      unlockConstraints: constraints,
    });
    assert.deepEqual(
      offlineLocked.topCandidates.map((c) => c.name),
      ["Legal Notable"],
    );

    const oracleUnlocked = rankInstillationsOffline({
      catalog,
      metric: "CombinedDPS",
      unlockConstraints: constraints,
      unlockContext: { ascendancyName: "Oracle", allocatedNodeIds: new Set([5571]) },
    });
    assert.equal(
      oracleUnlocked.topCandidates.some((c) => c.name === "Anger Management"),
      true,
    );
    assert.equal(
      oracleUnlocked.topCandidates.some((c) => c.name === "The Cup Runneth Over"),
      false,
    );
  });
});
