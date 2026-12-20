// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { normalizeAscendancyIdentity, resolvePoe2ClassOrAscendancyEn } from "@pob4agents/game-data";
import {
  type LoadBundledTreeLuaOptions,
  loadBundledOrEngineTreeLua,
  parseClassSpecsFromLua,
  parseTreeGraphFromLua,
  type RuntimeClassEntry,
  type TreeNodeSwitchContext,
} from "@pob4agents/lua-bridge";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_WEAPON_SET_POINTS,
  WEAPON_SET_POINTS_CEILING,
} from "@pob4agents/schema";
import type { TreeGraph } from "@pob4agents/solvers";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import { parseTreeTopologyFromLua, type RuntimeTreeTopology } from "../jewel/topology.js";

const MANIFOLD_MASTER_NODE_ID = 50042;
const WITCHHUNTER_WEAPON_MASTER_NODE_ID = 8272;

function hasManifoldMasterNode(tree: OfflineRoutingTree, ids: readonly number[]): boolean {
  for (const id of ids) {
    if (id === MANIFOLD_MASTER_NODE_ID) {
      return true;
    }
    const nd = tree.graph.nodes.get(id);
    if (nd?.isAscendancy === true && nd.name.trim().toLowerCase() === "manifold master") {
      return true;
    }
  }
  return false;
}

export interface OfflineRoutingTree {
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
  readonly filePath: string;
  readonly topology: RuntimeTreeTopology;
  readonly graph: TreeGraph;
  readonly classStartByName: ReadonlyMap<string, readonly number[]>;
  readonly classStartById: ReadonlyMap<number, readonly number[]>;
  readonly ascStartByName: ReadonlyMap<string, readonly number[]>;
  readonly classSpecs: readonly RuntimeClassEntry[];
}

const offlineTreeCache = new Map<string, OfflineRoutingTree>();
const specializedGraphCache = new WeakMap<OfflineRoutingTree, Map<string, TreeGraph>>();

/**
 * Resolve a class/ascendancy-specialized `TreeGraph` over a cached `OfflineRoutingTree`
 * so `isSwitchable` starting/ascendancy nodes expose the target class's name and stats.
 */
export function resolveOfflineGraphForClass(
  tree: OfflineRoutingTree,
  context?: TreeNodeSwitchContext | undefined,
): TreeGraph {
  const cls = context?.className?.trim() ?? "";
  const asc = context?.ascendClassName?.trim() ?? "";
  if (cls.length === 0 && asc.length === 0) {
    return tree.graph;
  }
  const key = `${cls.toLowerCase()}\0${asc.toLowerCase()}`;
  let perTree = specializedGraphCache.get(tree);
  if (perTree === undefined) {
    perTree = new Map<string, TreeGraph>();
    specializedGraphCache.set(tree, perTree);
  }
  const cached = perTree.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const { graph } = topologyToTreeGraph(tree.topology, tree.graph.goldRespecPrices, {
    ...(cls.length > 0 ? { className: cls } : {}),
    ...(asc.length > 0 ? { ascendClassName: asc } : {}),
  });
  perTree.set(key, graph);
  return graph;
}

/**
 * Daemon-free loader for the PoE2 passive routing graph (prefers bundled `tree_1_0.lua.gz`
 * unless `--engine-dir` was explicitly specified). Cached per `filePath` in-process.
 */
export function loadOfflineRoutingTree(
  options: LoadBundledTreeLuaOptions = {},
): OfflineRoutingTree {
  const loaded = loadBundledOrEngineTreeLua({
    ...options,
    preferBundled: options.preferBundled ?? true,
  });
  if (loaded === null) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "EngineUnavailable",
      "Unable to locate bundled tree_1_0.lua.gz or local TreeData/*/tree.lua.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const cacheKey = `${loaded.filePath}::${loaded.treeVersion}::${loaded.text.length}`;
  const cached = offlineTreeCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const topology = parseTreeTopologyFromLua(loaded.text, loaded.treeVersion);
  const { graph } = topologyToTreeGraph(topology);
  const graphData = parseTreeGraphFromLua(loaded.text);
  const classSpecs = parseClassSpecsFromLua(loaded.text);

  const entry: OfflineRoutingTree = {
    treeVersion: loaded.treeVersion,
    source: loaded.source,
    filePath: loaded.filePath,
    topology,
    graph,
    classStartByName: graphData.classStartByName,
    classStartById: graphData.classStartById,
    ascStartByName: graphData.ascendancyStartByName,
    classSpecs,
  };
  if (offlineTreeCache.size >= 4) {
    const oldest = offlineTreeCache.keys().next().value;
    if (oldest !== undefined) offlineTreeCache.delete(oldest);
  }
  offlineTreeCache.set(cacheKey, entry);
  return entry;
}

export interface ResolveClassAndCapInput {
  readonly classInput?: string | number | undefined;
  readonly ascendancyInput?: string | undefined;
  readonly fromIds?: readonly number[] | undefined;
  readonly sharedIds?: readonly number[] | undefined;
  readonly ws3Ids?: readonly number[] | undefined;
  readonly explicitWsCap?: number | undefined;
}

export interface ResolvedClassAndCap {
  readonly rootIds: readonly number[];
  readonly ascendancyRootIds: readonly number[];
  readonly className?: string | undefined;
  readonly ascendancyName?: string | undefined;
  readonly classId?: number | undefined;
  readonly ascendClassId?: number | undefined;
  readonly ascendancyInternalId?: string | undefined;
  readonly wsCap: number;
  readonly weaponSetCount: 2 | 3;
  readonly warnings: readonly string[];
}

function findClassEntry(
  specs: readonly RuntimeClassEntry[],
  raw: string | number,
): RuntimeClassEntry | undefined {
  if (typeof raw === "number") {
    return specs.find((s) => s.classId === raw && s.ascendId === 0);
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number.parseInt(trimmed, 10);
    return specs.find((s) => s.classId === num && s.ascendId === 0);
  }
  const resolved = (resolvePoe2ClassOrAscendancyEn(trimmed) ?? trimmed).toLowerCase();
  const exactClass = specs.find((s) => s.ascendId === 0 && s.className.toLowerCase() === resolved);
  if (exactClass !== undefined) return exactClass;
  return specs.find((s) => s.ascendId > 0 && s.ascendancyName.toLowerCase() === resolved);
}

function findAscendancyEntry(
  specs: readonly RuntimeClassEntry[],
  raw: string,
): RuntimeClassEntry | undefined {
  const norm = normalizeAscendancyIdentity(raw);
  if (norm.length === 0) return undefined;
  return specs.find((s) => s.ascendId > 0 && s.ascendancyName.toLowerCase() === norm);
}

/**
 * Resolve class/ascendancy start node IDs and auto-infer weapon-set point cap
 * (30 for Master at Arms / 3-set, 24 for 2-set, overrideable via `explicitWsCap`).
 */
export function resolveOfflineClassAndCap(
  tree: OfflineRoutingTree,
  input: ResolveClassAndCapInput,
): ResolvedClassAndCap {
  const warnings: string[] = [];
  let classEntry: RuntimeClassEntry | undefined;
  let ascEntry: RuntimeClassEntry | undefined;

  if (input.classInput !== undefined) {
    const matched = findClassEntry(tree.classSpecs, input.classInput);
    if (matched === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown PoE2 class or ascendancy '${echoArg(String(input.classInput))}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (matched.ascendId > 0) {
      ascEntry = matched;
      classEntry = tree.classSpecs.find((s) => s.classId === matched.classId && s.ascendId === 0);
    } else {
      classEntry = matched;
    }
  }

  if (input.ascendancyInput !== undefined && input.ascendancyInput.trim().length > 0) {
    const matchedAsc = findAscendancyEntry(tree.classSpecs, input.ascendancyInput);
    if (matchedAsc === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown PoE2 ascendancy '${echoArg(input.ascendancyInput)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (classEntry !== undefined && classEntry.classId !== matchedAsc.classId) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Ascendancy '${matchedAsc.ascendancyName}' belongs to '${matchedAsc.className}', not '${classEntry.className}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    ascEntry = matchedAsc;
    if (classEntry === undefined) {
      classEntry = tree.classSpecs.find(
        (s) => s.classId === matchedAsc.classId && s.ascendId === 0,
      );
    }
  }

  // Infer ascendancy from shared/from nodes if not specified explicitly.
  const allBaseIds = [...(input.fromIds ?? []), ...(input.sharedIds ?? [])];
  if (ascEntry === undefined) {
    for (const id of allBaseIds) {
      const nd = tree.graph.nodes.get(id);
      if (nd?.isAscendancy && nd.ascendancyName) {
        const inferred = findAscendancyEntry(tree.classSpecs, nd.ascendancyName);
        if (inferred !== undefined) {
          ascEntry = inferred;
          break;
        }
      }
    }
  }

  const rootSet = new Set<number>(input.fromIds ?? []);
  if (classEntry !== undefined) {
    const byName = tree.classStartByName.get(classEntry.className.toLowerCase()) ?? [];
    const byId = tree.classStartById.get(classEntry.classId) ?? [];
    for (const sid of [...byName, ...byId]) {
      rootSet.add(sid);
    }
  }

  const ascRootSet = new Set<number>();
  if (ascEntry !== undefined) {
    const ascKey = ascEntry.ascendancyName.toLowerCase();
    const starts =
      tree.ascStartByName.get(ascKey) ??
      (ascKey === "abyssal lich" ? tree.ascStartByName.get("lich") : undefined) ??
      [];
    for (const aid of starts) {
      ascRootSet.add(aid);
    }
  }

  const hasManifoldMaster = hasManifoldMasterNode(tree, allBaseIds);
  const requestsWs3 = input.ws3Ids !== undefined && input.ws3Ids.length > 0;
  if (requestsWs3 && !hasManifoldMaster) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Weapon Set 3 (--ws3) requires Duelist -> Master at Arms with Manifold Master (#50042) allocated in --shared or --from.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const weaponSetCount: 2 | 3 = hasManifoldMaster ? 3 : 2;
  const inferredCap = hasManifoldMaster
    ? MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS
    : MAX_WEAPON_SET_POINTS;
  const wsCap =
    input.explicitWsCap !== undefined
      ? Math.max(0, Math.min(WEAPON_SET_POINTS_CEILING, Math.trunc(input.explicitWsCap)))
      : inferredCap;

  if (input.explicitWsCap === undefined && allBaseIds.includes(WITCHHUNTER_WEAPON_MASTER_NODE_ID)) {
    warnings.push(
      `Witchhunter 'Weapon Master' (#8272) converts 100 passive points into weapon-set points; pass \`--ws-cap ${WEAPON_SET_POINTS_CEILING}\` if planning beyond default cap.`,
    );
  }

  return {
    rootIds: [...rootSet].sort((a, b) => a - b),
    ascendancyRootIds: [...ascRootSet].sort((a, b) => a - b),
    ...(classEntry !== undefined
      ? { className: classEntry.className, classId: classEntry.classId }
      : {}),
    ...(ascEntry !== undefined
      ? {
          ascendancyName: ascEntry.ascendancyName,
          ascendClassId: ascEntry.ascendId,
          ascendancyInternalId: ascEntry.ascendancyInternalId,
        }
      : {}),
    wsCap,
    weaponSetCount,
    warnings,
  };
}
