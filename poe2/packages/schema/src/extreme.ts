// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { EXTREME_EXPERIMENTAL_WARNING_EN, EXTREME_EXPERIMENTAL_WARNING_ZH } from "./constants.js";
import { RedTextGateSummarySchema } from "./red_text.js";
import { Trade2AuthTierSchema, Trade2RealmSchema } from "./trade.js";

export const EXTREME_SCHEMA_VERSION = "1.0" as const;
export { EXTREME_EXPERIMENTAL_WARNING_EN, EXTREME_EXPERIMENTAL_WARNING_ZH };

export const EXTREME_PROFILES = ["budget", "balanced", "endgame", "boss", "all"] as const;
export const ExtremeProfileSchema = z.enum(EXTREME_PROFILES);
export type ExtremeProfile = z.infer<typeof ExtremeProfileSchema>;

export const EXTREME_TIERS = ["budget", "balanced", "endgame", "boss"] as const;
export const ExtremeTierNameSchema = z.enum(EXTREME_TIERS);
export type ExtremeTierName = z.infer<typeof ExtremeTierNameSchema>;

export const EXTREME_EXPORT_FORMATS = ["code", "build", "poe2db"] as const;
export const ExtremeExportFormatSchema = z.enum(EXTREME_EXPORT_FORMATS);
export type ExtremeExportFormat = z.infer<typeof ExtremeExportFormatSchema>;

export const ExtremeTradeLinkSchema = z
  .object({
    url: z.string().min(1),
    realm: Trade2RealmSchema,
    league: z.string().min(1),
    securableLocked: z.literal(true),
    offline: z.literal(true),
  })
  .strict();
export type ExtremeTradeLink = z.infer<typeof ExtremeTradeLinkSchema>;

export const ExtremeProtectedSlotSkipSchema = z
  .object({
    slot: z.string().min(1),
    itemName: z.string(),
    reasons: z.array(z.string().min(1)).min(1).readonly(),
  })
  .strict();
export type ExtremeProtectedSlotSkip = z.infer<typeof ExtremeProtectedSlotSkipSchema>;

export const ExtremeTierExportArtifactSchema = z
  .object({
    tier: ExtremeTierNameSchema,
    code: z.string().min(1).exactOptional(),
    codePath: z.string().min(1).exactOptional(),
    codeBytes: z.number().int().nonnegative().exactOptional(),
    buildFilename: z.string().min(1).exactOptional(),
    buildPath: z.string().min(1).exactOptional(),
    buildBytes: z.number().int().nonnegative().exactOptional(),
    buildJson: z.string().min(1).exactOptional(),
    poe2dbUrl: z.string().min(1).exactOptional(),
    poe2dbId: z.string().min(1).exactOptional(),
    sha256: z.string().min(1).exactOptional(),
    truncated: z.boolean().exactOptional(),
    hint: z.string().min(1).exactOptional(),
    warnings: z.array(z.string()).readonly().exactOptional(),
  })
  .strict();
export type ExtremeTierExportArtifact = z.infer<typeof ExtremeTierExportArtifactSchema>;

export const ExtremeAppliedResultSchema = z
  .object({
    tier: ExtremeTierNameSchema,
    slot: z.string().min(1),
    sha256: z.string().min(1),
  })
  .strict();
export type ExtremeAppliedResult = z.infer<typeof ExtremeAppliedResultSchema>;

export const EXTREME_VETO_GATE_IDS = [
  "G1_ILLUSION",
  "G2_TAG_LOCK",
  "G3_LEGALITY",
  "G4_CLIFF",
  "G5_AFFINITY",
  "G6_COST_REALISM",
  "G7_TRUE_DPS",
] as const;
export const ExtremeVetoGateIdSchema = z.enum(EXTREME_VETO_GATE_IDS);
export type ExtremeVetoGateId = z.infer<typeof ExtremeVetoGateIdSchema>;

export const EXTREME_CANDIDATE_KINDS = [
  "support",
  "rune",
  "item",
  "tree",
  "jewel",
  "instill",
  "config",
] as const;
export const ExtremeCandidateKindSchema = z.enum(EXTREME_CANDIDATE_KINDS);
export type ExtremeCandidateKind = z.infer<typeof ExtremeCandidateKindSchema>;

export const ExtremeInjectAllocateSpecSchema = z
  .object({
    slot: z.string().min(1),
    allocates: z.array(z.string().min(1)).min(1).readonly(),
  })
  .strict();
export type ExtremeInjectAllocateSpec = z.infer<typeof ExtremeInjectAllocateSpecSchema>;

export const ExtremeUserOverridesSchema = z
  .object({
    confirmedAffinities: z.array(z.string().min(1)).readonly().exactOptional(),
    sustainConfirmed: z.boolean().exactOptional(),
    replacedDesecratedSlots: z.array(z.string().min(1)).readonly().exactOptional(),
    bypassVetoIds: z.array(z.string().min(1)).readonly().exactOptional(),
    notes: z.string().exactOptional(),
  })
  .strict();
export type ExtremeUserOverrides = z.infer<typeof ExtremeUserOverridesSchema>;

export const ExtremeCloneRemovalDeltaSchema = z
  .object({
    groupIndex: z.number().int().positive(),
    label: z.string(),
    reason: z.enum(["synthetic_supports_clone", "removed_flag"]),
    dpsDeltaPct: z.number().finite().exactOptional(),
    ehpDeltaPct: z.number().finite().exactOptional(),
    suspectedFalseActivation: z.string().exactOptional(),
  })
  .strict();
export type ExtremeCloneRemovalDelta = z.infer<typeof ExtremeCloneRemovalDeltaSchema>;

export const ExtremeMissingUniqueMetadataSchema = z
  .object({
    slot: z.string(),
    itemName: z.string(),
    missingField: z.string(),
    injected: z.boolean(),
    injectedValues: z.array(z.string()).readonly().exactOptional(),
  })
  .strict();
export type ExtremeMissingUniqueMetadata = z.infer<typeof ExtremeMissingUniqueMetadataSchema>;

export const ExtremeHygieneReportSchema = z
  .object({
    sourceSlot: z.string(),
    sourceSha256Before: z.string().min(1),
    sourceSha256After: z.string().min(1),
    sourceUnmodified: z.boolean(),
    cloneGroupsDetected: z.number().int().nonnegative(),
    cloneGroupsRemoved: z.number().int().nonnegative(),
    cloneRemovalDeltas: z.array(ExtremeCloneRemovalDeltaSchema).readonly(),
    customModifierBlocks: z.array(z.string()).readonly(),
    missingUniqueMetadata: z.array(ExtremeMissingUniqueMetadataSchema).readonly(),
    injectedAllocates: z.array(ExtremeInjectAllocateSpecSchema).readonly(),
    preservedRawTags: z.array(z.string()).readonly(),
    ascendancyLocks: z.array(z.string()).readonly(),
    poolExclusions: z.array(z.string()).readonly(),
    warnings: z.array(z.string()).readonly(),
  })
  .strict();
export type ExtremeHygieneReport = z.infer<typeof ExtremeHygieneReportSchema>;

export const ExtremeSkillLevelSourceSchema = z
  .object({
    source: z.string(),
    delta: z.number().int(),
  })
  .strict();
export type ExtremeSkillLevelSource = z.infer<typeof ExtremeSkillLevelSourceSchema>;

export const ExtremeTriggerModelSchema = z
  .object({
    kind: z.enum(["standard", "trigger", "interval_duration_cap"]),
    skillName: z.string(),
    triggerSkillName: z.string().exactOptional(),
    avgHit: z.number().finite(),
    rawPanelDps: z.number().finite(),
    modeledRealDps: z.number().finite(),
    triggerAps: z.number().finite().exactOptional(),
    minUseTimeSec: z.number().finite().exactOptional(),
    effectiveTriggerRate: z.number().finite().exactOptional(),
    hitsPerTrigger: z.number().finite().exactOptional(),
    effectiveSkillLevel: z.number().int().exactOptional(),
    skillLevelCap: z.number().int().exactOptional(),
    skillLevelBreakdown: z.array(ExtremeSkillLevelSourceSchema).readonly().exactOptional(),
    durationSec: z.number().finite().exactOptional(),
    spawnIntervalSec: z.number().finite().exactOptional(),
    activeLimit: z.number().int().exactOptional(),
    avgActiveCount: z.number().finite().exactOptional(),
    cdrPct: z.number().finite().exactOptional(),
    hasTemporalisFixedCdOnly: z.boolean().exactOptional(),
    cappedByMinUseTime: z.boolean(),
    notes: z.array(z.string()).readonly(),
  })
  .strict();
export type ExtremeTriggerModel = z.infer<typeof ExtremeTriggerModelSchema>;

export const ExtremeEngineMissingGemSchema = z
  .object({
    gemName: z.string(),
    groupIndex: z.number().int().positive().exactOptional(),
    role: z.enum(["active", "support"]),
    fallbackPlaceholder: z.string(),
    reason: z.string(),
  })
  .strict();
export type ExtremeEngineMissingGem = z.infer<typeof ExtremeEngineMissingGemSchema>;

export const ExtremeShadowConfigSpecSchema = z
  .object({
    name: z.enum(["SHADOW_SUBZERO_RES", "SHADOW_BOSS", "SHADOW_CLEAR"]),
    label: z.string(),
    configOverrides: z.record(z.string(), z.union([z.boolean(), z.number().finite(), z.string()])),
    reason: z.string(),
    applied: z.boolean(),
  })
  .strict();
export type ExtremeShadowConfigSpec = z.infer<typeof ExtremeShadowConfigSpecSchema>;

export const ExtremeVetoEntrySchema = z
  .object({
    candidateId: z.string(),
    candidateLabel: z.string(),
    kind: ExtremeCandidateKindSchema,
    gateId: ExtremeVetoGateIdSchema,
    verdict: z.enum(["VETOED", "OVERRIDDEN", "NEEDS_IN_GAME_CHECK"]),
    reason: z.string(),
    metricDeltaPct: z.number().finite().exactOptional(),
    overriddenByUser: z.boolean().exactOptional(),
    overrideSource: z.string().exactOptional(),
  })
  .strict();
export type ExtremeVetoEntry = z.infer<typeof ExtremeVetoEntrySchema>;

export const ExtremeFeelTradeoffAdvisorySchema = z
  .object({
    dimension: z.enum(["aoe", "projectile_speed", "aoe_and_projectile_speed"]),
    direction: z.enum(["loss", "gain"]),
    recommendedProfile: z.enum(["boss", "balanced"]),
    incomingSupport: z.string(),
    replacedSupport: z.string().exactOptional(),
    summary: z.string(),
  })
  .strict();
export type ExtremeFeelTradeoffAdvisory = z.infer<typeof ExtremeFeelTradeoffAdvisorySchema>;

export const ExtremeCandidateResultSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    kind: ExtremeCandidateKindSchema,
    tierHint: ExtremeTierNameSchema,
    slot: z.string().exactOptional(),
    replaceSupportName: z.string().exactOptional(),
    targetSupportIndex: z.number().int().positive().exactOptional(),
    deltaDpsPct: z.number().finite(),
    deltaEhpPct: z.number().finite(),
    trueDpsDeltaPct: z.number().finite().exactOptional(),
    estimatedCostDiv: z.number().finite().nonnegative().exactOptional(),
    verdict: z.enum(["SURVIVED", "VETOED", "NEEDS_IN_GAME_CHECK"]),
    shadowDeltas: z.record(z.string(), z.number().finite()).exactOptional(),
    feelTradeoff: ExtremeFeelTradeoffAdvisorySchema.exactOptional(),
    tradeLink: ExtremeTradeLinkSchema.exactOptional(),
    notes: z.array(z.string()).readonly().exactOptional(),
  })
  .strict();
export type ExtremeCandidateResult = z.infer<typeof ExtremeCandidateResultSchema>;

export const ExtremeTierResultSchema = z
  .object({
    tier: ExtremeTierNameSchema,
    budgetDivCap: z.number().finite().nonnegative().exactOptional(),
    selectedCandidates: z.array(ExtremeCandidateResultSchema).readonly(),
    stackedDeltaDpsPct: z.number().finite(),
    stackedDeltaEhpPct: z.number().finite(),
    hardFloorsMet: z.boolean(),
    cliffRemediationNotes: z.array(z.string()).readonly(),
    exportXmlPath: z.string().exactOptional(),
    roundCount: z.number().int().nonnegative(),
    converged: z.boolean(),
  })
  .strict();
export type ExtremeTierResult = z.infer<typeof ExtremeTierResultSchema>;

export const ExtremeNonLinearOverlaySchema = z
  .object({
    mechanic: z.string(),
    source: z.string(),
    status: z.enum(["UNSIMULATED", "NON_LINEAR", "CONDITIONAL"]),
    reason: z.string(),
    directionHint: z.string(),
  })
  .strict();
export type ExtremeNonLinearOverlay = z.infer<typeof ExtremeNonLinearOverlaySchema>;

export const ExtremeExportPlaceholderSchema = z
  .object({
    originalGemName: z.string(),
    placeholderGemName: z.string(),
    groupIndex: z.number().int().positive().exactOptional(),
    note: z.string(),
  })
  .strict();
export type ExtremeExportPlaceholder = z.infer<typeof ExtremeExportPlaceholderSchema>;

export const ExtremeInGameCheckSchema = z
  .object({
    id: z.string(),
    category: z.enum([
      "zero_dps_skill",
      "unsimulated_mechanic",
      "conditional_uptime",
      "missing_metadata",
      "zone_swap_bug",
      "sustain_check",
      "skill_variant_mismatch",
      "orphan_support_group",
    ]),
    target: z.string(),
    reason: z.string(),
    actionRequired: z.string(),
  })
  .strict();
export type ExtremeInGameCheck = z.infer<typeof ExtremeInGameCheckSchema>;

export const ExtremeConvergenceSchema = z
  .object({
    roundsExecuted: z.number().int().nonnegative(),
    maxRounds: z.number().int().positive(),
    elapsedSeconds: z.number().finite().nonnegative(),
    maxSeconds: z.number().finite().positive(),
    stoppedReason: z.enum([
      "converged",
      "max_rounds",
      "max_seconds",
      "no_candidates",
      "gate_blocked",
    ]),
    finalMarginalGainPct: z.number().finite(),
  })
  .strict();
export type ExtremeConvergence = z.infer<typeof ExtremeConvergenceSchema>;

export const ExtremePriceSnapshotSchema = z
  .object({
    enabled: z.literal(false),
    statusOption: z.literal("securable"),
    priceSnapshotAt: z.string(),
    realm: Trade2RealmSchema.exactOptional(),
    league: z.string().exactOptional(),
    authTier: Trade2AuthTierSchema.exactOptional(),
    note: z.string().exactOptional(),
  })
  .strict();
export type ExtremePriceSnapshot = z.infer<typeof ExtremePriceSnapshotSchema>;

export const ExtremeBaselineSnapshotSchema = z
  .object({
    dps: z.number().finite(),
    ehp: z.number().finite(),
    life: z.number().finite(),
    lifeUnreserved: z.number().finite().exactOptional(),
    energyShield: z.number().finite(),
    mana: z.number().finite(),
    manaUnreserved: z.number().finite().exactOptional(),
    manaRegenRecovery: z.number().finite().exactOptional(),
    manaRecoup: z.number().finite().exactOptional(),
    mindOverMatterPct: z.number().finite().exactOptional(),
    spiritUnreserved: z.number().finite(),
    hardFloorsMet: z.boolean(),
    className: z.string(),
    ascendClassName: z.string(),
    level: z.number().int().nonnegative(),
    selectedMainSocketGroup: z.number().int().positive().exactOptional(),
    originalMainSocketGroup: z.number().int().positive().exactOptional(),
    mainSocketGroupCalibrated: z.boolean().exactOptional(),
    originalMainSkillName: z.string().exactOptional(),
    selectedMainSkillName: z.string().exactOptional(),
    maxWeaponSets: z.union([z.literal(2), z.literal(3)]),
    lockedBridgeNodeIds: z.array(z.number().int().positive()).readonly(),
    buildProfileTags: z.array(z.string()).readonly(),
    verisiumAnvilAlerts: z.array(z.string()).readonly(),
  })
  .strict();
export type ExtremeBaselineSnapshot = z.infer<typeof ExtremeBaselineSnapshotSchema>;

export const ExtremeArtifactsSchema = z
  .object({
    outDir: z.string(),
    baseXmlPath: z.string(),
    candidateXmlPaths: z.record(z.string(), z.string()),
    vetoLedgerPath: z.string(),
    replayLogPath: z.string(),
  })
  .strict();
export type ExtremeArtifacts = z.infer<typeof ExtremeArtifactsSchema>;

export const ExtremeOutputSchema = z
  .object({
    ok: z.literal(true),
    game: z.literal("poe2"),
    schemaVersion: z.literal(EXTREME_SCHEMA_VERSION),
    mode: z.literal("extreme"),
    experimental: z.literal(true),
    experimentalWarning: z.string(),
    experimentalWarningZh: z.string(),
    targetSlot: z.string(),
    profile: ExtremeProfileSchema,
    gate: RedTextGateSummarySchema,
    hygiene: ExtremeHygieneReportSchema,
    triggerModel: ExtremeTriggerModelSchema,
    engineMissingGems: z.array(ExtremeEngineMissingGemSchema).readonly(),
    shadowConfigs: z.array(ExtremeShadowConfigSpecSchema).readonly(),
    baseline: ExtremeBaselineSnapshotSchema,
    tiers: z.array(ExtremeTierResultSchema).readonly(),
    vetoLedger: z.array(ExtremeVetoEntrySchema).readonly(),
    nonLinearOverlays: z.array(ExtremeNonLinearOverlaySchema).readonly(),
    exportPlaceholders: z.array(ExtremeExportPlaceholderSchema).readonly(),
    inGameChecks: z.array(ExtremeInGameCheckSchema).readonly(),
    convergence: ExtremeConvergenceSchema,
    priceSnapshot: ExtremePriceSnapshotSchema,
    protectedSlotsSkipped: z.array(ExtremeProtectedSlotSkipSchema).readonly().exactOptional(),
    tierExports: z.array(ExtremeTierExportArtifactSchema).readonly().exactOptional(),
    applied: ExtremeAppliedResultSchema.nullable().exactOptional(),
    userOverrides: ExtremeUserOverridesSchema.exactOptional(),
    artifacts: ExtremeArtifactsSchema.exactOptional(),
    warnings: z.array(z.string()).readonly(),
  })
  .strict();
export type ExtremeOutput = z.infer<typeof ExtremeOutputSchema>;
