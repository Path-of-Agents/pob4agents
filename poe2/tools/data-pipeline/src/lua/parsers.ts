// SPDX-License-Identifier: GPL-3.0-only

import { isPrototypePollutionKey, parseUniqueItemBlock } from "@pob4agents/core";
import {
  type Pob2BaseItem,
  Pob2BaseItemSchema,
  type Pob2Essence,
  Pob2EssenceSchema,
  type Pob2Gem,
  type Pob2GemKind,
  Pob2GemSchema,
  type Pob2Rune,
  type Pob2RuneKind,
  Pob2RuneSchema,
  type Pob2UniqueItem,
  Pob2UniqueItemSchema,
  parseWithSchema,
} from "../schemas.js";
import { deriveBaseSlug } from "./base_slug.js";
import {
  isLuaTable,
  type LuaTableValue,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  luaStringArray,
  luaTrueTagKeys,
  parseLuaIndexedTable,
  parseLuaReturnTable,
} from "./lua_reader.js";
import {
  loadQuestRewardsFromTreeDir,
  parseQuestRewardsFromTreeLua,
  parseQuestRewardsLua,
  parseSpectresLua,
} from "./parsers_quests_spectres.js";

export {
  loadQuestRewardsFromTreeDir,
  parseQuestRewardsFromTreeLua,
  parseQuestRewardsLua,
  parseSpectresLua,
};

/**
 * Exact 32 PoE1 dormant currency items from `weights_overrides.json`
 * (`dormant_poe1_currencies_blacklist`) that must never leak into PoE2 craft pools.
 */
export const POE1_DORMANT_CURRENCY_BLACKLIST: ReadonlySet<string> = new Set([
  "Orb of Scouring",
  "Orb of Alteration",
  "Orb of Fusing",
  "Chromatic Orb",
  "Orb of Binding",
  "Orb of Regret",
  "Orb of Unmaking",
  "Orb of Horizons",
  "Harbinger's Orb",
  "Unshaping Orb",
  "Ancient Orb",
  "Blessed Orb",
  "Sacred Orb",
  "Eternal Orb",
  "Imprint",
  "Awakener's Orb",
  "Orb of Dominance",
  "Orb of Conflict",
  "Crusader's Exalted Orb",
  "Hunter's Exalted Orb",
  "Redeemer's Exalted Orb",
  "Warlord's Exalted Orb",
  "Eldritch Chaos Orb",
  "Eldritch Exalted Orb",
  "Eldritch Orb of Annulment",
  "Enkindling Orb",
  "Instilling Orb",
  "Engineer's Orb",
  "Infused Engineer's Orb",
  "Tailoring Orb",
  "Tempering Orb",
  "Bestiary Orb",
]);

/**
 * Crafting levers removed in the active patch (`weights_overrides.json.removed_levers_in_patch`).
 * Kept as soft-marked (`is_active_drop_in_patch: false`) rather than silently deleted.
 */
export const REMOVED_LEVERS_IN_PATCH: ReadonlySet<string> = new Set([
  "Omen of Homogenising Exaltation",
  "Omen of Homogenising Coronation",
  "Omen of Recombination",
]);

const LEGACY_DORMANT_ALIASES: ReadonlySet<string> = new Set([
  "Jeweller's Orb",
  "Cartographer's Chisel",
  "Veiled Chaos Orb",
  "Maven's Orb",
  "Hinekora's Lock",
  "Essence of Horror",
  "Essence of Delirium",
  "Essence of Hysteria",
  "Essence of Insanity",
  "Remnant of Corruption",
  "Homogenising Omen",
  "Omen of Homogenising",
  "Recombinator",
]);

const POE1_DORMANT_PREFIX_RE = /^(?:Tainted |Awakened Sextant|Eldritch (?:Ember|Ichor))/i;

export function isPoE1DormantCurrency(name: string): boolean {
  const trimmed = name.trim();
  if (POE1_DORMANT_CURRENCY_BLACKLIST.has(trimmed) || LEGACY_DORMANT_ALIASES.has(trimmed)) {
    return true;
  }
  return POE1_DORMANT_PREFIX_RE.test(trimmed);
}

export function isRemovedLeverInPatch(
  name: string,
  extraRemoved: ReadonlySet<string> = REMOVED_LEVERS_IN_PATCH,
): boolean {
  const trimmed = name.trim();
  return REMOVED_LEVERS_IN_PATCH.has(trimmed) || extraRemoved.has(trimmed);
}

export interface TierRankedItem<T> {
  readonly item: T;
  readonly rawTier: number;
  readonly internalRankAsc: number;
  readonly displayTier: number;
  readonly groupKey: string;
}

/**
 * Reverse-maps ascending internal tier numbers per `(side, ladder_key)` group
 * into PoE2 player-facing `display_tier` ordering (`1` = T1 best, `N` = lowest).
 *
 * When `getTieBreakKey` is provided (e.g. `mod_id` in modsview pools), entries within
 * each group are sorted strictly ascending by `(rawTier, tieBreakKey)` and assigned
 * `internalRankAsc = zeroIdx + 1`, `displayTier = groupLen - zeroIdx`.
 * Without `getTieBreakKey`, distinct `rawTier` values per group are ranked cleanly.
 */
export function computeDisplayTiers<T>(
  items: readonly T[],
  getRawTier: (item: T) => number,
  getGroupKey?: (item: T) => string,
  getTieBreakKey?: (item: T) => string,
): TierRankedItem<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = getGroupKey !== undefined ? getGroupKey(item) : "default";
    const bucket = groups.get(key);
    if (bucket !== undefined) {
      bucket.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  const out: TierRankedItem<T>[] = [];
  const sortedGroupKeys = [...groups.keys()].sort();

  for (const groupKey of sortedGroupKeys) {
    const bucket = groups.get(groupKey) ?? [];
    if (getTieBreakKey !== undefined) {
      const sorted = [...bucket].sort(
        (a, b) =>
          getRawTier(a) - getRawTier(b) || getTieBreakKey(a).localeCompare(getTieBreakKey(b)),
      );
      const total = sorted.length;
      const rankedGroup: TierRankedItem<T>[] = [];
      for (let i = 0; i < total; i += 1) {
        const entry = sorted[i];
        if (entry !== undefined) {
          rankedGroup.push({
            item: entry,
            rawTier: getRawTier(entry),
            internalRankAsc: i + 1,
            displayTier: total - i,
            groupKey,
          });
        }
      }
      rankedGroup.sort((a, b) => a.displayTier - b.displayTier);
      out.push(...rankedGroup);
    } else {
      const distinctAsc = [...new Set(bucket.map((item) => getRawTier(item)))].sort(
        (a, b) => a - b,
      );
      const rankMap = new Map<number, { asc: number; display: number }>();
      const totalTiers = distinctAsc.length;
      for (let i = 0; i < totalTiers; i += 1) {
        const raw = distinctAsc[i];
        if (raw !== undefined) {
          rankMap.set(raw, { asc: i + 1, display: totalTiers - i });
        }
      }
      const rankedGroup = bucket
        .map((item) => {
          const rawTier = getRawTier(item);
          const mapped = rankMap.get(rawTier) ?? { asc: 1, display: 1 };
          return {
            item,
            rawTier,
            internalRankAsc: mapped.asc,
            displayTier: mapped.display,
            groupKey,
          };
        })
        .sort((a, b) => a.displayTier - b.displayTier);
      out.push(...rankedGroup);
    }
  }

  return out;
}

function extractEntriesMap(source: string, indexedVar: string): Readonly<Record<string, LuaValue>> {
  const indexed = parseLuaIndexedTable(source, indexedVar);
  if (Object.keys(indexed).length > 0) {
    return indexed;
  }
  return parseLuaReturnTable(source).entries;
}

export function parseBasesLua(source: string): Pob2BaseItem[] {
  const rawMap = extractEntriesMap(source, "itemBases");
  const byName = new Map<string, { readonly item: Pob2BaseItem; readonly hidden: boolean }>();

  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid Bases.lua entry '${rawKey}': expected Lua table`);
    }
    const e = rawVal.entries;
    const name = luaString(e.name) ?? rawKey;
    const hidden = luaBoolean(e.hidden) === true;
    const type = luaString(e.type) ?? "";
    const subType = luaString(e.subType);
    const implicit = luaString(e.implicit);
    const socketLimit = luaNumber(e.socketLimit);
    const tags = luaTrueTagKeys(e.tags);
    const rawReq = isLuaTable(e.req) ? e.req.entries : null;
    const reqObj =
      rawReq !== null
        ? {
            ...(luaNumber(rawReq.level) !== undefined ? { level: luaNumber(rawReq.level) } : {}),
            ...(luaNumber(rawReq.str) !== undefined ? { str: luaNumber(rawReq.str) } : {}),
            ...(luaNumber(rawReq.dex) !== undefined ? { dex: luaNumber(rawReq.dex) } : {}),
            ...(luaNumber(rawReq.int) !== undefined ? { int: luaNumber(rawReq.int) } : {}),
          }
        : undefined;

    const baseSlug = luaString(e.baseSlug) ?? deriveBaseSlug(type, subType, tags, name);
    const parsed = parseWithSchema(
      Pob2BaseItemSchema,
      {
        name,
        type,
        baseSlug,
        tags,
        ...(subType !== undefined ? { subType } : {}),
        ...(implicit !== undefined ? { implicit } : {}),
        ...(socketLimit !== undefined ? { socketLimit } : {}),
        ...(reqObj !== undefined && Object.keys(reqObj).length > 0 ? { req: reqObj } : {}),
      },
      `Bases.lua[${name}]`,
    );
    const prev = byName.get(name);
    if (prev === undefined || (prev.hidden && !hidden)) {
      byName.set(name, { item: parsed, hidden });
    }
  }

  return [...byName.values()]
    .map((entry) => entry.item)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function parseUniquesLua(source: string, itemClassHint = "Unknown"): Pob2UniqueItem[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2UniqueItem[] = [];

  for (let i = 0; i < tbl.array.length; i += 1) {
    const rawBlock = tbl.array[i];
    if (typeof rawBlock !== "string") {
      throw new Error(`Invalid Uniques.lua entry at index ${i}: expected string block`);
    }
    const block = parseUniqueItemBlock(rawBlock);
    const parsed = parseWithSchema(
      Pob2UniqueItemSchema,
      {
        name: block.name,
        baseType: block.baseType,
        itemClass: itemClassHint,
        variantCount: block.variantCount,
        mods: [...block.mods],
        ...(block.league !== undefined ? { league: block.league } : {}),
        ...(block.source !== undefined ? { source: block.source } : {}),
      },
      `Uniques.lua[${block.name || String(i)}]`,
    );
    out.push(parsed);
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

function classifyGemKind(tags: readonly string[], spiritCost: number | undefined): Pob2GemKind {
  if (tags.includes("support")) {
    return "Support";
  }
  if (tags.includes("meta") || tags.includes("trigger")) {
    return "Meta";
  }
  if (tags.includes("persistent") || tags.includes("buff") || (spiritCost ?? 0) > 0) {
    return "Spirit";
  }
  return "Active";
}

export function parseGemsLua(source: string): Pob2Gem[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2Gem[] = [];

  for (const [id, rawVal] of Object.entries(tbl.entries)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid Gems.lua entry '${id}': expected Lua table`);
    }
    const e = rawVal.entries;
    const tags = luaTrueTagKeys(e.tags);
    const spiritCost = luaNumber(e.spiritCost) ?? luaNumber(e.spiritReservation);
    const gemKind = classifyGemKind(tags, spiritCost);
    const isSupport = gemKind === "Support";
    const isLineage = luaBoolean(e.isLineage) ?? tags.includes("lineage");
    const gemFamily = luaString(e.gemFamily);
    const secondaryGrantedEffectId = luaString(e.secondaryGrantedEffectId)?.trim();
    const additionalPairs: Array<{ readonly order: number; readonly effectId: string }> = [];
    for (const [fieldKey, fieldVal] of Object.entries(e)) {
      const m = /^additionalGrantedEffectId(\d+)$/.exec(fieldKey);
      if (m?.[1] !== undefined && typeof fieldVal === "string" && fieldVal.trim().length > 0) {
        additionalPairs.push({ order: Number.parseInt(m[1], 10), effectId: fieldVal.trim() });
      }
    }
    additionalPairs.sort((a, b) => a.order - b.order);
    const additionalGrantedEffectIds = [...new Set(additionalPairs.map((p) => p.effectId))];

    const parsed = parseWithSchema(
      Pob2GemSchema,
      {
        id,
        name: luaString(e.name) ?? "",
        gameId: luaString(e.gameId) ?? id,
        variantId: luaString(e.variantId) ?? luaString(e.grantedEffectId) ?? id,
        grantedEffectId: luaString(e.grantedEffectId) ?? "",
        ...(secondaryGrantedEffectId !== undefined && secondaryGrantedEffectId.length > 0
          ? { secondaryGrantedEffectId }
          : {}),
        ...(additionalGrantedEffectIds.length > 0 ? { additionalGrantedEffectIds } : {}),
        gemKind,
        isSupport,
        isLineage,
        tags,
        naturalMaxLevel: luaNumber(e.naturalMaxLevel) ?? 20,
        reqStr: luaNumber(e.reqStr) ?? 0,
        reqDex: luaNumber(e.reqDex) ?? 0,
        reqInt: luaNumber(e.reqInt) ?? 0,
        ...(gemFamily !== undefined ? { gemFamily } : {}),
        ...(spiritCost !== undefined ? { spiritCost } : {}),
      },
      `Gems.lua[${id}]`,
    );
    out.push(parsed);
  }

  const compareCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  out.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      compareCodePoint(a.grantedEffectId, b.grantedEffectId) ||
      compareCodePoint(a.id, b.id),
  );
  return out;
}

export interface ParsedEssencesResult {
  readonly essences: readonly Pob2Essence[];
  readonly skippedDormant: readonly string[];
}

export function parseEssencesLua(source: string): ParsedEssencesResult {
  const tbl = parseLuaReturnTable(source);
  const rawItems: Array<{
    id: string;
    name: string;
    rawTier: number;
    essenceType: string;
    modsBySlot: Record<string, string>;
  }> = [];
  const skippedDormant: string[] = [];

  for (const [id, rawVal] of Object.entries(tbl.entries)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid Essence.lua entry '${id}': expected Lua table`);
    }
    const e = rawVal.entries;
    const name = luaString(e.name) ?? "";
    if (isPoE1DormantCurrency(name)) {
      skippedDormant.push(name);
      continue;
    }
    const rawTier = luaNumber(e.tierLevel) ?? luaNumber(e.tier) ?? luaNumber(e.typeTier) ?? 1;
    const essenceType = luaString(e.type) ?? luaString(e.essenceType) ?? "General";
    const modsBySlot: Record<string, string> = {};
    if (isLuaTable(e.mods)) {
      for (const [slot, modVal] of Object.entries(e.mods.entries)) {
        if (typeof modVal === "string") {
          modsBySlot[slot] = modVal;
        }
      }
    }
    rawItems.push({ id, name, rawTier, essenceType, modsBySlot });
  }

  // Rank display tiers per (side, ladder_key) = essence:<essenceType> rather than globally
  const ranked = computeDisplayTiers(
    rawItems,
    (item) => item.rawTier,
    (item) => `essence:${item.essenceType}`,
  );
  const essences = ranked.map(({ item, displayTier }) =>
    parseWithSchema(
      Pob2EssenceSchema,
      {
        id: item.id,
        name: item.name,
        rawTier: item.rawTier,
        displayTier,
        essenceType: item.essenceType,
        modsBySlot: item.modsBySlot,
      },
      `Essence.lua[${item.name || item.id}]`,
    ),
  );

  skippedDormant.sort();
  return { essences, skippedDormant };
}

function classifyRuneKind(name: string, explicitKind: string | undefined): Pob2RuneKind {
  const hay = `${explicitKind ?? ""} ${name}`.toLowerCase();
  if (hay.includes("abyssaleye") || hay.includes("abyssal eye")) {
    return "AbyssalEye";
  }
  if (hay.includes("congealedmist") || hay.includes("congealed mist")) {
    return "CongealedMist";
  }
  if (hay.includes("soul core") || hay.includes("soulcore")) {
    return "SoulCore";
  }
  if (hay.includes("idol")) {
    return "Idol";
  }
  if (hay.includes("talisman")) {
    return "Talisman";
  }
  return "Rune";
}

function firstNumericElem(val: LuaValue | undefined): number | undefined {
  if (typeof val === "number") {
    return val;
  }
  if (isLuaTable(val)) {
    const first = val.array[0];
    if (typeof first === "number") {
      return first;
    }
  }
  return undefined;
}

export function parseModRunesLua(source: string): Pob2Rune[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2Rune[] = [];

  for (const [key, rawVal] of Object.entries(tbl.entries)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid ModRunes.lua entry '${key}': expected Lua table`);
    }
    const e = rawVal.entries;
    const name = luaString(e.name) ?? key;
    let explicitKind = luaString(e.kind) ?? luaString(e.type);
    let reqLevel =
      luaNumber(e.reqLevel) ??
      luaNumber(e.levelReq) ??
      luaNumber(e.level) ??
      firstNumericElem(e.rank) ??
      0;
    let isSocketBound = luaBoolean(e.isSocketBound) ?? luaBoolean(e.socketBound) ?? false;
    const rawTopLimit = luaNumber(e.limit);
    let limit =
      rawTopLimit !== undefined && Number.isInteger(rawTopLimit) && rawTopLimit > 0
        ? rawTopLimit
        : undefined;
    const rawTopLimitId = luaString(e.limitId)?.trim();
    let limitId =
      rawTopLimitId !== undefined && rawTopLimitId.length > 0 ? rawTopLimitId : undefined;
    const slotsMap = new Map<string, string[]>();
    const bondedSlotsMap = new Map<string, string[]>();

    const slotSource: LuaTableValue = isLuaTable(e.slots) ? e.slots : rawVal;
    for (const [slotName, slotVal] of Object.entries(slotSource.entries)) {
      if (isPrototypePollutionKey(slotName)) {
        continue;
      }
      if (
        slotSource === rawVal &&
        (slotName === "name" ||
          slotName === "kind" ||
          slotName === "type" ||
          slotName === "reqLevel" ||
          slotName === "levelReq" ||
          slotName === "level" ||
          slotName === "limit" ||
          slotName === "limitId" ||
          slotName === "isSocketBound" ||
          slotName === "socketBound")
      ) {
        continue;
      }
      if (isLuaTable(slotVal)) {
        const slotType = luaString(slotVal.entries.type) ?? luaString(slotVal.entries.kind);
        if (explicitKind === undefined && slotType !== undefined) {
          explicitKind = slotType;
        }
        const slotRank =
          luaNumber(slotVal.entries.levelReq) ?? firstNumericElem(slotVal.entries.rank);
        if (reqLevel === 0 && slotRank !== undefined) {
          reqLevel = slotRank;
        }
        const slotLimit = luaNumber(slotVal.entries.limit);
        if (
          limit === undefined &&
          slotLimit !== undefined &&
          Number.isInteger(slotLimit) &&
          slotLimit > 0
        ) {
          limit = slotLimit;
        }
        const slotLimitId = luaString(slotVal.entries.limitId)?.trim();
        if (limitId === undefined && slotLimitId !== undefined && slotLimitId.length > 0) {
          limitId = slotLimitId;
        }
        if (!isSocketBound && luaBoolean(slotVal.entries.isSocketBound) === true) {
          isSocketBound = true;
        }
        const lines = luaStringArray(slotVal);
        const normalLines: string[] = [];
        const bondedLines: string[] = [];
        for (const line of lines) {
          if (/^Bonded:\s*/i.test(line)) {
            bondedLines.push(line.replace(/^Bonded:\s*/i, "").trim());
          } else {
            normalLines.push(line);
          }
        }
        for (const bLine of luaStringArray(slotVal.entries.bonded)) {
          const clean = bLine.replace(/^Bonded:\s*/i, "").trim();
          if (clean.length > 0 && !bondedLines.includes(clean)) {
            bondedLines.push(clean);
          }
        }
        if (normalLines.length > 0) {
          slotsMap.set(slotName, normalLines);
        }
        if (bondedLines.length > 0) {
          bondedSlotsMap.set(slotName, bondedLines);
        }
      } else if (typeof slotVal === "string" && slotVal.length > 0) {
        slotsMap.set(slotName, [slotVal]);
      }
    }

    const slots: Record<string, string[]> = Object.fromEntries(slotsMap);
    const bondedSlots: Record<string, string[]> = Object.fromEntries(bondedSlotsMap);

    const kind = classifyRuneKind(name, explicitKind);
    out.push(
      parseWithSchema(
        Pob2RuneSchema,
        {
          id: key,
          name,
          kind,
          reqLevel,
          isSocketBound,
          ...(limit !== undefined ? { limit } : {}),
          ...(limitId !== undefined ? { limitId } : {}),
          slots,
          ...(Object.keys(bondedSlots).length > 0 ? { bondedSlots } : {}),
        },
        `ModRunes.lua[${name}]`,
      ),
    );
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
