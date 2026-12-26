// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const RedTextModKindSchema = z.enum([
  "unparsed_red_text",
  "unsimulated_mechanic",
  "cookbook_gate",
  "invalid_custom_mod",
  "untranslated_item",
]);
export type RedTextModKind = z.infer<typeof RedTextModKindSchema>;

export const RedTextModTierSchema = z.enum(["core_suspect", "impactful", "low_relevance"]);
export type RedTextModTier = z.infer<typeof RedTextModTierSchema>;

export const RedTextSourceKindSchema = z.enum([
  "ascendancy",
  "keystone",
  "passive_notable",
  "passive_small",
  "unique_item",
  "rare_or_magic_item",
  "jewel",
  "flask_or_charm",
  "custom_mods",
  "skill_loop",
]);
export type RedTextSourceKind = z.infer<typeof RedTextSourceKindSchema>;

export const RedTextParseFailureSchema = z.enum([
  "extra",
  "radius_inner_dropped",
  "unsimulated",
  "invalid_custom_mod",
]);
export type RedTextParseFailure = z.infer<typeof RedTextParseFailureSchema>;

export const RedTextAffectedDimensionSchema = z.enum([
  "dps",
  "ehp",
  "sustain",
  "mechanics",
  "config_error",
]);
export type RedTextAffectedDimension = z.infer<typeof RedTextAffectedDimensionSchema>;

export const RedTextDirectionHintSchema = z.enum([
  "likely_understated",
  "likely_overstated",
  "uncertain",
]);
export type RedTextDirectionHint = z.infer<typeof RedTextDirectionHintSchema>;

export interface RedTextNativeConfigHint {
  readonly var: string;
  readonly label: string;
  readonly type: string;
  readonly note: string;
}

export const RedTextNativeConfigHintSchema = z
  .object({
    var: z.string().min(1),
    label: z.string().min(1),
    type: z.string().min(1),
    note: z.string().min(1),
  })
  .strict();

export interface RedTextModEntry {
  readonly kind: RedTextModKind;
  readonly tier: RedTextModTier;
  readonly sourceKind: RedTextSourceKind;
  readonly slot?: string;
  readonly nodeId?: number;
  readonly sourceName: string;
  readonly sourceNameZh?: string;
  readonly weaponSet?: 1 | 2 | 3 | null;
  readonly inWeaponSetActive?: boolean;
  readonly line: string;
  readonly lines?: readonly string[];
  readonly untranslatedLineCount?: number;
  readonly suspectedAffectedStats?: readonly string[];
  readonly parseFailure?: RedTextParseFailure;
  readonly extraFragment?: string;
  readonly demotedFromCore?: boolean;
  readonly affectedDimensions: readonly RedTextAffectedDimension[];
  readonly directionHint: RedTextDirectionHint;
  readonly impactSummary: string;
  readonly cookbookSlug?: string;
  readonly gateQuestion?: string;
  readonly gateQuestionZh?: string;
  readonly nativeConfigHints?: readonly RedTextNativeConfigHint[];
}

export const RedTextModEntrySchema = z
  .object({
    kind: RedTextModKindSchema,
    tier: RedTextModTierSchema,
    sourceKind: RedTextSourceKindSchema,
    slot: z.string().min(1).exactOptional(),
    nodeId: z.number().int().positive().exactOptional(),
    sourceName: z.string().min(1),
    sourceNameZh: z.string().min(1).exactOptional(),
    weaponSet: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .nullable()
      .exactOptional(),
    inWeaponSetActive: z.boolean().exactOptional(),
    line: z.string().min(1),
    lines: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
    untranslatedLineCount: z.number().int().positive().exactOptional(),
    suspectedAffectedStats: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
    parseFailure: RedTextParseFailureSchema.exactOptional(),
    extraFragment: z.string().min(1).exactOptional(),
    demotedFromCore: z.boolean().exactOptional(),
    affectedDimensions: z.array(RedTextAffectedDimensionSchema).min(1).readonly(),
    directionHint: RedTextDirectionHintSchema,
    impactSummary: z.string().min(1),
    cookbookSlug: z.string().min(1).exactOptional(),
    gateQuestion: z.string().min(1).exactOptional(),
    gateQuestionZh: z.string().min(1).exactOptional(),
    nativeConfigHints: z.array(RedTextNativeConfigHintSchema).min(1).readonly().exactOptional(),
  })
  .strict();

export const RedTextGateStateSchema = z.enum(["CLEAR", "BLOCKED", "ACKNOWLEDGED", "AUTONOMOUS"]);
export type RedTextGateState = z.infer<typeof RedTextGateStateSchema>;

export interface RedTextGateCoreItem {
  readonly sourceKind: RedTextSourceKind;
  readonly slot?: string;
  readonly sourceName: string;
  readonly sourceNameZh?: string;
  readonly line: string;
  readonly impactSummary: string;
}

export const RedTextGateCoreItemSchema = z
  .object({
    sourceKind: RedTextSourceKindSchema,
    slot: z.string().min(1).exactOptional(),
    sourceName: z.string().min(1),
    sourceNameZh: z.string().min(1).exactOptional(),
    line: z.string().min(1),
    impactSummary: z.string().min(1),
  })
  .strict();

export interface RedTextGateSummary {
  readonly required: boolean;
  readonly coreCount: number;
  readonly gateKey: string | null;
  readonly state?: RedTextGateState;
  readonly acknowledged?: boolean;
  readonly autonomous?: boolean;
  readonly bannerFolded?: boolean;
  readonly coreSuspects?: readonly RedTextGateCoreItem[];
}

export const RedTextGateSummarySchema = z
  .object({
    required: z.boolean(),
    coreCount: z.number().int().nonnegative(),
    gateKey: z.string().min(1).nullable(),
    state: RedTextGateStateSchema.exactOptional(),
    acknowledged: z.boolean().exactOptional(),
    autonomous: z.boolean().exactOptional(),
    bannerFolded: z.boolean().exactOptional(),
    coreSuspects: z.array(RedTextGateCoreItemSchema).readonly().exactOptional(),
  })
  .strict();

export interface RedTextFilteredByRule {
  readonly qol: number;
  readonly comment: number;
  readonly zero: number;
  readonly duplicate: number;
  readonly comboConsumed: number;
}

export const RedTextFilteredByRuleSchema = z
  .object({
    qol: z.number().int().nonnegative(),
    comment: z.number().int().nonnegative(),
    zero: z.number().int().nonnegative(),
    duplicate: z.number().int().nonnegative(),
    comboConsumed: z.number().int().nonnegative(),
  })
  .strict();

export interface UnsupportedModsAudit {
  readonly totalRawCount: number;
  readonly filteredLowNoiseCount: number;
  readonly filteredByRule: RedTextFilteredByRule;
  readonly lowRelevanceCount: number;
  readonly coreSuspects: readonly RedTextModEntry[];
  readonly impactful: readonly RedTextModEntry[];
  readonly lowRelevance?: readonly RedTextModEntry[];
  readonly truncatedCount?: number;
  readonly gate: RedTextGateSummary;
  readonly confirmPrompts: readonly string[];
  readonly guardrailNotice: string;
}

export const UnsupportedModsAuditSchema = z
  .object({
    totalRawCount: z.number().int().nonnegative(),
    filteredLowNoiseCount: z.number().int().nonnegative(),
    filteredByRule: RedTextFilteredByRuleSchema,
    lowRelevanceCount: z.number().int().nonnegative(),
    coreSuspects: z.array(RedTextModEntrySchema).readonly(),
    impactful: z.array(RedTextModEntrySchema).readonly(),
    lowRelevance: z.array(RedTextModEntrySchema).readonly().exactOptional(),
    truncatedCount: z.number().int().nonnegative().exactOptional(),
    gate: RedTextGateSummarySchema,
    confirmPrompts: z.array(z.string().min(1)).readonly(),
    guardrailNotice: z.string().min(1),
  })
  .strict();
