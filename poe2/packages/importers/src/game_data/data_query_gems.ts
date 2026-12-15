// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import {
  classifyGemObtainability,
  type FilteredUnobtainableGemSummary,
  UNOBTAINABLE_1_0_LABEL,
} from "./gem_obtainability.js";
import {
  formatQualityStatLabel,
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
} from "./gem_quality_parser.js";
import type { GameDataStore } from "./store.js";

const MAX_FILTERED_UNOBTAINABLE_SUMMARIES = 20;

export interface QueryGemsOptions {
  readonly includeUnobtainable?: boolean | undefined;
}

export interface QueryGemsResult {
  readonly items: Record<string, unknown>[];
  readonly warnings: string[];
  readonly filteredUnobtainableCount: number;
  readonly filteredUnobtainable: FilteredUnobtainableGemSummary[];
}

export function matchesNeedle(haystack: string, needleLow: string, needleFolded: string): boolean {
  if (needleLow.length === 0) {
    return true;
  }
  const low = haystack.toLowerCase();
  return low.includes(needleLow) || foldHan(low).includes(needleFolded);
}

export function queryGemsData(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
  options: QueryGemsOptions = {},
): QueryGemsResult {
  const includeUnobtainable = options.includeUnobtainable === true;
  const luaSrc = store.getGemLuaSource();
  const hasLoadedEngineGems = luaSrc.gems.length > 0;
  const gemLuaById = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByGameId = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByName = new Map<string, ParsedGemLuaEntry>();
  const gemLuaByGrantedEffectId = new Map<string, ParsedGemLuaEntry>();
  for (const g of luaSrc.gems) {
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
  const skillById = new Map(luaSrc.skills.map((s) => [s.skillId, s]));
  const skillByName = new Map(luaSrc.skills.map((s) => [s.name.toLowerCase(), s]));
  const spiritSupByName = new Map(
    store.getRuneInstillData().spiritSupports.map((s) => [s.name.toLowerCase(), s.spiritCost]),
  );

  const out: Record<string, unknown>[] = [];
  const filteredUnobtainable: FilteredUnobtainableGemSummary[] = [];
  let filteredUnobtainableCount = 0;

  for (const gem of store.getGems()) {
    if (
      !matchesNeedle(gem.name, needleLow, needleFolded) &&
      !matchesNeedle(gem.zhCn, needleLow, needleFolded) &&
      !matchesNeedle(gem.zhTw, needleLow, needleFolded) &&
      !matchesNeedle(gem.skillId, needleLow, needleFolded)
    ) {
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

    if (out.length >= limit) {
      if (includeUnobtainable) {
        break;
      }
      continue;
    }

    const tags = [
      ...new Set([...(luaGem?.tags ?? []), ...relatedSkills.flatMap((sk) => sk.skillTypes ?? [])]),
    ];
    const spiritCost = luaSkill?.spiritReservation ?? spiritSupByName.get(gem.name.toLowerCase());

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

    out.push({
      ...gem,
      ...(luaGem?.gemType ? { gemType: luaGem.gemType } : {}),
      ...(luaGem?.tier !== undefined ? { tier: luaGem.tier } : {}),
      ...(luaGem?.naturalMaxLevel !== undefined ? { naturalMaxLevel: luaGem.naturalMaxLevel } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(spiritCost !== undefined ? { spiritCost } : {}),
      ...(luaSkill?.manaCost !== undefined ? { manaCost: luaSkill.manaCost } : {}),
      ...(luaSkill?.castTime !== undefined ? { castTime: luaSkill.castTime } : {}),
      ...(luaSkill?.levelRequirement !== undefined
        ? { levelRequirement: luaSkill.levelRequirement }
        : {}),
      ...(qualityStats.length > 0 ? { qualityStats } : {}),
      ...(gemlingAltQualityStats.length > 0 ? { gemlingAltQualityStats } : {}),
      ...(luaSkill?.description ? { description: luaSkill.description } : {}),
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
    });
    if (out.length >= limit && includeUnobtainable) {
      break;
    }
  }

  const warnings: string[] = [];
  if (filteredUnobtainableCount > 0) {
    warnings.push(
      `Filtered ${filteredUnobtainableCount} ${UNOBTAINABLE_1_0_LABEL} gem(s) (pass --include-unobtainable to include removed/legacy entries).`,
    );
  }
  return { items: out, warnings, filteredUnobtainableCount, filteredUnobtainable };
}
