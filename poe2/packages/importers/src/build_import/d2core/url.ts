// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  redactSecrets,
  trimOuterChars,
  trimTrailingChars,
} from "@pob4agents/core";

export const D2CORE_CANONICAL_ORIGIN = "https://www.d2core.com" as const;

export const D2CORE_HOSTS: ReadonlySet<string> = new Set(["d2core.com", "www.d2core.com"]);

const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const SCHEMELESS_D2CORE_RE = /^(?:www\.)?d2core\.com(?:[/?#]|$)/i;
const VALID_BD_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const POSITIVE_INT_RE = /^[1-9]\d{0,4}$/;
const OUTER_WRAPPER_CHARS = " \t\r\n<>()[]{}'\"`（【《「『）】》」』";
const TRAILING_PUNCT_CHARS = ".,;!?。，；！？）】》」』'\"`";

export interface ParsedD2CoreUrl {
  readonly status: "valid";
  readonly id: string;
  readonly variant?: number | undefined;
  readonly canonicalUrl: string;
}

export type D2CoreUnsupportedReason =
  | "d2core_missing_bd"
  | "d2core_invalid_bd"
  | "d2core_invalid_variant"
  | "d2core_non_poe2_game"
  | "d2core_unsupported_url";

export interface UnsupportedD2CoreUrl {
  readonly status: "unsupported";
  readonly reason: D2CoreUnsupportedReason;
  readonly detail: string;
  readonly detectedGame?: string | undefined;
}

export type D2CoreUrlClassification = ParsedD2CoreUrl | UnsupportedD2CoreUrl;

function hasDisallowedUrlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20 || ch === 0x7f) {
      return true;
    }
  }
  return false;
}

function cleanD2CoreRawInput(raw: string): string {
  const outerCleaned = trimOuterChars(raw.trim(), OUTER_WRAPPER_CHARS);
  return trimTrailingChars(outerCleaned, TRAILING_PUNCT_CHARS);
}

/**
 * Pure isomorphic classifier for d2core.com PoE2 planner URLs.
 * Supports `https://www.d2core.com/poe2/planner?bd=<id>` and scheme-less `d2core.com/poe2/planner?bd=<id>`,
 * optional 1-based `&var=<N>`, and cleanly rejects non-PoE2 game planners or malformed IDs.
 */
export function classifyD2CoreUrl(raw: string): D2CoreUrlClassification | null {
  const cleaned = cleanD2CoreRawInput(raw);
  if (cleaned.length === 0 || hasDisallowedUrlChars(cleaned)) {
    return null;
  }

  let parseTarget: string;
  if (SCHEME_PREFIX_RE.test(cleaned)) {
    parseTarget = cleaned;
  } else if (SCHEMELESS_D2CORE_RE.test(cleaned)) {
    parseTarget = `https://${cleaned}`;
  } else {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(parseTarget);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (!D2CORE_HOSTS.has(host)) {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      status: "unsupported",
      reason: "d2core_unsupported_url",
      detail: "only http:// and https:// d2core.com planner links are supported",
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      status: "unsupported",
      reason: "d2core_unsupported_url",
      detail: "embedded URL credentials are not allowed",
    };
  }
  if (parsed.port.length > 0) {
    return {
      status: "unsupported",
      reason: "d2core_unsupported_url",
      detail: "non-standard port is not allowed",
    };
  }

  const cleanPath = trimTrailingChars(parsed.pathname, "/");
  const segments = cleanPath.split("/").filter((seg) => seg.length > 0);
  const gameSeg = segments[0]?.toLowerCase() ?? "";
  const pageSeg = segments[1]?.toLowerCase() ?? "";

  if (segments.length === 2 && pageSeg === "planner" && gameSeg !== "poe2") {
    return {
      status: "unsupported",
      reason: "d2core_non_poe2_game",
      detail: `d2core.com '/${gameSeg}/planner' belongs to game '${echoArg(gameSeg)}', not Path of Exile 2 ('/poe2/planner')`,
      detectedGame: gameSeg,
    };
  }

  if (segments.length !== 2 || gameSeg !== "poe2" || pageSeg !== "planner") {
    return {
      status: "unsupported",
      reason: "d2core_unsupported_url",
      detail:
        "expected a d2core.com PoE2 planner URL ('https://www.d2core.com/poe2/planner?bd=<id>')",
    };
  }

  const rawBd = parsed.searchParams.get("bd")?.trim() ?? "";
  if (rawBd.length === 0) {
    return {
      status: "unsupported",
      reason: "d2core_missing_bd",
      detail: "missing required 'bd' query parameter in d2core.com PoE2 planner URL",
    };
  }
  if (!VALID_BD_ID_RE.test(rawBd)) {
    return {
      status: "unsupported",
      reason: "d2core_invalid_bd",
      detail: `invalid d2core build id '${echoArg(rawBd)}'`,
    };
  }

  let variant: number | undefined;
  const rawVar = parsed.searchParams.get("var");
  if (rawVar !== null) {
    const trimmedVar = rawVar.trim();
    if (trimmedVar.length > 0) {
      if (!POSITIVE_INT_RE.test(trimmedVar)) {
        return {
          status: "unsupported",
          reason: "d2core_invalid_variant",
          detail: `invalid 1-based variant index 'var=${echoArg(trimmedVar)}'`,
        };
      }
      variant = Number.parseInt(trimmedVar, 10);
    }
  }

  const canonicalUrl =
    variant !== undefined
      ? `${D2CORE_CANONICAL_ORIGIN}/poe2/planner?bd=${rawBd}&var=${variant}`
      : `${D2CORE_CANONICAL_ORIGIN}/poe2/planner?bd=${rawBd}`;

  return {
    status: "valid",
    id: rawBd,
    ...(variant !== undefined ? { variant } : {}),
    canonicalUrl,
  };
}

export function isD2CoreUrl(raw: string): boolean {
  return classifyD2CoreUrl(raw) !== null;
}

function hasUnsafeMarkdownUrlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (
      ch <= 0x20 ||
      ch === 0x7f ||
      ch === 60 || // <
      ch === 62 || // >
      ch === 0x2028 ||
      ch === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validate and normalize an HTTP(S) URL for safe Markdown embedding (`[text](url)` / `![alt](src)`).
 * Rejects non-http(s) schemes, control/whitespace/`<`/`>` characters, and percent-encodes `(` / `)`.
 */
export function sanitizeSafeMarkdownHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || hasUnsafeMarkdownUrlChar(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const proto = parsed.protocol.toLowerCase();
  if ((proto !== "http:" && proto !== "https:") || parsed.hostname.length === 0) {
    return null;
  }
  const normalized = parsed.href.replaceAll("(", "%28").replaceAll(")", "%29");
  return hasUnsafeMarkdownUrlChar(normalized) ? null : normalized;
}

export function createD2CoreUnsupportedUrlError(
  rawUrl: string,
  unsupported: UnsupportedD2CoreUrl,
): AppError {
  const safeUrl = echoUrl(redactSecrets(rawUrl));
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `d2core URL '${safeUrl}' cannot be imported (${unsupported.detail}).`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Provide a valid PoE2 planner URL such as 'https://www.d2core.com/poe2/planner?bd=<id>'.",
      details: {
        reason: unsupported.reason,
        url: safeUrl,
        ...(unsupported.detectedGame !== undefined
          ? { detectedGame: unsupported.detectedGame }
          : {}),
      },
    },
  );
}
