// SPDX-License-Identifier: GPL-3.0-only
import {
  isNodeUnlocked,
  type NodeUnlockConstraint,
  type NodeUnlockContext,
} from "@pob4agents/game-data";
import { compareAscii, roundDecimals } from "../shared/guards.js";
import type { RuneInstillCatalog } from "./catalog.js";
import { ARMOUR_TYPES } from "./item_types.js";
import { checkSocketableLimitConflict, remainingRunesOnTargetItem } from "./limit_rules.js";
import { type PriceLookup, priceInstillRecipe, resolveRunePriceEx } from "./pricing.js";
import { buildSingleSocketRunePlan } from "./single_socket.js";
import {
  eligibleRunesForItem,
  resolveItemAugmentTypes,
  socketEffectMultiplier,
} from "./socket_rules.js";

const ARMOUR_SLOT_NAMES: ReadonlySet<string> = new Set([
  "body armour",
  "helmet",
  "gloves",
  "boots",
]);

export function resolveDefaultRuneMetric(params: {
  readonly explicitMetric?: string | undefined;
  readonly slotName?: string | undefined;
  readonly baseType?: "weapon" | "armour" | "caster" | null | undefined;
  readonly itemType?: string | undefined;
}): {
  readonly metric: string;
  readonly autoSelected: boolean;
  readonly reason?: string | undefined;
} {
  const explicit = params.explicitMetric?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return { metric: explicit, autoSelected: false };
  }
  const slotLow = (params.slotName ?? "").trim().toLowerCase();
  const typeLow = (params.itemType ?? "").trim().toLowerCase();
  const isArmour =
    params.baseType === "armour" || ARMOUR_SLOT_NAMES.has(slotLow) || ARMOUR_TYPES.has(typeLow);
  if (isArmour) {
    const label = params.slotName?.trim() || params.itemType?.trim() || "armour";
    return {
      metric: "TotalEHP",
      autoSelected: true,
      reason: `armour slot '${label}'`,
    };
  }
  return { metric: "CombinedDPS", autoSelected: false };
}

const PER_DENOM_RE = /\bper\s+\d[\d,.]*/gi;
const PCT_RE = /(\d+(?:\.\d+)?)%/g;
const LVL_RE = /\+(\d+)\s+to\s+level\s+of/i;
const RAGE_RE = /\+(\d+)\s+to\s+maximum\s+rage/i;
const ADDS_RE = /adds\s+(\d+)\s+to\s+(\d+)/i;
const NUM_RE = /[+-]?\d+(?:\.\d+)?/g;

const NON_DPS_SKIP: readonly string[] = [
  "defend with",
  "damage taken",
  "taken from",
  "hits against you",
  "reduced damage",
  "less damage",
  "mana cost",
  "attribute requirement",
  "item rarity",
  "flask",
  "charm",
  "block",
  "recoup",
  "regeneration",
  "leech",
  "movement speed",
  "armour",
  "evasion",
  "energy shield",
  "resistance",
  "maximum life",
  "maximum mana",
];

export function scoreStatLinesOffline(lines: readonly string[], metric = "CombinedDPS"): number {
  const mLow = metric.toLowerCase();
  if (mLow === "balanced") {
    return roundDecimals(
      scoreStatLinesOffline(lines, "CombinedDPS") + 0.6 * scoreStatLinesOffline(lines, "TotalEHP"),
      4,
    );
  }
  const isDef = ["ehp", "life", "res", "def", "armour", "evasion", "shield"].some((k) =>
    mLow.includes(k),
  );
  const isSpirit = mLow.includes("spirit");
  let score = 0.0;

  for (const ln of lines) {
    const low = ln.toLowerCase();
    const cleaned = low.replace(PER_DENOM_RE, "");
    if (isDef) {
      if (
        [
          "resistance",
          "maximum life",
          "energy shield",
          "armour",
          "evasion",
          "deflection",
          "block",
        ].some((k) => low.includes(k))
      ) {
        const nums = [...cleaned.matchAll(NUM_RE)].map((m) => Math.abs(Number.parseFloat(m[0])));
        const mag = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : 10.0;
        score += mag * (low.includes("all elemental") ? 1.8 : 1.0);
      }
      continue;
    }
    if (isSpirit) {
      if (low.includes("spirit")) {
        const nums = [...cleaned.matchAll(NUM_RE)].map((m) => Math.abs(Number.parseFloat(m[0])));
        const mag = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : 10.0;
        score += mag * 5.0;
      }
      continue;
    }

    const enemyDebuff = ["penetrates", "exposure", "enemy", "armour break", "broken armour"].some(
      (k) => low.includes(k),
    );
    if (!enemyDebuff && NON_DPS_SKIP.some((k) => low.includes(k))) {
      continue;
    }

    const mLvl = LVL_RE.exec(cleaned);
    const mRage = RAGE_RE.exec(cleaned);
    const mAdd = ADDS_RE.exec(cleaned);
    const pcts = [...cleaned.matchAll(PCT_RE)].map((m) => Number.parseFloat(m[1] ?? "0"));
    let base = 0.0;
    if (mLvl !== null && mLvl[1] !== undefined) {
      base = Number.parseFloat(mLvl[1]) * 45.0;
    } else if (mRage !== null && mRage[1] !== undefined) {
      base = Number.parseFloat(mRage[1]) * 12.0;
    } else if (mAdd !== null && mAdd[1] !== undefined && mAdd[2] !== undefined) {
      base = (Number.parseFloat(mAdd[1]) + Number.parseFloat(mAdd[2])) * 0.3;
    } else if (pcts.length > 0) {
      base = pcts.reduce((a, b) => a + b, 0) / pcts.length;
    } else {
      continue;
    }

    let mult = 0.0;
    if (["attack speed", "cast speed", "skill speed"].some((k) => low.includes(k))) {
      mult = 2.6;
    } else if (
      ["more ", "as extra", "penetrates", "exposure", "faster"].some((k) => low.includes(k))
    ) {
      mult = 3.2;
    } else if (low.includes("critical damage") || low.includes("critical strike multiplier")) {
      mult = 1.1;
    } else if (low.includes("critical")) {
      mult = 0.45;
    } else if (
      [
        "damage",
        "level of",
        "rage",
        "wither",
        "shock",
        "impale",
        "ailment",
        "bleed",
        "ignite",
        "poison",
      ].some((k) => low.includes(k))
    ) {
      mult = 1.0;
    } else {
      continue;
    }
    score += base * mult;
  }
  return roundDecimals(score, 4);
}

export interface RankedCandidate {
  readonly name: string;
  readonly zhCn: string;
  readonly costEx: number;
  readonly gain: number;
  readonly gainPct: number;
  readonly efficiencyPerEx: number;
  readonly deltaEhp?: number | undefined;
  readonly deltaEhpPct?: number | undefined;
  readonly priceSource: string;
  readonly isPareto: boolean;
  readonly isBisAnchor: boolean;
  readonly isBudgetChampion: boolean;
  readonly pctOfBis: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface ParetoRankingReport {
  readonly kind: "rune" | "instill";
  readonly metric: string;
  readonly metricAutoSelected?: boolean | undefined;
  readonly defaultMetricReason?: string | undefined;
  readonly evaluatedCount: number;
  readonly bisAnchor: RankedCandidate | null;
  readonly budgetChampion: RankedCandidate | null;
  readonly paretoFrontier: readonly RankedCandidate[];
  readonly topCandidates: readonly RankedCandidate[];
  readonly warnings: readonly string[];
}

export function computeParetoFrontier(
  candidates: readonly RankedCandidate[],
  budgetSweetSpotMinPctBis = 75.0,
): {
  readonly bisAnchor: RankedCandidate | null;
  readonly budgetChampion: RankedCandidate | null;
  readonly paretoFrontier: readonly RankedCandidate[];
  readonly ranked: readonly RankedCandidate[];
} {
  const positive = candidates.filter((c) => c.gain > 0.0 && c.costEx > 0.0);
  if (positive.length === 0) {
    const ordered = [...candidates].sort(
      (a, b) => b.gain - a.gain || a.costEx - b.costEx || compareAscii(a.name, b.name),
    );
    return { bisAnchor: null, budgetChampion: null, paretoFrontier: [], ranked: ordered };
  }

  let bis = positive[0];
  for (const c of positive) {
    if (
      bis === undefined ||
      c.gain > bis.gain ||
      (c.gain === bis.gain &&
        (c.costEx < bis.costEx || (c.costEx === bis.costEx && compareAscii(c.name, bis.name) < 0)))
    ) {
      bis = c;
    }
  }
  if (bis === undefined) {
    return { bisAnchor: null, budgetChampion: null, paretoFrontier: [], ranked: [] };
  }
  const bisGain = bis.gain;

  const byCost = [...positive].sort(
    (a, b) => a.costEx - b.costEx || b.gain - a.gain || compareAscii(a.name, b.name),
  );
  const frontierNames = new Set<string>();
  let bestGain = -1.0;
  for (const cand of byCost) {
    if (cand.gain > bestGain + 1e-12) {
      frontierNames.add(cand.name);
      bestGain = cand.gain;
    }
  }

  const sweet = byCost.filter(
    (c) => frontierNames.has(c.name) && (c.gain / bisGain) * 100.0 >= budgetSweetSpotMinPctBis,
  );
  let champName: string;
  if (sweet[0] !== undefined) {
    champName = sweet[0].name;
  } else {
    const frontierList = byCost.filter((c) => frontierNames.has(c.name));
    let bestEff = frontierList[0];
    for (const c of frontierList) {
      if (
        bestEff === undefined ||
        c.efficiencyPerEx > bestEff.efficiencyPerEx ||
        (c.efficiencyPerEx === bestEff.efficiencyPerEx && c.gain > bestEff.gain)
      ) {
        bestEff = c;
      }
    }
    champName = bestEff?.name ?? bis.name;
  }

  const annotated: RankedCandidate[] = candidates.map((c) => ({
    ...c,
    efficiencyPerEx: c.costEx > 0 ? roundDecimals(c.gain / c.costEx, 4) : 0.0,
    isPareto: frontierNames.has(c.name),
    isBisAnchor: c.name === bis.name,
    isBudgetChampion: c.name === champName,
    pctOfBis: bisGain > 0 ? roundDecimals((c.gain / bisGain) * 100.0, 2) : 0.0,
  }));

  const bisOut = annotated.find((c) => c.isBisAnchor) ?? null;
  const champOut = annotated.find((c) => c.isBudgetChampion) ?? null;
  const frontierOut = annotated
    .filter((c) => c.isPareto)
    .sort((a, b) => a.costEx - b.costEx || b.gain - a.gain);
  const rankedOut = [...annotated].sort(
    (a, b) => b.gain - a.gain || a.costEx - b.costEx || compareAscii(a.name, b.name),
  );
  return {
    bisAnchor: bisOut,
    budgetChampion: champOut,
    paretoFrontier: frontierOut,
    ranked: rankedOut,
  };
}

export interface RankRunesOptions {
  readonly catalog: RuneInstillCatalog;
  readonly itemType: string;
  readonly rawItemText?: string | undefined;
  readonly baseName?: string | undefined;
  readonly charLevel?: number | undefined;
  readonly isShaman?: boolean | undefined;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly includeSocketBound?: boolean | undefined;
  readonly equippedRunesElsewhere?: readonly string[] | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

export function rankRunesOffline(opts: RankRunesOptions): ParetoRankingReport {
  const parity = resolveItemAugmentTypes({
    itemType: opts.itemType,
    rawText: opts.rawItemText,
    baseName: opts.baseName,
    socketBoundNames: opts.catalog.socketBoundNames,
  });
  const resolvedMetric = resolveDefaultRuneMetric({
    explicitMetric: opts.metric,
    baseType: parity.baseType,
    itemType: opts.itemType,
  });
  const metric = resolvedMetric.metric;
  const metricMeta = resolvedMetric.autoSelected
    ? {
        metricAutoSelected: true as const,
        ...(resolvedMetric.reason !== undefined
          ? { defaultMetricReason: resolvedMetric.reason }
          : {}),
      }
    : {};
  if (parity.isMirrored) {
    return {
      kind: "rune",
      metric,
      ...metricMeta,
      evaluatedCount: 0,
      bisAnchor: null,
      budgetChampion: null,
      paretoFrontier: [],
      topCandidates: [],
      warnings: ["Target item is Mirrored; socketed runes cannot be changed."],
    };
  }
  const lockedSockets: string[] = [];
  for (const idx of parity.lockedSocketIndices) {
    const rn = parity.existingRunes[idx];
    if (rn !== undefined) {
      lockedSockets.push(rn);
    }
  }
  const warnings: string[] = [];
  if (
    lockedSockets.length > 0 &&
    parity.runeSocketCount > 0 &&
    lockedSockets.length >= parity.runeSocketCount
  ) {
    return {
      kind: "rune",
      metric,
      ...metricMeta,
      evaluatedCount: 0,
      bisAnchor: null,
      budgetChampion: null,
      paretoFrontier: [],
      topCandidates: [],
      warnings: [
        `[socket-bound-locked] All ${parity.runeSocketCount} rune socket(s) are permanently locked by isSocketBound augment(s) (${lockedSockets.join(", ")}); 0 replaceable sockets available (cannot overwrite).`,
      ],
    };
  }
  if (lockedSockets.length > 0 && parity.runeSocketCount > 0) {
    const replaceableCount = Math.max(0, parity.runeSocketCount - lockedSockets.length);
    warnings.push(
      `[socket-bound-partial] Preserving ${lockedSockets.length} locked isSocketBound socket(s) (${lockedSockets.join(", ")}); evaluating ${replaceableCount} replaceable socket(s).`,
    );
  }

  let eligible = eligibleRunesForItem(
    parity,
    opts.catalog,
    opts.charLevel ?? 100,
    opts.isShaman ?? false,
    opts.includeSocketBound ?? false,
  );
  if (opts.maxBudgetEx !== undefined) {
    const budget = opts.maxBudgetEx;
    eligible = eligible.filter(([r]) => resolveRunePriceEx(r, opts.priceBook)[0] <= budget);
  }
  const elsewhere = opts.equippedRunesElsewhere ?? [];
  const samplePlan = parity.runeSocketCount > 0 ? buildSingleSocketRunePlan(parity, "") : null;
  const survivingOnTarget =
    samplePlan !== null
      ? remainingRunesOnTargetItem(parity, samplePlan.targetSocketIndex)
      : parity.existingRunes;
  const activeEquippedRunes =
    elsewhere.length > 0 ? [...elsewhere, ...survivingOnTarget] : survivingOnTarget;
  if (activeEquippedRunes.length > 0) {
    eligible = eligible.filter(
      ([r]) => checkSocketableLimitConflict(opts.catalog, r, activeEquippedRunes) === null,
    );
  }

  const candidates: RankedCandidate[] = [];
  for (const [rune, mods] of eligible) {
    const [costEx, src] = resolveRunePriceEx(rune, opts.priceBook);
    const mult = socketEffectMultiplier(parity, rune.kind);
    const gain = roundDecimals(scoreStatLinesOffline(mods, metric) * mult, 4);
    candidates.push({
      name: rune.name,
      zhCn: rune.zhCn,
      costEx,
      gain,
      gainPct: gain,
      efficiencyPerEx: roundDecimals(gain / costEx, 4),
      priceSource: src,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        kind: rune.kind,
        reqLevel: rune.reqLevel,
        isSocketBound: rune.isSocketBound,
        effectiveMods: mods,
        effectMultiplier: roundDecimals(mult, 3),
      },
    });
  }

  const pf = computeParetoFrontier(candidates);
  return {
    kind: "rune",
    metric,
    ...metricMeta,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, opts.limit ?? 15)),
    warnings,
  };
}

export interface RankInstillationsOptions {
  readonly catalog: RuneInstillCatalog;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly excludeNodeIds?: ReadonlySet<number> | undefined;
  readonly unlockConstraints?: ReadonlyMap<number, NodeUnlockConstraint> | undefined;
  readonly unlockContext?: NodeUnlockContext | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

const EMPTY_UNLOCK_CONTEXT: NodeUnlockContext = { allocatedNodeIds: new Set<number>() };

export function rankInstillationsOffline(opts: RankInstillationsOptions): ParetoRankingReport {
  const metric = opts.metric ?? "CombinedDPS";
  const candidates: RankedCandidate[] = [];
  const warnings: string[] = [];
  const unlockCtx = opts.unlockContext ?? EMPTY_UNLOCK_CONTEXT;

  for (const inst of opts.catalog.instills) {
    if (opts.excludeNodeIds?.has(inst.nodeId)) {
      continue;
    }
    const constraint = opts.unlockConstraints?.get(inst.nodeId);
    if (constraint !== undefined && !isNodeUnlocked(constraint, unlockCtx)) {
      continue;
    }
    const priced = priceInstillRecipe(inst, opts.catalog, opts.priceBook);
    if (!priced.ok) {
      warnings.push(priced.error.message);
      continue;
    }
    if (opts.maxBudgetEx !== undefined && priced.value.totalCostEx > opts.maxBudgetEx) {
      continue;
    }
    const gain = scoreStatLinesOffline(inst.stats, metric);
    candidates.push({
      name: inst.name,
      zhCn: inst.zhCn,
      costEx: priced.value.totalCostEx,
      gain,
      gainPct: gain,
      efficiencyPerEx: roundDecimals(gain / priced.value.totalCostEx, 4),
      priceSource: priced.value.priceSources.join(","),
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        nodeId: inst.nodeId,
        orderedRecipe: inst.recipe,
        stats: inst.stats,
      },
    });
  }

  const pf = computeParetoFrontier(candidates);
  return {
    kind: "instill",
    metric,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, opts.limit ?? 15)),
    warnings,
  };
}
