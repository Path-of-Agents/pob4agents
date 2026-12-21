// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isRecord, readOptionalNumber } from "@pob4agents/core";
import { parseRateLimitHeaders } from "./rate_limiter.js";

export const DEFAULT_MAX_429_RETRIES = 2;
export const DEFAULT_MAX_429_RETRY_WAIT_SEC = 15;
export const DEFAULT_MAX_5XX_RETRIES = 2;
const DEFAULT_FALLBACK_429_WAIT_SEC = 2;
const DEFAULT_5XX_BASE_WAIT_MS = 500;
const RETRY_WAKE_BUFFER_MS = 150;

export function isRetryableGatewayStatus(httpStatus: number | undefined): boolean {
  return httpStatus === 502 || httpStatus === 503 || httpStatus === 504;
}

export interface Bounded429RetryDecision {
  readonly shouldRetry: boolean;
  readonly waitMs: number;
  readonly retryAfterSec?: number | undefined;
}

export interface Bounded429AttemptResult<T> {
  readonly value: T;
  readonly httpStatus?: number | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly isHtmlChallenge?: boolean | undefined;
  readonly retryTransientReason?: string | undefined;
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
  readonly max5xxRetries?: number | undefined;
  readonly sleepMs: (ms: number) => Promise<void>;
  readonly executeAttempt: () => Promise<Bounded429AttemptResult<T>>;
}): Promise<{ readonly value: T; readonly retryAfterSec?: number | undefined }> {
  const max5xxRetries = Math.max(0, Math.trunc(params.max5xxRetries ?? DEFAULT_MAX_5XX_RETRIES));
  let retries429 = 0;
  let retries5xx = 0;

  for (;;) {
    const res = await params.executeAttempt();
    if (res.httpStatus === 429) {
      const decision = computeBounded429RetryDecision({
        attempt: retries429,
        maxRetries: params.maxRetries,
        maxRetryWaitSec: params.maxRetryWaitSec,
        headers: res.headers,
        fallbackPolicy: params.policy,
      });
      if (!decision.shouldRetry) {
        return {
          value: res.value,
          ...(decision.retryAfterSec !== undefined
            ? { retryAfterSec: decision.retryAfterSec }
            : {}),
        };
      }
      retries429 += 1;
      await params.sleepMs(decision.waitMs);
      continue;
    }
    const shouldRetryTransient =
      (isRetryableGatewayStatus(res.httpStatus) && res.isHtmlChallenge !== true) ||
      res.retryTransientReason !== undefined;
    if (shouldRetryTransient && retries5xx < max5xxRetries) {
      const waitMs = DEFAULT_5XX_BASE_WAIT_MS * 2 ** Math.min(retries5xx, 3);
      retries5xx += 1;
      await params.sleepMs(waitMs);
      continue;
    }
    return { value: res.value };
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
