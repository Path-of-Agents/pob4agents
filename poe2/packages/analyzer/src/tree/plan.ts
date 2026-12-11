// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readOptionalNumber } from "@pob4agents/core";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import type { EvalNodePathCandidate } from "@pob4agents/schema";
import {
  buildMinimalWheelPackages,
  buildPoe2ProxyJewelTemplate,
  computeMetricScorePerPoint,
  computeTreeHealthHints,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  type EvaluatedWheelPackage,
  enumeratePrunableBranches,
  evaluateJewelSocketTrafficLight,
  inferPoe2BuildProfile,
  type JewelSocketRoiResult,
  MAX_PRUNE_CLUSTER_SIZE,
  type PrunableBranch,
  rankEvaluatedPruneBranches,
  type WheelPackageCandidate,
} from "@pob4agents/solvers";
import { inspectEquippedItems } from "../inspect.js";
import { inspectAllocatedTree, inspectSkillGroups } from "../inspect_tree_skills.js";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import { discoverRuntimeTreeTopology } from "../jewel/topology.js";
import { attachVersionStamp } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  resolveWorkerPobVersion,
  roundTo,
} from "../worker_adapter.js";
import {
  collectGlobalPassiveBuckets,
  detectSocketOccupancyFromItems,
  inferSkillProfileHints,
  type NodePowerSignal,
  parseNodePowerMap,
  prepareSocketBenchmarkTargets,
  readEvalStat,
  resolveNodePowerStatForMetric,
} from "./plan_helpers.js";
import type {
  GlobalPassiveTierItem,
  LiveRankWheelsOptions,
  LiveRankWheelsResult,
  TreePlanOptions,
  TreePlanResult,
} from "./plan_types.js";

function prioritizePrunePool(
  branches: readonly PrunableBranch[],
  cap: number,
): readonly PrunableBranch[] {
  if (branches.length <= cap) return branches;
  const empty: PrunableBranch[] = [];
  const detours: PrunableBranch[] = [];
  const wheels: PrunableBranch[] = [];
  const twigs: PrunableBranch[] = [];
  const rest: PrunableBranch[] = [];
  for (const br of branches) {
    if (br.kind === "empty_socket" || br.includesEmptySocketIds.length > 0) empty.push(br);
    else if (br.pointsFreed >= 5) detours.push(br);
    else if (br.kind === "wheel" || br.kind === "wheel_spur") wheels.push(br);
    else if (br.pointsFreed <= 3) twigs.push(br);
    else rest.push(br);
  }
  detours.sort((a, b) => b.pointsFreed - a.pointsFreed || a.anchorNodeId - b.anchorNodeId);
  return [...empty, ...detours, ...wheels, ...twigs, ...rest].slice(0, cap);
}

function prefilterWheelPackages(
  packages: readonly WheelPackageCandidate[],
  powerMap: ReadonlyMap<number, NodePowerSignal>,
  cap: number,
): readonly WheelPackageCandidate[] {
  if (packages.length <= cap) return packages;
  const scored = packages.map((pkg) => {
    let raw = 0;
    for (const nid of pkg.notableIds) {
      raw += powerMap.get(nid)?.power ?? 0;
    }
    const bonusBoost = pkg.postNotableSocketBonus !== undefined ? 1.1 : 1.0;
    return { pkg, est: (raw / Math.max(1, pkg.pointsNeeded)) * bonusBoost };
  });
  scored.sort((a, b) => b.est - a.est || a.pkg.pointsNeeded - b.pkg.pointsNeeded);
  return scored.slice(0, cap).map((s) => s.pkg);
}

function evaluateWheelPackagesFromBatch(
  packages: readonly WheelPackageCandidate[],
  baseStats: Readonly<Record<string, number>>,
  resultsByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  metric: string,
  dpsKey: string,
): EvaluatedWheelPackage[] {
  const baseDps = readEvalStat(baseStats, dpsKey) ?? readEvalStat(baseStats, "CombinedDPS") ?? 0;
  const baseEhp = readEvalStat(baseStats, "TotalEHP") ?? 0;
  const metricLow = metric.trim().toLowerCase();

  const out: EvaluatedWheelPackage[] = [];
  for (const pkg of packages) {
    const stats = resultsByKey.get(pkg.key);
    if (stats === undefined) continue;
    const candDps = readEvalStat(stats, dpsKey) ?? readEvalStat(stats, "CombinedDPS") ?? baseDps;
    const candEhp = readEvalStat(stats, "TotalEHP") ?? baseEhp;
    const dpsDelta = candDps - baseDps;
    const ehpDelta = candEhp - baseEhp;
    const dpsPct = baseDps > 0 ? (dpsDelta / baseDps) * 100 : 0;
    const ehpPct = baseEhp > 0 ? (ehpDelta / baseEhp) * 100 : 0;
    const scorePerPoint = computeMetricScorePerPoint(dpsPct, ehpPct, pkg.pointsNeeded, metric);
    const totalMetricGain =
      metricLow === "totalehp" ? ehpPct : metricLow === "balanced" ? dpsPct + 0.6 * ehpPct : dpsPct;

    out.push({
      ...pkg,
      metricName: metric,
      dpsKey,
      dpsDelta: roundTo(dpsDelta, 2),
      dpsPct: roundTo(dpsPct, 3),
      ehpDelta: roundTo(ehpDelta, 2),
      ehpPct: roundTo(ehpPct, 3),
      totalMetricGain: roundTo(totalMetricGain, 3),
      gainPerPoint: roundTo(totalMetricGain / Math.max(1, pkg.pointsNeeded), 3),
      scorePerPoint,
    });
  }

  out.sort(
    (a, b) =>
      b.scorePerPoint - a.scorePerPoint ||
      a.pointsNeeded - b.pointsNeeded ||
      a.wheelId.localeCompare(b.wheelId),
  );
  return out;
}

export async function rankTreeWheelsLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: LiveRankWheelsOptions = {},
): Promise<LiveRankWheelsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = options.metric?.trim() || "CombinedDPS";
  const maxPoints = Math.max(1, Math.min(30, Math.trunc(options.maxPoints ?? 12)));
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)));

  const treeState = await inspectAllocatedTree(worker);
  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: treeState.versionStamp.treeVersion,
  });
  const graph =
    options.graphOverride ?? topologyToTreeGraph(topology, options.goldRespecPrices ?? []).graph;
  const allocatedIds = treeState.allocatedNodes;

  const npStat = resolveNodePowerStatForMetric(metric);
  const npRaw = await worker.call("node_power", { stat: npStat }, 45_000).catch(() => ({}));
  const powerMap = parseNodePowerMap(npRaw);

  const allPackages = buildMinimalWheelPackages({ graph, allocatedIds, maxPoints });
  const evalPool = prefilterWheelPackages(allPackages, powerMap, Math.max(24, limit * 2));

  const evalRes = await callEvalNodePaths(
    worker,
    {
      candidates: evalPool.map((pkg) => ({
        key: pkg.key,
        mode: "add",
        nodeIds: pkg.pathNodeIds,
      })),
    },
    60_000,
  );
  const dpsKey = evalRes.useFullDPS ? "FullDPS" : "CombinedDPS";
  const byKey = new Map(evalRes.results.map((r) => [r.key, r.error ? undefined : r.outputStats]));
  const ranked = evaluateWheelPackagesFromBatch(evalPool, evalRes.baseStats, byKey, metric, dpsKey);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      mode: "rank-wheels" as const,
      topologySource: topology.source,
      metric,
      dpsKey,
      allocatedCount: allocatedIds.length,
      evaluatedCount: evalRes.evaluatedCount,
      wheels: ranked.slice(0, limit),
    },
    {
      pob2Version: resolveWorkerPobVersion(worker),
      treeVersion: treeState.versionStamp.treeVersion,
    },
  );
}

function hydrateGlobalTierWithEval(
  items: readonly GlobalPassiveTierItem[],
  prefix: string,
  baseDps: number,
  baseEhp: number,
  dpsKey: string,
  metric: string,
  resultsByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
): GlobalPassiveTierItem[] {
  const out = items.map((item) => {
    const stats = resultsByKey.get(`${prefix}:${item.nodeId}`);
    if (stats === undefined) return item;
    const candDps = readEvalStat(stats, dpsKey) ?? readEvalStat(stats, "CombinedDPS") ?? baseDps;
    const candEhp = readEvalStat(stats, "TotalEHP") ?? baseEhp;
    const dpsPct = baseDps > 0 ? ((candDps - baseDps) / baseDps) * 100 : 0;
    const ehpPct = baseEhp > 0 ? ((candEhp - baseEhp) / baseEhp) * 100 : 0;
    const denom = Math.max(1, item.pathDist);
    return {
      ...item,
      dpsPct: roundTo(dpsPct, 3),
      dpsPctPerPt: roundTo(dpsPct / denom, 3),
      ehpPct: roundTo(ehpPct, 3),
      ehpPctPerPt: roundTo(ehpPct / denom, 3),
      scorePerPoint: computeMetricScorePerPoint(dpsPct, ehpPct, denom, metric),
    };
  });
  if (prefix !== "global_far") {
    out.sort(
      (a, b) =>
        (b.scorePerPoint ?? Number.NEGATIVE_INFINITY) -
          (a.scorePerPoint ?? Number.NEGATIVE_INFINITY) ||
        b.enginePower - a.enginePower ||
        a.nodeId - b.nodeId,
    );
  }
  return out;
}

function assembleSocketTrafficLight(
  socketTargets: readonly ReturnType<typeof prepareSocketBenchmarkTargets>[number][],
  pruneByNodeKey: ReadonlyMap<string, { readonly dpsPct: number; readonly ehpPct: number }>,
  addByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  baseDps: number,
  baseEhp: number,
  dpsKey: string,
  bestWheelScorePerPt: number,
  metric: string,
  proxySummary: string,
): JewelSocketRoiResult[] {
  const sockets: JewelSocketRoiResult[] = [];
  for (const st of socketTargets) {
    let dpsPct = 0;
    let ehpPct = 0;
    if (st.allocated && st.occupied) {
      const pr = pruneByNodeKey.get(`rm:${[...st.pathIds].sort((a, b) => a - b).join(",")}`);
      if (pr !== undefined) {
        dpsPct = -pr.dpsPct;
        ehpPct = -pr.ehpPct;
      }
    } else {
      const stats = addByKey.get(st.key);
      if (stats !== undefined) {
        const candDps =
          readEvalStat(stats, dpsKey) ?? readEvalStat(stats, "CombinedDPS") ?? baseDps;
        const candEhp = readEvalStat(stats, "TotalEHP") ?? baseEhp;
        dpsPct = baseDps > 0 ? ((candDps - baseDps) / baseDps) * 100 : 0;
        ehpPct = baseEhp > 0 ? ((candEhp - baseEhp) / baseEhp) * 100 : 0;
      }
    }
    sockets.push(
      evaluateJewelSocketTrafficLight(
        {
          ...st,
          dpsPct,
          ehpPct,
          proxySummary,
        },
        bestWheelScorePerPt,
        metric,
      ),
    );
  }
  return sockets;
}

function buildPlanAddCandidates(
  near: readonly GlobalPassiveTierItem[],
  mid: readonly GlobalPassiveTierItem[],
  wheelPool: readonly WheelPackageCandidate[],
  socketTargets: readonly ReturnType<typeof prepareSocketBenchmarkTargets>[number][],
  proxyModLines: readonly string[],
): EvalNodePathCandidate[] {
  const out: EvalNodePathCandidate[] = [];
  for (const item of near) {
    out.push({ key: `global_near:${item.nodeId}`, mode: "add", nodeIds: item.pathIds });
  }
  for (const item of mid) {
    out.push({ key: `global_mid:${item.nodeId}`, mode: "add", nodeIds: item.pathIds });
  }
  for (const pkg of wheelPool) {
    out.push({ key: pkg.key, mode: "add", nodeIds: pkg.pathNodeIds });
  }
  for (const st of socketTargets) {
    if (st.allocated && st.occupied) continue;
    out.push({
      key: st.key,
      mode: "add",
      nodeIds: st.allocated ? [] : st.pathIds,
      extraModLines: proxyModLines,
    });
  }
  return out;
}

async function evaluatePrunePlanSection(
  worker: AnalyzerWorker,
  params: {
    readonly graph: ReturnType<typeof topologyToTreeGraph>["graph"];
    readonly allocatedIds: readonly number[];
    readonly charLevel: number;
    readonly socketOcc: ReturnType<typeof detectSocketOccupancyFromItems>;
    readonly independentRootIds?: ReadonlySet<number> | undefined;
    readonly maxClusterSize: number;
    readonly limit: number;
  },
) {
  const prunableAll = enumeratePrunableBranches({
    graph: params.graph,
    allocatedIds: params.allocatedIds,
    characterLevel: params.charLevel,
    occupiedSocketIds: params.socketOcc.occupiedSocketIds,
    emptySocketIds: params.socketOcc.emptySocketIds,
    independentRootIds: params.independentRootIds,
    maxClusterSize: params.maxClusterSize,
    includeLongOccupiedSocketDetours: true,
  });
  const prunePool = prioritizePrunePool(prunableAll, Math.max(40, params.limit * 4));
  const pruneEval = await callEvalNodePaths(
    worker,
    {
      candidates: prunePool.map((br) => ({ key: br.key, mode: "remove", nodeIds: br.nodeIds })),
    },
    60_000,
  );
  const pruneRanked = rankEvaluatedPruneBranches({
    branches: prunePool,
    baseStats: pruneEval.baseStats,
    evalResultsByKey: new Map(pruneEval.results.map((r) => [r.key, r])),
    limit: params.limit,
  });
  return { prunableAll, pruneEval, pruneRanked };
}

export async function buildTreePlan(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: TreePlanOptions = {},
): Promise<TreePlanResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = options.metric?.trim() || "CombinedDPS";
  const maxPoints = Math.max(1, Math.min(30, Math.trunc(options.maxPoints ?? 12)));
  const limit = Math.max(1, Math.min(30, Math.trunc(options.limit ?? 8)));
  const maxClusterSize = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(options.maxClusterSize ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );

  const treeState = await inspectAllocatedTree(worker);
  const [info, itemsRes, skillsRes] = await Promise.all([
    worker.call("get_build_info", {}).catch(() => ({})),
    inspectEquippedItems(worker, { includeRaw: false }).catch(() => null),
    inspectSkillGroups(worker).catch(() => null),
  ]);
  const charLevel = Math.max(1, Math.min(100, readOptionalNumber(info, "level") ?? 90));
  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: treeState.versionStamp.treeVersion,
  });
  const { graph } = topologyToTreeGraph(topology, options.goldRespecPrices ?? []);
  const allocatedIds = treeState.allocatedNodes;
  const socketOcc = detectSocketOccupancyFromItems(itemsRes, topology, allocatedIds);
  const healthHints = computeTreeHealthHints({
    points: treeState.points,
    allocatedNodes: allocatedIds,
    graph,
    emptySocketIds: socketOcc.allocatedEmptyIds,
  });

  // (a) Enumerate & batch-evaluate prunable branches via eval_node_paths (mode: "remove").
  const { prunableAll, pruneEval, pruneRanked } = await evaluatePrunePlanSection(worker, {
    graph,
    allocatedIds,
    charLevel,
    socketOcc,
    independentRootIds: options.independentRootIds,
    maxClusterSize,
    limit,
  });

  const baseStats = pruneEval.baseStats;
  const dpsKey = pruneRanked.dpsKey;
  const baseDps = readEvalStat(baseStats, dpsKey) ?? readEvalStat(baseStats, "CombinedDPS") ?? 0;
  const baseEhp = readEvalStat(baseStats, "TotalEHP") ?? 0;
  const buildProfile = inferPoe2BuildProfile({
    baseStats,
    skillHints: inferSkillProfileHints(skillsRes),
  });
  const proxyTemplate = buildPoe2ProxyJewelTemplate(buildProfile);

  // (b) Global core passives via engine-real node_power (unbounded depth, zero regex fallback).
  const npStat = resolveNodePowerStatForMetric(metric);
  const npRaw = await worker.call("node_power", { stat: npStat }, 45_000).catch(() => ({}));
  const powerMap = parseNodePowerMap(npRaw);
  const globalBuckets = collectGlobalPassiveBuckets(
    graph,
    allocatedIds,
    powerMap,
    Math.max(limit, 8),
  );

  // (c) Minimal wheel sub-packages + (d) Jewel socket proxy benchmarks -> single `add` batch!
  const allWheels = buildMinimalWheelPackages({ graph, allocatedIds, maxPoints });
  const wheelPool = prefilterWheelPackages(allWheels, powerMap, Math.max(24, limit * 3));
  const socketTargets = prepareSocketBenchmarkTargets(graph, allocatedIds, socketOcc, prunableAll);

  const addCandidates = buildPlanAddCandidates(
    globalBuckets.near,
    globalBuckets.mid,
    wheelPool,
    socketTargets,
    proxyTemplate.modLines,
  );

  const addEval =
    addCandidates.length > 0
      ? await callEvalNodePaths(worker, { candidates: addCandidates }, 60_000)
      : {
          useFullDPS: pruneEval.useFullDPS,
          baseStats,
          results: [],
          evaluatedCount: 0,
          elapsedMs: 0,
        };
  const addByKey = new Map(
    addEval.results.map((r) => [r.key, r.error ? undefined : r.outputStats]),
  );

  const nearHydrated = hydrateGlobalTierWithEval(
    globalBuckets.near,
    "global_near",
    baseDps,
    baseEhp,
    dpsKey,
    metric,
    addByKey,
  ).slice(0, limit);
  const midHydrated = hydrateGlobalTierWithEval(
    globalBuckets.mid,
    "global_mid",
    baseDps,
    baseEhp,
    dpsKey,
    metric,
    addByKey,
  ).slice(0, limit);
  const farTier = globalBuckets.far.slice(0, limit);

  const wheelsRanked = evaluateWheelPackagesFromBatch(
    wheelPool,
    baseStats,
    addByKey,
    metric,
    dpsKey,
  ).slice(0, limit);
  const bestWheelScorePerPt = wheelsRanked[0]?.scorePerPoint ?? 0;

  const pruneByNodeKey = new Map(pruneRanked.all.map((b) => [b.key, b]));
  const sockets = assembleSocketTrafficLight(
    socketTargets,
    pruneByNodeKey,
    addByKey,
    baseDps,
    baseEhp,
    dpsKey,
    bestWheelScorePerPt,
    metric,
    proxyTemplate.summary,
  );

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      mode: "plan" as const,
      topologySource: topology.source,
      characterLevel: charLevel,
      metric,
      dpsKey,
      baseDps: roundTo(baseDps, 2),
      baseEhp: roundTo(baseEhp, 2),
      allocatedCount: allocatedIds.length,
      buildProfile,
      healthHints,
      prune: {
        maxClusterSize,
        totalBranchesFound: prunableAll.length,
        evaluatedCount: pruneEval.evaluatedCount,
        safe: pruneRanked.safe,
        protected: pruneRanked.protected,
      },
      globalPassives: {
        scannedCount: globalBuckets.scannedCount,
        near: nearHydrated,
        mid: midHydrated,
        far: farTier,
      },
      wheels: {
        maxPoints,
        evaluatedCount: wheelPool.length,
        wheels: wheelsRanked,
      },
      jewelSockets: {
        allocatedTotal: socketOcc.allocatedTotal,
        allocatedOccupied: socketOcc.allocatedOccupied,
        allocatedEmptyIds: socketOcc.allocatedEmptyIds,
        proxyTemplate,
        bestWheelScorePerPt: roundTo(bestWheelScorePerPt, 4),
        sockets: sockets.slice(0, limit),
      },
    },
    {
      pob2Version: resolveWorkerPobVersion(worker),
      treeVersion: treeState.versionStamp.treeVersion,
    },
  );
}
