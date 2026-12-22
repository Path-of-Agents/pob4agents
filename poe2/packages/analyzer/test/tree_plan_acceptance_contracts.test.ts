// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  inspectAllocatedTree,
  parseTreeTopologyFromLua,
  type RuntimeTreeTopology,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { isRecord, ownValue, readStringOr } from "@pob4agents/core";
import {
  computeTreeHealthHints,
  DEFAULT_PRUNE_EVAL_CAP,
  type EvaluatedWheelPackage,
  evaluateJewelSocketTrafficLight,
  pruneDominatedWheelPackages,
  type TreeGraph,
  type TreeNode,
} from "@pob4agents/solvers";

interface NodeSpec {
  readonly id: number;
  readonly name: string;
  readonly kind: "start" | "small" | "notable" | "keystone" | "jewel";
  readonly groupId: number;
  readonly neighbors: readonly number[];
  readonly stats?: readonly string[] | undefined;
}

function makeTopology(specs: readonly NodeSpec[]): RuntimeTreeTopology {
  const nodes = new Map<
    number,
    {
      readonly nodeId: number;
      readonly name: string;
      readonly x: number;
      readonly y: number;
      readonly isJewelSocket: boolean;
      readonly isKeystone: boolean;
      readonly isNotable: boolean;
      readonly isSmall: boolean;
      readonly isClassStart: boolean;
      readonly isAscendancyStart: boolean;
      readonly isAscendancy: boolean;
      readonly groupId: number;
      readonly stats: readonly string[];
      readonly neighbors: readonly number[];
    }
  >();
  for (const s of specs) {
    nodes.set(s.id, {
      nodeId: s.id,
      name: s.name,
      x: s.id * 10,
      y: s.groupId * 10,
      isJewelSocket: s.kind === "jewel",
      isKeystone: s.kind === "keystone",
      isNotable: s.kind === "notable",
      isSmall: s.kind === "small",
      isClassStart: s.kind === "start",
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: s.groupId,
      stats: s.stats ?? [],
      neighbors: s.neighbors,
    });
  }
  return {
    source: "injected",
    treeVersion: "1_0",
    nodes,
    jewelSockets: [...nodes.values()].filter((n) => n.isJewelSocket),
    keystones: [...nodes.values()].filter((n) => n.isKeystone),
    classStartNodeIds: [...nodes.values()].filter((n) => n.isClassStart).map((n) => n.nodeId),
  };
}

function makeMockWorker(cfg: {
  readonly allocatedNodes: readonly number[];
  readonly socketsState?: readonly Record<string, unknown>[] | undefined;
  readonly baseStats: Readonly<Record<string, number>>;
  readonly nodePowerReport: readonly Record<string, unknown>[];
  readonly evalCandidate: (c: {
    readonly key: string;
    readonly mode: string;
    readonly nodeIds: readonly number[];
    readonly extraModLines?: readonly string[] | undefined;
  }) => Readonly<Record<string, number>>;
}): { readonly worker: AnalyzerWorker; readonly rpcCounts: Map<string, number> } {
  const rpcCounts = new Map<string, number>();
  const call = async (
    method: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<Record<string, unknown>> => {
    rpcCounts.set(method, (rpcCounts.get(method) ?? 0) + 1);
    if (method === "get_tree_state") {
      return {
        allocatedNodes: [...cfg.allocatedNodes],
        overrides: {},
        sockets: cfg.socketsState ?? [],
      };
    }
    if (method === "get_build_info") {
      return { level: 92, classId: 10, className: "Monk", treeVersion: "1_0" };
    }
    if (method === "get_stats") {
      return { stats: { ...cfg.baseStats } };
    }
    if (method === "list_items") {
      return { slots: [], items: [] };
    }
    if (method === "list_skills") {
      return {
        mainSocketGroup: 1,
        groups: [
          { label: "Tempest Flurry", enabled: true, gems: [{ nameSpec: "Tempest Flurry" }] },
        ],
      };
    }
    if (method === "list_specs") return { activeSpec: 1, specs: [] };
    if (method === "get_weapon_set_state") return { activeWeaponSet: 1, nodeModes: {} };
    if (method === "node_power") return { report: cfg.nodePowerReport };
    if (method === "eval_node_paths") {
      const rawCands = Array.isArray(params.candidates) ? params.candidates : [];
      const results = rawCands.flatMap((raw) => {
        if (!isRecord(raw)) return [];
        const key = readStringOr(raw, "key");
        const mode = readStringOr(raw, "mode");
        const nodeIds = Array.isArray(raw.nodeIds)
          ? raw.nodeIds.filter((n): n is number => typeof n === "number")
          : [];
        const extraModLines = Array.isArray(raw.extraModLines)
          ? raw.extraModLines.filter((s): s is string => typeof s === "string")
          : undefined;
        const outputStats = cfg.evalCandidate({ key, mode, nodeIds, extraModLines });
        const deltas: Record<string, number> = {};
        for (const [k, v] of Object.entries(outputStats)) {
          deltas[k] = v - (ownValue(cfg.baseStats, k) ?? 0);
        }
        return [
          {
            key,
            mode,
            nodeCount: nodeIds.length,
            outputStats,
            deltas,
          },
        ];
      });
      return {
        useFullDPS: false,
        baseStats: cfg.baseStats,
        results,
        evaluatedCount: results.length,
        elapsedMs: 3,
      };
    }
    return {};
  };
  return {
    rpcCounts,
    worker: {
      slotName: "main",
      lastGoodCode: null,
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 0,
      call,
      callBatch: async (calls) => Promise.all(calls.map((c) => call(c.method, c.params ?? {}))),
      getCaps: () => ({ evalNodePaths: true, treeTopology: true }),
    },
  };
}

function buildAcceptanceFixtureSpecs(): NodeSpec[] {
  return [
    { id: 1, name: "Monk Start", kind: "start", groupId: 0, neighbors: [2] },
    {
      id: 2,
      name: "Hub",
      kind: "small",
      groupId: 1,
      neighbors: [1, 10, 30, 31, 32, 33, 34, 35, 36, 40, 50, 70, 90, 200],
    },
    // 12-point detour ending in notable 20 -> empty jewel socket 21 (10..21)
    ...Array.from({ length: 10 }, (_, idx): NodeSpec => {
      const id = 10 + idx;
      return {
        id,
        name: `DetourSmall_${idx + 1}`,
        kind: "small",
        groupId: 10,
        neighbors: [idx === 0 ? 2 : id - 1, id + 1],
      };
    }),
    { id: 20, name: "Endless Blizzard", kind: "notable", groupId: 10, neighbors: [19, 21] },
    { id: 21, name: "Empty Detour Socket", kind: "jewel", groupId: 10, neighbors: [20] },
    // 7 x 1pt zero-gain dead twigs that previously crowded out >=12pt detours under limit=4
    ...[30, 31, 32, 33, 34, 35, 36].map(
      (id): NodeSpec => ({
        id,
        name: `DeadTwig_${id}`,
        kind: "small",
        groupId: 30,
        neighbors: [2],
      }),
    ),
    // Protected 3pt parent cluster (40 -> 41 -> 42) where leaf 42 alone is safe to drop
    { id: 40, name: "Core Dex Stem", kind: "small", groupId: 40, neighbors: [2, 41] },
    { id: 41, name: "Core Defense Notable", kind: "notable", groupId: 40, neighbors: [40, 42] },
    {
      id: 42,
      name: "Safe Leaf On Protected Cluster",
      kind: "small",
      groupId: 40,
      neighbors: [41],
    },
    // Spirit reservation efficiency small leaf (must NOT appear in healthHints.deadTwigIds)
    {
      id: 50,
      name: "Spirit Reservation Efficiency",
      kind: "small",
      groupId: 50,
      neighbors: [2],
      stats: ["2% increased Spirit Reservation Efficiency of Skills"],
    },
    // Unallocated nearby wheel (70 -> 71 Honed Blade, plus 0-gain sibling arm 72 -> 73 Shuriken)
    { id: 70, name: "Wheel Entry", kind: "small", groupId: 70, neighbors: [2, 71, 72] },
    { id: 71, name: "Honed Blade", kind: "notable", groupId: 70, neighbors: [70] },
    { id: 72, name: "Zero Gain Arm", kind: "small", groupId: 70, neighbors: [70, 73] },
    { id: 73, name: "Shuriken", kind: "notable", groupId: 70, neighbors: [72] },
    // Unallocated 5pt jewel socket behind a notable (90 -> 91 -> 92 -> 93 Notable -> 94 Socket)
    { id: 90, name: "SockPath_1", kind: "small", groupId: 90, neighbors: [2, 91] },
    { id: 91, name: "SockPath_2", kind: "small", groupId: 90, neighbors: [90, 92] },
    { id: 92, name: "SockPath_3", kind: "small", groupId: 90, neighbors: [91, 93] },
    { id: 93, name: "Path Notable", kind: "notable", groupId: 90, neighbors: [92, 94] },
    { id: 94, name: "Far Post-Notable Socket", kind: "jewel", groupId: 90, neighbors: [93] },
    // 10-hop far chain with 6 far notables so farTotal (6) > limit (4)
    ...Array.from({ length: 10 }, (_, idx): NodeSpec => {
      const id = 200 + idx;
      return {
        id,
        name: `FarBridge_${idx + 1}`,
        kind: "small",
        groupId: 200,
        neighbors: [idx === 0 ? 2 : id - 1, idx === 9 ? 210 : id + 1],
      };
    }),
    ...[210, 211, 212, 213, 214, 215].map(
      (id, i): NodeSpec => ({
        id,
        name: `FarNotable_${i + 1}`,
        kind: "notable",
        groupId: 210,
        neighbors: i === 0 ? [209, 211, 212, 213, 214, 215] : [210],
      }),
    ),
  ];
}

describe("pob2 tree plan contracts: prune selection, cross-annotations, wheel dominance, health hints & socket breakdown", () => {
  it("retains 12pt empty-socket detour over 2pt sub-spur, annotates parentProtectedCluster, exposes totals & attributeDeficits, and splits socket path vs proxy in one batch", async () => {
    const specs = buildAcceptanceFixtureSpecs();

    const allocatedNodes = [
      1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 30, 31, 32, 33, 34, 35, 36, 40, 41, 42,
      50,
    ];
    const baseStats: Record<string, number> = {
      CombinedDPS: 1000,
      TotalEHP: 8500,
      Life: 1800,
      EnergyShield: 900,
      Str: 100,
      ReqStr: 80,
      Dex: 63,
      ReqDex: 121,
      Int: 120,
      ReqInt: 100,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      Spirit: 118,
      SpiritUnreserved: 89,
    };

    const { worker, rpcCounts } = makeMockWorker({
      allocatedNodes,
      socketsState: [{ nodeId: 21, charm: false, itemId: 0 }],
      baseStats,
      nodePowerReport: [
        { id: 71, name: "Honed Blade", power: 250, pathPower: 125 },
        { id: 73, name: "Shuriken", power: 5, pathPower: 1 },
        ...[210, 211, 212, 213, 214, 215].map((id, i) => ({
          id,
          name: `FarNotable_${i + 1}`,
          power: 400 - i * 10,
          pathPower: 30,
        })),
      ],
      evalCandidate: ({ mode, nodeIds, extraModLines }) => {
        if (mode === "remove") {
          if (nodeIds.includes(40) || nodeIds.includes(41)) {
            return { ...baseStats, Dex: 58, TotalEHP: 7900 };
          }
          if (nodeIds.length === 12 && nodeIds.includes(21)) {
            return { ...baseStats, CombinedDPS: 991.4 };
          }
          return { ...baseStats };
        }
        const hasProxy = extraModLines !== undefined && extraModLines.length > 0;
        if (nodeIds.includes(71)) {
          return { ...baseStats, CombinedDPS: 1295.9 };
        }
        if (nodeIds.includes(94)) {
          // Pure path gives +10% DPS, proxy adds +7.75% DPS (+17.75% total -> 3.55%/pt vs 14.8%/pt wheel)
          return {
            ...baseStats,
            CombinedDPS: hasProxy ? 1177.5 : 1100,
            TotalEHP: hasProxy ? 8752.45 : 8500,
          };
        }
        if (hasProxy && nodeIds.length === 0) {
          return { ...baseStats, CombinedDPS: 1077.5, TotalEHP: 8752.45 };
        }
        return { ...baseStats };
      },
    });

    const plan = await buildTreePlan(worker, {
      topologyOverride: makeTopology(specs),
      metric: "CombinedDPS",
      limit: 4,
    });

    // Exactly 2 eval_node_paths RPCs (1 remove batch + 1 add batch including :path breakdown).
    assert.equal(rpcCounts.get("eval_node_paths"), 2);

    // P1-1: 12pt low_roi_detour covering empty socket #21 leads safe prunes; 2pt sub-spur collapsed; totals exposed.
    assert.equal(plan.prune.safe[0]?.pointsFreed, 12);
    assert.equal(plan.prune.safe[0]?.priorityTier, "low_roi_detour");
    assert.deepEqual(plan.prune.safe[0]?.includesEmptySocketIds, [21]);
    assert.ok(
      !plan.prune.safe.some((b) => b.pointsFreed === 2 && b.includesEmptySocketIds.includes(21)),
    );
    assert.ok(plan.prune.safeTotalCount > plan.prune.safe.length);
    assert.ok(plan.prune.protectedTotalCount >= plan.prune.protected.length);

    // P1-3: Safe leaf #42 overlapping protected 3pt cluster carries parentProtectedCluster cross-annotation.
    const planFull = await buildTreePlan(worker, {
      topologyOverride: makeTopology(specs),
      metric: "CombinedDPS",
      limit: 20,
    });
    const leaf42 = planFull.prune.safe.find((b) => b.nodeIds.length === 1 && b.nodeIds[0] === 42);
    assert.ok(leaf42 !== undefined);
    assert.ok(leaf42.parentProtectedCluster !== undefined);
    assert.equal(leaf42.parentProtectedCluster.pointsFreed, 3);
    assert.ok(leaf42.parentProtectedCluster.blockedBy.some((v) => v.includes("Dex deficit")));

    // P1-2 & P2-6: 5pt post-notable RED socket sets boolean highTravelCostWarning=true + verdict prefix + path/proxy split.
    const sock94 = plan.jewelSockets.sockets.find((s) => s.socketNodeId === 94);
    assert.ok(sock94 !== undefined);
    assert.equal(sock94.trafficLight, "red");
    assert.equal(sock94.highTravelCostWarning, true);
    assert.ok(sock94.verdict.startsWith("[High Travel Cost Warning]"));
    assert.equal(sock94.pathDpsPct, 10);
    assert.equal(sock94.proxyDpsPct, 7.75);
    assert.equal(sock94.dpsPct, 17.75);

    // 0pt empty socket #21 sets highTravelCostWarning=false and proxy breakdown.
    const sock21 = plan.jewelSockets.sockets.find((s) => s.socketNodeId === 21);
    assert.ok(sock21 !== undefined);
    assert.equal(sock21.highTravelCostWarning, false);
    assert.equal(sock21.pathDpsPct, 0);
    assert.equal(sock21.proxyDpsPct, 7.75);

    // P1-5: globalPassives exposes full per-tier totals even when truncated by limit.
    assert.equal(plan.globalPassives.far.length, 4);
    assert.equal(plan.globalPassives.farTotal, 6);

    // P2-2: Redundant pair package [Honed Blade + Shuriken] with identical +29.59% gain is converged away.
    assert.ok(plan.wheels.wheels.some((w) => w.notableIds.length === 1 && w.notableIds[0] === 71));
    assert.ok(
      !plan.wheels.wheels.some((w) => w.notableIds.includes(71) && w.notableIds.includes(73)),
    );

    // P2-3 & P2-4: Spirit reservation efficiency node #50 is NOT flagged as dead twig; Dex deficit is explicit.
    assert.ok(!plan.healthHints.deadTwigIds.includes(50));
    assert.deepEqual(plan.healthHints.attributeDeficits, [
      { attribute: "Dex", current: 63, required: 121, deficit: 58 },
    ]);
    assert.ok(plan.healthHints.summaryLines[0]?.includes("Dex 63/121 (-58)"));
  });

  it("preserves wheel supersets that add independent [1.0 +1pt Socket] bonus or real EHP under balanced metric", () => {
    const basePkg: EvaluatedWheelPackage = {
      key: "wheel:1:n:10",
      wheelId: "group_1_10",
      groupId: 1,
      notableIds: [10],
      notableNames: ["Honed Blade"],
      pathNodeIds: [5, 10],
      pointsNeeded: 2,
      metricName: "balanced",
      dpsKey: "CombinedDPS",
      dpsDelta: 200,
      dpsPct: 20,
      ehpDelta: 0,
      ehpPct: 0,
      totalMetricGain: 20,
      gainPerPoint: 10,
      scorePerPoint: 10,
    };
    const redundantSuperset: EvaluatedWheelPackage = {
      ...basePkg,
      key: "wheel:1:p:10_11",
      wheelId: "group_1_10_11",
      notableIds: [10, 11],
      notableNames: ["Honed Blade", "Shuriken"],
      pathNodeIds: [5, 10, 11, 12],
      pointsNeeded: 4,
      gainPerPoint: 5,
      scorePerPoint: 5,
    };
    const socketSuperset: EvaluatedWheelPackage = {
      ...redundantSuperset,
      key: "wheel:1:p:10_13",
      wheelId: "group_1_10_13",
      notableIds: [10, 13],
      notableNames: ["Honed Blade", "Socket Guard"],
      pathNodeIds: [5, 10, 13],
      pointsNeeded: 3,
      postNotableSocketBonus: {
        socketNodeId: 99,
        extraPoints: 1,
        isRegionBridge: false,
        tag: "[1.0 +1pt Socket]",
      },
    };
    const ehpSuperset: EvaluatedWheelPackage = {
      ...redundantSuperset,
      key: "wheel:1:p:10_14",
      wheelId: "group_1_10_14",
      notableIds: [10, 14],
      notableNames: ["Honed Blade", "Iron Guard"],
      pathNodeIds: [5, 10, 14],
      pointsNeeded: 3,
      ehpDelta: 500,
      ehpPct: 5,
      totalMetricGain: 23,
    };

    const kept = pruneDominatedWheelPackages(
      [basePkg, redundantSuperset, socketSuperset, ehpSuperset],
      "balanced",
    );
    const keys = kept.map((w) => w.key);
    assert.ok(keys.includes(basePkg.key));
    assert.ok(!keys.includes(redundantSuperset.key));
    assert.ok(keys.includes(socketSuperset.key));
    assert.ok(keys.includes(ehpSuperset.key));
  });

  it("sets highTravelCostWarning=false for <=4pt RED sockets and excludes static Spirit nodes in computeTreeHealthHints", () => {
    const nearRed = evaluateJewelSocketTrafficLight(
      {
        socketNodeId: 32671,
        allocated: false,
        occupied: false,
        travelCost: 4,
        pathIds: [1, 2, 3, 32671],
        notableAlongPathCount: 1,
        dpsPct: 7.75,
        ehpPct: 2.97,
        isPostNotable1Pt: false,
        isRegionBridge: false,
        proxySummary: "[Proxy Benchmark]",
      },
      8.35,
      "CombinedDPS",
    );
    assert.equal(nearRed.trafficLight, "red");
    assert.equal(nearRed.highTravelCostWarning, false);
    assert.ok(!nearRed.verdict.includes("[High Travel Cost Warning]"));

    const graph: TreeGraph = {
      nodes: new Map<number, TreeNode>([
        [
          1,
          {
            id: 1,
            name: "Start",
            kind: "start",
            isAscendancy: false,
            isClassStart: true,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 0,
            stats: [],
            neighbors: [2, 3],
          },
        ],
        [
          2,
          {
            id: 2,
            name: "Spirit Reservation Efficiency",
            kind: "small",
            isAscendancy: false,
            isClassStart: false,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 1,
            stats: ["2% increased Spirit Reservation Efficiency of Skills"],
            neighbors: [1],
          },
        ],
        [
          3,
          {
            id: 3,
            name: "Charm Duration",
            kind: "small",
            isAscendancy: false,
            isClassStart: false,
            isAscendancyStart: false,
            isJewelSocket: false,
            groupId: 2,
            stats: ["10% increased Charm Effect Duration"],
            neighbors: [1],
          },
        ],
      ]),
      classStartIds: new Set([1]),
      ascendancyStartIds: new Set(),
      goldRespecPrices: [],
    };
    const hints = computeTreeHealthHints({
      allocatedNodes: [1, 2, 3],
      graph,
      stats: { Str: 100, ReqStr: 100, Dex: 63, ReqDex: 121 },
    });
    assert.deepEqual(hints.deadTwigIds, [3]);
    assert.deepEqual(hints.attributeDeficits, [
      { attribute: "Dex", current: 63, required: 121, deficit: 58 },
    ]);
  });

  it("keeps prune totals invariant across --limit values and reports evaluation scope when exceeding cap", async () => {
    const buildTwigTopology = (
      safeCount: number,
      protCount: number,
    ): {
      readonly topology: RuntimeTreeTopology;
      readonly allocated: readonly number[];
      readonly protIds: ReadonlySet<number>;
    } => {
      const hubNeighbors: number[] = [1];
      const specs: NodeSpec[] = [
        { id: 1, name: "Start", kind: "start", groupId: 0, neighbors: [2] },
      ];
      const allocated: number[] = [1, 2];
      const protIds = new Set<number>();
      for (let i = 0; i < safeCount; i += 1) {
        const id = 100 + i;
        hubNeighbors.push(id);
        allocated.push(id);
        specs.push({ id, name: `SafeTwig_${id}`, kind: "small", groupId: id, neighbors: [2] });
      }
      for (let i = 0; i < protCount; i += 1) {
        const id = 500 + i;
        hubNeighbors.push(id);
        allocated.push(id);
        protIds.add(id);
        specs.push({ id, name: `ProtTwig_${id}`, kind: "small", groupId: id, neighbors: [2] });
      }
      specs.push({ id: 2, name: "Hub", kind: "small", groupId: 1, neighbors: hubNeighbors });
      return { topology: makeTopology(specs), allocated, protIds };
    };

    const baseStats: Record<string, number> = {
      CombinedDPS: 10_000,
      TotalEHP: 40_000,
      Life: 2000,
      Str: 100,
      ReqStr: 80,
      Dex: 100,
      ReqDex: 80,
      Int: 100,
      ReqInt: 80,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      Spirit: 100,
      SpiritUnreserved: 20,
    };

    // 70 branches (60 safe + 10 protected): above legacy 40/48 cap, within DEFAULT_PRUNE_EVAL_CAP (128).
    const mid = buildTwigTopology(60, 10);
    const { worker: midWorker } = makeMockWorker({
      allocatedNodes: mid.allocated,
      baseStats,
      nodePowerReport: [],
      evalCandidate: ({ mode, nodeIds }) => {
        if (mode === "remove" && nodeIds.some((id) => mid.protIds.has(id))) {
          return { ...baseStats, CombinedDPS: 9_000, TotalEHP: 35_000 };
        }
        return baseStats;
      },
    });

    const p8 = await buildTreePlan(midWorker, { topologyOverride: mid.topology, limit: 8 });
    const p12 = await buildTreePlan(midWorker, { topologyOverride: mid.topology, limit: 12 });
    const p20 = await buildTreePlan(midWorker, { topologyOverride: mid.topology, limit: 20 });
    const p30 = await buildTreePlan(midWorker, { topologyOverride: mid.topology, limit: 30 });
    for (const plan of [p12, p20, p30]) {
      assert.equal(plan.prune.safeTotalCount, p8.prune.safeTotalCount);
      assert.equal(plan.prune.protectedTotalCount, p8.prune.protectedTotalCount);
      assert.equal(plan.prune.evaluatedBranches, p8.prune.evaluatedBranches);
      assert.equal(plan.prune.totalEnumeratedBranches, p8.prune.totalEnumeratedBranches);
    }
    assert.equal(p8.prune.safeTotalCount, 60);
    assert.equal(p8.prune.protectedTotalCount, 10);
    assert.equal(p8.prune.evaluatedBranches, 70);
    assert.equal(p8.prune.totalEnumeratedBranches, 70);
    assert.equal(p8.prune.safe.length, 8);
    assert.equal(p20.prune.safe.length, 20);

    // 140 branches (> DEFAULT_PRUNE_EVAL_CAP): exposes evaluatedBranches < totalEnumeratedBranches.
    const huge = buildTwigTopology(140, 0);
    const { worker: hugeWorker } = makeMockWorker({
      allocatedNodes: huge.allocated,
      baseStats,
      nodePowerReport: [],
      evalCandidate: () => baseStats,
    });
    const pHuge = await buildTreePlan(hugeWorker, { topologyOverride: huge.topology, limit: 8 });
    assert.equal(pHuge.prune.evaluatedBranches, DEFAULT_PRUNE_EVAL_CAP);
    assert.equal(pHuge.prune.totalEnumeratedBranches, 140);
    assert.ok(pHuge.prune.evaluatedBranches < pHuge.prune.totalEnumeratedBranches);
  });

  it("aligns deadTwigIds and attributeDeficits between tree inspect and tree plan on identical builds", async () => {
    // Also verify parseTreeTopologyFromLua retains node stats so disk tree.lua protects Spirit/Reservation leaves.
    const treeLuaText = `return {
      nodes = {
        [1] = { name = "Start", classStartIndex = 0, group = 0, connections = { [1] = { id = 2, orbit = 0 } } },
        [2] = { name = "Hub", group = 1, connections = { [1] = { id = 1, orbit = 0 }, [2] = { id = 30, orbit = 0 }, [3] = { id = 50, orbit = 0 }, [4] = { id = 60, orbit = 0 }, [5] = { id = 70, orbit = 0 } } },
        [30] = { name = "Idle Twig", group = 2, stats = { "10% increased Charm Effect Duration" }, connections = { [1] = { id = 2, orbit = 0 } } },
        [50] = { name = "Small Resource", group = 3, stats = { "2% increased Spirit Reservation Efficiency of Skills" }, connections = { [1] = { id = 2, orbit = 0 } } },
        [60] = { name = "Dex Travel", group = 4, stats = { "+10 to Dexterity" }, connections = { [1] = { id = 2, orbit = 0 } } },
        [70] = { name = "Jewel Socket", isJewelSocket = true, group = 5, connections = { [1] = { id = 2, orbit = 0 } } },
      },
      groups = {},
      constants = {},
    }`;
    const parsedTopology = parseTreeTopologyFromLua(treeLuaText, "1_0");
    assert.deepEqual(parsedTopology.nodes.get(50)?.stats, [
      "2% increased Spirit Reservation Efficiency of Skills",
    ]);
    const parsedGraph = topologyToTreeGraph(parsedTopology).graph;

    const baseStats: Record<string, number> = {
      CombinedDPS: 10_000,
      TotalEHP: 40_000,
      Life: 2000,
      Str: 100,
      ReqStr: 80,
      Dex: 63,
      ReqDex: 121,
      Int: 100,
      ReqInt: 80,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      Spirit: 100,
      SpiritUnreserved: 20,
    };
    const allocatedNodes = [1, 2, 30, 50, 60, 70];
    const { worker } = makeMockWorker({
      allocatedNodes,
      socketsState: [{ nodeId: 70, charm: false, itemId: 0 }],
      baseStats,
      nodePowerReport: [],
      evalCandidate: ({ mode, nodeIds }) => {
        if (mode === "remove" && nodeIds.includes(60)) {
          return { ...baseStats, Dex: 53 };
        }
        return baseStats;
      },
    });

    const inspectRes = await inspectAllocatedTree(worker, { graphOverride: parsedGraph });
    const planRes = await buildTreePlan(worker, {
      topologyOverride: parsedTopology,
      graphOverride: parsedGraph,
    });

    assert.ok(inspectRes.treeHealthHints !== undefined);
    assert.deepEqual(inspectRes.treeHealthHints.deadTwigIds, planRes.healthHints.deadTwigIds);
    assert.deepEqual(inspectRes.treeHealthHints.deadTwigIds, [30]);
    assert.deepEqual(
      inspectRes.treeHealthHints.attributeDeficits,
      planRes.healthHints.attributeDeficits,
    );
    assert.deepEqual(inspectRes.treeHealthHints.attributeDeficits, [
      { attribute: "Dex", current: 63, required: 121, deficit: 58 },
    ]);
    assert.deepEqual(inspectRes.treeHealthHints.emptySocketIds, planRes.healthHints.emptySocketIds);
    assert.deepEqual(inspectRes.treeHealthHints.emptySocketIds, [70]);
  });
});
