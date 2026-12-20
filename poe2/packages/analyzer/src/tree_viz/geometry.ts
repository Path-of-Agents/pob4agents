// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { extractLuaTableBody, forEachLuaIdBlock, parseLuaIntTable } from "@pob4agents/game-data";
import {
  type LoadBundledTreeLuaOptions,
  loadBundledOrEngineTreeLua,
  parseJewelSlotsFromLua,
  readTreeLuaNodes,
  resolveSwitchableNodeFields,
  type TreeNodeSwitchContext,
} from "@pob4agents/lua-bridge";
import { JEWEL_RADIUS_SIZES, parseJewelRadiiFromLua, resolveJewelRadius } from "../jewel/radii.js";
import { loadTreeVizCnDictionary, type TreeVizCnDictionary } from "./cn_l10n.js";
import {
  MAIN_TREE_DEFAULT_BOUNDS,
  MAIN_TREE_MAX_RADIUS,
  type TreeVizArc,
  type TreeVizAscendancyIsland,
  type TreeVizBaseMap,
  type TreeVizEdge,
  type TreeVizNode,
  type TreeVizNodeKind,
  type TreeVizViewportBounds,
} from "./types.js";

/** Sentinel orbit value found on 232 edges in PoE2 1.0 `tree_1_0.lua.gz` — always renders as a straight line. */
export const ORBIT_STRAIGHT_SENTINEL = 2_147_483_647;

const RE_X = /(?:\[\s*"x"\s*\]|\bx\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_Y = /(?:\[\s*"y"\s*\]|\by\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_CONN_ENTRY = /\{[^{}]*\}/g;
const RE_CONN_ID = /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*(\d+)/;
const RE_CONN_ORBIT = /(?:\[\s*"orbit"\s*\]|\borbit\b)\s*=\s*(-?\d+)/;

/**
 * Exact PoB2 `PassiveTree.lua` (`BuildConnector`) short-arc geometry.
 * Returns `undefined` (degrading safely to a straight connector) for:
 * - `orbit === 0` or `orbit === ORBIT_STRAIGHT_SENTINEL` (2147483647)
 * - out-of-bounds `|orbit| >= orbitRadii.length` or `r <= 0`
 * - coincident endpoints (`dist <= 1e-6`) or chord exceeding diameter (`dist >= 2 * r`).
 */
export function computeConnectorArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  orbit: number,
  orbitRadii: readonly number[],
): TreeVizArc | undefined {
  if (!Number.isInteger(orbit) || orbit === 0 || orbit === ORBIT_STRAIGHT_SENTINEL) {
    return undefined;
  }
  const absOrbit = Math.abs(orbit);
  if (absOrbit >= orbitRadii.length) {
    return undefined;
  }
  const r = orbitRadii[absOrbit];
  if (r === undefined || !Number.isFinite(r) || r <= 0) {
    return undefined;
  }

  const dx = x2 - x1;
  const dy = y2 - y1;
  const distSq = dx * dx + dy * dy;
  const dist = Math.sqrt(distSq);
  if (dist <= 1e-6 || dist >= r * 2) {
    return undefined;
  }

  const radicand = r * r - distSq / 4;
  if (radicand < 0) {
    return undefined;
  }
  const perp = Math.sqrt(radicand) * (orbit > 0 ? 1 : -1);
  const cx = x1 + dx / 2 + perp * (dy / dist);
  const cy = y1 + dy / 2 - perp * (dx / dist);

  let angle1 = Math.atan2(y1 - cy, x1 - cx);
  let angle2 = Math.atan2(y2 - cy, x2 - cx);
  if (angle1 > angle2) {
    const tmp = angle1;
    angle1 = angle2;
    angle2 = tmp;
  }
  let arcAngle = angle2 - angle1;
  if (arcAngle >= Math.PI) {
    const tmp = angle1;
    angle1 = angle2;
    angle2 = tmp;
    arcAngle = Math.PI * 2 - arcAngle;
  }
  const endAngle = angle1 + arcAngle;

  return {
    cx,
    cy,
    radius: r,
    startAngle: angle1,
    endAngle,
    startX: cx + r * Math.cos(angle1),
    startY: cy + r * Math.sin(angle1),
    endX: cx + r * Math.cos(endAngle),
    endY: cy + r * Math.sin(endAngle),
  };
}

function extractGroupCoords(
  treeLuaText: string,
): Map<number, { readonly x: number; readonly y: number }> {
  const groupsBody = extractLuaTableBody(treeLuaText, "groups", { topLevelReturn: true });
  const coords = new Map<number, { readonly x: number; readonly y: number }>();
  if (groupsBody === null) return coords;
  forEachLuaIdBlock(groupsBody, (id, block) => {
    const xm = RE_X.exec(block);
    const ym = RE_Y.exec(block);
    if (xm?.[1] !== undefined && ym?.[1] !== undefined) {
      coords.set(id, {
        x: Number.parseFloat(xm[1]),
        y: Number.parseFloat(ym[1]),
      });
    }
  });
  return coords;
}

function extractOrbitTables(treeLuaText: string): {
  readonly orbitRadii: readonly number[];
  readonly skillsPerOrbit: readonly number[];
} {
  const constBody = extractLuaTableBody(treeLuaText, "constants", { topLevelReturn: true });
  if (constBody === null) {
    return { orbitRadii: [], skillsPerOrbit: [] };
  }
  const radBody = extractLuaTableBody(constBody, "orbitRadii");
  const spoBody = extractLuaTableBody(constBody, "skillsPerOrbit");
  const orbitRadii: number[] = [];
  const skillsPerOrbit: number[] = [];
  if (radBody !== null) {
    for (const [k, v] of parseLuaIntTable(radBody).entries()) {
      if (k >= 1) orbitRadii[k - 1] = v;
    }
  }
  if (spoBody !== null) {
    for (const [k, v] of parseLuaIntTable(spoBody).entries()) {
      if (k >= 1) skillsPerOrbit[k - 1] = v;
    }
  }
  return { orbitRadii, skillsPerOrbit };
}

interface RawOrbitConnection {
  readonly to: number;
  readonly orbit: number;
}

function parseConnectionsWithOrbit(
  treeLuaText: string,
): Map<number, readonly RawOrbitConnection[]> {
  const nodesBody = extractLuaTableBody(treeLuaText, "nodes", { topLevelReturn: true });
  const out = new Map<number, readonly RawOrbitConnection[]>();
  if (nodesBody === null) return out;
  forEachLuaIdBlock(nodesBody, (id, entry) => {
    const connBody = extractLuaTableBody(entry, "connections");
    if (connBody === null) return;
    const list: RawOrbitConnection[] = [];
    for (const m of connBody.matchAll(RE_CONN_ENTRY)) {
      const sub = m[0];
      const idMatch = RE_CONN_ID.exec(sub);
      if (idMatch?.[1] === undefined) continue;
      const to = Number.parseInt(idMatch[1], 10);
      if (!Number.isInteger(to) || to <= 0) continue;
      const orbitMatch = RE_CONN_ORBIT.exec(sub);
      const orbit = orbitMatch?.[1] !== undefined ? Number.parseInt(orbitMatch[1], 10) : 0;
      list.push({ to, orbit: Number.isInteger(orbit) ? orbit : 0 });
    }
    if (list.length > 0) {
      out.set(id, list);
    }
  });
  return out;
}

function classifyNodeKind(raw: {
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isJewelSocket: boolean;
  readonly isMastery: boolean;
}): TreeVizNodeKind {
  if (raw.isClassStart) return "classStart";
  if (raw.isAscendancyStart) return "ascendancyStart";
  if (raw.isKeystone) return "keystone";
  if (raw.isNotable) return "notable";
  if (raw.isJewelSocket) return "jewelSocket";
  if (raw.isMastery) return "mastery";
  return "small";
}

function computeNodesBounds(nodes: readonly TreeVizNode[]): TreeVizViewportBounds {
  if (nodes.length === 0) {
    return MAIN_TREE_DEFAULT_BOUNDS;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  return { minX, maxX, minY, maxY };
}

export interface ExtractTreeVizBaseMapOptions extends TreeNodeSwitchContext {
  readonly treeVersion?: string | undefined;
  readonly source?: TreeVizBaseMap["source"] | undefined;
  readonly cnDict?: TreeVizCnDictionary | undefined;
}

/**
 * Extract full PoE2 1.0 renderable passive-tree base map (nodes, switchable class variants,
 * curved short-arc connectors, 1.0 jewel radii, and isolated ascendancy islands) from `tree.lua`.
 */
export function extractTreeVizBaseMapFromLua(
  treeLuaText: string,
  options: ExtractTreeVizBaseMapOptions = {},
): TreeVizBaseMap {
  const cnDict = options.cnDict ?? loadTreeVizCnDictionary();
  const jewelSlotIds = new Set<number>(parseJewelSlotsFromLua(treeLuaText).values());
  const groups = extractGroupCoords(treeLuaText);
  const { orbitRadii, skillsPerOrbit } = extractOrbitTables(treeLuaText);
  const connOrbits = parseConnectionsWithOrbit(treeLuaText);
  const parsedRadii = parseJewelRadiiFromLua(treeLuaText);
  const switchCtx: TreeNodeSwitchContext | undefined =
    options.className !== undefined || options.ascendClassName !== undefined
      ? { className: options.className, ascendClassName: options.ascendClassName }
      : undefined;

  const nodes = new Map<number, TreeVizNode>();
  const neighborLists = new Map<number, number[]>();
  const mainNodeIds: number[] = [];
  const classStartNodeIds: number[] = [];
  const keystoneIds: number[] = [];
  const jewelSocketIds: number[] = [];
  const ascIslandNodeMap = new Map<string, TreeVizNode[]>();

  for (const raw of readTreeLuaNodes(treeLuaText)) {
    if (raw.isOnlyImage) continue;
    const nodeId = raw.id;
    const eff = resolveSwitchableNodeFields(raw, switchCtx);
    const name = eff.name;
    const isAscendancy = eff.ascendancyName.length > 0;
    const isJewelSocket =
      !isAscendancy &&
      name.toLowerCase() !== "charm socket" &&
      (raw.isJewelSocket || jewelSlotIds.has(nodeId) || name.toLowerCase() === "jewel socket");
    const isClassStart = raw.hasClassesStart || raw.classStartIndex !== null;
    const groupId = raw.group === null ? -1 : Math.trunc(raw.group);

    let x = raw.x ?? Number.NaN;
    let y = raw.y ?? Number.NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const grp = groups.get(groupId);
      if (grp !== undefined) {
        const orb = Math.trunc(raw.orbit ?? 0);
        const orbIdx = Math.trunc(raw.orbitIndex ?? 0);
        const r = orbitRadii[orb] ?? 0;
        const cnt = Math.max(1, skillsPerOrbit[orb] ?? 1);
        const angle = (2 * Math.PI * orbIdx) / cnt;
        x = grp.x + r * Math.sin(angle);
        y = grp.y - r * Math.cos(angle);
      } else {
        x = 0;
        y = 0;
      }
    }

    const kind = classifyNodeKind({
      isClassStart,
      isAscendancyStart: raw.isAscendancyStart,
      isKeystone: raw.isKeystone,
      isNotable: raw.isNotable,
      isJewelSocket,
      isMastery: raw.isMastery,
    });
    const nameZh =
      kind === "small" ? cnDict.lookupSmallPassiveLabel(name) : cnDict.lookupPassiveName(name);
    const neighbors: number[] = [];
    neighborLists.set(nodeId, neighbors);

    const node: TreeVizNode = {
      nodeId,
      name,
      ...(nameZh !== undefined ? { nameZh } : {}),
      stats: eff.stats,
      x,
      y,
      kind,
      groupId,
      isAscendancy,
      ...(eff.ascendancyName.length > 0 ? { ascendancyName: eff.ascendancyName } : {}),
      ...(raw.isSwitchable ? { isSwitchable: true } : {}),
      ...(raw.isQuestReward ? { isQuestReward: true } : {}),
      ...(raw.isOnlyWeaponSet ? { isOnlyWeaponSet: true } : {}),
      ...(raw.containJewelSocket ? { containJewelSocket: true } : {}),
      ...(raw.isAttribute || name === "Attribute" ? { isAttribute: true } : {}),
      ...(raw.isMultipleChoiceVariant ? { isMultipleChoiceVariant: true } : {}),
      ...(raw.isBlighted ? { isBlighted: true } : {}),
      ...(raw.isHideConnection ? { isHideConnection: true } : {}),
      ...(raw.classesStart.length > 0 ? { classStartFor: raw.classesStart } : {}),
      neighbors,
    };

    nodes.set(nodeId, node);
    const radialDist = Math.hypot(x, y);
    if (isAscendancy || radialDist > MAIN_TREE_MAX_RADIUS) {
      const ascKey = eff.ascendancyName.length > 0 ? eff.ascendancyName : "Ascendancy";
      let list = ascIslandNodeMap.get(ascKey);
      if (list === undefined) {
        list = [];
        ascIslandNodeMap.set(ascKey, list);
      }
      list.push(node);
    } else {
      mainNodeIds.push(nodeId);
    }
    if (isClassStart) classStartNodeIds.push(nodeId);
    if (raw.isKeystone) keystoneIds.push(nodeId);
    if (isJewelSocket) jewelSocketIds.push(nodeId);
  }

  const edgeDedup = collectBaseMapEdges(nodes, neighborLists, connOrbits, orbitRadii);
  const { mainEdges, ascEdgeMap } = partitionBaseMapEdges(edgeDedup, mainNodeIds, nodes);

  const ascendancyIslands = new Map<string, TreeVizAscendancyIsland>();
  for (const [ascName, islandNodes] of ascIslandNodeMap.entries()) {
    islandNodes.sort((a, b) => a.nodeId - b.nodeId);
    const ascZh = cnDict.lookupClassOrAscendancy(ascName);
    ascendancyIslands.set(ascName, {
      ascendancyName: ascName,
      ...(ascZh !== undefined ? { ascendancyNameZh: ascZh } : {}),
      bounds: computeNodesBounds(islandNodes),
      nodeIds: islandNodes.map((n) => n.nodeId),
      edges: ascEdgeMap.get(ascName) ?? [],
    });
  }

  mainNodeIds.sort((a, b) => a - b);
  classStartNodeIds.sort((a, b) => a - b);
  keystoneIds.sort((a, b) => a - b);
  jewelSocketIds.sort((a, b) => a - b);

  return {
    treeVersion: options.treeVersion ?? "1_0",
    source: options.source ?? "lua_text",
    ...(options.className !== undefined ? { className: options.className } : {}),
    ...(options.ascendClassName !== undefined ? { ascendClassName: options.ascendClassName } : {}),
    nodes,
    mainNodeIds,
    mainEdges,
    ascendancyIslands,
    mainBounds: MAIN_TREE_DEFAULT_BOUNDS,
    jewelRadii: parsedRadii?.jewelRadii ?? [],
    maxJewelRadius: parsedRadii?.maxJewelRadius ?? JEWEL_RADIUS_SIZES.massive?.outer ?? 1764,
    orbitRadii,
    classStartNodeIds,
    keystoneIds,
    jewelSocketIds,
  };
}

function collectBaseMapEdges(
  nodes: ReadonlyMap<number, TreeVizNode>,
  neighborLists: ReadonlyMap<number, number[]>,
  connOrbits: ReadonlyMap<number, readonly RawOrbitConnection[]>,
  orbitRadii: readonly number[],
): Map<string, TreeVizEdge> {
  const edgeDedup = new Map<string, TreeVizEdge>();
  for (const [fromId, conns] of connOrbits.entries()) {
    const fromNode = nodes.get(fromId);
    const fromNeighbors = neighborLists.get(fromId);
    if (
      fromNode === undefined ||
      fromNeighbors === undefined ||
      fromNode.isHideConnection === true
    ) {
      continue;
    }
    for (const { to, orbit } of conns) {
      if (to === fromId) continue;
      const toNode = nodes.get(to);
      const toNeighbors = neighborLists.get(to);
      if (toNode === undefined || toNeighbors === undefined || toNode.isHideConnection === true) {
        continue;
      }
      if (!fromNeighbors.includes(to)) fromNeighbors.push(to);
      if (!toNeighbors.includes(fromId)) toNeighbors.push(fromId);

      const pairKey = fromId < to ? `${fromId}:${to}` : `${to}:${fromId}`;
      const existing = edgeDedup.get(pairKey);
      if (existing !== undefined && existing.orbit !== 0) {
        continue;
      }
      const arc = computeConnectorArc(
        fromNode.x,
        fromNode.y,
        toNode.x,
        toNode.y,
        orbit,
        orbitRadii,
      );
      edgeDedup.set(pairKey, {
        from: fromId,
        to,
        orbit,
        ...(arc !== undefined ? { arc } : {}),
      });
    }
  }
  return edgeDedup;
}

function partitionBaseMapEdges(
  edgeDedup: ReadonlyMap<string, TreeVizEdge>,
  mainNodeIds: readonly number[],
  nodes: ReadonlyMap<number, TreeVizNode>,
): {
  readonly mainEdges: TreeVizEdge[];
  readonly ascEdgeMap: Map<string, TreeVizEdge[]>;
} {
  const mainNodeSet = new Set<number>(mainNodeIds);
  const mainEdges: TreeVizEdge[] = [];
  const ascEdgeMap = new Map<string, TreeVizEdge[]>();
  for (const edge of edgeDedup.values()) {
    const aMain = mainNodeSet.has(edge.from);
    const bMain = mainNodeSet.has(edge.to);
    if (aMain && bMain) {
      mainEdges.push(edge);
    } else if (!aMain && !bMain) {
      const aNode = nodes.get(edge.from);
      const bNode = nodes.get(edge.to);
      const ascKey = aNode?.ascendancyName ?? bNode?.ascendancyName ?? "Ascendancy";
      let list = ascEdgeMap.get(ascKey);
      if (list === undefined) {
        list = [];
        ascEdgeMap.set(ascKey, list);
      }
      list.push(edge);
    }
  }
  return { mainEdges, ascEdgeMap };
}

export interface LoadTreeVizBaseMapOptions
  extends LoadBundledTreeLuaOptions,
    TreeNodeSwitchContext {
  readonly cnDict?: TreeVizCnDictionary | undefined;
}

const BASE_MAP_CACHE = new Map<string, TreeVizBaseMap>();
const MAX_BASE_MAP_CACHE = 6;

/**
 * Load and cache the PoE2 1.0 renderable passive-tree base map directly from bundled
 * `assets/data/tree_1_0.lua.gz` (or local engine `tree.lua`), specialized for `className`/`ascendClassName`.
 */
export function loadTreeVizBaseMap(options: LoadTreeVizBaseMapOptions = {}): TreeVizBaseMap {
  const loaded = loadBundledOrEngineTreeLua({
    ...options,
    preferBundled: options.preferBundled ?? true,
  });
  if (loaded === null) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "EngineUnavailable",
      "Unable to locate bundled tree_1_0.lua.gz or local TreeData/*/tree.lua for tree visualization.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const cls = options.className?.trim() ?? "";
  const asc = options.ascendClassName?.trim() ?? "";
  const cacheKey = `${loaded.filePath}::${loaded.treeVersion}::${cls.toLowerCase()}::${asc.toLowerCase()}`;
  const cached = options.cnDict === undefined ? BASE_MAP_CACHE.get(cacheKey) : undefined;
  if (cached !== undefined) {
    return cached;
  }

  const cnDict =
    options.cnDict ??
    loadTreeVizCnDictionary({
      assetsDir: options.assetsDir,
      dataDir: options.dataDir,
      execPath: options.execPath,
      env: options.env,
    });

  const baseMap = extractTreeVizBaseMapFromLua(loaded.text, {
    treeVersion: loaded.treeVersion,
    source: loaded.source,
    ...(cls.length > 0 ? { className: cls } : {}),
    ...(asc.length > 0 ? { ascendClassName: asc } : {}),
    cnDict,
  });

  if (options.cnDict === undefined) {
    if (BASE_MAP_CACHE.size >= MAX_BASE_MAP_CACHE) {
      const oldest = BASE_MAP_CACHE.keys().next().value;
      if (oldest !== undefined) BASE_MAP_CACHE.delete(oldest);
    }
    BASE_MAP_CACHE.set(cacheKey, baseMap);
  }
  return baseMap;
}

/** Find main-tree nodes strictly inside `[innerRadius, outerRadius]` around `(centerX, centerY)`. */
export function findBaseMapNodesInRadius(
  baseMap: TreeVizBaseMap,
  centerX: number,
  centerY: number,
  outerRadius: number,
  innerRadius = 0,
): readonly TreeVizNode[] {
  const outerSq = outerRadius * outerRadius;
  const innerSq = innerRadius * innerRadius;
  const hits: TreeVizNode[] = [];
  for (const id of baseMap.mainNodeIds) {
    const node = baseMap.nodes.get(id);
    if (node === undefined || node.kind === "classStart" || node.isAscendancy) continue;
    const dx = node.x - centerX;
    const dy = node.y - centerY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= outerSq && distSq >= innerSq && distSq > 1e-6) {
      hits.push(node);
    }
  }
  hits.sort((a, b) => a.nodeId - b.nodeId);
  return hits;
}

/** Resolve effective radius using `baseMap.jewelRadii` first, falling back to 1.0 calibrated sizes. */
export function resolveBaseMapJewelRadius(
  baseMap: Pick<TreeVizBaseMap, "jewelRadii" | "maxJewelRadius">,
  tier: string,
  fallbackTier: keyof typeof JEWEL_RADIUS_SIZES = "large",
): { readonly inner: number; readonly outer: number } {
  return resolveJewelRadius(
    { jewelRadii: baseMap.jewelRadii, maxJewelRadius: baseMap.maxJewelRadius },
    tier,
    fallbackTier,
  );
}
