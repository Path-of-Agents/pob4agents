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
