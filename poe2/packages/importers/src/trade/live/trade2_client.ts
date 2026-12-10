// SPDX-License-Identifier: GPL-3.0-only
import { AppError, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import type {
  Trade2AuthTier,
  Trade2DegradedReason,
  Trade2QueryBody,
  Trade2Realm,
} from "@pob4agents/schema";
import { createNetHttpClient, type NetHttpClient } from "../../http/net_http.js";
import { type GGGRateLimiter, getGGGRateLimiter } from "../../http/rate_limiter.js";
import type { CxPriceBook } from "../../market/cx_valuation.js";
import { isRecord, isUnknownArray } from "../../shared/guards.js";
import { type DualModePreparedQuery, prepareDualModeQuery } from "../complexity.js";
import {
  applyTradeFilters,
  buildTrade2Shortlink,
  buildTrade2WebResultUrl,
  lockSecurableQuery,
  TRADE2_GAME_REALM,
} from "../securable.js";
import { createTrade2AuthProvider, type Trade2AuthProvider } from "./auth_guard.js";
import {
  type CompactListingRow,
  compactTradeListing,
  deduplicateListingsByAccount,
  rerankListingsLocally,
} from "./listings_valuation.js";

export const MAX_FETCH_BATCH_IDS = 10;
const AUTH_RETRY_FILTER_CAPS = [12, 6] as const;

export interface Trade2ClientOptions {
  readonly authProvider?: Trade2AuthProvider | undefined;
  readonly httpClient?: NetHttpClient | undefined;
  readonly rateLimiterFactory?: ((realm: Trade2Realm) => GGGRateLimiter) | undefined;
  readonly timeoutMs?: number | undefined;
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

interface RawSearchCallOutcome {
  readonly ok: boolean;
  readonly httpStatus: number;
  readonly payload: Record<string, unknown>;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
}

interface RawSearchDispatchResult {
  readonly authTierUsed: Trade2AuthTier;
  readonly hostRejected?: boolean | undefined;
  readonly hostRejectedMsg?: string | undefined;
  readonly outcome?: RawSearchCallOutcome | undefined;
}

interface FetchEntriesOutcome {
  readonly entries: Record<string, unknown>[];
  readonly sessionRejected: boolean;
  readonly failedHttpStatus?: number | undefined;
  readonly errorMessage?: string | undefined;
}

const FETCH_CODE2_SESSION_RE =
  /\b(?:logging\s+in|logged\s+in|log\s*in|session|unauthori[sz]ed|unauthenticated|authenticat(?:ion|ed))\b/i;

function classifySessionFailure(authTier: Trade2AuthTier, outcome: RawSearchCallOutcome): boolean {
  // Only classify as an expired/rejected configured cookie when an authenticated session was actually sent.
  if (authTier !== "auth") {
    return false;
  }
  return (
    outcome.httpStatus === 401 ||
    outcome.httpStatus === 403 ||
    outcome.errorCode === 8 ||
    outcome.errorCode === 2
  );
}

function classifyFetchSessionFailure(
  authTier: Trade2AuthTier,
  httpStatus: number,
  errorCode: number | undefined,
  errorMessage: string | undefined,
): boolean {
  if (authTier !== "auth") {
    return false;
  }
  if (httpStatus === 401 || httpStatus === 403 || errorCode === 8) {
    return true;
  }
  return errorCode === 2 && errorMessage !== undefined && FETCH_CODE2_SESSION_RE.test(errorMessage);
}

function isComplexityError(outcome: RawSearchCallOutcome): boolean {
  if (outcome.httpStatus === 401 || outcome.httpStatus === 403) {
    return false;
  }
  const msgLow = (outcome.errorMessage ?? "").toLowerCase();
  return outcome.errorCode === 2 && msgLow.includes("complex") && !msgLow.includes("logging in");
}

function makeL0Result(params: {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly authFallback: boolean;
  readonly httpStatus?: number | undefined;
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
 * - Coordinates cross-process rate limits via `GGGRateLimiter`.
 * - Gracefully degrades on `401`/`403`/`code=2 logging in`/`code=8`/`429`/offline with zero cookie leak.
 */
export class Trade2Client {
  private readonly auth: Trade2AuthProvider;
  private readonly http: NetHttpClient;
  private readonly getLimiter: (realm: Trade2Realm) => GGGRateLimiter;
  private readonly timeoutMs: number;

  constructor(options: Trade2ClientOptions = {}) {
    this.auth = options.authProvider ?? createTrade2AuthProvider();
    this.http = options.httpClient ?? createNetHttpClient();
    this.getLimiter =
      options.rateLimiterFactory ?? ((realm: Trade2Realm) => getGGGRateLimiter(realm));
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  getAuthTier(realm: Trade2Realm): Trade2AuthTier {
    return this.auth.getAuthContext(realm).authTier;
  }

  private async postRawSearch(
    realm: Trade2Realm,
    league: string,
    body: Trade2QueryBody,
  ): Promise<RawSearchDispatchResult> {
    const locked = applyTradeFilters(lockSecurableQuery(body), { collapse: true });
    const baseUrl = this.auth.getBaseUrl(realm).replace(/\/+$/, "");
    const endpoint = `${baseUrl}/api/trade2/search/${TRADE2_GAME_REALM}/${encodeURIComponent(league)}`;
    const authRes = this.auth.resolveRequestHeaders(realm, endpoint);
    if (!authRes.ok) {
      return {
        authTierUsed: authRes.authTier,
        hostRejected: true,
        hostRejectedMsg: authRes.errorMessage,
      };
    }

    const limiter = this.getLimiter(realm);
    const inFlightId = await limiter.beforeRequest("search");
    let respHeaders: Readonly<Record<string, string>> | undefined;
    try {
      const resp = await this.http.request({
        method: "POST",
        url: endpoint,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...authRes.headers,
        },
        body: JSON.stringify(locked),
        timeoutMs: this.timeoutMs,
      });
      respHeaders = resp.headers;
      let parsed: unknown = {};
      try {
        parsed = resp.body.length > 0 ? JSON.parse(resp.body.toString("utf8")) : {};
      } catch {
        parsed = {};
      }
      const payload = isRecord(parsed) ? parsed : {};
      const errObj = isRecord(payload.error) ? payload.error : null;
      const errCode = errObj !== null ? readOptionalNumber(errObj, "code") : undefined;
      const errMsg =
        errObj !== null ? this.auth.redact(readOptionalString(errObj, "message") ?? "") : undefined;
      return {
        authTierUsed: authRes.authTier,
        outcome: {
          ok: resp.status >= 200 && resp.status < 300 && errObj === null,
          httpStatus: resp.status,
          payload,
          ...(errCode !== undefined ? { errorCode: errCode } : {}),
          ...(errMsg !== undefined ? { errorMessage: errMsg } : {}),
        },
      };
    } finally {
      await limiter.afterResponse("search", inFlightId, respHeaders);
    }
  }

  private async fetchEntriesWithOutcome(
    realm: Trade2Realm,
    ids: readonly string[],
    queryId: string,
    maxBatches = 5,
  ): Promise<FetchEntriesOutcome> {
    const out: Record<string, unknown>[] = [];
    const baseUrl = this.auth.getBaseUrl(realm).replace(/\/+$/, "");
    const limiter = this.getLimiter(realm);
    const cleanIds = ids.map((s) => s.trim()).filter((s) => s.length > 0);
    const capped = cleanIds.slice(0, Math.max(1, maxBatches) * MAX_FETCH_BATCH_IDS);

    for (let start = 0; start < capped.length; start += MAX_FETCH_BATCH_IDS) {
      const chunk = capped.slice(start, start + MAX_FETCH_BATCH_IDS).join(",");
      const endpoint = `${baseUrl}/api/trade2/fetch/${chunk}?query=${encodeURIComponent(queryId)}&realm=${TRADE2_GAME_REALM}`;
      const authRes = this.auth.resolveRequestHeaders(realm, endpoint);
      if (!authRes.ok) {
        return {
          entries: out,
          sessionRejected: false,
          ...(authRes.errorMessage !== undefined ? { errorMessage: authRes.errorMessage } : {}),
        };
      }
      const inFlightId = await limiter.beforeRequest("fetch");
      let respHeaders: Readonly<Record<string, string>> | undefined;
      try {
        const resp = await this.http.request({
          method: "GET",
          url: endpoint,
          headers: { Accept: "application/json", ...authRes.headers },
          timeoutMs: this.timeoutMs,
        });
        respHeaders = resp.headers;
        let parsed: unknown = null;
        if (resp.body.length > 0) {
          try {
            parsed = JSON.parse(resp.body.toString("utf8"));
          } catch {
            parsed = null;
          }
        }
        const payload = isRecord(parsed) ? parsed : {};
        const errObj = isRecord(payload.error) ? payload.error : null;
        const errCode = errObj !== null ? readOptionalNumber(errObj, "code") : undefined;
        const errMsg =
          errObj !== null
            ? this.auth.redact(readOptionalString(errObj, "message") ?? "")
            : undefined;
        if (classifyFetchSessionFailure(authRes.authTier, resp.status, errCode, errMsg)) {
          this.auth.markSessionExpired(realm);
          return {
            entries: out,
            sessionRejected: true,
            failedHttpStatus: resp.status,
            ...(errMsg !== undefined ? { errorMessage: errMsg } : {}),
          };
        }
        if (resp.status < 200 || resp.status >= 300 || errObj !== null) {
          return {
            entries: out,
            sessionRejected: false,
            failedHttpStatus: resp.status,
            ...(errMsg !== undefined ? { errorMessage: errMsg } : {}),
          };
        }
        if (isUnknownArray(payload.result)) {
          for (const entry of payload.result) {
            if (isRecord(entry)) {
              out.push(entry);
            }
          }
        }
      } finally {
        await limiter.afterResponse("fetch", inFlightId, respHeaders);
      }
    }
    return { entries: out, sessionRejected: false };
  }

  async fetchEntries(
    realm: Trade2Realm,
    ids: readonly string[],
    queryId: string,
    maxBatches = 5,
  ): Promise<Record<string, unknown>[]> {
    const res = await this.fetchEntriesWithOutcome(realm, ids, queryId, maxBatches);
    return res.entries;
  }

  private async runWithComplexityRetries(
    realm: Trade2Realm,
    league: string,
    query: Trade2QueryBody,
    isAuthWeight: boolean,
  ): Promise<RawSearchDispatchResult> {
    let current = query;
    const weightGroup = (query.query.stats ?? [])[0];
    const origFilters = weightGroup?.type === "weight" ? weightGroup.filters : [];
    const caps = isAuthWeight ? AUTH_RETRY_FILTER_CAPS.filter((c) => c < origFilters.length) : [];

    for (let attempt = 0; attempt <= caps.length; attempt += 1) {
      if (attempt > 0 && weightGroup !== undefined) {
        const cap = caps[attempt - 1] ?? 6;
        const nextStats = (query.query.stats ?? []).map((g, i) =>
          i === 0 ? { ...g, filters: origFilters.slice(0, cap) } : g,
        );
        current = lockSecurableQuery({ ...query, query: { ...query.query, stats: nextStats } });
      }
      const res = await this.postRawSearch(realm, league, current);
      if (res.hostRejected === true || res.outcome === undefined) {
        return res;
      }
      if (res.outcome.ok || !isComplexityError(res.outcome) || attempt === caps.length) {
        return res;
      }
    }
    return this.postRawSearch(realm, league, current);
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
    ): Trade2LiveSearchResult =>
      makeL0Result({
        realm: options.realm,
        league: options.league,
        authTier,
        authFallback,
        httpStatus,
        degradedReason,
        queryPayload: plan.l0Query,
        tradeUrl: plan.l0Shortlink,
        warnings: state.warnings,
      });

    const onSessionRejected = (httpStatus?: number): Trade2LiveSearchResult | "retry_guest" => {
      state.degradedReason = this.auth.markSessionExpired(options.realm);
      state.authFallback = true;
      if (httpStatus !== undefined) {
        state.httpStatus = httpStatus;
      }
      if (this.auth.hasConfiguredSession(options.realm)) {
        const notice = this.auth.getSessionExpiredNotice(options.realm);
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

    let rawRes: RawSearchDispatchResult;
    try {
      rawRes = await this.runWithComplexityRetries(
        options.realm,
        options.league,
        plan.liveQuery,
        plan.mode === "auth_l1",
      );
    } catch (err) {
      const isRate = err instanceof AppError && err.code === "POE2-RATE-LIMITED";
      state.warnings.push(
        this.auth.redact(
          err instanceof Error ? err.message : "Trade2 request failed; degraded to L0.",
        ),
      );
      return toL0(this.getAuthTier(options.realm), isRate ? "rate_limited" : "http_error");
    }

    if (rawRes.hostRejected === true || rawRes.outcome === undefined) {
      state.warnings.push(
        rawRes.hostRejectedMsg ?? "Blocked non-whitelisted host; degraded to L0.",
      );
      return toL0(rawRes.authTierUsed, "host_rejected", true);
    }

    const outcome = rawRes.outcome;
    state.httpStatus = outcome.httpStatus;

    if (outcome.httpStatus === 429) {
      state.warnings.push("Trade2 rate limit hit (HTTP 429); degraded cleanly to L0 shortlink.");
      return toL0(rawRes.authTierUsed, "rate_limited", state.authFallback, 429);
    }

    if (classifySessionFailure(rawRes.authTierUsed, outcome)) {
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
        ? await this.fetchEntriesWithOutcome(options.realm, pickedIds, queryId, maxBatches)
        : { entries: [], sessionRejected: false };

    if (fetchOutcome.sessionRejected) {
      return onSessionRejected(fetchOutcome.failedHttpStatus);
    }

    if (fetchOutcome.failedHttpStatus !== undefined && fetchOutcome.entries.length === 0) {
      const fetchStatus = fetchOutcome.failedHttpStatus;
      state.httpStatus = fetchStatus;
      state.warnings.push(
        `Trade2 fetch HTTP ${fetchStatus}${fetchOutcome.errorMessage ? `: ${fetchOutcome.errorMessage}` : ""}; degraded to L0 shortlink.`,
      );
      return toL0(
        rawRes.authTierUsed,
        state.degradedReason ?? (fetchStatus === 429 ? "rate_limited" : "http_error"),
        state.authFallback,
        fetchStatus,
      );
    }

    const rawEntries = fetchOutcome.entries;
    const compact = rawEntries
      .map((e) => compactTradeListing(e, options.priceBook?.pricesByKey))
      .filter((r): r is CompactListingRow => r !== null);

    const hasWeights = Object.keys(plan.localWeights).length > 0;
    const ranked =
      plan.mode === "guest_l1" && hasWeights
        ? rerankListingsLocally(compact, plan.localWeights)
        : compact;
    const dedup = deduplicateListingsByAccount(
      ranked,
      plan.mode === "guest_l1" && hasWeights ? "score" : "price",
    );

    return {
      ok: true,
      game: "poe2",
      tier: "L1",
      realm: options.realm,
      league: options.league,
      authTier: rawRes.authTierUsed,
      authFallback: state.authFallback,
      httpStatus: outcome.httpStatus,
      ...(state.degradedReason !== undefined ? { degradedReason: state.degradedReason } : {}),
      queryId,
      total,
      queryPayload: plan.liveQuery,
      tradeUrl: plan.l0Shortlink,
      searchUrl:
        queryId !== null ? buildTrade2WebResultUrl(options.realm, options.league, queryId) : null,
      rawFetchedCount: compact.length,
      distinctAccounts: dedup.distinctAccounts,
      listings: dedup.rows,
      rawEntries,
      warnings: state.warnings,
    };
  }

  /**
   * Execute dual-mode `#21` live search (Auth L1 `weight <= 160`, Guest L1 `count <= 45` + local rerank,
   * or L0 shortlink fallback on CN no-cookie / 401 / 403 / 429 / offline).
   */
  async search(options: Trade2LiveSearchOptions): Promise<Trade2LiveSearchResult> {
    const lockedInput = lockSecurableQuery(options.queryBody);
    const ctx = this.auth.getAuthContext(options.realm);

    if (options.offline === true || this.http.offline) {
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

    // Seamless INTL/TW Auth -> Guest L1 degradation on 401/403/code=2 logging in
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
