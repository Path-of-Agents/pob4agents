// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const DarknessSignalKindSchema = z.enum(["passive_node", "skill", "support", "item"]);
export type DarknessSignalKind = z.infer<typeof DarknessSignalKindSchema>;

export const DarknessSignalSchema = z.strictObject({
  kind: DarknessSignalKindSchema,
  source: z.string().min(1),
  detail: z.string().min(1),
});
export type DarknessSignal = z.infer<typeof DarknessSignalSchema>;

export const DarknessRageConflictKindSchema = z.enum([
  "support",
  "bridge_support",
  "skill",
  "item",
  "gated_item_active",
  "gated_item_dormant",
  "passive",
  "config",
]);
export type DarknessRageConflictKind = z.infer<typeof DarknessRageConflictKindSchema>;

export const DarknessRageConflictEntrySchema = z.strictObject({
  kind: DarknessRageConflictKindSchema,
  severity: z.enum(["critical", "warning", "advisory", "info"]),
  code: z.string().min(1),
  source: z.string().min(1),
  detail: z.string().min(1),
  slot: z.string().min(1).exactOptional(),
  requiredStr: z.number().int().positive().exactOptional(),
  currentStr: z.number().finite().exactOptional(),
  message: z.string().min(1),
});
export type DarknessRageConflictEntry = z.infer<typeof DarknessRageConflictEntrySchema>;

export const DarknessRageAuditResultSchema = z.strictObject({
  active: z.literal(true),
  signals: z.array(DarknessSignalSchema).min(1).readonly(),
  currentStr: z.number().finite().nullable().exactOptional(),
  conflicts: z.array(DarknessRageConflictEntrySchema).readonly(),
  bridges: z.array(DarknessRageConflictEntrySchema).readonly(),
  hasActiveConflict: z.boolean(),
});
export type DarknessRageAuditResult = z.infer<typeof DarknessRageAuditResultSchema>;

export const EmotionSupportConflictKindSchema = z.enum([
  "darkness_rage_conflict",
  "darkness_to_rage_bridge",
]);
export type EmotionSupportConflictKind = z.infer<typeof EmotionSupportConflictKindSchema>;

export const TradeListingEmotionConflictKindSchema = z.enum([
  "darkness_rage_conflict",
  "darkness_rage_dormant_str_gate",
]);
export type TradeListingEmotionConflictKind = z.infer<typeof TradeListingEmotionConflictKindSchema>;
