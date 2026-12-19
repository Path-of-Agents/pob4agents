// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import { collectLockedNodeIds, type NodeUnlockContext } from "@pob4agents/game-data";
import { compareAscii, roundDecimals } from "../shared/guards.js";
import { bfsDistancesFromSources, reconstructPath } from "./steiner.js";
import type { TreeGraph, TreeNode } from "./types.js";

export type DistanceTier = "near" | "mid" | "far";

export interface PostNotableSocketBonus {
  readonly socketNodeId: number;
  readonly extraPoints: number;
  readonly isRegionBridge: boolean;
  readonly tag: string;
}

export interface WheelPackageCandidate {
  readonly key: string;
  readonly wheelId: string;
  readonly groupId: number;
  readonly notableIds: readonly number[];
  readonly notableNames: readonly string[];
  readonly notableNamesZh?: readonly string[] | undefined;
  readonly pathNodeIds: readonly number[];
  readonly pointsNeeded: number;
  readonly postNotableSocketBonus?: PostNotableSocketBonus | undefined;
}

export interface EvaluatedWheelPackage extends WheelPackageCandidate {
  readonly metricName: string;
  readonly dpsKey: string;
  readonly dpsDelta: number;
  readonly dpsPct: number;
  readonly ehpDelta: number;
  readonly ehpPct: number;
  readonly totalMetricGain: number;
  readonly gainPerPoint: number;
  readonly scorePerPoint: number;
}

export type SocketTrafficLight = "green" | "yellow" | "red";

export interface JewelSocketBenchmarkInput {
  readonly socketNodeId: number;
  readonly allocated: boolean;
  readonly occupied: boolean;
  readonly travelCost: number;
  readonly pathIds: readonly number[];
  readonly notableAlongPathCount: number;
  readonly dpsPct: number;
  readonly ehpPct: number;
  readonly pathDpsPct?: number | undefined;
  readonly proxyDpsPct?: number | undefined;
  readonly pathEhpPct?: number | undefined;
  readonly proxyEhpPct?: number | undefined;
  readonly metricPct?: number | undefined;
  readonly isPostNotable1Pt: boolean;
  readonly isRegionBridge: boolean;
  readonly proxySummary: string;
}

export interface JewelSocketRoiResult {
  readonly socketNodeId: number;
  readonly status: "allocated_empty" | "nearby_unallocated" | "allocated_long_detour";
  readonly travelCost: number;
  readonly pathIds: readonly number[];
  readonly dpsPct: number;
  readonly ehpPct: number;
  readonly pathDpsPct?: number | undefined;
  readonly proxyDpsPct?: number | undefined;
  readonly pathEhpPct?: number | undefined;
  readonly proxyEhpPct?: number | undefined;
  readonly scorePerPoint: number;
  readonly bestWheelScorePerPt: number;
  readonly trafficLight: SocketTrafficLight;
  readonly proxyBenchmark: true;
  readonly proxySummary: string;
  readonly highTravelCostWarning: boolean;
  readonly bonusTag?: string | undefined;
  readonly verdict: string;
}

export function classifyDistanceTier(pathDist: number): DistanceTier {
  if (pathDist <= 4) {
    return "near";
  }
  if (pathDist <= 9) {
    return "mid";
  }
  return "far";
}

const CONCRETE_METRIC_KEYS: ReadonlyMap<string, string> = new Map([
  ["combineddps", "CombinedDPS"],
  ["fulldps", "FullDPS"],
  ["totaldps", "TotalDPS"],
  ["totalehp", "TotalEHP"],
  ["life", "Life"],
  ["energyshield", "EnergyShield"],
  ["armour", "Armour"],
  ["evasion", "Evasion"],
  ["spirit", "Spirit"],
]);

function readFiniteStat(
  stats: Readonly<Record<string, number>> | undefined,
  key: string,
): number | undefined {
  if (stats === undefined) {
    return undefined;
  }
  const v = ownValue(stats, key);
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Compute real raw & percentage delta for any concrete stat in `TREE_OPTIMIZE_METRICS`
 * (`Life`, `EnergyShield`, `Armour`, `Evasion`, `Spirit`, `TotalDPS`, `FullDPS`,
 * `CombinedDPS`, `TotalEHP`) directly from `baseStats`/`afterStats` via `ownValue`,
 * keeping `balanced` as the DPS+EHP blend.
 */
export function computeConcreteMetricDelta(
  baseStats: Readonly<Record<string, number>>,
  afterStats: Readonly<Record<string, number>> | undefined,
  metric: string,
  dpsKey = "CombinedDPS",
): { readonly delta: number; readonly pct: number } {
  const low = metric.trim().toLowerCase();
  const baseDps =
    readFiniteStat(baseStats, dpsKey) ?? readFiniteStat(baseStats, "CombinedDPS") ?? 0;
  const afterDps =
    readFiniteStat(afterStats, dpsKey) ?? readFiniteStat(afterStats, "CombinedDPS") ?? baseDps;
  const dpsDelta = afterDps - baseDps;
  const dpsPct = baseDps > 0 ? (dpsDelta / baseDps) * 100 : 0;

  if (low === "balanced") {
    const baseEhp = readFiniteStat(baseStats, "TotalEHP") ?? 0;
    const afterEhp = readFiniteStat(afterStats, "TotalEHP") ?? baseEhp;
    const ehpPct = baseEhp > 0 ? ((afterEhp - baseEhp) / baseEhp) * 100 : 0;
    return { delta: dpsDelta, pct: dpsPct + 0.6 * ehpPct };
  }

  if (low === "" || low === "combineddps") {
    return { delta: dpsDelta, pct: dpsPct };
  }

  const statKey = CONCRETE_METRIC_KEYS.get(low);
  if (statKey === undefined) {
    return { delta: dpsDelta, pct: dpsPct };
  }

  const baseVal = readFiniteStat(baseStats, statKey) ?? 0;
  const afterVal = readFiniteStat(afterStats, statKey) ?? baseVal;
  const delta = afterVal - baseVal;
  const pct = baseVal > 0 ? (delta / baseVal) * 100 : delta;
  return { delta, pct };
}

export function computeMetricScorePerPoint(
  dpsPct: number,
  ehpPct: number,
  points: number,
  metric: string,
  concreteMetricPct?: number,
): number {
  const denom = Math.max(1, points);
  if (concreteMetricPct !== undefined && Number.isFinite(concreteMetricPct)) {
    return roundDecimals(concreteMetricPct / denom, 4);
  }
  const low = metric.trim().toLowerCase();
  if (low === "totalehp") {
    return roundDecimals(ehpPct / denom, 4);
  }
  if (low === "balanced") {
    return roundDecimals((dpsPct + 0.6 * ehpPct) / denom, 4);
  }
  return roundDecimals(dpsPct / denom, 4);
}

/**
 * Determine whether a jewel socket bridges distinct regions/groups (PoE2 1.0 placed 63 sockets
 * behind notables where many also act as inter-region bridges).
 */
export function isSocketRegionBridge(graph: TreeGraph, socketNode: TreeNode): boolean {
  if (socketNode.neighbors.length < 2) {
    return false;
  }
  const neighborGroups = new Set<number>();
  for (const nbId of socketNode.neighbors) {
    const nb = graph.nodes.get(nbId);
    if (nb !== undefined && nb.groupId >= 0) {
      neighborGroups.add(nb.groupId);
    }
  }
  return neighborGroups.size >= 2;
}

function findPostNotableSocketBonus(
  graph: TreeGraph,
  notable: TreeNode,
  allocSet: ReadonlySet<number>,
  pathSet: ReadonlySet<number>,
): PostNotableSocketBonus | undefined {
  for (const nbId of [...notable.neighbors].sort((a, b) => a - b)) {
    if (allocSet.has(nbId)) {
      continue;
    }
    const nb = graph.nodes.get(nbId);
    if (nb === undefined || (!nb.isJewelSocket && nb.kind !== "jewel")) {
      continue;
    }
    const bridge = isSocketRegionBridge(graph, nb);
    const extraPoints = pathSet.has(nbId) ? 0 : 1;
    return {
      socketNodeId: nbId,
      extraPoints,
      isRegionBridge: bridge,
      tag: bridge ? "[1.0 +1pt Bridge Socket]" : "[1.0 +1pt Socket]",
    };
  }
  return undefined;
}

export interface BuildMinimalWheelPackagesOptions {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly maxPoints?: number | undefined;
  readonly includePairPackages?: boolean | undefined;
  readonly unlockContext?: NodeUnlockContext | undefined;
}

/**
 * Decompose reachable passive wheels into minimal effective notable sub-packages rather than
 * blindly unioning all arms of a multi-arm group. Also tags PoE2 1.0 post-notable jewel sockets
 * sitting 1pt behind a notable or bridging regions.
 */
export function buildMinimalWheelPackages(
  opts: BuildMinimalWheelPackagesOptions,
): readonly WheelPackageCandidate[] {
  const maxPts = Math.max(1, Math.trunc(opts.maxPoints ?? 12));
  const allocSet = new Set<number>(opts.allocatedIds);
  const lockedSet =
    opts.unlockContext !== undefined
      ? collectLockedNodeIds(opts.graph.nodes.values(), opts.unlockContext)
      : new Set<number>();
  const { dist, parent } = bfsDistancesFromSources(opts.graph, allocSet, lockedSet);

  const byGroup = new Map<number, TreeNode[]>();
  for (const nd of opts.graph.nodes.values()) {
    if (allocSet.has(nd.id) || lockedSet.has(nd.id) || nd.kind !== "notable" || nd.isAscendancy) {
      continue;
    }
    const d = dist.get(nd.id);
    if (d === undefined || d <= 0 || d > maxPts) {
      continue;
    }
    const list = byGroup.get(nd.groupId) ?? [];
    list.push(nd);
    byGroup.set(nd.groupId, list);
  }

  const packages: WheelPackageCandidate[] = [];
  const seenPathKeys = new Set<string>();

  for (const [groupId, notables] of byGroup) {
    notables.sort((a, b) => (dist.get(a.id) ?? 999) - (dist.get(b.id) ?? 999) || a.id - b.id);
    const singlePaths = new Map<number, readonly number[]>();

    for (const nb of notables) {
      const pathIds = reconstructPath(nb.id, parent, allocSet);
      if (pathIds.length === 0 || pathIds.length > maxPts) {
        continue;
      }
      singlePaths.set(nb.id, pathIds);
      const sortedPath = [...pathIds].sort((a, b) => a - b);
      const pathKey = sortedPath.join(",");
      if (seenPathKeys.has(pathKey)) {
        continue;
      }
      seenPathKeys.add(pathKey);
      const bonus = findPostNotableSocketBonus(opts.graph, nb, allocSet, new Set(pathIds));
      const zh = nb.nameZh?.trim();
      packages.push({
        key: `wheel:${groupId}:n:${nb.id}`,
        wheelId: `group_${groupId}_${nb.id}`,
        groupId,
        notableIds: [nb.id],
        notableNames: [nb.name],
        ...(zh !== undefined && zh.length > 0 ? { notableNamesZh: [zh] } : {}),
        pathNodeIds: sortedPath,
        pointsNeeded: sortedPath.length,
        ...(bonus !== undefined ? { postNotableSocketBonus: bonus } : {}),
      });
    }

    if (opts.includePairPackages !== false && notables.length >= 2) {
      const capped = notables.slice(0, 4);
      for (let i = 0; i < capped.length; i += 1) {
        for (let j = i + 1; j < capped.length; j += 1) {
          const a = capped[i];
          const b = capped[j];
          if (a === undefined || b === undefined) continue;
          const pA = singlePaths.get(a.id);
          const pB = singlePaths.get(b.id);
          if (pA === undefined || pB === undefined) continue;
          const union = new Set<number>([...pA, ...pB]);
          // Only keep a 2-notable combined package if they genuinely share entry travel nodes.
          if (union.size >= pA.length + pB.length || union.size > maxPts) {
            continue;
          }
          const sortedPath = [...union].sort((x, y) => x - y);
          const pathKey = sortedPath.join(",");
          if (seenPathKeys.has(pathKey)) {
            continue;
          }
          seenPathKeys.add(pathKey);
          const bonus =
            findPostNotableSocketBonus(opts.graph, a, allocSet, union) ??
            findPostNotableSocketBonus(opts.graph, b, allocSet, union);
          const pairNodes = [a, b];
          const hasZh = pairNodes.some((n) => n.nameZh !== undefined && n.nameZh.trim().length > 0);
          packages.push({
            key: `wheel:${groupId}:p:${a.id}_${b.id}`,
            wheelId: `group_${groupId}_${a.id}_${b.id}`,
            groupId,
            notableIds: [a.id, b.id],
            notableNames: [a.name, b.name],
            ...(hasZh ? { notableNamesZh: pairNodes.map((n) => n.nameZh?.trim() || n.name) } : {}),
            pathNodeIds: sortedPath,
            pointsNeeded: sortedPath.length,
            ...(bonus !== undefined ? { postNotableSocketBonus: bonus } : {}),
          });
        }
      }
    }
  }

  packages.sort((a, b) => a.pointsNeeded - b.pointsNeeded || compareAscii(a.wheelId, b.wheelId));
  return packages;
}

const DOMINATED_GAIN_EPS = 0.05;

/**
 * Drop redundant superset wheel packages whose strict subset (fewer points) achieves
 * equivalent or better gain on the target metric (and EHP under `balanced`/`TotalEHP`)
 * without unlocking an independent `[1.0 +1pt Socket]` bonus.
 */
export function pruneDominatedWheelPackages(
  packages: readonly EvaluatedWheelPackage[],
  metric: string,
): EvaluatedWheelPackage[] {
  if (packages.length <= 1) {
    return [...packages];
  }
  const metricLow = metric.trim().toLowerCase();
  const checkEhp = metricLow === "balanced" || metricLow === "totalehp";
  const pathSets = packages.map((pkg) => new Set<number>(pkg.pathNodeIds));

  const kept: EvaluatedWheelPackage[] = [];
  for (let i = 0; i < packages.length; i += 1) {
    const sup = packages[i];
    const supSet = pathSets[i];
    if (sup === undefined || supSet === undefined) continue;
    let dominated = false;
    for (let j = 0; j < packages.length; j += 1) {
      if (i === j) continue;
      const sub = packages[j];
      if (sub === undefined || sub.pointsNeeded >= sup.pointsNeeded) continue;
      if (!sub.pathNodeIds.every((id) => supSet.has(id))) continue;
      const addsIndependentSocket =
        sup.postNotableSocketBonus !== undefined &&
        sup.postNotableSocketBonus.socketNodeId !== sub.postNotableSocketBonus?.socketNodeId;
      if (addsIndependentSocket) continue;
      const noMetricGain = sup.totalMetricGain <= sub.totalMetricGain + DOMINATED_GAIN_EPS;
      const noEhpGain = !checkEhp || sup.ehpPct <= sub.ehpPct + DOMINATED_GAIN_EPS;
      if (noMetricGain && noEhpGain) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      kept.push(sup);
    }
  }
  return kept;
}

export function evaluateJewelSocketTrafficLight(
  input: JewelSocketBenchmarkInput,
  bestWheelScorePerPt: number,
  metric: string,
): JewelSocketRoiResult {
  const effectivePts = Math.max(1, input.travelCost);
  const scorePerPoint =
    input.allocated && !input.occupied
      ? computeMetricScorePerPoint(input.dpsPct, input.ehpPct, 1, metric, input.metricPct)
      : computeMetricScorePerPoint(
          input.dpsPct,
          input.ehpPct,
          effectivePts,
          metric,
          input.metricPct,
        );

  const bonusTag = input.isPostNotable1Pt
    ? input.isRegionBridge
      ? "[1.0 +1pt Bridge Socket]"
      : "[1.0 +1pt Socket]"
    : undefined;

  const roundedDps = roundDecimals(input.dpsPct, 3);
  const roundedEhp = roundDecimals(input.ehpPct, 3);

  if (input.allocated && !input.occupied) {
    return {
      socketNodeId: input.socketNodeId,
      status: "allocated_empty",
      travelCost: 0,
      pathIds: [],
      dpsPct: roundedDps,
      ehpPct: roundedEhp,
      pathDpsPct: 0,
      proxyDpsPct: roundedDps,
      pathEhpPct: 0,
      proxyEhpPct: roundedEhp,
      scorePerPoint,
      bestWheelScorePerPt: roundDecimals(bestWheelScorePerPt, 4),
      trafficLight: "green",
      proxyBenchmark: true,
      proxySummary: input.proxySummary,
      highTravelCostWarning: false,
      ...(bonusTag !== undefined ? { bonusTag } : {}),
      verdict:
        "Already allocated & empty (0 travel cost): socket a jewel immediately or unallocate.",
    };
  }

  const losesToWheels = bestWheelScorePerPt > 0 && scorePerPoint < bestWheelScorePerPt;

  let trafficLight: SocketTrafficLight;
  let verdict: string;
  if (input.allocated && input.occupied) {
    trafficLight = input.travelCost > 4 && losesToWheels ? "red" : "yellow";
    verdict =
      trafficLight === "red"
        ? `[High Travel Cost Warning] Allocated long-detour socket (${input.travelCost} pts, ${scorePerPoint.toFixed(2)}%/pt) loses ROI to nearby wheels (${bestWheelScorePerPt.toFixed(2)}%/pt); consider pruning detour.`
        : "Allocated long-detour socket; monitor jewel quality vs nearby wheel ROI.";
  } else if (
    input.travelCost <= 2 ||
    (bestWheelScorePerPt > 0 && scorePerPoint >= bestWheelScorePerPt * 0.95)
  ) {
    trafficLight = "green";
    verdict = input.isPostNotable1Pt
      ? "High-ROI 1.0 post-notable 1-point jewel socket pickup."
      : "Strong jewel socket ROI competitive with top nearby wheels.";
  } else if (
    (input.travelCost > 4 && losesToWheels) ||
    (bestWheelScorePerPt > 0 && scorePerPoint < bestWheelScorePerPt * 0.65)
  ) {
    trafficLight = "red";
    verdict =
      input.travelCost > 4
        ? `[High Travel Cost Warning] ${input.travelCost} pts travel (${scorePerPoint.toFixed(2)}%/pt) loses to nearby wheel ROI (${bestWheelScorePerPt.toFixed(2)}%/pt); prefer wheel passives first.`
        : "Low per-point ROI vs nearby wheels; prefer wheel passives first.";
  } else {
    trafficLight = "yellow";
    verdict = "Situational socket pickup; worthwhile with a strong 3-4 mod Rare or Unique jewel.";
  }

  const highTravelCostWarning = input.travelCost > 4 && trafficLight === "red";
  if (highTravelCostWarning && !verdict.startsWith("[High Travel Cost Warning]")) {
    verdict = `[High Travel Cost Warning] ${verdict}`;
  }

  return {
    socketNodeId: input.socketNodeId,
    status: input.allocated ? "allocated_long_detour" : "nearby_unallocated",
    travelCost: input.travelCost,
    pathIds: input.pathIds,
    dpsPct: roundedDps,
    ehpPct: roundedEhp,
    ...(input.pathDpsPct !== undefined ? { pathDpsPct: roundDecimals(input.pathDpsPct, 3) } : {}),
    ...(input.proxyDpsPct !== undefined
      ? { proxyDpsPct: roundDecimals(input.proxyDpsPct, 3) }
      : {}),
    ...(input.pathEhpPct !== undefined ? { pathEhpPct: roundDecimals(input.pathEhpPct, 3) } : {}),
    ...(input.proxyEhpPct !== undefined
      ? { proxyEhpPct: roundDecimals(input.proxyEhpPct, 3) }
      : {}),
    scorePerPoint,
    bestWheelScorePerPt: roundDecimals(bestWheelScorePerPt, 4),
    trafficLight,
    proxyBenchmark: true,
    proxySummary: input.proxySummary,
    highTravelCostWarning,
    ...(bonusTag !== undefined ? { bonusTag } : {}),
    verdict,
  };
}
