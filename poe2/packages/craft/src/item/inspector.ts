// SPDX-License-Identifier: GPL-3.0-only
/**
 * Trilingual (EN / TW / CN) PoE2 item affix inspector, base pool inspector, and legality audit (1.0 rules aligned).
 * Integrates fixes #34-B1, #34-B2, #34-B3, #34-B5, #34-B6.
 * Pure isomorphic module (0 node:* imports).
 */

import {
  type AffinityCatalogIndex,
  detectUniqueOnlyVerisiumBase,
  formatUniqueOnlyBaseMessage,
} from "@pob4agents/game-data";
import type { ItemAffinityModInfo } from "@pob4agents/schema";
import { buildBoundaryDisclosure } from "../catalog/base_catalog.js";
import { detectDomainAndStrip, type ItemDocument, parseItemDocument } from "./clipboard_parser.js";
import {
  appendBaseMetaWarnings,
  appendItemLegalityChecks,
  appendRuneAndCorruptionWarnings,
  checkOutOfRangeWarning,
  detectSpecialRuneSlotBonuses,
  extractItemRuneSockets,
} from "./mod_matcher.js";
import {
  buildUniqueModPair,
  buildUnmatchedModPair,
  matchBasePoolModLine,
} from "./mod_resolution.js";

export { isOmenOfPutrefactionItem, pickBestModEntry } from "./mod_matcher.js";

import { stripNumbersToPattern } from "../catalog/slug_compiler.js";
import type { ModPoolEngine } from "../pool/engine.js";
import { computeNextStepOutcomes, type NextStepOutcomesReport } from "../pool/outcomes.js";
import { UnknownBaseError } from "../rules/errors.js";
import {
  collectCraft10ItemAdvisories,
  collectForgemarkAdvisories,
  detectForgemarkModLines,
  getCraft10LeverNote,
} from "../rules/patch10_advisories.js";
import {
  computeOpenSlots,
  countCraftedMods,
  countDesecratedMods,
  craftingModFromEntry,
  createCraftingState,
  hasFracturedCraftedMod,
  hasFracturedMod,
  maxSlotsForRarity,
} from "../rules/state_helpers.js";
import { CRAFT_VERSION_RULES, countFracturableMods } from "../rules/version_rules.js";
import type {
  AffixSide,
  BaseItemEntry,
  CraftBoundaryDisclosure,
  CraftingMod,
  CraftingState,
  CraftRealm,
  CraftStructuredWarning,
  ItemCategory,
  ItemRarity,
  StaleBaseWarning,
  WeightConfidence,
  WhittlingReport,
} from "../types.js";

export interface InspectedMod {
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
  readonly weightConfidence: WeightConfidence;
  readonly affinity?: ItemAffinityModInfo | undefined;
}

export interface CraftedSlotSummary {
  readonly count: number;
  readonly max: number;
  readonly occupied: boolean;
}

export interface ItemInspectionReport {
  readonly game: "poe2";
  readonly patch: string;
  readonly realmHint: CraftRealm;
  readonly itemCategory: ItemCategory;
  readonly rarity: ItemRarity;
  readonly itemName: string;
  readonly baseType: string;
  readonly baseSlug: string;
  readonly ilvl: number;
  readonly quality: number;
  readonly catalystTag: string | null;
  readonly usesRemaining: number | null;
  readonly corrupted: boolean;
  readonly sanctified: boolean;
  readonly existingRunes: readonly string[];
  readonly socketBoundRunes: readonly string[];
  readonly replaceableRuneSockets: number | null;
  readonly maxPrefixes: number;
  readonly maxSuffixes: number;
  readonly openPrefixes: number;
  readonly openSuffixes: number;
  readonly openTotal: number;
  readonly prefixes: readonly InspectedMod[];
  readonly suffixes: readonly InspectedMod[];
  readonly unknownAffixes: readonly InspectedMod[];
  readonly implicits: readonly string[];
  readonly affinities: readonly ItemAffinityModInfo[];
  readonly craftedModCount: number;
  readonly craftedSlot: CraftedSlotSummary;
  readonly desecratedModCount: number;
  readonly fracturableModCount: number;
  readonly canFracture: boolean;
  readonly fracturedCraftedLocked: boolean;
  readonly isLegal055: boolean;
  readonly legalityIssues: readonly string[];
  readonly warnings: readonly string[];
  readonly structuredWarnings: readonly CraftStructuredWarning[];
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly boundaryDisclosure: CraftBoundaryDisclosure | null;
  readonly whittlingPreview: WhittlingReport | null;
  readonly state: CraftingState;
  readonly document: ItemDocument;
}

export interface BasePoolInspectionReport {
  readonly game: "poe2";
  readonly mode: "base_pool";
  readonly patch: string;
  readonly baseType: string;
  readonly baseSlug: string;
  readonly itemCategory: ItemCategory;
  readonly ilvl: number;
  readonly maxPrefixes: number;
  readonly maxSuffixes: number;
  readonly hasMeasuredWeights: boolean;
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly boundaryDisclosure: CraftBoundaryDisclosure | null;
  readonly warnings: readonly string[];
  readonly structuredWarnings: readonly CraftStructuredWarning[];
  readonly outcomesReport: NextStepOutcomesReport;
}

interface ResolvedLinesResult {
  readonly prefixes: InspectedMod[];
  readonly suffixes: InspectedMod[];
  readonly unknownAffixes: InspectedMod[];
  readonly implicits: string[];
  readonly runeModPairs: Array<readonly [string, string]>;
  readonly craftMods: CraftingMod[];
  readonly affinities: ItemAffinityModInfo[];
}

function pushInspectedMod(
  im: InspectedMod,
  prefixes: InspectedMod[],
  suffixes: InspectedMod[],
  unknownAffixes: InspectedMod[],
): void {
  if (im.affixSide === "prefix") prefixes.push(im);
  else if (im.affixSide === "suffix") suffixes.push(im);
  else unknownAffixes.push(im);
}

function resolveDocumentModLines(
  doc: ItemDocument,
  base: BaseItemEntry,
  engine: ModPoolEngine,
  warnings: string[],
  structuredWarnings: CraftStructuredWarning[],
  affinityCatalog?: AffinityCatalogIndex | undefined,
): ResolvedLinesResult {
  const { patMap, hybridSublinePats } = engine.store.getInspectorSlugIndex(base.poe2dbSlug);
  const catScalar = doc.catalystTag !== null && doc.quality > 0 ? 1.0 + doc.quality / 100.0 : 1.0;

  const implicits: string[] = [...doc.implicits];
  const runeModPairs: Array<readonly [string, string]> = [];
  const prefixes: InspectedMod[] = [];
  const suffixes: InspectedMod[] = [];
  const unknownAffixes: InspectedMod[] = [];
  const craftMods: CraftingMod[] = [];
  const affinities: ItemAffinityModInfo[] = [];

  for (const impLine of doc.implicits) {
    const impDom = detectDomainAndStrip(impLine);
    if (impDom.domain === "rune") {
      const impTr = engine.store.l10n.translateZhStatLine(impDom.cleanedText);
      runeModPairs.push([impDom.cleanedText, impTr.text]);
    }
  }

  let idx = 0;
  while (idx < doc.rawModLines.length) {
    const curLine = doc.rawModLines[idx];
    if (curLine === undefined) break;
    const { cleanedText, domain, fractured, isCrafted, isDesecrated } = detectDomainAndStrip(
      curLine.rawLine,
    );
    const effectiveDomain =
      domain === "explicit" &&
      (curLine.sideHint === "implicit" ||
        curLine.sideHint === "enchant" ||
        curLine.sideHint === "rune")
        ? curLine.sideHint
        : domain;
    if (
      effectiveDomain === "implicit" ||
      effectiveDomain === "enchant" ||
      effectiveDomain === "rune"
    ) {
      implicits.push(curLine.rawLine);
      if (effectiveDomain === "rune") {
        const runeTr = engine.store.l10n.translateZhStatLine(cleanedText);
        runeModPairs.push([cleanedText, runeTr.text]);
      }
      idx += 1;
      continue;
    }

    const tr = engine.store.l10n.translateZhStatLine(cleanedText);
    const lookupMod = tr.text;
    const attempt = matchBasePoolModLine({
      doc,
      idx,
      cleanedText,
      lookupMod,
      domain,
      fractured,
      isCrafted,
      isDesecrated,
      patMap,
      catScalar,
      engine,
    });

    if (doc.rarity === "UNIQUE") {
      const uniquePair = buildUniqueModPair({
        idx,
        cleanMod: attempt.cleanMod,
        lookupMod: attempt.matchedLookup,
        sideHint: curLine.sideHint,
        fractured,
        isCrafted,
        isDesecrated,
        baseSlug: base.poe2dbSlug,
        translated: tr.translated,
        basePoolMatch: attempt.chosen,
        affinityCatalog,
      });
      if (uniquePair.affinity !== null) affinities.push(uniquePair.affinity);
      if (uniquePair.warning !== null) {
        structuredWarnings.push(uniquePair.warning);
        if (uniquePair.warning.severity !== "info") warnings.push(uniquePair.warning.message);
      }
      craftMods.push(uniquePair.cm);
      pushInspectedMod(uniquePair.imFields, prefixes, suffixes, unknownAffixes);
      idx += attempt.consumed;
      continue;
    }

    let cm: CraftingMod;
    let im: InspectedMod;
    if (attempt.chosen !== null) {
      const oorWarn = checkOutOfRangeWarning(
        attempt.matchedLookup,
        attempt.matchedCands,
        attempt.matchedVals,
        catScalar,
        hybridSublinePats,
      );
      if (oorWarn !== null) {
        warnings.push(oorWarn);
        structuredWarnings.push({ code: "OUT_OF_RANGE", severity: "warning", message: oorWarn });
      }
      const effCrafted = isCrafted || (!isDesecrated && attempt.chosen.isCraftedPool);
      const effDesec = isDesecrated || attempt.chosen.sourcePool === "desecrated";
      cm = craftingModFromEntry(attempt.chosen, {
        fractured,
        isCrafted: effCrafted,
        isDesecrated: effDesec,
      });
      im = {
        rawText: attempt.cleanMod,
        translatedText: attempt.matchedLookup,
        modId: attempt.chosen.modId,
        affixSide: attempt.chosen.affixSide,
        sourcePool: attempt.chosen.sourcePool,
        familyId: attempt.chosen.familyId,
        displayTier: attempt.chosen.displayTier,
        requiredLevel: attempt.chosen.requiredLevel,
        isCrafted: effCrafted,
        fractured,
        isDesecrated: effDesec,
        resolved: true,
        weightConfidence: attempt.chosen.weightConfidence,
      };
    } else {
      const globalSide = engine.store.getGlobalModSideMap().get(stripNumbersToPattern(lookupMod));
      const side: AffixSide =
        curLine.sideHint ??
        (globalSide === "prefix" || globalSide === "suffix" ? globalSide : "none");
      const fallback = buildUnmatchedModPair({
        idx,
        cleanMod: attempt.cleanMod,
        lookupMod,
        side,
        tierHint: curLine.tierHint,
        fractured,
        isCrafted,
        isDesecrated,
        baseSlug: base.poe2dbSlug,
        rarity: doc.rarity,
        translated: tr.translated,
        inGlobalModPool: globalSide !== undefined,
        affinityCatalog,
      });
      cm = fallback.cm;
      im = fallback.imFields;
      if (fallback.affinity !== null) affinities.push(fallback.affinity);
      if (fallback.warning !== null) {
        warnings.push(fallback.warning.message);
        structuredWarnings.push(fallback.warning);
      }
    }

    craftMods.push(cm);
    pushInspectedMod(im, prefixes, suffixes, unknownAffixes);
    idx += attempt.consumed;
  }

  return { prefixes, suffixes, unknownAffixes, implicits, runeModPairs, craftMods, affinities };
}

function resolveDocumentBase(
  doc: ItemDocument,
  engine: ModPoolEngine,
  baseOverride: string | undefined,
  warnings: string[],
  structuredWarnings: CraftStructuredWarning[],
): {
  readonly itemName: string;
  readonly rawBaseStr: string;
  readonly base: BaseItemEntry;
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly boundaryDisclosure: CraftBoundaryDisclosure | null;
} {
  let itemName: string;
  let baseStr: string;
  if (baseOverride !== undefined && baseOverride.trim().length > 0) {
    baseStr = baseOverride.trim();
    itemName = doc.headerNames[0] ?? baseStr;
  } else if (doc.headerNames.length >= 2) {
    itemName = doc.headerNames[0] ?? "";
    baseStr = doc.headerNames[1] ?? "";
  } else if (doc.headerNames.length === 1) {
    itemName = doc.headerNames[0] ?? "";
    baseStr = itemName;
  } else {
    throw new UnknownBaseError("", engine.store.l10n.suggestBases("", 5));
  }
  const baseRes = engine.resolveBaseDetailed(baseStr, { allowUniqueOnlyBase: true });
  const base = baseRes.base;
  const boundaryDisclosure = buildBoundaryDisclosure(base.itemCategory);
  appendBaseMetaWarnings(
    baseRes.staleBaseWarning,
    boundaryDisclosure,
    warnings,
    structuredWarnings,
    true,
  );
  return {
    itemName,
    rawBaseStr: baseStr,
    base,
    staleBaseWarning: baseRes.staleBaseWarning,
    boundaryDisclosure,
  };
}

export interface InspectItemOptions {
  readonly baseOverride?: string;
  readonly ilvlOverride?: number;
  readonly socketBoundRuneNames?: ReadonlySet<string>;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
}

export function inspectItemText(
  rawText: string,
  engine: ModPoolEngine,
  options?: InspectItemOptions,
): ItemInspectionReport {
  const doc = parseItemDocument(rawText, engine.store, options?.ilvlOverride);
  const warnings: string[] = [];
  const structuredWarnings: CraftStructuredWarning[] = [];
  const legalityIssues: string[] = [...doc.legalityIssues];
  for (const issue of doc.legalityIssues) {
    structuredWarnings.push({ code: "POE1_METACRAFT", severity: "error", message: issue });
  }

  const { itemName, rawBaseStr, base, staleBaseWarning, boundaryDisclosure } = resolveDocumentBase(
    doc,
    engine,
    options?.baseOverride,
    warnings,
    structuredWarnings,
  );

  if (doc.rarity !== "UNIQUE") {
    const uniqueOnlyHit = detectUniqueOnlyVerisiumBase(rawBaseStr, base.name);
    if (uniqueOnlyHit !== null) {
      const msg = formatUniqueOnlyBaseMessage(uniqueOnlyHit, { rarity: doc.rarity });
      legalityIssues.push(msg);
      warnings.push(msg);
      structuredWarnings.push({
        code: "UNIQUE_ONLY_VERISIUM_BASE",
        severity: "error",
        message: msg,
        details: {
          canonicalEn: uniqueOnlyHit.canonicalEn,
          rawBase: uniqueOnlyHit.rawBase,
          tier: uniqueOnlyHit.tier,
          rarity: doc.rarity,
          uniqueCarriers: [...uniqueOnlyHit.uniqueCarriers],
        },
      });
    }
  }

  const { prefixes, suffixes, unknownAffixes, implicits, runeModPairs, craftMods, affinities } =
    resolveDocumentModLines(
      doc,
      base,
      engine,
      warnings,
      structuredWarnings,
      options?.affinityCatalog,
    );
  const state = createCraftingState(base, doc.ilvl, {
    rarity: doc.rarity,
    mods: craftMods,
    quality: doc.quality,
    catalystTag: doc.catalystTag,
    corrupted: doc.corrupted,
    sanctified: doc.sanctified,
  });
  const runeState = extractItemRuneSockets(rawText, options?.socketBoundRuneNames);
  const runeBonuses = detectSpecialRuneSlotBonuses(runeModPairs, runeState.existingRunes);
  const [maxP, baseMaxS] = maxSlotsForRarity(state);
  const effectiveMaxSuffixes =
    doc.rarity === "RARE" || doc.rarity === "MAGIC"
      ? baseMaxS + runeBonuses.extraSuffixes
      : baseMaxS;
  const effectiveMaxCrafted =
    CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted + runeBonuses.extraCrafted;
  const openSlots = computeOpenSlots({
    maxP,
    maxS: effectiveMaxSuffixes,
    knownP: prefixes.length,
    knownS: suffixes.length,
    unknown: unknownAffixes.length,
  });
  const craftedCount = countCraftedMods(state);
  const desecratedCount = countDesecratedMods(state);
  const fracturableCount = countFracturableMods(craftMods);
  const hasFractured = hasFracturedMod(state);
  const canFracture =
    doc.rarity === "RARE" &&
    !doc.corrupted &&
    !doc.sanctified &&
    !doc.mirrored &&
    !hasFractured &&
    fracturableCount >= CRAFT_VERSION_RULES.singleItemModCaps.fractureMinFracturableMods;
  const fracCraftLocked = hasFracturedCraftedMod(state);

  appendItemLegalityChecks({
    rarity: doc.rarity,
    corrupted: doc.corrupted,
    baseName: base.name,
    prefixes,
    suffixes,
    unknownAffixes,
    maxP,
    maxS: effectiveMaxSuffixes,
    maxCrafted: effectiveMaxCrafted,
    craftedCount,
    desecratedCount,
    fracCraftLocked,
    legalityIssues,
    warnings,
    structuredWarnings,
  });
  appendRuneAndCorruptionWarnings(
    runeState,
    doc.corrupted,
    doc.sanctified,
    warnings,
    structuredWarnings,
  );

  for (const note of collectCraft10ItemAdvisories({
    rarity: doc.rarity,
    baseSlug: base.poe2dbSlug,
    quality: doc.quality,
    corrupted: doc.corrupted,
    sanctified: doc.sanctified,
    mirrored: doc.mirrored,
    mods: [...prefixes, ...suffixes, ...unknownAffixes],
  })) {
    warnings.push(note);
  }

  const forgemarkLines = detectForgemarkModLines([
    ...implicits,
    ...doc.rawModLines.map((m) => m.rawLine),
  ]);
  if (forgemarkLines.hasForgemark || forgemarkLines.hasBloodmark) {
    for (const note of collectForgemarkAdvisories({
      ilvl: doc.ilvl,
      hasFractured,
      hasForgemark: forgemarkLines.hasForgemark,
      hasBloodmark: forgemarkLines.hasBloodmark,
      corrupted: doc.corrupted,
      sanctified: doc.sanctified,
      mirrored: doc.mirrored,
    })) {
      warnings.push(note);
    }
  }

  const whittlingPreview =
    doc.rarity === "RARE" && craftMods.length > 0 ? engine.analyzeWhittling(state) : null;

  return {
    game: "poe2",
    patch: engine.patch,
    realmHint: doc.realmHint,
    itemCategory: base.itemCategory,
    rarity: doc.rarity,
    itemName,
    baseType: base.name,
    baseSlug: base.poe2dbSlug,
    ilvl: doc.ilvl,
    quality: doc.quality,
    catalystTag: doc.catalystTag,
    usesRemaining: doc.usesRemaining,
    corrupted: doc.corrupted,
    sanctified: doc.sanctified,
    existingRunes: runeState.existingRunes,
    socketBoundRunes: runeState.socketBoundRunes,
    replaceableRuneSockets: runeState.replaceableRuneSockets,
    maxPrefixes: maxP,
    maxSuffixes: effectiveMaxSuffixes,
    openPrefixes: openSlots.openPrefixes,
    openSuffixes: openSlots.openSuffixes,
    openTotal: openSlots.openTotal,
    prefixes,
    suffixes,
    unknownAffixes,
    implicits,
    affinities,
    craftedModCount: craftedCount,
    craftedSlot: {
      count: craftedCount,
      max: effectiveMaxCrafted,
      occupied: craftedCount >= effectiveMaxCrafted,
    },
    desecratedModCount: desecratedCount,
    fracturableModCount: fracturableCount,
    canFracture,
    fracturedCraftedLocked: fracCraftLocked,
    isLegal055: legalityIssues.length === 0,
    legalityIssues,
    warnings,
    structuredWarnings,
    staleBaseWarning,
    boundaryDisclosure,
    whittlingPreview,
    state,
    document: doc,
  };
}

export function inspectBasePool(
  baseNameOrSlug: string,
  engine: ModPoolEngine,
  opts?: {
    readonly ilvl?: number;
    readonly leverName?: string;
    readonly omens?: readonly string[];
  },
): BasePoolInspectionReport {
  const ilvl = opts?.ilvl ?? 82;
  const baseRes = engine.resolveBaseDetailed(baseNameOrSlug);
  const base = baseRes.base;
  const warnings: string[] = [];
  const structuredWarnings: CraftStructuredWarning[] = [];

  const boundaryDisclosure = buildBoundaryDisclosure(base.itemCategory);
  appendBaseMetaWarnings(
    baseRes.staleBaseWarning,
    boundaryDisclosure,
    warnings,
    structuredWarnings,
    false,
  );

  const state = createCraftingState(base, ilvl, { rarity: "RARE" });
  const outcomeOpts: { readonly leverName?: string; readonly omens?: readonly string[] } = {
    leverName: opts?.leverName ?? "Exalted Orb",
    ...(opts?.omens !== undefined ? { omens: opts.omens } : {}),
  };
  const outcomesReport = computeNextStepOutcomes(engine, state, outcomeOpts);
  const leverNote10 = getCraft10LeverNote(outcomesReport.lever, base.poe2dbSlug);
  if (leverNote10 !== null) {
    warnings.push(`[1.0 规则提示] ${leverNote10}`);
  }

  return {
    game: "poe2",
    mode: "base_pool",
    patch: engine.patch,
    baseType: base.name,
    baseSlug: base.poe2dbSlug,
    itemCategory: base.itemCategory,
    ilvl,
    maxPrefixes: base.maxPrefixes,
    maxSuffixes: base.maxSuffixes,
    hasMeasuredWeights: base.hasMeasuredWeights,
    staleBaseWarning: baseRes.staleBaseWarning,
    boundaryDisclosure,
    warnings,
    structuredWarnings,
    outcomesReport,
  };
}
