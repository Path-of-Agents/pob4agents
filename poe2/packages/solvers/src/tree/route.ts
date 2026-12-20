// SPDX-License-Identifier: GPL-3.0-only
import {
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  isStandaloneFreePassive,
  type NodeUnlockContext,
} from "@pob4agents/game-data";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  type TreeRouteConflictEntry,
  type TreeRouteIneligibleEntry,
} from "@pob4agents/schema";
import {
  bfsWithinSet,
  buildRouteUnlockContext,
  countRoutePoints,
  hasManifoldMasterInGraph,
  isNodeAnointOnly,
  resolveAscendancyKeyForNode,
  resolveRouteRoots,
  sortedUniquePositiveInts,
  validateTreeRoute,
  type WsNum,
} from "./route_validate.js";
import { steinerShortestPath } from "./steiner.js";
import type { TreeGraph, TreeRouteSolveInput, TreeRouteSolveResult } from "./types.js";

export { validateTreeRoute };

const WS_ORDER_2: readonly (readonly WsNum[])[] = [
  [1, 2],
  [2, 1],
];

const WS_ORDER_3: readonly (readonly WsNum[])[] = [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
];

interface WsSolveCandidate {
  readonly ws: Record<WsNum, readonly number[]>;
  readonly unreachable: Record<WsNum, readonly number[]>;
  readonly unreachableTotal: number;
  readonly totalOverCap: number;
  readonly totalWsPoints: number;
  readonly maxSingleWsPoints: number;
  readonly canonicalKey: string;
}

function compareWsCandidates(a: WsSolveCandidate, b: WsSolveCandidate): number {
  return (
    a.unreachableTotal - b.unreachableTotal ||
    a.totalOverCap - b.totalOverCap ||
    a.totalWsPoints - b.totalWsPoints ||
    a.maxSingleWsPoints - b.maxSingleWsPoints ||
    (a.canonicalKey < b.canonicalKey ? -1 : a.canonicalKey > b.canonicalKey ? 1 : 0)
  );
}

function solveWsBranches(params: {
  readonly graph: TreeGraph;
  readonly sharedMain: readonly number[];
  readonly targets: Record<WsNum, readonly number[]>;
  readonly forbidBase: ReadonlySet<number>;
  readonly unlockContext: NodeUnlockContext | undefined;
  readonly wsCap: number;
}): {
  readonly best: WsSolveCandidate;
  readonly bridgeCandidates: readonly number[];
} {
  const activeSets: WsNum[] = ([1, 2, 3] as const).filter((k) => params.targets[k].length > 0);
  const emptyResult: WsSolveCandidate = {
    ws: { 1: [], 2: [], 3: [] },
    unreachable: { 1: [], 2: [], 3: [] },
    unreachableTotal: 0,
    totalOverCap: 0,
    totalWsPoints: 0,
    maxSingleWsPoints: 0,
    canonicalKey: "",
  };
  if (activeSets.length === 0) {
    return { best: emptyResult, bridgeCandidates: [] };
  }

  const indepWs: Record<WsNum, readonly number[]> = { 1: [], 2: [], 3: [] };
  const indepUnreach: Record<WsNum, readonly number[]> = { 1: [], 2: [], 3: [] };
  for (const k of activeSets) {
    const st = steinerShortestPath(
      params.graph,
      params.sharedMain,
      params.targets[k],
      undefined,
      params.unlockContext,
      { forbidNodeIds: params.forbidBase, weaponSetEligibleOnly: true },
    );
    indepWs[k] = st.addedNodeIds;
    indepUnreach[k] = st.unreachableTargets;
  }

  const hitCount = new Map<number, number>();
  for (const k of activeSets) {
    for (const id of indepWs[k]) {
      hitCount.set(id, (hitCount.get(id) ?? 0) + 1);
    }
  }
  const overlapping = [...hitCount.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort((a, b) => a - b);

  const cap = Math.max(0, Math.trunc(params.wsCap));
  if (overlapping.length === 0) {
    return {
      best: {
        ws: indepWs,
        unreachable: indepUnreach,
        unreachableTotal: indepUnreach[1].length + indepUnreach[2].length + indepUnreach[3].length,
        totalOverCap: activeSets.reduce((sum, k) => sum + Math.max(0, indepWs[k].length - cap), 0),
        totalWsPoints: indepWs[1].length + indepWs[2].length + indepWs[3].length,
        maxSingleWsPoints: Math.max(indepWs[1].length, indepWs[2].length, indepWs[3].length),
        canonicalKey: `${indepWs[1].join(",")}|${indepWs[2].join(",")}|${indepWs[3].join(",")}`,
      },
      bridgeCandidates: [],
    };
  }

  const orders: readonly (readonly WsNum[])[] =
    activeSets.length === 3 ? WS_ORDER_3 : activeSets.length === 2 ? WS_ORDER_2 : [activeSets];
  const activeLookup = new Set<WsNum>(activeSets);
  let best: WsSolveCandidate | null = null;

  for (const order of orders) {
    const claimed = new Set<number>();
    const ws: Record<WsNum, readonly number[]> = { 1: [], 2: [], 3: [] };
    const unreachable: Record<WsNum, readonly number[]> = { 1: [], 2: [], 3: [] };
    for (const k of order) {
      if (!activeLookup.has(k)) continue;
      const forbid = new Set<number>(params.forbidBase);
      for (const cid of claimed) forbid.add(cid);
      const st = steinerShortestPath(
        params.graph,
        params.sharedMain,
        params.targets[k],
        undefined,
        params.unlockContext,
        { forbidNodeIds: forbid, weaponSetEligibleOnly: true },
      );
      ws[k] = st.addedNodeIds;
      unreachable[k] = st.unreachableTargets;
      for (const id of st.addedNodeIds) claimed.add(id);
    }
    const cand: WsSolveCandidate = {
      ws,
      unreachable,
      unreachableTotal: unreachable[1].length + unreachable[2].length + unreachable[3].length,
      totalOverCap: activeSets.reduce((sum, k) => sum + Math.max(0, ws[k].length - cap), 0),
      totalWsPoints: ws[1].length + ws[2].length + ws[3].length,
      maxSingleWsPoints: Math.max(ws[1].length, ws[2].length, ws[3].length),
      canonicalKey: `${ws[1].join(",")}|${ws[2].join(",")}|${ws[3].join(",")}`,
    };
    if (best === null || compareWsCandidates(cand, best) < 0) {
      best = cand;
    }
  }

  return { best: best ?? emptyResult, bridgeCandidates: overlapping };
}

function screenRouteTargets(params: {
  readonly graph: TreeGraph;
  readonly rootIds: readonly number[];
  readonly sharedReq: readonly number[];
  readonly rawWsTargets: Readonly<Record<WsNum, readonly number[]>>;
  readonly forbidSet: ReadonlySet<number>;
  readonly ascMismatches: readonly number[];
}): {
  readonly unknown: Set<number>;
  readonly conflicts: TreeRouteConflictEntry[];
  readonly ineligible: TreeRouteIneligibleEntry[];
  readonly cleanWsTargets: Record<WsNum, number[]>;
  readonly standaloneWsNodes: Record<WsNum, number[]>;
  readonly sharedMainTargetsBase: number[];
  readonly sharedAscTargets: number[];
  readonly standaloneSharedNodes: number[];
} {
  const unknown = new Set<number>();
  for (const id of [
    ...params.rootIds,
    ...params.sharedReq,
    ...params.rawWsTargets[1],
    ...params.rawWsTargets[2],
    ...params.rawWsTargets[3],
  ]) {
    if (!params.graph.nodes.has(id)) unknown.add(id);
  }

  const conflicts: TreeRouteConflictEntry[] = [];
  const ascMismatchSet = new Set<number>(params.ascMismatches);
  for (const mid of params.ascMismatches) {
    conflicts.push({ nodeId: mid, sets: [0], kind: "ascendancy_mismatch" });
  }

  const wsTargetOwners = new Map<number, WsNum[]>();
  for (const k of [1, 2, 3] as const) {
    for (const id of params.rawWsTargets[k]) {
      const list = wsTargetOwners.get(id) ?? [];
      list.push(k);
      wsTargetOwners.set(id, list);
    }
  }
  const dupWsTargets = new Set<number>();
  for (const [id, sets] of [...wsTargetOwners.entries()].sort((a, b) => a[0] - b[0])) {
    if (sets.length > 1) {
      dupWsTargets.add(id);
      conflicts.push({ nodeId: id, sets, kind: "duplicate_ws_target" });
    }
  }

  const ineligible: TreeRouteIneligibleEntry[] = [];
  const cleanWsTargets: Record<WsNum, number[]> = { 1: [], 2: [], 3: [] };
  const standaloneWsNodes: Record<WsNum, number[]> = { 1: [], 2: [], 3: [] };
  for (const k of [1, 2, 3] as const) {
    for (const id of params.rawWsTargets[k]) {
      if (unknown.has(id) || dupWsTargets.has(id)) continue;
      const nd = params.graph.nodes.get(id);
      if (nd === undefined) continue;
      if (params.forbidSet.has(id)) {
        ineligible.push({ nodeId: id, set: k, reason: "forbidden" });
        continue;
      }
      const check = evaluateWeaponSetEligibility({ ...nd, isAnointOnly: isNodeAnointOnly(nd) });
      if (!check.eligible) {
        ineligible.push({ nodeId: id, set: k, reason: check.reason ?? "disallow_weapon_set" });
        continue;
      }
      if (nd.isOnlyWeaponSet === true && nd.isFreeAllocate === true) {
        standaloneWsNodes[k].push(id);
        continue;
      }
      cleanWsTargets[k].push(id);
    }
  }

  const sharedMainTargetsBase: number[] = [];
  const sharedAscTargets: number[] = [];
  const standaloneSharedNodes: number[] = [];
  for (const id of params.sharedReq) {
    if (unknown.has(id) || ascMismatchSet.has(id)) continue;
    const nd = params.graph.nodes.get(id);
    if (nd === undefined) continue;
    const sharedCheck = evaluateSharedAllocationEligibility(nd);
    if (!sharedCheck.eligible) {
      ineligible.push({ nodeId: id, set: 0, reason: sharedCheck.reason ?? "only_weapon_set" });
      continue;
    }
    if (isStandaloneFreePassive({ ...nd, hasPhysicalConnections: nd.neighbors.length > 0 })) {
      standaloneSharedNodes.push(id);
      continue;
    }
    if (nd.isAscendancy) sharedAscTargets.push(id);
    else sharedMainTargetsBase.push(id);
  }
  return {
    unknown,
    conflicts,
    ineligible,
    cleanWsTargets,
    standaloneWsNodes,
    sharedMainTargetsBase,
    sharedAscTargets,
    standaloneSharedNodes,
  };
}

function solveSharedWithUnlockFixedPoint(params: {
  readonly graph: TreeGraph;
  readonly mainSeeds: readonly number[];
  readonly ascSeeds: readonly number[];
  readonly ascActive: boolean;
  readonly sharedMainTargets: readonly number[];
  readonly sharedAscTargets: readonly number[];
  readonly mainForbid: ReadonlySet<number>;
  readonly ascForbid: ReadonlySet<number>;
  readonly ascKey: string;
  readonly unlockContext: NodeUnlockContext | undefined;
}): {
  readonly mainAdded: readonly number[];
  readonly ascAdded: readonly number[];
  readonly sharedUnreachable: readonly number[];
} {
  let knownAllocated = new Set<number>([...params.mainSeeds, ...params.ascSeeds]);
  let mainAdded: readonly number[] = [];
  let ascAdded: readonly number[] = [];
  let sharedUnreachable: readonly number[] = [];

  for (let pass = 0; pass < 8; pass += 1) {
    const unlockCtx = buildRouteUnlockContext(params.unlockContext, params.ascKey, knownAllocated);
    const mainRes = steinerShortestPath(
      params.graph,
      params.mainSeeds,
      params.sharedMainTargets,
      undefined,
      unlockCtx,
      { forbidNodeIds: params.mainForbid },
    );
    mainAdded = mainRes.addedNodeIds;

    let ascUnreach: readonly number[] = [];
    if (params.ascActive && params.ascSeeds.length > 0) {
      const ascRes = steinerShortestPath(
        params.graph,
        params.ascSeeds,
        params.sharedAscTargets,
        undefined,
        unlockCtx,
        { forbidNodeIds: params.ascForbid },
      );
      ascAdded = ascRes.addedNodeIds;
      ascUnreach = ascRes.unreachableTargets;
    } else {
      ascAdded = [];
      ascUnreach = params.sharedAscTargets;
    }

    sharedUnreachable = sortedUniquePositiveInts([...mainRes.unreachableTargets, ...ascUnreach]);
    const nextAllocated = new Set<number>([
      ...params.mainSeeds,
      ...mainAdded,
      ...params.ascSeeds,
      ...ascAdded,
    ]);
    const unchanged =
      nextAllocated.size === knownAllocated.size &&
      [...nextAllocated].every((id) => knownAllocated.has(id));
    knownAllocated = nextAllocated;
    if (unchanged || sharedUnreachable.length === 0) {
      break;
    }
  }
  return { mainAdded, ascAdded, sharedUnreachable };
}

function runIterativeRouteSolve(params: {
  readonly graph: TreeGraph;
  readonly rootIds: readonly number[];
  readonly mainRoots: readonly number[];
  readonly mainSeeds: readonly number[];
  readonly ascRoots: readonly number[];
  readonly ascSeeds: readonly number[];
  readonly ascKey: string;
  readonly sharedMainTargetsBase: readonly number[];
  readonly sharedAscTargets: readonly number[];
  readonly cleanWsTargets: Readonly<Record<WsNum, readonly number[]>>;
  readonly forbidSet: ReadonlySet<number>;
  readonly wsCap: number;
  readonly autoPromoteBridges: boolean;
  readonly unlockContext: NodeUnlockContext | undefined;
}): {
  readonly sharedMain: readonly number[];
  readonly sharedAsc: readonly number[];
  readonly sharedUnreachable: readonly number[];
  readonly wsSolved: ReturnType<typeof solveWsBranches>;
  readonly promotedBridges: readonly number[];
} {
  const mainForbid = new Set<number>(params.forbidSet);
  const ascForbid = new Set<number>(params.forbidSet);
  const wsForbidBase = new Set<number>(params.forbidSet);
  for (const nd of params.graph.nodes.values()) {
    const nonTraversableSpecial = nd.isQuestReward === true || nd.isOnlyWeaponSet === true;
    if (nd.isAscendancy || nd.isMastery || isNodeAnointOnly(nd) || nonTraversableSpecial) {
      mainForbid.add(nd.id);
    }
    if (
      !nd.isAscendancy ||
      nonTraversableSpecial ||
      (params.ascKey.length > 0 && resolveAscendancyKeyForNode(nd) !== params.ascKey)
    ) {
      ascForbid.add(nd.id);
    }
    if (nonTraversableSpecial) {
      wsForbidBase.add(nd.id);
    }
  }

  const ascActive =
    params.sharedAscTargets.length > 0 ||
    params.rootIds.some((r) => params.graph.nodes.get(r)?.isAscendancy === true);
  const promotedBridges = new Set<number>();
  let sharedMainTargets = [...params.sharedMainTargetsBase];
  let sharedMain: number[] = [];
  let sharedAsc: number[] = [];
  let sharedUnreachable: readonly number[] = [];
  let wsSolved = solveWsBranches({
    graph: params.graph,
    sharedMain: [],
    targets: { 1: [], 2: [], 3: [] },
    forbidBase: params.forbidSet,
    unlockContext: undefined,
    wsCap: params.wsCap,
  });

  const maxIters = params.autoPromoteBridges ? 2 : 1;
  for (let iter = 0; iter < maxIters; iter += 1) {
    const fp = solveSharedWithUnlockFixedPoint({
      graph: params.graph,
      mainSeeds: params.mainSeeds,
      ascSeeds: params.ascSeeds,
      ascActive,
      sharedMainTargets,
      sharedAscTargets: params.sharedAscTargets,
      mainForbid,
      ascForbid,
      ascKey: params.ascKey,
      unlockContext: params.unlockContext,
    });
    const connectedSharedMain = sortedUniquePositiveInts([...params.mainSeeds, ...fp.mainAdded]);
    sharedMain = sortedUniquePositiveInts([...params.mainRoots, ...fp.mainAdded]);
    sharedAsc =
      ascActive && params.ascRoots.length > 0
        ? sortedUniquePositiveInts([...params.ascRoots, ...fp.ascAdded])
        : [];
    sharedUnreachable = fp.sharedUnreachable;

    const connectedSharedSet = new Set<number>([
      ...connectedSharedMain,
      ...(ascActive ? [...params.ascSeeds, ...fp.ascAdded] : []),
    ]);
    const postSharedUnlockCtx = buildRouteUnlockContext(
      params.unlockContext,
      params.ascKey,
      connectedSharedSet,
    );

    wsSolved = solveWsBranches({
      graph: params.graph,
      sharedMain: connectedSharedMain,
      targets: {
        1: params.cleanWsTargets[1].filter((id) => !connectedSharedSet.has(id)),
        2: params.cleanWsTargets[2].filter((id) => !connectedSharedSet.has(id)),
        3: params.cleanWsTargets[3].filter((id) => !connectedSharedSet.has(id)),
      },
      forbidBase: wsForbidBase,
      unlockContext: postSharedUnlockCtx,
      wsCap: params.wsCap,
    });

    if (
      iter + 1 < maxIters &&
      wsSolved.bridgeCandidates.length > 0 &&
      (wsSolved.best.unreachableTotal > 0 || wsSolved.best.totalOverCap > 0)
    ) {
      for (const bid of wsSolved.bridgeCandidates) promotedBridges.add(bid);
      sharedMainTargets = sortedUniquePositiveInts([
        ...params.sharedMainTargetsBase,
        ...promotedBridges,
      ]);
      continue;
    }
    break;
  }

  return {
    sharedMain,
    sharedAsc,
    sharedUnreachable,
    wsSolved,
    promotedBridges: [...promotedBridges].sort((a, b) => a - b),
  };
}

/**
 * Deterministic multi-weapon-set constrained passive tree router (`Shared + WS1/WS2/WS3`).
 * Enforces PoB2 connectivity, pairwise WS disjointness, WS-eligibility, and ascendancy isolation.
 */
export function solveTreeRoute(input: TreeRouteSolveInput): TreeRouteSolveResult {
  const wsCap = Math.max(0, Math.trunc(input.wsCap));
  const forbidSet = new Set<number>(input.forbidNodeIds ?? []);
  const sharedReq = sortedUniquePositiveInts(input.sharedTargets);
  const rawWsTargets: Record<WsNum, readonly number[]> = {
    1: sortedUniquePositiveInts(input.ws1Targets ?? []),
    2: sortedUniquePositiveInts(input.ws2Targets ?? []),
    3: sortedUniquePositiveInts(input.ws3Targets ?? []),
  };

  const resolved = resolveRouteRoots(
    input.graph,
    input.rootIds,
    input.ascendancyName,
    input.ascendancyRootIds,
    sharedReq,
  );
  const isThreeSetCap = wsCap === MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS;
  const hasManifoldMaster =
    hasManifoldMasterInGraph(input.graph, sharedReq) ||
    hasManifoldMasterInGraph(input.graph, input.rootIds);
  const weaponSetCount: 2 | 3 =
    rawWsTargets[3].length > 0 || isThreeSetCap || hasManifoldMaster ? 3 : 2;

  const mainStartRoots = resolved.mainRoots.filter(
    (id) => input.graph.nodes.get(id)?.isClassStart === true,
  );
  const mainSeeds =
    mainStartRoots.length > 0
      ? [
          ...bfsWithinSet(
            input.graph,
            new Set<number>(mainStartRoots),
            new Set<number>(resolved.mainRoots),
            (nd) => !nd.isAscendancy && !nd.isMastery,
          ),
        ].sort((a, b) => a - b)
      : resolved.mainRoots;

  const ascStartRoots = resolved.ascRoots.filter(
    (id) => input.graph.nodes.get(id)?.isAscendancyStart === true,
  );
  const ascSeeds =
    ascStartRoots.length > 0
      ? [
          ...bfsWithinSet(
            input.graph,
            new Set<number>(ascStartRoots),
            new Set<number>(resolved.ascRoots),
            (nd) =>
              nd.isAscendancy &&
              (resolved.ascKey.length === 0 || resolveAscendancyKeyForNode(nd) === resolved.ascKey),
          ),
        ].sort((a, b) => a - b)
      : resolved.ascRoots;

  const {
    unknown,
    conflicts,
    ineligible,
    cleanWsTargets,
    standaloneWsNodes,
    sharedMainTargetsBase,
    sharedAscTargets,
    standaloneSharedNodes,
  } = screenRouteTargets({
    graph: input.graph,
    rootIds: input.rootIds,
    sharedReq,
    rawWsTargets,
    forbidSet,
    ascMismatches: resolved.ascMismatches,
  });

  const { sharedMain, sharedAsc, sharedUnreachable, wsSolved, promotedBridges } =
    runIterativeRouteSolve({
      graph: input.graph,
      rootIds: input.rootIds,
      mainRoots: resolved.mainRoots,
      mainSeeds,
      ascRoots: resolved.ascRoots,
      ascSeeds,
      ascKey: resolved.ascKey,
      sharedMainTargetsBase,
      sharedAscTargets,
      cleanWsTargets,
      forbidSet,
      wsCap,
      autoPromoteBridges: input.autoPromoteBridges === true,
      unlockContext: input.unlockContext,
    });

  const shared = sortedUniquePositiveInts([...sharedMain, ...sharedAsc, ...standaloneSharedNodes]);
  const ws1 = sortedUniquePositiveInts([...wsSolved.best.ws[1], ...standaloneWsNodes[1]]);
  const ws2 = sortedUniquePositiveInts([...wsSolved.best.ws[2], ...standaloneWsNodes[2]]);
  const ws3 = sortedUniquePositiveInts([...wsSolved.best.ws[3], ...standaloneWsNodes[3]]);
  const allAllocated = sortedUniquePositiveInts([...shared, ...ws1, ...ws2, ...ws3]);
  const points = countRoutePoints(input.graph, shared, ws1, ws2, ws3, wsCap, weaponSetCount);

  const validation = validateTreeRoute({
    graph: input.graph,
    rootIds: mainStartRoots.length > 0 ? mainStartRoots : resolved.mainRoots,
    ascendancyName: input.ascendancyName ?? (resolved.ascKey || undefined),
    ascendancyRootIds: ascStartRoots.length > 0 ? ascStartRoots : resolved.ascRoots,
    shared,
    ws1,
    ws2,
    ws3,
    forbidNodeIds: input.forbidNodeIds,
    wsCap,
    unlockContext: input.unlockContext,
  });

  const mergedConflicts: TreeRouteConflictEntry[] = [...conflicts];
  for (const c of validation.conflicts) {
    if (!mergedConflicts.some((e) => e.nodeId === c.nodeId && e.kind === c.kind)) {
      mergedConflicts.push(c);
    }
  }
  const mergedIneligible: TreeRouteIneligibleEntry[] = [...ineligible];
  for (const ie of validation.ineligible) {
    if (!mergedIneligible.some((e) => e.nodeId === ie.nodeId && e.set === ie.set)) {
      mergedIneligible.push(ie);
    }
  }

  const ok =
    validation.valid &&
    unknown.size === 0 &&
    sharedUnreachable.length === 0 &&
    wsSolved.best.unreachableTotal === 0 &&
    mergedConflicts.length === 0 &&
    mergedIneligible.length === 0;

  return {
    ok,
    shared,
    ws1,
    ws2,
    ws3,
    allAllocated,
    points,
    unknownNodeIds: [...unknown].sort((a, b) => a - b),
    unreachable: {
      shared: sharedUnreachable,
      ws1: wsSolved.best.unreachable[1],
      ws2: wsSolved.best.unreachable[2],
      ws3: wsSolved.best.unreachable[3],
    },
    conflicts: mergedConflicts,
    ineligible: mergedIneligible,
    overCap: validation.overCap,
    bridgeCandidates: wsSolved.bridgeCandidates,
    promotedBridges,
    validation,
  };
}
