// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "../guards.js";
import { escapeRegExp } from "../text.js";

const URL_USERINFO_SECRET_RE = /:\/\/[^/?#\s]+@/g;
const POESESSID_RE = /\b(POESESSID)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/gi;
const OTHER_COOKIE_SECRET_RE =
  /\b(POE_CN_SESSID|cf_clearance|skey|p_skey)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/gi;
const COOKIE_QUOTED_HEADER_RE = /(\bCookie["']\s*[:=]\s*["'])([^\r\n"']+)/gi;
const COOKIE_PLAIN_HEADER_RE = /(\bCookie\s*:\s*)([^\r\n]+)/gi;
const COOKIE_PAIR_RE = /\b([A-Za-z0-9_.-]+)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/g;
const AUTH_HEADER_RE =
  /(\b(?:Authorization|Proxy-Authorization|X-PoB2?-Token)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|Token)\s+)?[^\s,;"'<>}]+/gi;
const BEARER_RE = /\bBearer\s+[^\s,;"'<>]+/gi;

function redactCookiePairs(rawCookieBody: string): string {
  return rawCookieBody.replace(COOKIE_PAIR_RE, "$1=<REDACTED>");
}

/**
 * `#TG-TS2` safe URL credential redactor:
 * Uses `try/catch` + regex (`://[^/?#\s]+@` -> `://***@`), NEVER calling bare `new URL()`,
 * so malformed ports (`:notaport`, `:99999`) or passwords containing `@` never throw or leak.
 */
export function redactUrlCredentials(text: string): string {
  if (text.length === 0) {
    return "";
  }
  try {
    return text.replace(URL_USERINFO_SECRET_RE, "://***@");
  } catch {
    return "<REDACTED>";
  }
}

/**
 * `#TG-TS2` safe secret & proxy-credential redactor:
 * - Redacts URL userinfo (`://user:pass@` -> `://***@`) without calling `new URL()`.
 * - Redacts `POESESSID=<val>`, arbitrary `<name>=<val>` pairs after `Cookie:` headers,
 *   CN session cookies, Cloudflare clearance cookies, auth headers, and caller secrets (`len >= 3`).
 * - Wrapped in `try/catch` so malformed URLs/ports (`:notaport`, `:99999`) never throw `TypeError`.
 */
export function redactSecrets(text: string, extraSecrets: readonly string[] = []): string {
  if (text.length === 0) {
    return "";
  }
  try {
    let cleaned = text;

    const uniqueSecrets = [
      ...new Set(extraSecrets.map((s) => s.trim()).filter((s) => s.length >= 3)),
    ].sort((a, b) => b.length - a.length);
    if (uniqueSecrets.length > 0) {
      const combinedRe = new RegExp(uniqueSecrets.map(escapeRegExp).join("|"), "g");
      cleaned = cleaned.replace(combinedRe, "<REDACTED>");
    }

    cleaned = cleaned.replace(URL_USERINFO_SECRET_RE, "://***@");
    cleaned = cleaned.replace(
      COOKIE_QUOTED_HEADER_RE,
      (_match: string, prefix: string, body: string) => `${prefix}${redactCookiePairs(body)}`,
    );
    cleaned = cleaned.replace(
      COOKIE_PLAIN_HEADER_RE,
      (_match: string, prefix: string, body: string) => `${prefix}${redactCookiePairs(body)}`,
    );
    cleaned = cleaned.replace(POESESSID_RE, "$1=<REDACTED>");
    cleaned = cleaned.replace(OTHER_COOKIE_SECRET_RE, "$1=<REDACTED>");
    cleaned = cleaned.replace(AUTH_HEADER_RE, "$1<REDACTED>");
    cleaned = cleaned.replace(BEARER_RE, "Bearer <REDACTED>");
    return cleaned;
  } catch {
    return "<REDACTED>";
  }
}

/**
 * Recursively redact all string leaves in a JSON-compatible structure via `redactSecrets`
 * (crash-proof against malformed ports like `:notaport`).
 */
export function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 32) {
    return "[TRUNCATED]";
  }
  if (typeof value === "string") {
    return redactSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactJsonValue(v, depth + 1);
    }
    return out;
  }
  return value;
}
