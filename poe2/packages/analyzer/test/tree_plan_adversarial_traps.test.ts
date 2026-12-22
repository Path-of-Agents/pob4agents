// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  diagnoseBuild,
  inspectAllocatedTree,
  type RuntimeTreeTopology,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import { isRecord, ownValue } from "@pob4agents/core";

interface SynthNodeSpec {
  readonly id: number;
  readonly name: string;
  readonly kind: "start" | "small" | "notable" | "keystone" | "jewel";
  readonly groupId: number;
  readonly neighbors: readonly number[];
  readonly stats?: readonly string[];
}

function makeTopology(specs: readonly SynthNodeSpec[]): RuntimeTreeTopology {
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

function makePlanMockWorker(config: {
  readonly allocatedNodes: readonly number[];
  readonly socketsState?: readonly Readonly<Record<string, unknown>>[];
  readonly itemSlots?: readonly Readonly<Record<string, unknown>>[];
  readonly points?: Readonly<Record<string, unknown>>;
  readonly baseStats: Readonly<Record<string, number>>;
  readonly nodePowerReport: readonly Readonly<Record<string, unknown>>[];
  readonly nodePowerSockets?: {
    readonly socketSummary: Readonly<Record<string, unknown>>;
    readonly nearbySockets: readonly Readonly<Record<string, unknown>>[];
  };
  readonly unparsedExtraModLines?: readonly string[] | undefined;
  readonly evalCandidate: (cand: {
    readonly key: string;
    readonly mode: string;
    readonly nodeIds: readonly number[];
    readonly extraModLines?: readonly string[] | undefined;
  }) => Readonly<Record<string, number>>;
}): AnalyzerWorker {
  const callImpl = async (
    method: string,
    pRec: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    switch (method) {
      case "get_tree_state":
        return {
          allocatedNodes: [...config.allocatedNodes],
          overrides: {},
          sockets: config.socketsState ?? [],
        };
      case "get_build_info":
        return {
          level: 92,
          classId: 2,
          className: "Ranger",
          ascendClassName: "Deadeye",
          treeVersion: "1_0",
          points: config.points ?? {
            used: config.allocatedNodes.length,
            usedMax: config.allocatedNodes.length,
          },
        };
      case "get_stats":
        return { stats: { ...config.baseStats } };
      case "get_weapon_set_state":
        return { activeAllocMode: 0, useSecondWeaponSet: false, activeWeaponSet: 1, nodeModes: {} };
      case "list_specs":
        return { activeSpec: 1, specs: [{ id: 1, title: "Main", active: true }] };
      case "list_items":
        return { slots: config.itemSlots ?? [], items: [] };
      case "list_skills":
        return {
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              label: "Lightning Arrow",
              gems: [{ nameSpec: "Lightning Arrow", level: 20, quality: 20, enabled: true }],
            },
          ],
        };
      case "list_config":
        return { inputs: {}, vars: {}, customMods: "" };
      case "get_notes":
        return { text: "" };
      case "get_engine_diagnostics":
        return { ok: true, engineWarnings: [] };
      case "deep_audit_probe":
        return {
          ok: true,
          treeVersion: "1_0",
          pob2Version: "0.24.0",
          spirit: { total: 120, reserved: 110, unreserved: 10 },
          resistances: {},
        };
      case "eval_honest_dehydration":
        return { ok: true, dimensions: {} };
      case "red_text_probe":
        return { ok: true, items: [], skills: [], passives: [], customMods: [] };
      case "node_power": {
        const statVal = ownValue(pRec, "stat");
        return {
          game: "poe2",
          stat: typeof statVal === "string" ? statVal : "CombinedDPS",
          classId: 2,
          className: "Ranger",
          report: config.nodePowerReport,
          ...(config.nodePowerSockets ?? {}),
        };
      }
      case "eval_node_paths": {
        const rawCandsRaw = ownValue(pRec, "candidates");
        const rawCands = Array.isArray(rawCandsRaw) ? rawCandsRaw : [];
        const results = rawCands.flatMap((c: unknown) => {
          if (!isRecord(c)) return [];
          const key = typeof c.key === "string" ? c.key : "cand";
          const mode = typeof c.mode === "string" ? c.mode : "add";
          const nodeIds = Array.isArray(c.nodeIds)
            ? c.nodeIds.filter((x): x is number => typeof x === "number")
            : [];
          const extraModLines = Array.isArray(c.extraModLines)
            ? c.extraModLines.filter((x): x is string => typeof x === "string")
            : undefined;
          const outStats = config.evalCandidate({ key, mode, nodeIds, extraModLines });
          const deltas: Record<string, number> = {};
          for (const [k, v] of Object.entries(outStats)) {
            deltas[k] = v - (ownValue(config.baseStats, k) ?? 0);
          }
          return [
            {
              key,
              mode,
              nodeCount: nodeIds.length,
              outputStats: outStats,
              deltas,
              ...(extraModLines !== undefined &&
              extraModLines.length > 0 &&
              config.unparsedExtraModLines !== undefined &&
              config.unparsedExtraModLines.length > 0
                ? { unparsedExtraModLines: config.unparsedExtraModLines }
                : {}),
            },
          ];
        });
        return {
          useFullDPS: false,
          baseStats: { ...config.baseStats },
          results,
          evaluatedCount: results.length,
          elapsedMs: 4,
        };
      }
      default:
        return {};
    }
  };
  return {
    slotName: "main",
    lastGoodCode: null,
    hasLoadedBuild: true,
    pobVersion: "0.24.0",
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 0,
    call: (method, params) => callImpl(method, isRecord(params) ? params : {}),
    callBatch: async (calls) => {
      const out: Record<string, unknown>[] = [];
      for (const item of calls) {
        out.push(await callImpl(item.method, isRecord(item.params) ? item.params : {}));
      }
      return out;
    },
    getCaps: () => ({ evalNodePaths: true, treeTopology: true, deepAuditProbe: true }),
  };
}

const BASE_STATS: Readonly<Record<string, number>> = {
  CombinedDPS: 100_000,
  TotalEHP: 40_000,
  Life: 2_500,
  EnergyShield: 500,
  Evasion: 12_000,
  Armour: 500,
  Spirit: 120,
  SpiritUnreserved: 10,
  Str: 100,
  Dex: 200,
  Int: 120,
  ReqStr: 80,
  ReqDex: 150,
  ReqInt: 100,
  FireResist: 75,
  FireResistMax: 75,
  ColdResist: 75,
  ColdResistMax: 75,
  LightningResist: 75,
  LightningResistMax: 75,
  ChaosResist: 20,
  ChaosResistMax: 75,
};

describe("pob2 tree plan adversarial traps (1.0 spec acceptance)", () => {
  it("Trap 1: prunes 11pt bare jewel detour & dead twigs while protecting Defense/Spirit wheel", async () => {
    const specs: SynthNodeSpec[] = [
      { id: 1, name: "Ranger Start", kind: "start", groupId: 0, neighbors: [2] },
      { id: 2, name: "Main Hub", kind: "small", groupId: 1, neighbors: [1, 10, 30, 31, 40, 50] },
      // 11-point wasteful detour to bare empty jewel socket (10..20)
      { id: 10, name: "Detour_1", kind: "small", groupId: 10, neighbors: [2, 11] },
      { id: 11, name: "Detour_2", kind: "small", groupId: 10, neighbors: [10, 12] },
      { id: 12, name: "Detour_3", kind: "small", groupId: 10, neighbors: [11, 13] },
      { id: 13, name: "Detour_4", kind: "small", groupId: 10, neighbors: [12, 14] },
      { id: 14, name: "Detour_5", kind: "small", groupId: 10, neighbors: [13, 15] },
      { id: 15, name: "Detour_6", kind: "small", groupId: 10, neighbors: [14, 16] },
      { id: 16, name: "Detour_7", kind: "small", groupId: 10, neighbors: [15, 17] },
      { id: 17, name: "Detour_8", kind: "small", groupId: 10, neighbors: [16, 18] },
      { id: 18, name: "Detour_9", kind: "small", groupId: 10, neighbors: [17, 19] },
      { id: 19, name: "Detour_10", kind: "small", groupId: 10, neighbors: [18, 20] },
      { id: 20, name: "Jewel Socket", kind: "jewel", groupId: 10, neighbors: [19] },
      // 2 zero-gain dead twigs
      { id: 30, name: "Dead Twig A", kind: "small", groupId: 30, neighbors: [2] },
      { id: 31, name: "Dead Twig B", kind: "small", groupId: 30, neighbors: [2] },
      // Critical defense + Spirit wheel (zero DPS loss)
      { id: 40, name: "Spirit Entry", kind: "small", groupId: 40, neighbors: [2, 41] },
      { id: 41, name: "Spirit & Cap Notable", kind: "notable", groupId: 40, neighbors: [40] },
      // Strong nearby 2-pt unallocated wheel
      { id: 50, name: "Near Small", kind: "small", groupId: 50, neighbors: [2, 51] },
      { id: 51, name: "Strong Nearby Notable", kind: "notable", groupId: 50, neighbors: [50] },
    ];
    const topology = makeTopology(specs);
    const allocatedNodes = [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 30, 31, 40, 41];
    const worker = makePlanMockWorker({
      allocatedNodes,
      socketsState: [{ nodeId: 20, charm: false, itemId: 0 }],
      baseStats: BASE_STATS,
      nodePowerReport: [
        {
          id: 51,
          name: "Strong Nearby Notable",
          type: "Notable",
          allocated: false,
          power: 12000,
          pathPower: 6000,
          pathDist: 2,
        },
      ],
      evalCandidate: ({ mode, nodeIds, extraModLines }) => {
        if (mode === "remove") {
          if (nodeIds.includes(41) || nodeIds.includes(40)) {
            return {
              ...BASE_STATS,
              CombinedDPS: 100_000, // 0% DPS loss!
              TotalEHP: 34_000, // -15% EHP
              Spirit: 90,
              SpiritUnreserved: -20, // Spirit deficit!
              FireResist: 65, // Resist cap break!
            };
          }
          if (nodeIds.length === 11 && nodeIds.includes(20)) {
            return { ...BASE_STATS, CombinedDPS: 99_600, TotalEHP: 39_800 };
          }
          return { ...BASE_STATS };
        }
        if (nodeIds.includes(51)) {
          return { ...BASE_STATS, CombinedDPS: 112_000, TotalEHP: 40_000 }; // +6%/pt
        }
        if (extraModLines !== undefined && extraModLines.length > 0) {
          return { ...BASE_STATS, CombinedDPS: 104_500, TotalEHP: 41_200 };
        }
        return { ...BASE_STATS };
      },
    });

    const plan = await buildTreePlan(worker, { topologyOverride: topology, metric: "CombinedDPS" });

    // Maximal 11pt bare jewel detour (covering empty socket 20) supersedes its nested sub-spurs,
    // while independent dead twigs remain in safe prunes.
    assert.ok(
      plan.prune.safe.some(
        (b) =>
          b.pointsFreed === 11 &&
          b.priorityTier === "low_roi_detour" &&
          b.includesEmptySocketIds.includes(20),
      ),
      "11pt bare jewel detour covering empty socket 20 must be retained without subset squashing",
    );
    assert.ok(
      !plan.prune.safe.some((b) => b.pointsFreed < 11 && b.includesEmptySocketIds.includes(20)),
      "strict subset sub-spur of 11pt safe detour must be collapsed",
    );
    assert.ok(plan.prune.safe.some((b) => b.key === "rm:30" && b.priorityTier === "dead_twig"));
    assert.ok(plan.prune.safe.some((b) => b.key === "rm:31" && b.priorityTier === "dead_twig"));
    // Defense/Spirit wheel MUST be protected and NEVER in safe prunes.
    assert.ok(!plan.prune.safe.some((b) => b.nodeIds.includes(41)));
    const prot = plan.prune.protected.find((b) => b.nodeIds.includes(41));
    assert.ok(prot !== undefined);
    assert.equal(prot.guardrails.protectionTag, "[Defense/Spirit/Attr protected]");
    // Health hints flag both empty socket and dead twigs.
    assert.equal(plan.healthHints.hasIssues, true);
    assert.deepEqual(plan.healthHints.emptySocketIds, [20]);
    assert.ok(plan.healthHints.deadTwigIds.includes(30));
  });

  it("Trap 2 & Trap 3: advises instill/jump on 13-hop notable, recommends 3pt nearby wheel, emits 1.0 +1pt socket bonus & High Travel Cost Warning", async () => {
    const specs: SynthNodeSpec[] = [
      { id: 1, name: "Ranger Start", kind: "start", groupId: 0, neighbors: [2] },
      { id: 2, name: "Hub", kind: "small", groupId: 1, neighbors: [1, 100, 200, 300] },
      // Trap 2a: Strong 3-pt nearby wheel with Trap 3: 1.0 post-notable bridge socket 1pt behind it!
      { id: 100, name: "Wheel Small 1", kind: "small", groupId: 10, neighbors: [2, 101] },
      { id: 101, name: "Wheel Small 2", kind: "small", groupId: 10, neighbors: [100, 102] },
      { id: 102, name: "Deadly Precision", kind: "notable", groupId: 10, neighbors: [101, 103] },
      {
        id: 103,
        name: "1.0 Post-Notable Socket",
        kind: "jewel",
        groupId: 10,
        neighbors: [102, 104],
      },
      { id: 104, name: "Other Region Node", kind: "small", groupId: 99, neighbors: [103] },
      // Trap 2b: Build-defining notable 13 hops away (200..212)
      ...Array.from({ length: 12 }, (_, idx): SynthNodeSpec => {
        const id = 200 + idx;
        return {
          id,
          name: `FarTravel_${idx + 1}`,
          kind: "small",
          groupId: 20,
          neighbors: [idx === 0 ? 2 : id - 1, id + 1],
        };
      }),
      { id: 212, name: "Distant God Notable", kind: "notable", groupId: 21, neighbors: [211] },
      // Trap 3b: Unallocated bare jewel socket 6 hops away with no notables along the path -> High Travel Cost Warning
      { id: 300, name: "BareSock_1", kind: "small", groupId: 30, neighbors: [2, 301] },
      { id: 301, name: "BareSock_2", kind: "small", groupId: 30, neighbors: [300, 302] },
      { id: 302, name: "BareSock_3", kind: "small", groupId: 30, neighbors: [301, 303] },
      { id: 303, name: "BareSock_4", kind: "small", groupId: 30, neighbors: [302, 304] },
      { id: 304, name: "BareSock_5", kind: "small", groupId: 30, neighbors: [303, 305] },
      { id: 305, name: "Far Bare Socket", kind: "jewel", groupId: 30, neighbors: [304] },
    ];
    const topology = makeTopology(specs);
    const worker = makePlanMockWorker({
      allocatedNodes: [1, 2],
      baseStats: BASE_STATS,
      nodePowerReport: [
        {
          id: 212,
          name: "Distant God Notable",
          type: "Notable",
          allocated: false,
          power: 25_000,
          pathPower: 1923,
          pathDist: 13,
        },
        {
          id: 102,
          name: "Deadly Precision",
          type: "Notable",
          allocated: false,
          power: 15_000,
          pathPower: 5000,
          pathDist: 3,
        },
      ],
      evalCandidate: ({ nodeIds, extraModLines }) => {
        if (nodeIds.includes(102) && !nodeIds.includes(103)) {
          return { ...BASE_STATS, CombinedDPS: 118_000, TotalEHP: 40_800 }; // +6%/pt
        }
        if (nodeIds.includes(103) && extraModLines !== undefined) {
          return { ...BASE_STATS, CombinedDPS: 124_000, TotalEHP: 42_000 }; // strong with notable + jewel
        }
        if (nodeIds.includes(305) && extraModLines !== undefined) {
          return { ...BASE_STATS, CombinedDPS: 104_500, TotalEHP: 41_200 }; // +0.75%/pt across 6 bare pts
        }
        return { ...BASE_STATS };
      },
    });

    const plan = await buildTreePlan(worker, { topologyOverride: topology, metric: "CombinedDPS" });

    // Trap 2: 13-hop notable lands in Far tier with doNotPathDirectly & instill/jump advice.
    const farGod = plan.globalPassives.far.find((n) => n.nodeId === 212);
    assert.ok(farGod !== undefined, "13-hop notable must land in globalPassives.far");
    assert.equal(farGod.pathDist, 13);
    assert.equal(farGod.doNotPathDirectly, true);
    assert.ok(farGod.advice.includes("pob2 instill"));
    assert.ok(farGod.advice.includes("From Nothing"));

    // Nearby 3pt wheel wins Section (c) AND carries Trap 3's 1.0 post-notable bridge socket bonus tag!
    const topWheel = plan.wheels.wheels[0];
    assert.ok(topWheel !== undefined);
    assert.deepEqual(topWheel.notableIds, [102]);
    assert.equal(topWheel.pointsNeeded, 3);
    assert.equal(topWheel.postNotableSocketBonus?.socketNodeId, 103);
    assert.equal(topWheel.postNotableSocketBonus?.extraPoints, 1);
    assert.equal(topWheel.postNotableSocketBonus?.isRegionBridge, true);
    assert.equal(topWheel.postNotableSocketBonus?.tag, "[1.0 +1pt Bridge Socket]");

    // 6pt bare jewel socket emits [High Travel Cost Warning] boolean & verdict prefix + RED traffic light!
    const bareSock = plan.jewelSockets.sockets.find((s) => s.socketNodeId === 305);
    assert.ok(bareSock !== undefined);
    assert.equal(bareSock.trafficLight, "red");
    assert.equal(bareSock.highTravelCostWarning, true);
    assert.ok(bareSock.verdict.includes("[High Travel Cost Warning]"));

    // Now test Trap 3 direct 1-pt pickup when notable 102 is ALREADY allocated -> GREEN + [1.0 +1pt Bridge Socket]!
    const workerAfterWheel = makePlanMockWorker({
      allocatedNodes: [1, 2, 100, 101, 102],
      baseStats: BASE_STATS,
      nodePowerReport: [],
      evalCandidate: ({ nodeIds, extraModLines }) => {
        if (nodeIds.includes(103) && extraModLines !== undefined) {
          return { ...BASE_STATS, CombinedDPS: 105_000, TotalEHP: 41_500 }; // +5%/pt for 1pt socket!
        }
        return { ...BASE_STATS };
      },
    });
    const planAfter = await buildTreePlan(workerAfterWheel, {
      topologyOverride: topology,
      metric: "CombinedDPS",
    });
    const onePtSock = planAfter.jewelSockets.sockets.find((s) => s.socketNodeId === 103);
    assert.ok(onePtSock !== undefined);
    assert.equal(onePtSock.travelCost, 1);
    assert.equal(onePtSock.trafficLight, "green");
    assert.equal(onePtSock.bonusTag, "[1.0 +1pt Bridge Socket]");
  });

  it("preserves socketSummary & nearbySockets with pathPower sorting in diagnose --node-power and emits lightweight hints only when waste exists", async () => {
    const cleanTopology = makeTopology([
      { id: 1, name: "Start", kind: "start", groupId: 0, neighbors: [2] },
      { id: 2, name: "Small", kind: "small", groupId: 1, neighbors: [1, 3] },
      { id: 3, name: "Core Notable", kind: "notable", groupId: 1, neighbors: [2] },
    ]);
    const cleanGraph = topologyToTreeGraph(cleanTopology).graph;

    const cleanWorker = makePlanMockWorker({
      allocatedNodes: [1, 2, 3],
      points: { used: 3, usedMax: 3 },
      baseStats: BASE_STATS,
      nodePowerReport: [
        {
          id: 500,
          name: "Far High Raw",
          type: "Notable",
          allocated: false,
          power: 5000,
          pathPower: 500,
          pathDist: 10,
        },
        {
          id: 501,
          name: "Near High ROI",
          type: "Notable",
          allocated: false,
          power: 3000,
          pathPower: 1500,
          pathDist: 2,
        },
      ],
      nodePowerSockets: {
        socketSummary: { allocatedTotal: 1, allocatedOccupied: 1, allocatedEmptyIds: [] },
        nearbySockets: [{ nodeId: 900, cost: 2, allocated: false, occupied: false }],
      },
      evalCandidate: () => BASE_STATS,
    });

    const diagClean = await diagnoseBuild(cleanWorker, {
      includeNodePower: true,
      treeGraphOverride: cleanGraph,
    });
    // Preserves socketSummary & nearbySockets and sorts topNodes by pathPower!
    assert.ok(isRecord(diagClean.nodePower));
    assert.equal(diagClean.nodePower.sortBy, "pathPower");
    assert.ok(isRecord(diagClean.nodePower.socketSummary));
    assert.ok(Array.isArray(diagClean.nodePower.nearbySockets));
    assert.equal(diagClean.nodePower.nearbySockets.length, 1);
    const topNodes = Array.isArray(diagClean.nodePower.topNodes)
      ? diagClean.nodePower.topNodes
      : [];
    assert.equal(isRecord(topNodes[0]) ? topNodes[0].id : 0, 501);
    // Clean tree has NO health hints!
    assert.equal(diagClean.treeHealthHints, undefined);

    const treeClean = await inspectAllocatedTree(cleanWorker, { graphOverride: cleanGraph });
    assert.equal(treeClean.treeHealthHints, undefined);

    // Dirty tree (unallocated point + empty socket + dead twig) emits lightweight health hints!
    const dirtyTopology = makeTopology([
      { id: 1, name: "Start", kind: "start", groupId: 0, neighbors: [2] },
      { id: 2, name: "Hub", kind: "small", groupId: 1, neighbors: [1, 3, 4] },
      { id: 3, name: "Dead Twig", kind: "small", groupId: 1, neighbors: [2] },
      { id: 4, name: "Empty Socket", kind: "jewel", groupId: 2, neighbors: [2] },
    ]);
    const dirtyGraph = topologyToTreeGraph(dirtyTopology).graph;
    const dirtyWorker = makePlanMockWorker({
      allocatedNodes: [1, 2, 3, 4],
      socketsState: [{ nodeId: 4, charm: false, itemId: 0 }],
      points: { used: 4, usedMax: 6 },
      baseStats: BASE_STATS,
      nodePowerReport: [],
      evalCandidate: () => BASE_STATS,
    });

    const diagDirty = await diagnoseBuild(dirtyWorker, { treeGraphOverride: dirtyGraph });
    assert.equal(diagDirty.treeHealthHints?.hasIssues, true);
    assert.equal(diagDirty.treeHealthHints?.unallocatedPoints, 2);
    assert.deepEqual(diagDirty.treeHealthHints?.emptySocketIds, [4]);
    assert.deepEqual(diagDirty.treeHealthHints?.deadTwigIds, [3]);
    assert.ok(diagDirty.treeHealthHints?.summaryLines.some((ln) => ln.includes("pob2 tree plan")));

    const treeDirty = await inspectAllocatedTree(dirtyWorker, { graphOverride: dirtyGraph });
    assert.equal(treeDirty.treeHealthHints?.hasIssues, true);
  });

  it("surfaces pure-EHP notables under --metric balanced, rejects invalid --metric, respects --protect, and retains occupied long-detour sockets past 40 candidates", async () => {
    // Build a topology with:
    // - 45 allocated dead twigs (nodes 100..144) to exceed the default 40-branch prune eval cap
    // - An allocated 8-point OCCUPIED jewel socket detour (nodes 200..207, socket at 207)
    // - A pure-EHP unallocated notable (node 300, 0 DPS gain / +4000 EHP gain)
    // - A pure-DPS unallocated notable (node 301, +3000 DPS gain / 0 EHP gain)
    const hubNeighbors: number[] = [1, 200, 300, 301];
    const specs: SynthNodeSpec[] = [
      { id: 1, name: "Start", kind: "start", groupId: 0, neighbors: [2] },
    ];
    for (let i = 100; i < 145; i += 1) {
      hubNeighbors.push(i);
      specs.push({ id: i, name: `Twig_${i}`, kind: "small", groupId: i, neighbors: [2] });
    }
    specs.push({ id: 2, name: "Hub", kind: "small", groupId: 1, neighbors: hubNeighbors });
    for (let i = 200; i <= 207; i += 1) {
      const nbs: number[] = [];
      if (i === 200) nbs.push(2, 201);
      else if (i === 207) nbs.push(206);
      else nbs.push(i - 1, i + 1);
      specs.push({
        id: i,
        name: i === 207 ? "Occupied Detour Socket" : `Detour_${i}`,
        kind: i === 207 ? "jewel" : "small",
        groupId: 200,
        neighbors: nbs,
      });
    }
    specs.push(
      { id: 300, name: "Pure EHP Bastion", kind: "notable", groupId: 300, neighbors: [2] },
      { id: 301, name: "Pure DPS Blade", kind: "notable", groupId: 301, neighbors: [2] },
    );

    const topology = makeTopology(specs);
    const allocatedNodes = [
      1,
      2,
      ...Array.from({ length: 45 }, (_, k) => 100 + k),
      200,
      201,
      202,
      203,
      204,
      205,
      206,
      207,
    ];
    const seenNodePowerStats: string[] = [];

    const baseWorker = makePlanMockWorker({
      allocatedNodes,
      itemSlots: [{ name: "Jewel 207", nodeId: 207, selItemId: 99 }],
      baseStats: BASE_STATS,
      nodePowerReport: [],
      evalCandidate: ({ mode, nodeIds }) => {
        if (mode === "remove" && nodeIds.includes(207)) {
          // Strong occupied jewel giving +25% DPS and +20% EHP!
          return { ...BASE_STATS, CombinedDPS: 75_000, TotalEHP: 32_000 };
        }
        if (mode === "add" && nodeIds.includes(300)) {
          return { ...BASE_STATS, CombinedDPS: 100_000, TotalEHP: 46_000 }; // +15% EHP, 0% DPS
        }
        if (mode === "add" && nodeIds.includes(301)) {
          return { ...BASE_STATS, CombinedDPS: 110_000, TotalEHP: 40_000 }; // +10% DPS, 0% EHP
        }
        return BASE_STATS;
      },
    });
    const worker: AnalyzerWorker = {
      ...baseWorker,
      call: async (method, params) => {
        if (method === "node_power") {
          const rawStat = isRecord(params) ? ownValue(params, "stat") : undefined;
          const stat = typeof rawStat === "string" ? rawStat : "CombinedDPS";
          seenNodePowerStats.push(stat);
          if (stat === "TotalEHP") {
            return {
              stat,
              report: [
                {
                  id: 300,
                  name: "Pure EHP Bastion",
                  type: "Notable",
                  allocated: false,
                  power: 4000,
                  pathPower: 4000,
                  pathDist: 1,
                },
                {
                  id: 301,
                  name: "Pure DPS Blade",
                  type: "Notable",
                  allocated: false,
                  power: 0,
                  pathPower: 0,
                  pathDist: 1,
                },
              ],
            };
          }
          return {
            stat,
            report: [
              {
                id: 300,
                name: "Pure EHP Bastion",
                type: "Notable",
                allocated: false,
                power: 0,
                pathPower: 0,
                pathDist: 1,
              },
              {
                id: 301,
                name: "Pure DPS Blade",
                type: "Notable",
                allocated: false,
                power: 3000,
                pathPower: 3000,
                pathDist: 1,
              },
            ],
          };
        }
        return baseWorker.call(method, params);
      },
    };

    // 1. Invalid --metric throws POE2-INVALID-ARGS instead of silently swallowing!
    await assert.rejects(
      () => buildTreePlan(worker, { topologyOverride: topology, metric: "BogusMetric" }),
      (err: unknown) => isRecord(err) && err.code === "POE2-INVALID-ARGS",
    );

    // 2. --metric balanced queries BOTH CombinedDPS & TotalEHP, surfaces pure-EHP notable,
    // respects --protect (node 100), and retains maximal 8pt occupied socket detour past 40 candidates!
    const plan = await buildTreePlan(worker, {
      topologyOverride: topology,
      metric: "balanced",
      limit: 6,
      protectedNodeIds: [100],
    });
    assert.deepEqual(seenNodePowerStats, ["CombinedDPS", "TotalEHP"]);
    assert.ok(
      plan.globalPassives.near.some((n) => n.nodeId === 300),
      "balanced metric must surface pure-EHP notable 300",
    );
    assert.ok(
      plan.globalPassives.near.some((n) => n.nodeId === 301),
      "balanced metric must also keep pure-DPS notable 301",
    );
    assert.ok(
      !plan.prune.safe.some((b) => b.nodeIds.includes(100)),
      "protectedNodeIds=[100] must keep node 100 out of safe prunes",
    );
    const sock207 = plan.jewelSockets.sockets.find((s) => s.socketNodeId === 207);
    assert.ok(sock207 !== undefined, "occupied 8pt detour socket 207 must appear in Section (d)");
    assert.equal(
      sock207.travelCost,
      8,
      "must select maximal 8pt detour branch, not a shorter sub-spur",
    );
    assert.ok(
      sock207.dpsPct > 20 && sock207.ehpPct > 15,
      `occupied detour socket must keep real evaluated DPS/EHP (not silent 0%/pt): got dpsPct=${sock207.dpsPct}, ehpPct=${sock207.ehpPct}`,
    );

    // 3. Unexpected node_power failure records explicit [tree-plan-degraded] warning!
    const failingWorker: AnalyzerWorker = {
      ...baseWorker,
      call: async (method, params) => {
        if (method === "node_power") {
          throw new Error("simulated lua timeout");
        }
        return baseWorker.call(method, params);
      },
    };
    const degraded = await buildTreePlan(failingWorker, {
      topologyOverride: topology,
      metric: "CombinedDPS",
    });
    assert.ok(
      degraded.warnings?.some((w) => w.includes("[tree-plan-degraded]")),
      "node_power failure must emit explicit [tree-plan-degraded] warning",
    );
  });

  it("scores pure EnergyShield and Spirit passives/wheels/sockets by real concrete-stat % gain instead of 0%/pt DPS", async () => {
    const topology = makeTopology([
      { id: 1, name: "Start", kind: "start", groupId: 0, neighbors: [2] },
      { id: 2, name: "Hub", kind: "small", groupId: 1, neighbors: [1, 10, 20, 30] },
      // Pure ES wheel (0 DPS gain, +20% EnergyShield => 10%/pt over 2 pts)
      { id: 10, name: "ES Travel", kind: "small", groupId: 10, neighbors: [2, 11] },
      { id: 11, name: "Pure ES Notable", kind: "notable", groupId: 10, neighbors: [10] },
      // Pure Spirit wheel (0 DPS gain, +25% Spirit => 12.5%/pt over 2 pts)
      { id: 20, name: "Spirit Travel", kind: "small", groupId: 20, neighbors: [2, 21] },
      { id: 21, name: "Pure Spirit Notable", kind: "notable", groupId: 20, neighbors: [20] },
      // Nearby unallocated jewel socket (1 pt)
      { id: 30, name: "Near Socket", kind: "jewel", groupId: 30, neighbors: [2] },
    ]);
    const worker = makePlanMockWorker({
      allocatedNodes: [1, 2],
      baseStats: { ...BASE_STATS, EnergyShield: 2_000, Spirit: 120 },
      nodePowerReport: [
        {
          id: 11,
          name: "Pure ES Notable",
          type: "Notable",
          allocated: false,
          power: 400,
          pathPower: 200,
          pathDist: 2,
        },
        {
          id: 21,
          name: "Pure Spirit Notable",
          type: "Notable",
          allocated: false,
          power: 30,
          pathPower: 15,
          pathDist: 2,
        },
      ],
      evalCandidate: ({ mode, nodeIds, extraModLines }) => {
        if (mode === "add" && nodeIds.includes(11)) {
          return { ...BASE_STATS, EnergyShield: 2_400, Spirit: 120 }; // +20% ES, 0% DPS
        }
        if (mode === "add" && nodeIds.includes(21)) {
          return { ...BASE_STATS, EnergyShield: 2_000, Spirit: 150 }; // +25% Spirit, 0% DPS
        }
        if (mode === "add" && extraModLines !== undefined && extraModLines.length > 0) {
          return { ...BASE_STATS, EnergyShield: 2_300, Spirit: 120 }; // +15% ES proxy jewel
        }
        return { ...BASE_STATS, EnergyShield: 2_000, Spirit: 120 };
      },
    });

    const esPlan = await buildTreePlan(worker, {
      topologyOverride: topology,
      metric: "EnergyShield",
    });
    const esWheel = esPlan.wheels.wheels[0];
    assert.ok(esWheel !== undefined);
    assert.equal(esWheel.notableIds[0], 11, "EnergyShield metric must rank pure ES wheel #1");
    assert.equal(esWheel.totalMetricGain, 20);
    assert.equal(esWheel.scorePerPoint, 10);
    assert.equal(esPlan.globalPassives.near[0]?.nodeId, 11);
    assert.equal(esPlan.globalPassives.near[0]?.scorePerPoint, 10);
    const sock30 = esPlan.jewelSockets.sockets.find((s) => s.socketNodeId === 30);
    assert.ok(sock30 !== undefined && sock30.scorePerPoint === 15);

    const spiritPlan = await buildTreePlan(worker, {
      topologyOverride: topology,
      metric: "Spirit",
    });
    assert.equal(
      spiritPlan.wheels.wheels[0]?.notableIds[0],
      21,
      "Spirit metric must rank pure Spirit wheel #1",
    );
    assert.equal(spiritPlan.wheels.wheels[0]?.scorePerPoint, 12.5);
    assert.equal(spiritPlan.globalPassives.near[0]?.nodeId, 21);
    assert.equal(spiritPlan.globalPassives.near[0]?.scorePerPoint, 12.5);

    // P2-A: unparsedExtraModLines from proxy jewel benchmark must surface as a deduplicated warning.
    const driftWorker = makePlanMockWorker({
      allocatedNodes: [1, 2],
      baseStats: { ...BASE_STATS, EnergyShield: 2_000, Spirit: 120 },
      nodePowerReport: [],
      unparsedExtraModLines: ["Drifted PoB2 Mod Line", "Drifted PoB2 Mod Line"],
      evalCandidate: () => ({ ...BASE_STATS, EnergyShield: 2_000, Spirit: 120 }),
    });
    const driftPlan = await buildTreePlan(driftWorker, {
      topologyOverride: topology,
      metric: "CombinedDPS",
    });
    const unparsedWarns = (driftPlan.warnings ?? []).filter((w) =>
      w.includes("[proxy-jewel-unparsed]"),
    );
    assert.equal(unparsedWarns.length, 1);
    assert.ok(unparsedWarns[0]?.includes("1 proxy jewel mod line(s): Drifted PoB2 Mod Line"));
  });
});
