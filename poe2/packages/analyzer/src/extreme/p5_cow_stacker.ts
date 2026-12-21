// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, xmlToShareCode } from "@pob4agents/core";
import { DERIVED_CACHE_STAT_KEYS, withCowSnapshot } from "@pob4agents/lua-bridge";
import type {
  ExtremeCandidateResult,
  ExtremeConvergence,
  ExtremeProfile,
  ExtremeTierName,
  ExtremeTierResult,
  ExtremeVetoEntry,
} from "@pob4agents/schema";
import {
  allHardFloorsMet,
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  type ExtremeVetoContext,
  insertSupportGemIntoSkillGroupXml,
  resolveTargetTiers,
  type StatSnapshot,
  selectTierStackingCandidates,
  statSnapshotFromPobStats,
  type TierSelectionResult,
} from "@pob4agents/solvers";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readRecord,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import {
  buildIncrementalRemediationCandidate,
  detectRemediationHardRegression,
  totalHardDeficit,
} from "./p5_remediation.js";

export interface CowStackingInput {
  readonly worker: AnalyzerWorker;
  readonly shadowXml: string;
  readonly p1: ExtremeP1Result;
  readonly profile: ExtremeProfile;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly baseContext: Omit<ExtremeVetoContext, "targetTier">;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
  readonly assetsDir?: string | undefined;
}

export interface CowStackingOutput {
  readonly tiers: readonly ExtremeTierResult[];
  readonly tierXmlByTier: ReadonlyMap<ExtremeTierName, string>;
  readonly vetoLedger: readonly ExtremeVetoEntry[];
  readonly convergence: ExtremeConvergence;
}

const CONVERGENCE_MARGINAL_PCT = 2.0;
const MAX_REMEDIATION_ATTEMPTS_PER_ROUND = 4;

interface MeasuredBuildState {
  readonly dps: number;
  readonly ehp: number;
  readonly snap: StatSnapshot;
}

async function readCurrentStatsAndSnap(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
): Promise<MeasuredBuildState> {
  const statsPayload = await worker.call("get_stats", {}, 20_000);
  const rawStats = readRecord(statsPayload, "stats");
  const statsMap = Object.keys(rawStats).length > 0 ? rawStats : statsPayload;
  const dps =
    readFiniteNumber(statsMap, "CombinedDPS", 0) || readFiniteNumber(statsMap, "TotalDPS", 0);
  const ehp = readFiniteNumber(statsMap, "TotalEHP", 0);
  const snap = statSnapshotFromPobStats(statsMap, {
    level: p1.baseline.level,
    ascendancy: p1.baseline.ascendClassName,
  });
  return { dps, ehp, snap };
}

async function applyMutationToWorker(
  worker: AnalyzerWorker,
  mutation: ExtremeCandidateMutation,
): Promise<boolean> {
  if (mutation.kind === "support_add") {
    const exported = await exportBuildFromWorker(worker, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_p5_support_add",
    });
    const inserted = insertSupportGemIntoSkillGroupXml(exported.xml ?? "", mutation.groupIndex, {
      nameSpec: mutation.gemName,
      gemId: mutation.gemId,
      skillId: mutation.skillId,
      level: mutation.level,
      quality: mutation.quality,
    });
    if (!inserted.inserted) {
      return false;
    }
    await worker.call(
      "import_code",
      { code: xmlToShareCode(inserted.xml), mode: "replace" },
      30_000,
    );
    return true;
  }

  if (mutation.kind === "equip_item") {
    const added = await worker.call("add_item", {
      raw: mutation.rawItemText,
      slotName: mutation.slot,
    });
    const itemId = readInteger(added, "id", 0) || readInteger(added, "itemId", 0);
    if (itemId > 0) {
      await worker.call("equip_item", { id: itemId, slotName: mutation.slot });
    }
    return true;
  }

  if (mutation.kind === "tree_remove") {
    for (const id of mutation.nodeIds) {
      await worker.call("tree_click", { id });
    }
    return mutation.nodeIds.length > 0;
  }
  return false;
}

function pctDelta(after: number, before: number): number {
  return before > 0 ? roundTo(((after - before) / before) * 100, 2) : 0;
}

function markProtectedSocket(
  map: Map<string, Set<number>>,
  slotKey: string,
  socketIndex: number,
): void {
  const existing = map.get(slotKey);
  if (existing !== undefined) {
    existing.add(socketIndex);
    return;
  }
  map.set(slotKey, new Set<number>([socketIndex]));
}

function extractSocketIndexFromLabel(label: string): number | null {
  const marker = "Socket #";
  const idx = label.indexOf(marker);
  if (idx < 0) {
    return null;
  }
  let pos = idx + marker.length;
  let digits = "";
  while (pos < label.length) {
    const ch = label.charCodeAt(pos);
    if (ch >= 48 && ch <= 57) {
      digits += label[pos] ?? "";
      pos += 1;
    } else {
      break;
    }
  }
  if (digits.length === 0) {
    return null;
  }
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed - 1 : null;
}

interface SingleTierCowExecutionResult {
  readonly tierResult: ExtremeTierResult;
  readonly tierXml: string;
  readonly tierVetoEntries: readonly ExtremeVetoEntry[];
  readonly marginal: number;
  readonly rounds: number;
  readonly timedOut: boolean;
}

async function runRemediationRound(params: {
  readonly w: AnalyzerWorker;
  readonly tier: ExtremeTierName;
  readonly round: number;
  readonly input: CowStackingInput;
  readonly baseEhp: number;
  readonly lastStats: MeasuredBuildState;
  readonly spentDiv: number;
  readonly protectedSocketsBySlot: Map<string, Set<number>>;
  readonly tempExcludedSocketsBySlot: Map<string, Set<number>>;
  readonly triedCandidateIds: Set<string>;
  readonly seenLedgerKey: Set<string>;
  readonly appliedCandidates: ExtremeCandidateResult[];
  readonly tierVetoEntries: ExtremeVetoEntry[];
  readonly notes: string[];
}): Promise<{
  readonly lastStats: MeasuredBuildState;
  readonly spentDiv: number;
  readonly currentHardMet: boolean;
  readonly appliedAny: boolean;
  readonly timedOut: boolean;
}> {
  let lastStats = params.lastStats;
  let spentDiv = params.spentDiv;
  let currentHardMet = allHardFloorsMet(
    lastStats.snap,
    params.input.baseContext.chaosFloor,
    params.input.baseContext.overcapTarget,
  );
  let appliedAny = false;
  let timedOut = false;

  for (let attempt = 0; attempt < MAX_REMEDIATION_ATTEMPTS_PER_ROUND; attempt += 1) {
    if (params.input.elapsedSecondsFn() >= params.input.maxSeconds) {
      timedOut = true;
      break;
    }
    const proposal = await buildIncrementalRemediationCandidate({
      worker: params.w,
      p1: params.input.p1,
      snap: lastStats.snap,
      overcap: params.input.baseContext.overcapTarget,
      chaosFloor: params.input.baseContext.chaosFloor,
      protectedSocketsBySlot: params.protectedSocketsBySlot,
      tempExcludedSocketsBySlot: params.tempExcludedSocketsBySlot,
      triedCandidateIds: params.triedCandidateIds,
      assetsDir: params.input.assetsDir,
    });
    if (proposal === null || proposal.candidate.mutation === undefined) {
      params.notes.push(
        `Round ${params.round}: hard floors remain unmet with no remaining editable socket remediation.`,
      );
      break;
    }
    params.triedCandidateIds.add(proposal.candidate.id);

    const remainingBudgetCap =
      params.input.baseContext.budgetDivCap !== undefined
        ? Math.max(0, roundTo(params.input.baseContext.budgetDivCap - spentDiv, 4))
        : undefined;
    const remSelection = selectTierStackingCandidates({
      tier: params.tier,
      candidates: [proposal.candidate],
      baseContext: {
        ...params.input.baseContext,
        budgetDivCap: remainingBudgetCap,
      },
      seenLedgerKey: params.seenLedgerKey,
    });
    params.tierVetoEntries.push(...remSelection.vetoLedgerEntries);
    params.notes.push(...remSelection.remediationNotes);

    const accepted = remSelection.selected[0];
    if (accepted === undefined) {
      params.notes.push(
        `Round ${params.round}: remediation '${proposal.candidate.label}' blocked by 7-Gate or remaining budget cap.`,
      );
      continue;
    }

    const preStepExport = await exportBuildFromWorker(params.w, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_p5_remediate_pre",
    });
    const deficitBefore = totalHardDeficit(
      lastStats.snap,
      params.input.baseContext.overcapTarget,
      params.input.baseContext.chaosFloor,
    );
    let didApply = false;
    try {
      didApply = await applyMutationToWorker(params.w, proposal.candidate.mutation);
    } catch {
      await params.w.call("import_code", { code: preStepExport.code, mode: "replace" }, 30_000);
      continue;
    }
    if (!didApply) {
      continue;
    }

    const nextStats = await readCurrentStatsAndSnap(params.w, params.input.p1);
    const deficitAfter = totalHardDeficit(
      nextStats.snap,
      params.input.baseContext.overcapTarget,
      params.input.baseContext.chaosFloor,
    );
    const nextHardMet = allHardFloorsMet(
      nextStats.snap,
      params.input.baseContext.chaosFloor,
      params.input.baseContext.overcapTarget,
    );
    const nextEhpPct = pctDelta(nextStats.ehp, params.baseEhp);
    const hardRegression = detectRemediationHardRegression(lastStats.snap, nextStats.snap);
    const improved = deficitAfter < deficitBefore || (!currentHardMet && nextHardMet);
    if (!improved || hardRegression !== null || nextEhpPct <= -15) {
      await params.w.call("import_code", { code: preStepExport.code, mode: "replace" }, 30_000);
      if (hardRegression !== null) {
        // Temporarily skip this socket under the current state only; cleared after any committed change.
        markProtectedSocket(
          params.tempExcludedSocketsBySlot,
          proposal.slotKey,
          proposal.targetSocketIndex,
        );
      }
      const reason =
        hardRegression !== null
          ? `introduced/worsened hard deficit (${hardRegression})`
          : !improved
            ? "did not reduce target deficit"
            : `EHP ${nextEhpPct}% <= -15%`;
      params.notes.push(
        `Round ${params.round}: reverted remediation '${proposal.candidate.label}' (${reason}).`,
      );
      continue;
    }

    markProtectedSocket(
      params.protectedSocketsBySlot,
      proposal.slotKey,
      proposal.targetSocketIndex,
    );
    // Build state changed: clear temporary exclusions so previously reverted sockets may be retried.
    params.tempExcludedSocketsBySlot.clear();
    params.triedCandidateIds.clear();
    const stepDpsPct = pctDelta(nextStats.dps, lastStats.dps);
    const stepEhpPct = pctDelta(nextStats.ehp, lastStats.ehp);
    spentDiv = roundTo(spentDiv + (proposal.candidate.estimatedCostDiv ?? 0), 4);
    lastStats = nextStats;
    currentHardMet = nextHardMet;
    appliedAny = true;

    params.appliedCandidates.push({
      id: accepted.result.id,
      label: accepted.result.label,
      kind: accepted.result.kind,
      tierHint: accepted.result.tierHint,
      ...(accepted.result.slot !== undefined ? { slot: accepted.result.slot } : {}),
      deltaDpsPct: stepDpsPct,
      deltaEhpPct: stepEhpPct,
      ...(accepted.result.estimatedCostDiv !== undefined
        ? { estimatedCostDiv: accepted.result.estimatedCostDiv }
        : {}),
      verdict: accepted.result.verdict,
    });
    params.notes.push(
      `Round ${params.round}: applied '${proposal.candidate.label}' (deficit ${deficitBefore} -> ${deficitAfter}, hardFloorsMet=${String(currentHardMet)}).`,
    );
    break;
  }

  return { lastStats, spentDiv, currentHardMet, appliedAny, timedOut };
}

async function executeSingleTierInCow(
  w: AnalyzerWorker,
  tier: ExtremeTierName,
  selection: TierSelectionResult,
  seenLedgerKey: Set<string>,
  input: CowStackingInput,
): Promise<SingleTierCowExecutionResult> {
  const baseDps = input.p1.baseline.dps;
  const baseEhp = input.p1.baseline.ehp;
  const appliedCandidates: ExtremeCandidateResult[] = [];
  const tierVetoEntries: ExtremeVetoEntry[] = [];
  const notes = [...selection.remediationNotes];
  const protectedSocketsBySlot = new Map<string, Set<number>>();
  const tempExcludedSocketsBySlot = new Map<string, Set<number>>();
  const triedCandidateIds = new Set<string>();
  const isTimedOut = (): boolean => input.elapsedSecondsFn() >= input.maxSeconds;
  let lastStats = await readCurrentStatsAndSnap(w, input.p1);
  let spentDiv = 0;
  let rounds = 1;
  let timedOut = false;

  for (const item of selection.selected) {
    if (isTimedOut()) {
      timedOut = true;
      notes.push(`Wall-clock budget (${input.maxSeconds}s) reached during primary stacking.`);
      break;
    }
    const mut = item.raw.mutation;
    if (mut === undefined) {
      notes.push(`Dropped '${item.raw.label}': missing executable CoW mutation payload.`);
      continue;
    }
    const preStepExport = await exportBuildFromWorker(w, {
      includeXml: true,
      requireWorkerExport: true,
      sourceHint: "extreme_p5_pre_step",
    });
    let didApply = false;
    try {
      didApply = await applyMutationToWorker(w, mut);
    } catch {
      await w.call("import_code", { code: preStepExport.code, mode: "replace" }, 30_000);
      continue;
    }
    if (!didApply) {
      continue;
    }
    const nextStats = await readCurrentStatsAndSnap(w, input.p1);
    const nextEhpPct = pctDelta(nextStats.ehp, baseEhp);
    const nextHardMet = allHardFloorsMet(
      nextStats.snap,
      input.baseContext.chaosFloor,
      input.baseContext.overcapTarget,
    );
    const brokeHardFloor = input.p1.baseline.hardFloorsMet && !nextHardMet;
    if (nextEhpPct <= -15 || brokeHardFloor) {
      await w.call("import_code", { code: preStepExport.code, mode: "replace" }, 30_000);
      notes.push(
        `Reverted '${item.raw.label}' during live CoW stacking (${brokeHardFloor ? "violated hard floor" : `EHP ${nextEhpPct}% <= -15%`}).`,
      );
      continue;
    }
    if (item.raw.kind === "rune" && item.raw.slot !== undefined) {
      const sockIdx = extractSocketIndexFromLabel(item.raw.label);
      if (sockIdx !== null) {
        markProtectedSocket(protectedSocketsBySlot, item.raw.slot.toLowerCase(), sockIdx);
      }
    }
    spentDiv = roundTo(spentDiv + (item.raw.estimatedCostDiv ?? 0), 4);
    lastStats = nextStats;
    appliedCandidates.push(item.result);
  }

  if (isTimedOut()) {
    timedOut = true;
  }

  let prevRoundDpsPct = pctDelta(lastStats.dps, baseDps);
  let marginalGainPct = prevRoundDpsPct;
  let currentHardMet = allHardFloorsMet(
    lastStats.snap,
    input.baseContext.chaosFloor,
    input.baseContext.overcapTarget,
  );

  while (!timedOut && !currentHardMet && rounds < input.maxRounds) {
    if (isTimedOut()) {
      timedOut = true;
      notes.push(`Wall-clock budget (${input.maxSeconds}s) reached before round ${rounds + 1}.`);
      break;
    }
    rounds += 1;
    const remRes = await runRemediationRound({
      w,
      tier,
      round: rounds,
      input,
      baseEhp,
      lastStats,
      spentDiv,
      protectedSocketsBySlot,
      tempExcludedSocketsBySlot,
      triedCandidateIds,
      seenLedgerKey,
      appliedCandidates,
      tierVetoEntries,
      notes,
    });
    lastStats = remRes.lastStats;
    spentDiv = remRes.spentDiv;
    currentHardMet = remRes.currentHardMet;
    timedOut = timedOut || remRes.timedOut;

    const currentDpsPct = pctDelta(lastStats.dps, baseDps);
    marginalGainPct = roundTo(currentDpsPct - prevRoundDpsPct, 2);
    prevRoundDpsPct = currentDpsPct;
    if (!remRes.appliedAny || timedOut) {
      break;
    }
  }

  const finalExport = await exportBuildFromWorker(w, {
    includeXml: true,
    requireWorkerExport: true,
    sourceHint: "extreme_p5_tier_export",
  });

  if (isTimedOut()) {
    timedOut = true;
  }

  // Unified live CoW delta: always computed directly from final measured state vs baseline.
  const stackedDpsPct = pctDelta(lastStats.dps, baseDps);
  const stackedEhpPct = pctDelta(lastStats.ehp, baseEhp);
  const converged =
    !timedOut && (Math.abs(marginalGainPct) < CONVERGENCE_MARGINAL_PCT || rounds < input.maxRounds);

  return {
    tierResult: {
      tier,
      ...(input.baseContext.budgetDivCap !== undefined
        ? { budgetDivCap: input.baseContext.budgetDivCap }
        : {}),
      selectedCandidates: appliedCandidates,
      stackedDeltaDpsPct: stackedDpsPct,
      stackedDeltaEhpPct: stackedEhpPct,
      hardFloorsMet: currentHardMet,
      cliffRemediationNotes: [...new Set(notes)],
      roundCount: rounds,
      converged,
    },
    tierXml: finalExport.xml ?? input.shadowXml,
    tierVetoEntries,
    marginal: marginalGainPct,
    rounds,
    timedOut,
  };
}

/**
 * Phase P5: Live CoW joint stacking & multi-round cliff remediation loop.
 */
export async function runLiveCowStackingLoop(input: CowStackingInput): Promise<CowStackingOutput> {
  const targetTiers = resolveTargetTiers(input.profile);
  const vetoLedger: ExtremeVetoEntry[] = [];
  const seenLedgerKey = new Set<string>();
  const tierResults: ExtremeTierResult[] = [];
  const tierXmlByTier = new Map<ExtremeTierName, string>();

  let maxRoundsExecuted = 0;
  let finalMarginalGainPct = 0;
  let stoppedReason: ExtremeConvergence["stoppedReason"] =
    input.candidates.length === 0 ? "no_candidates" : "converged";

  for (const tier of targetTiers) {
    if (input.elapsedSecondsFn() >= input.maxSeconds) {
      stoppedReason = "max_seconds";
      tierResults.push({
        tier,
        ...(input.baseContext.budgetDivCap !== undefined
          ? { budgetDivCap: input.baseContext.budgetDivCap }
          : {}),
        selectedCandidates: [],
        stackedDeltaDpsPct: 0,
        stackedDeltaEhpPct: 0,
        hardFloorsMet: input.p1.baseline.hardFloorsMet,
        cliffRemediationNotes: [],
        roundCount: 0,
        converged: false,
      });
      tierXmlByTier.set(tier, input.shadowXml);
      continue;
    }

    const selection = selectTierStackingCandidates({
      tier,
      candidates: input.candidates,
      baseContext: input.baseContext,
      seenLedgerKey,
    });
    vetoLedger.push(...selection.vetoLedgerEntries);

    const needsFullBuildCow =
      selection.selected.some((s) => s.raw.mutation?.kind === "support_add") ||
      !input.p1.baseline.hardFloorsMet ||
      selection.selected.length > 0;

    const prevLastGoodCode = input.worker.lastGoodCode;
    input.worker.lastGoodCode = xmlToShareCode(input.shadowXml);
    let cowRun: Awaited<ReturnType<typeof withCowSnapshot<SingleTierCowExecutionResult>>>;
    try {
      cowRun = await withCowSnapshot(
        input.worker,
        (w) => executeSingleTierInCow(w, tier, selection, seenLedgerKey, input),
        {
          apply: false,
          scope: needsFullBuildCow ? "REPLACES_BUILD" : "ACTIVE_SETS",
          verifyRestore: true,
          isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
        },
      );
    } finally {
      input.worker.lastGoodCode = prevLastGoodCode;
    }

    if (!cowRun.verified) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `CoW restore verification failed after P5 stacking for tier '${tier}' (${cowRun.restoreFallback ?? "drift detected"}).`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }

    vetoLedger.push(...cowRun.detail.tierVetoEntries);
    maxRoundsExecuted = Math.max(maxRoundsExecuted, cowRun.detail.rounds);
    finalMarginalGainPct = cowRun.detail.marginal;
    const tierTimedOut = cowRun.detail.timedOut || input.elapsedSecondsFn() >= input.maxSeconds;
    const finalTierResult: ExtremeTierResult =
      tierTimedOut && cowRun.detail.tierResult.converged
        ? { ...cowRun.detail.tierResult, converged: false }
        : cowRun.detail.tierResult;
    if (tierTimedOut) {
      stoppedReason = "max_seconds";
    } else if (cowRun.detail.rounds >= input.maxRounds && !finalTierResult.converged) {
      stoppedReason = "max_rounds";
    } else if (stoppedReason === "no_candidates" && finalTierResult.selectedCandidates.length > 0) {
      stoppedReason = "converged";
    }
    tierResults.push(finalTierResult);
    tierXmlByTier.set(tier, cowRun.detail.tierXml);
  }

  return {
    tiers: tierResults,
    tierXmlByTier,
    vetoLedger,
    convergence: {
      roundsExecuted: maxRoundsExecuted,
      maxRounds: input.maxRounds,
      elapsedSeconds: roundTo(Math.max(0, input.elapsedSecondsFn()), 2),
      maxSeconds: input.maxSeconds,
      stoppedReason,
      finalMarginalGainPct,
    },
  };
}
