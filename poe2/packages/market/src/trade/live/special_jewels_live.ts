// SPDX-License-Identifier: GPL-3.0-only
import type {
  Trade2AuthTier,
  Trade2Currency,
  Trade2DegradedReason,
  Trade2QueryBody,
  Trade2Realm,
} from "@pob4agents/schema";
import type { CxPriceBook } from "../../prices/cx_valuation.js";
import { MAX_SHARDS_PER_COMMAND, shardCountCandidates } from "../complexity.js";
import { lockSecurableQuery } from "../securable.js";
import {
  buildQueryFromSpecialJewelDescriptor,
  buildUniqueNameOnlyJewelFallback,
  type SpecialJewelTradeDescriptor,
} from "../special_jewels.js";
import {
  type CompactListingRow,
  computeRobustPriceBand,
  deduplicateListingsByAccount,
  type RobustPriceBand,
} from "./listings_valuation.js";
import { createTrade2Client, type Trade2Client } from "./trade2_client.js";

export interface SearchSpecialJewelsOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly offline?: boolean | undefined;
  readonly budget?: number | undefined;
  readonly currency?: Trade2Currency | undefined;
  readonly maxLevel?: number | undefined;
  readonly fetchLimit?: number | undefined;
  readonly maxShards?: number | undefined;
  readonly priceBook?: CxPriceBook | undefined;
  readonly knownStatIds?: ReadonlySet<string> | undefined;
  readonly client?: Trade2Client | undefined;
}

export interface SpecialJewelLiveSearchEntry {
  readonly jewelFamily: string;
  readonly uniqueName?: string | undefined;
  readonly baseType?: string | undefined;
  readonly socketNodeId?: number | null | undefined;
  readonly anchorName?: string | undefined;
  readonly tier: "L0" | "L1";
  readonly authTier: Trade2AuthTier;
  readonly authFallback: boolean;
  readonly degradedReason?: Trade2DegradedReason | undefined;
  readonly fellBackToUniqueNameOnly?: boolean | undefined;
  readonly total: number | null;
  readonly shardsExecuted: number;
  readonly totalShardsNeeded: number;
  readonly cappedAtMaxShards: boolean;
  readonly tradeUrl: string;
  readonly searchUrl: string | null;
  readonly overflowL0Shortlinks: readonly string[];
  readonly distinctAccounts: number;
  readonly listings: readonly CompactListingRow[];
  readonly priceBand?: RobustPriceBand | undefined;
  readonly r01Disclosure?: string | undefined;
  readonly warnings: readonly string[];
}

export interface SearchSpecialJewelsResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly totalSearchesExecuted: number;
  readonly results: readonly SpecialJewelLiveSearchEntry[];
  readonly warnings: readonly string[];
}

function isStatRejectionHttp400(
  httpStatus: number | undefined,
  warnings: readonly string[],
): boolean {
  if (httpStatus !== 400) {
    return false;
  }
  const joined = warnings.join(" ").toLowerCase();
  return (
    joined.includes("unknown") ||
    joined.includes("invalid") ||
    joined.includes("stat") ||
    joined.includes("filter") ||
    joined.includes("http 400")
  );
}

function splitDescriptorIntoShards(
  queryBody: Trade2QueryBody,
  options: {
    readonly realm: Trade2Realm;
    readonly league: string;
    readonly authTier: Trade2AuthTier;
    readonly maxShards: number;
  },
): {
  readonly liveShards: readonly Trade2QueryBody[];
  readonly overflowL0Shortlinks: readonly string[];
  readonly totalShardsNeeded: number;
  readonly cappedAtMaxShards: boolean;
} {
  const stats = queryBody.query.stats ?? [];
  const countIdx = stats.findIndex((g) => g.type === "count" && g.filters.length > 0);
  if (countIdx < 0) {
    if (options.authTier === "none" || options.maxShards <= 0) {
      return {
        liveShards: [],
        overflowL0Shortlinks: [],
        totalShardsNeeded: 1,
        cappedAtMaxShards: false,
      };
    }
    return {
      liveShards: [lockSecurableQuery(queryBody)],
      overflowL0Shortlinks: [],
      totalShardsNeeded: 1,
      cappedAtMaxShards: false,
    };
  }
  const countGroup = stats[countIdx];
  if (countGroup === undefined) {
    return {
      liveShards: [],
      overflowL0Shortlinks: [],
      totalShardsNeeded: 1,
      cappedAtMaxShards: false,
    };
  }
  const otherGroups = stats.filter((_, i) => i !== countIdx);
  const baseQuery = lockSecurableQuery({
    ...queryBody,
    query: { ...queryBody.query, stats: otherGroups },
  });
  return shardCountCandidates({
    baseQuery,
    candidates: countGroup.filters,
    minMatch: countGroup.value?.min ?? 1,
    realm: options.realm,
    league: options.league,
    authTier: options.authTier,
    maxShards: options.maxShards,
  });
}

/**
 * `#14 + #21` Live `securable` Trade2 search helper for `tree jewel-radar --trade`.
 * - Executes sharded Auth L1 / Guest L1 / L0 fallback strictly capped at `<= MAX_SHARDS_PER_COMMAND` (4).
 * - Keeps `status.option = "securable"` hard-locked and all Cookie handling inside `auth_guard.ts`.
 * - Enforces Megalomaniac `explicit.stat_2954116742|` domain invariant and `1.0` stat-ID fallback to
 *   unique-name-only `securable` shortlinks on unknown/HTTP 400 stat errors.
 */
export async function searchSpecialJewelsLive(
  descriptors: SpecialJewelTradeDescriptor | readonly SpecialJewelTradeDescriptor[],
  options: SearchSpecialJewelsOptions,
): Promise<SearchSpecialJewelsResult> {
  const list: readonly SpecialJewelTradeDescriptor[] = Array.isArray(descriptors)
    ? descriptors
    : [descriptors];
  const client = options.client ?? createTrade2Client();
  const initialAuthTier = client.getAuthTier(options.realm);
  const globalShardCap = Math.max(
    1,
    Math.min(MAX_SHARDS_PER_COMMAND, options.maxShards ?? MAX_SHARDS_PER_COMMAND),
  );
  const fetchLimit = Math.max(1, Math.min(20, options.fetchLimit ?? 10));

  let remainingShards = options.offline === true ? 0 : globalShardCap;
  let totalSearchesExecuted = 0;
  const results: SpecialJewelLiveSearchEntry[] = [];
  const topWarnings: string[] = [];

  for (const descriptor of list) {
    const built = buildQueryFromSpecialJewelDescriptor(descriptor, {
      realm: options.realm,
      league: options.league,
      budget: options.budget,
      currency: options.currency,
      maxLevel: options.maxLevel,
      knownStatIds: options.knownStatIds,
    });
    const entryWarnings: string[] = [...(built.warnings ?? [])];
    const familyLabel = descriptor.jewelFamily ?? descriptor.uniqueName ?? built.jewelKind;
    const currentAuthTier = client.getAuthTier(options.realm);

    if (options.offline === true || currentAuthTier === "none" || remainingShards <= 0) {
      const reason: Trade2DegradedReason | undefined =
        options.offline === true
          ? "offline_blocked"
          : currentAuthTier === "none"
            ? "missing_cookie"
            : "rate_limited";
      if (remainingShards <= 0 && options.offline !== true && currentAuthTier !== "none") {
        entryWarnings.push(
          `Command search shard budget (${globalShardCap}) exhausted; returned L0 securable shortlink.`,
        );
      }
      results.push({
        jewelFamily: familyLabel,
        ...(descriptor.uniqueName !== undefined ? { uniqueName: descriptor.uniqueName } : {}),
        ...(descriptor.baseType !== undefined ? { baseType: descriptor.baseType } : {}),
        ...(descriptor.socketNodeId !== undefined ? { socketNodeId: descriptor.socketNodeId } : {}),
        ...(descriptor.anchorName !== undefined ? { anchorName: descriptor.anchorName } : {}),
        tier: "L0",
        authTier: currentAuthTier,
        authFallback: false,
        ...(reason !== undefined ? { degradedReason: reason } : {}),
        ...(built.fellBackToUniqueNameOnly === true ? { fellBackToUniqueNameOnly: true } : {}),
        total: null,
        shardsExecuted: 0,
        totalShardsNeeded: 1,
        cappedAtMaxShards: remainingShards <= 0 && options.offline !== true,
        tradeUrl: built.tradeUrl,
        searchUrl: null,
        overflowL0Shortlinks: [],
        distinctAccounts: 0,
        listings: [],
        ...(built.r01Disclosure !== undefined ? { r01Disclosure: built.r01Disclosure } : {}),
        warnings: entryWarnings,
      });
      continue;
    }

    const plan = splitDescriptorIntoShards(built.queryPayload, {
      realm: options.realm,
      league: options.league,
      authTier: currentAuthTier,
      maxShards: remainingShards,
    });

    const mergedById = new Map<string, CompactListingRow>();
    let shardsExecuted = 0;
    let totalFound: number | null = null;
    let bestTier: "L0" | "L1" = "L0";
    let finalAuthTier: Trade2AuthTier = currentAuthTier;
    let anyAuthFallback = false;
    let degradedReason: Trade2DegradedReason | undefined;
    let firstSearchUrl: string | null = null;
    let tradeUrl = built.tradeUrl;
    let fellBackUniqueOnly = built.fellBackToUniqueNameOnly === true;

    for (const shardQuery of plan.liveShards) {
      if (remainingShards <= 0) {
        break;
      }
      remainingShards -= 1;
      shardsExecuted += 1;
      totalSearchesExecuted += 1;

      const res = await client.search({
        realm: options.realm,
        league: options.league,
        queryBody: shardQuery,
        fetchLimit,
        offline: options.offline,
        priceBook: options.priceBook,
      });
      finalAuthTier = res.authTier;
      anyAuthFallback = anyAuthFallback || res.authFallback;
      if (res.degradedReason !== undefined) {
        degradedReason = res.degradedReason;
      }
      for (const w of res.warnings) {
        if (!entryWarnings.includes(w)) {
          entryWarnings.push(w);
        }
      }

      // 1.0 stat-ID drift live guard: on HTTP 400 / unknown stat rejection, fall back cleanly to
      // unique-name-only `securable` shortlink so day-1 1.0 searches never break.
      const hadStatFilters = (shardQuery.query.stats ?? []).some((g) => g.filters.length > 0);
      if (
        res.tier === "L0" &&
        hadStatFilters &&
        isStatRejectionHttp400(res.httpStatus, res.warnings) &&
        (descriptor.uniqueName !== undefined || descriptor.baseType !== undefined)
      ) {
        const driftMsg = `[1.0-stat-drift] Trade2 rejected stat filter(s) for ${familyLabel} (HTTP 400); fell back to unique-name-only securable shortlink.`;
        const fallback = buildUniqueNameOnlyJewelFallback(
          descriptor.uniqueName,
          descriptor.baseType,
          {
            realm: options.realm,
            league: options.league,
            budget: options.budget,
            currency: options.currency,
            maxLevel: options.maxLevel,
          },
          driftMsg,
        );
        tradeUrl = fallback.tradeUrl;
        fellBackUniqueOnly = true;
        if (!entryWarnings.includes(driftMsg)) {
          entryWarnings.push(driftMsg);
        }
        break;
      }

      if (res.tier === "L1") {
        bestTier = "L1";
        totalFound = (totalFound ?? 0) + (res.total ?? 0);
        if (firstSearchUrl === null && res.searchUrl !== null) {
          firstSearchUrl = res.searchUrl;
        }
        for (const row of res.listings) {
          if (!mergedById.has(row.id)) {
            mergedById.set(row.id, row);
          }
        }
      }
    }

    const dedup = deduplicateListingsByAccount([...mergedById.values()], "price");
    const priceBand = dedup.rows.length > 0 ? computeRobustPriceBand(dedup.rows) : undefined;

    results.push({
      jewelFamily: familyLabel,
      ...(descriptor.uniqueName !== undefined ? { uniqueName: descriptor.uniqueName } : {}),
      ...(descriptor.baseType !== undefined ? { baseType: descriptor.baseType } : {}),
      ...(descriptor.socketNodeId !== undefined ? { socketNodeId: descriptor.socketNodeId } : {}),
      ...(descriptor.anchorName !== undefined ? { anchorName: descriptor.anchorName } : {}),
      tier: bestTier,
      authTier: finalAuthTier,
      authFallback: anyAuthFallback,
      ...(degradedReason !== undefined ? { degradedReason } : {}),
      ...(fellBackUniqueOnly ? { fellBackToUniqueNameOnly: true } : {}),
      total: totalFound,
      shardsExecuted,
      totalShardsNeeded: plan.totalShardsNeeded,
      cappedAtMaxShards: plan.cappedAtMaxShards,
      tradeUrl,
      searchUrl: firstSearchUrl,
      overflowL0Shortlinks: plan.overflowL0Shortlinks,
      distinctAccounts: dedup.distinctAccounts,
      listings: dedup.rows,
      ...(priceBand !== undefined ? { priceBand } : {}),
      ...(built.r01Disclosure !== undefined ? { r01Disclosure: built.r01Disclosure } : {}),
      warnings: entryWarnings,
    });
  }

  return {
    ok: true,
    game: "poe2",
    realm: options.realm,
    league: options.league,
    authTier: client.getAuthTier(options.realm) ?? initialAuthTier,
    totalSearchesExecuted,
    results,
    warnings: topWarnings,
  };
}
