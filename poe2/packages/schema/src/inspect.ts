// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { WhatIfMetricDeltaSchema } from "./craft.js";
import { GameIdSchema } from "./envelope.js";
import { RedTextGateSummarySchema } from "./red_text.js";

export const AllocatedTreeNotableKindSchema = z.enum(["ascendancy_notable", "keystone"]);
export type AllocatedTreeNotableKind = z.infer<typeof AllocatedTreeNotableKindSchema>;

export interface AllocatedTreeNotableEntry {
  readonly nodeId: number;
  readonly kind: AllocatedTreeNotableKind;
  readonly name: string;
  readonly nameZh?: string;
  readonly ascendancyName?: string;
  readonly ascendancyNameZh?: string;
  readonly stats: readonly string[];
  readonly statsZh?: readonly string[];
}

export const AllocatedTreeNotableEntrySchema = z
  .object({
    nodeId: z.number().int().nonnegative(),
    kind: AllocatedTreeNotableKindSchema,
    name: z.string().min(1),
    nameZh: z.string().min(1).exactOptional(),
    ascendancyName: z.string().min(1).exactOptional(),
    ascendancyNameZh: z.string().min(1).exactOptional(),
    stats: z.array(z.string().min(1)).readonly(),
    statsZh: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
  })
  .strict();

export interface SkillInherentQualityStat {
  readonly stat: string;
  readonly label: string;
  readonly valuePerQuality: number;
  readonly totalAtGemQuality: number;
  readonly totalAtEffectiveQuality?: number;
  readonly source: "skill_inherent_quality";
}

export const SkillInherentQualityStatSchema = z
  .object({
    stat: z.string().min(1),
    label: z.string().min(1),
    valuePerQuality: z.number().finite(),
    totalAtGemQuality: z.number().finite(),
    totalAtEffectiveQuality: z.number().finite().exactOptional(),
    source: z.literal("skill_inherent_quality"),
  })
  .strict();

export type SkillGemlingAltQualityStat =
  | {
      readonly stat: string;
      readonly label: string;
      readonly valuePerQuality: number;
      readonly totalAtGemQuality: number;
      readonly totalAtEffectiveQuality?: number;
      readonly active: true;
      readonly source: "ascendancy_gemling_alt_quality";
    }
  | {
      readonly stat: string;
      readonly label: string;
      readonly valuePerQuality: number;
      readonly totalAtGemQuality: 0;
      readonly active: false;
      readonly source: "ascendancy_gemling_alt_quality";
    };

const SkillGemlingAltQualityBaseFields = {
  stat: z.string().min(1),
  label: z.string().min(1),
  valuePerQuality: z.number().finite(),
  source: z.literal("ascendancy_gemling_alt_quality"),
};

export const SkillGemlingAltQualityStatSchema = z.discriminatedUnion("active", [
  z
    .object({
      ...SkillGemlingAltQualityBaseFields,
      active: z.literal(true),
      totalAtGemQuality: z.number().finite(),
      totalAtEffectiveQuality: z.number().finite().exactOptional(),
    })
    .strict(),
  z
    .object({
      ...SkillGemlingAltQualityBaseFields,
      active: z.literal(false),
      totalAtGemQuality: z.literal(0),
    })
    .strict(),
]);

export interface SkillStatSetOption {
  readonly index: number;
  readonly label: string;
}

export const SkillStatSetOptionSchema = z
  .object({
    index: z.number().int().positive(),
    label: z.string().min(1),
  })
  .strict();

export interface BridgeListSkillsGemMeta {
  readonly effectiveQuality?: number;
  readonly statSetIndex?: number;
  readonly statSetLabel?: string;
  readonly statSetCount?: number;
  readonly availableStatSets?: readonly SkillStatSetOption[];
}

export const BridgeListSkillsGemMetaSchema = z.object({
  effectiveQuality: z.number().int().nonnegative().exactOptional(),
  statSetIndex: z.number().int().positive().exactOptional(),
  statSetLabel: z.string().min(1).exactOptional(),
  statSetCount: z.number().int().positive().exactOptional(),
  availableStatSets: z.array(SkillStatSetOptionSchema).min(2).readonly().exactOptional(),
});

export interface BridgeListSkillsMeta {
  readonly useAltGemQualityStats?: boolean;
}

export const BridgeListSkillsMetaSchema = z.object({
  useAltGemQualityStats: z.boolean().exactOptional(),
});

export interface ActiveSkillDetail {
  readonly groupIndex: number;
  readonly gemIndex: number;
  readonly isMainGroup: boolean;
  readonly name: string;
  readonly nameZh?: string;
  readonly skillId?: string;
  readonly gemId?: string;
  readonly level: number;
  readonly gemQuality: number;
  readonly effectiveQuality?: number;
  readonly statSetIndex?: number;
  readonly statSetLabel?: string;
  readonly statSetCount?: number;
  readonly availableStatSets?: readonly SkillStatSetOption[];
  readonly description?: string;
  readonly castTime?: number;
  readonly critChance?: number;
  readonly attackSpeedMultiplier?: number;
  readonly baseMultiplier?: number;
  readonly manaCost?: number;
  readonly spiritReservation?: number;
  readonly cooldown?: number;
  readonly skillTypes?: readonly string[];
  readonly inherentQualityStats: readonly SkillInherentQualityStat[];
  readonly gemlingAltQualityStats: readonly SkillGemlingAltQualityStat[];
  readonly qualitySourceNote: string;
  readonly externalQualitySources?: readonly string[];
}

export const ActiveSkillDetailSchema = z
  .object({
    groupIndex: z.number().int().positive(),
    gemIndex: z.number().int().positive(),
    isMainGroup: z.boolean(),
    name: z.string().min(1),
    nameZh: z.string().min(1).exactOptional(),
    skillId: z.string().min(1).exactOptional(),
    gemId: z.string().min(1).exactOptional(),
    level: z.number().int().nonnegative(),
    gemQuality: z.number().int().nonnegative(),
    effectiveQuality: z.number().int().nonnegative().exactOptional(),
    statSetIndex: z.number().int().positive().exactOptional(),
    statSetLabel: z.string().min(1).exactOptional(),
    statSetCount: z.number().int().positive().exactOptional(),
    availableStatSets: z.array(SkillStatSetOptionSchema).min(2).readonly().exactOptional(),
    description: z.string().min(1).exactOptional(),
    castTime: z.number().finite().exactOptional(),
    critChance: z.number().finite().exactOptional(),
    attackSpeedMultiplier: z.number().finite().exactOptional(),
    baseMultiplier: z.number().finite().exactOptional(),
    manaCost: z.number().finite().exactOptional(),
    spiritReservation: z.number().finite().exactOptional(),
    cooldown: z.number().finite().exactOptional(),
    skillTypes: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
    inherentQualityStats: z.array(SkillInherentQualityStatSchema).readonly(),
    gemlingAltQualityStats: z.array(SkillGemlingAltQualityStatSchema).readonly(),
    qualitySourceNote: z.string().min(1),
    externalQualitySources: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
  })
  .strict();

export interface BuildSetEntry {
  readonly id: number | string;
  readonly title: string;
  readonly active: boolean;
}

export const BuildSetEntrySchema = z
  .object({
    id: z.union([z.number().int(), z.string().min(1)]),
    title: z.string().min(1),
    active: z.boolean(),
  })
  .strict();

export interface TreeSpecEntry {
  readonly id: number;
  readonly title: string;
  readonly active: boolean;
  readonly treeVersion?: string;
  readonly className?: string;
  readonly classNameZh?: string;
  readonly ascendClassName?: string;
  readonly ascendClassNameZh?: string;
  readonly points?: number;
}

export const TreeSpecEntrySchema = z
  .object({
    id: z.number().int().positive(),
    title: z.string().min(1),
    active: z.boolean(),
    treeVersion: z.string().min(1).exactOptional(),
    className: z.string().min(1).exactOptional(),
    classNameZh: z.string().min(1).exactOptional(),
    ascendClassName: z.string().min(1).exactOptional(),
    ascendClassNameZh: z.string().min(1).exactOptional(),
    points: z.number().int().nonnegative().exactOptional(),
  })
  .strict();

export interface BuildSetsSummary {
  readonly activeItemSetId: number | string | null;
  readonly itemSets: readonly BuildSetEntry[];
  readonly activeSkillSetId: number | string | null;
  readonly skillSets: readonly BuildSetEntry[];
  readonly activeSpecId: number | null;
  readonly specs: readonly TreeSpecEntry[];
  readonly activeConfigSetId: number | string | null;
  readonly configSets: readonly BuildSetEntry[];
}

export const BuildSetsSummarySchema = z
  .object({
    activeItemSetId: z.union([z.number().int(), z.string().min(1)]).nullable(),
    itemSets: z.array(BuildSetEntrySchema).readonly(),
    activeSkillSetId: z.union([z.number().int(), z.string().min(1)]).nullable(),
    skillSets: z.array(BuildSetEntrySchema).readonly(),
    activeSpecId: z.number().int().positive().nullable(),
    specs: z.array(TreeSpecEntrySchema).readonly(),
    activeConfigSetId: z.union([z.number().int(), z.string().min(1)]).nullable(),
    configSets: z.array(BuildSetEntrySchema).readonly(),
  })
  .strict();

export const SetSwitchDomainSchema = z.enum(["item_set", "skill_set", "tree_spec", "config_set"]);
export type SetSwitchDomain = z.infer<typeof SetSwitchDomainSchema>;

export interface SetSwitchAppliedEntry {
  readonly domain: SetSwitchDomain;
  readonly fromId: number | string | null;
  readonly toId: number | string;
  readonly fromTitle?: string;
  readonly toTitle?: string;
}

export const SetSwitchAppliedEntrySchema = z
  .object({
    domain: SetSwitchDomainSchema,
    fromId: z.union([z.number().int(), z.string().min(1)]).nullable(),
    toId: z.union([z.number().int(), z.string().min(1)]),
    fromTitle: z.string().min(1).exactOptional(),
    toTitle: z.string().min(1).exactOptional(),
  })
  .strict();

export const VersionStampSchema = z
  .object({
    pob2Version: z.string().min(1),
    gamePatch: z.string().min(1),
    targetGamePatch: z.string().min(1),
    treeVersion: z.string().min(1),
    patchMismatch: z.boolean(),
    reviewStatus: z.enum(["ok", "[待复核]"]),
    reviewFlag: z.literal("[待复核]").exactOptional(),
    reviewReason: z.string().min(1).exactOptional(),
  })
  .strict();

export const HeadlineOffenceDigestSchema = z
  .object({
    averageDamage: z.union([z.number().finite(), z.string()]),
    speed: z.union([z.number().finite(), z.string()]),
    manaCost: z.union([z.number().finite(), z.string()]),
  })
  .strict();

export const HeadlineDigestSchema = z
  .object({
    primaryDpsKey: z.string().min(1),
    primaryDps: z.union([z.number().finite(), z.string()]),
    totalEhp: z.union([z.number().finite(), z.string()]),
    life: z.union([z.number().finite(), z.string()]),
    mana: z.union([z.number().finite(), z.string()]).exactOptional(),
    spirit: z.union([z.number().finite(), z.string()]),
    spiritUnreserved: z.union([z.number().finite(), z.string()]).exactOptional(),
    offence: HeadlineOffenceDigestSchema.exactOptional(),
    points: z.record(z.string(), z.unknown()),
  })
  .strict();

export const StatDeltaRowSchema = z
  .object({
    stat: z.string().min(1),
    label: z.string(),
    unit: z.string(),
    before: z.union([z.number().finite(), z.string()]),
    after: z.union([z.number().finite(), z.string()]),
    delta: z.number().finite().nullable(),
    pct: z.number().finite().nullable(),
    beforeStr: z.string(),
    afterStr: z.string(),
    deltaStr: z.string(),
  })
  .strict();

export const DigestDiffSchema = z
  .object({
    deltas: z.array(StatDeltaRowSchema).readonly(),
    newWarnings: z.array(z.string()).readonly(),
    resolvedWarnings: z.array(z.string()).readonly(),
    allWarningsAfter: z.array(z.string()).readonly(),
    pointsBefore: z.record(z.string(), z.unknown()),
    pointsAfter: z.record(z.string(), z.unknown()),
  })
  .strict();

export const SetSwitchOutputSchema = z
  .object({
    ok: z.literal(true),
    game: GameIdSchema,
    target: z.string().min(1),
    committed: z.boolean(),
    restored: z.boolean(),
    switches: z.array(SetSwitchAppliedEntrySchema).min(1).readonly(),
    delta: z.record(z.string(), WhatIfMetricDeltaSchema),
    before: HeadlineDigestSchema,
    after: HeadlineDigestSchema,
    diff: DigestDiffSchema,
    pob2Version: z.string().min(1),
    gamePatch: z.string().min(1),
    versionStamp: VersionStampSchema,
    reviewFlag: z.literal("[待复核]").exactOptional(),
    rev: z.number().int().nonnegative().exactOptional(),
    restoreFallback: z.string().min(1).exactOptional(),
    undoDepth: z.number().int().nonnegative().exactOptional(),
    redoDepth: z.number().int().nonnegative().exactOptional(),
    redTextGate: RedTextGateSummarySchema.exactOptional(),
    warnings: z.array(z.string().min(1)).readonly().exactOptional(),
  })
  .strict();
export type SetSwitchOutput = z.infer<typeof SetSwitchOutputSchema>;
