// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, isAscii, normalizeLookupKey } from "@pob4agents/core";
import type {
  Poe2ReferenceBundle,
  Poe2ReferenceEntry,
  Poe2ReferenceKind,
} from "@pob4agents/schema";
import { GROUND_STOPWORDS, tokenizeGroundText } from "./ground_tokens.js";

const MAX_REFERENCE_QUERY_LIMIT = 20 as const;

const KIND_PRIORITY: Readonly<Record<Poe2ReferenceKind, number>> = {
  keyword: 0,
  unique: 1,
  keystone: 2,
  ascendancy: 3,
  skill: 4,
  support: 5,
};

interface IndexedPoe2ReferenceEntry {
  readonly entry: Poe2ReferenceEntry;
  readonly slugLow: string;
  readonly nameNorm: string;
  readonly nameZhNorm: string;
  readonly groupNorm: string;
  readonly aliasNorms: readonly string[];
  readonly summaryNorm: string;
  readonly nameTokens: ReadonlySet<string>;
  readonly summaryTokens: ReadonlySet<string>;
}

interface QueryTokenSpec {
  readonly tok: string;
  readonly ascii: boolean;
  readonly variants: readonly string[];
}

export interface Poe2ReferenceIndex {
  readonly patch: string;
  readonly entries: readonly IndexedPoe2ReferenceEntry[];
  readonly slugToIndex: ReadonlyMap<string, number>;
  readonly tokenPostings: ReadonlyMap<string, readonly number[]>;
}

export interface QueryPoe2ReferenceOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
}

export const EMPTY_POE2_REFERENCE_INDEX: Poe2ReferenceIndex = {
  patch: "1.0.0",
  entries: [],
  slugToIndex: new Map(),
  tokenPostings: new Map(),
};

function normalizeRefText(raw: string): string {
  return normalizeLookupKey(foldHan(raw));
}

function buildTokenSpecs(tokens: readonly string[]): QueryTokenSpec[] {
  const seen = new Set<string>();
  const out: QueryTokenSpec[] = [];
  for (const tok of tokens) {
    if (GROUND_STOPWORDS.has(tok)) {
      continue;
    }
    const ascii = isAscii(tok);
    if (ascii && tok.length < 2) {
      continue;
    }
    if (seen.has(tok)) {
      continue;
    }
    seen.add(tok);
    const variants: string[] = [tok];
    if (ascii && tok.length >= 4) {
      variants.push(`${tok}s`, `${tok}es`);
      if (tok.endsWith("es") && tok.length >= 6) {
        variants.push(tok.slice(0, -2));
      }
      if (tok.endsWith("s") && tok.length >= 5) {
        variants.push(tok.slice(0, -1));
      }
    }
    out.push({ tok, ascii, variants });
  }
  return out;
}

function tokenSpecMatchesSet(tokenSet: ReadonlySet<string>, spec: QueryTokenSpec): boolean {
  for (const variant of spec.variants) {
    if (tokenSet.has(variant)) {
      return true;
    }
  }
  return false;
}

function addPosting(map: Map<string, number[]>, token: string, index: number): void {
  const list = map.get(token);
  if (list === undefined) {
    map.set(token, [index]);
  } else if (list[list.length - 1] !== index) {
    list.push(index);
  }
}

/**
 * Precomputes normalized lookup fields, token sets, and inverted token postings for
 * deterministic sub-millisecond queries over `poe2db_reference.json.gz`.
 */
export function buildPoe2ReferenceIndex(bundle: Poe2ReferenceBundle): Poe2ReferenceIndex {
  const slugToIndex = new Map<string, number>();
  const postingsBuilder = new Map<string, number[]>();

  const entries: IndexedPoe2ReferenceEntry[] = bundle.entries.map((entry, idx) => {
    const slugLow = entry.slug.toLowerCase();
    slugToIndex.set(slugLow, idx);

    const nameNorm = normalizeRefText(entry.name);
    const nameZhNorm = entry.nameZh !== undefined ? normalizeRefText(entry.nameZh) : "";
    const groupNorm = entry.group !== undefined ? normalizeRefText(entry.group) : "";
    const aliasNorms = (entry.aliases ?? [])
      .map(normalizeRefText)
      .filter((alias) => alias.length > 0);
    const summaryNorm = normalizeRefText(entry.summary);

    const nameTokenSource = [nameNorm, nameZhNorm, groupNorm, ...aliasNorms].join(" ");
    const nameTokens = new Set(tokenizeGroundText(nameTokenSource));
    const summaryTokens = new Set(tokenizeGroundText(summaryNorm));

    for (const tok of nameTokens) {
      addPosting(postingsBuilder, tok, idx);
    }
    for (const tok of summaryTokens) {
      addPosting(postingsBuilder, tok, idx);
    }

    return {
      entry,
      slugLow,
      nameNorm,
      nameZhNorm,
      groupNorm,
      aliasNorms,
      summaryNorm,
      nameTokens,
      summaryTokens,
    };
  });

  return {
    patch: bundle.patch,
    entries,
    slugToIndex,
    tokenPostings: postingsBuilder,
  };
}

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

/**
 * Zero-allocation ASCII word-boundary phrase check over already-lowercased strings.
 */
function hasAsciiWordPhrase(haystack: string, needle: string): boolean {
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

function scoreReferenceEntry(
  item: IndexedPoe2ReferenceEntry,
  normQuery: string,
  queryIsAscii: boolean,
  tokenSpecs: readonly QueryTokenSpec[],
): number {
  let score = 0;
  let matchedToks = 0;
  let hasExactOrPhraseMatch = false;

  if (normQuery === item.slugLow) {
    score += 300;
    hasExactOrPhraseMatch = true;
  }
  if (
    normQuery === item.nameNorm ||
    (item.nameZhNorm.length > 0 && normQuery === item.nameZhNorm)
  ) {
    score += 260;
    hasExactOrPhraseMatch = true;
  }
  if (item.aliasNorms.some((a) => a === normQuery)) {
    score += 240;
    hasExactOrPhraseMatch = true;
  }
  if (item.groupNorm.length > 0 && normQuery === item.groupNorm) {
    score += 200;
    hasExactOrPhraseMatch = true;
  }

  if (queryIsAscii && normQuery.length >= 3) {
    if (normQuery !== item.nameNorm && hasAsciiWordPhrase(item.nameNorm, normQuery)) {
      score += item.nameNorm.startsWith(normQuery) ? 210 : 185;
      hasExactOrPhraseMatch = true;
    }
    if (item.aliasNorms.some((a) => a !== normQuery && hasAsciiWordPhrase(a, normQuery))) {
      score += 170;
      hasExactOrPhraseMatch = true;
    }
    if (
      item.groupNorm.length > 0 &&
      normQuery !== item.groupNorm &&
      hasAsciiWordPhrase(item.groupNorm, normQuery)
    ) {
      score += 130;
      hasExactOrPhraseMatch = true;
    }
    if (tokenSpecs.length >= 2 && hasAsciiWordPhrase(item.summaryNorm, normQuery)) {
      score += 110;
      hasExactOrPhraseMatch = true;
    }
  } else if (!queryIsAscii && normQuery.length >= 2) {
    if (
      item.nameZhNorm.length > 0 &&
      normQuery !== item.nameZhNorm &&
      item.nameZhNorm.includes(normQuery)
    ) {
      score += 190;
      hasExactOrPhraseMatch = true;
    } else if (
      normQuery !== item.nameZhNorm &&
      item.aliasNorms.some((a) => a !== normQuery && a.includes(normQuery))
    ) {
      score += 170;
      hasExactOrPhraseMatch = true;
    }
    if (
      item.groupNorm.length > 0 &&
      normQuery !== item.groupNorm &&
      item.groupNorm.includes(normQuery)
    ) {
      score += 130;
      hasExactOrPhraseMatch = true;
    }
    if (tokenSpecs.length >= 2 && item.summaryNorm.includes(normQuery)) {
      score += 110;
      hasExactOrPhraseMatch = true;
    }
  }

  for (const spec of tokenSpecs) {
    if (tokenSpecMatchesSet(item.nameTokens, spec)) {
      score += 55;
      matchedToks += 1;
    } else if (
      !spec.ascii &&
      spec.tok.length >= 2 &&
      (item.nameZhNorm.includes(spec.tok) || item.aliasNorms.some((a) => a.includes(spec.tok)))
    ) {
      score += 55;
      matchedToks += 1;
    } else if (tokenSpecMatchesSet(item.summaryTokens, spec)) {
      score += 20;
      matchedToks += 1;
    } else if (!spec.ascii && spec.tok.length >= 2 && item.summaryNorm.includes(spec.tok)) {
      score += 20;
      matchedToks += 1;
    }
  }

  if (!hasExactOrPhraseMatch) {
    if (tokenSpecs.length === 0) {
      return 0;
    }
    if (tokenSpecs.length >= 2) {
      if (matchedToks < 2 || score < 45) {
        return 0;
      }
    } else {
      const onlySpec = tokenSpecs[0];
      const allowSummaryOnly =
        onlySpec !== undefined && ((onlySpec.ascii && onlySpec.tok.length >= 4) || !onlySpec.ascii);
      if (score < 55 && !(allowSummaryOnly && score >= 20)) {
        return 0;
      }
    }
  }

  return score;
}

function collectCandidateIndices(
  index: Poe2ReferenceIndex,
  normQuery: string,
  queryIsAscii: boolean,
  tokenSpecs: readonly QueryTokenSpec[],
): readonly number[] | null {
  if (!queryIsAscii || tokenSpecs.length === 0) {
    return null;
  }
  const seen = new Set<number>();
  const slugIdx = index.slugToIndex.get(normQuery);
  if (slugIdx !== undefined) {
    seen.add(slugIdx);
  }
  for (const spec of tokenSpecs) {
    for (const variant of spec.variants) {
      const posting = index.tokenPostings.get(variant);
      if (posting !== undefined) {
        for (const idx of posting) {
          seen.add(idx);
        }
      }
    }
  }
  return Array.from(seen);
}

/**
 * Deterministic lookup over PoE2 1.0 offline reference cards
 * (Keywords, 1.0 Ascendancy notables, Keystones, and reworked 1.0 Uniques).
 */
export function queryReferenceEntries(
  index: Poe2ReferenceIndex,
  query: string,
  options: QueryPoe2ReferenceOptions = {},
): readonly Poe2ReferenceEntry[] {
  const normQuery = normalizeRefText(query);
  if (normQuery.length === 0 || index.entries.length === 0) {
    return [];
  }
  const queryIsAscii = isAscii(normQuery);
  const tokenSpecs = buildTokenSpecs(tokenizeGroundText(normQuery));
  const catFilter =
    options.category !== undefined &&
    options.category !== null &&
    options.category.trim().length > 0
      ? options.category.trim().toLowerCase()
      : null;
  const rawLimit = options.limit;
  const limit =
    rawLimit !== undefined && Number.isFinite(rawLimit)
      ? Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_REFERENCE_QUERY_LIMIT)
      : 5;

  const scored: Array<{
    readonly score: number;
    readonly index: number;
    readonly entry: Poe2ReferenceEntry;
  }> = [];

  const candidateIndices = collectCandidateIndices(index, normQuery, queryIsAscii, tokenSpecs);
  if (candidateIndices !== null) {
    for (const idx of candidateIndices) {
      const item = index.entries[idx];
      if (item === undefined) {
        continue;
      }
      if (catFilter !== null && item.entry.kind !== catFilter) {
        continue;
      }
      const score = scoreReferenceEntry(item, normQuery, queryIsAscii, tokenSpecs);
      if (score > 0) {
        scored.push({ score, index: idx, entry: item.entry });
      }
    }
  } else {
    for (let i = 0; i < index.entries.length; i += 1) {
      const item = index.entries[i];
      if (item === undefined) {
        continue;
      }
      if (catFilter !== null && item.entry.kind !== catFilter) {
        continue;
      }
      const score = scoreReferenceEntry(item, normQuery, queryIsAscii, tokenSpecs);
      if (score > 0) {
        scored.push({ score, index: i, entry: item.entry });
      }
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const kindDiff = KIND_PRIORITY[a.entry.kind] - KIND_PRIORITY[b.entry.kind];
    if (kindDiff !== 0) {
      return kindDiff;
    }
    return a.index - b.index;
  });

  return scored.slice(0, limit).map((item) => item.entry);
}
