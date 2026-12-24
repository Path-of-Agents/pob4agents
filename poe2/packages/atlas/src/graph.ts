// SPDX-License-Identifier: GPL-3.0-only
import {
  ATLAS_SUBTREE_IDS,
  type AtlasSubtreeId,
  type AtlasTreeBundle,
  GENESIS_BRANCH_IDS,
  type GenesisBranchId,
  type GenesisTreeBundle,
} from "./types.js";

/**
 * Verified Breach Atlas passive node IDs that dynamically increase Genesis Tree point caps:
 * - [29245] Growing Wealth: +5 passive points for Currency Womb
 * - [21252] Diverse Control: +2 passive points for each Womb (Currency, Amulet, Ring, Belt)
 * - [53248] Exquisite Design: +5 passive points for Amulet Womb
 */
export const GENESIS_BONUS_ATLAS_NODES = {
  growingWealth: 29245,
  diverseControl: 21252,
  exquisiteDesign: 53248,
} as const;

export interface GraphNodeLike {
  readonly id: number;
  readonly group: string;
  readonly isRoot: boolean;
  readonly adj: readonly number[];
}

export interface ShortestPathOptions {
  readonly tree: "atlas" | "genesis";
  readonly bundle: AtlasTreeBundle | GenesisTreeBundle;
  readonly targetNodeIds: readonly number[];
  readonly allocatedNodeIds?: readonly number[] | undefined;
  readonly budget?: number | undefined;
}

export interface SubtreePathSummary {
  readonly group: string;
  readonly addedNodeIds: readonly number[];
  readonly addedPoints: number;
  readonly existingPoints: number;
  readonly totalPointsAfter: number;
}

export interface ShortestPathResult {
  readonly tree: "atlas" | "genesis";
  readonly addedNodeIds: readonly number[];
  readonly finalNodeIds: readonly number[];
  readonly addedPoints: number;
  readonly budget?: number | undefined;
  readonly remainingBudget?: number | undefined;
  readonly withinBudget: boolean;
  readonly unreachableTargets: readonly number[];
  readonly byGroup: readonly SubtreePathSummary[];
}

interface NormalizedGraph {
  readonly nodesById: ReadonlyMap<number, GraphNodeLike>;
  readonly rootByGroup: ReadonlyMap<string, number>;
}

function normalizeGraph(bundle: AtlasTreeBundle | GenesisTreeBundle): NormalizedGraph {
  const nodesById = new Map<number, GraphNodeLike>();
  const rootByGroup = new Map<string, number>();

  if (bundle.tree === "atlas") {
    for (const s of bundle.subtrees) {
      rootByGroup.set(s.id, s.rootNodeId);
    }
    for (const n of bundle.nodes) {
      nodesById.set(n.id, {
        id: n.id,
        group: n.subtree,
        isRoot: n.kind === "root",
        adj: n.adj,
      });
    }
  } else {
    for (const b of bundle.branches) {
      rootByGroup.set(b.id, b.rootNodeId);
    }
    for (const n of bundle.nodes) {
      nodesById.set(n.id, {
        id: n.id,
        group: n.branch,
        isRoot: n.kind === "root",
        adj: n.adj,
      });
    }
  }
  return { nodesById, rootByGroup };
}

/**
 * Multi-source BFS finding the shortest path from any node in `sources` to any target in
 * `unreachedTargets`. Deterministic tie-breaking by ascending node ID.
 */
function bfsNearestTarget(
  nodesById: ReadonlyMap<number, GraphNodeLike>,
  sources: ReadonlySet<number>,
  unreachedTargets: ReadonlySet<number>,
): { readonly target: number; readonly pathToTarget: number[] } | null {
  const parent = new Map<number, number | null>();
  const dist = new Map<number, number>();
  const queue: number[] = [];

  for (const s of [...sources].sort((a, b) => a - b)) {
    if (!nodesById.has(s)) continue;
    parent.set(s, null);
    dist.set(s, 0);
    queue.push(s);
  }

  let head = 0;
  let bestTarget: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const curDist = dist.get(cur) ?? 0;
    if (curDist >= bestDist) {
      break;
    }
    const node = nodesById.get(cur);
    if (node === undefined) continue;
    for (const nxt of node.adj) {
      if (parent.has(nxt)) continue;
      parent.set(nxt, cur);
      const nextDist = curDist + 1;
      dist.set(nxt, nextDist);
      if (unreachedTargets.has(nxt)) {
        if (
          nextDist < bestDist ||
          (nextDist === bestDist && (bestTarget === null || nxt < bestTarget))
        ) {
          bestDist = nextDist;
          bestTarget = nxt;
        }
      }
      queue.push(nxt);
    }
  }

  if (bestTarget === null) {
    return null;
  }

  const revPath: number[] = [];
  let cursor: number | null = bestTarget;
  while (cursor !== null && !sources.has(cursor)) {
    revPath.push(cursor);
    cursor = parent.get(cursor) ?? null;
  }
  revPath.reverse();
  return { target: bestTarget, pathToTarget: revPath };
}

/**
 * Lightweight BFS / greedy Steiner-tree shortest allocation path solver for PoE2 1.0 Atlas
 * and Genesis trees. Works per-subtree/branch from existing allocated nodes (or subtree roots).
 */
export function solveAtlasShortestPath(options: ShortestPathOptions): ShortestPathResult {
  const { nodesById, rootByGroup } = normalizeGraph(options.bundle);
  const unreachable: number[] = [];
  const targetsByGroup = new Map<string, Set<number>>();

  for (const tid of options.targetNodeIds) {
    const node = nodesById.get(tid);
    if (node === undefined) {
      unreachable.push(tid);
      continue;
    }
    const set = targetsByGroup.get(node.group) ?? new Set<number>();
    set.add(tid);
    targetsByGroup.set(node.group, set);
  }

  const allocatedByGroup = new Map<string, Set<number>>();
  for (const aid of options.allocatedNodeIds ?? []) {
    const node = nodesById.get(aid);
    if (node === undefined) continue;
    const set = allocatedByGroup.get(node.group) ?? new Set<number>();
    set.add(aid);
    allocatedByGroup.set(node.group, set);
  }

  const addedAll: number[] = [];
  const finalSet = new Set<number>(options.allocatedNodeIds ?? []);
  const byGroup: SubtreePathSummary[] = [];

  for (const [group, targetSet] of targetsByGroup.entries()) {
    const rootId = rootByGroup.get(group);
    const frontier = new Set<number>(allocatedByGroup.get(group) ?? []);
    if (rootId !== undefined) {
      frontier.add(rootId);
    }
    const existingSpent = [...(allocatedByGroup.get(group) ?? [])].filter(
      (id) => nodesById.get(id)?.isRoot === false,
    ).length;

    const remaining = new Set<number>();
    for (const t of targetSet) {
      if (!frontier.has(t)) {
        remaining.add(t);
      }
    }

    const groupAdded: number[] = [];
    while (remaining.size > 0) {
      const step = bfsNearestTarget(nodesById, frontier, remaining);
      if (step === null) {
        for (const rem of [...remaining].sort((a, b) => a - b)) {
          unreachable.push(rem);
        }
        break;
      }
      for (const nid of step.pathToTarget) {
        frontier.add(nid);
        finalSet.add(nid);
        if (nodesById.get(nid)?.isRoot === false) {
          groupAdded.push(nid);
          addedAll.push(nid);
        }
      }
      remaining.delete(step.target);
    }

    byGroup.push({
      group,
      addedNodeIds: groupAdded,
      addedPoints: groupAdded.length,
      existingPoints: existingSpent,
      totalPointsAfter: existingSpent + groupAdded.length,
    });
  }

  const addedPoints = addedAll.length;
  const budget = options.budget;
  const remainingBudget = budget !== undefined ? budget - addedPoints : undefined;
  const withinBudget = budget === undefined || addedPoints <= budget;

  return {
    tree: options.tree,
    addedNodeIds: addedAll,
    finalNodeIds: [...finalSet].sort((a, b) => a - b),
    addedPoints,
    ...(budget !== undefined ? { budget } : {}),
    ...(remainingBudget !== undefined ? { remainingBudget } : {}),
    withinBudget,
    unreachableTargets: [...new Set(unreachable)].sort((a, b) => a - b),
    byGroup,
  };
}

export interface SubtreeCapValidationEntry {
  readonly id: string;
  readonly spent: number;
  readonly maxPoints: number;
  readonly remaining: number;
  readonly exceeded: boolean;
  readonly bonusBreakdown?: readonly string[] | undefined;
}

export interface PointCapValidationResult {
  readonly ok: boolean;
  readonly totalSpent: number;
  readonly totalMax: number;
  readonly unknownNodeIds: readonly number[];
  readonly entries: readonly SubtreeCapValidationEntry[];
  readonly violations: readonly string[];
}

/**
 * Validate Atlas Tree point caps per subtree (Core Atlas <= 75, each seasonal subtree <= 8,
 * or caller-supplied `customCaps`). Root start nodes do not consume points.
 */
export function validateAtlasPointCaps(
  atlas: AtlasTreeBundle,
  allocatedNodeIds: readonly number[],
  customCaps?: Readonly<Partial<Record<AtlasSubtreeId, number>>> | undefined,
): PointCapValidationResult {
  const byId = new Map(atlas.nodes.map((n) => [n.id, n]));
  const spentBySub = new Map<AtlasSubtreeId, Set<number>>();
  for (const id of ATLAS_SUBTREE_IDS) {
    spentBySub.set(id, new Set());
  }
  const unknown: number[] = [];

  for (const nid of allocatedNodeIds) {
    const node = byId.get(nid);
    if (node === undefined) {
      unknown.push(nid);
      continue;
    }
    if (node.kind === "root") {
      continue;
    }
    spentBySub.get(node.subtree)?.add(nid);
  }

  const entries: SubtreeCapValidationEntry[] = [];
  const violations: string[] = [];
  let totalSpent = 0;
  let totalMax = 0;

  for (const sub of atlas.subtrees) {
    const customCap =
      customCaps !== undefined && Object.hasOwn(customCaps, sub.id)
        ? customCaps[sub.id]
        : undefined;
    const maxPoints = customCap ?? sub.maxPoints;
    const spent = spentBySub.get(sub.id)?.size ?? 0;
    const exceeded = spent > maxPoints;
    totalSpent += spent;
    totalMax += maxPoints;
    entries.push({
      id: sub.id,
      spent,
      maxPoints,
      remaining: maxPoints - spent,
      exceeded,
    });
    if (exceeded) {
      violations.push(
        `Atlas subtree '${sub.id}' (${sub.nameCn}) exceeds cap: ${spent}/${maxPoints} points.`,
      );
    }
  }

  if (unknown.length > 0) {
    violations.push(`Unknown Atlas node ID(s): ${unknown.join(", ")}.`);
  }

  return {
    ok: violations.length === 0,
    totalSpent,
    totalMax,
    unknownNodeIds: [...new Set(unknown)].sort((a, b) => a - b),
    entries,
    violations,
  };
}

/**
 * Compute dynamic Genesis Tree point caps per Womb branch, accounting for Breach Atlas bonuses:
 * - `Growing Wealth` [29245]: +5 Currency Womb
 * - `Exquisite Design` [53248]: +5 Amulet Womb
 * - `Diverse Control` [21252]: +2 to each Womb (Currency, Amulet, Ring, Belt)
 */
export function validateGenesisPointCaps(
  genesis: GenesisTreeBundle,
  allocatedGenesisNodeIds: readonly number[],
  allocatedAtlasNodeIds: readonly number[] = [],
  customBaseCaps?: Readonly<Partial<Record<GenesisBranchId, number>>> | undefined,
): PointCapValidationResult {
  const byId = new Map(genesis.nodes.map((n) => [n.id, n]));
  const atlasSet = new Set(allocatedAtlasNodeIds);
  const hasGrowingWealth = atlasSet.has(GENESIS_BONUS_ATLAS_NODES.growingWealth);
  const hasDiverseControl = atlasSet.has(GENESIS_BONUS_ATLAS_NODES.diverseControl);
  const hasExquisiteDesign = atlasSet.has(GENESIS_BONUS_ATLAS_NODES.exquisiteDesign);

  const spentByBranch = new Map<GenesisBranchId, Set<number>>();
  for (const id of GENESIS_BRANCH_IDS) {
    spentByBranch.set(id, new Set());
  }
  const unknown: number[] = [];

  for (const nid of allocatedGenesisNodeIds) {
    const node = byId.get(nid);
    if (node === undefined) {
      unknown.push(nid);
      continue;
    }
    if (node.kind === "root") {
      continue;
    }
    spentByBranch.get(node.branch)?.add(nid);
  }

  const entries: SubtreeCapValidationEntry[] = [];
  const violations: string[] = [];
  let totalSpent = 0;
  let totalMax = 0;

  for (const br of genesis.branches) {
    const customBase =
      customBaseCaps !== undefined && Object.hasOwn(customBaseCaps, br.id)
        ? customBaseCaps[br.id]
        : undefined;
    let maxPoints = customBase ?? br.baseMaxPoints;
    const bonuses: string[] = [];

    if (br.id === "currency" && hasGrowingWealth) {
      maxPoints += 5;
      bonuses.push("Growing Wealth (+5)");
    }
    if (br.id === "amulet" && hasExquisiteDesign) {
      maxPoints += 5;
      bonuses.push("Exquisite Design (+5)");
    }
    if (br.id !== "breachstone" && hasDiverseControl) {
      maxPoints += 2;
      bonuses.push("Diverse Control (+2)");
    }

    const spent = spentByBranch.get(br.id)?.size ?? 0;
    const exceeded = spent > maxPoints;
    totalSpent += spent;
    totalMax += maxPoints;
    entries.push({
      id: br.id,
      spent,
      maxPoints,
      remaining: maxPoints - spent,
      exceeded,
      ...(bonuses.length > 0 ? { bonusBreakdown: bonuses } : {}),
    });
    if (exceeded) {
      violations.push(
        `Genesis branch '${br.id}' (${br.nameCn}) exceeds cap: ${spent}/${maxPoints} points.`,
      );
    }
  }

  if (unknown.length > 0) {
    violations.push(`Unknown Genesis node ID(s): ${unknown.join(", ")}.`);
  }

  return {
    ok: violations.length === 0,
    totalSpent,
    totalMax,
    unknownNodeIds: [...new Set(unknown)].sort((a, b) => a - b),
    entries,
    violations,
  };
}
