// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { computeGoldRespecCost } from "./optimizers.js";
import {
  DEFAULT_PRUNE_EVAL_CAP,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  MAX_PRUNE_CLUSTER_SIZE,
  type PrunableBranch,
  type PrunableBranchKind,
  type TreeGraph,
} from "./types.js";

export { DEFAULT_PRUNE_EVAL_CAP, DEFAULT_PRUNE_MAX_CLUSTER_SIZE, MAX_PRUNE_CLUSTER_SIZE };

export interface EnumeratePrunableBranchesOptions {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly characterLevel: number;
  readonly occupiedSocketIds?: ReadonlySet<number> | undefined;
  readonly emptySocketIds?: ReadonlySet<number> | undefined;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly independentRootIds?: ReadonlySet<number> | undefined;
  readonly alternateStartNodeIds?: ReadonlySet<number> | undefined;
  readonly maxClusterSize?: number | undefined;
  readonly includeOccupiedSockets?: boolean | undefined;
  readonly includeLongOccupiedSocketDetours?: boolean | undefined;
  readonly longDetourMinPoints?: number | undefined;
}

const KIND_PRIORITY: Readonly<Record<PrunableBranchKind, number>> = {
  empty_socket: 0,
  wheel: 1,
  wheel_spur: 2,
  twig: 3,
  leaf: 4,
};

function collectActiveRoots(
  graph: TreeGraph,
  activeSet: ReadonlySet<number>,
  independentRoots: ReadonlySet<number>,
): number[] {
  const roots: number[] = [];
  for (const id of activeSet) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && (nd.isClassStart || nd.isAscendancyStart || independentRoots.has(id))) {
      roots.push(id);
    }
  }
  roots.sort((a, b) => a - b);
  return roots;
}

function bfsReachableInAllocated(
  graph: TreeGraph,
  activeSet: ReadonlySet<number>,
  roots: readonly number[],
): Set<number> {
  const visited = new Set<number>();
  const queue: number[] = [];
  for (const r of roots) {
    if (activeSet.has(r) && !visited.has(r)) {
      visited.add(r);
      queue.push(r);
    }
  }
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
      if (activeSet.has(nb) && !visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }
  return visited;
}

/**
 * Expand `seedRemove` so all remaining allocated nodes stay connected to at least one
 * remaining root (class start, ascendancy start, or surviving `From Nothing` jump root).
 * Returns `null` if removing the seed would delete a class/ascendancy start or protected node.
 */
function expandRemovalClosure(
  graph: TreeGraph,
  allocSet: ReadonlySet<number>,
  independentRoots: ReadonlySet<number>,
  protectedSet: ReadonlySet<number>,
  seedRemove: ReadonlySet<number>,
): number[] | null {
  const remaining = new Set<number>();
  for (const id of allocSet) {
    if (!seedRemove.has(id)) {
      remaining.add(id);
    }
  }
  for (const id of seedRemove) {
    const nd = graph.nodes.get(id);
    if (nd === undefined || nd.isClassStart || nd.isAscendancyStart || protectedSet.has(id)) {
      return null;
    }
  }
  const survivingRoots = collectActiveRoots(graph, remaining, independentRoots);
  if (survivingRoots.length === 0 && remaining.size > 0) {
    return null;
  }
  const reachable = bfsReachableInAllocated(graph, remaining, survivingRoots);
  const removed: number[] = [];
  for (const id of allocSet) {
    if (!reachable.has(id)) {
      const nd = graph.nodes.get(id);
      if (nd === undefined || nd.isClassStart || nd.isAscendancyStart || protectedSet.has(id)) {
        return null;
      }
      removed.push(id);
    }
  }
  removed.sort((a, b) => a - b);
  return removed;
}

/**
 * Iterative Tarjan articulation-point & pendant-subtree DFS over `allocSet` rooted at a
 * virtual super-root connected to all active roots (class start + jump roots).
 */
function tarjanArticulationsAndPendants(
  graph: TreeGraph,
  allocSet: ReadonlySet<number>,
  roots: readonly number[],
): { readonly artPoints: Set<number>; readonly pendants: Set<number>[] } {
  const SUPER_ROOT = -1;
  const rootSet = new Set<number>(roots);
  const disc = new Map<number, number>();
  const low = new Map<number, number>();
  const parent = new Map<number, number | null>([[SUPER_ROOT, null]]);
  const children = new Map<number, number[]>();
  const artPoints = new Set<number>();
  const pendantRoots: number[] = [];
  let timer = 0;

  const neighborsOf = (u: number): number[] => {
    if (u === SUPER_ROOT) {
      return [...roots];
    }
    const nd = graph.nodes.get(u);
    if (nd === undefined) {
      return rootSet.has(u) ? [SUPER_ROOT] : [];
    }
    const out: number[] = [];
    if (rootSet.has(u)) {
      // Undirected virtual edge back to SUPER_ROOT so multi-root bridges
      // (ClassStart -- ... -- From Nothing JumpRoot) form biconnected cycles
      // and intermediate nodes are NOT falsely flagged as articulation points.
      out.push(SUPER_ROOT);
    }
    for (const nb of nd.neighbors) {
      if (allocSet.has(nb)) {
        out.push(nb);
      }
    }
    out.sort((a, b) => a - b);
    return out;
  };

  disc.set(SUPER_ROOT, timer);
  low.set(SUPER_ROOT, timer);
  timer += 1;
  const stack: Array<{ readonly u: number; readonly nbs: readonly number[]; idx: number }> = [
    { u: SUPER_ROOT, nbs: neighborsOf(SUPER_ROOT), idx: 0 },
  ];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame === undefined) {
      break;
    }
    const { u, nbs } = frame;
    if (frame.idx < nbs.length) {
      const v = nbs[frame.idx];
      frame.idx += 1;
      if (v === undefined) {
        continue;
      }
      if (!disc.has(v)) {
        parent.set(v, u);
        const list = children.get(u) ?? [];
        list.push(v);
        children.set(u, list);
        disc.set(v, timer);
        low.set(v, timer);
        timer += 1;
        stack.push({ u: v, nbs: neighborsOf(v), idx: 0 });
      } else if (v !== parent.get(u)) {
        const dv = disc.get(v) ?? 0;
        const lu = low.get(u) ?? 0;
        if (dv < lu) {
          low.set(u, dv);
        }
      }
    } else {
      stack.pop();
      const p = parent.get(u);
      if (p !== undefined && p !== null) {
        const lu = low.get(u) ?? 0;
        const lp = low.get(p) ?? 0;
        if (lu < lp) {
          low.set(p, lu);
        }
        const dp = disc.get(p) ?? 0;
        if (p !== SUPER_ROOT && lu >= dp) {
          artPoints.add(p);
          pendantRoots.push(u);
        }
      }
    }
  }

  const pendants: Set<number>[] = [];
  for (const pr of pendantRoots) {
    const sub = new Set<number>();
    const q: number[] = [pr];
    let head = 0;
    while (head < q.length) {
      const cur = q[head];
      head += 1;
      if (cur === undefined || sub.has(cur)) {
        continue;
      }
      sub.add(cur);
      for (const ch of children.get(cur) ?? []) {
        q.push(ch);
      }
    }
    if (sub.size > 0) {
      pendants.push(sub);
    }
  }
  return { artPoints, pendants };
}

function buildPrunableBranchRecord(
  graph: TreeGraph,
  characterLevel: number,
  seed: ReadonlySet<number>,
  closed: readonly number[],
  kind: PrunableBranchKind,
  emptySet: ReadonlySet<number>,
  occHit: readonly number[],
): PrunableBranch {
  const empHit = closed.filter((id) => emptySet.has(id));
  const notableNames: string[] = [];
  const notableNamesZh: string[] = [];
  for (const nid of closed) {
    const nd = graph.nodes.get(nid);
    if (nd !== undefined && (nd.kind === "notable" || nd.kind === "keystone")) {
      notableNames.push(nd.name);
      if (nd.nameZh !== undefined && nd.nameZh.trim().length > 0) {
        notableNamesZh.push(nd.nameZh.trim());
      }
    }
  }

  const effKind: PrunableBranchKind =
    empHit.length > 0 && closed.length === 1 ? "empty_socket" : kind;
  const anchorId = [...seed].sort((a, b) => a - b)[0] ?? closed[0] ?? 0;
  const anchorNode = graph.nodes.get(anchorId);
  const label =
    effKind === "empty_socket"
      ? `Empty Jewel Socket (#${anchorId})`
      : notableNames.length > 0
        ? notableNames.slice(0, 2).join(" + ")
        : anchorNode !== undefined
          ? closed.length === 1
            ? anchorNode.name
            : `${anchorNode.name} (${closed.length}pt branch)`
          : `Branch (${closed.length} pts)`;
  const labelZh =
    effKind === "empty_socket"
      ? `空珠宝槽 (#${anchorId})`
      : notableNamesZh.length > 0
        ? notableNamesZh.slice(0, 2).join(" + ")
        : anchorNode?.nameZh !== undefined && anchorNode.nameZh.trim().length > 0
          ? closed.length === 1
            ? anchorNode.nameZh.trim()
            : `${anchorNode.nameZh.trim()} (${closed.length}点分支)`
          : undefined;
  const respec = computeGoldRespecCost(closed, graph, characterLevel);

  return {
    key: `rm:${closed.join(",")}`,
    anchorNodeId: anchorId,
    nodeIds: closed,
    pointsFreed: closed.length,
    kind: effKind,
    label,
    ...(labelZh !== undefined ? { labelZh } : {}),
    notableNames,
    ...(notableNamesZh.length > 0 ? { notableNamesZh } : {}),
    includesEmptySocketIds: empHit,
    includesOccupiedSocketIds: occHit,
    goldRespecCost: respec.totalGold,
  };
}

export function enumeratePrunableBranches(
  opts: EnumeratePrunableBranchesOptions,
): readonly PrunableBranch[] {
  const maxPts = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(opts.maxClusterSize ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );
  const longDetourMin = Math.max(2, Math.trunc(opts.longDetourMinPoints ?? 5));
  const allocSet = new Set<number>();
  for (const id of opts.allocatedIds) {
    const nd = opts.graph.nodes.get(id);
    if (nd !== undefined && !nd.isAscendancy) {
      allocSet.add(id);
    }
  }
  if (allocSet.size === 0) {
    return [];
  }
  if (opts.alternateStartNodeIds !== undefined) {
    for (const sid of opts.alternateStartNodeIds) {
      if (opts.graph.nodes.get(sid)?.isClassStart === true) {
        allocSet.add(sid);
      }
    }
  }

  const protectedSet = opts.protectedNodeIds ?? new Set<number>();
  const occSet = opts.occupiedSocketIds ?? new Set<number>();
  const emptySet = opts.emptySocketIds ?? new Set<number>();
  const independentRoots = new Set<number>();
  if (opts.independentRootIds !== undefined) {
    for (const rid of opts.independentRootIds) {
      if (allocSet.has(rid)) {
        independentRoots.add(rid);
      }
    }
  }

  let roots = collectActiveRoots(opts.graph, allocSet, independentRoots);
  if (roots.length === 0) {
    const first = [...allocSet].sort((a, b) => a - b)[0];
    if (first === undefined) {
      return [];
    }
    roots = [first];
  }

  const connectedAlloc = bfsReachableInAllocated(opts.graph, allocSet, roots);
  if (connectedAlloc.size <= roots.length) {
    return [];
  }

  const { artPoints, pendants } = tarjanArticulationsAndPendants(opts.graph, connectedAlloc, roots);
  const rootSet = new Set<number>(roots);

  // Track which groups contain at least one notable/keystone so wheels can be labeled.
  const groupNotableMap = new Map<number, number[]>();
  const allocByGroup = new Map<number, Set<number>>();
  for (const id of connectedAlloc) {
    const nd = opts.graph.nodes.get(id);
    if (nd === undefined || nd.groupId < 0) {
      continue;
    }
    const gSet = allocByGroup.get(nd.groupId) ?? new Set<number>();
    gSet.add(id);
    allocByGroup.set(nd.groupId, gSet);
    if (nd.kind === "notable" || nd.kind === "keystone") {
      const nList = groupNotableMap.get(nd.groupId) ?? [];
      nList.push(id);
      groupNotableMap.set(nd.groupId, nList);
    }
  }

  const rawSeeds: Array<{ readonly seed: Set<number>; readonly kind: PrunableBranchKind }> = [];

  // 1. Allocated empty jewel sockets.
  for (const es of [...emptySet].sort((a, b) => a - b)) {
    if (connectedAlloc.has(es)) {
      rawSeeds.push({ seed: new Set([es]), kind: "empty_socket" });
    }
  }

  // 2. Tarjan pendant subtrees (catches dead twigs, wheel spurs, and 7-15pt wasteful detours).
  for (const sub of pendants) {
    if (sub.size >= 1 && sub.size <= maxPts) {
      const hasNotable = [...sub].some((id) => {
        const k = opts.graph.nodes.get(id)?.kind;
        return k === "notable" || k === "keystone";
      });
      const onlyEmptySock = sub.size === 1 && [...sub].every((id) => emptySet.has(id));
      const kind: PrunableBranchKind = onlyEmptySock
        ? "empty_socket"
        : hasNotable
          ? "wheel_spur"
          : "twig";
      rawSeeds.push({ seed: sub, kind });
    }
  }

  // 3. Single non-articulation nodes (including independent From Nothing roots).
  for (const id of [...connectedAlloc].sort((a, b) => a - b)) {
    const nd = opts.graph.nodes.get(id);
    if (nd === undefined || nd.isClassStart || nd.isAscendancyStart) {
      continue;
    }
    if (artPoints.has(id) && !independentRoots.has(id)) {
      continue;
    }
    const kind: PrunableBranchKind = emptySet.has(id) ? "empty_socket" : "leaf";
    rawSeeds.push({ seed: new Set([id]), kind });
  }

  // 4. Whole allocated groups with at least one notable/keystone within maxClusterSize.
  for (const [grpId, gNodes] of allocByGroup) {
    if (
      gNodes.size >= 1 &&
      gNodes.size <= maxPts &&
      (groupNotableMap.get(grpId)?.length ?? 0) > 0
    ) {
      rawSeeds.push({ seed: gNodes, kind: "wheel" });
    }
  }

  rawSeeds.sort((a, b) => {
    const pa = KIND_PRIORITY[a.kind];
    const pb = KIND_PRIORITY[b.kind];
    if (pa !== pb) return pa - pb;
    if (a.seed.size !== b.seed.size) return a.seed.size - b.seed.size;
    const firstA = Math.min(...a.seed);
    const firstB = Math.min(...b.seed);
    return firstA - firstB;
  });

  const seenKeys = new Set<string>();
  const branches: PrunableBranch[] = [];

  for (const { seed, kind } of rawSeeds) {
    // Never remove a class start root.
    if ([...seed].some((id) => rootSet.has(id) && !independentRoots.has(id))) {
      continue;
    }
    const closed = expandRemovalClosure(
      opts.graph,
      connectedAlloc,
      independentRoots,
      protectedSet,
      seed,
    );
    if (closed === null || closed.length === 0 || closed.length > maxPts) {
      continue;
    }

    const occHit = closed.filter((id) => occSet.has(id));
    if (occHit.length > 0) {
      const allowOccupied =
        opts.includeOccupiedSockets === true ||
        (opts.includeLongOccupiedSocketDetours === true && closed.length >= longDetourMin);
      if (!allowOccupied) {
        continue;
      }
    }

    const key = `rm:${closed.join(",")}`;
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    branches.push(
      buildPrunableBranchRecord(
        opts.graph,
        opts.characterLevel,
        seed,
        closed,
        kind,
        emptySet,
        occHit,
      ),
    );
  }

  branches.sort((a, b) => {
    const ea = a.includesEmptySocketIds.length > 0 ? 0 : 1;
    const eb = b.includesEmptySocketIds.length > 0 ? 0 : 1;
    if (ea !== eb) return ea - eb;
    if (a.pointsFreed !== b.pointsFreed) return a.pointsFreed - b.pointsFreed;
    return a.anchorNodeId - b.anchorNodeId;
  });

  return branches;
}

/**
 * Shared prioritization for live `eval_node_paths` prune batches.
 * Retains every branch whose key is in `requiredKeys` (e.g. long-detour socket spurs
 * referenced by the jewel-socket traffic light) even when `branches.length > cap`.
 */
export function prioritizePruneBranches(
  branches: readonly PrunableBranch[],
  cap: number,
  requiredKeys?: ReadonlySet<string>,
): readonly PrunableBranch[] {
  if (branches.length <= cap) {
    return branches;
  }
  const required: PrunableBranch[] = [];
  const emptySocks: PrunableBranch[] = [];
  const longDetours: PrunableBranch[] = [];
  const wheels: PrunableBranch[] = [];
  const shortTwigs: PrunableBranch[] = [];
  const rest: PrunableBranch[] = [];
  for (const br of branches) {
    if (requiredKeys?.has(br.key) === true) {
      required.push(br);
    } else if (br.kind === "empty_socket" || br.includesEmptySocketIds.length > 0) {
      emptySocks.push(br);
    } else if (br.pointsFreed >= 5) {
      longDetours.push(br);
    } else if (br.kind === "wheel" || br.kind === "wheel_spur") {
      wheels.push(br);
    } else if (br.pointsFreed <= 3) {
      shortTwigs.push(br);
    } else {
      rest.push(br);
    }
  }
  longDetours.sort((a, b) => b.pointsFreed - a.pointsFreed || a.anchorNodeId - b.anchorNodeId);
  const effectiveCap = Math.max(cap, required.length);
  return [...required, ...emptySocks, ...longDetours, ...wheels, ...shortTwigs, ...rest].slice(
    0,
    effectiveCap,
  );
}

/**
 * Validate `--protect` node IDs against the loaded passive tree graph.
 * Throws `POE2-INVALID-ARGS` (exit 1) if any ID is not a positive integer or does not exist
 * in `graph.nodes`; emits a non-fatal warning when a valid ID is not currently allocated.
 */
export function validateProtectedNodeIds(
  protectedNodeIds: readonly number[] | undefined,
  graph: TreeGraph,
  allocatedIds: readonly number[],
): { readonly validIds: readonly number[]; readonly warnings: readonly string[] } {
  if (protectedNodeIds === undefined || protectedNodeIds.length === 0) {
    return { validIds: [], warnings: [] };
  }
  const allocSet = new Set<number>(allocatedIds);
  const invalidSyntax: string[] = [];
  const unknownIds: number[] = [];
  const unallocatedIds: number[] = [];
  const validIds: number[] = [];
  const seen = new Set<number>();

  for (const rawId of protectedNodeIds) {
    if (typeof rawId !== "number" || !Number.isSafeInteger(rawId) || rawId <= 0) {
      invalidSyntax.push(String(rawId));
      continue;
    }
    if (seen.has(rawId)) {
      continue;
    }
    seen.add(rawId);
    if (!graph.nodes.has(rawId)) {
      unknownIds.push(rawId);
      continue;
    }
    validIds.push(rawId);
    if (!allocSet.has(rawId)) {
      unallocatedIds.push(rawId);
    }
  }

  if (invalidSyntax.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid --protect node ID(s): ${invalidSyntax.slice(0, 10).join(", ")}. Expected positive integer node IDs.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (unknownIds.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown --protect node ID(s) not found in the loaded passive tree: ${unknownIds.slice(0, 10).join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const warnings =
    unallocatedIds.length > 0
      ? [
          `[protect-unallocated] --protect node ID(s) exist in the passive tree but are not currently allocated: ${unallocatedIds.join(", ")}.`,
        ]
      : [];
  return { validIds, warnings };
}
