// SPDX-License-Identifier: GPL-3.0-only

import type { Result } from "@pob4agents/core";
import type { Trade2Realm } from "@pob4agents/schema";

// ============================================================================
// Phase 0 backward-compatible contracts
// ============================================================================

export type AffixSlot = "prefix" | "suffix";

export interface CraftTargetMod {
  readonly modId: string;
  readonly slot: AffixSlot;
  readonly minTier?: number;
}

export interface CraftCaseSpec {
  readonly caseId: string;
  readonly baseType: string;
  readonly itemLevel: number;
  readonly targets: readonly CraftTargetMod[];
  readonly maxBudgetEx?: number;
}

export interface CraftPolicyStep {
  readonly stateKey: string;
  readonly action: string;
  readonly expectedCostEx: number;
  readonly successProbability: number;
}

export interface CraftSolveResult {
  readonly caseId: string;
  readonly converged: boolean;
  readonly expectedCostEx: number;
  readonly iterations: number;
  readonly steps: readonly CraftPolicyStep[];
}

export interface CraftSolver {
  solve(spec: CraftCaseSpec): Result<CraftSolveResult>;
}

// ============================================================================
// PoE2 0.5.5+ Crafting & Item Document Domain Types
// ============================================================================

export type AffixSide = "prefix" | "suffix" | "implicit" | "enchant" | "rune" | "none";

export type ItemRarity = "NORMAL" | "MAGIC" | "RARE" | "UNIQUE";

export type ModDomain =
  | "explicit"
  | "implicit"
  | "crafted"
  | "fractured"
  | "desecrated"
  | "enchant"
  | "rune"
  | "corrupted"
  | "mutated";

export type WeightConfidence =
  | "exact_deterministic"
  | "verified_community"
  | "empirical_estimate"
  | "unmeasured";

export type CraftRealm = Trade2Realm;

export type ItemCategory =
  | "equipment"
  | "jewel"
  | "flask"
  | "charm"
  | "waystone"
  | "tablet"
  | "relic"
  | "unknown";

export type ModValueRange = readonly [number, number] | readonly (readonly [number, number])[];

export type CraftWarningCode =
  | "STALE_BASE_PREFIX"
  | "UNMODELED_CHARGES_AND_SYNTHESIS"
  | "OUT_OF_RANGE"
  | "UNRECOGNIZED_MOD"
  | "NOT_IN_BASE_POOL"
  | "NO_AFFIX_LINES"
  | "FRACTURED_CRAFTED_LOCKED"
  | "CORRUPTED_OR_SANCTIFIED"
  | "SOCKET_BOUND_RUNE"
  | "POE1_METACRAFT"
  | "CRAFTED_SLOT_OVERFLOW"
  | "DESECRATED_SLOT_OVERFLOW"
  | "AFFIX_SLOT_OVERFLOW"
  | "UNIQUE_ONLY_VERISIUM_BASE";

export interface CraftStructuredWarning {
  readonly code: CraftWarningCode;
  readonly severity: "info" | "warning" | "error";
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface StaleBaseWarning {
  readonly code: "STALE_BASE_PREFIX";
  readonly deprecatedPrefix: string;
  readonly rawBase: string;
  readonly resolvedBase: string;
  readonly patchRemoved: "0.2.0";
  readonly message: string;
}

export interface CraftBoundaryDisclosure {
  readonly code: "TABLET_BOUNDARY" | "RELIC_BOUNDARY";
  readonly itemCategory: "tablet" | "relic";
  readonly affixPoolSupported: true;
  readonly chargesModeled: false;
  readonly reforgeSynthesisModeled: false;
  readonly undisclosedWeightsR10: true;
  readonly message: string;
}

export interface BaseItemEntry {
  readonly id: string;
  readonly name: string;
  readonly itemClass: string;
  readonly itemCategory: ItemCategory;
  readonly poe2dbSlug: string;
  readonly dropLevel: number;
  readonly maxPrefixes: number;
  readonly maxSuffixes: number;
  readonly tags: readonly string[];
  readonly implicits: readonly string[];
  readonly hasMeasuredWeights: boolean;
}

export interface BaseResolutionResult {
  readonly base: BaseItemEntry;
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly isLegacyPrecursorTablet: boolean;
}

export interface ModEntry {
  readonly modId: string;
  readonly modType: string;
  readonly familyId: string;
  readonly families: readonly string[];
  readonly baseGroupSlug: string;
  readonly sourcePool: string;
  readonly affixSide: AffixSide;
  readonly affixName: string;
  readonly internalRankAsc: number;
  readonly displayTier: number;
  readonly requiredLevel: number;
  readonly weight: number;
  readonly weightConfidence: WeightConfidence;
  readonly bossTag: string | null;
  readonly currencyName: string | null;
  readonly isAlloy: boolean;
  readonly removesMod: boolean;
  readonly addsTags: readonly string[];
  readonly modTags: readonly string[];
  readonly statText: string;
  readonly isCraftedPool: boolean;
}

export interface LeverEntry {
  readonly leverId: string;
  readonly name: string;
  readonly category: string;
  readonly isActiveDropInPatch: boolean;
  readonly appliesToRarities: string;
  readonly targetClasses: readonly string[];
  readonly maxItemLevel: number | null;
  readonly minModLevelFloor: number | null;
  readonly omenSideConstraint: AffixSide | null;
  readonly omenBossConstraint: string | null;
  readonly forcedMods: Readonly<Record<string, string>>;
  readonly description: string;
}

export interface CraftingMod {
  readonly modId: string;
  readonly modType: string;
  readonly familyId: string;
  readonly families: readonly string[];
  readonly affixSide: AffixSide;
  readonly displayTier: number;
  readonly requiredLevel: number;
  readonly statText: string;
  readonly sourcePool: string;
  readonly addsTags: readonly string[];
  readonly modTags: readonly string[];
  readonly fractured: boolean;
  readonly isCrafted: boolean;
  readonly isDesecrated: boolean;
  readonly isAbyssMark: boolean;
}

export interface CraftingState {
  readonly base: BaseItemEntry;
  readonly ilvl: number;
  rarity: ItemRarity;
  mods: CraftingMod[];
  quality: number;
  catalystTag: string | null;
  corrupted: boolean;
  sanctified: boolean;
}

export interface TargetSpec {
  readonly label: string;
  readonly affixSide: AffixSide;
  readonly modType: string;
  readonly familyId: string;
  readonly matchingModIds: ReadonlySet<string>;
  readonly matchingEntries: readonly ModEntry[];
  readonly maxDisplayTier: number | null;
}

export interface WhittlingTarget {
  readonly modId: string;
  readonly statText: string;
  readonly affixSide: AffixSide;
  readonly displayTier: number;
  readonly requiredLevel: number;
  readonly isProtected: boolean;
  readonly removeProbability: number;
}

export interface WhittlingReport {
  readonly minRequiredLevel: number | null;
  readonly targets: readonly WhittlingTarget[];
  readonly collateralRisk: number;
  readonly isTied: boolean;
  readonly collateralAlert: boolean;
  readonly summary: string;
}

export interface PoolEvalResult {
  readonly lever: LeverEntry;
  readonly omens: readonly LeverEntry[];
  readonly hitProbability: number;
  readonly collateralRemoveProbability: number;
  readonly eligiblePoolWeight: number;
  readonly targetWeight: number;
  readonly matchingTiers: readonly ModEntry[];
  readonly weightConfidence: WeightConfidence;
  readonly notes: string;
  readonly whittling: WhittlingReport | null;
}

export interface ActionEval {
  readonly lever: string;
  readonly omens: readonly string[];
  readonly stepCostEx: number;
  readonly hitProbability: number;
  readonly expectedCostPerHitEx: number | null;
  readonly collateralRisk: number;
  readonly weightConfidence: WeightConfidence;
  readonly notes: string;
  readonly whittling: WhittlingReport | null;
}

export interface PolicyStep {
  readonly stepIndex: number;
  readonly stage: string;
  readonly action: string;
  readonly omens: readonly string[];
  readonly goal: string;
  readonly stepCostEx: number;
  readonly hitProbability: number;
  readonly onMiss: string;
  readonly weightConfidence: WeightConfidence;
  readonly notes: string;
}

export type BuyVsCraftVerdict = "buy_finished" | "craft_from_fractured" | "craft_from_normal";

export interface BuyVsCraftOption {
  readonly strategy: BuyVsCraftVerdict;
  readonly totalExpectedEx: number;
  readonly baseCostEx: number;
  readonly craftCostEx: number;
}

export interface BuyVsCraftComparison {
  readonly recommendation: BuyVsCraftVerdict;
  readonly bestExpectedEx: number;
  readonly savingsVsSecondBestEx: number;
  readonly options: readonly BuyVsCraftOption[];
  readonly notes: string;
}

export interface CraftPlan {
  readonly game: "poe2";
  readonly patch: string;
  readonly baseType: string;
  readonly baseSlug: string;
  readonly ilvl: number;
  readonly targets: readonly string[];
  readonly expectedCostEx: number | null;
  readonly expectedCostDiv: number | null;
  readonly p50CostEx: number | null;
  readonly p80CostEx: number | null;
  readonly p95CostEx: number | null;
  readonly restartRate: number | null;
  readonly mdpStatesSolved: number;
  readonly mdpIterations: number;
  readonly recommendation: "craft" | "buy" | "stop_loss_restart" | "unmeasured";
  readonly weightConfidence: WeightConfidence;
  readonly policySteps: readonly PolicyStep[];
  readonly candidateActions: readonly ActionEval[];
  readonly warnings: readonly string[];
  readonly usedFallbackPrices: boolean;
  readonly buyPriceEx: number | null;
  readonly buyVsCraft: BuyVsCraftComparison | null;
}
