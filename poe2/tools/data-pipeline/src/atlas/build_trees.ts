// SPDX-License-Identifier: GPL-3.0-only
import { type HanScriptSets, isRecord, isUnknownArray, readOptionalString } from "@pob4agents/core";
import {
  cleanPoe2dbStatList,
  cleanPoe2dbStatText,
  decodeHtmlEntitiesSafe,
  sanitizeOfficialCn,
} from "./clean_text.js";
import {
  type AtlasMasterId,
  type AtlasMastersAssetDoc,
  AtlasMastersAssetDocSchema,
  type AtlasNodeKind,
  type AtlasSubtreeId,
  type AtlasTreeAssetDoc,
  AtlasTreeAssetDocSchema,
  type AtlasVariantEffect,
  type GenesisBranchId,
  type GenesisTreeAssetDoc,
  GenesisTreeAssetDocSchema,
} from "./types.js";

const NUMERIC_KEY_RE = /^\d+$/;

interface SubtreeSeed {
  readonly id: AtlasSubtreeId;
  readonly rootNodeId: number;
  readonly rootKey: string;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly maxPoints: number;
}

export const ATLAS_SUBTREE_SEEDS: readonly SubtreeSeed[] = [
  {
    id: "main",
    rootNodeId: 25703,
    rootKey: "AtlasGenericStart",
    nameEn: "Core Atlas",
    nameCn: "主异界树",
    maxPoints: 75,
  },
  {
    id: "ritual",
    rootNodeId: 18887,
    rootKey: "AtlasRitualStart",
    nameEn: "Ritual",
    nameCn: "祭坛",
    maxPoints: 8,
  },
  {
    id: "breach",
    rootNodeId: 5477,
    rootKey: "AtlasBreachStart",
    nameEn: "Breach",
    nameCn: "裂隙",
    maxPoints: 8,
  },
  {
    id: "delirium",
    rootNodeId: 30679,
    rootKey: "AtlasDeliriumStart",
    nameEn: "Delirium",
    nameCn: "惊悸迷雾",
    maxPoints: 8,
  },
  {
    id: "abyss",
    rootNodeId: 63227,
    rootKey: "AtlasAbyssStart",
    nameEn: "Abyss",
    nameCn: "深渊",
    maxPoints: 8,
  },
  {
    id: "incursion",
    rootNodeId: 14255,
    rootKey: "AtlasIncursionStart_",
    nameEn: "Incursion",
    nameCn: "穿越神庙",
    maxPoints: 8,
  },
  {
    id: "expedition",
    rootNodeId: 25844,
    rootKey: "AtlasExpeditionStart",
    nameEn: "Expedition",
    nameCn: "先祖秘藏",
    maxPoints: 8,
  },
] as const;

interface GenesisBranchSeed {
  readonly id: GenesisBranchId;
  readonly rootNodeId: number;
  readonly slotNodeId: number;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly baseMaxPoints: number;
}

export const GENESIS_BRANCH_SEEDS: readonly GenesisBranchSeed[] = [
  {
    id: "currency",
    rootNodeId: 36599,
    slotNodeId: 11051,
    nameEn: "Currency Womb",
    nameCn: "通货孕囊",
    baseMaxPoints: 10,
  },
  {
    id: "amulet",
    rootNodeId: 57086,
    slotNodeId: 32459,
    nameEn: "Amulet Womb",
    nameCn: "项链孕囊",
    baseMaxPoints: 10,
  },
  {
    id: "ring",
    rootNodeId: 18050,
    slotNodeId: 37651,
    nameEn: "Ring Womb",
    nameCn: "戒指孕囊",
    baseMaxPoints: 10,
  },
  {
    id: "belt",
    rootNodeId: 45302,
    slotNodeId: 57610,
    nameEn: "Belt Womb",
    nameCn: "腰带孕囊",
    baseMaxPoints: 10,
  },
  {
    id: "breachstone",
    rootNodeId: 56403,
    slotNodeId: 51285,
    nameEn: "Breachstone Womb",
    nameCn: "裂隙石孕囊",
    baseMaxPoints: 1,
  },
] as const;

interface RawPoe2dbNode {
  readonly id: number;
  readonly key: string;
  readonly name: string;
  readonly stats: readonly string[];
  readonly isNotable: boolean;
  readonly isKeystone: boolean;
  readonly connections: readonly number[];
  readonly variantEffects: readonly {
    readonly effect: number;
    readonly stats: readonly string[];
  }[];
}

function parseRawNodesMap(rawDoc: unknown, label: string): Map<number, RawPoe2dbNode> {
  if (!isRecord(rawDoc) || !isRecord(rawDoc.nodes)) {
    throw new Error(`${label}: expected object with 'nodes' map`);
  }
  const nodes = new Map<number, RawPoe2dbNode>();
  for (const [k, raw] of Object.entries(rawDoc.nodes)) {
    if (!NUMERIC_KEY_RE.test(k) || !isRecord(raw)) {
      continue;
    }
    const id = Number.parseInt(k, 10);
    const key = readOptionalString(raw, "id") ?? k;
    const name = readOptionalString(raw, "name") ?? "";
    const stats: string[] = [];
    if (isUnknownArray(raw.stats)) {
      for (const s of raw.stats) {
        if (typeof s === "string") {
          stats.push(s);
        }
      }
    }
    const connections: number[] = [];
    if (isUnknownArray(raw.connections)) {
      for (const c of raw.connections) {
        if (isRecord(c)) {
          const cidRaw = c.id;
          const cidStr =
            typeof cidRaw === "number"
              ? String(cidRaw)
              : typeof cidRaw === "string"
                ? cidRaw.trim()
                : "";
          if (NUMERIC_KEY_RE.test(cidStr)) {
            connections.push(Number.parseInt(cidStr, 10));
          }
        }
      }
    }
    if (isUnknownArray(raw.out)) {
      for (const o of raw.out) {
        const oidStr = typeof o === "number" ? String(o) : typeof o === "string" ? o.trim() : "";
        if (NUMERIC_KEY_RE.test(oidStr)) {
          connections.push(Number.parseInt(oidStr, 10));
        }
      }
    }
    const variantEffects: { readonly effect: number; readonly stats: readonly string[] }[] = [];
    if (isUnknownArray(raw.variantEffects)) {
      for (const ve of raw.variantEffects) {
        if (!isRecord(ve) || typeof ve.effect !== "number" || !Number.isInteger(ve.effect)) {
          continue;
        }
        const vStats: string[] = [];
        if (isUnknownArray(ve.stats)) {
          for (const s of ve.stats) {
            if (typeof s === "string") {
              vStats.push(s);
            }
          }
        }
        variantEffects.push({ effect: ve.effect, stats: vStats });
      }
    }
    nodes.set(id, {
      id,
      key,
      name,
      stats,
      isNotable: raw.isNotable === true,
      isKeystone: raw.isKeystone === true,
      connections,
      variantEffects,
    });
  }
  return nodes;
}

function buildUndirectedAdjacency(
  nodes: ReadonlyMap<number, RawPoe2dbNode>,
): Map<number, number[]> {
  const adjSets = new Map<number, Set<number>>();
  for (const id of nodes.keys()) {
    adjSets.set(id, new Set());
  }
  for (const [id, node] of nodes.entries()) {
    const own = adjSets.get(id);
    if (own === undefined) continue;
    for (const target of node.connections) {
      if (target === id || !nodes.has(target)) continue;
      own.add(target);
      adjSets.get(target)?.add(id);
    }
  }
  const adj = new Map<number, number[]>();
  for (const [id, set] of adjSets.entries()) {
    adj.set(
      id,
      [...set].sort((a, b) => a - b),
    );
  }
  return adj;
}

function assignComponents<TId extends string>(
  adj: ReadonlyMap<number, readonly number[]>,
  roots: ReadonlyArray<{ readonly id: TId; readonly rootNodeId: number }>,
  label: string,
): Map<number, TId> {
  const owner = new Map<number, TId>();
  for (const r of roots) {
    if (!adj.has(r.rootNodeId)) {
      throw new Error(`${label}: missing root node ${r.rootNodeId} (${r.id})`);
    }
    const queue: number[] = [r.rootNodeId];
    owner.set(r.rootNodeId, r.id);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head];
      head += 1;
      if (cur === undefined) continue;
      for (const next of adj.get(cur) ?? []) {
        if (!owner.has(next)) {
          owner.set(next, r.id);
          queue.push(next);
        }
      }
    }
  }
  const orphans: number[] = [];
  for (const id of adj.keys()) {
    if (!owner.has(id)) {
      orphans.push(id);
    }
  }
  if (orphans.length > 0) {
    throw new Error(
      `${label}: found ${orphans.length} orphan node(s): ${orphans.slice(0, 10).join(", ")}`,
    );
  }
  return owner;
}

function classifyKind(node: RawPoe2dbNode, isRoot: boolean): AtlasNodeKind {
  if (isRoot) return "root";
  if (node.isKeystone) return "keystone";
  if (node.isNotable) return "notable";
  return "small";
}

function resolveCnName(
  enName: string,
  cnRawName: string | undefined,
  extraCnByEn: ReadonlyMap<string, string> | undefined,
  scriptSets: HanScriptSets,
): string {
  const rawTrim = (cnRawName ?? "").trim();
  const rawIsTranslated =
    rawTrim.length > 0 && rawTrim.toLowerCase() !== enName.trim().toLowerCase();
  if (rawIsTranslated) {
    const clean = sanitizeOfficialCn(rawTrim, scriptSets);
    if (clean.length > 0) {
      return clean;
    }
  }
  const extra = extraCnByEn?.get(enName);
  if (extra !== undefined) {
    const clean = sanitizeOfficialCn(extra, scriptSets);
    if (clean.length > 0) {
      return clean;
    }
  }
  return "";
}

function resolveCnStats(
  usStats: readonly string[],
  cnStatsRaw: readonly string[] | undefined,
  scriptSets: HanScriptSets,
): string[] {
  if (cnStatsRaw === undefined || cnStatsRaw.length === 0) {
    return [];
  }
  const cleanedUs = cleanPoe2dbStatList(usStats);
  const cleanedCn = cleanPoe2dbStatList(cnStatsRaw);
  const out: string[] = [];
  for (let i = 0; i < cleanedCn.length; i += 1) {
    const line = cleanedCn[i] ?? "";
    const usLine = cleanedUs[i] ?? "";
    if (line.length === 0 || line === usLine) {
      out.push("");
      continue;
    }
    out.push(sanitizeOfficialCn(line, scriptSets));
  }
  return out.some((s) => s.length > 0) ? out : [];
}

/**
 * Build standardized `atlas_1_0.json.gz` payload from raw poe2db US + CN tree JSON.
 */
export function buildAtlasTreeAsset(params: {
  readonly usRaw: unknown;
  readonly cnRaw: unknown;
  readonly scriptSets: HanScriptSets;
  readonly extraCnNamesByEn?: ReadonlyMap<string, string> | undefined;
  readonly patch?: string | undefined;
}): AtlasTreeAssetDoc {
  const usNodes = parseRawNodesMap(params.usRaw, "atlas_us");
  const cnNodes = parseRawNodesMap(params.cnRaw, "atlas_cn");
  const adj = buildUndirectedAdjacency(usNodes);
  const rootIds = new Set(ATLAS_SUBTREE_SEEDS.map((s) => s.rootNodeId));
  const subtreeByNode = assignComponents(adj, ATLAS_SUBTREE_SEEDS, "atlas");

  const sortedIds = [...usNodes.keys()].sort((a, b) => a - b);
  const nodes = sortedIds.map((id) => {
    const us = usNodes.get(id);
    const subtree = subtreeByNode.get(id);
    if (us === undefined || subtree === undefined) {
      throw new Error(`atlas: internal missing node ${id}`);
    }
    const cn = cnNodes.get(id);
    const isRoot = rootIds.has(id);
    const statsEn = cleanPoe2dbStatList(us.stats);
    const statsCn = resolveCnStats(us.stats, cn?.stats, params.scriptSets);
    let variants: AtlasVariantEffect[] | undefined;
    if (us.variantEffects.length > 0) {
      const cnVarByEffect = new Map<number, readonly string[]>();
      for (const cve of cn?.variantEffects ?? []) {
        cnVarByEffect.set(cve.effect, cve.stats);
      }
      variants = us.variantEffects.map((ve) => ({
        effectId: ve.effect,
        statsEn: cleanPoe2dbStatList(ve.stats),
        statsCn: resolveCnStats(ve.stats, cnVarByEffect.get(ve.effect), params.scriptSets),
      }));
    }
    return {
      id,
      key: us.key,
      subtree,
      kind: classifyKind(us, isRoot),
      nameEn: us.name,
      nameCn: isRoot
        ? (ATLAS_SUBTREE_SEEDS.find((s) => s.rootNodeId === id)?.nameCn ?? "")
        : resolveCnName(us.name, cn?.name, params.extraCnNamesByEn, params.scriptSets),
      statsEn,
      statsCn,
      adj: adj.get(id) ?? [],
      ...(variants !== undefined ? { variants } : {}),
    };
  });

  const totalPoints = ATLAS_SUBTREE_SEEDS.reduce((acc, s) => acc + s.maxPoints, 0);
  return AtlasTreeAssetDocSchema.parse({
    schemaVersion: 1,
    patch: params.patch ?? "1.0.0",
    tree: "atlas",
    totalPoints,
    subtrees: ATLAS_SUBTREE_SEEDS.map((s) => ({ ...s })),
    nodes,
  });
}

/**
 * Build standardized `genesis_1_0.json.gz` payload from raw poe2db US + CN Genesis tree JSON.
 */
export function buildGenesisTreeAsset(params: {
  readonly usRaw: unknown;
  readonly cnRaw: unknown;
  readonly scriptSets: HanScriptSets;
  readonly extraCnNamesByEn?: ReadonlyMap<string, string> | undefined;
  readonly patch?: string | undefined;
}): GenesisTreeAssetDoc {
  const usNodes = parseRawNodesMap(params.usRaw, "genesis_us");
  const cnNodes = parseRawNodesMap(params.cnRaw, "genesis_cn");
  const adj = buildUndirectedAdjacency(usNodes);
  const rootIds = new Set(GENESIS_BRANCH_SEEDS.map((b) => b.rootNodeId));
  const branchByNode = assignComponents(adj, GENESIS_BRANCH_SEEDS, "genesis");

  const sortedIds = [...usNodes.keys()].sort((a, b) => a - b);
  const nodes = sortedIds.map((id) => {
    const us = usNodes.get(id);
    const branch = branchByNode.get(id);
    if (us === undefined || branch === undefined) {
      throw new Error(`genesis: internal missing node ${id}`);
    }
    const cn = cnNodes.get(id);
    const isRoot = rootIds.has(id);
    return {
      id,
      key: us.key,
      branch,
      kind: classifyKind(us, isRoot),
      nameEn: us.name,
      nameCn: isRoot
        ? (GENESIS_BRANCH_SEEDS.find((b) => b.rootNodeId === id)?.nameCn ?? "")
        : resolveCnName(us.name, cn?.name, params.extraCnNamesByEn, params.scriptSets),
      statsEn: cleanPoe2dbStatList(us.stats),
      statsCn: resolveCnStats(us.stats, cn?.stats, params.scriptSets),
      adj: adj.get(id) ?? [],
    };
  });

  return GenesisTreeAssetDocSchema.parse({
    schemaVersion: 1,
    patch: params.patch ?? "1.0.0",
    tree: "genesis",
    branches: GENESIS_BRANCH_SEEDS.map((b) => ({ ...b })),
    nodes,
  });
}

const MASTER_CARD_RE =
  /AtlasMasters\/([A-Za-z0-9_]+)\.webp"[^>]*><\/div><div class="flex-grow-1 ms-2"><div class="d-flex justify-content-between">([^<]+)<span>([^<]+)<\/span><\/div><div class="magicitem">([\s\S]*?)<\/div><\/div>/g;

const MASTER_META_SEEDS: readonly {
  readonly id: AtlasMasterId;
  readonly iconPrefix: string;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly schoolEn: string;
  readonly schoolCn: string;
  readonly picksMax: number;
}[] = [
  {
    id: "jado",
    iconPrefix: "Jado",
    nameEn: "Jado",
    nameCn: "贾多",
    schoolEn: "Jado's Spycraft",
    schoolCn: "贾多的间谍之道",
    picksMax: 4,
  },
  {
    id: "doryani",
    iconPrefix: "Doryani",
    nameEn: "Doryani",
    nameCn: "多里亚尼",
    schoolEn: "Doryani's Research",
    schoolCn: "多里亚尼的研究",
    picksMax: 4,
  },
  {
    id: "hilda",
    iconPrefix: "Hilda",
    nameEn: "Hilda",
    nameCn: "希尔达",
    schoolEn: "Hilda's Expedition",
    schoolCn: "希尔达的远征",
    picksMax: 4,
  },
] as const;

interface ParsedMasterCard {
  readonly id: string;
  readonly master: AtlasMasterId;
  readonly tier: number;
  readonly name: string;
  readonly stats: readonly string[];
}

function inferMasterId(iconId: string): AtlasMasterId | null {
  const low = iconId.toLowerCase();
  if (low.startsWith("jado")) return "jado";
  if (low.startsWith("doryani")) return "doryani";
  if (low.startsWith("hilda")) return "hilda";
  return null;
}

function parseMasterCards(html: string): ParsedMasterCard[] {
  const cards: ParsedMasterCard[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(MASTER_CARD_RE)) {
    const iconId = (match[1] ?? "").trim();
    const rawName = decodeHtmlEntitiesSafe(match[2] ?? "").trim();
    const rawTierLabel = decodeHtmlEntitiesSafe(match[3] ?? "").trim();
    const rawBody = match[4] ?? "";
    const master = inferMasterId(iconId);
    if (master === null || iconId.length === 0 || seen.has(iconId)) {
      continue;
    }
    const tierMatch = /\bT([1-4])\b/i.exec(rawTierLabel);
    const tier = tierMatch?.[1] !== undefined ? Number.parseInt(tierMatch[1], 10) : 1;
    const stats = rawBody
      .split(/<br\s*\/?>/gi)
      .map((line) => cleanPoe2dbStatText(line))
      .filter((line) => line.length > 0);
    seen.add(iconId);
    cards.push({ id: iconId, master, tier, name: rawName, stats });
  }
  return cards;
}

/**
 * Parse US + CN `poe2db.tw/{us,cn}/Atlas_Masters` HTML into `atlas_masters_1_0.json.gz`.
 */
export function buildAtlasMastersAsset(params: {
  readonly usHtml: string;
  readonly cnHtml: string;
  readonly scriptSets: HanScriptSets;
  readonly patch?: string | undefined;
}): AtlasMastersAssetDoc {
  const usCards = parseMasterCards(params.usHtml);
  const cnCards = parseMasterCards(params.cnHtml);
  if (usCards.length === 0) {
    throw new Error("atlas_masters: failed to parse any master nodes from US HTML");
  }
  const cnById = new Map<string, ParsedMasterCard>();
  for (const c of cnCards) {
    cnById.set(c.id, c);
  }
  const masterOrder: Readonly<Record<AtlasMasterId, number>> = { jado: 0, doryani: 1, hilda: 2 };
  const sortedUs = [...usCards].sort((a, b) => {
    const mc = masterOrder[a.master] - masterOrder[b.master];
    if (mc !== 0) return mc;
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  const nodes = sortedUs.map((us) => {
    const cn = cnById.get(us.id);
    const nameCn = resolveCnName(us.name, cn?.name, undefined, params.scriptSets);
    const statsCn = resolveCnStats(us.stats, cn?.stats, params.scriptSets);
    return {
      id: us.id,
      master: us.master,
      tier: us.tier,
      nameEn: us.name,
      nameCn,
      statsEn: [...us.stats],
      statsCn,
    };
  });

  return AtlasMastersAssetDocSchema.parse({
    schemaVersion: 1,
    patch: params.patch ?? "1.0.0",
    tree: "masters",
    masters: MASTER_META_SEEDS.map(({ id, nameEn, nameCn, schoolEn, schoolCn, picksMax }) => ({
      id,
      nameEn,
      nameCn,
      schoolEn,
      schoolCn,
      picksMax,
    })),
    nodes,
  });
}
