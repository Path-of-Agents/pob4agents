// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  extractLuaTableBody,
  luaTopLevelFields,
  matchingBraceEnd,
  stripLuaComments,
} from "@pob4agents/game-data";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import { matchAdditionalGrantedEffectIds } from "./gem_quality_parser.js";
import { type GameDataStore, SKIPPED_SKILLS_LUA_FILES } from "./store.js";

const NO_LONGER_OBTAINABLE_RE = /can\s+no\s+longer\s+be\s+obtained/i;
const LUA_DOUBLE_QUOTED_RE = /"((?:\\[\s\S]|[^"\\])*)"/g;
const SKILL_TYPE_KEY_TRUE_RE = /\[\s*SkillType\.([A-Za-z0-9_]+)\s*\]\s*=\s*true\b/g;
const SKILL_TYPE_VALUE_RE = /\bSkillType\.([A-Za-z0-9_]+)\b/g;

export interface ParsedGemSupportEntry {
  readonly gemId: string;
  readonly gameId?: string | undefined;
  readonly name: string;
  readonly baseTypeName?: string | undefined;
  readonly variantId?: string | undefined;
  readonly grantedEffectId: string;
  readonly secondaryGrantedEffectId?: string | undefined;
  readonly additionalGrantedEffectIds: readonly string[];
  readonly gemType: string;
  readonly gemFamily?: string | undefined;
  readonly tier?: number | undefined;
  readonly naturalMaxLevel: number;
  readonly isSupport: boolean;
  readonly isLineage: boolean;
  readonly tags: readonly string[];
  readonly tagString?: string | undefined;
  readonly hasNoLongerObtainableText: boolean;
}

export interface ParsedSkillSupportEntry {
  readonly skillId: string;
  readonly name: string;
  readonly baseTypeName?: string | undefined;
  readonly description?: string | undefined;
  readonly support: boolean;
  readonly hidden: boolean;
  readonly fromItem: boolean;
  readonly isLineage: boolean;
  readonly cannotBeSupported: boolean;
  readonly supportGemsOnly: boolean;
  readonly ignoreMinionTypes: boolean;
  readonly skillTypes: readonly string[];
  readonly minionSkillTypes: readonly string[];
  readonly requireSkillTypes: readonly string[];
  readonly excludeSkillTypes: readonly string[];
  readonly addSkillTypes: readonly string[];
  readonly gemFamilies: readonly string[];
  readonly spiritReservation?: number | undefined;
  readonly manaMultiplier?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
  readonly hasNoLongerObtainableText: boolean;
}

export interface ParsedSupportLuaCatalog {
  readonly gems: readonly ParsedGemSupportEntry[];
  readonly skillsById: ReadonlyMap<string, ParsedSkillSupportEntry>;
  readonly gemsLuaFound: boolean;
  readonly skillsLuaFileCount: number;
}

function unescapeLuaString(raw: string): string {
  return raw
    .replaceAll('\\"', '"')
    .replaceAll("\\'", "'")
    .replaceAll("\\n", "\n")
    .replaceAll("\\r", "\r")
    .replaceAll("\\t", "\t")
    .replaceAll("\\\\", "\\");
}

function matchTopStringField(topBlock: string, field: string): string | undefined {
  const re = new RegExp(
    `(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*"((?:\\\\[\\s\\S]|[^"\\\\])*)"`,
  );
  const raw = re.exec(topBlock)?.[1];
  return raw !== undefined ? unescapeLuaString(raw) : undefined;
}

function matchTopNumberField(topBlock: string, field: string): number | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);
  const raw = re.exec(topBlock)?.[1];
  if (raw === undefined) {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function matchTopBoolField(topBlock: string, field: string): boolean | undefined {
  const re = new RegExp(`(?:\\[\\s*"${field}"\\s*\\]|\\b${field}\\b)\\s*=\\s*(true|false)\\b`);
  const raw = re.exec(topBlock)?.[1];
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return undefined;
}

function parseSkillTypeSetBody(body: string | null): readonly string[] {
  if (body === null || body.trim().length === 0) {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(SKILL_TYPE_KEY_TRUE_RE.source, "g");
  for (let m = re.exec(body); m !== null; m = re.exec(body)) {
    const tok = m[1];
    if (tok !== undefined && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

/**
 * Extract SkillType tokens in strict declaration order (never deduplicated or sorted)
 * so postfix RPN expressions (`OR`, `AND`, `NOT`) evaluate identically to PoB2 Lua.
 */
function parseOrderedSkillTypeListBody(body: string | null): readonly string[] {
  if (body === null || body.trim().length === 0) {
    return [];
  }
  const out: string[] = [];
  const re = new RegExp(SKILL_TYPE_VALUE_RE.source, "g");
  for (let m = re.exec(body); m !== null; m = re.exec(body)) {
    const tok = m[1];
    if (tok !== undefined) {
      out.push(tok);
    }
  }
  return out;
}

function parseGemFamilies(block: string, topBlock: string): readonly string[] {
  const tableBody = extractLuaTableBody(block, "gemFamily");
  if (tableBody !== null) {
    const out: string[] = [];
    const seen = new Set<string>();
    const re = new RegExp(LUA_DOUBLE_QUOTED_RE.source, "g");
    for (let m = re.exec(tableBody); m !== null; m = re.exec(tableBody)) {
      const val = m[1] !== undefined ? unescapeLuaString(m[1]).trim() : "";
      if (val.length > 0 && !seen.has(val)) {
        seen.add(val);
        out.push(val);
      }
    }
    return out;
  }
  const single = matchTopStringField(topBlock, "gemFamily")?.trim();
  return single !== undefined && single.length > 0 ? [single] : [];
}

function extractLevelOneNumbers(levelsBody: string | null): {
  readonly spiritReservation?: number | undefined;
  readonly manaMultiplier?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
} {
  if (levelsBody === null || levelsBody.trim().length === 0) {
    return {};
  }
  const levelOneRe = /\[\s*1\s*\]\s*=\s*\{/;
  const m = levelOneRe.exec(levelsBody);
  let targetBody = levelsBody;
  if (m !== null) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = matchingBraceEnd(levelsBody, openIdx);
    if (closeIdx > openIdx) {
      targetBody = levelsBody.slice(openIdx + 1, closeIdx);
    }
  }
  const spiritReservation = matchTopNumberField(targetBody, "spiritReservationFlat");
  const manaMultiplier = matchTopNumberField(targetBody, "manaMultiplier");
  const reservationMultiplier = matchTopNumberField(targetBody, "reservationMultiplier");
  return {
    ...(spiritReservation !== undefined ? { spiritReservation } : {}),
    ...(manaMultiplier !== undefined ? { manaMultiplier } : {}),
    ...(reservationMultiplier !== undefined ? { reservationMultiplier } : {}),
  };
}

/**
 * Parse PoB2 `Data/Gems.lua` extracting support/active gem metadata:
 * `Tier`, `gemFamily`, `isLineage`, `grantedEffectId`, `secondaryGrantedEffectId`,
 * `additionalGrantedEffectId1..N`, `tags`, and unobtainable markers.
 */
export function parseGemsSupportLuaText(source: string): ParsedGemSupportEntry[] {
  const cleanSource = stripLuaComments(source);
  const byGemId = new Map<string, ParsedGemSupportEntry>();
  const retIdx = cleanSource.indexOf("return");
  const rootOpen = cleanSource.indexOf("{", Math.max(0, retIdx));
  if (rootOpen < 0) {
    return [];
  }
  const rootClose = matchingBraceEnd(cleanSource, rootOpen);
  if (rootClose <= rootOpen) {
    return [];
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
    const topBlock = luaTopLevelFields(block);
    const name = matchTopStringField(topBlock, "name") ?? "";
    const grantedEffectId = matchTopStringField(topBlock, "grantedEffectId") ?? "";
    if (name.length > 0 && grantedEffectId.length > 0) {
      const gameId = matchTopStringField(topBlock, "gameId");
      const baseTypeName = matchTopStringField(topBlock, "baseTypeName");
      const variantId = matchTopStringField(topBlock, "variantId");
      const secondaryGrantedEffectId = matchTopStringField(topBlock, "secondaryGrantedEffectId");
      const additionalGrantedEffectIds = matchAdditionalGrantedEffectIds(topBlock);
      const gemType = matchTopStringField(topBlock, "gemType") ?? "";
      const gemFamily = matchTopStringField(topBlock, "gemFamily");
      const tagString = matchTopStringField(topBlock, "tagString");
      const tier = matchTopNumberField(topBlock, "Tier") ?? matchTopNumberField(topBlock, "tier");
      const tagsBody = extractLuaTableBody(block, "tags") ?? "";
      const isSupport =
        gemType.toLowerCase() === "support" ||
        /\bsupport\s*=\s*true\b/.test(tagsBody) ||
        /\bgrants_active_skill\s*=\s*false\b/.test(tagsBody);
      const isLineage =
        matchTopBoolField(topBlock, "isLineage") === true ||
        /\blineage\s*=\s*true\b/.test(tagsBody);
      const naturalMaxLevel =
        matchTopNumberField(topBlock, "naturalMaxLevel") ?? (isSupport ? 1 : 20);
      const tags: string[] = [];
      const tagRe = /\b([a-zA-Z0-9_]+)\s*=\s*true\b/g;
      for (let tm = tagRe.exec(tagsBody); tm !== null; tm = tagRe.exec(tagsBody)) {
        const rawTag = tm[1];
        if (
          rawTag !== undefined &&
          rawTag !== "grants_active_skill" &&
          rawTag !== "support" &&
          rawTag !== "lineage"
        ) {
          tags.push(rawTag.replaceAll("_", " "));
        }
      }

      // Lua table literals overwrite duplicate keys (last-wins).
      byGemId.set(gemId, {
        gemId,
        ...(gameId !== undefined && gameId.length > 0 ? { gameId } : {}),
        name,
        ...(baseTypeName !== undefined && baseTypeName.length > 0 ? { baseTypeName } : {}),
        ...(variantId !== undefined && variantId.length > 0 ? { variantId } : {}),
        grantedEffectId,
        ...(secondaryGrantedEffectId !== undefined && secondaryGrantedEffectId.length > 0
          ? { secondaryGrantedEffectId }
          : {}),
        additionalGrantedEffectIds,
        gemType,
        ...(gemFamily !== undefined && gemFamily.length > 0 ? { gemFamily } : {}),
        ...(tier !== undefined ? { tier } : {}),
        naturalMaxLevel,
        isSupport,
        isLineage,
        tags,
        ...(tagString !== undefined && tagString.length > 0 ? { tagString } : {}),
        hasNoLongerObtainableText: NO_LONGER_OBTAINABLE_RE.test(block),
      });
    }
    pos = closeIdx + 1;
  }

  return [...byGemId.values()];
}

/**
 * Parse PoB2 `Data/Skills/*.lua` extracting complete support-matching metadata for EVERY
 * `skills["..."]` entry (including pure supports lacking qualityStats or description).
 */
export function parseSkillsSupportLuaText(source: string): ParsedSkillSupportEntry[] {
  const cleanSource = stripLuaComments(source);
  const bySkillId = new Map<string, ParsedSkillSupportEntry>();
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
    const topBlock = luaTopLevelFields(block);

    const name = matchTopStringField(topBlock, "name") ?? skillId;
    const baseTypeName = matchTopStringField(topBlock, "baseTypeName");
    const description = matchTopStringField(topBlock, "description");
    const support = matchTopBoolField(topBlock, "support") === true;
    const hidden = matchTopBoolField(topBlock, "hidden") === true;
    const fromItem = matchTopBoolField(topBlock, "fromItem") === true;
    const isLineage = matchTopBoolField(topBlock, "isLineage") === true;
    const cannotBeSupported = matchTopBoolField(topBlock, "cannotBeSupported") === true;
    const supportGemsOnly = matchTopBoolField(topBlock, "supportGemsOnly") === true;
    const ignoreMinionTypes = matchTopBoolField(topBlock, "ignoreMinionTypes") === true;

    const skillTypes = parseSkillTypeSetBody(extractLuaTableBody(block, "skillTypes"));
    const minionSkillTypes = parseSkillTypeSetBody(extractLuaTableBody(block, "minionSkillTypes"));
    const requireSkillTypes = parseOrderedSkillTypeListBody(
      extractLuaTableBody(block, "requireSkillTypes"),
    );
    const excludeSkillTypes = parseOrderedSkillTypeListBody(
      extractLuaTableBody(block, "excludeSkillTypes"),
    );
    const addSkillTypes = parseOrderedSkillTypeListBody(
      extractLuaTableBody(block, "addSkillTypes"),
    );
    const gemFamilies = parseGemFamilies(block, topBlock);
    const levelNums = extractLevelOneNumbers(extractLuaTableBody(block, "levels"));
    const hasNoLongerObtainableText =
      (description !== undefined && NO_LONGER_OBTAINABLE_RE.test(description)) ||
      NO_LONGER_OBTAINABLE_RE.test(topBlock);

    // Lua table assignments overwrite duplicate skillIds (last-wins).
    bySkillId.set(skillId, {
      skillId,
      name,
      ...(baseTypeName !== undefined && baseTypeName.length > 0 ? { baseTypeName } : {}),
      ...(description !== undefined && description.length > 0 ? { description } : {}),
      support,
      hidden,
      fromItem,
      isLineage,
      cannotBeSupported,
      supportGemsOnly,
      ignoreMinionTypes,
      skillTypes,
      minionSkillTypes,
      requireSkillTypes,
      excludeSkillTypes,
      addSkillTypes,
      gemFamilies,
      ...levelNums,
      hasNoLongerObtainableText,
    });

    pos = closeIdx + 1;
  }

  return [...bySkillId.values()];
}

const SUPPORT_CATALOG_CACHE = new WeakMap<GameDataStore, ParsedSupportLuaCatalog>();

/**
 * Load and cache parsed `Data/Gems.lua` + `Data/Skills/*.lua` support metadata tied to a
 * `GameDataStore` instance lifetime (automatically released on `clearGameDataStoreCache()`).
 */
export function getSupportLuaCatalog(store: GameDataStore): ParsedSupportLuaCatalog {
  const cached = SUPPORT_CATALOG_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }

  let gems: ParsedGemSupportEntry[] = [];
  let gemsLuaFound = false;
  const gemsCandidates: string[] = [];
  if (store.gemsLuaPath !== undefined) {
    gemsCandidates.push(store.gemsLuaPath);
  }
  if (store.engineDir !== undefined) {
    gemsCandidates.push(path.join(resolveGameDir(store.engineDir), "Data", "Gems.lua"));
    gemsCandidates.push(path.join(path.resolve(store.engineDir), "Data", "Gems.lua"));
  }
  for (const cand of gemsCandidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      gemsLuaFound = true;
      gems = parseGemsSupportLuaText(fs.readFileSync(cand, "utf8"));
      if (gems.length > 0) {
        break;
      }
    }
  }

  const skillsDirCandidates: string[] = [];
  if (store.skillsDir !== undefined) {
    skillsDirCandidates.push(store.skillsDir);
  }
  if (store.engineDir !== undefined) {
    skillsDirCandidates.push(path.join(resolveGameDir(store.engineDir), "Data", "Skills"));
    skillsDirCandidates.push(path.join(path.resolve(store.engineDir), "Data", "Skills"));
  }

  const skillsById = new Map<string, ParsedSkillSupportEntry>();
  let skillsLuaFileCount = 0;
  for (const dir of skillsDirCandidates) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      continue;
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".lua") && !SKIPPED_SKILLS_LUA_FILES.has(f.toLowerCase()))
      .sort();
    for (const file of files) {
      skillsLuaFileCount += 1;
      const parsed = parseSkillsSupportLuaText(fs.readFileSync(path.join(dir, file), "utf8"));
      for (const entry of parsed) {
        // Match Lua `skills[id] = ...` last-wins semantics across and within files.
        skillsById.set(entry.skillId, entry);
      }
    }
    if (skillsById.size > 0) {
      break;
    }
  }

  const catalog: ParsedSupportLuaCatalog = {
    gems,
    skillsById,
    gemsLuaFound,
    skillsLuaFileCount,
  };
  SUPPORT_CATALOG_CACHE.set(store, catalog);
  return catalog;
}
