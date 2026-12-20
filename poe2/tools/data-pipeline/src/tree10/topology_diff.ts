// SPDX-License-Identifier: GPL-3.0-only
import {
  isLuaTable,
  type LuaTableValue,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  parseLuaReturnTable,
} from "../lua/lua_reader.js";

export interface TreeTopologyNodeRef {
  readonly id: number;
  readonly name: string;
  readonly stringId: string;
  readonly ascendancyName: string;
  readonly isQuestReward: boolean;
  readonly isOnlyWeaponSet: boolean;
  readonly isHideConnection: boolean;
  readonly isFreeAllocate: boolean;
}

export interface TreeTopologyFlagChange {
  readonly id: number;
  readonly name: string;
  readonly field: "isQuestReward" | "isOnlyWeaponSet" | "isHideConnection" | "isFreeAllocate";
  readonly before: boolean;
  readonly after: boolean;
}

export interface TreeTopologyCounts {
  readonly nodes: number;
  readonly edges: number;
  readonly questRewardNodes: number;
  readonly onlyWeaponSetNodes: number;
  readonly hideConnectionNodes: number;
  readonly freeAllocateNodes: number;
  readonly withStringId: number;
  readonly notables: number;
  readonly keystones: number;
  readonly jewelSockets: number;
  readonly containJewelSocket: number;
  readonly ascendancyStarts: number;
}

export interface TreeTopologyDiff {
  readonly baselineCounts: TreeTopologyCounts;
  readonly candidateCounts: TreeTopologyCounts;
  readonly addedNodes: readonly TreeTopologyNodeRef[];
  readonly removedNodes: readonly TreeTopologyNodeRef[];
  readonly addedEdges: readonly (readonly [number, number])[];
  readonly removedEdges: readonly (readonly [number, number])[];
  readonly flagChanges: readonly TreeTopologyFlagChange[];
}

interface ParsedTopologySnapshot {
  readonly nodes: ReadonlyMap<number, TreeTopologyNodeRef>;
  readonly edges: ReadonlyMap<string, readonly [number, number]>;
  readonly counts: TreeTopologyCounts;
}

function readConnections(raw: LuaValue | undefined): number[] {
  if (!isLuaTable(raw)) return [];
  const out: number[] = [];
  const items: LuaValue[] = [
    ...raw.array,
    ...Object.keys(raw.entries)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => raw.entries[k] ?? null),
  ];
  for (const item of items) {
    if (!isLuaTable(item)) continue;
    const id = luaNumber(item.entries.id);
    if (id !== undefined && Number.isInteger(id) && id > 0) {
      out.push(id);
    }
  }
  return out;
}

function parseSnapshotFromLuaTable(root: LuaTableValue): ParsedTopologySnapshot {
  const nodesTable = isLuaTable(root.entries.nodes) ? root.entries.nodes : null;
  const nodes = new Map<number, TreeTopologyNodeRef>();
  const rawEdges: Array<readonly [number, number]> = [];
  const onlyImageIds = new Set<number>();

  let questRewardNodes = 0;
  let onlyWeaponSetNodes = 0;
  let hideConnectionNodes = 0;
  let freeAllocateNodes = 0;
  let withStringId = 0;
  let notables = 0;
  let keystones = 0;
  let jewelSockets = 0;
  let containJewelSocket = 0;
  let ascendancyStarts = 0;

  if (nodesTable !== null) {
    for (const [rawId, val] of Object.entries(nodesTable.entries)) {
      if (!/^\d+$/.test(rawId) || !isLuaTable(val)) continue;
      const id = Number.parseInt(rawId, 10);
      const e = val.entries;
      const isOnlyImage = luaBoolean(e.isOnlyImage) === true;
      if (isOnlyImage) onlyImageIds.add(id);

      const isQuestReward = luaBoolean(e.isQuestReward) === true;
      const isOnlyWeaponSet = luaBoolean(e.isOnlyWeaponSet) === true;
      const isHideConnection = luaBoolean(e.isHideConnection) === true;
      const isFreeAllocate = luaBoolean(e.isFreeAllocate) === true;
      const stringId = (luaString(e.stringId) ?? "").trim();

      if (isQuestReward) questRewardNodes += 1;
      if (isOnlyWeaponSet) onlyWeaponSetNodes += 1;
      if (isHideConnection) hideConnectionNodes += 1;
      if (isFreeAllocate) freeAllocateNodes += 1;
      if (stringId.length > 0) withStringId += 1;
      if (luaBoolean(e.isNotable) === true) notables += 1;
      if (luaBoolean(e.isKeystone) === true) keystones += 1;
      if (luaBoolean(e.isJewelSocket) === true) jewelSockets += 1;
      if (luaBoolean(e.containJewelSocket) === true) containJewelSocket += 1;
      if (luaBoolean(e.isAscendancyStart) === true) ascendancyStarts += 1;

      nodes.set(id, {
        id,
        name: (luaString(e.name) ?? "").trim(),
        stringId,
        ascendancyName: (luaString(e.ascendancyName) ?? "").trim(),
        isQuestReward,
        isOnlyWeaponSet,
        isHideConnection,
        isFreeAllocate,
      });

      for (const nb of readConnections(e.connections)) {
        rawEdges.push([id, nb]);
      }
    }
  }

  const edges = new Map<string, readonly [number, number]>();
  for (const [a, b] of rawEdges) {
    if (a === b || !nodes.has(a) || !nodes.has(b) || onlyImageIds.has(a) || onlyImageIds.has(b)) {
      continue;
    }
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}-${hi}`;
    if (!edges.has(key)) {
      edges.set(key, [lo, hi]);
    }
  }

  return {
    nodes,
    edges,
    counts: {
      nodes: nodes.size,
      edges: edges.size,
      questRewardNodes,
      onlyWeaponSetNodes,
      hideConnectionNodes,
      freeAllocateNodes,
      withStringId,
      notables,
      keystones,
      jewelSockets,
      containJewelSocket,
      ascendancyStarts,
    },
  };
}

/**
 * Compute deterministic passive tree topology diff (nodes, undirected edges, and dual-ABI flags)
 * between two PoB2 `tree.lua` sources. Reusable by both `sync_upstream_tree` and upstream Canary.
 */
export function diffTreeLuaTopology(
  baselineLuaText: string,
  candidateLuaText: string,
): TreeTopologyDiff {
  const base = parseSnapshotFromLuaTable(parseLuaReturnTable(baselineLuaText));
  const cand = parseSnapshotFromLuaTable(parseLuaReturnTable(candidateLuaText));

  const addedNodes: TreeTopologyNodeRef[] = [];
  const removedNodes: TreeTopologyNodeRef[] = [];
  const flagChanges: TreeTopologyFlagChange[] = [];

  for (const [id, node] of cand.nodes) {
    const prev = base.nodes.get(id);
    if (prev === undefined) {
      addedNodes.push(node);
      continue;
    }
    for (const field of [
      "isQuestReward",
      "isOnlyWeaponSet",
      "isHideConnection",
      "isFreeAllocate",
    ] as const) {
      if (prev[field] !== node[field]) {
        flagChanges.push({
          id,
          name: node.name,
          field,
          before: prev[field],
          after: node[field],
        });
      }
    }
  }
  for (const [id, node] of base.nodes) {
    if (!cand.nodes.has(id)) {
      removedNodes.push(node);
    }
  }

  const addedEdges: Array<readonly [number, number]> = [];
  const removedEdges: Array<readonly [number, number]> = [];
  for (const [k, edge] of cand.edges) {
    if (!base.edges.has(k)) addedEdges.push(edge);
  }
  for (const [k, edge] of base.edges) {
    if (!cand.edges.has(k)) removedEdges.push(edge);
  }

  const sortEdge = (a: readonly [number, number], b: readonly [number, number]): number =>
    a[0] - b[0] || a[1] - b[1];
  addedNodes.sort((a, b) => a.id - b.id);
  removedNodes.sort((a, b) => a.id - b.id);
  addedEdges.sort(sortEdge);
  removedEdges.sort(sortEdge);
  flagChanges.sort((a, b) => a.id - b.id || a.field.localeCompare(b.field));

  return {
    baselineCounts: base.counts,
    candidateCounts: cand.counts,
    addedNodes,
    removedNodes,
    addedEdges,
    removedEdges,
    flagChanges,
  };
}

export function formatTopologyDiffSummary(diff: TreeTopologyDiff): string {
  const c = diff.candidateCounts;
  return [
    `nodes=${diff.baselineCounts.nodes}->${c.nodes} (+${diff.addedNodes.length}/-${diff.removedNodes.length})`,
    `edges=${diff.baselineCounts.edges}->${c.edges} (+${diff.addedEdges.length}/-${diff.removedEdges.length})`,
    `quest=${c.questRewardNodes} onlyWs=${c.onlyWeaponSetNodes} hideConn=${c.hideConnectionNodes} freeAlloc=${c.freeAllocateNodes} stringId=${c.withStringId}`,
  ].join(" | ");
}
