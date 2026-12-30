// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, HAS_CJK_RE } from "@pob4agents/core";
import { POE2_ABYSSAL_NOTABLES_I18N } from "@pob4agents/game-data";
import { isAsciiDigit } from "./template_tokens.js";

/**
 * Real PoE2/WeGame Chinese compound stat prefixes whose inner clause can be translated
 * recursively when a full-sentence template is absent (inspired by MIT `PobTools-zh`).
 * Ordered longest-first for deterministic matching.
 */
const COMPOUND_STAT_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["范围内的核心天赋同时提供", "Notable Passive Skills in Radius also grant "],
  ["范围内的核心天赋还获得", "Notable Passive Skills in Radius also grant "],
  ["范围内的核心天赋也提供", "Notable Passive Skills in Radius also grant "],
  ["范围内的小型天赋同时提供", "Small Passive Skills in Radius also grant "],
  ["范围内的小天赋还获得", "Small Passive Skills in Radius also grant "],
  ["范围内的小型天赋也提供", "Small Passive Skills in Radius also grant "],
  ["增加的小天赋还获得", "Added Small Passive Skills also grant: "],
  ["附加的小型天赋给予", "Added Small Passive Skills also grant: "],
  ["增加的小天赋获得", "Added Small Passive Skills also grant: "],
  ["附加的小天赋给予", "Added Small Passive Skills also grant: "],
  ["左边的戒指栏位", "Left ring slot: "],
  ["右边的戒指栏位", "Right ring slot: "],
  ["左手戒指栏位", "Left ring slot: "],
  ["右手戒指栏位", "Right ring slot: "],
  ["左戒指栏位", "Left ring slot: "],
  ["右戒指栏位", "Right ring slot: "],
];

const MAX_COMPOUND_DEPTH = 2;

function isCjkCodePoint(code: number): boolean {
  return (code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff);
}

function countCjkChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (isCjkCodePoint(text.charCodeAt(i))) {
      count += 1;
    }
  }
  return count;
}

function isAsciiRichLinkKey(text: string): boolean {
  if (text.length === 0) {
    return false;
  }
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    const isDigit = c >= 48 && c <= 57;
    const isUpper = c >= 65 && c <= 90;
    const isLower = c >= 97 && c <= 122;
    if (!isDigit && !isUpper && !isLower && c !== 95) {
      return false;
    }
  }
  return true;
}

/**
 * Compact lowercase ASCII alphanumeric key for matching WeGame `DeliriumAnoint_<PascalName>`
 * rich-link keys against English passive notable names without punctuation/spaces.
 */
export function compactAsciiAlnum(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122)) {
      out += text.charAt(i);
    } else if (c >= 65 && c <= 90) {
      out += String.fromCharCode(c + 32);
    }
  }
  return out;
}

/**
 * Resolve a PoE2 passive/keystone/notable English name from raw WeGame `[stringId|zhDisplay]`
 * rich links before `cleanWeGameText` discards the internal `stringId` key.
 * Uses a single-pass linear scanner to avoid polynomial regex backtracking on malformed brackets.
 */
export function resolvePassiveNameFromRichLinks(
  rawText: string | undefined,
  passivesByStringId: ReadonlyMap<string, string>,
): string | null {
  if (rawText === undefined || passivesByStringId.size === 0 || !rawText.includes("[")) {
    return null;
  }
  let cursor = 0;
  while (cursor < rawText.length) {
    const openIdx = rawText.indexOf("[", cursor);
    if (openIdx === -1) {
      break;
    }
    const closeIdx = rawText.indexOf("]", openIdx + 1);
    if (closeIdx === -1) {
      break;
    }
    const nextOpenIdx = rawText.indexOf("[", openIdx + 1);
    if (nextOpenIdx !== -1 && nextOpenIdx < closeIdx) {
      cursor = nextOpenIdx;
      continue;
    }
    cursor = closeIdx + 1;
    const pipeIdx = rawText.indexOf("|", openIdx + 1);
    if (pipeIdx === -1 || pipeIdx >= closeIdx || pipeIdx + 1 >= closeIdx) {
      continue;
    }
    const rawKey = rawText.slice(openIdx + 1, pipeIdx);
    if (!isAsciiRichLinkKey(rawKey)) {
      continue;
    }
    const key = rawKey.toLowerCase();
    const direct = passivesByStringId.get(key);
    if (direct !== undefined) {
      return direct;
    }
    for (const prefix of ["passive_keystone_", "passive_notable_", "deliriumanoint_"] as const) {
      if (key.startsWith(prefix)) {
        const suffix = compactAsciiAlnum(key.slice(prefix.length));
        const hit = passivesByStringId.get(`${prefix}${suffix}`);
        if (hit !== undefined) {
          return hit;
        }
      }
    }
  }
  return null;
}

/** Linear O(N) stripper for trailing ASCII/full-width colons (`:` / `：`). */
export function trimTrailingColons(text: string): string {
  let end = text.length;
  while (end > 0) {
    const ch = text.charAt(end - 1);
    if (ch === ":" || ch === "：") {
      end -= 1;
    } else {
      break;
    }
  }
  return end === text.length ? text : text.slice(0, end);
}

const PASSIVE_WRAP_OPEN = "【[「『\"'《";
const PASSIVE_WRAP_CLOSE = "】]」』\"'》";

/** Linear O(N) stripper for CJK/ASCII wrapper quotes around passive/keystone names. */
export function stripPassiveWrappersLinear(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && PASSIVE_WRAP_OPEN.includes(text.charAt(start))) {
    start += 1;
  }
  while (end > start && PASSIVE_WRAP_CLOSE.includes(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end).trim();
}

const FROM_NOTHING_TAILS: ReadonlySet<string> = new Set([
  "",
  "未连结至天赋树的情况下配置",
  "未连接至天赋树的情况下配置",
  "未连结天赋树的情况下配置",
  "未连接天赋树的情况下配置",
  "未连结你的天赋树的情况下配置",
  "未连结至你的天赋树的情况下配置",
  "无需连结至天赋树即可配置",
  "无需连接至天赋树即可配置",
  "无需连结你的天赋树即可配置",
  "没有连结至天赋树下被配置",
  "没有连结你的天赋树下被配置",
  "没有连结至你的天赋树下被配置",
  "未连结至你的天赋树下被配置",
  "未连结你的天赋树下被配置",
  "没有连接你的天赋树下被配置",
]);

/**
 * Linear O(N) extractor for `From Nothing` (`无根之源`/`无尽之钻`) keystone names from both
 * CN (`<Keystone>范围内的天赋可以在[未连结至天赋树的情况下配置]`) and TW (`范围 <Keystone> 内的天赋可以在...`).
 */
export function extractFromNothingKeystoneLinear(foldedKey: string): string | null {
  const marker = "内的天赋可以在";
  const markerIdx = foldedKey.indexOf(marker);
  if (markerIdx < 0) {
    return null;
  }
  const tail = foldedKey.slice(markerIdx + marker.length).replace(/\s+/g, "");
  if (!FROM_NOTHING_TAILS.has(tail)) {
    return null;
  }
  const head = foldedKey.slice(0, markerIdx);
  if (head.endsWith("范围")) {
    const cnKeystone = head.slice(0, head.length - 2).trim();
    return cnKeystone.length > 0 ? cnKeystone : null;
  }
  if (head.startsWith("范围")) {
    const twKeystone = head.slice(2).trim();
    return twKeystone.length > 0 ? twKeystone : null;
  }
  return null;
}

const ABYSSAL_NOTABLE_BY_STRING_ID: ReadonlyMap<string, string> = new Map(
  POE2_ABYSSAL_NOTABLES_I18N.map((ab) => [ab.id.toLowerCase(), ab.en] as const),
);

const ABYSSAL_NOTABLE_BY_KEY: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
    map.set(ab.id.toLowerCase(), ab.en);
    map.set(ab.en.toLowerCase(), ab.en);
    for (const label of [ab.cn, ab.tw]) {
      const key = foldHan(label).replace(/\s+/g, "").toLowerCase();
      if (key.length > 0 && !map.has(key)) {
        map.set(key, ab.en);
      }
    }
  }
  return map;
})();

function trimTrailingSentencePunct(text: string): string {
  let end = text.length;
  while (end > 0) {
    const ch = text.charAt(end - 1);
    if (ch === "." || ch === "。" || ch === " " || ch === "\t") {
      end -= 1;
    } else {
      break;
    }
  }
  return end === text.length ? text : text.slice(0, end);
}

/**
 * Linear O(N) extractor for Abyssal Timeless Jewel `One Conquered Notable Passive Skill becomes <Name>`
 * across CN (`一个被抑制的核心天赋技能变为 ...`), TW (`一個被征服的核心天賦成為 ...` / `1 個被征服的核心天賦技能變為 ...`),
 * and hybrid EN+ZH forms after `foldHan` normalization.
 */
export function extractConqueredNotableTargetLinear(foldedKey: string): string | null {
  const enPrefix = "one conquered notable passive skill becomes";
  if (foldedKey.toLowerCase().startsWith(enPrefix)) {
    const rest = trimTrailingSentencePunct(foldedKey.slice(enPrefix.length).trim());
    return rest.length > 0 ? rest : null;
  }
  let pos = 0;
  for (const lead of ["一个", "1 个", "1个"] as const) {
    if (foldedKey.startsWith(lead, pos)) {
      pos += lead.length;
      break;
    }
  }
  if (pos === 0) {
    return null;
  }
  while (pos < foldedKey.length && foldedKey.charAt(pos) === " ") pos += 1;
  if (foldedKey.startsWith("被抑制", pos) || foldedKey.startsWith("被征服", pos)) {
    pos += 3;
  } else {
    return null;
  }
  if (foldedKey.startsWith("的", pos)) pos += 1;
  while (pos < foldedKey.length && foldedKey.charAt(pos) === " ") pos += 1;
  if (!foldedKey.startsWith("核心天赋", pos)) {
    return null;
  }
  pos += 4;
  if (foldedKey.startsWith("技能", pos)) pos += 2;
  while (pos < foldedKey.length && foldedKey.charAt(pos) === " ") pos += 1;
  let verbLen = 0;
  for (const verb of ["转化为", "变为", "成为", "转为"] as const) {
    if (foldedKey.startsWith(verb, pos)) {
      verbLen = verb.length;
      break;
    }
  }
  if (verbLen === 0) {
    return null;
  }
  const rest = trimTrailingSentencePunct(foldedKey.slice(pos + verbLen).trim());
  return rest.length > 0 ? rest : null;
}

/**
 * Resolve an Abyssal historic override notable to its exact PoB2 English name from either
 * raw WeGame `[AbyssJewelHistoricOverrideNotable_...|...]` rich links or EN/CN/TW text.
 */
export function resolveAbyssalNotableEn(
  rawTarget: string,
  rawRichText: string | undefined,
): string | null {
  const fromLink = resolvePassiveNameFromRichLinks(rawRichText, ABYSSAL_NOTABLE_BY_STRING_ID);
  if (fromLink !== null) {
    return fromLink;
  }
  const cleaned = trimTrailingSentencePunct(stripPassiveWrappersLinear(rawTarget.trim()));
  if (cleaned.length === 0) {
    return null;
  }
  const direct = ABYSSAL_NOTABLE_BY_KEY.get(cleaned.toLowerCase());
  if (direct !== undefined) {
    return direct;
  }
  const compact = foldHan(cleaned).replace(/\s+/g, "").toLowerCase();
  return ABYSSAL_NOTABLE_BY_KEY.get(compact) ?? null;
}

export function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Linear O(N) extraction of all unsigned numeric tokens (sorted) so compound-prefix recursion
 * can verify that every inner number survived verbatim in the translated English output.
 */
function extractUnsignedNumberMultiset(text: string): readonly string[] {
  const nums: string[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    if (!isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < len && isAsciiDigit(text.charCodeAt(i))) {
      i += 1;
    }
    if (i + 1 < len && text.charCodeAt(i) === 46 && isAsciiDigit(text.charCodeAt(i + 1))) {
      i += 1;
      while (i < len && isAsciiDigit(text.charCodeAt(i))) {
        i += 1;
      }
    }
    nums.push(text.slice(start, i));
  }
  nums.sort();
  return nums;
}

/**
 * Strips a recognized Chinese compound stat prefix (followed by optional `:` / `：` and spaces),
 * recursively translates the inner clause, and verifies that the inner numeric multiset survives
 * verbatim in the translated English output.
 */
export function translateCompoundPrefixedStat(
  foldedKey: string,
  translateInner: (
    inner: string,
    nextDepth: number,
  ) => { readonly translated: string; readonly matched: boolean },
  depth: number,
): string | null {
  if (depth >= MAX_COMPOUND_DEPTH || foldedKey.includes("\n")) {
    return null;
  }
  for (const [zhPrefix, enPrefix] of COMPOUND_STAT_PREFIXES) {
    if (!foldedKey.startsWith(zhPrefix)) {
      continue;
    }
    let rest = foldedKey.slice(zhPrefix.length).trim();
    if (rest.startsWith("：") || rest.startsWith(":")) {
      rest = rest.slice(1).trim();
    } else if (!enPrefix.endsWith("grant ")) {
      // Colon-form prefixes (Left/Right ring slot, Added Small Passive Skills also grant) require a colon.
      continue;
    }
    if (rest.length === 0) {
      continue;
    }
    const innerRes = translateInner(rest, depth + 1);
    if (
      !innerRes.matched ||
      innerRes.translated.length === 0 ||
      HAS_CJK_RE.test(innerRes.translated)
    ) {
      return null;
    }
    const beforeNums = extractUnsignedNumberMultiset(rest);
    const afterNums = extractUnsignedNumberMultiset(innerRes.translated);
    if (!sameStringArray(beforeNums, afterNums)) {
      return null;
    }
    return `${enPrefix}${innerRes.translated}`;
  }
  return null;
}

/**
 * Builds a deterministic longest-first Chinese base dictionary for magic item `typeLine` fallback,
 * requiring `>= 3` CJK characters so short 2-char jewel/generic words (`红玉`, `翡翠`, `戒指`)
 * never falsely match inside magic affix prefixes/suffixes.
 */
export function buildSortedBaseSubstringIndex(
  itemsByZh: ReadonlyMap<string, string>,
): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const [zh, en] of itemsByZh) {
    if (zh.length < 3 || countCjkChars(zh) < 3) {
      continue;
    }
    entries.push([zh, en]);
  }
  entries.sort((a, b) => {
    if (b[0].length !== a[0].length) {
      return b[0].length - a[0].length;
    }
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return entries;
}

/**
 * Deterministic longest-substring base lookup for magic items whose `baseType` is missing
 * and only an affix-decorated `typeLine` remains (e.g. `炽热的 宽矢箭袋` -> `Broadhead Quiver`).
 * Strictly prefers suffix matches (`endsWith`) before interior matches.
 */
export function matchLongestBaseSubstring(
  foldedKey: string,
  sortedBases: ReadonlyArray<readonly [string, string]>,
): string | null {
  if (foldedKey.length < 3 || countCjkChars(foldedKey) < 3) {
    return null;
  }
  let bestSuffixLen = 0;
  let bestSuffixEn: string | null = null;
  let bestInteriorLen = 0;
  let bestInteriorEn: string | null = null;

  for (const [zhBase, enBase] of sortedBases) {
    if (bestSuffixLen > 0 && zhBase.length < bestSuffixLen) {
      break;
    }
    if (foldedKey.endsWith(zhBase)) {
      if (zhBase.length > bestSuffixLen) {
        bestSuffixLen = zhBase.length;
        bestSuffixEn = enBase;
      }
      continue;
    }
    if (bestSuffixLen === 0 && zhBase.length > bestInteriorLen && foldedKey.includes(zhBase)) {
      bestInteriorLen = zhBase.length;
      bestInteriorEn = enBase;
    }
  }
  return bestSuffixEn ?? bestInteriorEn;
}
