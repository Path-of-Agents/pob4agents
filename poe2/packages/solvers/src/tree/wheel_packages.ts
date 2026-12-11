// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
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
  readonly scorePerPoint: number;
  readonly bestWheelScorePerPt: number;
  readonly trafficLight: SocketTrafficLight;
  readonly proxyBenchmark: true;
  readonly proxySummary: string;
  readonly highTravelCostWarning?: string | undefined;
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
  const { dist, parent } = bfsDistancesFromSources(opts.graph, allocSet);

  const byGroup = new Map<number, TreeNode[]>();
  for (const nd of opts.graph.nodes.values()) {
    if (allocSet.has(nd.id) || nd.kind !== "notable" || nd.isAscendancy) {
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

  if (input.allocated && !input.occupied) {
    return {
      socketNodeId: input.socketNodeId,
      status: "allocated_empty",
      travelCost: 0,
      pathIds: [],
      dpsPct: roundDecimals(input.dpsPct, 3),
      ehpPct: roundDecimals(input.ehpPct, 3),
      scorePerPoint,
      bestWheelScorePerPt: roundDecimals(bestWheelScorePerPt, 4),
      trafficLight: "green",
      proxyBenchmark: true,
      proxySummary: input.proxySummary,
      ...(bonusTag !== undefined ? { bonusTag } : {}),
      verdict:
        "Already allocated & empty (0 travel cost): socket a jewel immediately or unallocate.",
    };
  }

  const isBareLongDetour = input.travelCost > 4 && input.notableAlongPathCount === 0;
  const losesToWheels = bestWheelScorePerPt > 0 && scorePerPoint < bestWheelScorePerPt;
  const highTravelCostWarning =
    isBareLongDetour && losesToWheels
      ? `[High Travel Cost Warning] ${input.travelCost} pts bare travel (${scorePerPoint.toFixed(2)}%/pt) loses to nearby wheel ROI (${bestWheelScorePerPt.toFixed(2)}%/pt).`
      : undefined;

  let trafficLight: SocketTrafficLight;
  let verdict: string;
  if (input.allocated && input.occupied) {
    trafficLight = highTravelCostWarning !== undefined ? "red" : "yellow";
    verdict =
      highTravelCostWarning !== undefined
        ? "Allocated long-detour socket loses ROI to nearby wheels; consider pruning detour."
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
    highTravelCostWarning !== undefined ||
    (bestWheelScorePerPt > 0 && scorePerPoint < bestWheelScorePerPt * 0.65)
  ) {
    trafficLight = "red";
    verdict =
      highTravelCostWarning !== undefined
        ? "Do not detour >4 pts for a bare jewel socket when nearby wheels beat its per-point ROI."
        : "Low per-point ROI vs nearby wheels; prefer wheel passives first.";
  } else {
    trafficLight = "yellow";
    verdict = "Situational socket pickup; worthwhile with a strong 3-4 mod Rare or Unique jewel.";
  }

  return {
    socketNodeId: input.socketNodeId,
    status: input.allocated ? "allocated_long_detour" : "nearby_unallocated",
    travelCost: input.travelCost,
    pathIds: input.pathIds,
    dpsPct: roundDecimals(input.dpsPct, 3),
    ehpPct: roundDecimals(input.ehpPct, 3),
    scorePerPoint,
    bestWheelScorePerPt: roundDecimals(bestWheelScorePerPt, 4),
    trafficLight,
    proxyBenchmark: true,
    proxySummary: input.proxySummary,
    ...(highTravelCostWarning !== undefined ? { highTravelCostWarning } : {}),
    ...(bonusTag !== undefined ? { bonusTag } : {}),
    verdict,
  };
}
