// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type AppErrorOptions,
  EXIT_CODES,
  isRecord,
  redactSecrets,
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import type { ErrorCategory, ErrorCode } from "@pob4agents/schema";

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
