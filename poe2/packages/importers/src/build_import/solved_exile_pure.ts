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
} from "@pob4agents/core";

export const SOLVED_EXILE_CANONICAL_ORIGIN = "https://app.solvedexile.com" as const;

export const SOLVED_EXILE_COPY_GUIDANCE =
  "Open the Solved Exile build page, press 'C' to copy the PoB code, then import it directly or run 'pob2 load --clipboard'.";

export const SOLVED_EXILE_URL_GUIDANCE =
  "Provide a Solved Exile build share URL ('https://app.solvedexile.com/u/<handle>/<slug>' or 'https://app.solvedexile.com/b/<id>'), or press 'C' on the build page to copy the PoB code and run 'pob2 load --clipboard'.";

const SHARED_BUILD_MARKER = "window.__SE_SHARED_BUILD__";
const SOLVED_EXILE_HOSTS: ReadonlySet<string> = new Set([
  "solvedexile.com",
  "app.solvedexile.com",
  "www.solvedexile.com",
]);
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

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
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

function isJsIdentifierChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x24
  );
}

function scanBalancedJsonObject(text: string, openBraceIdx: number): string | null {
  if (text.charCodeAt(openBraceIdx) !== 0x7b) {
    return null;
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
    if (ch === 0x22) {
      inString = true;
    } else if (ch === 0x7b) {
      depth += 1;
    } else if (ch === 0x7d) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(openBraceIdx, i + 1);
      }
    }
  }
  return null;
}

/**
 * Linear-time string-aware balanced-brace extractor for `window.__SE_SHARED_BUILD__ = {...}`.
 * Safely ignores trailing statements in the same `<script>` tag (e.g. `;var c={"a":"}"};`)
 * as well as escaped quotes (`\"`, `\\`) and braces inside JSON strings.
 */
export function extractSolvedExileSharedBuildJson(html: string): string | null {
  let searchFrom = 0;
  while (searchFrom < html.length) {
    const idx = html.indexOf(SHARED_BUILD_MARKER, searchFrom);
    if (idx === -1) {
      return null;
    }
    const nextSearch = idx + SHARED_BUILD_MARKER.length;
    if (idx > 0 && isJsIdentifierChar(html.charCodeAt(idx - 1))) {
      searchFrom = nextSearch;
      continue;
    }
    let cursor = nextSearch;
    while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor >= html.length || html.charCodeAt(cursor) !== 0x3d) {
      searchFrom = nextSearch;
      continue;
    }
    cursor += 1;
    while (cursor < html.length && isAsciiWhitespace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor >= html.length || html.charCodeAt(cursor) !== 0x7b) {
      searchFrom = cursor;
      continue;
    }
    return scanBalancedJsonObject(html, cursor);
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
  const rawJson = extractSolvedExileSharedBuildJson(html);
  if (rawJson === null) {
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

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (cause) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile shared build payload for '${safeUrl}' could not be parsed as JSON. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_payload_invalid_json",
          url: safeUrl,
        },
        cause,
      },
    );
  }

  if (!isRecord(parsed)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Solved Exile shared build payload for '${safeUrl}' was not a JSON object. ${SOLVED_EXILE_COPY_GUIDANCE}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: SOLVED_EXILE_COPY_GUIDANCE,
        details: {
          reason: "solvedexile_payload_invalid_json",
          url: safeUrl,
        },
      },
    );
  }

  const gameId = readOwnNonBlankString(parsed, "gameId");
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

  const code = readOwnNonBlankString(parsed, "code");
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

  const name = readOwnNonBlankString(parsed, "name");
  const ref = readOwnNonBlankString(parsed, "ref");
  const ruleset = readOwnNonBlankString(parsed, "ruleset");
  const updatedAt = readOwnNonBlankString(parsed, "updatedAt");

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
