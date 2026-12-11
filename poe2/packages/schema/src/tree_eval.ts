// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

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
export type EvalNodePathAllocMode = 0 | 1 | 2 | 3;

export const EvalNodePathModeSchema = z.enum(["add", "remove"]);
export const EvalNodePathAllocModeSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);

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
