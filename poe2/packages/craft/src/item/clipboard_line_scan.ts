// SPDX-License-Identifier: GPL-3.0-only
/**
 * Strictly O(n) linear-time character scanners for PoE2 1.0 clipboard mod lines:
 * `— Unscalable Value` stripping, `Grants Skill` parsing, `Ctrl+Alt+C` tier extraction,
 * inline `(lo-hi)` numeric ranges, and numeric bound extraction.
 * Pure isomorphic module (0 node:* imports; zero polynomial/ReDoS regexes).
 */

export interface InlineNumericRange {
  readonly min: number;
  readonly max: number;
  readonly current?: number;
}

export interface InlineRangeExtractResult {
  readonly cleanText: string;
  readonly inlineRanges: readonly InlineNumericRange[];
}

export interface GrantedSkillMeta {
  readonly rawLine: string;
  readonly skillName: string;
  readonly level: number | null;
  readonly maxLevel: number | null;
}

const UNSCALABLE_PHRASES: readonly string[] = [
  "unscalable value",
  "unscalable",
  "不可缩放的数值",
  "不可缩放数值",
  "不可缩放的值",
  "不可缩放",
  "无法缩放的数值",
  "无法缩放数值",
  "无法缩放的值",
  "无法缩放",
  "不可縮放的數值",
  "不可縮放數值",
  "不可縮放的值",
  "不可縮放",
  "無法縮放的數值",
  "無法縮放數值",
  "無法縮放的值",
  "無法縮放",
] as const;

const UNSCALABLE_PHRASE_SET: ReadonlySet<string> = new Set(UNSCALABLE_PHRASES);

const GRANTS_SKILL_PREFIX_SET: ReadonlySet<string> = new Set([
  "grants skill",
  "赋予技能",
  "賦予技能",
  "给予技能",
  "給予技能",
]);

const TRAILING_SKILL_TAGS: ReadonlySet<string> = new Set([
  "implicit",
  "augmented",
  "基底",
  "固定词缀",
  "固定詞綴",
]);

const MAX_LEVEL_PREFIXES: readonly string[] = [
  "max level",
  "最大等级",
  "最高等级",
  "等级上限",
  "最大等級",
  "最高等級",
  "等級上限",
] as const;

const LEVEL_LEADING_PREFIXES: readonly string[] = ["level", "等级", "等級"] as const;

const CTRL_ALT_TIER_PREFIXES: readonly string[] = [
  "tier",
  "阶数",
  "阶级",
  "等阶",
  "階級",
  "等階",
  "阶",
  "階",
  "t",
] as const;

export function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiWord(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

export function isWsChar(ch: string): boolean {
  return (
    ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\u3000" || ch === "\u00a0"
  );
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isAllAsciiDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    if (!isAsciiDigit(s.charCodeAt(i))) return false;
  }
  return true;
}

function findNextParen(text: string, from: number, kind: "open" | "close"): number {
  const a = kind === "open" ? "(" : ")";
  const b = kind === "open" ? "（" : "）";
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === a || ch === b) return i;
  }
  return -1;
}

function matchUnscalablePhraseAt(low: string, idx: number): number {
  for (const phrase of UNSCALABLE_PHRASES) {
    if (low.startsWith(phrase, idx)) {
      const end = idx + phrase.length;
      if (end >= low.length || !isAsciiWord(low.charCodeAt(end))) {
        return end;
      }
    }
  }
  return -1;
}

export function stripUnscalableMarker(text: string): {
  readonly text: string;
  readonly unscalable: boolean;
} {
  const low = text.toLowerCase();
  let unscalable = false;
  let out = "";
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "{" && low.startsWith("{unscalable}", i)) {
      unscalable = true;
      i += "{unscalable}".length;
      continue;
    }
    if (ch === "(" || ch === "（") {
      const closeIdx = findNextParen(text, i + 1, "close");
      if (closeIdx > i && UNSCALABLE_PHRASE_SET.has(collapseSpaces(low.slice(i + 1, closeIdx)))) {
        unscalable = true;
        i = closeIdx + 1;
        continue;
      }
    }
    if (ch === "—" || ch === "–" || ch === "-") {
      let j = ch === "-" && text[i + 1] === "-" ? i + 2 : i + 1;
      while (j < text.length && isWsChar(text[j] ?? "")) j += 1;
      const matchedEnd = matchUnscalablePhraseAt(low, j);
      if (matchedEnd > j) {
        unscalable = true;
        i = matchedEnd;
        continue;
      }
    }
    out += ch;
    i += 1;
  }

  return { text: unscalable ? collapseSpaces(out) : text, unscalable };
}

function parseTrailingMaxLevel(innerLow: string): number | null {
  for (const pref of MAX_LEVEL_PREFIXES) {
    if (!innerLow.startsWith(pref)) continue;
    let rest = innerLow.slice(pref.length).trimStart();
    if (rest.startsWith(":") || rest.startsWith("：")) {
      rest = rest.slice(1).trimStart();
    }
    if (isAllAsciiDigits(rest)) return Number(rest);
  }
  return null;
}

function stripLeadingSkillLevel(body: string): {
  readonly skillName: string;
  readonly level: number | null;
} {
  const low = body.toLowerCase();
  for (const pref of LEVEL_LEADING_PREFIXES) {
    if (!low.startsWith(pref)) continue;
    let j = pref.length;
    while (j < body.length && isWsChar(body[j] ?? "")) j += 1;
    const numStart = j;
    while (j < body.length && isAsciiDigit(body.charCodeAt(j))) j += 1;
    if (j > numStart && j < body.length && isWsChar(body[j] ?? "")) {
      const rest = body.slice(j).trim();
      if (rest.length > 0) return { skillName: rest, level: Number(body.slice(numStart, j)) };
    }
  }
  let k = 0;
  while (k < body.length && isAsciiDigit(body.charCodeAt(k))) k += 1;
  if (k > 0) {
    let j = k;
    while (j < body.length && isWsChar(body[j] ?? "")) j += 1;
    if (body[j] === "级" || body[j] === "級") {
      const rest = body.slice(j + 1).trim();
      if (rest.length > 0) return { skillName: rest, level: Number(body.slice(0, k)) };
    }
  }
  return { skillName: body, level: null };
}

export function parseGrantedSkillLine(rawLine: string): GrantedSkillMeta | null {
  let s = stripUnscalableMarker(rawLine.trim()).text;
  while (s.startsWith("{")) {
    const endBrace = s.indexOf("}");
    if (endBrace < 0) break;
    s = s.slice(endBrace + 1).trimStart();
  }
  const halfColon = s.indexOf(":");
  const fullColon = s.indexOf("：");
  const colonIdx =
    halfColon >= 0 && fullColon >= 0
      ? Math.min(halfColon, fullColon)
      : halfColon >= 0
        ? halfColon
        : fullColon;
  if (colonIdx <= 0) return null;
  if (!GRANTS_SKILL_PREFIX_SET.has(collapseSpaces(s.slice(0, colonIdx)).toLowerCase())) {
    return null;
  }
  let body = s.slice(colonIdx + 1).trim();
  let maxLevel: number | null = null;
  while (body.endsWith(")") || body.endsWith("）")) {
    const openIdx = Math.max(body.lastIndexOf("("), body.lastIndexOf("（"));
    if (openIdx < 0) break;
    const innerLow = collapseSpaces(body.slice(openIdx + 1, -1)).toLowerCase();
    const parsedMax = parseTrailingMaxLevel(innerLow);
    if (parsedMax !== null) {
      maxLevel = parsedMax;
      body = body.slice(0, openIdx).trimEnd();
      continue;
    }
    if (TRAILING_SKILL_TAGS.has(innerLow)) {
      body = body.slice(0, openIdx).trimEnd();
      continue;
    }
    break;
  }
  const { skillName, level } = stripLeadingSkillLevel(body);
  return skillName.length > 0 ? { rawLine: rawLine.trim(), skillName, level, maxLevel } : null;
}

export function extractCtrlAltTier(inner: string): number | null {
  let pos = 0;
  while (pos < inner.length) {
    const openIdx = findNextParen(inner, pos, "open");
    if (openIdx < 0) return null;
    const closeIdx = findNextParen(inner, openIdx + 1, "close");
    if (closeIdx < 0) return null;
    const seg = collapseSpaces(inner.slice(openIdx + 1, closeIdx)).toLowerCase();
    for (const pref of CTRL_ALT_TIER_PREFIXES) {
      if (!seg.startsWith(pref)) continue;
      let rest = seg.slice(pref.length).trimStart();
      if (rest.startsWith(":") || rest.startsWith("：")) {
        rest = rest.slice(1).trimStart();
      }
      if (isAllAsciiDigits(rest)) return Number(rest);
    }
    pos = closeIdx + 1;
  }
  return null;
}

function readSignedNumberAt(
  s: string,
  start: number,
): { readonly raw: string; readonly end: number } | null {
  let i = start;
  if (i < s.length && (s[i] === "+" || s[i] === "-")) i += 1;
  const digitStart = i;
  while (i < s.length && isAsciiDigit(s.charCodeAt(i))) i += 1;
  if (i === digitStart) return null;
  if (i < s.length && s[i] === "." && i + 1 < s.length && isAsciiDigit(s.charCodeAt(i + 1))) {
    i += 1;
    while (i < s.length && isAsciiDigit(s.charCodeAt(i))) i += 1;
  }
  return { raw: s.slice(start, i), end: i };
}

function parseParenRangeBody(
  body: string,
): { readonly loRaw: string; readonly hiRaw: string } | null {
  let i = 0;
  while (i < body.length && isWsChar(body[i] ?? "")) i += 1;
  const lo = readSignedNumberAt(body, i);
  if (lo === null) return null;
  i = lo.end;
  while (i < body.length && isWsChar(body[i] ?? "")) i += 1;
  const sep = body[i];
  if (sep !== "-" && sep !== "–" && sep !== "—" && sep !== "~") return null;
  i += 1;
  while (i < body.length && isWsChar(body[i] ?? "")) i += 1;
  const hi = readSignedNumberAt(body, i);
  if (hi === null) return null;
  i = hi.end;
  while (i < body.length && isWsChar(body[i] ?? "")) i += 1;
  return i === body.length ? { loRaw: lo.raw, hiRaw: hi.raw } : null;
}

function readPrecedingCurrentAndSign(
  text: string,
  emitStart: number,
  openIdx: number,
): { readonly curRaw: string; readonly curEnd: number; readonly signStr: string } {
  let curEnd = openIdx;
  while (curEnd > emitStart && (text[curEnd - 1] === " " || text[curEnd - 1] === "\t")) {
    curEnd -= 1;
  }
  let curStart = curEnd;
  let seenDot = false;
  while (curStart > emitStart) {
    if (isAsciiDigit(text.charCodeAt(curStart - 1))) {
      curStart -= 1;
      continue;
    }
    if (
      !seenDot &&
      text[curStart - 1] === "." &&
      curStart - 2 >= emitStart &&
      isAsciiDigit(text.charCodeAt(curStart - 2)) &&
      curStart < curEnd
    ) {
      seenDot = true;
      curStart -= 1;
      continue;
    }
    break;
  }
  const curRaw = curStart < curEnd ? text.slice(curStart, curEnd) : "";
  const signPos = curRaw.length > 0 ? curStart - 1 : openIdx - 1;
  let signStr = "";
  if (signPos >= emitStart && (text[signPos] === "+" || text[signPos] === "-")) {
    const beforeSign = signPos > 0 ? text[signPos - 1] : undefined;
    if (
      beforeSign === undefined ||
      (!isAsciiDigit(beforeSign.charCodeAt(0)) && beforeSign !== ".")
    ) {
      signStr = text[signPos] ?? "";
    }
  }
  return { curRaw, curEnd, signStr };
}

export function extractInlineRanges(text: string): InlineRangeExtractResult {
  const inlineRanges: InlineNumericRange[] = [];
  let hasRolledCurrent = false;
  let out = "";
  let emitStart = 0;
  let pos = 0;

  while (pos < text.length) {
    let openIdx = findNextParen(text, pos, "open");
    if (openIdx < 0) break;
    const closeIdx = findNextParen(text, openIdx + 1, "close");
    if (closeIdx < 0) break;
    for (let k = openIdx + 1; k < closeIdx; k += 1) {
      if (text[k] === "(" || text[k] === "（") openIdx = k;
    }
    const parsed = parseParenRangeBody(text.slice(openIdx + 1, closeIdx));
    if (parsed === null) {
      pos = closeIdx + 1;
      continue;
    }
    const { curRaw, curEnd, signStr } = readPrecedingCurrentAndSign(text, emitStart, openIdx);
    const hasOuterNeg = signStr === "-";
    const distributeOuterNeg =
      hasOuterNeg && !parsed.loRaw.startsWith("-") && !parsed.loRaw.startsWith("+");
    const a = distributeOuterNeg ? -Number(parsed.loRaw) : Number(parsed.loRaw);
    const b = distributeOuterNeg ? -Number(parsed.hiRaw) : Number(parsed.hiRaw);
    const min = Math.min(a, b);
    const max = Math.max(a, b);

    if (curRaw.length > 0) {
      hasRolledCurrent = true;
      inlineRanges.push({ min, max, current: hasOuterNeg ? -Number(curRaw) : Number(curRaw) });
      out += text.slice(emitStart, curEnd);
    } else {
      inlineRanges.push({ min, max });
      out += text.slice(emitStart, closeIdx + 1);
    }
    emitStart = closeIdx + 1;
    pos = closeIdx + 1;
  }

  if (!hasRolledCurrent) return { cleanText: text, inlineRanges };
  out += text.slice(emitStart);
  return { cleanText: collapseSpaces(out), inlineRanges };
}

const RANGE_OR_NUM_RE =
  /\((?<lo>[+-]?\d+(?:\.\d+)?)\s*-\s*(?<hi>[+-]?\d+(?:\.\d+)?)\)|(?<num>[+-]?\d+(?:\.\d+)?)/g;

export function extractValues(text: string): number[] {
  const vals: number[] = [];
  RANGE_OR_NUM_RE.lastIndex = 0;
  let m = RANGE_OR_NUM_RE.exec(text);
  while (m !== null) {
    const numStr = m.groups?.num;
    if (numStr !== undefined) vals.push(Math.abs(Number(numStr)));
    m = RANGE_OR_NUM_RE.exec(text);
  }
  return vals;
}

const BOUNDS_CACHE = new Map<string, readonly (readonly [number, number])[]>();

export function extractBounds(statText: string): readonly (readonly [number, number])[] {
  const cached = BOUNDS_CACHE.get(statText);
  if (cached !== undefined) return cached;
  const bounds: Array<readonly [number, number]> = [];
  RANGE_OR_NUM_RE.lastIndex = 0;
  let m = RANGE_OR_NUM_RE.exec(statText);
  while (m !== null) {
    const loStr = m.groups?.lo;
    const hiStr = m.groups?.hi;
    const numStr = m.groups?.num;
    if (loStr !== undefined && hiStr !== undefined) {
      const a = Math.abs(Number(loStr));
      const b = Math.abs(Number(hiStr));
      bounds.push([Math.min(a, b), Math.max(a, b)]);
    } else if (numStr !== undefined) {
      const v = Math.abs(Number(numStr));
      bounds.push([v, v]);
    }
    m = RANGE_OR_NUM_RE.exec(statText);
  }
  if (BOUNDS_CACHE.size < 4096) BOUNDS_CACHE.set(statText, bounds);
  return bounds;
}
