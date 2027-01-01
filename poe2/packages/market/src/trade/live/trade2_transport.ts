// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isRecord, isUnknownArray } from "@pob4agents/core";
import type { NetHttpClient } from "@pob4agents/platform";
import type { Trade2AuthTier, Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import {
  applyTradeFilters,
  lockSecurableQuery,
  TRADE2_GAME_REALM,
  withoutRejectedTrade2Sort,
} from "../securable.js";
import type { Trade2AuthProvider } from "./auth_guard.js";
import { extractRetryAfterSecFromError, runWithBounded429Retry } from "./rate_limit_retry.js";
import type { GGGRateLimiter } from "./rate_limiter.js";
import {
  extractTrade2PayloadError,
  formatTrade2ErrorMessage,
  isCloudflareHtmlChallengeResponse,
  isTrade2SessionRejected,
} from "./session_errors.js";

export const MAX_FETCH_BATCH_IDS = 10;

export interface Trade2TransportContext {
  readonly auth: Trade2AuthProvider;
  readonly http: NetHttpClient;
  readonly getLimiter: (realm: Trade2Realm) => GGGRateLimiter;
  readonly timeoutMs: number;
  readonly max429Retries: number;
  readonly maxRetryWaitSec: number;
  readonly sleepMs: (ms: number) => Promise<void>;
}

export interface RawSearchCallOutcome {
  readonly ok: boolean;
  readonly httpStatus: number;
  readonly payload: Record<string, unknown>;
  readonly retryAfterSec?: number | undefined;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly classificationMessage?: string | undefined;
  readonly isHtmlChallenge?: boolean | undefined;
  readonly anomalousNullTotal?: boolean | undefined;
}

const SENSITIVE_LISTING_KEYS: readonly string[] = ["hideout_token", "whisper_token", "whisper"];

function stripSensitiveListingTokens(entry: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(entry.listing)) {
    return entry;
  }
  const listing = entry.listing;
  let stripped = false;
  const cleanListing: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(listing)) {
    if (SENSITIVE_LISTING_KEYS.includes(k)) {
      stripped = true;
      continue;
    }
    cleanListing[k] = v;
  }
  return stripped ? { ...entry, listing: cleanListing } : entry;
}

function isAnomalousNullTotalSearchPayload(
  httpStatus: number,
  hasPayloadError: boolean,
  payload: Record<string, unknown>,
): boolean {
  if (httpStatus < 200 || httpStatus >= 300 || hasPayloadError) {
    return false;
  }
  const total = payload.total;
  return typeof total !== "number" || !Number.isFinite(total);
}

export interface SearchPostBudget {
  used: number;
  readonly max: number;
}

export interface RawSearchDispatchResult {
  readonly authTierUsed: Trade2AuthTier;
  readonly hostRejected?: boolean | undefined;
  readonly hostRejectedMsg?: string | undefined;
  readonly searchPostCapReached?: boolean | undefined;
  readonly outcome?: RawSearchCallOutcome | undefined;
  readonly submittedQuery?: Trade2QueryBody | undefined;
}

export interface FetchEntriesOutcome {
  readonly entries: Record<string, unknown>[];
  readonly sessionRejected: boolean;
  readonly failedHttpStatus?: number | undefined;
  readonly retryAfterSec?: number | undefined;
  readonly errorMessage?: string | undefined;
}

export async function postRawTrade2Search(
  ctx: Trade2TransportContext,
  realm: Trade2Realm,
  league: string,
  body: Trade2QueryBody,
  searchPostBudget?: SearchPostBudget | undefined,
): Promise<RawSearchDispatchResult> {
  const locked = applyTradeFilters(lockSecurableQuery(withoutRejectedTrade2Sort(body, realm)), {
    collapse: true,
  });
  const baseUrl = ctx.auth.getBaseUrl(realm).replace(/\/+$/, "");
  const endpoint = `${baseUrl}/api/trade2/search/${TRADE2_GAME_REALM}/${encodeURIComponent(league)}`;
  const authRes = ctx.auth.resolveRequestHeaders(realm, endpoint);
  if (!authRes.ok) {
    return {
      authTierUsed: authRes.authTier,
      hostRejected: true,
      hostRejectedMsg: authRes.errorMessage,
    };
  }

  if (searchPostBudget !== undefined && searchPostBudget.used >= searchPostBudget.max) {
    return {
      authTierUsed: authRes.authTier,
      searchPostCapReached: true,
      submittedQuery: locked,
    };
  }

  const remainingExtra =
    searchPostBudget !== undefined
      ? Math.max(0, searchPostBudget.max - searchPostBudget.used - 1)
      : undefined;
  const effective429Retries =
    remainingExtra !== undefined ? Math.min(ctx.max429Retries, remainingExtra) : ctx.max429Retries;
  const effective5xxRetries =
    remainingExtra !== undefined ? Math.min(2, remainingExtra) : undefined;

  const limiter = ctx.getLimiter(realm);
  const { value, retryAfterSec } = await runWithBounded429Retry<RawSearchDispatchResult>({
    policy: "search",
    maxRetries: effective429Retries,
    maxRetryWaitSec: ctx.maxRetryWaitSec,
    ...(effective5xxRetries !== undefined ? { max5xxRetries: effective5xxRetries } : {}),
    sleepMs: ctx.sleepMs,
    executeAttempt: async () => {
      if (searchPostBudget !== undefined) {
        searchPostBudget.used += 1;
      }
      const inFlightId = await limiter.beforeRequest("search");
      let respHeaders: Readonly<Record<string, string>> | undefined;
      try {
        const resp = await ctx.http.request({
          method: "POST",
          url: endpoint,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...authRes.headers,
          },
          body: JSON.stringify(locked),
          timeoutMs: ctx.timeoutMs,
        });
        respHeaders = resp.headers;
        const rawBodyText = resp.body.length > 0 ? resp.body.toString("utf8") : "";
        const isHtmlChallenge = isCloudflareHtmlChallengeResponse(
          resp.status,
          resp.headers,
          rawBodyText,
        );
        let parsed: unknown = {};
        if (!isHtmlChallenge && rawBodyText.length > 0) {
          try {
            parsed = JSON.parse(rawBodyText);
          } catch {
            parsed = {};
          }
        }
        const payload = isRecord(parsed) ? parsed : {};
        const err = extractTrade2PayloadError(payload, (text) => ctx.auth.redact(text));
        const anomalousNullTotal =
          !isHtmlChallenge && isAnomalousNullTotalSearchPayload(resp.status, err.hasError, payload);
        const fallbackErrMsg = isHtmlChallenge
          ? "Cloudflare HTML challenge blocked Trade2 request (configured session cookie preserved)."
          : anomalousNullTotal
            ? "Trade2 search returned HTTP 200 with missing/null total."
            : resp.status < 200 || resp.status >= 300
              ? formatTrade2ErrorMessage(rawBodyText, (text) => ctx.auth.redact(text))
              : undefined;
        const effectiveErrorMessage = err.errorMessage ?? fallbackErrMsg;
        return {
          httpStatus: resp.status,
          headers: resp.headers,
          isHtmlChallenge,
          ...(anomalousNullTotal ? { retryTransientReason: "null_total" } : {}),
          value: {
            authTierUsed: authRes.authTier,
            submittedQuery: locked,
            outcome: {
              ok:
                resp.status >= 200 &&
                resp.status < 300 &&
                !err.hasError &&
                !isHtmlChallenge &&
                !anomalousNullTotal,
              httpStatus: resp.status,
              payload,
              ...(err.errorCode !== undefined ? { errorCode: err.errorCode } : {}),
              ...(effectiveErrorMessage !== undefined
                ? { errorMessage: effectiveErrorMessage }
                : {}),
              ...(err.classificationMessage !== undefined
                ? { classificationMessage: err.classificationMessage }
                : {}),
              ...(isHtmlChallenge ? { isHtmlChallenge: true } : {}),
              ...(anomalousNullTotal ? { anomalousNullTotal: true } : {}),
            },
          },
        };
      } finally {
        await limiter.afterResponse("search", inFlightId, respHeaders);
      }
    },
  });
  if (retryAfterSec !== undefined && value.outcome !== undefined) {
    return { ...value, outcome: { ...value.outcome, retryAfterSec } };
  }
  return value;
}

interface SingleFetchBatchResult {
  readonly ok: boolean;
  readonly httpStatus: number;
  readonly sessionRejected: boolean;
  readonly entries: Record<string, unknown>[];
  readonly errorMessage?: string | undefined;
}

async function fetchSingleTrade2Batch(
  ctx: Trade2TransportContext,
  realm: Trade2Realm,
  endpoint: string,
  authRes: {
    readonly authTier: Trade2AuthTier;
    readonly headers: Readonly<Record<string, string>>;
  },
  limiter: GGGRateLimiter,
): Promise<{
  readonly value: SingleFetchBatchResult;
  readonly retryAfterSec?: number | undefined;
}> {
  return runWithBounded429Retry<SingleFetchBatchResult>({
    policy: "fetch",
    maxRetries: ctx.max429Retries,
    maxRetryWaitSec: ctx.maxRetryWaitSec,
    sleepMs: ctx.sleepMs,
    executeAttempt: async () => {
      const inFlightId = await limiter.beforeRequest("fetch");
      let respHeaders: Readonly<Record<string, string>> | undefined;
      try {
        const resp = await ctx.http.request({
          method: "GET",
          url: endpoint,
          headers: { Accept: "application/json", ...authRes.headers },
          timeoutMs: ctx.timeoutMs,
        });
        respHeaders = resp.headers;
        const rawBodyText = resp.body.length > 0 ? resp.body.toString("utf8") : "";
        const isHtmlChallenge = isCloudflareHtmlChallengeResponse(
          resp.status,
          resp.headers,
          rawBodyText,
        );
        let parsed: unknown = null;
        if (!isHtmlChallenge && rawBodyText.length > 0) {
          try {
            parsed = JSON.parse(rawBodyText);
          } catch {
            parsed = null;
          }
        }
        const payload = isRecord(parsed) ? parsed : {};
        const err = extractTrade2PayloadError(payload, (text) => ctx.auth.redact(text));
        const effectiveErrorMessage =
          err.errorMessage ??
          (isHtmlChallenge
            ? "Cloudflare HTML challenge blocked Trade2 fetch (configured session cookie preserved)."
            : undefined);
        if (
          isTrade2SessionRejected(authRes.authTier, {
            httpStatus: resp.status,
            errorCode: err.errorCode,
            errorMessage: effectiveErrorMessage,
            classificationMessage: err.classificationMessage,
            isHtmlChallenge,
          })
        ) {
          ctx.auth.markSessionExpired(realm);
          return {
            httpStatus: resp.status,
            headers: resp.headers,
            isHtmlChallenge,
            value: {
              ok: false,
              httpStatus: resp.status,
              sessionRejected: true,
              entries: [],
              ...(effectiveErrorMessage !== undefined
                ? { errorMessage: effectiveErrorMessage }
                : {}),
            },
          };
        }
        if (resp.status < 200 || resp.status >= 300 || err.hasError || isHtmlChallenge) {
          return {
            httpStatus: resp.status,
            headers: resp.headers,
            isHtmlChallenge,
            value: {
              ok: false,
              httpStatus: resp.status,
              sessionRejected: false,
              entries: [],
              ...(effectiveErrorMessage !== undefined
                ? { errorMessage: effectiveErrorMessage }
                : {}),
            },
          };
        }
        const batchEntries: Record<string, unknown>[] = [];
        if (isUnknownArray(payload.result)) {
          for (const entry of payload.result) {
            if (isRecord(entry)) {
              batchEntries.push(stripSensitiveListingTokens(entry));
            }
          }
        }
        return {
          httpStatus: resp.status,
          headers: resp.headers,
          value: {
            ok: true,
            httpStatus: resp.status,
            sessionRejected: false,
            entries: batchEntries,
          },
        };
      } finally {
        await limiter.afterResponse("fetch", inFlightId, respHeaders);
      }
    },
  });
}

export async function fetchTrade2EntriesWithOutcome(
  ctx: Trade2TransportContext,
  realm: Trade2Realm,
  ids: readonly string[],
  queryId: string,
  maxBatches = 5,
): Promise<FetchEntriesOutcome> {
  const out: Record<string, unknown>[] = [];
  const baseUrl = ctx.auth.getBaseUrl(realm).replace(/\/+$/, "");
  const limiter = ctx.getLimiter(realm);
  const cleanIds = ids.map((s) => s.trim()).filter((s) => s.length > 0);
  const capped = cleanIds.slice(0, Math.max(1, maxBatches) * MAX_FETCH_BATCH_IDS);

  for (let start = 0; start < capped.length; start += MAX_FETCH_BATCH_IDS) {
    const chunk = capped.slice(start, start + MAX_FETCH_BATCH_IDS).join(",");
    const endpoint = `${baseUrl}/api/trade2/fetch/${chunk}?query=${encodeURIComponent(queryId)}&realm=${TRADE2_GAME_REALM}`;
    const authRes = ctx.auth.resolveRequestHeaders(realm, endpoint);
    if (!authRes.ok) {
      return {
        entries: out,
        sessionRejected: false,
        ...(authRes.errorMessage !== undefined ? { errorMessage: authRes.errorMessage } : {}),
      };
    }
    let batchResult: {
      readonly value: SingleFetchBatchResult;
      readonly retryAfterSec?: number | undefined;
    };
    try {
      batchResult = await fetchSingleTrade2Batch(ctx, realm, endpoint, authRes, limiter);
    } catch (err) {
      const retrySec = extractRetryAfterSecFromError(err);
      const safeMsg = formatTrade2ErrorMessage(
        err instanceof Error ? err.message : undefined,
        (text) => ctx.auth.redact(text),
      );
      return {
        entries: out,
        sessionRejected: false,
        failedHttpStatus: err instanceof AppError && err.code === "POE2-RATE-LIMITED" ? 429 : 503,
        ...(retrySec !== undefined ? { retryAfterSec: retrySec } : {}),
        ...(safeMsg !== undefined ? { errorMessage: safeMsg } : {}),
      };
    }
    if (!batchResult.value.ok) {
      return {
        entries: out,
        sessionRejected: batchResult.value.sessionRejected,
        failedHttpStatus: batchResult.value.httpStatus,
        ...(batchResult.retryAfterSec !== undefined
          ? { retryAfterSec: batchResult.retryAfterSec }
          : {}),
        ...(batchResult.value.errorMessage !== undefined
          ? { errorMessage: batchResult.value.errorMessage }
          : {}),
      };
    }
    out.push(...batchResult.value.entries);
  }
  return { entries: out, sessionRejected: false };
}
