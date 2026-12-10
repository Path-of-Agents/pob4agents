// SPDX-License-Identifier: GPL-3.0-only
import type { CallToolResult } from "@modelcontextprotocol/server";
import { AppError, isRecord, redactSecrets, validateBuildXml } from "@pob4agents/core";

export type McpGuardErrorCode =
  | "POE2-PATH-REJECTED"
  | "POE2-POE1-XML"
  | "POE2-COOKIE-REJECTED"
  | "POE2-RED-TEXT-GATE"
  | "POE2-BUILD-NOT-FOUND"
  | "POE2-POOL-BUSY"
  | "POE2-REQUEST-TIMEOUT"
  | "POE2-INVALID-ARGS"
  | "POE2-ENGINE-UNAVAILABLE"
  | "POE2-INTERNAL-ERROR";

export class McpGuardError extends Error {
  readonly code: McpGuardErrorCode;

  constructor(code: McpGuardErrorCode, message: string) {
    super(message);
    this.name = "McpGuardError";
    this.code = code;
  }
}

const HTTP_URL_RE = /^https?:\/\//i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[/\\]/;
const UNC_PATH_RE = /^(?:\\\\|\/\/)[^\s/\\]+/;
const RELATIVE_PATH_RE = /^\.\.?[/\\]/;
const FILE_URI_RE = /^file:\/\//i;
const FILE_EXT_PATH_RE = /[/\\][^/\\]+\.(?:xml|json|txt|lua|gz|env|pem|key|sqlite|db)$/i;
const POE1_XML_ROOT_RE = /<\s*PathOfBuilding(?:\s|>|\/)/i;
const COOKIE_OR_SECRET_RE =
  /\b(?:POESESSID|POB2_POESESSID|POB2_CN_POESESSID|POB2_POE_COOKIE|cf_clearance)\b|(?:^|\s)(?:set-)?cookie\s*:/im;
const BUILD_XML_COOKIE_OR_SECRET_RE =
  /\b(?:POESESSID|POB2_POESESSID|POB2_CN_POESESSID|POB2_POE_COOKIE|cf_clearance)["']?\s*[:=]\s*["']?[^\s;"'<>]+|(?:^|[\s>])(?:set-)?cookie\s*:/im;

const HOST_PATH_SANITIZE_RE =
  /(?:(?<![a-zA-Z0-9_])[a-zA-Z]:(?:\\|\/(?!\/))[^\s"'`<>|]+|(?<![a-zA-Z0-9_.:/])\/(?:Users|home|root|var|etc|opt|srv|tmp|proc|mnt)\/[^\s"'`<>|]+|(?<![a-zA-Z0-9_.:])\\\\[^\s"'`<>|]+)/g;

const XML_URL_USERINFO_SECRET_RE = /:\/\/[^/@?#\s<>]+@/g;
const XML_COOKIE_QUOTED_HEADER_RE = /(\bCookie["']\s*[:=]\s*["'])([^\r\n"'<>]+)/gi;
const XML_COOKIE_PLAIN_HEADER_RE = /(\bCookie\s*:\s*)([^\r\n<>]+)/gi;
const XML_COOKIE_PAIR_RE = /\b([A-Za-z0-9_.-]+)=(?:"[^\r\n"<>]*"|'[^\r\n'<>]*'|[^;\s"'<>},]+)/g;
const XML_POESESSID_RE = /\b(POESESSID)=(?:"[^\r\n"<>]*"|'[^\r\n'<>]*'|[^;\s"'<>},]+)/gi;
const XML_OTHER_COOKIE_SECRET_RE =
  /\b(POE_CN_SESSID|POB2_POESESSID|POB2_CN_POESESSID|POB2_POE_COOKIE|cf_clearance|skey|p_skey)=(?:"[^\r\n"<>]*"|'[^\r\n'<>]*'|[^;\s"'<>},]+)/gi;
const XML_AUTH_HEADER_RE =
  /((?<![a-zA-Z0-9_./\\?#&-])(?:Authorization|Proxy-Authorization|X-PoB2?-Token)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|Token)\s+)?[^\s,;"'<>}]+/gi;
const XML_BEARER_RE = /\bBearer\s+[^\s,;"'<>]+/gi;

const CLIENT_INPUT_ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "InvalidArgs",
  "SchemaValidationError",
  "NoOp",
  "InvalidSlot",
  "InvalidClipboard",
  "InvalidField",
  "InvalidSection",
  "UnknownBase",
  "UnknownTarget",
  "CraftRuleViolation",
  "InputTooLarge",
  "LegacyPatchTrap",
  "ImportError",
]);

const ENGINE_UNAVAILABLE_CATEGORIES: ReadonlySet<string> = new Set([
  "EngineUnavailable",
  "AssetMissing",
  "BridgeError",
]);

export function assertNoLocalFilePath(rawValue: string, fieldName = "source"): void {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return;
  }
  if (trimmed.startsWith("@")) {
    throw new McpGuardError(
      "POE2-PATH-REJECTED",
      `Local file shorthand ('@...') is rejected in remote MCP parameter '${fieldName}'.`,
    );
  }
  if (FILE_URI_RE.test(trimmed)) {
    throw new McpGuardError(
      "POE2-PATH-REJECTED",
      `Local file URI is rejected in remote MCP parameter '${fieldName}'.`,
    );
  }
  if (HTTP_URL_RE.test(trimmed) || trimmed.startsWith("<")) {
    return;
  }
  if (
    WINDOWS_DRIVE_RE.test(trimmed) ||
    UNC_PATH_RE.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    RELATIVE_PATH_RE.test(trimmed) ||
    FILE_EXT_PATH_RE.test(trimmed)
  ) {
    throw new McpGuardError(
      "POE2-PATH-REJECTED",
      `Local filesystem paths are rejected in remote MCP parameter '${fieldName}'. Provide a share code, PoE2 XML, or public URL instead.`,
    );
  }
}

export function assertNotPoe1Xml(rawValue: string): void {
  if (POE1_XML_ROOT_RE.test(rawValue)) {
    throw new McpGuardError(
      "POE2-POE1-XML",
      "PoE1 <PathOfBuilding> XML is rejected; this MCP server only accepts PoE2 <PathOfBuilding2> builds.",
    );
  }
}

export function assertNoCookiesOrSecrets(rawValue: string, fieldName = "input"): void {
  if (COOKIE_OR_SECRET_RE.test(rawValue)) {
    throw new McpGuardError(
      "POE2-COOKIE-REJECTED",
      `Session cookies or credential headers are forbidden in remote MCP parameter '${fieldName}'.`,
    );
  }
}

export function assertNoCookiesOrSecretsInBuildXml(xml: string, fieldName = "source"): void {
  if (BUILD_XML_COOKIE_OR_SECRET_RE.test(xml)) {
    throw new McpGuardError(
      "POE2-COOKIE-REJECTED",
      `Session cookies or credential headers are forbidden in remote MCP parameter '${fieldName}'.`,
    );
  }
}

export function assertSafeBuildSource(rawSource: string): void {
  if (rawSource.trimStart().startsWith("<")) {
    assertNoCookiesOrSecretsInBuildXml(rawSource, "source");
  } else {
    assertNoCookiesOrSecrets(rawSource, "source");
  }
  assertNoLocalFilePath(rawSource, "source");
  assertNotPoe1Xml(rawSource);
}

export function assertSafeTextInput(rawText: string, fieldName = "item_text"): void {
  assertNoCookiesOrSecrets(rawText, fieldName);
  assertNotPoe1Xml(rawText);
}

export function assertValidatedPoe2BuildXml(
  xml: string,
  maxBuildXmlBytes: number,
  sourceHint: string,
): number {
  assertNotPoe1Xml(xml);
  const xmlBytes = Buffer.byteLength(xml, "utf8");
  if (xmlBytes > maxBuildXmlBytes) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Build XML exceeds the ${maxBuildXmlBytes} byte limit.`,
    );
  }
  validateBuildXml(xml, { expectedGame: "poe2", sourceHint });
  return xmlBytes;
}

export function sanitizeErrorMessage(err: unknown, maxChars = 400): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = redactSecrets(raw)
    .replace(HOST_PATH_SANITIZE_RE, "<redacted-path>")
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim();
  if (redacted.length <= maxChars) {
    return redacted.length > 0 ? redacted : "Unexpected server error.";
  }
  return `${redacted.slice(0, maxChars - 3)}...`;
}

export function classifyErrorCode(err: unknown): McpGuardErrorCode {
  if (err instanceof McpGuardError) {
    return err.code;
  }
  if (err instanceof AppError) {
    if (err.code === "POE2-CROSS-GAME-BLOCK" || err.category === "CrossGameBlock") {
      return "POE2-POE1-XML";
    }
    if (err.code === "POE2-COOKIE-LEAK-BLOCK") {
      return "POE2-COOKIE-REJECTED";
    }
    if (err.code === "POE2-BRIDGE-ERROR" || ENGINE_UNAVAILABLE_CATEGORIES.has(err.category)) {
      return "POE2-ENGINE-UNAVAILABLE";
    }
    if (
      err.code === "POE2-NO-OP" ||
      err.code === "POE2-INVALID-SLOT" ||
      err.code === "POE2-INVALID-CLIPBOARD" ||
      CLIENT_INPUT_ERROR_CATEGORIES.has(err.category)
    ) {
      return "POE2-INVALID-ARGS";
    }
  }
  return "POE2-INTERNAL-ERROR";
}

const DEFAULT_FALLBACK_RESPONSE_BYTES = 24_000 as const;
const MIN_JSON_RESPONSE_BYTES = 18 as const;

export function normalizeResponseLimit(maxResponseBytes: number): number {
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    return DEFAULT_FALLBACK_RESPONSE_BYTES;
  }
  return Math.max(MIN_JSON_RESPONSE_BYTES, Math.trunc(maxResponseBytes));
}

function sliceUtf8ToBytes(text: string, maxBytes: number): string {
  const budget = Math.max(0, Math.trunc(maxBytes));
  if (Buffer.byteLength(text, "utf8") <= budget) {
    return text;
  }
  let bytes = 0;
  let cutIndex = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > budget) {
      break;
    }
    bytes += chBytes;
    cutIndex += ch.length;
  }
  return text.slice(0, cutIndex);
}

/**
 * Truncate `text` cleanly to at most `maxBytes` UTF-8 bytes without splitting multi-byte
 * Unicode characters, appending a clear truncation marker when shortened.
 */
export function truncateUtf8Text(text: string, maxBytes: number): string {
  const limit = Math.max(128, normalizeResponseLimit(maxBytes));
  if (Buffer.byteLength(text, "utf8") <= limit) {
    return text;
  }
  const suffix = `\n...[truncated to ${limit} bytes]`;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const budget = Math.max(0, limit - suffixBytes);
  return `${sliceUtf8ToBytes(text, budget)}${suffix}`;
}

const TRUNCATION_HINT =
  "Response exceeded max_bytes; narrow the request with a specific view, slot, or limit parameter." as const;

const PRESERVED_SCALAR_KEYS = [
  "ok",
  "game",
  "batch",
  "activeEnginePatch",
  "hitQueryCount",
  "missQueryCount",
  "build_id",
  "view",
  "action",
  "mode",
  "revision",
  "committed",
  "applied",
  "verified",
  "sourceKind",
  "sourceLabel",
  "summary_zh",
  "count",
  "regex",
  "tradeUrl",
] as const;

function safeJsonStringify(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? serialized : null;
  } catch {
    return null;
  }
}

function tryAttachEnvelopeField(
  envelope: Record<string, unknown>,
  key: string,
  value: unknown,
  limit: number,
): boolean {
  const candidate: Record<string, unknown> = { ...envelope, [key]: value };
  const serialized = safeJsonStringify(candidate);
  if (serialized !== null && Buffer.byteLength(serialized, "utf8") <= limit) {
    envelope[key] = value;
    return true;
  }
  return false;
}

function buildTruncatedJsonEnvelope(
  sanitized: unknown,
  originalBytes: number,
  limit: number,
): string {
  const envelope: Record<string, unknown> = {
    truncated: true,
    original_bytes: originalBytes,
    max_bytes: limit,
  };
  const baseSerialized = safeJsonStringify(envelope);
  if (baseSerialized === null || Buffer.byteLength(baseSerialized, "utf8") > limit) {
    return '{"truncated":true}';
  }

  if (isRecord(sanitized)) {
    for (const key of PRESERVED_SCALAR_KEYS) {
      if (!Object.hasOwn(sanitized, key)) {
        continue;
      }
      const val = sanitized[key];
      if (typeof val === "boolean" || typeof val === "number") {
        tryAttachEnvelopeField(envelope, key, val, limit);
      } else if (val === null && key === "activeEnginePatch") {
        tryAttachEnvelopeField(envelope, key, null, limit);
      } else if (typeof val === "string") {
        if (key === "tradeUrl") {
          tryAttachEnvelopeField(envelope, key, val, limit);
        } else {
          const capped = sliceUtf8ToBytes(val, Math.min(256, Math.max(32, Math.floor(limit / 4))));
          tryAttachEnvelopeField(envelope, key, capped, limit);
        }
      }
    }
  }

  tryAttachEnvelopeField(envelope, "hint", TRUNCATION_HINT, limit);

  if (isRecord(sanitized)) {
    for (const structuredKey of ["summary", "buildInfo", "redTextGate"] as const) {
      if (Object.hasOwn(sanitized, structuredKey) && sanitized[structuredKey] !== undefined) {
        tryAttachEnvelopeField(envelope, structuredKey, sanitized[structuredKey], limit);
      }
    }
    if (Object.hasOwn(sanitized, "missedQueries") && Array.isArray(sanitized.missedQueries)) {
      const fittedMissed: string[] = [];
      for (const item of sanitized.missedQueries) {
        if (typeof item !== "string") {
          continue;
        }
        if (tryAttachEnvelopeField(envelope, "missedQueries", [...fittedMissed, item], limit)) {
          fittedMissed.push(item);
        } else {
          break;
        }
      }
    }
    if (Object.hasOwn(sanitized, "warnings") && Array.isArray(sanitized.warnings)) {
      const fittedWarnings: string[] = [];
      for (const item of sanitized.warnings) {
        if (typeof item !== "string") {
          continue;
        }
        if (tryAttachEnvelopeField(envelope, "warnings", [...fittedWarnings, item], limit)) {
          fittedWarnings.push(item);
        } else {
          break;
        }
      }
    }
  }

  return JSON.stringify(envelope);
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
  const redactPairs = (body: string): string => body.replace(XML_COOKIE_PAIR_RE, "$1=[REDACTED]");
  try {
    return xml
      .replace(XML_URL_USERINFO_SECRET_RE, "://***@")
      .replace(
        XML_COOKIE_QUOTED_HEADER_RE,
        (_match: string, prefix: string, body: string) => `${prefix}${redactPairs(body)}`,
      )
      .replace(
        XML_COOKIE_PLAIN_HEADER_RE,
        (_match: string, prefix: string, body: string) => `${prefix}${redactPairs(body)}`,
      )
      .replace(XML_POESESSID_RE, "$1=[REDACTED]")
      .replace(XML_OTHER_COOKIE_SECRET_RE, "$1=[REDACTED]")
      .replace(XML_AUTH_HEADER_RE, "$1[REDACTED]")
      .replace(XML_BEARER_RE, "Bearer [REDACTED]");
  } catch {
    return "[REDACTED]";
  }
}

function sanitizeOutputString(raw: string): string {
  if (HTTP_URL_RE.test(raw)) {
    return redactSecrets(raw);
  }
  return redactSecrets(raw).replace(HOST_PATH_SANITIZE_RE, "<redacted-path>");
}

export function sanitizeToolPayload(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    return sanitizeOutputString(value);
  }
  if (typeof value === "object") {
    if (depth > 16) {
      return "[MaxDepth]";
    }
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) => sanitizeToolPayload(item, depth + 1, seen));
      }
      if (isRecord(value)) {
        const entries: Array<[string, unknown]> = [];
        for (const [k, v] of Object.entries(value)) {
          if (k === "__proto__") {
            continue;
          }
          entries.push([k, sanitizeToolPayload(v, depth + 1, seen)]);
        }
        return Object.fromEntries(entries);
      }
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

export function formatToolSuccess(payload: unknown, maxResponseBytes: number): CallToolResult {
  const limit = normalizeResponseLimit(maxResponseBytes);
  let sanitized: unknown;
  try {
    sanitized = sanitizeToolPayload(payload === undefined ? { ok: true } : payload);
  } catch {
    sanitized = {
      ok: false,
      error: { code: "POE2-INTERNAL-ERROR", message: "Payload sanitization failed." },
    };
  }
  const normalized =
    typeof sanitized === "string"
      ? { ok: true, text: sanitized }
      : sanitized === undefined
        ? { ok: true }
        : sanitized;
  const raw =
    safeJsonStringify(normalized) ??
    JSON.stringify({
      ok: false,
      error: { code: "POE2-INTERNAL-ERROR", message: "Payload serialization failed." },
    });
  const rawBytes = Buffer.byteLength(raw, "utf8");
  if (rawBytes <= limit) {
    return {
      content: [{ type: "text", text: raw }],
    };
  }
  const text = buildTruncatedJsonEnvelope(normalized, rawBytes, limit);
  return {
    content: [{ type: "text", text }],
  };
}

function sliceJsonEscapedStringToBytes(text: string, maxJsonInnerBytes: number): string {
  const budget = Math.max(0, Math.trunc(maxJsonInnerBytes));
  let bytes = 0;
  let cutIndex = 0;
  for (const ch of text) {
    const encodedBytes = Buffer.byteLength(JSON.stringify(ch), "utf8") - 2;
    if (bytes + encodedBytes > budget) {
      break;
    }
    bytes += encodedBytes;
    cutIndex += ch.length;
  }
  return text.slice(0, cutIndex);
}

export function formatToolError(err: unknown, maxResponseBytes: number): CallToolResult {
  const limit = normalizeResponseLimit(maxResponseBytes);
  const code = classifyErrorCode(err);
  const message = sanitizeErrorMessage(err);
  let payload = JSON.stringify({ ok: false, error: { code, message } });
  if (Buffer.byteLength(payload, "utf8") > limit) {
    const emptyPayload = JSON.stringify({ ok: false, error: { code, message: "" } });
    const emptyBytes = Buffer.byteLength(emptyPayload, "utf8");
    if (emptyBytes > limit) {
      return {
        content: [{ type: "text", text: '{"ok":false}' }],
        isError: true,
      };
    }
    const msgBudget = Math.max(0, limit - emptyBytes);
    const trimmedMessage = sliceJsonEscapedStringToBytes(message, msgBudget);
    payload = JSON.stringify({ ok: false, error: { code, message: trimmedMessage } });
  }
  return {
    content: [{ type: "text", text: payload }],
    isError: true,
  };
}
