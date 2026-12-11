// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { isRecord, readOptionalNumber } from "@pob4agents/core";
import { findTreeLua } from "@pob4agents/lua-bridge";
import { computeTreeHealthHints, type TreeGraph, type TreeHealthHints } from "@pob4agents/solvers";
import { topologyToTreeGraph } from "../jewel/solver_graph.js";
import { parseTreeTopologyFromLua } from "../jewel/topology.js";

interface CachedDiskTreeGraph {
  readonly stamp: string;
  readonly graph: TreeGraph;
}

const diskTreeGraphCache = new Map<string, CachedDiskTreeGraph>();

function loadCachedDiskTreeGraph(
  engineDir: string | undefined,
  treeVersion: string | undefined,
  treeLuaText?: string | undefined,
): TreeGraph | undefined {
  if (treeLuaText !== undefined && treeLuaText.length > 0) {
    return topologyToTreeGraph(parseTreeTopologyFromLua(treeLuaText, treeVersion ?? "runtime"))
      .graph;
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
  const cached = diskTreeGraphCache.get(found.filePath);
  if (cached !== undefined && cached.stamp === stamp) {
    return cached.graph;
  }
  try {
    const text = fs.readFileSync(found.filePath, "utf8");
    const graph = topologyToTreeGraph(parseTreeTopologyFromLua(text, found.version)).graph;
    diskTreeGraphCache.set(found.filePath, { stamp, graph });
    return graph;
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

export interface ResolveTreeHealthHintsInput {
  readonly treeState: Readonly<Record<string, unknown>>;
  readonly allocatedNodes: readonly number[];
  readonly points?: Readonly<Record<string, unknown>> | undefined;
  readonly stats?: Readonly<Record<string, unknown>> | undefined;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly engineDir?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly treeLuaText?: string | undefined;
  readonly graphOverride?: TreeGraph | undefined;
}

export function resolveTreeHealthHints(input: ResolveTreeHealthHintsInput): TreeHealthHints {
  const emptySocketIds = extractEmptySocketIdsFromTreeState(input.treeState, input.allocatedNodes);
  const graph =
    input.graphOverride ??
    loadCachedDiskTreeGraph(input.engineDir, input.treeVersion, input.treeLuaText);
  return computeTreeHealthHints({
    points: input.points,
    allocatedNodes: input.allocatedNodes,
    graph,
    emptySocketIds,
    stats: input.stats,
    protectedNodeIds: input.protectedNodeIds,
  });
}
