// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { readTreeLuaNodes, type TreeLuaNode } from "./nodes.js";
import { findTreeLua, parseClassSpecsFromLua, type RuntimeClassEntry } from "./runtime.js";

export interface TreeGraphData {
  readonly validNodeIds: ReadonlySet<number>;
  readonly adjacency: ReadonlyMap<number, readonly number[]>;
  readonly classStartByName: ReadonlyMap<string, readonly number[]>;
  readonly classStartById: ReadonlyMap<number, readonly number[]>;
  readonly ascendancyStartByName: ReadonlyMap<string, readonly number[]>;
  readonly allAscendancyStartIds: ReadonlySet<number>;
  readonly masteryNodeIds: ReadonlySet<number>;
  readonly ascendancyNodeIds: ReadonlySet<number>;
  readonly questRewardNodeIds: ReadonlySet<number>;
  readonly onlyWeaponSetNodeIds: ReadonlySet<number>;
  readonly freeAllocateNodeIds: ReadonlySet<number>;
  readonly hideConnectionNodeIds: ReadonlySet<number>;
}

export interface DisconnectedTreeNodesResult {
  readonly requestedNodeCount: number;
  readonly connectedNodeCount: number;
  readonly disconnectedNodesDropped: number;
  readonly droppedNodeIds: readonly number[];
}

export interface AlternateClassStartBinding {
  readonly socketNodeId: number;
  readonly className: string;
}

export interface FindDisconnectedNodesOptions {
  readonly className?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassName?: string | undefined;
  readonly alternateClassStarts?: readonly AlternateClassStartBinding[] | undefined;
}

interface CachedTreeGraphEntry {
  readonly mtimeMs: number;
  readonly graph: TreeGraphData;
}

const treeGraphCache = new Map<string, CachedTreeGraphEntry>();

function addAdjacencyEdge(adj: Map<number, Set<number>>, a: number, b: number): void {
  if (a === b) {
    return;
  }
  let setA = adj.get(a);
  if (setA === undefined) {
    setA = new Set<number>();
    adj.set(a, setA);
  }
  setA.add(b);
  let setB = adj.get(b);
  if (setB === undefined) {
    setB = new Set<number>();
    adj.set(b, setB);
  }
  setB.add(a);
}

function addMapSetEntry<K>(map: Map<K, Set<number>>, key: K, value: number): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set<number>();
    map.set(key, set);
  }
  set.add(value);
}

function freezeNumberSetMap<K>(src: Map<K, Set<number>>): Map<K, readonly number[]> {
  const out = new Map<K, readonly number[]>();
  for (const [k, s] of src.entries()) {
    out.set(
      k,
      [...s].sort((a, b) => a - b),
    );
  }
  return out;
}

/**
 * Build passive-tree graph adjacency, class start nodes, and ascendancy start nodes from
 * already-parsed `TreeLuaNode[]` and `RuntimeClassEntry[]` without re-scanning Lua text.
 */
export function buildTreeGraphFromParsedParts(
  nodes: readonly TreeLuaNode[],
  classSpecs: readonly RuntimeClassEntry[],
): TreeGraphData {
  const validNodeIds = new Set<number>();
  const adjMut = new Map<number, Set<number>>();
  const classStartByNameMut = new Map<string, Set<number>>();
  const classStartByIdMut = new Map<number, Set<number>>();
  const ascStartByNameMut = new Map<string, Set<number>>();
  const allAscendancyStartIds = new Set<number>();
  const masteryNodeIds = new Set<number>();
  const ascendancyNodeIds = new Set<number>();
  const questRewardNodeIds = new Set<number>();
  const onlyWeaponSetNodeIds = new Set<number>();
  const freeAllocateNodeIds = new Set<number>();
  const hideConnectionNodeIds = new Set<number>();

  const classIdByName = new Map<string, number>();
  if (nodes.length > 0) {
    for (const entry of classSpecs) {
      if (entry.ascendancyName.length === 0) {
        classIdByName.set(entry.className.toLowerCase(), entry.classId);
      }
    }
  }

  const edges: Array<readonly [number, number]> = [];
  const onlyImageIds = new Set<number>();
  for (const node of nodes) {
    const nodeId = node.id;
    validNodeIds.add(nodeId);
    if (node.isOnlyImage) {
      onlyImageIds.add(nodeId);
    }
    for (const neighbor of node.connections) {
      edges.push([nodeId, neighbor]);
    }
    if (node.isMastery) {
      masteryNodeIds.add(nodeId);
    }
    if (node.isQuestReward) {
      questRewardNodeIds.add(nodeId);
    }
    if (node.isOnlyWeaponSet) {
      onlyWeaponSetNodeIds.add(nodeId);
    }
    if (node.isFreeAllocate) {
      freeAllocateNodeIds.add(nodeId);
    }
    if (node.isHideConnection) {
      hideConnectionNodeIds.add(nodeId);
    }
    if (node.ascendancyName.length > 0) {
      ascendancyNodeIds.add(nodeId);
    }
    if (node.isAscendancyStart) {
      allAscendancyStartIds.add(nodeId);
      if (node.ascendancyName.length > 0) {
        addMapSetEntry(ascStartByNameMut, node.ascendancyName.toLowerCase(), nodeId);
      }
    }
    for (const cls of node.classesStart) {
      const clsKey = cls.toLowerCase();
      addMapSetEntry(classStartByNameMut, clsKey, nodeId);
      const mappedId = classIdByName.get(clsKey);
      if (mappedId !== undefined) {
        addMapSetEntry(classStartByIdMut, mappedId, nodeId);
      }
    }
    if (node.classStartIndex !== null && node.classStartIndex >= 0) {
      addMapSetEntry(classStartByIdMut, Math.trunc(node.classStartIndex), nodeId);
    }
  }

  // As the engine's PassiveTree: no link to an image-only node, hidden-connection edge, missing node or itself.
  for (const [a, b] of edges) {
    if (
      validNodeIds.has(b) &&
      !onlyImageIds.has(a) &&
      !onlyImageIds.has(b) &&
      !hideConnectionNodeIds.has(a) &&
      !hideConnectionNodeIds.has(b)
    ) {
      addAdjacencyEdge(adjMut, a, b);
    }
  }

  return {
    validNodeIds,
    adjacency: freezeNumberSetMap(adjMut),
    classStartByName: freezeNumberSetMap(classStartByNameMut),
    classStartById: freezeNumberSetMap(classStartByIdMut),
    ascendancyStartByName: freezeNumberSetMap(ascStartByNameMut),
    allAscendancyStartIds,
    masteryNodeIds,
    ascendancyNodeIds,
    questRewardNodeIds,
    onlyWeaponSetNodeIds,
    freeAllocateNodeIds,
    hideConnectionNodeIds,
  };
}

/**
 * Parse passive-tree graph adjacency, class start nodes, and ascendancy start nodes from PoB2 `tree.lua`.
 */
export function parseTreeGraphFromLua(treeLuaText: string): TreeGraphData {
  const nodes = readTreeLuaNodes(treeLuaText);
  const classSpecs = nodes.length > 0 ? parseClassSpecsFromLua(treeLuaText) : [];
  return buildTreeGraphFromParsedParts(nodes, classSpecs);
}

export function loadTreeGraphFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
): TreeGraphData | null {
  const found = findTreeLua(engineDir, treeVersion);
  if (found === null) {
    return null;
  }
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(found.filePath).mtimeMs;
  } catch {
    return null;
  }
  const cached = treeGraphCache.get(found.filePath);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    return cached.graph;
  }
  const graph = parseTreeGraphFromLua(fs.readFileSync(found.filePath, "utf8"));
  if (graph.validNodeIds.size === 0) {
    return null;
  }
  treeGraphCache.set(found.filePath, { mtimeMs, graph });
  return graph;
}

/**
 * Determine which requested passive node IDs are unreachable from the build's class/ascendancy start
 * (or absent from `graph.validNodeIds`), mirroring PoB2 passive-tree pruning on XML load.
 */
export function findDisconnectedPassiveNodes(
  requestedNodeIds: readonly number[],
  graph: TreeGraphData,
  options: FindDisconnectedNodesOptions = {},
): DisconnectedTreeNodesResult {
  const reqSet = new Set<number>();
  for (const nid of requestedNodeIds) {
    if (Number.isInteger(nid) && nid > 0) {
      reqSet.add(nid);
    }
  }
  if (reqSet.size === 0) {
    return {
      requestedNodeCount: 0,
      connectedNodeCount: 0,
      disconnectedNodesDropped: 0,
      droppedNodeIds: [],
    };
  }

  const seeds = new Set<number>();
  const clsKey = (options.className ?? "").trim().toLowerCase();
  if (clsKey.length > 0) {
    for (const id of graph.classStartByName.get(clsKey) ?? []) {
      seeds.add(id);
    }
  }
  if (seeds.size === 0 && options.classId !== undefined) {
    for (const id of graph.classStartById.get(options.classId) ?? []) {
      seeds.add(id);
    }
  }
  if (seeds.size === 0) {
    return {
      requestedNodeCount: reqSet.size,
      connectedNodeCount: reqSet.size,
      disconnectedNodesDropped: 0,
      droppedNodeIds: [],
    };
  }

  const ascKey = (options.ascendClassName ?? "").trim().toLowerCase();
  if (ascKey.length > 0 && ascKey !== "none") {
    for (const id of graph.ascendancyStartByName.get(ascKey) ?? []) {
      seeds.add(id);
    }
  } else {
    for (const id of graph.allAscendancyStartIds) {
      if (reqSet.has(id)) {
        seeds.add(id);
      }
    }
  }

  const allowed = new Set<number>(seeds);
  for (const nid of reqSet) {
    if (graph.validNodeIds.has(nid)) {
      allowed.add(nid);
    }
  }

  let activeAlts: Array<{ readonly socketNodeId: number; readonly startIds: readonly number[] }> =
    [];
  for (const binding of options.alternateClassStarts ?? []) {
    if (!reqSet.has(binding.socketNodeId)) {
      continue;
    }
    const startIds = graph.classStartByName.get(binding.className.trim().toLowerCase());
    if (startIds !== undefined && startIds.length > 0) {
      activeAlts.push({ socketNodeId: binding.socketNodeId, startIds });
    }
  }

  const runBfs = (startSeeds: ReadonlySet<number>): Set<number> => {
    const visited = new Set<number>(startSeeds);
    const queue: number[] = [...startSeeds];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head];
      head += 1;
      if (cur === undefined) {
        continue;
      }
      for (const next of graph.adjacency.get(cur) ?? []) {
        if (allowed.has(next) && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return visited;
  };

  let visited: Set<number>;
  for (;;) {
    const effectiveSeeds = new Set<number>(seeds);
    for (const alt of activeAlts) {
      for (const sid of alt.startIds) {
        effectiveSeeds.add(sid);
      }
    }
    visited = runBfs(effectiveSeeds);
    if (activeAlts.length === 0) {
      break;
    }
    const nextAlts = activeAlts.filter((alt) => visited.has(alt.socketNodeId));
    if (nextAlts.length === activeAlts.length) {
      break;
    }
    activeAlts = nextAlts;
  }

  const isStandaloneFree = (id: number): boolean =>
    graph.validNodeIds.has(id) &&
    (graph.questRewardNodeIds.has(id) ||
      (graph.freeAllocateNodeIds.has(id) &&
        !graph.ascendancyNodeIds.has(id) &&
        (graph.adjacency.get(id)?.length ?? 0) === 0));

  const droppedNodeIds = [...reqSet]
    .filter((id) => !visited.has(id) && !isStandaloneFree(id))
    .sort((a, b) => a - b);

  let standaloneConnected = 0;
  for (const id of reqSet) {
    if (!visited.has(id) && isStandaloneFree(id)) {
      standaloneConnected += 1;
    }
  }

  return {
    requestedNodeCount: reqSet.size,
    connectedNodeCount: visited.size + standaloneConnected,
    disconnectedNodesDropped: droppedNodeIds.length,
    droppedNodeIds,
  };
}
