// SPDX-License-Identifier: GPL-3.0-only
import { roundTo } from "../worker_adapter.js";
import {
  findNodesInRadius,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  type TopologyNode,
} from "./topology.js";
import type { SpecialJewelFamily } from "./trade_descriptor.js";

export interface JewelOverlapHotspot {
  readonly socketNodeIds: readonly number[];
  readonly overlapCount: number;
  readonly radiusTier: string;
  readonly allocatedNodeCount: number;
  readonly allocatedNotableCount: number;
  readonly allocatedNotableNames: readonly string[];
  readonly unallocatedNotableCount: number;
  readonly unallocatedNotableNames: readonly string[];
  readonly allocatedSocketCount: number;
}

const DEFAULT_MAX_OVERLAP_HOTSPOTS = 5;
const MAX_HOTSPOT_NOTABLE_NAMES = 6;
const PATH_PENALTY_PER_HOP = 0.18;
const UNREACHABLE_PATH_MULTIPLIER = 0.1;

/**
 * Penalize Stage-1 socket scores by shortest-path hop cost from the current allocated tree
 * so allocated (`pathCost === 0`) and on-path sockets outrank distant high-density cluster sockets.
 */
export function applySocketPathPenalty(
  baseScore: number,
  pathCost: number | null,
  hasAllocatedTree: boolean,
): number {
  if (baseScore <= 0) {
    return 0;
  }
  if (!hasAllocatedTree) {
    return roundTo(baseScore, 2);
  }
  if (pathCost === null) {
    return roundTo(baseScore * UNREACHABLE_PATH_MULTIPLIER, 2);
  }
  if (pathCost <= 0) {
    return roundTo(baseScore, 2);
  }
  return roundTo(baseScore / (1 + PATH_PENALTY_PER_HOP * pathCost), 2);
}

/**
 * Select Stage-2 draft indices with a per-family guaranteed floor before filling remaining
 * `topStage2` slots by overall Stage-1 score, preventing one family from starving others.
 */
export function selectStage2Indices<
  T extends { readonly jewelFamily: SpecialJewelFamily; readonly probeNodeIds: readonly number[] },
>(drafts: readonly T[], topStage2: number): Set<number> {
  const budget = Math.max(1, Math.trunc(topStage2));
  const byFamily = new Map<SpecialJewelFamily, number[]>();
  const eligibleOrder: number[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    if (draft === undefined || draft.probeNodeIds.length === 0) {
      continue;
    }
    eligibleOrder.push(i);
    const list = byFamily.get(draft.jewelFamily);
    if (list === undefined) {
      byFamily.set(draft.jewelFamily, [i]);
    } else {
      list.push(i);
    }
  }

  const selected = new Set<number>();
  if (byFamily.size === 0) {
    return selected;
  }

  const floorPerFamily = Math.max(1, Math.min(2, Math.floor(budget / byFamily.size)));
  for (let round = 0; round < floorPerFamily && selected.size < budget; round += 1) {
    for (const indices of byFamily.values()) {
      if (selected.size >= budget) break;
      const idx = indices[round];
      if (idx !== undefined) {
        selected.add(idx);
      }
    }
  }

  for (const idx of eligibleOrder) {
    if (selected.size >= budget) break;
    selected.add(idx);
  }
  return selected;
}

/**
 * Bound final candidate output size on large (e.g. 60-socket) trees while preserving
 * all Stage-2 evaluated rows and at least one top candidate per represented family.
 */
export function selectBoundedCandidates<
  T extends { readonly jewelFamily: SpecialJewelFamily; readonly evaluatedInStage2: boolean },
>(sortedCandidates: readonly T[], maxCandidates: number): T[] {
  const cap = Math.max(1, Math.trunc(maxCandidates));
  if (sortedCandidates.length <= cap) {
    return [...sortedCandidates];
  }
  const keepIndices = new Set<number>();
  const seenFamilies = new Set<SpecialJewelFamily>();

  for (let i = 0; i < sortedCandidates.length; i += 1) {
    const row = sortedCandidates[i];
    if (row === undefined) continue;
    if (row.evaluatedInStage2) {
      keepIndices.add(i);
      seenFamilies.add(row.jewelFamily);
    }
  }
  for (let i = 0; i < sortedCandidates.length; i += 1) {
    const row = sortedCandidates[i];
    if (row === undefined || seenFamilies.has(row.jewelFamily)) continue;
    keepIndices.add(i);
    seenFamilies.add(row.jewelFamily);
  }
  for (let i = 0; i < sortedCandidates.length && keepIndices.size < cap; i += 1) {
    keepIndices.add(i);
  }

  return [...keepIndices]
    .sort((a, b) => a - b)
    .map((idx) => sortedCandidates[idx])
    .filter((row): row is T => row !== undefined);
}

function compareSocketIdLists(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/**
 * Compute Top-N multi-circle jewel overlap hotspots (`>= 2` sockets covering the same
 * Normal/Notable passives) using dynamic `topology.jewelSockets` and runtime jewel radii.
 */
export function computeOverlapHotspots(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  radiusTier: string,
  maxHotspots = DEFAULT_MAX_OVERLAP_HOTSPOTS,
): JewelOverlapHotspot[] {
  if (topology.jewelSockets.length < 2 || maxHotspots <= 0) {
    return [];
  }
  const radSpec = resolveJewelRadius(topology, radiusTier);
  const nodeToSockets = new Map<number, number[]>();
  const nodeById = new Map<number, TopologyNode>();

  for (const sock of topology.jewelSockets) {
    const inRad = findNodesInRadius(topology, sock.x, sock.y, radSpec.outer, radSpec.inner);
    for (const nd of inRad) {
      if (
        nd.isJewelSocket ||
        nd.isKeystone ||
        nd.isClassStart ||
        nd.isAscendancy ||
        nd.isAscendancyStart
      ) {
        continue;
      }
      nodeById.set(nd.nodeId, nd);
      const list = nodeToSockets.get(nd.nodeId);
      if (list === undefined) {
        nodeToSockets.set(nd.nodeId, [sock.nodeId]);
      } else {
        list.push(sock.nodeId);
      }
    }
  }

  const groups = new Map<
    string,
    {
      readonly socketNodeIds: readonly number[];
      allocatedNodeCount: number;
      allocatedNotableNames: string[];
      unallocatedNotableNames: string[];
    }
  >();

  for (const [nodeId, rawSocks] of nodeToSockets.entries()) {
    if (rawSocks.length < 2) continue;
    const nd = nodeById.get(nodeId);
    if (nd === undefined) continue;
    const sortedSocks = [...rawSocks].sort((a, b) => a - b);
    const key = sortedSocks.join(",");
    let grp = groups.get(key);
    if (grp === undefined) {
      grp = {
        socketNodeIds: sortedSocks,
        allocatedNodeCount: 0,
        allocatedNotableNames: [],
        unallocatedNotableNames: [],
      };
      groups.set(key, grp);
    }
    const isAllocated = allocatedIds.has(nodeId);
    if (isAllocated) {
      grp.allocatedNodeCount += 1;
    }
    if (nd.isNotable) {
      const label = nd.name || String(nd.nodeId);
      if (isAllocated) {
        grp.allocatedNotableNames.push(label);
      } else {
        grp.unallocatedNotableNames.push(label);
      }
    }
  }

  const hotspots: JewelOverlapHotspot[] = [];
  for (const grp of groups.values()) {
    if (grp.allocatedNodeCount === 0 && grp.unallocatedNotableNames.length === 0) {
      continue;
    }
    grp.allocatedNotableNames.sort();
    grp.unallocatedNotableNames.sort();
    const allocatedSocketCount = grp.socketNodeIds.filter((sid) => allocatedIds.has(sid)).length;
    hotspots.push({
      socketNodeIds: grp.socketNodeIds,
      overlapCount: grp.socketNodeIds.length,
      radiusTier,
      allocatedNodeCount: grp.allocatedNodeCount,
      allocatedNotableCount: grp.allocatedNotableNames.length,
      allocatedNotableNames: grp.allocatedNotableNames.slice(0, MAX_HOTSPOT_NOTABLE_NAMES),
      unallocatedNotableCount: grp.unallocatedNotableNames.length,
      unallocatedNotableNames: grp.unallocatedNotableNames.slice(0, MAX_HOTSPOT_NOTABLE_NAMES),
      allocatedSocketCount,
    });
  }

  hotspots.sort(
    (a, b) =>
      b.overlapCount - a.overlapCount ||
      b.allocatedNotableCount - a.allocatedNotableCount ||
      b.allocatedNodeCount - a.allocatedNodeCount ||
      b.unallocatedNotableCount - a.unallocatedNotableCount ||
      b.allocatedSocketCount - a.allocatedSocketCount ||
      compareSocketIdLists(a.socketNodeIds, b.socketNodeIds),
  );
  return hotspots.slice(0, Math.max(0, Math.trunc(maxHotspots)));
}
