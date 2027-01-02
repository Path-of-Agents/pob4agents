// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { ownValue } from "@pob4agents/core";
import {
  type GameDataStore,
  getGameDataStore,
  loadAffinityCatalogFromDir,
} from "@pob4agents/game-store";
import {
  discoverLatestTreeVersion,
  findTreeLua,
  loadClassSpecsFromTree,
  loadQuestRewardsDualAbi,
  readTreeLuaNodes,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import type { ClassSpec } from "../wegame/tables.js";
import type { TreeVariantNodeSpec } from "../wegame/variant_nodes.js";
import {
  type D2CoreBaseMeta,
  extractMetadataTail,
  mergeAbyssalNotableLookups,
  normalizeGemMetadataKey,
  parseBasesLuaText,
  parseFlavourTextLua,
  parseModRunesNamesLua,
  parseModTableLua,
  parseTradeSiteSpecificSkillsLua,
  parseTreeNodeLookupsLua,
} from "./engine_lua_parsers.js";
import {
  type D2CoreAffinityLookups,
  type D2CoreStatDescIndex,
  mergeStatDescIndices,
  parseStatDescriptionsLua,
} from "./stat_describer.js";

export {
  type D2CoreBaseMeta,
  extractMetadataTail,
  normalizeGemMetadataKey,
  parseBasesLuaText,
  parseFlavourTextLua,
  parseModRunesNamesLua,
  parseModTableLua,
  parseTradeSiteSpecificSkillsLua,
  parseTreeNodeLookupsLua,
};

export interface D2CoreGemMeta {
  readonly name: string;
  readonly baseTypeName?: string | undefined;
  readonly gemId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly isSupport: boolean;
  readonly isItemGranted: boolean;
}

/**
 * Clean Phase B extension hook for SoulCore / Rune metadata lookup (`Metadata/Items/SoulCores/*`).
 */
export interface D2CoreSoulCoreLookup {
  resolveSoulCoreMetadata(metadataId: string): string | null;
}

export interface D2CoreEngineTables extends D2CoreSoulCoreLookup {
  readonly treeVersion: string;
  readonly baseByMetadata: ReadonlyMap<string, D2CoreBaseMeta>;
  readonly uniqueNameById: ReadonlyMap<string, string>;
  readonly modTextById: ReadonlyMap<string, readonly string[]>;
  readonly jewelRadiusNodeTypeByModId?: ReadonlyMap<string, 1 | 2> | undefined;
  readonly affinityLookups?: D2CoreAffinityLookups | undefined;
  readonly statDescIndex: D2CoreStatDescIndex;
  readonly specificSkillById: ReadonlyMap<number, string>;
  readonly notableByStringId: ReadonlyMap<string, string>;
  readonly nodeNameByHash: ReadonlyMap<number, string>;
  readonly gemByGameId: ReadonlyMap<string, D2CoreGemMeta>;
  readonly gemByTailLower: ReadonlyMap<string, D2CoreGemMeta>;
  readonly gemByVariantLower: ReadonlyMap<string, D2CoreGemMeta>;
  readonly gemByNameLower: ReadonlyMap<string, D2CoreGemMeta>;
  readonly runeNames: ReadonlySet<string>;
  readonly classSpecs: readonly ClassSpec[];
  readonly questBooleanKeys: readonly string[];
  readonly questOptionKeys: readonly string[];
  readonly variantNodes?: readonly TreeVariantNodeSpec[] | undefined;
}

export interface LoadD2CoreEngineTablesOptions {
  readonly engineDir?: string | undefined;
  readonly store?: GameDataStore | undefined;
  readonly treeVersion?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  /** Optional Phase B SSOT map (`Metadata/Items/SoulCores/* -> English Name`). */
  readonly soulCoreMetadataToEn?: ReadonlyMap<string, string> | undefined;
}

const MOD_LUA_FILES: readonly string[] = [
  "ModItem.lua",
  "ModItemExclusive.lua",
  "ModFlask.lua",
  "ModJewel.lua",
  "ModCharm.lua",
  "ModCorrupted.lua",
  "ModVeiled.lua",
  "ModIncursionLimb.lua",
];

// Verified standard GGG PoE2 basic rune & Tacati stems (always cross-checked against ModRunes.lua).
const VERIFIED_BASIC_RUNE_STEMS: Readonly<Record<string, string>> = {
  runeenhance: "Iron Rune",
  runefire: "Desert Rune",
  runecold: "Glacial Rune",
  runelightning: "Storm Rune",
  soulcorechaos: "Soul Core of Tacati",
};

const TABLES_CACHE = new Map<string, D2CoreEngineTables>();
const MAX_CACHE_ENTRIES = 8;

function readFileSafe(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return fs.readFileSync(filePath, "utf8");
    }
  } catch {
    return null;
  }
  return null;
}

function foldMetadataLookupKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function registerSoulCoreKey(target: Map<string, string>, rawKey: string, enName: string): void {
  const lower = rawKey.trim().toLowerCase();
  const folded = foldMetadataLookupKey(rawKey);
  const tail = extractMetadataTail(rawKey);
  const foldedTail = foldMetadataLookupKey(tail);
  if (lower.length > 0) target.set(lower, enName);
  if (folded.length > 0) target.set(folded, enName);
  if (tail.length > 0) target.set(tail, enName);
  if (foldedTail.length > 0) target.set(foldedTail, enName);
}

function buildSoulCoreResolver(
  runeNames: ReadonlySet<string>,
  injectedMap?: ReadonlyMap<string, string> | undefined,
  storeMetadataToEn?: Readonly<Record<string, string>> | undefined,
): (metadataId: string) => string | null {
  const lookupMap = new Map<string, string>();
  if (storeMetadataToEn !== undefined) {
    for (const [k, v] of Object.entries(storeMetadataToEn)) {
      if (v.trim().length > 0) {
        registerSoulCoreKey(lookupMap, k, v.trim());
      }
    }
  }
  if (injectedMap !== undefined) {
    for (const [k, v] of injectedMap.entries()) {
      if (v.trim().length > 0) {
        registerSoulCoreKey(lookupMap, k, v.trim());
      }
    }
  }
  const runeByCompact = new Map<string, string>();
  for (const name of runeNames) {
    runeByCompact.set(name.toLowerCase().replace(/[^a-z0-9]/g, ""), name);
  }

  return (metadataId: string): string | null => {
    const norm = metadataId.trim().toLowerCase();
    const folded = foldMetadataLookupKey(metadataId);
    const tail = extractMetadataTail(metadataId);
    const foldedTail = foldMetadataLookupKey(tail);
    const direct =
      lookupMap.get(norm) ??
      lookupMap.get(folded) ??
      lookupMap.get(tail) ??
      lookupMap.get(foldedTail);
    if (direct !== undefined) {
      return direct;
    }

    // Match verified basic tier runes (Lesser / base / Greater / Perfect) verified in ModRunes.lua.
    let tierPrefix = "";
    let stem = tail;
    if (stem.endsWith("lesser")) {
      tierPrefix = "Lesser ";
      stem = stem.slice(0, -6);
    } else if (stem.endsWith("greater")) {
      tierPrefix = "Greater ";
      stem = stem.slice(0, -7);
    } else if (stem.endsWith("perfect")) {
      tierPrefix = "Perfect ";
      stem = stem.slice(0, -7);
    }
    const mappedBase = ownValue(VERIFIED_BASIC_RUNE_STEMS, stem);
    if (mappedBase !== undefined) {
      const candidate = `${tierPrefix}${mappedBase}`;
      if (runeNames.size === 0 || runeNames.has(candidate)) {
        return candidate;
      }
    }

    const compactHit = runeByCompact.get(tail.replace(/[^a-z0-9]/g, ""));
    return compactHit ?? null;
  };
}

function populateGemIndices(store: GameDataStore): {
  readonly gemByGameId: Map<string, D2CoreGemMeta>;
  readonly gemByTailLower: Map<string, D2CoreGemMeta>;
  readonly gemByVariantLower: Map<string, D2CoreGemMeta>;
  readonly gemByNameLower: Map<string, D2CoreGemMeta>;
} {
  const gemByGameId = new Map<string, D2CoreGemMeta>();
  const gemByTailLower = new Map<string, D2CoreGemMeta>();
  const gemByVariantLower = new Map<string, D2CoreGemMeta>();
  const gemByNameLower = new Map<string, D2CoreGemMeta>();

  const register = (meta: D2CoreGemMeta, preferOverwrite = false): void => {
    const normGame = normalizeGemMetadataKey(meta.gemId);
    if (normGame.length > 0 && (preferOverwrite || !gemByGameId.has(normGame))) {
      gemByGameId.set(normGame, meta);
    }
    const tail = extractMetadataTail(meta.gemId);
    if (tail.length > 0 && (preferOverwrite || !gemByTailLower.has(tail))) {
      gemByTailLower.set(tail, meta);
    }
    const vLow = meta.variantId.trim().toLowerCase();
    if (vLow.length > 0 && (preferOverwrite || !gemByVariantLower.has(vLow))) {
      gemByVariantLower.set(vLow, meta);
    }
    const sLow = meta.skillId.trim().toLowerCase();
    if (sLow.length > 0 && (preferOverwrite || !gemByVariantLower.has(sLow))) {
      gemByVariantLower.set(sLow, meta);
    }
    const nLow = meta.name.trim().toLowerCase();
    if (nLow.length > 0 && (preferOverwrite || !gemByNameLower.has(nLow))) {
      gemByNameLower.set(nLow, meta);
    }
  };

  // Prefer live PoB2 engine Data/Gems.lua + Data/Skills/*.lua first.
  const luaSrc = store.getGemLuaSource();
  const skillMetaById = new Map<
    string,
    { readonly baseTypeName?: string | undefined; readonly fromItem?: boolean | undefined }
  >();
  for (const sk of luaSrc.skills) {
    skillMetaById.set(sk.skillId, {
      ...(sk.baseTypeName !== undefined ? { baseTypeName: sk.baseTypeName } : {}),
      ...(sk.fromItem === true ? { fromItem: true } : {}),
    });
  }
  const catalogVariantByGameId = new Map<string, string>();
  for (const cg of store.getGems()) {
    catalogVariantByGameId.set(normalizeGemMetadataKey(cg.gemId), cg.variantId);
  }
  for (const g of luaSrc.gems) {
    const gemId = g.gameId ?? g.gemId;
    const skillId = g.grantedEffectId || g.name;
    const skMeta = skillMetaById.get(skillId);
    const variantId = catalogVariantByGameId.get(normalizeGemMetadataKey(gemId)) ?? skillId;
    register(
      {
        name: g.name,
        ...(skMeta?.baseTypeName !== undefined ? { baseTypeName: skMeta.baseTypeName } : {}),
        gemId,
        skillId,
        variantId,
        isSupport: g.isSupport,
        isItemGranted: skMeta?.fromItem === true || gemId.includes("WeaponSkill"),
      },
      true,
    );
  }
  // Supplement with bundled GameDataStore catalog (including CN/TW name lookups).
  for (const g of store.getGems()) {
    const meta: D2CoreGemMeta = {
      name: g.name,
      gemId: g.gemId,
      skillId: g.skillId,
      variantId: g.variantId,
      isSupport: g.isSupport,
      isItemGranted: g.isItemGranted,
    };
    register(meta, false);
    if (g.zhCn.trim().length > 0 && !gemByNameLower.has(g.zhCn.trim().toLowerCase())) {
      gemByNameLower.set(g.zhCn.trim().toLowerCase(), meta);
    }
    if (g.zhTw.trim().length > 0 && !gemByNameLower.has(g.zhTw.trim().toLowerCase())) {
      gemByNameLower.set(g.zhTw.trim().toLowerCase(), meta);
    }
  }

  return { gemByGameId, gemByTailLower, gemByVariantLower, gemByNameLower };
}

function loadAffinityLookupsFromStoreDir(dataDir: string): D2CoreAffinityLookups {
  const lesserById = new Map<number, string>();
  const moderateById = new Map<number, string>();
  const greaterById = new Map<number, string>();
  try {
    const catalogIndex = loadAffinityCatalogFromDir(dataDir);
    for (const entry of catalogIndex.catalog.entries) {
      const pipeIdx = entry.statId.lastIndexOf("|");
      if (pipeIdx < 0) continue;
      const rawOpt = entry.statId.slice(pipeIdx + 1);
      if (!/^\d+$/.test(rawOpt)) continue;
      const optId = Number.parseInt(rawOpt, 10);
      if (!Number.isSafeInteger(optId)) continue;
      if (entry.tier === "lesser") lesserById.set(optId, entry.nameEn);
      else if (entry.tier === "moderate") moderateById.set(optId, entry.nameEn);
      else if (entry.tier === "greater") greaterById.set(optId, entry.nameEn);
    }
  } catch {
    // Catalog absent in isolated test fixtures; unmapped affinity selections will emit warnings.
  }
  return { lesserById, moderateById, greaterById };
}

export function createEmptyD2CoreEngineTables(
  overrides: Partial<Omit<D2CoreEngineTables, "resolveSoulCoreMetadata">> & {
    readonly soulCoreMetadataToEn?: ReadonlyMap<string, string> | undefined;
  } = {},
): D2CoreEngineTables {
  const runeNames = overrides.runeNames ?? new Set<string>();
  return {
    treeVersion: overrides.treeVersion ?? "1_0",
    baseByMetadata: overrides.baseByMetadata ?? new Map<string, D2CoreBaseMeta>(),
    uniqueNameById: overrides.uniqueNameById ?? new Map<string, string>(),
    modTextById: overrides.modTextById ?? new Map<string, readonly string[]>(),
    jewelRadiusNodeTypeByModId: overrides.jewelRadiusNodeTypeByModId ?? new Map<string, 1 | 2>(),
    ...(overrides.affinityLookups !== undefined
      ? { affinityLookups: overrides.affinityLookups }
      : {}),
    statDescIndex: overrides.statDescIndex ?? { byStat: new Map() },
    specificSkillById: overrides.specificSkillById ?? new Map<number, string>(),
    notableByStringId: overrides.notableByStringId ?? new Map<string, string>(),
    nodeNameByHash: overrides.nodeNameByHash ?? new Map<number, string>(),
    gemByGameId: overrides.gemByGameId ?? new Map<string, D2CoreGemMeta>(),
    gemByTailLower: overrides.gemByTailLower ?? new Map<string, D2CoreGemMeta>(),
    gemByVariantLower: overrides.gemByVariantLower ?? new Map<string, D2CoreGemMeta>(),
    gemByNameLower: overrides.gemByNameLower ?? new Map<string, D2CoreGemMeta>(),
    runeNames,
    classSpecs: overrides.classSpecs ?? [],
    questBooleanKeys: overrides.questBooleanKeys ?? [],
    questOptionKeys: overrides.questOptionKeys ?? [],
    resolveSoulCoreMetadata: buildSoulCoreResolver(runeNames, overrides.soulCoreMetadataToEn),
  };
}

/**
 * Lazily load and cache official PoB2 `Data/` and `TreeData/` lookup tables from `engineDir`.
 */
export function loadD2CoreEngineTables(
  options: LoadD2CoreEngineTablesOptions = {},
): D2CoreEngineTables {
  const engineDir = options.engineDir?.trim() ?? "";
  const treeOpts = options.env !== undefined ? { env: options.env } : undefined;
  const resolvedTreeVer =
    options.treeVersion?.trim() ||
    (engineDir.length > 0 ? discoverLatestTreeVersion(engineDir, "1_0", treeOpts) : "1_0");
  const store =
    options.store !== undefined && (engineDir.length === 0 || options.store.engineDir === engineDir)
      ? options.store
      : getGameDataStore(engineDir.length > 0 ? { engineDir } : {});

  const cacheKey = `${engineDir}|${resolvedTreeVer}|${store.dataDir}`;
  const cached =
    options.soulCoreMetadataToEn === undefined ? TABLES_CACHE.get(cacheKey) : undefined;
  if (cached !== undefined) {
    return cached;
  }

  const baseByMetadata = new Map<string, D2CoreBaseMeta>();
  let uniqueNameById = new Map<string, string>();
  const modTextById = new Map<string, readonly string[]>();
  const jewelRadiusNodeTypeByModId = new Map<string, 1 | 2>();
  const statIndices: D2CoreStatDescIndex[] = [];
  let specificSkillById = new Map<number, string>();
  let runeNames = new Set<string>();
  let notableByStringId = new Map<string, string>();
  let nodeNameByHash = new Map<number, string>();
  let classSpecs: ClassSpec[] = [];
  let questBooleanKeys: readonly string[] = [];
  let questOptionKeys: readonly string[] = [];
  let variantNodes: TreeVariantNodeSpec[] = [];

  if (engineDir.length > 0) {
    const gameDir = resolveGameDir(engineDir);
    const dataDir = path.join(gameDir, "Data");

    const basesDir = path.join(dataDir, "Bases");
    if (fs.existsSync(basesDir) && fs.statSync(basesDir).isDirectory()) {
      for (const file of fs
        .readdirSync(basesDir)
        .filter((f) => f.endsWith(".lua"))
        .sort()) {
        const text = readFileSafe(path.join(basesDir, file));
        if (text !== null) parseBasesLuaText(text, baseByMetadata);
      }
    }

    const flavourText = readFileSafe(path.join(dataDir, "FlavourText.lua"));
    if (flavourText !== null) uniqueNameById = parseFlavourTextLua(flavourText);

    for (const modFile of MOD_LUA_FILES) {
      const text = readFileSafe(path.join(dataDir, modFile));
      if (text !== null) {
        const trackRadiusNodeType = modFile === "ModJewel.lua" || modFile === "ModVeiled.lua";
        parseModTableLua(
          text,
          modTextById,
          trackRadiusNodeType ? jewelRadiusNodeTypeByModId : undefined,
        );
      }
    }

    for (const sdFile of ["stat_descriptions.lua", "passive_skill_stat_descriptions.lua"]) {
      const text = readFileSafe(path.join(dataDir, "StatDescriptions", sdFile));
      if (text !== null) statIndices.push(parseStatDescriptionsLua(text));
    }

    const tradeStats = readFileSafe(path.join(dataDir, "TradeSiteStats.lua"));
    if (tradeStats !== null) specificSkillById = parseTradeSiteSpecificSkillsLua(tradeStats);

    const modRunes = readFileSafe(path.join(dataDir, "ModRunes.lua"));
    if (modRunes !== null) runeNames = parseModRunesNamesLua(modRunes);

    const foundTree = findTreeLua(engineDir, resolvedTreeVer, treeOpts);
    if (foundTree !== null) {
      const treeText = readFileSafe(foundTree.filePath);
      if (treeText !== null) {
        const parsedTree = parseTreeNodeLookupsLua(treeText);
        notableByStringId = parsedTree.notableByStringId;
        nodeNameByHash = parsedTree.nodeNameByHash;
      }
      const treeNodes = readTreeLuaNodes(foundTree.filePath);
      const dynVariants: TreeVariantNodeSpec[] = [];
      for (const node of treeNodes.values()) {
        if (node.isMultipleChoiceVariant !== true || node.isQuestReward === true) {
          continue;
        }
        const options = (node.options ?? []).flatMap((opt) =>
          opt.effectId !== undefined
            ? [{ effectId: opt.effectId, name: opt.name, stats: opt.stats }]
            : [],
        );
        if (options.length > 0) {
          dynVariants.push({
            nodeId: node.id,
            name: node.name,
            ascendancyName: node.ascendancyName ?? "",
            options,
          });
        }
      }
      variantNodes = dynVariants;
    }
    const dynClasses = loadClassSpecsFromTree(engineDir, resolvedTreeVer, treeOpts);
    if (dynClasses !== null) {
      classSpecs = dynClasses.map((c) => ({
        className: c.className,
        ascendancyName: c.ascendancyName,
        classId: c.classId,
        ascendId: c.ascendId,
        ascendancyInternalId: c.ascendancyInternalId,
      }));
    }
    const dualQuests = loadQuestRewardsDualAbi(engineDir, {
      treeVersion: resolvedTreeVer,
      env: options.env,
      allowBundledFallback: false,
    });
    if (dualQuests?.mode === "quest_rewards_lua" && dualQuests.luaKeys !== undefined) {
      questBooleanKeys = dualQuests.luaKeys.booleanKeys;
      questOptionKeys = dualQuests.luaKeys.optionKeys;
    }
  }

  mergeAbyssalNotableLookups(nodeNameByHash, notableByStringId);

  const gemIndices = populateGemIndices(store);
  const storeSoulCoreMap = store.getRuneInstillData().soulCoreMetadataToEn;
  const affinityLookups = loadAffinityLookupsFromStoreDir(store.dataDir);
  const tables: D2CoreEngineTables = {
    treeVersion: resolvedTreeVer,
    baseByMetadata,
    uniqueNameById,
    modTextById,
    jewelRadiusNodeTypeByModId,
    affinityLookups,
    statDescIndex: mergeStatDescIndices(statIndices),
    specificSkillById,
    notableByStringId,
    nodeNameByHash,
    ...gemIndices,
    runeNames,
    classSpecs,
    questBooleanKeys,
    questOptionKeys,
    ...(variantNodes.length > 0 ? { variantNodes } : {}),
    resolveSoulCoreMetadata: buildSoulCoreResolver(
      runeNames,
      options.soulCoreMetadataToEn,
      storeSoulCoreMap,
    ),
  };

  if (options.soulCoreMetadataToEn === undefined && engineDir.length > 0) {
    if (TABLES_CACHE.size >= MAX_CACHE_ENTRIES) {
      const oldest = TABLES_CACHE.keys().next().value;
      if (oldest !== undefined) TABLES_CACHE.delete(oldest);
    }
    TABLES_CACHE.set(cacheKey, tables);
  }
  return tables;
}
