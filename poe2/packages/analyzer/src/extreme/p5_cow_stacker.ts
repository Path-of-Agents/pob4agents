// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readStringOr, xmlToShareCode } from "@pob4agents/core";
import { DERIVED_CACHE_STAT_KEYS, locatePoe2Assets, withCowSnapshot } from "@pob4agents/lua-bridge";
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
  applyRunesToItemRaw,
  auditResistances,
  type ExtremeCandidateInput,
  type ExtremeCandidateMutation,
  type ExtremeVetoContext,
  insertSupportGemIntoSkillGroupXml,
  resolveItemAugmentTypes,
  resolveTargetTiers,
  type StatSnapshot,
  selectTierStackingCandidates,
  statSnapshotFromPobStats,
  type TierSelectionResult,
} from "@pob4agents/solvers";
import { exportBuildFromWorker } from "../bridge_adapter.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readRecord,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";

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

async function readCurrentStatsAndSnap(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
): Promise<{
  readonly dps: number;
  readonly ehp: number;
  readonly snap: StatSnapshot;
}> {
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

function buildDefensiveRemediationCandidate(
  p1: ExtremeP1Result,
  snap: StatSnapshot,
  overcap: number,
  chaosFloor: number,
  assetsDir?: string,
): ExtremeCandidateInput | null {
  const resAudit = auditResistances(snap, overcap, chaosFloor);
  const deficits = resAudit.elements.filter((e) => e.hardDeficit > 0 || e.overcapGap > 0);
  if (deficits.length === 0) {
    return null;
  }
  const worst = [...deficits].sort(
    (a, b) => b.hardDeficit - a.hardDeficit || b.overcapGap - a.overcapGap,
  )[0];
  if (worst === undefined) {
    return null;
  }
  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    return null;
  }
  const runeKeyword =
    worst.element === "chaos"
      ? "chaos resistance"
      : worst.element === "fire"
        ? "fire resistance"
        : worst.element === "cold"
          ? "cold resistance"
          : "lightning resistance";
  const matchingRune = catalog.runes.find(
    (r) =>
      !r.isSocketBound &&
      Object.values(r.slots).some((s) =>
        s.stats.some((st) => st.toLowerCase().includes(runeKeyword)),
      ),
  );
  if (matchingRune === undefined) {
    return null;
  }
  for (const item of p1.items.items) {
    const slot = readStringOr(item, "slot").trim();
    const rawText = readStringOr(item, "raw");
    const baseName = readStringOr(item, "baseName").trim();
    if (slot.length === 0 || rawText.length === 0) continue;
    const parity = resolveItemAugmentTypes({
      itemType: "",
      rawText,
      baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    const openCount = Math.max(0, parity.runeSocketCount - parity.lockedSocketIndices.length);
    if (parity.isMirrored || openCount <= 0) continue;
    const locked = parity.lockedSocketIndices
      .map((i) => parity.existingRunes[i])
      .filter((rn): rn is string => rn !== undefined);
    const applied = applyRunesToItemRaw(
      rawText,
      [...locked, ...Array.from({ length: openCount }, () => matchingRune.name)],
      catalog,
      { baseName, charLevel: p1.baseline.level || 90 },
    );
    if (applied.ok) {
      return {
        id: `remediate:rune:${slot.toLowerCase().replace(/[^a-z0-9]+/g, "_")}:${worst.element}`,
        label: `Remediation Rune on ${slot}: ${matchingRune.name} (fix ${worst.element} deficit)`,
        kind: "rune",
        tierHint: "budget",
        slot,
        baseName,
        deltaDpsPct: 0,
        deltaEhpPct: 5,
        mutation: { kind: "equip_item", slot, rawItemText: applied.value },
      };
    }
  }
  return null;
}

async function executeSingleTierInCow(
  w: AnalyzerWorker,
  tier: ExtremeTierName,
  selection: TierSelectionResult,
  input: CowStackingInput,
): Promise<{
  readonly tierResult: ExtremeTierResult;
  readonly tierXml: string;
  readonly marginal: number;
  readonly rounds: number;
}> {
  const baseDps = input.p1.baseline.dps;
  const baseEhp = input.p1.baseline.ehp;
  const appliedCandidates: ExtremeCandidateResult[] = [];
  const notes = [...selection.remediationNotes];
  let lastStats = await readCurrentStatsAndSnap(w, input.p1);
  let rounds = 1;

  for (const item of selection.selected) {
    if (input.elapsedSecondsFn() >= input.maxSeconds) {
      break;
    }
    const mut = item.raw.mutation;
    if (mut === undefined) {
      appliedCandidates.push(item.result);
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
    const nextEhpPct = baseEhp > 0 ? roundTo(((nextStats.ehp - baseEhp) / baseEhp) * 100, 2) : 0;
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
    lastStats = nextStats;
    appliedCandidates.push(item.result);
  }

  let currentHardMet = allHardFloorsMet(
    lastStats.snap,
    input.baseContext.chaosFloor,
    input.baseContext.overcapTarget,
  );

  while (
    !currentHardMet &&
    rounds < input.maxRounds &&
    input.elapsedSecondsFn() < input.maxSeconds
  ) {
    rounds += 1;
    const remediation = buildDefensiveRemediationCandidate(
      input.p1,
      lastStats.snap,
      input.baseContext.overcapTarget,
      input.baseContext.chaosFloor,
      input.assetsDir,
    );
    if (remediation === null || remediation.mutation === undefined) {
      notes.push(
        `Round ${rounds}: hard floors remain unmet (resist/attr/spirit deficit) with no available socket remediation.`,
      );
      break;
    }
    const okApply = await applyMutationToWorker(w, remediation.mutation).catch(() => false);
    if (!okApply) {
      break;
    }
    lastStats = await readCurrentStatsAndSnap(w, input.p1);
    currentHardMet = allHardFloorsMet(
      lastStats.snap,
      input.baseContext.chaosFloor,
      input.baseContext.overcapTarget,
    );
    appliedCandidates.push({
      id: remediation.id,
      label: remediation.label,
      kind: remediation.kind,
      tierHint: remediation.tierHint,
      ...(remediation.slot !== undefined ? { slot: remediation.slot } : {}),
      deltaDpsPct: 0,
      deltaEhpPct: baseEhp > 0 ? roundTo(((lastStats.ehp - baseEhp) / baseEhp) * 100, 2) : 0,
      verdict: "SURVIVED",
    });
    notes.push(
      `Round ${rounds}: applied '${remediation.label}' (hardFloorsMet=${String(currentHardMet)}).`,
    );
  }

  const finalExport = await exportBuildFromWorker(w, {
    includeXml: true,
    requireWorkerExport: true,
    sourceHint: "extreme_p5_tier_export",
  });

  const hasLiveMutations = selection.selected.some((s) => s.raw.mutation !== undefined);
  const stackedDpsPct = hasLiveMutations
    ? baseDps > 0
      ? roundTo(((lastStats.dps - baseDps) / baseDps) * 100, 2)
      : 0
    : roundTo(
        appliedCandidates.reduce((acc, c) => acc + (c.trueDpsDeltaPct ?? c.deltaDpsPct), 0),
        2,
      );
  const stackedEhpPct = hasLiveMutations
    ? baseEhp > 0
      ? roundTo(((lastStats.ehp - baseEhp) / baseEhp) * 100, 2)
      : 0
    : roundTo(
        appliedCandidates.reduce((acc, c) => acc + c.deltaEhpPct, 0),
        2,
      );
  const converged = Math.abs(stackedDpsPct) < CONVERGENCE_MARGINAL_PCT || rounds < input.maxRounds;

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
    marginal: stackedDpsPct,
    rounds,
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

    const hasSupportMutation = selection.selected.some(
      (s) => s.raw.mutation?.kind === "support_add",
    );

    const prevLastGoodCode = input.worker.lastGoodCode;
    input.worker.lastGoodCode = xmlToShareCode(input.shadowXml);
    let cowRun: Awaited<
      ReturnType<typeof withCowSnapshot<Awaited<ReturnType<typeof executeSingleTierInCow>>>>
    >;
    try {
      cowRun = await withCowSnapshot(
        input.worker,
        (w) => executeSingleTierInCow(w, tier, selection, input),
        {
          apply: false,
          scope: hasSupportMutation ? "REPLACES_BUILD" : "ACTIVE_SETS",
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

    maxRoundsExecuted = Math.max(maxRoundsExecuted, cowRun.detail.rounds);
    finalMarginalGainPct = cowRun.detail.marginal;
    if (cowRun.detail.rounds >= input.maxRounds && !cowRun.detail.tierResult.converged) {
      stoppedReason = "max_rounds";
    }
    tierResults.push(cowRun.detail.tierResult);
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
