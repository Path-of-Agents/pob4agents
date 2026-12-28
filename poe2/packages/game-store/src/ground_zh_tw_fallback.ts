// SPDX-License-Identifier: GPL-3.0-only
import type { GroundCookbookMatch, RelatedFactCandidate } from "@pob4agents/game-data";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";
import { mergeGroundWarnings } from "./ground_match_helpers.js";
import type { EnrichedFactCard } from "./ground_query.js";
import type { GameDataStore } from "./store.js";
import { getStoreRuntimeZhTwLookup, resolveRuntimeZhTwToEn } from "./zh_tw_runtime.js";

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

export interface GroundRawMatchSet {
  readonly cards: readonly EnrichedFactCard[];
  readonly cookbookEntries: readonly GroundCookbookMatch[];
  readonly referenceEntries: readonly Poe2ReferenceEntry[];
  readonly relatedCandidates?: readonly RelatedFactCandidate[] | undefined;
  readonly warnings: readonly HallucinationWarning[];
}

/**
 * Fallback for Traditional Chinese (`zh-rTW`) queries when local PobTools-zh runtime dictionaries
 * exist and the direct query yielded zero hits across cards, cookbook, and reference entries.
 */
export function runGroundZhTwFallback(
  query: string,
  store: GameDataStore,
  limits: { readonly cardLimit: number; readonly refLimit: number },
  runSingle: (enQuery: string) => GroundRawMatchSet,
): GroundRawMatchSet | null {
  if (!CJK_CHAR_RE.test(query)) {
    return null;
  }
  const enCandidates = resolveRuntimeZhTwToEn(getStoreRuntimeZhTwLookup(store), query);
  if (enCandidates.length === 0) {
    return null;
  }

  const cards: EnrichedFactCard[] = [];
  const seenCards = new Set<string>();
  const cookbookEntries: GroundCookbookMatch[] = [];
  const seenCookbook = new Set<string>();
  const referenceEntries: Poe2ReferenceEntry[] = [];
  const seenRefs = new Set<string>();
  const warnings: HallucinationWarning[] = [];
  let relatedCandidates: readonly RelatedFactCandidate[] | undefined;

  for (const enQuery of enCandidates) {
    const sub = runSingle(enQuery);
    warnings.push(...sub.warnings);
    for (const card of sub.cards) {
      const k = card.slug.toLowerCase();
      if (!seenCards.has(k) && cards.length < limits.cardLimit) {
        seenCards.add(k);
        cards.push(card);
      }
    }
    if (
      (relatedCandidates === undefined || relatedCandidates.length === 0) &&
      sub.relatedCandidates !== undefined &&
      sub.relatedCandidates.length > 0
    ) {
      relatedCandidates = sub.relatedCandidates;
    }
    for (const entry of sub.cookbookEntries) {
      const k = entry.slug.toLowerCase();
      if (!seenCookbook.has(k) && cookbookEntries.length < limits.cardLimit) {
        seenCookbook.add(k);
        cookbookEntries.push(entry);
      }
    }
    for (const entry of sub.referenceEntries) {
      const k = entry.slug.toLowerCase();
      if (!seenRefs.has(k) && referenceEntries.length < limits.refLimit) {
        seenRefs.add(k);
        referenceEntries.push(entry);
      }
    }
  }

  if (cards.length === 0 && cookbookEntries.length === 0 && referenceEntries.length === 0) {
    return null;
  }
  return {
    cards,
    cookbookEntries,
    referenceEntries,
    relatedCandidates,
    warnings: mergeGroundWarnings(warnings),
  };
}
