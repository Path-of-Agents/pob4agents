// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, HAS_CJK_RE, toAsciiLower } from "@pob4agents/core";
import { findXmlOpenTagEnd } from "@pob4agents/game-data";

export const UNPARSED_FLOOR_MOD_TAG = "[UNPARSED-MOD-MAY-AFFECT-FLOOR]" as const;

const FLOOR_AFFECTING_KEYWORDS: readonly string[] = ["精魂", "抗性", "保留", "属性"];
const MAX_CITED_MOD_CHARS = 160;
const NO_CN_MARKER = "NO_CN";

const ITEM_FOOTER_LINES: ReadonlySet<string> = new Set([
  "corrupted",
  "mirrored",
  "sanctified",
  "twice corrupted",
  "unidentified",
]);

const ITEM_HEADER_PREFIXES: readonly string[] = [
  "rarity:",
  "item level:",
  "levelreq:",
  "quality:",
  "armour:",
  "evasion:",
  "energy shield:",
  "ward:",
  "spirit:",
  "sockets:",
  "rune:",
  "radius:",
  "charm slots:",
  "unique id:",
  "variant:",
  "selected variant:",
  "has alt variant:",
  "selected alt variant:",
  "has alt variant two:",
  "selected alt variant two:",
  "league:",
  "crafted:",
  "prefix:",
  "suffix:",
  "catalyst:",
  "catalystquality:",
  "implicits:",
  "item class:",
  "requirements:",
];

function stripLeadingPobModTags(raw: string): string {
  let s = raw.trim();
  while (s.startsWith("{")) {
    const close = s.indexOf("}");
    if (close < 0) {
      break;
    }
    s = s.slice(close + 1).trimStart();
  }
  return s;
}

function sanitizeCitedLine(raw: string): string {
  const flat = stripLeadingPobModTags(raw)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim();
  if (flat.length <= MAX_CITED_MOD_CHARS) {
    return flat;
  }
  return `${flat.slice(0, MAX_CITED_MOD_CHARS - 3)}...`;
}

export function matchFloorAffectingCnKeywords(rawLine: string): readonly string[] {
  const cleaned = rawLine.trim();
  if (cleaned.length === 0) {
    return [];
  }
  const hasCjk = HAS_CJK_RE.test(cleaned);
  const hasNoCn = cleaned.includes(NO_CN_MARKER);
  if (!hasCjk && !hasNoCn) {
    return [];
  }
  const folded = foldHan(cleaned);
  const matched: string[] = [];
  for (const kw of FLOOR_AFFECTING_KEYWORDS) {
    if (folded.includes(kw)) {
      matched.push(kw);
    }
  }
  return matched;
}

/**
 * Build a structured `[UNPARSED-MOD-MAY-AFFECT-FLOOR]` warning when an unparsed or `NO_CN`
 * Chinese item modifier line contains a floor-affecting keyword (`精魂`/`抗性`/`保留`/`属性`).
 */
export function buildUnparsedCnFloorModWarning(rawLine: string): string | null {
  const keywords = matchFloorAffectingCnKeywords(rawLine);
  if (keywords.length === 0) {
    return null;
  }
  const cited = sanitizeCitedLine(rawLine);
  return `${UNPARSED_FLOOR_MOD_TAG} Unparsed Chinese mod line (${keywords.join("/")}) may affect Spirit/Resistance/Reservation/Attribute floor: ${cited}`;
}

function isItemHeaderLine(line: string): boolean {
  const low = line.toLowerCase();
  for (const prefix of ITEM_HEADER_PREFIXES) {
    if (low.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function isLikelyFlavorLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return true;
  }
  // Flavor text lines are commonly wrapped in Chinese/ASCII quotation marks and lack numeric/mod syntax.
  if (
    (trimmed.startsWith("「") && trimmed.endsWith("」")) ||
    (trimmed.startsWith("“") && trimmed.endsWith("”")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return true;
  }
  return false;
}

function extractRarityHeaderValue(line: string): string | null {
  const norm = line.replace(/：/g, ":").trim();
  const colonIdx = norm.indexOf(":");
  if (colonIdx < 0) {
    return null;
  }
  const keyCompact = norm.slice(0, colonIdx).replace(/\s+/g, "").toLowerCase();
  if (keyCompact === "rarity" || keyCompact === "稀有度") {
    return norm
      .slice(colonIdx + 1)
      .trim()
      .toUpperCase();
  }
  return null;
}

function isItemClassLine(line: string): boolean {
  const norm = line.replace(/：/g, ":").trim().toLowerCase();
  return (
    norm.startsWith("item class:") ||
    norm.startsWith("物品类别:") ||
    norm.startsWith("物品類別:") ||
    norm.startsWith("物品种类:") ||
    norm.startsWith("物品種類:")
  );
}

function extractModLinesFromItemBody(body: string): readonly string[] {
  const lines = body
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  if (lines.length === 0) {
    return [];
  }
  const implicitsIdx = lines.findIndex((ln) => ln.toLowerCase().startsWith("implicits:"));
  const modLines: string[] = [];
  if (implicitsIdx >= 0) {
    for (let i = implicitsIdx + 1; i < lines.length; i += 1) {
      const ln = lines[i];
      if (ln === undefined) continue;
      if (ITEM_FOOTER_LINES.has(ln.toLowerCase()) || isItemHeaderLine(ln)) {
        continue;
      }
      if (!isLikelyFlavorLine(ln)) {
        modLines.push(ln);
      }
    }
    return modLines;
  }

  // Fallback for minimal `<Item>` blocks lacking an `Implicits:` line: skip optional
  // `Item Class:` / `物品类别:` header, then locate `Rarity:` / `稀有度:` and skip name/base lines.
  let idx = 0;
  while (idx < lines.length && isItemClassLine(lines[idx] ?? "")) {
    idx += 1;
  }
  const rarityVal = extractRarityHeaderValue(lines[idx] ?? "");
  if (rarityVal !== null) {
    const isTwoLine =
      rarityVal === "RARE" ||
      rarityVal === "UNIQUE" ||
      rarityVal === "稀有" ||
      rarityVal === "传奇" ||
      rarityVal === "傳奇";
    idx += isTwoLine ? 3 : 2;
  }
  for (; idx < lines.length; idx += 1) {
    const ln = lines[idx];
    if (ln === undefined) continue;
    if (
      ITEM_FOOTER_LINES.has(ln.toLowerCase()) ||
      isItemHeaderLine(ln) ||
      isItemClassLine(ln) ||
      extractRarityHeaderValue(ln) !== null
    ) {
      continue;
    }
    if (!isLikelyFlavorLine(ln)) {
      modLines.push(ln);
    }
  }
  return modLines;
}

/**
 * Linear-time (`O(n)`) scanner over `<Item>...</Item>` blocks in imported `<PathOfBuilding2>` XML
 * to flag unparsed Chinese mod lines containing floor-affecting keywords (`精魂`/`抗性`/`保留`/`属性`).
 */
export function scanXmlUnparsedCnFloorModWarnings(xml: string): readonly string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const lower = toAsciiLower(xml);
  let pos = 0;
  while (pos < lower.length) {
    const openStart = lower.indexOf("<item", pos);
    if (openStart < 0) {
      break;
    }
    const afterTag = lower.charCodeAt(openStart + 5);
    const isItemTag =
      afterTag === 62 || // '>'
      afterTag === 32 || // ' '
      afterTag === 9 || // '\t'
      afterTag === 10 || // '\n'
      afterTag === 13; // '\r'
    if (!isItemTag) {
      pos = openStart + 5;
      continue;
    }
    const tagEnd = findXmlOpenTagEnd(xml, openStart);
    if (tagEnd < 0) {
      break;
    }
    if (xml.charCodeAt(tagEnd - 2) === 47) {
      // Self-closing `<Item .../>`
      pos = tagEnd;
      continue;
    }
    const closeStart = lower.indexOf("</item>", tagEnd);
    if (closeStart < 0) {
      break;
    }
    const body = xml.slice(tagEnd, closeStart);
    if (HAS_CJK_RE.test(body) || body.includes(NO_CN_MARKER)) {
      for (const modLine of extractModLinesFromItemBody(body)) {
        const warn = buildUnparsedCnFloorModWarning(modLine);
        if (warn !== null && !seen.has(warn)) {
          seen.add(warn);
          warnings.push(warn);
        }
      }
    }
    pos = closeStart + 7;
  }
  return warnings;
}
