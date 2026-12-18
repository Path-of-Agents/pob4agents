// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { foldHan, type NodeUnlockConstraint, selectLatestTreeVersion } from "@pob4agents/core";
import {
  findTreeLua,
  parseClassSpecsFromLua,
  parseJewelSlotsFromLua,
  readTreeLuaNodes,
} from "@pob4agents/lua-bridge";
import {
  expandZhTreeQueryTerms,
  getRuntimePassiveZhLookup,
  matchesExpandedAsciiTerm,
  type RuntimePassiveZhLookup,
} from "./data_query_tree_zh.js";
import type { GameDataStore } from "./store.js";

type RuntimeClassEntry = ReturnType<typeof parseClassSpecsFromLua>[number];

const TREE_1_0_VERSION = "1_0";
const TREE_1_0_ASSET_FILENAME = "tree_1_0.lua.gz";
const MAX_TREE_LUA_BYTES = 32 * 1024 * 1024;

export type PassiveTreeNodeEntryType =
  | "keystone"
  | "ascendancy_notable"
  | "notable"
  | "ascendancy_passive"
  | "passive_node";

export interface IndexedTreeNode {
  readonly nodeId: number;
  readonly name: string;
  readonly entryType: PassiveTreeNodeEntryType;
  readonly ascendancyName: string;
  readonly stats: readonly string[];
  readonly joinedStats: string;
  readonly unlockConstraint?: NodeUnlockConstraint | undefined;
}

interface PassiveTreeCatalog {
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
  readonly majorNodes: readonly IndexedTreeNode[];
  readonly smallNodes: readonly IndexedTreeNode[];
  readonly byId: ReadonlyMap<number, IndexedTreeNode>;
  readonly jewelSockets: readonly number[];
  readonly classes: readonly RuntimeClassEntry[];
}

interface CompiledTreeQuery {
  readonly rawLow: string;
  readonly folded: string;
  readonly hasAsciiLetters: boolean;
  readonly singularized: string;
  readonly canonicalPhrase: string;
  readonly expandedAsciiTerms: readonly string[];
}

const TREE_CATALOG_CACHE = new WeakMap<GameDataStore, PassiveTreeCatalog>();

function normalizeWhitespaceAndEscapes(raw: string): string {
  const unescaped = raw.replaceAll("\\n", " ").replaceAll("\\r", " ").replaceAll("\\t", " ");
  let out = "";
  let prevSpace = true;
  for (let i = 0; i < unescaped.length; i += 1) {
    const code = unescaped.charCodeAt(i);
    const isWs = code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
    if (isWs) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += unescaped.charAt(i);
      prevSpace = false;
    }
  }
  return prevSpace && out.length > 0 ? out.slice(0, -1) : out;
}

/**
 * Normalize Lua stat strings: split true multi-stat `\n` boundaries (followed by uppercase/sign/digit)
 * into separate stat lines while joining mid-sentence line wraps (followed by lowercase) with a space.
 */
function normalizeLuaStatLines(rawStats: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const raw of rawStats) {
    const normalizedBreaks = raw.replaceAll("\\r\\n", "\\n").replaceAll("\r\n", "\n");
    const pieces = normalizedBreaks.split(/\\n|\n/);
    let current = "";
    for (const rawPiece of pieces) {
      const piece = normalizeWhitespaceAndEscapes(rawPiece);
      if (piece.length === 0) {
        continue;
      }
      const firstCode = piece.charCodeAt(0);
      const isContinuation = firstCode >= 97 && firstCode <= 122;
      if (current.length > 0 && isContinuation) {
        current = `${current} ${piece}`;
      } else {
        if (current.length > 0) {
          out.push(current);
        }
        current = piece;
      }
    }
    if (current.length > 0) {
      out.push(current);
    }
  }
  return out;
}

function singularizeAsciiWord(word: string): string {
  if (word.length <= 3) {
    return word;
  }
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  if (
    word.length > 4 &&
    (word.endsWith("ches") ||
      word.endsWith("shes") ||
      word.endsWith("xes") ||
      word.endsWith("zes") ||
      word.endsWith("sses") ||
      (word.length > 5 && word.endsWith("uses") && !word.endsWith("auses")))
  ) {
    return word.slice(0, -2);
  }
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is") &&
    !word.endsWith("os")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

function singularizeAsciiWords(lowerText: string): string {
  let out = "";
  let wordStart = -1;
  for (let i = 0; i <= lowerText.length; i += 1) {
    const code = i < lowerText.length ? lowerText.charCodeAt(i) : -1;
    const isAsciiLetter = code >= 97 && code <= 122;
    if (isAsciiLetter) {
      if (wordStart < 0) {
        wordStart = i;
      }
    } else {
      if (wordStart >= 0) {
        out += singularizeAsciiWord(lowerText.slice(wordStart, i));
        wordStart = -1;
      }
      if (i < lowerText.length) {
        out += lowerText.charAt(i);
      }
    }
  }
  return out;
}

function hasAsciiLetter(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      return true;
    }
  }
  return false;
}

function canonicalizeTreePhrase(singularized: string): string {
  return singularized.replaceAll("maximum number of ", "maximum ");
}

function compileTreeQuery(rawQuery: string): CompiledTreeQuery {
  const rawLow = normalizeWhitespaceAndEscapes(rawQuery).toLowerCase();
  const folded = foldHan(rawLow);
  const ascii = hasAsciiLetter(rawLow);
  const singularized = ascii ? singularizeAsciiWords(rawLow) : rawLow;
  const canonicalPhrase = ascii ? canonicalizeTreePhrase(singularized) : singularized;
  const expandedAsciiTerms = expandZhTreeQueryTerms(rawQuery);
  return {
    rawLow,
    folded,
    hasAsciiLetters: ascii,
    singularized,
    canonicalPhrase,
    expandedAsciiTerms,
  };
}

function matchesTreeQuery(haystack: string, compiled: CompiledTreeQuery): boolean {
  if (compiled.rawLow.length === 0) {
    return true;
  }
  if (haystack.length === 0) {
    return false;
  }
  const norm = normalizeWhitespaceAndEscapes(haystack).toLowerCase();
  if (norm.includes(compiled.rawLow) || foldHan(norm).includes(compiled.folded)) {
    return true;
  }
  if (!compiled.hasAsciiLetters) {
    return false;
  }
  const sing = singularizeAsciiWords(norm);
  if (sing.includes(compiled.singularized)) {
    return true;
  }
  const canon = canonicalizeTreePhrase(sing);
  return canon.includes(compiled.canonicalPhrase);
}

function readGzipTreeFile(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_TREE_LUA_BYTES) {
      return null;
    }
    const buf = fs.readFileSync(filePath);
    if (buf.byteLength < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
      return null;
    }
    const text = zlib.gunzipSync(buf, { maxOutputLength: MAX_TREE_LUA_BYTES }).toString("utf8");
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function readNativeTreeFile(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_TREE_LUA_BYTES) {
      return null;
    }
    const text = fs.readFileSync(filePath, "utf8");
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

interface TreeSourceCandidate {
  readonly kind: "engine_tree_lua" | "bundled_tree_1_0";
  readonly filePath: string;
  readonly treeVersion: string;
}

function collectTreeSourceCandidates(store: GameDataStore): readonly TreeSourceCandidate[] {
  const candidates: TreeSourceCandidate[] = [];
  const nativeFound =
    store.engineDir !== undefined && store.engineDir.trim().length > 0
      ? findTreeLua(store.engineDir, undefined, { allowOverlay: false })
      : null;

  const nativeIsAtLeast10 =
    nativeFound !== null &&
    selectLatestTreeVersion([nativeFound.version, TREE_1_0_VERSION], "") === nativeFound.version;

  if (nativeFound !== null && nativeIsAtLeast10) {
    candidates.push({
      kind: "engine_tree_lua",
      filePath: nativeFound.filePath,
      treeVersion: nativeFound.version,
    });
  }

  candidates.push({
    kind: "bundled_tree_1_0",
    filePath: path.join(store.dataDir, TREE_1_0_ASSET_FILENAME),
    treeVersion: TREE_1_0_VERSION,
  });

  if (nativeFound !== null && !nativeIsAtLeast10) {
    candidates.push({
      kind: "engine_tree_lua",
      filePath: nativeFound.filePath,
      treeVersion: nativeFound.version,
    });
  }

  return candidates;
}

function buildPassiveTreeCatalog(
  text: string,
  treeVersion: string,
  source: "engine_tree_lua" | "bundled_tree_1_0",
): PassiveTreeCatalog | null {
  try {
    const rawNodes = readTreeLuaNodes(text);
    if (rawNodes.length === 0) {
      return null;
    }
    const jewelIds = new Set<number>(parseJewelSlotsFromLua(text).values());
    const classes = parseClassSpecsFromLua(text);

    const majorNodes: IndexedTreeNode[] = [];
    const smallNodes: IndexedTreeNode[] = [];
    const byId = new Map<number, IndexedTreeNode>();

    for (const node of rawNodes) {
      const isSocket =
        node.isJewelSocket || jewelIds.has(node.id) || node.name.toLowerCase() === "jewel socket";
      if (isSocket) {
        jewelIds.add(node.id);
      }
      const isClassStart =
        node.hasClassesStart || (node.classStartIndex !== null && node.classStartIndex >= 0);
      if (node.isOnlyImage || node.isMastery || isSocket || isClassStart) {
        continue;
      }
      const stats = normalizeLuaStatLines(node.stats);
      if (node.name.length === 0 && stats.length === 0) {
        continue;
      }
      if (node.isAscendancyStart && stats.length === 0) {
        continue;
      }

      const isAsc = node.ascendancyName.length > 0;
      const entryType: PassiveTreeNodeEntryType = node.isKeystone
        ? "keystone"
        : node.isNotable
          ? isAsc
            ? "ascendancy_notable"
            : "notable"
          : isAsc
            ? "ascendancy_passive"
            : "passive_node";

      const indexed: IndexedTreeNode = {
        nodeId: node.id,
        name: node.name,
        entryType,
        ascendancyName: node.ascendancyName,
        stats,
        joinedStats: stats.join(" "),
        ...(node.unlockConstraint !== undefined ? { unlockConstraint: node.unlockConstraint } : {}),
      };
      byId.set(node.id, indexed);
      if (
        entryType === "keystone" ||
        entryType === "notable" ||
        entryType === "ascendancy_notable"
      ) {
        majorNodes.push(indexed);
      } else {
        smallNodes.push(indexed);
      }
    }

    if (majorNodes.length === 0 && smallNodes.length === 0 && classes.length === 0) {
      return null;
    }

    return {
      treeVersion,
      source,
      majorNodes,
      smallNodes,
      byId,
      jewelSockets: [...jewelIds].sort((a, b) => a - b),
      classes,
    };
  } catch {
    return null;
  }
}

function getPassiveTreeCatalog(store: GameDataStore): PassiveTreeCatalog | null {
  const cached = TREE_CATALOG_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }

  for (const cand of collectTreeSourceCandidates(store)) {
    const text =
      cand.kind === "bundled_tree_1_0"
        ? readGzipTreeFile(cand.filePath)
        : readNativeTreeFile(cand.filePath);
    if (text === null) {
      continue;
    }
    const catalog = buildPassiveTreeCatalog(text, cand.treeVersion, cand.kind);
    if (catalog !== null) {
      TREE_CATALOG_CACHE.set(store, catalog);
      return catalog;
    }
  }

  // Never negatively cache `null` so a store recovers if engine/tree files are installed later.
  return null;
}

function matchesExpandedTerms(
  combinedLower: string,
  expandedAsciiTerms: readonly string[],
): boolean {
  if (expandedAsciiTerms.length === 0 || combinedLower.length === 0) {
    return false;
  }
  return expandedAsciiTerms.every((term) => matchesExpandedAsciiTerm(combinedLower, term));
}

function nodeMatchesQuery(
  node: IndexedTreeNode,
  compiled: CompiledTreeQuery,
  zhLookup: RuntimePassiveZhLookup,
): boolean {
  if (matchesTreeQuery(node.name, compiled)) {
    return true;
  }
  if (node.ascendancyName.length > 0 && matchesTreeQuery(node.ascendancyName, compiled)) {
    return true;
  }
  if (node.stats.some((s) => matchesTreeQuery(s, compiled))) {
    return true;
  }
  if (node.joinedStats.length > 0 && matchesTreeQuery(node.joinedStats, compiled)) {
    return true;
  }
  if (compiled.expandedAsciiTerms.length > 0) {
    const combinedLower = normalizeWhitespaceAndEscapes(
      `${node.name} ${node.ascendancyName} ${node.joinedStats}`,
    ).toLowerCase();
    if (matchesExpandedTerms(combinedLower, compiled.expandedAsciiTerms)) {
      return true;
    }
  }
  if (zhLookup.enToZh.size > 0 && compiled.rawLow.length > 0) {
    const zhName = zhLookup.enToZh.get(node.name.toLowerCase());
    if (zhName !== undefined && matchesTreeQuery(zhName, compiled)) {
      return true;
    }
    for (const st of node.stats) {
      const zhStat = zhLookup.enToZh.get(st.toLowerCase());
      if (zhStat !== undefined && matchesTreeQuery(zhStat, compiled)) {
        return true;
      }
    }
  }
  return false;
}

function serializeTreeNode(
  node: IndexedTreeNode,
  catalog: PassiveTreeCatalog,
  zhLookup: RuntimePassiveZhLookup,
): Record<string, unknown> {
  const zhName = zhLookup.enToZh.get(node.name.toLowerCase());
  return {
    entryType: node.entryType,
    nodeId: node.nodeId,
    name: node.name,
    ...(zhName !== undefined ? { zhCn: zhName } : {}),
    ...(node.ascendancyName.length > 0 ? { ascendancyName: node.ascendancyName } : {}),
    ...(node.unlockConstraint !== undefined ? { unlockConstraint: node.unlockConstraint } : {}),
    stats: node.stats,
    treeVersion: catalog.treeVersion,
    source: catalog.source,
  };
}

export function queryTreeData(
  store: GameDataStore,
  rawQuery: string,
  limit: number,
): {
  readonly items: Record<string, unknown>[];
  readonly totalMatched: number;
  readonly warnings: readonly string[];
} {
  const compiled = compileTreeQuery(rawQuery);
  const catalog = getPassiveTreeCatalog(store);
  const zhLookup = getRuntimePassiveZhLookup(store);
  const warnings: string[] = [];
  if (catalog === null) {
    warnings.push(
      "Full passive tree unavailable (no local engine TreeData/*/tree.lua or bundled tree_1_0.lua.gz); returning instillable notable subset only.",
    );
  }

  const out: Record<string, unknown>[] = [];
  const seenNodeIds = new Set<number>();
  let totalMatched = 0;

  const recordMatch = (entry: Record<string, unknown>): void => {
    totalMatched += 1;
    if (out.length < limit) {
      out.push(entry);
    }
  };

  // 1. Instillable notables (preserve backward-compatible `notable_instill` schema & priority)
  for (const inst of store.getRuneInstillData().instills) {
    const liveNode = catalog?.byId.get(inst.nodeId);
    const instCombined =
      compiled.expandedAsciiTerms.length > 0
        ? normalizeWhitespaceAndEscapes(`${inst.name} ${inst.stats.join(" ")}`).toLowerCase()
        : "";
    const matched =
      matchesTreeQuery(inst.name, compiled) ||
      matchesTreeQuery(inst.zhCn, compiled) ||
      inst.stats.some((s) => matchesTreeQuery(s, compiled)) ||
      (inst.stats.length > 1 && matchesTreeQuery(inst.stats.join(" "), compiled)) ||
      matchesExpandedTerms(instCombined, compiled.expandedAsciiTerms) ||
      (liveNode !== undefined && nodeMatchesQuery(liveNode, compiled, zhLookup));
    if (matched) {
      seenNodeIds.add(inst.nodeId);
      recordMatch({ entryType: "notable_instill", ...inst });
    }
  }

  if (catalog === null) {
    return { items: out, totalMatched, warnings };
  }

  // 2. Exact class/ascendancy specs & jewel sockets when explicitly queried
  const emittedClassKeys = new Set<string>();
  const singleExpanded =
    compiled.expandedAsciiTerms.length === 1 ? compiled.expandedAsciiTerms[0] : undefined;
  if (compiled.rawLow.length > 0) {
    if (
      catalog.jewelSockets.length > 0 &&
      (matchesTreeQuery("jewel socket", compiled) ||
        matchesExpandedTerms("jewel socket", compiled.expandedAsciiTerms))
    ) {
      recordMatch({
        entryType: "jewel_sockets",
        count: catalog.jewelSockets.length,
        nodeIds: catalog.jewelSockets,
      });
    }
    for (const c of catalog.classes) {
      const clsLow = c.className.toLowerCase();
      const ascLow = c.ascendancyName.toLowerCase();
      const isExactClassOrAsc =
        (ascLow.length === 0 && (clsLow === compiled.rawLow || clsLow === singleExpanded)) ||
        (ascLow.length > 0 && (ascLow === compiled.rawLow || ascLow === singleExpanded));
      if (isExactClassOrAsc) {
        const key = `${c.classId}:${c.ascendId}`;
        emittedClassKeys.add(key);
        recordMatch({ entryType: "class_spec", ...c });
      }
    }
  }

  // 3. Non-instill keystones, notables, and ascendancy notables from full passive tree
  for (const node of catalog.majorNodes) {
    if (seenNodeIds.has(node.nodeId)) {
      continue;
    }
    if (nodeMatchesQuery(node, compiled, zhLookup)) {
      seenNodeIds.add(node.nodeId);
      recordMatch(serializeTreeNode(node, catalog, zhLookup));
    }
  }

  // 4. Remaining partial class/ascendancy spec matches
  for (const c of catalog.classes) {
    const key = `${c.classId}:${c.ascendId}`;
    if (emittedClassKeys.has(key)) {
      continue;
    }
    const classCombined = `${c.className} ${c.ascendancyName}`.toLowerCase();
    if (
      matchesTreeQuery(c.ascendancyName || c.className, compiled) ||
      matchesTreeQuery(c.className, compiled) ||
      matchesExpandedTerms(classCombined, compiled.expandedAsciiTerms)
    ) {
      emittedClassKeys.add(key);
      recordMatch({ entryType: "class_spec", ...c });
    }
  }

  // 5. Small passive & ascendancy passive nodes from full passive tree
  for (const node of catalog.smallNodes) {
    if (seenNodeIds.has(node.nodeId)) {
      continue;
    }
    if (nodeMatchesQuery(node, compiled, zhLookup)) {
      seenNodeIds.add(node.nodeId);
      recordMatch(serializeTreeNode(node, catalog, zhLookup));
    }
  }

  return { items: out, totalMatched, warnings };
}

export interface ResolvedPassiveTreeNode {
  readonly id: number;
  readonly name: string;
  readonly stats: readonly string[];
}

/**
 * Resolve allocated passive node IDs against the cached PoE2 passive tree catalog
 * (`engine_tree_lua` or bundled `assets/data/tree_1_0.lua.gz`) with zero engine RPCs.
 */
export function resolvePassiveNodesByIds(
  store: GameDataStore,
  nodeIds: readonly number[],
): readonly ResolvedPassiveTreeNode[] {
  if (nodeIds.length === 0) {
    return [];
  }
  const catalog = getPassiveTreeCatalog(store);
  if (catalog === null) {
    return [];
  }
  const out: ResolvedPassiveTreeNode[] = [];
  const seen = new Set<number>();
  for (const rawId of nodeIds) {
    if (!Number.isFinite(rawId)) {
      continue;
    }
    const id = Math.trunc(rawId);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const node = catalog.byId.get(id);
    if (node !== undefined) {
      out.push({ id: node.nodeId, name: node.name, stats: node.stats });
    }
  }
  return out;
}
