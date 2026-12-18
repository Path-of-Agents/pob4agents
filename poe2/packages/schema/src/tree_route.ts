// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { WEAPON_SET_POINTS_CEILING } from "./game_rules.js";

const PositiveNodeIdSchema = z.number().int().positive();
const NodeIdListSchema = z.array(PositiveNodeIdSchema).readonly();

export const TreeRouteStageInputSchema = z.strictObject({
  title: z.string().min(1).exactOptional(),
  class: z.union([z.string().min(1), z.number().int().nonnegative()]).exactOptional(),
  ascendancy: z.string().min(1).exactOptional(),
  from: NodeIdListSchema.exactOptional(),
  shared: NodeIdListSchema.exactOptional(),
  ws1: NodeIdListSchema.exactOptional(),
  ws2: NodeIdListSchema.exactOptional(),
  ws3: NodeIdListSchema.exactOptional(),
  forbid: NodeIdListSchema.exactOptional(),
  wsCap: z.number().int().min(0).max(WEAPON_SET_POINTS_CEILING).exactOptional(),
  autoPromoteBridges: z.boolean().exactOptional(),
  validate: z.boolean().exactOptional(),
});

export type TreeRouteStageInput = z.infer<typeof TreeRouteStageInputSchema>;

export const TreeRouteBatchSpecSchema = z.strictObject({
  class: z.union([z.string().min(1), z.number().int().nonnegative()]).exactOptional(),
  ascendancy: z.string().min(1).exactOptional(),
  forbid: NodeIdListSchema.exactOptional(),
  wsCap: z.number().int().min(0).max(WEAPON_SET_POINTS_CEILING).exactOptional(),
  autoPromoteBridges: z.boolean().exactOptional(),
  validate: z.boolean().exactOptional(),
  activeSpec: z.number().int().positive().exactOptional(),
  stages: z.array(TreeRouteStageInputSchema).min(1).max(16).readonly(),
});

export type TreeRouteBatchSpec = z.infer<typeof TreeRouteBatchSpecSchema>;

export const TreeRouteSpecInputSchema = z.union([
  TreeRouteBatchSpecSchema,
  TreeRouteStageInputSchema,
]);

export type TreeRouteSpecInput = z.infer<typeof TreeRouteSpecInputSchema>;

export const TreeSteinerBatchItemSchema = z.strictObject({
  label: z.string().min(1).exactOptional(),
  from: z
    .union([z.string().min(1), z.number().int().nonnegative(), NodeIdListSchema])
    .exactOptional(),
  targets: z.array(PositiveNodeIdSchema).min(1).readonly(),
  forbid: NodeIdListSchema.exactOptional(),
  weaponSetEligible: z.boolean().exactOptional(),
});

export type TreeSteinerBatchItem = z.infer<typeof TreeSteinerBatchItemSchema>;

export const TreeSteinerBatchSpecSchema = z.strictObject({
  from: z
    .union([z.string().min(1), z.number().int().nonnegative(), NodeIdListSchema])
    .exactOptional(),
  forbid: NodeIdListSchema.exactOptional(),
  weaponSetEligible: z.boolean().exactOptional(),
  queries: z.array(TreeSteinerBatchItemSchema).min(1).max(32).readonly(),
});

export type TreeSteinerBatchSpec = z.infer<typeof TreeSteinerBatchSpecSchema>;

export const TreeApplySpecEntrySchema = z.strictObject({
  title: z.string().min(1).exactOptional(),
  classId: z.number().int().nonnegative().exactOptional(),
  ascendClassId: z.number().int().nonnegative().exactOptional(),
  ascendancyInternalId: z.string().exactOptional(),
  treeVersion: z.string().min(1).exactOptional(),
  shared: NodeIdListSchema,
  ws1: NodeIdListSchema.exactOptional(),
  ws2: NodeIdListSchema.exactOptional(),
  ws3: NodeIdListSchema.exactOptional(),
});

export type TreeApplySpecEntry = z.infer<typeof TreeApplySpecEntrySchema>;

export const TreeRouteIneligibleEntrySchema = z.strictObject({
  nodeId: PositiveNodeIdSchema,
  set: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  reason: z.string().min(1),
});

export type TreeRouteIneligibleEntry = z.infer<typeof TreeRouteIneligibleEntrySchema>;

export const TreeRouteConflictEntrySchema = z.strictObject({
  nodeId: PositiveNodeIdSchema,
  sets: z.array(z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])).readonly(),
  kind: z.enum(["duplicate_ws_target", "ws_overlap", "shared_ws_overlap", "ascendancy_mismatch"]),
});

export type TreeRouteConflictEntry = z.infer<typeof TreeRouteConflictEntrySchema>;

export const TreeRouteOverCapEntrySchema = z.strictObject({
  set: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  used: z.number().int().nonnegative(),
  cap: z.number().int().nonnegative(),
  overBy: z.number().int().positive(),
});

export type TreeRouteOverCapEntry = z.infer<typeof TreeRouteOverCapEntrySchema>;

export const TreeRouteValidationResultSchema = z.strictObject({
  valid: z.boolean(),
  unknownNodeIds: NodeIdListSchema,
  disconnectedShared: NodeIdListSchema,
  disconnectedWs1: NodeIdListSchema,
  disconnectedWs2: NodeIdListSchema,
  disconnectedWs3: NodeIdListSchema,
  droppedIfLoaded: NodeIdListSchema,
  conflicts: z.array(TreeRouteConflictEntrySchema).readonly(),
  ineligible: z.array(TreeRouteIneligibleEntrySchema).readonly(),
  overCap: z.array(TreeRouteOverCapEntrySchema).readonly(),
});

export type TreeRouteValidationResult = z.infer<typeof TreeRouteValidationResultSchema>;
