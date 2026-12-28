// SPDX-License-Identifier: GPL-3.0-only
import { performance } from "node:perf_hooks";
import { AppError, CrossGameError, EXIT_CODES, LegacyPatchError } from "@pob4agents/core";
import {
  type FactCard,
  type Ground10RiskMeta,
  type GroundCookbookMatch,
  type GroundRiskOverrideHook,
  getGround10RiskMeta,
  queryAffinityReferenceEntries,
  queryCookbookEntries,
  queryFactCards,
  queryReferenceEntries,
  type RelatedFactCandidate,
} from "@pob4agents/game-data";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";
import { loadAffinityCatalogFromDir } from "./affinity_catalog.js";
import {
  clampReferenceLimit,
  mergeGroundReferenceEntries,
  mergeGroundWarnings,
} from "./ground_match_helpers.js";
import { mergeGroundPackMatches } from "./ground_reference_pack.js";
import {
  detectInstalledEnginePatch,
  detectNativeEngineDataPatch,
  resolveCardRiskPatch,
} from "./ground_verify.js";
import { runGroundZhTwFallback } from "./ground_zh_tw_fallback.js";
import { type GameDataStore, type GameDataStoreOptions, getGameDataStore } from "./store.js";
import { getStoreRuntimeZhTwLookup, resolveRuntimeZhTwToEn } from "./zh_tw_runtime.js";

export {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  type VerifyGroundFactCardsOptions,
  verifyGroundFactCards,
} from "./ground_verify.js";

export const MAX_GROUND_BATCH_QUERIES = 10 as const;
const DEFAULT_GROUND_BATCH_MAX_CARDS = 30 as const;
const DEFAULT_GROUND_BATCH_MAX_COOKBOOK = 20 as const;
const DEFAULT_GROUND_BATCH_MAX_REFERENCE = 20 as const;

export interface EnrichedFactCard extends FactCard {
  readonly risk10: Ground10RiskMeta | null;
  readonly reviewBadge?: "[待复核]" | undefined;
}

export interface GroundLookupOptions extends GameDataStoreOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly referenceLimit?: number | undefined;
  readonly patch?: string | undefined;
  readonly activeEnginePatch?: string | null | undefined;
  readonly runtimeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly riskHook?: GroundRiskOverrideHook | undefined;
  readonly store?: GameDataStore | undefined;
}

export interface GroundLookupResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly patch: string;
  readonly activeEnginePatch: string | null;
  readonly query: string;
  readonly normalizedQuery: string;
  readonly elapsedMs: number;
  readonly count: number;
  readonly cards: readonly EnrichedFactCard[];
  readonly relatedCandidates?: readonly RelatedFactCandidate[] | undefined;
  readonly cookbookCount: number;
  readonly cookbookEntries: readonly GroundCookbookMatch[];
  readonly referenceCount: number;
  readonly referenceEntries: readonly Poe2ReferenceEntry[];
  readonly warnings: readonly HallucinationWarning[];
}

export interface GroundBatchLookupOptions extends GroundLookupOptions {
  readonly maxTotalCards?: number | undefined;
  readonly maxTotalCookbookEntries?: number | undefined;
  readonly maxTotalReferenceEntries?: number | undefined;
}

export interface GroundBatchQueryItemStatus {
  readonly query: string;
  readonly normalizedQuery: string;
  readonly hit: boolean;
  readonly blocked?: boolean | undefined;
  readonly blockCode?: string | undefined;
  readonly blockRuleId?: string | undefined;
  readonly blockError?: string | undefined;
  readonly blockRemediation?: string | undefined;
  readonly blockEquivalentCommand?: string | undefined;
  readonly cardCount: number;
  readonly cookbookCount: number;
  readonly referenceCount: number;
  readonly cardSlugs: readonly string[];
  readonly cookbookSlugs: readonly string[];
  readonly referenceSlugs: readonly string[];
  readonly relatedCandidates?: readonly RelatedFactCandidate[] | undefined;
  readonly omittedCardCount?: number | undefined;
  readonly omittedCookbookCount?: number | undefined;
  readonly omittedReferenceCount?: number | undefined;
  readonly warningRuleIds: readonly string[];
}

export interface GroundBatchLookupResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly batch: true;
  readonly patch: string;
  readonly activeEnginePatch: string | null;
  readonly queries: readonly string[];
  readonly inputQueryCount: number;
  readonly queryCount: number;
  readonly hitQueryCount: number;
  readonly missQueryCount: number;
  readonly missedQueries: readonly string[];
  readonly blockedQueryCount?: number | undefined;
  readonly blockedQueries?: readonly string[] | undefined;
  readonly limitPerQuery: number;
  readonly results: readonly GroundBatchQueryItemStatus[];
  readonly elapsedMs: number;
  readonly count: number;
  readonly totalUniqueCards: number;
  readonly cards: readonly EnrichedFactCard[];
  readonly relatedCandidates?: readonly RelatedFactCandidate[] | undefined;
  readonly cookbookCount: number;
  readonly totalUniqueCookbookEntries: number;
  readonly cookbookEntries: readonly GroundCookbookMatch[];
  readonly referenceCount: number;
  readonly totalUniqueReferenceEntries: number;
  readonly referenceEntries: readonly Poe2ReferenceEntry[];
  readonly truncated: boolean;
  readonly warnings: readonly HallucinationWarning[];
}

function normalizeBatchDedupeKey(trimmed: string): string {
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}

/**
 * Validate and normalize a batch of `ground` queries:
 * rejects empty arrays, blank entries, and inputs exceeding `MAX_GROUND_BATCH_QUERIES`,
 * then deduplicates trimmed queries while preserving first-seen order.
 */
export function normalizeGroundBatchQueries(rawQueries: readonly string[]): readonly string[] {
  if (rawQueries.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Batch ground requires between 1 and ${MAX_GROUND_BATCH_QUERIES} non-empty queries.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (rawQueries.length > MAX_GROUND_BATCH_QUERIES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Batch ground accepts at most ${MAX_GROUND_BATCH_QUERIES} queries per call (got ${rawQueries.length}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Split queries into batches of at most ${MAX_GROUND_BATCH_QUERIES} terms.`,
      },
    );
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (let i = 0; i < rawQueries.length; i += 1) {
    const raw = rawQueries[i];
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Batch ground query at index ${i} must be a non-empty string.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const key = normalizeBatchDedupeKey(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

function selectUniqueBoundedItems<T>(
  lists: readonly (readonly T[])[],
  getKey: (item: T) => string,
  maxTotal: number,
): { readonly items: readonly T[]; readonly totalUnique: number; readonly truncated: boolean } {
  // Emit unique items in round-robin rank order (rank 0 across all queries first, then rank 1...)
  // so every hitting query keeps its primary match ahead of secondary matches under any cap/trim.
  const seenAll = new Set<string>();
  const items: T[] = [];
  let rank = 0;
  while (true) {
    let progressed = false;
    for (const list of lists) {
      const item = list[rank];
      if (item === undefined) {
        continue;
      }
      progressed = true;
      const key = getKey(item);
      if (!seenAll.has(key)) {
        seenAll.add(key);
        if (items.length < maxTotal) {
          items.push(item);
        }
      }
    }
    if (!progressed) {
      break;
    }
    rank += 1;
  }
  const totalUnique = seenAll.size;
  return { items, totalUnique, truncated: totalUnique > maxTotal };
}

/**
 * Reconcile per-query `results` against the actually delivered `cards`, `cookbookEntries`,
 * and `referenceEntries` so slug lists never reference omitted items while preserving each
 * query's true `hit` status and exposing omitted counts when trimmed.
 */
export function reconcileBatchQueryStatuses(
  statuses: readonly GroundBatchQueryItemStatus[],
  cards: readonly EnrichedFactCard[],
  cookbookEntries: readonly GroundCookbookMatch[],
  referenceEntries: readonly Poe2ReferenceEntry[] = [],
): readonly GroundBatchQueryItemStatus[] {
  const keptCardSlugs = new Set(cards.map((c) => c.slug.toLowerCase()));
  const keptCookbookSlugs = new Set(cookbookEntries.map((e) => e.slug.toLowerCase()));
  const keptReferenceSlugs = new Set(referenceEntries.map((e) => e.slug.toLowerCase()));
  return statuses.map((item) => {
    const totalMatchedCards = item.cardSlugs.length + (item.omittedCardCount ?? 0);
    const totalMatchedCookbook = item.cookbookSlugs.length + (item.omittedCookbookCount ?? 0);
    const totalMatchedReferences = item.referenceSlugs.length + (item.omittedReferenceCount ?? 0);
    const keptCards = item.cardSlugs.filter((slug) => keptCardSlugs.has(slug.toLowerCase()));
    const keptCookbook = item.cookbookSlugs.filter((slug) =>
      keptCookbookSlugs.has(slug.toLowerCase()),
    );
    const keptReferences = item.referenceSlugs.filter((slug) =>
      keptReferenceSlugs.has(slug.toLowerCase()),
    );
    const omittedCardCount = Math.max(0, totalMatchedCards - keptCards.length);
    const omittedCookbookCount = Math.max(0, totalMatchedCookbook - keptCookbook.length);
    const omittedReferenceCount = Math.max(0, totalMatchedReferences - keptReferences.length);
    return {
      query: item.query,
      normalizedQuery: item.normalizedQuery,
      hit: item.hit,
      ...(item.blocked === true ? { blocked: true } : {}),
      ...(item.blockCode !== undefined ? { blockCode: item.blockCode } : {}),
      ...(item.blockRuleId !== undefined ? { blockRuleId: item.blockRuleId } : {}),
      ...(item.blockError !== undefined ? { blockError: item.blockError } : {}),
      ...(item.blockRemediation !== undefined ? { blockRemediation: item.blockRemediation } : {}),
      ...(item.blockEquivalentCommand !== undefined
        ? { blockEquivalentCommand: item.blockEquivalentCommand }
        : {}),
      cardCount: keptCards.length,
      cookbookCount: keptCookbook.length,
      referenceCount: keptReferences.length,
      cardSlugs: keptCards,
      cookbookSlugs: keptCookbook,
      referenceSlugs: keptReferences,
      ...(item.relatedCandidates !== undefined && item.relatedCandidates.length > 0
        ? { relatedCandidates: item.relatedCandidates }
        : {}),
      ...(omittedCardCount > 0 ? { omittedCardCount } : {}),
      ...(omittedCookbookCount > 0 ? { omittedCookbookCount } : {}),
      ...(omittedReferenceCount > 0 ? { omittedReferenceCount } : {}),
      warningRuleIds: item.warningRuleIds,
    };
  });
}

interface ResolvedGroundPatchContext {
  readonly activeEnginePatch: string | null;
  readonly nativeEngineDataPatch: string | null;
  readonly explicitEnginePatch: string | null;
}

function resolveGroundPatchContext(
  options: GroundLookupOptions,
  store: GameDataStore,
): ResolvedGroundPatchContext {
  if (options.activeEnginePatch !== undefined) {
    const trimmed =
      options.activeEnginePatch !== null && options.activeEnginePatch.trim().length > 0
        ? options.activeEnginePatch.trim()
        : null;
    return {
      activeEnginePatch: options.activeEnginePatch,
      nativeEngineDataPatch: options.activeEnginePatch,
      explicitEnginePatch: trimmed,
    };
  }
  const effectiveEngineDir = options.engineDir ?? store.engineDir;
  const treeLookupOptions = {
    assetsDir: options.assetsDir,
    runtimeDir: options.runtimeDir,
    env: options.env,
  };
  return {
    activeEnginePatch: detectInstalledEnginePatch(effectiveEngineDir, treeLookupOptions),
    nativeEngineDataPatch: detectNativeEngineDataPatch(effectiveEngineDir, treeLookupOptions),
    explicitEnginePatch: null,
  };
}

function runGroundQueryWithPatchContext(
  query: string,
  store: GameDataStore,
  patchCtx: ResolvedGroundPatchContext,
  options: GroundLookupOptions,
): GroundLookupResult {
  const t0 = performance.now();
  const index = store.getFactCardIndex();
  const cookbookBundle = store.getCookbookBundle();
  const referenceIndex = store.getReferenceIndex();
  const refLimit = clampReferenceLimit(options.referenceLimit ?? options.limit);

  const runRaw = (q: string) => {
    const rawBase = queryFactCards(index, q, {
      category: options.category,
      limit: options.limit,
      patch: options.patch,
    });
    const rawCards: EnrichedFactCard[] = rawBase.cards.map((card) => {
      const cardRiskPatch = resolveCardRiskPatch({
        card,
        activeEnginePatch: patchCtx.activeEnginePatch,
        nativeEngineDataPatch: patchCtx.nativeEngineDataPatch,
        explicitEnginePatch: patchCtx.explicitEnginePatch,
      });
      const risk10 = getGround10RiskMeta(card.slug, {
        patchVerified: card.patchVerified,
        activeEnginePatch: cardRiskPatch ?? undefined,
        hook: options.riskHook,
      });
      return {
        ...card,
        risk10,
        ...(risk10?.status === "needs_review_1_0" ? { reviewBadge: "[待复核]" as const } : {}),
      };
    });
    const rawCookbook = queryCookbookEntries(cookbookBundle, q, {
      category: options.category,
      limit: options.limit,
      activeEnginePatch: patchCtx.activeEnginePatch,
    });
    const baseRefs = queryReferenceEntries(referenceIndex, q, {
      category: options.category,
      limit: refLimit,
    });
    let affRefs: readonly Poe2ReferenceEntry[] = [];
    try {
      const affinityCatalog = loadAffinityCatalogFromDir(store.dataDir);
      affRefs = queryAffinityReferenceEntries(affinityCatalog, q, {
        category: options.category,
        limit: refLimit,
      });
    } catch {
      affRefs = [];
    }
    return {
      base: rawBase,
      cards: rawCards,
      cookbookEntries: rawCookbook,
      referenceEntries: mergeGroundReferenceEntries(baseRefs, affRefs, refLimit),
      warnings: rawBase.warnings,
      relatedCandidates: rawBase.relatedCandidates,
    };
  };

  const direct = runRaw(query);
  const fallback =
    direct.cards.length === 0 &&
    direct.cookbookEntries.length === 0 &&
    direct.referenceEntries.length === 0
      ? runGroundZhTwFallback(
          query,
          store,
          { cardLimit: Math.max(1, options.limit ?? 5), refLimit },
          runRaw,
        )
      : null;
  const finalCards = fallback?.cards ?? direct.cards;
  const finalCookbook = fallback?.cookbookEntries ?? direct.cookbookEntries;
  const coreRefs = fallback?.referenceEntries ?? direct.referenceEntries;
  const finalRefs = mergeGroundPackMatches(
    options.runtimeDir ?? store.runtimeDir,
    query,
    {
      patch: options.patch ?? referenceIndex.patch,
      category: options.category,
      limit: refLimit,
      fallbackQueries: () => resolveRuntimeZhTwToEn(getStoreRuntimeZhTwLookup(store), query),
    },
    coreRefs,
  );
  const finalRelated = fallback?.relatedCandidates ?? direct.relatedCandidates;
  const elapsedMs = Math.round((performance.now() - t0) * 1000) / 1000;
  return {
    ok: true,
    game: "poe2",
    patch: direct.base.patch,
    activeEnginePatch: patchCtx.activeEnginePatch,
    query: direct.base.query,
    normalizedQuery: direct.base.normalizedQuery,
    elapsedMs,
    count: finalCards.length,
    cards: finalCards,
    ...(finalRelated !== undefined && finalRelated.length > 0
      ? { relatedCandidates: finalRelated }
      : {}),
    cookbookCount: finalCookbook.length,
    cookbookEntries: finalCookbook,
    referenceCount: finalRefs.length,
    referenceEntries: finalRefs,
    warnings:
      fallback === null ? direct.warnings : mergeGroundWarnings(direct.warnings, fallback.warnings),
  };
}

/**
 * `<15ms` daemon-free PoE2 mechanics grounding query backed by cached `mechanics_facts.json`
 * and `#38` `1.0` risk metadata hooks.
 */
export function groundQuery(query: string, options: GroundLookupOptions = {}): GroundLookupResult {
  const store = options.store ?? getGameDataStore(options);
  const patchCtx = resolveGroundPatchContext(options, store);
  return runGroundQueryWithPatchContext(query, store, patchCtx, options);
}

/**
 * Daemon-free native batch PoE2 mechanics grounding across 1..10 queries with per-query
 * hit/miss status and deterministic cross-query deduplication of cards, Cookbook entries,
 * and warnings.
 */
export function groundBatchQuery(
  rawQueries: readonly string[],
  options: GroundBatchLookupOptions = {},
): GroundBatchLookupResult {
  const t0 = performance.now();
  const queries = normalizeGroundBatchQueries(rawQueries);
  const store = options.store ?? getGameDataStore(options);
  const patchCtx = resolveGroundPatchContext(options, store);
  const limitPerQuery = Math.max(1, options.limit ?? 5);
  const maxTotalCards =
    options.maxTotalCards !== undefined
      ? Math.max(1, options.maxTotalCards)
      : Math.max(limitPerQuery, DEFAULT_GROUND_BATCH_MAX_CARDS);
  const maxTotalCookbookEntries =
    options.maxTotalCookbookEntries !== undefined
      ? Math.max(1, options.maxTotalCookbookEntries)
      : Math.max(limitPerQuery, DEFAULT_GROUND_BATCH_MAX_COOKBOOK);
  const maxTotalReferenceEntries =
    options.maxTotalReferenceEntries !== undefined
      ? Math.min(
          Math.max(1, Math.trunc(options.maxTotalReferenceEntries)),
          DEFAULT_GROUND_BATCH_MAX_REFERENCE,
        )
      : DEFAULT_GROUND_BATCH_MAX_REFERENCE;

  const perQueryResults: GroundLookupResult[] = [];
  const statuses: GroundBatchQueryItemStatus[] = [];
  const missedQueries: string[] = [];
  const blockedQueries: string[] = [];
  const warningMap = new Map<string, HallucinationWarning>();

  for (const query of queries) {
    try {
      const single = runGroundQueryWithPatchContext(query, store, patchCtx, {
        ...options,
        limit: limitPerQuery,
        referenceLimit: clampReferenceLimit(options.referenceLimit ?? limitPerQuery),
      });
      perQueryResults.push(single);
      const hit =
        single.cards.length > 0 ||
        single.cookbookEntries.length > 0 ||
        single.referenceEntries.length > 0;
      if (!hit) {
        missedQueries.push(query);
      }
      for (const warning of single.warnings) {
        const warnKey = `${warning.ruleId}\u0000${warning.warning}`;
        if (!warningMap.has(warnKey)) {
          warningMap.set(warnKey, warning);
        }
      }
      statuses.push({
        query,
        normalizedQuery: single.normalizedQuery,
        hit,
        cardCount: single.cards.length,
        cookbookCount: single.cookbookEntries.length,
        referenceCount: single.referenceEntries.length,
        cardSlugs: single.cards.map((c) => c.slug),
        cookbookSlugs: single.cookbookEntries.map((c) => c.slug),
        referenceSlugs: single.referenceEntries.map((e) => e.slug),
        ...(single.relatedCandidates !== undefined && single.relatedCandidates.length > 0
          ? { relatedCandidates: single.relatedCandidates }
          : {}),
        warningRuleIds: single.warnings.map((w) => w.ruleId),
      });
    } catch (err) {
      if (err instanceof CrossGameError || err instanceof LegacyPatchError) {
        // Isolate cross-game / legacy-patch traps to this single query so valid sibling PoE2 queries still succeed.
        const ruleId =
          err.ruleId ?? (err instanceof CrossGameError ? "CROSS_GAME_BLOCK" : "LEGACY_PATCH_BLOCK");
        blockedQueries.push(query);
        const warning: HallucinationWarning = {
          game: "poe2",
          ruleId,
          category: err instanceof LegacyPatchError ? "legacy_patch" : "false_friend",
          trigger: err.trigger || query,
          warning: err.message,
          poe1Behavior: err.message,
          poe2Behavior: err.remediation ?? "",
          ...(err.remediation !== undefined ? { remediation: err.remediation } : {}),
          sourceRef: ruleId,
        };
        const warnKey = `${warning.ruleId}\u0000${warning.warning}`;
        if (!warningMap.has(warnKey)) {
          warningMap.set(warnKey, warning);
        }
        statuses.push({
          query,
          normalizedQuery: query.toLowerCase(),
          hit: false,
          blocked: true,
          blockCode: err.code,
          blockRuleId: ruleId,
          blockError: err.message,
          ...(err.remediation !== undefined ? { blockRemediation: err.remediation } : {}),
          ...(err.equivalentCommand !== undefined
            ? { blockEquivalentCommand: err.equivalentCommand }
            : {}),
          cardCount: 0,
          cookbookCount: 0,
          referenceCount: 0,
          cardSlugs: [],
          cookbookSlugs: [],
          referenceSlugs: [],
          warningRuleIds: [ruleId],
        });
        continue;
      }
      throw err;
    }
  }

  const cardMerge = selectUniqueBoundedItems(
    perQueryResults.map((r) => r.cards),
    (card) => card.slug.toLowerCase(),
    maxTotalCards,
  );
  const cookbookMerge = selectUniqueBoundedItems(
    perQueryResults.map((r) => r.cookbookEntries),
    (entry) => entry.slug.toLowerCase(),
    maxTotalCookbookEntries,
  );
  const referenceMerge = selectUniqueBoundedItems(
    perQueryResults.map((r) => r.referenceEntries),
    (entry) => entry.slug.toLowerCase(),
    maxTotalReferenceEntries,
  );

  const relatedMerge = selectUniqueBoundedItems(
    perQueryResults.map((r) => r.relatedCandidates ?? []),
    (cand) => cand.slug.toLowerCase(),
    maxTotalCards,
  );

  const anyTruncated = cardMerge.truncated || cookbookMerge.truncated || referenceMerge.truncated;
  const reconciledStatuses = anyTruncated
    ? reconcileBatchQueryStatuses(
        statuses,
        cardMerge.items,
        cookbookMerge.items,
        referenceMerge.items,
      )
    : statuses;

  const elapsedMs = Math.round((performance.now() - t0) * 1000) / 1000;
  const firstResult = perQueryResults[0];
  const patch =
    firstResult !== undefined
      ? firstResult.patch
      : (options.patch ?? store.getFactCardIndex().patch);

  return {
    ok: true,
    game: "poe2",
    batch: true,
    patch,
    activeEnginePatch: patchCtx.activeEnginePatch,
    queries,
    inputQueryCount: rawQueries.length,
    queryCount: queries.length,
    hitQueryCount: queries.length - missedQueries.length - blockedQueries.length,
    missQueryCount: missedQueries.length,
    missedQueries,
    ...(blockedQueries.length > 0
      ? { blockedQueryCount: blockedQueries.length, blockedQueries }
      : {}),
    limitPerQuery,
    results: reconciledStatuses,
    elapsedMs,
    count: cardMerge.items.length,
    totalUniqueCards: cardMerge.totalUnique,
    cards: cardMerge.items,
    ...(relatedMerge.items.length > 0 ? { relatedCandidates: relatedMerge.items } : {}),
    cookbookCount: cookbookMerge.items.length,
    totalUniqueCookbookEntries: cookbookMerge.totalUnique,
    cookbookEntries: cookbookMerge.items,
    referenceCount: referenceMerge.items.length,
    totalUniqueReferenceEntries: referenceMerge.totalUnique,
    referenceEntries: referenceMerge.items,
    truncated: anyTruncated,
    warnings: Array.from(warningMap.values()),
  };
}
