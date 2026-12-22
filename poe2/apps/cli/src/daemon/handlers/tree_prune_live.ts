// SPDX-License-Identifier: GPL-3.0-only
import {
  type AllocatedTreeResult,
  type AnalyzerWorker,
  detectSocketOccupancyFromItems,
  type discoverRuntimeTreeTopology,
  type EquippedItemsResult,
  enforceSlotRedTextGate,
  ensureSlotRedTextGate,
  evaluatePruneBranchesLive,
  inspectEquippedItems,
  preparePruneBranchInventory,
  type RedTextGateDecision,
  resolveNodePowerStatsForMetric,
  stampRedTextGateDecision,
} from "@pob4agents/analyzer";
import {
  GAME_ID,
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import type { TreeOptimizeMetric } from "@pob4agents/schema";
import {
  computeConcreteMetricDelta,
  DEFAULT_PRUNE_EVAL_CAP,
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  type EvaluatedPruneBranch,
  MAX_PRUNE_CLUSTER_SIZE,
  pruneNodes,
  type TreeGraph,
  validateProtectedNodeIds,
} from "@pob4agents/solvers";
import type { DaemonRpcHost } from "../types.js";

type DiscoveredTopology = Awaited<ReturnType<typeof discoverRuntimeTreeTopology>>;

export function readNumList(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = ownValue(obj, key);
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(Math.trunc(item));
    }
  }
  return out;
}

export function readRecordList(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown>[] {
  const raw = ownValue(obj, key);
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    if (isRecord(item)) {
      out.push(item);
    }
  }
  return out;
}

export function toCompatPruneRow(
  br: EvaluatedPruneBranch,
  metric: string,
  baseStats?: Readonly<Record<string, number>>,
  outputStats?: Readonly<Record<string, number>>,
): Record<string, unknown> {
  const metricLow = metric.trim().toLowerCase();
  let primaryLoss: number;
  if (baseStats !== undefined && outputStats !== undefined) {
    const info = computeConcreteMetricDelta(baseStats, outputStats, metric, br.dpsKey);
    primaryLoss = metricLow === "balanced" ? -info.pct : -info.delta;
  } else {
    primaryLoss = metricLow === "totalehp" ? -br.ehpDelta : -br.dpsDelta;
  }
  return {
    nodeId: br.anchorNodeId,
    name: br.label,
    ...(br.labelZh !== undefined ? { nameZh: br.labelZh } : {}),
    kind: br.kind,
    isAscendancy: false,
    removedClusterIds: br.nodeIds,
    pointsFreed: br.pointsFreed,
    metricName: metric,
    metricLoss: primaryLoss,
    lossPerPoint: Number((primaryLoss / Math.max(1, br.pointsFreed)).toFixed(4)),
    dpsDelta: br.dpsDelta,
    dpsPct: br.dpsPct,
    dpsPctPerPt: br.dpsPctPerPt,
    ehpDelta: br.ehpDelta,
    ehpPct: br.ehpPct,
    ehpPctPerPt: br.ehpPctPerPt,
    spiritUnreservedDelta: br.spiritUnreservedDelta,
    goldRespecCost: br.goldRespecCost,
    priorityTier: br.priorityTier,
    safe: br.guardrails.safe,
    guardrails: br.guardrails,
    ...(br.guardrails.protectionTag !== undefined
      ? { protectionTag: br.guardrails.protectionTag }
      : {}),
    ...(br.parentProtectedCluster !== undefined
      ? { parentProtectedCluster: br.parentProtectedCluster }
      : {}),
    includesEmptySocketIds: br.includesEmptySocketIds,
    includesOccupiedSocketIds: br.includesOccupiedSocketIds,
  };
}

export interface LivePruneContext {
  readonly host: DaemonRpcHost;
  readonly worker: AnalyzerWorker;
  readonly treeState?:
    | (Pick<AllocatedTreeResult, "allocatedNodes" | "alternateClassStartNodes"> & {
        readonly weaponSetState?: Readonly<Record<string, unknown>> | undefined;
      })
    | undefined;
  readonly params: Readonly<Record<string, unknown>>;
  readonly target: string | undefined;
  readonly metric: TreeOptimizeMetric;
  readonly limit: number;
  readonly charLevel: number;
  readonly topology: DiscoveredTopology;
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly allocSet: ReadonlySet<number>;
  readonly independentRootIds: ReadonlySet<number>;
  readonly itemsRes?: EquippedItemsResult | null | undefined;
  readonly pruneLossMap: Map<number, number>;
  readonly gateDecision?: RedTextGateDecision | undefined;
}

export async function handleLivePruneMode(ctx: LivePruneContext): Promise<Record<string, unknown>> {
  const {
    host,
    worker,
    params,
    target,
    metric,
    limit,
    charLevel,
    topology,
    graph,
    allocatedIds,
    independentRootIds,
  } = ctx;
  const clampedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  let decision = ctx.gateDecision;
  if (decision === undefined) {
    const rec = host.requireLoadedSlot(target);
    const gate = await ensureSlotRedTextGate(rec, worker);
    decision = enforceSlotRedTextGate(rec, gate, {
      ack: readNonBlankString(params, "red_text_ack"),
      autonomous: readOptionalBoolean(params, "autonomous") === true,
    });
  }
  const rawProtectedIds = readNumList(params, "protectedNodeIds");
  const validatedProtect = validateProtectedNodeIds(rawProtectedIds, graph, allocatedIds);
  const protectedIds = new Set(validatedProtect.validIds);
  const protectWarnings = validatedProtect.warnings;
  const maxClusterSize = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(readOptionalNumber(params, "maxClusterSize") ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );
  const includeUnsafe = readOptionalBoolean(params, "includeUnsafe") === true;
  const includeOccupiedSockets = readOptionalBoolean(params, "includeOccupiedSockets") === true;
  const itemsRes =
    ctx.itemsRes !== undefined
      ? ctx.itemsRes
      : await inspectEquippedItems(worker, { includeRaw: false }).catch(() => null);
  const socketOcc = detectSocketOccupancyFromItems(itemsRes, topology, allocatedIds);
  const effectiveTreeState: Pick<
    AllocatedTreeResult,
    "allocatedNodes" | "alternateClassStartNodes"
  > & { readonly weaponSetState?: Readonly<Record<string, unknown>> | undefined } =
    ctx.treeState ?? { allocatedNodes: allocatedIds };

  const inventory = preparePruneBranchInventory({
    graph,
    treeState: effectiveTreeState,
    characterLevel: charLevel,
    socketOcc,
    protectedNodeIds: protectedIds,
    independentRootIds,
    maxClusterSize,
    includeOccupiedSockets,
    includeLongOccupiedSocketDetours: true,
  });
  const enumerated = inventory.prunableAll;

  if (enumerated.length > 0 && worker.getCaps().evalNodePaths === true) {
    const {
      pruneEval: evalRes,
      pruneRanked: ranked,
      pruneWarnings,
      redTextProtectionDegraded,
      weaponSetProtectionDegraded,
    } = await evaluatePruneBranchesLive(worker, {
      graph,
      inventory,
      socketOcc,
      limit: clampedLimit,
      evalCap: DEFAULT_PRUNE_EVAL_CAP,
    });
    const allWarnings = [...protectWarnings, ...pruneWarnings];
    const byKey = new Map(evalRes.results.map((r) => [r.key, r]));
    const safeRows = ranked.safe.map((b) =>
      toCompatPruneRow(b, metric, evalRes.baseStats, byKey.get(b.key)?.outputStats),
    );
    const protectedRows = ranked.protected.map((b) =>
      toCompatPruneRow(b, metric, evalRes.baseStats, byKey.get(b.key)?.outputStats),
    );
    const baseDps =
      ownValue(evalRes.baseStats, ranked.dpsKey) ?? ownValue(evalRes.baseStats, "CombinedDPS") ?? 0;
    const baseEhp = ownValue(evalRes.baseStats, "TotalEHP") ?? 0;
    return stampRedTextGateDecision(
      {
        ok: true,
        game: GAME_ID,
        mode: "prune",
        topologySource: topology.source,
        characterLevel: charLevel,
        metric,
        dpsKey: ranked.dpsKey,
        baseDps,
        baseEhp,
        maxClusterSize,
        totalBranchesFound: enumerated.length,
        evaluatedCount: evalRes.evaluatedCount,
        evaluatedBranches: evalRes.evaluatedCount,
        totalEnumeratedBranches: enumerated.length,
        safeCount: ranked.safe.length,
        safeTotalCount: ranked.safeTotalCount,
        protectedCount: ranked.protected.length,
        protectedTotalCount: ranked.protectedTotalCount,
        socketSummary: {
          allocatedTotal: socketOcc.allocatedTotal,
          allocatedOccupied: socketOcc.allocatedOccupied,
          allocatedEmptyIds: socketOcc.allocatedEmptyIds,
        },
        safeCandidates: safeRows,
        protectedCandidates: protectedRows,
        candidates: includeUnsafe ? [...safeRows, ...protectedRows] : safeRows,
        ...(redTextProtectionDegraded ? { redTextProtectionDegraded: true } : {}),
        ...(weaponSetProtectionDegraded ? { weaponSetProtectionDegraded: true } : {}),
        ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      },
      decision,
    );
  }

  const npStat = resolveNodePowerStatsForMetric(metric)[0] ?? "CombinedDPS";
  try {
    const npRes = await worker.call("node_power", { maxDepth: 4, stat: npStat }, 30_000);
    for (const row of readRecordList(npRes, "report")) {
      const nid = readOptionalNumber(row, "id") ?? readOptionalNumber(row, "nodeId");
      const val = readOptionalNumber(row, "power") ?? readOptionalNumber(row, "dpsPct");
      if (
        nid !== undefined &&
        val !== undefined &&
        (row.allocated === true || ctx.allocSet.has(Math.trunc(nid)))
      ) {
        ctx.pruneLossMap.set(Math.trunc(nid), -val);
      }
    }
  } catch {
    // Keep engine-only values; never mix offline regex scores.
  }
  const candidates = pruneNodes({
    graph,
    allocatedIds,
    characterLevel: charLevel,
    metricName: metric,
    nodeMetricLoss: ctx.pruneLossMap,
    protectedNodeIds: protectedIds,
    independentRootIds,
    maxClusterSize,
    limit: clampedLimit,
  });
  return stampRedTextGateDecision(
    {
      ok: true,
      game: GAME_ID,
      mode: "prune",
      topologySource: topology.source,
      characterLevel: charLevel,
      metric,
      maxClusterSize,
      candidates,
      ...(protectWarnings.length > 0 ? { warnings: [...protectWarnings] } : {}),
    },
    decision,
  );
}
