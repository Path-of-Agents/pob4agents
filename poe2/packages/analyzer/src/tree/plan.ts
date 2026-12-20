// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readOptionalNumber } from "@pob4agents/core";
import { buildUnlockContextFromInfo } from "@pob4agents/game-data";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import {
  buildMinimalWheelPackages,
  buildPoe2ProxyJewelTemplate,
  computeConcreteMetricDelta,
  computeTreeHealthHints,
  DEFAULT_PRUNE_EVAL_CAP,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  enumeratePrunableBranches,
  evaluateJewelSocketTrafficLight,
  inferPoe2BuildProfile,
  type JewelSocketRoiResult,
  MAX_PRUNE_CLUSTER_SIZE,
  type PrunableBranch,
  prioritizePruneBranches,
  rankEvaluatedPruneBranches,
  validateProtectedNodeIds,
} from "@pob4agents/solvers";
import { inspectEquippedItems } from "../inspect.js";
import { inspectAllocatedTree, inspectSkillGroups } from "../inspect_tree_skills.js";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import { discoverRuntimeTreeTopology } from "../jewel/topology.js";
import { attachVersionStamp } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  evaluateTreePlanAddSection,
  evaluateWheelPackagesFromBatch,
  prefilterWheelPackages,
} from "./plan_eval.js";
import {
  collectProtectedHealthHintIds,
  detectSocketOccupancyFromItems,
  inferSkillProfileHints,
  normalizeTreeOptimizeMetric,
  prepareSocketBenchmarkTargets,
  readEvalStat,
} from "./plan_helpers.js";
import { fetchMergedNodePowerSignals } from "./plan_signals.js";
import type {
  LiveRankWheelsOptions,
  LiveRankWheelsResult,
  TreePlanOptions,
  TreePlanResult,
} from "./plan_types.js";

export async function rankTreeWheelsLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: LiveRankWheelsOptions = {},
): Promise<LiveRankWheelsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = normalizeTreeOptimizeMetric(options.metric);
  const maxPoints = Math.max(1, Math.min(30, Math.trunc(options.maxPoints ?? 12)));
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)));
  const warnings: string[] = [];

  const treeState = options.treeStateOverride ?? (await inspectAllocatedTree(worker));
  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: treeState.versionStamp.treeVersion,
    className: treeState.className,
    ascendClassName: treeState.ascendClassName,
  });
  const graph =
    options.graphOverride ??
    topologyToTreeGraph(topology, options.goldRespecPrices ?? [], {
      className: treeState.className,
      ascendClassName: treeState.ascendClassName,
    }).graph;
  const allocatedIds = treeState.allocatedNodes;
  const unlockContext = buildUnlockContextFromInfo({
    treeState: {
      ...(treeState.variantOverrides !== undefined
        ? { variantOverrides: treeState.variantOverrides }
        : {}),
    },
    ascendancyName: treeState.ascendClassName,
    ascendancyInternalId: treeState.ascendClassInternalId,
    allocatedNodeIds: new Set<number>(allocatedIds),
  });

  const powerMap = await fetchMergedNodePowerSignals(worker, metric, warnings);
  const allPackages = buildMinimalWheelPackages({
    graph,
    allocatedIds,
    maxPoints,
    unlockContext,
  });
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
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(worker, { treeVersion: treeState.versionStamp.treeVersion }),
  );
}

function assembleSocketTrafficLight(
  socketTargets: readonly ReturnType<typeof prepareSocketBenchmarkTargets>[number][],
  pruneByNodeKey: ReadonlyMap<string, { readonly dpsPct: number; readonly ehpPct: number }>,
  pruneOutputByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  addByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  baseStats: Readonly<Record<string, number>>,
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
    let metricPct = 0;
    let pathDpsPct: number | undefined;
    let proxyDpsPct: number | undefined;
    let pathEhpPct: number | undefined;
    let proxyEhpPct: number | undefined;
    if (st.allocated && st.occupied) {
      const rmKey = st.pruneBranchKey ?? `rm:${[...st.pathIds].sort((a, b) => a - b).join(",")}`;
      const pr = pruneByNodeKey.get(rmKey);
      if (pr !== undefined) {
        dpsPct = -pr.dpsPct;
        ehpPct = -pr.ehpPct;
      }
      const rmStats = pruneOutputByKey.get(rmKey);
      if (rmStats !== undefined) {
        metricPct = -computeConcreteMetricDelta(baseStats, rmStats, metric, dpsKey).pct;
      }
    } else {
      const stats = addByKey.get(st.key);
      if (stats !== undefined) {
        const candDps =
          readEvalStat(stats, dpsKey) ?? readEvalStat(stats, "CombinedDPS") ?? baseDps;
        const candEhp = readEvalStat(stats, "TotalEHP") ?? baseEhp;
        dpsPct = baseDps > 0 ? ((candDps - baseDps) / baseDps) * 100 : 0;
        ehpPct = baseEhp > 0 ? ((candEhp - baseEhp) / baseEhp) * 100 : 0;
        metricPct = computeConcreteMetricDelta(baseStats, stats, metric, dpsKey).pct;
      }
      if (!st.allocated && st.pathIds.length > 0) {
        const pathStats = addByKey.get(`${st.key}:path`);
        if (pathStats !== undefined) {
          const pDps =
            readEvalStat(pathStats, dpsKey) ?? readEvalStat(pathStats, "CombinedDPS") ?? baseDps;
          const pEhp = readEvalStat(pathStats, "TotalEHP") ?? baseEhp;
          pathDpsPct = baseDps > 0 ? ((pDps - baseDps) / baseDps) * 100 : 0;
          pathEhpPct = baseEhp > 0 ? ((pEhp - baseEhp) / baseEhp) * 100 : 0;
          proxyDpsPct = dpsPct - pathDpsPct;
          proxyEhpPct = ehpPct - pathEhpPct;
        }
      }
    }
    sockets.push(
      evaluateJewelSocketTrafficLight(
        {
          ...st,
          dpsPct,
          ehpPct,
          ...(pathDpsPct !== undefined ? { pathDpsPct } : {}),
          ...(proxyDpsPct !== undefined ? { proxyDpsPct } : {}),
          ...(pathEhpPct !== undefined ? { pathEhpPct } : {}),
          ...(proxyEhpPct !== undefined ? { proxyEhpPct } : {}),
          metricPct,
          proxySummary,
        },
        bestWheelScorePerPt,
        metric,
      ),
    );
  }
  return sockets;
}

async function evaluatePrunePlanSection(
  worker: AnalyzerWorker,
  params: {
    readonly prunableAll: readonly PrunableBranch[];
    readonly requiredPruneKeys: ReadonlySet<string>;
    readonly limit: number;
  },
) {
  const prunePool = prioritizePruneBranches(
    params.prunableAll,
    DEFAULT_PRUNE_EVAL_CAP,
    params.requiredPruneKeys,
  );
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
  return { pruneEval, pruneRanked };
}

async function resolveTreePlanContext(worker: AnalyzerWorker, options: TreePlanOptions) {
  const treeState =
    options.treeStateOverride ??
    (await inspectAllocatedTree(worker, { includeHealthHints: false }));
  const [info, itemsRes, skillsRes] = await Promise.all([
    options.buildInfoOverride !== undefined
      ? Promise.resolve(options.buildInfoOverride)
      : worker.call("get_build_info", {}).catch(() => ({})),
    options.itemsOverride !== undefined
      ? Promise.resolve(options.itemsOverride)
      : inspectEquippedItems(worker, { includeRaw: false }).catch(() => null),
    inspectSkillGroups(worker).catch(() => null),
  ]);
  const charLevel = Math.max(
    1,
    Math.min(MAX_CHARACTER_LEVEL, readOptionalNumber(info, "level") ?? 90),
  );
  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: treeState.versionStamp.treeVersion,
    className: treeState.className,
    ascendClassName: treeState.ascendClassName,
  });
  const graph =
    options.graphOverride ??
    topologyToTreeGraph(topology, options.goldRespecPrices ?? [], {
      className: treeState.className,
      ascendClassName: treeState.ascendClassName,
    }).graph;
  const allocatedIds = treeState.allocatedNodes;
  const socketOcc = detectSocketOccupancyFromItems(itemsRes, topology, allocatedIds);
  return { treeState, info, skillsRes, charLevel, topology, graph, allocatedIds, socketOcc };
}

export async function buildTreePlan(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: TreePlanOptions = {},
): Promise<TreePlanResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = normalizeTreeOptimizeMetric(options.metric);
  const maxPoints = Math.max(1, Math.min(30, Math.trunc(options.maxPoints ?? 12)));
  const limit = Math.max(1, Math.min(30, Math.trunc(options.limit ?? 8)));
  const maxClusterSize = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(options.maxClusterSize ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );
  const warnings: string[] = [];

  const { treeState, info, skillsRes, charLevel, topology, graph, allocatedIds, socketOcc } =
    await resolveTreePlanContext(worker, options);
  const unlockContext = buildUnlockContextFromInfo({
    buildInfo: info,
    treeState: {
      ...(treeState.variantOverrides !== undefined
        ? { variantOverrides: treeState.variantOverrides }
        : {}),
    },
    ascendancyName: treeState.ascendClassName,
    ascendancyInternalId: treeState.ascendClassInternalId,
    allocatedNodeIds: new Set<number>(allocatedIds),
  });
  const validatedProtect = validateProtectedNodeIds(options.protectedNodeIds, graph, allocatedIds);
  warnings.push(...validatedProtect.warnings);

  const alternateStartNodeIds =
    treeState.alternateClassStartNodes !== undefined &&
    treeState.alternateClassStartNodes.length > 0
      ? new Set<number>(treeState.alternateClassStartNodes)
      : undefined;
  const prunableAll = enumeratePrunableBranches({
    graph,
    allocatedIds,
    characterLevel: charLevel,
    occupiedSocketIds: socketOcc.occupiedSocketIds,
    emptySocketIds: socketOcc.emptySocketIds,
    protectedNodeIds:
      validatedProtect.validIds.length > 0 ? new Set(validatedProtect.validIds) : undefined,
    independentRootIds: options.independentRootIds,
    ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
    maxClusterSize,
    includeLongOccupiedSocketDetours: true,
  });
  const socketTargets = prepareSocketBenchmarkTargets(
    graph,
    allocatedIds,
    socketOcc,
    prunableAll,
    8,
    unlockContext,
  );
  const requiredPruneKeys = new Set<string>();
  for (const st of socketTargets) {
    if (st.pruneBranchKey !== undefined) {
      requiredPruneKeys.add(st.pruneBranchKey);
    }
  }

  const { pruneEval, pruneRanked } = await evaluatePrunePlanSection(worker, {
    prunableAll,
    requiredPruneKeys,
    limit,
  });
  const baseStats = pruneEval.baseStats;
  const healthHints = computeTreeHealthHints({
    points: treeState.points,
    allocatedNodes: allocatedIds,
    graph,
    emptySocketIds: socketOcc.allocatedEmptyIds,
    stats: baseStats,
    protectedNodeIds: collectProtectedHealthHintIds(pruneRanked.all),
    ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
  });
  const dpsKey = pruneRanked.dpsKey;
  const baseDps = readEvalStat(baseStats, dpsKey) ?? readEvalStat(baseStats, "CombinedDPS") ?? 0;
  const baseEhp = readEvalStat(baseStats, "TotalEHP") ?? 0;
  const buildProfile = inferPoe2BuildProfile({
    baseStats,
    skillHints: inferSkillProfileHints(skillsRes),
  });
  const proxyTemplate = buildPoe2ProxyJewelTemplate(buildProfile);

  const { globalBuckets, wheelPool, addByKey, nearHydrated, midHydrated, farTier, wheelsRanked } =
    await evaluateTreePlanAddSection({
      worker,
      graph,
      allocatedIds,
      unlockContext,
      metric,
      maxPoints,
      limit,
      baseStats,
      baseDps,
      baseEhp,
      dpsKey,
      socketTargets,
      proxyModLines: proxyTemplate.modLines,
      warnings,
    });
  const bestWheelScorePerPt = wheelsRanked[0]?.scorePerPoint ?? 0;
  const pruneByNodeKey = new Map(pruneRanked.all.map((b) => [b.key, b]));
  const pruneOutputByKey = new Map(
    pruneEval.results.map((r) => [r.key, r.error ? undefined : r.outputStats]),
  );
  const sockets = assembleSocketTrafficLight(
    socketTargets,
    pruneByNodeKey,
    pruneOutputByKey,
    addByKey,
    baseStats,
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
        evaluatedBranches: pruneEval.evaluatedCount,
        totalEnumeratedBranches: prunableAll.length,
        safeTotalCount: pruneRanked.safeTotalCount,
        protectedTotalCount: pruneRanked.protectedTotalCount,
        safe: pruneRanked.safe,
        protected: pruneRanked.protected,
      },
      globalPassives: {
        scannedCount: globalBuckets.scannedCount,
        nearTotal: globalBuckets.nearTotal,
        midTotal: globalBuckets.midTotal,
        farTotal: globalBuckets.farTotal,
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
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(worker, { treeVersion: treeState.versionStamp.treeVersion }),
  );
}
