// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  type discoverRuntimeTreeTopology,
  ensureSlotRedTextGate,
  inspectEquippedItems,
} from "@pob4agents/analyzer";
import {
  GAME_ID,
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { callEvalNodePaths } from "@pob4agents/lua-bridge";
import {
  DEFAULT_PRUNE_MAX_CLUSTER_SIZE,
  type EvaluatedPruneBranch,
  enumeratePrunableBranches,
  MAX_PRUNE_CLUSTER_SIZE,
  type PrunableBranch,
  pruneNodes,
  rankEvaluatedPruneBranches,
  type TreeGraph,
} from "@pob4agents/solvers";
import type { DaemonRpcHost } from "../types.js";

type DiscoveredTopology = Awaited<ReturnType<typeof discoverRuntimeTreeTopology>>;

const JEWEL_SLOT_NODE_RE = /^Jewel\s+(\d+)$/i;

function readNumList(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = obj[key];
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

function readRecordList(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown>[] {
  const raw = obj[key];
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

export function resolveNodePowerStat(metric: string): string {
  const norm = metric.trim();
  if (norm.length === 0 || norm.toLowerCase() === "balanced") {
    return "CombinedDPS";
  }
  return norm;
}

export interface DiscoveredSocketOccupancy {
  readonly occupiedSocketIds: ReadonlySet<number>;
  readonly emptySocketIds: ReadonlySet<number>;
  readonly allocatedTotal: number;
  readonly allocatedOccupied: number;
  readonly allocatedEmptyIds: readonly number[];
}

export async function discoverSocketOccupancy(
  worker: AnalyzerWorker,
  topology: DiscoveredTopology,
  allocatedIds: readonly number[],
): Promise<DiscoveredSocketOccupancy> {
  const allocSet = new Set<number>(allocatedIds);
  const allocatedSocketIds = topology.jewelSockets
    .filter((s) => allocSet.has(s.nodeId))
    .map((s) => s.nodeId);
  const occupied = new Set<number>();

  try {
    const itemsRes = await inspectEquippedItems(worker, { includeRaw: false });
    for (const sl of itemsRes.slots) {
      if (sl.inactive === true) {
        continue;
      }
      const rawNodeId = readOptionalNumber(sl, "nodeId");
      const slotName = readStringOr(sl, "name");
      const nameMatch = JEWEL_SLOT_NODE_RE.exec(slotName);
      const socketNodeId =
        rawNodeId !== undefined && rawNodeId > 0
          ? Math.trunc(rawNodeId)
          : nameMatch?.[1] !== undefined
            ? Number.parseInt(nameMatch[1], 10)
            : null;
      if (socketNodeId === null || !allocSet.has(socketNodeId)) {
        continue;
      }
      const selId =
        readOptionalNumber(sl, "selItemId") ??
        readOptionalNumber(sl, "selectedId") ??
        readOptionalNumber(sl, "itemId") ??
        0;
      if (selId > 0) {
        occupied.add(socketNodeId);
      }
    }
  } catch {
    // Keep conservative empty occupied map if items inspection fails.
  }

  const emptyIds = allocatedSocketIds.filter((id) => !occupied.has(id)).sort((a, b) => a - b);
  return {
    occupiedSocketIds: occupied,
    emptySocketIds: new Set<number>(emptyIds),
    allocatedTotal: allocatedSocketIds.length,
    allocatedOccupied: occupied.size,
    allocatedEmptyIds: emptyIds,
  };
}

export function prioritizePruneEvalCandidates(
  branches: readonly PrunableBranch[],
  cap: number,
): readonly PrunableBranch[] {
  if (branches.length <= cap) {
    return branches;
  }
  const emptySocks: PrunableBranch[] = [];
  const longDetours: PrunableBranch[] = [];
  const wheels: PrunableBranch[] = [];
  const shortTwigs: PrunableBranch[] = [];
  const rest: PrunableBranch[] = [];
  for (const br of branches) {
    if (br.kind === "empty_socket" || br.includesEmptySocketIds.length > 0) {
      emptySocks.push(br);
    } else if (br.pointsFreed >= 5) {
      longDetours.push(br);
    } else if (br.kind === "wheel" || br.kind === "wheel_spur") {
      wheels.push(br);
    } else if (br.pointsFreed <= 3) {
      shortTwigs.push(br);
    } else {
      rest.push(br);
    }
  }
  longDetours.sort((a, b) => b.pointsFreed - a.pointsFreed || a.anchorNodeId - b.anchorNodeId);
  return [...emptySocks, ...longDetours, ...wheels, ...shortTwigs, ...rest].slice(0, cap);
}

export function toCompatPruneRow(
  br: EvaluatedPruneBranch,
  metric: string,
): Record<string, unknown> {
  const primaryLoss = metric.toLowerCase() === "totalehp" ? -br.ehpDelta : -br.dpsDelta;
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
    includesEmptySocketIds: br.includesEmptySocketIds,
    includesOccupiedSocketIds: br.includesOccupiedSocketIds,
  };
}

export interface LivePruneContext {
  readonly host: DaemonRpcHost;
  readonly worker: AnalyzerWorker;
  readonly params: Readonly<Record<string, unknown>>;
  readonly target: string | undefined;
  readonly metric: string;
  readonly limit: number;
  readonly charLevel: number;
  readonly topology: DiscoveredTopology;
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly allocSet: ReadonlySet<number>;
  readonly independentRootIds: ReadonlySet<number>;
  readonly pruneLossMap: Map<number, number>;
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
  const rec = host.requireLoadedSlot(target);
  const gate = await ensureSlotRedTextGate(rec, worker);
  const protectedIds = new Set(readNumList(params, "protectedNodeIds"));
  const maxClusterSize = Math.max(
    1,
    Math.min(
      MAX_PRUNE_CLUSTER_SIZE,
      Math.trunc(readOptionalNumber(params, "maxClusterSize") ?? DEFAULT_PRUNE_MAX_CLUSTER_SIZE),
    ),
  );
  const includeUnsafe = readOptionalBoolean(params, "includeUnsafe") === true;
  const includeOccupiedSockets = readOptionalBoolean(params, "includeOccupiedSockets") === true;
  const socketOcc = await discoverSocketOccupancy(worker, topology, allocatedIds);

  const enumerated = enumeratePrunableBranches({
    graph,
    allocatedIds,
    characterLevel: charLevel,
    occupiedSocketIds: socketOcc.occupiedSocketIds,
    emptySocketIds: socketOcc.emptySocketIds,
    protectedNodeIds: protectedIds,
    independentRootIds,
    maxClusterSize,
    includeOccupiedSockets,
    includeLongOccupiedSocketDetours: true,
  });

  const evalCap = Math.max(48, Math.trunc(limit) * 3);
  const evalBranches = prioritizePruneEvalCandidates(enumerated, evalCap);

  if (evalBranches.length > 0 && worker.getCaps().evalNodePaths === true) {
    const evalRes = await callEvalNodePaths(
      worker,
      {
        candidates: evalBranches.map((br) => ({
          key: br.key,
          mode: "remove",
          nodeIds: br.nodeIds,
        })),
      },
      60_000,
    );
    const byKey = new Map(evalRes.results.map((r) => [r.key, r]));
    const ranked = rankEvaluatedPruneBranches({
      branches: evalBranches,
      baseStats: evalRes.baseStats,
      evalResultsByKey: byKey,
      limit,
    });
    const safeRows = ranked.safe.map((b) => toCompatPruneRow(b, metric));
    const protectedRows = ranked.protected.map((b) => toCompatPruneRow(b, metric));
    const baseDps =
      ownValue(evalRes.baseStats, ranked.dpsKey) ?? ownValue(evalRes.baseStats, "CombinedDPS") ?? 0;
    const baseEhp = ownValue(evalRes.baseStats, "TotalEHP") ?? 0;
    return appendRedTextGateWarningIfNeeded(rec, gate, readNonBlankString(params, "red_text_ack"), {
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
      safeCount: ranked.safe.length,
      protectedCount: ranked.protected.length,
      socketSummary: {
        allocatedTotal: socketOcc.allocatedTotal,
        allocatedOccupied: socketOcc.allocatedOccupied,
        allocatedEmptyIds: socketOcc.allocatedEmptyIds,
      },
      safeCandidates: safeRows,
      protectedCandidates: protectedRows,
      candidates: includeUnsafe ? [...safeRows, ...protectedRows] : safeRows,
    });
  }

  const npStat = resolveNodePowerStat(metric);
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
    limit,
  });
  return appendRedTextGateWarningIfNeeded(rec, gate, readNonBlankString(params, "red_text_ack"), {
    ok: true,
    game: GAME_ID,
    mode: "prune",
    topologySource: topology.source,
    characterLevel: charLevel,
    metric,
    maxClusterSize,
    candidates,
  });
}
