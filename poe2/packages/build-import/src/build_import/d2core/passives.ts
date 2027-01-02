// SPDX-License-Identifier: GPL-3.0-only
import {
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { CLASS_SPECS, type ClassSpec, resolveClassSpecPure } from "../wegame/tables.js";
import {
  buildVariantNodeMap,
  resolveD2CoreVariantOverrideEffectId,
  type TreeVariantNodeSpec,
} from "../wegame/variant_nodes.js";

export interface D2CoreVariantOverride {
  readonly nodeId: number;
  readonly effectId: number;
}

export interface ParsedD2CorePassives {
  readonly classSpec: ClassSpec | null;
  readonly nodes: readonly number[];
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
  readonly attrNodes: {
    readonly str: readonly number[];
    readonly dex: readonly number[];
    readonly int: readonly number[];
  };
  readonly variantOverrides: readonly D2CoreVariantOverride[];
  readonly jewels: ReadonlyMap<number, Readonly<Record<string, unknown>>>;
  readonly warnings: readonly string[];
  readonly treeVersionHint?: string | undefined;
}

/**
 * d2core passive tree `charClass` internal keys -> PoE2 English class names.
 */
const D2CORE_CHAR_CLASS_MAP: Readonly<Record<string, string>> = {
  strfourb: "Warrior",
  strfour: "Warrior",
  dexfour: "Ranger",
  dexfourb: "Huntress",
  intfour: "Witch",
  intfourb: "Sorceress",
  strdexfour: "Duelist",
  strdexfourb: "Mercenary",
  dexintfour: "Shadow",
  dexintfourb: "Monk",
  strintfourb: "Druid",
  strintfour: "Druid",
};

/**
 * d2core passive tree `ascendancy` internal keys -> PoE2 English ascendancy names.
 */
const D2CORE_ASCENDANCY_MAP: Readonly<Record<string, string>> = {
  ranger1: "Deadeye",
  ranger2: "Pathfinder",
  ranger3: "Pathfinder",
  huntress1: "Amazon",
  huntress2: "Spirit Walker",
  huntress3: "Ritualist",
  warrior1: "Titan",
  warrior2: "Warbringer",
  warrior3: "Smith of Kitava",
  mercenary1: "Tactician",
  mercenary2: "Witchhunter",
  mercenary3: "Gemling Legionnaire",
  druid1: "Oracle",
  druid2: "Shaman",
  witch1: "Infernalist",
  witch2: "Blood Mage",
  witch3: "Lich",
  witch3b: "Abyssal Lich",
  sorceress1: "Stormweaver",
  sorceress2: "Chronomancer",
  sorceress3: "Disciple of Varashta",
  monk1: "Martial Artist",
  monk2: "Invoker",
  monk3: "Acolyte of Chayula",
  duelist1: "Master at Arms",
  duelist2: "Knight",
  shadow1: "Assassin",
  shadow2: "Infiltrator",
};

export function resolveD2CoreClassSpec(
  rawCharClass: string | undefined,
  rawAscendancy: string | undefined,
  extraSpecs: readonly ClassSpec[] = [],
): ClassSpec | null {
  const allSpecs = [...CLASS_SPECS, ...extraSpecs];
  const tryResolve = (raw: string | undefined): ClassSpec | null => {
    const clean = (raw ?? "").trim();
    if (clean.length === 0) return null;
    const norm = clean.toLowerCase().replaceAll("_", " ");
    const mappedAsc = ownValue(D2CORE_ASCENDANCY_MAP, clean.toLowerCase());
    if (mappedAsc !== undefined) {
      const hit = resolveClassSpecPure(mappedAsc, allSpecs);
      if (hit !== null) return hit;
    }
    const mappedCls = ownValue(D2CORE_CHAR_CLASS_MAP, clean.toLowerCase());
    if (mappedCls !== undefined) {
      const hit = resolveClassSpecPure(mappedCls, allSpecs);
      if (hit !== null) return hit;
    }
    return resolveClassSpecPure(norm, allSpecs) ?? resolveClassSpecPure(clean, allSpecs);
  };

  return tryResolve(rawAscendancy) ?? tryResolve(rawCharClass);
}

interface ReplaySets {
  readonly all: Set<number>;
  readonly ws1: Set<number>;
  readonly ws2: Set<number>;
  readonly ws3: Set<number>;
}

function addNodeToken(sets: ReplaySets, token: unknown): void {
  if (typeof token === "number" && Number.isInteger(token) && token > 0) {
    sets.all.add(token);
    sets.ws1.delete(token);
    sets.ws2.delete(token);
    sets.ws3.delete(token);
    return;
  }
  if (!isRecord(token)) return;
  const id = readOptionalNumber(token, "id");
  if (id === undefined || !Number.isInteger(id) || id <= 0) return;
  const setNum = readOptionalNumber(token, "set");
  sets.all.add(id);
  sets.ws1.delete(id);
  sets.ws2.delete(id);
  sets.ws3.delete(id);
  if (setNum === 1) sets.ws1.add(id);
  else if (setNum === 2) sets.ws2.add(id);
  else if (setNum === 3) sets.ws3.add(id);
}

function removeNodeToken(sets: ReplaySets, token: unknown): void {
  if (typeof token === "number" && Number.isInteger(token) && token > 0) {
    sets.all.delete(token);
    sets.ws1.delete(token);
    sets.ws2.delete(token);
    sets.ws3.delete(token);
    return;
  }
  if (!isRecord(token)) return;
  const id = readOptionalNumber(token, "id");
  if (id === undefined || !Number.isInteger(id) || id <= 0) return;
  const setNum = readOptionalNumber(token, "set");
  if (setNum === 1) {
    sets.ws1.delete(id);
    if (!sets.ws2.has(id) && !sets.ws3.has(id)) sets.all.delete(id);
  } else if (setNum === 2) {
    sets.ws2.delete(id);
    if (!sets.ws1.has(id) && !sets.ws3.has(id)) sets.all.delete(id);
  } else if (setNum === 3) {
    sets.ws3.delete(id);
    if (!sets.ws1.has(id) && !sets.ws2.has(id)) sets.all.delete(id);
  } else {
    sets.all.delete(id);
    sets.ws1.delete(id);
    sets.ws2.delete(id);
    sets.ws3.delete(id);
  }
}

/**
 * Sequentially replay `passive_tree.variants[active].history` (respecting optional `position`
 * truncation, bare node IDs, `{ id, set: 1|2|3 }`, and `{ add?, remove? }` change blocks).
 */
export function replayD2CorePassiveHistory(
  history: readonly unknown[],
  position?: number | undefined,
): {
  readonly nodes: readonly number[];
  readonly ws1: readonly number[];
  readonly ws2: readonly number[];
  readonly ws3: readonly number[];
} {
  const limit =
    position !== undefined && Number.isInteger(position) && position >= 0
      ? Math.min(position, history.length)
      : history.length;
  const sets: ReplaySets = {
    all: new Set<number>(),
    ws1: new Set<number>(),
    ws2: new Set<number>(),
    ws3: new Set<number>(),
  };

  for (let i = 0; i < limit; i += 1) {
    const entry = history[i];
    if (typeof entry === "number") {
      addNodeToken(sets, entry);
      continue;
    }
    if (!isRecord(entry)) continue;
    const hasAddOrRemove = Object.hasOwn(entry, "add") || Object.hasOwn(entry, "remove");
    if (hasAddOrRemove) {
      if (isUnknownArray(entry.remove)) {
        for (const rem of entry.remove) removeNodeToken(sets, rem);
      }
      if (isUnknownArray(entry.add)) {
        for (const add of entry.add) addNodeToken(sets, add);
      }
      continue;
    }
    addNodeToken(sets, entry);
  }

  const sortNum = (s: ReadonlySet<number>): number[] => [...s].sort((a, b) => a - b);
  return {
    nodes: sortNum(sets.all),
    ws1: sortNum(sets.ws1),
    ws2: sortNum(sets.ws2),
    ws3: sortNum(sets.ws3),
  };
}

export function parseD2CorePassives(
  rawPassives: unknown,
  fallbackCharClass: string | undefined,
  fallbackAscendancy: string | undefined,
  extraSpecs: readonly ClassSpec[] = [],
  variantNodes?: readonly TreeVariantNodeSpec[] | undefined,
): ParsedD2CorePassives {
  let parsed: unknown = rawPassives;
  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (trimmed.startsWith("{")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
    } else {
      parsed = null;
    }
  }

  const empty: ParsedD2CorePassives = {
    classSpec: resolveD2CoreClassSpec(fallbackCharClass, fallbackAscendancy, extraSpecs),
    nodes: [],
    ws1: [],
    ws2: [],
    ws3: [],
    attrNodes: { str: [], dex: [], int: [] },
    variantOverrides: [],
    jewels: new Map(),
    warnings: [],
  };
  if (!isRecord(parsed)) {
    return empty;
  }

  const pt = isRecord(parsed.passive_tree) ? parsed.passive_tree : parsed;
  const ptClass = readOptionalString(pt, "charClass");
  const ptAsc = readOptionalString(pt, "ascendancy");
  const classSpec =
    resolveD2CoreClassSpec(ptClass, ptAsc, extraSpecs) ??
    resolveD2CoreClassSpec(fallbackCharClass, fallbackAscendancy, extraSpecs);

  const ptVer = readOptionalNumber(pt, "version");
  const treeVersionHint = ptVer !== undefined && ptVer >= 405 ? "1_0" : undefined;

  const variants = isUnknownArray(pt.variants) ? pt.variants : [];
  const activeIdx = readOptionalNumber(pt, "active") ?? 0;
  const activeRaw =
    (Number.isInteger(activeIdx) && activeIdx >= 0 ? variants[activeIdx] : undefined) ??
    variants[0];
  if (!isRecord(activeRaw)) {
    return {
      ...empty,
      classSpec,
      ...(treeVersionHint !== undefined ? { treeVersionHint } : {}),
    };
  }

  const history = isUnknownArray(activeRaw.history) ? activeRaw.history : [];
  const position = readOptionalNumber(activeRaw, "position");
  const replayed = replayD2CorePassiveHistory(history, position);
  const allocated = new Set(replayed.nodes);

  const strNodes: number[] = [];
  const dexNodes: number[] = [];
  const intNodes: number[] = [];
  const variantOverrideMap = new Map<number, number>();
  const variantNodesById = buildVariantNodeMap(variantNodes);
  if (isRecord(activeRaw.attributes)) {
    for (const [rawNodeId, rawChoice] of Object.entries(activeRaw.attributes)) {
      if (!/^\d+$/.test(rawNodeId) || typeof rawChoice !== "number") continue;
      const nid = Number.parseInt(rawNodeId, 10);
      if (allocated.size > 0 && !allocated.has(nid)) continue;
      const variantSpec = variantNodesById.get(nid);
      if (variantSpec !== undefined) {
        const effectId = resolveD2CoreVariantOverrideEffectId(rawChoice, variantSpec);
        if (effectId !== null) {
          variantOverrideMap.set(nid, effectId);
        }
        continue;
      }
      if (rawChoice === 0) strNodes.push(nid);
      else if (rawChoice === 1) dexNodes.push(nid);
      else if (rawChoice === 2) intNodes.push(nid);
    }
  }
  strNodes.sort((a, b) => a - b);
  dexNodes.sort((a, b) => a - b);
  intNodes.sort((a, b) => a - b);
  const variantOverrides: D2CoreVariantOverride[] = [...variantOverrideMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([nodeId, effectId]) => ({ nodeId, effectId }));

  const itemsPool = isRecord(parsed.items) ? parsed.items : isRecord(pt.items) ? pt.items : null;
  const jewels = new Map<number, Readonly<Record<string, unknown>>>();
  const warnings: string[] = [];
  if (isRecord(activeRaw.jewels)) {
    for (const [rawNodeId, rawJewel] of Object.entries(activeRaw.jewels)) {
      if (!/^[1-9]\d*$/.test(rawNodeId)) {
        warnings.push(`Invalid d2core passive jewel nodeId skipped: ${echoArg(rawNodeId)}`);
        continue;
      }
      const nodeId = Number.parseInt(rawNodeId, 10);
      if (!Number.isSafeInteger(nodeId)) {
        warnings.push(`Invalid d2core passive jewel nodeId skipped: ${echoArg(rawNodeId)}`);
        continue;
      }
      if (isRecord(rawJewel)) {
        jewels.set(nodeId, rawJewel);
        if (allocated.size > 0 && !allocated.has(nodeId)) {
          warnings.push(
            `d2core passive jewel at nodeId ${nodeId} is not in allocated passive history; imported anyway (may be a cluster/Sinister socket).`,
          );
        }
        continue;
      }
      let itemIdKey: string | null = null;
      if (typeof rawJewel === "number") {
        if (!Number.isFinite(rawJewel) || !Number.isSafeInteger(rawJewel) || rawJewel < 0) {
          warnings.push(
            `Invalid d2core passive jewel itemId at node ${nodeId} skipped: ${String(rawJewel)}`,
          );
          continue;
        }
        itemIdKey = String(rawJewel);
      } else if (typeof rawJewel === "string") {
        const trimmed = rawJewel.trim();
        if (!/^(?:0|[1-9]\d*)$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
          warnings.push(
            `Invalid d2core passive jewel itemId at node ${nodeId} skipped: ${echoArg(rawJewel)}`,
          );
          continue;
        }
        itemIdKey = trimmed;
      } else {
        warnings.push(`Invalid d2core passive jewel reference at node ${nodeId} skipped.`);
        continue;
      }
      const resolved = itemsPool !== null ? ownValue(itemsPool, itemIdKey) : undefined;
      if (!isRecord(resolved)) {
        warnings.push(`Missing d2core passive jewel itemId '${itemIdKey}' at node ${nodeId}.`);
        continue;
      }
      jewels.set(nodeId, resolved);
      if (allocated.size > 0 && !allocated.has(nodeId)) {
        warnings.push(
          `d2core passive jewel at nodeId ${nodeId} is not in allocated passive history; imported anyway (may be a cluster/Sinister socket).`,
        );
      }
    }
  }

  return {
    classSpec,
    nodes: replayed.nodes,
    ws1: replayed.ws1,
    ws2: replayed.ws2,
    ws3: replayed.ws3,
    attrNodes: { str: strNodes, dex: dexNodes, int: intNodes },
    variantOverrides,
    jewels,
    warnings,
    ...(treeVersionHint !== undefined ? { treeVersionHint } : {}),
  };
}
