// SPDX-License-Identifier: GPL-3.0-only
import type { HanScriptSets } from "@pob4agents/core";
import { hasStrictTraditionalHan } from "../common/han_script.js";

/**
 * High-risk Taiwanese-only terms forbidden in zh-CN output catalogs (split literals so the
 * source-level TW-leak scanner never self-matches on this gate definition).
 */
export const ATLAS_TW_BLACKLIST: readonly string[] = (
  [
    ["之", "兆"],
    ["破", "裂石"],
    ["裂痕", "精髓"],
    ["曝", "曬"],
    ["撲", "殺"],
    ["削切", "预兆"],
    ["削切", "預兆"],
    ["屍體", "爆破"],
    ["废", "亵渎"],
    ["廢", "褻瀆"],
  ] as const
).map(([a, b]) => `${a}${b}`);

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
};

const MAX_UNICODE_CODEPOINT = 0x10ffff;

export function decodeHtmlEntitiesSafe(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z0-9#]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const cp = Number.parseInt(body.slice(2), 16);
      if (Number.isInteger(cp) && cp > 0 && cp <= MAX_UNICODE_CODEPOINT) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const cp = Number.parseInt(body.slice(1), 10);
      if (Number.isInteger(cp) && cp > 0 && cp <= MAX_UNICODE_CODEPOINT) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    return Object.hasOwn(NAMED_HTML_ENTITIES, body) ? (NAMED_HTML_ENTITIES[body] ?? full) : full;
  });
}

/**
 * Normalize poe2db tree/master stat line:
 * - Convert `<br>` / `<br/>` to newline separators
 * - Strip HTML tags (`<span class="mod-value">...</span>`, keyword tooltips)
 * - Decode HTML entities
 * - Convert `[Keyword|Display Text]` -> `Display Text` and `[Keyword]` -> `Keyword`
 * - Collapse redundant whitespace
 */
export function cleanPoe2dbStatText(raw: string): string {
  const withBreaks = raw.replace(/<br\s*\/?>/gi, "\n");
  const strippedHtml = withBreaks.replace(/<[^>]+>/g, "");
  const decoded = decodeHtmlEntitiesSafe(strippedHtml);
  const unwrapped = decoded
    .replace(/\[([^\]|]+)\|([^\]]+)\]/g, "$2")
    .replace(/\[([^\]]+)\]/g, "$1");
  return unwrapped
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join(" / ");
}

export function cleanPoe2dbStatList(rawStats: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of rawStats) {
    const cleaned = cleanPoe2dbStatText(raw);
    if (cleaned.length > 0) {
      out.push(cleaned);
    }
  }
  return out;
}

export function hasAtlasTwBlacklist(text: string): boolean {
  for (const term of ATLAS_TW_BLACKLIST) {
    if (text.includes(term)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` iff `text` is clean official zh-CN (no strict-Traditional Han characters
 * and no high-risk Taiwanese blacklist terms).
 */
export function isPureOfficialCn(text: string, scriptSets: HanScriptSets): boolean {
  if (text.length === 0) {
    return true;
  }
  if (hasStrictTraditionalHan(text, scriptSets)) {
    return false;
  }
  if (hasAtlasTwBlacklist(text)) {
    return false;
  }
  return true;
}

/**
 * Sanitize an optional CN string: returns `""` if blank or contaminated by Traditional Han
 * or TW-only blacklist terms (strictly forbidding silent TW fallback).
 */
export function sanitizeOfficialCn(raw: string | undefined, scriptSets: HanScriptSets): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    return "";
  }
  return isPureOfficialCn(trimmed, scriptSets) ? trimmed : "";
}

/**
 * Extract the official Simplified Chinese node name from a `poe2db.tw/cn/<Slug>` HTML page.
 * Returns `""` on missing/English/contaminated titles.
 */
export function extractPoe2dbCnTitle(
  html: string,
  expectedEnName: string,
  scriptSets: HanScriptSets,
): string {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch?.[1] === undefined) {
    return "";
  }
  const decoded = decodeHtmlEntitiesSafe(titleMatch[1]).trim();
  const dashIdx = decoded.indexOf(" - ");
  const candidate = (dashIdx > 0 ? decoded.slice(0, dashIdx) : decoded).trim();
  if (
    candidate.length === 0 ||
    candidate.toLowerCase() === expectedEnName.trim().toLowerCase() ||
    !/[\u4e00-\u9fff]/.test(candidate)
  ) {
    return "";
  }
  return sanitizeOfficialCn(candidate, scriptSets);
}

export function toPoe2dbSlug(enName: string): string {
  return enName.trim().replaceAll("'", "").replaceAll("’", "").replace(/\s+/g, "_");
}
