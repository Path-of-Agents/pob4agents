// SPDX-License-Identifier: GPL-3.0-only
import type { NodeUnlockContext } from "@pob4agents/game-data";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import type { EvalNodePathCandidate } from "@pob4agents/schema";
import {
  buildMinimalWheelPackages,
  computeConcreteMetricDelta,
  computeMetricScorePerPoint,
  detectEhpMonotonicityAnomaly,
  type EvaluatedWheelPackage,
  pruneDominatedWheelPackages,
  type TreeGraph,
  type WheelPackageCandidate,
} from "@pob4agents/solvers";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import {
  collectGlobalPassiveBuckets,
  normalizeTreeOptimizeMetric,
  type PreparedSocketTarget,
  readEvalStat,
  recordUnparsedProxyWarnings,
} from "./plan_helpers.js";
import { fetchMergedNodePowerSignals, type NodePowerSignal } from "./plan_signals.js";
import type { GlobalPassiveTierItem } from "./plan_types.js";

export function prefilterWheelPackages(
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

function resolveEffectiveMetricGain(
  baseStats: Readonly<Record<string, number>>,
  candStats: Readonly<Record<string, number>>,
  metric: string,
  dpsKey: string,
  dpsPct: number,
): { readonly totalMetricGain: number; readonly ehpFallbackUsed: boolean } {
  const low = metric.trim().toLowerCase();
  if (low === "totalehp" || low === "balanced") {
    const anomaly = detectEhpMonotonicityAnomaly(baseStats, candStats);
    if (anomaly.isAnomalous && anomaly.minMaxHitPct !== null) {
      const fallbackGain =
        low === "balanced" ? dpsPct + 0.6 * anomaly.minMaxHitPct : anomaly.minMaxHitPct;
      return { totalMetricGain: fallbackGain, ehpFallbackUsed: true };
    }
  }
  const metricInfo = computeConcreteMetricDelta(baseStats, candStats, metric, dpsKey);
  return { totalMetricGain: metricInfo.pct, ehpFallbackUsed: false };
}

export function evaluateWheelPackagesFromBatch(
  packages: readonly WheelPackageCandidate[],
  baseStats: Readonly<Record<string, number>>,
  resultsByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  metric: string,
  dpsKey: string,
  warnings?: string[],
): EvaluatedWheelPackage[] {
  const baseDps = readEvalStat(baseStats, dpsKey) ?? readEvalStat(baseStats, "CombinedDPS") ?? 0;
  const baseEhp = readEvalStat(baseStats, "TotalEHP") ?? 0;
  let fallbackCount = 0;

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
    const { totalMetricGain, ehpFallbackUsed } = resolveEffectiveMetricGain(
      baseStats,
      stats,
      metric,
      dpsKey,
      dpsPct,
    );
    if (ehpFallbackUsed) fallbackCount += 1;
    const scorePerPoint = computeMetricScorePerPoint(
      dpsPct,
      ehpPct,
      pkg.pointsNeeded,
      metric,
      totalMetricGain,
    );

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

  if (fallbackCount > 0 && warnings !== undefined) {
    warnings.push(
      `[ehp-non-monotonic] ${fallbackCount} 个星团候选触发 TotalEHP 非单调跳变（ISS #2656），已自动回退按 minMaxHitPct 排序。`,
    );
  }

  const converged = pruneDominatedWheelPackages(out, metric);
  converged.sort(
    (a, b) =>
      b.scorePerPoint - a.scorePerPoint ||
      a.pointsNeeded - b.pointsNeeded ||
      a.wheelId.localeCompare(b.wheelId),
  );
  return converged;
}

function hydrateGlobalTierWithEval(
  items: readonly GlobalPassiveTierItem[],
  prefix: string,
  baseStats: Readonly<Record<string, number>>,
  baseDps: number,
  baseEhp: number,
  dpsKey: string,
  metric: string,
  resultsByKey: ReadonlyMap<string, Readonly<Record<string, number>> | undefined>,
  warnings?: string[],
): GlobalPassiveTierItem[] {
  let fallbackCount = 0;
  const out = items.map((item) => {
    const stats = resultsByKey.get(`${prefix}:${item.nodeId}`);
    if (stats === undefined) return item;
    const candDps = readEvalStat(stats, dpsKey) ?? readEvalStat(stats, "CombinedDPS") ?? baseDps;
    const candEhp = readEvalStat(stats, "TotalEHP") ?? baseEhp;
    const dpsPct = baseDps > 0 ? ((candDps - baseDps) / baseDps) * 100 : 0;
    const ehpPct = baseEhp > 0 ? ((candEhp - baseEhp) / baseEhp) * 100 : 0;
    const { totalMetricGain, ehpFallbackUsed } = resolveEffectiveMetricGain(
      baseStats,
      stats,
      metric,
      dpsKey,
      dpsPct,
    );
    if (ehpFallbackUsed) fallbackCount += 1;
    const denom = Math.max(1, item.pathDist);
    return {
      ...item,
      dpsPct: roundTo(dpsPct, 3),
      dpsPctPerPt: roundTo(dpsPct / denom, 3),
      ehpPct: roundTo(ehpPct, 3),
      ehpPctPerPt: roundTo(ehpPct / denom, 3),
      scorePerPoint: computeMetricScorePerPoint(dpsPct, ehpPct, denom, metric, totalMetricGain),
    };
  });
  if (fallbackCount > 0 && warnings !== undefined) {
    warnings.push(
      `[ehp-non-monotonic] ${prefix} 中有 ${fallbackCount} 个天赋节点触发 TotalEHP 非单调跳变（ISS #2656），已回退按 minMaxHitPct 评分排序。`,
    );
  }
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

function buildPlanAddCandidates(
  near: readonly GlobalPassiveTierItem[],
  mid: readonly GlobalPassiveTierItem[],
  wheelPool: readonly WheelPackageCandidate[],
  socketTargets: readonly PreparedSocketTarget[],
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
    if (!st.allocated && st.pathIds.length > 0) {
      out.push({
        key: `${st.key}:path`,
        mode: "add",
        nodeIds: st.pathIds,
      });
    }
  }
  return out;
}

async function runPlanAddBatch(
  worker: AnalyzerWorker,
  addCandidates: readonly EvalNodePathCandidate[],
  warnings: string[],
): Promise<Map<string, Readonly<Record<string, number>> | undefined>> {
  if (addCandidates.length === 0) {
    return new Map();
  }
  const addEval = await callEvalNodePaths(worker, { candidates: addCandidates }, 60_000);
  recordUnparsedProxyWarnings(addEval.results, warnings);
  return new Map(addEval.results.map((r) => [r.key, r.error ? undefined : r.outputStats]));
}

export async function evaluateTreePlanAddSection(params: {
  readonly worker: AnalyzerWorker;
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly unlockContext: NodeUnlockContext;
  readonly metric: string;
  readonly maxPoints: number;
  readonly limit: number;
  readonly baseStats: Readonly<Record<string, number>>;
  readonly baseDps: number;
  readonly baseEhp: number;
  readonly dpsKey: string;
  readonly socketTargets: readonly PreparedSocketTarget[];
  readonly proxyModLines: readonly string[];
  readonly warnings: string[];
}) {
  const normMetric = normalizeTreeOptimizeMetric(params.metric);
  const powerMap = await fetchMergedNodePowerSignals(params.worker, normMetric, params.warnings);
  const globalBuckets = collectGlobalPassiveBuckets(
    params.graph,
    params.allocatedIds,
    powerMap,
    Math.max(params.limit, 8),
    params.unlockContext,
  );
  const allWheels = buildMinimalWheelPackages({
    graph: params.graph,
    allocatedIds: params.allocatedIds,
    maxPoints: params.maxPoints,
    unlockContext: params.unlockContext,
  });
  const wheelPool = prefilterWheelPackages(allWheels, powerMap, Math.max(24, params.limit * 3));
  const addCandidates = buildPlanAddCandidates(
    globalBuckets.near,
    globalBuckets.mid,
    wheelPool,
    params.socketTargets,
    params.proxyModLines,
  );
  const addByKey = await runPlanAddBatch(params.worker, addCandidates, params.warnings);
  const nearHydrated = hydrateGlobalTierWithEval(
    globalBuckets.near,
    "global_near",
    params.baseStats,
    params.baseDps,
    params.baseEhp,
    params.dpsKey,
    params.metric,
    addByKey,
    params.warnings,
  ).slice(0, params.limit);
  const midHydrated = hydrateGlobalTierWithEval(
    globalBuckets.mid,
    "global_mid",
    params.baseStats,
    params.baseDps,
    params.baseEhp,
    params.dpsKey,
    params.metric,
    addByKey,
    params.warnings,
  ).slice(0, params.limit);
  const wheelsRanked = evaluateWheelPackagesFromBatch(
    wheelPool,
    params.baseStats,
    addByKey,
    params.metric,
    params.dpsKey,
    params.warnings,
  ).slice(0, params.limit);
  return {
    globalBuckets,
    wheelPool,
    addByKey,
    nearHydrated,
    midHydrated,
    farTier: globalBuckets.far.slice(0, params.limit),
    wheelsRanked,
  };
}
