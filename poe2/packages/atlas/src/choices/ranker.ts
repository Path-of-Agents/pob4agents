// SPDX-License-Identifier: GPL-3.0-only
import { roundDecimals } from "@pob4agents/core";
import type { AtlasPriceBook, AtlasPriceQuote } from "../pricing/types.js";
import type { AtlasNode, AtlasStore, AtlasSubtreeId, AtlasVariantEffect } from "../types.js";
import {
  type ChoiceNodeEvaluationMode,
  type ChoiceNodeSpec,
  type ChoiceOptionRule,
  ECONOMIC_CHOICE_NODE_SPECS,
} from "./catalog.js";

export interface ChoiceLinkedItemQuote {
  readonly key: string;
  readonly en: string;
  readonly cn: string;
  readonly exalted: number | null;
  readonly divine: number | null;
  readonly volumeDiv?: number | undefined;
  readonly thinBookWarning: boolean;
  readonly lowConfidence: boolean;
  readonly lowConfidenceTag?: string | undefined;
  readonly missing: boolean;
}

export interface RankedChoiceOption {
  readonly effectId: number;
  readonly rank: number;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
  readonly evaluationKind: ChoiceOptionRule["kind"];
  /** Primary numeric score used for sorting (Exalted): net EV delta or mean basket Ex. */
  readonly scoreEx: number | null;
  readonly scoreLabel: string;
  readonly pitfall: boolean;
  readonly pitfallReason?: string | undefined;
  readonly linkedQuotes: readonly ChoiceLinkedItemQuote[];
  readonly missingKeys: readonly string[];
  readonly lowConfidence: boolean;
  readonly warnings: readonly string[];
  readonly note?: string | undefined;
}

export interface RankedAtlasChoiceNode {
  readonly nodeId: number;
  readonly key: string;
  readonly subtree: AtlasSubtreeId;
  readonly nameEn: string;
  readonly nameCn: string;
  readonly statsEn: readonly string[];
  readonly statsCn: readonly string[];
  readonly mode: ChoiceNodeEvaluationMode;
  readonly summaryCn: string;
  readonly summaryEn: string;
  readonly options: readonly RankedChoiceOption[];
  readonly recommendedEffectId: number | null;
  readonly pitfallEffectIds: readonly number[];
  readonly missingKeys: readonly string[];
}

export interface RankAtlasChoicesOptions {
  readonly subtree?: AtlasSubtreeId | "all" | undefined;
  readonly nodeIds?: readonly number[] | undefined;
  readonly includeStructural?: boolean | undefined;
}

export interface RankAtlasChoicesResult {
  readonly realm: AtlasPriceBook["realm"];
  readonly league: string;
  readonly totalVariantNodesInAtlas: number;
  readonly economicNodesCount: number;
  readonly nodes: readonly RankedAtlasChoiceNode[];
  readonly missingKeys: readonly string[];
  readonly warnings: readonly string[];
}

type UnrankedOption = Omit<RankedChoiceOption, "rank">;

const SPEC_BY_NODE_ID = new Map<number, ChoiceNodeSpec>(
  ECONOMIC_CHOICE_NODE_SPECS.map((s) => [s.nodeId, s]),
);

function buildLinkedQuote(
  key: string,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): ChoiceLinkedItemQuote {
  const meta = store.cxByKey.get(key);
  const quote: AtlasPriceQuote | undefined = priceBook.quotesByKey.get(key);
  const en = meta?.en ?? quote?.en ?? key;
  const cn = meta?.cn ?? quote?.cn ?? "";
  if (quote === undefined) {
    return {
      key,
      en,
      cn,
      exalted: null,
      divine: null,
      thinBookWarning: false,
      lowConfidence: false,
      missing: true,
    };
  }
  return {
    key,
    en,
    cn,
    exalted: quote.exalted,
    divine: quote.divine,
    ...(quote.volumeDiv !== undefined ? { volumeDiv: quote.volumeDiv } : {}),
    thinBookWarning: quote.thinBookWarning,
    lowConfidence: quote.lowConfidence,
    ...(quote.lowConfidenceTag !== undefined ? { lowConfidenceTag: quote.lowConfidenceTag } : {}),
    missing: false,
  };
}

function selectCategoryTopKeys(
  categories: readonly string[],
  topN: number,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): string[] {
  const catSet = new Set(categories);
  const scored: { readonly key: string; readonly ex: number }[] = [];
  const fallback: string[] = [];

  for (const item of store.cxCatalog.items) {
    if (!catSet.has(item.category)) continue;
    const q = priceBook.quotesByKey.get(item.key);
    if (q !== undefined && q.exalted > 0) {
      scored.push({ key: item.key, ex: q.exalted });
    } else if (fallback.length < topN) {
      fallback.push(item.key);
    }
  }
  scored.sort((a, b) => b.ex - a.ex || a.key.localeCompare(b.key));
  return scored.length > 0 ? scored.slice(0, topN).map((s) => s.key) : fallback;
}

function evaluateConversion(
  variant: AtlasVariantEffect,
  rule: Extract<ChoiceOptionRule, { readonly kind: "conversion" }>,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  const fromQ = buildLinkedQuote(rule.fromKey, store, priceBook);
  const toQ = buildLinkedQuote(rule.toKey, store, priceBook);
  const linked = [fromQ, toQ];
  const missing = linked.filter((l) => l.missing).map((l) => l.key);
  const lowConf = linked.some((l) => l.lowConfidence || l.thinBookWarning);
  if (missing.length > 0 || fromQ.exalted === null || toQ.exalted === null) {
    return {
      effectId: variant.effectId,
      statsEn: variant.statsEn,
      statsCn: variant.statsCn,
      evaluationKind: "conversion",
      scoreEx: null,
      scoreLabel: "缺失报价（无法计算转化净值）",
      pitfall: false,
      linkedQuotes: linked,
      missingKeys: missing,
      lowConfidence: lowConf,
      warnings: [`缺失实时报价: ${missing.join(", ")}`],
    };
  }
  const perConversion = roundDecimals(toQ.exalted - fromQ.exalted, 4);
  const expectedDelta = roundDecimals(rule.probability * perConversion, 4);
  const pitfall = expectedDelta < 0;
  const pitfallReason = pitfall
    ? `[避坑红牌] 负期望转化：每次触发净亏 ${perConversion} E（${rule.unitLabelCn}期望 ${expectedDelta} E）`
    : undefined;
  return {
    effectId: variant.effectId,
    statsEn: variant.statsEn,
    statsCn: variant.statsCn,
    evaluationKind: "conversion",
    scoreEx: expectedDelta,
    scoreLabel: `${expectedDelta >= 0 ? "+" : ""}${expectedDelta} E / ${rule.unitLabelCn}（单次转换 ${perConversion >= 0 ? "+" : ""}${perConversion} E）`,
    pitfall,
    ...(pitfallReason !== undefined ? { pitfallReason } : {}),
    linkedQuotes: linked,
    missingKeys: [],
    lowConfidence: lowConf,
    warnings: [],
  };
}

function evaluateTierUpgrade(
  variant: AtlasVariantEffect,
  rule: Extract<ChoiceOptionRule, { readonly kind: "tier_upgrade" }>,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  const linked: ChoiceLinkedItemQuote[] = [];
  const seen = new Set<string>();
  let pairSum = 0;
  let validPairs = 0;
  for (const [lowKey, highKey] of rule.pairs) {
    const lowQ = buildLinkedQuote(lowKey, store, priceBook);
    const highQ = buildLinkedQuote(highKey, store, priceBook);
    if (!seen.has(lowKey)) {
      seen.add(lowKey);
      linked.push(lowQ);
    }
    if (!seen.has(highKey)) {
      seen.add(highKey);
      linked.push(highQ);
    }
    if (lowQ.exalted !== null && highQ.exalted !== null) {
      pairSum += rule.probability * (highQ.exalted - lowQ.exalted);
      validPairs += 1;
    }
  }
  const missing = linked.filter((l) => l.missing).map((l) => l.key);
  const lowConf = linked.some((l) => l.lowConfidence || l.thinBookWarning);
  const warnings = missing.length > 0 ? [`部分通货缺失实时报价: ${missing.join(", ")}`] : [];
  if (validPairs === 0) {
    return {
      effectId: variant.effectId,
      statsEn: variant.statsEn,
      statsCn: variant.statsCn,
      evaluationKind: "tier_upgrade",
      scoreEx: null,
      scoreLabel: "缺失报价（无法计算升阶净值）",
      pitfall: false,
      linkedQuotes: linked,
      missingKeys: missing,
      lowConfidence: lowConf,
      warnings,
    };
  }
  const avgDelta = roundDecimals(pairSum / validPairs, 4);
  const pitfall = avgDelta < 0;
  return {
    effectId: variant.effectId,
    statsEn: variant.statsEn,
    statsCn: variant.statsCn,
    evaluationKind: "tier_upgrade",
    scoreEx: avgDelta,
    scoreLabel: `${avgDelta >= 0 ? "+" : ""}${avgDelta} E（${rule.unitLabelCn}）`,
    pitfall,
    ...(pitfall ? { pitfallReason: `[避坑红牌] 升阶价差倒挂（均值 ${avgDelta} E）` } : {}),
    linkedQuotes: linked,
    missingKeys: missing,
    lowConfidence: lowConf,
    warnings,
  };
}

function evaluateOpportunityCost(
  variant: AtlasVariantEffect,
  rule: Extract<ChoiceOptionRule, { readonly kind: "opportunity_cost" }>,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  const costQ = buildLinkedQuote(rule.costKey, store, priceBook);
  const missing = costQ.missing ? [costQ.key] : [];
  const lowConf = costQ.lowConfidence || costQ.thinBookWarning;
  if (costQ.exalted === null) {
    return {
      effectId: variant.effectId,
      statsEn: variant.statsEn,
      statsCn: variant.statsCn,
      evaluationKind: "opportunity_cost",
      scoreEx: null,
      scoreLabel: "缺失报价（无法计算机会成本）",
      pitfall: false,
      linkedQuotes: [costQ],
      missingKeys: missing,
      lowConfidence: lowConf,
      warnings: [`缺失实时报价: ${costQ.key}`],
      note: rule.noteCn,
    };
  }
  const costEx = roundDecimals(rule.quantity * costQ.exalted, 4);
  return {
    effectId: variant.effectId,
    statsEn: variant.statsEn,
    statsCn: variant.statsCn,
    evaluationKind: "opportunity_cost",
    scoreEx: -costEx,
    scoreLabel: `机会成本 -${costEx} E（${costQ.divine ?? 0} D / 次）`,
    pitfall: false,
    linkedQuotes: [costQ],
    missingKeys: [],
    lowConfidence: lowConf,
    warnings: [],
    note: rule.noteCn,
  };
}

function evaluateBonusDrop(
  variant: AtlasVariantEffect,
  rule: Extract<ChoiceOptionRule, { readonly kind: "bonus_drop" }>,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  const dropQ = buildLinkedQuote(rule.dropKey, store, priceBook);
  const missing = dropQ.missing ? [dropQ.key] : [];
  const lowConf = dropQ.lowConfidence || dropQ.thinBookWarning;
  if (dropQ.exalted === null) {
    return {
      effectId: variant.effectId,
      statsEn: variant.statsEn,
      statsCn: variant.statsCn,
      evaluationKind: "bonus_drop",
      scoreEx: null,
      scoreLabel: "缺失报价",
      pitfall: false,
      linkedQuotes: [dropQ],
      missingKeys: missing,
      lowConfidence: lowConf,
      warnings: [`缺失实时报价: ${dropQ.key}`],
    };
  }
  const bonusEx = roundDecimals(rule.probability * dropQ.exalted, 4);
  return {
    effectId: variant.effectId,
    statsEn: variant.statsEn,
    statsCn: variant.statsCn,
    evaluationKind: "bonus_drop",
    scoreEx: bonusEx,
    scoreLabel: `+${bonusEx} E / ${rule.unitLabelCn}`,
    pitfall: false,
    linkedQuotes: [dropQ],
    missingKeys: [],
    lowConfidence: lowConf,
    warnings: [],
  };
}

function evaluateBasket(
  variant: AtlasVariantEffect,
  rule: Extract<ChoiceOptionRule, { readonly kind: "basket" }>,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  const keys =
    rule.itemKeys !== undefined
      ? [...rule.itemKeys]
      : rule.categories !== undefined
        ? selectCategoryTopKeys(rule.categories, rule.topN ?? 8, store, priceBook)
        : [];
  const linked = keys.map((k) => buildLinkedQuote(k, store, priceBook));
  const missing = linked.filter((l) => l.missing).map((l) => l.key);
  const priced = linked.filter((l) => l.exalted !== null);
  const lowConf = linked.some((l) => l.lowConfidence || l.thinBookWarning);
  const warnings = missing.length > 0 ? [`缺失报价: ${missing.join(", ")}`] : [];
  if (priced.length === 0) {
    return {
      effectId: variant.effectId,
      statsEn: variant.statsEn,
      statsCn: variant.statsCn,
      evaluationKind: "basket",
      scoreEx: null,
      scoreLabel: "缺失报价（池内物品均无有效实时价）",
      pitfall: false,
      linkedQuotes: linked,
      missingKeys: missing,
      lowConfidence: lowConf,
      warnings,
      ...(rule.noteCn !== undefined ? { note: rule.noteCn } : {}),
    };
  }

  const avgEx = roundDecimals(
    priced.reduce((acc, item) => acc + (item.exalted ?? 0), 0) / priced.length,
    4,
  );
  const maxItem = priced.reduce((best, cur) =>
    (cur.exalted ?? 0) > (best.exalted ?? 0) ? cur : best,
  );
  const maxName = maxItem.cn || maxItem.en;
  return {
    effectId: variant.effectId,
    statsEn: variant.statsEn,
    statsCn: variant.statsCn,
    evaluationKind: "basket",
    scoreEx: avgEx,
    scoreLabel: `池均价 ${avgEx} E（最高 ${maxName} ${maxItem.exalted} E，${priced.length}/${linked.length} 有价）`,
    pitfall: false,
    linkedQuotes: linked,
    missingKeys: missing,
    lowConfidence: lowConf,
    warnings,
    ...(rule.noteCn !== undefined ? { note: rule.noteCn } : {}),
  };
}

function evaluateOption(
  variant: AtlasVariantEffect,
  rule: ChoiceOptionRule,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): UnrankedOption {
  switch (rule.kind) {
    case "structural":
      return {
        effectId: variant.effectId,
        statsEn: variant.statsEn,
        statsCn: variant.statsCn,
        evaluationKind: "structural",
        scoreEx: null,
        scoreLabel: "结构/机制项（无直接通货等价）",
        pitfall: false,
        linkedQuotes: [],
        missingKeys: [],
        lowConfidence: false,
        warnings: [],
        ...(rule.noteCn !== undefined ? { note: rule.noteCn } : {}),
      };
    case "conversion":
      return evaluateConversion(variant, rule, store, priceBook);
    case "tier_upgrade":
      return evaluateTierUpgrade(variant, rule, store, priceBook);
    case "opportunity_cost":
      return evaluateOpportunityCost(variant, rule, store, priceBook);
    case "bonus_drop":
      return evaluateBonusDrop(variant, rule, store, priceBook);
    case "basket":
      return evaluateBasket(variant, rule, store, priceBook);
  }
}

function optionSortTier(opt: UnrankedOption): number {
  if (opt.pitfall) return 3;
  if (opt.scoreEx !== null && opt.scoreEx > 0) return 0;
  if (opt.scoreEx === null || opt.scoreEx === 0) return 1;
  return 2; // negative opportunity cost / negative non-pitfall score ranks below neutral structural
}

function rankNodeChoices(
  node: AtlasNode,
  store: AtlasStore,
  priceBook: AtlasPriceBook,
): RankedAtlasChoiceNode {
  const spec = SPEC_BY_NODE_ID.get(node.id);
  const variants = node.variants ?? [];
  const rawEvaluated = variants.map((v) => {
    const rule: ChoiceOptionRule =
      spec !== undefined && Object.hasOwn(spec.effects, v.effectId)
        ? (spec.effects[v.effectId] ?? { kind: "structural" })
        : { kind: "structural" };
    return evaluateOption(v, rule, store, priceBook);
  });

  const sorted = [...rawEvaluated].sort((a, b) => {
    const tierDiff = optionSortTier(a) - optionSortTier(b);
    if (tierDiff !== 0) return tierDiff;
    if (a.scoreEx !== null && b.scoreEx !== null && b.scoreEx !== a.scoreEx) {
      return b.scoreEx - a.scoreEx;
    }
    return a.effectId - b.effectId;
  });

  const options: RankedChoiceOption[] = sorted.map((opt, idx) => ({
    ...opt,
    rank: idx + 1,
  }));

  const topCandidate = options.find((o) => !o.pitfall && o.scoreEx !== null && o.scoreEx > 0);
  const fallbackBest =
    topCandidate ??
    (spec?.mode === "opportunity_cost"
      ? options.find((o) => o.evaluationKind === "structural")
      : undefined);
  const pitfallEffectIds = options.filter((o) => o.pitfall).map((o) => o.effectId);
  const missingKeys = [...new Set(options.flatMap((o) => o.missingKeys))];

  return {
    nodeId: node.id,
    key: node.key,
    subtree: node.subtree,
    nameEn: node.nameEn,
    nameCn: node.nameCn,
    statsEn: node.statsEn,
    statsCn: node.statsCn,
    mode: spec?.mode ?? "structural",
    summaryCn: spec?.summaryCn ?? "机制/结构多选（非直接通货期望项）",
    summaryEn: spec?.summaryEn ?? "Structural/tactical multi-choice node",
    options,
    recommendedEffectId: fallbackBest?.effectId ?? null,
    pitfallEffectIds,
    missingKeys,
  };
}

/**
 * Collect every canonical CX item key explicitly referenced by the economic `variantEffects`
 * choice specs (useful for passing `requestedKeys` into `resolveAtlasPriceBook`).
 */
export function collectChoicePriceKeys(): string[] {
  const keys = new Set<string>();
  for (const spec of ECONOMIC_CHOICE_NODE_SPECS) {
    for (const rule of Object.values(spec.effects)) {
      if (rule.kind === "conversion") {
        keys.add(rule.fromKey);
        keys.add(rule.toKey);
      } else if (rule.kind === "tier_upgrade") {
        for (const [lo, hi] of rule.pairs) {
          keys.add(lo);
          keys.add(hi);
        }
      } else if (rule.kind === "opportunity_cost") {
        keys.add(rule.costKey);
      } else if (rule.kind === "bonus_drop") {
        keys.add(rule.dropKey);
      } else if (rule.kind === "basket" && rule.itemKeys !== undefined) {
        for (const k of rule.itemKeys) {
          keys.add(k);
        }
      }
    }
  }
  return [...keys].sort();
}

/**
 * Evaluate and rank Atlas 1.0 `variantEffects` multi-choice nodes against a dual-realm live price book.
 */
export function rankAtlasChoices(
  store: AtlasStore,
  priceBook: AtlasPriceBook,
  options: RankAtlasChoicesOptions = {},
): RankAtlasChoicesResult {
  const subtreeFilter = options.subtree ?? "all";
  const nodeIdSet =
    options.nodeIds !== undefined && options.nodeIds.length > 0 ? new Set(options.nodeIds) : null;
  const includeStructural = options.includeStructural === true;

  const allVariantNodes = store.atlas.nodes.filter((n) => (n.variants?.length ?? 0) > 0);
  const filtered = allVariantNodes.filter((n) => {
    if (subtreeFilter !== "all" && n.subtree !== subtreeFilter) return false;
    if (nodeIdSet !== null && !nodeIdSet.has(n.id)) return false;
    if (!includeStructural && nodeIdSet === null && !SPEC_BY_NODE_ID.has(n.id)) {
      return false;
    }
    return true;
  });

  const nodes = filtered.map((n) => rankNodeChoices(n, store, priceBook));
  const missingKeys = [...new Set(nodes.flatMap((n) => n.missingKeys))].sort();
  const warnings = [...priceBook.warnings];
  if (missingKeys.length > 0 && priceBook.realm === "cn") {
    warnings.push(`多选排行共有 ${missingKeys.length} 项国服缺失报价，已显式标注缺失。`);
  }

  return {
    realm: priceBook.realm,
    league: priceBook.league,
    totalVariantNodesInAtlas: allVariantNodes.length,
    economicNodesCount: ECONOMIC_CHOICE_NODE_SPECS.length,
    nodes,
    missingKeys,
    warnings,
  };
}
