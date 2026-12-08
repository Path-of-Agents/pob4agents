// SPDX-License-Identifier: GPL-3.0-only
import { performance } from "node:perf_hooks";
import {
  type FactCard,
  type GroundCookbookMatch,
  queryCookbookEntries,
  queryFactCards,
} from "@pob4agents/core";
import type { HallucinationWarning } from "@pob4agents/schema";
import {
  type Ground10RiskMeta,
  type GroundRiskOverrideHook,
  getGround10RiskMeta,
} from "./ground_risk_1_0.js";
import { detectInstalledEnginePatch } from "./ground_verify.js";
import { type GameDataStore, type GameDataStoreOptions, getGameDataStore } from "./store.js";

export {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  type VerifyGroundFactCardsOptions,
  verifyGroundFactCards,
} from "./ground_verify.js";

export interface EnrichedFactCard extends FactCard {
  readonly risk10: Ground10RiskMeta | null;
  readonly reviewBadge?: "[待复核]" | undefined;
}

export interface GroundLookupOptions extends GameDataStoreOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly patch?: string | undefined;
  readonly activeEnginePatch?: string | undefined;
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
  readonly cookbookCount: number;
  readonly cookbookEntries: readonly GroundCookbookMatch[];
  readonly warnings: readonly HallucinationWarning[];
}

/**
 * `<15ms` daemon-free PoE2 mechanics grounding query backed by cached `mechanics_facts.json`
 * and `#38` `1.0` risk metadata hooks.
 */
export function groundQuery(query: string, options: GroundLookupOptions = {}): GroundLookupResult {
  const t0 = performance.now();
  const store = options.store ?? getGameDataStore(options);
  const index = store.getFactCardIndex();
  const effectiveEnginePatch =
    options.activeEnginePatch ?? detectInstalledEnginePatch(options.engineDir ?? store.engineDir);
  const base = queryFactCards(index, query, {
    category: options.category,
    limit: options.limit,
    patch: options.patch,
  });
  const cards: EnrichedFactCard[] = base.cards.map((card) => {
    const risk10 = getGround10RiskMeta(card.slug, {
      patchVerified: card.patchVerified,
      activeEnginePatch: effectiveEnginePatch ?? undefined,
      hook: options.riskHook,
    });
    return {
      ...card,
      risk10,
      ...(risk10?.status === "needs_review_1_0" ? { reviewBadge: "[待复核]" as const } : {}),
    };
  });
  const cookbookBundle = store.getCookbookBundle();
  const cookbookEntries = queryCookbookEntries(cookbookBundle, query, {
    category: options.category,
    limit: options.limit,
    activeEnginePatch: effectiveEnginePatch,
  });
  const elapsedMs = Math.round((performance.now() - t0) * 1000) / 1000;
  return {
    ok: true,
    game: "poe2",
    patch: base.patch,
    activeEnginePatch: effectiveEnginePatch,
    query: base.query,
    normalizedQuery: base.normalizedQuery,
    elapsedMs,
    count: cards.length,
    cards,
    cookbookCount: cookbookEntries.length,
    cookbookEntries,
    warnings: base.warnings,
  };
}
