// SPDX-License-Identifier: GPL-3.0-only
/**
 * Candidate measurement executors for `pob2 ablate`.
 *
 * Passive nodes prefer the zero-residue `eval_node_paths` batch kernel
 * (`mode: "remove"`) when supported for the active metric; gems, items, config
 * switches, and fallback nodes execute through CoW `runWhatIf` with drift
 * verification and a consecutive-failure early-stop guardrail.
 */
import { AppError, isRecord, ownValue } from "@pob4agents/core";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import type { EvalNodePathCandidate } from "@pob4agents/schema";
import { detectEhpMonotonicityAnomaly } from "@pob4agents/solvers";
import { runWhatIf, type WhatIfExecutionResult } from "../what_if/what_if.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { AblateCandidate, AblateMetric } from "./candidates.js";
import {
  type AblateMeasurement,
  type BaselineMetricSelection,
  pairCombinations,
  readDpsDelta,
  readEhpDelta,
  selectBaselineDps,
  selectBaselineEhp,
} from "./rank.js";

/** Stop a serial CoW run early once this many consecutive initial candidates fail. */
export const ABLATE_EARLY_STOP_STREAK = 5;

const EVAL_NODE_PATHS_SUPPORTED_KEYS = new Set<string>([
  "FullDPS",
  "CombinedDPS",
  "TotalDPS",
  "TotalDotDPS",
  "TotalEHP",
]);

export interface BaselineContext {
  readonly dps: BaselineMetricSelection;
  readonly ehp: BaselineMetricSelection;
  /** Complete baseline engine stats so unchanged *MaximumHitTaken / chassis keys stay present. */
  readonly rawStats: Readonly<Record<string, unknown>>;
}

export function sanitizeErrorSnippet(raw: string): string {
  const compact = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  return compact.length <= 200 ? compact : `${compact.slice(0, 197)}...`;
}

export function readBaselineContext(stats: Readonly<Record<string, unknown>>): BaselineContext {
  return {
    dps: selectBaselineDps(stats),
    ehp: selectBaselineEhp(stats),
    rawStats: stats,
  };
}

function readPinnedFiniteStat(
  stats: Readonly<Record<string, unknown>>,
  key: string | null,
): number | null {
  if (key === null) {
    return null;
  }
  const value = ownValue(stats, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function resolveWhatIfMetricDelta(
  res: WhatIfExecutionResult,
  selection: BaselineMetricSelection,
  kind: AblateMetric,
): number | null {
  if (selection.key === null) {
    return null;
  }
  const direct =
    kind === "dps"
      ? readDpsDelta(res.delta, selection.key)
      : readEhpDelta(res.delta, selection.key);
  if (direct !== null) {
    return direct;
  }
  // If `diffDigest` emitted a row for this stat without a finite numeric delta,
  // the after-value became non-finite or missing rather than unchanged.
  if (res.diff.deltas.some((row) => row.stat === selection.key)) {
    return null;
  }
  if (kind === "dps" && selection.key === res.after.primaryDpsKey) {
    if (typeof res.after.primaryDps !== "number" || !Number.isFinite(res.after.primaryDps)) {
      return null;
    }
  }
  if (kind === "ehp" && selection.key === "TotalEHP") {
    if (typeof res.after.totalEhp !== "number" || !Number.isFinite(res.after.totalEhp)) {
      return null;
    }
  }
  // Every DPS_METRIC_KEYS / EHP_METRIC_KEYS key is in CORE_STAT_KEYS; when the
  // baseline had a finite value and `diffDigest` omitted it, |after - before| < 1e-4.
  return selection.value !== null ? 0 : null;
}

function reconstructAfterStatsFromBaseline(
  baseStats: Readonly<Record<string, unknown>>,
  deltas: WhatIfExecutionResult["diff"]["deltas"],
): Readonly<Record<string, unknown>> {
  const merged = new Map<string, unknown>(Object.entries(baseStats));
  for (const row of deltas) {
    if (typeof row.after === "number" && Number.isFinite(row.after)) {
      merged.set(row.stat, row.after);
    }
  }
  return Object.fromEntries(merged);
}

export function measureFromWhatIf(
  res: WhatIfExecutionResult,
  baseline: BaselineContext,
): AblateMeasurement {
  const afterStats = reconstructAfterStatsFromBaseline(baseline.rawStats, res.diff.deltas);
  const ehpAnomaly = detectEhpMonotonicityAnomaly(baseline.rawStats, afterStats);
  return {
    dpsDelta: resolveWhatIfMetricDelta(res, baseline.dps, "dps"),
    ehpDelta: resolveWhatIfMetricDelta(res, baseline.ehp, "ehp"),
    verified: res.verified === true,
    ...(ehpAnomaly.isAnomalous && ehpAnomaly.warning !== undefined
      ? { ehpMonotonicityWarning: ehpAnomaly.warning }
      : {}),
  };
}

export function canUseEvalNodePaths(
  worker: AnalyzerWorker,
  metric: AblateMetric,
  baseline: BaselineContext,
): boolean {
  if (worker.getCaps().evalNodePaths !== true) {
    return false;
  }
  const activeKey = metric === "dps" ? baseline.dps.key : baseline.ehp.key;
  return activeKey !== null && EVAL_NODE_PATHS_SUPPORTED_KEYS.has(activeKey);
}

function extractBatchDelta(
  deltas: Readonly<Record<string, number>> | undefined,
  outputStats: Readonly<Record<string, number>> | undefined,
  baseStats: Readonly<Record<string, number>>,
  key: string | null,
): number | null {
  if (key === null || !EVAL_NODE_PATHS_SUPPORTED_KEYS.has(key)) {
    return null;
  }
  const rawDelta = deltas !== undefined ? ownValue(deltas, key) : undefined;
  if (typeof rawDelta === "number" && Number.isFinite(rawDelta)) {
    return roundTo(rawDelta, 2);
  }
  const after = outputStats !== undefined ? ownValue(outputStats, key) : undefined;
  const before = ownValue(baseStats, key);
  if (
    typeof after === "number" &&
    Number.isFinite(after) &&
    typeof before === "number" &&
    Number.isFinite(before)
  ) {
    return roundTo(after - before, 2);
  }
  return null;
}

export async function evaluateNodeCandidatesBatch(
  worker: AnalyzerWorker,
  nodeCandidates: readonly AblateCandidate[],
  baseline: BaselineContext,
  measurements: Map<string, AblateMeasurement>,
): Promise<boolean> {
  if (nodeCandidates.length === 0) {
    return true;
  }
  const batchCandidates: EvalNodePathCandidate[] = [];
  for (const candidate of nodeCandidates) {
    const nodeId = candidate.spec.treeNode;
    if (typeof nodeId === "number" && Number.isSafeInteger(nodeId) && nodeId > 0) {
      batchCandidates.push({
        key: candidate.id,
        mode: "remove",
        nodeIds: [nodeId],
      });
    }
  }
  if (batchCandidates.length !== nodeCandidates.length) {
    return false;
  }
  try {
    const evalRes = await callEvalNodePaths(
      worker,
      {
        candidates: batchCandidates,
        useFullDPS: baseline.dps.key === "FullDPS",
      },
      120_000,
    );
    const byKey = new Map(evalRes.results.map((row) => [row.key, row]));
    for (const candidate of nodeCandidates) {
      const row = byKey.get(candidate.id);
      if (row === undefined) {
        measurements.set(candidate.id, {
          dpsDelta: null,
          ehpDelta: null,
          verified: true,
          skippedReason: "missing eval_node_paths result",
        });
        continue;
      }
      if (row.error !== undefined) {
        measurements.set(candidate.id, {
          dpsDelta: null,
          ehpDelta: null,
          verified: true,
          skippedReason: sanitizeErrorSnippet(row.error),
        });
        continue;
      }
      const batchEhpAnomaly =
        row.outputStats !== undefined
          ? detectEhpMonotonicityAnomaly(evalRes.baseStats, row.outputStats)
          : undefined;
      measurements.set(candidate.id, {
        dpsDelta: extractBatchDelta(
          row.deltas,
          row.outputStats,
          evalRes.baseStats,
          baseline.dps.key,
        ),
        ehpDelta: extractBatchDelta(
          row.deltas,
          row.outputStats,
          evalRes.baseStats,
          baseline.ehp.key,
        ),
        verified: true,
        ...(batchEhpAnomaly?.isAnomalous === true && batchEhpAnomaly.warning !== undefined
          ? { ehpMonotonicityWarning: batchEhpAnomaly.warning }
          : {}),
      });
    }
    return true;
  } catch {
    return false;
  }
}

export async function evaluateCowCandidates(
  worker: AnalyzerWorker,
  cowCandidates: readonly AblateCandidate[],
  metric: AblateMetric,
  baseline: BaselineContext,
  measurements: Map<string, AblateMeasurement>,
  priorSuccessCount = 0,
): Promise<void> {
  let successCount = priorSuccessCount;
  let consecutiveFailures = 0;
  const failureSamples: Array<{ readonly id: string; readonly reason: string }> = [];

  for (const candidate of cowCandidates) {
    try {
      const res = await runWhatIf(worker, candidate.spec, { apply: false, full: true });
      const measurement = measureFromWhatIf(res, baseline);
      measurements.set(candidate.id, measurement);
      const primaryDelta = metric === "dps" ? measurement.dpsDelta : measurement.ehpDelta;
      if (primaryDelta === null) {
        if (successCount === 0) {
          consecutiveFailures += 1;
          failureSamples.push({
            id: candidate.id,
            reason: `no ${metric} stat reported by the engine`,
          });
        }
      } else {
        successCount += 1;
        consecutiveFailures = 0;
      }
    } catch (err) {
      const reason = sanitizeErrorSnippet(err instanceof Error ? err.message : String(err));
      measurements.set(candidate.id, {
        dpsDelta: null,
        ehpDelta: null,
        verified: false,
        skippedReason: reason,
      });
      // A rollback that failed can leave the build changed; every later row
      // would then be measured against the wrong baseline. Fail closed instead.
      const failureStats = await worker.call("get_stats", {});
      const failureRaw = isRecord(failureStats.stats) ? failureStats.stats : {};
      const driftedDps = readPinnedFiniteStat(failureRaw, baseline.dps.key);
      const driftedEhp = readPinnedFiniteStat(failureRaw, baseline.ehp.key);
      if (driftedDps !== baseline.dps.value || driftedEhp !== baseline.ehp.value) {
        throw new AppError(
          "POE2-ABLATE-INCOMPLETE",
          "BridgeError",
          `The build no longer matches the baseline after measuring '${sanitizeErrorSnippet(candidate.id)}'; the ranking would be unreliable.`,
          {
            exitCode: 5,
            details: {
              candidate: candidate.id,
              baseline: { dps: baseline.dps.value, ehp: baseline.ehp.value },
              after: { dps: driftedDps, ehp: driftedEhp },
            },
          },
        );
      }
      if (successCount === 0) {
        consecutiveFailures += 1;
        failureSamples.push({ id: candidate.id, reason });
      }
    }

    if (successCount === 0 && consecutiveFailures >= ABLATE_EARLY_STOP_STREAK) {
      const firstReason = failureSamples[0]?.reason ?? "unknown failure";
      throw new AppError(
        "POE2-ABLATE-INCOMPLETE",
        "BridgeError",
        `ablate stopped early after ${consecutiveFailures} consecutive failed/unmeasurable candidates (0 of ${cowCandidates.length} succeeded); first error: ${firstReason}`,
        {
          exitCode: 5,
          details: {
            earlyStopped: true,
            consecutiveFailures,
            evaluated: measurements.size,
            totalCandidates: cowCandidates.length,
            skipped: failureSamples.slice(0, 10),
          },
        },
      );
    }
  }
}

export async function evaluatePairInteractions(
  worker: AnalyzerWorker,
  poolCandidates: readonly AblateCandidate[],
  pairsLimit: number,
  metric: AblateMetric,
  baseline: BaselineContext,
  usedBatchNodes: boolean,
): Promise<{ readonly pairMeasurements: Map<string, number>; readonly skippedPairs: number }> {
  const pairMeasurements = new Map<string, number>();
  let skippedPairs = 0;
  if (pairsLimit <= 0) {
    return { pairMeasurements, skippedPairs };
  }

  const combos = pairCombinations(poolCandidates, pairsLimit);
  const batchPairs: Array<readonly [AblateCandidate, AblateCandidate, number, number]> = [];
  const cowPairs: Array<readonly [AblateCandidate, AblateCandidate]> = [];
  for (const combo of combos) {
    const [a, b] = combo;
    const nodeA = a.spec.treeNode;
    const nodeB = b.spec.treeNode;
    if (
      usedBatchNodes &&
      a.kind === "node" &&
      b.kind === "node" &&
      typeof nodeA === "number" &&
      Number.isSafeInteger(nodeA) &&
      nodeA > 0 &&
      typeof nodeB === "number" &&
      Number.isSafeInteger(nodeB) &&
      nodeB > 0
    ) {
      batchPairs.push([a, b, nodeA, nodeB]);
    } else {
      cowPairs.push(combo);
    }
  }

  if (batchPairs.length > 0) {
    const activeKey = metric === "dps" ? baseline.dps.key : baseline.ehp.key;
    try {
      const evalRes = await callEvalNodePaths(
        worker,
        {
          candidates: batchPairs.map(([a, b, nodeA, nodeB]) => ({
            key: `${a.id}+${b.id}`,
            mode: "remove" as const,
            nodeIds: [nodeA, nodeB],
          })),
          useFullDPS: baseline.dps.key === "FullDPS",
        },
        120_000,
      );
      const byKey = new Map(evalRes.results.map((row) => [row.key, row]));
      for (const [a, b] of batchPairs) {
        const pairKey = `${a.id}+${b.id}`;
        const row = byKey.get(pairKey);
        if (row === undefined || row.error !== undefined) {
          skippedPairs += 1;
          continue;
        }
        const delta = extractBatchDelta(row.deltas, row.outputStats, evalRes.baseStats, activeKey);
        if (delta === null) {
          skippedPairs += 1;
        } else {
          pairMeasurements.set(pairKey, -delta);
        }
      }
    } catch {
      for (const [a, b] of batchPairs) {
        cowPairs.push([a, b]);
      }
    }
  }

  for (const [a, b] of cowPairs) {
    try {
      const res = await runWhatIf(worker, { ops: [a.spec, b.spec] }, { apply: false, full: true });
      const measurement = measureFromWhatIf(res, baseline);
      const delta = metric === "dps" ? measurement.dpsDelta : measurement.ehpDelta;
      if (delta === null) {
        skippedPairs += 1;
      } else {
        // Stored as a positive loss, the convention rank.ts uses.
        pairMeasurements.set(`${a.id}+${b.id}`, -delta);
      }
    } catch {
      skippedPairs += 1;
    }
  }

  return { pairMeasurements, skippedPairs };
}
