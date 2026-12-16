// SPDX-License-Identifier: GPL-3.0-only
import { boundLongTokens, readOptionalString, redactSecrets } from "@pob4agents/core";
import type {
  Trade2AuthTier,
  Trade2Currency,
  Trade2DegradedReason,
  Trade2PriceResult,
  Trade2QueryBody,
  Trade2Realm,
} from "@pob4agents/schema";
import type { CxPriceBook } from "../../market/cx_valuation.js";

import {
  type CompactListingRow,
  computeRobustPriceBand,
  type RobustPriceBand,
  tradeListingToPob2ItemText,
} from "./listings_valuation.js";
import {
  createTrade2Client,
  MAX_FETCH_BATCH_IDS,
  type Trade2Client,
  type Trade2LiveSearchOptions,
} from "./trade2_client.js";

export interface PriceSingleItemOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly queryBody: Trade2QueryBody;
  readonly currency?: Trade2Currency | undefined;
  readonly offline?: boolean | undefined;
  readonly priceBook?: CxPriceBook | undefined;
  readonly fetchLimit?: number | undefined;
  readonly client?: Trade2Client | undefined;
}

export interface PriceSingleItemResult extends Trade2PriceResult {
  readonly totalListings?: number | null | undefined;
  readonly band?: RobustPriceBand | undefined;
}

export interface EvaluatedCandidateItem {
  readonly id: string;
  readonly valid: boolean;
  readonly reason: string;
  readonly scoreDelta: number;
  readonly dpsPct: number | null;
  readonly ehpPct: number | null;
}

export interface RecommendForSlotOptions extends Trade2LiveSearchOptions {
  readonly slot: string;
  readonly limit?: number | undefined;
  readonly client?: Trade2Client | undefined;
  readonly evaluateItems?: (
    items: ReadonlyArray<{ readonly id: string; readonly itemText: string }>,
  ) => Promise<readonly EvaluatedCandidateItem[]> | undefined;
}

export interface RecommendedListingRow extends CompactListingRow {
  readonly rank: number;
  readonly valid: boolean;
  readonly scoreDelta: number;
  readonly dpsPct: number | null;
  readonly ehpPct: number | null;
}

export interface RecommendForSlotResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly tier: "L0" | "L1";
  readonly slot: string;
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly authFallback: boolean;
  readonly degradedReason?: Trade2DegradedReason | undefined;
  readonly total: number | null;
  readonly evaluated: number;
  readonly upgrades: number;
  readonly luaEvaluated: boolean;
  readonly searchUrl: string | null;
  readonly tradeUrl: string;
  readonly results: readonly RecommendedListingRow[];
  readonly byBase: readonly RecommendedListingRow[];
  readonly warnings: readonly string[];
}

/**
 * Unified single-item L1 pricer (`#21`, `#23` Buy-vs-Craft, and `#25` `tablet inspect --price`).
 * Hard-capped at `1 Search + 1 Fetch (<= 10 listings)` with same-account dedupe and bait trimming.
 */
export async function priceSingleItem(
  options: PriceSingleItemOptions,
): Promise<PriceSingleItemResult> {
  const client = options.client ?? createTrade2Client();
  const fetchLimit = Math.max(
    1,
    Math.min(MAX_FETCH_BATCH_IDS, options.fetchLimit ?? MAX_FETCH_BATCH_IDS),
  );
  const searchRes = await client.search({
    realm: options.realm,
    league: options.league,
    queryBody: options.queryBody,
    fetchLimit,
    offline: options.offline,
    priceBook: options.priceBook,
  });

  if (searchRes.tier === "L0") {
    return {
      tier: "L0",
      authTier: searchRes.authTier,
      authFallback: searchRes.authFallback,
      ...(searchRes.httpStatus !== undefined ? { httpStatus: searchRes.httpStatus } : {}),
      ...(searchRes.degradedReason !== undefined
        ? { degradedReason: searchRes.degradedReason }
        : {}),
      tradeUrl: searchRes.tradeUrl,
      note: searchRes.warnings[0] ?? "L0 Instant Buyout (securable) shortlink generated.",
    };
  }

  const band = computeRobustPriceBand(searchRes.listings);
  return {
    tier: "L1",
    authTier: searchRes.authTier,
    authFallback: searchRes.authFallback,
    ...(searchRes.httpStatus !== undefined ? { httpStatus: searchRes.httpStatus } : {}),
    ...(searchRes.degradedReason !== undefined ? { degradedReason: searchRes.degradedReason } : {}),
    tradeUrl: searchRes.searchUrl ?? searchRes.tradeUrl,
    currency: options.currency ?? "exalted",
    ...(band.floorEx !== null ? { minPrice: band.floorEx } : {}),
    ...(band.medianEx !== null ? { medianPrice: band.medianEx } : {}),
    sampleCount: band.sampleCount,
    ...(searchRes.queryId !== null ? { totalListings: searchRes.total } : {}),
    note: `L1 securable pricing from ${band.distinctAccounts} distinct account(s).`,
    band,
  };
}

/**
 * `#21` Live slot upgrade recommender (`trade recommend`) supporting both Auth L1 and Guest L1
 * with optional PoB2 engine evaluation callback (`trade_eval_items`) + per-base best summary.
 */
export async function recommendForSlot(
  options: RecommendForSlotOptions,
): Promise<RecommendForSlotResult> {
  const client = options.client ?? createTrade2Client();
  const searchRes = await client.search(options);
  const limit = Math.max(1, Math.min(20, options.limit ?? 5));

  if (searchRes.tier === "L0" || searchRes.listings.length === 0) {
    return {
      ok: true,
      game: "poe2",
      tier: searchRes.tier,
      slot: options.slot,
      realm: options.realm,
      league: options.league,
      authTier: searchRes.authTier,
      authFallback: searchRes.authFallback,
      ...(searchRes.degradedReason !== undefined
        ? { degradedReason: searchRes.degradedReason }
        : {}),
      total: searchRes.total,
      evaluated: 0,
      upgrades: 0,
      luaEvaluated: false,
      searchUrl: searchRes.searchUrl,
      tradeUrl: searchRes.tradeUrl,
      results: [],
      byBase: [],
      warnings: searchRes.warnings,
    };
  }

  const rawById = new Map<string, Record<string, unknown>>();
  for (const raw of searchRes.rawEntries) {
    const id = readOptionalString(raw, "id");
    if (id !== undefined) {
      rawById.set(id, raw);
    }
  }

  const evalMap = new Map<string, EvaluatedCandidateItem>();
  const evalWarnings: string[] = [];
  if (options.evaluateItems === undefined) {
    evalWarnings.push(
      "PoB2 engine evaluation (trade_eval_items) was skipped because no live daemon build is available; DPS/EHP deltas were not calculated.",
    );
  } else {
    const payload = searchRes.listings.map((row) => ({
      id: row.id,
      itemText: tradeListingToPob2ItemText(rawById.get(row.id) ?? {}),
    }));
    try {
      const evalResults = await options.evaluateItems(payload);
      if (evalResults !== undefined) {
        for (const ev of evalResults) {
          evalMap.set(ev.id, ev);
        }
      }
      if (evalMap.size === 0) {
        evalWarnings.push(
          "PoB2 engine evaluation (trade_eval_items) returned 0 results; DPS/EHP deltas were not calculated.",
        );
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const clean = boundLongTokens(
        redactSecrets(raw)
          .replace(/[\r\n\u2028\u2029]+/g, " ")
          .trim(),
      );
      const detail = clean.length > 240 ? `${clean.slice(0, 237)}...` : clean;
      evalWarnings.push(
        `PoB2 engine evaluation (trade_eval_items) failed (${detail}); DPS/EHP deltas were not calculated.`,
      );
    }
  }

  const luaEvaluated = evalMap.size > 0;
  if (!luaEvaluated) {
    const unverifiedRows: RecommendedListingRow[] = searchRes.listings
      .slice(0, limit)
      .map((row, idx) => ({
        ...row,
        rank: idx + 1,
        valid: false,
        scoreDelta: 0,
        dpsPct: null,
        ehpPct: null,
      }));
    return {
      ok: true,
      game: "poe2",
      tier: "L1",
      slot: options.slot,
      realm: options.realm,
      league: options.league,
      authTier: searchRes.authTier,
      authFallback: searchRes.authFallback,
      ...(searchRes.degradedReason !== undefined
        ? { degradedReason: searchRes.degradedReason }
        : {}),
      total: searchRes.total,
      evaluated: 0,
      upgrades: 0,
      luaEvaluated: false,
      searchUrl: searchRes.searchUrl,
      tradeUrl: searchRes.tradeUrl,
      results: unverifiedRows,
      byBase: [],
      warnings: [...searchRes.warnings, ...evalWarnings],
    };
  }

  const combined: RecommendedListingRow[] = searchRes.listings.map((row, idx) => {
    const ev = evalMap.get(row.id);
    return {
      ...row,
      rank: idx + 1,
      valid: ev !== undefined ? ev.valid : false,
      scoreDelta: ev !== undefined ? ev.scoreDelta : 0,
      dpsPct: ev !== undefined ? ev.dpsPct : null,
      ehpPct: ev !== undefined ? ev.ehpPct : null,
    };
  });

  const usable = combined.filter((r) => r.valid).sort((a, b) => b.scoreDelta - a.scoreDelta);
  const upgrades = usable.filter((r) => r.scoreDelta > 0);
  const rankedResults: RecommendedListingRow[] = (upgrades.length > 0 ? upgrades : usable)
    .slice(0, limit)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));
  const bestByBase = new Map<string, RecommendedListingRow>();
  for (const row of usable) {
    if (row.baseType.length === 0) {
      continue;
    }
    const prev = bestByBase.get(row.baseType);
    if (prev === undefined || row.scoreDelta > prev.scoreDelta) {
      bestByBase.set(row.baseType, row);
    }
  }
  const byBase = [...bestByBase.values()]
    .sort((a, b) => b.scoreDelta - a.scoreDelta)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));

  return {
    ok: true,
    game: "poe2",
    tier: "L1",
    slot: options.slot,
    realm: options.realm,
    league: options.league,
    authTier: searchRes.authTier,
    authFallback: searchRes.authFallback,
    ...(searchRes.degradedReason !== undefined ? { degradedReason: searchRes.degradedReason } : {}),
    total: searchRes.total,
    evaluated: evalMap.size,
    upgrades: upgrades.length,
    luaEvaluated: true,
    searchUrl: searchRes.searchUrl,
    tradeUrl: searchRes.tradeUrl,
    results: rankedResults,
    byBase,
    warnings: [...searchRes.warnings, ...evalWarnings],
  };
}
