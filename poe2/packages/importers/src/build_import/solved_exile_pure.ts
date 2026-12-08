// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  isRecord,
  ownValue,
  redactSecrets,
  trimTrailingChars,
} from "@pob4agents/core";

export const SOLVED_EXILE_CANONICAL_ORIGIN = "https://app.solvedexile.com" as const;

export const SOLVED_EXILE_HOSTS: ReadonlySet<string> = new Set([
  "solvedexile.com",
  "app.solvedexile.com",
  "www.solvedexile.com",
]);

export const SOLVED_EXILE_COPY_GUIDANCE =
  "Open the Solved Exile build page, press 'C' to copy the PoB code, then import it directly or run 'pob2 load --clipboard'.";

export const SOLVED_EXILE_URL_GUIDANCE =
  "Provide a Solved Exile build share URL ('https://app.solvedexile.com/u/<handle>/<slug>' or 'https://app.solvedexile.com/b/<id>'), or press 'C' on the build page to copy the PoB code and run 'pob2 load --clipboard'.";

const SHARED_BUILD_MARKER = "window.__SE_SHARED_BUILD__";
const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function hasDisallowedUrlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20 || ch === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasDisallowedSegmentChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20 || ch === 0x7f || ch === 0x2f || ch === 0x5c) {
      return true;
    }
  }
  return false;
}

export type SolvedExileLinkKind = "vanity" | "short";

export interface ParsedSolvedExileBuildUrl {
  readonly status: "valid";
  readonly linkKind: SolvedExileLinkKind;
  readonly id: string;
  readonly canonicalUrl: string;
  readonly handle?: string | undefined;
  readonly slug?: string | undefined;
}

export type SolvedExileUnsupportedReason =
  | "solvedexile_profile_page_unsupported"
  | "solvedexile_unsupported_url";

export interface UnsupportedSolvedExileUrl {
  readonly status: "unsupported";
  readonly reason: SolvedExileUnsupportedReason;
  readonly detail: string;
}

export type SolvedExileUrlClassification = ParsedSolvedExileBuildUrl | UnsupportedSolvedExileUrl;

export interface SolvedExileSharedBuildPayload {
  readonly code: string;
  readonly gameId?: string | undefined;
  readonly name?: string | undefined;
  readonly ref?: string | undefined;
  readonly ruleset?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly metadata: Readonly<Record<string, unknown>>;
}

function isSafeSolvedExileSegment(segment: string): boolean {
  if (segment.length === 0) {
    return false;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  if (
    decoded.length === 0 ||
    decoded === "." ||
    decoded === ".." ||
    hasDisallowedSegmentChars(decoded)
  ) {
    return false;
  }
  return true;
}

/**
 * Classify a Solved Exile URL without issuing any network requests.
 * Returns `null` for non-Solved-Exile inputs, `{ status: "valid", ... }` for build share links
 * (`/u/<handle>/<slug>` or `/b/<id>` normalized to `https://app.solvedexile.com/...`), and
 * `{ status: "unsupported", ... }` for profile pages (`/u/<handle>`), root `/`, or invalid paths.
 */
export function classifySolvedExileUrl(raw: string): SolvedExileUrlClassification | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasDisallowedUrlChars(trimmed) || !SCHEME_PREFIX_RE.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (!SOLVED_EXILE_HOSTS.has(host)) {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      status: "unsupported",
      reason: "solvedexile_unsupported_url",
      detail: "only http:// and https:// Solved Exile share links are supported",
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      status: "unsupported",
      reason: "solvedexile_unsupported_url",
      detail: "embedded URL credentials are not allowed",
    };
  }
  if (parsed.port.length > 0) {
    return {
      status: "unsupported",
      reason: "solvedexile_unsupported_url",
      detail: "non-standard port is not allowed",
    };
  }

  const cleanPath = trimTrailingChars(parsed.pathname, "/");
  if (cleanPath.length === 0) {
    return {
      status: "unsupported",
      reason: "solvedexile_unsupported_url",
      detail: "Solved Exile home page is not a specific build share link",
    };
  }

  const parts = cleanPath.split("/");
  const prefix = parts[1]?.toLowerCase();

  if (parts.length === 3 && prefix === "b") {
    const id = parts[2] ?? "";
    if (isSafeSolvedExileSegment(id)) {
      return {
        status: "valid",
        linkKind: "short",
        id,
        canonicalUrl: `${SOLVED_EXILE_CANONICAL_ORIGIN}/b/${id}`,
      };
    }
  }

  if (parts.length === 4 && prefix === "u") {
    const handle = parts[2] ?? "";
    const slug = parts[3] ?? "";
    if (isSafeSolvedExileSegment(handle) && isSafeSolvedExileSegment(slug)) {
      return {
        status: "valid",
        linkKind: "vanity",
        handle,
        slug,
        id: `${handle}/${slug}`,
        canonicalUrl: `${SOLVED_EXILE_CANONICAL_ORIGIN}/u/${handle}/${slug}`,
      };
    }
  }

  if (parts.length === 3 && prefix === "u" && isSafeSolvedExileSegment(parts[2] ?? "")) {
    return {
      status: "unsupported",
      reason: "solvedexile_profile_page_unsupported",
      detail: "Solved Exile profile page (/u/<handle>) does not identify a single build",
    };
  }

  return {
    status: "unsupported",
    reason: "solvedexile_unsupported_url",
    detail: "URL path is not a Solved Exile build share link (/u/<handle>/<slug> or /b/<id>)",
  };
}

export function createSolvedExileUnsupportedUrlError(
  rawUrl: string,
  unsupported: UnsupportedSolvedExileUrl,
): AppError {
  const safeUrl = echoUrl(redactSecrets(rawUrl));
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Solved Exile URL '${safeUrl}' cannot be imported directly (${unsupported.detail}). ${SOLVED_EXILE_URL_GUIDANCE}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: SOLVED_EXILE_URL_GUIDANCE,
      details: {
        reason: unsupported.reason,
        url: safeUrl,
      },
    },
  );
}

function isAsciiWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isJsIdentifierChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || isAsciiLetter(code) || code === 0x5f || code === 0x24;
}

function matchesAsciiKeywordAt(text: string, pos: number, lowerKeyword: string): boolean {
  if (pos + lowerKeyword.length > text.length) {
    return false;
  }
  for (let i = 0; i < lowerKeyword.length; i += 1) {
    const ch = text.charCodeAt(pos + i);
    const lower = ch >= 0x41 && ch <= 0x5a ? ch + 32 : ch;
    if (lower !== lowerKeyword.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function isScriptOpenTagAt(html: string, ltIdx: number): boolean {
  if (!matchesAsciiKeywordAt(html, ltIdx, "<script")) {
    return false;
  }
  const nextPos = ltIdx + 7;
  if (nextPos >= html.length) {
    return false;
  }
  const next = html.charCodeAt(nextPos);
  return isAsciiWhitespace(next) || next === 0x3e || next === 0x2f;
}

function isScriptCloseTagAt(html: string, ltIdx: number): boolean {
  if (!matchesAsciiKeywordAt(html, ltIdx, "</script")) {
    return false;
  }
  const nextPos = ltIdx + 8;
  if (nextPos >= html.length) {
    return true;
  }
  const next = html.charCodeAt(nextPos);
  return isAsciiWhitespace(next) || next === 0x3e;
}

function skipHtmlOpenTag(
  html: string,
  ltIdx: number,
): { readonly endIndex: number; readonly selfClosing: boolean } {
  let quote = 0;
  let lastNonWs = 0;
  for (let i = ltIdx + 1; i < html.length; i += 1) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      quote = ch;
      lastNonWs = ch;
      continue;
    }
    if (ch === 0x3e) {
      return { endIndex: i + 1, selfClosing: lastNonWs === 0x2f };
    }
    if (!isAsciiWhitespace(ch)) {
      lastNonWs = ch;
    }
  }
  return { endIndex: html.length, selfClosing: false };
}

function skipJsStringLiteral(text: string, openQuoteIdx: number): number {
  const quote = text.charCodeAt(openQuoteIdx);
  let escaped = false;
  for (let i = openQuoteIdx + 1; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === 0x5c) {
      escaped = true;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
  }
  return text.length;
}

function scanBalancedJsonObjectInScript(
  text: string,
  openBraceIdx: number,
): { readonly json: string | null; readonly endIndex: number } {
  if (text.charCodeAt(openBraceIdx) !== 0x7b) {
    return { json: null, endIndex: openBraceIdx };
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIdx; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c) {
        escaped = true;
      } else if (ch === 0x22) {
        inString = false;
      }
      continue;
    }
    if (ch === 0x3c && isScriptCloseTagAt(text, i)) {
      return { json: null, endIndex: i };
    }
    if (ch === 0x22) {
      inString = true;
    } else if (ch === 0x7b) {
      depth += 1;
    } else if (ch === 0x7d) {
      depth -= 1;
      if (depth === 0) {
        return { json: text.slice(openBraceIdx, i + 1), endIndex: i + 1 };
      }
    }
  }
  return { json: null, endIndex: text.length };
}

function scanScriptBodyForCandidates(
  html: string,
  bodyStart: number,
  candidates: string[],
): number {
  let i = bodyStart;
  while (i < html.length) {
    const ch = html.charCodeAt(i);
    if (ch === 0x3c && isScriptCloseTagAt(html, i)) {
      const closeGt = html.indexOf(">", i + 8);
      return closeGt === -1 ? html.length : closeGt + 1;
    }
    if (ch === 0x22 || ch === 0x27 || ch === 0x60) {
      i = skipJsStringLiteral(html, i);
      continue;
    }
    if (ch === 0x2f && i + 1 < html.length) {
      const next = html.charCodeAt(i + 1);
      if (next === 0x2f) {
        i += 2;
        while (i < html.length) {
          const c = html.charCodeAt(i);
          if (c === 0x0a || c === 0x0d) {
            i += 1;
            break;
          }
          if (c === 0x3c && isScriptCloseTagAt(html, i)) {
            break;
          }
          i += 1;
        }
        continue;
      }
      if (next === 0x2a) {
        const endComment = html.indexOf("*/", i + 2);
        i = endComment === -1 ? html.length : endComment + 2;
        continue;
      }
    }
    if (
      ch === 0x77 &&
      html.startsWith(SHARED_BUILD_MARKER, i) &&
      (i === bodyStart || !isJsIdentifierChar(html.charCodeAt(i - 1)))
    ) {
      let cursor = i + SHARED_BUILD_MARKER.length;
      while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < html.length && html.charCodeAt(cursor) === 0x3d) {
        cursor += 1;
        while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
          cursor += 1;
        }
        if (cursor < html.length && html.charCodeAt(cursor) === 0x7b) {
          const scanned = scanBalancedJsonObjectInScript(html, cursor);
          if (scanned.json !== null) {
            candidates.push(scanned.json);
          }
          i = scanned.endIndex > i ? scanned.endIndex : cursor + 1;
          continue;
        }
      }
      i = cursor;
      continue;
    }
    i += 1;
  }
  return html.length;
}

function scanSolvedExileScriptCandidates(html: string): readonly string[] {
  const candidates: string[] = [];
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      break;
    }
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment === -1) {
        break;
      }
      pos = endComment + 3;
      continue;
    }
    if (isScriptOpenTagAt(html, lt)) {
      const tag = skipHtmlOpenTag(html, lt);
      pos = tag.selfClosing
        ? tag.endIndex
        : scanScriptBodyForCandidates(html, tag.endIndex, candidates);
      continue;
    }
    if (lt + 1 < html.length && isAsciiLetter(html.charCodeAt(lt + 1))) {
      pos = skipHtmlOpenTag(html, lt).endIndex;
      continue;
    }
    pos = lt + 1;
  }
  return candidates;
}

/**
 * Linear-time `<script>`-scoped, string-aware, balanced-brace extractor for
 * `window.__SE_SHARED_BUILD__ = {...}`. Skips HTML comments, `<meta>`/attribute text, and
 * non-object/invalid candidates while safely ignoring trailing JS statements (e.g. `;var c=...`)
 * and escaped quotes/braces/`</script>` inside JSON strings.
 */
export function extractSolvedExileSharedBuildJson(html: string): string | null {
  const candidates = scanSolvedExileScriptCandidates(html);
  for (const rawJson of candidates) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (isRecord(parsed)) {
        return rawJson;
      }
    } catch {
      // Keep scanning remaining <script> candidates in linear time.
    }
  }
  return null;
}

function readOwnNonBlankString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = ownValue(record, key);
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Extract and validate the SSR `window.__SE_SHARED_BUILD__` JSON object from a Solved Exile HTML
 * page, enforcing `#TG-TS6` cross-game checks on `gameId` before share-code decoding.
 */
export function extractSolvedExileSharedBuildPayload(
  html: string,
  sourceUrl: string,
): SolvedExileSharedBuildPayload {
  const safeUrl = echoUrl(redactSecrets(sourceUrl));
  const candidates = scanSolvedExileScriptCandidates(html);
  if (candidates.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile page '${safeUrl}' did not contain a shared build payload (window.__SE_SHARED_BUILD__ missing; build may be private, deleted, not found, or the page format changed). ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_payload_missing",
          url: safeUrl,
        },
      },
    );
  }

  let parsedRecord: Record<string, unknown> | null = null;
  let lastParseError: unknown;
  for (const rawJson of candidates) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (isRecord(parsed)) {
        parsedRecord = parsed;
        break;
      }
    } catch (cause) {
      lastParseError = cause;
    }
  }

  if (parsedRecord === null) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile shared build payload for '${safeUrl}' could not be parsed as a JSON object. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_payload_invalid_json",
          url: safeUrl,
        },
        ...(lastParseError !== undefined ? { cause: lastParseError } : {}),
      },
    );
  }

  const gameId = readOwnNonBlankString(parsedRecord, "gameId");
  if (gameId !== undefined) {
    const normalizedGameId = gameId.toLowerCase();
    if (normalizedGameId === "poe1") {
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: `Solved Exile gameId="${echoArg(gameId)}"`,
        error: `Solved Exile build '${safeUrl}' is a Path of Exile 1 build (gameId='${echoArg(gameId)}'); only Path of Exile 2 builds are supported.`,
        remediation:
          "Import a Path of Exile 2 build on Solved Exile (gameId='poe2') or copy a PoB2 share code.",
        ruleId: "SOLVEDEXILE_POE1_GAME_ID",
      });
    }
    if (normalizedGameId !== "poe2") {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Solved Exile build '${safeUrl}' reports unsupported gameId '${echoArg(gameId)}' (expected 'poe2'). ${SOLVED_EXILE_COPY_GUIDANCE}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: SOLVED_EXILE_COPY_GUIDANCE,
          details: {
            reason: "solvedexile_unsupported_game",
            gameId: echoArg(gameId),
            url: safeUrl,
          },
        },
      );
    }
  }

  const code = readOwnNonBlankString(parsedRecord, "code");
  if (code === undefined) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile shared build payload for '${safeUrl}' is missing a valid 'code' field. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_missing_code",
          url: safeUrl,
        },
      },
    );
  }

  const name = readOwnNonBlankString(parsedRecord, "name");
  const ref = readOwnNonBlankString(parsedRecord, "ref");
  const ruleset = readOwnNonBlankString(parsedRecord, "ruleset");
  const updatedAt = readOwnNonBlankString(parsedRecord, "updatedAt");

  const metadata: Record<string, unknown> = {
    provider: "solvedexile",
  };
  if (name !== undefined) {
    metadata.name = name;
  }
  if (ref !== undefined) {
    metadata.ref = ref;
  }
  if (ruleset !== undefined) {
    metadata.ruleset = ruleset;
  }
  if (updatedAt !== undefined) {
    metadata.updatedAt = updatedAt;
  }
  if (gameId !== undefined) {
    metadata.gameId = gameId;
  }

  return {
    code,
    ...(gameId !== undefined ? { gameId } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(ref !== undefined ? { ref } : {}),
    ...(ruleset !== undefined ? { ruleset } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    metadata,
  };
}
