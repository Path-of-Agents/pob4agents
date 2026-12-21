// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey, isRecord } from "../guards.js";
import { escapeRegExp } from "../text.js";

const URL_USERINFO_SECRET_RE = /:\/\/[^/?#\s]+@/g;
const POESESSID_RE = /\b(POESESSID)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/gi;
const OTHER_COOKIE_SECRET_RE =
  /\b(POE_CN_SESSID|POB2_POESESSID|POB2_CN_POESESSID|POB2_POE_COOKIE|cf_clearance|skey|p_skey)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/gi;
const HIDEOUT_TOKEN_ASSIGN_RE =
  /((?:"|')?\b(?:hideout_token|hideoutToken|whisper_token|whisperToken)\b(?:"|')?\s*[:=]\s*)("[^\r\n"]*"|'[^\r\n']*'|[^\s,;"'<>}]+)/gi;
const COOKIE_QUOTED_HEADER_RE = /(\bCookie["']\s*[:=]\s*["'])([^\r\n"']+)/gi;
const COOKIE_PLAIN_HEADER_RE = /(\bCookie\s*:\s*)([^\r\n]+)/gi;
const COOKIE_PAIR_RE = /\b([A-Za-z0-9_.-]+)=(?:"[^\r\n"]*"|'[^\r\n']*'|[^;\s"'<>},]+)/g;
const AUTH_HEADER_RE =
  /(\b(?:Authorization|Proxy-Authorization|X-PoB2?-Token)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|Token)\s+)?[^\s,;"'<>}]+/gi;
const BEARER_RE = /\bBearer\s+[^\s,;"'<>]+/gi;

const XML_URL_USERINFO_SECRET_RE = /:\/\/[^/?#\s<>]+@/g;
const XML_COOKIE_QUOTED_HEADER_RE = /(\bCookie["']\s*[:=]\s*["'])([^\r\n"'<>]+)/gi;
const XML_COOKIE_ENTITY_QUOTED_HEADER_RE =
  /(\bCookie(?:&quot;|&apos;)\s*[:=]\s*(?:&quot;|&apos;))((?:(?!&quot;|&apos;)[^\r\n<>])+)/gi;
const XML_COOKIE_PLAIN_HEADER_RE = /(\bCookie\s*:\s*)([^\r\n<>]+)/gi;
const XML_ASSIGNED_VALUE_SOURCE =
  "(?:\"[^\\r\\n\"<>]*\"|'[^\\r\\n'<>]*'|&quot;(?:(?!&quot;)[^\\r\\n<>])*&quot;|&apos;(?:(?!&apos;)[^\\r\\n<>])*&apos;|&quot;[^\\s\"'<>},]+|&apos;[^\\s\"'<>},]+|(?:(?!&quot;|&apos;)[^;\\s\"'<>},])+)";
const XML_COOKIE_PAIR_RE = new RegExp(`\\b([A-Za-z0-9_.-]+)=(${XML_ASSIGNED_VALUE_SOURCE})`, "g");
const XML_POESESSID_RE = new RegExp(`\\b(POESESSID)=(${XML_ASSIGNED_VALUE_SOURCE})`, "gi");
const XML_OTHER_COOKIE_SECRET_RE = new RegExp(
  `\\b(POE_CN_SESSID|POB2_POESESSID|POB2_CN_POESESSID|POB2_POE_COOKIE|cf_clearance|skey|p_skey|hideout_token|hideoutToken|whisper_token|whisperToken)=(${XML_ASSIGNED_VALUE_SOURCE})`,
  "gi",
);
const XML_HIDEOUT_TOKEN_COLON_RE = new RegExp(
  `((?:&quot;|&apos;|"|')?\\b(?:hideout_token|hideoutToken|whisper_token|whisperToken)\\b(?:&quot;|&apos;|"|')?\\s*:\\s*)(${XML_ASSIGNED_VALUE_SOURCE})`,
  "gi",
);
const XML_AUTH_HEADER_RE =
  /((?<![a-zA-Z0-9_./\\?#&-])(?:Authorization|Proxy-Authorization|X-PoB2?-Token)(?:&quot;|&apos;|["'])?\s*[:=]\s*(?:&quot;|&apos;|["'])?)(?:(?:Bearer|Basic|Token)\s+)?(?:(?!&quot;|&apos;)[^\s,;"'<>}])+/gi;
const XML_BEARER_RE = /\bBearer\s+([A-Za-z0-9_~+/=-](?:[A-Za-z0-9._~+/=-]*[A-Za-z0-9_~+/=-])?)/gi;

function redactXmlAssignedValue(rawValue: string): string {
  if (rawValue.startsWith("&quot;")) {
    return rawValue.endsWith("&quot;") && rawValue.length >= 12
      ? "&quot;[REDACTED]&quot;"
      : "&quot;[REDACTED]";
  }
  if (rawValue.startsWith("&apos;")) {
    return rawValue.endsWith("&apos;") && rawValue.length >= 12
      ? "&apos;[REDACTED]&apos;"
      : "&apos;[REDACTED]";
  }
  if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
    return '"[REDACTED]"';
  }
  if (rawValue.startsWith("'") && rawValue.endsWith("'") && rawValue.length >= 2) {
    return "'[REDACTED]'";
  }
  return "[REDACTED]";
}

function isLikelyBearerToken(token: string): boolean {
  if (token.length >= 20) {
    return true;
  }
  if (token.length >= 4 && /\d/.test(token)) {
    return true;
  }
  if (token.length >= 6 && /[_./+=:]/.test(token)) {
    return true;
  }
  const hyphenCount = token.match(/-/g)?.length ?? 0;
  return hyphenCount >= 2 || (hyphenCount >= 1 && token.length >= 16);
}

const SENSITIVE_JSON_KEYS: ReadonlySet<string> = new Set([
  "hideout_token",
  "hideouttoken",
  "whisper_token",
  "whispertoken",
  "cookie",
  "set-cookie",
  "set_cookie",
  "poesessid",
  "cn_poesessid",
  "cnpoesessid",
  "poe_cn_sessid",
  "pob2_poesessid",
  "pob2_cn_poesessid",
  "pob2_poe_cookie",
  "session_cookie",
  "sessioncookie",
  "cf_clearance",
  "authorization",
  "proxy-authorization",
  "x-pob-token",
  "x-pob2-token",
]);

function isSensitiveSecretKey(key: string): boolean {
  return SENSITIVE_JSON_KEYS.has(key.trim().toLowerCase());
}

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
    cleaned = cleaned.replace(
      HIDEOUT_TOKEN_ASSIGN_RE,
      (_match: string, prefix: string, value: string) => {
        if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
          return `${prefix}"<REDACTED>"`;
        }
        if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
          return `${prefix}'<REDACTED>'`;
        }
        return `${prefix}<REDACTED>`;
      },
    );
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
      if (isPrototypePollutionKey(k)) {
        continue;
      }
      if (isSensitiveSecretKey(k)) {
        if (typeof v === "string") {
          out[k] = v.length > 0 ? "<REDACTED>" : "";
        } else if (v === null || v === undefined) {
          out[k] = v;
        } else {
          out[k] = "<REDACTED>";
        }
      } else {
        out[k] = redactJsonValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Redact credentials, cookies, and bearer tokens inside XML text using XML-safe `[REDACTED]`
 * placeholders (never `<REDACTED>`) and stopping before `<`/`>` so XML tags and attributes
 * stay well-formed.
 */
export function redactSecretsForXml(xml: string): string {
  if (xml.length === 0) {
    return "";
  }
  const replaceAssigned = (_match: string, name: string, value: string): string =>
    `${name}=${redactXmlAssignedValue(value)}`;
  const redactPairs = (body: string): string => body.replace(XML_COOKIE_PAIR_RE, replaceAssigned);
  try {
    return xml
      .replace(XML_URL_USERINFO_SECRET_RE, "://***@")
      .replace(
        XML_COOKIE_QUOTED_HEADER_RE,
        (_match: string, prefix: string, body: string) => `${prefix}${redactPairs(body)}`,
      )
      .replace(
        XML_COOKIE_ENTITY_QUOTED_HEADER_RE,
        (_match: string, prefix: string, body: string) => `${prefix}${redactPairs(body)}`,
      )
      .replace(
        XML_COOKIE_PLAIN_HEADER_RE,
        (_match: string, prefix: string, body: string) => `${prefix}${redactPairs(body)}`,
      )
      .replace(XML_POESESSID_RE, replaceAssigned)
      .replace(XML_OTHER_COOKIE_SECRET_RE, replaceAssigned)
      .replace(
        XML_HIDEOUT_TOKEN_COLON_RE,
        (_match: string, prefix: string, value: string) =>
          `${prefix}${redactXmlAssignedValue(value)}`,
      )
      .replace(XML_AUTH_HEADER_RE, "$1[REDACTED]")
      .replace(XML_BEARER_RE, (match: string, token: string) =>
        isLikelyBearerToken(token) ? "Bearer [REDACTED]" : match,
      );
  } catch {
    return "[REDACTED]";
  }
}
