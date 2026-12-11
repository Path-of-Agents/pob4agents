// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import { splitLeadingModTags } from "./stat_patterns.js";
import { stripWeGameRangeParens } from "./template_tokens.js";

const LEADING_INT_RE = /^\s*\+?(\d+)/;
const SHAMAN_PREFIX_RE = /^(?:羁绊|羈絆|Bonded)\s*[:：]\s*/i;
const PROGRESS_COUNTER_RE = /(?:BrokenFace|毁面首领|毀面首領|Broken Boss Faces)/i;

export function normExactWeGameKey(text: string): string {
  return text
    .replaceAll("Ⅰ", "I")
    .replaceAll("Ⅱ", "II")
    .replaceAll("Ⅲ", "III")
    .replaceAll("Ⅳ", "IV")
    .replaceAll("Ⅴ", "V")
    .trim();
}

export function normWeGameKey(text: string): string {
  return foldHan(normExactWeGameKey(text)).trim();
}

/**
 * Registers a CN/TW label into both exact (unfolded) and Han-folded lookup maps.
 * Exact keys always win for their script; in the folded fallback map, simplified keys
 * (`exactKey === foldedKey`) take precedence over traditional variants regardless of
 * UTF-16 iteration order.
 */
export function registerDualKeyZh(
  exactMap: Map<string, string>,
  foldedMap: Map<string, string>,
  rawZh: string,
  en: string,
): void {
  const exactKey = normExactWeGameKey(rawZh);
  const foldedKey = foldHan(exactKey).trim();
  if (exactKey.length === 0) {
    return;
  }
  exactMap.set(exactKey, en);
  if (!foldedMap.has(foldedKey) || exactKey === foldedKey) {
    foldedMap.set(foldedKey, en);
  }
}

export function cleanWeGameText(raw: string): string {
  if (raw.length === 0) {
    return "";
  }
  if (!raw.includes("[")) {
    return stripWeGameRangeParens(raw);
  }
  // Uses lastIndexOf("|") and unwraps `[|x] -> x` (deliberately distinct from core.stripRichLinks).
  const parts: string[] = [];
  let rest = raw;
  while (rest.length > 0) {
    const start = rest.indexOf("[");
    if (start < 0) {
      parts.push(rest);
      break;
    }
    parts.push(rest.slice(0, start));
    const end = rest.indexOf("]", start);
    if (end < 0) {
      parts.push(rest.slice(start));
      break;
    }
    const inner = rest.slice(start + 1, end);
    const barIdx = inner.lastIndexOf("|");
    parts.push(barIdx >= 0 ? inner.slice(barIdx + 1) : inner);
    rest = rest.slice(end + 1);
  }
  return stripWeGameRangeParens(parts.join(""));
}

export function hasShamanBondedMarker(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.includes("ShamanOnlyMods")) {
    return true;
  }
  const { body } = splitLeadingModTags(trimmed);
  const cleaned = cleanWeGameText(body);
  return SHAMAN_PREFIX_RE.test(cleaned) || cleaned.startsWith("羁绊") || cleaned.startsWith("羈絆");
}

export function stripShamanBondedPrefix(cleaned: string): string {
  return cleaned.trim().replace(SHAMAN_PREFIX_RE, "");
}

export function isProgressCounterStat(raw: string): boolean {
  return PROGRESS_COUNTER_RE.test(raw);
}

export function parseLeadingInt(raw: string | null | undefined): number | null {
  if (raw === undefined || raw === null || raw.length === 0) {
    return null;
  }
  const m = LEADING_INT_RE.exec(raw.trim());
  return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : null;
}

export function normalizeStatMultiline(raw: string): string {
  if (!raw.includes("\r") && !raw.includes("\n")) {
    return raw;
  }
  return raw
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0)
    .join("\n");
}

export function countLineBreaks(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      n += 1;
    }
  }
  return n;
}

export function isBrokenTruncatedStat(zhCleaned: string, enCleaned: string): boolean {
  if (zhCleaned.length === 0 || enCleaned.length === 0 || zhCleaned === "范围内的天赋可以在") {
    return true;
  }
  const zhLines = countLineBreaks(zhCleaned) + 1;
  const enLines = countLineBreaks(enCleaned) + 1;
  return zhLines > 3 || enLines > 4;
}
