// SPDX-License-Identifier: GPL-3.0-only
/**
 * Base-pool candidate matching, Affinity recognition, and Unique / unmatched explicit mod
 * fallback construction for the PoE2 item inspector.
 * Pure isomorphic module (0 node:* imports).
 */

import { type AffinityCatalogIndex, toItemAffinityModInfo } from "@pob4agents/game-data";
import type { ItemAffinityModInfo } from "@pob4agents/schema";
import { stripNumbersToPattern } from "../catalog/slug_compiler.js";
import type { ModPoolEngine } from "../pool/engine.js";
import type {
  AffixSide,
  CraftingMod,
  CraftStructuredWarning,
  ItemRarity,
  ModEntry,
} from "../types.js";
import { detectDomainAndStrip, type ItemDocument } from "./clipboard_parser.js";
import {
  buildUnresolvedModWarning,
  extractRollValues,
  hybridValsPlausible,
  pickBestModEntry,
} from "./mod_matcher.js";

export interface BasePoolMatchAttempt {
  readonly chosen: ModEntry | null;
  readonly cleanMod: string;
  readonly matchedLookup: string;
  readonly matchedCands: readonly ModEntry[];
  readonly matchedVals: readonly number[];
  readonly consumed: number;
}

export function matchBasePoolModLine(params: {
  readonly doc: ItemDocument;
  readonly idx: number;
  readonly cleanedText: string;
  readonly lookupMod: string;
  readonly domain: string;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly patMap: ReadonlyMap<string, readonly ModEntry[]>;
  readonly catScalar: number;
  readonly engine: ModPoolEngine;
}): BasePoolMatchAttempt {
  const curLine = params.doc.rawModLines[params.idx];
  let cleanMod = params.cleanedText;
  let matchedLookup = params.lookupMod;
  let chosen: ModEntry | null = null;
  let matchedCands: readonly ModEntry[] = [];
  let matchedVals: number[] = [];
  let consumed = 1;

  if (curLine !== undefined && params.idx + 1 < params.doc.rawModLines.length) {
    const nxtLine = params.doc.rawModLines[params.idx + 1];
    if (nxtLine !== undefined) {
      const nxt = detectDomainAndStrip(nxtLine.rawLine);
      if (
        nxt.domain === params.domain &&
        nxt.fractured === params.fractured &&
        nxt.isCrafted === params.isCrafted &&
        nxt.isDesecrated === params.isDesecrated
      ) {
        const nxtTr = params.engine.store.l10n.translateZhStatLine(nxt.cleanedText);
        const comboLookup = `${params.lookupMod}\n${nxtTr.text}`;
        const comboRaw = `${cleanMod}\n${nxt.cleanedText}`;
        const cands = params.patMap.get(stripNumbersToPattern(comboLookup)) ?? [];
        if (cands.length > 0) {
          const cvals = extractRollValues(comboLookup, comboRaw);
          const bothStandalone =
            (params.patMap.get(stripNumbersToPattern(params.lookupMod))?.length ?? 0) > 0 &&
            (params.patMap.get(stripNumbersToPattern(nxtTr.text))?.length ?? 0) > 0;
          if (!bothStandalone || hybridValsPlausible(cands, cvals, params.catScalar)) {
            const cand = pickBestModEntry(cands, {
              ilvl: params.doc.ilvl,
              sideHint: curLine.sideHint,
              tierHint: curLine.tierHint,
              nameHint: curLine.nameHint,
              isCrafted: params.isCrafted,
              isDesecrated: params.isDesecrated,
              vals: cvals,
              catalystScalar: params.catScalar,
            });
            if (cand !== null) {
              chosen = cand;
              cleanMod = comboRaw;
              matchedLookup = comboLookup;
              matchedCands = cands;
              matchedVals = cvals;
              consumed = 2;
            }
          }
        }
      }
    }
  }

  if (chosen === null && curLine !== undefined) {
    const cands = params.patMap.get(stripNumbersToPattern(params.lookupMod)) ?? [];
    const cvals = extractRollValues(params.lookupMod, cleanMod);
    chosen = pickBestModEntry(cands, {
      ilvl: params.doc.ilvl,
      sideHint: curLine.sideHint,
      tierHint: curLine.tierHint,
      nameHint: curLine.nameHint,
      isCrafted: params.isCrafted,
      isDesecrated: params.isDesecrated,
      vals: cvals,
      catalystScalar: params.catScalar,
    });
    if (chosen !== null) {
      matchedCands = cands;
      matchedVals = cvals;
    }
  }

  return { chosen, cleanMod, matchedLookup, matchedCands, matchedVals, consumed };
}

export interface AffinityMatchedResult {
  readonly craftMod: CraftingMod;
  readonly affinity: ItemAffinityModInfo;
  readonly modId: string;
  readonly familyId: string;
  readonly displayTier: number;
  readonly translatedText: string;
}

/** Match an Affinity explicit line (`Pale Sovereign's Demand`) against the catalog index. */
export function matchAffinityModLine(params: {
  readonly cleanMod: string;
  readonly lookupMod: string;
  readonly side: AffixSide;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
}): AffinityMatchedResult | null {
  const entry =
    params.affinityCatalog?.lookupByText(params.cleanMod) ??
    params.affinityCatalog?.lookupByText(params.lookupMod) ??
    null;
  if (entry === null) {
    return null;
  }
  const affinity = toItemAffinityModInfo(params.cleanMod, entry);
  const familyId = `affinity_${entry.tier}_${entry.key}`;
  const displayTier = entry.tier === "greater" ? 1 : entry.tier === "moderate" ? 2 : 3;
  const craftMod: CraftingMod = {
    modId: entry.statId,
    modType: familyId,
    familyId,
    families: [familyId],
    affixSide: params.side,
    displayTier,
    requiredLevel: 1,
    statText: params.cleanMod,
    sourcePool: "affinity",
    addsTags: [],
    modTags: [...entry.requiredTags],
    fractured: params.fractured,
    isCrafted: params.isCrafted,
    isDesecrated: params.isDesecrated,
    isAbyssMark: false,
  };
  return {
    craftMod,
    affinity,
    modId: entry.statId,
    familyId,
    displayTier,
    translatedText: entry.grantTextEn,
  };
}

export interface UnmatchedModFallbackResult {
  readonly cm: CraftingMod;
  readonly imFields: {
    readonly rawText: string;
    readonly translatedText: string;
    readonly modId: string;
    readonly affixSide: AffixSide;
    readonly sourcePool: string;
    readonly familyId: string;
    readonly displayTier: number;
    readonly requiredLevel: number;
    readonly isCrafted: boolean;
    readonly fractured: boolean;
    readonly isDesecrated: boolean;
    readonly resolved: boolean;
    readonly weightConfidence: "exact_deterministic" | "unmeasured";
    readonly affinity?: ItemAffinityModInfo | undefined;
  };
  readonly affinity: ItemAffinityModInfo | null;
  readonly warning: CraftStructuredWarning | null;
}

function buildAffinityFallbackResult(params: {
  readonly cleanMod: string;
  readonly lookupMod: string;
  readonly side: AffixSide;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
}): UnmatchedModFallbackResult | null {
  const affinitySide: AffixSide = params.side === "suffix" ? "suffix" : "prefix";
  const affMatched = matchAffinityModLine({ ...params, side: affinitySide });
  if (affMatched === null) return null;
  return {
    cm: affMatched.craftMod,
    imFields: {
      rawText: params.cleanMod,
      translatedText: affMatched.translatedText,
      modId: affMatched.modId,
      affixSide: affinitySide,
      sourcePool: "affinity",
      familyId: affMatched.familyId,
      displayTier: affMatched.displayTier,
      requiredLevel: 1,
      isCrafted: params.isCrafted,
      fractured: params.fractured,
      isDesecrated: params.isDesecrated,
      resolved: true,
      weightConfidence: "exact_deterministic",
      affinity: affMatched.affinity,
    },
    affinity: affMatched.affinity,
    warning: null,
  };
}

/** Resolve a non-pool modifier line as an Affinity grant or an unresolved mod with warning. */
export function buildUnmatchedModPair(params: {
  readonly idx: number;
  readonly cleanMod: string;
  readonly lookupMod: string;
  readonly side: AffixSide;
  readonly tierHint: number | null;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly baseSlug: string;
  readonly rarity: ItemRarity;
  readonly translated: boolean;
  readonly inGlobalModPool: boolean;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
}): UnmatchedModFallbackResult {
  const aff = buildAffinityFallbackResult(params);
  if (aff !== null) return aff;
  const syn = `Unresolved_${params.idx}`;
  return {
    cm: {
      modId: syn,
      modType: syn,
      familyId: syn,
      families: [syn],
      affixSide: params.side,
      displayTier: params.tierHint ?? 1,
      requiredLevel: 1,
      statText: params.cleanMod,
      sourcePool: "unknown",
      addsTags: [],
      modTags: [],
      fractured: params.fractured,
      isCrafted: params.isCrafted,
      isDesecrated: params.isDesecrated,
      isAbyssMark: false,
    },
    imFields: {
      rawText: params.cleanMod,
      translatedText: params.lookupMod,
      modId: syn,
      affixSide: params.side,
      sourcePool: "unknown",
      familyId: syn,
      displayTier: params.tierHint ?? 1,
      requiredLevel: 1,
      isCrafted: params.isCrafted,
      fractured: params.fractured,
      isDesecrated: params.isDesecrated,
      resolved: false,
      weightConfidence: "unmeasured",
    },
    affinity: null,
    warning: buildUnresolvedModWarning({
      cleanMod: params.cleanMod,
      baseSlug: params.baseSlug,
      rarity: params.rarity,
      translated: params.translated,
      inGlobalModPool: params.inGlobalModPool,
    }),
  };
}

/** Build an inspection record for a Unique explicit mod without forcing Rare prefix/suffix slots. */
export function buildUniqueModPair(params: {
  readonly idx: number;
  readonly cleanMod: string;
  readonly lookupMod: string;
  readonly sideHint: AffixSide | null;
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly baseSlug: string;
  readonly translated: boolean;
  readonly basePoolMatch: ModEntry | null;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
}): UnmatchedModFallbackResult {
  const aff = buildAffinityFallbackResult({
    ...params,
    side: params.sideHint ?? "prefix",
  });
  if (aff !== null) return aff;
  const matched = params.basePoolMatch;
  const modId = matched?.modId ?? `Unique_${params.idx}`;
  const familyId = matched?.familyId ?? modId;
  const sourcePool = params.isDesecrated ? "desecrated" : "unique";
  const warning =
    !params.translated || matched === null
      ? buildUnresolvedModWarning({
          cleanMod: params.cleanMod,
          baseSlug: params.baseSlug,
          rarity: "UNIQUE",
          translated: params.translated,
          inGlobalModPool: false,
        })
      : null;
  return {
    cm: {
      modId,
      modType: matched?.modType ?? modId,
      familyId,
      families: matched?.families ?? [familyId],
      affixSide: "none",
      displayTier: matched?.displayTier ?? 1,
      requiredLevel: matched?.requiredLevel ?? 1,
      statText: params.cleanMod,
      sourcePool,
      addsTags: [],
      modTags: matched?.modTags ?? [],
      fractured: params.fractured,
      isCrafted: params.isCrafted,
      isDesecrated: params.isDesecrated,
      isAbyssMark: false,
    },
    imFields: {
      rawText: params.cleanMod,
      translatedText: params.lookupMod,
      modId,
      affixSide: "none",
      sourcePool,
      familyId,
      displayTier: matched?.displayTier ?? 1,
      requiredLevel: matched?.requiredLevel ?? 1,
      isCrafted: params.isCrafted,
      fractured: params.fractured,
      isDesecrated: params.isDesecrated,
      resolved: params.translated,
      weightConfidence: params.translated ? "exact_deterministic" : "unmeasured",
    },
    affinity: null,
    warning,
  };
}
