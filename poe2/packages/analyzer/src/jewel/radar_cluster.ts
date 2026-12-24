// SPDX-License-Identifier: GPL-3.0-only
import { roundTo } from "../worker_adapter.js";
import type { SocketOccupancySummary } from "./socket_occupancy.js";
import {
  findNodesInRadius,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  type TopologyNode,
} from "./topology.js";
import {
  buildSecurableJewelDescriptor,
  type JewelTradeQueryDescriptor,
  type SpecialJewelFamily,
} from "./trade_descriptor.js";

export interface Stage1Draft {
  readonly jewelFamily: SpecialJewelFamily;
  readonly socketNodeId: number | null;
  readonly allocated?: boolean | undefined;
  readonly occupied?: boolean | undefined;
  readonly equippedJewelName?: string | undefined;
  readonly overwriteWarning?: string | undefined;
  readonly pathCost?: number | null | undefined;
  readonly anchorName?: string | undefined;
  readonly radiusTier?: string | undefined;
  readonly prefilterScore: number;
  readonly affectedNodeCount: number;
  readonly allocatedInRadiusCount: number;
  readonly unallocatedNotablesInRadius: readonly string[];
  readonly probeNodeIds: readonly number[];
  readonly pathHopsFromStart?: number | undefined;
  readonly notes: string;
  readonly tradeQuery: JewelTradeQueryDescriptor;
}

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
export const UNIQUE_FAMILY_NAME_NEEDLES: ReadonlyArray<readonly [SpecialJewelFamily, string]> = [
  ["Split Personality", "split personality"],
  ["Against the Darkness", "against the darkness"],
  ["Controlled Metamorphosis", "controlled metamorphosis"],
  ["From Nothing", "from nothing"],
  ["Megalomaniac", "megalomaniac"],
  ["Prism of Belief", "prism of belief"],
  ["Heart of the Well", "heart of the well"],
  ["Flesh Crucible", "flesh crucible"],
  ["Voices", "voices"],
];

export function matchEquippedUniqueFamily(
  equippedName: string | undefined,
): SpecialJewelFamily | null {
  if (equippedName === undefined || equippedName.length === 0) {
    return null;
  }
  const low = equippedName.toLowerCase();
  for (const [family, needle] of UNIQUE_FAMILY_NAME_NEEDLES) {
    if (low.includes(needle)) {
      return family;
    }
  }
  return null;
}

export function buildOccupancyMeta(
  family: SpecialJewelFamily,
  socketNodeId: number,
  occupancy: SocketOccupancySummary | null,
  skippedDuplicates: string[],
): {
  readonly skip: boolean;
  readonly occupied?: boolean | undefined;
  readonly equippedJewelName?: string | undefined;
  readonly overwriteWarning?: string | undefined;
} {
  if (occupancy === null || !occupancy.occupiedSocketIds.has(socketNodeId)) {
    return { skip: false };
  }
  const equippedJewelName = occupancy.occupiedSocketNames.get(socketNodeId);
  const equippedFamily = matchEquippedUniqueFamily(equippedJewelName);
  if (
    (equippedFamily !== null && equippedFamily === family) ||
    (family === "Split Personality" && occupancy.splitPersonalitySocketIds.has(socketNodeId))
  ) {
    skippedDuplicates.push(
      `Skipped duplicate ${family} recommendation at socket #${socketNodeId} (${equippedJewelName ?? family} is already equipped there).`,
    );
    return { skip: true };
  }
  const label = equippedJewelName ?? "an existing jewel";
  return {
    skip: false,
    occupied: true,
    ...(equippedJewelName !== undefined ? { equippedJewelName } : {}),
    overwriteWarning: `Socket #${socketNodeId} already holds '${label}'; equipping ${family} here replaces it (compare net delta vs current jewel, not as an empty socket).`,
  };
}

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
  const budget = Number.isFinite(topStage2) ? Math.max(1, Math.trunc(topStage2)) : 12;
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
  const cap = Number.isFinite(maxCandidates) ? Math.max(1, Math.trunc(maxCandidates)) : 24;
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
  lockedNodeIds?: ReadonlySet<number>,
): JewelOverlapHotspot[] {
  const limit = Number.isFinite(maxHotspots)
    ? Math.max(0, Math.trunc(maxHotspots))
    : DEFAULT_MAX_OVERLAP_HOTSPOTS;
  if (topology.jewelSockets.length < 2 || limit <= 0) {
    return [];
  }
  const radSpec = resolveJewelRadius(topology, radiusTier);
  const nodeToSockets = new Map<number, number[]>();
  const nodeById = new Map<number, TopologyNode>();

  for (const sock of topology.jewelSockets) {
    if (sock.noRadius === true) continue;
    const inRad = findNodesInRadius(
      topology,
      sock.x,
      sock.y,
      radSpec.outer,
      radSpec.inner,
      lockedNodeIds,
    );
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
  return hotspots.slice(0, limit);
}

export function prefilterGlobalAndKeystoneJewels(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  families: ReadonlySet<SpecialJewelFamily>,
  mainSkillName: string,
  drafts: Stage1Draft[],
  lockedNodeIds?: ReadonlySet<number>,
  preferredSocketId?: number | null,
): void {
  const firstSocketId =
    preferredSocketId !== undefined
      ? preferredSocketId
      : (topology.jewelSockets.find((s) => s.noRadius !== true)?.nodeId ??
        topology.jewelSockets[0]?.nodeId ??
        null);

  if (families.has("From Nothing")) {
    const ksRadius = resolveJewelRadius(topology, "small").outer;
    for (const ks of topology.keystones) {
      const near = findNodesInRadius(topology, ks.x, ks.y, ksRadius, 0, lockedNodeIds);
      const unallocNotables = near.filter((n) => n.isNotable && !allocatedIds.has(n.nodeId));
      if (unallocNotables.length === 0) continue;
      const ksHash = ks.hash ?? String(ks.nodeId);
      const anchorName = ks.name || `Keystone #${ks.nodeId}`;
      drafts.push({
        jewelFamily: "From Nothing",
        socketNodeId: firstSocketId,
        anchorName,
        radiusTier: "small",
        prefilterScore: roundTo(unallocNotables.length * 4.5, 2),
        affectedNodeCount: near.length,
        allocatedInRadiusCount: near.filter((n) => allocatedIds.has(n.nodeId)).length,
        unallocatedNotablesInRadius: unallocNotables
          .slice(0, 6)
          .map((n) => n.name || String(n.nodeId)),
        probeNodeIds: unallocNotables.slice(0, 3).map((n) => n.nodeId),
        notes: `From Nothing (${ks.name || ks.nodeId}) unlocks ${unallocNotables.length} disconnected notable(s) without pathing.`,
        tradeQuery: buildSecurableJewelDescriptor({
          jewelFamily: "From Nothing",
          jewelKind: "from_nothing",
          uniqueName: "From Nothing",
          baseType: "Diamond",
          socketNodeId: firstSocketId,
          anchorName,
          keystoneHash: ksHash,
          statMatchMode: "and",
          queryMode: "special_builder",
          statFilters: [
            {
              id: `explicit.stat_2422708892|${ksHash}`,
              label: `Passives in radius of ${ks.name || ks.nodeId} can be Allocated without being connected`,
            },
          ],
        }),
      });
    }
  }

  if (families.has("Megalomaniac")) {
    const unallocNotables: TopologyNode[] = [];
    for (const node of topology.nodes.values()) {
      if (
        node.isNotable &&
        !node.isAscendancy &&
        !allocatedIds.has(node.nodeId) &&
        !lockedNodeIds?.has(node.nodeId)
      ) {
        unallocNotables.push(node);
      }
    }
    const sampleNotables = unallocNotables.slice(0, 6);
    if (sampleNotables.length > 0) {
      const top3 = sampleNotables.slice(0, 3);
      const hashes = top3.map((n) => n.hash ?? String(n.nodeId));
      drafts.push({
        jewelFamily: "Megalomaniac",
        socketNodeId: firstSocketId,
        prefilterScore: roundTo(sampleNotables.length * 3.0, 2),
        affectedNodeCount: sampleNotables.length,
        allocatedInRadiusCount: 0,
        unallocatedNotablesInRadius: sampleNotables.map((n) => n.name || String(n.nodeId)),
        probeNodeIds: top3.map((n) => n.nodeId),
        notes:
          "Megalomaniac queries strictly use `explicit.stat_2954116742|<notableHash>` (`explicit` domain, NEVER `enchant`!).",
        tradeQuery: buildSecurableJewelDescriptor({
          jewelFamily: "Megalomaniac",
          jewelKind: "megalomaniac",
          uniqueName: "Megalomaniac",
          baseType: "Diamond",
          socketNodeId: firstSocketId,
          statMatchMode: "count",
          minMatch: Math.min(2, hashes.length),
          notableHashes: hashes,
          queryMode: "special_builder",
          statFilters: top3.map((n) => ({
            id: `explicit.stat_2954116742|${n.hash ?? String(n.nodeId)}`,
            label: `Allocates ${n.name || n.nodeId} (explicit domain)`,
          })),
        }),
      });
    }
  }

  if (families.has("Prism of Belief")) {
    drafts.push({
      jewelFamily: "Prism of Belief",
      socketNodeId: firstSocketId,
      anchorName: mainSkillName,
      prefilterScore: 18.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes: `Prism of Belief (+1..+3 to Level of all ${mainSkillName} Skills) directly scales main skill gem level.`,
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Prism of Belief",
        jewelKind: "prism_of_belief",
        uniqueName: "Prism of Belief",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        anchorName: mainSkillName,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Heart of the Well")) {
    drafts.push({
      jewelFamily: "Heart of the Well",
      socketNodeId: firstSocketId,
      prefilterScore: 14.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes:
        "Heart of the Well provides multi-mod synergy combinations evaluated in any open jewel socket.",
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Heart of the Well",
        jewelKind: "heart_of_the_well",
        uniqueName: "Heart of the Well",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Flesh Crucible")) {
    drafts.push({
      jewelFamily: "Flesh Crucible",
      socketNodeId: firstSocketId,
      prefilterScore: 11.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes:
        "Flesh Crucible grants a Keystone directly in a jewel socket; verify downside before equipping.",
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Flesh Crucible",
        jewelKind: "flesh_crucible",
        uniqueName: "Flesh Crucible",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Voices")) {
    drafts.push({
      jewelFamily: "Voices",
      socketNodeId: firstSocketId,
      prefilterScore: 8.0,
      affectedNodeCount: topology.jewelSockets.length,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes: `Voices multi-socket expansion audited against ${topology.jewelSockets.length} dynamically discovered runtime jewel socket(s).`,
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Voices",
        jewelKind: "voices",
        uniqueName: "Voices",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }
}
