// SPDX-License-Identifier: GPL-3.0-only
import { buildUnlockContextFromInfo } from "@pob4agents/game-data";
import {
  callEvalNodePaths,
  DERIVED_CACHE_STAT_KEYS,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import type { EvalNodePathCandidate } from "@pob4agents/schema";
import {
  buildMinimalWheelPackages,
  type EvaluatedPruneBranch,
  type ExtremeCandidateInput,
  statSnapshotFromPobStats,
  steinerShortestPath,
  type TreeGraph,
} from "@pob4agents/solvers";
import { prefilterWheelPackages } from "../tree/plan_eval.js";
import { readEvalStat } from "../tree/plan_helpers.js";
import { fetchMergedNodePowerSignals } from "../tree/plan_signals.js";
import { type AnalyzerWorker, readNumberArray, roundTo } from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";

export interface TreeReallocateTimeBudget {
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

const MAX_PRUNE_BRANCHES_FOR_REALLOC = 2;
const MAX_REALLOC_PACKAGES_PER_BRANCH = 6;
const MAX_TOTAL_REALLOC_CANDIDATES = 8;

function hasRemainingTime(options: TreeReallocateTimeBudget, minSeconds = 4): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

/**
 * Order `nodeIds` leaf-first (descending BFS distance from `anchorSet`) so sequential
 * `tree_click` removals never detach parents before leaves.
 */
export function orderTreeNodesLeafFirst(
  graph: TreeGraph,
  nodeIds: readonly number[],
  anchorSet: ReadonlySet<number>,
): readonly number[] {
  const targetSet = new Set<number>(nodeIds);
  const depth = new Map<number, number>();
  const queue: number[] = [];

  for (const nid of targetSet) {
    const nd = graph.nodes.get(nid);
    if (nd?.neighbors.some((nb) => anchorSet.has(nb))) {
      depth.set(nid, 1);
      queue.push(nid);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const d = depth.get(cur) ?? 1;
    const nd = graph.nodes.get(cur);
    if (nd === undefined) continue;
    for (const nb of nd.neighbors) {
      if (targetSet.has(nb) && !depth.has(nb)) {
        depth.set(nb, d + 1);
        queue.push(nb);
      }
    }
  }
  return [...targetSet].sort((a, b) => (depth.get(b) ?? 999) - (depth.get(a) ?? 999) || b - a);
}

/**
 * Order `addNodeIds` root-first (ascending BFS distance from `anchorSet`) so every
 * `tree_click` allocation attaches cleanly to the already-allocated frontier.
 */
export function orderTreeNodesRootFirst(
  graph: TreeGraph,
  addNodeIds: readonly number[],
  anchorSet: ReadonlySet<number>,
): readonly number[] {
  const targetSet = new Set<number>(addNodeIds);
  const depth = new Map<number, number>();
  const queue: number[] = [];

  for (const nid of targetSet) {
    const nd = graph.nodes.get(nid);
    if (nd?.neighbors.some((nb) => anchorSet.has(nb))) {
      depth.set(nid, 1);
      queue.push(nid);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const d = depth.get(cur) ?? 1;
    const nd = graph.nodes.get(cur);
    if (nd === undefined) continue;
    for (const nb of nd.neighbors) {
      if (targetSet.has(nb) && !depth.has(nb)) {
        depth.set(nb, d + 1);
        queue.push(nb);
      }
    }
  }
  return [...targetSet].sort((a, b) => (depth.get(a) ?? 999) - (depth.get(b) ?? 999) || a - b);
}

interface ProposedReallocPackage {
  readonly key: string;
  readonly label: string;
  readonly addNodeIds: readonly number[];
  readonly pointsUsed: number;
}

function buildReallocationProposalsForBranch(params: {
  readonly graph: TreeGraph;
  readonly postPruneAllocated: readonly number[];
  readonly postPruneSet: ReadonlySet<number>;
  readonly removedSet: ReadonlySet<number>;
  readonly freedPoints: number;
  readonly ascendancyName: string;
  readonly powerMap: ReadonlyMap<number, { readonly power: number }>;
}): readonly ProposedReallocPackage[] {
  const unlockContext = buildUnlockContextFromInfo({
    ascendancyName: params.ascendancyName,
    allocatedNodeIds: params.postPruneSet,
  });

  const rawWheels = buildMinimalWheelPackages({
    graph: params.graph,
    allocatedIds: params.postPruneAllocated,
    maxPoints: params.freedPoints,
    unlockContext,
  }).filter(
    (pkg) =>
      pkg.pointsNeeded > 0 &&
      pkg.pointsNeeded <= params.freedPoints &&
      pkg.pathNodeIds.every((id) => !params.removedSet.has(id) && !params.postPruneSet.has(id)),
  );

  const rankedWheels = prefilterWheelPackages(
    rawWheels,
    new Map(
      [...params.powerMap.entries()].map(([id, v]) => [
        id,
        { nodeId: id, power: v.power, pathPower: v.power, dpsDelta: 0, ehpDelta: 0 },
      ]),
    ),
    MAX_REALLOC_PACKAGES_PER_BRANCH,
  );

  const proposals: ProposedReallocPackage[] = [];
  const seenPathKeys = new Set<string>();

  for (const pkg of rankedWheels) {
    const orderedAdd = orderTreeNodesRootFirst(params.graph, pkg.pathNodeIds, params.postPruneSet);
    const keySig = [...orderedAdd].sort((a, b) => a - b).join(",");
    if (orderedAdd.length === 0 || seenPathKeys.has(keySig)) {
      continue;
    }
    seenPathKeys.add(keySig);
    proposals.push({
      key: pkg.key,
      label: pkg.notableNames.join(" + "),
      addNodeIds: orderedAdd,
      pointsUsed: orderedAdd.length,
    });
  }

  // Chain Steiner multi-target connector when >= 2 top nearby notables fit inside freedPoints.
  if (params.freedPoints >= 3 && rankedWheels.length >= 2) {
    const topTargets: number[] = [];
    for (const pkg of rankedWheels) {
      const nid = pkg.notableIds[0];
      if (nid !== undefined && !topTargets.includes(nid)) {
        topTargets.push(nid);
      }
      if (topTargets.length >= 2) break;
    }
    if (topTargets.length === 2) {
      const steiner = steinerShortestPath(
        params.graph,
        params.postPruneAllocated,
        topTargets,
        undefined,
        unlockContext,
        { forbidNodeIds: params.removedSet },
      );
      if (
        steiner.addedNodeIds.length > 0 &&
        steiner.addedNodeIds.length <= params.freedPoints &&
        steiner.addedNodeIds.every(
          (id) => !params.removedSet.has(id) && !params.postPruneSet.has(id),
        )
      ) {
        const orderedAdd = orderTreeNodesRootFirst(
          params.graph,
          steiner.addedNodeIds,
          params.postPruneSet,
        );
        const keySig = [...orderedAdd].sort((a, b) => a - b).join(",");
        if (!seenPathKeys.has(keySig)) {
          seenPathKeys.add(keySig);
          const targetNames = topTargets
            .map((id) => params.graph.nodes.get(id)?.name ?? `#${id}`)
            .join(" + ");
          proposals.push({
            key: `steiner:${topTargets.join("_")}`,
            label: `Steiner (${targetNames})`,
            addNodeIds: orderedAdd,
            pointsUsed: orderedAdd.length,
          });
        }
      }
    }
  }

  return proposals.slice(0, MAX_REALLOC_PACKAGES_PER_BRANCH);
}

/**
 * Phase P3 Positive Tree Re-allocation:
 * Chains `buildMinimalWheelPackages` + `steinerShortestPath` after safe dead-branch prunes
 * freeing `N > 0` points, evaluates every composite prune+reallocate swap via live engine CoW
 * (`withCowSnapshot` + `callEvalNodePaths`), and emits candidates routed through P4 7-gate veto.
 */
export async function mineTreeReallocateCandidatesLive(
  worker: AnalyzerWorker,
  p1: Pick<ExtremeP1Result, "treeGraph" | "allocatedSet"> & {
    readonly baseline: Pick<
      ExtremeP1Result["baseline"],
      "dps" | "ehp" | "level" | "ascendClassName"
    >;
  },
  safePruneBranches: readonly EvaluatedPruneBranch[],
  options: TreeReallocateTimeBudget,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (!hasRemainingTime(options, 5) || p1.treeGraph === null || safePruneBranches.length === 0) {
    return [];
  }

  const eligibleBranches = safePruneBranches
    .filter(
      (br) =>
        br.guardrails.safe &&
        br.pointsFreed > 0 &&
        br.nodeIds.length > 0 &&
        br.dpsPct >= -0.5 &&
        br.ehpPct >= -0.5,
    )
    .slice(0, MAX_PRUNE_BRANCHES_FOR_REALLOC);
  if (eligibleBranches.length === 0) {
    return [];
  }

  const graph = p1.treeGraph;
  const powerMap = await fetchMergedNodePowerSignals(worker, "CombinedDPS", warnings).catch(
    () =>
      new Map<
        number,
        {
          readonly nodeId: number;
          readonly power: number;
          readonly pathPower: number;
          readonly dpsDelta: number;
          readonly ehpDelta: number;
        }
      >(),
  );

  const out: ExtremeCandidateInput[] = [];
  const baseDps = p1.baseline.dps;
  const baseEhp = p1.baseline.ehp;

  for (const br of eligibleBranches) {
    if (!hasRemainingTime(options, 4) || out.length >= MAX_TOTAL_REALLOC_CANDIDATES) {
      break;
    }
    const removedSet = new Set<number>(br.nodeIds);
    const postPruneAllocated = [...p1.allocatedSet].filter((id) => !removedSet.has(id));
    const postPruneSet = new Set<number>(postPruneAllocated);
    const orderedRemove = orderTreeNodesLeafFirst(graph, br.nodeIds, postPruneSet);

    const proposals = buildReallocationProposalsForBranch({
      graph,
      postPruneAllocated,
      postPruneSet,
      removedSet,
      freedPoints: br.pointsFreed,
      ascendancyName: p1.baseline.ascendClassName,
      powerMap,
    });
    if (proposals.length === 0) {
      continue;
    }

    try {
      const cowRes = await withCowSnapshot(
        worker,
        async (w) => {
          const curState = await w.call("get_tree_state", {});
          const liveAlloc = new Set<number>(
            readNumberArray(curState, "allocatedNodes").map((n) => Math.trunc(n)),
          );
          for (const nid of orderedRemove) {
            if (liveAlloc.has(nid)) {
              await w.call("tree_click", { id: nid });
              liveAlloc.delete(nid);
            }
          }
          const evalCandidates: EvalNodePathCandidate[] = proposals.map((prop) => ({
            key: prop.key,
            mode: "add",
            nodeIds: prop.addNodeIds,
          }));
          return callEvalNodePaths(w, { candidates: evalCandidates, useFullDPS: false }, 45_000);
        },
        {
          apply: false,
          scope: "ACTIVE_SETS",
          verifyRestore: true,
          isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
        },
      );
      if (!cowRes.verified) {
        warnings.push(
          `[tree-reallocate] CoW restore verification degraded after branch '${br.label}'; skipped proposals.`,
        );
        continue;
      }
      const resByKey = new Map(cowRes.detail.results.map((r) => [r.key, r]));

      for (const prop of proposals) {
        if (out.length >= MAX_TOTAL_REALLOC_CANDIDATES) {
          break;
        }
        const row = resByKey.get(prop.key);
        if (row === undefined || row.error !== undefined || row.outputStats === undefined) {
          continue;
        }
        const afterDps =
          readEvalStat(row.outputStats, "CombinedDPS") ??
          readEvalStat(row.outputStats, "TotalDPS") ??
          baseDps;
        const afterEhp = readEvalStat(row.outputStats, "TotalEHP") ?? baseEhp;
        const deltaDpsPct = baseDps > 0 ? roundTo(((afterDps - baseDps) / baseDps) * 100, 2) : 0;
        const deltaEhpPct = baseEhp > 0 ? roundTo(((afterEhp - baseEhp) / baseEhp) * 100, 2) : 0;
        if (deltaDpsPct <= 0.2 && deltaEhpPct <= 0.5) {
          continue;
        }
        const afterSnap = statSnapshotFromPobStats(row.outputStats, {
          level: p1.baseline.level,
          ascendancy: p1.baseline.ascendClassName,
        });
        out.push({
          id: `tree_realloc:${br.key}:${prop.key}`,
          label: `Tree Reallocate (-${br.pointsFreed} pts '${br.label}' -> +${prop.pointsUsed} pts ${prop.label})`,
          kind: "tree",
          tierHint: "budget",
          deltaDpsPct,
          deltaEhpPct,
          removesTreeNodeIds: orderedRemove,
          afterStatSnapshot: afterSnap,
          mutation: {
            kind: "tree_swap",
            removeNodeIds: orderedRemove,
            addNodeIds: prop.addNodeIds,
          },
        });
      }
    } catch {
      warnings.push(
        `Live tree reallocation skipped for pruned branch '${br.label}' (eval_node_paths unavailable).`,
      );
    }
  }

  return out;
}
