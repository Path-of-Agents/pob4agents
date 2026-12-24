// SPDX-License-Identifier: GPL-3.0-only
import { HAN_FOLD_MAP } from "./han_fold.js";

/**
 * Characters that appear as keys in `HAN_FOLD_MAP` / `han_fold.json` (due to one-to-many
 * traditional->simplified folding such as `覆 -> 复`) yet are standard Simplified Chinese
 * characters in authentic PoE2 CN strings (e.g. `覆盖`, `覆颜面具`, `覆皮之铠`).
 */
const DUAL_SCRIPT_VALID_IN_CN: ReadonlySet<string> = new Set(["覆"]);

/**
 * Characters that appear as values in `HAN_FOLD_MAP` / `han_fold.json` (because a distinct
 * traditional character folds onto them, e.g. `製 -> 制`, `裡 -> 里`, `鼕 -> 冬`) yet are
 * themselves used in authentic PoE2 TW client strings (`控制`, `阿茲里`, `寒冬`, `凱旋`, `魯兹安`).
 */
const DUAL_SCRIPT_VALID_IN_TW: ReadonlySet<string> = new Set([
  "了",
  "云",
  "亮",
  "克",
  "兹",
  "冬",
  "出",
  "制",
  "别",
  "刮",
  "划",
  "卜",
  "卷",
  "台",
  "合",
  "同",
  "向",
  "后",
  "呆",
  "回",
  "困",
  "奸",
  "家",
  "干",
  "征",
  "志",
  "折",
  "斗",
  "旋",
  "曲",
  "松",
  "板",
  "注",
  "游",
  "症",
  "累",
  "系",
  "致",
  "舍",
  "范",
  "蒙",
  "蔑",
  "表",
  "谷",
  "里",
  "采",
  "面",
  "余",
  "准",
  "冲",
  "只",
  "才",
  "升",
  "丰",
  "丑",
  "几",
  "胡",
  "姜",
  "辟",
  "伙",
]);

export interface HanScriptSets {
  readonly strictTraditionalChars: ReadonlySet<string>;
  readonly strictSimplifiedChars: ReadonlySet<string>;
}

export type HanFoldSource = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

function computeHanScriptSets(source: HanFoldSource): HanScriptSets {
  const entries: Iterable<readonly [string, string]> =
    source instanceof Map ? source.entries() : Object.entries(source);
  const tradKeys = new Set<string>();
  const simpVals = new Set<string>();
  for (const [trad, simp] of entries) {
    if (trad.length === 1 && simp.length === 1 && trad !== simp) {
      tradKeys.add(trad);
      simpVals.add(simp);
    }
  }

  const strictTraditionalChars = new Set<string>();
  for (const ch of tradKeys) {
    if (!simpVals.has(ch) && !DUAL_SCRIPT_VALID_IN_CN.has(ch)) {
      strictTraditionalChars.add(ch);
    }
  }

  const strictSimplifiedChars = new Set<string>();
  for (const ch of simpVals) {
    if (!tradKeys.has(ch) && !DUAL_SCRIPT_VALID_IN_TW.has(ch)) {
      strictSimplifiedChars.add(ch);
    }
  }

  return { strictTraditionalChars, strictSimplifiedChars };
}

const DEFAULT_HAN_SCRIPT_SETS: HanScriptSets = computeHanScriptSets(HAN_FOLD_MAP);
const MIN_STANDALONE_HAN_FOLD_PAIRS = 50;

/**
 * Derive disjoint strictly-Traditional and strictly-Simplified Han character sets from a
 * Han-fold map or plain record, excluding verified dual-script characters.
 * Falls back to the built-in `HAN_FOLD_MAP` whenever no override source is supplied or when
 * the supplied source is empty/too small (blending any small custom overrides on top of defaults).
 */
export function buildHanScriptSets(hanFoldSource?: HanFoldSource | undefined): HanScriptSets {
  if (hanFoldSource === undefined || hanFoldSource === HAN_FOLD_MAP) {
    return DEFAULT_HAN_SCRIPT_SETS;
  }
  const customEntries: Array<readonly [string, string]> = [];
  const rawEntries: Iterable<readonly [string, string]> =
    hanFoldSource instanceof Map ? hanFoldSource.entries() : Object.entries(hanFoldSource);
  for (const [trad, simp] of rawEntries) {
    if (trad.length === 1 && simp.length === 1 && trad !== simp) {
      customEntries.push([trad, simp]);
    }
  }
  if (customEntries.length === 0) {
    return DEFAULT_HAN_SCRIPT_SETS;
  }
  if (customEntries.length < MIN_STANDALONE_HAN_FOLD_PAIRS) {
    const merged = new Map<string, string>(HAN_FOLD_MAP);
    for (const [trad, simp] of customEntries) {
      merged.set(trad, simp);
    }
    return computeHanScriptSets(merged);
  }
  return computeHanScriptSets(hanFoldSource);
}

export function findStrictTraditionalChars(
  text: string,
  sets: HanScriptSets = DEFAULT_HAN_SCRIPT_SETS,
): string[] {
  const hits: string[] = [];
  for (const ch of text) {
    if (sets.strictTraditionalChars.has(ch) && !hits.includes(ch)) {
      hits.push(ch);
    }
  }
  return hits;
}

export function findStrictSimplifiedChars(
  text: string,
  sets: HanScriptSets = DEFAULT_HAN_SCRIPT_SETS,
): string[] {
  const hits: string[] = [];
  for (const ch of text) {
    if (sets.strictSimplifiedChars.has(ch) && !hits.includes(ch)) {
      hits.push(ch);
    }
  }
  return hits;
}

export function hasStrictTraditionalHan(
  text: string,
  sets: HanScriptSets = DEFAULT_HAN_SCRIPT_SETS,
): boolean {
  for (const ch of text) {
    if (sets.strictTraditionalChars.has(ch)) {
      return true;
    }
  }
  return false;
}

export function hasStrictSimplifiedHan(
  text: string,
  sets: HanScriptSets = DEFAULT_HAN_SCRIPT_SETS,
): boolean {
  for (const ch of text) {
    if (sets.strictSimplifiedChars.has(ch)) {
      return true;
    }
  }
  return false;
}
