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
  buildTrade2Shortlink,
  lockSecurableQuery,
  realmRejectsTrade2Sort,
  withDefaultTrade2Sort,
} from "../securable.js";
import { createTrade2AuthProvider, type Trade2AuthProvider } from "./auth_guard.js";
import {
  buildComplexityRetrySteps,
  verifyQueryPreservesHardAndFloors,
} from "./complexity_retry.js";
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
  buildL1LiveSearchResult,
  makeL0SearchResult,
  type Trade2LiveSearchResult,
} from "./trade2_result_builder.js";
import {
  type FetchEntriesOutcome,
  fetchTrade2EntriesWithOutcome,
  MAX_FETCH_BATCH_IDS,
  postRawTrade2Search,
  type RawSearchDispatchResult,
  type SearchPostBudget,
  type Trade2TransportContext,
} from "./trade2_transport.js";

export { MAX_FETCH_BATCH_IDS, type Trade2LiveSearchResult };
export const DEFAULT_MAX_SEARCH_POSTS = 1;

export interface Trade2ClientOptions {
  readonly authProvider?: Trade2AuthProvider | undefined;
  readonly httpClient?: NetHttpClient | undefined;
  readonly rateLimiterFactory?: ((realm: Trade2Realm) => GGGRateLimiter) | undefined;
  readonly timeoutMs?: number | undefined;
  readonly max429Retries?: number | undefined;
  readonly maxRetryWaitSec?: number | undefined;
  readonly maxSearchPosts?: number | undefined;
  readonly sleepMs?: ((ms: number) => Promise<void>) | undefined;
}

export interface Trade2LiveSearchOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly queryBody: Trade2QueryBody;
  readonly fetchLimit?: number | undefined;
  readonly offline?: boolean | undefined;
  readonly priceBook?: CxPriceBook | undefined;
  readonly maxSearchPosts?: number | undefined;
}

/**
 * Unified `#21` Trade2 live client.
 * - Consumes ONLY `Trade2AuthProvider` (NEVER reads session env vars or cookies directly).
 * - Permanently enforces `securable` on every search & shortlink.
 * - Hard-caps single-search intent at `DEFAULT_MAX_SEARCH_POSTS` (`1`) Search POST unless overridden.
 * - Coordinates cross-process rate limits via `GGGRateLimiter` with bounded HTTP 429 retry.
 * - Gracefully degrades on `401`/`403`/`code=8`/`code=2` login rejection/`429`/offline with zero cookie leak.
 */
interface ComplexityRetryResult extends RawSearchDispatchResult {
  readonly effectiveQuery: Trade2QueryBody;
  readonly downgradeWarnings: readonly string[];
}

export class Trade2Client {
  private readonly transport: Trade2TransportContext;
  private readonly defaultMaxSearchPosts: number;

  constructor(options: Trade2ClientOptions = {}) {
    this.defaultMaxSearchPosts = Math.max(
      1,
      Math.trunc(options.maxSearchPosts ?? DEFAULT_MAX_SEARCH_POSTS),
    );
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
    originalQuery: Trade2QueryBody,
    query: Trade2QueryBody,
    isAuthWeight: boolean,
    searchPostBudget: SearchPostBudget,
  ): Promise<ComplexityRetryResult> {
    const retrySteps = buildComplexityRetrySteps(query, isAuthWeight);
    let current = query;
    let downgradeWarnings: readonly string[] = [];

    for (let attempt = 0; attempt <= retrySteps.length; attempt += 1) {
      if (attempt > 0) {
        const step = retrySteps[attempt - 1];
        if (
          step === undefined ||
          !verifyQueryPreservesHardAndFloors(originalQuery, step.query).ok
        ) {
          continue;
        }
        current = step.query;
        downgradeWarnings = step.warnings;
      }
      const res = await postRawTrade2Search(
        this.transport,
        realm,
        league,
        current,
        searchPostBudget,
      );
      if (
        res.hostRejected === true ||
        res.searchPostCapReached === true ||
        res.outcome === undefined
      ) {
        return { ...res, effectiveQuery: res.submittedQuery ?? current, downgradeWarnings };
      }
      const complexityErr = !res.outcome.ok && isTrade2ComplexityError(res.outcome);
      if (res.outcome.ok || !complexityErr || attempt === retrySteps.length) {
        return { ...res, effectiveQuery: res.submittedQuery ?? current, downgradeWarnings };
      }
      if (searchPostBudget.used >= searchPostBudget.max) {
        return {
          ...res,
          searchPostCapReached: true,
          effectiveQuery: res.submittedQuery ?? current,
          downgradeWarnings,
        };
      }
    }
    return {
      authTierUsed: this.getAuthTier(realm),
      searchPostCapReached: true,
      effectiveQuery: current,
      downgradeWarnings,
    };
  }

  private async fetchAndBuildL1Result(
    plan: DualModePreparedQuery,
    options: Trade2LiveSearchOptions,
    rawRes: ComplexityRetryResult,
    outcome: NonNullable<ComplexityRetryResult["outcome"]>,
    state: {
      authFallback: boolean;
      httpStatus?: number | undefined;
      degradedReason?: Trade2DegradedReason | undefined;
      warnings: string[];
    },
    onSessionRejected: (httpStatus?: number) => Trade2LiveSearchResult | "retry_guest",
    toL0: (
      authTier: Trade2AuthTier,
      degradedReason: Trade2DegradedReason | undefined,
      authFallback?: boolean,
      httpStatus?: number | undefined,
    ) => Trade2LiveSearchResult,
  ): Promise<Trade2LiveSearchResult | "retry_guest"> {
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

    return buildL1LiveSearchResult(plan, options, state, {
      liveQuery: rawRes.effectiveQuery,
      authTierUsed: rawRes.authTierUsed,
      httpStatus: outcome.httpStatus,
      queryId,
      total,
      rawEntries: fetchOutcome.entries,
    });
  }

  private async executePreparedPlan(
    lockedInput: Trade2QueryBody,
    plan: DualModePreparedQuery,
    options: Trade2LiveSearchOptions,
    searchPostBudget: SearchPostBudget,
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
      makeL0SearchResult({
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

    const hardAudit = verifyQueryPreservesHardAndFloors(lockedInput, plan.liveQuery);
    if (!hardAudit.ok) {
      state.warnings.push(
        `[hard-floor-guard] Refused to execute degraded Trade2 search (${hardAudit.violations.join("; ")}); fell back to strict Instant Buyout (securable) shortlink.`,
      );
      return toL0(this.getAuthTier(options.realm), "guest_complexity_cap");
    }

    let rawRes: ComplexityRetryResult;
    try {
      rawRes = await this.runWithComplexityRetries(
        options.realm,
        options.league,
        lockedInput,
        plan.liveQuery,
        plan.mode === "auth_l1",
        searchPostBudget,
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
      if (rawRes.searchPostCapReached === true && rawRes.hostRejected !== true) {
        state.warnings.push(
          `[search-post-cap] Single-search cap (${searchPostBudget.max} Search POST) reached; returned strict Instant Buyout (securable) shortlink.`,
        );
        return toL0(rawRes.authTierUsed, state.degradedReason ?? "guest_complexity_cap");
      }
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
      const isComplexity = isTrade2ComplexityError(outcome);
      if (rawRes.searchPostCapReached === true && isComplexity) {
        state.warnings.push(
          `[search-post-cap] Single-search cap (${searchPostBudget.max} Search POST) reached on complexity limit; returned strict Instant Buyout (securable) shortlink instead of firing extra Search POSTs.`,
        );
      } else if (isComplexity && plan.mode === "guest_l1") {
        state.warnings.push(
          "[hard-floor-guard] Guest complexity limit exceeded while keeping all mandatory 'and' constraints intact; refused to drop hard floors and returned strict Instant Buyout (securable) shortlink.",
        );
      }
      state.warnings.push(
        `Trade2 search HTTP ${outcome.httpStatus}${outcome.errorMessage ? `: ${outcome.errorMessage}` : ""}; degraded to L0 shortlink.`,
      );
      return toL0(
        rawRes.authTierUsed,
        state.degradedReason ??
          (isComplexity && plan.mode === "guest_l1" ? "guest_complexity_cap" : "http_error"),
        state.authFallback,
        outcome.httpStatus,
        {
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
          anomalousNullTotal: outcome.anomalousNullTotal,
        },
      );
    }

    return this.fetchAndBuildL1Result(
      plan,
      options,
      rawRes,
      outcome,
      state,
      onSessionRejected,
      toL0,
    );
  }

  /**
   * Execute dual-mode `#21` live search (Auth L1 `weight <= 160`, Guest L1 `count <= 45` + local rerank,
   * or L0 shortlink fallback on CN no-cookie / 401 / 403 / 429 / offline / Search POST cap).
   */
  async search(options: Trade2LiveSearchOptions): Promise<Trade2LiveSearchResult> {
    const lockedInput = withDefaultTrade2Sort(lockSecurableQuery(options.queryBody), options.realm);
    const ctx = this.transport.auth.getAuthContext(options.realm);
    const sortDropped =
      realmRejectsTrade2Sort(options.realm) &&
      lockedInput.sort === undefined &&
      lockSecurableQuery(options.queryBody).sort !== undefined;
    const sortWarning = sortDropped
      ? [
          "The CN Trade2 gateway refuses a 'sort' key (400 Unknown or invalid top-level filter: sort); the requested sort was dropped.",
        ]
      : [];

    if (options.offline === true || this.transport.http.offline) {
      const built = buildTrade2Shortlink(options.realm, options.league, lockedInput);
      return makeL0SearchResult({
        realm: options.realm,
        league: options.league,
        authTier: ctx.authTier,
        authFallback: false,
        degradedReason: "offline_blocked",
        queryPayload: built.queryPayload,
        tradeUrl: built.url,
        warnings: [
          ...sortWarning,
          "Offline mode: returned L0 Instant Buyout (securable) shortlink.",
        ],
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
      return makeL0SearchResult({
        realm: options.realm,
        league: options.league,
        authTier: ctx.authTier,
        authFallback: reason === "host_rejected" || reason === "cn_session_expired",
        degradedReason: reason,
        queryPayload: prepared.l0Query,
        tradeUrl: prepared.l0Shortlink,
        warnings: [
          ...sortWarning,
          ...(reason === "host_rejected"
            ? ["Rejected non-whitelisted/non-loopback Trade2 host; fell back to L0 shortlink."]
            : ["L0 Instant Buyout (securable) shortlink generated (0 Search API calls)."]),
        ],
      });
    }

    const state: {
      authFallback: boolean;
      httpStatus?: number | undefined;
      degradedReason?: Trade2DegradedReason | undefined;
      warnings: string[];
    } = { authFallback: false, warnings: [...sortWarning] };
    const searchPostBudget: SearchPostBudget = {
      used: 0,
      max: Math.max(1, Math.trunc(options.maxSearchPosts ?? this.defaultMaxSearchPosts)),
    };

    const first = await this.executePreparedPlan(
      lockedInput,
      prepared,
      options,
      searchPostBudget,
      state,
    );
    if (first !== "retry_guest") {
      return first;
    }

    if (searchPostBudget.used >= searchPostBudget.max) {
      state.warnings.push(
        `[search-post-cap] Single-search cap (${searchPostBudget.max} Search POST) reached after session rejection; returned strict Instant Buyout (securable) shortlink instead of firing a second Search POST.`,
      );
      return makeL0SearchResult({
        realm: options.realm,
        league: options.league,
        authTier: "guest",
        authFallback: true,
        httpStatus: state.httpStatus,
        degradedReason: state.degradedReason,
        queryPayload: prepared.l0Query,
        tradeUrl: prepared.l0Shortlink,
        warnings: state.warnings,
      });
    }

    // Seamless INTL/TW Auth -> Guest L1 degradation on 401/403/code=8/code=2 login rejection
    const guestPlan = prepareDualModeQuery(lockedInput, {
      realm: options.realm,
      league: options.league,
      authTier: "guest",
    });
    const second = await this.executePreparedPlan(
      lockedInput,
      guestPlan,
      options,
      searchPostBudget,
      state,
    );
    if (second !== "retry_guest") {
      return second;
    }
    return makeL0SearchResult({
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
