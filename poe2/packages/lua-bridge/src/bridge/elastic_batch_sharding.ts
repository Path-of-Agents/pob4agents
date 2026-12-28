// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalNumber } from "@pob4agents/core";

export const DEFAULT_MIN_PARALLEL_CANDIDATES = 24;
export const DEFAULT_MIN_FREE_MEM_BYTES = Math.trunc(2.5 * 1024 * 1024 * 1024);
export const HARD_MAX_TOTAL_LANES = 3;

export type ElasticBatchMethod =
  | "eval_unallocated_notables"
  | "eval_node_paths"
  | "node_power"
  | "eval_compare_slots"
  | "rank_supports";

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

function reassembleByIndex(
  totalLength: number,
  origIndices: readonly (readonly number[])[],
  shardArrays: readonly (readonly unknown[])[],
): unknown[] {
  const merged = new Array<unknown>(totalLength);
  for (let lane = 0; lane < origIndices.length; lane += 1) {
    const indices = origIndices[lane] ?? [];
    const arr = shardArrays[lane] ?? [];
    for (let j = 0; j < indices.length; j += 1) {
      const targetIdx = indices[j];
      if (targetIdx !== undefined && targetIdx < totalLength) {
        merged[targetIdx] = arr[j];
      }
    }
  }
  return merged;
}

function readNum(obj: Readonly<Record<string, unknown>>, key: string, fallback = 0): number {
  const n = readOptionalNumber(obj, key);
  return n !== undefined && Number.isFinite(n) ? n : fallback;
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
  if (typeof params.shardCount === "number" && params.shardCount > 1) {
    return 0;
  }
  switch (method) {
    case "eval_unallocated_notables": {
      if (Array.isArray(params.nodeIds) && params.nodeIds.length > 0) {
        return params.nodeIds.length;
      }
      // Full tree scan covers ~800+ unallocated notables/keystones.
      return 800;
    }
    case "eval_node_paths":
      return Array.isArray(params.candidates) ? params.candidates.length : 0;
    case "node_power": {
      const ids = Array.isArray(params.nodeIds)
        ? params.nodeIds
        : Array.isArray(params.node_ids)
          ? params.node_ids
          : null;
      if (ids !== null && ids.length > 0) {
        return ids.length;
      }
      const depth =
        readOptionalNumber(params, "maxDepth") ?? readOptionalNumber(params, "max_depth");
      if (depth !== undefined && depth > 0 && depth < 2) {
        return 12;
      }
      return 200;
    }
    case "eval_compare_slots":
      return Array.isArray(params.entries) ? params.entries.length : 0;
    case "rank_supports":
      return Array.isArray(params.candidates) ? params.candidates.length : 0;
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
    if (Array.isArray(res.nodes)) {
      for (const item of res.nodes) {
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

function planEvalUnallocatedNotables(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  if (Array.isArray(params.nodeIds) && params.nodeIds.length > 0) {
    const effectiveLanes = Math.min(laneCount, params.nodeIds.length);
    if (effectiveLanes <= 1) return null;
    const { buckets } = splitInterleaved(params.nodeIds, effectiveLanes);
    const { shardIndex: _si, shardCount: _sc, ...rest } = params;
    const shards = buckets.map((nodeIds) => ({ ...rest, nodeIds }));
    return {
      method: "eval_unallocated_notables",
      candidateCount: params.nodeIds.length,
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
  const candidates = Array.isArray(params.candidates) ? params.candidates : [];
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
        responses.map((r) => (Array.isArray(r.results) ? r.results : [])),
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

function sortNodePowerReport(rows: Array<Record<string, unknown>>): void {
  rows.sort((a, b) => {
    const diff = readNum(b, "power", 0) - readNum(a, "power", 0);
    if (diff !== 0) return diff;
    return readNum(a, "id", 0) - readNum(b, "id", 0);
  });
}

function planNodePower(
  params: Readonly<Record<string, unknown>>,
  laneCount: number,
): BatchShardPlan | null {
  const explicitIds = Array.isArray(params.nodeIds)
    ? params.nodeIds
    : Array.isArray(params.node_ids)
      ? params.node_ids
      : null;

  if (explicitIds !== null && explicitIds.length > 0) {
    const effectiveLanes = Math.min(laneCount, explicitIds.length);
    if (effectiveLanes <= 1) return null;
    const { buckets } = splitInterleaved(explicitIds, effectiveLanes);
    const { nodeIds: _n1, node_ids: _n2, shardIndex: _si, shardCount: _sc, ...rest } = params;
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
          if (Array.isArray(res.report)) {
            for (const row of res.report) {
              if (isRecord(row)) report.push(row);
            }
          }
          if (Array.isArray(res.missingNodeIds)) missingIds.push(...res.missingNodeIds);
          if (Array.isArray(res.lockedNodeIds)) lockedIds.push(...res.lockedNodeIds);
        }
        sortNodePowerReport(report);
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
        if (Array.isArray(res.report)) {
          for (const row of res.report) {
            if (isRecord(row)) report.push(row);
          }
        }
      }
      sortNodePowerReport(report);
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
  const entries = Array.isArray(params.entries) ? params.entries : [];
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
        responses.map((r) => (Array.isArray(r.results) ? r.results : [])),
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
  const candidates = Array.isArray(params.candidates) ? params.candidates : [];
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
        responses.map((r) => (Array.isArray(r.results) ? r.results : [])),
      );
      const drift: string[] = [];
      let allVerified = true;
      for (const res of responses) {
        if (res.verified !== true) allVerified = false;
        if (Array.isArray(res.drift)) {
          for (const d of res.drift) {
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
      if (isRecord(primary.shadowResults)) {
        const mergedShadows: Record<string, unknown> = {};
        for (const shadowName of Object.keys(primary.shadowResults)) {
          const primaryShadow = primary.shadowResults[shadowName];
          if (!isRecord(primaryShadow)) continue;
          const mergedShadowRows = reassembleByIndex(
            candidates.length,
            origIndices,
            responses.map((r) => {
              const sr = isRecord(r.shadowResults) ? r.shadowResults[shadowName] : undefined;
              return isRecord(sr) && Array.isArray(sr.results) ? sr.results : [];
            }),
          );
          mergedShadows[shadowName] = {
            ...primaryShadow,
            results: mergedShadowRows,
          };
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
  if (laneCount <= 1) {
    return null;
  }
  if (typeof params.shardCount === "number" && params.shardCount > 1) {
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
