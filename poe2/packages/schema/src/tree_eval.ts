// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { NODE_ALLOC_MODES, type NodeAllocMode } from "./game_rules.js";

export const TREE_OPTIMIZE_METRICS = [
  "CombinedDPS",
  "FullDPS",
  "TotalDPS",
  "TotalEHP",
  "Life",
  "EnergyShield",
  "Armour",
  "Evasion",
  "Spirit",
  "balanced",
] as const;

export const TreeOptimizeMetricSchema = z.enum(TREE_OPTIMIZE_METRICS);
export type TreeOptimizeMetric = z.infer<typeof TreeOptimizeMetricSchema>;

export type EvalNodePathMode = "add" | "remove";
export type EvalNodePathAllocMode = NodeAllocMode;

export const EvalNodePathModeSchema = z.enum(["add", "remove"]);
// One literal per mode, not one multi-value literal: the union keeps the
// per-mode issues and the anyOf JSON Schema the RPC contract already has.
export const EvalNodePathAllocModeSchema = z.union(NODE_ALLOC_MODES.map((mode) => z.literal(mode)));

export type EvalNodePathCandidate = {
  readonly key: string;
  readonly mode: EvalNodePathMode;
  readonly nodeIds: readonly number[];
  readonly extraModLines?: readonly string[] | undefined;
  readonly allocMode?: EvalNodePathAllocMode | undefined;
};

export const EvalNodePathCandidateSchema = z
  .object({
    key: z.string().min(1),
    mode: EvalNodePathModeSchema,
    nodeIds: z.array(z.number().int().positive()).readonly(),
    extraModLines: z.array(z.string().min(1)).readonly().exactOptional(),
    allocMode: EvalNodePathAllocModeSchema.exactOptional(),
  })
  .strict();

export type EvalNodePathsRequest = {
  readonly candidates: readonly EvalNodePathCandidate[];
  readonly useFullDPS?: boolean | undefined;
};

export const EvalNodePathsRequestSchema = z
  .object({
    candidates: z.array(EvalNodePathCandidateSchema).readonly(),
    useFullDPS: z.boolean().exactOptional(),
  })
  .strict();

export type EvalNodePathStats = Readonly<Record<string, number>>;

const FiniteNumberRecordSchema = z.record(z.string(), z.number().finite());

export interface EvalNodePathResultItem {
  readonly key: string;
  readonly mode: string;
  readonly nodeCount: number;
  readonly outputStats?: EvalNodePathStats | undefined;
  readonly deltas?: EvalNodePathStats | undefined;
  readonly unparsedExtraModLines?: readonly string[] | undefined;
  readonly error?: string | undefined;
}

export const EvalNodePathResultItemSchema = z
  .object({
    key: z.string(),
    mode: z.string(),
    nodeCount: z.number().int().nonnegative(),
    outputStats: FiniteNumberRecordSchema.exactOptional(),
    deltas: FiniteNumberRecordSchema.exactOptional(),
    unparsedExtraModLines: z.array(z.string()).readonly().exactOptional(),
    error: z.string().exactOptional(),
  })
  .strict();

export interface EvalNodePathsResponse {
  readonly useFullDPS: boolean;
  readonly baseStats: EvalNodePathStats;
  readonly results: readonly EvalNodePathResultItem[];
  readonly evaluatedCount: number;
  readonly elapsedMs: number;
}

export const EvalNodePathsResponseSchema = z
  .object({
    useFullDPS: z.boolean(),
    baseStats: FiniteNumberRecordSchema,
    results: z.array(EvalNodePathResultItemSchema).readonly(),
    evaluatedCount: z.number().int().nonnegative(),
    elapsedMs: z.number().finite().nonnegative(),
  })
  .strict();

export type EvalUnallocatedNotablesRequest = {
  readonly anointableOnly?: boolean | undefined;
  readonly includeKeystones?: boolean | undefined;
  readonly nodeIds?: readonly number[] | undefined;
  readonly metric?: string | undefined;
  readonly useFullDPS?: boolean | undefined;
  readonly replaceSlotName?: string | undefined;
  readonly replaceItemRaw?: string | undefined;
  readonly skipEHP?: boolean | undefined;
  readonly skipTranslate?: boolean | undefined;
  readonly shardIndex?: number | undefined;
  readonly shardCount?: number | undefined;
};

export const EvalUnallocatedNotablesRequestSchema = z
  .object({
    anointableOnly: z.boolean().exactOptional(),
    includeKeystones: z.boolean().exactOptional(),
    nodeIds: z.array(z.number().int().positive()).readonly().exactOptional(),
    metric: z.string().min(1).exactOptional(),
    useFullDPS: z.boolean().exactOptional(),
    replaceSlotName: z.string().min(1).exactOptional(),
    replaceItemRaw: z.string().min(1).exactOptional(),
    skipEHP: z.boolean().exactOptional(),
    skipTranslate: z.boolean().exactOptional(),
    shardIndex: z.number().int().nonnegative().exactOptional(),
    shardCount: z.number().int().positive().exactOptional(),
  })
  .strict();

export interface EvalUnallocatedNotableItem {
  readonly id: number;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly kind: "notable" | "keystone";
  readonly anointable: boolean;
  readonly dps: number;
  readonly dpsDelta: number;
  readonly dpsPct: number;
  readonly ehp: number;
  readonly ehpDelta: number;
  readonly ehpPct: number;
  readonly metric?: number | undefined;
  readonly metricDelta?: number | undefined;
  readonly metricPct?: number | undefined;
}

export const EvalUnallocatedNotableItemSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string(),
    nameZh: z.string().exactOptional(),
    kind: z.enum(["notable", "keystone"]),
    anointable: z.boolean(),
    dps: z.number().finite(),
    dpsDelta: z.number().finite(),
    dpsPct: z.number().finite(),
    ehp: z.number().finite(),
    ehpDelta: z.number().finite(),
    ehpPct: z.number().finite(),
    metric: z.number().finite().exactOptional(),
    metricDelta: z.number().finite().exactOptional(),
    metricPct: z.number().finite().exactOptional(),
  })
  .strict();

export interface EvalUnallocatedNotablesResponse {
  readonly useFullDPS: boolean;
  readonly dpsKey: string;
  readonly baseDps: number;
  readonly baseEhp: number;
  readonly metricKey?: string | undefined;
  readonly baseMetric?: number | undefined;
  readonly replacedBaseDps?: number | undefined;
  readonly replacedBaseEhp?: number | undefined;
  readonly replacedBaseMetric?: number | undefined;
  readonly nodes: readonly EvalUnallocatedNotableItem[];
  readonly evaluatedCount: number;
  readonly skippedLockedCount: number;
  readonly errorCount: number;
  readonly elapsedMs: number;
}

export const EvalUnallocatedNotablesResponseSchema = z
  .object({
    useFullDPS: z.boolean(),
    dpsKey: z.string().min(1),
    baseDps: z.number().finite(),
    baseEhp: z.number().finite(),
    metricKey: z.string().min(1).exactOptional(),
    baseMetric: z.number().finite().exactOptional(),
    replacedBaseDps: z.number().finite().exactOptional(),
    replacedBaseEhp: z.number().finite().exactOptional(),
    replacedBaseMetric: z.number().finite().exactOptional(),
    nodes: z.array(EvalUnallocatedNotableItemSchema).readonly(),
    evaluatedCount: z.number().int().nonnegative(),
    skippedLockedCount: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    elapsedMs: z.number().finite().nonnegative(),
  })
  .strict();
