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
import type { CxPriceBook } from "../../prices/cx_valuation.js";

import {
  classifyTradeListingEmotionConflict,
  type TradeListingEmotionConflict,
} from "../emotion_conflict.js";
import {
  assertNotUniqueOnlyBaseQuery,
  isImpossibleNonUniqueVerisiumListing,
} from "../query_builders.js";
import { buildStrictAndRelaxedLinks } from "../relax_link.js";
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

export interface DarknessTradeGuardrailOptions {
  readonly active: boolean;
  readonly includeRage?: boolean | undefined;
  readonly currentStr?: number | null | undefined;
}

export interface RecommendForSlotOptions extends Trade2LiveSearchOptions {
  readonly slot: string;
  readonly limit?: number | undefined;
  readonly client?: Trade2Client | undefined;
  readonly darknessGuardrail?: DarknessTradeGuardrailOptions | undefined;
  readonly evaluateItems?: (
    items: ReadonlyArray<{ readonly id: string; readonly itemText: string }>,
  ) => Promise<readonly EvaluatedCandidateItem[]> | undefined;
}

export interface RecommendedListingRow extends CompactListingRow {
  readonly rank: number;
  readonly valid: boolean;
  readonly simulated: boolean;
  readonly statusLabel?: string | undefined;
  readonly scoreDelta: number;
  readonly dpsPct: number | null;
  readonly ehpPct: number | null;
  readonly emotionConflict?: TradeListingEmotionConflict | undefined;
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
  readonly queryPayload: Trade2QueryBody;
  readonly strictTradeUrl: string;
  readonly relaxedTradeUrl: string | null;
  readonly relaxedWithdrawn?: boolean | undefined;
  readonly relaxedSummary: readonly string[];
  readonly results: readonly RecommendedListingRow[];
  readonly byBase: readonly RecommendedListingRow[];
  readonly warnings: readonly string[];
}

function isLowQualityZeroModJunkListing(row: CompactListingRow): boolean {
  const rarityLow = row.rarity.trim().toLowerCase();
  return (rarityLow === "normal" || rarityLow === "white") && row.mods.length === 0;
}

/**
 * Unified single-item L1 pricer (`#21`, `#23` Buy-vs-Craft, and `#25` `tablet inspect --price`).
 * Hard-capped at `1 Search + 1 Fetch (<= 10 listings)` with same-account dedupe and bait trimming.
 */
export async function priceSingleItem(
  options: PriceSingleItemOptions,
): Promise<PriceSingleItemResult> {
  assertNotUniqueOnlyBaseQuery(options.queryBody);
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

  const validListings = searchRes.listings.filter(
    (row) => !isImpossibleNonUniqueVerisiumListing(row),
  );
  const band = computeRobustPriceBand(validListings);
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

function collectListingEmotionConflicts(
  listings: readonly CompactListingRow[],
  rawById: ReadonlyMap<string, Record<string, unknown>>,
  darknessGuard: DarknessTradeGuardrailOptions | null,
): Map<string, TradeListingEmotionConflict> {
  const conflictById = new Map<string, TradeListingEmotionConflict>();
  if (darknessGuard === null) {
    return conflictById;
  }
  for (const row of listings) {
    const itemText = tradeListingToPob2ItemText(rawById.get(row.id) ?? {});
    const hit = classifyTradeListingEmotionConflict(itemText, darknessGuard.currentStr);
    if (hit !== null) {
      conflictById.set(row.id, hit);
    }
  }
  return conflictById;
}

function rankEvaluatedListings(
  listings: readonly CompactListingRow[],
  evalMap: ReadonlyMap<string, EvaluatedCandidateItem>,
  conflictById: ReadonlyMap<string, TradeListingEmotionConflict>,
  limit: number,
  darknessGuard: DarknessTradeGuardrailOptions | null,
): {
  readonly rankedResults: readonly RecommendedListingRow[];
  readonly byBase: readonly RecommendedListingRow[];
  readonly upgradesCount: number;
  readonly conflictWarning: string | null;
} {
  const combined: RecommendedListingRow[] = listings.map((row, idx) => {
    const ev = evalMap.get(row.id);
    const ec = conflictById.get(row.id);
    const simulated = ev !== undefined;
    return {
      ...row,
      rank: idx + 1,
      valid: simulated ? ev.valid : false,
      simulated,
      ...(!simulated ? { statusLabel: "搜索命中（未试穿）" } : {}),
      scoreDelta: simulated ? ev.scoreDelta : 0,
      dpsPct: simulated ? ev.dpsPct : null,
      ehpPct: simulated ? ev.ehpPct : null,
      ...(ec !== undefined ? { emotionConflict: ec } : {}),
    };
  });
  const demoteConflict = darknessGuard !== null && darknessGuard.includeRage !== true;
  const sortRows = (a: RecommendedListingRow, b: RecommendedListingRow): number => {
    if (demoteConflict) {
      const ca = a.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
      const cb = b.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
      if (ca !== cb) {
        return ca - cb;
      }
    }
    return b.scoreDelta - a.scoreDelta;
  };
  const usable = combined.filter((r) => r.simulated && r.valid).sort(sortRows);
  const unsimulated = combined.filter((r) => !r.simulated);
  const upgrades = usable.filter((r) => r.scoreDelta > 0);
  const primaryEvaluated = upgrades.length > 0 ? upgrades : usable;
  const rankedResults: RecommendedListingRow[] = [...primaryEvaluated, ...unsimulated]
    .slice(0, limit)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));
  const conflictCount = rankedResults.filter(
    (r) => r.emotionConflict?.kind === "darkness_rage_conflict",
  ).length;
  const conflictWarning =
    conflictCount > 0
      ? `Darkness build guardrail: ${conflictCount} candidate listing(s) grant Rage and conflict with Darkness (${demoteConflict ? "demoted below clean upgrades; pass --include-rage to disable demotion" : "tagged with [Darkness Conflict]"}).`
      : null;
  const bestByBase = new Map<string, RecommendedListingRow>();
  for (const row of usable) {
    if (row.baseType.length === 0) {
      continue;
    }
    const prev = bestByBase.get(row.baseType);
    if (prev === undefined || sortRows(row, prev) < 0) {
      bestByBase.set(row.baseType, row);
    }
  }
  const byBase = [...bestByBase.values()]
    .sort(sortRows)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));
  return { rankedResults, byBase, upgradesCount: upgrades.length, conflictWarning };
}

function buildUnverifiedListingRows(
  listings: readonly CompactListingRow[],
  conflictById: ReadonlyMap<string, TradeListingEmotionConflict>,
  limit: number,
  darknessGuard: DarknessTradeGuardrailOptions | null,
): { readonly rows: readonly RecommendedListingRow[]; readonly conflictWarning: string | null } {
  const demoteConflict = darknessGuard !== null && darknessGuard.includeRage !== true;
  const rawRows: RecommendedListingRow[] = listings.map((row, idx) => {
    const ec = conflictById.get(row.id);
    return {
      ...row,
      rank: idx + 1,
      valid: false,
      simulated: false,
      statusLabel: "搜索命中（未试穿）",
      scoreDelta: 0,
      dpsPct: null,
      ehpPct: null,
      ...(ec !== undefined ? { emotionConflict: ec } : {}),
    };
  });
  if (demoteConflict) {
    rawRows.sort((a, b) => {
      const ca = a.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
      const cb = b.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
      return ca !== cb ? ca - cb : a.rank - b.rank;
    });
  }
  const conflictCount = rawRows.filter(
    (r) => r.emotionConflict?.kind === "darkness_rage_conflict",
  ).length;
  const conflictWarning =
    conflictCount > 0
      ? `Darkness build guardrail: ${conflictCount} candidate listing(s) grant Rage and conflict with Darkness (${demoteConflict ? "demoted below clean listings; pass --include-rage to disable demotion" : "tagged with [Darkness Conflict]"}).`
      : null;
  return {
    rows: rawRows.slice(0, limit).map((row, idx) => ({ ...row, rank: idx + 1 })),
    conflictWarning,
  };
}

function filterEligibleRecommendListings(listings: readonly CompactListingRow[]): {
  readonly eligibleListings: readonly CompactListingRow[];
  readonly warnings: readonly string[];
} {
  const eligibleListings: CompactListingRow[] = [];
  const filteredUniqueOnlyBases: string[] = [];
  let filteredLowQualityJunk = 0;
  for (const row of listings) {
    if (isImpossibleNonUniqueVerisiumListing(row)) {
      filteredUniqueOnlyBases.push(row.baseType);
      continue;
    }
    if (isLowQualityZeroModJunkListing(row)) {
      filteredLowQualityJunk += 1;
      continue;
    }
    eligibleListings.push(row);
  }
  const warnings: string[] = [];
  if (filteredUniqueOnlyBases.length > 0) {
    warnings.push(
      `Filtered ${filteredUniqueOnlyBases.length} impossible non-unique Verisium unique-only upgrade base listing(s) (${[...new Set(filteredUniqueOnlyBases)].join(", ")}); unique-rarity items on these bases remain allowed.`,
    );
  }
  if (filteredLowQualityJunk > 0) {
    warnings.push(
      `Filtered ${filteredLowQualityJunk} low-quality 0-mod Normal/White listing(s) from upgrade recommendations.`,
    );
  }
  return { eligibleListings, warnings };
}

async function runRecommendItemEvaluation(
  eligibleListings: readonly CompactListingRow[],
  rawById: ReadonlyMap<string, Record<string, unknown>>,
  evaluateItems: RecommendForSlotOptions["evaluateItems"],
  baseWarnings: readonly string[],
): Promise<{
  readonly evalMap: ReadonlyMap<string, EvaluatedCandidateItem>;
  readonly evalWarnings: string[];
}> {
  const evalMap = new Map<string, EvaluatedCandidateItem>();
  const evalWarnings: string[] = [...baseWarnings];
  if (evaluateItems === undefined) {
    evalWarnings.push(
      "PoB2 engine evaluation (trade_eval_items) was skipped because no live daemon build is available; DPS/EHP deltas were not calculated.",
    );
    return { evalMap, evalWarnings };
  }
  const payload = eligibleListings.map((row) => ({
    id: row.id,
    itemText: tradeListingToPob2ItemText(rawById.get(row.id) ?? {}),
  }));
  try {
    const evalResults = await evaluateItems(payload);
    if (evalResults !== undefined) {
      for (const ev of evalResults) {
        evalMap.set(ev.id, ev);
      }
    }
    if (evalMap.size === 0) {
      evalWarnings.push(
        "PoB2 engine evaluation (trade_eval_items) returned 0 results; DPS/EHP deltas were not calculated.",
      );
    } else if (evalMap.size < eligibleListings.length) {
      const missingCount = eligibleListings.length - evalMap.size;
      evalWarnings.push(
        `PoB2 engine evaluation (trade_eval_items) returned partial results (${evalMap.size}/${eligibleListings.length}); ${missingCount} listing(s) were not simulated and are labeled '搜索命中（未试穿）'.`,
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
  return { evalMap, evalWarnings };
}

/**
 * `#21` Live slot upgrade recommender (`trade recommend`) supporting both Auth L1 and Guest L1
 * with optional PoB2 engine evaluation callback (`trade_eval_items`) + per-base best summary.
 */
export async function recommendForSlot(
  options: RecommendForSlotOptions,
): Promise<RecommendForSlotResult> {
  const client = options.client ?? createTrade2Client();
  const dualLinks = buildStrictAndRelaxedLinks(options.realm, options.league, options.queryBody);
  const relaxWithdrawnWarnings =
    dualLinks.relaxedWithdrawn === true
      ? [
          `[relax-link-withdrawn] Relaxed Trade2 shortlink was withdrawn because hard 'and' constraints could not be verified (${dualLinks.relaxedWithdrawnReason ?? "verification failed"}); use Strict Link instead.`,
        ]
      : [];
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
      queryPayload: searchRes.queryPayload,
      strictTradeUrl: dualLinks.strictUrl,
      relaxedTradeUrl: dualLinks.relaxedUrl,
      ...(dualLinks.relaxedWithdrawn === true ? { relaxedWithdrawn: true } : {}),
      relaxedSummary: dualLinks.relaxedSummary,
      results: [],
      byBase: [],
      warnings: [...searchRes.warnings, ...relaxWithdrawnWarnings],
    };
  }

  const { eligibleListings, warnings: uniqueOnlyFilterWarnings } = filterEligibleRecommendListings(
    searchRes.listings,
  );

  if (eligibleListings.length === 0) {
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
      queryPayload: searchRes.queryPayload,
      strictTradeUrl: dualLinks.strictUrl,
      relaxedTradeUrl: dualLinks.relaxedUrl,
      ...(dualLinks.relaxedWithdrawn === true ? { relaxedWithdrawn: true } : {}),
      relaxedSummary: dualLinks.relaxedSummary,
      results: [],
      byBase: [],
      warnings: [...searchRes.warnings, ...relaxWithdrawnWarnings, ...uniqueOnlyFilterWarnings],
    };
  }

  const rawById = new Map<string, Record<string, unknown>>();
  for (const raw of searchRes.rawEntries) {
    const id = readOptionalString(raw, "id");
    if (id !== undefined) {
      rawById.set(id, raw);
    }
  }

  const { evalMap, evalWarnings } = await runRecommendItemEvaluation(
    eligibleListings,
    rawById,
    options.evaluateItems,
    uniqueOnlyFilterWarnings,
  );

  const darknessGuard =
    options.darknessGuardrail?.active === true ? options.darknessGuardrail : null;
  const conflictById = collectListingEmotionConflicts(eligibleListings, rawById, darknessGuard);

  const luaEvaluated = evalMap.size > 0;
  if (!luaEvaluated) {
    const { rows: unverifiedRows, conflictWarning } = buildUnverifiedListingRows(
      eligibleListings,
      conflictById,
      limit,
      darknessGuard,
    );
    if (conflictWarning !== null) {
      evalWarnings.push(conflictWarning);
    }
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
      queryPayload: searchRes.queryPayload,
      strictTradeUrl: dualLinks.strictUrl,
      relaxedTradeUrl: dualLinks.relaxedUrl,
      ...(dualLinks.relaxedWithdrawn === true ? { relaxedWithdrawn: true } : {}),
      relaxedSummary: dualLinks.relaxedSummary,
      results: unverifiedRows,
      byBase: [],
      warnings: [...searchRes.warnings, ...relaxWithdrawnWarnings, ...evalWarnings],
    };
  }

  const { rankedResults, byBase, upgradesCount, conflictWarning } = rankEvaluatedListings(
    eligibleListings,
    evalMap,
    conflictById,
    limit,
    darknessGuard,
  );
  if (conflictWarning !== null) {
    evalWarnings.push(conflictWarning);
  }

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
    upgrades: upgradesCount,
    luaEvaluated: true,
    searchUrl: searchRes.searchUrl,
    tradeUrl: searchRes.tradeUrl,
    queryPayload: searchRes.queryPayload,
    strictTradeUrl: dualLinks.strictUrl,
    relaxedTradeUrl: dualLinks.relaxedUrl,
    ...(dualLinks.relaxedWithdrawn === true ? { relaxedWithdrawn: true } : {}),
    relaxedSummary: dualLinks.relaxedSummary,
    results: rankedResults,
    byBase,
    warnings: [...searchRes.warnings, ...relaxWithdrawnWarnings, ...evalWarnings],
  };
}
