// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readNonBlankString, readOptionalNumber } from "@pob4agents/core";
import { callEvalUnallocatedNotables } from "@pob4agents/lua-bridge";
import type { EvalUnallocatedNotableItem, TreeOptimizeMetric } from "@pob4agents/schema";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { resolveNodePowerStatsForMetric } from "./plan_helpers.js";

export interface NodePowerSignal {
  readonly power: number;
  readonly pathPower: number;
  readonly dpsPct?: number | undefined;
  readonly ehpPct?: number | undefined;
  readonly nameZh?: string | undefined;
}

const CONCRETE_EXTRA_METRICS: ReadonlySet<string> = new Set([
  "TotalDPS",
  "Life",
  "EnergyShield",
  "Armour",
  "Evasion",
  "Spirit",
]);

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function parseNodePowerMap(
  npRaw: Readonly<Record<string, unknown>>,
): Map<number, NodePowerSignal> {
  const out = new Map<number, NodePowerSignal>();
  const report = Array.isArray(npRaw.report) ? npRaw.report : [];
  for (const row of report) {
    if (!isRecord(row)) continue;
    const nid = readOptionalNumber(row, "id") ?? readOptionalNumber(row, "nodeId");
    if (nid === undefined) continue;
    const power = readOptionalNumber(row, "power") ?? 0;
    const pathPower = readOptionalNumber(row, "pathPower") ?? power;
    const nameZh = readNonBlankString(row, "nameZh");
    out.set(Math.trunc(nid), {
      power,
      pathPower,
      ...(nameZh !== undefined ? { nameZh } : {}),
    });
  }
  return out;
}

function notableBatchToPowerMap(
  nodes: readonly EvalUnallocatedNotableItem[],
  metric: TreeOptimizeMetric,
  baseDps: number,
  baseEhp: number,
  baseMetric: number | undefined,
): Map<number, NodePowerSignal> {
  const out = new Map<number, NodePowerSignal>();
  if (metric === "balanced") {
    let maxDps = 0;
    let maxEhp = 0;
    for (const n of nodes) {
      const d = baseDps > 0 ? n.dpsPct : n.dpsDelta;
      const e = baseEhp > 0 ? n.ehpPct : n.ehpDelta;
      if (d > maxDps) maxDps = d;
      if (e > maxEhp) maxEhp = e;
    }
    for (const n of nodes) {
      const d = baseDps > 0 ? n.dpsPct : n.dpsDelta;
      const e = baseEhp > 0 ? n.ehpPct : n.ehpDelta;
      const dpsNorm = maxDps > 0 && d > 0 ? (d / maxDps) * 100 : 0;
      const ehpNorm = maxEhp > 0 && e > 0 ? (e / maxEhp) * 100 : 0;
      const power = dpsNorm + 0.6 * ehpNorm;
      out.set(n.id, {
        power,
        pathPower: power,
        dpsPct: round3(n.dpsPct),
        ehpPct: round3(n.ehpPct),
        ...(n.nameZh !== undefined && n.nameZh.length > 0 ? { nameZh: n.nameZh } : {}),
      });
    }
    return out;
  }

  for (const n of nodes) {
    let power: number;
    if (metric === "TotalEHP") {
      power = baseEhp > 0 ? n.ehpPct : n.ehpDelta;
    } else if (CONCRETE_EXTRA_METRICS.has(metric)) {
      power = (baseMetric ?? 0) > 0 ? (n.metricPct ?? 0) : (n.metricDelta ?? 0);
    } else {
      power = baseDps > 0 ? n.dpsPct : n.dpsDelta;
    }
    out.set(n.id, {
      power,
      pathPower: power,
      dpsPct: round3(n.dpsPct),
      ehpPct: round3(n.ehpPct),
      ...(n.nameZh !== undefined && n.nameZh.length > 0 ? { nameZh: n.nameZh } : {}),
    });
  }
  return out;
}

/**
 * Fetch and merge engine-real passive signals for `metric`.
 * Prefers the single-pass `eval_unallocated_notables` Lua batch RPC (evaluates every unlocked
 * Notable + Keystone across Near/Mid/Far distances with both DPS & TotalEHP in one pass);
 * falls back to `node_power` (unlimited depth `maxDepth: 0`) when the batch kernel is absent.
 * Never swallows unexpected errors silently: appends a `[tree-plan-degraded]` warning.
 */
export async function fetchMergedNodePowerSignals(
  worker: AnalyzerWorker,
  metric: TreeOptimizeMetric,
  warnings: string[],
): Promise<Map<number, NodePowerSignal>> {
  const caps = worker.getCaps();
  if (caps.evalUnallocatedNotables === true) {
    try {
      const res = await callEvalUnallocatedNotables(
        worker,
        {
          includeKeystones: true,
          useFullDPS: metric === "FullDPS",
          ...(CONCRETE_EXTRA_METRICS.has(metric) ? { metric } : {}),
        },
        60_000,
      );
      if (res.errorCount > 0) {
        warnings.push(
          `[tree-plan-degraded] eval_unallocated_notables(${metric}) skipped ${res.errorCount} node(s) due to calculation errors.`,
        );
      }
      return notableBatchToPowerMap(res.nodes, metric, res.baseDps, res.baseEhp, res.baseMetric);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(
        `[tree-plan-degraded] eval_unallocated_notables(${metric}) failed (${msg}); falling back to node_power.`,
      );
    }
  }

  const depthParam = caps.nodePowerKernel === true ? { maxDepth: 0 } : {};
  const stats = resolveNodePowerStatsForMetric(metric);
  if (stats.length === 1) {
    const stat = stats[0] ?? "CombinedDPS";
    try {
      const npRaw = await worker.call("node_power", { stat, ...depthParam }, 45_000);
      return parseNodePowerMap(npRaw);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(
        `[tree-plan-degraded] node_power(${stat}) failed (${msg}); global passive & wheel prefilter coverage degraded.`,
      );
      return new Map();
    }
  }

  const maps: Map<number, NodePowerSignal>[] = [];
  for (const stat of stats) {
    try {
      const npRaw = await worker.call("node_power", { stat, ...depthParam }, 45_000);
      maps.push(parseNodePowerMap(npRaw));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(
        `[tree-plan-degraded] node_power(${stat}) failed (${msg}); balanced scan partially degraded.`,
      );
      maps.push(new Map());
    }
  }

  const dpsMap = maps[0] ?? new Map<number, NodePowerSignal>();
  const ehpMap = maps[1] ?? new Map<number, NodePowerSignal>();
  let maxDps = 0;
  let maxDpsPath = 0;
  for (const sig of dpsMap.values()) {
    if (sig.power > maxDps) maxDps = sig.power;
    if (sig.pathPower > maxDpsPath) maxDpsPath = sig.pathPower;
  }
  let maxEhp = 0;
  let maxEhpPath = 0;
  for (const sig of ehpMap.values()) {
    if (sig.power > maxEhp) maxEhp = sig.power;
    if (sig.pathPower > maxEhpPath) maxEhpPath = sig.pathPower;
  }

  const merged = new Map<number, NodePowerSignal>();
  const allIds = new Set<number>([...dpsMap.keys(), ...ehpMap.keys()]);
  for (const id of allIds) {
    const dSig = dpsMap.get(id);
    const eSig = ehpMap.get(id);
    const dpsNorm =
      maxDps > 0 && dSig !== undefined && dSig.power > 0 ? (dSig.power / maxDps) * 100 : 0;
    const ehpNorm =
      maxEhp > 0 && eSig !== undefined && eSig.power > 0 ? (eSig.power / maxEhp) * 100 : 0;
    const dpsPathNorm =
      maxDpsPath > 0 && dSig !== undefined && dSig.pathPower > 0
        ? (dSig.pathPower / maxDpsPath) * 100
        : 0;
    const ehpPathNorm =
      maxEhpPath > 0 && eSig !== undefined && eSig.pathPower > 0
        ? (eSig.pathPower / maxEhpPath) * 100
        : 0;
    const nameZh = dSig?.nameZh ?? eSig?.nameZh;
    merged.set(id, {
      power: dpsNorm + 0.6 * ehpNorm,
      pathPower: dpsPathNorm + 0.6 * ehpPathNorm,
      ...(nameZh !== undefined ? { nameZh } : {}),
    });
  }
  return merged;
}
