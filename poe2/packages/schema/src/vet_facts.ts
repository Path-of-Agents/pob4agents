// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const FOUR_STATE_STATUSES = [
  "known",
  "unknown",
  "missing_slot",
  "omitted",
  "confirmed_zero",
] as const;

export type FourStateStatus = (typeof FOUR_STATE_STATUSES)[number];
export const FourStateStatusSchema = z.enum(FOUR_STATE_STATUSES);

export const ABSENT_EPISTEMIC_STATES = ["unknown", "missing_slot", "omitted"] as const;
export type AbsentEpistemicState = (typeof ABSENT_EPISTEMIC_STATES)[number];
export const AbsentEpistemicStateSchema = z.enum(ABSENT_EPISTEMIC_STATES);

export type FourStateNumber =
  | { readonly state: "known"; readonly value: number; readonly reason?: string }
  | { readonly state: "confirmed_zero"; readonly value: 0; readonly reason?: string }
  | { readonly state: AbsentEpistemicState; readonly reason?: string };

export const FourStateNumberSchema: z.ZodType<FourStateNumber> = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("known"),
      value: z.number().finite(),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("confirmed_zero"),
      value: z.literal(0),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("unknown"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("missing_slot"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("omitted"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
]);

export type FourStateString =
  | { readonly state: "known"; readonly value: string; readonly reason?: string }
  | { readonly state: "confirmed_zero"; readonly value: ""; readonly reason?: string }
  | { readonly state: AbsentEpistemicState; readonly reason?: string };

export const FourStateStringSchema: z.ZodType<FourStateString> = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("known"),
      value: z.string().min(1),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("confirmed_zero"),
      value: z.literal(""),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("unknown"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("missing_slot"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("omitted"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
]);

export type FourStateBoolean =
  | { readonly state: "known"; readonly value: boolean; readonly reason?: string }
  | { readonly state: "confirmed_zero"; readonly value: false; readonly reason?: string }
  | { readonly state: AbsentEpistemicState; readonly reason?: string };

export const FourStateBooleanSchema: z.ZodType<FourStateBoolean> = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("known"),
      value: z.boolean(),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("confirmed_zero"),
      value: z.literal(false),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("unknown"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("missing_slot"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
  z
    .object({
      state: z.literal("omitted"),
      reason: z.string().min(1).exactOptional(),
    })
    .strict(),
]);

export const VET_CARD_MODES = ["vet", "self_fix"] as const;
export type VetCardMode = (typeof VET_CARD_MODES)[number];
export const VetCardModeSchema = z.enum(VET_CARD_MODES);

export const VET_SOURCE_KINDS = ["xml", "share_link", "no_link_guide"] as const;
export type VetSourceKind = (typeof VET_SOURCE_KINDS)[number];
export const VetSourceKindSchema = z.enum(VET_SOURCE_KINDS);

export const VET_DEPENDENCY_KINDS = ["mechanical_break", "numeric_scaling", "unknown"] as const;
export type VetDependencyKind = (typeof VET_DEPENDENCY_KINDS)[number];
export const VetDependencyKindSchema = z.enum(VET_DEPENDENCY_KINDS);

export const VET_EVIDENCE_TIERS = ["simulated_assumption", "verified_replay"] as const;
export type VetEvidenceTier = (typeof VET_EVIDENCE_TIERS)[number];
export const VetEvidenceTierSchema = z.enum(VET_EVIDENCE_TIERS);

export const VET_BARRIER_KINDS = [
  "lineage_support",
  "timeless_jewel",
  "expensive_unique",
  "load_bearing_slot",
  "red_text_mechanic",
  "squire_separation",
  "parallel_set",
] as const;
export type VetBarrierKind = (typeof VET_BARRIER_KINDS)[number];
export const VetBarrierKindSchema = z.enum(VET_BARRIER_KINDS);

export const VET_ALLOWED_ACTIONS = [
  "verify_in_game",
  "confirm_red_text",
  "choose_parallel_set",
  "supply_build_link",
  "free_spirit_or_quest_fix",
  "fix_resist_or_attr_gap",
  "keep_current_gear",
  "safe_gear_swap",
  "ask_followup_ai",
] as const;
export type VetAllowedAction = (typeof VET_ALLOWED_ACTIONS)[number];
export const VetAllowedActionSchema = z.enum(VET_ALLOWED_ACTIONS);

export const VET_BLOCKED_REASON_CODES = [
  "RED_TEXT_GATE",
  "MISSING_BUILD_LINK",
  "PARALLEL_SET_CHOICE_REQUIRED",
  "LOAD_BEARING_RESIST_BREAK",
  "UNSIMULATED_GUEST_DEGRADE",
  "UNVERIFIED_BUDGET_SUB",
  "PLAYER_BODY_FRAGILE",
] as const;
export type VetBlockedReasonCode = (typeof VET_BLOCKED_REASON_CODES)[number];
export const VetBlockedReasonCodeSchema = z.enum(VET_BLOCKED_REASON_CODES);

export const VetParallelSetVariantSchema = z
  .object({
    index: z.number().int().positive(),
    title: z.string().min(1),
    passiveCount: z.number().int().nonnegative(),
    isActive: z.boolean(),
  })
  .strict();

export type VetParallelSetVariant = z.infer<typeof VetParallelSetVariantSchema>;

export const VetParallelSetsSchema = z
  .object({
    detected: z.boolean(),
    requiresUserChoice: z.boolean(),
    activeIndex: z.number().int().positive().nullable(),
    variants: z.array(VetParallelSetVariantSchema).readonly(),
  })
  .strict();

export type VetParallelSets = z.infer<typeof VetParallelSetsSchema>;

export const VetCompanionSeparationSchema = z
  .object({
    hasSquire: z.boolean(),
    playerEquippedCount: z.number().int().nonnegative(),
    playerMissingCoreSlots: z.array(z.string().min(1)).readonly(),
    squireEquippedCount: z.number().int().nonnegative(),
    squireMissingSlots: z.array(z.string().min(1)).readonly(),
    squireGearExcludedFromPlayerStats: z.boolean(),
    minionDpsState: FourStateNumberSchema,
  })
  .strict();

export type VetCompanionSeparation = z.infer<typeof VetCompanionSeparationSchema>;

export const VetBuildIdentitySchema = z
  .object({
    sourceKind: VetSourceKindSchema,
    sourceLabel: z.string().min(1),
    className: FourStateStringSchema,
    ascendClassName: FourStateStringSchema,
    level: FourStateNumberSchema,
    mainSkill: FourStateStringSchema,
    totalSkillGroups: FourStateNumberSchema,
    enabledSkillGroups: FourStateNumberSchema,
    skillTruncationDetected: z.boolean(),
    isChaosInoculation: FourStateBooleanSchema,
    parallelSets: VetParallelSetsSchema,
    companionSeparation: VetCompanionSeparationSchema,
  })
  .strict();

export type VetBuildIdentity = z.infer<typeof VetBuildIdentitySchema>;

export const VetResistEntrySchema = z
  .object({
    final: FourStateNumberSchema,
    cap: z.number().int(),
    overcap: FourStateNumberSchema,
    isChaosImmune: z.boolean(),
  })
  .strict();

export type VetResistEntry = z.infer<typeof VetResistEntrySchema>;

export const VetAttrDeficitSchema = z
  .object({
    attr: z.enum(["Str", "Dex", "Int"]),
    current: z.number().finite(),
    required: z.number().finite(),
    deficit: z.number().finite(),
  })
  .strict();

export type VetAttrDeficit = z.infer<typeof VetAttrDeficitSchema>;

export const VetPanelSchema = z
  .object({
    life: FourStateNumberSchema,
    energyShield: FourStateNumberSchema,
    mana: FourStateNumberSchema,
    spiritTotal: FourStateNumberSchema,
    spiritUnreserved: FourStateNumberSchema,
    resists: z
      .object({
        fire: VetResistEntrySchema,
        cold: VetResistEntrySchema,
        lightning: VetResistEntrySchema,
        chaos: VetResistEntrySchema,
      })
      .strict(),
    attrDeficits: z.array(VetAttrDeficitSchema).readonly(),
    missingCampaignSpirit: FourStateNumberSchema,
    duplicateFreeSpiritGroups: z.number().int().nonnegative(),
  })
  .strict();

export type VetPanel = z.infer<typeof VetPanelSchema>;

export const VetDehydrationSchema = z
  .object({
    asLoadedDps: FourStateNumberSchema,
    sameEnemySustainedDps: FourStateNumberSchema,
    pinnacleSustainedDps: FourStateNumberSchema,
    asLoadedEhp: FourStateNumberSchema,
    sameEnemySustainedEhp: FourStateNumberSchema,
    pinnacleSustainedEhp: FourStateNumberSchema,
    conditionDependencyDpsRatio: FourStateNumberSchema,
    scenarioDeltaDpsRatio: FourStateNumberSchema,
    conditionDependencyEhpRatio: FourStateNumberSchema,
    scenarioDeltaEhpRatio: FourStateNumberSchema,
  })
  .strict();

export type VetDehydration = z.infer<typeof VetDehydrationSchema>;

export const VetStartupBarrierSchema = z
  .object({
    id: z.string().min(1),
    kind: VetBarrierKindSchema,
    name: z.string().min(1),
    slot: z.string().min(1).exactOptional(),
    dependencyKind: VetDependencyKindSchema,
    evidenceTier: VetEvidenceTierSchema,
    isLineage: z.boolean().exactOptional(),
    timelessSeedDependent: z.boolean().exactOptional(),
    summaryZh: z.string().min(1),
  })
  .strict();

export type VetStartupBarrier = z.infer<typeof VetStartupBarrierSchema>;

export const VetAblationProbeSchema = z
  .object({
    evidenceId: z.string().min(1),
    targetName: z.string().min(1),
    targetKind: z.enum(["item", "gem", "jewel", "slot"]),
    dependencyKind: VetDependencyKindSchema,
    evidenceTier: VetEvidenceTierSchema,
    dpsRetentionPct: FourStateNumberSchema,
    ehpRetentionPct: FourStateNumberSchema,
    breaksHardConstraint: z.boolean(),
    brokenConstraints: z.array(z.string().min(1)).readonly(),
    noteZh: z.string().min(1),
  })
  .strict();

export type VetAblationProbe = z.infer<typeof VetAblationProbeSchema>;

export const VetUnpricedItemSchema = z
  .object({
    slot: z.string().min(1),
    name: z.string().min(1),
    reason: AbsentEpistemicStateSchema,
    noteZh: z.string().min(1),
  })
  .strict();

export type VetUnpricedItem = z.infer<typeof VetUnpricedItemSchema>;

export const VetPricingSchema = z
  .object({
    pricedRange: z
      .object({
        state: FourStateStatusSchema,
        minChaos: z.number().nonnegative().exactOptional(),
        maxChaos: z.number().nonnegative().exactOptional(),
        minDivine: z.number().nonnegative().exactOptional(),
        maxDivine: z.number().nonnegative().exactOptional(),
        currencyLabelZh: z.string().min(1).exactOptional(),
        pricedCount: z.number().int().nonnegative(),
        noteZh: z.string().min(1),
      })
      .strict(),
    unpricedItems: z.array(VetUnpricedItemSchema).readonly(),
    uniqueFloorIsNotTotalBound: z.literal(true),
    budgetTooLowForTarget: z.boolean(),
  })
  .strict();

export type VetPricing = z.infer<typeof VetPricingSchema>;

export const VetRedTextGateSchema = z
  .object({
    active: z.boolean(),
    coreCount: z.number().int().nonnegative(),
    impactfulCount: z.number().int().nonnegative(),
    /** Internal machine identifier ONLY; MUST NEVER be rendered in user-facing cards or nextActions. */
    internalGateKey: z.string().min(1).exactOptional(),
    coreSummariesZh: z.array(z.string().min(1)).readonly(),
  })
  .strict();

export type VetRedTextGate = z.infer<typeof VetRedTextGateSchema>;

export const VetBlockedReasonSchema = z
  .object({
    code: VetBlockedReasonCodeSchema,
    messageZh: z.string().min(1),
    evidenceIds: z.array(z.string().min(1)).min(1).readonly(),
  })
  .strict();

export type VetBlockedReason = z.infer<typeof VetBlockedReasonSchema>;

export const VetNextActionSchema = z
  .object({
    role: z.enum(["primary", "fallback"]),
    actionId: z.string().min(1),
    titleZh: z.string().min(1),
    instructionZh: z.string().min(1),
    evidenceIds: z.array(z.string().min(1)).min(1).readonly(),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).exactOptional(),
  })
  .strict();

export type VetNextAction = z.infer<typeof VetNextActionSchema>;

export const VetPolicySchema = z
  .object({
    allowedActions: z.array(VetAllowedActionSchema).readonly(),
    blockedReasons: z.array(VetBlockedReasonSchema).readonly(),
    nextActions: z.array(VetNextActionSchema).min(1).max(2).readonly(),
  })
  .strict();

export type VetPolicy = z.infer<typeof VetPolicySchema>;

export const VetVerifyInVideoItemSchema = z
  .object({
    evidenceId: z.string().min(1),
    itemZh: z.string().min(1),
    whyZh: z.string().min(1),
  })
  .strict();

export type VetVerifyInVideoItem = z.infer<typeof VetVerifyInVideoItemSchema>;

export const VetMissingEvidenceItemSchema = z
  .object({
    field: z.string().min(1),
    state: AbsentEpistemicStateSchema,
    noteZh: z.string().min(1),
  })
  .strict();

export type VetMissingEvidenceItem = z.infer<typeof VetMissingEvidenceItemSchema>;

export const VetEvidenceEntrySchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum([
      "panel",
      "ablation",
      "barrier",
      "red_text",
      "pricing",
      "trade",
      "video",
      "policy",
    ]),
    labelZh: z.string().min(1),
  })
  .strict();

export type VetEvidenceEntry = z.infer<typeof VetEvidenceEntrySchema>;

export const VetStepDecisionSchema = z
  .object({
    doNow: z.string().min(1),
    whyNow: z.string().min(1),
    doNotDo: z.string().min(1),
    checkMetricAfter: z.string().min(1),
    rollbackStep: z.string().min(1),
    transferableRule: z.string().min(1),
    evidenceLine: z.string().min(1),
    evidenceIds: z.array(z.string().min(1)).min(1).readonly(),
  })
  .strict();

export type VetStepDecision = z.infer<typeof VetStepDecisionSchema>;

export const VetFactsSchema = z
  .object({
    schemaVersion: z.literal(1),
    mode: VetCardModeSchema,
    buildIdentity: VetBuildIdentitySchema,
    panel: VetPanelSchema,
    dehydration: VetDehydrationSchema,
    startupBarriers: z.array(VetStartupBarrierSchema).readonly(),
    ablationProbes: z.array(VetAblationProbeSchema).max(3).readonly(),
    pricing: VetPricingSchema,
    redTextGate: VetRedTextGateSchema,
    policy: VetPolicySchema,
    evidence: z.array(VetEvidenceEntrySchema).readonly(),
    verifyInVideo: z.array(VetVerifyInVideoItemSchema).readonly(),
    missingEvidence: z.array(VetMissingEvidenceItemSchema).readonly(),
    stepDecision: VetStepDecisionSchema.exactOptional(),
  })
  .strict();

export type VetFacts = z.infer<typeof VetFactsSchema>;
