// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import { normalizeWhitespaceAndEscapes } from "./data_query_tree_class.js";
import {
  expandZhTreeQueryTerms,
  matchesExpandedAsciiTerm,
  type RuntimePassiveZhLookup,
} from "./data_query_tree_zh.js";

export interface CompiledTreeQuery {
  readonly rawLow: string;
  readonly folded: string;
  readonly hasAsciiLetters: boolean;
  readonly singularized: string;
  readonly canonicalPhrase: string;
  readonly expandedAsciiTerms: readonly string[];
}

function singularizeAsciiWord(word: string): string {
  if (word.length <= 3) {
    return word;
  }
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  if (
    word.length > 4 &&
    (word.endsWith("ches") ||
      word.endsWith("shes") ||
      word.endsWith("xes") ||
      word.endsWith("zes") ||
      word.endsWith("sses") ||
      (word.length > 5 && word.endsWith("uses") && !word.endsWith("auses")))
  ) {
    return word.slice(0, -2);
  }
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is") &&
    !word.endsWith("os")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

function singularizeAsciiWords(lowerText: string): string {
  let out = "";
  let wordStart = -1;
  for (let i = 0; i <= lowerText.length; i += 1) {
    const code = i < lowerText.length ? lowerText.charCodeAt(i) : -1;
    const isAsciiLetter = code >= 97 && code <= 122;
    if (isAsciiLetter) {
      if (wordStart < 0) {
        wordStart = i;
      }
    } else {
      if (wordStart >= 0) {
        out += singularizeAsciiWord(lowerText.slice(wordStart, i));
        wordStart = -1;
      }
      if (i < lowerText.length) {
        out += lowerText.charAt(i);
      }
    }
  }
  return out;
}

function hasAsciiLetter(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      return true;
    }
  }
  return false;
}

function canonicalizeTreePhrase(singularized: string): string {
  return singularized.replaceAll("maximum number of ", "maximum ");
}

export function compileTreeQuery(rawQuery: string): CompiledTreeQuery {
  const rawLow = normalizeWhitespaceAndEscapes(rawQuery).toLowerCase();
  const folded = foldHan(rawLow);
  const ascii = hasAsciiLetter(rawLow);
  const singularized = ascii ? singularizeAsciiWords(rawLow) : rawLow;
  const canonicalPhrase = ascii ? canonicalizeTreePhrase(singularized) : singularized;
  const expandedAsciiTerms = expandZhTreeQueryTerms(rawQuery);
  return {
    rawLow,
    folded,
    hasAsciiLetters: ascii,
    singularized,
    canonicalPhrase,
    expandedAsciiTerms,
  };
}

export function matchesTreeQuery(haystack: string, compiled: CompiledTreeQuery): boolean {
  if (compiled.rawLow.length === 0) {
    return true;
  }
  if (haystack.length === 0) {
    return false;
  }
  const norm = normalizeWhitespaceAndEscapes(haystack).toLowerCase();
  if (norm.includes(compiled.rawLow) || foldHan(norm).includes(compiled.folded)) {
    return true;
  }
  if (!compiled.hasAsciiLetters) {
    return false;
  }
  const sing = singularizeAsciiWords(norm);
  if (sing.includes(compiled.singularized)) {
    return true;
  }
  const canon = canonicalizeTreePhrase(sing);
  return canon.includes(compiled.canonicalPhrase);
}

export function matchesExpandedTerms(
  combinedLower: string,
  expandedAsciiTerms: readonly string[],
): boolean {
  if (expandedAsciiTerms.length === 0 || combinedLower.length === 0) {
    return false;
  }
  return expandedAsciiTerms.every((term) => matchesExpandedAsciiTerm(combinedLower, term));
}

export function fieldsMatchQuery(
  name: string,
  ascendancyName: string,
  stats: readonly string[],
  joinedStats: string,
  compiled: CompiledTreeQuery,
  zhLookup: RuntimePassiveZhLookup,
): boolean {
  if (matchesTreeQuery(name, compiled)) {
    return true;
  }
  if (ascendancyName.length > 0 && matchesTreeQuery(ascendancyName, compiled)) {
    return true;
  }
  if (stats.some((s) => matchesTreeQuery(s, compiled))) {
    return true;
  }
  if (joinedStats.length > 0 && matchesTreeQuery(joinedStats, compiled)) {
    return true;
  }
  if (compiled.expandedAsciiTerms.length > 0) {
    const combinedLower = normalizeWhitespaceAndEscapes(
      `${name} ${ascendancyName} ${joinedStats}`,
    ).toLowerCase();
    if (matchesExpandedTerms(combinedLower, compiled.expandedAsciiTerms)) {
      return true;
    }
  }
  if (zhLookup.enToZh.size > 0 && compiled.rawLow.length > 0) {
    const zhName = zhLookup.enToZh.get(name.toLowerCase());
    if (zhName !== undefined && matchesTreeQuery(zhName, compiled)) {
      return true;
    }
    for (const st of stats) {
      const zhStat = zhLookup.enToZh.get(st.toLowerCase());
      if (zhStat !== undefined && matchesTreeQuery(zhStat, compiled)) {
        return true;
      }
    }
  }
  return false;
}
