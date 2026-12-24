// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { GameIdSchema } from "./envelope.js";

export interface JewelRadiusTier {
  readonly index: number;
  readonly label: string;
  readonly inner: number;
  readonly outer: number;
  readonly effectiveInner: number;
  readonly effectiveOuter: number;
}

export const JewelRadiusTierSchema = z
  .object({
    index: z.number().int().positive(),
    label: z.string(),
    inner: z.number().finite().nonnegative(),
    outer: z.number().finite().positive(),
    effectiveInner: z.number().finite().nonnegative(),
    effectiveOuter: z.number().finite().positive(),
  })
  .strict();

export interface TreeTopologyVariantRequirement {
  readonly nodeId: number;
  readonly effectId?: number;
}

export const TreeTopologyVariantRequirementSchema = z
  .object({
    nodeId: z.number().int().positive(),
    effectId: z.number().int().positive().exactOptional(),
  })
  .strict();

export interface TreeTopologyUnlockConstraint {
  readonly ascendancy?: string;
  readonly nodes: readonly number[];
  readonly variantRequirement?: TreeTopologyVariantRequirement;
}

export const TreeTopologyUnlockConstraintSchema = z
  .object({
    ascendancy: z.string().min(1).exactOptional(),
    nodes: z.array(z.number().int().positive()).readonly(),
    variantRequirement: TreeTopologyVariantRequirementSchema.exactOptional(),
  })
  .strict();

export interface TreeTopologyNode {
  readonly id: number;
  readonly name: string;
  readonly nameZh?: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly isJewelSocket: boolean;
  readonly noRadius?: boolean;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isClassStart: boolean;
  readonly classStartFor?: readonly string[];
  readonly isAscendancyStart: boolean;
  readonly isAscendancy: boolean;
  readonly switchable?: boolean;
  readonly ascendancyName?: string;
  readonly unlockConstraint?: TreeTopologyUnlockConstraint;
  readonly group: number;
  readonly hash?: string;
  readonly stats: readonly string[];
  readonly neighbors: readonly number[];
}

export const TreeTopologyNodeSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string(),
    nameZh: z.string().min(1).exactOptional(),
    type: z.string(),
    x: z.number().finite(),
    y: z.number().finite(),
    isJewelSocket: z.boolean(),
    noRadius: z.boolean().exactOptional(),
    isKeystone: z.boolean(),
    isNotable: z.boolean(),
    isClassStart: z.boolean(),
    classStartFor: z.array(z.string().min(1)).min(1).readonly().exactOptional(),
    isAscendancyStart: z.boolean(),
    isAscendancy: z.boolean(),
    switchable: z.boolean().exactOptional(),
    ascendancyName: z.string().min(1).exactOptional(),
    unlockConstraint: TreeTopologyUnlockConstraintSchema.exactOptional(),
    group: z.number().int(),
    hash: z.string().min(1).exactOptional(),
    stats: z.array(z.string()).readonly(),
    neighbors: z.array(z.number().int().positive()).readonly(),
  })
  .strict();

export interface TreeTopologyPayload {
  readonly game: "poe2";
  readonly treeVersion: string;
  readonly nodeCount: number;
  readonly nodes: readonly TreeTopologyNode[];
  readonly jewelRadii?: readonly JewelRadiusTier[];
  readonly maxJewelRadius?: number;
}

export const TreeTopologyPayloadSchema = z
  .object({
    game: GameIdSchema,
    treeVersion: z.string().min(1),
    nodeCount: z.number().int().nonnegative(),
    nodes: z.array(TreeTopologyNodeSchema).readonly(),
    jewelRadii: z.array(JewelRadiusTierSchema).readonly().exactOptional(),
    maxJewelRadius: z.number().finite().positive().exactOptional(),
  })
  .strict();
