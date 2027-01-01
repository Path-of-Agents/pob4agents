// SPDX-License-Identifier: GPL-3.0-only
import type {
  Trade2AuthTier,
  Trade2DegradedReason,
  Trade2QueryBody,
  Trade2Realm,
} from "@pob4agents/schema";
import type { CxPriceBook } from "../../prices/cx_valuation.js";
import type { DualModePreparedQuery } from "../complexity.js";
import {
  isDegradedCorruptedConversionUnique,
  isProsperoCoinListing,
  queryExplicitlyRequestsCorrupted,
  queryExplicitlyTargetsProspero,
} from "../query_builders.js";
import { buildTrade2WebResultUrl, hasCustomTrade2Sort } from "../securable.js";
import {
  type CompactListingRow,
  compactTradeListing,
  deduplicateListingsByAccount,
  rerankListingsByWeightGroups,
} from "./listings_valuation.js";

export interface Trade2LiveSearchResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly tier: "L0" | "L1";
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly authFallback: boolean;
  readonly httpStatus?: number | undefined;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly anomalousNullTotal?: boolean | undefined;
  readonly degradedReason?: Trade2DegradedReason | undefined;
  readonly queryId: string | null;
  readonly total: number | null;
  readonly queryPayload: Trade2QueryBody;
  readonly tradeUrl: string;
  readonly searchUrl: string | null;
  readonly rawFetchedCount: number;
  readonly distinctAccounts: number;
  readonly listings: readonly CompactListingRow[];
  readonly rawEntries: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
}

export function makeL0SearchResult(params: {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly authFallback: boolean;
  readonly httpStatus?: number | undefined;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly anomalousNullTotal?: boolean | undefined;
  readonly degradedReason?: Trade2DegradedReason | undefined;
  readonly queryPayload: Trade2QueryBody;
  readonly tradeUrl: string;
  readonly warnings: readonly string[];
}): Trade2LiveSearchResult {
  return {
    ok: true,
    game: "poe2",
    tier: "L0",
    realm: params.realm,
    league: params.league,
    authTier: params.authTier,
    authFallback: params.authFallback,
    ...(params.httpStatus !== undefined ? { httpStatus: params.httpStatus } : {}),
    ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
    ...(params.errorMessage !== undefined ? { errorMessage: params.errorMessage } : {}),
    ...(params.anomalousNullTotal === true ? { anomalousNullTotal: true } : {}),
    ...(params.degradedReason !== undefined ? { degradedReason: params.degradedReason } : {}),
    queryId: null,
    total: null,
    queryPayload: params.queryPayload,
    tradeUrl: params.tradeUrl,
    searchUrl: null,
    rawFetchedCount: 0,
    distinctAccounts: 0,
    listings: [],
    rawEntries: [],
    warnings: params.warnings,
  };
}

export function buildL1LiveSearchResult(
  plan: DualModePreparedQuery,
  options: {
    readonly realm: Trade2Realm;
    readonly league: string;
    readonly priceBook?: CxPriceBook | undefined;
  },
  state: {
    readonly authFallback: boolean;
    readonly degradedReason?: Trade2DegradedReason | undefined;
    readonly warnings: readonly string[];
  },
  meta: {
    readonly liveQuery: Trade2QueryBody;
    readonly authTierUsed: Trade2AuthTier;
    readonly httpStatus: number;
    readonly queryId: string | null;
    readonly total: number;
    readonly rawEntries: readonly Record<string, unknown>[];
  },
): Trade2LiveSearchResult {
  const compactAll = meta.rawEntries
    .map((e) => compactTradeListing(e, options.priceBook?.pricesByKey))
    .filter((r): r is CompactListingRow => r !== null);

  const allowProspero = queryExplicitlyTargetsProspero(meta.liveQuery);
  const allowCorrupted = queryExplicitlyRequestsCorrupted(meta.liveQuery);
  const compact: CompactListingRow[] = [];
  let filteredProsperoCount = 0;
  let filteredDegradedUniqueCount = 0;
  for (const row of compactAll) {
    if (!allowProspero && isProsperoCoinListing(row)) {
      filteredProsperoCount += 1;
      continue;
    }
    if (!allowCorrupted && isDegradedCorruptedConversionUnique(row)) {
      filteredDegradedUniqueCount += 1;
      continue;
    }
    compact.push(row);
  }

  const resultWarnings = [...state.warnings];
  if (filteredProsperoCount > 0) {
    resultWarnings.push(
      `Filtered ${filteredProsperoCount} Assassin-exclusive Prospero's Coin listing(s) from generic search.`,
    );
  }
  if (filteredDegradedUniqueCount > 0) {
    resultWarnings.push(
      `Filtered ${filteredDegradedUniqueCount} corrupted listing(s) with degraded (<100%) conversion roll (e.g. bricked Blueflame Bracers).`,
    );
  }
  if (meta.total === 0) {
    resultWarnings.push(
      "0 Instant Buyout (securable) listings matched; try relaxing one stat threshold, widening --budget, or using the relaxed shortlink (in-person whisper mode is permanently disabled).",
    );
  }

  const hasWeightGroups = plan.weightGroups.length > 0;
  let ranked: readonly CompactListingRow[] = compact;
  if (plan.mode === "guest_l1" && hasWeightGroups) {
    const evaluated = rerankListingsByWeightGroups(compact, plan.weightGroups, {
      sortGroupIndex: plan.weightSortGroupIndex,
      sortDirection: plan.weightSortDirection,
    });
    ranked = evaluated.rows;
    if (evaluated.filteredCount > 0) {
      resultWarnings.push(
        `Filtered ${evaluated.filteredCount} guest listing(s) failing weighted stat-group min/max bounds.`,
      );
    }
    if (evaluated.unverifiedOptionStatIds.length > 0) {
      resultWarnings.push(
        `Skipped crediting un-optioned roll(s) for optioned weight filter(s) (${evaluated.unverifiedOptionStatIds.join(", ")}); local Guest L1 cannot verify value.option without option-tagged rolls (use Auth L1 or L0 shortlink).`,
      );
    }
  }
  const dedup = deduplicateListingsByAccount(
    ranked,
    plan.mode === "guest_l1" && hasWeightGroups
      ? "first"
      : hasCustomTrade2Sort(meta.liveQuery)
        ? "first"
        : "price",
  );

  return {
    ok: true,
    game: "poe2",
    tier: "L1",
    realm: options.realm,
    league: options.league,
    authTier: meta.authTierUsed,
    authFallback: state.authFallback,
    httpStatus: meta.httpStatus,
    ...(state.degradedReason !== undefined ? { degradedReason: state.degradedReason } : {}),
    queryId: meta.queryId,
    total: meta.total,
    queryPayload: meta.liveQuery,
    tradeUrl: plan.l0Shortlink,
    searchUrl:
      meta.queryId !== null
        ? buildTrade2WebResultUrl(options.realm, options.league, meta.queryId)
        : null,
    rawFetchedCount: compact.length,
    distinctAccounts: dedup.distinctAccounts,
    listings: dedup.rows,
    rawEntries: meta.rawEntries,
    warnings: resultWarnings,
  };
}
