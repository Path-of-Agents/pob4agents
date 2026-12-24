// SPDX-License-Identifier: GPL-3.0-only
import {
  collectEntwinedRealitiesJumpableIds,
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  isStandaloneFreePassive,
  type NodeUnlockContext,
} from "@pob4agents/game-data";
import type { TreeRouteConflictEntry, TreeRouteIneligibleEntry } from "@pob4agents/schema";
import {
  bfsWithinSet,
  buildRouteUnlockContext,
  isNodeAnointOnly,
  resolveAscendancyKeyForNode,
  resolveEntwinedRealitiesJumpTargets,
  sortedUniquePositiveInts,
  type WsNum,
} from "./route_validate.js";
import { steinerShortestPath } from "./steiner.js";
import type { TreeGraph } from "./types.js";

export interface EntwinedKeystoneSupportCheck {
  readonly valid: boolean;
  readonly physicallyConnectedMain: ReadonlySet<number>;
  readonly physicallyConnectedAsc: ReadonlySet<number>;
  readonly supportedJumpTargets: ReadonlySet<number>;
  readonly unsupportedNodeIds: readonly number[];
  readonly missingKeystoneIds: readonly number[];
}

/**
 * Verify that every node in `mainAdded` is either physically connected to `mainSeeds`
 * or covered by an allocated, physically-connected Keystone under Entwined Realities.
 * When any jumped node lost its supporting Keystone during a fixed-point pass, identifies
 * deterministic candidate supporting Keystones from `candidateKeystonePool` so the solver
 * can pin them as required physical targets on the next iteration.
 */
export function verifyEntwinedKeystoneSupport(params: {
  readonly graph: TreeGraph;
  readonly mainSeeds: readonly number[];
  readonly mainAdded: readonly number[];
  readonly ascSeeds: readonly number[];
  readonly ascAdded: readonly number[];
  readonly ascKey: string;
  readonly candidateKeystonePool: readonly number[];
  readonly mainForbid: ReadonlySet<number>;
  readonly unreachableKeystones: ReadonlySet<number>;
}): EntwinedKeystoneSupportCheck {
  const mainAllowed = new Set<number>([...params.mainSeeds, ...params.mainAdded]);
  const physicallyConnectedMain = bfsWithinSet(
    params.graph,
    new Set<number>(params.mainSeeds),
    mainAllowed,
    (nd) =>
      !nd.isAscendancy && !nd.isMastery && nd.isQuestReward !== true && nd.isOnlyWeaponSet !== true,
  );
  const ascAllowed = new Set<number>([...params.ascSeeds, ...params.ascAdded]);
  const physicallyConnectedAsc = bfsWithinSet(
    params.graph,
    new Set<number>(params.ascSeeds),
    ascAllowed,
    (nd) =>
      nd.isAscendancy &&
      nd.isOnlyWeaponSet !== true &&
      (params.ascKey.length === 0 || resolveAscendancyKeyForNode(nd) === params.ascKey),
  );
  const supportedJumpTargets = resolveEntwinedRealitiesJumpTargets(
    params.graph,
    physicallyConnectedAsc,
    physicallyConnectedMain,
  );

  const unsupportedNodeIds: number[] = [];
  for (const id of params.mainAdded) {
    if (!physicallyConnectedMain.has(id) && !supportedJumpTargets.has(id)) {
      unsupportedNodeIds.push(id);
    }
  }
  if (unsupportedNodeIds.length === 0) {
    return {
      valid: true,
      physicallyConnectedMain,
      physicallyConnectedAsc,
      supportedJumpTargets,
      unsupportedNodeIds: [],
      missingKeystoneIds: [],
    };
  }

  const candidateKeystones = [...new Set(params.candidateKeystonePool)]
    .filter((id) => {
      if (params.mainForbid.has(id) || params.unreachableKeystones.has(id)) return false;
      const nd = params.graph.nodes.get(id);
      return nd !== undefined && nd.kind === "keystone" && !nd.isAscendancy;
    })
    .sort((a, b) => a - b);

  const missingSet = new Set<number>();
  const uncovered = new Set<number>(unsupportedNodeIds);
  for (const ksId of candidateKeystones) {
    if (uncovered.size === 0) break;
    const covered = collectEntwinedRealitiesJumpableIds(
      params.graph.nodes.values(),
      new Set<number>([ksId]),
      params.graph.entwinedRealitiesRadius,
    );
    let hitsAny = false;
    for (const uid of [...uncovered]) {
      if (covered.has(uid)) {
        hitsAny = true;
        uncovered.delete(uid);
      }
    }
    if (hitsAny) {
      missingSet.add(ksId);
    }
  }

  return {
    valid: false,
    physicallyConnectedMain,
    physicallyConnectedAsc,
    supportedJumpTargets,
    unsupportedNodeIds: unsupportedNodeIds.sort((a, b) => a - b),
    missingKeystoneIds: [...missingSet].sort((a, b) => a - b),
  };
}

function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

export function solveSharedWithUnlockFixedPoint(params: {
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
  const MAX_FIXED_POINT_PASSES = 12;
  const requestedMainSet = new Set<number>(params.sharedMainTargets);
  let knownAllocated = new Set<number>([...params.mainSeeds, ...params.ascSeeds]);
  let knownPhysical = new Set<number>([...params.mainSeeds, ...params.ascSeeds]);
  const pinnedKeystones = new Set<number>();
  const unreachableKeystones = new Set<number>();
  let mainAdded: readonly number[] = [];
  let ascAdded: readonly number[] = [];
  let sharedUnreachable: readonly number[] = [];
  let lastSupportValid = true;
  let lastSupportedJumpTargets: ReadonlySet<number> = new Set<number>();
  let lastUnlockCtx = buildRouteUnlockContext(params.unlockContext, params.ascKey, knownAllocated);

  for (let pass = 0; pass < MAX_FIXED_POINT_PASSES; pass += 1) {
    const unlockCtx = buildRouteUnlockContext(params.unlockContext, params.ascKey, knownAllocated);
    lastUnlockCtx = unlockCtx;
    const ascRes =
      params.ascActive && params.ascSeeds.length > 0
        ? steinerShortestPath(
            params.graph,
            params.ascSeeds,
            params.sharedAscTargets,
            undefined,
            unlockCtx,
            {
              forbidNodeIds: params.ascForbid,
            },
          )
        : null;
    ascAdded = ascRes?.addedNodeIds ?? [];
    const ascUnreach = ascRes?.unreachableTargets ?? params.sharedAscTargets;

    const effectiveMainTargets = sortedUniquePositiveInts([
      ...params.sharedMainTargets,
      ...pinnedKeystones,
    ]);
    const rawKeystonePool =
      pass === 0
        ? [...params.mainSeeds, ...effectiveMainTargets.filter((id) => !params.mainForbid.has(id))]
        : [...params.mainSeeds, ...mainAdded, ...pinnedKeystones];
    const keystonePool = rawKeystonePool.filter((id) => !unreachableKeystones.has(id));
    const entwinedJumpTargets = resolveEntwinedRealitiesJumpTargets(
      params.graph,
      [...params.ascSeeds, ...ascAdded],
      keystonePool,
    );
    const mainRes = steinerShortestPath(
      params.graph,
      params.mainSeeds,
      effectiveMainTargets,
      undefined,
      unlockCtx,
      { forbidNodeIds: params.mainForbid, entwinedJumpTargets },
    );
    mainAdded = mainRes.addedNodeIds;

    let droppedUnreachableKs = false;
    for (const uid of mainRes.unreachableTargets) {
      const nd = params.graph.nodes.get(uid);
      if (nd?.kind === "keystone" && !nd.isAscendancy) {
        unreachableKeystones.add(uid);
        if (pinnedKeystones.delete(uid)) {
          droppedUnreachableKs = true;
        }
      }
    }

    const support = verifyEntwinedKeystoneSupport({
      graph: params.graph,
      mainSeeds: params.mainSeeds,
      mainAdded,
      ascSeeds: params.ascSeeds,
      ascAdded,
      ascKey: params.ascKey,
      candidateKeystonePool: keystonePool,
      mainForbid: params.mainForbid,
      unreachableKeystones,
    });
    lastSupportValid = support.valid;
    lastSupportedJumpTargets = support.supportedJumpTargets;

    const reportedMainUnreach = mainRes.unreachableTargets.filter((id) => requestedMainSet.has(id));
    sharedUnreachable = sortedUniquePositiveInts([...reportedMainUnreach, ...ascUnreach]);

    const nextPhysical = new Set<number>([
      ...support.physicallyConnectedMain,
      ...support.physicallyConnectedAsc,
    ]);
    let physicalGrew = false;
    for (const pid of nextPhysical) {
      if (!knownPhysical.has(pid)) {
        physicalGrew = true;
        break;
      }
    }
    knownPhysical = nextPhysical;
    if (physicalGrew && unreachableKeystones.size > 0) {
      // Newly allocated physical/ascendancy nodes may satisfy unlock constraints for earlier unreachable Keystones.
      unreachableKeystones.clear();
    }

    const nextAllocated = new Set<number>([
      ...params.mainSeeds,
      ...mainAdded,
      ...params.ascSeeds,
      ...ascAdded,
    ]);
    const unchanged = sameNumberSet(nextAllocated, knownAllocated);
    knownAllocated = nextAllocated;

    if (!support.valid) {
      let pinnedNew = false;
      for (const ksId of support.missingKeystoneIds) {
        if (!pinnedKeystones.has(ksId)) {
          pinnedKeystones.add(ksId);
          pinnedNew = true;
        }
      }
      if (pinnedNew || droppedUnreachableKs) {
        continue;
      }
      mainAdded = [...support.physicallyConnectedMain].filter(
        (id) => !params.mainSeeds.includes(id),
      );
      continue;
    }

    const jumpStable = sameNumberSet(support.supportedJumpTargets, entwinedJumpTargets);
    if ((unchanged && jumpStable) || (sharedUnreachable.length === 0 && jumpStable)) {
      break;
    }
  }

  // Hard invariant guard: never return a route containing unsupported jump nodes even at max iterations.
  if (!lastSupportValid) {
    const safeTargets = sortedUniquePositiveInts([
      ...params.sharedMainTargets,
      ...[...pinnedKeystones].filter((id) => !unreachableKeystones.has(id)),
    ]);
    const safeRes = steinerShortestPath(
      params.graph,
      params.mainSeeds,
      safeTargets,
      undefined,
      lastUnlockCtx,
      { forbidNodeIds: params.mainForbid, entwinedJumpTargets: lastSupportedJumpTargets },
    );
    const recheck = verifyEntwinedKeystoneSupport({
      graph: params.graph,
      mainSeeds: params.mainSeeds,
      mainAdded: safeRes.addedNodeIds,
      ascSeeds: params.ascSeeds,
      ascAdded,
      ascKey: params.ascKey,
      candidateKeystonePool: [],
      mainForbid: params.mainForbid,
      unreachableKeystones,
    });
    if (recheck.valid) {
      mainAdded = safeRes.addedNodeIds;
      sharedUnreachable = sortedUniquePositiveInts([
        ...safeRes.unreachableTargets.filter((id) => requestedMainSet.has(id)),
        ...sharedUnreachable.filter((id) => !requestedMainSet.has(id)),
      ]);
    } else {
      const physOnlyRes = steinerShortestPath(
        params.graph,
        params.mainSeeds,
        params.sharedMainTargets,
        undefined,
        lastUnlockCtx,
        { forbidNodeIds: params.mainForbid, entwinedJumpTargets: new Set<number>() },
      );
      mainAdded = physOnlyRes.addedNodeIds;
      sharedUnreachable = sortedUniquePositiveInts([
        ...physOnlyRes.unreachableTargets,
        ...sharedUnreachable.filter((id) => !requestedMainSet.has(id)),
      ]);
    }
  }

  return { mainAdded, ascAdded, sharedUnreachable };
}

export function screenRouteTargets(params: {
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
