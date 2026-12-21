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

export interface BasicSecurableQueryOptions {
  readonly slot?: string | undefined;
  readonly category?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly rarity?: NonUniqueTradeRarityOption | undefined;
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
  const trimmedType = options.type?.trim();
  if (options.rarity !== undefined && trimmedType !== undefined && trimmedType.length > 0) {
    throwIfUniqueOnlyBase(trimmedType);
  }
  if (options.name !== undefined && options.name.trim().length > 0) {
    queryObj.name = options.name.trim();
  }
  if (trimmedType !== undefined && trimmedType.length > 0) {
    queryObj.type = trimmedType;
  }
  if (category !== undefined || options.rarity !== undefined) {
    queryObj.filters = {
      type_filters: {
        filters: {
          ...(category !== undefined ? { category: { option: category } } : {}),
          ...(options.rarity !== undefined ? { rarity: { option: options.rarity } } : {}),
        },
      },
    };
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
  let type = rawType;
  if (parsedRarity === "magic" && rawType !== undefined && rawType.length > 0) {
    // Check Verisium Magic extraction BEFORE catalog lookup so a shorter non-Verisium tail
    // in `zhToBase`/`enBases` can never strip a `Runemastered`/`Runeforged`/`符文师匠`/`符煉` prefix.
    const extractedVerisium = extractVerisiumMagicBase(rawType);
    if (extractedVerisium !== null) {
      type = extractedVerisium;
    } else {
      const resolvedFromCatalog = options?.resolveMagicBase?.(rawType)?.trim();
      if (resolvedFromCatalog !== undefined && resolvedFromCatalog.length > 0) {
        type = resolvedFromCatalog;
      }
    }
  }
  if (!isUnique && type !== undefined && type.length > 0) {
    throwIfUniqueOnlyBase(rawType ?? type, type);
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
  readonly stats?: readonly Trade2StatGroup[] | undefined;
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
  if (options.rarityOption !== undefined) {
    throwIfUniqueOnlyBase(options.baseName);
  }
  return lockSecurableQuery({
    query: {
      status: { option: TRADE2_LOCKED_STATUS },
      type: options.baseName,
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
          },
        },
      },
      stats: options.stats !== undefined ? [...options.stats] : [],
    },
    sort: { price: "asc" },
  });
}
