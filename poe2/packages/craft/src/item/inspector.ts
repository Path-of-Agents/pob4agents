// SPDX-License-Identifier: GPL-3.0-only
/**
 * Trilingual (EN / TW / CN) PoE2 item affix inspector, base pool inspector, and legality audit (1.0 rules aligned).
 * Integrates fixes #34-B1, #34-B2, #34-B3, #34-B5, #34-B6.
 * Pure isomorphic module (0 node:* imports).
 */

import { buildBoundaryDisclosure } from "../catalog/base_catalog.js";
import { detectDomainAndStrip, type ItemDocument, parseItemDocument } from "./clipboard_parser.js";
import {
  appendRuneAndCorruptionWarnings,
  buildUnresolvedModWarning,
  checkOutOfRangeWarning,
  extractItemRuneSockets,
  extractRollValues,
  hybridValsPlausible,
  pickBestModEntry,
} from "./mod_matcher.js";

export { pickBestModEntry } from "./mod_matcher.js";

import { stripNumbersToPattern } from "../catalog/slug_compiler.js";
import type { ModPoolEngine } from "../pool/engine.js";
import { computeNextStepOutcomes, type NextStepOutcomesReport } from "../pool/outcomes.js";
import { UnknownBaseError } from "../rules/errors.js";
import { collectCraft10ItemAdvisories, getCraft10LeverNote } from "../rules/patch10_advisories.js";
import {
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
  ModEntry,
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
}

export interface CraftedSlotSummary {
  readonly count: number;
  readonly max: 1;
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
  readonly prefixes: readonly InspectedMod[];
  readonly suffixes: readonly InspectedMod[];
  readonly implicits: readonly string[];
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
  readonly implicits: string[];
  readonly craftMods: CraftingMod[];
}

function resolveDocumentModLines(
  doc: ItemDocument,
  base: BaseItemEntry,
  engine: ModPoolEngine,
  warnings: string[],
  structuredWarnings: CraftStructuredWarning[],
): ResolvedLinesResult {
  const { patMap, hybridSublinePats } = engine.store.getInspectorSlugIndex(base.poe2dbSlug);
  const catScalar = doc.catalystTag !== null && doc.quality > 0 ? 1.0 + doc.quality / 100.0 : 1.0;

  const implicits: string[] = [...doc.implicits];
  const prefixes: InspectedMod[] = [];
  const suffixes: InspectedMod[] = [];
  const craftMods: CraftingMod[] = [];

  let idx = 0;
  while (idx < doc.rawModLines.length) {
    const curLine = doc.rawModLines[idx];
    if (curLine === undefined) break;
    const { cleanedText, domain, fractured, isCrafted, isDesecrated } = detectDomainAndStrip(
      curLine.rawLine,
    );
    if (domain === "implicit" || domain === "enchant" || domain === "rune") {
      implicits.push(curLine.rawLine);
      idx += 1;
      continue;
    }

    const tr = engine.store.l10n.translateZhStatLine(cleanedText);
    const lookupMod = tr.text;
    let cleanMod = cleanedText;
    let chosen: ModEntry | null = null;
    let matchedCands: readonly ModEntry[] = [];
    let matchedVals: number[] = [];
    let matchedLookup = lookupMod;
    let consumed = 1;

    if (idx + 1 < doc.rawModLines.length) {
      const nxtLine = doc.rawModLines[idx + 1];
      if (nxtLine !== undefined) {
        const nxt = detectDomainAndStrip(nxtLine.rawLine);
        if (
          nxt.domain === domain &&
          nxt.fractured === fractured &&
          nxt.isCrafted === isCrafted &&
          nxt.isDesecrated === isDesecrated
        ) {
          const nxtTr = engine.store.l10n.translateZhStatLine(nxt.cleanedText);
          const comboLookup = `${lookupMod}\n${nxtTr.text}`;
          const comboRaw = `${cleanMod}\n${nxt.cleanedText}`;
          const cands = patMap.get(stripNumbersToPattern(comboLookup)) ?? [];
          if (cands.length > 0) {
            const cvals = extractRollValues(comboLookup, comboRaw);
            const bothStandalone =
              (patMap.get(stripNumbersToPattern(lookupMod))?.length ?? 0) > 0 &&
              (patMap.get(stripNumbersToPattern(nxtTr.text))?.length ?? 0) > 0;
            if (!bothStandalone || hybridValsPlausible(cands, cvals, catScalar)) {
              const cand = pickBestModEntry(cands, {
                ilvl: doc.ilvl,
                sideHint: curLine.sideHint,
                tierHint: curLine.tierHint,
                nameHint: curLine.nameHint,
                isCrafted,
                isDesecrated,
                vals: cvals,
                catalystScalar: catScalar,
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

    if (chosen === null) {
      const cands = patMap.get(stripNumbersToPattern(lookupMod)) ?? [];
      const cvals = extractRollValues(lookupMod, cleanMod);
      chosen = pickBestModEntry(cands, {
        ilvl: doc.ilvl,
        sideHint: curLine.sideHint,
        tierHint: curLine.tierHint,
        nameHint: curLine.nameHint,
        isCrafted,
        isDesecrated,
        vals: cvals,
        catalystScalar: catScalar,
      });
      if (chosen !== null) {
        matchedCands = cands;
        matchedVals = cvals;
      }
    }

    let cm: CraftingMod;
    let im: InspectedMod;
    if (chosen !== null) {
      const oorWarn = checkOutOfRangeWarning(
        matchedLookup,
        matchedCands,
        matchedVals,
        catScalar,
        hybridSublinePats,
      );
      if (oorWarn !== null) {
        warnings.push(oorWarn);
        structuredWarnings.push({ code: "OUT_OF_RANGE", severity: "warning", message: oorWarn });
      }
      const effCrafted = isCrafted || chosen.isCraftedPool;
      const effDesec = isDesecrated || chosen.sourcePool === "desecrated";
      cm = craftingModFromEntry(chosen, {
        fractured,
        isCrafted: effCrafted,
        isDesecrated: effDesec,
      });
      im = {
        rawText: cleanMod,
        translatedText: matchedLookup,
        modId: chosen.modId,
        affixSide: chosen.affixSide,
        sourcePool: chosen.sourcePool,
        familyId: chosen.familyId,
        displayTier: chosen.displayTier,
        requiredLevel: chosen.requiredLevel,
        isCrafted: effCrafted,
        fractured,
        isDesecrated: effDesec,
        resolved: true,
        weightConfidence: chosen.weightConfidence,
      };
    } else {
      const side: AffixSide =
        curLine.sideHint ?? (prefixes.length < base.maxPrefixes ? "prefix" : "suffix");
      const syn = `Unresolved_${idx}`;
      cm = {
        modId: syn,
        modType: syn,
        familyId: syn,
        families: [syn],
        affixSide: side,
        displayTier: curLine.tierHint ?? 1,
        requiredLevel: 1,
        statText: cleanMod,
        sourcePool: "unknown",
        addsTags: [],
        modTags: [],
        fractured,
        isCrafted,
        isDesecrated,
        isAbyssMark: false,
      };
      im = {
        rawText: cleanMod,
        translatedText: lookupMod,
        modId: syn,
        affixSide: side,
        sourcePool: "unknown",
        familyId: syn,
        displayTier: curLine.tierHint ?? 1,
        requiredLevel: 1,
        isCrafted,
        fractured,
        isDesecrated,
        resolved: false,
        weightConfidence: "unmeasured",
      };
      const sw = buildUnresolvedModWarning({
        cleanMod,
        baseSlug: base.poe2dbSlug,
        rarity: doc.rarity,
        translated: tr.translated,
        inGlobalModPool: engine.store.getGlobalModPatterns().has(stripNumbersToPattern(lookupMod)),
      });
      warnings.push(sw.message);
      structuredWarnings.push(sw);
    }

    craftMods.push(cm);
    if (im.affixSide === "prefix") prefixes.push(im);
    else suffixes.push(im);
    idx += consumed;
  }

  return { prefixes, suffixes, implicits, craftMods };
}

export interface InspectItemOptions {
  readonly baseOverride?: string;
  readonly ilvlOverride?: number;
  readonly socketBoundRuneNames?: ReadonlySet<string>;
}

function appendItemLegalityChecks(params: {
  readonly rarity: ItemRarity;
  readonly baseName: string;
  readonly prefixes: readonly InspectedMod[];
  readonly suffixes: readonly InspectedMod[];
  readonly maxP: number;
  readonly maxS: number;
  readonly craftedCount: number;
  readonly desecratedCount: number;
  readonly fracCraftLocked: boolean;
  readonly legalityIssues: string[];
  readonly warnings: string[];
  readonly structuredWarnings: CraftStructuredWarning[];
}): void {
  const {
    rarity,
    baseName,
    prefixes,
    suffixes,
    maxP,
    maxS,
    craftedCount,
    desecratedCount,
    fracCraftLocked,
    legalityIssues,
    warnings,
    structuredWarnings,
  } = params;
  if ((rarity === "MAGIC" || rarity === "RARE") && prefixes.length === 0 && suffixes.length === 0) {
    const msg = `[no-affix-lines] ${rarity} item has header lines (\`${baseName}\`) but zero prefix/suffix affix lines; paste full Ctrl+C item text including explicit modifiers.`;
    warnings.push(msg);
    structuredWarnings.push({ code: "NO_AFFIX_LINES", severity: "warning", message: msg });
  }
  if (rarity !== "UNIQUE" && craftedCount > CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted) {
    const msg = `[0.5.0+ 非法遗产/违例] 检测到 ${craftedCount} 条 Crafted 保底词缀（精华/合金/涂灌共享上限，0.5.0+ 单件最多 ${CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted} 条）。`;
    legalityIssues.push(msg);
    structuredWarnings.push({ code: "CRAFTED_SLOT_OVERFLOW", severity: "error", message: msg });
  }
  // PoE2 Abyssal Uniques (e.g. Heart of the Well, Grip of Kulemak, The Unborn Lich) intrinsically
  // roll multiple {desecrated} modifiers; the 1-mod Desecrated cap applies only to craftable items.
  if (
    rarity !== "UNIQUE" &&
    desecratedCount > CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated
  ) {
    const msg = `[PoE2 违例] 检测到 ${desecratedCount} 条 Desecrated 渎灵/亵渎词缀（单件上限 ${CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated} 条）。`;
    legalityIssues.push(msg);
    structuredWarnings.push({ code: "DESECRATED_SLOT_OVERFLOW", severity: "error", message: msg });
  }
  const resolvedP = prefixes.filter((m) => m.resolved).length;
  const resolvedS = suffixes.filter((m) => m.resolved).length;
  if (rarity !== "UNIQUE" && (resolvedP > maxP || resolvedS > maxS)) {
    const msg = `词缀数量超槽位上限: 已解析前缀 ${resolvedP}/${maxP}，已解析后缀 ${resolvedS}/${maxS}。`;
    legalityIssues.push(msg);
    structuredWarnings.push({ code: "AFFIX_SLOT_OVERFLOW", severity: "error", message: msg });
  }
  if (fracCraftLocked) {
    const msg =
      "注意: 破裂词缀属于 Crafted 槽位，按 PoE2 0.5.0+ 规则该装备已永久占满唯一 Crafted 名额，不可再点精华/合金。";
    warnings.push(msg);
    structuredWarnings.push({
      code: "FRACTURED_CRAFTED_LOCKED",
      severity: "warning",
      message: msg,
    });
  }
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

  let itemName: string;
  let baseStr: string;
  if (options?.baseOverride !== undefined && options.baseOverride.trim().length > 0) {
    baseStr = options.baseOverride.trim();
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

  const baseRes = engine.resolveBaseDetailed(baseStr);
  const base = baseRes.base;

  // #34-B3: Emit structured stale-base warning for Expert/Advanced prefixes
  if (baseRes.staleBaseWarning !== null) {
    warnings.push(baseRes.staleBaseWarning.message);
    structuredWarnings.push({
      code: "STALE_BASE_PREFIX",
      severity: "warning",
      message: baseRes.staleBaseWarning.message,
      details: {
        deprecatedPrefix: baseRes.staleBaseWarning.deprecatedPrefix,
        rawBase: baseRes.staleBaseWarning.rawBase,
        resolvedBase: baseRes.staleBaseWarning.resolvedBase,
        patchRemoved: baseRes.staleBaseWarning.patchRemoved,
      },
    });
  }

  // #34-B5: Explicit structured boundary disclosure on Tablet & Relic items (R-10)
  const boundaryDisclosure = buildBoundaryDisclosure(base.itemCategory);
  if (boundaryDisclosure !== null) {
    warnings.push(boundaryDisclosure.message);
    structuredWarnings.push({
      code: "UNMODELED_CHARGES_AND_SYNTHESIS",
      severity: "info",
      message: boundaryDisclosure.message,
      details: {
        itemCategory: boundaryDisclosure.itemCategory,
        affixPoolSupported: true,
        chargesModeled: false,
        reforgeSynthesisModeled: false,
        undisclosedWeightsR10: true,
      },
    });
  }

  const { prefixes, suffixes, implicits, craftMods } = resolveDocumentModLines(
    doc,
    base,
    engine,
    warnings,
    structuredWarnings,
  );
  const state = createCraftingState(base, doc.ilvl, {
    rarity: doc.rarity,
    mods: craftMods,
    quality: doc.quality,
    catalystTag: doc.catalystTag,
    corrupted: doc.corrupted,
    sanctified: doc.sanctified,
  });
  const [maxP, maxS] = maxSlotsForRarity(state);
  const craftedCount = countCraftedMods(state);
  const desecratedCount = countDesecratedMods(state);
  const fracturableCount = countFracturableMods(craftMods);
  const canFracture =
    doc.rarity === "RARE" &&
    !doc.corrupted &&
    !doc.sanctified &&
    !doc.mirrored &&
    !hasFracturedMod(state) &&
    fracturableCount >= CRAFT_VERSION_RULES.singleItemModCaps.fractureMinFracturableMods;
  const fracCraftLocked = hasFracturedCraftedMod(state);

  appendItemLegalityChecks({
    rarity: doc.rarity,
    baseName: base.name,
    prefixes,
    suffixes,
    maxP,
    maxS,
    craftedCount,
    desecratedCount,
    fracCraftLocked,
    legalityIssues,
    warnings,
    structuredWarnings,
  });
  const runeState = extractItemRuneSockets(rawText, options?.socketBoundRuneNames);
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
    mods: [...prefixes, ...suffixes],
  })) {
    warnings.push(note);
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
    maxSuffixes: maxS,
    openPrefixes: Math.max(0, maxP - prefixes.length),
    openSuffixes: Math.max(0, maxS - suffixes.length),
    prefixes,
    suffixes,
    implicits,
    craftedModCount: craftedCount,
    craftedSlot: {
      count: craftedCount,
      max: 1,
      occupied: craftedCount >= 1,
    },
    desecratedModCount: desecratedCount,
    fracturableModCount: fracturableCount,
    canFracture,
    fracturedCraftedLocked: fracCraftLocked,
    isLegal055: legalityIssues.length === 0,
    legalityIssues,
    warnings,
    structuredWarnings,
    staleBaseWarning: baseRes.staleBaseWarning,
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

  if (baseRes.staleBaseWarning !== null) {
    warnings.push(baseRes.staleBaseWarning.message);
    structuredWarnings.push({
      code: "STALE_BASE_PREFIX",
      severity: "warning",
      message: baseRes.staleBaseWarning.message,
    });
  }
  const boundaryDisclosure = buildBoundaryDisclosure(base.itemCategory);
  if (boundaryDisclosure !== null) {
    warnings.push(boundaryDisclosure.message);
    structuredWarnings.push({
      code: "UNMODELED_CHARGES_AND_SYNTHESIS",
      severity: "info",
      message: boundaryDisclosure.message,
    });
  }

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
