// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import {
  formatQualityStatLabel,
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
} from "./gem_quality_parser.js";
import type { GameDataStore } from "./store.js";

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
): Record<string, unknown>[] {
  const luaSrc = store.getGemLuaSource();
  const gemLuaByName = new Map(luaSrc.gems.map((g) => [g.name.toLowerCase(), g]));
  const gemLuaById = new Map(luaSrc.gems.map((g) => [g.gemId, g]));
  const gemLuaByGrantedEffectId = new Map<string, ParsedGemLuaEntry>();
  for (const g of luaSrc.gems) {
    for (const effId of getGemGrantedEffectIds(g)) {
      const key = effId.toLowerCase();
      if (!gemLuaByGrantedEffectId.has(key)) {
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
      gemLuaByName.get(gem.name.toLowerCase()) ??
      (gem.skillId.length > 0 ? gemLuaByGrantedEffectId.get(gem.skillId.toLowerCase()) : undefined);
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
    });
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}
