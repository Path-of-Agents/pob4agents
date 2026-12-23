// SPDX-License-Identifier: GPL-3.0-only
import {
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  isStandaloneFreePassive,
} from "@pob4agents/game-data";
import type { TreeRouteConflictEntry, TreeRouteIneligibleEntry } from "@pob4agents/schema";
import { isNodeAnointOnly, type WsNum } from "./route_validate.js";
import type { TreeGraph } from "./types.js";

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
