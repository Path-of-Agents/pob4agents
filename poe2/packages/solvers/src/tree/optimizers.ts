// SPDX-License-Identifier: GPL-3.0-only
import { collectLockedNodeIds, type NodeUnlockContext } from "@pob4agents/game-data";
import { goldRespecCostForLevel } from "../rune/catalog.js";
import { compareAscii, roundDecimals } from "../shared/guards.js";
import { bfsDistancesFromSources, reconstructPath, steinerShortestPath } from "./steiner.js";
import {
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  type GoldRespecBreakdown,
  MAX_PRUNE_CLUSTER_SIZE,
  type PruneCandidate,
  type TreeGraph,
  type TreeNode,
  type WheelRankItem,
} from "./types.js";

export { steinerShortestPath };

export const NORMAL_RESPEC_MULTIPLIER = 1;
export const ASCENDANCY_RESPEC_MULTIPLIER = 5;

export function buildTreeGraph(
  nodes: readonly TreeNode[],
  goldRespecPrices: readonly number[] = [],
  entwinedRealitiesRadius?: number | undefined,
): TreeGraph {
  const nodeMap = new Map<number, TreeNode>();
  const classStartIds = new Set<number>();
  const ascendancyStartIds = new Set<number>();

  for (const nd of nodes) {
    nodeMap.set(nd.id, nd);
    if (nd.isClassStart || nd.kind === "start") {
      classStartIds.add(nd.id);
    }
    if (nd.isAscendancyStart || nd.kind === "ascendancyStart") {
      ascendancyStartIds.add(nd.id);
    }
  }

  return {
    nodes: nodeMap,
    classStartIds,
    ascendancyStartIds,
    goldRespecPrices,
    ...(entwinedRealitiesRadius !== undefined ? { entwinedRealitiesRadius } : {}),
  };
}

export function computeGoldRespecCost(
  nodeIds: readonly number[],
  graph: TreeGraph,
  characterLevel: number,
): GoldRespecBreakdown {
  let normalCount = 0;
  let ascendancyCount = 0;
  let skippedStartCount = 0;
  const seen = new Set<number>();

  for (const id of nodeIds) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const nd = graph.nodes.get(id);
    if (nd === undefined) {
      continue;
    }
    if (
      nd.isClassStart ||
      nd.isAscendancyStart ||
      graph.classStartIds.has(id) ||
      graph.ascendancyStartIds.has(id)
    ) {
      skippedStartCount += 1;
      continue;
    }
    if (nd.isAscendancy) {
      ascendancyCount += 1;
    } else {
      normalCount += 1;
    }
  }

  const unitGold = goldRespecCostForLevel(graph.goldRespecPrices, characterLevel, 1, 1);
  const totalGold =
    unitGold *
    (normalCount * NORMAL_RESPEC_MULTIPLIER + ascendancyCount * ASCENDANCY_RESPEC_MULTIPLIER);

  return {
    normalCount,
    ascendancyCount,
    skippedStartCount,
    unitGold,
    totalGold,
  };
}

export function isSubgraphConnectedToRoots(
  graph: TreeGraph,
  allocated: ReadonlySet<number>,
): boolean {
  const roots: number[] = [];
  for (const id of allocated) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && (nd.isClassStart || nd.isAscendancyStart)) {
      roots.push(id);
    }
  }
  if (roots.length === 0) {
    return allocated.size === 0;
  }

  const visited = new Set<number>(roots);
  const queue = [...roots];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      continue;
    }
    const nd = graph.nodes.get(cur);
    if (nd === undefined) {
      continue;
    }
    for (const nb of nd.neighbors) {
      if (allocated.has(nb) && !visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }

  return visited.size === allocated.size;
}

export interface RankWheelsOptions {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly metricName: string;
  readonly nodeMetricGain: ReadonlyMap<number, number>;
  readonly maxPointsNeeded?: number | undefined;
  readonly limit?: number | undefined;
  readonly unlockContext?: NodeUnlockContext | undefined;
}

export function rankWheels(opts: RankWheelsOptions): readonly WheelRankItem[] {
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
    if (!dist.has(nd.id)) {
      continue;
    }
    const list = byGroup.get(nd.groupId) ?? [];
    list.push(nd);
    byGroup.set(nd.groupId, list);
  }

  const items: WheelRankItem[] = [];
  const maxPts = opts.maxPointsNeeded ?? 12;

  for (const [groupId, notables] of byGroup) {
    notables.sort((a, b) => a.id - b.id);
    const pathSet = new Set<number>();
    for (const nb of notables) {
      for (const pid of reconstructPath(nb.id, parent, allocSet)) {
        pathSet.add(pid);
      }
    }
    const pathNodeIds = [...pathSet].sort((a, b) => a - b);
    const pointsNeeded = pathNodeIds.length;
    if (pointsNeeded <= 0 || pointsNeeded > maxPts) {
      continue;
    }

    let totalGain = 0.0;
    for (const pid of pathNodeIds) {
      totalGain += opts.nodeMetricGain.get(pid) ?? 0.0;
    }

    const hasNotableZh = notables.some((n) => n.nameZh !== undefined && n.nameZh.trim().length > 0);
    items.push({
      wheelId: `group_${groupId}`,
      groupId,
      notableIds: notables.map((n) => n.id),
      notableNames: notables.map((n) => n.name),
      ...(hasNotableZh ? { notableNamesZh: notables.map((n) => n.nameZh?.trim() || n.name) } : {}),
      pathNodeIds,
      pointsNeeded,
      metricName: opts.metricName,
      totalMetricGain: roundDecimals(totalGain, 4),
      gainPerPoint: roundDecimals(totalGain / pointsNeeded, 4),
    });
  }

  items.sort(
    (a, b) =>
      b.gainPerPoint - a.gainPerPoint ||
      a.pointsNeeded - b.pointsNeeded ||
      compareAscii(a.wheelId, b.wheelId),
  );
  return items.slice(0, Math.max(1, opts.limit ?? 20));
}

export interface PruneNodesOptions {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly characterLevel: number;
  readonly metricName: string;
  readonly nodeMetricLoss: ReadonlyMap<number, number>;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly independentRootIds?: ReadonlySet<number> | undefined;
  readonly maxClusterSize?: number | undefined;
  readonly limit?: number | undefined;
}

function collectIndependentAllocatedRoots(
  allocSet: ReadonlySet<number>,
  explicitRoots?: ReadonlySet<number> | undefined,
): Set<number> {
  const independent = new Set<number>();
  if (explicitRoots === undefined) {
    return independent;
  }
  for (const rid of explicitRoots) {
    if (allocSet.has(rid)) {
      independent.add(rid);
    }
  }
  return independent;
}

export function pruneNodes(opts: PruneNodesOptions): readonly PruneCandidate[] {
  const allocSet = new Set<number>(opts.allocatedIds);
  const protectedSet = opts.protectedNodeIds ?? new Set<number>();
  const independentRoots = collectIndependentAllocatedRoots(allocSet, opts.independentRootIds);
  const maxCluster = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(opts.maxClusterSize ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );
  const candidates: PruneCandidate[] = [];

  for (const id of [...allocSet].sort((a, b) => a - b)) {
    const nd = opts.graph.nodes.get(id);
    if (nd === undefined || nd.isClassStart || nd.isAscendancyStart || protectedSet.has(id)) {
      continue;
    }

    const remaining = new Set<number>(allocSet);
    remaining.delete(id);

    // Find all nodes still reachable from class/ascendancy starts or independent jump-allocated roots after removing `id`.
    const roots: number[] = [];
    for (const rid of remaining) {
      const rnd = opts.graph.nodes.get(rid);
      if (
        rnd !== undefined &&
        (rnd.isClassStart || rnd.isAscendancyStart || independentRoots.has(rid))
      ) {
        roots.push(rid);
      }
    }
    const reachable = new Set<number>(roots);
    const queue = [...roots];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head];
      head += 1;
      if (cur === undefined) {
        continue;
      }
      const cnd = opts.graph.nodes.get(cur);
      if (cnd === undefined) {
        continue;
      }
      for (const nb of cnd.neighbors) {
        if (remaining.has(nb) && !reachable.has(nb)) {
          reachable.add(nb);
          queue.push(nb);
        }
      }
    }

    const removedCluster: number[] = [];
    let hitsProtected = false;
    for (const aid of allocSet) {
      if (!reachable.has(aid)) {
        if (protectedSet.has(aid)) {
          hitsProtected = true;
          break;
        }
        removedCluster.push(aid);
      }
    }
    if (hitsProtected || removedCluster.length === 0 || removedCluster.length > maxCluster) {
      continue;
    }
    removedCluster.sort((a, b) => a - b);

    let totalLoss = 0.0;
    for (const rid of removedCluster) {
      totalLoss += opts.nodeMetricLoss.get(rid) ?? 0.0;
    }
    const respec = computeGoldRespecCost(removedCluster, opts.graph, opts.characterLevel);
    const nameZh = nd.nameZh?.trim();
    candidates.push({
      nodeId: id,
      name: nd.name,
      ...(nameZh !== undefined && nameZh.length > 0 ? { nameZh } : {}),
      kind: nd.kind,
      isAscendancy: nd.isAscendancy,
      removedClusterIds: removedCluster,
      pointsFreed: removedCluster.length,
      metricName: opts.metricName,
      metricLoss: roundDecimals(totalLoss, 4),
      lossPerPoint: roundDecimals(totalLoss / removedCluster.length, 4),
      goldRespecCost: respec.totalGold,
    });
  }

  candidates.sort(
    (a, b) =>
      a.lossPerPoint - b.lossPerPoint || a.goldRespecCost - b.goldRespecCost || a.nodeId - b.nodeId,
  );
  return candidates.slice(0, Math.max(1, opts.limit ?? 20));
}
