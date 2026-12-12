// SPDX-License-Identifier: GPL-3.0-only
import { DNT_ITEM_RE } from "../guards.js";

export type Poe2dbEntityKind = "gem" | "augment" | "passive" | "unique";

const CJK_CHAR_RE = /[\u3400-\u9fff]/;
const DNT_PREFIX_RE = /(?:^|[^A-Za-z0-9])DNT_/i;
const MAX_ZH_NAME_LENGTH = 120;

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

const ENTITY_CLASS_PATTERNS: Readonly<Record<Poe2dbEntityKind, RegExp>> = {
  gem: /\b(?:gemitem|gem_red|gem_green|gem_blue|gem_white)\b/i,
  augment: /\b(?:SoulCore|whiteitem|item_currency)\b/i,
  passive: /\bPassiveSkills\b/i,
  unique: /\bUniqueItem\b/i,
};

const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

/**
 * Sanitizes untrusted text/URLs before embedding in error messages:
 * breaks line separators and bounds length.
 */
export function sanitizeDiagnosticText(raw: string, maxChars = 160): string {
  const flat = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars - 3)}...`;
}

/**
 * Safely decodes HTML entities including decimal (`&#39;`) and hex (`&#x27;`) codepoints.
 * Out-of-range or surrogate numeric entities (e.g. `&#99999999;`) are left untouched instead
 * of throwing a `RangeError` in `String.fromCodePoint`.
 */
export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw.replace(
    /&(?:#([0-9]{1,8})|#[xX]([0-9a-fA-F]{1,8})|([A-Za-z]{2,8}));/g,
    (full, dec, hex, named) => {
      if (typeof dec === "string") {
        const code = Number.parseInt(dec, 10);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          (code < 0xd800 || code > 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return full;
      }
      if (typeof hex === "string") {
        const code = Number.parseInt(hex, 16);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          (code < 0xd800 || code > 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return full;
      }
      if (typeof named === "string") {
        return NAMED_HTML_ENTITIES.get(named.toLowerCase()) ?? full;
      }
      return full;
    },
  );
}

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes either a PoE2 English entity name (`Gladiator's Prowess`, `Morrigan's Insight`)
 * or a `poe2db.tw` href slug (`/cn/Gladiators_Prowess`, `/cn/M%C3%B3rrigans_Insight`) into
 * a canonical ASCII lowercase lookup key.
 */
export function normalizePoe2dbSlugKey(raw: string): string {
  let decoded = raw;
  if (raw.includes("%")) {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
  }
  return decoded
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^\/?(?:cn|tw|us|kr|ru|jp|fr|de|th|pt|sp|tr)\//i, "")
    .replace(/[’']/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

/**
 * Validates that an extracted PoE2DB Chinese display name is a genuine CJK translation
 * rather than English fallback, `[DNT]`/`DNT_` internal text, or malformed markup.
 */
export function isValidPoe2dbZhName(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ZH_NAME_LENGTH) {
    return false;
  }
  if (hasControlChar(trimmed)) {
    return false;
  }
  if (trimmed.includes("<") || trimmed.includes(">")) {
    return false;
  }
  if (DNT_ITEM_RE.test(trimmed) || DNT_PREFIX_RE.test(trimmed)) {
    return false;
  }
  return CJK_CHAR_RE.test(trimmed);
}

function isSkippableHref(href: string): boolean {
  if (
    href.length === 0 ||
    href.startsWith("#") ||
    href.startsWith("?") ||
    href.startsWith("http://") ||
    href.startsWith("https://") ||
    href.startsWith("//") ||
    href.startsWith("javascript:")
  ) {
    return true;
  }
  return DNT_ITEM_RE.test(href) || DNT_PREFIX_RE.test(href);
}

/**
 * Extracts `canonicalSlugKey -> localizedZhName` pairs from a `poe2db.tw/{cn,tw}/...`
 * category HTML page using strict CSS class filtering and `Map` storage (prototype-chain immune).
 */
export function extractPoe2dbEntityMap(
  html: string,
  kind: Poe2dbEntityKind,
): ReadonlyMap<string, string> {
  const classRe = ENTITY_CLASS_PATTERNS[kind];
  const result = new Map<string, string>();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null = anchorRe.exec(html);

  while (match !== null) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    match = anchorRe.exec(html);

    if (inner.includes("<img")) {
      continue;
    }
    const classMatch = /\bclass\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const classValue = classMatch?.[1] ?? classMatch?.[2] ?? "";
    if (!classRe.test(classValue)) {
      continue;
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
    if (isSkippableHref(href)) {
      continue;
    }

    let candidateText: string;
    if (kind === "unique") {
      const uniqueNameMatch =
        /<span\b[^>]*class\s*=\s*(?:"[^"]*\buniqueName\b[^"]*"|'[^']*\buniqueName\b[^']*')[^>]*>([\s\S]*?)<\/span>/i.exec(
          inner,
        );
      candidateText =
        uniqueNameMatch?.[1] !== undefined
          ? stripHtmlTags(uniqueNameMatch[1])
          : stripHtmlTags(inner);
    } else {
      candidateText = stripHtmlTags(inner);
    }

    if (!isValidPoe2dbZhName(candidateText)) {
      continue;
    }
    const slugKey = normalizePoe2dbSlugKey(href);
    if (slugKey.length === 0 || result.has(slugKey)) {
      continue;
    }
    result.set(slugKey, candidateText);
  }

  return result;
}

/**
 * Extracts the localized item/keystone title from a single `poe2db.tw/cn/<Slug>` page
 * (`<div class="itemName ..."><span class="lc">...</span></div>`).
 */
export function extractPoe2dbSingleItemTitleZh(html: string): string | null {
  const blockRe =
    /<div\b[^>]*class\s*=\s*(?:"[^"]*\bitemName\b[^"]*"|'[^']*\bitemName\b[^']*')[^>]*>([\s\S]*?)<\/div>/gi;
  let blockMatch: RegExpExecArray | null = blockRe.exec(html);
  while (blockMatch !== null) {
    const body = blockMatch[1] ?? "";
    blockMatch = blockRe.exec(html);
    const lcMatch =
      /<span\b[^>]*class\s*=\s*(?:"[^"]*\blc\b[^"]*"|'[^']*\blc\b[^']*')[^>]*>([\s\S]*?)<\/span>/i.exec(
        body,
      );
    const text = lcMatch?.[1] !== undefined ? stripHtmlTags(lcMatch[1]) : stripHtmlTags(body);
    if (isValidPoe2dbZhName(text)) {
      return text;
    }
  }
  return null;
}

/**
 * HTML completeness sentinel: fails closed when upstream returns a stub, error, or anti-bot
 * shell with fewer parsed entities than expected.
 */
export function assertMinimumEntries(
  map: ReadonlyMap<string, string>,
  minEntries: number,
  label: string,
): void {
  if (map.size < minEntries) {
    throw new Error(
      `PoE2DB HTML completeness sentinel tripped for '${sanitizeDiagnosticText(label, 80)}': parsed ${map.size} entries, expected >= ${minEntries}.`,
    );
  }
}

/**
 * Merges multiple `Map<string, string>` tables in priority order (first non-empty entry wins).
 */
export function mergeEntityMaps(
  ...maps: readonly ReadonlyMap<string, string>[]
): ReadonlyMap<string, string> {
  const merged = new Map<string, string>();
  for (const map of maps) {
    for (const [key, value] of map) {
      if (!merged.has(key)) {
        merged.set(key, value);
      }
    }
  }
  return merged;
}
