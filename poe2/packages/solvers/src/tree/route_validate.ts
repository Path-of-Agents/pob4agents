// SPDX-License-Identifier: GPL-3.0-only
import {
  collectEntwinedRealitiesJumpableIds,
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  hasEntwinedRealitiesAllocated,
  isNodeUnlocked,
  isStandaloneFreePassive,
  type NodeUnlockContext,
  normalizeAscendancyIdentity,
} from "@pob4agents/game-data";
import type {
  TreeRouteConflictEntry,
  TreeRouteIneligibleEntry,
  TreeRouteOverCapEntry,
  TreeRouteValidationResult,
} from "@pob4agents/schema";
import type { TreeGraph, TreeNode, TreeRouteValidateInput } from "./types.js";

export type WsNum = 1 | 2 | 3;

export const MANIFOLD_MASTER_NODE_ID = 50042;

export function hasManifoldMasterInGraph(graph: TreeGraph, ids: readonly number[]): boolean {
  for (const id of ids) {
    if (id === MANIFOLD_MASTER_NODE_ID) {
      return true;
    }
    const nd = graph.nodes.get(id);
    if (nd?.isAscendancy === true && nd.name.trim().toLowerCase() === "manifold master") {
      return true;
    }
  }
  return false;
}

export function sortedUniquePositiveInts(ids: Iterable<number>): number[] {
  const set = new Set<number>();
  for (const id of ids) {
    if (Number.isInteger(id) && id > 0) {
      set.add(id);
    }
  }
  return [...set].sort((a, b) => a - b);
}

export function isNodeAnointOnly(nd: TreeNode): boolean {
  if (nd.isQuestReward === true || nd.isOnlyWeaponSet === true || nd.isFreeAllocate === true) {
    return false;
  }
  return (
    nd.isBlighted === true ||
    (nd.neighbors.length === 0 && !nd.isClassStart && !nd.isAscendancyStart && !nd.isAscendancy)
  );
}

export function normalizeAscKey(raw: string | undefined): string {
  const norm = normalizeAscendancyIdentity(raw);
  return norm === "abyssal lich" ? "lich" : norm;
}

export function resolveAscendancyKeyForNode(nd: TreeNode): string {
  if (!nd.isAscendancy) {
    return "";
  }
  return normalizeAscKey(nd.ascendancyName);
}

function findAscendancyStartIds(graph: TreeGraph, ascKey: string): number[] {
  if (ascKey.length === 0) {
    return [];
  }
  const out: number[] = [];
  for (const id of graph.ascendancyStartIds) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && resolveAscendancyKeyForNode(nd) === ascKey) {
      out.push(id);
    }
  }
  return out.sort((a, b) => a - b);
}

export function bfsWithinSet(
  graph: TreeGraph,
  seeds: ReadonlySet<number>,
  allowed: ReadonlySet<number>,
  predicate: (nd: TreeNode) => boolean,
): Set<number> {
  const visited = new Set<number>();
  const queue: number[] = [];
  for (const s of [...seeds].sort((a, b) => a - b)) {
    const nd = graph.nodes.get(s);
    if (nd !== undefined && allowed.has(s) && predicate(nd)) {
      visited.add(s);
      queue.push(s);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const nd = graph.nodes.get(cur);
    if (nd === undefined) continue;
    for (const nb of nd.neighbors) {
      if (visited.has(nb) || !allowed.has(nb)) continue;
      const nbNode = graph.nodes.get(nb);
      if (nbNode !== undefined && predicate(nbNode)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }
  return visited;
}

export interface ResolvedRouteRoots {
  readonly mainRoots: readonly number[];
  readonly ascKey: string;
  readonly ascRoots: readonly number[];
  readonly ascMismatches: readonly number[];
}

export function resolveRouteRoots(
  graph: TreeGraph,
  rootIds: readonly number[],
  ascendancyName: string | undefined,
  explicitAscRoots: readonly number[] | undefined,
  sharedIds: readonly number[],
): ResolvedRouteRoots {
  const mainRoots = new Set<number>();
  const ascRoots = new Set<number>();
  let ascKey = normalizeAscKey(ascendancyName);
  const ascMismatches = new Set<number>();

  for (const rid of rootIds) {
    const nd = graph.nodes.get(rid);
    if (nd === undefined) continue;
    if (nd.isAscendancy) {
      const k = resolveAscendancyKeyForNode(nd);
      if (ascKey.length === 0 && k.length > 0) ascKey = k;
      if (k.length === 0 || k === ascKey) {
        ascRoots.add(rid);
      } else {
        ascMismatches.add(rid);
      }
    } else {
      mainRoots.add(rid);
    }
  }

  for (const arid of explicitAscRoots ?? []) {
    const nd = graph.nodes.get(arid);
    if (nd?.isAscendancy) {
      const k = resolveAscendancyKeyForNode(nd);
      if (ascKey.length === 0 && k.length > 0) ascKey = k;
      if (k.length === 0 || k === ascKey) {
        ascRoots.add(arid);
      }
    }
  }

  for (const sid of sharedIds) {
    const nd = graph.nodes.get(sid);
    if (nd === undefined || !nd.isAscendancy) continue;
    const k = resolveAscendancyKeyForNode(nd);
    if (ascKey.length === 0 && k.length > 0) {
      ascKey = k;
    } else if (ascKey.length > 0 && k.length > 0 && k !== ascKey) {
      ascMismatches.add(sid);
    }
  }

  if (ascKey.length > 0) {
    for (const startId of findAscendancyStartIds(graph, ascKey)) {
      ascRoots.add(startId);
    }
  }

  return {
    mainRoots: [...mainRoots].sort((a, b) => a - b),
    ascKey,
    ascRoots: [...ascRoots].sort((a, b) => a - b),
    ascMismatches: [...ascMismatches].sort((a, b) => a - b),
  };
}

export function buildRouteUnlockContext(
  unlockContext: NodeUnlockContext | undefined,
  ascKey: string,
  allocatedNodeIds: ReadonlySet<number>,
): NodeUnlockContext {
  return {
    ...(unlockContext !== undefined
      ? {
          ...(unlockContext.ascendancyName !== undefined
            ? { ascendancyName: unlockContext.ascendancyName }
            : {}),
          ...(unlockContext.ascendancyInternalId !== undefined
            ? { ascendancyInternalId: unlockContext.ascendancyInternalId }
            : {}),
          ...(unlockContext.variantOverrides !== undefined
            ? { variantOverrides: unlockContext.variantOverrides }
            : {}),
        }
      : {}),
    ...(ascKey.length > 0 && unlockContext?.ascendancyName === undefined
      ? { ascendancyName: ascKey }
      : {}),
    allocatedNodeIds,
  };
}

function isUnlockedExcludingSelf(
  nd: TreeNode,
  allocated: ReadonlySet<number>,
  unlockContext: NodeUnlockContext | undefined,
  ascKey: string,
): boolean {
  if (nd.unlockConstraint === undefined) {
    return true;
  }
  const allocWithoutSelf = new Set<number>(allocated);
  allocWithoutSelf.delete(nd.id);
  return isNodeUnlocked(
    nd.unlockConstraint,
    buildRouteUnlockContext(unlockContext, ascKey, allocWithoutSelf),
  );
}

function selectConnectivitySeeds(
  graph: TreeGraph,
  roots: readonly number[],
  inSet: ReadonlySet<number>,
  isStartNode: (nd: TreeNode) => boolean,
): Set<number> {
  const startRoots = roots.filter((r) => {
    const nd = graph.nodes.get(r);
    return nd !== undefined && isStartNode(nd);
  });
  const effective = startRoots.length > 0 ? startRoots : roots;
  return new Set<number>(effective.filter((r) => inSet.has(r)));
}

/**
 * Offline PoB2-parity validator for proposed `Shared + WS1/WS2/WS3` passive allocations.
 * Mirrors `PassiveSpec:FindStartFromNode` + `CanPathThroughAllocMode` + WS-eligibility rules.
 */
function collectRouteOverCap(
  graph: TreeGraph,
  wsList: Record<WsNum, readonly number[]>,
  wsCap: number,
): TreeRouteOverCapEntry[] {
  const overCap: TreeRouteOverCapEntry[] = [];
  const cap = Math.max(0, Math.trunc(wsCap));
  for (const wsNum of [1, 2, 3] as const) {
    const used = wsList[wsNum].filter((id) => {
      const nd = graph.nodes.get(id);
      return nd?.isFreeAllocate !== true && nd?.isQuestReward !== true;
    }).length;
    if (used > cap) {
      overCap.push({ set: wsNum, used, cap, overBy: used - cap });
    }
  }
  return overCap;
}

export function resolveEntwinedRealitiesJumpTargets(
  graph: TreeGraph,
  allocatedAscIds: Iterable<number>,
  allocatedMainIds: Iterable<number>,
): ReadonlySet<number> {
  if (!hasEntwinedRealitiesAllocated(allocatedAscIds, (id) => graph.nodes.get(id))) {
    return new Set<number>();
  }
  const allocatedKeystones = new Set<number>();
  for (const id of allocatedMainIds) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && nd.kind === "keystone" && !nd.isAscendancy) {
      allocatedKeystones.add(id);
    }
  }
  if (allocatedKeystones.size === 0) {
    return new Set<number>();
  }
  return collectEntwinedRealitiesJumpableIds(
    graph.nodes.values(),
    allocatedKeystones,
    graph.entwinedRealitiesRadius,
  );
}

function collectDisconnectedWs(
  graph: TreeGraph,
  wsList: Record<WsNum, readonly number[]>,
  connectedSharedMain: ReadonlySet<number>,
  unknown: ReadonlySet<number>,
  entwinedJumpTargets?: ReadonlySet<number>,
): Record<WsNum, number[]> {
  const disconnectedWs: Record<WsNum, number[]> = { 1: [], 2: [], 3: [] };
  for (const wsNum of [1, 2, 3] as const) {
    const wsIds = wsList[wsNum];
    if (wsIds.length === 0) continue;
    const allowed = new Set<number>([...connectedSharedMain, ...wsIds]);
    const reached = bfsWithinSet(
      graph,
      connectedSharedMain,
      allowed,
      (nd) =>
        !nd.isAscendancy &&
        !nd.isMastery &&
        nd.isQuestReward !== true &&
        nd.isOnlyWeaponSet !== true,
    );
    for (const id of wsIds) {
      if (unknown.has(id) || reached.has(id) || entwinedJumpTargets?.has(id) === true) {
        continue;
      }
      const nd = graph.nodes.get(id);
      if (nd !== undefined && nd.isOnlyWeaponSet === true && nd.isFreeAllocate === true) {
        continue;
      }
      disconnectedWs[wsNum].push(id);
    }
  }
  return disconnectedWs;
}

export function countRoutePoints(
  graph: TreeGraph,
  shared: readonly number[],
  ws1: readonly number[],
  ws2: readonly number[],
  ws3: readonly number[],
  wsCap: number,
  weaponSetCount: 2 | 3,
): {
  readonly sharedPoints: number;
  readonly ascendancyPoints: number;
  readonly ws1Points: number;
  readonly ws2Points: number;
  readonly ws3Points: number;
  readonly totalPassivePoints: number;
  readonly wsCap: number;
  readonly weaponSetCount: 2 | 3;
} {
  let sharedPoints = 0;
  let ascendancyPoints = 0;
  for (const id of shared) {
    const nd = graph.nodes.get(id);
    if (
      nd === undefined ||
      nd.isClassStart ||
      nd.isAscendancyStart ||
      nd.isMultipleChoiceOption === true ||
      nd.isFreeAllocate === true ||
      nd.isQuestReward === true
    ) {
      continue;
    }
    if (nd.isAscendancy) ascendancyPoints += 1;
    else sharedPoints += 1;
  }
  const paid = (ids: readonly number[]): number =>
    ids.filter((id) => {
      const nd = graph.nodes.get(id);
      return nd?.isFreeAllocate !== true && nd?.isQuestReward !== true;
    }).length;
  const [ws1Points, ws2Points, ws3Points] = [paid(ws1), paid(ws2), paid(ws3)];
  return {
    sharedPoints,
    ascendancyPoints,
    ws1Points,
    ws2Points,
    ws3Points,
    totalPassivePoints: sharedPoints + Math.max(ws1Points, ws2Points, ws3Points),
    wsCap,
    weaponSetCount,
  };
}

export function validateTreeRoute(input: TreeRouteValidateInput): TreeRouteValidationResult {
  const shared = sortedUniquePositiveInts(input.shared);
  const wsList: Record<WsNum, readonly number[]> = {
    1: sortedUniquePositiveInts(input.ws1 ?? []),
    2: sortedUniquePositiveInts(input.ws2 ?? []),
    3: sortedUniquePositiveInts(input.ws3 ?? []),
  };
  const sharedSet = new Set<number>(shared);
  const forbidSet = new Set<number>(input.forbidNodeIds ?? []);

  const unknown = new Set<number>();
  for (const id of [...shared, ...wsList[1], ...wsList[2], ...wsList[3]]) {
    if (!input.graph.nodes.has(id)) {
      unknown.add(id);
    }
  }

  const resolved = resolveRouteRoots(
    input.graph,
    input.rootIds,
    input.ascendancyName,
    input.ascendancyRootIds,
    shared,
  );
  const conflicts: TreeRouteConflictEntry[] = [];
  for (const mid of resolved.ascMismatches) {
    conflicts.push({ nodeId: mid, sets: [0], kind: "ascendancy_mismatch" });
  }

  const wsMembership = new Map<number, WsNum[]>();
  for (const wsNum of [1, 2, 3] as const) {
    for (const id of wsList[wsNum]) {
      const list = wsMembership.get(id) ?? [];
      list.push(wsNum);
      wsMembership.set(id, list);
    }
  }
  for (const [id, sets] of [...wsMembership.entries()].sort((a, b) => a[0] - b[0])) {
    if (sharedSet.has(id)) {
      conflicts.push({ nodeId: id, sets: [0, ...sets], kind: "shared_ws_overlap" });
    } else if (sets.length > 1) {
      conflicts.push({ nodeId: id, sets, kind: "ws_overlap" });
    }
  }

  const ineligible: TreeRouteIneligibleEntry[] = [];
  for (const id of shared) {
    const nd = input.graph.nodes.get(id);
    if (nd === undefined) continue;
    if (forbidSet.has(id)) {
      ineligible.push({ nodeId: id, set: 0, reason: "forbidden" });
      continue;
    }
    const sharedCheck = evaluateSharedAllocationEligibility(nd);
    if (!sharedCheck.eligible) {
      ineligible.push({ nodeId: id, set: 0, reason: sharedCheck.reason ?? "only_weapon_set" });
      continue;
    }
    if (!isUnlockedExcludingSelf(nd, sharedSet, input.unlockContext, resolved.ascKey)) {
      ineligible.push({ nodeId: id, set: 0, reason: "locked" });
    }
  }
  for (const wsNum of [1, 2, 3] as const) {
    const branchAlloc = new Set<number>([...shared, ...wsList[wsNum]]);
    for (const id of wsList[wsNum]) {
      const nd = input.graph.nodes.get(id);
      if (nd === undefined) continue;
      if (forbidSet.has(id)) {
        ineligible.push({ nodeId: id, set: wsNum, reason: "forbidden" });
        continue;
      }
      if (!isUnlockedExcludingSelf(nd, branchAlloc, input.unlockContext, resolved.ascKey)) {
        ineligible.push({ nodeId: id, set: wsNum, reason: "locked" });
        continue;
      }
      const check = evaluateWeaponSetEligibility({ ...nd, isAnointOnly: isNodeAnointOnly(nd) });
      if (!check.eligible) {
        ineligible.push({ nodeId: id, set: wsNum, reason: check.reason ?? "disallow_weapon_set" });
      }
    }
  }

  const sharedMain = new Set<number>();
  const sharedAsc = new Set<number>();
  for (const id of shared) {
    const nd = input.graph.nodes.get(id);
    if (nd === undefined) continue;
    if (nd.isAscendancy) sharedAsc.add(id);
    else sharedMain.add(id);
  }
  const mainSeeds = selectConnectivitySeeds(
    input.graph,
    resolved.mainRoots,
    sharedMain,
    (nd) => nd.isClassStart,
  );
  const connectedSharedMain = bfsWithinSet(
    input.graph,
    mainSeeds,
    sharedMain,
    (nd) =>
      !nd.isAscendancy && !nd.isMastery && nd.isQuestReward !== true && nd.isOnlyWeaponSet !== true,
  );
  const ascSeeds = selectConnectivitySeeds(
    input.graph,
    resolved.ascRoots,
    sharedAsc,
    (nd) => nd.isAscendancyStart,
  );
  const connectedSharedAsc = bfsWithinSet(
    input.graph,
    ascSeeds,
    sharedAsc,
    (nd) =>
      nd.isAscendancy &&
      nd.isOnlyWeaponSet !== true &&
      (resolved.ascKey.length === 0 || resolveAscendancyKeyForNode(nd) === resolved.ascKey),
  );

  const entwinedJumpTargets = resolveEntwinedRealitiesJumpTargets(
    input.graph,
    connectedSharedAsc,
    connectedSharedMain,
  );

  const disconnectedShared: number[] = [];
  for (const id of shared) {
    if (unknown.has(id)) continue;
    const nd = input.graph.nodes.get(id);
    if (
      nd !== undefined &&
      isStandaloneFreePassive({ ...nd, hasPhysicalConnections: nd.neighbors.length > 0 })
    ) {
      continue;
    }
    if (
      !connectedSharedMain.has(id) &&
      !connectedSharedAsc.has(id) &&
      !entwinedJumpTargets.has(id)
    ) {
      disconnectedShared.push(id);
    }
  }

  const disconnectedWs = collectDisconnectedWs(
    input.graph,
    wsList,
    connectedSharedMain,
    unknown,
    entwinedJumpTargets,
  );
  const overCap = collectRouteOverCap(input.graph, wsList, input.wsCap);

  const droppedIfLoaded = sortedUniquePositiveInts([
    ...unknown,
    ...disconnectedShared,
    ...disconnectedWs[1],
    ...disconnectedWs[2],
    ...disconnectedWs[3],
  ]);

  const valid =
    unknown.size === 0 &&
    disconnectedShared.length === 0 &&
    disconnectedWs[1].length === 0 &&
    disconnectedWs[2].length === 0 &&
    disconnectedWs[3].length === 0 &&
    conflicts.length === 0 &&
    ineligible.length === 0 &&
    overCap.length === 0;

  return {
    valid,
    unknownNodeIds: [...unknown].sort((a, b) => a - b),
    disconnectedShared,
    disconnectedWs1: disconnectedWs[1],
    disconnectedWs2: disconnectedWs[2],
    disconnectedWs3: disconnectedWs[3],
    droppedIfLoaded,
    conflicts,
    ineligible,
    overCap,
  };
}
