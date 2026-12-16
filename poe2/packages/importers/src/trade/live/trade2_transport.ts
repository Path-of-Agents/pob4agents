// SPDX-License-Identifier: GPL-3.0-only
import { AppError } from "@pob4agents/core";
import type { Trade2AuthTier, Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import type { NetHttpClient } from "../../http/net_http.js";
import type { GGGRateLimiter } from "../../http/rate_limiter.js";
import { isRecord, isUnknownArray } from "../../shared/guards.js";
import { applyTradeFilters, lockSecurableQuery, TRADE2_GAME_REALM } from "../securable.js";
import type { Trade2AuthProvider } from "./auth_guard.js";
import { extractRetryAfterSecFromError, runWithBounded429Retry } from "./rate_limit_retry.js";
import {
  extractTrade2PayloadError,
  formatTrade2ErrorMessage,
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
}

export interface RawSearchDispatchResult {
  readonly authTierUsed: Trade2AuthTier;
  readonly hostRejected?: boolean | undefined;
  readonly hostRejectedMsg?: string | undefined;
  readonly outcome?: RawSearchCallOutcome | undefined;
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
): Promise<RawSearchDispatchResult> {
  const locked = applyTradeFilters(lockSecurableQuery(body), { collapse: true });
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

  const limiter = ctx.getLimiter(realm);
  const { value, retryAfterSec } = await runWithBounded429Retry<RawSearchDispatchResult>({
    policy: "search",
    maxRetries: ctx.max429Retries,
    maxRetryWaitSec: ctx.maxRetryWaitSec,
    sleepMs: ctx.sleepMs,
    executeAttempt: async () => {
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
        let parsed: unknown = {};
        try {
          parsed = resp.body.length > 0 ? JSON.parse(resp.body.toString("utf8")) : {};
        } catch {
          parsed = {};
        }
        const payload = isRecord(parsed) ? parsed : {};
        const err = extractTrade2PayloadError(payload, (text) => ctx.auth.redact(text));
        return {
          httpStatus: resp.status,
          headers: resp.headers,
          value: {
            authTierUsed: authRes.authTier,
            outcome: {
              ok: resp.status >= 200 && resp.status < 300 && !err.hasError,
              httpStatus: resp.status,
              payload,
              ...(err.errorCode !== undefined ? { errorCode: err.errorCode } : {}),
              ...(err.errorMessage !== undefined ? { errorMessage: err.errorMessage } : {}),
              ...(err.classificationMessage !== undefined
                ? { classificationMessage: err.classificationMessage }
                : {}),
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
        let parsed: unknown = null;
        if (resp.body.length > 0) {
          try {
            parsed = JSON.parse(resp.body.toString("utf8"));
          } catch {
            parsed = null;
          }
        }
        const payload = isRecord(parsed) ? parsed : {};
        const err = extractTrade2PayloadError(payload, (text) => ctx.auth.redact(text));
        if (
          isTrade2SessionRejected(authRes.authTier, {
            httpStatus: resp.status,
            errorCode: err.errorCode,
            errorMessage: err.errorMessage,
            classificationMessage: err.classificationMessage,
          })
        ) {
          ctx.auth.markSessionExpired(realm);
          return {
            httpStatus: resp.status,
            headers: resp.headers,
            value: {
              ok: false,
              httpStatus: resp.status,
              sessionRejected: true,
              entries: [],
              ...(err.errorMessage !== undefined ? { errorMessage: err.errorMessage } : {}),
            },
          };
        }
        if (resp.status < 200 || resp.status >= 300 || err.hasError) {
          return {
            httpStatus: resp.status,
            headers: resp.headers,
            value: {
              ok: false,
              httpStatus: resp.status,
              sessionRejected: false,
              entries: [],
              ...(err.errorMessage !== undefined ? { errorMessage: err.errorMessage } : {}),
            },
          };
        }
        const batchEntries: Record<string, unknown>[] = [];
        if (isUnknownArray(payload.result)) {
          for (const entry of payload.result) {
            if (isRecord(entry)) {
              batchEntries.push(entry);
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
