// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { ownValue } from "@pob4agents/core";
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  matchingBraceEnd,
  POE2_ABYSSAL_NOTABLES_I18N,
} from "@pob4agents/game-data";
import { type GameDataStore, getGameDataStore } from "@pob4agents/game-store";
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
  type D2CoreStatDescIndex,
  mergeStatDescIndices,
  parseStatDescriptionsLua,
} from "./stat_describer.js";

export interface D2CoreBaseMeta {
  readonly name: string;
  readonly type: string;
}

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

const BASE_ENTRY_RE = /itemBases\["([^"]+)"\]\s*=\s*\{/g;
const BASE_NAME_RE = /\bname\s*=\s*"([^"]+)"/;
const BASE_TYPE_RE = /\btype\s*=\s*"([^"]+)"/;
const FLAVOUR_BLOCK_RE = /\["id"\]\s*=\s*"([^"]+)"[\s\S]*?\["name"\]\s*=\s*"([^"]+)"/g;
const MOD_ENTRY_RE = /^\t\["([^"]+)"\]\s*=\s*\{([^\n]+)\},?\s*$/gm;
const MOD_QUOTED_LINE_RE = /,\s*"((?:\\.|[^"\\])+)"/g;
const RUNE_KEY_RE = /^\t\["([^"]+)"\]\s*=\s*\{/gm;
const PRISM_SKILL_RE =
  /\["id"\]\s*=\s*"explicit\.stat_448592698\|(\d+)"[\s\S]*?\["text"\]\s*=\s*"\+# to Level of all ([^"]+) Skills"/g;
const NODE_NAME_RE = /\bname="([^"]+)"/;
const NODE_STRING_ID_RE = /\bstringId="([^"]+)"/;
const NODE_SKILL_RE = /\bskill=(\d+)/;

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

export function normalizeGemMetadataKey(rawKey: string): string {
  return rawKey
    .trim()
    .replaceAll("\\", "/")
    .replace(/^Metadata\/Items\/Gem\//i, "Metadata/Items/Gems/")
    .toLowerCase();
}

export function extractMetadataTail(rawKey: string): string {
  const norm = rawKey.trim().replaceAll("\\", "/");
  const slash = norm.lastIndexOf("/");
  return (slash >= 0 ? norm.slice(slash + 1) : norm).toLowerCase();
}

export function parseBasesLuaText(luaText: string, target: Map<string, D2CoreBaseMeta>): void {
  BASE_ENTRY_RE.lastIndex = 0;
  let match = BASE_ENTRY_RE.exec(luaText);
  while (match !== null) {
    const metaId = match[1];
    const braceStart = match.index + match[0].length - 1;
    const braceEnd = matchingBraceEnd(luaText, braceStart);
    if (braceEnd < 0) break;
    if (metaId !== undefined) {
      const body = luaText.slice(braceStart + 1, braceEnd);
      const name = BASE_NAME_RE.exec(body)?.[1];
      const type = BASE_TYPE_RE.exec(body)?.[1] ?? "";
      if (name !== undefined && name.length > 0) {
        target.set(metaId.toLowerCase(), { name, type });
      }
    }
    BASE_ENTRY_RE.lastIndex = braceEnd + 1;
    match = BASE_ENTRY_RE.exec(luaText);
  }
}

export function parseFlavourTextLua(luaText: string): Map<string, string> {
  const out = new Map<string, string>();
  FLAVOUR_BLOCK_RE.lastIndex = 0;
  let m = FLAVOUR_BLOCK_RE.exec(luaText);
  while (m !== null) {
    const id = m[1];
    const name = m[2];
    if (id !== undefined && name !== undefined) {
      out.set(id, name);
      out.set(id.toLowerCase(), name);
    }
    m = FLAVOUR_BLOCK_RE.exec(luaText);
  }
  return out;
}

function unescapeLuaString(raw: string): string {
  if (!raw.includes("\\")) return raw;
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw.charAt(i + 1);
      if (next === '"') out += '"';
      else if (next === "'") out += "'";
      else if (next === "\\") out += "\\";
      else if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else out += next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function parseModTableLua(luaText: string, target: Map<string, readonly string[]>): void {
  MOD_ENTRY_RE.lastIndex = 0;
  let m = MOD_ENTRY_RE.exec(luaText);
  while (m !== null) {
    const modId = m[1];
    const body = m[2];
    if (modId !== undefined && body !== undefined && !target.has(modId)) {
      const statOrderIdx = body.indexOf("statOrder");
      const head = statOrderIdx >= 0 ? body.slice(0, statOrderIdx) : body;
      const lines: string[] = [];
      MOD_QUOTED_LINE_RE.lastIndex = 0;
      let lm = MOD_QUOTED_LINE_RE.exec(head);
      while (lm !== null) {
        if (lm[1] !== undefined) {
          lines.push(unescapeLuaString(lm[1]));
        }
        lm = MOD_QUOTED_LINE_RE.exec(head);
      }
      if (lines.length > 0) {
        target.set(modId, lines);
      }
    }
    m = MOD_ENTRY_RE.exec(luaText);
  }
}

export function parseTradeSiteSpecificSkillsLua(luaText: string): Map<number, string> {
  const out = new Map<number, string>();
  PRISM_SKILL_RE.lastIndex = 0;
  let m = PRISM_SKILL_RE.exec(luaText);
  while (m !== null) {
    const rawId = m[1];
    const skillName = m[2];
    if (rawId !== undefined && skillName !== undefined) {
      out.set(Number.parseInt(rawId, 10), skillName);
    }
    m = PRISM_SKILL_RE.exec(luaText);
  }
  return out;
}

export function parseModRunesNamesLua(luaText: string): Set<string> {
  const out = new Set<string>();
  RUNE_KEY_RE.lastIndex = 0;
  let m = RUNE_KEY_RE.exec(luaText);
  while (m !== null) {
    if (m[1] !== undefined) out.add(m[1]);
    m = RUNE_KEY_RE.exec(luaText);
  }
  return out;
}

function mergeAbyssalNotableLookups(
  nodeNameByHash: Map<number, string>,
  notableByStringId: Map<string, string>,
): void {
  for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
    if (!nodeNameByHash.has(ab.hash)) nodeNameByHash.set(ab.hash, ab.en);
    const sid = ab.id.toLowerCase();
    if (!notableByStringId.has(sid)) notableByStringId.set(sid, ab.en);
  }
}

export function parseTreeNodeLookupsLua(luaText: string): {
  readonly notableByStringId: Map<string, string>;
  readonly nodeNameByHash: Map<number, string>;
} {
  const notableByStringId = new Map<string, string>();
  const nodeNameByHash = new Map<number, string>();
  const nodesBody = extractLuaTableBody(luaText, "nodes", { topLevelReturn: true });
  if (nodesBody === null) {
    mergeAbyssalNotableLookups(nodeNameByHash, notableByStringId);
    return { notableByStringId, nodeNameByHash };
  }
  forEachLuaIdBlock(nodesBody, (id, block) => {
    const name = NODE_NAME_RE.exec(block)?.[1]?.trim();
    if (name === undefined || name.length === 0) return;
    const skillMatch = NODE_SKILL_RE.exec(block)?.[1];
    const hash = skillMatch !== undefined ? Number.parseInt(skillMatch, 10) : id;
    if (Number.isFinite(hash)) {
      nodeNameByHash.set(hash, name);
    }
    const sid = NODE_STRING_ID_RE.exec(block)?.[1]?.trim();
    if (sid !== undefined && sid.length > 0) {
      notableByStringId.set(sid.toLowerCase(), name);
    }
  });
  mergeAbyssalNotableLookups(nodeNameByHash, notableByStringId);
  return { notableByStringId, nodeNameByHash };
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
      if (text !== null) parseModTableLua(text, modTextById);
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
  const tables: D2CoreEngineTables = {
    treeVersion: resolvedTreeVer,
    baseByMetadata,
    uniqueNameById,
    modTextById,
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
