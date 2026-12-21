// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isRecord, isUnknownArray } from "@pob4agents/core";

const MAX_ERROR_GRAPH_DEPTH = 8;
const MAX_ERROR_GRAPH_NODES = 64;

const TRANSIENT_RETRY_NETWORK_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
]);

const STALE_FALLBACK_TRANSPORT_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "ENETRESET",
  "ERR_SOCKET_TIMEOUT",
  "ERR_SOCKET_CLOSED",
  "HPE_CLOSED_CONNECTION",
]);

function readOwnErrorCode(err: unknown): string | undefined {
  if (!isRecord(err) || !Object.hasOwn(err, "code")) return undefined;
  return typeof err.code === "string" ? err.code : undefined;
}

function readErrorCause(err: unknown): unknown {
  if (err instanceof Error) return err.cause;
  return isRecord(err) && Object.hasOwn(err, "cause") ? err.cause : undefined;
}

function readAggregateErrors(err: unknown): readonly unknown[] {
  if (!isRecord(err) || !Object.hasOwn(err, "errors")) return [];
  return isUnknownArray(err.errors) ? err.errors : [];
}

function matchesErrorGraph(root: unknown, predicate: (node: unknown) => boolean): boolean {
  const seen = new Set<unknown>();
  const queue: Array<readonly [unknown, number]> = [[root, 0]];
  let visited = 0;
  for (let head = 0; head < queue.length && visited < MAX_ERROR_GRAPH_NODES; head += 1) {
    const entry = queue[head];
    if (entry === undefined) continue;
    const [cur, depth] = entry;
    if (cur === null || cur === undefined || seen.has(cur)) continue;
    seen.add(cur);
    visited += 1;
    if (predicate(cur)) return true;
    if (depth >= MAX_ERROR_GRAPH_DEPTH) continue;
    const cause = readErrorCause(cur);
    if (cause !== null && cause !== undefined) queue.push([cause, depth + 1]);
    for (const child of readAggregateErrors(cur)) {
      if (child !== null && child !== undefined) queue.push([child, depth + 1]);
    }
  }
  return false;
}

export function createAbortError(reason?: unknown): Error {
  if (
    reason instanceof Error &&
    (reason.name === "AbortError" || readOwnErrorCode(reason) === "ABORT_ERR")
  ) {
    return reason;
  }
  const msg =
    reason instanceof Error
      ? reason.message || "HTTP request aborted"
      : typeof reason === "string" && reason.length > 0
        ? reason
        : "HTTP request aborted";
  const err = reason instanceof Error ? new Error(msg, { cause: reason }) : new Error(msg);
  err.name = "AbortError";
  Object.defineProperty(err, "code", { value: "ABORT_ERR", configurable: true, writable: true });
  return err;
}

export function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`HTTP request timed out after ${timeoutMs}ms`);
  Object.defineProperty(err, "code", {
    value: "ESOCKETTIMEDOUT",
    configurable: true,
    writable: true,
  });
  return err;
}

export function isAbortError(err: unknown): boolean {
  return matchesErrorGraph(
    err,
    (node) =>
      (node instanceof Error && node.name === "AbortError") ||
      readOwnErrorCode(node) === "ABORT_ERR",
  );
}

export function isTransientNetworkError(err: unknown): boolean {
  if (err instanceof AppError || isAbortError(err)) return false;
  return matchesErrorGraph(err, (node) => {
    const code = readOwnErrorCode(node);
    return code !== undefined && TRANSIENT_RETRY_NETWORK_CODES.has(code);
  });
}

export function isStaleFallbackTransportError(err: unknown): boolean {
  if (err instanceof AppError || isAbortError(err)) return false;
  return matchesErrorGraph(err, (node) => {
    const code = readOwnErrorCode(node);
    if (code !== undefined && STALE_FALLBACK_TRANSPORT_CODES.has(code)) {
      return true;
    }
    return node instanceof Error && node.message.trim().toLowerCase() === "socket hang up";
  });
}
