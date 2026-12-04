// SPDX-License-Identifier: GPL-3.0-only
import { goldRespecCostForLevel } from "../rune/catalog.js";
import { compareAscii, roundDecimals } from "../shared/guards.js";
import type {
  GoldRespecBreakdown,
  PruneCandidate,
  SteinerPathResult,
  TreeGraph,
  TreeNode,
  WheelRankItem,
} from "./types.js";

export const NORMAL_RESPEC_MULTIPLIER = 1;
export const ASCENDANCY_RESPEC_MULTIPLIER = 5;

export function buildTreeGraph(
  nodes: readonly TreeNode[],
  goldRespecPrices: readonly number[] = [],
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

function bfsDistancesFromSources(
  graph: TreeGraph,
  sources: ReadonlySet<number>,
  blocked: ReadonlySet<number> = new Set(),
): { readonly dist: Map<number, number>; readonly parent: Map<number, number> } {
  const dist = new Map<number, number>();
  const parent = new Map<number, number>();
  const queue: number[] = [];

  for (const src of [...sources].sort((a, b) => a - b)) {
    if (graph.nodes.has(src) && !blocked.has(src)) {
      dist.set(src, 0);
      queue.push(src);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      continue;
    }
    const curDist = dist.get(cur) ?? 0;
    const nd = graph.nodes.get(cur);
    if (nd === undefined) {
      continue;
    }
    const sortedNeighbors = [...nd.neighbors].sort((a, b) => a - b);
    for (const nb of sortedNeighbors) {
      if (blocked.has(nb) || !graph.nodes.has(nb) || dist.has(nb)) {
        continue;
      }
      dist.set(nb, curDist + 1);
      parent.set(nb, cur);
      queue.push(nb);
    }
  }

  return { dist, parent };
}

function reconstructPath(
  target: number,
  parent: ReadonlyMap<number, number>,
  sources: ReadonlySet<number>,
): number[] {
  const path: number[] = [];
  let cur: number | undefined = target;
  while (cur !== undefined && !sources.has(cur)) {
    path.push(cur);
    cur = parent.get(cur);
  }
  path.reverse();
  return path;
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
}

export function rankWheels(opts: RankWheelsOptions): readonly WheelRankItem[] {
  const allocSet = new Set<number>(opts.allocatedIds);
  const { dist, parent } = bfsDistancesFromSources(opts.graph, allocSet);

  const byGroup = new Map<number, TreeNode[]>();
  for (const nd of opts.graph.nodes.values()) {
    if (allocSet.has(nd.id) || nd.kind !== "notable" || nd.isAscendancy) {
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
  const maxCluster = opts.maxClusterSize ?? 6;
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

function solveSteinerExact(
  graph: TreeGraph,
  allocSet: ReadonlySet<number>,
  terminals: readonly number[],
): number[] {
  // Collapse `allocSet` into virtual terminal index 0; unallocated targets are 1..k.
  const k = terminals.length;
  const fullMask = (1 << k) - 1;
  const allNodes = [...graph.nodes.keys()].sort((a, b) => a - b);
  const nodeIndex = new Map<number, number>();
  for (let i = 0; i < allNodes.length; i += 1) {
    const id = allNodes[i];
    if (id !== undefined) {
      nodeIndex.set(id, i);
    }
  }
  const n = allNodes.length;
  const INF = 1_000_000;

  // Precompute APSP distances among graph nodes (unweighted BFS per node when n <= 1200, or BFS from targets).
  const dp: Int32Array[] = Array.from({ length: fullMask + 1 }, () => new Int32Array(n).fill(INF));
  const choiceType: Int8Array[] = Array.from({ length: fullMask + 1 }, () => new Int8Array(n));
  const choiceVal: Int32Array[] = Array.from({ length: fullMask + 1 }, () =>
    new Int32Array(n).fill(-1),
  );

  for (let t = 0; t < k; t += 1) {
    const tid = terminals[t];
    if (tid === undefined) {
      continue;
    }
    const ti = nodeIndex.get(tid);
    if (ti === undefined) {
      continue;
    }
    const mask = 1 << t;
    const row = dp[mask];
    if (row !== undefined) {
      row[ti] = allocSet.has(tid) ? 0 : 1;
    }
  }

  const adj: number[][] = allNodes.map((id) => {
    const nd = graph.nodes.get(id);
    if (nd === undefined) {
      return [];
    }
    const out: number[] = [];
    for (const nb of [...nd.neighbors].sort((a, b) => a - b)) {
      const idx = nodeIndex.get(nb);
      if (idx !== undefined) {
        out.push(idx);
      }
    }
    return out;
  });

  const nodeCost = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    const id = allNodes[i];
    nodeCost[i] = id !== undefined && allocSet.has(id) ? 0 : 1;
  }

  for (let mask = 1; mask <= fullMask; mask += 1) {
    const row = dp[mask];
    const cType = choiceType[mask];
    const cVal = choiceVal[mask];
    if (row === undefined || cType === undefined || cVal === undefined) {
      continue;
    }
    for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
      const other = mask ^ sub;
      if (sub > other) {
        continue;
      }
      const rSub = dp[sub];
      const rOther = dp[other];
      if (rSub === undefined || rOther === undefined) {
        continue;
      }
      for (let v = 0; v < n; v += 1) {
        const cand = (rSub[v] ?? INF) + (rOther[v] ?? INF) - (nodeCost[v] ?? 1);
        if (cand < (row[v] ?? INF)) {
          row[v] = cand;
          cType[v] = 1;
          cVal[v] = sub;
        }
      }
    }

    // 0-1 BFS / Dijkstra relaxation for fixed mask
    const inQueue = new Uint8Array(n);
    const q: number[] = [];
    for (let v = 0; v < n; v += 1) {
      if ((row[v] ?? INF) < INF) {
        q.push(v);
        inQueue[v] = 1;
      }
    }
    let head = 0;
    while (head < q.length) {
      const u = q[head];
      head += 1;
      if (u === undefined) {
        continue;
      }
      inQueue[u] = 0;
      const du = row[u] ?? INF;
      for (const nb of adj[u] ?? []) {
        const cand = du + (nodeCost[nb] ?? 1);
        if (cand < (row[nb] ?? INF)) {
          row[nb] = cand;
          cType[nb] = 2;
          cVal[nb] = u;
          if (inQueue[nb] === 0) {
            inQueue[nb] = 1;
            q.push(nb);
          }
        }
      }
    }
  }

  // Pick best root inside `allocSet` (or anywhere if `allocSet` is empty).
  const finalRow = dp[fullMask];
  if (finalRow === undefined) {
    return [];
  }
  let bestRoot = -1;
  let bestCost = INF;
  for (let v = 0; v < n; v += 1) {
    const id = allNodes[v];
    if (allocSet.size > 0 && (id === undefined || !allocSet.has(id))) {
      continue;
    }
    const cost = finalRow[v] ?? INF;
    if (cost < bestCost) {
      bestCost = cost;
      bestRoot = v;
    }
  }
  if (bestRoot < 0 || bestCost >= INF) {
    return [];
  }

  const chosen = new Set<number>();
  function trace(mask: number, v: number): void {
    const id = allNodes[v];
    if (id !== undefined && !allocSet.has(id)) {
      chosen.add(id);
    }
    const t = choiceType[mask]?.[v] ?? 0;
    const val = choiceVal[mask]?.[v] ?? -1;
    if (t === 1 && val > 0) {
      trace(val, v);
      trace(mask ^ val, v);
    } else if (t === 2 && val >= 0) {
      trace(mask, val);
    }
  }
  trace(fullMask, bestRoot);
  return [...chosen].sort((a, b) => a - b);
}

export function steinerShortestPath(
  graph: TreeGraph,
  allocatedIds: readonly number[],
  targetNodeIds: readonly number[],
): SteinerPathResult {
  const allocSet = new Set<number>(allocatedIds);
  const uniqueTargets = [...new Set(targetNodeIds)].sort((a, b) => a - b);
  const unallocatedTargets = uniqueTargets.filter((t) => !allocSet.has(t));

  const { dist } = bfsDistancesFromSources(graph, allocSet);
  const connectedTargets: number[] = [];
  const unreachableTargets: number[] = [];
  for (const t of uniqueTargets) {
    if (allocSet.has(t) || dist.has(t)) {
      connectedTargets.push(t);
    } else {
      unreachableTargets.push(t);
    }
  }

  const activeTargets = unallocatedTargets.filter((t) => dist.has(t));
  if (activeTargets.length === 0) {
    return {
      ok: true,
      targetNodeIds: uniqueTargets,
      connectedTargets,
      unreachableTargets,
      addedNodeIds: [],
      totalPoints: 0,
      algorithm: "exact_dreyfus_wagner",
    };
  }

  if (activeTargets.length <= 10 && graph.nodes.size <= 1500) {
    const added = solveSteinerExact(graph, allocSet, activeTargets);
    return {
      ok: true,
      targetNodeIds: uniqueTargets,
      connectedTargets,
      unreachableTargets,
      addedNodeIds: added,
      totalPoints: added.length,
      algorithm: "exact_dreyfus_wagner",
    };
  }

  // Deterministic Takahashi-Matsuyama greedy shortest-path growth for large terminal counts.
  const grown = new Set<number>(allocSet);
  const added = new Set<number>();
  const remaining = new Set<number>(activeTargets);

  while (remaining.size > 0) {
    const bfs = bfsDistancesFromSources(graph, grown);
    let bestTarget: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const t of [...remaining].sort((a, b) => a - b)) {
      const d = bfs.dist.get(t);
      if (d !== undefined && d < bestDist) {
        bestDist = d;
        bestTarget = t;
      }
    }
    if (bestTarget === null) {
      break;
    }
    for (const pid of reconstructPath(bestTarget, bfs.parent, grown)) {
      grown.add(pid);
      if (!allocSet.has(pid)) {
        added.add(pid);
      }
    }
    remaining.delete(bestTarget);
  }

  const addedSorted = [...added].sort((a, b) => a - b);
  return {
    ok: true,
    targetNodeIds: uniqueTargets,
    connectedTargets,
    unreachableTargets,
    addedNodeIds: addedSorted,
    totalPoints: addedSorted.length,
    algorithm: "metric_closure_mst",
  };
}
