// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import { ownValue, readBooleanOr, readStringOr } from "@pob4agents/core";
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  isNodeUnlocked,
  type NodeUnlockConstraint,
  type NodeUnlockContext,
  parseLuaIntTable,
  parseNodeUnlockConstraint,
} from "@pob4agents/game-data";
import {
  findTreeLua,
  type ParsedTreeBundle,
  type ParsedTreeGroupCoord,
  parseJewelSlotsFromLua,
  readTreeLuaNodes,
  resolveSwitchableNodeFields,
  type SnapshotWorker,
  type TreeLuaClassOption,
  type TreeLuaNode,
  type TreeNodeSwitchContext,
} from "@pob4agents/lua-bridge";
import type { JewelRadiusTier } from "@pob4agents/schema";
import {
  readFiniteNumber,
  readInteger,
  readNumberArray,
  readRecordArray,
} from "../worker_adapter.js";
import { parseJewelRadiiFromLua, parseRuntimeJewelRadii } from "./radii.js";

export {
  CONTROLLED_METAMORPHOSIS_RING_TIERS,
  type ControlledMetamorphosisRingTier,
  JEWEL_RADIUS_SIZES,
  normalizeJewelRadiusTierKey,
  PASSIVE_TREE_JEWEL_DISTANCE_MULTIPLIER,
  type ParsedLuaJewelRadii,
  parseJewelRadiiFromLua,
  type ResolvedJewelRadius,
  resolveJewelRadius,
} from "./radii.js";

export interface TopologyNode {
  readonly nodeId: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly isJewelSocket: boolean;
  readonly containJewelSocket?: boolean | undefined;
  readonly noRadius?: boolean | undefined;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isSmall: boolean;
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isAscendancy: boolean;
  readonly isMastery?: boolean | undefined;
  readonly isMultipleChoice?: boolean | undefined;
  readonly isMultipleChoiceOption?: boolean | undefined;
  readonly isMultipleChoiceVariant?: boolean | undefined;
  readonly isBlighted?: boolean | undefined;
  readonly isFreeAllocate?: boolean | undefined;
  readonly isQuestReward?: boolean | undefined;
  readonly isOnlyWeaponSet?: boolean | undefined;
  readonly isHideConnection?: boolean | undefined;
  readonly isSwitchable?: boolean | undefined;
  readonly classStartFor?: readonly string[] | undefined;
  readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  readonly ascendancyName?: string | undefined;
  readonly unlockConstraint?: NodeUnlockConstraint | undefined;
  /** The tree's own group (a wheel of nodes around one centre); -1 when unknown. */
  readonly groupId: number;
  readonly hash?: string | undefined;
  readonly conquerorType?: string | undefined;
  readonly desecrated?: boolean | undefined;
  readonly originalName?: string | undefined;
  readonly stats: readonly string[];
  readonly neighbors: readonly number[];
}

export interface RuntimeTreeTopology {
  readonly source: "bridge_runtime" | "tree_lua" | "injected";
  readonly treeVersion: string;
  readonly nodes: ReadonlyMap<number, TopologyNode>;
  readonly jewelSockets: readonly TopologyNode[];
  readonly keystones: readonly TopologyNode[];
  readonly classStartNodeIds: readonly number[];
  readonly jewelRadii?: readonly JewelRadiusTier[] | undefined;
  readonly maxJewelRadius?: number | undefined;
}

const NUM_FIELD = (field: string): RegExp =>
  new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);

const RE_X = NUM_FIELD("x");
const RE_Y = NUM_FIELD("y");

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

function extractOrbitConstants(treeLuaText: string): {
  readonly radii: ReadonlyMap<number, number>;
  readonly skillsPerOrbit: ReadonlyMap<number, number>;
} {
  const constBody = extractLuaTableBody(treeLuaText, "constants", { topLevelReturn: true });
  if (constBody === null) {
    return { radii: new Map(), skillsPerOrbit: new Map() };
  }
  const radBody = extractLuaTableBody(constBody, "orbitRadii");
  const skillsBody = extractLuaTableBody(constBody, "skillsPerOrbit");
  const radii = new Map<number, number>();
  const skillsPerOrbit = new Map<number, number>();
  if (radBody !== null) {
    for (const [k, v] of parseLuaIntTable(radBody).entries()) {
      radii.set(k - 1, v);
    }
  }
  if (skillsBody !== null) {
    for (const [k, v] of parseLuaIntTable(skillsBody).entries()) {
      skillsPerOrbit.set(k - 1, v);
    }
  }
  return { radii, skillsPerOrbit };
}

function buildTreeTopologyFromParts(params: {
  readonly rawNodes: readonly TreeLuaNode[];
  readonly jewelSlotIds: ReadonlySet<number>;
  readonly groups: ReadonlyMap<number, ParsedTreeGroupCoord>;
  readonly radii: ReadonlyMap<number, number>;
  readonly skillsPerOrbit: ReadonlyMap<number, number>;
  readonly radiiSourceText: string | null;
  readonly treeVersion: string;
  readonly switchContext?: TreeNodeSwitchContext | undefined;
}): RuntimeTreeTopology {
  const { rawNodes, jewelSlotIds, groups, radii, skillsPerOrbit, treeVersion, switchContext } =
    params;

  const nodes = new Map<number, TopologyNode>();
  const rawConnections = new Map<number, readonly number[]>();
  const neighborLists = new Map<number, number[]>();
  const jewelSockets: TopologyNode[] = [];
  const keystones: TopologyNode[] = [];
  const classStartNodeIds: number[] = [];

  for (const raw of rawNodes) {
    const nodeId = raw.id;
    // Mastery art: PoB never links or allocates these.
    if (raw.isOnlyImage) continue;
    const eff = resolveSwitchableNodeFields(raw, switchContext);
    const name = eff.name;
    const isAscendancy = eff.ascendancyName.length > 0;
    const isJewelSocket =
      !isAscendancy &&
      name.toLowerCase() !== "charm socket" &&
      (raw.isJewelSocket || jewelSlotIds.has(nodeId) || name.toLowerCase() === "jewel socket");
    const isKeystone = raw.isKeystone;
    const isNotable = raw.isNotable;
    const isClassStart = raw.hasClassesStart || raw.classStartIndex !== null;
    const isAscStart = raw.isAscendancyStart;
    const groupId = raw.group === null ? -1 : Math.trunc(raw.group);

    let x = raw.x ?? Number.NaN;
    let y = raw.y ?? Number.NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const grp = groups.get(groupId);
      if (grp !== undefined) {
        const orbit = Math.trunc(raw.orbit ?? 0);
        const orbitIdx = Math.trunc(raw.orbitIndex ?? 0);
        const r = radii.get(orbit) ?? 0;
        const cnt = Math.max(1, skillsPerOrbit.get(orbit) ?? 1);
        const angle = (2 * Math.PI * orbitIdx) / cnt;
        x = grp.x + r * Math.sin(angle);
        y = grp.y - r * Math.cos(angle);
      } else {
        x = 0;
        y = 0;
      }
    }

    const neighbors: number[] = [];
    neighborLists.set(nodeId, neighbors);
    rawConnections.set(nodeId, [...new Set(raw.connections.filter((n) => n > 0))]);
    const node: TopologyNode = {
      nodeId,
      name,
      x,
      y,
      isJewelSocket,
      ...(raw.containJewelSocket ? { containJewelSocket: true } : {}),
      ...(raw.noRadius ? { noRadius: true } : {}),
      isKeystone,
      isNotable,
      isSmall: !isJewelSocket && !isKeystone && !isNotable && !isClassStart && !isAscStart,
      isClassStart,
      isAscendancyStart: isAscStart,
      isAscendancy,
      ...(raw.isMastery ? { isMastery: true } : {}),
      ...(raw.isMultipleChoice ? { isMultipleChoice: true } : {}),
      ...(raw.isMultipleChoiceOption ? { isMultipleChoiceOption: true } : {}),
      ...(raw.isMultipleChoiceVariant ? { isMultipleChoiceVariant: true } : {}),
      ...(raw.isBlighted ? { isBlighted: true } : {}),
      ...(raw.isFreeAllocate ? { isFreeAllocate: true } : {}),
      ...(raw.isQuestReward ? { isQuestReward: true } : {}),
      ...(raw.isOnlyWeaponSet ? { isOnlyWeaponSet: true } : {}),
      ...(raw.isHideConnection ? { isHideConnection: true } : {}),
      ...(raw.isSwitchable ? { isSwitchable: true } : {}),
      ...(raw.classesStart.length > 0 ? { classStartFor: raw.classesStart } : {}),
      ...(raw.classOptions !== undefined && raw.classOptions.size > 0
        ? { classOptions: raw.classOptions }
        : {}),
      ...(eff.ascendancyName.length > 0 ? { ascendancyName: eff.ascendancyName } : {}),
      ...(raw.unlockConstraint !== undefined ? { unlockConstraint: raw.unlockConstraint } : {}),
      groupId,
      stats: eff.stats,
      neighbors,
    };
    nodes.set(nodeId, node);
    if (isJewelSocket) jewelSockets.push(node);
    if (isKeystone) keystones.push(node);
    if (isClassStart) classStartNodeIds.push(nodeId);
  }

  // tree.lua lists most edges on one end only; the solvers expect both. Like
  // PoB's PassiveTree, link only two distinct nodes that both exist and are not hidden connections.
  for (const [nodeId, raw] of rawConnections) {
    const nodeA = nodes.get(nodeId);
    const own = neighborLists.get(nodeId);
    if (nodeA?.isHideConnection === true) continue;
    for (const other of raw) {
      const nodeB = nodes.get(other);
      const back = neighborLists.get(other);
      if (own === undefined || back === undefined || other === nodeId) continue;
      if (nodeB?.isHideConnection === true) continue;
      if (!own.includes(other)) own.push(other);
      if (!back.includes(nodeId)) back.push(nodeId);
    }
  }

  jewelSockets.sort((a, b) => a.nodeId - b.nodeId);
  keystones.sort((a, b) => a.nodeId - b.nodeId);
  classStartNodeIds.sort((a, b) => a - b);
  const parsedRadii =
    params.radiiSourceText !== null ? parseJewelRadiiFromLua(params.radiiSourceText) : null;

  return {
    source: "tree_lua",
    treeVersion,
    nodes,
    jewelSockets,
    keystones,
    classStartNodeIds,
    ...(parsedRadii !== null
      ? {
          jewelRadii: parsedRadii.jewelRadii,
          maxJewelRadius: parsedRadii.maxJewelRadius,
        }
      : {}),
  };
}

/**
 * Construct `RuntimeTreeTopology` directly from a `v8.serialize`-cached `ParsedTreeBundle`
 * without re-scanning `tree_1_0.lua` via RegExp.
 */
export function buildTreeTopologyFromParsed(
  parsed: ParsedTreeBundle,
  switchContext?: TreeNodeSwitchContext | undefined,
): RuntimeTreeTopology {
  return buildTreeTopologyFromParts({
    rawNodes: parsed.nodes,
    jewelSlotIds: new Set<number>(parsed.jewelSlots.values()),
    groups: parsed.groupCoords,
    radii: parsed.orbitRadii,
    skillsPerOrbit: parsed.skillsPerOrbit,
    radiiSourceText: parsed.constantsLuaSnippet,
    treeVersion: parsed.treeVersion,
    switchContext,
  });
}

/**
 * 100% dynamic runtime parser for `TreeData/<ver>/tree.lua` — ZERO hardcoded socket IDs,
 * coordinates, or socket counts! Survives PoE2 1.0 passive tree expansions cleanly.
 */
export function parseTreeTopologyFromLua(
  treeLuaText: string,
  treeVersion = "runtime",
  switchContext?: TreeNodeSwitchContext | undefined,
): RuntimeTreeTopology {
  const jewelSlotIds = new Set<number>(parseJewelSlotsFromLua(treeLuaText).values());
  const groups = extractGroupCoords(treeLuaText);
  const { radii, skillsPerOrbit } = extractOrbitConstants(treeLuaText);
  return buildTreeTopologyFromParts({
    rawNodes: readTreeLuaNodes(treeLuaText),
    jewelSlotIds,
    groups,
    radii,
    skillsPerOrbit,
    radiiSourceText: treeLuaText,
    treeVersion,
    switchContext,
  });
}

export function loadTreeTopologyFromEngineDir(
  engineDir: string,
  treeVersion?: string,
  switchContext?: TreeNodeSwitchContext | undefined,
): RuntimeTreeTopology | null {
  const found = findTreeLua(engineDir, treeVersion);
  if (found === null) return null;
  const text = fs.readFileSync(found.filePath, "utf8");
  return parseTreeTopologyFromLua(text, found.version, switchContext);
}

export async function discoverRuntimeTreeTopology(
  worker: SnapshotWorker & { readonly engineDir?: string | undefined },
  options: {
    readonly topologyOverride?: RuntimeTreeTopology | undefined;
    readonly engineDir?: string | undefined;
    readonly treeVersion?: string | undefined;
    readonly className?: string | undefined;
    readonly ascendClassName?: string | undefined;
  } = {},
): Promise<RuntimeTreeTopology> {
  if (options.topologyOverride !== undefined) {
    return options.topologyOverride;
  }

  if (worker.getCaps().treeTopology === true) {
    try {
      const reqVersion = options.treeVersion?.trim();
      const res = await worker.call(
        "get_tree_topology",
        reqVersion !== undefined && reqVersion.length > 0 ? { version: reqVersion } : {},
      );
      const rawNodes = readRecordArray(res, "nodes");
      if (rawNodes.length > 0) {
        const nodes = new Map<number, TopologyNode>();
        const jewelSockets: TopologyNode[] = [];
        const keystones: TopologyNode[] = [];
        const classStartNodeIds: number[] = [];
        for (const rn of rawNodes) {
          const nodeId = readInteger(rn, "id", readInteger(rn, "nodeId", 0));
          if (nodeId <= 0) continue;
          const name = readStringOr(rn, "name") || readStringOr(rn, "dn");
          const nameZh = readStringOr(rn, "nameZh").trim();
          const isAsc = readBooleanOr(rn, "isAscendancy", false);
          const isJewelSocket =
            !isAsc &&
            name.toLowerCase() !== "charm socket" &&
            (readBooleanOr(rn, "isJewelSocket", false) ||
              readStringOr(rn, "type").toLowerCase() === "socket");
          const isKeystone =
            readBooleanOr(rn, "isKeystone", false) ||
            readStringOr(rn, "type").toLowerCase() === "keystone";
          const isNotable =
            readBooleanOr(rn, "isNotable", false) ||
            readStringOr(rn, "type").toLowerCase() === "notable";
          const isClassStart = readBooleanOr(rn, "isClassStart", false);
          const isAscendancyStart = readBooleanOr(rn, "isAscendancyStart", false);
          const ascendancyName = readStringOr(rn, "ascendancyName").trim();
          const unlockConstraint = parseNodeUnlockConstraint(ownValue(rn, "unlockConstraint"));
          const rawStats = Array.isArray(rn.stats)
            ? rn.stats.filter((s): s is string => typeof s === "string")
            : Array.isArray(rn.sd)
              ? rn.sd.filter((s): s is string => typeof s === "string")
              : [];
          const classStartFor = Array.isArray(rn.classStartFor)
            ? rn.classStartFor.filter(
                (c): c is string => typeof c === "string" && c.trim().length > 0,
              )
            : [];
          const node: TopologyNode = {
            nodeId,
            name,
            ...(nameZh.length > 0 ? { nameZh } : {}),
            x: readFiniteNumber(rn, "x", 0),
            y: readFiniteNumber(rn, "y", 0),
            isJewelSocket,
            ...(readBooleanOr(rn, "noRadius", false) ? { noRadius: true } : {}),
            isKeystone,
            isNotable,
            isSmall:
              !isJewelSocket && !isKeystone && !isNotable && !isClassStart && !isAscendancyStart,
            isClassStart,
            isAscendancyStart,
            isAscendancy: isAsc,
            ...(readBooleanOr(rn, "isFreeAllocate", false) ? { isFreeAllocate: true } : {}),
            ...(readBooleanOr(rn, "isQuestReward", false) ? { isQuestReward: true } : {}),
            ...(readBooleanOr(rn, "isOnlyWeaponSet", false) ? { isOnlyWeaponSet: true } : {}),
            ...(readBooleanOr(rn, "isHideConnection", false) ? { isHideConnection: true } : {}),
            ...(readBooleanOr(rn, "switchable", false) ? { isSwitchable: true } : {}),
            ...(classStartFor.length > 0 ? { classStartFor } : {}),
            ...(ascendancyName.length > 0 ? { ascendancyName } : {}),
            ...(unlockConstraint !== undefined ? { unlockConstraint } : {}),
            groupId: readInteger(rn, "group", readInteger(rn, "groupId", -1)),
            ...(readStringOr(rn, "hash").length > 0 ? { hash: readStringOr(rn, "hash") } : {}),
            ...(readStringOr(rn, "conquerorType").length > 0
              ? { conquerorType: readStringOr(rn, "conquerorType") }
              : {}),
            ...(readBooleanOr(rn, "desecrated", false) ? { desecrated: true } : {}),
            ...(readStringOr(rn, "originalName").length > 0
              ? { originalName: readStringOr(rn, "originalName") }
              : {}),
            stats: rawStats,
            neighbors: readNumberArray(rn, "neighbors").map((n) => Math.trunc(n)),
          };
          nodes.set(nodeId, node);
          if (isJewelSocket) jewelSockets.push(node);
          if (isKeystone) keystones.push(node);
          if (isClassStart) classStartNodeIds.push(nodeId);
        }
        jewelSockets.sort((a, b) => a.nodeId - b.nodeId);
        keystones.sort((a, b) => a.nodeId - b.nodeId);
        classStartNodeIds.sort((a, b) => a - b);
        const runtimeRadii = parseRuntimeJewelRadii(res);
        return {
          source: "bridge_runtime",
          treeVersion: readStringOr(res, "treeVersion") || options.treeVersion || "runtime",
          nodes,
          jewelSockets,
          keystones,
          classStartNodeIds,
          ...runtimeRadii,
        };
      }
    } catch {
      // Fallback to TreeData/<ver>/tree.lua on disk.
    }
  }

  const effEngine = options.engineDir ?? worker.engineDir;
  if (effEngine !== undefined) {
    const switchCtx =
      options.className !== undefined || options.ascendClassName !== undefined
        ? { className: options.className, ascendClassName: options.ascendClassName }
        : undefined;
    const fromLua = loadTreeTopologyFromEngineDir(effEngine, options.treeVersion, switchCtx);
    if (fromLua !== null) return fromLua;
  }

  return {
    source: "bridge_runtime",
    treeVersion: options.treeVersion ?? "unknown",
    nodes: new Map(),
    jewelSockets: [],
    keystones: [],
    classStartNodeIds: [],
  };
}

export function collectLockedTopologyNodeIds(
  topology: RuntimeTreeTopology,
  context: NodeUnlockContext,
): Set<number> {
  const locked = new Set<number>();
  for (const node of topology.nodes.values()) {
    if (
      node.unlockConstraint !== undefined &&
      !context.allocatedNodeIds.has(node.nodeId) &&
      !isNodeUnlocked(node.unlockConstraint, context)
    ) {
      locked.add(node.nodeId);
    }
  }
  return locked;
}

export function findNodesInRadius(
  topology: RuntimeTreeTopology,
  centerX: number,
  centerY: number,
  outerRadius: number,
  innerRadius = 0,
  excludedNodeIds?: ReadonlySet<number>,
): TopologyNode[] {
  const outerSq = outerRadius * outerRadius;
  const innerSq = innerRadius * innerRadius;
  const matched: TopologyNode[] = [];
  for (const node of topology.nodes.values()) {
    if (node.isClassStart || node.isAscendancy) continue;
    if (excludedNodeIds?.has(node.nodeId)) continue;
    const dx = node.x - centerX;
    const dy = node.y - centerY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= outerSq && distSq >= innerSq && distSq > 1e-6) {
      matched.push(node);
    }
  }
  matched.sort((a, b) => a.nodeId - b.nodeId);
  return matched;
}

export type TopologyAdjacency = ReadonlyMap<number, ReadonlySet<number>>;

export function buildTopologyAdjacency(
  topology: RuntimeTreeTopology,
  excludedNodeIds?: ReadonlySet<number>,
): TopologyAdjacency {
  const adj = new Map<number, Set<number>>();
  for (const node of topology.nodes.values()) {
    if (excludedNodeIds?.has(node.nodeId)) continue;
    let setA = adj.get(node.nodeId);
    if (setA === undefined) {
      setA = new Set<number>();
      adj.set(node.nodeId, setA);
    }
    for (const nb of node.neighbors) {
      if (excludedNodeIds?.has(nb)) continue;
      setA.add(nb);
      let setB = adj.get(nb);
      if (setB === undefined) {
        setB = new Set<number>();
        adj.set(nb, setB);
      }
      setB.add(node.nodeId);
    }
  }
  return adj;
}

export function computeShortestPathHops(
  topology: RuntimeTreeTopology,
  startIds: readonly number[],
  targetId: number,
  precomputedAdjacency?: TopologyAdjacency,
): number | null {
  if (startIds.length === 0 || !topology.nodes.has(targetId)) {
    return null;
  }
  const adj = precomputedAdjacency ?? buildTopologyAdjacency(topology);

  const visited = new Set<number>();
  const queue: Array<readonly [number, number]> = [];
  for (const sid of startIds) {
    if (sid === targetId) return 0;
    visited.add(sid);
    queue.push([sid, 0]);
  }

  let head = 0;
  while (head < queue.length) {
    const entry = queue[head];
    head += 1;
    if (entry === undefined) break;
    const [cur, dist] = entry;
    const nbs = adj.get(cur);
    if (nbs === undefined) continue;
    for (const nb of nbs) {
      if (nb === targetId) return dist + 1;
      if (!visited.has(nb)) {
        visited.add(nb);
        queue.push([nb, dist + 1]);
      }
    }
  }
  return null;
}
