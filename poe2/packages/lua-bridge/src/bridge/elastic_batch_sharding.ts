// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue } from "@pob4agents/core";
import type { EngineMethod } from "./methods.js";

export const DEFAULT_MIN_PARALLEL_CANDIDATES = 24;
export const DEFAULT_MIN_FREE_MEM_BYTES = Math.trunc(2.5 * 1024 * 1024 * 1024);
export const HARD_MAX_TOTAL_LANES = 3;

export type ElasticBatchMethod = Extract<
  EngineMethod,
  | "eval_unallocated_notables"
  | "eval_node_paths"
  | "node_power"
  | "eval_compare_slots"
  | "rank_supports"
>;

const ELASTIC_BATCH_METHODS: ReadonlySet<string> = new Set<ElasticBatchMethod>([
  "eval_unallocated_notables",
  "eval_node_paths",
  "node_power",
  "eval_compare_slots",
  "rank_supports",
]);

export function isElasticBatchMethod(method: string): method is ElasticBatchMethod {
  return ELASTIC_BATCH_METHODS.has(method);
}

export interface ElasticLanePolicy {
  readonly disabled?: boolean | undefined;
  readonly minParallelCandidates?: number | undefined;
  readonly minFreeMemBytes?: number | undefined;
  readonly maxTotalLanes?: number | undefined;
  readonly availableParallelism?: number | undefined;
}

/**
 * Compute target total lanes (1 = primary only, 2..3 = primary + 1..2 read-only replicas).
 * Strictly enforces:
 *  - `candidates < 24` -> 1 lane (0 replicas, zero memory tax on daily commands)
 *  - `freeMemBytes < 2.5 GiB` -> 1 lane (0 replicas)
 *  - total lanes never exceed `HARD_MAX_TOTAL_LANES` (3 = primary + 2 replicas)
 */
export function computeElasticLaneCount(
  candidateCount: number,
  freeMemBytes: number,
  policy: ElasticLanePolicy = {},
): number {
  if (policy.disabled === true) {
    return 1;
  }
  const minCandidates = Math.max(
    1,
    Math.trunc(policy.minParallelCandidates ?? DEFAULT_MIN_PARALLEL_CANDIDATES),
  );
  const minFreeMem = Math.max(0, policy.minFreeMemBytes ?? DEFAULT_MIN_FREE_MEM_BYTES);
  const maxLanes = Math.max(
    1,
    Math.min(HARD_MAX_TOTAL_LANES, Math.trunc(policy.maxTotalLanes ?? HARD_MAX_TOTAL_LANES)),
  );
  const cpuCap = Math.max(
    1,
    Math.min(HARD_MAX_TOTAL_LANES, Math.trunc(policy.availableParallelism ?? HARD_MAX_TOTAL_LANES)),
  );

  if (!Number.isFinite(candidateCount) || candidateCount < minCandidates) {
    return 1;
  }
  if (!Number.isFinite(freeMemBytes) || freeMemBytes < minFreeMem) {
    return 1;
  }
  const desiredByWork = candidateCount >= minCandidates * 2 ? 3 : 2;
  return Math.max(1, Math.min(maxLanes, cpuCap, desiredByWork));
}

export interface BatchShardPlan {
  readonly method: ElasticBatchMethod;
  readonly candidateCount: number;
  readonly shards: readonly Readonly<Record<string, unknown>>[];
  readonly merge: (shardResponses: readonly Record<string, unknown>[]) => Record<string, unknown>;
}

function splitInterleaved<T>(
  items: readonly T[],
  laneCount: number,
): {
  readonly buckets: readonly (readonly T[])[];
  readonly origIndices: readonly (readonly number[])[];
} {
  const buckets: T[][] = Array.from({ length: laneCount }, () => []);
  const origIndices: number[][] = Array.from({ length: laneCount }, () => []);
  for (let i = 0; i < items.length; i += 1) {
    const lane = i % laneCount;
    const item = items[i];
    if (item !== undefined) {
      buckets[lane]?.push(item);
      origIndices[lane]?.push(i);
    }
  }
  return { buckets, origIndices };
}

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function isSafeDynamicKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_OBJECT_KEYS.has(key);
}

function reassembleByIndex(
  totalLength: number,
  origIndices: readonly (readonly number[])[],
  shardArrays: readonly (readonly unknown[])[],
): unknown[] {
  if (shardArrays.length !== origIndices.length) {
    throw new Error(
      `Shard array count mismatch: expected ${origIndices.length}, got ${shardArrays.length}`,
    );
  }
  const merged = new Array<unknown>(totalLength);
  let filled = 0;
  for (let lane = 0; lane < origIndices.length; lane += 1) {
    const indices = origIndices[lane] ?? [];
    const arr = shardArrays[lane];
    if (arr === undefined || arr.length !== indices.length) {
      throw new Error(
        `Shard ${lane} row count mismatch: expected ${indices.length}, got ${arr?.length ?? 0}`,
      );
    }
    for (let j = 0; j < indices.length; j += 1) {
      const targetIdx = indices[j];
      const item = arr[j];
      if (targetIdx === undefined || targetIdx < 0 || targetIdx >= totalLength) {
        throw new Error(`Shard ${lane} produced out-of-range index ${String(targetIdx)}`);
      }
      if (item === undefined) {
        throw new Error(`Shard ${lane} returned undefined entry at offset ${j}`);
      }
      merged[targetIdx] = item;
      filled += 1;
    }
  }
  if (filled !== totalLength) {
    throw new Error(`Shard merge incomplete: filled ${filled} of ${totalLength} rows`);
  }
  return merged;
}

function readOwnOptionalNum(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const val = ownValue(obj, key);
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function readNum(obj: Readonly<Record<string, unknown>>, key: string, fallback = 0): number {
  return readOwnOptionalNum(obj, key) ?? fallback;
}

function readOwnArray(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): readonly unknown[] | null {
  const val = ownValue(obj, key);
  return Array.isArray(val) ? val : null;
}

function omitOwnKeys(
  obj: Readonly<Record<string, unknown>>,
  omit: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (omit.has(key) || !isSafeDynamicKey(key)) {
      continue;
    }
    Object.defineProperty(out, key, {
      value: ownValue(obj, key),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function hasExplicitSharding(params: Readonly<Record<string, unknown>>): boolean {
  const shardCount = readOwnOptionalNum(params, "shardCount");
  return shardCount !== undefined && shardCount > 1;
}

function maxElapsed(responses: readonly Record<string, unknown>[]): number {
  let maxMs = 0;
  for (const res of responses) {
    const v = readNum(res, "elapsedMs", 0);
    if (v > maxMs) maxMs = v;
  }
  return maxMs;
}

export function estimateBatchCandidateCount(
  method: ElasticBatchMethod,
  params: Readonly<Record<string, unknown>>,
): number {
  if (hasExplicitSharding(params)) {
    return 0;
  }
  switch (method) {
    case "eval_unallocated_notables": {
      const nodeIds = readOwnArray(params, "nodeIds");
      if (nodeIds !== null && nodeIds.length > 0) {
        return nodeIds.length;
      }
      // Full tree scan covers ~800+ unallocated notables/keystones.
      return 800;
    }
    case "eval_node_paths":
      return readOwnArray(params, "candidates")?.length ?? 0;
    case "node_power": {
      const ids = readOwnArray(params, "nodeIds") ?? readOwnArray(params, "node_ids");
      if (ids !== null && ids.length > 0) {
        return ids.length;
      }
      const depth =
        readOwnOptionalNum(params, "maxDepth") ?? readOwnOptionalNum(params, "max_depth");
      if (depth !== undefined && depth > 0 && depth < 2) {
        return 12;
      }
      return 200;
    }
    case "eval_compare_slots":
      return readOwnArray(params, "entries")?.length ?? 0;
    case "rank_supports":
      return readOwnArray(params, "candidates")?.length ?? 0;
  }
}

function mergeNotableResponses(
  responses: readonly Record<string, unknown>[],
  sumSkippedLocked: boolean,
): Record<string, unknown> {
  const primary = responses[0] ?? {};
  const mergedNodes: Array<Record<string, unknown>> = [];
  let totalEvaluated = 0;
  let totalErrors = 0;
  let totalSkippedLocked = sumSkippedLocked ? 0 : readNum(primary, "skippedLockedCount", 0);

  for (const res of responses) {
    const nodes = readOwnArray(res, "nodes");
    if (nodes !== null) {
      for (const item of nodes) {
        if (isRecord(item)) {
          mergedNodes.push(item);
        }
      }
    }
    totalEvaluated += readNum(res, "evaluatedCount", 0);
    totalErrors += readNum(res, "errorCount", 0);
    if (sumSkippedLocked) {
      totalSkippedLocked += readNum(res, "skippedLockedCount", 0);
    }
  }
  mergedNodes.sort((a, b) => readNum(a, "id", 0) - readNum(b, "id", 0));

  return {
    ...primary,
    nodes: mergedNodes,
    evaluatedCount: totalEvaluated,
    skippedLockedCount: totalSkippedLocked,
    errorCount: totalErrors,
    elapsedMs: maxElapsed(responses),
  };
}

const SHARD_META_KEYS: ReadonlySet<string> = new Set(["shardIndex", "shardCount"]);
const NODE_POWER_STRIP_KEYS: ReadonlySet<string> = new Set([
  "nodeIds",
  "node_ids",
  "shardIndex",
  "shardCount",
]);

function planEvalUnallocatedNotables(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const nodeIds = readOwnArray(params, "nodeIds");
  if (nodeIds !== null && nodeIds.length > 0) {
    const effectiveLanes = Math.min(laneCount, nodeIds.length);
    if (effectiveLanes <= 1) return null;
    const { buckets } = splitInterleaved(nodeIds, effectiveLanes);
    const rest = omitOwnKeys(params, SHARD_META_KEYS);
    const shards = buckets.map((slice) => ({ ...rest, nodeIds: slice }));
    return {
      method: "eval_unallocated_notables",
      candidateCount: nodeIds.length,
      shards,
      merge: (responses) => mergeNotableResponses(responses, true),
    };
  }
  if (laneCount <= 1) return null;
  const shards = Array.from({ length: laneCount }, (_, idx) => ({
    ...params,
    shardIndex: idx,
    shardCount: laneCount,
  }));
  return {
    method: "eval_unallocated_notables",
    candidateCount: 800,
    shards,
    merge: (responses) => mergeNotableResponses(responses, false),
  };
}

function planEvalNodePaths(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const candidates = readOwnArray(params, "candidates") ?? [];
  const effectiveLanes = Math.min(laneCount, candidates.length);
  if (effectiveLanes <= 1) return null;
  const { buckets, origIndices } = splitInterleaved(candidates, effectiveLanes);
  const shards = buckets.map((slice) => ({ ...params, candidates: slice }));
  return {
    method: "eval_node_paths",
    candidateCount: candidates.length,
    shards,
    merge: (responses) => {
      const primary = responses[0] ?? {};
      const merged = reassembleByIndex(
        candidates.length,
        origIndices,
        responses.map((r) => readOwnArray(r, "results") ?? []),
      );
      return {
        ...primary,
        results: merged,
        evaluatedCount: merged.length,
        elapsedMs: maxElapsed(responses),
      };
    },
  };
}

function sortNodePowerReport(rows: Array<Record<string, unknown>>, lowerIsBetter: boolean): void {
  rows.sort((a, b) => {
    const pa = readNum(a, "power", 0);
    const pb = readNum(b, "power", 0);
    const diff = lowerIsBetter ? pa - pb : pb - pa;
    if (diff !== 0) return diff;
    return readNum(a, "id", 0) - readNum(b, "id", 0);
  });
}

function planNodePower(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const explicitIds = readOwnArray(params, "nodeIds") ?? readOwnArray(params, "node_ids");

  if (explicitIds !== null && explicitIds.length > 0) {
    const effectiveLanes = Math.min(laneCount, explicitIds.length);
    if (effectiveLanes <= 1) return null;
    const { buckets } = splitInterleaved(explicitIds, effectiveLanes);
    const rest = omitOwnKeys(params, NODE_POWER_STRIP_KEYS);
    const shards = buckets.map((slice) => ({ ...rest, nodeIds: slice }));
    return {
      method: "node_power",
      candidateCount: explicitIds.length,
      shards,
      merge: (responses) => {
        const primary = responses[0] ?? {};
        const report: Array<Record<string, unknown>> = [];
        const missingIds: unknown[] = [];
        const lockedIds: unknown[] = [];
        for (const res of responses) {
          const rows = readOwnArray(res, "report");
          if (rows !== null) {
            for (const row of rows) {
              if (isRecord(row)) report.push(row);
            }
          }
          const missing = readOwnArray(res, "missingNodeIds");
          if (missing !== null) missingIds.push(...missing);
          const locked = readOwnArray(res, "lockedNodeIds");
          if (locked !== null) lockedIds.push(...locked);
        }
        sortNodePowerReport(report, ownValue(primary, "lowerIsBetter") === true);
        const out: Record<string, unknown> = {
          ...primary,
          report,
          filteredNodeIds: [...explicitIds],
          elapsedMs: maxElapsed(responses),
        };
        if (missingIds.length > 0) out.missingNodeIds = missingIds;
        else delete out.missingNodeIds;
        if (lockedIds.length > 0) out.lockedNodeIds = lockedIds;
        else delete out.lockedNodeIds;
        return out;
      },
    };
  }

  if (laneCount <= 1) return null;
  const shards = Array.from({ length: laneCount }, (_, idx) => ({
    ...params,
    shardIndex: idx,
    shardCount: laneCount,
  }));
  return {
    method: "node_power",
    candidateCount: 200,
    shards,
    merge: (responses) => {
      const primary = responses[0] ?? {};
      const report: Array<Record<string, unknown>> = [];
      for (const res of responses) {
        const rows = readOwnArray(res, "report");
        if (rows !== null) {
          for (const row of rows) {
            if (isRecord(row)) report.push(row);
          }
        }
      }
      sortNodePowerReport(report, ownValue(primary, "lowerIsBetter") === true);
      return {
        ...primary,
        report,
        elapsedMs: maxElapsed(responses),
      };
    },
  };
}

function planEvalCompareSlots(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const entries = readOwnArray(params, "entries") ?? [];
  const effectiveLanes = Math.min(laneCount, entries.length);
  if (effectiveLanes <= 1) return null;
  const { buckets, origIndices } = splitInterleaved(entries, effectiveLanes);
  const shards = buckets.map((slice) => ({ ...params, entries: slice }));
  return {
    method: "eval_compare_slots",
    candidateCount: entries.length,
    shards,
    merge: (responses) => {
      const primary = responses[0] ?? {};
      const merged = reassembleByIndex(
        entries.length,
        origIndices,
        responses.map((r) => readOwnArray(r, "results") ?? []),
      );
      return {
        ...primary,
        results: merged,
        elapsedMs: maxElapsed(responses),
      };
    },
  };
}

function planRankSupports(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const candidates = readOwnArray(params, "candidates") ?? [];
  const effectiveLanes = Math.min(laneCount, candidates.length);
  if (effectiveLanes <= 1) return null;
  const { buckets, origIndices } = splitInterleaved(candidates, effectiveLanes);
  const shards = buckets.map((slice) => ({ ...params, candidates: slice }));
  return {
    method: "rank_supports",
    candidateCount: candidates.length,
    shards,
    merge: (responses) => {
      const primary = responses[0] ?? {};
      const mergedResults = reassembleByIndex(
        candidates.length,
        origIndices,
        responses.map((r) => readOwnArray(r, "results") ?? []),
      );
      const drift: string[] = [];
      let allVerified = true;
      for (const res of responses) {
        if (ownValue(res, "verified") !== true) allVerified = false;
        const resDrift = readOwnArray(res, "drift");
        if (resDrift !== null) {
          for (const d of resDrift) {
            if (typeof d === "string") drift.push(d);
          }
        }
      }
      const out: Record<string, unknown> = {
        ...primary,
        results: mergedResults,
        evaluatedCount: mergedResults.length,
        verified: allVerified,
        drift,
        elapsedMs: maxElapsed(responses),
      };
      const primaryShadowResults = ownValue(primary, "shadowResults");
      if (isRecord(primaryShadowResults)) {
        const mergedShadows: Record<string, unknown> = {};
        for (const shadowName of Object.keys(primaryShadowResults)) {
          if (!isSafeDynamicKey(shadowName)) continue;
          const primaryShadow = ownValue(primaryShadowResults, shadowName);
          if (!isRecord(primaryShadow)) continue;
          const mergedShadowRows = reassembleByIndex(
            candidates.length,
            origIndices,
            responses.map((r) => {
              const rawShadowMap = ownValue(r, "shadowResults");
              const srMap = isRecord(rawShadowMap) ? rawShadowMap : null;
              const sr = srMap !== null ? ownValue(srMap, shadowName) : undefined;
              return isRecord(sr) ? (readOwnArray(sr, "results") ?? []) : [];
            }),
          );
          Object.defineProperty(mergedShadows, shadowName, {
            value: {
              ...primaryShadow,
              results: mergedShadowRows,
            },
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        out.shadowResults = mergedShadows;
      }
      return out;
    },
  };
}

export function planBatchShards(
  method: ElasticBatchMethod,
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  if (laneCount <= 1 || hasExplicitSharding(params)) {
    return null;
  }
  switch (method) {
    case "eval_unallocated_notables":
      return planEvalUnallocatedNotables(params, laneCount);
    case "eval_node_paths":
      return planEvalNodePaths(params, laneCount);
    case "node_power":
      return planNodePower(params, laneCount);
    case "eval_compare_slots":
      return planEvalCompareSlots(params, laneCount);
    case "rank_supports":
      return planRankSupports(params, laneCount);
  }
}
