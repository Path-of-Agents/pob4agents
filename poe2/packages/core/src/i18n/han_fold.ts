// SPDX-License-Identifier: GPL-3.0-only
import { POB_COLOR_CODE_RE } from "../text.js";
import { SIMP_CHARS, TRAD_CHARS } from "./han_fold_table.js";

const POE_HAN_OVERRIDES: Readonly<Record<string, string>> = {
  昇: "升",
  線: "线",
  鍊: "链",
  裏: "里",
  檯: "台",
  臺: "台",
  甕: "瓮",
};

const PUNCT_FOLD: Readonly<Record<string, string>> = {
  "’": "'",
  "‘": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
  "－": "-",
  "．": "·",
  "・": "·",
  "％": "%",
  "＋": "+",
  "：": ":",
};

const COMBINING_MARK_RE = /\p{Mn}/gu;
/** CJK Unified + Ext-A + Compatibility Ideographs + Kana; non-global, so `.test` is stateless. */
export const HAS_CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

/**
 * `#34-B2`: Tencent CN & TW local modifier prefixes that must be stripped/normalized
 * before matching item clipboard modifier templates (e.g. `该装备的物理伤害提高 145%`).
 */
export const TENCENT_TW_LOCAL_MOD_PREFIXES: readonly string[] = [
  "该装备的",
  "該裝備的",
  "此装备的",
  "此裝備的",
  "此物品的",
  "该物品的",
  "該物品的",
] as const;

const LOCAL_MOD_PREFIX_RE = new RegExp(`^(?:${TENCENT_TW_LOCAL_MOD_PREFIXES.join("|")})\\s*`);

function buildHanFoldMap(): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const tradList = [...TRAD_CHARS];
  const simpList = [...SIMP_CHARS];
  const len = Math.min(tradList.length, simpList.length);
  for (let i = 0; i < len; i += 1) {
    const t = tradList[i];
    const s = simpList[i];
    if (t !== undefined && s !== undefined && t !== s) {
      map.set(t, s);
    }
  }
  for (const [t, s] of Object.entries(POE_HAN_OVERRIDES)) {
    map.set(t, s);
  }
  return map;
}

export const HAN_FOLD_MAP: ReadonlyMap<string, string> = buildHanFoldMap();

/**
 * Fold Traditional Chinese characters to Simplified so both scripts compare equal.
 */
export function foldHan(text: string | null | undefined): string {
  if (text === undefined || text === null || text.length === 0) {
    return "";
  }
  let out = "";
  for (const ch of text) {
    out += HAN_FOLD_MAP.get(ch) ?? ch;
  }
  return out;
}

/**
 * Fold diacritics (NFKD), curly/fullwidth punctuation, case, and Traditional Chinese for matching.
 */
export function foldSearchText(text: string | null | undefined): string {
  if (text === undefined || text === null || text.length === 0) {
    return "";
  }
  const stripped = text.normalize("NFKD").replace(COMBINING_MARK_RE, "");
  let foldedPunct = "";
  for (const ch of stripped) {
    foldedPunct += PUNCT_FOLD[ch] ?? ch;
  }
  return foldHan(foldedPunct.toLowerCase());
}

export function hasCjk(text: string | null | undefined): boolean {
  if (text === undefined || text === null || text.length === 0) {
    return false;
  }
  return HAS_CJK_RE.test(text);
}

/**
 * Strip Tencent CN and TW local modifier prefixes (`该装备的`/`此物品的`/`該裝備的`/`此裝備的`).
 */
export function stripLocalModPrefixes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return "";
  }
  return trimmed.replace(LOCAL_MOD_PREFIX_RE, "").trim();
}

/**
 * Normalize a clipboard modifier line for tri-realm EN/CN/TW matching (`#34-B2`).
 */
export function normalizeClipboardModLine(
  line: string,
  options: { readonly foldToSimplified?: boolean } = {},
): string {
  const noColor = line
    .replace(POB_COLOR_CODE_RE, "")
    .replaceAll("\u00a0", " ")
    .replaceAll("\u3000", " ");
  let normPunct = "";
  for (const ch of noColor) {
    normPunct += PUNCT_FOLD[ch] ?? ch;
  }
  const collapsed = normPunct.replace(/\s+/g, " ").trim();
  const stripped = stripLocalModPrefixes(collapsed);
  return options.foldToSimplified === true ? foldHan(stripped) : stripped;
}
