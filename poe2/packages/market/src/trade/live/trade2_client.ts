// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isUnknownArray, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import { createNetHttpClient, type NetHttpClient } from "@pob4agents/platform";
import type {
  Trade2AuthTier,
  Trade2DegradedReason,
  Trade2QueryBody,
  Trade2Realm,
} from "@pob4agents/schema";
import type { CxPriceBook } from "../../prices/cx_valuation.js";
import { type DualModePreparedQuery, prepareDualModeQuery } from "../complexity.js";
import {
  isDegradedCorruptedConversionUnique,
  isProsperoCoinListing,
  queryExplicitlyRequestsCorrupted,
  queryExplicitlyTargetsProspero,
} from "../query_builders.js";
import {
  buildTrade2Shortlink,
  buildTrade2WebResultUrl,
  hasCustomTrade2Sort,
  lockSecurableQuery,
  withDefaultTrade2Sort,
} from "../securable.js";
import { createTrade2AuthProvider, type Trade2AuthProvider } from "./auth_guard.js";
import {
  type CompactListingRow,
  compactTradeListing,
  deduplicateListingsByAccount,
  rerankListingsLocally,
} from "./listings_valuation.js";
import {
  DEFAULT_MAX_429_RETRIES,
  DEFAULT_MAX_429_RETRY_WAIT_SEC,
  defaultTrade2Sleep,
  formatRateLimitedWarning,
} from "./rate_limit_retry.js";
import { type GGGRateLimiter, getGGGRateLimiter } from "./rate_limiter.js";
import {
  formatTrade2ErrorMessage,
  isTrade2ComplexityError,
  isTrade2SessionRejected,
} from "./session_errors.js";
import {
  type FetchEntriesOutcome,
  fetchTrade2EntriesWithOutcome,
  MAX_FETCH_BATCH_IDS,
  postRawTrade2Search,
  type RawSearchDispatchResult,
  type Trade2TransportContext,
} from "./trade2_transport.js";

export { MAX_FETCH_BATCH_IDS };

const AUTH_RETRY_FILTER_CAPS = [12, 6] as const;
const GUEST_RETRY_FILTER_CAPS = [4, 2] as const;

export interface Trade2ClientOptions {
  readonly authProvider?: Trade2AuthProvider | undefined;
  readonly httpClient?: NetHttpClient | undefined;
  readonly rateLimiterFactory?: ((realm: Trade2Realm) => GGGRateLimiter) | undefined;
  readonly timeoutMs?: number | undefined;
  readonly max429Retries?: number | undefined;
  readonly maxRetryWaitSec?: number | undefined;
  readonly sleepMs?: ((ms: number) => Promise<void>) | undefined;
}

export interface Trade2LiveSearchOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly queryBody: Trade2QueryBody;
  readonly fetchLimit?: number | undefined;
  readonly offline?: boolean | undefined;
  readonly priceBook?: CxPriceBook | undefined;
}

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

function makeL0Result(params: {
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

/**
 * Unified `#21` Trade2 live client.
 * - Consumes ONLY `Trade2AuthProvider` (NEVER reads session env vars or cookies directly).
 * - Permanently enforces `securable` on every search & shortlink.
 * - Coordinates cross-process rate limits via `GGGRateLimiter` with bounded HTTP 429 retry.
 * - Gracefully degrades on `401`/`403`/`code=8`/`code=2` login rejection/`429`/offline with zero cookie leak.
 */
interface ComplexityRetryResult extends RawSearchDispatchResult {
  readonly effectiveQuery: Trade2QueryBody;
  readonly downgradeWarnings: readonly string[];
}

export class Trade2Client {
  private readonly transport: Trade2TransportContext;

  constructor(options: Trade2ClientOptions = {}) {
    this.transport = {
      auth: options.authProvider ?? createTrade2AuthProvider(),
      http: options.httpClient ?? createNetHttpClient(),
      getLimiter: options.rateLimiterFactory ?? ((realm: Trade2Realm) => getGGGRateLimiter(realm)),
      timeoutMs: options.timeoutMs ?? 20_000,
      max429Retries: Math.max(0, Math.trunc(options.max429Retries ?? DEFAULT_MAX_429_RETRIES)),
      maxRetryWaitSec: Math.max(0, options.maxRetryWaitSec ?? DEFAULT_MAX_429_RETRY_WAIT_SEC),
      sleepMs: options.sleepMs ?? defaultTrade2Sleep,
    };
  }

  getAuthTier(realm: Trade2Realm): Trade2AuthTier {
    return this.transport.auth.getAuthContext(realm).authTier;
  }

  async fetchEntries(
    realm: Trade2Realm,
    ids: readonly string[],
    queryId: string,
    maxBatches = 5,
  ): Promise<Record<string, unknown>[]> {
    const res = await fetchTrade2EntriesWithOutcome(
      this.transport,
      realm,
      ids,
      queryId,
      maxBatches,
    );
    return res.entries;
  }

  private async runWithComplexityRetries(
    realm: Trade2Realm,
    league: string,
    query: Trade2QueryBody,
    isAuthWeight: boolean,
  ): Promise<ComplexityRetryResult> {
    let current = query;
    let downgradeWarnings: string[] = [];
    const stats = query.query.stats ?? [];
    let targetIdx = -1;
    if (isAuthWeight) {
      targetIdx = stats[0]?.type === "weight" ? 0 : -1;
    } else {
      targetIdx = stats.findIndex(
        (g) =>
          g.disabled !== true && (g.type === "count" || g.type === "and") && g.filters.length > 2,
      );
    }
    const targetGroup = targetIdx >= 0 ? stats[targetIdx] : undefined;
    const origFilters = targetGroup !== undefined ? targetGroup.filters : [];
    const capSchedule = isAuthWeight ? AUTH_RETRY_FILTER_CAPS : GUEST_RETRY_FILTER_CAPS;
    const caps = targetGroup !== undefined ? capSchedule.filter((c) => c < origFilters.length) : [];

    for (let attempt = 0; attempt <= caps.length; attempt += 1) {
      if (attempt > 0 && targetGroup !== undefined) {
        const cap = caps[attempt - 1] ?? (isAuthWeight ? 6 : 2);
        const trimmedFilters = origFilters.slice(0, cap);
        const droppedIds = origFilters.slice(cap).map((f) => f.id);
        let minChangeNote = "";
        const nextStats = stats.map((g, i) => {
          if (i !== targetIdx) {
            return g;
          }
          if (
            g.type === "count" &&
            g.value?.min !== undefined &&
            g.value.min > trimmedFilters.length
          ) {
            const nextMin = Math.max(1, trimmedFilters.length);
            minChangeNote = `; count.min lowered ${g.value.min}->${nextMin}`;
            return {
              ...g,
              value: { ...g.value, min: nextMin },
              filters: trimmedFilters,
            };
          }
          return { ...g, filters: trimmedFilters };
        });
        current = lockSecurableQuery({ ...query, query: { ...query.query, stats: nextStats } });
        const modeLabel = isAuthWeight ? "auth" : "guest";
        const droppedSummary = droppedIds.length > 0 ? ` (dropped: ${droppedIds.join(", ")})` : "";
        if (targetGroup.type === "and") {
          downgradeWarnings = [
            `Trade2 query complexity limit exceeded (${modeLabel}); hard 'and' group truncated ${origFilters.length}->${trimmedFilters.length}${droppedSummary} — mandatory constraints could not all be preserved.`,
          ];
        } else {
          downgradeWarnings = [
            `Trade2 query complexity limit exceeded (${modeLabel}); '${targetGroup.type}' group trimmed ${origFilters.length}->${trimmedFilters.length}${droppedSummary}${minChangeNote}.`,
          ];
        }
      }
      const res = await postRawTrade2Search(this.transport, realm, league, current);
      if (res.hostRejected === true || res.outcome === undefined) {
        return { ...res, effectiveQuery: res.submittedQuery ?? current, downgradeWarnings };
      }
      if (res.outcome.ok || !isTrade2ComplexityError(res.outcome) || attempt === caps.length) {
        return { ...res, effectiveQuery: res.submittedQuery ?? current, downgradeWarnings };
      }
    }
    const finalRes = await postRawTrade2Search(this.transport, realm, league, current);
    return { ...finalRes, effectiveQuery: finalRes.submittedQuery ?? current, downgradeWarnings };
  }

  private async executePreparedPlan(
    plan: DualModePreparedQuery,
    options: Trade2LiveSearchOptions,
    state: {
      authFallback: boolean;
      httpStatus?: number | undefined;
      degradedReason?: Trade2DegradedReason | undefined;
      warnings: string[];
    },
  ): Promise<Trade2LiveSearchResult | "retry_guest"> {
    const toL0 = (
      authTier: Trade2AuthTier,
      degradedReason: Trade2DegradedReason | undefined,
      authFallback = state.authFallback,
      httpStatus = state.httpStatus,
      extra?: {
        readonly errorCode?: number | undefined;
        readonly errorMessage?: string | undefined;
        readonly anomalousNullTotal?: boolean | undefined;
      },
    ): Trade2LiveSearchResult =>
      makeL0Result({
        realm: options.realm,
        league: options.league,
        authTier,
        authFallback,
        httpStatus,
        errorCode: extra?.errorCode,
        errorMessage: extra?.errorMessage,
        anomalousNullTotal: extra?.anomalousNullTotal,
        degradedReason,
        queryPayload: plan.l0Query,
        tradeUrl: plan.l0Shortlink,
        warnings: state.warnings,
      });

    const onSessionRejected = (httpStatus?: number): Trade2LiveSearchResult | "retry_guest" => {
      state.degradedReason = this.transport.auth.markSessionExpired(options.realm);
      state.authFallback = true;
      if (httpStatus !== undefined) {
        state.httpStatus = httpStatus;
      }
      if (this.transport.auth.hasConfiguredSession(options.realm)) {
        const notice = this.transport.auth.getSessionExpiredNotice(options.realm);
        if (!state.warnings.includes(notice)) {
          state.warnings.push(notice);
        }
      }
      if (options.realm === "cn") {
        return toL0("none", state.degradedReason, true, httpStatus);
      }
      if (plan.mode === "auth_l1") {
        return "retry_guest";
      }
      return toL0("guest", state.degradedReason, true, httpStatus);
    };

    if (plan.liveQuery === null) {
      return toL0(this.getAuthTier(options.realm), state.degradedReason);
    }

    let rawRes: ComplexityRetryResult;
    try {
      rawRes = await this.runWithComplexityRetries(
        options.realm,
        options.league,
        plan.liveQuery,
        plan.mode === "auth_l1",
      );
    } catch (err) {
      const isRate = err instanceof AppError && err.code === "POE2-RATE-LIMITED";
      const safeErrMsg = formatTrade2ErrorMessage(
        err instanceof Error ? err.message : undefined,
        (text) => this.transport.auth.redact(text),
      );
      state.warnings.push(safeErrMsg ?? "Trade2 request failed; degraded to L0.");
      return toL0(this.getAuthTier(options.realm), isRate ? "rate_limited" : "http_error");
    }

    if (rawRes.hostRejected === true || rawRes.outcome === undefined) {
      const safeHostMsg = formatTrade2ErrorMessage(rawRes.hostRejectedMsg, (text) =>
        this.transport.auth.redact(text),
      );
      state.warnings.push(safeHostMsg ?? "Blocked non-whitelisted host; degraded to L0.");
      return toL0(rawRes.authTierUsed, "host_rejected", true);
    }

    const outcome = rawRes.outcome;
    state.httpStatus = outcome.httpStatus;

    if (outcome.httpStatus === 429) {
      state.warnings.push(
        formatRateLimitedWarning("search", outcome.retryAfterSec, outcome.errorMessage),
      );
      return toL0(rawRes.authTierUsed, "rate_limited", state.authFallback, 429);
    }

    if (isTrade2SessionRejected(rawRes.authTierUsed, outcome)) {
      return onSessionRejected(outcome.httpStatus);
    }

    if (!outcome.ok) {
      state.warnings.push(
        `Trade2 search HTTP ${outcome.httpStatus}${outcome.errorMessage ? `: ${outcome.errorMessage}` : ""}; degraded to L0 shortlink.`,
      );
      return toL0(
        rawRes.authTierUsed,
        state.degradedReason ?? "http_error",
        state.authFallback,
        outcome.httpStatus,
        {
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
          anomalousNullTotal: outcome.anomalousNullTotal,
        },
      );
    }

    const queryId = readOptionalString(outcome.payload, "id") ?? null;
    const total = readOptionalNumber(outcome.payload, "total") ?? 0;
    const rawIds = isUnknownArray(outcome.payload.result)
      ? outcome.payload.result.filter((x): x is string => typeof x === "string")
      : [];
    const fetchLimit = Math.max(0, Math.min(50, options.fetchLimit ?? 10));
    const pickedIds = rawIds.slice(0, fetchLimit);
    const maxBatches = Math.ceil(Math.max(1, fetchLimit) / MAX_FETCH_BATCH_IDS);

    const fetchOutcome: FetchEntriesOutcome =
      queryId !== null && pickedIds.length > 0
        ? await fetchTrade2EntriesWithOutcome(
            this.transport,
            options.realm,
            pickedIds,
            queryId,
            maxBatches,
          )
        : { entries: [], sessionRejected: false };

    if (fetchOutcome.sessionRejected) {
      return onSessionRejected(fetchOutcome.failedHttpStatus);
    }

    if (fetchOutcome.failedHttpStatus !== undefined) {
      const fetchStatus = fetchOutcome.failedHttpStatus;
      const errDetail = fetchOutcome.errorMessage ? `: ${fetchOutcome.errorMessage}` : "";
      if (fetchOutcome.entries.length === 0) {
        state.httpStatus = fetchStatus;
        state.warnings.push(
          fetchStatus === 429
            ? formatRateLimitedWarning(
                "fetch",
                fetchOutcome.retryAfterSec,
                fetchOutcome.errorMessage,
              )
            : `Trade2 fetch HTTP ${fetchStatus}${errDetail}; degraded to L0 shortlink.`,
        );
        return toL0(
          rawRes.authTierUsed,
          state.degradedReason ?? (fetchStatus === 429 ? "rate_limited" : "http_error"),
          state.authFallback,
          fetchStatus,
        );
      }
      const retryNote =
        fetchOutcome.retryAfterSec !== undefined
          ? ` (retryAfterSec=${fetchOutcome.retryAfterSec}s)`
          : "";
      state.warnings.push(
        `Trade2 fetch partially failed on HTTP ${fetchStatus}${retryNote}${errDetail}; kept ${fetchOutcome.entries.length} listing(s) from earlier batch(es) out of ${pickedIds.length} requested id(s).`,
      );
    }

    for (const w of rawRes.downgradeWarnings) {
      if (!state.warnings.includes(w)) {
        state.warnings.push(w);
      }
    }

    return this.buildL1SearchResult(plan, options, state, {
      liveQuery: rawRes.effectiveQuery,
      authTierUsed: rawRes.authTierUsed,
      httpStatus: outcome.httpStatus,
      queryId,
      total,
      rawEntries: fetchOutcome.entries,
    });
  }

  private buildL1SearchResult(
    plan: DualModePreparedQuery,
    options: Trade2LiveSearchOptions,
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

    const hasWeights = Object.keys(plan.localWeights).length > 0;
    const ranked =
      plan.mode === "guest_l1" && hasWeights
        ? rerankListingsLocally(compact, plan.localWeights)
        : compact;
    const dedup = deduplicateListingsByAccount(
      ranked,
      plan.mode === "guest_l1" && hasWeights
        ? "score"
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

  /**
   * Execute dual-mode `#21` live search (Auth L1 `weight <= 160`, Guest L1 `count <= 45` + local rerank,
   * or L0 shortlink fallback on CN no-cookie / 401 / 403 / 429 / offline).
   */
  async search(options: Trade2LiveSearchOptions): Promise<Trade2LiveSearchResult> {
    const lockedInput = withDefaultTrade2Sort(lockSecurableQuery(options.queryBody));
    const ctx = this.transport.auth.getAuthContext(options.realm);

    if (options.offline === true || this.transport.http.offline) {
      const built = buildTrade2Shortlink(options.realm, options.league, lockedInput);
      return makeL0Result({
        realm: options.realm,
        league: options.league,
        authTier: ctx.authTier,
        authFallback: false,
        degradedReason: "offline_blocked",
        queryPayload: built.queryPayload,
        tradeUrl: built.url,
        warnings: ["Offline mode: returned L0 Instant Buyout (securable) shortlink."],
      });
    }

    const prepared = prepareDualModeQuery(lockedInput, {
      realm: options.realm,
      league: options.league,
      authTier: ctx.authTier,
    });
    if (prepared.liveQuery === null) {
      const reason: Trade2DegradedReason =
        ctx.degradedReason ?? (options.realm === "cn" ? "missing_cookie" : "offline_blocked");
      return makeL0Result({
        realm: options.realm,
        league: options.league,
        authTier: ctx.authTier,
        authFallback: reason === "host_rejected" || reason === "cn_session_expired",
        degradedReason: reason,
        queryPayload: prepared.l0Query,
        tradeUrl: prepared.l0Shortlink,
        warnings:
          reason === "host_rejected"
            ? ["Rejected non-whitelisted/non-loopback Trade2 host; fell back to L0 shortlink."]
            : ["L0 Instant Buyout (securable) shortlink generated (0 Search API calls)."],
      });
    }

    const state: {
      authFallback: boolean;
      httpStatus?: number | undefined;
      degradedReason?: Trade2DegradedReason | undefined;
      warnings: string[];
    } = { authFallback: false, warnings: [] };

    const first = await this.executePreparedPlan(prepared, options, state);
    if (first !== "retry_guest") {
      return first;
    }

    // Seamless INTL/TW Auth -> Guest L1 degradation on 401/403/code=8/code=2 login rejection
    const guestPlan = prepareDualModeQuery(lockedInput, {
      realm: options.realm,
      league: options.league,
      authTier: "guest",
    });
    const second = await this.executePreparedPlan(guestPlan, options, state);
    if (second !== "retry_guest") {
      return second;
    }
    return makeL0Result({
      realm: options.realm,
      league: options.league,
      authTier: "guest",
      authFallback: true,
      httpStatus: state.httpStatus,
      degradedReason: state.degradedReason,
      queryPayload: guestPlan.l0Query,
      tradeUrl: guestPlan.l0Shortlink,
      warnings: state.warnings,
    });
  }
}

export function createTrade2Client(options: Trade2ClientOptions = {}): Trade2Client {
  return new Trade2Client(options);
}
