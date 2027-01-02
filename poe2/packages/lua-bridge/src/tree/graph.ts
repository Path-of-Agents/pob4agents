// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { isTruthyEnv, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  buildEntwinedRealitiesJumpMap,
  ENTWINED_REALITIES_NODE_ID,
  extractLuaTableBody,
  findEntwinedRealitiesNativeStats,
  forEachLuaIdBlock,
  parseLuaIntTable,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";
import { readTreeLuaNodes, type TreeLuaNode } from "./nodes.js";
import {
  findTreeLua,
  parseClassSpecsFromLua,
  parseJewelSlotsFromLua,
  type RuntimeClassEntry,
} from "./runtime.js";

export interface TreeGraphGeometryInput {
  readonly groupCoords: ReadonlyMap<number, { readonly x: number; readonly y: number }>;
  readonly orbitRadii: ReadonlyMap<number, number>;
  readonly skillsPerOrbit: ReadonlyMap<number, number>;
  readonly jewelSlotIds?: ReadonlySet<number> | undefined;
  readonly entwinedRealitiesRadius?: number | undefined;
}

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
  readonly entwinedRealitiesJumpTargetsByKeystone?:
    | ReadonlyMap<number, readonly number[]>
    | undefined;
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

/** Clear the in-process parsed `tree.lua` graph cache (called on engine updates and tests). */
export function clearTreeGraphCache(): void {
  treeGraphCache.clear();
}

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
  geometry?: TreeGraphGeometryInput | undefined,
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
  const keystoneNodeIds = new Set<number>();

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
    if (node.isKeystone && node.ascendancyName.length === 0) {
      keystoneNodeIds.add(nodeId);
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

  let entwinedRealitiesJumpTargetsByKeystone: ReadonlyMap<number, readonly number[]> | undefined;
  if (geometry !== undefined && keystoneNodeIds.size > 0) {
    const geomNodes: Array<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly isKeystone: boolean;
      readonly isJewelSocket: boolean;
      readonly isClassStart: boolean;
      readonly isAscendancyStart: boolean;
      readonly isAscendancy: boolean;
      readonly isMastery: boolean;
      readonly isBlighted: boolean;
      readonly isQuestReward: boolean;
      readonly groupId: number;
    }> = [];
    for (const node of nodes) {
      if (node.isOnlyImage) continue;
      const groupId = node.group === null ? -1 : Math.trunc(node.group);
      let x = node.x ?? Number.NaN;
      let y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        const grp = geometry.groupCoords.get(groupId);
        if (grp === undefined) continue;
        const orb = Math.trunc(node.orbit ?? 0);
        const orbIdx = Math.trunc(node.orbitIndex ?? 0);
        const r = geometry.orbitRadii.get(orb) ?? 0;
        const cnt = Math.max(1, geometry.skillsPerOrbit.get(orb) ?? 1);
        const angle = (2 * Math.PI * orbIdx) / cnt;
        x = grp.x + r * Math.sin(angle);
        y = grp.y - r * Math.cos(angle);
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const isAsc = node.ascendancyName.length > 0;
      const isJewelSocket =
        !isAsc &&
        node.name.toLowerCase() !== "charm socket" &&
        (node.isJewelSocket ||
          geometry.jewelSlotIds?.has(node.id) === true ||
          node.name.toLowerCase() === "jewel socket");
      geomNodes.push({
        id: node.id,
        x,
        y,
        isKeystone: node.isKeystone,
        isJewelSocket,
        isClassStart: node.hasClassesStart || node.classStartIndex !== null,
        isAscendancyStart: node.isAscendancyStart,
        isAscendancy: isAsc,
        isMastery: node.isMastery,
        isBlighted: node.isBlighted,
        isQuestReward: node.isQuestReward,
        groupId,
      });
    }
    const jumpMap = buildEntwinedRealitiesJumpMap(geomNodes, geometry.entwinedRealitiesRadius);
    if (jumpMap.size > 0) {
      entwinedRealitiesJumpTargetsByKeystone = jumpMap;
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
    ...(entwinedRealitiesJumpTargetsByKeystone !== undefined
      ? { entwinedRealitiesJumpTargetsByKeystone }
      : {}),
  };
}

const RE_GRAPH_X = /(?:\[\s*"x"\s*\]|\bx\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_GRAPH_Y = /(?:\[\s*"y"\s*\]|\by\b)\s*=\s*(-?\d+(?:\.\d+)?)/;

export interface ParseTreeGraphOptions {
  readonly treeVersion?: string | undefined;
  readonly previewDisabled?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

function resolveGraphEntwinedRadius(
  options?: ParseTreeGraphOptions | undefined,
  nativeStats?: readonly string[] | undefined,
): number {
  const env = options?.env ?? process.env;
  const previewDisabled =
    options?.previewDisabled ?? isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]);
  return resolveEntwinedRealitiesRadius({
    treeVersion: options?.treeVersion,
    previewDisabled,
    nativeStats,
  }).radius;
}

function extractGraphGeometryFromLua(
  treeLuaText: string,
  options?: ParseTreeGraphOptions | undefined,
  nativeStats?: readonly string[] | undefined,
): TreeGraphGeometryInput | undefined {
  const groupsBody = extractLuaTableBody(treeLuaText, "groups", { topLevelReturn: true });
  const constBody = extractLuaTableBody(treeLuaText, "constants", { topLevelReturn: true });
  if (groupsBody === null && constBody === null) {
    return undefined;
  }
  const groupCoords = new Map<number, { readonly x: number; readonly y: number }>();
  if (groupsBody !== null) {
    forEachLuaIdBlock(groupsBody, (id, block) => {
      const xm = RE_GRAPH_X.exec(block);
      const ym = RE_GRAPH_Y.exec(block);
      if (xm?.[1] !== undefined && ym?.[1] !== undefined) {
        groupCoords.set(id, { x: Number.parseFloat(xm[1]), y: Number.parseFloat(ym[1]) });
      }
    });
  }
  const orbitRadii = new Map<number, number>();
  const skillsPerOrbit = new Map<number, number>();
  if (constBody !== null) {
    const radBody = extractLuaTableBody(constBody, "orbitRadii");
    const spoBody = extractLuaTableBody(constBody, "skillsPerOrbit");
    if (radBody !== null) {
      for (const [k, v] of parseLuaIntTable(radBody).entries()) orbitRadii.set(k - 1, v);
    }
    if (spoBody !== null) {
      for (const [k, v] of parseLuaIntTable(spoBody).entries()) skillsPerOrbit.set(k - 1, v);
    }
  }
  const jewelSlotIds = new Set<number>(parseJewelSlotsFromLua(treeLuaText).values());
  const entwinedRealitiesRadius = resolveGraphEntwinedRadius(options, nativeStats);
  return { groupCoords, orbitRadii, skillsPerOrbit, jewelSlotIds, entwinedRealitiesRadius };
}

/**
 * Parse passive-tree graph adjacency, class start nodes, and ascendancy start nodes from PoB2 `tree.lua`.
 *
 * When `options` (or `options.treeVersion`) is omitted, Entwined Realities (`#32905`) resolves strictly
 * from the tree's native `#32905` stat text (defaulting to Medium when absent) without activating the
 * `1_0` preview override. Production callers should pass `options.treeVersion` (as `loadTreeGraphFromTree`
 * does) so `1_0` trees carrying upstream Medium text apply the 1.0.1 Very Large radius consistently.
 */
export function parseTreeGraphFromLua(
  treeLuaText: string,
  options?: ParseTreeGraphOptions | undefined,
): TreeGraphData {
  const nodes = readTreeLuaNodes(treeLuaText);
  const classSpecs = nodes.length > 0 ? parseClassSpecsFromLua(treeLuaText) : [];
  const nativeStats = nodes.length > 0 ? findEntwinedRealitiesNativeStats(nodes) : undefined;
  const geometry =
    nodes.length > 0 ? extractGraphGeometryFromLua(treeLuaText, options, nativeStats) : undefined;
  return buildTreeGraphFromParsedParts(nodes, classSpecs, geometry);
}

export function loadTreeGraphFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
  options?: Omit<ParseTreeGraphOptions, "treeVersion"> | undefined,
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
  const env = options?.env ?? process.env;
  const previewDisabled =
    options?.previewDisabled ?? isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]);
  const cacheKey = `${found.filePath}::${found.version}::${previewDisabled ? "off" : "on"}`;
  const cached = treeGraphCache.get(cacheKey);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    return cached.graph;
  }
  const graph = parseTreeGraphFromLua(fs.readFileSync(found.filePath, "utf8"), {
    treeVersion: found.version,
    previewDisabled,
    env,
  });
  if (graph.validNodeIds.size === 0) {
    return null;
  }
  treeGraphCache.set(cacheKey, { mtimeMs, graph });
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

  const entwinedJumpConnected = new Set<number>();
  if (
    visited.has(ENTWINED_REALITIES_NODE_ID) &&
    graph.entwinedRealitiesJumpTargetsByKeystone !== undefined
  ) {
    for (const [keystoneId, targetIds] of graph.entwinedRealitiesJumpTargetsByKeystone.entries()) {
      if (!visited.has(keystoneId)) {
        continue;
      }
      for (const tid of targetIds) {
        if (reqSet.has(tid) && !visited.has(tid)) {
          entwinedJumpConnected.add(tid);
        }
      }
    }
  }

  const isStandaloneFree = (id: number): boolean =>
    graph.validNodeIds.has(id) &&
    (graph.questRewardNodeIds.has(id) ||
      (graph.freeAllocateNodeIds.has(id) &&
        !graph.ascendancyNodeIds.has(id) &&
        (graph.adjacency.get(id)?.length ?? 0) === 0));

  const droppedNodeIds = [...reqSet]
    .filter((id) => !visited.has(id) && !entwinedJumpConnected.has(id) && !isStandaloneFree(id))
    .sort((a, b) => a - b);

  let standaloneConnected = 0;
  for (const id of reqSet) {
    if (!visited.has(id) && !entwinedJumpConnected.has(id) && isStandaloneFree(id)) {
      standaloneConnected += 1;
    }
  }

  return {
    requestedNodeCount: reqSet.size,
    connectedNodeCount: visited.size + entwinedJumpConnected.size + standaloneConnected,
    disconnectedNodesDropped: droppedNodeIds.length,
    droppedNodeIds,
  };
}
