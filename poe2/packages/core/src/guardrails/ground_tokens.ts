// SPDX-License-Identifier: GPL-3.0-only

const GROUND_TOKEN_SPLIT_RE = /[^a-z0-9\u3400-\u9fff]+/;

export const GROUND_STOPWORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "s",
  "t",
  "that",
  "the",
  "to",
  "vs",
  "with",
]);

export function tokenizeGroundText(text: string): string[] {
  return text
    .toLowerCase()
    .split(GROUND_TOKEN_SPLIT_RE)
    .filter((tok) => tok.length > 0);
}

/**
 * Returns true when `phrase` is a single stopword (e.g. "the", "for", "with") or consists
 * exclusively of stopwords/punctuation (e.g. "of the"), preventing direct-phrase bypasses.
 */
export function isStopwordOnlyPhrase(phrase: string): boolean {
  if (GROUND_STOPWORDS.has(phrase)) {
    return true;
  }
  const tokens = tokenizeGroundText(phrase);
  return tokens.length === 0 || tokens.every((tok) => GROUND_STOPWORDS.has(tok));
}

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

/**
 * Zero-allocation linear O(n) ASCII word-boundary phrase check over already-lowercased strings.
 */
export function hasAsciiWordBoundaryPhrase(haystack: string, needle: string): boolean {
  if (needle.length === 0 || haystack.length < needle.length) {
    return false;
  }
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    const beforeOk = pos === 0 || !isAsciiAlnumCode(haystack.charCodeAt(pos - 1));
    const afterIdx = pos + needle.length;
    const afterOk =
      afterIdx === haystack.length || !isAsciiAlnumCode(haystack.charCodeAt(afterIdx));
    if (beforeOk && afterOk) {
      return true;
    }
    pos = haystack.indexOf(needle, pos + 1);
  }
  return false;
}

export type AsciiTokenMatchKind = "exact" | "inflected" | null;

/**
 * O(1) morphological singular/plural lookup for ASCII tokens (>=4 chars) against a token set,
 * distinguishing exact token matches from inflected (`s`/`es`) matches while avoiding loose
 * substring noise (e.g. "ring" matching "during" or "power" matching "empowered").
 */
export function matchAsciiTokenInSet(
  tokenSet: ReadonlySet<string>,
  tok: string,
): AsciiTokenMatchKind {
  if (tokenSet.has(tok)) {
    return "exact";
  }
  if (tok.length < 4) {
    return null;
  }
  if (tokenSet.has(`${tok}s`) || tokenSet.has(`${tok}es`)) {
    return "inflected";
  }
  if (tok.endsWith("es") && tok.length >= 6 && tokenSet.has(tok.slice(0, -2))) {
    return "inflected";
  }
  if (tok.endsWith("s") && tok.length >= 5 && tokenSet.has(tok.slice(0, -1))) {
    return "inflected";
  }
  return null;
}

export function tokenMatchesAsciiSet(tokenSet: ReadonlySet<string>, tok: string): boolean {
  return matchAsciiTokenInSet(tokenSet, tok) !== null;
}
