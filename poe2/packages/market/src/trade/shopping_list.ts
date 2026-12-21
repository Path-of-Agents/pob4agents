// SPDX-License-Identifier: GPL-3.0-only
import { roundDecimals as roundTo } from "@pob4agents/core";
import { detectUniqueOnlyVerisiumBase, formatUniqueOnlyBaseMessage } from "@pob4agents/game-data";
import type { Trade2Currency, Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import {
  type CxPriceBook,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  resolveCxCanonicalKey,
} from "../prices/cx_valuation.js";
import {
  buildWeightedQueryFromGradients,
  type GradDimEntry,
  type LoadBearingSlotReport,
  type SlotBuildContext,
  type TradeFocusMode,
} from "./grad_mapper.js";
import { applyTradeFilters, buildTrade2Shortlink, lockSecurableQuery } from "./securable.js";
import {
  aggregateConsumables,
  type StrippedItemConsumables,
  stripConsumablesFromItemRaw,
} from "./strip_consumables.js";

export interface ShoppingItemInput {
  readonly slot: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly baseType: string;
  readonly rarity: "Normal" | "Magic" | "Rare" | "Unique";
  readonly rawText: string;
  readonly category?: string | undefined;
  readonly levelReq?: number | undefined;
  readonly currentEquipmentDefences?: SlotBuildContext["currentEquipmentDefences"];
  readonly loadBearing?: LoadBearingSlotReport | undefined;
  readonly cachedPriceEx?: number | undefined;
  readonly cachedPriceSource?: "cache" | "poe_ninja_l0" | undefined;
}

export interface ShoppingGemInput {
  readonly name: string;
  readonly isSupport: boolean;
  readonly level: number;
  readonly levelReq?: number | undefined;
  readonly quality?: number | undefined;
  readonly isLineage?: boolean | undefined;
}

export interface ShoppingLocalizationMap {
  readonly uniqueToLocal?: Readonly<Record<string, string>> | undefined;
  readonly baseToLocal?: Readonly<Record<string, string>> | undefined;
}

export interface ShoppingListInput {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly items: readonly ShoppingItemInput[];
  readonly gems?: readonly ShoppingGemInput[] | undefined;
  readonly gradients: Readonly<Record<string, GradDimEntry>>;
  readonly buildContext: {
    readonly isMinion?: boolean | undefined;
    readonly isSpell?: boolean | undefined;
    readonly isAttack?: boolean | undefined;
    readonly skillTags?: readonly string[] | undefined;
    readonly damageShares?: SlotBuildContext["damageShares"];
    readonly overcapSlack?: SlotBuildContext["overcapSlack"];
  };
  readonly priceBook?: CxPriceBook | undefined;
  readonly localization?: ShoppingLocalizationMap | undefined;
  readonly socketBoundNames?: ReadonlySet<string> | undefined;
  readonly instillRecipes?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly maxLevel?: number | undefined;
  readonly currency?: Trade2Currency | undefined;
  readonly budget?: number | undefined;
  readonly focus?: TradeFocusMode | undefined;
  readonly overcapBufferPct?: number | undefined;
}

export interface ShoppingListItemEntry {
  readonly slot: string;
  readonly name: string;
  readonly baseType: string;
  readonly rarity: string;
  readonly queryKind: "unique_exact" | "rare_weighted";
  readonly queryPayload: Trade2QueryBody;
  readonly tradeUrl: string;
  readonly loadBearingTags: readonly string[];
  readonly strippedRunes: readonly string[];
  readonly preservedBoundRunes: readonly string[];
  readonly strippedAnointNotable: string | null;
  readonly lockedAnointNotable: string | null;
  readonly levelExceedsMaxLevel: boolean;
}

export interface ShoppingConsumableRow {
  readonly kind: "socketable" | "anoint_emotion" | "currency";
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceEx: number | null;
  readonly totalPriceEx: number | null;
  readonly tradeUrl: string;
}

export interface ShoppingGemAlert {
  readonly name: string;
  readonly isSupport: boolean;
  readonly level: number;
  readonly levelReq: number;
  readonly note: string;
}

export interface ShoppingMissingTranslation {
  readonly slot: string;
  readonly kind: "unique" | "base";
  readonly englishName: string;
  readonly realm: Trade2Realm;
}

export interface ShoppingListResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly tier: "L0";
  readonly searchApiCalls: 0;
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly currency: Trade2Currency;
  readonly economyBasis: "intl_cx_live" | "intl_cx_reference" | "offline_baseline";
  readonly maxLevel: number | null;
  readonly items: readonly ShoppingListItemEntry[];
  readonly consumables: readonly ShoppingConsumableRow[];
  readonly gemLevelAlerts: readonly ShoppingGemAlert[];
  readonly missingTranslations: readonly ShoppingMissingTranslation[];
  readonly warnings: readonly string[];
}

export interface PricedUniqueSlotEntry {
  readonly slot: string;
  readonly name: string;
  readonly baseType: string;
  readonly priceEx: number;
  readonly priceDisplay: number;
  readonly source: "cache" | "poe_ninja_l0";
  readonly tradeUrl: string;
}

export interface AppraiseReportResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly tier: "L0";
  readonly searchApiCalls: 0;
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly displayCurrency: Trade2Currency;
  readonly economyBasis: "intl_cx_live" | "intl_cx_reference" | "offline_baseline";
  readonly consumablesTotalEx: number;
  readonly consumablesTotalDisplay: number;
  readonly uniquesKnownTotalEx: number;
  readonly uniquesKnownTotalDisplay: number;
  readonly pricedUniqueSlots: readonly PricedUniqueSlotEntry[];
  readonly unpricedUniqueSlots: readonly {
    readonly slot: string;
    readonly name: string;
    readonly tradeUrl: string;
    readonly status: "unpriced_use_l0_link";
  }[];
  readonly uniquePricingNote: string;
  readonly rareSlotLinks: readonly {
    readonly slot: string;
    readonly tradeUrl: string;
    readonly loadBearingTags: readonly string[];
  }[];
  readonly consumables: readonly ShoppingConsumableRow[];
  readonly missingTranslations: readonly ShoppingMissingTranslation[];
  readonly warnings: readonly string[];
}

function convertExToCurrency(
  amountEx: number,
  currency: Trade2Currency,
  priceBook?: CxPriceBook | undefined,
): number {
  if (currency === "exalted") {
    return roundTo(amountEx, 2);
  }
  if (currency === "chaos") {
    const rate = priceBook?.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX;
    return roundTo(amountEx / Math.max(0.0001, rate), 2);
  }
  const divRate = priceBook?.divineRateEx ?? DEFAULT_DIVINE_RATE_EX;
  return roundTo(amountEx / Math.max(0.0001, divRate), 3);
}

/**
 * Extract the clean unique item title (e.g. `"Hoghunt"` instead of `"Hoghunt, Runemastered Felled Greatclub"`).
 */
export function extractCleanUniqueName(item: {
  readonly name: string;
  readonly title?: string | undefined;
  readonly baseType: string;
  readonly rarity: string;
  readonly rawText?: string | undefined;
}): string {
  const rawName = item.name.trim();
  if (item.rarity.trim().toLowerCase() !== "unique") {
    return rawName;
  }
  const base = item.baseType.trim();
  const stripTrailingBase = (text: string): string => {
    const trimmed = text.trim();
    if (base.length === 0) {
      return trimmed;
    }
    const suffix = `, ${base}`;
    if (trimmed.length > suffix.length && trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
      return trimmed.slice(0, trimmed.length - suffix.length).trim();
    }
    return trimmed;
  };

  if (item.title !== undefined && item.title.trim().length > 0) {
    return stripTrailingBase(item.title);
  }
  if (item.rawText !== undefined && item.rawText.trim().length > 0) {
    const lines = item.rawText
      .replaceAll("\r\n", "\n")
      .replaceAll("\r", "\n")
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    const rarIdx = lines.findIndex((ln) => /^Rarity:\s*UNIQUE\b/i.test(ln));
    if (rarIdx >= 0 && lines[rarIdx + 1] !== undefined) {
      const titleLine = lines[rarIdx + 1] ?? "";
      if (titleLine.length > 0 && titleLine.toLowerCase() !== base.toLowerCase()) {
        return stripTrailingBase(titleLine);
      }
    }
  }
  return stripTrailingBase(rawName);
}

function lookupPriceEx(name: string, priceBook?: CxPriceBook | undefined): number | null {
  if (priceBook === undefined) {
    return null;
  }
  const trimmed = name.trim();
  const key = resolveCxCanonicalKey(trimmed);
  const direct = priceBook.pricesByKey[key];
  if (direct !== undefined && direct > 0) {
    return direct;
  }
  const distKey = resolveCxCanonicalKey(`distilled_${trimmed}`);
  const distHit = priceBook.pricesByKey[distKey];
  if (distHit !== undefined && distHit > 0) {
    return distHit;
  }
  if (/^liquid\s+/i.test(trimmed)) {
    const swapped = resolveCxCanonicalKey(trimmed.replace(/^liquid\s+/i, "distilled "));
    const swappedHit = priceBook.pricesByKey[swapped];
    if (swappedHit !== undefined && swappedHit > 0) {
      return swappedHit;
    }
  }
  return null;
}

function determineEconomyBasis(
  realm: Trade2Realm,
  priceBook?: CxPriceBook | undefined,
): "intl_cx_live" | "intl_cx_reference" | "offline_baseline" {
  if (priceBook === undefined || priceBook.sourceSummary === "offline_baseline") {
    return "offline_baseline";
  }
  return realm === "intl" ? "intl_cx_live" : "intl_cx_reference";
}

function localizeTermWithFallback(
  enName: string,
  kind: "unique" | "base",
  slot: string,
  realm: Trade2Realm,
  map: Readonly<Record<string, string>> | undefined,
  missing: ShoppingMissingTranslation[],
): string {
  if (realm === "intl" || enName.trim().length === 0) {
    return enName;
  }
  const hit = map?.[enName];
  if (hit !== undefined && hit.trim().length > 0) {
    return hit;
  }
  missing.push({ slot, kind, englishName: enName, realm });
  return enName;
}

function buildShoppingItemEntry(
  item: ShoppingItemInput,
  input: ShoppingListInput,
  currency: Trade2Currency,
  missingTranslations: ShoppingMissingTranslation[],
  warnings: string[],
): { readonly entry: ShoppingListItemEntry; readonly stripped: StrippedItemConsumables } {
  const stripped = stripConsumablesFromItemRaw(item.rawText, {
    slot: item.slot,
    socketBoundNames: input.socketBoundNames,
    instillRecipes: input.instillRecipes,
  });

  const cleanName = extractCleanUniqueName(item);
  let queryPayload: Trade2QueryBody;
  let queryKind: "unique_exact" | "rare_weighted";
  let loadBearingTags: readonly string[] = [];

  if (item.rarity === "Unique") {
    queryKind = "unique_exact";
    const localName = localizeTermWithFallback(
      cleanName,
      "unique",
      item.slot,
      input.realm,
      input.localization?.uniqueToLocal,
      missingTranslations,
    );
    const localBase = localizeTermWithFallback(
      item.baseType,
      "base",
      item.slot,
      input.realm,
      input.localization?.baseToLocal,
      missingTranslations,
    );
    queryPayload = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        name: localName,
        type: localBase,
        stats: [],
      },
      sort: { price: "asc" },
    });
  } else {
    queryKind = "rare_weighted";
    const uniqueOnlyHit = detectUniqueOnlyVerisiumBase(item.baseType);
    if (uniqueOnlyHit !== null) {
      warnings.push(
        `Slot '${item.slot}' (${cleanName}): ${formatUniqueOnlyBaseMessage(uniqueOnlyHit, { rarity: item.rarity })}`,
      );
    }
    const built = buildWeightedQueryFromGradients(
      input.gradients,
      {
        slot: item.slot,
        category: item.category,
        isMinion: input.buildContext.isMinion,
        isSpell: input.buildContext.isSpell,
        isAttack: input.buildContext.isAttack,
        skillTags: input.buildContext.skillTags,
        damageShares: input.buildContext.damageShares,
        overcapSlack: input.buildContext.overcapSlack,
        currentEquipmentDefences: item.currentEquipmentDefences,
        loadBearing: item.loadBearing,
      },
      {
        focus: input.focus,
        overcapBufferPct: input.overcapBufferPct,
      },
    );
    queryPayload = built.queryPayload;
    loadBearingTags = built.loadBearingConstraints;
  }

  const filtered = applyTradeFilters(queryPayload, {
    budget: input.budget,
    currency,
    maxLevel: input.maxLevel,
  });
  const link = buildTrade2Shortlink(input.realm, input.league, filtered, {
    format: queryKind === "unique_exact" ? "gzip_path" : "query_json",
  });
  const levelExceedsMaxLevel =
    input.maxLevel !== undefined && item.levelReq !== undefined && item.levelReq > input.maxLevel;

  return {
    stripped,
    entry: {
      slot: item.slot,
      name: cleanName,
      baseType: item.baseType,
      rarity: item.rarity,
      queryKind,
      queryPayload: link.queryPayload,
      tradeUrl: link.url,
      loadBearingTags,
      strippedRunes: stripped.strippedRunes,
      preservedBoundRunes: stripped.preservedBoundRunes,
      strippedAnointNotable: stripped.strippedAnointNotable,
      lockedAnointNotable: stripped.lockedAnointNotable,
      levelExceedsMaxLevel,
    },
  };
}

/**
 * `#22` L0 Zero-Quota Tri-Realm Shopping List (`0` Search API calls, `< 500ms`, hard-locked `securable`).
 */
export function buildShoppingList(input: ShoppingListInput): ShoppingListResult {
  const currency = input.currency ?? "exalted";
  const missingTranslations: ShoppingMissingTranslation[] = [];
  const warnings: string[] = [];
  const strippedAll: StrippedItemConsumables[] = [];
  const itemEntries: ShoppingListItemEntry[] = [];

  for (const item of input.items) {
    const built = buildShoppingItemEntry(item, input, currency, missingTranslations, warnings);
    strippedAll.push(built.stripped);
    itemEntries.push(built.entry);
  }

  const bucket = aggregateConsumables(strippedAll);
  const consumables: ShoppingConsumableRow[] = [];

  const pushConsumable = (
    kind: ShoppingConsumableRow["kind"],
    name: string,
    quantity: number,
  ): void => {
    if (quantity <= 0) {
      return;
    }
    const unitEx = lookupPriceEx(name, input.priceBook);
    const totalEx = unitEx !== null ? roundTo(unitEx * quantity, 2) : null;
    const q = applyTradeFilters(
      lockSecurableQuery({
        query: { status: { option: "securable" }, type: name, stats: [] },
        sort: { price: "asc" },
      }),
      { currency },
    );
    const link = buildTrade2Shortlink(input.realm, input.league, q, { format: "gzip_path" });
    consumables.push({
      kind,
      name,
      quantity,
      unitPriceEx: unitEx,
      totalPriceEx: totalEx,
      tradeUrl: link.url,
    });
  };

  for (const [name, qty] of Object.entries(bucket.socketables)) {
    pushConsumable("socketable", name, qty);
  }
  const mergedAnointEmotions = new Map<string, number>();
  for (const [emo, qty] of Object.entries(bucket.anointEmotions)) {
    const trimmed = emo.trim();
    const emoName = /^(?:distilled|liquid)\s+/i.test(trimmed) ? trimmed : `Distilled ${trimmed}`;
    mergedAnointEmotions.set(emoName, (mergedAnointEmotions.get(emoName) ?? 0) + qty);
  }
  for (const [emoName, qty] of mergedAnointEmotions) {
    pushConsumable("anoint_emotion", emoName, qty);
  }
  if (bucket.currency.artificersOrb > 0) {
    pushConsumable("currency", "Artificer's Orb", bucket.currency.artificersOrb);
  }
  if (bucket.currency.armourersScrap > 0) {
    pushConsumable("currency", "Armourer's Scrap", bucket.currency.armourersScrap);
  }
  if (bucket.currency.blacksmithsWhetstone > 0) {
    pushConsumable("currency", "Blacksmith's Whetstone", bucket.currency.blacksmithsWhetstone);
  }
  if (bucket.currency.arcanistsEtcher > 0) {
    pushConsumable("currency", "Arcanist's Etcher", bucket.currency.arcanistsEtcher);
  }

  const gemLevelAlerts: ShoppingGemAlert[] = [];
  if (input.maxLevel !== undefined) {
    for (const gem of input.gems ?? []) {
      const req = gem.levelReq ?? gem.level * 4;
      if (req > input.maxLevel) {
        gemLevelAlerts.push({
          name: gem.name,
          isSupport: gem.isSupport,
          level: gem.level,
          levelReq: req,
          note: `Requires Lv ${req} > --max-level ${input.maxLevel}; transition with lower-tier Uncut Gem.`,
        });
      }
    }
  }

  const economyBasis = determineEconomyBasis(input.realm, input.priceBook);
  if (economyBasis === "intl_cx_reference") {
    warnings.push(
      `Realm '${input.realm}' uses INTL GGG CDN CX ratios as relative reference (economyBasis: 'intl_cx_reference').`,
    );
  }

  return {
    ok: true,
    game: "poe2",
    tier: "L0",
    searchApiCalls: 0,
    realm: input.realm,
    league: input.league,
    currency,
    economyBasis,
    maxLevel: input.maxLevel ?? null,
    items: itemEntries,
    consumables,
    gemLevelAlerts,
    missingTranslations,
    warnings,
  };
}

/**
 * `#22` Tiered L0 Build Appraisal Report (`0` Search API calls — never full-build L1 scraping per E-02).
 */
export function buildAppraiseReport(input: ShoppingListInput): AppraiseReportResult {
  const list = buildShoppingList(input);
  const displayCurrency = input.currency ?? "exalted";

  let consumablesTotalEx = 0;
  for (const c of list.consumables) {
    if (c.totalPriceEx !== null && c.totalPriceEx > 0) {
      consumablesTotalEx += c.totalPriceEx;
    }
  }
  consumablesTotalEx = roundTo(consumablesTotalEx, 2);

  let uniquesKnownTotalEx = 0;
  const pricedUniqueSlots: PricedUniqueSlotEntry[] = [];
  const unpricedUniqueSlots: Array<{
    readonly slot: string;
    readonly name: string;
    readonly tradeUrl: string;
    readonly status: "unpriced_use_l0_link";
  }> = [];
  const rareSlotLinks: Array<{
    readonly slot: string;
    readonly tradeUrl: string;
    readonly loadBearingTags: readonly string[];
  }> = [];

  const cachedBySlot = new Map<
    string,
    { readonly priceEx: number; readonly source: "cache" | "poe_ninja_l0" }
  >();
  for (const rawItem of input.items) {
    if (rawItem.cachedPriceEx !== undefined && rawItem.cachedPriceEx > 0) {
      cachedBySlot.set(rawItem.slot, {
        priceEx: rawItem.cachedPriceEx,
        source: rawItem.cachedPriceSource ?? "cache",
      });
    }
  }

  for (const entry of list.items) {
    if (entry.queryKind === "unique_exact") {
      const cached = cachedBySlot.get(entry.slot);
      if (cached !== undefined) {
        uniquesKnownTotalEx += cached.priceEx;
        pricedUniqueSlots.push({
          slot: entry.slot,
          name: entry.name,
          baseType: entry.baseType,
          priceEx: roundTo(cached.priceEx, 2),
          priceDisplay: convertExToCurrency(cached.priceEx, displayCurrency, input.priceBook),
          source: cached.source,
          tradeUrl: entry.tradeUrl,
        });
      } else {
        unpricedUniqueSlots.push({
          slot: entry.slot,
          name: entry.name,
          tradeUrl: entry.tradeUrl,
          status: "unpriced_use_l0_link",
        });
      }
    } else {
      rareSlotLinks.push({
        slot: entry.slot,
        tradeUrl: entry.tradeUrl,
        loadBearingTags: entry.loadBearingTags,
      });
    }
  }
  uniquesKnownTotalEx = roundTo(uniquesKnownTotalEx, 2);

  const uniquePricingNote =
    unpricedUniqueSlots.length > 0
      ? `GGG CDN CX covers stackable currency/socketables/emotions only; ${unpricedUniqueSlots.length} unpriced unique(s) provide 1-click securable L0 trade links without burning Trade2 search quota.`
      : pricedUniqueSlots.length > 0
        ? `All ${pricedUniqueSlots.length} unique(s) priced via L0 cache/poe.ninja overview (0 Trade2 search API calls); GGG CDN CX covers stackable consumables.`
        : "No equipped uniques; GGG CDN CX covers stackable currency/socketables/emotions (0 Trade2 search API calls).";

  return {
    ok: true,
    game: "poe2",
    tier: "L0",
    searchApiCalls: 0,
    realm: list.realm,
    league: list.league,
    displayCurrency,
    economyBasis: list.economyBasis,
    consumablesTotalEx,
    consumablesTotalDisplay: convertExToCurrency(
      consumablesTotalEx,
      displayCurrency,
      input.priceBook,
    ),
    uniquesKnownTotalEx,
    uniquesKnownTotalDisplay: convertExToCurrency(
      uniquesKnownTotalEx,
      displayCurrency,
      input.priceBook,
    ),
    pricedUniqueSlots,
    unpricedUniqueSlots,
    uniquePricingNote,
    rareSlotLinks,
    consumables: list.consumables,
    missingTranslations: list.missingTranslations,
    warnings: list.warnings,
  };
}
