// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { type RetrySleepFn, sleepWithSignal } from "../../http/net_http.js";
import { isRecord } from "../../shared/guards.js";
import type { WeGameMethod } from "./sanitize.js";

/** Transient WeGame gateway error (`WG_COMM_ERR_SEND` / `RequestFail`). */
export const WEGAME_TRANSIENT_ERROR_CODE = 8000014;
export const WEGAME_DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 1000, 1500] as const;

export function isWeGameTransientErrorPayload(payload: unknown): boolean {
  if (!isRecord(payload) || !Object.hasOwn(payload, "result") || !isRecord(payload.result)) {
    return false;
  }
  const result = payload.result;
  if (!Object.hasOwn(result, "error_code")) {
    return false;
  }
  const code = result.error_code;
  if (typeof code === "number") {
    return code === WEGAME_TRANSIENT_ERROR_CODE;
  }
  if (typeof code === "string") {
    return code.trim() === String(WEGAME_TRANSIENT_ERROR_CODE);
  }
  return false;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export function createWeGameAbortError(
  method: WeGameMethod | "GetShare",
  cause: unknown,
): AppError {
  const detail = cause instanceof Error && cause.message.length > 0 ? `: ${cause.message}` : "";
  return new AppError("POE2-IMPORT-ERROR", "ImportError", `WeGame ${method} aborted${detail}`, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    cause,
  });
}

export interface WeGameRetryOptions {
  readonly method: WeGameMethod;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly retryDelaysMs?: readonly number[] | undefined;
  readonly retrySleep?: RetrySleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
}

/**
 * Execute one WeGame endpoint request with bounded backoff retries exclusively for
 * transient `result.error_code === 8000014`, respecting `AbortSignal` and `timeoutMs`.
 */
export async function callWeGameEndpointWithRetry(
  invokeOnce: (attemptTimeoutMs: number) => Promise<unknown>,
  options: WeGameRetryOptions,
): Promise<unknown> {
  const delays = options.retryDelaysMs ?? WEGAME_DEFAULT_RETRY_DELAYS_MS;
  const sleep = options.retrySleep ?? sleepWithSignal;
  const nowMs = options.nowMs ?? Date.now;
  const maxAttempts = delays.length + 1;
  const totalTimeoutMs = Math.max(1, options.timeoutMs);
  const startedAtMs = nowMs();

  let lastPayload: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (isSignalAborted(options.signal)) {
      throw createWeGameAbortError(options.method, options.signal?.reason);
    }
    const elapsedMs = nowMs() - startedAtMs;
    const attemptTimeoutMs =
      attempt === 0 ? totalTimeoutMs : Math.max(1, totalTimeoutMs - elapsedMs);
    const payload = await invokeOnce(attemptTimeoutMs);
    lastPayload = payload;
    if (!isWeGameTransientErrorPayload(payload) || attempt >= delays.length) {
      return payload;
    }
    if (isSignalAborted(options.signal)) {
      throw createWeGameAbortError(options.method, options.signal?.reason);
    }
    const remainingBeforeSleep = totalTimeoutMs - (nowMs() - startedAtMs);
    if (remainingBeforeSleep <= 0) {
      return payload;
    }
    const rawDelay = delays[attempt] ?? 0;
    const boundedDelay = Number.isFinite(rawDelay) ? Math.max(0, Math.trunc(rawDelay)) : 0;
    const sleepMs = Math.min(boundedDelay, remainingBeforeSleep);
    try {
      await sleep(sleepMs, options.signal);
    } catch (err) {
      throw createWeGameAbortError(options.method, err);
    }
    if (isSignalAborted(options.signal)) {
      throw createWeGameAbortError(options.method, options.signal?.reason);
    }
    if (nowMs() - startedAtMs >= totalTimeoutMs) {
      return payload;
    }
  }
  return lastPayload;
}
