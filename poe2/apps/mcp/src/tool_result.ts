// SPDX-License-Identifier: GPL-3.0-only
import type { CallToolResult } from "@modelcontextprotocol/server";
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";
import {
  extractMcpTermGlossary,
  isChineseTermGlossaryEnabled,
  type McpLang,
  type TermGlossaryEntry,
} from "./term_glossary.js";

const DEFAULT_FALLBACK_RESPONSE_BYTES = 24_000 as const;
const MIN_JSON_RESPONSE_BYTES = 18 as const;
const TRUNCATION_HINT =
  "Response exceeded max_bytes; narrow the request with a specific view, slot, or limit parameter." as const;

const CORE_PRESERVED_SCALAR_KEYS = [
  "ok",
  "committed",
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
  "applied",
  "verified",
] as const;

const SECONDARY_PRESERVED_SCALAR_KEYS = [
  "tradeUrl",
  "sourceKind",
  "sourceLabel",
  "summary_zh",
  "count",
  "regex",
] as const;

export interface FormatToolSuccessOptions {
  readonly lang?: McpLang | undefined;
  readonly assetsDir?: string | undefined;
  readonly skipGlossary?: boolean | undefined;
}

export function normalizeResponseLimit(maxResponseBytes: number): number {
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    return DEFAULT_FALLBACK_RESPONSE_BYTES;
  }
  return Math.max(MIN_JSON_RESPONSE_BYTES, Math.trunc(maxResponseBytes));
}

/**
 * Calibrate the single-object JSON budget for dual-track MCP results (`content` + `structuredContent`)
 * so both tracks combined (`Buffer.byteLength(text) + Buffer.byteLength(JSON.stringify(structuredContent))`)
 * stay strictly within `maxResponseBytes` instead of silently doubling the response footprint.
 */
export function computeDualTrackSingleBudget(maxResponseBytes: number): number {
  const limit = normalizeResponseLimit(maxResponseBytes);
  return Math.max(MIN_JSON_RESPONSE_BYTES, Math.floor(limit / 2));
}

export function measureDualTrackResultBytes(result: CallToolResult): number {
  const contentBytes = result.content.reduce((acc, block) => {
    if (block.type === "text") {
      return acc + Buffer.byteLength(block.text, "utf8");
    }
    return acc + Buffer.byteLength(JSON.stringify(block), "utf8");
  }, 0);
  const structuredBytes =
    result.structuredContent !== undefined
      ? Buffer.byteLength(JSON.stringify(result.structuredContent), "utf8")
      : 0;
  return contentBytes + structuredBytes;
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

export function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function truncateUtf8Plain(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  return `${sliceUtf8ToBytes(text, budget)}${suffix}`;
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

function safeJsonStringify(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? serialized : null;
  } catch {
    return null;
  }
}

/**
 * Normalize any sanitized value into a plain, prototype-safe JSON object (`Record<string, unknown>`)
 * so `structuredContent` is NEVER a top-level array, primitive, or null across 2025/2026 MCP eras.
 */
export function normalizeStructuredObject(sanitized: unknown): Record<string, unknown> {
  if (sanitized === undefined) {
    return { ok: true };
  }
  if (typeof sanitized === "string") {
    return { ok: true, text: sanitized };
  }
  if (Array.isArray(sanitized)) {
    return { ok: true, items: sanitized };
  }
  if (isRecord(sanitized)) {
    const entries: Array<[string, unknown]> = [];
    for (const [k, v] of Object.entries(sanitized)) {
      if (isPrototypePollutionKey(k) || v === undefined) {
        continue;
      }
      entries.push([k, v]);
    }
    return Object.fromEntries(entries);
  }
  return { ok: true, value: sanitized };
}

function tryAttachEnvelopeField(
  envelope: Record<string, unknown>,
  key: string,
  value: unknown,
  singleLimit: number,
): boolean {
  if (isPrototypePollutionKey(key)) {
    return false;
  }
  const candidate: Record<string, unknown> = { ...envelope, [key]: value };
  const serialized = safeJsonStringify(candidate);
  if (serialized !== null && Buffer.byteLength(serialized, "utf8") <= singleLimit) {
    envelope[key] = value;
    return true;
  }
  return false;
}

function attachFittingTermGlossary(
  base: Record<string, unknown>,
  glossary: readonly TermGlossaryEntry[],
  singleLimit: number,
): Record<string, unknown> {
  if (glossary.length === 0 || Object.hasOwn(base, "termGlossary")) {
    return base;
  }
  for (let count = glossary.length; count >= 1; count -= 1) {
    const slice = glossary.slice(0, count);
    const candidate: Record<string, unknown> = { ...base, termGlossary: slice };
    const serialized = safeJsonStringify(candidate);
    if (serialized !== null && Buffer.byteLength(serialized, "utf8") <= singleLimit) {
      return candidate;
    }
  }
  return base;
}

function buildTruncatedJsonObject(
  normalized: Readonly<Record<string, unknown>>,
  originalBytes: number,
  singleLimit: number,
  configuredLimit: number,
  glossary: readonly TermGlossaryEntry[],
): Record<string, unknown> {
  const envelope: Record<string, unknown> = {
    truncated: true,
    original_bytes: originalBytes,
    max_bytes: configuredLimit,
  };
  const baseSerialized = safeJsonStringify(envelope);
  if (baseSerialized === null || Buffer.byteLength(baseSerialized, "utf8") > singleLimit) {
    const minimal: Record<string, unknown> = { truncated: true };
    for (const urgentKey of ["committed", "ok"] as const) {
      if (Object.hasOwn(normalized, urgentKey) && typeof normalized[urgentKey] === "boolean") {
        tryAttachEnvelopeField(minimal, urgentKey, normalized[urgentKey], singleLimit);
      }
    }
    tryAttachEnvelopeField(minimal, "max_bytes", configuredLimit, singleLimit);
    return minimal;
  }

  const attachScalarList = (keys: readonly string[]): void => {
    for (const key of keys) {
      if (!Object.hasOwn(normalized, key)) {
        continue;
      }
      const val = normalized[key];
      if (typeof val === "boolean" || typeof val === "number") {
        tryAttachEnvelopeField(envelope, key, val, singleLimit);
      } else if (val === null && key === "activeEnginePatch") {
        tryAttachEnvelopeField(envelope, key, null, singleLimit);
      } else if (typeof val === "string") {
        if (key === "tradeUrl") {
          tryAttachEnvelopeField(envelope, key, val, singleLimit);
        } else {
          const capped = sliceUtf8ToBytes(
            val,
            Math.min(256, Math.max(32, Math.floor(singleLimit / 4))),
          );
          tryAttachEnvelopeField(envelope, key, capped, singleLimit);
        }
      }
    }
  };

  attachScalarList(CORE_PRESERVED_SCALAR_KEYS);

  if (Object.hasOwn(normalized, "views") && Array.isArray(normalized.views)) {
    const cleanViews = normalized.views.filter((v): v is string => typeof v === "string");
    if (cleanViews.length > 0) {
      tryAttachEnvelopeField(envelope, "views", cleanViews, singleLimit);
    }
  }

  tryAttachEnvelopeField(envelope, "hint", TRUNCATION_HINT, singleLimit);
  attachScalarList(SECONDARY_PRESERVED_SCALAR_KEYS);

  for (const structuredKey of ["summary", "buildInfo", "redTextGate"] as const) {
    if (Object.hasOwn(normalized, structuredKey) && normalized[structuredKey] !== undefined) {
      tryAttachEnvelopeField(envelope, structuredKey, normalized[structuredKey], singleLimit);
    }
  }
  if (Object.hasOwn(normalized, "missedQueries") && Array.isArray(normalized.missedQueries)) {
    const fittedMissed: string[] = [];
    for (const item of normalized.missedQueries) {
      if (typeof item !== "string") {
        continue;
      }
      if (tryAttachEnvelopeField(envelope, "missedQueries", [...fittedMissed, item], singleLimit)) {
        fittedMissed.push(item);
      } else {
        break;
      }
    }
  }
  if (Object.hasOwn(normalized, "warnings") && Array.isArray(normalized.warnings)) {
    const fittedWarnings: string[] = [];
    for (const item of normalized.warnings) {
      if (typeof item !== "string") {
        continue;
      }
      if (tryAttachEnvelopeField(envelope, "warnings", [...fittedWarnings, item], singleLimit)) {
        fittedWarnings.push(item);
      } else {
        break;
      }
    }
  }

  return attachFittingTermGlossary(envelope, glossary, singleLimit);
}

export function buildDualTrackCallToolResult(
  structuredObject: Readonly<Record<string, unknown>>,
  isError = false,
): CallToolResult {
  const safeObject = normalizeStructuredObject(structuredObject);
  const text = safeJsonStringify(safeObject) ?? (isError ? '{"ok":false}' : '{"ok":true}');
  const parsedObj = safeJsonStringify(safeObject) !== null ? safeObject : { ok: !isError };
  return {
    content: [{ type: "text", text }],
    structuredContent: parsedObj,
    ...(isError ? { isError: true } : {}),
  };
}

export function formatDualTrackToolSuccess(
  payload: unknown,
  maxResponseBytes: number,
  sanitizeFn: (value: unknown) => unknown,
  options?: FormatToolSuccessOptions,
): CallToolResult {
  const limit = normalizeResponseLimit(maxResponseBytes);
  const singleLimit = computeDualTrackSingleBudget(limit);

  let sanitized: unknown;
  try {
    sanitized = sanitizeFn(payload === undefined ? { ok: true } : payload);
  } catch {
    return buildDualTrackCallToolResult(
      {
        ok: false,
        error: { code: "POE2-INTERNAL-ERROR", message: "Payload sanitization failed." },
      },
      false,
    );
  }

  const normalized = normalizeStructuredObject(sanitized);
  const raw = safeJsonStringify(normalized);
  if (raw === null) {
    return buildDualTrackCallToolResult(
      {
        ok: false,
        error: { code: "POE2-INTERNAL-ERROR", message: "Payload serialization failed." },
      },
      false,
    );
  }

  const glossary =
    options?.skipGlossary !== true && isChineseTermGlossaryEnabled(options?.lang)
      ? extractMcpTermGlossary(normalized, {
          lang: options?.lang,
          assetsDir: options?.assetsDir,
          serializedPayload: raw,
        })
      : [];

  const rawBytes = Buffer.byteLength(raw, "utf8");
  if (rawBytes <= singleLimit) {
    const withGlossary = attachFittingTermGlossary(normalized, glossary, singleLimit);
    return buildDualTrackCallToolResult(withGlossary, false);
  }

  const truncatedObj = buildTruncatedJsonObject(normalized, rawBytes, singleLimit, limit, glossary);
  return buildDualTrackCallToolResult(truncatedObj, false);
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

export function formatDualTrackToolError(
  code: string,
  message: string,
  maxResponseBytes: number,
): CallToolResult {
  const singleLimit = computeDualTrackSingleBudget(maxResponseBytes);
  let errorObj: Record<string, unknown> = { ok: false, error: { code, message } };
  let serialized = JSON.stringify(errorObj);
  if (Buffer.byteLength(serialized, "utf8") > singleLimit) {
    const emptyObj: Record<string, unknown> = { ok: false, error: { code, message: "" } };
    const emptyBytes = Buffer.byteLength(JSON.stringify(emptyObj), "utf8");
    if (emptyBytes > singleLimit) {
      return buildDualTrackCallToolResult({ ok: false }, true);
    }
    const msgBudget = Math.max(0, singleLimit - emptyBytes);
    const trimmedMessage = sliceJsonEscapedStringToBytes(message, msgBudget);
    errorObj = { ok: false, error: { code, message: trimmedMessage } };
    serialized = JSON.stringify(errorObj);
    if (Buffer.byteLength(serialized, "utf8") > singleLimit) {
      return buildDualTrackCallToolResult({ ok: false }, true);
    }
  }
  return buildDualTrackCallToolResult(errorObj, true);
}
