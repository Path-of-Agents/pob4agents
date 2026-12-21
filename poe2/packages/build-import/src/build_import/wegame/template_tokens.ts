// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, normalizeZhPunct, stripRichLinks } from "@pob4agents/core";

/** The CN local-mod prefixes WeGame stat lines carry (the oracle's `_LOCAL_PREFIX_RE`). */
export const LOCAL_PREFIX_RE = /^(?:该装备的|此物品的|此装备的|该物品的)/;

const RANGE_SEPARATORS = "-–~至到";

/**
 * Explicit set of Timeless Jewel conqueror variant-range parentheticals from
 * `Data/poe2/{zh-rCN,zh-rTW}/stats.json`. Kept narrow so semantic parentheticals
 * such as `(Two-Handed Weapons)`, `（极小-巨大环形范围）`, and `（幻化武器-幽狼）`
 * are preserved intact.
 */
const KNOWN_ZH_VARIANT_RANGES: ReadonlySet<string> = new Set([
  "阿华纳-夏巴夸亚",
  "阿呼阿娜-赛巴昆",
  "阿克雅-拉凯尔塔",
  "艾古亚-莱基亚塔",
  "安赛娜丝-娜斯玛",
  "安赛娜丝-纳西玛",
  "神主阿瓦留斯-玛萨留斯",
  "伊尔莉斯-玛萨里欧斯",
  "卡迪罗-维多里奥",
  "卡迪罗-维多利奥",
  "沃拉娜-欧罗什",
  "沃拉娜-奥尔罗斯",
  "阿曼娜姆-乌拉曼",
  "阿姆纳姆-乌拉曼",
]);

const KNOWN_EN_VARIANT_RANGES: ReadonlySet<string> = new Set([
  "ahuana-xibaqua",
  "akoya-rakiata",
  "asenath-nasima",
  "avarius-maxarius",
  "cadiro-victario",
  "vorana-olroth",
  "amanamu-ulaman",
]);

export type SignKind = "" | "+" | "-";

export interface ParsedNumberVal {
  readonly sign: SignKind;
  readonly unsigned: string;
  readonly signed: string;
}

export type TemplateToken =
  | { readonly kind: "slot"; readonly slotIndex: number; readonly sign: SignKind }
  | { readonly kind: "hash"; readonly sign: SignKind }
  | { readonly kind: "literal"; readonly value: string; readonly sign: SignKind };

export interface TokenizedStat {
  readonly unsignedPat: string;
  readonly signedPat: string;
  readonly tokens: readonly TemplateToken[];
  readonly vals: readonly ParsedNumberVal[];
}

export interface SplitTagsResult {
  readonly tags: string;
  readonly body: string;
}

export function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isHorizontalWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\u00a0" || ch === "\u3000";
}

function isWhitespace(ch: string): boolean {
  return ch === "\n" || isHorizontalWhitespace(ch);
}

function scanUnsignedNumberEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
    i += 1;
  }
  if (i === start) {
    return start;
  }
  if (i + 1 < text.length && text.charCodeAt(i) === 46 && isAsciiDigit(text.charCodeAt(i + 1))) {
    i += 1;
    while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
    }
  }
  return i;
}

interface CloseCursor {
  nextClose: number;
}

function scanSlotEndLinear(
  text: string,
  start: number,
  cursor: CloseCursor,
): { readonly end: number; readonly index: number } | null {
  if (text.charCodeAt(start) !== 123) {
    return null;
  }
  let i = start + 1;
  const numStart = i;
  while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
    i += 1;
  }
  if (i === numStart || i >= text.length) {
    return null;
  }
  const index = Number.parseInt(text.slice(numStart, i), 10);
  const sep = text.charCodeAt(i);
  if (sep === 125) {
    return { end: i + 1, index };
  }
  if (sep === 58) {
    if (cursor.nextClose !== -2 && cursor.nextClose <= i) {
      const found = text.indexOf("}", i + 1);
      cursor.nextClose = found === -1 ? -2 : found;
    }
    if (cursor.nextClose > i) {
      return { end: cursor.nextClose + 1, index };
    }
  }
  return null;
}

/** Linear O(N) check whether `text` contains any `{N}` or `{N:fmt}` placeholder. */
export function hasIndexedSlot(text: string): boolean {
  if (!text.includes("{")) {
    return false;
  }
  const cursor: CloseCursor = { nextClose: -1 };
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 123 && scanSlotEndLinear(text, i, cursor) !== null) {
      return true;
    }
  }
  return false;
}

/** Linear O(N) extraction of all `{N}` / `{N:fmt}` slot indices in `text`. */
export function extractIndexedSlotIndices(text: string): readonly number[] {
  if (!text.includes("{")) {
    return [];
  }
  const out: number[] = [];
  const cursor: CloseCursor = { nextClose: -1 };
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 123) {
      const slot = scanSlotEndLinear(text, i, cursor);
      if (slot !== null) {
        out.push(slot.index);
        i = slot.end;
        continue;
      }
    }
    i += 1;
  }
  return out;
}

/** Linear O(N) replacement of every `{N}` / `{N:fmt}` placeholder in `text`. */
export function replaceIndexedSlots(
  text: string,
  replacer: (slotIndex: number, offset: number) => string,
): string {
  if (!text.includes("{")) {
    return text;
  }
  let out = "";
  let last = 0;
  const cursor: CloseCursor = { nextClose: -1 };
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 123) {
      const slot = scanSlotEndLinear(text, i, cursor);
      if (slot !== null) {
        out += text.slice(last, i) + replacer(slot.index, i);
        i = slot.end;
        last = i;
        continue;
      }
    }
    i += 1;
  }
  return last === 0 ? text : out + text.slice(last);
}

function startsTokenAt(
  text: string,
  pos: number,
  isTemplate: boolean,
  cursor: CloseCursor,
): boolean {
  if (pos >= text.length) {
    return false;
  }
  const ch = text.charCodeAt(pos);
  if (isAsciiDigit(ch)) {
    return true;
  }
  if (isTemplate) {
    if (ch === 35) {
      return true;
    }
    if (ch === 123 && scanSlotEndLinear(text, pos, cursor) !== null) {
      return true;
    }
  }
  return false;
}

function isNumericRollRange(inner: string): boolean {
  const s = inner.trim();
  if (s.length < 3) {
    return false;
  }
  let i = 0;
  if (s.charAt(i) === "+" || s.charAt(i) === "-") {
    i += 1;
  }
  const aEnd = scanUnsignedNumberEnd(s, i);
  if (aEnd === i) {
    return false;
  }
  i = aEnd;
  if (s.charAt(i) === "%" || s.charAt(i) === "％") {
    i += 1;
  }
  while (i < s.length && isWhitespace(s.charAt(i))) {
    i += 1;
  }
  const sep = s.charAt(i);
  if (sep !== "-" && sep !== "–" && sep !== "~") {
    return false;
  }
  i += 1;
  while (i < s.length && isWhitespace(s.charAt(i))) {
    i += 1;
  }
  if (s.charAt(i) === "+" || s.charAt(i) === "-") {
    i += 1;
  }
  const bEnd = scanUnsignedNumberEnd(s, i);
  if (bEnd === i) {
    return false;
  }
  i = bEnd;
  if (s.charAt(i) === "%" || s.charAt(i) === "％") {
    i += 1;
  }
  return i === s.length;
}

function trimTrailingSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && isWhitespace(text.charAt(end - 1))) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

function normalizeZhVariantInner(inner: string): string {
  const folded = foldHan(inner);
  let out = "";
  for (let i = 0; i < folded.length; i += 1) {
    const ch = folded.charAt(i);
    if (isWhitespace(ch)) {
      continue;
    }
    out += ch === "–" ? "-" : ch;
  }
  return out;
}

function stripParensLinear(
  text: string,
  shouldStrip: (inner: string, isFullWidth: boolean, precededBySpace: boolean) => boolean,
): string {
  if (!text.includes("(") && !text.includes("（")) {
    return text.trim();
  }
  let out = "";
  let cursor = 0;
  let nextHalfClose = -1;
  let nextFullClose = -1;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const code = text.charCodeAt(i);
    if (code !== 40 && code !== 0xff08) {
      i += 1;
      continue;
    }
    const isFull = code === 0xff08;
    let close: number;
    if (isFull) {
      if (nextFullClose !== -2 && nextFullClose <= i) {
        const found = text.indexOf("）", i + 1);
        nextFullClose = found === -1 ? -2 : found;
      }
      close = nextFullClose;
    } else {
      if (nextHalfClose !== -2 && nextHalfClose <= i) {
        const found = text.indexOf(")", i + 1);
        nextHalfClose = found === -1 ? -2 : found;
      }
      close = nextHalfClose;
    }
    if (close <= i) {
      i += 1;
      continue;
    }
    const inner = text.slice(i + 1, close);
    const precededBySpace = i > 0 && text.charCodeAt(i - 1) === 32;
    if (
      !inner.includes("(") &&
      !inner.includes("（") &&
      shouldStrip(inner, isFull, precededBySpace)
    ) {
      const before = text.slice(cursor, i);
      out = out.length === 0 ? trimTrailingSpaces(before) : trimTrailingSpaces(out + before);
      cursor = close + 1;
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return (cursor === 0 ? text : out + text.slice(cursor)).trim();
}

/**
 * Linear O(N) stripper for GGG numeric roll-range parentheses ` (10-20)` / `（100-8000）`
 * and known GGG variant-range annotations (e.g. `（阿曼娜姆-乌拉曼）`, `（沃拉娜-欧罗什）`)
 * without touching meaningful parentheticals like `（火焰词缀）`, `(local)`, or `(Two-Handed Weapons)`.
 */
export function stripWeGameRangeParens(text: string): string {
  if (text.length === 0) {
    return "";
  }
  return stripParensLinear(text, (inner, isFull, precededBySpace) => {
    if (isNumericRollRange(inner)) {
      return isFull || precededBySpace;
    }
    return KNOWN_ZH_VARIANT_RANGES.has(normalizeZhVariantInner(inner));
  });
}

/**
 * Clean English template text from `stats.json` by unwrapping `[Key|Display]` rich links
 * and stripping known GGG variant-range annotations like `(Amanamu-Ulaman)` / `(Vorana-Olroth)`
 * without touching legitimate modifiers such as `(Two-Handed Weapons)`.
 */
export function stripEnRangeParens(text: string): string {
  if (text.length === 0) {
    return "";
  }
  const unlinked = stripRichLinks(text);
  return stripParensLinear(unlinked, (inner, isFull) => {
    if (isFull) {
      return false;
    }
    return KNOWN_EN_VARIANT_RANGES.has(inner.trim().toLowerCase());
  });
}

/**
 * Strip leading PoB2 modifier tags (e.g. `{enchant}{rune}`, `{crafted}`, `{ corrupt }`)
 * so CN normalization and template matching operate on the inner stat text.
 */
export function splitLeadingModTags(raw: string): SplitTagsResult {
  const trimmed = raw.trim();
  let pos = 0;
  while (pos < trimmed.length && trimmed.charCodeAt(pos) === 123) {
    const close = trimmed.indexOf("}", pos + 1);
    if (close <= pos + 1) {
      break;
    }
    const nestedOpen = trimmed.indexOf("{", pos + 1);
    if (nestedOpen !== -1 && nestedOpen < close) {
      break;
    }
    pos = close + 1;
  }
  if (pos > 0) {
    return { tags: trimmed.slice(0, pos), body: trimmed.slice(pos).trim() };
  }
  return { tags: "", body: trimmed };
}

export function signVal(val: string): string {
  return val.startsWith("+") || val.startsWith("-") ? val : `+${val}`;
}

export function stripDupSign(tmpl: string): string {
  return tmpl
    .replaceAll("++", "+")
    .replaceAll("+-", "-")
    .replaceAll("-+", "-")
    .replaceAll("--", "-");
}

const EMPTY_TOKENS: readonly TemplateToken[] = [];
const EMPTY_VALS: readonly ParsedNumberVal[] = [];

function cleanMarkupForPattern(raw: string): string {
  if (!raw.includes("[") && !raw.includes("(") && !raw.includes("（")) {
    return raw;
  }
  const unlinked = raw.includes("[") ? stripRichLinks(raw) : raw;
  return stripWeGameRangeParens(unlinked);
}

function hasAnyDigitOrPlaceholder(text: string, isTemplate: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isAsciiDigit(code)) {
      return true;
    }
    if (isTemplate && (code === 123 || code === 35)) {
      return true;
    }
  }
  return false;
}

/**
 * Linear-time tokenizer separating range separators from unary `+`/`-` polarity
 * and separating literal numbers from `{N}` slots / `#` placeholders.
 */
export function tokenizeStatText(
  raw: string,
  isTemplate: boolean,
  preCleaned = false,
): TokenizedStat {
  const source = preCleaned ? raw : cleanMarkupForPattern(raw);
  const folded = foldHan(source).replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
  if (!hasAnyDigitOrPlaceholder(folded, isTemplate)) {
    let compact = "";
    for (let i = 0; i < folded.length; i += 1) {
      const ch = folded.charAt(i);
      if (ch === "\n") {
        if (compact.length > 0 && !compact.endsWith("\n")) {
          compact += "\n";
        }
      } else if (!isHorizontalWhitespace(ch)) {
        compact += ch;
      }
    }
    const pat = normalizeZhPunct(compact.toLowerCase());
    return {
      unsignedPat: pat,
      signedPat: pat,
      tokens: EMPTY_TOKENS,
      vals: EMPTY_VALS,
    };
  }
  const tokens: TemplateToken[] = [];
  const vals: ParsedNumberVal[] = [];
  const closeCursor: CloseCursor = { nextClose: -1 };
  let unsignedOut = "";
  let signedOut = "";
  let i = 0;
  let lastWasNumeric = false;
  const len = folded.length;

  while (i < len) {
    const ch = folded.charAt(i);
    if (ch === "\n") {
      if (unsignedOut.length > 0 && !unsignedOut.endsWith("\n")) {
        unsignedOut += "\n";
        signedOut += "\n";
      }
      lastWasNumeric = false;
      i += 1;
      continue;
    }
    if (isHorizontalWhitespace(ch)) {
      i += 1;
      continue;
    }

    if (lastWasNumeric && RANGE_SEPARATORS.includes(ch)) {
      let next = i + 1;
      while (next < len && isWhitespace(folded.charAt(next))) {
        next += 1;
      }
      let probe = next;
      if (probe < len && (folded.charAt(probe) === "+" || folded.charAt(probe) === "-")) {
        probe += 1;
        while (probe < len && isWhitespace(folded.charAt(probe))) {
          probe += 1;
        }
      }
      if (startsTokenAt(folded, probe, isTemplate, closeCursor)) {
        unsignedOut += "-";
        signedOut += "-";
        i = next;
        lastWasNumeric = false;
        continue;
      }
    }

    let sign: SignKind = "";
    let tokenStart = i;
    if (!lastWasNumeric && (ch === "+" || ch === "-")) {
      let probe = i + 1;
      while (probe < len && isWhitespace(folded.charAt(probe))) {
        probe += 1;
      }
      if (startsTokenAt(folded, probe, isTemplate, closeCursor)) {
        sign = ch === "+" ? "+" : "-";
        tokenStart = probe;
      }
    }

    if (isTemplate && folded.charCodeAt(tokenStart) === 123) {
      const slot = scanSlotEndLinear(folded, tokenStart, closeCursor);
      if (slot !== null) {
        tokens.push({ kind: "slot", slotIndex: slot.index, sign });
        unsignedOut += "#";
        signedOut += `${sign}#`;
        i = slot.end;
        lastWasNumeric = true;
        continue;
      }
    }

    if (isTemplate && folded.charCodeAt(tokenStart) === 35) {
      tokens.push({ kind: "hash", sign });
      unsignedOut += "#";
      signedOut += `${sign}#`;
      i = tokenStart + 1;
      lastWasNumeric = true;
      continue;
    }

    if (tokenStart < len && isAsciiDigit(folded.charCodeAt(tokenStart))) {
      const end = scanUnsignedNumberEnd(folded, tokenStart);
      const numStr = folded.slice(tokenStart, end);
      const signedStr = sign.length > 0 ? `${sign}${numStr}` : numStr;
      tokens.push({ kind: "literal", value: numStr, sign });
      vals.push({ sign, unsigned: numStr, signed: signedStr });
      unsignedOut += "#";
      signedOut += `${sign}#`;
      i = end;
      lastWasNumeric = true;
      continue;
    }

    unsignedOut += ch;
    signedOut += ch;
    lastWasNumeric = ch === "%" || ch === "％" ? lastWasNumeric : false;
    i += 1;
  }

  return {
    unsignedPat: normalizeZhPunct(unsignedOut.toLowerCase()),
    signedPat: normalizeZhPunct(signedOut.toLowerCase()),
    tokens,
    vals,
  };
}

export function buildStatSkeleton(text: string): {
  readonly pat: string;
  readonly vals: readonly string[];
} {
  const parsed = tokenizeStatText(text, hasIndexedSlot(text));
  return {
    pat: parsed.signedPat,
    vals: parsed.vals.map((v) => v.signed),
  };
}
