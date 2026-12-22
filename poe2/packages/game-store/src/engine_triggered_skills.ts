// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, isRecord } from "@pob4agents/core";
import {
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  SQUIRE_GEM_GAME_ID,
  SQUIRE_GEM_ID,
  SQUIRE_SKILL_ID,
  SQUIRE_SKILL_NAME,
  SQUIRE_SKILL_NAME_ZH_CN,
  SQUIRE_SKILL_NAME_ZH_TW,
} from "@pob4agents/game-data";

const POE1_SUPPORT_SUFFIX_RE = /(?:[（(]辅[）)]|辅助)$/;

interface ItemGrantedBaseAlias {
  readonly baseTypeName: string;
  readonly zhCn: string;
  readonly zhTw: string;
}

/**
 * Offline fallback aliases for PoE2 1.0 `fromItem = true` skills whose `baseTypeName`
 * differs from `Gems.lua` `name` (used only when engine Lua or `Data/poe2/zh-r{CN,TW}/gems.json`
 * is unavailable; live engine Lua and locale overlays take precedence when present).
 */
const ITEM_GRANTED_BASE_ALIAS_FALLBACKS: ReadonlyMap<string, ItemGrantedBaseAlias> = new Map([
  [
    "CrossbowRequiemAmmoPlayer",
    { baseTypeName: "Compose Requiem", zhCn: "谱写镇魂曲", zhTw: "安魂之奏" },
  ],
  [
    "SummonSkeletalWarriorsPlayer",
    {
      baseTypeName: "Skeletal Warrior Minion",
      zhCn: "魔侍武士召唤生物",
      zhTw: "骷髏戰士召喚物",
    },
  ],
]);

interface BuiltinGemL10nFallback {
  readonly name: string;
  readonly isSupport: boolean;
  readonly gemId: string;
  readonly gameId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly zhCn: string;
  readonly zhTw: string;
}

/**
 * Built-in fallback entries for PoE2 1.0 ascendancy gems whose CN/TW titles live outside
 * `Data/poe2/zh-r{CN,TW}/gems.json` (e.g. `Summon Squire` is in `zh-rTW/items.json` only
 * and absent from `gems.json` and offline static catalogs).
 */
const BUILTIN_GEM_L10N_FALLBACKS: ReadonlyMap<string, BuiltinGemL10nFallback> = new Map([
  [
    SQUIRE_SKILL_ID,
    {
      name: SQUIRE_SKILL_NAME,
      isSupport: false,
      gemId: SQUIRE_GEM_ID,
      gameId: SQUIRE_GEM_GAME_ID,
      skillId: SQUIRE_SKILL_ID,
      variantId: "SquireCompanion",
      isItemGranted: false,
      zhCn: SQUIRE_SKILL_NAME_ZH_CN,
      zhTw: SQUIRE_SKILL_NAME_ZH_TW,
    },
  ],
]);

export interface EngineTriggeredCatalogGem {
  readonly name: string;
  readonly isSupport: false;
  readonly gemId: "";
  readonly skillId: string;
  readonly variantId: "";
  readonly isItemGranted: true;
  readonly zhCn: string;
  readonly zhTw: string;
}

export interface MinimalCatalogGemSeed {
  readonly name: string;
  readonly isSupport: boolean;
  readonly skillId: string;
  readonly zhCn: string;
  readonly zhTw: string;
}

function readGemsJsonOverlay(filePath: string, target: Map<string, string>): void {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) {
      return;
    }
    for (const [en, zh] of Object.entries(parsed.entries)) {
      const cleanEn = en.trim().toLowerCase();
      if (cleanEn.length === 0 || typeof zh !== "string") {
        continue;
      }
      const cleanZh = zh.trim();
      if (cleanZh.length > 0 && !target.has(cleanEn)) {
        target.set(cleanEn, cleanZh);
      }
    }
  } catch {
    // Ignore malformed optional locale overlays.
  }
}

/**
 * Identify player active skills defined in PoB2 `Data/Skills/other.lua` (e.g. Conqueror weapon
 * prefix triggered skills such as `TriggeredCraterFromEnduranceChargePlayer`) that are omitted
 * from `Data/Gems.lua` because they collide with a support gem name or are marked `hidden = true`.
 */
export function collectEngineOnlyTriggeredActiveSkills(
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  existingActiveSkillIds: ReadonlySet<string>,
  existingActiveNamesLower: ReadonlySet<string>,
): readonly ParsedSkillQualityEntry[] {
  const gemLinkedSkillIds = new Set<string>();
  for (const gem of luaGems) {
    for (const effId of getGemGrantedEffectIds(gem)) {
      gemLinkedSkillIds.add(effId);
    }
  }

  const seenNames = new Set<string>();
  const out: ParsedSkillQualityEntry[] = [];
  for (const sk of luaSkills) {
    if (sk.support) {
      continue;
    }
    if (!sk.skillId.startsWith("Triggered") || !sk.skillId.endsWith("Player")) {
      continue;
    }
    if (gemLinkedSkillIds.has(sk.skillId) || existingActiveSkillIds.has(sk.skillId)) {
      continue;
    }
    const nameLow = sk.name.trim().toLowerCase();
    if (nameLow.length === 0 || existingActiveNamesLower.has(nameLow) || seenNames.has(nameLow)) {
      continue;
    }
    const types = sk.skillTypes ?? [];
    if (
      types.includes("SkillGrantedBySupport") ||
      !types.includes("InbuiltTrigger") ||
      !types.includes("Triggered")
    ) {
      continue;
    }
    if (sk.levels === undefined || Object.keys(sk.levels).length <= 1) {
      continue;
    }
    if (typeof sk.description !== "string" || sk.description.trim().length === 0) {
      continue;
    }
    seenNames.add(nameLow);
    out.push(sk);
  }
  return out;
}

/**
 * Synthesize `CatalogGemEntry`-compatible records for engine-only triggered active skills,
 * hydrating CN/TW names from existing catalog gems (e.g. same-name support gems) and optional
 * PoB2 `Data/poe2/zh-r{CN,TW}/gems.json` overlays.
 */
export function buildEngineOnlyTriggeredCatalogGems(
  existingGems: readonly MinimalCatalogGemSeed[],
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  opts?: {
    readonly twDir?: string | null | undefined;
    readonly cnDir?: string | null | undefined;
    readonly engineDir?: string | undefined;
  },
): readonly EngineTriggeredCatalogGem[] {
  const existingActiveSkillIds = new Set<string>();
  const existingActiveNamesLower = new Set<string>();
  const zhCnByEnLower = new Map<string, string>();
  const zhTwByEnLower = new Map<string, string>();

  for (const g of existingGems) {
    const nameLow = g.name.trim().toLowerCase();
    if (!g.isSupport) {
      if (g.skillId.length > 0) {
        existingActiveSkillIds.add(g.skillId);
      }
      if (nameLow.length > 0) {
        existingActiveNamesLower.add(nameLow);
      }
    }
    if (nameLow.length > 0) {
      if (g.zhCn.trim().length > 0 && !zhCnByEnLower.has(nameLow)) {
        zhCnByEnLower.set(nameLow, g.zhCn.trim());
      }
      if (g.zhTw.trim().length > 0 && !zhTwByEnLower.has(nameLow)) {
        zhTwByEnLower.set(nameLow, g.zhTw.trim());
      }
    }
  }

  const skills = collectEngineOnlyTriggeredActiveSkills(
    luaGems,
    luaSkills,
    existingActiveSkillIds,
    existingActiveNamesLower,
  );
  if (skills.length === 0) {
    return [];
  }

  const { cnDir, twDir } = resolveGemLocaleOverlayDirs(opts);
  if (cnDir !== null) {
    readGemsJsonOverlay(path.join(cnDir, "gems.json"), zhCnByEnLower);
  }
  if (twDir !== null) {
    readGemsJsonOverlay(path.join(twDir, "gems.json"), zhTwByEnLower);
  }

  return skills.map((sk) => {
    const nameLow = sk.name.trim().toLowerCase();
    return {
      name: sk.name.trim(),
      isSupport: false,
      gemId: "",
      skillId: sk.skillId,
      variantId: "",
      isItemGranted: true,
      zhCn: zhCnByEnLower.get(nameLow) ?? "",
      zhTw: zhTwByEnLower.get(nameLow) ?? "",
    };
  });
}

export interface EnrichedTranslatorGem extends MinimalCatalogGemSeed {
  readonly gemId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly baseTypeName?: string | undefined;
  readonly baseTypeNameZhCn?: string | undefined;
  readonly baseTypeNameZhTw?: string | undefined;
  readonly gameId?: string | undefined;
}

function resolveExistingLocaleDir(engineDir: string, locale: "zh-rCN" | "zh-rTW"): string | null {
  const trimmed = engineDir.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const candidates = [
    path.join(trimmed, "Data", "poe2", locale),
    path.join(trimmed, "PoE2", "Data", "poe2", locale),
    path.join(path.dirname(trimmed), "Data", "poe2", locale),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
      return cand;
    }
  }
  return candidates[0] ?? null;
}

function resolveGemLocaleOverlayDirs(opts?: {
  readonly twDir?: string | null | undefined;
  readonly cnDir?: string | null | undefined;
  readonly engineDir?: string | undefined;
}): { readonly cnDir: string | null; readonly twDir: string | null } {
  const cnDir =
    opts?.cnDir ??
    (opts?.engineDir !== undefined ? resolveExistingLocaleDir(opts.engineDir, "zh-rCN") : null);
  const twDir =
    opts?.twDir ??
    (opts?.engineDir !== undefined ? resolveExistingLocaleDir(opts.engineDir, "zh-rTW") : null);
  return { cnDir, twDir };
}

function buildGemZhOwnerMap(gems: readonly MinimalCatalogGemSeed[]): Map<string, string> {
  const owners = new Map<string, string>();
  const claim = (isSupport: boolean, label: string, skillId: string): void => {
    const folded = foldHan(label.trim()).toLowerCase();
    if (folded.length === 0 || skillId.length === 0) {
      return;
    }
    const key = `${isSupport ? "S" : "A"}::${folded}`;
    if (!owners.has(key)) {
      owners.set(key, skillId);
    }
  };
  for (const g of gems) {
    claim(g.isSupport, g.zhCn, g.skillId);
    claim(g.isSupport, g.zhTw, g.skillId);
  }
  return owners;
}

function pickSafeBaseTypeZhAlias(
  rawCandidate: string | undefined,
  existingOwnLabels: readonly string[],
  isSupport: boolean,
  skillId: string,
  owners: Map<string, string>,
): string | undefined {
  const cleaned = rawCandidate?.trim() ?? "";
  if (cleaned.length === 0 || POE1_SUPPORT_SUFFIX_RE.test(cleaned)) {
    return undefined;
  }
  const folded = foldHan(cleaned).toLowerCase();
  if (folded.length === 0) {
    return undefined;
  }
  for (const own of existingOwnLabels) {
    if (own.trim().length > 0 && foldHan(own.trim()).toLowerCase() === folded) {
      return undefined;
    }
  }
  const key = `${isSupport ? "S" : "A"}::${folded}`;
  const owner = owners.get(key);
  if (owner !== undefined && owner !== skillId) {
    return undefined;
  }
  if (owner === undefined && skillId.length > 0) {
    owners.set(key, skillId);
  }
  return cleaned;
}

/**
 * Pure offline SSOT gem enrichment (zero disk/Lua I/O): attaches built-in 1.0 `fromItem`
 * baseTypeName aliases (`Compose Requiem`, `Skeletal Warrior Minion`) and ascendancy gems
 * absent from `wegame_runes_gems.json.gz` (`Summon Squire`).
 */
export function enrichCatalogGemsOfflineSsot<T extends EnrichedTranslatorGem>(
  rawGems: readonly T[],
): readonly EnrichedTranslatorGem[] {
  const zhOwners = buildGemZhOwnerMap(rawGems);
  const seenSkillIds = new Set<string>();
  const enrichedList: EnrichedTranslatorGem[] = rawGems.map((g) => {
    if (g.skillId.length > 0) {
      seenSkillIds.add(g.skillId);
    }
    const fallback = ITEM_GRANTED_BASE_ALIAS_FALLBACKS.get(g.skillId);
    const builtinGem = BUILTIN_GEM_L10N_FALLBACKS.get(g.skillId);
    const baseTypeName = g.baseTypeName ?? fallback?.baseTypeName;
    const gameId = g.gameId ?? builtinGem?.gameId;
    const nameLow = g.name.trim().toLowerCase();
    const zhCn = g.zhCn.trim().length > 0 ? g.zhCn : (builtinGem?.zhCn ?? g.zhCn);
    const zhTw = g.zhTw.trim().length > 0 ? g.zhTw : (builtinGem?.zhTw ?? g.zhTw);

    let baseTypeNameZhCn = g.baseTypeNameZhCn;
    let baseTypeNameZhTw = g.baseTypeNameZhTw;
    if (
      baseTypeName !== undefined &&
      baseTypeName.trim().length > 0 &&
      baseTypeName.trim().toLowerCase() !== nameLow
    ) {
      if (baseTypeNameZhCn === undefined) {
        baseTypeNameZhCn = pickSafeBaseTypeZhAlias(
          fallback?.zhCn,
          [zhCn, zhTw],
          g.isSupport,
          g.skillId,
          zhOwners,
        );
      }
      if (baseTypeNameZhTw === undefined) {
        baseTypeNameZhTw = pickSafeBaseTypeZhAlias(
          fallback?.zhTw,
          [zhCn, zhTw],
          g.isSupport,
          g.skillId,
          zhOwners,
        );
      }
    }

    if (
      zhCn === g.zhCn &&
      zhTw === g.zhTw &&
      baseTypeName === g.baseTypeName &&
      baseTypeNameZhCn === g.baseTypeNameZhCn &&
      baseTypeNameZhTw === g.baseTypeNameZhTw &&
      gameId === g.gameId
    ) {
      return g;
    }
    return {
      ...g,
      zhCn,
      zhTw,
      ...(baseTypeName !== undefined ? { baseTypeName } : {}),
      ...(baseTypeNameZhCn !== undefined ? { baseTypeNameZhCn } : {}),
      ...(baseTypeNameZhTw !== undefined ? { baseTypeNameZhTw } : {}),
      ...(gameId !== undefined ? { gameId } : {}),
    };
  });

  for (const [sid, builtin] of BUILTIN_GEM_L10N_FALLBACKS.entries()) {
    if (seenSkillIds.has(sid)) {
      continue;
    }
    enrichedList.push({
      name: builtin.name,
      isSupport: builtin.isSupport,
      gemId: builtin.gemId,
      gameId: builtin.gameId,
      skillId: builtin.skillId,
      variantId: builtin.variantId,
      isItemGranted: builtin.isItemGranted,
      zhCn: builtin.zhCn,
      zhTw: builtin.zhTw,
    });
  }
  return enrichedList;
}

/**
 * Enrich catalog gems with PoB2 engine `baseTypeName`/`gameId` metadata, localized `baseTypeName`
 * CN/TW overlays (e.g. `Compose Requiem` <-> `谱写镇魂曲` / `安魂之奏`), and optional engine-only
 * `Data/Skills/other.lua` triggered active skills (e.g. Conqueror weapon prefix `Crater`).
 */
export function enrichCatalogGemsFromEngineLua<T extends EnrichedTranslatorGem>(
  rawGems: readonly T[],
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  opts?: {
    readonly twDir?: string | null | undefined;
    readonly cnDir?: string | null | undefined;
    readonly engineDir?: string | undefined;
    readonly includeEngineOnlyTriggered?: boolean | undefined;
  },
): readonly EnrichedTranslatorGem[] {
  const baseTypeBySkillId = new Map<string, string>();
  const gameIdByGemId = new Map<string, string>();
  const gameIdBySkillId = new Map<string, string>();
  for (const sk of luaSkills) {
    if (sk.fromItem === true && sk.baseTypeName !== undefined && sk.baseTypeName.length > 0) {
      baseTypeBySkillId.set(sk.skillId, sk.baseTypeName);
    }
  }
  for (const lg of luaGems) {
    if (lg.gameId !== undefined && lg.gameId.length > 0) {
      gameIdByGemId.set(lg.gemId, lg.gameId);
      if (!gameIdBySkillId.has(lg.grantedEffectId)) {
        gameIdBySkillId.set(lg.grantedEffectId, lg.gameId);
      }
    }
  }

  const { cnDir, twDir } = resolveGemLocaleOverlayDirs(opts);
  const l10nCnByEnLower = new Map<string, string>();
  const l10nTwByEnLower = new Map<string, string>();
  if (cnDir !== null) {
    readGemsJsonOverlay(path.join(cnDir, "gems.json"), l10nCnByEnLower);
    readGemsJsonOverlay(path.join(cnDir, "items.json"), l10nCnByEnLower);
  }
  if (twDir !== null) {
    readGemsJsonOverlay(path.join(twDir, "gems.json"), l10nTwByEnLower);
    readGemsJsonOverlay(path.join(twDir, "items.json"), l10nTwByEnLower);
  }

  const zhOwners = buildGemZhOwnerMap(rawGems);
  const seenSkillIds = new Set<string>();
  const enrichedList: EnrichedTranslatorGem[] = rawGems.map((g) => {
    if (g.skillId.length > 0) {
      seenSkillIds.add(g.skillId);
    }
    const fallback = ITEM_GRANTED_BASE_ALIAS_FALLBACKS.get(g.skillId);
    const builtinGem = BUILTIN_GEM_L10N_FALLBACKS.get(g.skillId);
    const baseTypeName =
      baseTypeBySkillId.get(g.skillId) ?? g.baseTypeName ?? fallback?.baseTypeName;
    const gameId =
      gameIdByGemId.get(g.gemId) ?? gameIdBySkillId.get(g.skillId) ?? builtinGem?.gameId;
    const nameLow = g.name.trim().toLowerCase();
    const zhCn =
      g.zhCn.trim().length > 0
        ? g.zhCn
        : builtinGem !== undefined
          ? (l10nCnByEnLower.get(nameLow) ?? builtinGem.zhCn)
          : g.zhCn;
    const zhTw =
      g.zhTw.trim().length > 0
        ? g.zhTw
        : builtinGem !== undefined
          ? (l10nTwByEnLower.get(nameLow) ?? builtinGem.zhTw)
          : g.zhTw;

    let baseTypeNameZhCn = g.baseTypeNameZhCn;
    let baseTypeNameZhTw = g.baseTypeNameZhTw;
    if (
      baseTypeName !== undefined &&
      baseTypeName.trim().length > 0 &&
      baseTypeName.trim().toLowerCase() !== nameLow
    ) {
      const btLower = baseTypeName.trim().toLowerCase();
      if (baseTypeNameZhCn === undefined) {
        baseTypeNameZhCn = pickSafeBaseTypeZhAlias(
          l10nCnByEnLower.get(btLower) ?? fallback?.zhCn,
          [zhCn, zhTw],
          g.isSupport,
          g.skillId,
          zhOwners,
        );
      }
      if (baseTypeNameZhTw === undefined) {
        baseTypeNameZhTw = pickSafeBaseTypeZhAlias(
          l10nTwByEnLower.get(btLower) ?? fallback?.zhTw,
          [zhCn, zhTw],
          g.isSupport,
          g.skillId,
          zhOwners,
        );
      }
    }

    if (
      zhCn === g.zhCn &&
      zhTw === g.zhTw &&
      baseTypeName === g.baseTypeName &&
      baseTypeNameZhCn === g.baseTypeNameZhCn &&
      baseTypeNameZhTw === g.baseTypeNameZhTw &&
      gameId === undefined
    ) {
      return g;
    }
    return {
      ...g,
      zhCn,
      zhTw,
      ...(baseTypeName !== undefined ? { baseTypeName } : {}),
      ...(baseTypeNameZhCn !== undefined ? { baseTypeNameZhCn } : {}),
      ...(baseTypeNameZhTw !== undefined ? { baseTypeNameZhTw } : {}),
      ...(gameId !== undefined ? { gameId } : {}),
    };
  });

  for (const [sid, builtin] of BUILTIN_GEM_L10N_FALLBACKS.entries()) {
    if (seenSkillIds.has(sid)) {
      continue;
    }
    const nameLow = builtin.name.toLowerCase();
    enrichedList.push({
      name: builtin.name,
      isSupport: builtin.isSupport,
      gemId: builtin.gemId,
      gameId: builtin.gameId,
      skillId: builtin.skillId,
      variantId: builtin.variantId,
      isItemGranted: builtin.isItemGranted,
      zhCn: l10nCnByEnLower.get(nameLow) ?? builtin.zhCn,
      zhTw: l10nTwByEnLower.get(nameLow) ?? builtin.zhTw,
    });
  }

  if (opts?.includeEngineOnlyTriggered === false) {
    return enrichedList;
  }
  const extraTriggered = buildEngineOnlyTriggeredCatalogGems(rawGems, luaGems, luaSkills, opts);
  return extraTriggered.length > 0 ? [...enrichedList, ...extraTriggered] : enrichedList;
}
