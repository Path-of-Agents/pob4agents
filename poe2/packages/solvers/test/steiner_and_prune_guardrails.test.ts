// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPoe2ProxyJewelTemplate,
  buildTreeGraph,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  enumeratePrunableBranches,
  prioritizePruneBranches,
  rankEvaluatedPruneBranches,
  steinerShortestPath,
  type TreeNode,
} from "@pob4agents/solvers";
import { evaluatePoe2PruneGuardrails } from "../src/tree/prune_guardrails.js";
import { contractGraphForSteiner } from "../src/tree/steiner.js";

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

    assert.equal(ranked.safe[0]?.key, fullDetourKey);
    assert.equal(ranked.safe[0]?.priorityTier, "low_roi_detour");
    assert.deepEqual(ranked.safe[0]?.includesEmptySocketIds, [20]);
    assert.ok(
      !ranked.safe.some((b) => b.key === "rm:20"),
      "strict subset rm:20 must collapse into the 11-point safe detour covering socket 20",
    );
    assert.ok(ranked.safe.some((b) => b.key === "rm:30" && b.priorityTier === "dead_twig"));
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

  it("enumerates single-node prunes across connected multi-root ClassStart -- A -- B -- JumpRoot bridges (P1.2)", () => {
    const graph = buildTreeGraph(
      [
        makeNode(1, [2], { isClassStart: true, name: "ClassStart" }),
        makeNode(2, [1, 3], { name: "BridgeA" }),
        makeNode(3, [2, 4], { name: "BridgeB" }),
        makeNode(4, [3], { kind: "notable", name: "FromNothingJumpRoot" }),
      ],
      [1000],
    );
    const branches = enumeratePrunableBranches({
      graph,
      allocatedIds: [1, 2, 3, 4],
      characterLevel: 90,
      independentRootIds: new Set([4]),
    });
    assert.ok(
      branches.some((b) => b.key === "rm:2" && b.pointsFreed === 1),
      "node 2 on ClassStart -- 2 -- 3 -- JumpRoot must be single-node prunable",
    );
    assert.ok(
      branches.some((b) => b.key === "rm:3" && b.pointsFreed === 1),
      "node 3 on ClassStart -- 2 -- 3 -- JumpRoot must be single-node prunable",
    );
  });

  it("preserves strictly ordered internalNodes on degree-2 contraction, handles parallel cycles, deduplicates nested safe branches, and labels hybrid proxy jewels", () => {
    // 1. Strictly ordered internalNodes across multi-step degree-2 contraction + parallel cycle.
    // Junction 10 (alloc) connects to junction 14 (target) via:
    //   - Short chain: 10 -- 11 -- 12 -- 13 -- 14 (3 internal nodes)
    //   - Longer parallel cycle: 10 -- 21 -- 22 -- 23 -- 24 -- 14 (4 internal nodes)
    //   - Plus extra degree-3 branches at 10 (30) and 14 (31) so both remain junctions.
    const cycleGraph = buildTreeGraph(
      [
        makeNode(10, [11, 21, 30], { isClassStart: true }),
        makeNode(11, [10, 12]),
        makeNode(12, [11, 13]),
        makeNode(13, [12, 14]),
        makeNode(14, [13, 24, 31], { kind: "notable" }),
        makeNode(21, [10, 22]),
        makeNode(22, [21, 23]),
        makeNode(23, [22, 24]),
        makeNode(24, [23, 14]),
        makeNode(30, [10]),
        makeNode(31, [14]),
      ],
      [1000],
    );
    const contracted = contractGraphForSteiner(cycleGraph, new Set([10]), [14]);
    const idx10 = contracted.nodeIndex.get(-1); // ALLOC_SUPER replaces allocated node 10
    const idx14 = contracted.nodeIndex.get(14);
    assert.ok(idx10 !== undefined && idx14 !== undefined);
    const edge10to14 = contracted.adj[idx10]?.find((e) => e.to === idx14);
    const edge14to10 = contracted.adj[idx14]?.find((e) => e.to === idx10);
    assert.deepEqual(edge10to14?.internalNodes, [11, 12, 13]);
    assert.deepEqual(edge14to10?.internalNodes, [13, 12, 11]);

    const exact = steinerShortestPath(cycleGraph, [10], [14]);
    assert.equal(exact.algorithm, "exact_dreyfus_wagner");
    assert.equal(exact.totalPoints, 4);
    assert.deepEqual(
      [...exact.addedNodeIds].sort((a, b) => a - b),
      [11, 12, 13, 14],
    );

    // 2. Intermediate nested safe branch deduplication + requiredKeys retention in prioritizePruneBranches.
    const spurGraph = buildTreeGraph(
      [
        makeNode(1, [2, 10], { isClassStart: true }),
        makeNode(2, [1, 3]),
        makeNode(3, [2, 4]),
        makeNode(4, [3]),
        makeNode(10, [1]),
      ],
      [1000],
    );
    const spurBranches = enumeratePrunableBranches({
      graph: spurGraph,
      allocatedIds: [1, 2, 3, 4, 10],
      characterLevel: 90,
    });
    const base = { CombinedDPS: 100_000, TotalEHP: 40_000 };
    const spurRanked = rankEvaluatedPruneBranches({
      branches: spurBranches,
      baseStats: base,
      evalResultsByKey: new Map(spurBranches.map((b) => [b.key, { outputStats: base }])),
      limit: 10,
    });
    // [2,3,4] dominates nested [3,4] and [4], while independent [10] survives!
    assert.deepEqual(
      spurRanked.safe.map((b) => b.key),
      ["rm:2,3,4", "rm:10"],
    );

    const retained = prioritizePruneBranches(spurBranches, 1, new Set(["rm:10"]));
    assert.ok(retained.some((b) => b.key === "rm:10"));

    // 3. Hybrid proxy jewel labeling (P3.3): ES + Attack must report jewelBase="Hybrid".
    const hybridTpl = buildPoe2ProxyJewelTemplate({
      isEsPrimary: true,
      isCi: false,
      isEvasionPrimary: false,
      isArmourPrimary: false,
      isBlockBuild: false,
      isAttack: true,
      isSpell: false,
      isMinion: false,
      isCrit: true,
      isDot: false,
      primaryDamageType: "lightning",
    });
    assert.equal(hybridTpl.jewelBase, "Hybrid");
    assert.ok(hybridTpl.summary.includes("hybrid mod pool"));
  });
});
