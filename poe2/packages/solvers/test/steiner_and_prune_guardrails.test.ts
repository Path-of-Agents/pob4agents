// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTreeGraph,
  contractGraphForSteiner,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  enumeratePrunableBranches,
  evaluatePoe2PruneGuardrails,
  rankEvaluatedPruneBranches,
  steinerShortestPath,
  type TreeNode,
} from "@pob4agents/solvers";

function makeNode(
  id: number,
  neighbors: readonly number[],
  overrides: Partial<TreeNode> = {},
): TreeNode {
  return {
    id,
    name: overrides.name ?? `Node_${id}`,
    kind: overrides.kind ?? "small",
    isAscendancy: overrides.isAscendancy ?? false,
    isClassStart: overrides.isClassStart ?? false,
    isAscendancyStart: overrides.isAscendancyStart ?? false,
    isJewelSocket: overrides.isJewelSocket ?? false,
    groupId: overrides.groupId ?? 1,
    stats: overrides.stats ?? [],
    neighbors,
    ...overrides,
  };
}

describe("Exact Steiner contraction on >2,200-node PoE2 1.0 trees", () => {
  it("contracts degree-2 travel chains, preserves 1.0 post-notable jewel bridges, and solves exact Steiner on >2,200 nodes", () => {
    // Build a 2,300-node tree with:
    // - Class start (1) -> shared trunk of 5 travel nodes (2..6) -> junction (7)
    // - Branch A from junction 7 through notable (8) -> 1.0 post-notable jewel socket bridge (9) -> target A (10)
    // - Branch B from junction 7 through 3 travel nodes (11..13) -> target B (14)
    // - Alternate longer route from start (1) directly to target A (10) via 9 travel nodes (20..28)
    // - Plus 2,260 background PoE2 1.0 highway chains + dead-end wheels so total nodes > 2,200!
    const adj = new Map<number, Set<number>>();
    const meta = new Map<number, Partial<TreeNode>>();
    const link = (a: number, b: number): void => {
      const sa = adj.get(a) ?? new Set<number>();
      sa.add(b);
      adj.set(a, sa);
      const sb = adj.get(b) ?? new Set<number>();
      sb.add(a);
      adj.set(b, sb);
    };

    meta.set(1, { kind: "start", isClassStart: true, name: "Ranger Start" });
    link(1, 2);
    for (let i = 2; i < 7; i += 1) {
      meta.set(i, { stats: ["+5 to Dexterity"] });
      link(i, i + 1);
    }
    meta.set(7, { name: "Junction" });
    meta.set(8, { kind: "notable", name: "Bridge Notable", groupId: 2 });
    meta.set(9, {
      kind: "jewel",
      isJewelSocket: true,
      name: "1.0 Post-Notable Jewel Socket",
      groupId: 2,
    });
    meta.set(10, { kind: "notable", name: "Target Alpha", groupId: 3 });
    link(7, 8);
    link(8, 9);
    link(9, 10);

    link(7, 11);
    link(11, 12);
    link(12, 13);
    meta.set(14, { kind: "notable", name: "Target Beta", groupId: 4 });
    link(13, 14);

    // Longer alternate path from start 1 -> 20..28 -> 10 (9 travel nodes).
    link(1, 20);
    for (let i = 20; i < 28; i += 1) {
      meta.set(i, { stats: ["+5 to Dexterity"] });
      link(i, i + 1);
    }
    link(28, 10);

    // Add 226 chains of 10 nodes each (2,260 nodes) to exceed 2,200 total nodes.
    let nextId = 100;
    for (let c = 0; c < 226; c += 1) {
      const anchor = c % 2 === 0 ? 7 : 24;
      let prev = anchor;
      for (let step = 0; step < 10; step += 1) {
        const cur = nextId;
        nextId += 1;
        meta.set(cur, {
          kind: step === 9 ? "notable" : "small",
          groupId: 100 + c,
          stats: step === 9 ? ["20% increased Damage"] : ["+5 to Dexterity"],
        });
        link(prev, cur);
        prev = cur;
      }
    }

    const nodes: TreeNode[] = [];
    for (const [id, nbs] of adj) {
      nodes.push(makeNode(id, [...nbs], meta.get(id)));
    }
    const graph = buildTreeGraph(nodes, [1000]);
    assert.ok(graph.nodes.size > 2200, `expected >2200 nodes, got ${graph.nodes.size}`);

    // Contraction must drastically shrink the >2,200-node graph while preserving jewel socket 9.
    const contracted = contractGraphForSteiner(graph, new Set([1]), [10, 14]);
    assert.ok(
      contracted.nodeIds.length < 30,
      `expected compact contracted graph, got ${contracted.nodeIds.length}`,
    );
    assert.ok(
      contracted.nodeIndex.has(9),
      "1.0 post-notable jewel socket bridge must remain pinned",
    );

    // Exact Steiner tree shares trunk 2..7 (6 pts) + branch A {8,9,10} (3 pts) + branch B {11,12,13,14} (4 pts) = 13 pts.
    const res = steinerShortestPath(graph, [1], [10, 14]);
    assert.equal(res.algorithm, "exact_dreyfus_wagner");
    assert.equal(res.totalPoints, 13);
    assert.deepEqual(res.addedNodeIds, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });
});

describe("Tarjan prunable-branch enumeration & multi-dim PoE2 guardrails", () => {
  it("enumerates 11-point wasteful jewel detour, empty socket, dead twigs, and protects Defense/Spirit/Attr wheels", () => {
    const adj = new Map<number, Set<number>>();
    const meta = new Map<number, Partial<TreeNode>>();
    const link = (a: number, b: number): void => {
      const sa = adj.get(a) ?? new Set<number>();
      sa.add(b);
      adj.set(a, sa);
      const sb = adj.get(b) ?? new Set<number>();
      sb.add(a);
      adj.set(b, sb);
    };

    meta.set(1, { kind: "start", isClassStart: true, name: "Witch Start" });
    link(1, 2);
    meta.set(2, { name: "Hub" });

    // 1. 11-point wasteful detour to a bare empty jewel socket (10..20, where 20 is empty socket).
    link(2, 10);
    for (let i = 10; i < 20; i += 1) {
      meta.set(i, { name: `DetourTravel_${i}`, stats: ["+5 to Intelligence"] });
      link(i, i + 1);
    }
    meta.set(20, { kind: "jewel", isJewelSocket: true, name: "Jewel Socket" });

    // 2. Two 1-point dead twigs hanging off hub (30, 31).
    meta.set(30, { name: "Dead Twig A" });
    meta.set(31, { name: "Dead Twig B" });
    link(2, 30);
    link(2, 31);

    // 3. Critical defensive + Spirit wheel (40 -> 41 -> 42) with zero DPS impact.
    meta.set(40, { name: "Defense Entry", groupId: 40 });
    meta.set(41, { name: "Spirit & ES Notable", kind: "notable", groupId: 40 });
    meta.set(42, { name: "Resist Cap Small", groupId: 40 });
    link(2, 40);
    link(40, 41);
    link(41, 42);

    const nodes: TreeNode[] = [];
    for (const [id, nbs] of adj) {
      nodes.push(makeNode(id, [...nbs], meta.get(id)));
    }
    const graph = buildTreeGraph(nodes, [1000]);
    const allocatedIds = [...adj.keys()];

    assert.equal(DEFAULT_PRUNE_MAX_CLUSTER_SIZE, 14);
    const branches = enumeratePrunableBranches({
      graph,
      allocatedIds,
      characterLevel: 90,
      emptySocketIds: new Set([20]),
    });

    const fullDetourKey = `rm:${[10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].join(",")}`;
    assert.ok(
      branches.some((b) => b.key === fullDetourKey && b.pointsFreed === 11),
      "Tarjan enumeration with default maxClusterSize=14 must catch the 11-point detour",
    );
    assert.ok(
      branches.some((b) => b.key === "rm:20" && b.kind === "empty_socket"),
      "must enumerate allocated empty jewel socket",
    );
    assert.ok(branches.some((b) => b.key === "rm:30"));
    assert.ok(branches.some((b) => b.key === "rm:40,41,42"));

    const baseStats = {
      CombinedDPS: 100_000,
      TotalEHP: 40_000,
      Life: 2500,
      EnergyShield: 2500,
      Spirit: 120,
      SpiritUnreserved: 10,
      Str: 100,
      Dex: 100,
      Int: 180,
      ReqStr: 80,
      ReqDex: 80,
      ReqInt: 120,
      FireResist: 75,
      FireResistMax: 75,
      ColdResist: 75,
      ColdResistMax: 75,
      LightningResist: 75,
      LightningResistMax: 75,
    };

    const evalMap = new Map<string, { readonly outputStats: Record<string, number> }>([
      ["rm:20", { outputStats: { ...baseStats } }],
      ["rm:30", { outputStats: { ...baseStats } }],
      ["rm:31", { outputStats: { ...baseStats } }],
      [
        fullDetourKey,
        {
          outputStats: {
            ...baseStats,
            CombinedDPS: 99_500, // -0.5% total => -0.045%/pt
            TotalEHP: 39_600, // -1.0% total => -0.09%/pt
            Int: 130, // still >= ReqInt 120
          },
        },
      ],
      [
        "rm:40,41,42",
        {
          outputStats: {
            ...baseStats,
            CombinedDPS: 100_000, // 0% DPS loss!
            TotalEHP: 34_000, // -15% EHP!
            Spirit: 90,
            SpiritUnreserved: -20, // Spirit deficit!
            FireResist: 65, // Resist cap break!
          },
        },
      ],
    ]);

    const ranked = rankEvaluatedPruneBranches({
      branches,
      baseStats,
      evalResultsByKey: evalMap,
      limit: 20,
    });

    assert.equal(ranked.safe[0]?.key, "rm:20");
    assert.equal(ranked.safe[0]?.priorityTier, "empty_socket");
    assert.ok(ranked.safe.some((b) => b.key === "rm:30" && b.priorityTier === "dead_twig"));
    assert.ok(
      ranked.safe.some((b) => b.key === fullDetourKey && b.priorityTier === "low_roi_detour"),
    );
    assert.ok(
      !ranked.safe.some((b) => b.key === "rm:40,41,42"),
      "Defense/Spirit wheel MUST NEVER appear in safe prunes",
    );
    const protWheel = ranked.protected.find((b) => b.key === "rm:40,41,42");
    assert.ok(protWheel !== undefined);
    assert.equal(protWheel.guardrails.protectionTag, "[Defense/Spirit/Attr protected]");
    assert.ok(protWheel.guardrails.protectionReasons.includes("spirit"));
    assert.ok(protWheel.guardrails.protectionReasons.includes("defense"));

    // Direct guardrail check for attribute deficit.
    const attrCheck = evaluatePoe2PruneGuardrails(baseStats, { ...baseStats, Int: 110 }, 1);
    assert.equal(attrCheck.safe, false);
    assert.equal(attrCheck.protectionTag, "[Defense/Spirit/Attr protected]");
    assert.ok(attrCheck.protectionReasons.includes("attr"));
  });
});
