// SPDX-License-Identifier: GPL-3.0-only
import {
  collectLockedNodeIds,
  isWeaponSetEligible,
  type NodeUnlockContext,
} from "@pob4agents/game-data";
import { isNodeAnointOnly, resolveEntwinedRealitiesJumpTargets } from "./route_validate.js";
import type { SteinerPathExtraOptions, SteinerPathResult, TreeGraph } from "./types.js";

const EXACT_MAX_TERMINALS = 10;
const EXACT_MAX_CONTRACTED_NODES = 2000;
const INF = 1_000_000;

interface ContractedEdge {
  readonly to: number;
  readonly internalNodes: readonly number[];
  readonly internalWeight: number;
}

interface ContractedGraph {
  readonly nodeIds: readonly number[]; // virtual alloc super-node uses -1
  readonly nodeIndex: ReadonlyMap<number, number>;
  readonly nodeCost: Int32Array;
  readonly adj: readonly (readonly ContractedEdge[])[];
  readonly allocSuperIdx: number;
}

class MinHeap {
  private readonly keys: number[] = [];
  private readonly vals: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, val: number): void {
    let i = this.keys.length;
    this.keys.push(key);
    this.vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if ((this.keys[p] ?? INF) <= key) {
        break;
      }
      this.keys[i] = this.keys[p] ?? INF;
      this.vals[i] = this.vals[p] ?? 0;
      i = p;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }

  pop(): { readonly key: number; readonly val: number } | undefined {
    const n = this.keys.length;
    if (n === 0) {
      return undefined;
    }
    const topKey = this.keys[0] ?? INF;
    const topVal = this.vals[0] ?? 0;
    const lastKey = this.keys.pop() ?? INF;
    const lastVal = this.vals.pop() ?? 0;
    if (n > 1) {
      let i = 0;
      const half = (n - 1) >> 1;
      while (i < half) {
        let child = (i << 1) + 1;
        const right = child + 1;
        if (right < n - 1 && (this.keys[right] ?? INF) < (this.keys[child] ?? INF)) {
          child = right;
        }
        if (lastKey <= (this.keys[child] ?? INF)) {
          break;
        }
        this.keys[i] = this.keys[child] ?? INF;
        this.vals[i] = this.vals[child] ?? 0;
        i = child;
      }
      this.keys[i] = lastKey;
      this.vals[i] = lastVal;
    }
    return { key: topKey, val: topVal };
  }
}

export function bfsDistancesFromSources(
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

export function reconstructPath(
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

function addBestEdge(
  edgesByNode: Map<number, Map<number, readonly number[]>>,
  u: number,
  v: number,
  internal: readonly number[],
): void {
  if (u === v) {
    return;
  }
  let mapU = edgesByNode.get(u);
  if (mapU === undefined) {
    mapU = new Map<number, readonly number[]>();
    edgesByNode.set(u, mapU);
  }
  const existing = mapU.get(v);
  if (existing === undefined || internal.length < existing.length) {
    mapU.set(v, internal);
  }
}

/**
 * Contract degree-1 unallocated non-terminal dead-ends and degree-2 travel chains while
 * preserving all terminals, junction nodes (degree != 2), the allocated frontier super-node,
 * and jewel sockets (including 1.0 post-notable jewel socket bridges).
 */
export function contractGraphForSteiner(
  graph: TreeGraph,
  allocSet: ReadonlySet<number>,
  terminals: readonly number[],
  preservedNodeIds: ReadonlySet<number> = new Set(),
  blockedNodeIds: ReadonlySet<number> = new Set(),
): ContractedGraph {
  const ALLOC_SUPER = -1;
  const terminalSet = new Set<number>(terminals);
  const hasAlloc = allocSet.size > 0;

  // Build reduced adjacency where all allocated nodes collapse into ALLOC_SUPER (weight 0).
  const edges = new Map<number, Map<number, readonly number[]>>();
  if (hasAlloc) {
    edges.set(ALLOC_SUPER, new Map());
  }

  const unallocIds: number[] = [];
  for (const id of [...graph.nodes.keys()].sort((a, b) => a - b)) {
    if (!allocSet.has(id) && !blockedNodeIds.has(id)) {
      unallocIds.push(id);
      edges.set(id, new Map());
    }
  }

  for (const id of unallocIds) {
    const nd = graph.nodes.get(id);
    if (nd === undefined) {
      continue;
    }
    for (const nb of nd.neighbors) {
      if (!graph.nodes.has(nb) || nb === id || blockedNodeIds.has(nb)) {
        continue;
      }
      const target = allocSet.has(nb) ? ALLOC_SUPER : nb;
      addBestEdge(edges, id, target, []);
      addBestEdge(edges, target, id, []);
    }
  }

  const isPinned = (id: number): boolean => {
    if (id === ALLOC_SUPER || terminalSet.has(id) || preservedNodeIds.has(id)) {
      return true;
    }
    const nd = graph.nodes.get(id);
    return nd !== undefined && (nd.isJewelSocket || nd.kind === "jewel");
  };

  // Iteratively prune degree-1 non-pinned dead ends and contract degree-2 non-pinned chains.
  const workQueue: number[] = [];
  const inQueue = new Set<number>();
  const enqueue = (id: number): void => {
    if (!isPinned(id) && edges.has(id) && !inQueue.has(id)) {
      inQueue.add(id);
      workQueue.push(id);
    }
  };

  for (const id of unallocIds) {
    const deg = edges.get(id)?.size ?? 0;
    if (deg <= 2) {
      enqueue(id);
    }
  }

  let head = 0;
  while (head < workQueue.length) {
    const u = workQueue[head];
    head += 1;
    if (u === undefined) {
      continue;
    }
    inQueue.delete(u);
    const nbs = edges.get(u);
    if (nbs === undefined || isPinned(u)) {
      continue;
    }

    if (nbs.size === 0) {
      edges.delete(u);
      continue;
    }

    if (nbs.size === 1) {
      const onlyNb = nbs.keys().next().value;
      if (onlyNb !== undefined) {
        edges.get(onlyNb)?.delete(u);
        enqueue(onlyNb);
      }
      edges.delete(u);
      continue;
    }

    if (nbs.size === 2) {
      const entries = [...nbs.entries()];
      const e1 = entries[0];
      const e2 = entries[1];
      if (e1 === undefined || e2 === undefined) {
        continue;
      }
      const [a, intA] = e1;
      const [b, intB] = e2;
      edges.get(a)?.delete(u);
      edges.get(b)?.delete(u);
      edges.delete(u);

      if (a !== b) {
        // `intA` is stored on u -> a (ordered u..a), `intB` on u -> b (ordered u..b),
        // so the strictly ordered path a -> b is reverse(intA), u, intB.
        const mergedAB = [...[...intA].reverse(), u, ...intB];
        const mergedBA = [...mergedAB].reverse();
        addBestEdge(edges, a, b, mergedAB);
        addBestEdge(edges, b, a, mergedBA);
      }
      enqueue(a);
      enqueue(b);
    }
  }

  const nodeIds = [...edges.keys()].sort((a, b) => a - b);
  const nodeIndex = new Map<number, number>();
  for (let i = 0; i < nodeIds.length; i += 1) {
    const id = nodeIds[i];
    if (id !== undefined) {
      nodeIndex.set(id, i);
    }
  }

  const nodeCost = new Int32Array(nodeIds.length);
  const adj: ContractedEdge[][] = nodeIds.map((id, idx) => {
    nodeCost[idx] = id === ALLOC_SUPER ? 0 : 1;
    const rawMap = edges.get(id);
    if (rawMap === undefined) {
      return [];
    }
    const list: ContractedEdge[] = [];
    for (const [nbId, internal] of [...rawMap.entries()].sort((a, b) => a[0] - b[0])) {
      const to = nodeIndex.get(nbId);
      if (to !== undefined) {
        list.push({
          to,
          internalNodes: internal,
          internalWeight: internal.length,
        });
      }
    }
    return list;
  });

  return {
    nodeIds,
    nodeIndex,
    nodeCost,
    adj,
    allocSuperIdx: hasAlloc ? (nodeIndex.get(ALLOC_SUPER) ?? -1) : -1,
  };
}

function solveSteinerExactContracted(
  contracted: ContractedGraph,
  terminals: readonly number[],
): number[] {
  const k = terminals.length;
  const fullMask = (1 << k) - 1;
  const n = contracted.nodeIds.length;

  const dp: Int32Array[] = Array.from({ length: fullMask + 1 }, () => new Int32Array(n).fill(INF));
  const choiceType: Int8Array[] = Array.from({ length: fullMask + 1 }, () => new Int8Array(n));
  const choiceVal: Int32Array[] = Array.from({ length: fullMask + 1 }, () =>
    new Int32Array(n).fill(-1),
  );
  const choiceEdge: Int32Array[] = Array.from({ length: fullMask + 1 }, () =>
    new Int32Array(n).fill(-1),
  );

  for (let t = 0; t < k; t += 1) {
    const tid = terminals[t];
    if (tid === undefined) {
      continue;
    }
    const ti = contracted.nodeIndex.get(tid);
    if (ti === undefined) {
      continue;
    }
    const row = dp[1 << t];
    if (row !== undefined) {
      row[ti] = contracted.nodeCost[ti] ?? 1;
    }
  }

  for (let mask = 1; mask <= fullMask; mask += 1) {
    const row = dp[mask];
    const cType = choiceType[mask];
    const cVal = choiceVal[mask];
    const cEdge = choiceEdge[mask];
    if (row === undefined || cType === undefined || cVal === undefined || cEdge === undefined) {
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
        const sCost = rSub[v] ?? INF;
        const oCost = rOther[v] ?? INF;
        if (sCost >= INF || oCost >= INF) {
          continue;
        }
        const cand = sCost + oCost - (contracted.nodeCost[v] ?? 1);
        if (cand < (row[v] ?? INF)) {
          row[v] = cand;
          cType[v] = 1;
          cVal[v] = sub;
          cEdge[v] = -1;
        }
      }
    }

    // Dijkstra relaxation over contracted weighted edges for fixed mask.
    const heap = new MinHeap();
    for (let v = 0; v < n; v += 1) {
      const dv = row[v] ?? INF;
      if (dv < INF) {
        heap.push(dv, v);
      }
    }
    while (heap.size > 0) {
      const top = heap.pop();
      if (top === undefined) {
        break;
      }
      const u = top.val;
      if (top.key > (row[u] ?? INF)) {
        continue;
      }
      const adjU = contracted.adj[u] ?? [];
      for (let ei = 0; ei < adjU.length; ei += 1) {
        const edge = adjU[ei];
        if (edge === undefined) {
          continue;
        }
        const cand = top.key + edge.internalWeight + (contracted.nodeCost[edge.to] ?? 1);
        if (cand < (row[edge.to] ?? INF)) {
          row[edge.to] = cand;
          cType[edge.to] = 2;
          cVal[edge.to] = u;
          cEdge[edge.to] = ei;
          heap.push(cand, edge.to);
        }
      }
    }
  }

  const finalRow = dp[fullMask];
  if (finalRow === undefined) {
    return [];
  }

  let bestRoot = -1;
  let bestCost = INF;
  if (contracted.allocSuperIdx >= 0) {
    bestRoot = contracted.allocSuperIdx;
    bestCost = finalRow[bestRoot] ?? INF;
  } else {
    for (let v = 0; v < n; v += 1) {
      const cost = finalRow[v] ?? INF;
      if (cost < bestCost) {
        bestCost = cost;
        bestRoot = v;
      }
    }
  }
  if (bestRoot < 0 || bestCost >= INF) {
    return [];
  }

  const chosen = new Set<number>();
  function trace(mask: number, v: number): void {
    const id = contracted.nodeIds[v];
    if (id !== undefined && id >= 0) {
      chosen.add(id);
    }
    const t = choiceType[mask]?.[v] ?? 0;
    const val = choiceVal[mask]?.[v] ?? -1;
    if (t === 1 && val > 0) {
      trace(val, v);
      trace(mask ^ val, v);
    } else if (t === 2 && val >= 0) {
      const ei = choiceEdge[mask]?.[v] ?? -1;
      const edge = contracted.adj[val]?.[ei];
      if (edge !== undefined) {
        for (const midId of edge.internalNodes) {
          chosen.add(midId);
        }
      }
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
  preservedNodeIds?: ReadonlySet<number>,
  unlockContext?: NodeUnlockContext,
  extra?: SteinerPathExtraOptions,
): SteinerPathResult {
  const allocSet = new Set<number>(allocatedIds);
  const blockedSet =
    unlockContext !== undefined
      ? collectLockedNodeIds(graph.nodes.values(), unlockContext)
      : new Set<number>();
  if (extra?.forbidNodeIds !== undefined) {
    for (const fid of extra.forbidNodeIds) {
      if (!allocSet.has(fid)) {
        blockedSet.add(fid);
      }
    }
  }
  if (extra?.weaponSetEligibleOnly === true) {
    for (const nd of graph.nodes.values()) {
      if (allocSet.has(nd.id)) {
        continue;
      }
      if (!isWeaponSetEligible({ ...nd, isAnointOnly: isNodeAnointOnly(nd) })) {
        blockedSet.add(nd.id);
      }
    }
  }
  const uniqueTargets = [...new Set(targetNodeIds)].sort((a, b) => a - b);
  const unallocatedTargets = uniqueTargets.filter((t) => !allocSet.has(t));

  const entwinedJumpTargets =
    extra?.entwinedJumpTargets ?? resolveEntwinedRealitiesJumpTargets(graph, allocSet, allocSet);

  const { dist } = bfsDistancesFromSources(graph, allocSet, blockedSet);
  const connectedTargets: number[] = [];
  const unreachableTargets: number[] = [];
  const jumpAdded: number[] = [];
  for (const t of uniqueTargets) {
    if (allocSet.has(t)) {
      connectedTargets.push(t);
    } else if (!blockedSet.has(t) && entwinedJumpTargets.has(t)) {
      connectedTargets.push(t);
      jumpAdded.push(t);
    } else if (!blockedSet.has(t) && dist.has(t)) {
      connectedTargets.push(t);
    } else {
      unreachableTargets.push(t);
    }
  }

  const jumpAddedSet = new Set<number>(jumpAdded);
  const activeTargets = unallocatedTargets.filter(
    (t) => !blockedSet.has(t) && !jumpAddedSet.has(t) && dist.has(t),
  );
  if (activeTargets.length === 0) {
    const sortedJump = [...jumpAddedSet].sort((a, b) => a - b);
    return {
      ok: true,
      targetNodeIds: uniqueTargets,
      connectedTargets,
      unreachableTargets,
      addedNodeIds: sortedJump,
      totalPoints: sortedJump.length,
      algorithm: "exact_dreyfus_wagner",
    };
  }

  if (activeTargets.length <= EXACT_MAX_TERMINALS) {
    const contracted = contractGraphForSteiner(
      graph,
      allocSet,
      activeTargets,
      preservedNodeIds,
      blockedSet,
    );
    if (contracted.nodeIds.length <= EXACT_MAX_CONTRACTED_NODES) {
      const added = [
        ...new Set([...solveSteinerExactContracted(contracted, activeTargets), ...jumpAdded]),
      ].sort((a, b) => a - b);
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
  }

  // Deterministic Takahashi-Matsuyama greedy shortest-path growth for large terminal counts.
  const grown = new Set<number>(allocSet);
  const added = new Set<number>(jumpAdded);
  const remaining = new Set<number>(activeTargets);

  while (remaining.size > 0) {
    const bfs = bfsDistancesFromSources(graph, grown, blockedSet);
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
