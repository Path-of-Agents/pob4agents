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

/**
 * Truncate `text` cleanly to at most `maxBytes` UTF-8 bytes without splitting multi-byte
 * Unicode characters, appending a clear truncation marker when shortened.
 */
export function truncateUtf8Text(text: string, maxBytes: number): string {
  const limit = Math.max(128, Math.trunc(maxBytes));
  if (Buffer.byteLength(text, "utf8") <= limit) {
    return text;
  }
  const suffix = `\n...[truncated to ${limit} bytes]`;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const budget = Math.max(0, limit - suffixBytes);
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
  return `${text.slice(0, cutIndex)}${suffix}`;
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

export function sanitizeToolPayload(value: unknown, depth = 0): unknown {
  if (depth > 16 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeOutputString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeToolPayload(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeToolPayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function formatToolSuccess(payload: unknown, maxResponseBytes: number): CallToolResult {
  const sanitized = sanitizeToolPayload(payload);
  const raw = typeof sanitized === "string" ? sanitized : JSON.stringify(sanitized);
  const text = truncateUtf8Text(raw, maxResponseBytes);
  return {
    content: [{ type: "text", text }],
  };
}

export function formatToolError(err: unknown, maxResponseBytes: number): CallToolResult {
  const code = classifyErrorCode(err);
  const message = sanitizeErrorMessage(err);
  const payload = JSON.stringify({ ok: false, error: { code, message } });
  return {
    content: [{ type: "text", text: truncateUtf8Text(payload, maxResponseBytes) }],
    isError: true,
  };
}
