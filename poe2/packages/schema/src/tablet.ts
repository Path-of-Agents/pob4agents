// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { GameIdSchema } from "./envelope.js";
import { Trade2PriceResultSchema, Trade2QueryBodySchema, Trade2RealmSchema } from "./trade.js";

export const TabletStrategySchema = z.enum([
  "breach",
  "ritual",
  "abyss",
  "delirium",
  "expedition",
  "boss",
  "temple",
  "xp",
  "safe",
]);
export type TabletStrategy = z.infer<typeof TabletStrategySchema>;

export const TabletBudgetSchema = z.enum(["starter", "mid", "endgame"]);
export type TabletBudget = z.infer<typeof TabletBudgetSchema>;

export const TabletVerdictSchema = z.enum([
  "KEEP_OR_SELL",
  "UPGRADE_CANDIDATE",
  "LOW_VALUE",
  "RUN_TO_DRAIN",
]);
export type TabletVerdict = z.infer<typeof TabletVerdictSchema>;

export const BuildAmplifierWarningCodeSchema = z.enum([
  "RANDOM_MODS_BRICK_RISK",
  "CI_MECHANICAL_CONFLICT",
  "EXPEDITION_IMMUNITY_RISK",
  "BOSS_DOUBLE_MOD_COMBO",
  "XP_UNSAFE_AMPLIFIERS",
]);
export type BuildAmplifierWarningCode = z.infer<typeof BuildAmplifierWarningCodeSchema>;

export const BuildAmplifierWarningSchema = z.object({
  code: BuildAmplifierWarningCodeSchema,
  severity: z.enum(["critical", "warning"]),
  message: z.string().min(1),
});
export type BuildAmplifierWarning = z.infer<typeof BuildAmplifierWarningSchema>;

export const CandidateStatSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
});
export type CandidateStat = z.infer<typeof CandidateStatSchema>;

export const TabletPlanInputSchema = z.object({
  strategy: TabletStrategySchema,
  realm: Trade2RealmSchema.default("intl"),
  waystoneMods: z.number().int().min(0).max(12).default(6),
  slots: z.number().int().min(1).max(6).optional(),
  budget: TabletBudgetSchema.default("mid"),
  unique: z.string().min(1).optional(),
  minUses: z.number().int().min(1).max(10).optional(),
  offline: z.boolean().optional(),
});
export type TabletPlanInput = z.infer<typeof TabletPlanInputSchema>;

export const TabletPlanOutputSchema = z.object({
  ok: z.literal(true),
  game: GameIdSchema,
  realm: Trade2RealmSchema,
  league: z.string().min(1),
  strategy: TabletStrategySchema,
  budget: TabletBudgetSchema,
  waystoneMods: z.number().int().nonnegative(),
  unlockedSlots: z.number().int().min(1).max(6),
  canonicalBase: z.string().min(1).nullable(),
  localizedBase: z.string().min(1).nullable().optional(),
  uniqueName: z.string().min(1).nullable().optional(),
  minUsesApplied: z.number().int().min(1).max(10),
  queryPayload: Trade2QueryBodySchema,
  tradeUrl: z.string().min(1),
  fallbackApplied: z.boolean(),
  driftWarnings: z.array(z.string()),
  candidateStats: z.array(CandidateStatSchema),
  buildWarnings: z.array(BuildAmplifierWarningSchema).optional(),
  mapHints: z.array(z.string()).optional(),
});
export type TabletPlanOutput = z.infer<typeof TabletPlanOutputSchema>;

export const OpenSlotsSchema = z.object({
  openPrefix: z.number().int().nonnegative(),
  openSuffix: z.number().int().nonnegative(),
});
export type OpenSlots = z.infer<typeof OpenSlotsSchema>;

export const ReverseRollAuditSchema = z.object({
  applies: z.boolean(),
  uniqueName: z.string().min(1).optional(),
  value: z.number().finite().optional(),
  assessment: z.enum(["favorable", "neutral", "unfavorable"]).or(z.string().min(1)).optional(),
  note: z.string().min(1).optional(),
});
export type ReverseRollAudit = z.infer<typeof ReverseRollAuditSchema>;

export const TabletInspectOutputSchema = z.object({
  ok: z.literal(true),
  game: GameIdSchema,
  realm: Trade2RealmSchema,
  canonicalBase: z.string().min(1),
  baseType: z.string().min(1),
  rarity: z.enum(["Normal", "Magic", "Rare", "Unique"]),
  uniqueName: z.string().min(1).nullable(),
  usesRemaining: z.number().int().min(0).max(10),
  maxUses: z.number().int().min(1).max(10),
  corrupted: z.boolean(),
  prefixCount: z.number().int().nonnegative(),
  suffixCount: z.number().int().nonnegative(),
  openSlots: OpenSlotsSchema,
  unclassifiedModCount: z.number().int().nonnegative().optional(),
  overflowModCount: z.number().int().nonnegative().optional(),
  warnings: z.array(z.string()).optional(),
  verdict: TabletVerdictSchema,
  synergyTags: z.array(z.string()),
  reverseRollAudit: ReverseRollAuditSchema.optional(),
  weightDisclosure: z.string().optional(),
  price: Trade2PriceResultSchema.optional(),
  tradeUrl: z.string().min(1).optional(),
});
export type TabletInspectOutput = z.infer<typeof TabletInspectOutputSchema>;

export const RegexNumericFiltersSchema = z.object({
  minQuant: z.number().int().nonnegative().nullable().optional(),
  minQuantRegex: z.string().optional(),
  minPack: z.number().int().nonnegative().nullable().optional(),
  minPackRegex: z.string().optional(),
});
export type RegexNumericFilters = z.infer<typeof RegexNumericFiltersSchema>;

export const TabletRegexOutputSchema = z.object({
  ok: z.literal(true),
  game: GameIdSchema,
  realm: Trade2RealmSchema,
  strategy: TabletStrategySchema,
  regex: z.string(),
  charCount: z.number().int().min(0).max(50),
  maxChars: z.literal(50),
  coveredTargets: z.array(z.string()),
  omittedTargets: z.array(z.string()),
  truncated: z.boolean(),
});
export type TabletRegexOutput = z.infer<typeof TabletRegexOutputSchema>;

export const WaystoneRegexOutputSchema = z.object({
  ok: z.literal(true),
  game: GameIdSchema,
  realm: Trade2RealmSchema,
  regex: z.string(),
  charCount: z.number().int().min(0).max(50),
  maxChars: z.literal(50),
  coveredTargets: z.array(z.string()),
  omittedTargets: z.array(z.string()),
  truncated: z.boolean(),
  numericFilters: RegexNumericFiltersSchema.optional(),
});
export type WaystoneRegexOutput = z.infer<typeof WaystoneRegexOutputSchema>;
