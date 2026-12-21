// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import { detectUniqueOnlyVerisiumBase, extractVerisiumMagicBase } from "@pob4agents/game-data";
import {
  TRADE2_LOCKED_STATUS,
  type Trade2QueryBody,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { defaultCategoryForSlot } from "./grad_tables.js";
import { lockSecurableQuery } from "./securable.js";

export type NonUniqueTradeRarityOption = "normal" | "magic" | "rare" | "nonunique";

export interface UnrevealedFilterRange {
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export interface BasicSecurableQueryOptions {
  readonly slot?: string | undefined;
  readonly category?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly rarity?: NonUniqueTradeRarityOption | undefined;
  readonly unrevealed?: number | UnrevealedFilterRange | undefined;
  readonly twiceCorrupted?: boolean | undefined;
}

const QUALITY_BASE_PREFIX_RE = /^(?:exceptional|superior)\s+/i;

/**
 * Strip leading PoE2 quality prefixes (`Exceptional `, `Superior `) from item base types
 * before Trade2 lookup/query construction. Safe across all PoE2 1.0 bases.
 */
export function stripQualityPrefix(rawBase: string): string {
  let current = rawBase.trim();
  while (QUALITY_BASE_PREFIX_RE.test(current)) {
    const next = current.replace(QUALITY_BASE_PREFIX_RE, "").trim();
    if (next.length === 0 || next === current) {
      break;
    }
    current = next;
  }
  return current;
}

function normalizeUnrevealedFilter(
  raw: number | UnrevealedFilterRange | undefined,
): UnrevealedFilterRange | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid unrevealed mod count '${String(raw)}' (expected non-negative integer).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return { min: Math.trunc(raw) };
  }
  const min = raw.min !== undefined ? Math.trunc(raw.min) : undefined;
  const max = raw.max !== undefined ? Math.trunc(raw.max) : undefined;
  if (
    (min !== undefined && (!Number.isFinite(min) || min < 0)) ||
    (max !== undefined && (!Number.isFinite(max) || max < 0)) ||
    (min !== undefined && max !== undefined && min > max)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Invalid unrevealed mod count range (expected non-negative min <= max).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (min === undefined && max === undefined) {
    return undefined;
  }
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

function throwIfUniqueOnlyBase(baseName: string, canonicalBaseHint?: string | undefined): void {
  const uniqueOnly = detectUniqueOnlyVerisiumBase(baseName, canonicalBaseHint);
  if (uniqueOnly !== null) {
    throw new AppError(
      "POE2-UNIQUE-ONLY-BASE",
      "CraftRuleViolation",
      `[POE2-UNIQUE-ONLY-BASE] ${uniqueOnly.reasonEn} ${uniqueOnly.reasonZh}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          canonicalEn: uniqueOnly.canonicalEn,
          rawBase: uniqueOnly.rawBase,
          tier: uniqueOnly.tier,
          uniqueCarriers: [...uniqueOnly.uniqueCarriers],
        },
        ruleId: "POE2_UNIQUE_ONLY_VERISIUM_BASE",
      },
    );
  }
}

export function buildBasicSecurableQuery(options: BasicSecurableQueryOptions): Trade2QueryBody {
  const explicitCategory =
    options.category !== undefined && options.category.trim().length > 0
      ? options.category.trim()
      : undefined;
  const category =
    explicitCategory ??
    (options.slot !== undefined ? defaultCategoryForSlot(options.slot) : undefined);
  const queryObj: Record<string, unknown> = {
    status: { option: TRADE2_LOCKED_STATUS },
    stats: [],
  };
  const rawTrimmedType = options.type?.trim();
  const trimmedType =
    rawTrimmedType !== undefined && rawTrimmedType.length > 0
      ? stripQualityPrefix(rawTrimmedType)
      : undefined;
  if (options.rarity !== undefined && trimmedType !== undefined && trimmedType.length > 0) {
    throwIfUniqueOnlyBase(trimmedType);
  }
  if (options.name !== undefined && options.name.trim().length > 0) {
    queryObj.name = options.name.trim();
  }
  if (trimmedType !== undefined && trimmedType.length > 0) {
    queryObj.type = trimmedType;
  }
  const unrevealedRange = normalizeUnrevealedFilter(options.unrevealed);
  const filtersObj: Record<string, unknown> = {};
  if (category !== undefined || options.rarity !== undefined) {
    filtersObj.type_filters = {
      filters: {
        ...(category !== undefined ? { category: { option: category } } : {}),
        ...(options.rarity !== undefined ? { rarity: { option: options.rarity } } : {}),
      },
    };
  }
  if (unrevealedRange !== undefined || options.twiceCorrupted !== undefined) {
    filtersObj.misc_filters = {
      filters: {
        ...(unrevealedRange !== undefined ? { unrevealed: unrevealedRange } : {}),
        ...(options.twiceCorrupted !== undefined
          ? { twice_corrupted: { option: options.twiceCorrupted ? "true" : "false" } }
          : {}),
      },
    };
  }
  if (Object.keys(filtersObj).length > 0) {
    queryObj.filters = filtersObj;
  }
  return lockSecurableQuery({
    query: queryObj,
    sort: { price: "asc" },
  });
}

function parseColonHeaderField(
  line: string,
): { readonly key: string; readonly value: string } | null {
  const asciiColon = line.indexOf(":");
  const fullColon = line.indexOf("：");
  const colonIdx =
    asciiColon >= 0 && fullColon >= 0
      ? Math.min(asciiColon, fullColon)
      : Math.max(asciiColon, fullColon);
  if (colonIdx <= 0) {
    return null;
  }
  return {
    key: line.slice(0, colonIdx).trim(),
    value: line.slice(colonIdx + 1).trim(),
  };
}

function compactWhitespaceLower(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (ch !== " " && ch !== "\t" && ch !== "\u3000") {
      out += ch;
    }
  }
  return out.toLowerCase();
}

function parseTradeItemRarity(raw: string): "unique" | NonUniqueTradeRarityOption {
  const trimmed = raw.trim();
  const low = trimmed.toLowerCase();
  if (low === "unique" || low === "relic" || trimmed.includes("传奇") || trimmed.includes("傳奇")) {
    return "unique";
  }
  if (low === "normal" || trimmed.includes("普通")) {
    return "normal";
  }
  if (low === "magic" || trimmed.includes("魔法")) {
    return "magic";
  }
  if (low === "rare" || trimmed.includes("稀有")) {
    return "rare";
  }
  return "nonunique";
}

export interface ParseItemTextOptions {
  readonly resolveMagicBase?: ((rawMagicLine: string) => string | null) | undefined;
}

export function parseItemTextToSecurableQuery(
  rawText: string,
  options?: ParseItemTextOptions,
): Trade2QueryBody {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let explicitRarity: string | null = null;
  let headerLines: string[] = [];
  for (const ln of lines) {
    if (ln.startsWith("--------")) {
      break;
    }
    const field = parseColonHeaderField(ln);
    if (field !== null) {
      const compactKey = compactWhitespaceLower(field.key);
      if (compactKey === "rarity" || compactKey === "稀有度") {
        explicitRarity = field.value;
        continue;
      }
      if (compactKey === "itemclass" || compactKey === "物品类别" || compactKey === "物品種類") {
        continue;
      }
    }
    headerLines.push(ln);
  }
  headerLines = headerLines.slice(0, 2);
  const parsedRarity = parseTradeItemRarity(explicitRarity ?? "Rare");
  const isUnique = parsedRarity === "unique";
  const name = isUnique && headerLines.length >= 2 ? headerLines[0] : undefined;
  const rawType = headerLines.length >= 2 ? headerLines[1] : headerLines[0];
  const cleanedRawType =
    rawType !== undefined && rawType.length > 0 ? stripQualityPrefix(rawType) : rawType;
  let type = cleanedRawType;
  if (parsedRarity === "magic" && cleanedRawType !== undefined && cleanedRawType.length > 0) {
    // Check Verisium Magic extraction BEFORE catalog lookup so a shorter non-Verisium tail
    // in `zhToBase`/`enBases` can never strip a `Runemastered`/`Runeforged`/`符文师匠`/`符煉` prefix.
    const extractedVerisium = extractVerisiumMagicBase(cleanedRawType);
    if (extractedVerisium !== null) {
      type = extractedVerisium;
    } else {
      const resolvedFromCatalog = options?.resolveMagicBase?.(cleanedRawType)?.trim();
      if (resolvedFromCatalog !== undefined && resolvedFromCatalog.length > 0) {
        type = stripQualityPrefix(resolvedFromCatalog);
      }
    }
  }
  if (!isUnique && type !== undefined && type.length > 0) {
    throwIfUniqueOnlyBase(cleanedRawType ?? type, type);
  }
  return buildBasicSecurableQuery({
    name,
    type,
    ...(explicitRarity !== null && !isUnique ? { rarity: parsedRarity } : {}),
  });
}

export interface ItemPricerQueryOptions {
  readonly baseName: string;
  readonly ilvl: number;
  readonly fracturedOnly: boolean;
  readonly rarityOption?: "normal" | "magic" | "nonunique" | undefined;
  readonly excludeCorruptedAndMirrored?: boolean | undefined;
  readonly unrevealed?: number | UnrevealedFilterRange | undefined;
  readonly twiceCorrupted?: boolean | undefined;
  readonly stats?: readonly Trade2StatGroup[] | undefined;
}

const PROSPERO_COIN_NAMES: ReadonlySet<string> = new Set([
  "prospero's coin",
  "prospero coin",
  "普洛斯彼罗的硬币",
  "普洛斯彼羅的硬幣",
  "普罗斯佩罗的硬币",
  "普羅斯佩羅的硬幣",
]);

const FULL_CONVERSION_UNIQUE_PATTERNS: readonly RegExp[] = [
  /\bblueflame\s+bracers\b/i,
  /蓝焰护腕|藍焰護腕/,
  /\boriginal\s+sin\b/i,
  /原罪/,
];

function extractConversionPercent(mod: string): number | null {
  const lower = mod.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < mod.length) {
    const pctIdx = mod.indexOf("%", searchFrom);
    if (pctIdx < 0) {
      break;
    }
    if (pctIdx > 0) {
      let start = pctIdx - 1;
      let seenDot = false;
      let seenDigit = false;
      while (start >= 0) {
        const ch = mod.charCodeAt(start);
        if (ch >= 48 && ch <= 57) {
          seenDigit = true;
          start -= 1;
        } else if (ch === 46 && !seenDot) {
          seenDot = true;
          start -= 1;
        } else {
          break;
        }
      }
      if (seenDigit) {
        const nextPct = lower.indexOf("%", pctIdx + 1);
        const segment = nextPct >= 0 ? lower.slice(pctIdx + 1, nextPct) : lower.slice(pctIdx + 1);
        const trimmedSeg = segment.trimStart();
        const hasEn = trimmedSeg.startsWith("of ") && trimmedSeg.includes(" converted to");
        const hasZh =
          segment.includes("转化为") ||
          segment.includes("轉化為") ||
          segment.includes("转化為") ||
          segment.includes("轉化为");
        if (hasEn || hasZh) {
          const pct = Number(mod.slice(start + 1, pctIdx));
          if (Number.isFinite(pct)) {
            return pct;
          }
        }
      }
    }
    searchFrom = pctIdx + 1;
  }
  return null;
}

export function isProsperoCoinListing(listing: {
  readonly name: string;
  readonly baseType: string;
}): boolean {
  const baseLow = listing.baseType.trim().toLowerCase();
  const nameLow = listing.name.trim().toLowerCase();
  return PROSPERO_COIN_NAMES.has(baseLow) || PROSPERO_COIN_NAMES.has(nameLow);
}

/**
 * Detect Vaal-corrupted conversion uniques whose conversion roll degraded below 100%
 * (e.g. 82–85% degraded `Blueflame Bracers` baiting the top of price-sorted results).
 */
export function isDegradedCorruptedConversionUnique(listing: {
  readonly name: string;
  readonly rarity: string;
  readonly corrupted: boolean;
  readonly mods: readonly string[];
}): boolean {
  if (!listing.corrupted) {
    return false;
  }
  const rarityLow = listing.rarity.trim().toLowerCase();
  const isUnique =
    rarityLow === "unique" || rarityLow === "relic" || /传奇|傳奇/.test(listing.rarity);
  if (!isUnique && !FULL_CONVERSION_UNIQUE_PATTERNS.some((re) => re.test(listing.name))) {
    return false;
  }
  if (!FULL_CONVERSION_UNIQUE_PATTERNS.some((re) => re.test(listing.name))) {
    return false;
  }
  for (const mod of listing.mods) {
    const pct = extractConversionPercent(mod);
    if (pct !== null && pct > 0 && pct < 100) {
      return true;
    }
  }
  return false;
}

export function queryExplicitlyTargetsProspero(queryBody: Trade2QueryBody): boolean {
  const hay =
    `${queryBody.query.type ?? ""} ${queryBody.query.name ?? ""} ${queryBody.query.term ?? ""}`.toLowerCase();
  return (
    hay.includes("prospero") ||
    hay.includes("普洛斯彼") ||
    hay.includes("普罗斯佩") ||
    hay.includes("普羅斯佩")
  );
}

export function queryExplicitlyRequestsCorrupted(queryBody: Trade2QueryBody): boolean {
  const filters = isRecord(queryBody.query.filters) ? queryBody.query.filters : null;
  const misc = filters !== null && isRecord(filters.misc_filters) ? filters.misc_filters : null;
  const inner = misc !== null && isRecord(misc.filters) ? misc.filters : null;
  const corr = inner !== null && isRecord(inner.corrupted) ? inner.corrupted : null;
  const twice = inner !== null && isRecord(inner.twice_corrupted) ? inner.twice_corrupted : null;
  return corr?.option === "true" || twice?.option === "true";
}

export function isImpossibleNonUniqueVerisiumListing(listing: {
  readonly baseType: string;
  readonly rarity: string;
}): boolean {
  const rarityLow = listing.rarity.trim().toLowerCase();
  if (rarityLow === "unique" || rarityLow === "relic" || /传奇|傳奇/.test(listing.rarity)) {
    return false;
  }
  return detectUniqueOnlyVerisiumBase(listing.baseType) !== null;
}

const NON_UNIQUE_RARITY_OPTIONS: ReadonlySet<string> = new Set([
  "normal",
  "magic",
  "rare",
  "nonunique",
]);

/** Refuse raw/constructed non-unique Trade2 queries targeting Class-A unique-only Verisium bases. */
export function assertNotUniqueOnlyBaseQuery(queryBody: Trade2QueryBody): void {
  const typeVal = typeof queryBody.query.type === "string" ? queryBody.query.type.trim() : "";
  if (typeVal.length === 0) {
    return;
  }
  const filters = isRecord(queryBody.query.filters) ? queryBody.query.filters : null;
  const typeFilters =
    filters !== null && isRecord(filters.type_filters) ? filters.type_filters : null;
  const inner = typeFilters !== null && isRecord(typeFilters.filters) ? typeFilters.filters : null;
  const rarityObj = inner !== null && isRecord(inner.rarity) ? inner.rarity : null;
  const rarityOpt =
    typeof rarityObj?.option === "string" ? rarityObj.option.trim().toLowerCase() : "";
  if (NON_UNIQUE_RARITY_OPTIONS.has(rarityOpt)) {
    throwIfUniqueOnlyBase(typeVal);
  }
}

export function buildItemPricerQuery(options: ItemPricerQueryOptions): Trade2QueryBody {
  const cleanBase = stripQualityPrefix(options.baseName);
  if (options.rarityOption !== undefined) {
    throwIfUniqueOnlyBase(cleanBase);
  }
  const unrevealedRange = normalizeUnrevealedFilter(options.unrevealed);
  return lockSecurableQuery({
    query: {
      status: { option: TRADE2_LOCKED_STATUS },
      type: cleanBase,
      filters: {
        ...(options.rarityOption !== undefined
          ? {
              type_filters: {
                filters: {
                  rarity: { option: options.rarityOption },
                },
              },
            }
          : {}),
        misc_filters: {
          filters: {
            ilvl: { min: options.ilvl },
            ...(options.excludeCorruptedAndMirrored === true
              ? {
                  corrupted: { option: "false" },
                  mirrored: { option: "false" },
                }
              : {}),
            ...(options.fracturedOnly ? { fractured_item: { option: "true" } } : {}),
            ...(unrevealedRange !== undefined ? { unrevealed: unrevealedRange } : {}),
            ...(options.twiceCorrupted !== undefined
              ? { twice_corrupted: { option: options.twiceCorrupted ? "true" : "false" } }
              : {}),
          },
        },
      },
      stats: options.stats !== undefined ? [...options.stats] : [],
    },
    sort: { price: "asc" },
  });
}
