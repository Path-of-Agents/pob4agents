// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, foldSearchText, isAscii, normalizeLookupKey } from "@pob4agents/core";
import {
  classifyGemObtainability,
  type FilteredUnobtainableGemSummary,
  formatQualityStatLabel,
  getGemGrantedEffectIds,
  getPatch10RemovedGemNote,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  UNOBTAINABLE_1_0_LABEL,
} from "@pob4agents/game-data";
import {
  buildEngineOnlyTriggeredCatalogGems,
  enrichCatalogGemsFromEngineLua,
} from "./engine_triggered_skills.js";
import type { GameDataStore } from "./store.js";

const MAX_FILTERED_UNOBTAINABLE_SUMMARIES = 20;

/** Match priority tier for gem queries: 0 = exact, 1 = prefix, 2 = substring. */
type GemMatchTier = 0 | 1 | 2;

interface RankedGemCandidate {
  readonly tier: GemMatchTier;
  readonly sortNameLower: string;
  readonly sortName: string;
  readonly isItemGranted: boolean;
  readonly sortSkillIdLower: string;
  readonly sortGemIdLower: string;
  readonly sourceIndex: number;
  readonly item: Record<string, unknown>;
}

interface GemVariantFallbackMeta {
  readonly variantLabel: string;
  readonly fallbackTags: readonly string[];
  readonly fallbackDescription: string;
}

/**
 * Verified PoB2 v0.27.0 `Data/Gems.lua` + `Data/Skills/other.lua` variant metadata for
 * same-name elemental variant skills so offline `pob2 data gem` distinguishes them clearly
 * even without a local engine directory.
 */
const GEM_VARIANT_FALLBACK_META: ReadonlyMap<string, GemVariantFallbackMeta> = new Map([
  [
    "ByrnabasTornadoColdPlayer",
    {
      variantLabel: "Cold",
      fallbackTags: ["Cold", "Spell", "Persistent", "Trigger", "Area", "Duration", "Storm", "Buff"],
      fallbackDescription:
        "Harness the power of the storms, regularly conjuring a Cold tornado that chases down and Slows enemies.",
    },
  ],
  [
    "ByrnabasTornadoLightningPlayer",
    {
      variantLabel: "Lightning",
      fallbackTags: [
        "Lightning",
        "Spell",
        "Persistent",
        "Trigger",
        "Area",
        "Duration",
        "Storm",
        "Buff",
      ],
      fallbackDescription:
        "Harness the power of the storms, regularly conjuring a Lightning tornado that chases down and Slows enemies.",
    },
  ],
]);

interface GemMatchableFields {
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly skillId: string;
  readonly variantId?: string | undefined;
  readonly variantLabel?: string | undefined;
  readonly baseTypeName?: string | undefined;
  readonly baseTypeNameZhCn?: string | undefined;
  readonly baseTypeNameZhTw?: string | undefined;
}

export interface QueryGemsOptions {
  readonly includeUnobtainable?: boolean | undefined;
}

export interface QueryGemsResult {
  readonly items: Record<string, unknown>[];
  readonly totalMatched: number;
  readonly warnings: string[];
  readonly filteredUnobtainableCount: number;
  readonly filteredUnobtainable: FilteredUnobtainableGemSummary[];
}

export function matchesNeedle(haystack: string, needleLow: string, needleFolded: string): boolean {
  if (needleLow.length === 0) {
    return true;
  }
  const low = haystack.toLowerCase();
  if (low.includes(needleLow)) {
    return true;
  }
  if (isAscii(haystack) && isAscii(needleLow)) {
    return false;
  }
  const searchFolded = foldSearchText(needleLow);
  if (searchFolded.length > 0 && foldSearchText(haystack).includes(searchFolded)) {
    return true;
  }
  if (isAscii(needleFolded)) {
    return false;
  }
  return foldHan(low).includes(needleFolded);
}

function scoreNeedleMatch(
  haystack: string,
  needleLow: string,
  needleFolded: string,
): GemMatchTier | null {
  if (needleLow.length === 0) {
    return 2;
  }
  const low = normalizeLookupKey(haystack);
  if (low.length === 0) {
    return null;
  }
  const folded = foldHan(low);
  const hasFolded = needleFolded.length > 0;
  if (low === needleLow || (hasFolded && folded === needleFolded)) {
    return 0;
  }
  if (low.startsWith(needleLow) || (hasFolded && folded.startsWith(needleFolded))) {
    return 1;
  }
  if (low.includes(needleLow) || (hasFolded && folded.includes(needleFolded))) {
    return 2;
  }
  if (!isAscii(haystack) || !isAscii(needleLow)) {
    const haySearch = foldSearchText(haystack);
    const needleSearch = foldSearchText(needleLow);
    if (needleSearch.length > 0) {
      if (haySearch === needleSearch) return 0;
      if (haySearch.startsWith(needleSearch)) return 1;
      if (haySearch.includes(needleSearch)) return 2;
    }
  }
  return null;
}

function scoreEnrichedGemMatch(
  gem: GemMatchableFields,
  needleLow: string,
  needleFolded: string,
): GemMatchTier | null {
  if (needleLow.length === 0) {
    return 2;
  }
  const fields: readonly (string | undefined)[] = [
    gem.name,
    gem.zhCn,
    gem.zhTw,
    gem.skillId,
    gem.variantId,
    gem.variantLabel !== undefined ? `${gem.name} ${gem.variantLabel}` : undefined,
    gem.variantLabel !== undefined && gem.zhCn.length > 0
      ? `${gem.zhCn} ${gem.variantLabel}`
      : undefined,
    gem.baseTypeName,
    gem.baseTypeNameZhCn,
    gem.baseTypeNameZhTw,
  ];
  let best: GemMatchTier | null = null;
  for (const field of fields) {
    if (field === undefined || field.length === 0) {
      continue;
    }
    const tier = scoreNeedleMatch(field, needleLow, needleFolded);
    if (tier !== null && (best === null || tier < best)) {
      best = tier;
      if (best === 0) {
        return 0;
      }
    }
  }
  return best;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRankedGemCandidates(a: RankedGemCandidate, b: RankedGemCandidate): number {
  if (a.tier !== b.tier) {
    return a.tier - b.tier;
  }
  const nameLowerCmp = compareCodeUnits(a.sortNameLower, b.sortNameLower);
  if (nameLowerCmp !== 0) {
    return nameLowerCmp;
  }
  const nameCmp = compareCodeUnits(a.sortName, b.sortName);
  if (nameCmp !== 0) {
    return nameCmp;
  }
  if (a.isItemGranted !== b.isItemGranted) {
    return a.isItemGranted ? 1 : -1;
  }
  const skillIdCmp = compareCodeUnits(a.sortSkillIdLower, b.sortSkillIdLower);
  if (skillIdCmp !== 0) {
    return skillIdCmp;
  }
  const gemIdCmp = compareCodeUnits(a.sortGemIdLower, b.sortGemIdLower);
  if (gemIdCmp !== 0) {
    return gemIdCmp;
  }
  return a.sourceIndex - b.sourceIndex;
}

function collectGemQualityStatLists(relatedSkills: readonly ParsedSkillQualityEntry[]): {
  readonly qualityStats: string[];
  readonly gemlingAltQualityStats: string[];
} {
  const qualityStats: string[] = [];
  const seenQualityStatIds = new Set<string>();
  const gemlingAltQualityStats: string[] = [];
  const seenAltQualityStatIds = new Set<string>();
  for (const sk of relatedSkills) {
    for (const q of sk.qualityStats) {
      const dedupeKey = `${q.stat}:${q.valuePerQuality}`;
      if (q.stat.startsWith("dummy_") || seenQualityStatIds.has(dedupeKey)) {
        continue;
      }
      seenQualityStatIds.add(dedupeKey);
      qualityStats.push(formatQualityStatLabel(q.stat, q.valuePerQuality));
    }
    for (const q of sk.altQualityStats) {
      const dedupeKey = `${q.stat}:${q.valuePerQuality}`;
      if (q.stat.startsWith("dummy_") || seenAltQualityStatIds.has(dedupeKey)) {
        continue;
      }
      seenAltQualityStatIds.add(dedupeKey);
      gemlingAltQualityStats.push(formatQualityStatLabel(q.stat, q.valuePerQuality));
    }
  }
  return { qualityStats, gemlingAltQualityStats };
}

function collectEngineOnlyTriggeredGems(params: {
  readonly store: GameDataStore;
  readonly catalogGems: readonly ReturnType<GameDataStore["getGems"]>[number][];
  readonly luaSrc: ReturnType<GameDataStore["getGemLuaSource"]>;
  readonly skillById: ReadonlyMap<string, ParsedSkillQualityEntry>;
  readonly needleLow: string;
  readonly needleFolded: string;
  readonly includeUnobtainable: boolean;
  readonly startIndex: number;
  readonly candidates: RankedGemCandidate[];
}): void {
  if (params.luaSrc.skills.length === 0) {
    return;
  }
  const engineTriggered = buildEngineOnlyTriggeredCatalogGems(
    params.catalogGems,
    params.luaSrc.gems,
    params.luaSrc.skills,
    { engineDir: params.store.engineDir },
  );
  let nextIndex = params.startIndex;
  for (const gem of engineTriggered) {
    const tier = scoreEnrichedGemMatch(gem, params.needleLow, params.needleFolded);
    if (tier === null) {
      continue;
    }
    if (getPatch10RemovedGemNote(gem.name) !== undefined && !params.includeUnobtainable) {
      continue;
    }
    const luaSkill = params.skillById.get(gem.skillId);
    const tags = luaSkill?.skillTypes !== undefined ? [...new Set(luaSkill.skillTypes)] : [];
    params.candidates.push({
      tier,
      sortNameLower: gem.name.toLowerCase(),
      sortName: gem.name,
      isItemGranted: gem.isItemGranted,
      sortSkillIdLower: gem.skillId.toLowerCase(),
      sortGemIdLower: gem.gemId.toLowerCase(),
      sourceIndex: nextIndex,
      item: {
        ...gem,
        gemType: "Item-Granted",
        ...(tags.length > 0 ? { tags } : {}),
        ...(luaSkill?.manaCost !== undefined ? { manaCost: luaSkill.manaCost } : {}),
        ...(luaSkill?.castTime !== undefined ? { castTime: luaSkill.castTime } : {}),
        ...(luaSkill?.levelRequirement !== undefined
          ? { levelRequirement: luaSkill.levelRequirement }
          : {}),
        ...(luaSkill?.description ? { description: luaSkill.description } : {}),
        ...(luaSkill?.statLines !== undefined && luaSkill.statLines.length > 0
          ? { stats: luaSkill.statLines }
          : {}),
      },
    });
    nextIndex += 1;
  }
}

function buildGemLuaLookups(luaGems: readonly ParsedGemLuaEntry[]): {
  readonly gemLuaById: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly gemLuaByGameId: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly gemLuaByName: ReadonlyMap<string, ParsedGemLuaEntry>;
  readonly gemLuaByGrantedEffectId: ReadonlyMap<string, ParsedGemLuaEntry>;
} {
  const gemLuaById = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByGameId = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByName = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByGrantedEffectId = new Map<string, ParsedGemLuaEntry>();
  for (const g of luaGems) {
    gemLuaById.set(g.gemId, g);
    if (g.gameId !== undefined && g.gameId.length > 0) {
      gemLuaByGameId.set(g.gameId, g);
    }
    const nameKey = g.name.toLowerCase();
    const prevByName = gemLuaByName.get(nameKey);
    if (prevByName === undefined || (g.tier ?? 0) >= (prevByName.tier ?? 0)) {
      gemLuaByName.set(nameKey, g);
    }
    for (const effId of getGemGrantedEffectIds(g)) {
      const key = effId.toLowerCase();
      const prevByEff = gemLuaByGrantedEffectId.get(key);
      if (prevByEff === undefined || (g.tier ?? 0) >= (prevByEff.tier ?? 0)) {
        gemLuaByGrantedEffectId.set(key, g);
      }
    }
  }
  return { gemLuaById, gemLuaByGameId, gemLuaByName, gemLuaByGrantedEffectId };
}

export function queryGemsData(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
  options: QueryGemsOptions = {},
): QueryGemsResult {
  const includeUnobtainable = options.includeUnobtainable === true;
  const normNeedleLow = normalizeLookupKey(needleLow);
  const normNeedleFolded =
    needleFolded.trim().length > 0
      ? foldHan(normalizeLookupKey(needleFolded))
      : foldHan(normNeedleLow);
  const luaSrc = store.getGemLuaSource();
  const hasLoadedEngineGems = luaSrc.gems.length > 0;
  const { gemLuaById, gemLuaByGameId, gemLuaByName, gemLuaByGrantedEffectId } = buildGemLuaLookups(
    luaSrc.gems,
  );
  const skillById = new Map(luaSrc.skills.map((s) => [s.skillId, s]));
  const skillByName = new Map(luaSrc.skills.map((s) => [s.name.toLowerCase(), s]));
  const spiritSupByName = new Map(
    store.getRuneInstillData().spiritSupports.map((s) => [s.name.toLowerCase(), s.spiritCost]),
  );

  const candidates: RankedGemCandidate[] = [];
  const filteredUnobtainable: FilteredUnobtainableGemSummary[] = [];
  let filteredUnobtainableCount = 0;

  const catalogGems = enrichCatalogGemsFromEngineLua(store.getGems(), luaSrc.gems, luaSrc.skills, {
    engineDir: store.engineDir,
    includeEngineOnlyTriggered: false,
  });
  let sourceIndex = 0;
  for (const gem of catalogGems) {
    const variantMeta = GEM_VARIANT_FALLBACK_META.get(gem.skillId);
    const tier = scoreEnrichedGemMatch(
      variantMeta !== undefined ? { ...gem, variantLabel: variantMeta.variantLabel } : gem,
      normNeedleLow,
      normNeedleFolded,
    );
    if (tier === null) {
      continue;
    }

    const luaGem =
      gemLuaById.get(gem.gemId) ??
      gemLuaByGameId.get(gem.gemId) ??
      (gem.skillId.length > 0
        ? gemLuaByGrantedEffectId.get(gem.skillId.toLowerCase())
        : undefined) ??
      gemLuaByName.get(gem.name.toLowerCase());
    const effectIds =
      luaGem !== undefined
        ? getGemGrantedEffectIds(luaGem)
        : gem.skillId.length > 0
          ? [gem.skillId]
          : [];
    const relatedSkills: ParsedSkillQualityEntry[] = [];
    const seenSkillIds = new Set<string>();
    for (const effId of effectIds) {
      const sk = skillById.get(effId);
      if (sk !== undefined && !seenSkillIds.has(sk.skillId)) {
        seenSkillIds.add(sk.skillId);
        relatedSkills.push(sk);
      }
    }
    const fallbackSkill =
      relatedSkills[0] ?? skillById.get(gem.skillId) ?? skillByName.get(gem.name.toLowerCase());
    if (fallbackSkill !== undefined && !seenSkillIds.has(fallbackSkill.skillId)) {
      seenSkillIds.add(fallbackSkill.skillId);
      relatedSkills.push(fallbackSkill);
    }

    const luaSkill = fallbackSkill;
    const primarySkill =
      luaGem !== undefined
        ? skillById.get(luaGem.grantedEffectId)
        : gem.skillId.length > 0
          ? skillById.get(gem.skillId)
          : undefined;
    const isLineage =
      luaGem?.isLineage === true || relatedSkills.some((sk) => sk.isLineage === true);

    const obtainability = classifyGemObtainability({
      name: gem.name,
      isSupport: gem.isSupport,
      hasLoadedEngineGems,
      luaGem,
      luaSkill: primarySkill,
      isLineage,
      description: luaSkill?.description,
      statLines: luaSkill?.statLines,
    });

    if (!obtainability.obtainable && !includeUnobtainable) {
      filteredUnobtainableCount += 1;
      if (filteredUnobtainable.length < MAX_FILTERED_UNOBTAINABLE_SUMMARIES) {
        filteredUnobtainable.push({
          name: gem.name,
          zhCn: gem.zhCn,
          zhTw: gem.zhTw,
          label: obtainability.label ?? UNOBTAINABLE_1_0_LABEL,
          reasons: obtainability.reasons,
          ...(obtainability.note !== undefined ? { note: obtainability.note } : {}),
        });
      }
      continue;
    }

    const luaTags = [
      ...new Set([...(luaGem?.tags ?? []), ...relatedSkills.flatMap((sk) => sk.skillTypes ?? [])]),
    ];
    const tags = luaTags.length > 0 ? luaTags : [...(variantMeta?.fallbackTags ?? [])];
    const description = luaSkill?.description || variantMeta?.fallbackDescription || "";
    const spiritCost = luaSkill?.spiritReservation ?? spiritSupByName.get(gem.name.toLowerCase());
    const { qualityStats, gemlingAltQualityStats } = collectGemQualityStatLists(relatedSkills);

    candidates.push({
      tier,
      sortNameLower: gem.name.toLowerCase(),
      sortName: gem.name,
      isItemGranted: gem.isItemGranted,
      sortSkillIdLower: gem.skillId.toLowerCase(),
      sortGemIdLower: gem.gemId.toLowerCase(),
      sourceIndex,
      item: {
        ...gem,
        ...(variantMeta !== undefined ? { variantLabel: variantMeta.variantLabel } : {}),
        ...(luaGem?.gemType ? { gemType: luaGem.gemType } : {}),
        ...(luaGem?.tier !== undefined ? { tier: luaGem.tier } : {}),
        ...(luaGem?.naturalMaxLevel !== undefined
          ? { naturalMaxLevel: luaGem.naturalMaxLevel }
          : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(spiritCost !== undefined ? { spiritCost } : {}),
        ...(luaSkill?.manaCost !== undefined ? { manaCost: luaSkill.manaCost } : {}),
        ...(luaSkill?.castTime !== undefined ? { castTime: luaSkill.castTime } : {}),
        ...(luaSkill?.levelRequirement !== undefined
          ? { levelRequirement: luaSkill.levelRequirement }
          : {}),
        ...(qualityStats.length > 0 ? { qualityStats } : {}),
        ...(gemlingAltQualityStats.length > 0 ? { gemlingAltQualityStats } : {}),
        ...(description.length > 0 ? { description } : {}),
        ...(luaSkill?.statLines !== undefined && luaSkill.statLines.length > 0
          ? { stats: luaSkill.statLines }
          : {}),
        ...(!obtainability.obtainable
          ? {
              obtainable: false,
              obtainabilityLabel: obtainability.label ?? UNOBTAINABLE_1_0_LABEL,
              unobtainableReasons: obtainability.reasons,
              ...(obtainability.note !== undefined ? { unobtainableNote: obtainability.note } : {}),
            }
          : {}),
      },
    });
    sourceIndex += 1;
  }

  collectEngineOnlyTriggeredGems({
    store,
    catalogGems,
    luaSrc,
    skillById,
    needleLow: normNeedleLow,
    needleFolded: normNeedleFolded,
    includeUnobtainable,
    startIndex: sourceIndex,
    candidates,
  });

  candidates.sort(compareRankedGemCandidates);
  const out = candidates.slice(0, limit).map((c) => c.item);

  const warnings: string[] = [];
  if (filteredUnobtainableCount > 0) {
    warnings.push(
      `Filtered ${filteredUnobtainableCount} ${UNOBTAINABLE_1_0_LABEL} gem(s) (pass --include-unobtainable to include removed/legacy entries).`,
    );
  }
  return {
    items: out,
    totalMatched: candidates.length,
    warnings,
    filteredUnobtainableCount,
    filteredUnobtainable,
  };
}
