// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type AppErrorOptions,
  boundLongTokens,
  EXIT_CODES,
  echoArg,
  echoText,
  echoUrl,
  isRecord,
  redactSecrets,
  redactUrlCredentials,
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import type { ErrorCategory, ErrorCode } from "@pob4agents/schema";

export const BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING =
  "Do NOT write custom download scripts or fabricate/recompute SHA1 manifests.";

export type UpdaterContractCode =
  | "POE2-RUNTIME-DIR-PERMISSION"
  | "POE2-BOOTSTRAP-PRECHECK-FAILED"
  | ErrorCode;

const PERM_ERR_CODES: ReadonlySet<string> = new Set(["EACCES", "EPERM", "EROFS"]);
const PERM_MSG_RE =
  /(?:\bEACCES\b|\bEPERM\b|\bEROFS\b|WinError\s*5\b|Errno\s*13\b|access is denied|permission denied)/i;
const TIMEOUT_ERR_NAMES: ReadonlySet<string> = new Set(["TimeoutError"]);
const TIMEOUT_ERR_CODES: ReadonlySet<string> = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const TIMEOUT_MSG_RE = /\b(?:timed out|time out|timeout|stalled)\b/i;

const ABORT_ERR_NAMES: ReadonlySet<string> = new Set(["AbortError"]);
const ABORT_ERR_CODES: ReadonlySet<string> = new Set(["ABORT_ERR"]);
const ABORT_MSG_RE = /\b(?:aborted|cancelled|canceled)\b/i;

const PROGRAMMING_ERR_CODE_RE =
  /^(?:ERR_INVALID_ARG_[A-Z0-9_]+|ERR_INVALID_URL|ERR_MISSING_ARGS|ERR_OUT_OF_RANGE|ERR_INVALID_RETURN_VALUE|ERR_INVALID_THIS|ERR_INVALID_CALLBACK|ERR_INVALID_STATE|UND_ERR_INVALID_ARG)$/;

const NETWORK_ERR_CODE_RE =
  /^(?:UND_ERR_[A-Z0-9_]+|ERR_SOCKET_[A-Z0-9_]+|ERR_TLS_[A-Z0-9_]+|ERR_HTTP2?_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+)$/;

const NETWORK_ERRNO_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "EAI_NONAME",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "ENETRESET",
  "EPIPE",
  "EPROTO",
]);

const NETWORK_TYPE_ERROR_MSG_RE =
  /\b(?:fetch failed|network|socket|tls|dns|econn\w*|etimedout|enotfound|eai_again|epipe)\b/i;

function readErrorCode(val: unknown): string | null {
  if (isRecord(val) && typeof val.code === "string") {
    return val.code;
  }
  return null;
}

function hasProgrammingErrorCode(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur !== undefined && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const code = readErrorCode(cur);
    if (code !== null && PROGRAMMING_ERR_CODE_RE.test(code)) {
      return true;
    }
    cur = cur instanceof Error ? cur.cause : isRecord(cur) ? cur.cause : undefined;
  }
  return false;
}

function isNetworkErrorCode(code: string): boolean {
  if (PROGRAMMING_ERR_CODE_RE.test(code)) {
    return false;
  }
  return NETWORK_ERRNO_CODES.has(code) || NETWORK_ERR_CODE_RE.test(code);
}

function hasNetworkTypeErrorHint(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur !== undefined && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const code = readErrorCode(cur);
    if (code !== null) {
      if (PROGRAMMING_ERR_CODE_RE.test(code)) {
        return false;
      }
      if (isNetworkErrorCode(code)) {
        return true;
      }
    }
    const msg = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : "";
    if (msg.length > 0 && NETWORK_TYPE_ERROR_MSG_RE.test(msg)) {
      return true;
    }
    cur = cur instanceof Error ? cur.cause : isRecord(cur) ? cur.cause : undefined;
  }
  return false;
}

/**
 * Identify genuine JS/Node programming bugs (including `ERR_INVALID_ARG_*` and
 * `ERR_INVALID_URL`) that must NEVER be retried or masked as network errors.
 */
export function isProgrammingError(err: unknown): boolean {
  if (hasProgrammingErrorCode(err)) {
    return true;
  }
  if (
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    err instanceof RangeError ||
    err instanceof EvalError ||
    err instanceof URIError
  ) {
    return true;
  }
  if (err instanceof TypeError) {
    return !hasNetworkTypeErrorHint(err);
  }
  return false;
}

export function isPermissionError(err: unknown): boolean {
  if (isRecord(err)) {
    const code = err.code;
    if (typeof code === "string" && PERM_ERR_CODES.has(code)) {
      return true;
    }
    const errno = err.errno;
    if (errno === -13 || errno === 13 || errno === -4048 || errno === 5) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return PERM_MSG_RE.test(msg);
}

export function isTimeoutError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur !== undefined && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    if (cur instanceof Error && TIMEOUT_ERR_NAMES.has(cur.name)) {
      return true;
    }
    if (isRecord(cur)) {
      if (typeof cur.name === "string" && TIMEOUT_ERR_NAMES.has(cur.name)) {
        return true;
      }
      if (typeof cur.code === "string" && TIMEOUT_ERR_CODES.has(cur.code)) {
        return true;
      }
    }
    const msg = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : "";
    if (msg.length > 0 && TIMEOUT_MSG_RE.test(msg)) {
      return true;
    }
    cur = cur instanceof Error ? cur.cause : isRecord(cur) ? cur.cause : undefined;
  }
  return false;
}

export function isAbortError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur !== undefined && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    if (cur instanceof Error && ABORT_ERR_NAMES.has(cur.name)) {
      return true;
    }
    if (isRecord(cur)) {
      if (typeof cur.name === "string" && ABORT_ERR_NAMES.has(cur.name)) {
        return true;
      }
      if (typeof cur.code === "string" && ABORT_ERR_CODES.has(cur.code)) {
        return true;
      }
    }
    const msg = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : "";
    if (msg.length > 0 && ABORT_MSG_RE.test(msg)) {
      return true;
    }
    cur = cur instanceof Error ? cur.cause : isRecord(cur) ? cur.cause : undefined;
  }
  return false;
}

function categoryForContractCode(contractCode: UpdaterContractCode): ErrorCategory {
  if (contractCode === "POE2-RATE-LIMITED") {
    return "RateLimited";
  }
  return "UpdateError";
}

export class UpdateAppError extends AppError {
  readonly contractCode: UpdaterContractCode;

  constructor(
    contractCode: UpdaterContractCode,
    message: string,
    options: AppErrorOptions = {},
    fallbackCode: ErrorCode = "POE2-UPDATE-ERROR",
  ) {
    const resolved = resolveSchemaErrorCode(contractCode, fallbackCode);
    const safeMessage = redactSecrets(message);
    const safeHint = options.hint !== undefined ? redactSecrets(options.hint) : undefined;
    super(resolved, categoryForContractCode(contractCode), safeMessage, {
      ...options,
      ...(safeHint !== undefined ? { hint: safeHint } : {}),
      details: { ...(options.details ?? {}), contractCode },
    });
    this.name = "UpdateAppError";
    this.contractCode = contractCode;
  }
}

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

export function createRuntimeDirPermissionError(
  targetPath: string,
  cause?: unknown,
): UpdateAppError {
  const rawErr = cause instanceof Error ? cause.message : cause !== undefined ? String(cause) : "";
  const safeDetail = redactSecrets(rawErr);
  const hint =
    "Set POB2_RUNTIME_DIR=<workspace-writable-dir> (for example, POB2_RUNTIME_DIR=./.runtime/poe2 inside your writable workspace) and retry.";
  const msg =
    `Cannot create or write PoE2 runtime directory '${targetPath}' due to sandbox/OS permissions` +
    `${safeDetail ? ` (${safeDetail})` : ""}. ${hint}`;
  return new UpdateAppError("POE2-RUNTIME-DIR-PERMISSION", msg, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    hint,
    cause,
    details: {
      targetPath,
      envVar: "POB2_RUNTIME_DIR",
      recommendedFix: "POB2_RUNTIME_DIR=<workspace-writable-dir>",
    },
  });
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
