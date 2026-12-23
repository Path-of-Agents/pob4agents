// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import {
  computeMinMaxHitDeltaPct,
  detectEhpMonotonicityAnomaly,
} from "../shared/ehp_monotonicity.js";
import { roundDecimals } from "../shared/guards.js";
import {
  applyStructuralPruneGuardrails,
  type StructuralPruneGuardrailContext,
} from "./prune_red_text.js";
import type {
  EvaluatedPruneBranch,
  ParentProtectedClusterNote,
  PrunableBranch,
  PruneGuardrailResult,
  PrunePriorityTier,
  PruneProtectionReason,
} from "./types.js";

export interface PruneGuardrailThresholds {
  readonly maxSafeDpsLossPct?: number | undefined;
  readonly maxSafeDpsLossPctPerPt?: number | undefined;
  readonly maxSafeEhpLossPct?: number | undefined;
  readonly maxSafeEhpLossPctPerPt?: number | undefined;
  readonly maxSafeMinMaxHitLossPct?: number | undefined;
  readonly longDetourMinPoints?: number | undefined;
  readonly longDetourMaxDpsPctPerPt?: number | undefined;
  readonly longDetourMaxEhpPctPerPt?: number | undefined;
}

const DEFAULT_MAX_SAFE_DPS_LOSS_PCT = 4.0;
const DEFAULT_MAX_SAFE_DPS_LOSS_PER_PT = 1.5;
const DEFAULT_MAX_SAFE_EHP_LOSS_PCT = 2.5;
const DEFAULT_MAX_SAFE_EHP_LOSS_PER_PT = 1.0;
const DEFAULT_MAX_SAFE_MIN_MAX_HIT_LOSS_PCT = 3.0;
const DEFAULT_LONG_DETOUR_MIN_PTS = 5;
const DEFAULT_LONG_DETOUR_MAX_DPS_PER_PT = 0.6;
const DEFAULT_LONG_DETOUR_MAX_EHP_PER_PT = 0.6;

function readStat(stats: Readonly<Record<string, number>>, key: string): number | undefined {
  const v = ownValue(stats, key);
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function resolvePrimaryDpsKey(baseStats: Readonly<Record<string, number>>): string {
  const full = readStat(baseStats, "FullDPS") ?? 0;
  if (full > 0) {
    return "FullDPS";
  }
  if ((readStat(baseStats, "CombinedDPS") ?? 0) > 0) {
    return "CombinedDPS";
  }
  return "TotalDPS";
}

function readNetRegen(stats: Readonly<Record<string, number>>, res: string): number | undefined {
  return readStat(stats, `Net${res}Regen`) ?? readStat(stats, `${res}RegenRecovery`);
}

function checkDefenseAndMomPoolGuardrails(
  baseStats: Readonly<Record<string, number>>,
  candStats: Readonly<Record<string, number>>,
  violations: string[],
  reasons: Set<PruneProtectionReason>,
): void {
  const baseLife = readStat(baseStats, "Life") ?? 0;
  const nextLife = readStat(candStats, "Life") ?? baseLife;
  const baseEs = readStat(baseStats, "EnergyShield") ?? 0;
  const nextEs = readStat(candStats, "EnergyShield") ?? baseEs;
  const baseDeflect = readStat(baseStats, "DeflectChance") ?? 0;
  const nextDeflect = readStat(candStats, "DeflectChance") ?? baseDeflect;
  const baseBlock = readStat(baseStats, "EffectiveBlockChance") ?? 0;
  const nextBlock = readStat(candStats, "EffectiveBlockChance") ?? baseBlock;
  if (baseEs >= 20 && nextEs <= 0) {
    violations.push(
      `EnergyShield eliminated (${Math.round(baseEs)} -> 0; breaks Full-ES conditional buffs)`,
    );
    reasons.add("defense");
  } else if (
    (baseLife > 200 && (baseLife - nextLife) / baseLife >= 0.04) ||
    (baseEs > 200 && (baseEs - nextEs) / baseEs >= 0.05) ||
    baseDeflect - nextDeflect >= 4 ||
    baseBlock - nextBlock >= 4
  ) {
    if (!reasons.has("defense")) {
      violations.push("Substantial Life/ES/Deflect/Block loss");
      reasons.add("defense");
    }
  }

  const baseMom = readStat(baseStats, "sharedMindOverMatter") ?? 0;
  const baseMana = readStat(baseStats, "Mana") ?? 0;
  const nextMana = readStat(candStats, "Mana") ?? baseMana;
  const baseManaUnresVal = readStat(baseStats, "ManaUnreserved") ?? baseMana;
  const nextManaUnresVal = readStat(candStats, "ManaUnreserved") ?? baseManaUnresVal;
  const isMomOrManaSurvival =
    baseMom > 0 || (baseMana >= 1500 && baseMana >= Math.max(baseLife, baseEs) * 1.5);
  if (!isMomOrManaSurvival) {
    return;
  }
  const manaDropPct = baseMana > 200 ? ((baseMana - nextMana) / baseMana) * 100 : 0;
  const manaUnresDropPct =
    baseManaUnresVal > 200 ? ((baseManaUnresVal - nextManaUnresVal) / baseManaUnresVal) * 100 : 0;
  if (manaDropPct >= 4 || manaUnresDropPct >= 4) {
    violations.push(
      `MoM Mana pool drop -${roundDecimals(Math.max(manaDropPct, manaUnresDropPct), 1)}% (${Math.round(baseManaUnresVal)} -> ${Math.round(nextManaUnresVal)})`,
    );
    reasons.add("defense");
  }
  const baseManaRegen = readNetRegen(baseStats, "Mana") ?? 0;
  const nextManaRegen = readNetRegen(candStats, "Mana") ?? baseManaRegen;
  if (baseManaRegen >= 20 && (baseManaRegen - nextManaRegen) / baseManaRegen >= 0.05) {
    const regenDropPct = roundDecimals(((nextManaRegen - baseManaRegen) / baseManaRegen) * 100, 1);
    violations.push(
      `MoM ManaRegen drop ${regenDropPct}% (${roundDecimals(baseManaRegen, 1)} -> ${roundDecimals(nextManaRegen, 1)}/s)`,
    );
    reasons.add("defense");
  }
  const baseManaRecoup = readStat(baseStats, "ManaRecoup") ?? 0;
  const nextManaRecoup = readStat(candStats, "ManaRecoup") ?? baseManaRecoup;
  if (baseManaRecoup > 0 && baseManaRecoup - nextManaRecoup >= 4) {
    violations.push(
      `MoM ManaRecoup drop (${roundDecimals(baseManaRecoup, 1)}% -> ${roundDecimals(nextManaRecoup, 1)}%)`,
    );
    reasons.add("defense");
  }
}

export function evaluatePoe2PruneGuardrails(
  baseStats: Readonly<Record<string, number>>,
  candStats: Readonly<Record<string, number>>,
  pointsFreed: number,
  thresholds: PruneGuardrailThresholds = {},
): PruneGuardrailResult {
  const pts = Math.max(1, Math.trunc(pointsFreed));
  const violations: string[] = [];
  const reasons = new Set<PruneProtectionReason>();

  // 1. Attribute requirement deficit (Str / Dex / Int < Req*), including % reduced Attribute Requirements nodes (#45278).
  for (const attr of ["Str", "Dex", "Int"] as const) {
    const cur = readStat(baseStats, attr);
    const next = readStat(candStats, attr);
    const baseReq = readStat(baseStats, `Req${attr}`);
    const nextReq = readStat(candStats, `Req${attr}`) ?? baseReq;
    if (next !== undefined && nextReq !== undefined && nextReq > 0 && next < nextReq) {
      const effectiveBaseReq = baseReq ?? nextReq;
      const curDiff = cur !== undefined ? cur - effectiveBaseReq : 0;
      const nextDiff = next - nextReq;
      if (cur === undefined || cur >= effectiveBaseReq || nextDiff < curDiff - 0.5) {
        violations.push(`${attr} deficit (${Math.round(next)}/${Math.round(nextReq)})`);
        reasons.add("attr");
      }
    }
  }

  // 2. Elemental resist cap break (Fire / Cold / Lightning dropping below cap / 75%).
  for (const elem of ["Fire", "Cold", "Lightning"] as const) {
    const curR = readStat(baseStats, `${elem}Resist`);
    const nextR = readStat(candStats, `${elem}Resist`);
    const curMax = readStat(baseStats, `${elem}ResistMax`) ?? 75;
    const nextMax = readStat(candStats, `${elem}ResistMax`) ?? curMax;
    if (curR !== undefined && nextR !== undefined) {
      const floor = Math.min(75, curR);
      const droppedBelow75 = nextR < floor - 0.5;
      const droppedBelowCap = curR >= curMax - 0.5 && nextR < nextMax - 0.5;
      if (droppedBelow75 || droppedBelowCap) {
        const cap = droppedBelowCap ? nextMax : floor;
        violations.push(`${elem}Res ${Math.round(nextR)}%<${Math.round(cap)}%`);
        reasons.add("defense");
      }
    }
  }

  // 3. Spirit deficit (SpiritUnreserved < 0) or significant Spirit pool loss when tight.
  const baseSpiritUnres = readStat(baseStats, "SpiritUnreserved");
  const nextSpiritUnres = readStat(candStats, "SpiritUnreserved");
  const baseSpirit = readStat(baseStats, "Spirit");
  const nextSpirit = readStat(candStats, "Spirit");
  if (nextSpiritUnres !== undefined) {
    if (
      nextSpiritUnres < 0 &&
      (baseSpiritUnres === undefined ||
        baseSpiritUnres >= 0 ||
        nextSpiritUnres < baseSpiritUnres - 0.5)
    ) {
      violations.push(`SpiritUnreserved ${Math.round(nextSpiritUnres)}<0`);
      reasons.add("spirit");
    }
  }
  if (
    baseSpirit !== undefined &&
    nextSpirit !== undefined &&
    nextSpirit < baseSpirit - 0.5 &&
    (nextSpiritUnres === undefined || nextSpiritUnres < 15)
  ) {
    violations.push(`Spirit loss ${Math.round(nextSpirit - baseSpirit)} (tight Spirit pool)`);
    reasons.add("spirit");
  }

  // 4. Mana & Life reservation and continuous regen sustain breaks.
  const baseManaUnres = readStat(baseStats, "ManaUnreserved");
  const nextManaUnres = readStat(candStats, "ManaUnreserved");
  const baseManaCost = readStat(baseStats, "ManaCost");
  const nextManaCost = readStat(candStats, "ManaCost") ?? baseManaCost;
  if (nextManaUnres !== undefined) {
    if (
      nextManaUnres < 0 &&
      (baseManaUnres === undefined || baseManaUnres >= 0 || nextManaUnres < baseManaUnres - 0.5)
    ) {
      violations.push(`ManaUnreserved ${Math.round(nextManaUnres)}<0`);
      reasons.add("reservation");
    } else if (
      nextManaCost !== undefined &&
      nextManaCost > 0 &&
      baseManaUnres !== undefined &&
      baseManaUnres >= (baseManaCost ?? 0) &&
      nextManaUnres < nextManaCost
    ) {
      violations.push(
        `ManaUnreserved ${Math.round(nextManaUnres)}<ManaCost ${Math.round(nextManaCost)}`,
      );
      reasons.add("reservation");
    }
  }

  const baseLifeUnres = readStat(baseStats, "LifeUnreserved");
  const nextLifeUnres = readStat(candStats, "LifeUnreserved");
  if (
    nextLifeUnres !== undefined &&
    nextLifeUnres <= 0 &&
    (baseLifeUnres === undefined || baseLifeUnres > 0)
  ) {
    violations.push(`LifeUnreserved ${Math.round(nextLifeUnres)}<=0`);
    reasons.add("reservation");
  }

  for (const res of ["Life", "EnergyShield", "Mana"] as const) {
    const baseNet = readNetRegen(baseStats, res);
    const nextNet = readNetRegen(candStats, res);
    if (baseNet !== undefined && nextNet !== undefined && baseNet >= -0.5 && nextNet < -0.5) {
      violations.push(`Net${res}Regen ${Math.round(nextNet)}/s<0`);
      reasons.add("defense");
    }
  }

  // 5. Substantial EHP / Defense or DPS drop checks.
  const dpsKey = resolvePrimaryDpsKey(baseStats);
  const baseDps = readStat(baseStats, dpsKey) ?? readStat(baseStats, "CombinedDPS") ?? 0;
  const nextDps = readStat(candStats, dpsKey) ?? readStat(candStats, "CombinedDPS") ?? baseDps;
  const dpsPct = baseDps > 0 ? ((nextDps - baseDps) / baseDps) * 100 : 0;
  const dpsPctPerPt = dpsPct / pts;

  const baseEhp = readStat(baseStats, "TotalEHP") ?? 0;
  const nextEhp = readStat(candStats, "TotalEHP") ?? baseEhp;
  const ehpPct = baseEhp > 0 ? ((nextEhp - baseEhp) / baseEhp) * 100 : 0;
  const ehpPctPerPt = ehpPct / pts;

  const maxEhpLoss = thresholds.maxSafeEhpLossPct ?? DEFAULT_MAX_SAFE_EHP_LOSS_PCT;
  const maxEhpLossPerPt = thresholds.maxSafeEhpLossPctPerPt ?? DEFAULT_MAX_SAFE_EHP_LOSS_PER_PT;
  if (-ehpPct >= maxEhpLoss || -ehpPctPerPt >= maxEhpLossPerPt) {
    violations.push(`EHP drop ${roundDecimals(ehpPct, 2)}% (${roundDecimals(ehpPctPerPt, 2)}%/pt)`);
    reasons.add("defense");
  }

  // ISS #2656 hard guardrail: protect against >= 3% min(5 *MaximumHitTaken) drop
  // even when TotalEHP stays flat or jumps upward non-monotonically.
  const maxMinMaxHitLoss =
    thresholds.maxSafeMinMaxHitLossPct ?? DEFAULT_MAX_SAFE_MIN_MAX_HIT_LOSS_PCT;
  const minMaxHitDelta = computeMinMaxHitDeltaPct(baseStats, candStats);
  if (minMaxHitDelta.minMaxHitPct !== null && -minMaxHitDelta.minMaxHitPct >= maxMinMaxHitLoss) {
    const ehpCheck = detectEhpMonotonicityAnomaly(baseStats, candStats);
    const jumpSuffix = ehpCheck.isAnomalous ? " [ISS #2656 EHP non-monotonic]" : "";
    violations.push(
      `minMaxHit drop ${roundDecimals(minMaxHitDelta.minMaxHitPct, 2)}% (protected >=${maxMinMaxHitLoss}% floor)${jumpSuffix}`,
    );
    reasons.add("defense");
  }

  checkDefenseAndMomPoolGuardrails(baseStats, candStats, violations, reasons);

  const maxDpsLoss = thresholds.maxSafeDpsLossPct ?? DEFAULT_MAX_SAFE_DPS_LOSS_PCT;
  const maxDpsLossPerPt = thresholds.maxSafeDpsLossPctPerPt ?? DEFAULT_MAX_SAFE_DPS_LOSS_PER_PT;
  if (-dpsPct >= maxDpsLoss || -dpsPctPerPt >= maxDpsLossPerPt) {
    violations.push(`DPS drop ${roundDecimals(dpsPct, 2)}% (${roundDecimals(dpsPctPerPt, 2)}%/pt)`);
    reasons.add("dps");
  }

  const protectionReasons = [...reasons];
  const hasDefenseSpiritAttr =
    reasons.has("defense") ||
    reasons.has("spirit") ||
    reasons.has("attr") ||
    reasons.has("reservation");

  return {
    safe: violations.length === 0,
    violations,
    protectionReasons,
    ...(hasDefenseSpiritAttr ? { protectionTag: "[Defense/Spirit/Attr protected]" } : {}),
  };
}

const PRIORITY_RANK: Readonly<Record<PrunePriorityTier, number>> = {
  empty_socket: 0,
  dead_twig: 1,
  low_roi_detour: 2,
  low_impact: 3,
  protected: 4,
};

export interface RankEvaluatedPruneInput extends StructuralPruneGuardrailContext {
  readonly branches: readonly PrunableBranch[];
  readonly baseStats: Readonly<Record<string, number>>;
  readonly evalResultsByKey: ReadonlyMap<
    string,
    {
      readonly outputStats?: Readonly<Record<string, number>> | undefined;
      readonly error?: string | undefined;
    }
  >;
  readonly thresholds?: PruneGuardrailThresholds | undefined;
  readonly limit?: number | undefined;
}

const SAFE_TIER_GUARANTEE_ORDER: readonly PrunePriorityTier[] = [
  "empty_socket",
  "dead_twig",
  "low_roi_detour",
];

function compareSafeByPointsDesc(a: EvaluatedPruneBranch, b: EvaluatedPruneBranch): number {
  if (b.pointsFreed !== a.pointsFreed) return b.pointsFreed - a.pointsFreed;
  const pa = PRIORITY_RANK[a.priorityTier];
  const pb = PRIORITY_RANK[b.priorityTier];
  if (pa !== pb) return pa - pb;
  const combinedA = Math.max(0, -a.dpsPctPerPt) + Math.max(0, -a.ehpPctPerPt);
  const combinedB = Math.max(0, -b.dpsPctPerPt) + Math.max(0, -b.ehpPctPerPt);
  if (Math.abs(combinedA - combinedB) > 1e-6) return combinedA - combinedB;
  return a.anchorNodeId - b.anchorNodeId;
}

function collapseStrictSafeSubsets(
  safeBranches: readonly EvaluatedPruneBranch[],
): EvaluatedPruneBranch[] {
  const bySizeDesc = [...safeBranches].sort(
    (a, b) => b.nodeIds.length - a.nodeIds.length || compareSafeByPointsDesc(a, b),
  );
  const kept: EvaluatedPruneBranch[] = [];
  const keptSets: ReadonlySet<number>[] = [];
  for (const cand of bySizeDesc) {
    // Drop any smaller safe branch whose removedClusterIds is a strict subset of a larger safe branch
    // (e.g. a 2pt empty-socket spur contained inside a 12pt safe low_roi_detour cluster).
    const dominated = keptSets.some(
      (bigger) => bigger.size > cand.nodeIds.length && cand.nodeIds.every((id) => bigger.has(id)),
    );
    if (dominated) continue;
    kept.push(cand);
    keptSets.push(new Set(cand.nodeIds));
  }
  return kept;
}

function selectTierBalancedSafeBranches(
  maximalSafe: readonly EvaluatedPruneBranch[],
  limit: number,
): EvaluatedPruneBranch[] {
  if (maximalSafe.length <= limit) {
    return [...maximalSafe].sort(compareSafeByPointsDesc);
  }
  const sorted = [...maximalSafe].sort(compareSafeByPointsDesc);
  const picked: EvaluatedPruneBranch[] = [];
  const pickedKeys = new Set<string>();

  // Guarantee at least one representative from every non-empty primary priority tier so 1pt twigs
  // can never crowd out >=10pt low_roi_detour clusters (or standalone empty sockets).
  for (const tier of SAFE_TIER_GUARANTEE_ORDER) {
    if (picked.length >= limit) break;
    const topInTier = sorted.find((b) => b.priorityTier === tier && !pickedKeys.has(b.key));
    if (topInTier !== undefined) {
      picked.push(topInTier);
      pickedKeys.add(topInTier.key);
    }
  }
  for (const cand of sorted) {
    if (picked.length >= limit) break;
    if (pickedKeys.has(cand.key)) continue;
    picked.push(cand);
    pickedKeys.add(cand.key);
  }
  picked.sort(compareSafeByPointsDesc);
  return picked;
}

function findOverlappingProtectedCluster(
  safeBranch: EvaluatedPruneBranch,
  displayedProtected: readonly {
    readonly branch: EvaluatedPruneBranch;
    readonly nodeSet: ReadonlySet<number>;
  }[],
  allProtected: readonly {
    readonly branch: EvaluatedPruneBranch;
    readonly nodeSet: ReadonlySet<number>;
  }[],
): ParentProtectedClusterNote | undefined {
  const matchFrom = (
    pool: readonly {
      readonly branch: EvaluatedPruneBranch;
      readonly nodeSet: ReadonlySet<number>;
    }[],
    strictSupersetOnly: boolean,
  ): EvaluatedPruneBranch | undefined => {
    let best: EvaluatedPruneBranch | undefined;
    for (const entry of pool) {
      const p = entry.branch;
      const matches = strictSupersetOnly
        ? p.pointsFreed > safeBranch.pointsFreed &&
          safeBranch.nodeIds.every((id) => entry.nodeSet.has(id))
        : safeBranch.nodeIds.some((id) => entry.nodeSet.has(id));
      if (!matches) continue;
      if (
        best === undefined ||
        p.pointsFreed > best.pointsFreed ||
        (p.pointsFreed === best.pointsFreed && p.anchorNodeId < best.anchorNodeId)
      ) {
        best = p;
      }
    }
    return best;
  };

  const chosen =
    matchFrom(displayedProtected, true) ??
    matchFrom(allProtected, true) ??
    matchFrom(displayedProtected, false) ??
    matchFrom(allProtected, false);
  if (chosen === undefined) return undefined;
  return {
    rootNodeId: chosen.anchorNodeId,
    rootName: chosen.label,
    ...(chosen.labelZh !== undefined ? { rootNameZh: chosen.labelZh } : {}),
    pointsFreed: chosen.pointsFreed,
    blockedBy: chosen.guardrails.violations,
  };
}

export function rankEvaluatedPruneBranches(input: RankEvaluatedPruneInput): {
  readonly safe: readonly EvaluatedPruneBranch[];
  readonly protected: readonly EvaluatedPruneBranch[];
  readonly safeTotalCount: number;
  readonly protectedTotalCount: number;
  readonly all: readonly EvaluatedPruneBranch[];
  readonly dpsKey: string;
} {
  const dpsKey = resolvePrimaryDpsKey(input.baseStats);
  const baseDps =
    readStat(input.baseStats, dpsKey) ?? readStat(input.baseStats, "CombinedDPS") ?? 0;
  const baseEhp = readStat(input.baseStats, "TotalEHP") ?? 0;
  const baseSpirit = readStat(input.baseStats, "SpiritUnreserved") ?? 0;
  const th = input.thresholds ?? {};
  const detourMinPts = th.longDetourMinPoints ?? DEFAULT_LONG_DETOUR_MIN_PTS;
  const detourMaxDpsPerPt = th.longDetourMaxDpsPctPerPt ?? DEFAULT_LONG_DETOUR_MAX_DPS_PER_PT;
  const detourMaxEhpPerPt = th.longDetourMaxEhpPctPerPt ?? DEFAULT_LONG_DETOUR_MAX_EHP_PER_PT;

  const evaluated: EvaluatedPruneBranch[] = [];
  for (const br of input.branches) {
    const ev = input.evalResultsByKey.get(br.key);
    if (ev === undefined || ev.error !== undefined || ev.outputStats === undefined) {
      continue;
    }
    const out = ev.outputStats;
    const candDps = readStat(out, dpsKey) ?? readStat(out, "CombinedDPS") ?? baseDps;
    const candEhp = readStat(out, "TotalEHP") ?? baseEhp;
    const candSpirit = readStat(out, "SpiritUnreserved") ?? baseSpirit;

    const dpsDelta = candDps - baseDps;
    const ehpDelta = candEhp - baseEhp;
    const dpsPct = baseDps > 0 ? (dpsDelta / baseDps) * 100 : 0;
    const ehpPct = baseEhp > 0 ? (ehpDelta / baseEhp) * 100 : 0;
    const pts = Math.max(1, br.pointsFreed);
    const dpsPctPerPt = dpsPct / pts;
    const ehpPctPerPt = ehpPct / pts;

    const guardrails = applyStructuralPruneGuardrails(
      br,
      evaluatePoe2PruneGuardrails(input.baseStats, out, pts, th),
      input,
      { dpsPct, ehpPct },
    );
    let priorityTier: PrunePriorityTier;
    if (!guardrails.safe) {
      priorityTier = "protected";
    } else if (
      br.includesEmptySocketIds.length > 0 &&
      Math.abs(dpsPct) < 0.05 &&
      Math.abs(ehpPct) < 0.05
    ) {
      priorityTier = "empty_socket";
    } else if (Math.abs(dpsPct) < 0.05 && Math.abs(ehpPct) < 0.05) {
      priorityTier = "dead_twig";
    } else if (
      pts >= detourMinPts &&
      Math.abs(dpsPctPerPt) <= detourMaxDpsPerPt &&
      Math.abs(ehpPctPerPt) <= detourMaxEhpPerPt
    ) {
      priorityTier = "low_roi_detour";
    } else {
      priorityTier = "low_impact";
    }

    evaluated.push({
      ...br,
      dpsKey,
      dpsDelta: roundDecimals(dpsDelta, 2),
      dpsPct: roundDecimals(dpsPct, 3),
      dpsPctPerPt: roundDecimals(dpsPctPerPt, 3),
      ehpDelta: roundDecimals(ehpDelta, 2),
      ehpPct: roundDecimals(ehpPct, 3),
      ehpPctPerPt: roundDecimals(ehpPctPerPt, 3),
      spiritUnreservedDelta: roundDecimals(candSpirit - baseSpirit, 1),
      priorityTier,
      guardrails,
    });
  }

  const compareBranches = (a: EvaluatedPruneBranch, b: EvaluatedPruneBranch): number => {
    const pa = PRIORITY_RANK[a.priorityTier];
    const pb = PRIORITY_RANK[b.priorityTier];
    if (pa !== pb) return pa - pb;
    if (a.priorityTier === "low_roi_detour" || a.priorityTier === "empty_socket") {
      // Larger waste freed first among equivalent detours/empty socket spurs.
      const lossA = Math.abs(a.dpsPctPerPt) + Math.abs(a.ehpPctPerPt);
      const lossB = Math.abs(b.dpsPctPerPt) + Math.abs(b.ehpPctPerPt);
      if (Math.abs(lossA - lossB) > 0.05) return lossA - lossB;
      if (b.pointsFreed !== a.pointsFreed) return b.pointsFreed - a.pointsFreed;
    }
    const combinedA = Math.max(0, -a.dpsPctPerPt) + Math.max(0, -a.ehpPctPerPt);
    const combinedB = Math.max(0, -b.dpsPctPerPt) + Math.max(0, -b.ehpPctPerPt);
    if (combinedA !== combinedB) return combinedA - combinedB;
    if (b.pointsFreed !== a.pointsFreed) return b.pointsFreed - a.pointsFreed;
    return a.anchorNodeId - b.anchorNodeId;
  };

  evaluated.sort(compareBranches);
  const limit = Math.max(1, input.limit ?? 20);
  const safeAll = evaluated.filter((b) => b.guardrails.safe);
  const safeMaximal = collapseStrictSafeSubsets(safeAll);
  const protectedAll = evaluated.filter((b) => !b.guardrails.safe);
  const protectedList = protectedAll.slice(0, limit);

  const displayedProtPool = protectedList.map((branch) => ({
    branch,
    nodeSet: new Set(branch.nodeIds),
  }));
  const allProtPool = protectedAll.map((branch) => ({
    branch,
    nodeSet: new Set(branch.nodeIds),
  }));

  const selectedSafe = selectTierBalancedSafeBranches(safeMaximal, limit).map((cand) => {
    const parentProtectedCluster = findOverlappingProtectedCluster(
      cand,
      displayedProtPool,
      allProtPool,
    );
    return parentProtectedCluster !== undefined ? { ...cand, parentProtectedCluster } : cand;
  });

  return {
    safe: selectedSafe,
    protected: protectedList,
    safeTotalCount: safeMaximal.length,
    protectedTotalCount: protectedAll.length,
    all: evaluated,
    dpsKey,
  };
}
