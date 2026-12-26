// SPDX-License-Identifier: GPL-3.0-only
import {
  type GroundBatchLookupResult,
  type GroundLookupResult,
  MAX_GROUND_BATCH_QUERIES,
  reconcileBatchQueryStatuses,
} from "@pob4agents/game-store";
import { normalizeResponseLimit, sanitizeToolPayload } from "../security.js";
import { truncateUtf8Plain, utf8JsonBytes } from "../tool_result.js";

function fitsUtf8Budget(payload: unknown, budget: number): boolean {
  return utf8JsonBytes(payload) <= budget;
}

function sanitizeStringSafe(raw: string): string {
  const sanitized = sanitizeToolPayload(raw);
  return typeof sanitized === "string" ? sanitized : raw;
}

function tryAttachGroundField(
  obj: Record<string, unknown>,
  key: string,
  value: unknown,
  budget: number,
): boolean {
  const cand: Record<string, unknown> = { ...obj, [key]: value };
  if (fitsUtf8Budget(cand, budget)) {
    obj[key] = value;
    return true;
  }
  return false;
}

function buildMinimalSingleGroundFallback(
  result: GroundLookupResult,
  origCardCount: number,
  origCookbookCount: number,
  origRefCount: number,
  budget: number,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ok: true,
    truncated: true,
    count: 0,
    cards: [],
    cookbookEntries: [],
    referenceEntries: [],
    ...(origCardCount > 0 ? { cardsOmitted: origCardCount } : {}),
    ...(origCookbookCount > 0 ? { cookbookEntriesOmitted: origCookbookCount } : {}),
    ...(origRefCount > 0 ? { referenceEntriesOmitted: origRefCount } : {}),
  };
  const withCounts: Record<string, unknown> = {
    ...base,
    cookbookCount: 0,
    referenceCount: 0,
  };
  if (fitsUtf8Budget(withCounts, budget)) {
    base.cookbookCount = 0;
    base.referenceCount = 0;
  }
  tryAttachGroundField(base, "activeEnginePatch", result.activeEnginePatch, budget);
  tryAttachGroundField(base, "game", result.game, budget);
  tryAttachGroundField(
    base,
    "query",
    truncateUtf8Plain(sanitizeStringSafe(result.query), 40),
    budget,
  );
  tryAttachGroundField(base, "patch", result.patch, budget);
  tryAttachGroundField(base, "warnings", [], budget);
  return base;
}

function fitMissedQueryPrefixToBudget(
  base: Readonly<Record<string, unknown>>,
  existing: readonly string[],
  sanitizedQuery: string,
  budget: number,
  allowBareSingleChar: boolean,
): string | undefined {
  const fullCapped = truncateUtf8Plain(sanitizedQuery, 48);
  if (fitsUtf8Budget({ ...base, missedQueries: [...existing, fullCapped] }, budget)) {
    return fullCapped;
  }
  const chars = Array.from(sanitizedQuery);
  if (chars.length === 0) {
    return undefined;
  }
  const searchWithSuffix = (suffix: string, minChars: number): string | undefined => {
    if (chars.length < minChars) {
      return undefined;
    }
    const minCandidate = `${chars.slice(0, minChars).join("")}${suffix}`;
    if (!fitsUtf8Budget({ ...base, missedQueries: [...existing, minCandidate] }, budget)) {
      return undefined;
    }
    let lo = minChars;
    let hi = Math.min(chars.length, 48);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = `${chars.slice(0, mid).join("")}${suffix}`;
      if (fitsUtf8Budget({ ...base, missedQueries: [...existing, candidate] }, budget)) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return `${chars.slice(0, lo).join("")}${suffix}`;
  };

  const withEllipsis = searchWithSuffix("...", existing.length === 0 ? 1 : 2);
  if (withEllipsis !== undefined) {
    return withEllipsis;
  }
  if (allowBareSingleChar) {
    return searchWithSuffix("", 1);
  }
  return undefined;
}

function attachFittingMissedQueries(
  base: Record<string, unknown>,
  rawMissed: readonly string[],
  budget: number,
): void {
  const sanitized = rawMissed
    .slice(0, MAX_GROUND_BATCH_QUERIES)
    .map((q) => sanitizeStringSafe(q))
    .filter((q) => q.length > 0);
  if (sanitized.length === 0) {
    tryAttachGroundField(base, "missedQueries", [], budget);
    return;
  }

  const fullCapped = sanitized.map((q) => truncateUtf8Plain(q, 48));
  if (tryAttachGroundField(base, "missedQueries", fullCapped, budget)) {
    return;
  }

  const baseWithEmpty = utf8JsonBytes({ ...base, missedQueries: [] });
  const remaining = Math.max(0, budget - baseWithEmpty);
  const fairCap =
    sanitized.length > 1
      ? Math.min(48, Math.max(10, Math.floor(remaining / sanitized.length) - 3))
      : 48;

  const fitted: string[] = [];
  for (const q of sanitized) {
    const fairCand = truncateUtf8Plain(q, fairCap);
    if (fitsUtf8Budget({ ...base, missedQueries: [...fitted, fairCand] }, budget)) {
      fitted.push(fairCand);
      continue;
    }
    const shrunk = fitMissedQueryPrefixToBudget(base, fitted, q, budget, fitted.length === 0);
    if (shrunk !== undefined) {
      fitted.push(shrunk);
    }
    break;
  }
  if (fitted.length > 0) {
    base.missedQueries = fitted;
  }
}

function buildMinimalBatchGroundFallback(
  result: GroundBatchLookupResult,
  budget: number,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ok: true,
    batch: true,
    truncated: true,
    totalQueries: result.queryCount,
    count: 0,
    cards: [],
    cookbookEntries: [],
    referenceEntries: [],
    results: [],
    resultsOmitted: result.results.length,
    ...(result.totalUniqueCards > 0 ? { cardsOmitted: result.totalUniqueCards } : {}),
    ...(result.totalUniqueCookbookEntries > 0
      ? { cookbookEntriesOmitted: result.totalUniqueCookbookEntries }
      : {}),
    ...(result.totalUniqueReferenceEntries > 0
      ? { referenceEntriesOmitted: result.totalUniqueReferenceEntries }
      : {}),
  };

  // Prioritize `missedQueries` immediately after required core/omitted fields so 512B minimal
  // dual-track responses (256B single track) never drop unmodeled/missed query visibility.
  attachFittingMissedQueries(base, result.missedQueries, budget);

  tryAttachGroundField(base, "missQueryCount", result.missQueryCount, budget);
  tryAttachGroundField(base, "hitQueryCount", result.hitQueryCount, budget);
  tryAttachGroundField(base, "queryCount", result.queryCount, budget);
  const withCounts: Record<string, unknown> = {
    ...base,
    cookbookCount: 0,
    referenceCount: 0,
  };
  if (fitsUtf8Budget(withCounts, budget)) {
    base.cookbookCount = 0;
    base.referenceCount = 0;
  }
  tryAttachGroundField(base, "totalUniqueCards", result.totalUniqueCards, budget);
  tryAttachGroundField(
    base,
    "totalUniqueCookbookEntries",
    result.totalUniqueCookbookEntries,
    budget,
  );
  tryAttachGroundField(
    base,
    "totalUniqueReferenceEntries",
    result.totalUniqueReferenceEntries,
    budget,
  );
  tryAttachGroundField(base, "activeEnginePatch", result.activeEnginePatch, budget);
  tryAttachGroundField(base, "game", result.game, budget);
  tryAttachGroundField(base, "patch", result.patch, budget);
  tryAttachGroundField(base, "warnings", [], budget);
  return base;
}

function compactSingleCardForTightBudget<TCard extends GroundLookupResult["cards"][number]>(
  card: TCard,
  maxFieldBytes: number,
): TCard {
  const compactEntries: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(card)) {
    if (typeof v === "string" && Buffer.byteLength(v, "utf8") > maxFieldBytes) {
      compactEntries.push([k, truncateUtf8Plain(v, maxFieldBytes)]);
    } else if (Array.isArray(v) && v.length > 3 && v.every((x) => typeof x === "string")) {
      compactEntries.push([
        k,
        v.slice(0, 3).map((line) => truncateUtf8Plain(String(line), maxFieldBytes)),
      ]);
    } else {
      compactEntries.push([k, v]);
    }
  }
  return Object.assign({}, card, Object.fromEntries(compactEntries));
}

export function shrinkSingleResultToBudget<T extends GroundLookupResult>(
  rawResult: T,
  maxResponseBytes: number,
): T | Record<string, unknown> {
  const budget = normalizeResponseLimit(maxResponseBytes);
  const result: T = {
    ...rawResult,
    query: sanitizeStringSafe(rawResult.query),
    normalizedQuery: sanitizeStringSafe(rawResult.normalizedQuery),
  };
  if (fitsUtf8Budget(result, budget)) {
    return { ...result };
  }

  const origRefCount = result.referenceEntries.length;
  const origCookbookCount = result.cookbookEntries.length;
  const origCardCount = result.cards.length;
  const referenceEntries = [...result.referenceEntries];
  const cookbookEntries = [...result.cookbookEntries];
  const cards = [...result.cards];
  let relatedCandidates = result.relatedCandidates;
  let warnings = result.warnings;

  const assemble = (): Record<string, unknown> => {
    const refOmitted = origRefCount - referenceEntries.length;
    const cbOmitted = origCookbookCount - cookbookEntries.length;
    const cardOmitted = origCardCount - cards.length;
    const { relatedCandidates: _origRelated, ...restResult } = result;
    return {
      ...restResult,
      count: cards.length,
      cards,
      cookbookCount: cookbookEntries.length,
      cookbookEntries,
      referenceCount: referenceEntries.length,
      referenceEntries,
      warnings,
      truncated: true,
      ...(relatedCandidates !== undefined && relatedCandidates.length > 0
        ? { relatedCandidates }
        : {}),
      ...(refOmitted > 0 ? { referenceEntriesOmitted: refOmitted } : {}),
      ...(cbOmitted > 0 ? { cookbookEntriesOmitted: cbOmitted } : {}),
      ...(cardOmitted > 0 ? { cardsOmitted: cardOmitted } : {}),
    };
  };

  // Phase -1: shed weak relatedCandidates before touching primary hits or references.
  if (relatedCandidates !== undefined && relatedCandidates.length > 0) {
    relatedCandidates = undefined;
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 0: shed lower-priority offline reference entries first.
  while (referenceEntries.length > 0) {
    referenceEntries.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 1: shed cookbook entries from the tail while preserving top fact cards.
  while (cookbookEntries.length > 0) {
    cookbookEntries.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 2: shed lower-rank fact cards from the tail, keeping at least the top card when possible.
  while (cards.length > 1) {
    cards.pop();
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  // Phase 3: shed auxiliary warnings, then compact the sole surviving top card if tight.
  if (warnings.length > 0) {
    warnings = [];
    const cand = assemble();
    if (fitsUtf8Budget(cand, budget)) {
      return cand;
    }
  }

  const headCard = cards[0];
  if (headCard !== undefined) {
    for (const fieldCap of [320, 160, 80] as const) {
      cards[0] = compactSingleCardForTightBudget(headCard, fieldCap);
      const cand = assemble();
      if (fitsUtf8Budget(cand, budget)) {
        return cand;
      }
    }
    cards.pop();
  }

  const emptyCandidate = assemble();
  if (fitsUtf8Budget(emptyCandidate, budget)) {
    return emptyCandidate;
  }
  return buildMinimalSingleGroundFallback(
    result,
    origCardCount,
    origCookbookCount,
    origRefCount,
    budget,
  );
}

function findLastIndexMatching<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined && predicate(item)) {
      return i;
    }
  }
  return -1;
}

interface BatchPrioritySlugs {
  readonly topCardSlugs: ReadonlySet<string>;
  readonly topCookbookSlugs: ReadonlySet<string>;
  readonly topReferenceSlugs: ReadonlySet<string>;
  readonly refOnlyPrimarySlugs: ReadonlySet<string>;
  readonly solePrimaryCardSlugs: ReadonlySet<string>;
}

function collectBatchPrioritySlugs(
  results: GroundBatchLookupResult["results"],
): BatchPrioritySlugs {
  const topCardSlugs = new Set<string>();
  const topCookbookSlugs = new Set<string>();
  const topReferenceSlugs = new Set<string>();
  const refOnlyPrimarySlugs = new Set<string>();
  const solePrimaryCardSlugs = new Set<string>();
  for (const item of results) {
    const firstCard = item.cardSlugs[0];
    if (firstCard !== undefined) {
      topCardSlugs.add(firstCard.toLowerCase());
      if (item.cookbookSlugs.length === 0) {
        solePrimaryCardSlugs.add(firstCard.toLowerCase());
      }
    }
    const firstCookbook = item.cookbookSlugs[0];
    if (firstCookbook !== undefined) {
      topCookbookSlugs.add(firstCookbook.toLowerCase());
    }
    const firstRef = item.referenceSlugs[0];
    if (firstRef !== undefined) {
      topReferenceSlugs.add(firstRef.toLowerCase());
      if (item.cardSlugs.length === 0 && item.cookbookSlugs.length === 0) {
        refOnlyPrimarySlugs.add(firstRef.toLowerCase());
      }
    }
  }
  return {
    topCardSlugs,
    topCookbookSlugs,
    topReferenceSlugs,
    refOnlyPrimarySlugs,
    solePrimaryCardSlugs,
  };
}

function buildTrimmedBatchCandidate(
  result: GroundBatchLookupResult,
  cards: GroundBatchLookupResult["cards"],
  cookbookEntries: GroundBatchLookupResult["cookbookEntries"],
  referenceEntries: GroundBatchLookupResult["referenceEntries"],
  warnings: GroundBatchLookupResult["warnings"],
  keepRelatedCandidates: boolean,
  overrides: Partial<Pick<GroundBatchLookupResult, "results" | "warnings">> = {},
): GroundBatchLookupResult {
  const baseResults = overrides.results ?? result.results;
  const reconciledResults = reconcileBatchQueryStatuses(
    baseResults,
    cards,
    cookbookEntries,
    referenceEntries,
  ).map((item) => {
    if (keepRelatedCandidates || item.relatedCandidates === undefined) {
      return item;
    }
    const { relatedCandidates: _omitItemRelated, ...restItem } = item;
    return restItem;
  });
  const { relatedCandidates: _omitTopRelated, ...restTop } = result;
  return {
    ...restTop,
    ...(keepRelatedCandidates && result.relatedCandidates !== undefined
      ? { relatedCandidates: result.relatedCandidates }
      : {}),
    count: cards.length,
    cards,
    cookbookCount: cookbookEntries.length,
    cookbookEntries,
    referenceCount: referenceEntries.length,
    referenceEntries,
    warnings,
    truncated: true,
    ...overrides,
    results: reconciledResults,
  };
}

export function shrinkBatchResultToBudget(
  rawResult: GroundBatchLookupResult,
  maxResponseBytes: number,
): GroundBatchLookupResult | Record<string, unknown> {
  const budget = normalizeResponseLimit(maxResponseBytes);
  const result: GroundBatchLookupResult = {
    ...rawResult,
    queries: rawResult.queries.map((q) => sanitizeStringSafe(q)),
    missedQueries: rawResult.missedQueries.map((q) => sanitizeStringSafe(q)),
    results: rawResult.results.map((item) => ({
      ...item,
      query: sanitizeStringSafe(item.query),
      normalizedQuery: sanitizeStringSafe(item.normalizedQuery),
    })),
  };
  if (fitsUtf8Budget(result, budget)) {
    return { ...result };
  }

  const {
    topCardSlugs,
    topCookbookSlugs,
    topReferenceSlugs,
    refOnlyPrimarySlugs,
    solePrimaryCardSlugs,
  } = collectBatchPrioritySlugs(result.results);

  const cards = [...result.cards];
  const cookbookEntries = [...result.cookbookEntries];
  const referenceEntries = [...result.referenceEntries];
  let keepRelatedCandidates =
    (result.relatedCandidates !== undefined && result.relatedCandidates.length > 0) ||
    result.results.some(
      (item) => item.relatedCandidates !== undefined && item.relatedCandidates.length > 0,
    );
  let warnings = result.warnings;
  let candidate: GroundBatchLookupResult = result;

  const rebuild = (
    overrides: Partial<Pick<GroundBatchLookupResult, "results" | "warnings">> = {},
  ): GroundBatchLookupResult =>
    buildTrimmedBatchCandidate(
      result,
      cards,
      cookbookEntries,
      referenceEntries,
      warnings,
      keepRelatedCandidates,
      overrides,
    );

  // Phase -1: shed weak relatedCandidates before touching primary hits or references.
  if (keepRelatedCandidates) {
    keepRelatedCandidates = false;
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }

  // Phase 0: shed offline reference entries before touching verified fact cards or cookbook entries.
  while (referenceEntries.length > 0) {
    let dropIdx = findLastIndexMatching(
      referenceEntries,
      (entry) => !topReferenceSlugs.has(entry.slug.toLowerCase()),
    );
    if (dropIdx === -1) {
      dropIdx = findLastIndexMatching(
        referenceEntries,
        (entry) => !refOnlyPrimarySlugs.has(entry.slug.toLowerCase()),
      );
    }
    if (dropIdx === -1) {
      dropIdx = referenceEntries.length - 1;
    }
    referenceEntries.splice(dropIdx, 1);
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }

  // Phase 1: trim lower-rank (non-primary) cards and cookbook entries first.
  while (cards.length > 0 || cookbookEntries.length > 0) {
    const excessCards = cards.length - topCardSlugs.size;
    const excessCookbook = cookbookEntries.length - topCookbookSlugs.size;
    const lastCard = cards[cards.length - 1];
    const lastCookbook = cookbookEntries[cookbookEntries.length - 1];
    const canDropSecondaryCard =
      lastCard !== undefined && !topCardSlugs.has(lastCard.slug.toLowerCase());
    const canDropSecondaryCookbook =
      lastCookbook !== undefined && !topCookbookSlugs.has(lastCookbook.slug.toLowerCase());
    if (!canDropSecondaryCard && !canDropSecondaryCookbook) {
      break;
    }
    if (canDropSecondaryCard && (!canDropSecondaryCookbook || excessCards >= excessCookbook)) {
      cards.pop();
    } else {
      cookbookEntries.pop();
    }
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }

  // Phase 1b: drop primary cards whose query still keeps a primary cookbook entry, then warnings.
  while (cards.length > 0) {
    const redundantIdx = findLastIndexMatching(
      cards,
      (card) => !solePrimaryCardSlugs.has(card.slug.toLowerCase()),
    );
    if (redundantIdx === -1) {
      break;
    }
    cards.splice(redundantIdx, 1);
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }
  if (warnings.length > 0) {
    warnings = [];
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }

  // Phase 2: trim remaining items from the tail.
  while (cards.length > 0 || cookbookEntries.length > 0) {
    if (cards.length >= cookbookEntries.length && cards.length > 0) {
      cards.pop();
    } else if (cookbookEntries.length > 0) {
      cookbookEntries.pop();
    }
    candidate = rebuild();
    if (fitsUtf8Budget(candidate, budget)) {
      return { ...candidate };
    }
  }

  // Phase 3: strip secondary result fields while keeping reconciled counts + missedQueries.
  const emptyStrings: readonly string[] = [];
  const slimResults = reconcileBatchQueryStatuses(
    result.results,
    cards,
    cookbookEntries,
    referenceEntries,
  ).map((item) => ({
    ...item,
    warningRuleIds: emptyStrings,
  }));
  candidate = rebuild({ warnings, results: slimResults });
  if (fitsUtf8Budget(candidate, budget)) {
    return { ...candidate };
  }

  const minimalResults = slimResults.map((item) => ({
    ...item,
    normalizedQuery: "",
  }));
  candidate = rebuild({ warnings, results: minimalResults });
  if (fitsUtf8Budget(candidate, budget)) {
    return { ...candidate };
  }

  const emptyResultsCandidate: Record<string, unknown> = {
    ...rebuild({ warnings, results: [] }),
    totalQueries: result.queryCount,
    resultsOmitted: result.results.length,
    ...(result.totalUniqueCards > 0 ? { cardsOmitted: result.totalUniqueCards } : {}),
    ...(result.totalUniqueCookbookEntries > 0
      ? { cookbookEntriesOmitted: result.totalUniqueCookbookEntries }
      : {}),
    ...(result.totalUniqueReferenceEntries > 0
      ? { referenceEntriesOmitted: result.totalUniqueReferenceEntries }
      : {}),
  };
  if (fitsUtf8Budget(emptyResultsCandidate, budget)) {
    return emptyResultsCandidate;
  }

  return buildMinimalBatchGroundFallback(result, budget);
}
