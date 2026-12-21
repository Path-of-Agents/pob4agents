// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { isRecord, readOptionalNumber, readStringOr } from "@pob4agents/core";
import { callEvalNodePaths, findTreeLua } from "@pob4agents/lua-bridge";
import {
  computeTreeHealthHints,
  DEFAULT_PRUNE_EVAL_CAP,
  evaluatePoe2PruneGuardrails,
  type TreeGraph,
  type TreeHealthHints,
} from "@pob4agents/solvers";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import {
  discoverRuntimeTreeTopology,
  parseTreeTopologyFromLua,
  type RuntimeTreeTopology,
} from "../jewel/topology.js";
import type { AnalyzerWorker } from "../worker_adapter.js";

interface CachedDiskTreeTopology {
  readonly stamp: string;
  readonly topology: RuntimeTreeTopology;
}

const diskTreeTopologyCache = new Map<string, CachedDiskTreeTopology>();

function loadCachedDiskTreeGraph(
  engineDir: string | undefined,
  treeVersion: string | undefined,
  treeLuaText?: string | undefined,
  switchContext?: {
    readonly className?: string | undefined;
    readonly ascendClassName?: string | undefined;
  },
): TreeGraph | undefined {
  if (treeLuaText !== undefined && treeLuaText.length > 0) {
    return topologyToTreeGraph(
      parseTreeTopologyFromLua(treeLuaText, treeVersion ?? "runtime", switchContext),
    ).graph;
  }
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return undefined;
  }
  const found = findTreeLua(engineDir, treeVersion);
  if (found === null) {
    return undefined;
  }
  let stamp = "missing";
  try {
    const st = fs.statSync(found.filePath);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    return undefined;
  }
  const cached = diskTreeTopologyCache.get(found.filePath);
  if (cached !== undefined && cached.stamp === stamp) {
    return topologyToTreeGraph(cached.topology, [], switchContext).graph;
  }
  try {
    const text = fs.readFileSync(found.filePath, "utf8");
    const topology = parseTreeTopologyFromLua(text, found.version);
    diskTreeTopologyCache.set(found.filePath, { stamp, topology });
    return topologyToTreeGraph(topology, [], switchContext).graph;
  } catch {
    return undefined;
  }
}

export function extractEmptySocketIdsFromTreeState(
  treeState: Readonly<Record<string, unknown>>,
  allocatedNodes: readonly number[],
): number[] {
  const rawSockets = Array.isArray(treeState.sockets) ? treeState.sockets : [];
  if (rawSockets.length === 0) {
    return [];
  }
  const allocSet = new Set<number>(allocatedNodes);
  const emptyIds: number[] = [];
  for (const s of rawSockets) {
    if (!isRecord(s) || s.charm === true) {
      continue;
    }
    const nid = readOptionalNumber(s, "nodeId");
    if (nid === undefined || !allocSet.has(Math.trunc(nid))) {
      continue;
    }
    const itemId = readOptionalNumber(s, "itemId") ?? 0;
    if (itemId <= 0) {
      emptyIds.push(Math.trunc(nid));
    }
  }
  emptyIds.sort((a, b) => a - b);
  return emptyIds;
}

export function extractAlternateStartIdsFromTreeState(
  treeState: Readonly<Record<string, unknown>>,
): ReadonlySet<number> | undefined {
  const raw = treeState.alternateClassStartNodes;
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const out = new Set<number>();
  for (const id of raw) {
    if (typeof id === "number" && Number.isFinite(id) && id > 0) {
      out.add(Math.trunc(id));
    }
  }
  return out.size > 0 ? out : undefined;
}

export interface ResolveTreeHealthHintsInput {
  readonly treeState: Readonly<Record<string, unknown>>;
  readonly allocatedNodes: readonly number[];
  readonly points?: Readonly<Record<string, unknown>> | undefined;
  readonly charLevel?: number | undefined;
  readonly stats?: Readonly<Record<string, unknown>> | undefined;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly occupiedSocketIds?: ReadonlySet<number> | undefined;
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly treeLuaText?: string | undefined;
  readonly graphOverride?: TreeGraph | undefined;
}

function resolveHealthHintsSwitchContext(input: ResolveTreeHealthHintsInput):
  | {
      readonly className?: string | undefined;
      readonly ascendClassName?: string | undefined;
    }
  | undefined {
  const className = (input.className ?? readStringOr(input.treeState, "className")).trim();
  const ascendClassName = (
    input.ascendClassName ?? readStringOr(input.treeState, "ascendClassName")
  ).trim();
  if (className.length === 0 && ascendClassName.length === 0) {
    return undefined;
  }
  return {
    ...(className.length > 0 ? { className } : {}),
    ...(ascendClassName.length > 0 ? { ascendClassName } : {}),
  };
}

export function resolveTreeHealthHints(input: ResolveTreeHealthHintsInput): TreeHealthHints {
  const emptySocketIds = extractEmptySocketIdsFromTreeState(input.treeState, input.allocatedNodes);
  const alternateStartNodeIds = extractAlternateStartIdsFromTreeState(input.treeState);
  const switchCtx = resolveHealthHintsSwitchContext(input);
  const graph =
    input.graphOverride ??
    loadCachedDiskTreeGraph(input.engineDir, input.treeVersion, input.treeLuaText, switchCtx);
  return computeTreeHealthHints({
    points: input.points,
    ...(input.charLevel !== undefined ? { charLevel: input.charLevel } : {}),
    allocatedNodes: input.allocatedNodes,
    graph,
    emptySocketIds,
    ...(input.occupiedSocketIds !== undefined
      ? { occupiedSocketIds: input.occupiedSocketIds }
      : {}),
    stats: input.stats,
    protectedNodeIds: input.protectedNodeIds,
    ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
  });
}

export async function resolveTreeHealthHintsLive(
  worker: AnalyzerWorker,
  input: ResolveTreeHealthHintsInput,
): Promise<TreeHealthHints> {
  const emptySocketIds = extractEmptySocketIdsFromTreeState(input.treeState, input.allocatedNodes);
  const alternateStartNodeIds = extractAlternateStartIdsFromTreeState(input.treeState);
  const switchCtx = resolveHealthHintsSwitchContext(input);
  let graph =
    input.graphOverride ??
    loadCachedDiskTreeGraph(input.engineDir, input.treeVersion, input.treeLuaText, switchCtx);
  const diskGraph = graph;
  if (
    input.graphOverride === undefined &&
    input.treeLuaText === undefined &&
    worker.getCaps().treeTopology === true &&
    (diskGraph === undefined || input.allocatedNodes.some((id) => !diskGraph.nodes.has(id)))
  ) {
    try {
      const topology = await discoverRuntimeTreeTopology(worker, {
        engineDir: input.engineDir ?? worker.engineDir,
        treeVersion: input.treeVersion,
        className: switchCtx?.className,
        ascendClassName: switchCtx?.ascendClassName,
      });
      if (topology.nodes.size > 0) {
        graph = topologyToTreeGraph(topology, [], switchCtx).graph;
      }
    } catch {
      // Keep disk graph fallback when runtime topology lookup fails.
    }
  }

  let stats = input.stats;
  if (stats === undefined) {
    try {
      const statsRes = await worker.call("get_stats", {});
      const rec = isRecord(statsRes.stats) ? statsRes.stats : statsRes;
      if (Object.keys(rec).length > 0) {
        stats = rec;
      }
    } catch {
      stats = undefined;
    }
  }

  const prelim = computeTreeHealthHints({
    points: input.points,
    ...(input.charLevel !== undefined ? { charLevel: input.charLevel } : {}),
    allocatedNodes: input.allocatedNodes,
    graph,
    emptySocketIds,
    ...(input.occupiedSocketIds !== undefined
      ? { occupiedSocketIds: input.occupiedSocketIds }
      : {}),
    stats,
    protectedNodeIds: input.protectedNodeIds,
    ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
  });

  if (
    graph === undefined ||
    prelim.deadTwigIds.length === 0 ||
    worker.getCaps().evalNodePaths !== true
  ) {
    return prelim;
  }

  const twigCandidates = prelim.deadTwigIds.slice(0, DEFAULT_PRUNE_EVAL_CAP);
  try {
    const evalRes = await callEvalNodePaths(
      worker,
      {
        candidates: twigCandidates.map((id) => ({
          key: `rm:${id}`,
          mode: "remove" as const,
          nodeIds: [id],
        })),
      },
      30_000,
    );
    const protectedIds = new Set<number>(input.protectedNodeIds ?? []);
    const byKey = new Map(evalRes.results.map((r) => [r.key, r]));
    for (const id of twigCandidates) {
      const row = byKey.get(`rm:${id}`);
      if (row === undefined || row.error !== undefined || row.outputStats === undefined) {
        continue;
      }
      if (!evaluatePoe2PruneGuardrails(evalRes.baseStats, row.outputStats, 1).safe) {
        protectedIds.add(id);
      }
    }
    const effectiveStats =
      stats !== undefined
        ? stats
        : Object.keys(evalRes.baseStats).length > 0
          ? evalRes.baseStats
          : undefined;
    if (protectedIds.size > (input.protectedNodeIds?.size ?? 0) || effectiveStats !== stats) {
      return computeTreeHealthHints({
        points: input.points,
        ...(input.charLevel !== undefined ? { charLevel: input.charLevel } : {}),
        allocatedNodes: input.allocatedNodes,
        graph,
        emptySocketIds,
        ...(input.occupiedSocketIds !== undefined
          ? { occupiedSocketIds: input.occupiedSocketIds }
          : {}),
        stats: effectiveStats,
        protectedNodeIds: protectedIds,
        ...(alternateStartNodeIds !== undefined ? { alternateStartNodeIds } : {}),
      });
    }
  } catch {
    // Keep pure-graph hints when live eval_node_paths is unavailable or fails.
  }
  return prelim;
}
