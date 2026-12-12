// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type Pob2LiquidEmotion,
  Pob2LiquidEmotionSchema,
  type Pob2MiscData,
  Pob2MiscDataSchema,
  type Pob2SkillMetadata,
  Pob2SkillMetadataSchema,
  type Pob2SkillQualityStat,
  type Pob2TreeClass,
  type Pob2TreeInstillNode,
  type Pob2TreeSummary,
  Pob2TreeSummarySchema,
} from "../common/schemas.js";
import { assertJsonDepth, parseJsonSafely } from "../guards.js";
import {
  type Pob2Gem,
  Pob2GemSchema,
  type Pob2UniqueItem,
  Pob2UniqueItemSchema,
  parseWithSchema,
} from "../schemas.js";
import { isRecord, isUnknownArray } from "../types.js";
import {
  isLuaTable,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  luaStringArray,
  parseLuaIndexedTable,
  parseLuaPropertyAssignments,
  parseLuaReturnTable,
} from "./lua_reader.js";

const EMOTION_TIER_ORDER: readonly string[] = [
  "Ire",
  "Guilt",
  "Greed",
  "Paranoia",
  "Envy",
  "Disgust",
  "Despair",
  "Fear",
  "Suffering",
  "Isolation",
  "Melancholy",
  "Ferocity",
  "Contempt",
] as const;

const ROMAN_TIER_MAP: Readonly<Record<string, number>> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
};

export interface ParsedLiquidEmotionsResult {
  readonly emotions: readonly Pob2LiquidEmotion[];
  readonly excludedJewelEmotions: readonly string[];
}

function extractShortEmotionName(liveName: string): string {
  const parts = liveName.trim().split(/\s+/);
  return parts[parts.length - 1] ?? liveName.trim();
}

export function parseLiquidEmotionsLua(source: string): ParsedLiquidEmotionsResult {
  const tbl = parseLuaReturnTable(source);
  const emotions: Pob2LiquidEmotion[] = [];
  const excludedJewelEmotions: string[] = [];

  for (const [id, rawVal] of Object.entries(tbl.entries)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid LiquidEmotions.lua entry '${id}': expected Lua table`);
    }
    const e = rawVal.entries;
    const liveName = luaString(e.name) ?? "";
    const radiusJewel = luaBoolean(e.radiusJewel) ?? liveName.startsWith("Ancient ");
    const tierLevel = luaNumber(e.tierLevel) ?? 1;
    const short = extractShortEmotionName(liveName);
    const legacyName = `Distilled ${short}`;

    const entry = parseWithSchema(
      Pob2LiquidEmotionSchema,
      { id, short, legacyName, liveName, tierLevel, radiusJewel },
      `LiquidEmotions.lua[${id}]`,
    );

    if (entry.radiusJewel) {
      excludedJewelEmotions.push(entry.liveName);
    } else {
      emotions.push(entry);
    }
  }

  emotions.sort((a, b) => {
    const idxA = EMOTION_TIER_ORDER.indexOf(a.short);
    const idxB = EMOTION_TIER_ORDER.indexOf(b.short);
    if (idxA !== -1 && idxB !== -1) {
      return idxA - idxB;
    }
    if (idxA !== -1) {
      return -1;
    }
    if (idxB !== -1) {
      return 1;
    }
    return a.tierLevel - b.tierLevel || a.short.localeCompare(b.short);
  });
  excludedJewelEmotions.sort();

  return { emotions, excludedJewelEmotions };
}

export function parseMiscLua(source: string): Pob2MiscData {
  const props = parseLuaPropertyAssignments(source, "data");

  const goldRespecPrices: number[] = [];
  const goldVal = props.goldRespecPrices;
  if (isLuaTable(goldVal)) {
    for (const elem of goldVal.array) {
      if (typeof elem === "number" && Number.isFinite(elem)) {
        goldRespecPrices.push(Math.round(elem));
      }
    }
  }

  const gameConstants: Record<string, number> = {};
  const gcVal = props.gameConstants;
  if (isLuaTable(gcVal)) {
    for (const [rawKey, rawNum] of Object.entries(gcVal.entries)) {
      const key = rawKey.trim();
      if (key.length > 0 && typeof rawNum === "number" && Number.isFinite(rawNum)) {
        gameConstants[key] = rawNum;
      }
    }
  }

  const characterConstants: Record<string, number> = {};
  const ccVal = props.characterConstants;
  if (isLuaTable(ccVal)) {
    for (const [rawKey, rawNum] of Object.entries(ccVal.entries)) {
      const key = rawKey.trim();
      if (key.length > 0 && typeof rawNum === "number" && Number.isFinite(rawNum)) {
        characterConstants[key] = rawNum;
      }
    }
  }

  return parseWithSchema(
    Pob2MiscDataSchema,
    { goldRespecPrices, gameConstants, characterConstants },
    "Misc.lua",
  );
}

function extractSkillQualityList(val: LuaValue | undefined): Pob2SkillQualityStat[] {
  const out: Pob2SkillQualityStat[] = [];
  if (!isLuaTable(val)) {
    return out;
  }
  for (const qItem of val.array) {
    if (!isLuaTable(qItem)) {
      continue;
    }
    const stat = typeof qItem.array[0] === "string" ? qItem.array[0] : undefined;
    const perQuality = typeof qItem.array[1] === "number" ? qItem.array[1] : undefined;
    if (
      stat !== undefined &&
      stat.length > 0 &&
      !stat.startsWith("dummy_") &&
      perQuality !== undefined
    ) {
      out.push({ stat, perQuality });
    }
  }
  return out;
}

export function parseSkillsLua(source: string): Map<string, Pob2SkillMetadata> {
  const rawMap = parseLuaIndexedTable(source, "skills");
  const out = new Map<string, Pob2SkillMetadata>();

  for (const [skillId, rawVal] of Object.entries(rawMap)) {
    if (!isLuaTable(rawVal)) {
      continue;
    }
    const e = rawVal.entries;
    const name = luaString(e.name);
    const support = luaBoolean(e.support) ?? false;
    const isLineage = luaBoolean(e.isLineage) ?? false;
    const gemFamily = luaStringArray(e.gemFamily);

    let spiritReservationFlat: number | undefined;
    if (isLuaTable(e.levels)) {
      const lvl1 = e.levels.entries["1"] ?? e.levels.array[0];
      if (isLuaTable(lvl1)) {
        spiritReservationFlat =
          luaNumber(lvl1.entries.spiritReservationFlat) ??
          luaNumber(lvl1.entries.spiritReservation);
      }
    }

    const qualityStats = extractSkillQualityList(e.qualityStats);
    const altQualityStats = extractSkillQualityList(e.altQualityStats);

    const parsed = parseWithSchema(
      Pob2SkillMetadataSchema,
      {
        skillId,
        support,
        isLineage,
        gemFamily,
        qualityStats,
        ...(altQualityStats.length > 0 ? { altQualityStats } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(spiritReservationFlat !== undefined ? { spiritReservationFlat } : {}),
      },
      `Skills.lua[${skillId}]`,
    );
    out.set(skillId, parsed);
  }

  return out;
}

function matchTrailingRomanTier(
  text: string,
): { readonly base: string; readonly tier: number } | null {
  let tokStart = text.length;
  while (tokStart > 0 && !/\s/.test(text.charAt(tokStart - 1))) {
    tokStart -= 1;
  }
  if (tokStart === 0 || tokStart === text.length) {
    return null;
  }
  const token = text.slice(tokStart);
  const tier = Object.hasOwn(ROMAN_TIER_MAP, token) ? ROMAN_TIER_MAP[token] : undefined;
  if (tier === undefined) {
    return null;
  }
  let baseEnd = tokStart;
  while (baseEnd > 0 && /\s/.test(text.charAt(baseEnd - 1))) {
    baseEnd -= 1;
  }
  return { base: text.slice(0, baseEnd), tier };
}

function stripTrailingRomanTier(name: string): string {
  return matchTrailingRomanTier(name)?.base ?? name;
}

export function parseSupportRomanTier(name: string): number | undefined {
  return matchTrailingRomanTier(name.trim())?.tier;
}

export interface SpiritSupportRecord {
  readonly name: string;
  readonly skillId: string;
  readonly spiritCost: number;
  readonly downgradeTo: string | null;
}

export function enrichGemsWithSkills(
  gems: readonly Pob2Gem[],
  skills: ReadonlyMap<string, Pob2SkillMetadata>,
): {
  readonly gems: readonly Pob2Gem[];
  readonly spiritSupports: readonly SpiritSupportRecord[];
} {
  const enriched: Pob2Gem[] = [];
  const rawSpiritSupports: Array<{
    name: string;
    skillId: string;
    spiritCost: number;
    familyKey: string;
    tier: number;
  }> = [];
  const seenSkillIds = new Set<string>();

  for (const gem of gems) {
    // Matches `getGemGrantedEffectIds` in `@pob4agents/importers` (tools/* has zero workspace deps).
    const effectIds = [
      ...new Set([
        gem.grantedEffectId,
        ...(gem.secondaryGrantedEffectId !== undefined ? [gem.secondaryGrantedEffectId] : []),
        ...(gem.additionalGrantedEffectIds ?? []),
      ]),
    ].filter((id) => id.length > 0);
    const relatedSkills = effectIds
      .map((id) => skills.get(id))
      .filter((sk): sk is Pob2SkillMetadata => sk !== undefined);
    const skill = relatedSkills[0];
    const isLineage = gem.isLineage || relatedSkills.some((sk) => sk.isLineage);
    const isItemGranted =
      gem.isItemGranted === true ||
      /SkillGem(?:PlayerDefault|Ascendancy|Unique)/.test(`${gem.gameId} ${gem.id}`);
    const spiritCost =
      gem.spiritCost ??
      relatedSkills.find((sk) => sk.spiritReservationFlat !== undefined)?.spiritReservationFlat;
    const supportTier = gem.isSupport ? parseSupportRomanTier(gem.name) : undefined;
    const mergedQualityStats: Pob2SkillQualityStat[] = [];
    const seenQ = new Set<string>();
    const mergedAltQualityStats: Pob2SkillQualityStat[] = [];
    const seenAltQ = new Set<string>();
    for (const sk of relatedSkills) {
      for (const q of sk.qualityStats) {
        const dedupeKey = `${q.stat}:${q.perQuality}`;
        if (!q.stat.startsWith("dummy_") && !seenQ.has(dedupeKey)) {
          seenQ.add(dedupeKey);
          mergedQualityStats.push(q);
        }
      }
      for (const q of sk.altQualityStats ?? []) {
        const dedupeKey = `${q.stat}:${q.perQuality}`;
        if (!q.stat.startsWith("dummy_") && !seenAltQ.has(dedupeKey)) {
          seenAltQ.add(dedupeKey);
          mergedAltQualityStats.push(q);
        }
      }
    }
    const qualityStats = mergedQualityStats.length > 0 ? mergedQualityStats : gem.qualityStats;
    const altQualityStats =
      mergedAltQualityStats.length > 0 ? mergedAltQualityStats : gem.altQualityStats;
    const gemFamily = gem.gemFamily ?? skill?.gemFamily[0];

    const updated = parseWithSchema(
      Pob2GemSchema,
      {
        ...gem,
        isLineage,
        ...(isItemGranted ? { isItemGranted } : {}),
        ...(supportTier !== undefined ? { supportTier } : {}),
        ...(gemFamily !== undefined ? { gemFamily } : {}),
        ...(spiritCost !== undefined ? { spiritCost } : {}),
        ...(qualityStats !== undefined ? { qualityStats } : {}),
        ...(altQualityStats !== undefined ? { altQualityStats } : {}),
      },
      `EnrichedGem[${gem.id}]`,
    );
    enriched.push(updated);

    if (updated.isSupport && spiritCost !== undefined && spiritCost > 0) {
      seenSkillIds.add(updated.grantedEffectId);
      rawSpiritSupports.push({
        name: updated.name,
        skillId: updated.grantedEffectId,
        spiritCost,
        familyKey: updated.gemFamily ?? stripTrailingRomanTier(updated.name),
        tier: supportTier ?? 1,
      });
    }
  }

  for (const skill of skills.values()) {
    if (
      skill.support &&
      skill.spiritReservationFlat !== undefined &&
      skill.spiritReservationFlat > 0 &&
      !seenSkillIds.has(skill.skillId) &&
      skill.name !== undefined
    ) {
      const tier = parseSupportRomanTier(skill.name) ?? 1;
      rawSpiritSupports.push({
        name: skill.name,
        skillId: skill.skillId,
        spiritCost: skill.spiritReservationFlat,
        familyKey: skill.gemFamily[0] ?? stripTrailingRomanTier(skill.name),
        tier,
      });
    }
  }

  const byFamily = new Map<string, Array<{ name: string; tier: number; spiritCost: number }>>();
  for (const sp of rawSpiritSupports) {
    const list = byFamily.get(sp.familyKey) ?? [];
    list.push({ name: sp.name, tier: sp.tier, spiritCost: sp.spiritCost });
    byFamily.set(sp.familyKey, list);
  }
  for (const list of byFamily.values()) {
    list.sort((a, b) => a.tier - b.tier || a.spiritCost - b.spiritCost);
  }

  const spiritSupports: SpiritSupportRecord[] = rawSpiritSupports
    .map((sp) => {
      const familyList = byFamily.get(sp.familyKey) ?? [];
      const lower = [...familyList]
        .reverse()
        .find((cand) => cand.tier < sp.tier && cand.spiritCost <= sp.spiritCost);
      return {
        name: sp.name,
        skillId: sp.skillId,
        spiritCost: sp.spiritCost,
        downgradeTo: lower?.name ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { gems: enriched, spiritSupports };
}

function extractLuaDoubleQuotedStrings(body: string): string[] {
  const out: string[] = [];
  let pos = 0;
  while (pos < body.length) {
    const open = body.indexOf('"', pos);
    if (open === -1) {
      break;
    }
    let i = open + 1;
    let closed = false;
    while (i < body.length) {
      const ch = body.charCodeAt(i);
      if (ch === 92) {
        i += 2;
        continue;
      }
      if (ch === 34) {
        out.push(body.slice(open + 1, i));
        pos = i + 1;
        closed = true;
        break;
      }
      i += 1;
    }
    if (!closed) {
      break;
    }
  }
  return out;
}

/**
 * Extracts dynamically constructed unique definitions from `Uniques/Special/Generated.lua`
 * (`local <var> = { "<Name>", "<BaseType>", ... }` + `table.insert(data.uniques.generated, ...)`).
 */
export function parseGeneratedUniquesLua(source: string): Pob2UniqueItem[] {
  const out: Pob2UniqueItem[] = [];
  const tableHeaderRe = /local\s+([A-Za-z_]\w*)\s*=\s*\{/g;
  const insertRe =
    /table\.insert\(\s*data\.uniques\.generated\s*,\s*table\.concat\(\s*([A-Za-z_]\w*)\b/g;

  const targetVars = new Set<string>();
  for (const m of source.matchAll(insertRe)) {
    const varName = m[1];
    if (varName !== undefined) {
      targetVars.add(varName);
    }
  }

  const seenNames = new Set<string>();

  let defMatch = tableHeaderRe.exec(source);
  while (defMatch !== null) {
    const varName = defMatch[1];
    const openBraceIdx = defMatch.index + defMatch[0].length - 1;
    const closeBraceIdx = source.indexOf("}", openBraceIdx + 1);
    if (closeBraceIdx === -1) {
      break;
    }
    tableHeaderRe.lastIndex = closeBraceIdx + 1;
    if (varName === undefined || (targetVars.size > 0 && !targetVars.has(varName))) {
      defMatch = tableHeaderRe.exec(source);
      continue;
    }
    const tableBody = source.slice(openBraceIdx + 1, closeBraceIdx);
    const lines: string[] = [];
    for (const rawStr of extractLuaDoubleQuotedStrings(tableBody)) {
      if (rawStr.trim().length > 0) {
        lines.push(rawStr.replaceAll('\\"', '"').trim());
      }
    }
    const name = lines[0];
    const baseType = lines[1];
    if (name === undefined || baseType === undefined || seenNames.has(name)) {
      defMatch = tableHeaderRe.exec(source);
      continue;
    }
    if (name.startsWith("Variant:") || name.startsWith("Source:")) {
      defMatch = tableHeaderRe.exec(source);
      continue;
    }
    seenNames.add(name);
    let league: string | undefined;
    let sourceStr: string | undefined;
    const mods: string[] = [];
    for (const ln of lines.slice(2)) {
      if (ln.startsWith("League:")) {
        league = ln.slice("League:".length).trim();
      } else if (ln.startsWith("Source:")) {
        sourceStr = ln.slice("Source:".length).trim();
      } else if (
        !ln.startsWith("Limited to:") &&
        !ln.startsWith("Has Alt Variant") &&
        !ln.startsWith("Radius:") &&
        !ln.startsWith("Implicits:")
      ) {
        mods.push(ln);
      }
    }
    out.push(
      parseWithSchema(
        Pob2UniqueItemSchema,
        {
          name,
          baseType,
          itemClass: "Generated",
          variantCount: 1,
          mods,
          ...(league !== undefined && league.length > 0 ? { league } : {}),
          ...(sourceStr !== undefined && sourceStr.length > 0 ? { source: sourceStr } : {}),
        },
        `Generated.lua[${name}]`,
      ),
    );
    defMatch = tableHeaderRe.exec(source);
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function parseTreeJson(raw: unknown, treeVersion: string): Pob2TreeSummary {
  assertJsonDepth(raw, `TreeData/${treeVersion}/tree.json`);
  if (!isRecord(raw)) {
    throw new Error(`Invalid tree.json for ${treeVersion}: root must be an object`);
  }

  const classes: Pob2TreeClass[] = [];
  if (isUnknownArray(raw.classes)) {
    for (const cls of raw.classes) {
      if (!isRecord(cls) || typeof cls.name !== "string" || cls.name.trim().length === 0) {
        continue;
      }
      const ascendancies: string[] = [];
      if (isUnknownArray(cls.ascendancies)) {
        for (const asc of cls.ascendancies) {
          if (isRecord(asc) && typeof asc.name === "string" && asc.name.trim().length > 0) {
            ascendancies.push(asc.name.trim());
          }
        }
      }
      classes.push({ name: cls.name.trim(), ascendancies });
    }
  }

  const jewelSlots: number[] = [];
  if (isUnknownArray(raw.jewelSlots)) {
    for (const slot of raw.jewelSlots) {
      if (typeof slot === "number" && Number.isInteger(slot) && slot >= 0) {
        jewelSlots.push(slot);
      }
    }
  }
  jewelSlots.sort((a, b) => a - b);

  const instills: Pob2TreeInstillNode[] = [];
  if (isRecord(raw.nodes)) {
    for (const [key, nodeVal] of Object.entries(raw.nodes)) {
      if (
        !isRecord(nodeVal) ||
        typeof nodeVal.name !== "string" ||
        !isUnknownArray(nodeVal.recipe)
      ) {
        continue;
      }
      const rec = nodeVal.recipe.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      );
      if (rec.length !== 3) {
        continue;
      }
      const r0 = rec[0];
      const r1 = rec[1];
      const r2 = rec[2];
      if (r0 === undefined || r1 === undefined || r2 === undefined) {
        continue;
      }
      const nodeId =
        typeof nodeVal.skill === "number" && Number.isInteger(nodeVal.skill)
          ? nodeVal.skill
          : Number.parseInt(key, 10);
      if (!Number.isInteger(nodeId) || nodeId < 0) {
        continue;
      }
      const stats = isUnknownArray(nodeVal.stats)
        ? nodeVal.stats.filter((s): s is string => typeof s === "string")
        : [];
      instills.push({ nodeId, name: nodeVal.name, recipe: [r0, r1, r2], stats });
    }
  }
  instills.sort((a, b) => a.name.localeCompare(b.name) || a.nodeId - b.nodeId);

  return parseWithSchema(
    Pob2TreeSummarySchema,
    { treeVersion, classes, jewelSlots, instills },
    `TreeData/${treeVersion}/tree.json`,
  );
}

function compareTreeVersions(a: string, b: string): number {
  const partsA = a.split("_").map((n) => Number.parseInt(n, 10));
  const partsB = b.split("_").map((n) => Number.parseInt(n, 10));
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const va = partsA[i] ?? 0;
    const vb = partsB[i] ?? 0;
    if (va !== vb) {
      return va - vb;
    }
  }
  return 0;
}

export function discoverLatestTreeJson(
  poe2RootDir: string,
): { readonly treeVersion: string; readonly treeJsonPath: string } | null {
  const treeDataDir = path.join(poe2RootDir, "TreeData");
  if (!fs.existsSync(treeDataDir)) return null;
  const dirs = fs
    .readdirSync(treeDataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+_\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareTreeVersions);
  const latestJson = dirs
    .filter((v) => fs.existsSync(path.join(treeDataDir, v, "tree.json")))
    .at(-1);
  if (latestJson === undefined) return null;
  const latestLua = dirs.filter((v) => fs.existsSync(path.join(treeDataDir, v, "tree.lua"))).at(-1);
  const treeVersion =
    latestLua !== undefined && compareTreeVersions(latestLua, latestJson) > 0
      ? latestLua
      : latestJson;
  return { treeVersion, treeJsonPath: path.join(treeDataDir, latestJson, "tree.json") };
}

export function readLatestTreeSummary(poe2RootDir: string): Pob2TreeSummary | null {
  const discovered = discoverLatestTreeJson(poe2RootDir);
  if (discovered === null) {
    return null;
  }
  const text = fs.readFileSync(discovered.treeJsonPath, "utf8");
  const raw = parseJsonSafely(text, discovered.treeJsonPath);
  return parseTreeJson(raw, discovered.treeVersion);
}
