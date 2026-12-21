// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const AFFINITY_TIERS = ["lesser", "moderate", "greater"] as const;
export const AffinityTierSchema = z.enum(AFFINITY_TIERS);
export type AffinityTier = z.infer<typeof AffinityTierSchema>;

export const AFFINITY_TAGS = [
  "Ailment",
  "Armour",
  "Attack",
  "Aura",
  "Caster",
  "Chaos",
  "Cold",
  "Critical",
  "Curse",
  "Energy Shield",
  "Evasion",
  "Fire",
  "Life",
  "Lightning",
  "Mana",
  "Minion",
  "Physical",
  "Resistance",
  "Speed",
] as const;
export const AffinityTagSchema = z.enum(AFFINITY_TAGS);
export type AffinityTag = z.infer<typeof AffinityTagSchema>;

export const AFFINITY_CONFLICT_FLAGS = [
  "ignore_fire_res_at_5",
  "ignore_cold_res_at_5",
  "ignore_lightning_res_at_5",
  "ignite_fire_res_reduction_at_5",
  "zero_chaos_res_at_6",
  "rage_generation_at_1",
  "spell_life_cost_at_1",
  "life_scaling_at_1",
  "low_life_trigger_at_5",
  "low_life_trigger_at_6",
  "chaos_res_scaling_at_1",
  "chaos_res_scaling_at_2",
] as const;
export const AffinityConflictFlagSchema = z.enum(AFFINITY_CONFLICT_FLAGS);
export type AffinityConflictFlag = z.infer<typeof AffinityConflictFlagSchema>;

export const AFFINITY_STAT_ID_RE =
  /^explicit\.stat_(?:1867001943|3850797892|2541588780)\|[1-9]\d*$/;

export const AffinityThresholdSchema = z.strictObject({
  minItems: z.number().int().min(1).max(7),
  effectEn: z.string().min(1),
  effectCn: z.string().min(1),
});
export type AffinityThreshold = z.infer<typeof AffinityThresholdSchema>;

export const AffinityCatalogEntrySchema = z.strictObject({
  statId: z.string().regex(AFFINITY_STAT_ID_RE),
  tier: AffinityTierSchema,
  key: z.string().min(1),
  nameEn: z.string().min(1),
  nameCn: z.string().min(1),
  nameTw: z.string().min(1),
  grantTextEn: z.string().min(1),
  grantTextCn: z.string().min(1),
  grantTextTw: z.string().min(1),
  requiredTags: z.array(AffinityTagSchema).min(1),
  thresholds: z.array(AffinityThresholdSchema).min(1),
  conflictFlags: z.array(AffinityConflictFlagSchema),
});
export type AffinityCatalogEntry = z.infer<typeof AffinityCatalogEntrySchema>;

export const AffinityCatalogSchema = z.strictObject({
  version: z.string().min(1),
  source: z.string().min(1),
  equippedRuleEn: z.string().min(1),
  equippedRuleCn: z.string().min(1),
  entries: z.array(AffinityCatalogEntrySchema).min(1),
});
export type AffinityCatalog = z.infer<typeof AffinityCatalogSchema>;

export const ItemAffinityModInfoSchema = z.strictObject({
  rawText: z.string().min(1),
  statId: z.string().regex(AFFINITY_STAT_ID_RE),
  tier: AffinityTierSchema,
  key: z.string().min(1),
  nameEn: z.string().min(1),
  nameCn: z.string().min(1),
  nameTw: z.string().min(1),
  requiredTags: z.array(AffinityTagSchema).min(1),
  maxThreshold: z.number().int().min(1).max(7),
  thresholds: z.array(AffinityThresholdSchema).min(1),
  conflictFlags: z.array(AffinityConflictFlagSchema),
});
export type ItemAffinityModInfo = z.infer<typeof ItemAffinityModInfoSchema>;

export const AffinityMatchedSlotSchema = z.strictObject({
  slotName: z.string().min(1),
  itemName: z.string().min(1),
  matchedModLine: z.string().min(1),
  tagSource: z.enum(["item_mod_tag", "modsview_catalog", "pattern_classifier"]),
});
export type AffinityMatchedSlot = z.infer<typeof AffinityMatchedSlotSchema>;

export const AffinityEngineSettlementSchema = z.strictObject({
  engineHasAffinities: z.boolean(),
  engineTagCount: z.number().int().nonnegative(),
  settledThresholds: z.array(z.number().int().min(1).max(7)),
  unsettledThresholds: z.array(z.number().int().min(1).max(7)),
  needsInGameCheckThresholds: z.array(z.number().int().min(1).max(7)),
});
export type AffinityEngineSettlement = z.infer<typeof AffinityEngineSettlementSchema>;

export const AffinityEvaluatedEntrySchema = z.strictObject({
  sourceSlot: z.string().min(1),
  sourceItemName: z.string().min(1),
  statId: z.string().regex(AFFINITY_STAT_ID_RE),
  tier: AffinityTierSchema,
  key: z.string().min(1),
  nameEn: z.string().min(1),
  nameCn: z.string().min(1),
  requiredTags: z.array(AffinityTagSchema).min(1),
  matchedSlotCount: z.number().int().nonnegative(),
  matchedSlots: z.array(AffinityMatchedSlotSchema),
  unlockedThreshold: z.number().int().nonnegative().max(7),
  maxThreshold: z.number().int().min(1).max(7),
  nextThreshold: z.number().int().min(1).max(7).nullable(),
  missingForNext: z.number().int().nonnegative(),
  unlockedEffects: z.array(AffinityThresholdSchema),
  nextEffect: AffinityThresholdSchema.nullable(),
  engineSettlement: AffinityEngineSettlementSchema.exactOptional(),
});
export type AffinityEvaluatedEntry = z.infer<typeof AffinityEvaluatedEntrySchema>;

export const AffinityConflictAlertSchema = z.strictObject({
  code: z.string().min(1),
  severity: z.enum(["critical", "warning", "advisory"]),
  affinityStatId: z.string().regex(AFFINITY_STAT_ID_RE),
  affinityNameEn: z.string().min(1),
  activeThreshold: z.number().int().min(1).max(7),
  conflictingMechanic: z.string().min(1),
  message: z.string().min(1),
});
export type AffinityConflictAlert = z.infer<typeof AffinityConflictAlertSchema>;

export const AffinityAuditResultSchema = z.strictObject({
  hasPaleSovereign: z.boolean(),
  jewelSlots: z.array(z.string().min(1)),
  eligibleSlotCount: z.number().int().nonnegative(),
  eligibleSlots: z.array(z.string().min(1)),
  affinities: z.array(AffinityEvaluatedEntrySchema),
  conflicts: z.array(AffinityConflictAlertSchema),
  unresolvedAffinityLines: z.array(z.string().min(1)),
});
export type AffinityAuditResult = z.infer<typeof AffinityAuditResultSchema>;
