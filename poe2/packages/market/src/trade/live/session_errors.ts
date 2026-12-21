// SPDX-License-Identifier: GPL-3.0-only
import {
  countCodepoints,
  isRecord,
  readOptionalNumber,
  readOptionalString,
  sliceCodepoints,
} from "@pob4agents/core";
import type { Trade2AuthTier } from "@pob4agents/schema";

export const MAX_TRADE2_ERROR_MESSAGE_CHARS = 240;

/**
 * Tightened linear O(n) patterns for Trade2 `error.code === 2` login/authorization rejections.
 * Zero nested quantifiers (ReDoS-free); English pattern uses `\b` to avoid false matches on
 * words like "author", "authority", or "catalog in", and excludes broad terms ("session",
 * "authenticated", "authentication") so generic query errors cannot poison a valid cookie.
 * Chinese pattern covers Simplified CN and Traditional TW wording (including TW "登入").
 */
const CODE2_SESSION_REJECTED_EN_RE =
  /\b(?:logging\s+in|logged\s+in|log\s*in|re[-\s]?log|unauthori[sz]ed|not\s+authori[sz]ed|unauthenticated)\b/i;

const CODE2_SESSION_REJECTED_ZH_RE =
  /(?:未登[录錄入]|[请請](?:先|重新)?登[录錄入]|登[录錄入](?:已)?(?:[过過]期|失效)|未授[权權])/;

function matchesCode2SessionRejection(msg: string): boolean {
  return CODE2_SESSION_REJECTED_EN_RE.test(msg) || CODE2_SESSION_REJECTED_ZH_RE.test(msg);
}

const LINE_BREAK_RUN_RE = /[\r\n\u2028\u2029]+/g;
const CF_HTML_CHALLENGE_BODY_RE =
  /(?:<!doctype\s+html|<html\b|just\s+a\s+moment|__cf_chl_|cf-browser-verification|challenge-platform|attention\s+required!\s*\|\s*cloudflare)/i;

export interface Trade2ErrorSnapshot {
  readonly httpStatus: number;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly classificationMessage?: string | undefined;
  readonly isHtmlChallenge?: boolean | undefined;
}

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>> | undefined,
  name: string,
): string {
  if (headers === undefined) {
    return "";
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return v;
    }
  }
  return "";
}

/**
 * Detect Cloudflare / WAF HTML challenge pages (commonly HTTP 403 or 503 with `text/html` or
 * `cf-mitigated: challenge`). These are edge bot-mitigation challenges, NOT Trade2 cookie expiry,
 * and MUST NEVER trigger `markSessionExpired` to kill a valid configured session cookie.
 */
export function isCloudflareHtmlChallengeResponse(
  httpStatus: number,
  headers: Readonly<Record<string, string>> | undefined,
  rawBodyText: string,
): boolean {
  if (httpStatus !== 403 && httpStatus !== 503) {
    return false;
  }
  const cfMitigated = readHeaderCaseInsensitive(headers, "cf-mitigated").toLowerCase();
  if (cfMitigated.includes("challenge")) {
    return true;
  }
  const contentType = readHeaderCaseInsensitive(headers, "content-type").toLowerCase();
  if (contentType.includes("text/html")) {
    return true;
  }
  const trimmed = rawBodyText.trimStart();
  if (trimmed.length === 0) {
    return false;
  }
  return trimmed.startsWith("<") && CF_HTML_CHALLENGE_BODY_RE.test(trimmed.slice(0, 2048));
}

export interface ExtractedTrade2PayloadError {
  readonly hasError: boolean;
  readonly errorCode?: number | undefined;
  readonly errorMessage?: string | undefined;
  readonly classificationMessage?: string | undefined;
}

/**
 * Redact secrets first and fold all line breaks (`\r`, `\n`, `\u2028`, `\u2029`) into single
 * spaces without truncating, preserving full text for classification only (never emit verbatim
 * into user-facing warnings).
 */
export function sanitizeTrade2ErrorMessage(
  rawMessage: string | undefined,
  redact: (text: string) => string,
): string | undefined {
  if (rawMessage === undefined) {
    return undefined;
  }
  const singleLine = redact(rawMessage).replace(LINE_BREAK_RUN_RE, " ").trim();
  return singleLine.length > 0 ? singleLine : undefined;
}

function boundTrade2ErrorMessage(
  sanitized: string | undefined,
  maxChars = MAX_TRADE2_ERROR_MESSAGE_CHARS,
): string | undefined {
  if (sanitized === undefined) {
    return undefined;
  }
  if (countCodepoints(sanitized) <= maxChars) {
    return sanitized;
  }
  const suffix = "...";
  const budget = Math.max(1, maxChars - suffix.length);
  return `${sliceCodepoints(sanitized, budget).trimEnd()}${suffix}`;
}

/**
 * Redact secrets first, fold all line breaks (`\r`, `\n`, `\u2028`, `\u2029`) into single
 * spaces, and bound the message length in Unicode codepoints for safe single-line warnings.
 */
export function formatTrade2ErrorMessage(
  rawMessage: string | undefined,
  redact: (text: string) => string,
  maxChars = MAX_TRADE2_ERROR_MESSAGE_CHARS,
): string | undefined {
  return boundTrade2ErrorMessage(sanitizeTrade2ErrorMessage(rawMessage, redact), maxChars);
}

/**
 * Extract structured `{ code, message }` from a Trade2 JSON payload's `error` object:
 * - `classificationMessage`: full redacted single-line text for accurate classification before truncation.
 * - `errorMessage`: bounded (`<= 240` codepoints) single-line text safe for `warnings[]`.
 */
export function extractTrade2PayloadError(
  payload: Record<string, unknown>,
  redact: (text: string) => string,
): ExtractedTrade2PayloadError {
  const errObj = isRecord(payload.error) ? payload.error : null;
  if (errObj === null) {
    return { hasError: false };
  }
  const errorCode = readOptionalNumber(errObj, "code");
  const classificationMessage = sanitizeTrade2ErrorMessage(
    readOptionalString(errObj, "message"),
    redact,
  );
  const errorMessage = boundTrade2ErrorMessage(classificationMessage);
  return {
    hasError: true,
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    ...(classificationMessage !== undefined ? { classificationMessage } : {}),
  };
}

/**
 * Unified Trade2 session-rejection classifier shared by both `/search` and `/fetch`.
 *
 * Fail-safe trade-off:
 * - Only returns `true` when an authenticated cookie was actually sent (`authTier === "auth"`).
 * - HTTP 401/403 or Trade2 `error.code === 8` unambiguously indicate session rejection.
 * - `error.code === 2` is overloaded by GGG across generic query errors (e.g. "Unknown stat
 *   filter", "Invalid query", or pure complexity rejections after retry caps are exhausted) and
 *   anonymous-tier auth fallbacks. Missing `message` or generic `code === 2` errors MUST NOT
 *   trigger `markSessionExpired`; they degrade only the current call to L0 `http_error` while
 *   keeping a valid configured session cookie alive for subsequent requests.
 */
export function isTrade2SessionRejected(
  authTier: Trade2AuthTier,
  error: Trade2ErrorSnapshot,
): boolean {
  if (authTier !== "auth") {
    return false;
  }
  // Cloudflare 403 HTML challenge pages are edge WAF blocks, NOT expired Trade2 session cookies.
  if (error.isHtmlChallenge === true) {
    return false;
  }
  if (error.httpStatus === 401 || error.httpStatus === 403 || error.errorCode === 8) {
    return true;
  }
  const msg = error.classificationMessage ?? error.errorMessage;
  return (
    error.errorCode === 2 &&
    msg !== undefined &&
    msg.length > 0 &&
    matchesCode2SessionRejection(msg)
  );
}

/**
 * Detect retryable Trade2 query-complexity rejections (`code === 2` mentioning "complex"
 * while delegating session-rejection exclusion to `isTrade2SessionRejected`).
 */
export function isTrade2ComplexityError(error: Trade2ErrorSnapshot): boolean {
  if (isTrade2SessionRejected("auth", error)) {
    return false;
  }
  const msg = error.classificationMessage ?? error.errorMessage ?? "";
  return error.errorCode === 2 && msg.toLowerCase().includes("complex");
}
