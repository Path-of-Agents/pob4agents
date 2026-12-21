// SPDX-License-Identifier: GPL-3.0-only
import type {
  ExtremeCandidateResult,
  ExtremeConvergence,
  ExtremeProfile,
  ExtremeTierName,
  ExtremeTierResult,
  ExtremeVetoEntry,
} from "@pob4agents/schema";
import { roundDecimals } from "../shared/guards.js";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "./p4_veto.js";

export interface StackingInput {
  readonly profile: ExtremeProfile;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly baseContext: Omit<ExtremeVetoContext, "targetTier">;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn?: (() => number) | undefined;
}

export interface StackingOutput {
  readonly tiers: readonly ExtremeTierResult[];
  readonly vetoLedger: readonly ExtremeVetoEntry[];
  readonly convergence: ExtremeConvergence;
}

interface ScoredCandidate {
  readonly raw: ExtremeCandidateInput;
  readonly result: ExtremeCandidateResult;
  readonly score: number;
}

const ALL_TIERS: readonly ExtremeTierName[] = ["budget", "balanced", "endgame", "boss"] as const;
const CONVERGENCE_MARGINAL_PCT = 2.0;
const MAX_RARE_PREFIXES = 3;

export function resolveTargetTiers(profile: ExtremeProfile): readonly ExtremeTierName[] {
  return profile === "all" ? ALL_TIERS : [profile];
}

function tierAllowsCandidate(tier: ExtremeTierName, cand: ExtremeCandidateInput): boolean {
  const rank: Readonly<Record<ExtremeTierName, number>> = {
    budget: 1,
    balanced: 2,
    endgame: 3,
    boss: 4,
  };
  if (tier === "boss") {
    return true;
  }
  return rank[cand.tierHint] <= rank[tier];
}

function evaluateTierCandidatePool(params: {
  readonly tier: ExtremeTierName;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly tierCtx: ExtremeVetoContext;
  readonly seenLedgerKey: Set<string>;
  readonly vetoLedger: ExtremeVetoEntry[];
  readonly remediationNotes: string[];
}): ScoredCandidate[] {
  const evaluatedPool: ScoredCandidate[] = [];
  for (const cand of params.candidates) {
    if (!tierAllowsCandidate(params.tier, cand)) {
      continue;
    }
    const ev = evaluateCandidateSevenGates(cand, params.tierCtx);
    for (const entry of ev.ledgerEntries) {
      const key = `${params.tier}:${entry.candidateId}:${entry.gateId}:${entry.verdict}`;
      if (!params.seenLedgerKey.has(key)) {
        params.seenLedgerKey.add(key);
        params.vetoLedger.push(entry);
      }
    }
    if (ev.verdict === "VETOED") {
      if (ev.ledgerEntries.some((e) => e.gateId === "G4_CLIFF")) {
        params.remediationNotes.push(
          `Cliff detected on '${cand.label}'; prioritize resistance/attribute/spirit headroom before re-attempting.`,
        );
      }
      continue;
    }
    const score =
      params.tier === "boss"
        ? ev.trueDpsDeltaPct + cand.deltaEhpPct * 0.5
        : ev.trueDpsDeltaPct + cand.deltaEhpPct * 0.35;
    const result: ExtremeCandidateResult = {
      id: cand.id,
      label: cand.label,
      kind: cand.kind,
      tierHint: cand.tierHint,
      ...(cand.slot !== undefined ? { slot: cand.slot } : {}),
      deltaDpsPct: roundDecimals(cand.deltaDpsPct, 2),
      deltaEhpPct: roundDecimals(cand.deltaEhpPct, 2),
      trueDpsDeltaPct: roundDecimals(ev.trueDpsDeltaPct, 2),
      ...(cand.estimatedCostDiv !== undefined ? { estimatedCostDiv: cand.estimatedCostDiv } : {}),
      verdict: ev.verdict,
      ...(cand.shadowSubzeroDpsPct !== undefined || cand.shadowBossDpsPct !== undefined
        ? {
            shadowDeltas: {
              ...(cand.shadowSubzeroDpsPct !== undefined
                ? { SHADOW_SUBZERO_RES: roundDecimals(cand.shadowSubzeroDpsPct, 2) }
                : {}),
              ...(cand.shadowBossDpsPct !== undefined
                ? { SHADOW_BOSS: roundDecimals(cand.shadowBossDpsPct, 2) }
                : {}),
            },
          }
        : {}),
      ...(ev.notes.length > 0 ? { notes: ev.notes } : {}),
    };
    evaluatedPool.push({ raw: cand, result, score });
  }
  evaluatedPool.sort((a, b) => b.score - a.score || a.raw.id.localeCompare(b.raw.id));
  return evaluatedPool;
}

function stackSingleTier(params: {
  readonly tier: ExtremeTierName;
  readonly evaluatedPool: readonly ScoredCandidate[];
  readonly baseContext: Omit<ExtremeVetoContext, "targetTier">;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly getElapsed: () => number;
  readonly remediationNotes: string[];
}): {
  readonly result: ExtremeTierResult;
  readonly rounds: number;
  readonly finalMarginalGainPct: number;
  readonly hitTimeLimit: boolean;
  readonly hitMaxRounds: boolean;
} {
  const selected: ExtremeCandidateResult[] = [];
  const selectedSlots = new Set<string>();
  const selectedLineageNames = new Set<string>();
  const slotPrefixCounts = new Map<string, number>();
  const pickedIds = new Set<string>();

  let stackedDpsPct = 0;
  let stackedEhpPct = 0;
  let totalSpentDiv = 0;
  let rounds = 0;
  let converged = false;
  let finalMarginalGainPct = 0;
  let hitTimeLimit = false;
  let hitMaxRounds = false;

  for (let r = 1; r <= params.maxRounds; r += 1) {
    if (params.getElapsed() >= params.maxSeconds) {
      hitTimeLimit = true;
      break;
    }
    rounds = r;
    let roundMarginalGain = 0;

    for (const item of params.evaluatedPool) {
      if (pickedIds.has(item.raw.id)) {
        continue;
      }
      if (item.result.verdict !== "SURVIVED" && params.baseContext.allowInGameUnverified !== true) {
        continue;
      }
      const slotKey =
        item.raw.slot !== undefined ? `${item.raw.kind}:${item.raw.slot.toLowerCase()}` : null;
      if (slotKey !== null && item.raw.kind !== "tree" && selectedSlots.has(slotKey)) {
        continue;
      }
      if (item.raw.isLineage === true) {
        const linKey = (item.raw.gemName ?? item.raw.label).trim().toLowerCase();
        if (selectedLineageNames.has(linKey)) {
          continue;
        }
      }
      if (item.raw.slot !== undefined && item.raw.prefixCount !== undefined) {
        const existingPrefixes = slotPrefixCounts.get(item.raw.slot.toLowerCase()) ?? 0;
        if (Math.max(existingPrefixes, item.raw.prefixCount) > MAX_RARE_PREFIXES) {
          params.remediationNotes.push(
            `Skipped '${item.raw.label}' in stacking: exceeds 3-prefix rare affix slot budget on ${item.raw.slot}.`,
          );
          continue;
        }
      }
      const itemCost = item.raw.estimatedCostDiv ?? 0;
      if (
        params.baseContext.budgetDivCap !== undefined &&
        totalSpentDiv + itemCost > params.baseContext.budgetDivCap
      ) {
        continue;
      }
      if (stackedEhpPct + item.raw.deltaEhpPct <= -15) {
        params.remediationNotes.push(
          `Backtracked '${item.raw.label}': cumulative EHP (${roundDecimals(stackedEhpPct + item.raw.deltaEhpPct, 1)}%) would cross -15% cliff.`,
        );
        continue;
      }

      pickedIds.add(item.raw.id);
      selected.push(item.result);
      if (slotKey !== null && item.raw.kind !== "tree") {
        selectedSlots.add(slotKey);
      }
      if (item.raw.isLineage === true) {
        selectedLineageNames.add((item.raw.gemName ?? item.raw.label).trim().toLowerCase());
      }
      if (item.raw.slot !== undefined && item.raw.prefixCount !== undefined) {
        slotPrefixCounts.set(item.raw.slot.toLowerCase(), item.raw.prefixCount);
      }
      totalSpentDiv += itemCost;
      const marginal = Math.max(0, item.result.trueDpsDeltaPct ?? item.result.deltaDpsPct);
      roundMarginalGain += marginal;
      stackedDpsPct = roundDecimals(
        ((1 + stackedDpsPct / 100) * (1 + marginal / 100) - 1) * 100,
        2,
      );
      stackedEhpPct = roundDecimals(stackedEhpPct + item.raw.deltaEhpPct, 2);
    }

    finalMarginalGainPct = roundDecimals(roundMarginalGain, 2);
    if (roundMarginalGain < CONVERGENCE_MARGINAL_PCT) {
      converged = true;
      break;
    }
    if (r === params.maxRounds) {
      hitMaxRounds = true;
    }
  }

  return {
    result: {
      tier: params.tier,
      ...(params.baseContext.budgetDivCap !== undefined
        ? { budgetDivCap: params.baseContext.budgetDivCap }
        : {}),
      selectedCandidates: selected,
      stackedDeltaDpsPct: stackedDpsPct,
      stackedDeltaEhpPct: stackedEhpPct,
      hardFloorsMet: true,
      cliffRemediationNotes: [...new Set(params.remediationNotes)],
      roundCount: rounds,
      converged,
    },
    rounds,
    finalMarginalGainPct,
    hitTimeLimit,
    hitMaxRounds,
  };
}

/**
 * Pure greedy + backtracking joint stacking across Pareto tiers with affix-slot budget,
 * limit=1 uniqueness, and convergence/round/wall-clock circuit breakers.
 */
export function runJointStackingLoop(input: StackingInput): StackingOutput {
  const targetTiers = resolveTargetTiers(input.profile);
  const getElapsed = input.elapsedSecondsFn ?? (() => 0);
  const vetoLedger: ExtremeVetoEntry[] = [];
  const tierResults: ExtremeTierResult[] = [];
  const seenLedgerKey = new Set<string>();

  let maxRoundsExecuted = 0;
  let finalMarginalGainPct = 0;
  let stoppedReason: ExtremeConvergence["stoppedReason"] =
    input.candidates.length === 0 ? "no_candidates" : "converged";

  for (const tier of targetTiers) {
    const remediationNotes: string[] = [];
    const tierCtx: ExtremeVetoContext = {
      ...input.baseContext,
      targetTier: tier,
    };
    const evaluatedPool = evaluateTierCandidatePool({
      tier,
      candidates: input.candidates,
      tierCtx,
      seenLedgerKey,
      vetoLedger,
      remediationNotes,
    });
    const stacked = stackSingleTier({
      tier,
      evaluatedPool,
      baseContext: input.baseContext,
      maxRounds: input.maxRounds,
      maxSeconds: input.maxSeconds,
      getElapsed,
      remediationNotes,
    });
    maxRoundsExecuted = Math.max(maxRoundsExecuted, stacked.rounds);
    finalMarginalGainPct = stacked.finalMarginalGainPct;
    if (stacked.hitTimeLimit) {
      stoppedReason = "max_seconds";
    } else if (stacked.hitMaxRounds && stoppedReason !== "max_seconds") {
      stoppedReason = "max_rounds";
    }
    tierResults.push(stacked.result);
  }

  return {
    tiers: tierResults,
    vetoLedger,
    convergence: {
      roundsExecuted: maxRoundsExecuted,
      maxRounds: input.maxRounds,
      elapsedSeconds: roundDecimals(Math.max(0, getElapsed()), 2),
      maxSeconds: input.maxSeconds,
      stoppedReason,
      finalMarginalGainPct,
    },
  };
}
