// SPDX-License-Identifier: GPL-3.0-only
import type {
  FourStateNumber,
  VetAblationProbe,
  VetCardMode,
  VetDependencyKind,
  VetEvidenceTier,
  VetFacts,
  VetParallelSetVariant,
  VetSourceKind,
} from "@pob4agents/schema";
import type { DiagnoseResult } from "../audit/deep_audit.js";

export interface VetItemResistContribution {
  readonly fire: number;
  readonly cold: number;
  readonly lightning: number;
  readonly chaos: number;
}

export interface VetExtractedItem {
  readonly itemId: number;
  readonly slot: string;
  readonly name: string;
  readonly baseName: string;
  readonly rarity: string;
  readonly isUnique: boolean;
  readonly isTimelessJewel: boolean;
  readonly isChaseUnique: boolean;
  readonly resists: VetItemResistContribution;
  readonly rawText: string;
}

export interface VetExtractedSkillGroup {
  readonly index: number;
  readonly label: string;
  readonly slot?: string | undefined;
  readonly enabled: boolean;
  readonly isMain: boolean;
  readonly gems: readonly string[];
  readonly lineageGems: readonly string[];
  readonly isSquireGroup: boolean;
}

export interface VetXmlSnapshot {
  readonly sourceKind: VetSourceKind;
  readonly sourceLabel: string;
  readonly level: number | null;
  readonly className: string | null;
  readonly ascendClassName: string | null;
  readonly mainSocketGroup: number;
  readonly mainSkill: string | null;
  readonly skillGroups: readonly VetExtractedSkillGroup[];
  readonly enabledSkillGroupCount: number;
  readonly lineageGems: readonly string[];
  readonly playerItems: readonly VetExtractedItem[];
  readonly playerMissingCoreSlots: readonly string[];
  readonly squirePresent: boolean;
  readonly squireItems: readonly VetExtractedItem[];
  readonly squireMissingSlots: readonly string[];
  readonly timelessJewels: readonly VetExtractedItem[];
  readonly chaseUniques: readonly VetExtractedItem[];
  readonly unpricedRares: readonly VetExtractedItem[];
  readonly parallelSetsDetected: boolean;
  readonly parallelSetActiveIndex: number | null;
  readonly parallelSetVariants: readonly VetParallelSetVariant[];
  readonly hasChaosInoculationKeystone: boolean;
  readonly claimedUnverifiedLines: readonly string[];
}

export interface VetPriceEstimate {
  readonly minChaos?: number | undefined;
  readonly maxChaos?: number | undefined;
  readonly minDivine?: number | undefined;
  readonly maxDivine?: number | undefined;
  readonly currencyLabelZh?: string | undefined;
  readonly pricedCount: number;
  readonly noteZh: string;
}

export interface VetTradeContext {
  readonly targetSlot?: string | undefined;
  readonly budgetChaos?: number | undefined;
  readonly budgetDivine?: number | undefined;
  readonly budgetLabelZh?: string | undefined;
  readonly guestModeDegraded?: boolean | undefined;
  readonly strictMatchCount?: number | undefined;
  readonly relaxedDroppedConstraints?: readonly string[] | undefined;
  readonly candidateSimulated?: boolean | undefined;
  readonly priceEstimate?: VetPriceEstimate | undefined;
}

export interface VetAblationProbeTarget {
  readonly targetName: string;
  readonly targetKind: "item" | "gem" | "jewel" | "slot";
  readonly slot?: string | undefined;
  readonly item?: VetExtractedItem | undefined;
  readonly isLineage?: boolean | undefined;
  readonly isTimelessJewel?: boolean | undefined;
}

export interface VetLiveAblationResult {
  readonly dependencyKind: VetDependencyKind;
  readonly evidenceTier: VetEvidenceTier;
  readonly dpsRetentionPct: FourStateNumber;
  readonly ehpRetentionPct: FourStateNumber;
  readonly breaksHardConstraint: boolean;
  readonly brokenConstraints: readonly string[];
  readonly noteZh: string;
}

export type VetLiveAblationProbeFn = (
  target: VetAblationProbeTarget,
) => Promise<VetLiveAblationResult | null> | VetLiveAblationResult | null;

export interface VetExtractionInput {
  readonly mode: VetCardMode;
  readonly sourceKind?: VetSourceKind | undefined;
  readonly sourceLabel?: string | undefined;
  /** Raw PoB2 XML (preferred for full pre-compression extraction). */
  readonly rawXml?: string | undefined;
  /** Plain text / video transcript when no PoB2 link/XML exists (`no_link_guide`). */
  readonly rawText?: string | undefined;
  /** Full pre-compression DiagnoseResult (captured BEFORE intake_budget truncation). */
  readonly diagnoseResult?: DiagnoseResult | undefined;
  /** Optional untyped daemon diagnose JSON record (zero-cast alternative to DiagnoseResult). */
  readonly diagnoseRecord?: Readonly<Record<string, unknown>> | undefined;
  /** Optional raw engine stats (e.g. from preloaded get_stats) when available. */
  readonly rawStats?: Readonly<Record<string, unknown>> | undefined;
  /** Optional swap/budget/guest-trade context for self-fix or trade vetting. */
  readonly tradeContext?: VetTradeContext | undefined;
  /** Optional live CoW probe hook (at most 3 targets invoked). */
  readonly liveAblationProbe?: VetLiveAblationProbeFn | undefined;
  /** Optional precomputed ablation overrides (capped at 3). */
  readonly precomputedProbes?: readonly VetAblationProbe[] | undefined;
}

export type VetCardProjection = "md" | "qq";

export interface VetRenderOptions {
  readonly projection?: VetCardProjection | undefined;
  readonly maxBytes?: number | undefined;
}

export interface VetRenderedCard {
  readonly mode: VetCardMode;
  readonly projection: VetCardProjection;
  readonly text: string;
  readonly utf8Bytes: number;
  readonly maxBytes: number;
  readonly facts: VetFacts;
}
