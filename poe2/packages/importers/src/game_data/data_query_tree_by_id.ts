// SPDX-License-Identifier: GPL-3.0-only
import {
  evaluateWeaponSetEligibility,
  extractLuaTableBody,
  forEachLuaIdBlock,
} from "@pob4agents/game-data";
import {
  loadBundledOrEngineTreeLua,
  parseJewelSlotsFromLua,
  parseTreeLuaNodeBlock,
  type TreeLuaNode,
} from "@pob4agents/lua-bridge";
import { normalizeLuaStatLines } from "./data_query_tree.js";
import { getRuntimePassiveZhLookup, type RuntimePassiveZhLookup } from "./data_query_tree_zh.js";
import type { GameDataStore } from "./store.js";

const RE_CONN_ID = /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*(\d+)/g;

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
}

export interface TreeDataByIdResult {
  readonly items: Record<string, unknown>[];
  readonly missingNodeIds: readonly number[];
  readonly warnings: readonly string[];
}

function classifyNodeEntryType(
  node: TreeLuaNode,
  jewelIds: ReadonlySet<number>,
): {
  readonly entryType: PassiveTreeByIdEntryType;
  readonly isClassStart: boolean;
  readonly isJewelSocket: boolean;
} {
  const isClassStart =
    node.hasClassesStart || (node.classStartIndex !== null && node.classStartIndex >= 0);
  const isJewelSocket =
    node.isJewelSocket || jewelIds.has(node.id) || node.name.toLowerCase() === "jewel socket";
  const isAsc = node.ascendancyName.length > 0;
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
  node: TreeLuaNode,
  zhLookup: RuntimePassiveZhLookup,
  instillZhById: ReadonlyMap<number, string>,
): string | undefined {
  const fromInstill = instillZhById.get(node.id);
  if (fromInstill !== undefined && fromInstill.length > 0) {
    return fromInstill;
  }
  if (node.name.length === 0) {
    return undefined;
  }
  return zhLookup.enToZh.get(node.name.toLowerCase());
}

/** Find the closing `}` matching the `{` at `braceStart` respecting Lua strings. */
function findMatchingBrace(text: string, braceStart: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = braceStart; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 123) {
      depth += 1;
    } else if (ch === 125) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Fast O(1)-slice locator for `[id]={...}` inside `nodes={...}` (handles minified & formatted Lua). */
function extractSingleNodeBlockFast(nodesRegion: string, id: number): string | null {
  const prefix = `[${id}]`;
  let searchFrom = 0;
  while (searchFrom < nodesRegion.length) {
    const idx = nodesRegion.indexOf(prefix, searchFrom);
    if (idx < 0) return null;
    // Must begin at start of region or right after newline/comma/tab/space (not inside another number/string).
    if (idx > 0) {
      const prev = nodesRegion.charCodeAt(idx - 1);
      if (prev !== 10 && prev !== 13 && prev !== 9 && prev !== 32 && prev !== 44 && prev !== 123) {
        searchFrom = idx + prefix.length;
        continue;
      }
    }
    let pos = idx + prefix.length;
    while (
      pos < nodesRegion.length &&
      (nodesRegion.charCodeAt(pos) === 32 || nodesRegion.charCodeAt(pos) === 9)
    ) {
      pos += 1;
    }
    if (nodesRegion.charCodeAt(pos) !== 61) {
      searchFrom = idx + prefix.length;
      continue;
    }
    pos += 1;
    while (
      pos < nodesRegion.length &&
      (nodesRegion.charCodeAt(pos) === 32 || nodesRegion.charCodeAt(pos) === 9)
    ) {
      pos += 1;
    }
    if (nodesRegion.charCodeAt(pos) !== 123) {
      searchFrom = idx + prefix.length;
      continue;
    }
    const closeIdx = findMatchingBrace(nodesRegion, pos);
    if (closeIdx < 0) return null;
    const candidate = nodesRegion.slice(pos + 1, closeIdx);
    // Guard against matching a nested `[id]={...}` inside `options` or `connections` by requiring `group` or `name` or `skill`.
    if (
      candidate.includes("group=") ||
      candidate.includes("group =") ||
      candidate.includes('["group"]') ||
      candidate.includes("skill=") ||
      candidate.includes("skill =") ||
      candidate.includes("name=") ||
      candidate.includes("name =")
    ) {
      return candidate;
    }
    searchFrom = closeIdx + 1;
  }
  return null;
}

function isInsideLuaStringOrCommentOnLine(text: string, pos: number): boolean {
  let lineStart = text.lastIndexOf("\n", pos - 1);
  lineStart = lineStart < 0 ? 0 : lineStart + 1;
  let inStr = false;
  for (let i = lineStart; i < pos; i += 1) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 45 && i + 1 < pos && text.charCodeAt(i + 1) === 45) {
      return true;
    }
  }
  return inStr;
}

/** Fast reverse-edge check: does any other node's `connections` reference `id` outside strings/comments? */
function hasIncomingConnectionFast(nodesRegion: string, id: number): boolean {
  const idStr = String(id);
  let from = 0;
  while (from < nodesRegion.length) {
    const idx = nodesRegion.indexOf(idStr, from);
    if (idx < 0) return false;
    from = idx + idStr.length;
    const after =
      idx + idStr.length < nodesRegion.length ? nodesRegion.charCodeAt(idx + idStr.length) : 0;
    if (after >= 48 && after <= 57) continue;
    let p = idx - 1;
    while (p >= 0 && (nodesRegion.charCodeAt(p) === 32 || nodesRegion.charCodeAt(p) === 9)) p -= 1;
    if (p < 0 || nodesRegion.charCodeAt(p) !== 61) continue;
    p -= 1;
    while (p >= 0 && (nodesRegion.charCodeAt(p) === 32 || nodesRegion.charCodeAt(p) === 9)) p -= 1;
    let isIdKey = false;
    if (p >= 1 && nodesRegion.charCodeAt(p) === 100 && nodesRegion.charCodeAt(p - 1) === 105) {
      const before = p - 2 >= 0 ? nodesRegion.charCodeAt(p - 2) : 0;
      const isIdent =
        (before >= 48 && before <= 57) ||
        (before >= 65 && before <= 90) ||
        (before >= 97 && before <= 122) ||
        before === 95;
      isIdKey = !isIdent;
    } else if (p >= 5 && nodesRegion.charCodeAt(p) === 93) {
      const bracketStart = nodesRegion.lastIndexOf("[", p);
      if (bracketStart >= 0 && p - bracketStart <= 10) {
        isIdKey = nodesRegion.slice(bracketStart + 1, p).trim() === '"id"';
      }
    }
    if (isIdKey && !isInsideLuaStringOrCommentOnLine(nodesRegion, idx)) {
      return true;
    }
  }
  return false;
}

function looksLikeBalancedMultilineTableSlice(
  luaText: string,
  bodyStart: number,
  endMarker: number,
): boolean {
  const afterClose = endMarker + 3;
  if (
    afterClose < luaText.length &&
    luaText.charCodeAt(afterClose) !== 10 &&
    luaText.charCodeAt(afterClose) !== 13
  ) {
    return false;
  }
  let head = bodyStart;
  while (head < endMarker && luaText.charCodeAt(head) <= 32) head += 1;
  let tail = endMarker - 1;
  while (tail >= head && luaText.charCodeAt(tail) <= 32) tail -= 1;
  if (head > tail) return true;
  const firstCh = luaText.charCodeAt(head);
  const lastCh = luaText.charCodeAt(tail);
  const validStart =
    firstCh === 91 ||
    (firstCh >= 65 && firstCh <= 90) ||
    (firstCh >= 97 && firstCh <= 122) ||
    firstCh === 95;
  const validEnd = lastCh === 125 || lastCh === 44;
  if (!validStart || !validEnd) return false;
  // Verify the final entry line ends with balanced braces outside Lua strings.
  let lastLineStart = luaText.lastIndexOf("\n", tail);
  lastLineStart = lastLineStart < bodyStart ? bodyStart : lastLineStart + 1;
  let depth = 0;
  let inStr = false;
  for (let i = lastLineStart; i <= tail; i += 1) {
    const ch = luaText.charCodeAt(i);
    if (inStr) {
      if (ch === 92) {
        i += 1;
        continue;
      }
      if (ch === 34) inStr = false;
    } else if (ch === 34) {
      inStr = true;
    } else if (ch === 123) {
      depth += 1;
    } else if (ch === 125) {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return !inStr && depth === 0;
}

function extractTopLevelTableFast(luaText: string, key: string): string | null {
  const needle = `\n${key}={`;
  const idx = luaText.indexOf(needle);
  if (idx >= 0) {
    const bodyStart = idx + needle.length;
    if (luaText.charCodeAt(bodyStart) === 10 || luaText.charCodeAt(bodyStart) === 13) {
      const endMarker = luaText.indexOf("\n},", bodyStart);
      if (
        endMarker >= bodyStart &&
        looksLikeBalancedMultilineTableSlice(luaText, bodyStart, endMarker)
      ) {
        return luaText.slice(bodyStart, endMarker);
      }
    } else {
      const close = findMatchingBrace(luaText, bodyStart - 1);
      if (close >= bodyStart) {
        return luaText.slice(bodyStart, close);
      }
    }
  }
  return extractLuaTableBody(luaText, key, { topLevelReturn: true });
}

interface CachedByIdRegions {
  readonly key: string;
  readonly nodesBody: string;
  readonly jewelIds: ReadonlySet<number>;
}

let cachedByIdRegions: CachedByIdRegions | null = null;

function getByIdRegions(
  filePath: string,
  luaText: string,
): { readonly nodesBody: string; readonly jewelIds: ReadonlySet<number> } | null {
  const key = `${filePath}::${luaText.length}`;
  if (cachedByIdRegions !== null && cachedByIdRegions.key === key) {
    return cachedByIdRegions;
  }
  const nodesBody = extractTopLevelTableFast(luaText, "nodes");
  if (nodesBody === null) {
    return null;
  }
  const jewelIds = new Set<number>();
  const jewelBody = extractTopLevelTableFast(luaText, "jewelSlots");
  if (jewelBody !== null) {
    for (const m of jewelBody.matchAll(/=\s*(\d+)/g)) {
      const n = Number.parseInt(m[1] ?? "", 10);
      if (Number.isInteger(n) && n > 0) jewelIds.add(n);
    }
  } else {
    for (const nid of parseJewelSlotsFromLua(luaText).values()) {
      jewelIds.add(nid);
    }
  }
  cachedByIdRegions = { key, nodesBody, jewelIds };
  return cachedByIdRegions;
}

function extractConnectionIdsFast(entry: string): number[] {
  if (!entry.includes("connections")) {
    return [];
  }
  const body = extractLuaTableBody(entry, "connections");
  if (body === null) {
    return [];
  }
  const ids: number[] = [];
  RE_CONN_ID.lastIndex = 0;
  let m = RE_CONN_ID.exec(body);
  while (m !== null) {
    const n = Number.parseInt(m[1] ?? "", 10);
    if (Number.isInteger(n) && n > 0) ids.push(n);
    m = RE_CONN_ID.exec(body);
  }
  return ids;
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
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
}): Record<string, unknown> {
  const { node, jewelIds } = params;
  const { entryType, isClassStart, isJewelSocket } = classifyNodeEntryType(node, jewelIds);
  const isAnointOnly =
    node.isBlighted ||
    (!params.hasAnyConnection &&
      !isClassStart &&
      !node.isAscendancyStart &&
      node.ascendancyName.length === 0);
  const elig = evaluateWeaponSetEligibility({
    isClassStart,
    isAscendancyStart: node.isAscendancyStart,
    isAscendancy: node.ascendancyName.length > 0,
    ascendancyName: node.ascendancyName,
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
  const zhCn = resolveZhName(node, params.zhLookup, params.instillZhById);
  const stats = normalizeLuaStatLines(node.stats);

  const record: Record<string, unknown> = {
    nodeId: node.id,
    name: node.name,
    ...(zhCn !== undefined ? { zhCn } : {}),
    entryType,
    ascendancyName: node.ascendancyName,
    stats,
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
      const nbClass = classifyNodeEntryType(nb, jewelIds);
      const nbElig = evaluateWeaponSetEligibility({
        isClassStart: nbClass.isClassStart,
        isAscendancyStart: nb.isAscendancyStart,
        isAscendancy: nb.ascendancyName.length > 0,
        ascendancyName: nb.ascendancyName,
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
      const nbZh = resolveZhName(nb, params.zhLookup, params.instillZhById);
      return {
        nodeId: nb.id,
        name: nb.name,
        ...(nbZh !== undefined ? { zhCn: nbZh } : {}),
        entryType: nbClass.entryType,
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
        treeVersion: loaded.treeVersion,
        source: loaded.source,
      }),
    );
  }
  return { items, missingNodeIds, warnings: [] };
}
