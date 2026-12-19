// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type AppErrorOptions,
  boundLongTokens,
  EXIT_CODES,
  echoArg,
  echoText,
  echoUrl,
  redactSecrets,
  redactUrlCredentials,
} from "@pob4agents/core";
import {
  isAbortError,
  isProgrammingError,
  isTimeoutError,
  UpdateAppError,
} from "@pob4agents/platform";

export const BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING =
  "Do NOT write custom download scripts or fabricate/recompute SHA1 manifests.";

export function toNetworkUpdateError(
  err: unknown,
  context: {
    readonly label?: string | undefined;
    readonly url?: string | undefined;
    readonly reason?: string | undefined;
    readonly timeoutMs?: number | undefined;
    readonly idleTimeoutMs?: number | undefined;
  } = {},
): AppError {
  if (isProgrammingError(err)) {
    throw err;
  }
  if (err instanceof AppError) {
    return err;
  }
  const aborted = context.reason === "aborted" || (!isTimeoutError(err) && isAbortError(err));
  const timeout = !aborted && isTimeoutError(err);
  const rawDetail = err instanceof Error ? err.message : String(err);
  const safeDetail = boundLongTokens(
    redactSecrets(rawDetail || (aborted ? "request aborted" : "network request failed")),
  );
  const safeUrl = context.url ? echoUrl(redactUrlCredentials(context.url)) : undefined;
  const target = context.label
    ? `'${echoArg(context.label)}'`
    : safeUrl !== undefined
      ? safeUrl
      : "upstream";
  const prefix = aborted
    ? `Request cancelled downloading ${target}`
    : timeout
      ? `Network timeout downloading ${target}`
      : `Network error downloading ${target}`;
  const msg = safeDetail.length > 0 ? `${prefix}: ${safeDetail}` : `${prefix}.`;
  return new UpdateAppError("POE2-UPDATE-ERROR", msg, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    cause: err,
    hint: aborted
      ? "Download was cancelled by the caller or a sibling failure."
      : "Check connectivity, proxy (POB2_PROXY), mirror (POB2_GITHUB_MIRROR), or retry to resume from .staging.",
    details: {
      networkError: !aborted,
      timeout,
      aborted,
      reason: context.reason ?? (aborted ? "aborted" : timeout ? "timeout" : "network_error"),
      ...(safeUrl !== undefined ? { url: safeUrl } : {}),
      ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
      ...(context.idleTimeoutMs !== undefined ? { idleTimeoutMs: context.idleTimeoutMs } : {}),
    },
  });
}

export class EngineGateError extends UpdateAppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super("POE2-UPDATE-ERROR", message, {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      ...options,
    });
    this.name = "EngineGateError";
  }
}

export class EngineLockError extends UpdateAppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super("POE2-UPDATE-ERROR", message, {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      ...options,
    });
    this.name = "EngineLockError";
  }
}

export class EngineBusyError extends EngineLockError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, options);
    this.name = "EngineBusyError";
  }
}

/**
 * The run lost its update lock to another updater midway (`assertEngineLockStillHeld`), as
 * opposed to finding it held at the start. That updater may have finished already, so the
 * stopped run must not save its stale update state over the one just written.
 */
export function isEngineLockTakeover(err: unknown): boolean {
  return err instanceof EngineBusyError && err.details?.takenOver === true;
}

export function createBootstrapPrecheckError(
  detail: string,
  context: {
    readonly url?: string | undefined;
    readonly proxy?: string | undefined;
    readonly source?: string | undefined;
    readonly mirror?: string | undefined;
    readonly timeoutMs?: number | undefined;
    readonly cause?: unknown;
  } = {},
): UpdateAppError {
  // A mirror is user input, so the URL built from it and a DNS error naming its host are too.
  const safeDetail = boundLongTokens(redactSecrets(detail));
  const safeProxy = context.proxy ? echoText(redactUrlCredentials(context.proxy)) : undefined;
  const safeUrl = context.url ? boundLongTokens(redactUrlCredentials(context.url)) : undefined;
  const hint =
    "Configure POB2_PROXY=<http(s)://host:port>, switch to POB2_SOURCE=gitcode or POB2_GITHUB_MIRROR=<mirror-prefix>, " +
    `or install offline with --from-dir <local-engine-dir>. ${BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING}`;
  const msg = `PoB2 bootstrap connectivity precheck failed${safeUrl ? ` for ${safeUrl}` : ""}: ${safeDetail}. ${hint}`;
  return new UpdateAppError("POE2-BOOTSTRAP-PRECHECK-FAILED", msg, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    hint,
    cause: context.cause,
    details: {
      ...(safeUrl !== undefined ? { url: safeUrl } : {}),
      ...(safeProxy !== undefined ? { proxy: safeProxy } : {}),
      ...(context.source !== undefined ? { source: echoArg(context.source) } : {}),
      ...(context.mirror !== undefined
        ? { mirror: echoText(redactUrlCredentials(context.mirror)) }
        : {}),
      ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
      prohibition: BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING,
    },
  });
}
