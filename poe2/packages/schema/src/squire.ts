// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const SQUIRE_EQUIPMENT_SLOT_NAMES = [
  "Weapon 1",
  "Weapon 2",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
] as const;

export type SquireEquipmentSlotName = (typeof SQUIRE_EQUIPMENT_SLOT_NAMES)[number];
export const SquireEquipmentSlotNameSchema = z.enum(SQUIRE_EQUIPMENT_SLOT_NAMES);

export type SquireEquipmentStatus = "equipped" | "empty_in_source" | "unavailable_from_source";
export const SquireEquipmentStatusSchema = z.enum([
  "equipped",
  "empty_in_source",
  "unavailable_from_source",
]);

export type SquireDefensiveOffhandKind = "shield" | "parry";
export const SquireDefensiveOffhandKindSchema = z.enum(["shield", "parry"]);

export interface SquireEquipmentSlotEntry {
  readonly slot: SquireEquipmentSlotName;
  readonly itemId: number;
  readonly name: string;
  readonly nameZh?: string;
  readonly baseName?: string;
  readonly baseNameZh?: string;
  readonly rarity?: string;
  readonly itemType?: string;
  readonly raw?: string;
  readonly defensiveOffhandKind?: SquireDefensiveOffhandKind;
}

export const SquireEquipmentSlotEntrySchema = z
  .object({
    slot: SquireEquipmentSlotNameSchema,
    itemId: z.number().int().positive(),
    name: z.string().min(1),
    nameZh: z.string().min(1).exactOptional(),
    baseName: z.string().min(1).exactOptional(),
    baseNameZh: z.string().min(1).exactOptional(),
    rarity: z.string().min(1).exactOptional(),
    itemType: z.string().min(1).exactOptional(),
    raw: z.string().min(1).exactOptional(),
    defensiveOffhandKind: SquireDefensiveOffhandKindSchema.exactOptional(),
  })
  .strict();

export interface SquireSkillGemSummary {
  readonly name: string;
  readonly nameZh?: string;
  readonly skillId?: string;
  readonly gemId?: string;
  readonly level: number;
  readonly quality: number;
  readonly isSupport: boolean;
  readonly enabled: boolean;
}

export const SquireSkillGemSummarySchema = z
  .object({
    name: z.string().min(1),
    nameZh: z.string().min(1).exactOptional(),
    skillId: z.string().min(1).exactOptional(),
    gemId: z.string().min(1).exactOptional(),
    level: z.number().int().nonnegative(),
    quality: z.number().int().nonnegative(),
    isSupport: z.boolean(),
    enabled: z.boolean(),
  })
  .strict();

export interface SquireSkillGroupSummary {
  readonly groupIndex: number;
  readonly enabled: boolean;
  readonly label?: string;
  readonly squireGem: SquireSkillGemSummary;
  readonly activeSkills: readonly SquireSkillGemSummary[];
  readonly supports: readonly SquireSkillGemSummary[];
}

export const SquireSkillGroupSummarySchema = z
  .object({
    groupIndex: z.number().int().positive(),
    enabled: z.boolean(),
    label: z.string().exactOptional(),
    squireGem: SquireSkillGemSummarySchema,
    activeSkills: z.array(SquireSkillGemSummarySchema).readonly(),
    supports: z.array(SquireSkillGemSummarySchema).readonly(),
  })
  .strict();

export interface SquireDefensiveOffhandRisk {
  readonly detected: true;
  readonly slot: "Weapon 1" | "Weapon 2";
  readonly itemName: string;
  readonly kind: SquireDefensiveOffhandKind;
  readonly hiddenStat: "does_not_use_item_granted_skills_except_block_parry";
  readonly reason: string;
}

export const SquireDefensiveOffhandRiskSchema = z
  .object({
    detected: z.literal(true),
    slot: z.enum(["Weapon 1", "Weapon 2"]),
    itemName: z.string().min(1),
    kind: SquireDefensiveOffhandKindSchema,
    hiddenStat: z.literal("does_not_use_item_granted_skills_except_block_parry"),
    reason: z.string().min(1),
  })
  .strict();

export type SquireStaticWarningCode =
  | "weapon_skill_mismatch"
  | "non_attack_gem"
  | "holyflame_link_unsimulated"
  | "attr_requirement_risk";

export const SquireStaticWarningCodeSchema = z.enum([
  "weapon_skill_mismatch",
  "non_attack_gem",
  "holyflame_link_unsimulated",
  "attr_requirement_risk",
]);

export interface SquireStaticAuditWarning {
  readonly code: SquireStaticWarningCode;
  readonly severity: "warning" | "advisory";
  readonly message: string;
}

export const SquireStaticAuditWarningSchema = z
  .object({
    code: SquireStaticWarningCodeSchema,
    severity: z.enum(["warning", "advisory"]),
    message: z.string().min(1),
  })
  .strict();

export interface SquireSummary {
  readonly present: true;
  readonly simulationPhase: "phase1_import_only";
  readonly sourceNodeAllocated?: boolean;
  readonly itemSetId?: number | string;
  readonly itemSetTitle?: string;
  readonly equipmentStatus: SquireEquipmentStatus;
  readonly equipmentSourceHint?: string;
  readonly equippedSlotCount: number;
  readonly missingSlots: readonly SquireEquipmentSlotName[];
  readonly slots: readonly SquireEquipmentSlotEntry[];
  readonly skillGroups: readonly SquireSkillGroupSummary[];
  readonly defensiveOffhandRisk?: SquireDefensiveOffhandRisk;
  readonly holyflameLinkDetected?: boolean;
  readonly staticWarnings?: readonly SquireStaticAuditWarning[];
}

export const SquireSummarySchema = z
  .object({
    present: z.literal(true),
    simulationPhase: z.literal("phase1_import_only"),
    sourceNodeAllocated: z.boolean().exactOptional(),
    itemSetId: z.union([z.number().int().positive(), z.string().min(1)]).exactOptional(),
    itemSetTitle: z.string().min(1).exactOptional(),
    equipmentStatus: SquireEquipmentStatusSchema,
    equipmentSourceHint: z.string().min(1).exactOptional(),
    equippedSlotCount: z.number().int().min(0).max(SQUIRE_EQUIPMENT_SLOT_NAMES.length),
    missingSlots: z.array(SquireEquipmentSlotNameSchema).readonly(),
    slots: z.array(SquireEquipmentSlotEntrySchema).readonly(),
    skillGroups: z.array(SquireSkillGroupSummarySchema).readonly(),
    defensiveOffhandRisk: SquireDefensiveOffhandRiskSchema.exactOptional(),
    holyflameLinkDetected: z.boolean().exactOptional(),
    staticWarnings: z.array(SquireStaticAuditWarningSchema).min(1).readonly().exactOptional(),
  })
  .strict();
