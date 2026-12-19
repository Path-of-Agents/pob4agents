// SPDX-License-Identifier: GPL-3.0-only
import { matchingBraceEnd, stripLuaComments } from "@pob4agents/game-data";
export interface ParsedGemLuaEntry {
  readonly gemId: string;
  readonly gameId?: string | undefined;
  readonly name: string;
  readonly grantedEffectId: string;
  readonly secondaryGrantedEffectId?: string | undefined;
  readonly additionalGrantedEffectIds?: readonly string[] | undefined;
  readonly isSupport: boolean;
  readonly isLineage: boolean;
  readonly gemType: string;
  readonly tier?: number | undefined;
  readonly naturalMaxLevel: number;
  readonly tags?: readonly string[] | undefined;
}

export interface GemGrantedEffectCarrier {
  readonly grantedEffectId: string;
  readonly secondaryGrantedEffectId?: string | undefined;
  readonly additionalGrantedEffectIds?: readonly string[] | undefined;
}

/**
 * Returns deduplicated granted effect IDs for a gem in declaration order:
 * primary `grantedEffectId`, optional `secondaryGrantedEffectId`, then `additionalGrantedEffectId1..N`.
 */
export function getGemGrantedEffectIds(gem: GemGrantedEffectCarrier): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushId = (raw: string | undefined): void => {
    if (raw === undefined) {
      return;
    }
    const id = raw.trim();
    if (id.length === 0 || seen.has(id)) {
      return;
    }
    seen.add(id);
    out.push(id);
  };
  pushId(gem.grantedEffectId);
  pushId(gem.secondaryGrantedEffectId);
  if (gem.additionalGrantedEffectIds !== undefined) {
    for (const id of gem.additionalGrantedEffectIds) {
      pushId(id);
    }
  }
  return out;
}

export interface GemQualityStatEntry {
  readonly stat: string;
  readonly valuePerQuality: number;
  readonly statSetIndices: readonly number[];
  readonly isAltQuality: boolean;
}

export interface SkillLevelStats {
  readonly levelRequirement?: number | undefined;
  readonly manaCost?: number | undefined;
  readonly spiritReservation?: number | undefined;
  readonly critChance?: number | undefined;
  readonly attackSpeedMultiplier?: number | undefined;
  readonly baseMultiplier?: number | undefined;
  readonly cooldown?: number | undefined;
}

export interface ParsedSkillQualityEntry {
  readonly skillId: string;
  readonly name: string;
  readonly baseTypeName?: string | undefined;
  readonly fromItem?: boolean | undefined;
  readonly support: boolean;
  readonly hidden: boolean;
  readonly isLineage?: boolean | undefined;
  readonly qualityStats: readonly GemQualityStatEntry[];
  readonly altQualityStats: readonly GemQualityStatEntry[];
  readonly description?: string | undefined;
  readonly castTime?: number | undefined;
  readonly critChance?: number | undefined;
  readonly attackSpeedMultiplier?: number | undefined;
  readonly baseMultiplier?: number | undefined;
  readonly cooldown?: number | undefined;
  readonly spiritReservation?: number | undefined;
  readonly manaCost?: number | undefined;
  readonly levelRequirement?: number | undefined;
  readonly levels?: Readonly<Record<number, SkillLevelStats>> | undefined;
  readonly skillTypes?: readonly string[] | undefined;
  readonly statLines?: readonly string[] | undefined;
}

export interface GemQualityRuleRecord {
  readonly gemId: string;
  readonly gemName: string;
  readonly grantedEffectId: string;
  readonly gemGrantedEffectIds?: readonly string[] | undefined;
  readonly isSupport: boolean;
  readonly isLineage: boolean;
  readonly stat: string;
  readonly statLabel: string;
  readonly valuePerQuality: number;
  readonly perQualityStep: number | null;
  readonly isIntegerBreakpoint: boolean;
  readonly isAltQuality: boolean;
}

export interface GemQualityRulesFilterOptions {
  readonly integerBreakpointsOnly?: boolean | undefined;
  readonly includeAltQuality?: boolean | undefined;
}

function matchStringField(block: string, field: string): string | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*"([^"]*)"`);
  return re.exec(block)?.[1];
}

function matchNumberField(block: string, field: string): number | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);
  const raw = re.exec(block)?.[1];
  if (raw === undefined) {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function matchBoolField(block: string, field: string): boolean | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(true|false)\\b`);
  const raw = re.exec(block)?.[1];
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
}

function extractBraceBlock(source: string, field: string): string | null {
  const re = new RegExp(`\\b${field}\\s*=\\s*\\{`);
  const m = re.exec(source);
  if (m === null) {
    return null;
  }
  const openIdx = m.index + m[0].length - 1;
  const closeIdx = matchingBraceEnd(source, openIdx);
  if (closeIdx <= openIdx) {
    return null;
  }
  return source.slice(openIdx + 1, closeIdx);
}

export function matchAdditionalGrantedEffectIds(block: string): string[] {
  const pairs: Array<{ readonly order: number; readonly id: string }> = [];
  const re =
    /(?:\[\s*"additionalGrantedEffectId(\d+)"\s*\]|\badditionalGrantedEffectId(\d+)\b)\s*=\s*"([^"]+)"/g;
  let m = re.exec(block);
  while (m !== null) {
    const rawOrder = m[1] ?? m[2];
    const id = m[3]?.trim() ?? "";
    if (rawOrder !== undefined && id.length > 0) {
      const order = Number.parseInt(rawOrder, 10);
      if (Number.isInteger(order)) {
        pairs.push({ order, id });
      }
    }
    m = re.exec(block);
  }
  pairs.sort((a, b) => a.order - b.order);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of pairs) {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      out.push(p.id);
    }
  }
  return out;
}

function parseQualityEntriesFromBlock(
  body: string | null,
  isAltQuality: boolean,
): GemQualityStatEntry[] {
  if (body === null || body.trim().length === 0) {
    return [];
  }
  const out: GemQualityStatEntry[] = [];
  let pos = 0;
  while (pos < body.length) {
    const openIdx = body.indexOf("{", pos);
    if (openIdx < 0) {
      break;
    }
    const closeIdx = matchingBraceEnd(body, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const inner = body.slice(openIdx + 1, closeIdx);
    const m = /^\s*"([^"]+)"\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*\{([^}]*)\})?/.exec(inner);
    if (m?.[1] !== undefined && m[2] !== undefined && !m[1].startsWith("dummy_")) {
      const valuePerQuality = Number(m[2]);
      if (Number.isFinite(valuePerQuality) && Math.abs(valuePerQuality) > 1e-9) {
        const statSetIndices: number[] = [];
        if (m[3] !== undefined) {
          for (const tok of m[3].split(",")) {
            const n = Number.parseInt(tok.trim(), 10);
            if (Number.isInteger(n)) {
              statSetIndices.push(n);
            }
          }
        }
        out.push({
          stat: m[1],
          valuePerQuality,
          statSetIndices,
          isAltQuality,
        });
      }
    }
    pos = closeIdx + 1;
  }
  return out;
}

/**
 * Pure parser for PoB2 `Data/Gems.lua` (anti-1.0: zero hardcoded gem lists).
 */
export function parseGemsLuaText(source: string): ParsedGemLuaEntry[] {
  const cleanSource = stripLuaComments(source);
  const out: ParsedGemLuaEntry[] = [];
  const retIdx = cleanSource.indexOf("return");
  const rootOpen = cleanSource.indexOf("{", Math.max(0, retIdx));
  if (rootOpen < 0) {
    return out;
  }
  const rootClose = matchingBraceEnd(cleanSource, rootOpen);
  if (rootClose <= rootOpen) {
    return out;
  }
  const rootBody = cleanSource.slice(rootOpen + 1, rootClose);
  const entryRe = /\[\s*"([^"]+)"\s*\]\s*=\s*\{/g;
  let pos = 0;

  while (pos < rootBody.length) {
    entryRe.lastIndex = pos;
    const match = entryRe.exec(rootBody);
    if (match === null || match[1] === undefined) {
      break;
    }
    const gemId = match[1];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(rootBody, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const block = rootBody.slice(openIdx + 1, closeIdx);
    const name = matchStringField(block, "name") ?? "";
    const gameId = matchStringField(block, "gameId");
    const grantedEffectId = matchStringField(block, "grantedEffectId") ?? "";
    if (name.length > 0 && grantedEffectId.length > 0) {
      const secondaryGrantedEffectId = matchStringField(block, "secondaryGrantedEffectId");
      const additionalGrantedEffectIds = matchAdditionalGrantedEffectIds(block);
      const gemType = matchStringField(block, "gemType") ?? "";
      const tagsBody = extractBraceBlock(block, "tags") ?? "";
      const isSupport =
        gemType.toLowerCase() === "support" ||
        /\bsupport\s*=\s*true\b/.test(tagsBody) ||
        /\bgrants_active_skill\s*=\s*false\b/.test(tagsBody);
      const isLineage =
        matchBoolField(block, "isLineage") === true || /\blineage\s*=\s*true\b/.test(tagsBody);
      const tier = matchNumberField(block, "Tier");
      const naturalMaxLevel = matchNumberField(block, "naturalMaxLevel") ?? 20;
      const tags: string[] = [];
      const tagRe = /\b([a-zA-Z0-9_]+)\s*=\s*true\b/g;
      let tm = tagRe.exec(tagsBody);
      while (tm !== null) {
        const rawTag = tm[1];
        if (
          rawTag !== undefined &&
          rawTag !== "grants_active_skill" &&
          rawTag !== "support" &&
          rawTag !== "lineage"
        ) {
          tags.push(rawTag.replaceAll("_", " "));
        }
        tm = tagRe.exec(tagsBody);
      }

      out.push({
        gemId,
        ...(gameId !== undefined && gameId.length > 0 ? { gameId } : {}),
        name,
        grantedEffectId,
        ...(secondaryGrantedEffectId !== undefined ? { secondaryGrantedEffectId } : {}),
        ...(additionalGrantedEffectIds.length > 0 ? { additionalGrantedEffectIds } : {}),
        isSupport,
        isLineage,
        gemType,
        ...(tier !== undefined ? { tier } : {}),
        naturalMaxLevel,
        ...(tags.length > 0 ? { tags } : {}),
      });
    }
    pos = closeIdx + 1;
  }

  return out;
}

function parseLevelsBlock(
  levelsBody: string,
): Readonly<Record<number, SkillLevelStats>> | undefined {
  if (levelsBody.trim().length === 0) {
    return undefined;
  }
  const levels: Record<number, SkillLevelStats> = {};
  const levelRe = /\[\s*(\d+)\s*\]\s*=\s*\{/g;
  let pos = 0;
  let count = 0;
  while (pos < levelsBody.length) {
    levelRe.lastIndex = pos;
    const m = levelRe.exec(levelsBody);
    if (m === null || m[1] === undefined) {
      break;
    }
    const lvl = Number.parseInt(m[1], 10);
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = matchingBraceEnd(levelsBody, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 60) {
      const inner = levelsBody.slice(openIdx + 1, closeIdx);
      const levelRequirement = matchNumberField(inner, "levelRequirement");
      const manaCost = matchNumberField(inner, "Mana");
      const spiritReservation = matchNumberField(inner, "spiritReservationFlat");
      const critChance = matchNumberField(inner, "critChance");
      const attackSpeedMultiplier = matchNumberField(inner, "attackSpeedMultiplier");
      const baseMultiplier = matchNumberField(inner, "baseMultiplier");
      const cooldown = matchNumberField(inner, "cooldown");
      const stats: SkillLevelStats = {
        ...(levelRequirement !== undefined ? { levelRequirement } : {}),
        ...(manaCost !== undefined ? { manaCost } : {}),
        ...(spiritReservation !== undefined ? { spiritReservation } : {}),
        ...(critChance !== undefined ? { critChance } : {}),
        ...(attackSpeedMultiplier !== undefined ? { attackSpeedMultiplier } : {}),
        ...(baseMultiplier !== undefined ? { baseMultiplier } : {}),
        ...(cooldown !== undefined ? { cooldown } : {}),
      };
      if (Object.keys(stats).length > 0) {
        levels[lvl] = stats;
        count += 1;
      }
    }
    pos = closeIdx + 1;
  }
  return count > 0 ? levels : undefined;
}

/**
 * Pure parser for PoB2 `Data/Skills/*.lua` extracting `qualityStats` & `altQualityStats`
 * per skill entry without evaluating Lua.
 */
export function parseSkillQualityStatsLuaText(source: string): ParsedSkillQualityEntry[] {
  const cleanSource = stripLuaComments(source);
  const out: ParsedSkillQualityEntry[] = [];
  const entryRe = /skills\s*\[\s*"([^"]+)"\s*\]\s*=\s*\{/g;
  let pos = 0;

  while (pos < cleanSource.length) {
    entryRe.lastIndex = pos;
    const match = entryRe.exec(cleanSource);
    if (match === null || match[1] === undefined) {
      break;
    }
    const skillId = match[1];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(cleanSource, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const block = cleanSource.slice(openIdx + 1, closeIdx);
    const qEntries = parseQualityEntriesFromBlock(extractBraceBlock(block, "qualityStats"), false);
    const altEntries = parseQualityEntriesFromBlock(
      extractBraceBlock(block, "altQualityStats"),
      true,
    );
    const description = matchStringField(block, "description");
    const castTime = matchNumberField(block, "castTime");
    const levelsBody = extractBraceBlock(block, "levels") ?? "";
    const levels = parseLevelsBlock(levelsBody);
    const level1 = levels?.[1];
    const spiritReservation =
      level1?.spiritReservation ?? matchNumberField(levelsBody, "spiritReservationFlat");
    const manaCost = level1?.manaCost ?? matchNumberField(levelsBody, "Mana");
    const levelRequirement =
      level1?.levelRequirement ?? matchNumberField(levelsBody, "levelRequirement");
    const critChance = level1?.critChance ?? matchNumberField(levelsBody, "critChance");
    const attackSpeedMultiplier =
      level1?.attackSpeedMultiplier ?? matchNumberField(levelsBody, "attackSpeedMultiplier");
    const baseMultiplier = level1?.baseMultiplier ?? matchNumberField(levelsBody, "baseMultiplier");
    const cooldown = level1?.cooldown ?? matchNumberField(levelsBody, "cooldown");
    const skillTypesBody = extractBraceBlock(block, "skillTypes") ?? "";
    const skillTypes: string[] = [];
    const stRe = /\[SkillType\.([A-Za-z0-9_]+)\]\s*=\s*true/g;
    let stm = stRe.exec(skillTypesBody);
    while (stm !== null) {
      if (stm[1] !== undefined) {
        skillTypes.push(stm[1]);
      }
      stm = stRe.exec(skillTypesBody);
    }
    const statLines: string[] = [];
    const csBody = extractBraceBlock(block, "constantStats");
    if (csBody !== null) {
      const csRe = /\{\s*"([^"]+)"\s*,\s*(-?\d+(?:\.\d+)?)\s*\}/g;
      let csm = csRe.exec(csBody);
      while (csm !== null && statLines.length < 10) {
        if (csm[1] !== undefined && csm[2] !== undefined) {
          statLines.push(`${csm[1].replaceAll("_", " ")}: ${csm[2]}`);
        }
        csm = csRe.exec(csBody);
      }
    }
    const baseTypeName = matchStringField(block, "baseTypeName");
    const fromItem = matchBoolField(block, "fromItem") === true;
    const hidden = matchBoolField(block, "hidden") === true;
    const isLineage = matchBoolField(block, "isLineage") === true;
    if (
      qEntries.length > 0 ||
      altEntries.length > 0 ||
      description !== undefined ||
      spiritReservation !== undefined ||
      skillTypes.length > 0 ||
      fromItem ||
      hidden ||
      isLineage
    ) {
      out.push({
        skillId,
        name: matchStringField(block, "name") ?? skillId,
        ...(baseTypeName !== undefined && baseTypeName.length > 0 ? { baseTypeName } : {}),
        ...(fromItem ? { fromItem: true } : {}),
        support: matchBoolField(block, "support") === true,
        hidden,
        ...(isLineage ? { isLineage: true } : {}),
        qualityStats: qEntries,
        altQualityStats: altEntries,
        ...(description !== undefined && description.length > 0 ? { description } : {}),
        ...(castTime !== undefined ? { castTime } : {}),
        ...(critChance !== undefined ? { critChance } : {}),
        ...(attackSpeedMultiplier !== undefined ? { attackSpeedMultiplier } : {}),
        ...(baseMultiplier !== undefined ? { baseMultiplier } : {}),
        ...(cooldown !== undefined ? { cooldown } : {}),
        ...(spiritReservation !== undefined ? { spiritReservation } : {}),
        ...(manaCost !== undefined ? { manaCost } : {}),
        ...(levelRequirement !== undefined ? { levelRequirement } : {}),
        ...(levels !== undefined ? { levels } : {}),
        ...(skillTypes.length > 0 ? { skillTypes } : {}),
        ...(statLines.length > 0 ? { statLines } : {}),
      });
    }
    pos = closeIdx + 1;
  }

  return out;
}

export function formatQualityStatLabel(stat: string, valuePerQuality: number): string {
  const clean = stat
    .replace(/^active_skill_/, "")
    .replace(/^base_/, "")
    .replaceAll("_", " ")
    .trim();
  const absVal = Math.abs(valuePerQuality);
  const sign = valuePerQuality < 0 ? "-" : "+";
  if (absVal > 1e-9 && absVal < 1 - 1e-9) {
    const step = Math.round((1 / absVal) * 100) / 100;
    return `${sign}1 ${clean} (per ${step}% Q)`;
  }
  return `${sign}${absVal} ${clean} per 1% Q`;
}

/**
 * Join parsed `Data/Gems.lua` + `Data/Skills/*.lua` into structured `GemQualityRuleRecord[]`
 * (~159+ integer quality breakpoint rules in PoE2 0.5.5; zero hardcoding for 1.0).
 */
export function buildGemQualityRulesFromLua(
  gems: readonly ParsedGemLuaEntry[],
  skills: readonly ParsedSkillQualityEntry[],
  options: GemQualityRulesFilterOptions = {},
): GemQualityRuleRecord[] {
  const integerOnly = options.integerBreakpointsOnly === true;
  const includeAlt = options.includeAltQuality === true;
  const skillById = new Map<string, ParsedSkillQualityEntry>();
  for (const sk of skills) {
    skillById.set(sk.skillId, sk);
  }

  const out: GemQualityRuleRecord[] = [];
  const seen = new Set<string>();

  const pushRulesFor = (
    gemId: string,
    gemName: string,
    grantedEffectId: string,
    gemGrantedEffectIds: readonly string[] | undefined,
    isSupport: boolean,
    isLineage: boolean,
    entries: readonly GemQualityStatEntry[],
  ): void => {
    for (const q of entries) {
      if (q.isAltQuality && !includeAlt) {
        continue;
      }
      const absVal = Math.abs(q.valuePerQuality);
      const isIntegerBreakpoint = absVal > 1e-9 && absVal < 1 - 1e-9;
      if (integerOnly && !isIntegerBreakpoint) {
        continue;
      }
      const dedupeKey = `${gemName.toLowerCase()}|${q.stat}|${q.valuePerQuality}|${q.isAltQuality ? "alt" : "std"}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      out.push({
        gemId,
        gemName,
        grantedEffectId,
        ...(gemGrantedEffectIds !== undefined && gemGrantedEffectIds.length > 0
          ? { gemGrantedEffectIds }
          : {}),
        isSupport,
        isLineage,
        stat: q.stat,
        statLabel: formatQualityStatLabel(q.stat, q.valuePerQuality),
        valuePerQuality: q.valuePerQuality,
        perQualityStep: absVal > 1e-9 ? Math.round((1 / absVal) * 100) / 100 : null,
        isIntegerBreakpoint,
        isAltQuality: q.isAltQuality,
      });
    }
  };

  if (gems.length > 0) {
    for (const gem of gems) {
      const effectIds = getGemGrantedEffectIds(gem);
      for (const effectId of effectIds) {
        const sk = skillById.get(effectId);
        if (sk === undefined) {
          continue;
        }
        const entries = includeAlt ? [...sk.qualityStats, ...sk.altQualityStats] : sk.qualityStats;
        pushRulesFor(
          gem.gemId,
          gem.name,
          effectId,
          effectIds,
          gem.isSupport || sk.support,
          gem.isLineage,
          entries,
        );
      }
    }
  } else {
    for (const sk of skills) {
      if (sk.hidden) {
        continue;
      }
      const entries = includeAlt ? [...sk.qualityStats, ...sk.altQualityStats] : sk.qualityStats;
      pushRulesFor(sk.skillId, sk.name, sk.skillId, undefined, sk.support, false, entries);
    }
  }

  out.sort(
    (a, b) =>
      a.gemName.localeCompare(b.gemName) ||
      a.stat.localeCompare(b.stat) ||
      Number(a.isAltQuality) - Number(b.isAltQuality),
  );
  return out;
}
