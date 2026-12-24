// SPDX-License-Identifier: GPL-3.0-only
import { evaluateWeaponSetEligibility, forEachLuaIdBlock } from "@pob4agents/game-data";
import {
  loadBundledOrEngineTreeLua,
  parseTreeLuaNodeBlock,
  resolveSwitchableNodeFields,
  type TreeLuaNode,
} from "@pob4agents/lua-bridge";
import {
  extractConnectionIdsFast,
  extractSingleNodeBlockFast,
  getByIdRegions,
  hasIncomingConnectionFast,
} from "./data_query_tree_by_id_scan.js";
import {
  extractNormalizedSwitchVariants,
  normalizeLuaStatLines,
  type ResolvedTreeClassFilter,
  resolveTreeNodeForClass,
} from "./data_query_tree_class.js";
import { getRuntimePassiveZhLookup, type RuntimePassiveZhLookup } from "./data_query_tree_zh.js";
import type { GameDataStore } from "./store.js";

export type PassiveTreeByIdEntryType =
  | "class_start"
  | "ascendancy_start"
  | "jewel_socket"
  | "keystone"
  | "ascendancy_notable"
  | "notable"
  | "ascendancy_passive"
  | "mastery"
  | "passive_node";

export interface TreeDataByIdOptions {
  readonly includeNeighbors?: boolean | undefined;
  readonly preferBundled?: boolean | undefined;
  readonly classFilter?: ResolvedTreeClassFilter | undefined;
}

export interface TreeDataByIdResult {
  readonly items: Record<string, unknown>[];
  readonly missingNodeIds: readonly number[];
  readonly warnings: readonly string[];
}

function classifyNodeEntryType(
  node: TreeLuaNode,
  jewelIds: ReadonlySet<number>,
  effectiveAscendancyName = node.ascendancyName,
): {
  readonly entryType: PassiveTreeByIdEntryType;
  readonly isClassStart: boolean;
  readonly isJewelSocket: boolean;
} {
  const isClassStart =
    node.hasClassesStart || (node.classStartIndex !== null && node.classStartIndex >= 0);
  const isJewelSocket =
    node.isJewelSocket || jewelIds.has(node.id) || node.name.toLowerCase() === "jewel socket";
  const isAsc = effectiveAscendancyName.length > 0;
  let entryType: PassiveTreeByIdEntryType;
  if (isClassStart) entryType = "class_start";
  else if (node.isAscendancyStart) entryType = "ascendancy_start";
  else if (isJewelSocket) entryType = "jewel_socket";
  else if (node.isKeystone) entryType = "keystone";
  else if (node.isMastery || node.isOnlyImage) entryType = "mastery";
  else if (node.isNotable) entryType = isAsc ? "ascendancy_notable" : "notable";
  else entryType = isAsc ? "ascendancy_passive" : "passive_node";
  return { entryType, isClassStart, isJewelSocket };
}

function resolveZhName(
  nodeId: number,
  effectiveName: string,
  switched: boolean,
  zhLookup: RuntimePassiveZhLookup,
  instillZhById: ReadonlyMap<number, string>,
): string | undefined {
  if (!switched) {
    const fromInstill = instillZhById.get(nodeId);
    if (fromInstill !== undefined && fromInstill.length > 0) {
      return fromInstill;
    }
  }
  if (effectiveName.length === 0) {
    return undefined;
  }
  return zhLookup.enToZh.get(effectiveName.toLowerCase());
}

function serializeTreeNodeById(params: {
  readonly node: TreeLuaNode;
  readonly jewelIds: ReadonlySet<number>;
  readonly undirectedNeighbors: readonly number[];
  readonly hasAnyConnection: boolean;
  readonly targetNodes: ReadonlyMap<number, TreeLuaNode>;
  readonly neighborNodes: ReadonlyMap<number, TreeLuaNode>;
  readonly zhLookup: RuntimePassiveZhLookup;
  readonly instillZhById: ReadonlyMap<number, string>;
  readonly includeNeighbors: boolean;
  readonly classFilter?: ResolvedTreeClassFilter | undefined;
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
}): Record<string, unknown> {
  const { node, jewelIds, classFilter } = params;
  const baseStats = normalizeLuaStatLines(node.stats);
  const variants = extractNormalizedSwitchVariants(node, baseStats);
  const resolved = resolveTreeNodeForClass(node, baseStats, variants, classFilter);
  const { entryType, isClassStart, isJewelSocket } = classifyNodeEntryType(
    node,
    jewelIds,
    resolved.ascendancyName,
  );
  const isAnointOnly =
    node.isBlighted ||
    (!params.hasAnyConnection &&
      !isClassStart &&
      !node.isAscendancyStart &&
      resolved.ascendancyName.length === 0);
  const elig = evaluateWeaponSetEligibility({
    isClassStart,
    isAscendancyStart: node.isAscendancyStart,
    isAscendancy: resolved.ascendancyName.length > 0,
    ascendancyName: resolved.ascendancyName,
    isJewelSocket,
    containJewelSocket: node.containJewelSocket,
    isKeystone: node.isKeystone,
    isMastery: node.isMastery,
    isOnlyImage: node.isOnlyImage,
    isMultipleChoice: node.isMultipleChoice,
    isMultipleChoiceOption: node.isMultipleChoiceOption,
    isMultipleChoiceVariant: node.isMultipleChoiceVariant,
    isBlighted: node.isBlighted,
    isAnointOnly,
  });
  const zhCn = resolveZhName(
    node.id,
    resolved.name,
    resolved.switchedDiff,
    params.zhLookup,
    params.instillZhById,
  );

  const record: Record<string, unknown> = {
    nodeId: node.id,
    name: resolved.name,
    ...(zhCn !== undefined ? { zhCn } : {}),
    entryType,
    ...(isClassStart && node.classesStart.length > 0
      ? { classesStart: [...node.classesStart] }
      : {}),
    ascendancyName: resolved.ascendancyName,
    ...(resolved.resolvedClass !== undefined ? { resolvedClass: resolved.resolvedClass } : {}),
    stats: resolved.stats,
    ...(resolved.switchVariants !== undefined ? { switchVariants: resolved.switchVariants } : {}),
    weaponSetEligible: elig.eligible,
    ...(elig.reason !== undefined ? { weaponSetIneligibleReason: elig.reason } : {}),
    ...(node.unlockConstraint !== undefined ? { unlockConstraint: node.unlockConstraint } : {}),
    treeVersion: params.treeVersion,
    source: params.source,
  };

  if (params.includeNeighbors) {
    record.neighbors = params.undirectedNeighbors.map((nbId) => {
      const nb = params.targetNodes.get(nbId) ?? params.neighborNodes.get(nbId);
      if (nb === undefined) {
        return { nodeId: nbId, name: "", entryType: "passive_node", weaponSetEligible: false };
      }
      const nbResolved =
        classFilter !== undefined
          ? resolveSwitchableNodeFields(nb, classFilter.switchContext)
          : { name: nb.name, ascendancyName: nb.ascendancyName, switched: false };
      const nbClass = classifyNodeEntryType(nb, jewelIds, nbResolved.ascendancyName);
      const nbElig = evaluateWeaponSetEligibility({
        isClassStart: nbClass.isClassStart,
        isAscendancyStart: nb.isAscendancyStart,
        isAscendancy: nbResolved.ascendancyName.length > 0,
        ascendancyName: nbResolved.ascendancyName,
        isJewelSocket: nbClass.isJewelSocket,
        containJewelSocket: nb.containJewelSocket,
        isKeystone: nb.isKeystone,
        isMastery: nb.isMastery,
        isOnlyImage: nb.isOnlyImage,
        isMultipleChoice: nb.isMultipleChoice,
        isMultipleChoiceOption: nb.isMultipleChoiceOption,
        isMultipleChoiceVariant: nb.isMultipleChoiceVariant,
        isBlighted: nb.isBlighted,
      });
      const nbZh = resolveZhName(
        nb.id,
        nbResolved.name,
        nbResolved.switched && nbResolved.name !== nb.name,
        params.zhLookup,
        params.instillZhById,
      );
      return {
        nodeId: nb.id,
        name: nbResolved.name,
        ...(nbZh !== undefined ? { zhCn: nbZh } : {}),
        entryType: nbClass.entryType,
        ...(nbClass.isClassStart && nb.classesStart.length > 0
          ? { classesStart: [...nb.classesStart] }
          : {}),
        weaponSetEligible: nbElig.eligible,
      };
    });
  }
  return record;
}

const INSTILL_ZH_CACHE = new WeakMap<GameDataStore, ReadonlyMap<number, string>>();

function getInstillZhById(store: GameDataStore): ReadonlyMap<number, string> {
  const cached = INSTILL_ZH_CACHE.get(store);
  if (cached !== undefined) return cached;
  const map = new Map<number, string>();
  for (const inst of store.getRuneInstillData().instills) {
    if (inst.zhCn.length > 0 && !map.has(inst.nodeId)) {
      map.set(inst.nodeId, inst.zhCn);
    }
  }
  INSTILL_ZH_CACHE.set(store, map);
  return map;
}

/**
 * Fast (<15ms warm / ~15-30ms cold, daemon-free) lookup of passive tree nodes by exact numeric IDs.
 * Uses targeted block extraction for ID-only lookups and a single bounded linear scan
 * when `--neighbors` requests undirected neighbor metadata.
 */
export function queryTreeDataByIds(
  store: GameDataStore,
  rawNodeIds: readonly number[],
  options: TreeDataByIdOptions = {},
): TreeDataByIdResult {
  const orderedIds: number[] = [];
  const targetSet = new Set<number>();
  for (const rawId of rawNodeIds) {
    if (Number.isInteger(rawId) && rawId > 0 && !targetSet.has(rawId)) {
      targetSet.add(rawId);
      orderedIds.push(rawId);
    }
  }
  if (orderedIds.length === 0) {
    return { items: [], missingNodeIds: [], warnings: [] };
  }

  const loaded = loadBundledOrEngineTreeLua({
    engineDir: store.engineDir,
    dataDir: store.dataDir,
    preferBundled: options.preferBundled ?? true,
  });
  if (loaded === null) {
    return {
      items: [],
      missingNodeIds: orderedIds,
      warnings: [
        "Full passive tree unavailable (no bundled tree_1_0.lua.gz or local engine TreeData/*/tree.lua).",
      ],
    };
  }

  const regions = getByIdRegions(loaded.filePath, loaded.text);
  if (regions === null) {
    return {
      items: [],
      missingNodeIds: orderedIds,
      warnings: ["Passive tree Lua source is missing a top-level 'nodes' table."],
    };
  }
  const { nodesBody, jewelIds } = regions;
  const includeNeighbors = options.includeNeighbors === true;

  const targetNodes = new Map<number, TreeLuaNode>();
  const neighborNodes = new Map<number, TreeLuaNode>();
  const neighborAdj = new Map<number, Set<number>>();

  const recordDirected = (a: number, b: number): void => {
    if (a === b) return;
    let set = neighborAdj.get(a);
    if (set === undefined) {
      set = new Set<number>();
      neighborAdj.set(a, set);
    }
    set.add(b);
  };
  const recordUndirectedForTargets = (a: number, b: number): void => {
    if (a === b || a <= 0 || b <= 0) return;
    if (targetSet.has(a)) recordDirected(a, b);
    if (targetSet.has(b)) recordDirected(b, a);
  };

  if (!includeNeighbors) {
    // Fast path: targeted O(k) block extraction without scanning 5,400 unrelated nodes.
    for (const id of orderedIds) {
      const block = extractSingleNodeBlockFast(nodesBody, id);
      if (block !== null) {
        const parsed = parseTreeLuaNodeBlock(id, block);
        targetNodes.set(id, parsed);
        for (const nb of parsed.connections) {
          recordUndirectedForTargets(id, nb);
        }
      }
    }
  } else {
    const neighborRawBlocks = new Map<number, string>();
    const forwardNeededIds = new Set<number>();
    forEachLuaIdBlock(nodesBody, (id, entry) => {
      if (targetSet.has(id)) {
        const parsed = parseTreeLuaNodeBlock(id, entry);
        targetNodes.set(id, parsed);
        for (const nb of parsed.connections) {
          if (nb > 0 && nb !== id) {
            recordUndirectedForTargets(id, nb);
            if (!targetSet.has(nb)) forwardNeededIds.add(nb);
          }
        }
        return;
      }
      if (!entry.includes("connections")) return;
      const conns = extractConnectionIdsFast(entry);
      let touchesTarget = false;
      for (const nb of conns) {
        if (targetSet.has(nb)) {
          recordUndirectedForTargets(id, nb);
          touchesTarget = true;
        }
      }
      if (touchesTarget) neighborRawBlocks.set(id, entry);
    });
    for (const fid of forwardNeededIds) {
      if (!targetNodes.has(fid) && !neighborRawBlocks.has(fid)) {
        const blk = extractSingleNodeBlockFast(nodesBody, fid);
        if (blk !== null) neighborRawBlocks.set(fid, blk);
      }
    }
    for (const [nid, rawBlock] of neighborRawBlocks.entries()) {
      neighborNodes.set(nid, parseTreeLuaNodeBlock(nid, rawBlock));
    }
  }

  const zhLookup = getRuntimePassiveZhLookup(store);
  const needsInstillZh =
    [...targetNodes.values()].some((n) => n.isNotable && n.ascendancyName.length === 0) ||
    [...neighborNodes.values()].some((n) => n.isNotable && n.ascendancyName.length === 0);
  const instillZhById: ReadonlyMap<number, string> = needsInstillZh
    ? getInstillZhById(store)
    : new Map<number, string>();

  const items: Record<string, unknown>[] = [];
  const missingNodeIds: number[] = [];
  for (const id of orderedIds) {
    const node = targetNodes.get(id);
    if (node === undefined) {
      missingNodeIds.push(id);
      continue;
    }
    const undirectedNeighbors = [...(neighborAdj.get(id) ?? [])]
      .filter((nid) => {
        const nbNode = targetNodes.get(nid) ?? neighborNodes.get(nid);
        return nbNode === undefined || !nbNode.isOnlyImage;
      })
      .sort((a, b) => a - b);
    const hasAnyConnection =
      undirectedNeighbors.length > 0 ||
      (!includeNeighbors && !node.isBlighted && hasIncomingConnectionFast(nodesBody, id));
    items.push(
      serializeTreeNodeById({
        node,
        jewelIds,
        undirectedNeighbors,
        hasAnyConnection,
        targetNodes,
        neighborNodes,
        zhLookup,
        instillZhById,
        includeNeighbors,
        classFilter: options.classFilter,
        treeVersion: loaded.treeVersion,
        source: loaded.source,
      }),
    );
  }
  return { items, missingNodeIds, warnings: [] };
}
