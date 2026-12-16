// SPDX-License-Identifier: GPL-3.0-only
import { AppError, readOptionalNumber } from "@pob4agents/core";
import { parseRateLimitHeaders } from "../../http/rate_limiter.js";
import { isRecord } from "../../shared/guards.js";

export const DEFAULT_MAX_429_RETRIES = 2;
export const DEFAULT_MAX_429_RETRY_WAIT_SEC = 15;
const DEFAULT_FALLBACK_429_WAIT_SEC = 2;
const RETRY_WAKE_BUFFER_MS = 150;

export interface Bounded429RetryDecision {
  readonly shouldRetry: boolean;
  readonly waitMs: number;
  readonly retryAfterSec?: number | undefined;
}

export interface Bounded429AttemptResult<T> {
  readonly value: T;
  readonly httpStatus?: number | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export function defaultTrade2Sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

export function extractRetryAfterSecFromError(err: unknown): number | undefined {
  if (err instanceof AppError && isRecord(err.details)) {
    const val = readOptionalNumber(err.details, "retryAfterSec");
    if (val !== undefined && val > 0) {
      return Math.ceil(val);
    }
  }
  return undefined;
}

/**
 * Derive the effective retry wait (in seconds) from `Retry-After` and `X-Rate-Limit-*-State`
 * active penalty timeouts, including responses that omit `X-Rate-Limit-Rules`.
 */
export function resolveRateLimitRetryWaitSec(
  headers: Readonly<Record<string, string>> | undefined,
  fallbackPolicy: string,
): number | null {
  if (headers === undefined) {
    return null;
  }
  const parsed = parseRateLimitHeaders(headers, fallbackPolicy);
  let maxTimeoutSec = 0;
  for (const rule of parsed.rules) {
    for (const st of rule.states) {
      if (st.activeTimeoutSec > maxTimeoutSec) {
        maxTimeoutSec = st.activeTimeoutSec;
      }
    }
  }
  const headerRetrySec =
    parsed.retryAfterSec !== null && parsed.retryAfterSec > 0 ? parsed.retryAfterSec : 0;
  const best = Math.max(headerRetrySec, maxTimeoutSec);
  return best > 0 ? best : null;
}

export function computeBounded429RetryDecision(params: {
  readonly attempt: number;
  readonly maxRetries: number;
  readonly maxRetryWaitSec: number;
  readonly headers: Readonly<Record<string, string>> | undefined;
  readonly fallbackPolicy: string;
}): Bounded429RetryDecision {
  const headerWaitSec = resolveRateLimitRetryWaitSec(params.headers, params.fallbackPolicy);
  const roundedHeaderSec = headerWaitSec !== null ? Math.ceil(headerWaitSec) : undefined;
  if (params.attempt >= params.maxRetries) {
    return {
      shouldRetry: false,
      waitMs: 0,
      ...(roundedHeaderSec !== undefined ? { retryAfterSec: roundedHeaderSec } : {}),
    };
  }
  const effectiveWaitSec =
    headerWaitSec ?? DEFAULT_FALLBACK_429_WAIT_SEC * 2 ** Math.min(params.attempt, 3);
  if (effectiveWaitSec > params.maxRetryWaitSec) {
    return {
      shouldRetry: false,
      waitMs: 0,
      retryAfterSec: Math.ceil(effectiveWaitSec),
    };
  }
  return {
    shouldRetry: true,
    waitMs: Math.ceil(effectiveWaitSec * 1000) + RETRY_WAKE_BUFFER_MS,
    retryAfterSec: Math.ceil(effectiveWaitSec),
  };
}

export async function runWithBounded429Retry<T>(params: {
  readonly policy: "search" | "fetch";
  readonly maxRetries: number;
  readonly maxRetryWaitSec: number;
  readonly sleepMs: (ms: number) => Promise<void>;
  readonly executeAttempt: () => Promise<Bounded429AttemptResult<T>>;
}): Promise<{ readonly value: T; readonly retryAfterSec?: number | undefined }> {
  for (let attempt = 0; ; attempt += 1) {
    const res = await params.executeAttempt();
    if (res.httpStatus !== 429) {
      return { value: res.value };
    }
    const decision = computeBounded429RetryDecision({
      attempt,
      maxRetries: params.maxRetries,
      maxRetryWaitSec: params.maxRetryWaitSec,
      headers: res.headers,
      fallbackPolicy: params.policy,
    });
    if (!decision.shouldRetry) {
      return {
        value: res.value,
        ...(decision.retryAfterSec !== undefined ? { retryAfterSec: decision.retryAfterSec } : {}),
      };
    }
    await params.sleepMs(decision.waitMs);
  }
}

export function formatRateLimitedWarning(
  kind: "search" | "fetch",
  retryAfterSec?: number,
  detail?: string,
): string {
  const retryPart = retryAfterSec !== undefined ? `, retryAfterSec=${retryAfterSec}s` : "";
  const detailPart = detail !== undefined && detail.length > 0 ? `: ${detail}` : "";
  if (kind === "search") {
    return `Trade2 rate limit hit (HTTP 429${retryPart})${detailPart}; degraded cleanly to L0 shortlink.`;
  }
  return `Trade2 fetch rate limit hit (HTTP 429${retryPart})${detailPart}; degraded to L0 shortlink.`;
}
