// SPDX-License-Identifier: GPL-3.0-only
import type { NodeUnlockConstraint } from "@pob4agents/game-data";
import {
  loadParsedBundledOrEngineTree,
  type ParsedTreeBundle,
  type RuntimeClassEntry,
  type TreeLuaClassOption,
} from "@pob4agents/lua-bridge";
import {
  extractNormalizedSwitchVariants,
  type NormalizedSwitchVariant,
  normalizeLuaStatLines,
  normalizeWhitespaceAndEscapes,
  type ResolvedTreeClassFilter,
  resolveTreeNodeForClass,
} from "./data_query_tree_class.js";
import {
  type CompiledTreeQuery,
  compileTreeQuery,
  fieldsMatchQuery,
  matchesExpandedTerms,
  matchesTreeQuery,
} from "./data_query_tree_match.js";
import { getRuntimePassiveZhLookup, type RuntimePassiveZhLookup } from "./data_query_tree_zh.js";
import type { GameDataStore } from "./store.js";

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
  readonly isSwitchable: boolean;
  readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  readonly switchVariants: readonly NormalizedSwitchVariant[];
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

const TREE_CATALOG_CACHE = new WeakMap<GameDataStore, PassiveTreeCatalog>();

export { normalizeLuaStatLines };

function buildPassiveTreeCatalogFromBundle(bundle: ParsedTreeBundle): PassiveTreeCatalog | null {
  try {
    const rawNodes = bundle.nodes;
    if (rawNodes.length === 0) {
      return null;
    }
    const jewelIds = new Set<number>(bundle.jewelSlots.values());
    const classes = bundle.classSpecs;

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

      const switchVariants = extractNormalizedSwitchVariants(node, stats);
      const indexed: IndexedTreeNode = {
        nodeId: node.id,
        name: node.name,
        entryType,
        ascendancyName: node.ascendancyName,
        stats,
        joinedStats: stats.join(" "),
        isSwitchable: node.isSwitchable,
        ...(node.classOptions !== undefined ? { classOptions: node.classOptions } : {}),
        switchVariants,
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
      treeVersion: bundle.treeVersion,
      source: bundle.source,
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

  const loaded = loadParsedBundledOrEngineTree({
    engineDir: store.engineDir,
    dataDir: store.dataDir,
    runtimeDir: store.runtimeDir,
    env: store.env,
    preferBundled: false,
  });
  if (loaded !== null) {
    const catalog = buildPassiveTreeCatalogFromBundle(loaded.bundle);
    if (catalog !== null) {
      TREE_CATALOG_CACHE.set(store, catalog);
      return catalog;
    }
    if (loaded.bundle.source === "engine_tree_lua") {
      const bundled = loadParsedBundledOrEngineTree({
        dataDir: store.dataDir,
        runtimeDir: store.runtimeDir,
        env: store.env,
        preferBundled: true,
      });
      if (bundled !== null) {
        const fallbackCatalog = buildPassiveTreeCatalogFromBundle(bundled.bundle);
        if (fallbackCatalog !== null) {
          TREE_CATALOG_CACHE.set(store, fallbackCatalog);
          return fallbackCatalog;
        }
      }
    }
  }

  // Never negatively cache `null` so a store recovers if engine/tree files are installed later.
  return null;
}

function nodeMatchesQuery(
  node: IndexedTreeNode,
  compiled: CompiledTreeQuery,
  zhLookup: RuntimePassiveZhLookup,
): boolean {
  return fieldsMatchQuery(
    node.name,
    node.ascendancyName,
    node.stats,
    node.joinedStats,
    compiled,
    zhLookup,
  );
}

function findMatchingSwitchVariantKeys(
  node: IndexedTreeNode,
  compiled: CompiledTreeQuery,
  zhLookup: RuntimePassiveZhLookup,
): readonly string[] {
  if (node.switchVariants.length === 0) {
    return [];
  }
  const matched: string[] = [];
  for (const variant of node.switchVariants) {
    if (
      fieldsMatchQuery(
        variant.name,
        variant.ascendancyName,
        variant.stats,
        variant.joinedStats,
        compiled,
        zhLookup,
      )
    ) {
      matched.push(variant.key);
    }
  }
  return matched;
}

function serializeTreeNode(
  node: IndexedTreeNode,
  catalog: PassiveTreeCatalog,
  zhLookup: RuntimePassiveZhLookup,
  classFilter?: ResolvedTreeClassFilter | undefined,
  matchedSwitchVariants?: readonly string[] | undefined,
): Record<string, unknown> {
  const resolved = resolveTreeNodeForClass(node, node.stats, node.switchVariants, classFilter);
  const zhName = zhLookup.enToZh.get(resolved.name.toLowerCase());
  return {
    entryType: node.entryType,
    nodeId: node.nodeId,
    name: resolved.name,
    ...(zhName !== undefined ? { zhCn: zhName } : {}),
    ...(resolved.ascendancyName.length > 0 ? { ascendancyName: resolved.ascendancyName } : {}),
    ...(resolved.resolvedClass !== undefined ? { resolvedClass: resolved.resolvedClass } : {}),
    ...(matchedSwitchVariants !== undefined && matchedSwitchVariants.length > 0
      ? { matchedSwitchVariants }
      : {}),
    ...(resolved.switchVariants !== undefined ? { switchVariants: resolved.switchVariants } : {}),
    ...(node.unlockConstraint !== undefined ? { unlockConstraint: node.unlockConstraint } : {}),
    stats: resolved.stats,
    treeVersion: catalog.treeVersion,
    source: catalog.source,
  };
}

interface NodeScanContext {
  readonly catalog: PassiveTreeCatalog;
  readonly compiled: CompiledTreeQuery;
  readonly zhLookup: RuntimePassiveZhLookup;
  readonly classFilter?: ResolvedTreeClassFilter | undefined;
  readonly seenNodeIds: Set<number>;
  readonly recordMatch: (entry: Record<string, unknown>) => void;
}

function emitSwitchedClassOverrides(ctx: NodeScanContext): void {
  const { catalog, compiled, zhLookup, classFilter, seenNodeIds, recordMatch } = ctx;
  if (classFilter === undefined) {
    return;
  }
  for (const bucket of [catalog.majorNodes, catalog.smallNodes] as const) {
    for (const node of bucket) {
      if (!node.isSwitchable || node.switchVariants.length === 0) {
        continue;
      }
      const resolved = resolveTreeNodeForClass(node, node.stats, node.switchVariants, classFilter);
      if (!resolved.switchedDiff) {
        continue;
      }
      if (
        fieldsMatchQuery(
          resolved.name,
          resolved.ascendancyName,
          resolved.stats,
          resolved.stats.join(" "),
          compiled,
          zhLookup,
        )
      ) {
        seenNodeIds.add(node.nodeId);
        recordMatch(serializeTreeNode(node, catalog, zhLookup, classFilter));
      }
    }
  }
}

function scanIndexedNodeBucket(bucket: readonly IndexedTreeNode[], ctx: NodeScanContext): void {
  const { catalog, compiled, zhLookup, classFilter, seenNodeIds, recordMatch } = ctx;
  const variantOnlyHits: { readonly node: IndexedTreeNode; readonly keys: readonly string[] }[] =
    [];
  for (const node of bucket) {
    if (seenNodeIds.has(node.nodeId)) {
      continue;
    }
    if (classFilter !== undefined) {
      const resolved = resolveTreeNodeForClass(node, node.stats, node.switchVariants, classFilter);
      const joined = resolved.switched ? resolved.stats.join(" ") : node.joinedStats;
      if (
        fieldsMatchQuery(
          resolved.name,
          resolved.ascendancyName,
          resolved.stats,
          joined,
          compiled,
          zhLookup,
        )
      ) {
        seenNodeIds.add(node.nodeId);
        recordMatch(serializeTreeNode(node, catalog, zhLookup, classFilter));
      }
      continue;
    }
    if (nodeMatchesQuery(node, compiled, zhLookup)) {
      seenNodeIds.add(node.nodeId);
      recordMatch(serializeTreeNode(node, catalog, zhLookup));
    } else if (node.switchVariants.length > 0) {
      const variantKeys = findMatchingSwitchVariantKeys(node, compiled, zhLookup);
      if (variantKeys.length > 0) {
        variantOnlyHits.push({ node, keys: variantKeys });
      }
    }
  }
  for (const hit of variantOnlyHits) {
    if (seenNodeIds.has(hit.node.nodeId)) {
      continue;
    }
    seenNodeIds.add(hit.node.nodeId);
    recordMatch(serializeTreeNode(hit.node, catalog, zhLookup, undefined, hit.keys));
  }
}

export function queryTreeData(
  store: GameDataStore,
  rawQuery: string,
  limit: number,
  options: { readonly classFilter?: ResolvedTreeClassFilter | undefined } = {},
): {
  readonly items: Record<string, unknown>[];
  readonly totalMatched: number;
  readonly warnings: readonly string[];
} {
  const classFilter = options.classFilter;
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

  const scanCtx: NodeScanContext | null =
    catalog !== null
      ? { catalog, compiled, zhLookup, classFilter, seenNodeIds, recordMatch }
      : null;

  // 0. When --class is set, surface class-switched overrides matching the query first (major then small).
  if (scanCtx !== null) {
    emitSwitchedClassOverrides(scanCtx);
  }

  // 1. Instillable notables (preserve backward-compatible `notable_instill` schema & priority)
  for (const inst of store.getRuneInstillData().instills) {
    if (seenNodeIds.has(inst.nodeId)) {
      continue;
    }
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
      recordMatch({
        entryType: "notable_instill",
        ...inst,
        ...(classFilter !== undefined ? { resolvedClass: classFilter.resolvedClass } : {}),
      });
    }
  }

  if (catalog === null || scanCtx === null) {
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
  scanIndexedNodeBucket(catalog.majorNodes, scanCtx);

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
  scanIndexedNodeBucket(catalog.smallNodes, scanCtx);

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
