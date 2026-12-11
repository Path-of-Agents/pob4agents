// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber } from "@pob4agents/core";
import type { TreeGraph } from "./types.js";

export interface TreeHealthHintsInput {
  readonly points?: Readonly<Record<string, unknown>> | undefined;
  readonly allocatedNodes: readonly number[];
  readonly graph?: TreeGraph | undefined;
  readonly emptySocketIds?: readonly number[] | undefined;
}

export interface TreeHealthHints {
  readonly hasIssues: boolean;
  readonly unallocatedPoints: number;
  readonly emptySocketIds: readonly number[];
  readonly deadTwigIds: readonly number[];
  readonly longLeafBranchCount: number;
  readonly summaryLines: readonly string[];
}

function findSuspiciousTwigsAndBranches(
  graph: TreeGraph,
  allocatedNodes: readonly number[],
): { readonly deadTwigIds: number[]; readonly longLeafBranchCount: number } {
  const allocSet = new Set<number>();
  for (const id of allocatedNodes) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && !nd.isAscendancy) {
      allocSet.add(id);
    }
  }
  if (allocSet.size <= 1) {
    return { deadTwigIds: [], longLeafBranchCount: 0 };
  }

  const deadTwigIds: number[] = [];
  let longLeafBranchCount = 0;

  for (const id of [...allocSet].sort((a, b) => a - b)) {
    const nd = graph.nodes.get(id);
    if (
      nd === undefined ||
      nd.isClassStart ||
      nd.isAscendancyStart ||
      nd.kind === "notable" ||
      nd.kind === "keystone" ||
      nd.isJewelSocket ||
      nd.kind === "jewel"
    ) {
      continue;
    }
    const allocNeighbors = nd.neighbors.filter((nb) => allocSet.has(nb));
    if (allocNeighbors.length !== 1) {
      continue;
    }
    deadTwigIds.push(id);

    // Walk back along degree-2 pure-small allocated stem to spot >=5pt dead-end leaf branches.
    let chainLen = 1;
    let prev = id;
    let cur = allocNeighbors[0];
    while (cur !== undefined && chainLen < 12) {
      const cnd = graph.nodes.get(cur);
      if (
        cnd === undefined ||
        cnd.isClassStart ||
        cnd.isAscendancyStart ||
        cnd.kind === "notable" ||
        cnd.kind === "keystone" ||
        cnd.isJewelSocket ||
        cnd.kind === "jewel"
      ) {
        break;
      }
      const cNbs = cnd.neighbors.filter((nb) => allocSet.has(nb));
      if (cNbs.length !== 2) {
        break;
      }
      chainLen += 1;
      const next = cNbs[0] === prev ? cNbs[1] : cNbs[0];
      prev = cur;
      cur = next;
    }
    if (chainLen >= 5) {
      longLeafBranchCount += 1;
    }
  }

  return { deadTwigIds, longLeafBranchCount };
}

/**
 * Pure-graph lightweight passive tree health check (<1ms, zero extra RPCs).
 * Emits 1-2 compact hint lines pointing to `pob2 tree plan` ONLY when issues exist.
 */
export function computeTreeHealthHints(input: TreeHealthHintsInput): TreeHealthHints {
  let unallocatedPoints = 0;
  if (input.points !== undefined) {
    const used = readOptionalNumber(input.points, "used");
    const usedMax =
      readOptionalNumber(input.points, "usedMax") ?? readOptionalNumber(input.points, "total");
    if (used !== undefined && usedMax !== undefined && usedMax > used) {
      unallocatedPoints = Math.trunc(usedMax - used);
    }
  }

  const emptySocketIds = [...new Set(input.emptySocketIds ?? [])].sort((a, b) => a - b);
  const { deadTwigIds, longLeafBranchCount } =
    input.graph !== undefined
      ? findSuspiciousTwigsAndBranches(input.graph, input.allocatedNodes)
      : { deadTwigIds: [], longLeafBranchCount: 0 };

  const issues: string[] = [];
  if (unallocatedPoints > 0) {
    issues.push(
      `${unallocatedPoints} unallocated passive point${unallocatedPoints === 1 ? "" : "s"}`,
    );
  }
  if (emptySocketIds.length > 0) {
    issues.push(
      `${emptySocketIds.length} allocated empty jewel socket${emptySocketIds.length === 1 ? "" : "s"} (#${emptySocketIds.slice(0, 3).join(", #")})`,
    );
  }
  if (deadTwigIds.length > 0) {
    const branchNote =
      longLeafBranchCount > 0 ? ` (${longLeafBranchCount} long >=5pt leaf branch)` : "";
    issues.push(
      `${deadTwigIds.length} dead-end small passive twig${deadTwigIds.length === 1 ? "" : "s"}${branchNote}`,
    );
  }

  if (issues.length === 0) {
    return {
      hasIssues: false,
      unallocatedPoints: 0,
      emptySocketIds: [],
      deadTwigIds: [],
      longLeafBranchCount: 0,
      summaryLines: [],
    };
  }

  return {
    hasIssues: true,
    unallocatedPoints,
    emptySocketIds,
    deadTwigIds,
    longLeafBranchCount,
    summaryLines: [
      `- Tree health cue: ${issues.join("; ")}.`,
      "- Next step: run `pob2 tree plan` for safe prune cleanup, distance-tiered notables, wheel ROI, and jewel socket traffic light.",
    ],
  };
}
