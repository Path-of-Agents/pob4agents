// SPDX-License-Identifier: GPL-3.0-only
import { detectUniqueOnlyVerisiumBase, getPatch10RemovedGemNote } from "@pob4agents/game-data";
import type {
  AffinityAuditResult,
  ExtremeCandidateKind,
  ExtremeTierName,
  ExtremeTradeLink,
  ExtremeTriggerModel,
  ExtremeUserOverrides,
  ExtremeVetoEntry,
  ExtremeVetoGateId,
} from "@pob4agents/schema";
import {
  allHardFloorsMet,
  auditResistances,
  effectiveAttrDeficits,
  type StatSnapshot,
  spiritDeficit,
} from "../rebalance/types.js";
import { roundDecimals } from "../shared/guards.js";
import { resolveEffectiveWeaponSetCount } from "../tree/weapon_set.js";
import {
  checkAscendancyLockViolation,
  checkPoolExclusionViolation,
  extractBlueflameConversionPctLinear,
} from "./rules.js";
import { evaluateCandidateTrueDps } from "./trigger_model.js";
import {
  checkMomSurvivalCliff,
  detectAttackOnlyRiderOnSpell,
  detectNegativeResistAntiSynergyMod,
  type NegativeEnemyEleResists,
} from "./veto_checks.js";

export type { NegativeEnemyEleResists };

export type ExtremeCandidateMutation =
  | {
      readonly kind: "support_add";
      readonly groupIndex: number;
      readonly gemName: string;
      readonly gemId?: string | undefined;
      readonly skillId?: string | undefined;
      readonly level?: number | undefined;
      readonly quality?: number | undefined;
    }
  | {
      readonly kind: "support_replace";
      readonly groupIndex: number;
      readonly replaceGemIndex: number;
      readonly replaceSupportName: string;
      readonly gemName: string;
      readonly gemId?: string | undefined;
      readonly skillId?: string | undefined;
      readonly level?: number | undefined;
      readonly quality?: number | undefined;
    }
  | {
      readonly kind: "equip_item";
      readonly slot: string;
      readonly rawItemText: string;
    }
  | {
      readonly kind: "tree_remove";
      readonly nodeIds: readonly number[];
    }
  | {
      readonly kind: "tree_swap";
      readonly removeNodeIds: readonly number[];
      readonly addNodeIds: readonly number[];
    }
  | {
      readonly kind: "tree_attribute";
      readonly nodeId: number;
      readonly attribute: 1 | 2 | 3;
    }
  | {
      readonly kind: "skill_gem_toggle";
      readonly groupIndex: number;
      readonly gemIndex: number;
      readonly enabled: boolean;
    };

export interface ExtremeCandidateInput {
  readonly id: string;
  readonly label: string;
  readonly kind: ExtremeCandidateKind;
  readonly tierHint: ExtremeTierName;
  readonly slot?: string | undefined;
  readonly replaceSupportName?: string | undefined;
  readonly targetSupportIndex?: number | undefined;
  readonly baseName?: string | undefined;
  readonly rarity?: string | undefined;
  readonly deltaDpsPct: number;
  readonly deltaEhpPct: number;
  readonly deltaManaUnreservedPct?: number | undefined;
  readonly deltaManaRegenPct?: number | undefined;
  readonly deltaManaRecoup?: number | undefined;
  readonly shadowSubzeroDpsPct?: number | undefined;
  readonly shadowBossDpsPct?: number | undefined;
  readonly shadowUnavailable?: boolean | undefined;
  readonly estimatedCostDiv?: number | undefined;
  readonly isMirrorOrHighBrickRisk?: boolean | undefined;
  readonly modLines?: readonly string[] | undefined;
  readonly gemName?: string | undefined;
  readonly isLineage?: boolean | undefined;
  readonly uniqueName?: string | undefined;
  readonly socketableLimitKey?: string | undefined;
  readonly disablesCrit?: boolean | undefined;
  readonly alreadyEquippedUnique?: boolean | undefined;
  readonly targetSocketOccupiedByUnique?: string | undefined;
  readonly targetItemImmutableFlag?: string | undefined;
  readonly overwritesSocketBound?: boolean | undefined;
  readonly removesProtectedEnchant?: boolean | undefined;
  readonly removesDesecratedSlot?: boolean | undefined;
  readonly removesCoreTriggerEnabler?: boolean | undefined;
  readonly removesRunicWard?: boolean | undefined;
  readonly removesTreeNodeIds?: readonly number[] | undefined;
  readonly weaponHandedness?: "1h" | "2h" | undefined;
  readonly requestedWeaponSet?: 1 | 2 | 3 | undefined;
  readonly prefixCount?: number | undefined;
  readonly addedPrefixCount?: number | undefined;
  readonly conversionPct?: number | undefined;
  readonly grantsLuckyOverlap?: boolean | undefined;
  readonly drivenByCloneGroup?: boolean | undefined;
  readonly reducesEnemyResistUnderInversion?: boolean | undefined;
  readonly dropsAffinityName?: string | undefined;
  readonly equipsUhtredsChalice?: boolean | undefined;
  readonly swapsKalandrasTouchPartner?: boolean | undefined;
  readonly spiritUnreservedAfter?: number | undefined;
  readonly afterStatSnapshot?: StatSnapshot | undefined;
  readonly lessDurationPct?: number | undefined;
  readonly addedAttackSpeedPct?: number | undefined;
  readonly addedSkillLevels?: number | undefined;
  readonly unverifiedZeroDps?: boolean | undefined;
  readonly tradeLink?: ExtremeTradeLink | undefined;
  readonly mutation?: ExtremeCandidateMutation | undefined;
}

export interface ExtremeVetoContext {
  readonly ascendancyName: string;
  readonly allocatedNodeIds?: ReadonlySet<number> | undefined;
  readonly lockedBridgeNodeIds?: ReadonlySet<number> | undefined;
  readonly triggerModel: ExtremeTriggerModel;
  readonly overcapTarget: number;
  readonly chaosFloor: number;
  readonly budgetDivCap?: number | undefined;
  readonly targetTier?: ExtremeTierName | undefined;
  readonly hasRakiataInversion: boolean;
  readonly hasNegativeEnemyResist?: boolean | undefined;
  readonly negativeEnemyEleResists?: NegativeEnemyEleResists | undefined;
  readonly hasLuckyAlready: boolean;
  readonly hasRunicWard: boolean;
  readonly hasUhtredsChalice?: boolean | undefined;
  readonly hasKalandrasTouch: boolean;
  readonly isSpellBuild?: boolean | undefined;
  readonly isCritBuild?: boolean | undefined;
  readonly hasCritTriggerOrDependency?: boolean | undefined;
  readonly hasExistingControlledDestruction?: boolean | undefined;
  readonly currentWeaponHandedness?: "1h" | "2h" | undefined;
  readonly isMomBuild?: boolean | undefined;
  readonly baselineMindOverMatterPct?: number | undefined;
  readonly baselineManaUnreserved?: number | undefined;
  readonly baselineManaRegenRecovery?: number | undefined;
  readonly baselineManaRecoup?: number | undefined;
  readonly affinityAudit?: AffinityAuditResult | null | undefined;
  readonly userOverrides?: ExtremeUserOverrides | undefined;
  readonly allowInGameUnverified?: boolean | undefined;
}

export interface CandidateVetoEvaluation {
  readonly verdict: "SURVIVED" | "VETOED" | "NEEDS_IN_GAME_CHECK";
  readonly trueDpsDeltaPct: number;
  readonly ledgerEntries: readonly ExtremeVetoEntry[];
  readonly notes: readonly string[];
}

const DEFAULT_TIER_BUDGET_DIV: Readonly<Record<ExtremeTierName, number>> = {
  budget: 10,
  balanced: 60,
  endgame: 250,
  boss: Number.POSITIVE_INFINITY,
};

function makeLedgerEntry(
  cand: ExtremeCandidateInput,
  gateId: ExtremeVetoGateId,
  reason: string,
  verdict: "VETOED" | "OVERRIDDEN" | "NEEDS_IN_GAME_CHECK" = "VETOED",
  overrideSource?: string,
): ExtremeVetoEntry {
  return {
    candidateId: cand.id,
    candidateLabel: cand.label,
    kind: cand.kind,
    gateId,
    verdict,
    reason,
    metricDeltaPct: roundDecimals(cand.deltaDpsPct, 2),
    ...(verdict === "OVERRIDDEN" ? { overriddenByUser: true } : {}),
    ...(overrideSource !== undefined ? { overrideSource } : {}),
  };
}

function isBypassedByUser(
  cand: ExtremeCandidateInput,
  gateId: ExtremeVetoGateId,
  overrides: ExtremeUserOverrides | undefined,
): string | null {
  if (overrides === undefined) {
    return null;
  }
  const byId = overrides.bypassVetoIds ?? [];
  if (byId.includes(cand.id) || byId.includes(`${cand.id}:${gateId}`)) {
    return `userOverrides.bypassVetoIds(${cand.id})`;
  }
  if (
    gateId === "G2_TAG_LOCK" &&
    cand.removesDesecratedSlot === true &&
    cand.slot !== undefined &&
    (overrides.replacedDesecratedSlots ?? []).some(
      (s) => s.trim().toLowerCase() === cand.slot?.trim().toLowerCase(),
    )
  ) {
    return `userOverrides.replacedDesecratedSlots(${cand.slot})`;
  }
  if (
    gateId === "G5_AFFINITY" &&
    cand.dropsAffinityName !== undefined &&
    (overrides.confirmedAffinities ?? []).some(
      (a) => a.toLowerCase() === cand.dropsAffinityName?.toLowerCase(),
    )
  ) {
    return `userOverrides.confirmedAffinities(${cand.dropsAffinityName})`;
  }
  if (
    gateId === "G4_CLIFF" &&
    (cand.equipsUhtredsChalice === true || cand.removesRunicWard === true) &&
    overrides.sustainConfirmed === true
  ) {
    return "userOverrides.sustainConfirmed";
  }
  return null;
}

/** Linear O(n) anti-synergy check under resistance inversion (ReDoS-proof). */
function looksLikeEnemyResistReducerLinear(text: string): boolean {
  const low = text.toLowerCase();
  if (low.includes("dimensional weakspot") || low.includes("exposure")) {
    return true;
  }
  return low.includes("curse") && low.includes("resist");
}

function checkGate1Illusion(cand: ExtremeCandidateInput, ctx: ExtremeVetoContext): string | null {
  if (cand.drivenByCloneGroup === true) {
    return "Gain is driven by a synthetic *(Supports) clone group (e.g. Gem Enthusiast inflation), not real character power.";
  }
  if (cand.grantsLuckyOverlap === true && ctx.hasLuckyAlready) {
    return "Lucky damage overlap: build already has Lucky hits; stacking a second Lucky source is non-additive illusion.";
  }
  if (
    ctx.hasRakiataInversion &&
    (cand.reducesEnemyResistUnderInversion === true ||
      looksLikeEnemyResistReducerLinear(`${cand.label} ${(cand.modLines ?? []).join(" ")}`))
  ) {
    return "Resistance-inversion anti-synergy: lowering enemy resistance (e.g. Dimensional Weakspot / Exposure) reverses into a net DPS loss under HitsInvertEleResChance > 0.5.";
  }
  const negRes = ctx.negativeEnemyEleResists;
  const anyNegRes =
    ctx.hasNegativeEnemyResist === true ||
    (negRes !== undefined && (negRes.fire || negRes.cold || negRes.lightning));
  if (anyNegRes) {
    const negResVeto = detectNegativeResistAntiSynergyMod(cand, {
      preInversionNegative: !ctx.hasRakiataInversion,
      ...(negRes !== undefined ? { negativeElements: negRes } : {}),
    });
    if (negResVeto !== null) {
      return negResVeto;
    }
  }
  if (
    cand.deltaDpsPct > 1.5 &&
    cand.shadowSubzeroDpsPct !== undefined &&
    cand.shadowSubzeroDpsPct <= 0.5
  ) {
    if (cand.shadowSubzeroDpsPct < 0) {
      return `Shadow inversion/anti-synergy illusion: raw +${roundDecimals(cand.deltaDpsPct, 1)}% DPS reverses to ${roundDecimals(cand.shadowSubzeroDpsPct, 1)}% under SHADOW_SUBZERO_RES (negative enemy resistance).`;
    }
    return `Shadow illusion: raw +${roundDecimals(cand.deltaDpsPct, 1)}% DPS collapses to ${roundDecimals(cand.shadowSubzeroDpsPct, 1)}% under SHADOW_SUBZERO_RES (PoE2 0% penetration floor).`;
  }
  return null;
}

function looksLikeCritDisabler(cand: ExtremeCandidateInput): boolean {
  if (cand.disablesCrit === true) {
    return true;
  }
  const gemLow = (cand.gemName ?? "").trim().toLowerCase();
  const labelLow = cand.label.trim().toLowerCase();
  if (gemLow.includes("controlled destruction") || labelLow.includes("controlled destruction")) {
    return true;
  }
  return (cand.modLines ?? []).some((m) => {
    const low = m.toLowerCase();
    return low.includes("cannot deal critical") || low.includes("never deal critical");
  });
}

function checkGate2TagLock(cand: ExtremeCandidateInput, ctx: ExtremeVetoContext): string | null {
  if (
    ((ctx.isCritBuild === true && ctx.hasExistingControlledDestruction !== true) ||
      ctx.hasCritTriggerOrDependency === true) &&
    looksLikeCritDisabler(cand)
  ) {
    return `Crit-build compatibility lock: '${cand.gemName ?? cand.label}' disables Critical Strikes (CritChance -> 0%), breaking Crit scaling / crit-triggered mechanics.`;
  }
  if (ctx.isSpellBuild === true) {
    const subzeroCollapsed =
      cand.deltaDpsPct > 1.5 &&
      cand.shadowSubzeroDpsPct !== undefined &&
      cand.shadowSubzeroDpsPct <= 0.5;
    const negRes = ctx.negativeEnemyEleResists;
    const anyNegRes =
      ctx.hasNegativeEnemyResist === true ||
      (negRes !== undefined && (negRes.fire || negRes.cold || negRes.lightning));
    const attackRiderVeto = detectAttackOnlyRiderOnSpell(cand, {
      subzeroCollapsed,
      ...(anyNegRes
        ? { negativeElements: negRes ?? { fire: true, cold: true, lightning: true } }
        : {}),
    });
    if (attackRiderVeto !== null) {
      return attackRiderVeto;
    }
  }
  if (cand.targetItemImmutableFlag !== undefined && cand.targetItemImmutableFlag.length > 0) {
    return `Target slot '${cand.slot ?? "unknown"}' is ${cand.targetItemImmutableFlag} and cannot be modified.`;
  }
  if (cand.overwritesSocketBound === true) {
    return `Candidate would overwrite an isSocketBound augment in '${cand.slot ?? "unknown"}'.`;
  }
  if (cand.removesProtectedEnchant === true) {
    return `Candidate would strip a protected {enchant} / Twice Corrupted implicit on '${cand.slot ?? "unknown"}'.`;
  }
  if (cand.removesDesecratedSlot === true) {
    return `Candidate would replace a Desecrated slot '${cand.slot ?? "unknown"}' without userOverrides.replacedDesecratedSlots confirmation.`;
  }
  if (cand.removesCoreTriggerEnabler === true) {
    return `Candidate removes a core trigger enabler on '${cand.slot ?? "unknown"}'.`;
  }
  if (cand.targetSocketOccupiedByUnique !== undefined) {
    return `Target jewel socket is already occupied by unique jewel '${cand.targetSocketOccupiedByUnique}'.`;
  }
  if (
    ctx.lockedBridgeNodeIds !== undefined &&
    ctx.lockedBridgeNodeIds.size > 0 &&
    cand.removesTreeNodeIds !== undefined
  ) {
    const hitBridge = cand.removesTreeNodeIds.find((id) => ctx.lockedBridgeNodeIds?.has(id));
    if (hitBridge !== undefined) {
      return `Tree prune would remove LOCKED_BRIDGE articulation node #${hitBridge} (protects Split Personality / alternate start connectivity).`;
    }
  }
  return null;
}

function checkGate3Legality(cand: ExtremeCandidateInput, ctx: ExtremeVetoContext): string | null {
  const combinedText = `${cand.label}\n${cand.gemName ?? ""}\n${(cand.modLines ?? []).join("\n")}`;

  const gemQuery = cand.gemName ?? (cand.kind === "support" ? cand.label : undefined);
  if (gemQuery !== undefined) {
    const removedNote = getPatch10RemovedGemNote(gemQuery);
    if (removedNote !== undefined) {
      return `PoE2 1.0 removed/unobtainable gem '${gemQuery}': ${removedNote}`;
    }
  }

  if (cand.baseName !== undefined && (cand.rarity ?? "").toUpperCase() !== "UNIQUE") {
    const verisiumHit = detectUniqueOnlyVerisiumBase(cand.baseName);
    if (verisiumHit !== null) {
      return `Verisium unique-only base '${verisiumHit.canonicalEn}' cannot be crafted or equipped as ${cand.rarity ?? "non-Unique"}.`;
    }
  }

  if (cand.alreadyEquippedUnique === true) {
    return `Duplicate limit=1 ${cand.isLineage ? "Lineage support" : "unique item/jewel"} '${cand.label}' is already equipped.`;
  }

  if (cand.requestedWeaponSet !== undefined) {
    const shared = ctx.allocatedNodeIds ?? new Set<number>();
    const maxWs = resolveEffectiveWeaponSetCount(
      {
        unlockContext: {
          ascendancyName: ctx.ascendancyName,
          allocatedNodeIds: shared,
        },
        candidates: [],
      },
      shared,
    );
    if (cand.requestedWeaponSet > maxWs) {
      return `Weapon Set ${cand.requestedWeaponSet} exceeds class/ascendancy limit (${maxWs}) for '${ctx.ascendancyName || "current class"}'.`;
    }
  }

  const ascLock = checkAscendancyLockViolation(combinedText, ctx.ascendancyName);
  if (ascLock !== null) {
    return `Ascendancy lock (${ascLock.label}): ${ascLock.reason} Current ascendancy: '${ctx.ascendancyName || "None"}'.`;
  }

  const detectedConversionPct =
    cand.conversionPct ?? extractBlueflameConversionPctLinear(combinedText);
  if (
    detectedConversionPct !== null &&
    detectedConversionPct < 100 &&
    (combinedText.toLowerCase().includes("blueflame") ||
      combinedText.toLowerCase().includes("converted to fire"))
  ) {
    return `Corrupted conversion regression: '${cand.label}' only converts ${detectedConversionPct}% (< 100%), breaking full elemental conversion.`;
  }

  const poolViolation = checkPoolExclusionViolation({
    slot: cand.slot,
    baseName: cand.baseName,
    label: cand.label,
    modLines: cand.modLines,
    prefixCount: cand.prefixCount,
  });
  if (poolViolation !== null) {
    return `Pool exclusion (${poolViolation.label}): ${poolViolation.reason}`;
  }

  const candSlotLow = cand.slot?.trim().toLowerCase() ?? "";
  const isMainHandSlot =
    candSlotLow.length === 0 ||
    candSlotLow === "weapon 1" ||
    candSlotLow === "weapon 1 swap" ||
    candSlotLow === "weapon 1 set 3";
  if (
    isMainHandSlot &&
    ctx.currentWeaponHandedness !== undefined &&
    cand.weaponHandedness !== undefined &&
    cand.weaponHandedness !== ctx.currentWeaponHandedness
  ) {
    return `Weapon handedness mismatch: candidate is ${cand.weaponHandedness.toUpperCase()} while build slot configuration is ${ctx.currentWeaponHandedness.toUpperCase()} (strict 1H Wand+Focus vs 2H Staff separation).`;
  }

  return null;
}

function checkGate4Cliff(
  cand: ExtremeCandidateInput,
  ctx: ExtremeVetoContext,
  notes: string[],
): string | null {
  if (cand.equipsUhtredsChalice === true && !ctx.hasRunicWard) {
    return "Uhtred's Chalice life degen cliff: equipping without Runic Ward / confirmed sustain creates a lethal self-drain timer.";
  }
  if (cand.removesRunicWard === true && ctx.hasUhtredsChalice === true) {
    return "Uhtred's Chalice life degen cliff: removing Runic Ward while Uhtred's Chalice is equipped exposes lethal self-drain.";
  }
  if (cand.swapsKalandrasTouchPartner === true && ctx.hasKalandrasTouch) {
    return "Kalandra's Touch mirror-ring cliff: replacing the mirrored ring doubles resistance/attribute loss across both ring slots.";
  }
  if (cand.deltaEhpPct <= -15) {
    return `EHP cliff: candidate drops TotalEHP by ${roundDecimals(cand.deltaEhpPct, 1)}% (exceeds -15% floor).`;
  }
  const momCliff = checkMomSurvivalCliff(cand, ctx);
  if (momCliff !== null) {
    return momCliff;
  }
  if (cand.spiritUnreservedAfter !== undefined && cand.spiritUnreservedAfter < 0) {
    return `Spirit floor cliff: candidate leaves SpiritUnreserved at ${roundDecimals(cand.spiritUnreservedAfter, 1)} (< 0).`;
  }
  if (cand.afterStatSnapshot !== undefined) {
    const snap = cand.afterStatSnapshot;
    if (!allHardFloorsMet(snap, ctx.chaosFloor, ctx.overcapTarget)) {
      const attrs = effectiveAttrDeficits(snap);
      const spDef = spiritDeficit(snap);
      const resAudit = auditResistances(snap, ctx.overcapTarget, ctx.chaosFloor);
      const parts: string[] = [];
      if (attrs.str > 0) parts.push(`Str -${attrs.str}`);
      if (attrs.dex > 0) parts.push(`Dex -${attrs.dex}`);
      if (attrs.int > 0) parts.push(`Int -${attrs.int}`);
      if (spDef > 0) parts.push(`Spirit -${spDef}`);
      parts.push(...resAudit.issues);
      return `Hard floor cliff violated: ${parts.join("; ")}`;
    }
    const surplusRes = [
      snap.fireTotal - (snap.fireMax + ctx.overcapTarget),
      snap.coldTotal - (snap.coldMax + ctx.overcapTarget),
      snap.lightningTotal - (snap.lightningMax + ctx.overcapTarget),
    ];
    if (surplusRes.some((s) => s >= 30)) {
      notes.push(
        "Overcap redistribution hint: >=30% excess elemental resistance available to reallocate into DPS/EHP suffixes.",
      );
    }
  }
  return null;
}

function checkGate5Affinity(
  cand: ExtremeCandidateInput,
  ctx: ExtremeVetoContext,
  notes: string[],
): string | null {
  if (ctx.affinityAudit?.hasPaleSovereign === true) {
    notes.push(
      "zoneSwapBugRisk: PoE2 1.0 Pale Sovereign Affinities can drop on zone change or weapon swap; re-verify in-game after swaps.",
    );
  }
  if (cand.dropsAffinityName !== undefined && cand.dropsAffinityName.length > 0) {
    return `Affinity threshold drop: replacing '${cand.slot ?? "slot"}' drops unlocked Pale Sovereign Affinity '${cand.dropsAffinityName}'.`;
  }
  return null;
}

function checkGate6CostRealism(
  cand: ExtremeCandidateInput,
  ctx: ExtremeVetoContext,
): string | null {
  const tier = ctx.targetTier ?? cand.tierHint;
  const effectiveCap = ctx.budgetDivCap ?? DEFAULT_TIER_BUDGET_DIV[tier];
  if (cand.estimatedCostDiv !== undefined && cand.estimatedCostDiv > effectiveCap) {
    return `Budget cap exceeded: estimated ${cand.estimatedCostDiv} div > ${tier} cap (${effectiveCap} div).`;
  }
  if (cand.isMirrorOrHighBrickRisk === true && (tier === "budget" || tier === "balanced")) {
    return `Cost realism: mirror-tier or high-brick-risk craft is excluded from '${tier}' tier.`;
  }
  return null;
}

/**
 * Run all 7 deterministic adversarial veto gates against a single candidate.
 */
export function evaluateCandidateSevenGates(
  cand: ExtremeCandidateInput,
  ctx: ExtremeVetoContext,
): CandidateVetoEvaluation {
  const ledgerEntries: ExtremeVetoEntry[] = [];
  const notes: string[] = [];
  let vetoed = false;

  const applyGate = (gateId: ExtremeVetoGateId, reason: string | null): void => {
    if (reason === null) {
      return;
    }
    const overrideSource = isBypassedByUser(cand, gateId, ctx.userOverrides);
    if (overrideSource !== null) {
      ledgerEntries.push(makeLedgerEntry(cand, gateId, reason, "OVERRIDDEN", overrideSource));
      notes.push(`Gate ${gateId} overridden via ${overrideSource}.`);
      return;
    }
    ledgerEntries.push(makeLedgerEntry(cand, gateId, reason, "VETOED"));
    vetoed = true;
  };

  applyGate("G1_ILLUSION", checkGate1Illusion(cand, ctx));
  applyGate("G2_TAG_LOCK", checkGate2TagLock(cand, ctx));
  applyGate("G3_LEGALITY", checkGate3Legality(cand, ctx));
  applyGate("G4_CLIFF", checkGate4Cliff(cand, ctx, notes));
  applyGate("G5_AFFINITY", checkGate5Affinity(cand, ctx, notes));
  applyGate("G6_COST_REALISM", checkGate6CostRealism(cand, ctx));

  const trueDps = evaluateCandidateTrueDps(ctx.triggerModel, {
    label: cand.label,
    gemName: cand.gemName,
    deltaDpsPct: cand.deltaDpsPct,
    modLines: cand.modLines,
    lessDurationPct: cand.lessDurationPct,
    addedAttackSpeedPct: cand.addedAttackSpeedPct,
    addedSkillLevels: cand.addedSkillLevels,
  });
  if (trueDps.blocked && trueDps.reason !== null) {
    applyGate("G7_TRUE_DPS", trueDps.reason);
  }

  if (vetoed) {
    return { verdict: "VETOED", trueDpsDeltaPct: trueDps.trueDpsDeltaPct, ledgerEntries, notes };
  }
  if (cand.shadowUnavailable === true && ctx.allowInGameUnverified !== true) {
    ledgerEntries.push(
      makeLedgerEntry(
        cand,
        "G1_ILLUSION",
        "Shadow subzero evaluation unavailable/timed out; candidate quarantined into NEEDS-IN-GAME-CHECK instead of silently passing G1_ILLUSION.",
        "NEEDS_IN_GAME_CHECK",
      ),
    );
    return {
      verdict: "NEEDS_IN_GAME_CHECK",
      trueDpsDeltaPct: trueDps.trueDpsDeltaPct,
      ledgerEntries,
      notes,
    };
  }
  if (cand.unverifiedZeroDps === true && ctx.allowInGameUnverified !== true) {
    ledgerEntries.push(
      makeLedgerEntry(
        cand,
        "G7_TRUE_DPS",
        "Skill/candidate has 0% engine-verified DPS (unsimulated mechanic); quarantined into NEEDS-IN-GAME-CHECK.",
        "NEEDS_IN_GAME_CHECK",
      ),
    );
    return {
      verdict: "NEEDS_IN_GAME_CHECK",
      trueDpsDeltaPct: trueDps.trueDpsDeltaPct,
      ledgerEntries,
      notes,
    };
  }
  return { verdict: "SURVIVED", trueDpsDeltaPct: trueDps.trueDpsDeltaPct, ledgerEntries, notes };
}
