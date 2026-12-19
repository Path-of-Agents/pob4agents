// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { isProgrammingError, UpdateAppError } from "@pob4agents/platform";
import { isGitCodeUrl, MAX_DOWNLOAD_CONCURRENCY, MIN_DOWNLOAD_CONCURRENCY } from "../constants.js";
import { EngineLockError, toNetworkUpdateError } from "../errors.js";
import type { HttpFetcher, HttpFetchInit, HttpFetchResponse } from "./http_types.js";
import { isSignatureVerificationError } from "./signature.js";

export const DEFAULT_MAX_DOWNLOAD_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_BASE_MS = 500;
export const DEFAULT_BACKOFF_MAX_MS = 15_000;
export const DEFAULT_MAX_RETRY_AFTER_MS = 30_000;

const RATE_LIMIT_STATUSES: ReadonlySet<number> = new Set([429, 503]);
const TRANSIENT_SERVER_STATUSES: ReadonlySet<number> = new Set([500, 502, 504]);
const DEFAULT_ACCEPT_STATUSES: ReadonlySet<number> = new Set([200]);

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

function abortErrorOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Download aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortErrorOf(signal);
  }
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortErrorOf(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(
        signal !== undefined ? abortErrorOf(signal) : new DOMException("Aborted", "AbortError"),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function sleepWithAbort(
  sleep: SleepFn,
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  if (ms <= 0) {
    return;
  }
  if (signal === undefined) {
    await sleep(ms);
    return;
  }
  if (sleep === defaultSleep) {
    await defaultSleep(ms, signal);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(abortErrorOf(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(sleep(ms, signal)).then(
      () => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Parse an HTTP `Retry-After` header (RFC 9110 delta-seconds or HTTP-date) into
 * milliseconds, clamped to `[0, maxMs]` so hostile/broken values cannot hang.
 */
export function parseRetryAfterMs(
  headerValue: string | undefined,
  options: {
    readonly nowMs?: number | undefined;
    readonly maxMs?: number | undefined;
  } = {},
): number | null {
  if (headerValue === undefined) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const maxMs = Math.max(0, options.maxMs ?? DEFAULT_MAX_RETRY_AFTER_MS);
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(secs)) {
      return maxMs;
    }
    return Math.min(maxMs, Math.max(0, secs * 1000));
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isNaN(targetMs)) {
    return null;
  }
  const nowMs = options.nowMs ?? Date.now();
  return Math.min(maxMs, Math.max(0, targetMs - nowMs));
}

/**
 * Bounded exponential backoff with jitter (`[0.5x, 1.0x]`) for retries without
 * an explicit `Retry-After` header.
 */
export function computeBackoffMs(
  attempt: number,
  options: {
    readonly baseMs?: number | undefined;
    readonly maxMs?: number | undefined;
    readonly random?: (() => number) | undefined;
  } = {},
): number {
  const baseMs = Math.max(0, options.baseMs ?? DEFAULT_BACKOFF_BASE_MS);
  const maxMs = Math.max(baseMs, options.maxMs ?? DEFAULT_BACKOFF_MAX_MS);
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const rawRand = options.random ? options.random() : Math.random();
  const unit = Number.isFinite(rawRand) ? Math.min(1, Math.max(0, rawRand)) : 0.5;
  return Math.round(exp * (0.5 + 0.5 * unit));
}

export interface ConcurrencyPermit {
  readonly generation: number;
  release(): void;
}

/**
 * Shared adaptive concurrency limiter for bulk engine downloads.
 * Starts at `initialLimit` (default 12), steps down to `4` on the first
 * rate-limit wave and down to `2` on sustained rate-limiting, while also
 * honoring a shared cooldown window from `Retry-After` / backoff.
 */
export class AdaptiveConcurrencyLimiter {
  private currentLimit: number;
  private activeCount = 0;
  private generation = 0;
  private pauseUntilMs = 0;
  private readonly waiters: Array<() => boolean> = [];
  private readonly sleep: SleepFn;
  private readonly now: () => number;

  constructor(
    initialLimit: number,
    options: {
      readonly sleep?: SleepFn | undefined;
      readonly now?: (() => number) | undefined;
    } = {},
  ) {
    const clamped = Math.min(
      MAX_DOWNLOAD_CONCURRENCY,
      Math.max(MIN_DOWNLOAD_CONCURRENCY, Math.floor(initialLimit)),
    );
    this.currentLimit = Number.isFinite(clamped) ? clamped : 12;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
  }

  get limit(): number {
    return this.currentLimit;
  }

  get active(): number {
    return this.activeCount;
  }

  async acquire(signal?: AbortSignal): Promise<ConcurrencyPermit> {
    let observedPauseTarget = 0;
    let waitedForSlot = false;
    try {
      while (true) {
        throwIfAborted(signal);
        const target = this.pauseUntilMs;
        if (target > observedPauseTarget) {
          observedPauseTarget = target;
          const waitPause = target - this.now();
          if (waitPause > 0) {
            await sleepWithAbort(this.sleep, waitPause, signal);
            continue;
          }
        }
        if (this.activeCount < this.currentLimit) {
          this.activeCount += 1;
          waitedForSlot = false;
          const permitGen = this.generation;
          let released = false;
          return {
            generation: permitGen,
            release: () => {
              if (released) {
                return;
              }
              released = true;
              this.activeCount = Math.max(0, this.activeCount - 1);
              this.drainWaiters();
            },
          };
        }
        waitedForSlot = true;
        await this.waitForSlot(signal);
      }
    } catch (err) {
      if (waitedForSlot) {
        // Woken or aborted before occupying a slot: relay the permit to the next live waiter.
        this.drainWaiters();
      }
      throw err;
    }
  }

  onRateLimited(permitGeneration: number, pauseMs: number): void {
    if (pauseMs > 0) {
      this.pauseUntilMs = Math.max(this.pauseUntilMs, this.now() + pauseMs);
    }
    if (permitGeneration !== this.generation) {
      return;
    }
    const nextLimit = this.currentLimit > 4 ? 4 : Math.min(this.currentLimit, 2);
    if (nextLimit < this.currentLimit) {
      this.currentLimit = nextLimit;
      this.generation += 1;
    }
  }

  private waitForSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(abortErrorOf(signal));
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const wake = (): boolean => {
        if (settled) {
          return false;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) {
          reject(abortErrorOf(signal));
          return false;
        }
        resolve();
        return true;
      };
      const onAbort = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        const idx = this.waiters.indexOf(wake);
        if (idx >= 0) {
          this.waiters.splice(idx, 1);
        } else {
          this.drainWaiters();
        }
        reject(
          signal !== undefined ? abortErrorOf(signal) : new DOMException("Aborted", "AbortError"),
        );
      };
      this.waiters.push(wake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private drainWaiters(): void {
    const slots = Math.max(0, this.currentLimit - this.activeCount);
    let woken = 0;
    while (woken < slots && this.waiters.length > 0) {
      const wake = this.waiters.shift();
      if (wake?.()) {
        woken += 1;
      }
    }
  }
}

export interface FetchWithRetryOptions {
  readonly fetcher: HttpFetcher;
  readonly label: string;
  readonly limiter?: AdaptiveConcurrencyLimiter | undefined;
  readonly acceptStatuses?: ReadonlySet<number> | undefined;
  /** Treat HTTP 200 with a 0-byte body as a retryable transient network/CDN error. */
  readonly rejectEmptyBody?: boolean | undefined;
  /** Retry thrown transport/network errors (default `true`). */
  readonly retryOnTransportError?: boolean | undefined;
  /** Retry transient HTTP 429/5xx statuses (default `true`). */
  readonly retryOnHttpStatus?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxAttempts?: number | undefined;
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxRetryAfterMs?: number | undefined;
  readonly sleep?: SleepFn | undefined;
  readonly random?: (() => number) | undefined;
  readonly now?: (() => number) | undefined;
}

const NON_RETRYABLE_UPDATE_REASONS: ReadonlySet<string> = new Set([
  "max_bytes_exceeded",
  "invalid_url",
  "invalid_redirect",
]);

function isNonRetryableError(err: unknown): boolean {
  if (isProgrammingError(err) || isSignatureVerificationError(err)) {
    return true;
  }
  // A GitCode wait inside the fetcher found the engine lock taken over: stop, never retry.
  if (err instanceof EngineLockError) {
    return true;
  }
  if (err instanceof AppError && err.code === "POE2-INVALID-ARGS") {
    return true;
  }
  if (
    err instanceof UpdateAppError &&
    typeof err.details?.reason === "string" &&
    NON_RETRYABLE_UPDATE_REASONS.has(err.details.reason)
  ) {
    return true;
  }
  return false;
}

/**
 * Execute an HTTP download with bounded retries, HTTP 429/503 `Retry-After`
 * parsing, adaptive concurrency step-down, cancellation propagation, and
 * unified network error mapping (never swallowing programming bugs).
 */
export async function fetchWithRetry(
  url: string,
  init: HttpFetchInit,
  options: FetchWithRetryOptions,
): Promise<HttpFetchResponse> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_DOWNLOAD_ATTEMPTS);
  const acceptStatuses = options.acceptStatuses ?? DEFAULT_ACCEPT_STATUSES;
  const retryOnTransportError = options.retryOnTransportError !== false;
  const retryOnHttpStatus = options.retryOnHttpStatus !== false;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const signal = options.signal ?? init.signal;
  const effectiveInit: HttpFetchInit = signal !== undefined ? { ...init, signal } : init;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    throwIfAborted(signal);
    const permit = options.limiter ? await options.limiter.acquire(signal) : null;
    let resp: HttpFetchResponse;
    try {
      throwIfAborted(signal);
      resp = await options.fetcher(url, effectiveInit);
    } catch (err) {
      permit?.release();
      if (isNonRetryableError(err)) {
        throw err;
      }
      if (signal?.aborted) {
        throw abortErrorOf(signal);
      }
      const wrapped = toNetworkUpdateError(err, {
        label: options.label,
        url,
        ...(init.timeoutMs !== undefined ? { timeoutMs: init.timeoutMs } : {}),
        ...(init.idleTimeoutMs !== undefined ? { idleTimeoutMs: init.idleTimeoutMs } : {}),
      });
      lastErr = wrapped;
      if (!retryOnTransportError || attempt + 1 >= maxAttempts) {
        throw wrapped;
      }
      const delayMs = computeBackoffMs(attempt, {
        baseMs: options.baseBackoffMs,
        maxMs: options.maxBackoffMs,
        random: options.random,
      });
      await sleepWithAbort(sleep, delayMs, signal);
      continue;
    }

    permit?.release();

    if (acceptStatuses.has(resp.status)) {
      if (options.rejectEmptyBody === true && resp.status === 200 && resp.body.byteLength === 0) {
        const emptyErr = new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `Empty (0-byte) HTTP ${resp.status} response fetching ${options.label}.`,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
            hint: "Upstream CDN returned an empty response (possible cold-cache glitch). Retry in a moment, or switch source/proxy.",
            details: {
              networkError: true,
              emptyBody: true,
              reason: "empty_response_body",
              status: resp.status,
              attempts: attempt + 1,
            },
          },
        );
        lastErr = emptyErr;
        if (attempt + 1 >= maxAttempts) {
          throw emptyErr;
        }
        const delayMs = computeBackoffMs(attempt, {
          baseMs: options.baseBackoffMs,
          maxMs: options.maxBackoffMs,
          random: options.random,
        });
        await sleepWithAbort(sleep, delayMs, signal);
        continue;
      }
      return resp;
    }

    if (retryOnHttpStatus && RATE_LIMIT_STATUSES.has(resp.status)) {
      const retryAfterMs = parseRetryAfterMs(resp.headers["retry-after"], {
        nowMs: now(),
        maxMs: options.maxRetryAfterMs,
      });
      const delayMs =
        retryAfterMs ??
        computeBackoffMs(attempt, {
          baseMs: options.baseBackoffMs,
          maxMs: options.maxBackoffMs,
          random: options.random,
        });
      if (permit !== null) {
        options.limiter?.onRateLimited(permit.generation, delayMs);
      }
      const rateErr = new UpdateAppError(
        resp.status === 429 ? "POE2-RATE-LIMITED" : "POE2-UPDATE-ERROR",
        `Failed to fetch ${options.label} (HTTP ${resp.status}).`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Upstream mirror or host is rate-limiting downloads. Retry to resume from .staging or lower POB2_DOWNLOAD_CONCURRENCY.",
          details: {
            networkError: true,
            status: resp.status,
            attempts: attempt + 1,
          },
        },
      );
      lastErr = rateErr;
      if (attempt + 1 >= maxAttempts) {
        throw rateErr;
      }
      await sleepWithAbort(sleep, delayMs, signal);
      continue;
    }

    if (retryOnHttpStatus && TRANSIENT_SERVER_STATUSES.has(resp.status)) {
      const transientErr = new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Failed to fetch ${options.label} (HTTP ${resp.status}).`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          details: { networkError: true, status: resp.status, attempts: attempt + 1 },
        },
      );
      lastErr = transientErr;
      if (attempt + 1 >= maxAttempts) {
        throw transientErr;
      }
      const delayMs = computeBackoffMs(attempt, {
        baseMs: options.baseBackoffMs,
        maxMs: options.maxBackoffMs,
        random: options.random,
      });
      await sleepWithAbort(sleep, delayMs, signal);
      continue;
    }

    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Failed to fetch ${options.label} (HTTP ${resp.status}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          networkError: true,
          status: resp.status,
          // Lets a caller that did not wait (the daemon) tell GitCode's cold 403 apart.
          ...(resp.status === 403 && isGitCodeUrl(url) ? { gitcodeNotReady: url } : {}),
        },
      },
    );
  }

  throw toNetworkUpdateError(lastErr ?? new Error(`Failed to fetch ${options.label}.`), {
    label: options.label,
    url,
  });
}
