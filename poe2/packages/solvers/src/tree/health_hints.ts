// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalNumber } from "@pob4agents/core";
import { findLoadBearingBridgeNodes } from "./prune_red_text.js";
import type { TreeGraph, TreeNode } from "./types.js";

export interface AttributeDeficitHint {
  readonly attribute: "Str" | "Dex" | "Int";
  readonly current: number;
  readonly required: number;
  readonly deficit: number;
}

export interface TreeHealthHintsInput {
  readonly points?: Readonly<Record<string, unknown>> | undefined;
  readonly charLevel?: number | undefined;
  readonly questPoints?: number | undefined;
  readonly allocatedNodes: readonly number[];
  readonly graph?: TreeGraph | undefined;
  readonly emptySocketIds?: readonly number[] | undefined;
  readonly occupiedSocketIds?: ReadonlySet<number> | undefined;
  readonly stats?: Readonly<Record<string, unknown>> | undefined;
  readonly protectedNodeIds?: ReadonlySet<number> | undefined;
  readonly alternateStartNodeIds?: ReadonlySet<number> | undefined;
}

const DEFAULT_MAX_QUEST_PASSIVE_POINTS = 24;

export interface WeaponSetSparePointsSummary {
  readonly ws1Used: number;
  readonly ws2Used: number;
  readonly ws3Used?: number | undefined;
  readonly ws1Spare: number;
  readonly ws2Spare: number;
  readonly ws3Spare?: number | undefined;
}

export interface TreeHealthHints {
  readonly hasIssues: boolean;
  readonly unallocatedPoints: number;
  readonly weaponSetSparePoints?: WeaponSetSparePointsSummary | undefined;
  readonly emptySocketIds: readonly number[];
  readonly deadTwigIds: readonly number[];
  readonly longLeafBranchCount: number;
  readonly attributeDeficits: readonly AttributeDeficitHint[];
  readonly summaryLines: readonly string[];
}

function readWsUsed(points: Readonly<Record<string, unknown>>, idx: 1 | 2 | 3): number | undefined {
  const flat = readOptionalNumber(points, `weaponSet${idx}Used`);
  if (flat !== undefined) return Math.max(0, Math.trunc(flat));
  const rawWs = points.weaponSets;
  if (Array.isArray(rawWs)) {
    const entry: unknown = rawWs[idx - 1];
    if (isRecord(entry)) {
      const u = readOptionalNumber(entry, "used");
      if (u !== undefined) return Math.max(0, Math.trunc(u));
    }
  } else if (isRecord(rawWs)) {
    const u = readOptionalNumber(rawWs, `set${idx}`) ?? readOptionalNumber(rawWs, String(idx));
    if (u !== undefined) return Math.max(0, Math.trunc(u));
  }
  return undefined;
}

export function computeWeaponSetSparePoints(
  points: Readonly<Record<string, unknown>> | undefined,
): WeaponSetSparePointsSummary | undefined {
  if (points === undefined) return undefined;
  const ws1 = readWsUsed(points, 1);
  const ws2 = readWsUsed(points, 2);
  const ws3 = readWsUsed(points, 3);
  if (ws1 === undefined && ws2 === undefined && ws3 === undefined) return undefined;
  const u1 = ws1 ?? 0;
  const u2 = ws2 ?? 0;
  const u3 = ws3 ?? 0;
  const mostUsed = Math.max(u1, u2, u3);
  if (mostUsed === 0 && ws3 === undefined) {
    return { ws1Used: 0, ws2Used: 0, ws1Spare: 0, ws2Spare: 0 };
  }
  return {
    ws1Used: u1,
    ws2Used: u2,
    ...(ws3 !== undefined ? { ws3Used: u3 } : {}),
    ws1Spare: Math.max(0, mostUsed - u1),
    ws2Spare: Math.max(0, mostUsed - u2),
    ...(ws3 !== undefined ? { ws3Spare: Math.max(0, mostUsed - u3) } : {}),
  };
}

const CORE_RESOURCE_TWIG_RE = /\bspirit\b|\breservation\b/i;

function isProtectedCoreResourceSmallNode(nd: TreeNode): boolean {
  if (CORE_RESOURCE_TWIG_RE.test(nd.name)) {
    return true;
  }
  return nd.stats.some((line) => CORE_RESOURCE_TWIG_RE.test(line));
}

function collectAttributeDeficits(
  stats: Readonly<Record<string, unknown>> | undefined,
): AttributeDeficitHint[] {
  if (stats === undefined) {
    return [];
  }
  const out: AttributeDeficitHint[] = [];
  for (const attribute of ["Str", "Dex", "Int"] as const) {
    const cur = readOptionalNumber(stats, attribute);
    const req = readOptionalNumber(stats, `Req${attribute}`);
    if (cur !== undefined && req !== undefined && req > 0 && cur < req) {
      const current = Math.round(cur);
      const required = Math.round(req);
      const deficit = required - current;
      if (deficit > 0) {
        out.push({ attribute, current, required, deficit });
      }
    }
  }
  return out;
}

function findSuspiciousTwigsAndBranches(
  graph: TreeGraph,
  allocatedNodes: readonly number[],
  protectedNodeIds?: ReadonlySet<number>,
  alternateStartNodeIds?: ReadonlySet<number>,
  occupiedSocketIds?: ReadonlySet<number>,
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

  const effectiveSet = new Set<number>(allocSet);
  if (alternateStartNodeIds !== undefined) {
    for (const sid of alternateStartNodeIds) {
      if (graph.nodes.has(sid)) {
        effectiveSet.add(sid);
      }
    }
  }

  const bridgeNodes = findLoadBearingBridgeNodes({
    graph,
    allocatedIds: allocatedNodes,
    alternateStartNodeIds,
    occupiedSocketIds,
    protectedNodeIds,
  });

  const deadTwigIds: number[] = [];
  let longLeafBranchCount = 0;

  for (const id of [...allocSet].sort((a, b) => a - b)) {
    if (protectedNodeIds?.has(id) === true || bridgeNodes.has(id)) {
      continue;
    }
    const nd = graph.nodes.get(id);
    if (
      nd === undefined ||
      nd.isClassStart ||
      nd.isAscendancyStart ||
      nd.kind === "notable" ||
      nd.kind === "keystone" ||
      nd.isJewelSocket ||
      nd.kind === "jewel" ||
      isProtectedCoreResourceSmallNode(nd)
    ) {
      continue;
    }
    const allocNeighbors = nd.neighbors.filter((nb) => effectiveSet.has(nb));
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
        cnd.kind === "jewel" ||
        protectedNodeIds?.has(cur) === true ||
        isProtectedCoreResourceSmallNode(cnd)
      ) {
        break;
      }
      const cNbs = cnd.neighbors.filter((nb) => effectiveSet.has(nb));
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
    const resolvedLevel =
      input.charLevel ??
      readOptionalNumber(input.points, "charLevel") ??
      readOptionalNumber(input.points, "level") ??
      (input.stats !== undefined ? readOptionalNumber(input.stats, "Level") : undefined);
    if (
      used !== undefined &&
      usedMax !== undefined &&
      resolvedLevel !== undefined &&
      resolvedLevel >= 1
    ) {
      const clampedLevel = Math.min(100, Math.trunc(resolvedLevel));
      const questPts =
        input.questPoints !== undefined && Number.isFinite(input.questPoints)
          ? Math.max(0, Math.trunc(input.questPoints))
          : DEFAULT_MAX_QUEST_PASSIVE_POINTS;
      const levelCap = Math.max(0, clampedLevel - 1) + questPts;
      const effectiveMax = Math.min(usedMax, levelCap);
      if (effectiveMax > used) {
        unallocatedPoints = Math.trunc(effectiveMax - used);
      }
    }
  }

  const emptySocketIds = [...new Set(input.emptySocketIds ?? [])].sort((a, b) => a - b);
  const { deadTwigIds, longLeafBranchCount } =
    input.graph !== undefined
      ? findSuspiciousTwigsAndBranches(
          input.graph,
          input.allocatedNodes,
          input.protectedNodeIds,
          input.alternateStartNodeIds,
          input.occupiedSocketIds,
        )
      : { deadTwigIds: [], longLeafBranchCount: 0 };
  const attributeDeficits = collectAttributeDeficits(input.stats);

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
  if (attributeDeficits.length > 0) {
    const attrText = attributeDeficits
      .map((d) => `${d.attribute} ${d.current}/${d.required} (-${d.deficit})`)
      .join(", ");
    issues.push(`attribute deficit: ${attrText}`);
  }

  const weaponSetSparePoints = computeWeaponSetSparePoints(input.points);

  if (issues.length === 0) {
    return {
      hasIssues: false,
      unallocatedPoints: 0,
      ...(weaponSetSparePoints !== undefined ? { weaponSetSparePoints } : {}),
      emptySocketIds: [],
      deadTwigIds: [],
      longLeafBranchCount: 0,
      attributeDeficits: [],
      summaryLines: [],
    };
  }

  return {
    hasIssues: true,
    unallocatedPoints,
    ...(weaponSetSparePoints !== undefined ? { weaponSetSparePoints } : {}),
    emptySocketIds,
    deadTwigIds,
    longLeafBranchCount,
    attributeDeficits,
    summaryLines: [
      `- Tree health cue: ${issues.join("; ")}.`,
      "- Next step: run `pob2 tree plan` for safe prune cleanup, distance-tiered notables, wheel ROI, and jewel socket traffic light.",
    ],
  };
}
