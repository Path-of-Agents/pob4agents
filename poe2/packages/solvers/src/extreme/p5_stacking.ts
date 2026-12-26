// SPDX-License-Identifier: GPL-3.0-only
import type {
  ExtremeCandidateResult,
  ExtremeConvergence,
  ExtremeProfile,
  ExtremeTierName,
  ExtremeTierResult,
  ExtremeVetoEntry,
} from "@pob4agents/schema";
import { allHardFloorsMet } from "../rebalance/types.js";
import { roundDecimals } from "../shared/guards.js";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "./p4_veto.js";
import { detectSupportFeelTradeoffAdvisory, resolveCandidateMomDeltas } from "./veto_checks.js";

export interface StackingInput {
  readonly profile: ExtremeProfile;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly baseContext: Omit<ExtremeVetoContext, "targetTier">;
  readonly baselineHardFloorsMet?: boolean | undefined;
  readonly maxRounds: number;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn?: (() => number) | undefined;
}

export interface StackingOutput {
  readonly tiers: readonly ExtremeTierResult[];
  readonly vetoLedger: readonly ExtremeVetoEntry[];
  readonly convergence: ExtremeConvergence;
}

export interface SelectedTierCandidate {
  readonly raw: ExtremeCandidateInput;
  readonly result: ExtremeCandidateResult;
  readonly score: number;
}

export interface TierSelectionResult {
  readonly tier: ExtremeTierName;
  readonly selected: readonly SelectedTierCandidate[];
  readonly vetoLedgerEntries: readonly ExtremeVetoEntry[];
  readonly remediationNotes: readonly string[];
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

function toCandidateResult(
  cand: ExtremeCandidateInput,
  ev: ReturnType<typeof evaluateCandidateSevenGates>,
  tier: ExtremeTierName,
): ExtremeCandidateResult {
  const feelTradeoff = detectSupportFeelTradeoffAdvisory(cand, tier);
  const notes =
    feelTradeoff !== null ? [...ev.notes, `[feel-tradeoff] ${feelTradeoff.summary}`] : ev.notes;
  return {
    id: cand.id,
    label: cand.label,
    kind: cand.kind,
    tierHint: cand.tierHint,
    ...(cand.slot !== undefined ? { slot: cand.slot } : {}),
    ...(cand.replaceSupportName !== undefined
      ? { replaceSupportName: cand.replaceSupportName }
      : {}),
    ...(cand.targetSupportIndex !== undefined
      ? { targetSupportIndex: cand.targetSupportIndex }
      : {}),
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
    ...(feelTradeoff !== null ? { feelTradeoff } : {}),
    ...(cand.tradeLink !== undefined ? { tradeLink: cand.tradeLink } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/**
 * Pure deterministic 7-Gate candidate selection for a single tier, enforcing slot exclusivity,
 * Lineage limit=1 uniqueness, true cumulative prefix budgets, and cumulative EHP cliff guards.
 */
function extractJewelSocketIdFromSlot(slot: string | undefined): number | null {
  if (slot === undefined) {
    return null;
  }
  const m = /^jewel\s+(\d+)$/i.exec(slot.trim());
  return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : null;
}

function extractRemovedNodeIds(cand: ExtremeCandidateInput): readonly number[] {
  const fromMutation =
    cand.mutation?.kind === "tree_remove"
      ? cand.mutation.nodeIds
      : cand.mutation?.kind === "tree_swap"
        ? cand.mutation.removeNodeIds
        : [];
  const fromField = cand.removesTreeNodeIds ?? [];
  if (fromMutation.length === 0) {
    return fromField;
  }
  if (fromField.length === 0) {
    return fromMutation;
  }
  return [...fromMutation, ...fromField];
}

function normalizeSupportNameKey(raw: string | undefined): string {
  const low = (raw ?? "").trim().toLowerCase();
  if (low.endsWith(" support")) {
    return low.slice(0, -" support".length).trim();
  }
  return low;
}

function buildEvaluatedTierPool(params: {
  readonly tier: ExtremeTierName;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly tierCtx: ExtremeVetoContext;
  readonly seenLedgerKey: Set<string>;
  readonly vetoLedgerEntries: ExtremeVetoEntry[];
  readonly remediationNotes: string[];
}): SelectedTierCandidate[] {
  const evaluatedPool: SelectedTierCandidate[] = [];
  for (const cand of params.candidates) {
    if (!tierAllowsCandidate(params.tier, cand)) {
      continue;
    }
    const ev = evaluateCandidateSevenGates(cand, params.tierCtx);
    for (const entry of ev.ledgerEntries) {
      const key = `${entry.candidateId}:${entry.gateId}:${entry.verdict}`;
      if (!params.seenLedgerKey.has(key)) {
        params.seenLedgerKey.add(key);
        params.vetoLedgerEntries.push(entry);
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
    const bossDps =
      params.tier === "boss" && cand.shadowBossDpsPct !== undefined
        ? Math.min(ev.trueDpsDeltaPct, cand.shadowBossDpsPct)
        : ev.trueDpsDeltaPct;
    const isMom =
      params.tierCtx.isMomBuild === true || (params.tierCtx.baselineMindOverMatterPct ?? 0) > 0;
    const momDeltas = isMom ? resolveCandidateMomDeltas(cand, params.tierCtx) : null;
    const momBonus =
      momDeltas !== null
        ? (momDeltas.deltaManaUnreservedPct ?? 0) * (params.tier === "boss" ? 0.35 : 0.2) +
          (momDeltas.deltaManaRegenPct ?? 0) * (params.tier === "boss" ? 0.25 : 0.15)
        : 0;
    const score =
      (params.tier === "boss"
        ? bossDps + cand.deltaEhpPct * 0.6
        : params.tier === "endgame"
          ? ev.trueDpsDeltaPct + cand.deltaEhpPct * 0.25
          : ev.trueDpsDeltaPct + cand.deltaEhpPct * 0.35) + momBonus;
    evaluatedPool.push({ raw: cand, result: toCandidateResult(cand, ev, params.tier), score });
  }
  evaluatedPool.sort((a, b) => b.score - a.score || a.raw.id.localeCompare(b.raw.id));
  return evaluatedPool;
}

const RING_SLOTS_LOWER: ReadonlySet<string> = new Set(["ring 1", "ring 2", "ring 3"]);

function normalizeUniqueNameKey(cand: ExtremeCandidateInput): string {
  if (cand.uniqueName !== undefined && cand.uniqueName.trim().length > 0) {
    return cand.uniqueName.trim().toLowerCase();
  }
  if (cand.kind !== "item" || (cand.rarity ?? "").trim().toUpperCase() !== "UNIQUE") {
    return "";
  }
  const colonIdx = cand.label.indexOf(":");
  const extracted = colonIdx >= 0 ? cand.label.slice(colonIdx + 1).trim() : cand.label.trim();
  return extracted.toLowerCase();
}

function isThiefsTormentName(nameKey: string): boolean {
  return nameKey.includes("thief's torment") || nameKey.includes("thiefs torment");
}

interface StackingMutualExclusionState {
  readonly selectedSlots: Set<string>;
  readonly selectedItemReplacedSlots: Set<string>;
  readonly selectedItemEditedSlots: Set<string>;
  readonly selectedUniqueNames: Set<string>;
  readonly selectedRingSlots: Set<string>;
  readonly selectedLimitOneSocketables: Set<string>;
  readonly selectedLineageNames: Set<string>;
  readonly selectedSupportNames: Set<string>;
  readonly filledJewelSocketIds: Set<number>;
  readonly removedTreeNodeIds: Set<number>;
  readonly addedTreeNodeIds: Set<number>;
  hasThiefsTorment: boolean;
  has2hWeapon1Swap: boolean;
  selectedWeapon2Edit: boolean;
}

function isBlockedByMutualExclusion(
  cand: ExtremeCandidateInput,
  state: StackingMutualExclusionState,
): boolean {
  const removedNodes = cand.kind === "tree" ? extractRemovedNodeIds(cand) : [];
  const addedNodes =
    cand.kind === "tree" && cand.mutation?.kind === "tree_swap" ? cand.mutation.addNodeIds : [];
  if (
    removedNodes.some(
      (nid) =>
        state.filledJewelSocketIds.has(nid) ||
        state.removedTreeNodeIds.has(nid) ||
        state.addedTreeNodeIds.has(nid),
    )
  ) {
    return true;
  }
  if (
    addedNodes.some((nid) => state.addedTreeNodeIds.has(nid) || state.removedTreeNodeIds.has(nid))
  ) {
    return true;
  }
  const jewelSockId = cand.kind === "jewel" ? extractJewelSocketIdFromSlot(cand.slot) : null;
  if (jewelSockId !== null && state.removedTreeNodeIds.has(jewelSockId)) {
    return true;
  }
  const rawSlotLow = cand.slot?.trim().toLowerCase() ?? "";
  if (
    rawSlotLow.length > 0 &&
    ((cand.kind === "item" && state.selectedItemEditedSlots.has(rawSlotLow)) ||
      ((cand.kind === "rune" || cand.kind === "instill") &&
        state.selectedItemReplacedSlots.has(rawSlotLow)))
  ) {
    return true;
  }
  const slotKey = cand.slot !== undefined ? `${cand.kind}:${rawSlotLow}` : null;
  if (slotKey !== null && cand.kind !== "tree" && state.selectedSlots.has(slotKey)) {
    return true;
  }
  // 1) Disallow duplicate unique items across multiple slots (e.g. Ring 1 + Ring 2)
  const uniqueKey = normalizeUniqueNameKey(cand);
  if (uniqueKey.length > 0 && state.selectedUniqueNames.has(uniqueKey)) {
    return true;
  }
  // 2) Thief's Torment disables the other ring slot
  const isRingSlot = RING_SLOTS_LOWER.has(rawSlotLow);
  if (isThiefsTormentName(uniqueKey) && state.selectedRingSlots.size > 0) {
    return true;
  }
  if (state.hasThiefsTorment && isRingSlot) {
    return true;
  }
  // 3) Disallow stacking duplicate limit=1 socketables across rune slots
  const limitKey = cand.kind === "rune" ? (cand.socketableLimitKey ?? "").trim().toLowerCase() : "";
  if (limitKey.length > 0 && state.selectedLimitOneSocketables.has(limitKey)) {
    return true;
  }
  // 4) 2H Weapon 1 item swap mutually excludes any Weapon 2 item or rune edit
  const is2hWep1 =
    cand.kind === "item" && rawSlotLow === "weapon 1" && cand.weaponHandedness === "2h";
  const isWep2Edit = rawSlotLow === "weapon 2" && (cand.kind === "item" || cand.kind === "rune");
  if ((is2hWep1 && state.selectedWeapon2Edit) || (isWep2Edit && state.has2hWeapon1Swap)) {
    return true;
  }
  if (cand.isLineage === true) {
    const linKey = normalizeSupportNameKey(cand.gemName ?? cand.label);
    if (state.selectedLineageNames.has(linKey)) {
      return true;
    }
  }
  const supportNameKey = cand.kind === "support" ? normalizeSupportNameKey(cand.gemName) : "";
  if (supportNameKey.length > 0 && state.selectedSupportNames.has(supportNameKey)) {
    return true;
  }
  return false;
}

function recordMutualExclusionSelection(
  cand: ExtremeCandidateInput,
  state: StackingMutualExclusionState,
): void {
  const removedNodes = cand.kind === "tree" ? extractRemovedNodeIds(cand) : [];
  const addedNodes =
    cand.kind === "tree" && cand.mutation?.kind === "tree_swap" ? cand.mutation.addNodeIds : [];
  const jewelSockId = cand.kind === "jewel" ? extractJewelSocketIdFromSlot(cand.slot) : null;
  if (jewelSockId !== null) {
    state.filledJewelSocketIds.add(jewelSockId);
  }
  for (const nid of removedNodes) state.removedTreeNodeIds.add(nid);
  for (const nid of addedNodes) state.addedTreeNodeIds.add(nid);
  const rawSlotLow = cand.slot?.trim().toLowerCase() ?? "";
  if (rawSlotLow.length > 0) {
    if (cand.kind === "item") {
      state.selectedItemReplacedSlots.add(rawSlotLow);
    } else if (cand.kind === "rune" || cand.kind === "instill") {
      state.selectedItemEditedSlots.add(rawSlotLow);
    }
    if (RING_SLOTS_LOWER.has(rawSlotLow)) {
      state.selectedRingSlots.add(rawSlotLow);
    }
    if (cand.kind !== "tree") {
      state.selectedSlots.add(`${cand.kind}:${rawSlotLow}`);
    }
    if (cand.kind === "item" && rawSlotLow === "weapon 1" && cand.weaponHandedness === "2h") {
      state.has2hWeapon1Swap = true;
    }
    if (rawSlotLow === "weapon 2" && (cand.kind === "item" || cand.kind === "rune")) {
      state.selectedWeapon2Edit = true;
    }
  }
  const uniqueKey = normalizeUniqueNameKey(cand);
  if (uniqueKey.length > 0) {
    state.selectedUniqueNames.add(uniqueKey);
    if (isThiefsTormentName(uniqueKey)) {
      state.hasThiefsTorment = true;
    }
  }
  const limitKey = cand.kind === "rune" ? (cand.socketableLimitKey ?? "").trim().toLowerCase() : "";
  if (limitKey.length > 0) {
    state.selectedLimitOneSocketables.add(limitKey);
  }
  if (cand.isLineage === true) {
    state.selectedLineageNames.add(normalizeSupportNameKey(cand.gemName ?? cand.label));
  }
  const supportNameKey = cand.kind === "support" ? normalizeSupportNameKey(cand.gemName) : "";
  if (supportNameKey.length > 0) {
    state.selectedSupportNames.add(supportNameKey);
  }
}

export function selectTierStackingCandidates(params: {
  readonly tier: ExtremeTierName;
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly baseContext: Omit<ExtremeVetoContext, "targetTier">;
  readonly seenLedgerKey?: Set<string> | undefined;
}): TierSelectionResult {
  const seenLedgerKey = params.seenLedgerKey ?? new Set<string>();
  const vetoLedgerEntries: ExtremeVetoEntry[] = [];
  const remediationNotes: string[] = [];
  const tierCtx: ExtremeVetoContext = {
    ...params.baseContext,
    targetTier: params.tier,
  };

  const evaluatedPool = buildEvaluatedTierPool({
    tier: params.tier,
    candidates: params.candidates,
    tierCtx,
    seenLedgerKey,
    vetoLedgerEntries,
    remediationNotes,
  });

  const selected: SelectedTierCandidate[] = [];
  const exclState: StackingMutualExclusionState = {
    selectedSlots: new Set<string>(),
    selectedItemReplacedSlots: new Set<string>(),
    selectedItemEditedSlots: new Set<string>(),
    selectedUniqueNames: new Set<string>(),
    selectedRingSlots: new Set<string>(),
    selectedLimitOneSocketables: new Set<string>(),
    selectedLineageNames: new Set<string>(),
    selectedSupportNames: new Set<string>(),
    filledJewelSocketIds: new Set<number>(),
    removedTreeNodeIds: new Set<number>(),
    addedTreeNodeIds: new Set<number>(),
    hasThiefsTorment: false,
    has2hWeapon1Swap: false,
    selectedWeapon2Edit: false,
  };
  const slotPrefixCounts = new Map<string, number>();
  let totalSpentDiv = 0;
  let cumulativeEhpPct = 0;
  let cumulativeManaUnresPct = 0;
  let cumulativeManaRegenPct = 0;
  let cumulativeManaRecoupPts = 0;
  const isMomStack = tierCtx.isMomBuild === true || (tierCtx.baselineMindOverMatterPct ?? 0) > 0;

  for (const item of evaluatedPool) {
    if (item.result.verdict !== "SURVIVED" && params.baseContext.allowInGameUnverified !== true) {
      continue;
    }
    if (isBlockedByMutualExclusion(item.raw, exclState)) {
      continue;
    }
    if (item.raw.slot !== undefined) {
      const slotLow = item.raw.slot.toLowerCase();
      const existingPrefixes = slotPrefixCounts.get(slotLow) ?? 0;
      const nextPrefixes =
        item.raw.addedPrefixCount !== undefined
          ? existingPrefixes + item.raw.addedPrefixCount
          : item.raw.prefixCount !== undefined
            ? existingPrefixes + item.raw.prefixCount
            : existingPrefixes;
      if (nextPrefixes > MAX_RARE_PREFIXES) {
        remediationNotes.push(
          `Skipped '${item.raw.label}' in stacking: cumulative prefixes (${nextPrefixes}) exceed 3-prefix rare affix slot budget on ${item.raw.slot}.`,
        );
        continue;
      }
      if (nextPrefixes !== existingPrefixes) {
        slotPrefixCounts.set(slotLow, nextPrefixes);
      }
    }
    const itemCost = item.raw.estimatedCostDiv ?? 0;
    if (
      params.baseContext.budgetDivCap !== undefined &&
      totalSpentDiv + itemCost > params.baseContext.budgetDivCap
    ) {
      continue;
    }
    if (cumulativeEhpPct + item.raw.deltaEhpPct <= -15) {
      remediationNotes.push(
        `Backtracked '${item.raw.label}': cumulative EHP (${roundDecimals(cumulativeEhpPct + item.raw.deltaEhpPct, 1)}%) would cross -15% cliff.`,
      );
      continue;
    }
    const itemMom = isMomStack ? resolveCandidateMomDeltas(item.raw, tierCtx) : null;
    const nextCumManaUnres = cumulativeManaUnresPct + (itemMom?.deltaManaUnreservedPct ?? 0);
    const nextCumManaRegen = cumulativeManaRegenPct + (itemMom?.deltaManaRegenPct ?? 0);
    const nextCumManaRecoup = cumulativeManaRecoupPts + (itemMom?.deltaManaRecoup ?? 0);
    if (isMomStack && nextCumManaUnres <= -10) {
      remediationNotes.push(
        `Backtracked '${item.raw.label}': cumulative MoM ManaUnreserved (${roundDecimals(nextCumManaUnres, 1)}%) would cross -10% cliff.`,
      );
      continue;
    }
    if (isMomStack && nextCumManaRegen <= -12) {
      remediationNotes.push(
        `Backtracked '${item.raw.label}': cumulative MoM ManaRegen (${roundDecimals(nextCumManaRegen, 1)}%) would cross -12% cliff.`,
      );
      continue;
    }
    if (isMomStack && (tierCtx.baselineManaRecoup ?? 0) >= 8 && nextCumManaRecoup <= -8) {
      remediationNotes.push(
        `Backtracked '${item.raw.label}': cumulative MoM ManaRecoup (${roundDecimals(nextCumManaRecoup, 1)}%) would cross -8% cliff.`,
      );
      continue;
    }

    selected.push(item);
    recordMutualExclusionSelection(item.raw, exclState);
    totalSpentDiv += itemCost;
    cumulativeEhpPct = roundDecimals(cumulativeEhpPct + item.raw.deltaEhpPct, 2);
    if (isMomStack) {
      cumulativeManaUnresPct = roundDecimals(nextCumManaUnres, 2);
      cumulativeManaRegenPct = roundDecimals(nextCumManaRegen, 2);
      cumulativeManaRecoupPts = roundDecimals(nextCumManaRecoup, 2);
    }
  }

  return {
    tier: params.tier,
    selected,
    vetoLedgerEntries,
    remediationNotes: [...new Set(remediationNotes)],
  };
}

/**
 * Pure offline joint stacking loop (used when no live CoW engine callback is supplied).
 * Never hardcodes `hardFloorsMet: true` and never clamps negative DPS to zero.
 */
export function runJointStackingLoop(input: StackingInput): StackingOutput {
  const targetTiers = resolveTargetTiers(input.profile);
  const getElapsed = input.elapsedSecondsFn ?? (() => 0);
  const vetoLedger: ExtremeVetoEntry[] = [];
  const tierResults: ExtremeTierResult[] = [];
  const seenLedgerKey = new Set<string>();
  const baselineHardFloorsMet = input.baselineHardFloorsMet ?? true;

  let maxRoundsExecuted = 0;
  let finalMarginalGainPct = 0;
  let stoppedReason: ExtremeConvergence["stoppedReason"] =
    input.candidates.length === 0 ? "no_candidates" : "converged";

  for (const tier of targetTiers) {
    if (getElapsed() >= input.maxSeconds) {
      stoppedReason = "max_seconds";
      tierResults.push({
        tier,
        ...(input.baseContext.budgetDivCap !== undefined
          ? { budgetDivCap: input.baseContext.budgetDivCap }
          : {}),
        selectedCandidates: [],
        stackedDeltaDpsPct: 0,
        stackedDeltaEhpPct: 0,
        hardFloorsMet: baselineHardFloorsMet,
        cliffRemediationNotes: [],
        roundCount: 0,
        converged: false,
      });
      continue;
    }

    const selection = selectTierStackingCandidates({
      tier,
      candidates: input.candidates,
      baseContext: input.baseContext,
      seenLedgerKey,
    });
    vetoLedger.push(...selection.vetoLedgerEntries);

    let stackedDpsPct = 0;
    let stackedEhpPct = 0;
    let hardFloorsMet = baselineHardFloorsMet;
    for (const item of selection.selected) {
      const trueDelta = item.result.trueDpsDeltaPct ?? item.result.deltaDpsPct;
      stackedDpsPct = roundDecimals(stackedDpsPct + trueDelta, 2);
      stackedEhpPct = roundDecimals(stackedEhpPct + item.raw.deltaEhpPct, 2);
      if (item.raw.afterStatSnapshot !== undefined) {
        hardFloorsMet = allHardFloorsMet(
          item.raw.afterStatSnapshot,
          input.baseContext.chaosFloor,
          input.baseContext.overcapTarget,
        );
      }
    }

    const rounds = 1;
    maxRoundsExecuted = Math.max(maxRoundsExecuted, rounds);
    finalMarginalGainPct = stackedDpsPct;
    const converged =
      Math.abs(stackedDpsPct) < CONVERGENCE_MARGINAL_PCT || rounds < input.maxRounds;

    tierResults.push({
      tier,
      ...(input.baseContext.budgetDivCap !== undefined
        ? { budgetDivCap: input.baseContext.budgetDivCap }
        : {}),
      selectedCandidates: selection.selected.map((s) => s.result),
      stackedDeltaDpsPct: stackedDpsPct,
      stackedDeltaEhpPct: stackedEhpPct,
      hardFloorsMet,
      cliffRemediationNotes: selection.remediationNotes,
      roundCount: rounds,
      converged,
    });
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
