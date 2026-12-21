// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import { collectLockedNodeIds, isWeaponSetEligible } from "@pob4agents/game-data";
import { MAX_WEAPON_SET_POINTS } from "@pob4agents/schema";
import {
  auditResistances,
  effectiveAttrDeficits,
  RESISTANCE_POLICY,
  spiritDeficit,
} from "../rebalance/types.js";
import { roundDecimals } from "../shared/guards.js";
import { computeGoldRespecCost, isSubgraphConnectedToRoots } from "./optimizers.js";
import { isNodeAnointOnly } from "./route_validate.js";
import type {
  TreeGraph,
  WeaponSetAllocMode,
  WeaponSetAssignedNode,
  WeaponSetBudgetSummary,
  WeaponSetCandidateNode,
  WeaponSetPlanInput,
  WeaponSetPlanResult,
  WeaponSwapAuditOptions,
  WeaponSwapGapFinding,
  WeaponSwapSurvivalAudit,
} from "./types.js";

// Defined once in schema's game_rules; re-exported for the callers that import it from solvers.
export { MAX_WEAPON_SET_POINTS };

export const MANIFOLD_MASTER_NODE_ID = 50042;

function collectReachableFromRoots(
  graph: TreeGraph,
  nodeSet: ReadonlySet<number>,
): { readonly hasRoots: boolean; readonly reachable: Set<number> } {
  const roots: number[] = [];
  for (const id of nodeSet) {
    const nd = graph.nodes.get(id);
    if (nd !== undefined && (nd.isClassStart || nd.isAscendancyStart)) {
      roots.push(id);
    }
  }
  if (roots.length === 0) {
    return { hasRoots: false, reachable: new Set<number>() };
  }
  const reachable = new Set<number>(roots);
  const queue = [...roots];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      continue;
    }
    const nd = graph.nodes.get(cur);
    if (nd === undefined) {
      continue;
    }
    for (const nb of nd.neighbors) {
      if (nodeSet.has(nb) && !reachable.has(nb)) {
        reachable.add(nb);
        queue.push(nb);
      }
    }
  }
  return { hasRoots: true, reachable };
}

function resolveEffectiveWeaponSetCount(
  input: WeaponSetPlanInput,
  sharedSet: ReadonlySet<number>,
  warnings: string[],
): 2 | 3 {
  const ascLow = input.unlockContext?.ascendancyName?.trim().toLowerCase() ?? "";
  const hasExplicitNonMasterAscendancy = ascLow.length > 0 && ascLow !== "master at arms";
  const hasManifoldMasterNode =
    sharedSet.has(MANIFOLD_MASTER_NODE_ID) ||
    input.unlockContext?.allocatedNodeIds?.has(MANIFOLD_MASTER_NODE_ID) === true;
  const graphHasManifoldMaster = input.graph.nodes.has(MANIFOLD_MASTER_NODE_ID);
  const requestedWs3 =
    input.weaponSetCount === 3 ||
    (input.currentWs3NodeIds !== undefined && input.currentWs3NodeIds.length > 0) ||
    input.candidates.some((c) => c.preferredSet === 3);

  if (hasExplicitNonMasterAscendancy) {
    if (requestedWs3) {
      warnings.push(
        `Weapon Set 3 (WS3) is restricted to Duelist Master at Arms with Manifold Master (#${MANIFOLD_MASTER_NODE_ID}); capped to 2 weapon sets for ${input.unlockContext?.ascendancyName ?? "this ascendancy"}.`,
      );
    }
    return 2;
  }

  if (graphHasManifoldMaster && !hasManifoldMasterNode) {
    if (requestedWs3) {
      warnings.push(
        `Weapon Set 3 (WS3) requires Manifold Master (#${MANIFOLD_MASTER_NODE_ID}) allocated in Shared; capped to 2 weapon sets.`,
      );
    }
    return 2;
  }

  if (input.weaponSetCount !== undefined) {
    return input.weaponSetCount;
  }
  return hasManifoldMasterNode ? 3 : 2;
}

function pruneDisconnectedWeaponSetNodes(params: {
  readonly graph: TreeGraph;
  readonly sharedSet: ReadonlySet<number>;
  readonly wsSet: Set<number>;
  readonly preferredSet: 1 | 2 | 3;
  readonly assignments: WeaponSetAssignedNode[];
  readonly rejectedNodeIds: number[];
  readonly warnings: string[];
}): { readonly connected: boolean; readonly totalGain: number } {
  const unionSet = new Set<number>([...params.sharedSet, ...params.wsSet]);
  const { hasRoots, reachable } = collectReachableFromRoots(params.graph, unionSet);
  const dropped: number[] = [];

  if (hasRoots) {
    for (const id of [...params.wsSet]) {
      if (!reachable.has(id)) {
        params.wsSet.delete(id);
        dropped.push(id);
        if (!params.rejectedNodeIds.includes(id)) {
          params.rejectedNodeIds.push(id);
        }
      }
    }
  } else if (params.wsSet.size > 0) {
    for (const id of [...params.wsSet]) {
      params.wsSet.delete(id);
      dropped.push(id);
      if (!params.rejectedNodeIds.includes(id)) {
        params.rejectedNodeIds.push(id);
      }
    }
  }

  if (dropped.length > 0) {
    const droppedSet = new Set<number>(dropped);
    for (let i = params.assignments.length - 1; i >= 0; i -= 1) {
      const a = params.assignments[i];
      if (
        a !== undefined &&
        a.weaponSet === params.preferredSet &&
        (!params.wsSet.has(a.nodeId) || a.pathNodeIds.some((pid) => droppedSet.has(pid)))
      ) {
        params.assignments.splice(i, 1);
      }
    }
    params.warnings.push(
      `Filtered ${dropped.length} disconnected WS${params.preferredSet} node(s) not connected to class start via Shared ∪ WS${params.preferredSet}: [${dropped.sort((a, b) => a - b).join(", ")}].`,
    );
  }

  const totalGain = roundDecimals(
    params.assignments
      .filter((a) => a.weaponSet === params.preferredSet)
      .reduce((acc, a) => acc + a.metricGain, 0),
    4,
  );
  const finalUnion = new Set<number>([...params.sharedSet, ...params.wsSet]);
  const fullConnected = isSubgraphConnectedToRoots(params.graph, finalUnion);
  const wsConnected =
    fullConnected || (hasRoots && [...params.wsSet].every((id) => reachable.has(id)));
  if (!fullConnected && wsConnected) {
    params.warnings.push(
      `Shared passive set contains unrooted node(s), but all surviving WS${params.preferredSet} nodes connect to class start via Shared ∪ WS${params.preferredSet}.`,
    );
  }
  return { connected: wsConnected, totalGain };
}

function isWeaponSetEligibleNode(graph: TreeGraph, nodeId: number): boolean {
  const nd = graph.nodes.get(nodeId);
  if (nd === undefined) {
    return false;
  }
  return isWeaponSetEligible({ ...nd, isAnointOnly: isNodeAnointOnly(nd) });
}

function shortestPathToPool(
  graph: TreeGraph,
  pool: ReadonlySet<number>,
  targetId: number,
  blocked: ReadonlySet<number>,
): readonly number[] | null {
  if (pool.has(targetId)) {
    return [];
  }
  const parent = new Map<number, number>();
  const visited = new Set<number>(pool);
  const queue = [...pool].sort((a, b) => a - b);
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      continue;
    }
    const nd = graph.nodes.get(cur);
    if (nd === undefined) {
      continue;
    }
    for (const nb of [...nd.neighbors].sort((a, b) => a - b)) {
      if (visited.has(nb) || blocked.has(nb)) {
        continue;
      }
      if (!isWeaponSetEligibleNode(graph, nb)) {
        continue;
      }
      visited.add(nb);
      parent.set(nb, cur);
      if (nb === targetId) {
        const path: number[] = [];
        let walk: number | undefined = targetId;
        while (walk !== undefined && !pool.has(walk)) {
          path.push(walk);
          walk = parent.get(walk);
        }
        path.reverse();
        return path;
      }
      queue.push(nb);
    }
  }
  return null;
}

function allocateSingleWeaponSet(params: {
  readonly graph: TreeGraph;
  readonly preferredSet: 1 | 2 | 3;
  readonly maxPts: number;
  readonly sharedSet: ReadonlySet<number>;
  readonly lockedSet: ReadonlySet<number>;
  readonly ownSet: Set<number>;
  readonly otherSets: readonly ReadonlySet<number>[];
  readonly sortedCandidates: readonly WeaponSetCandidateNode[];
  readonly rejectedNodeIds: number[];
  readonly warnings: string[];
  readonly assignments: WeaponSetAssignedNode[];
}): number {
  let totalGain = 0.0;
  const gainByNode = new Map<number, number>();
  const setCands: WeaponSetCandidateNode[] = [];
  for (const c of params.sortedCandidates) {
    if (c.preferredSet === params.preferredSet) {
      setCands.push(c);
      gainByNode.set(c.nodeId, c.metricGain);
    }
  }

  for (const cand of setCands) {
    if (params.sharedSet.has(cand.nodeId) || params.ownSet.has(cand.nodeId)) {
      continue;
    }
    if (!isWeaponSetEligibleNode(params.graph, cand.nodeId) || params.lockedSet.has(cand.nodeId)) {
      if (!params.rejectedNodeIds.includes(cand.nodeId)) {
        params.rejectedNodeIds.push(cand.nodeId);
      }
      params.warnings.push(
        params.lockedSet.has(cand.nodeId)
          ? `Node ${cand.nodeId} cannot be assigned to WS${params.preferredSet} (unlockConstraint not satisfied).`
          : `Node ${cand.nodeId} cannot be assigned to WS${params.preferredSet} (start/ascendancy/jewel/keystone restricted).`,
      );
      continue;
    }
    const pool = new Set<number>([...params.sharedSet, ...params.ownSet]);
    const blocked = new Set<number>(params.lockedSet);
    for (const other of params.otherSets) {
      for (const id of other) {
        blocked.add(id);
      }
    }
    const path = shortestPathToPool(params.graph, pool, cand.nodeId, blocked);
    if (path === null) {
      if (!params.rejectedNodeIds.includes(cand.nodeId)) {
        params.rejectedNodeIds.push(cand.nodeId);
      }
      continue;
    }
    if (params.ownSet.size + path.length > params.maxPts) {
      continue;
    }
    for (const pid of path) {
      params.ownSet.add(pid);
      totalGain += gainByNode.get(pid) ?? 0.0;
    }
    const nd = params.graph.nodes.get(cand.nodeId);
    const reason = cand.reason ?? cand.roleTag;
    params.assignments.push({
      nodeId: cand.nodeId,
      name: nd?.name ?? `Node_${cand.nodeId}`,
      ...(nd?.nameZh !== undefined && nd.nameZh.length > 0 ? { nameZh: nd.nameZh } : {}),
      weaponSet: params.preferredSet,
      pointsCost: path.length,
      pathNodeIds: path,
      metricGain: roundDecimals(cand.metricGain, 4),
      metricName: cand.metricName,
      ...(cand.dpsPct !== undefined ? { dpsPct: roundDecimals(cand.dpsPct, 3) } : {}),
      ...(cand.ehpPct !== undefined ? { ehpPct: roundDecimals(cand.ehpPct, 3) } : {}),
      ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
    });
  }
  return roundDecimals(totalGain, 4);
}

function buildWeaponSetBudgetSummaries(params: {
  readonly weaponSetCount: 2 | 3;
  readonly maxPts: number;
  readonly ws1Ids: readonly number[];
  readonly ws2Ids: readonly number[];
  readonly ws3Ids: readonly number[];
  readonly ws1TotalGain: number;
  readonly ws2TotalGain: number;
  readonly ws3TotalGain: number;
  readonly ws1Connected: boolean;
  readonly ws2Connected: boolean;
  readonly ws3Connected: boolean | undefined;
  readonly setRoles?: Readonly<Record<number, string>> | undefined;
}): readonly WeaponSetBudgetSummary[] {
  const roleOf = (s: 1 | 2 | 3): string | undefined => {
    const raw = params.setRoles !== undefined ? ownValue(params.setRoles, String(s)) : undefined;
    return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
  };
  return [
    {
      set: 1,
      used: params.ws1Ids.length,
      max: params.maxPts,
      totalGain: params.ws1TotalGain,
      connected: params.ws1Connected,
      nodeIds: params.ws1Ids,
      ...(roleOf(1) !== undefined ? { role: roleOf(1) } : {}),
    },
    {
      set: 2,
      used: params.ws2Ids.length,
      max: params.maxPts,
      totalGain: params.ws2TotalGain,
      connected: params.ws2Connected,
      nodeIds: params.ws2Ids,
      ...(roleOf(2) !== undefined ? { role: roleOf(2) } : {}),
    },
    ...(params.weaponSetCount === 3
      ? [
          {
            set: 3 as const,
            used: params.ws3Ids.length,
            max: params.maxPts,
            totalGain: params.ws3TotalGain,
            connected: params.ws3Connected === true,
            nodeIds: params.ws3Ids,
            ...(roleOf(3) !== undefined ? { role: roleOf(3) } : {}),
          },
        ]
      : []),
  ];
}

export function planWeaponSetAllocation(input: WeaponSetPlanInput): WeaponSetPlanResult {
  const maxPts = Math.max(0, Math.floor(input.maxWeaponSetPoints ?? MAX_WEAPON_SET_POINTS));
  const sharedSet = new Set<number>(input.sharedNodeIds);
  const lockedSet =
    input.unlockContext !== undefined
      ? collectLockedNodeIds(input.graph.nodes.values(), input.unlockContext)
      : new Set<number>();
  const ws1Set = new Set<number>();
  const ws2Set = new Set<number>();
  const ws3Set = new Set<number>();
  const rejectedNodeIds: number[] = [];
  const warnings: string[] = [];
  const assignments: WeaponSetAssignedNode[] = [];
  const weaponSetCount = resolveEffectiveWeaponSetCount(input, sharedSet, warnings);

  const sortedCandidates = [...input.candidates].sort(
    (a, b) => b.metricGain - a.metricGain || a.nodeId - b.nodeId,
  );

  if (weaponSetCount === 2) {
    for (const c of sortedCandidates) {
      if (c.preferredSet === 3 && !rejectedNodeIds.includes(c.nodeId)) {
        rejectedNodeIds.push(c.nodeId);
      }
    }
  }

  const { hasRoots: sharedHasRoots, reachable: rootedShared } = collectReachableFromRoots(
    input.graph,
    sharedSet,
  );
  const attachmentShared = sharedHasRoots ? rootedShared : new Set<number>();

  const commonAlloc = {
    graph: input.graph,
    maxPts,
    sharedSet: attachmentShared,
    lockedSet,
    sortedCandidates,
    rejectedNodeIds,
    warnings,
    assignments,
  };
  allocateSingleWeaponSet({
    ...commonAlloc,
    preferredSet: 1,
    ownSet: ws1Set,
    otherSets: [ws2Set, ws3Set],
  });
  allocateSingleWeaponSet({
    ...commonAlloc,
    preferredSet: 2,
    ownSet: ws2Set,
    otherSets: [ws1Set, ws3Set],
  });
  if (weaponSetCount === 3) {
    allocateSingleWeaponSet({
      ...commonAlloc,
      preferredSet: 3,
      ownSet: ws3Set,
      otherSets: [ws1Set, ws2Set],
    });
  }

  const ws1Check = pruneDisconnectedWeaponSetNodes({
    graph: input.graph,
    sharedSet,
    wsSet: ws1Set,
    preferredSet: 1,
    assignments,
    rejectedNodeIds,
    warnings,
  });
  const ws2Check = pruneDisconnectedWeaponSetNodes({
    graph: input.graph,
    sharedSet,
    wsSet: ws2Set,
    preferredSet: 2,
    assignments,
    rejectedNodeIds,
    warnings,
  });
  const ws3Check =
    weaponSetCount === 3
      ? pruneDisconnectedWeaponSetNodes({
          graph: input.graph,
          sharedSet,
          wsSet: ws3Set,
          preferredSet: 3,
          assignments,
          rejectedNodeIds,
          warnings,
        })
      : undefined;

  const ws1TotalGain = ws1Check.totalGain;
  const ws2TotalGain = ws2Check.totalGain;
  const ws3TotalGain = ws3Check?.totalGain ?? 0;
  const ws1Connected = ws1Check.connected;
  const ws2Connected = ws2Check.connected;
  const ws3Connected = ws3Check?.connected;

  const allocModes: Record<number, WeaponSetAllocMode> = {};
  for (const id of [...sharedSet].sort((a, b) => a - b)) allocModes[id] = 0;
  for (const id of [...ws1Set].sort((a, b) => a - b)) allocModes[id] = 1;
  for (const id of [...ws2Set].sort((a, b) => a - b)) allocModes[id] = 2;
  if (weaponSetCount === 3) {
    for (const id of [...ws3Set].sort((a, b) => a - b)) allocModes[id] = 3;
  }

  if (!ws1Connected) warnings.push("WS1 passive subgraph is disconnected from class start.");
  if (!ws2Connected) warnings.push("WS2 passive subgraph is disconnected from class start.");
  if (ws3Connected === false)
    warnings.push("WS3 passive subgraph is disconnected from class start.");

  const droppedNodes: number[] = [];
  for (const id of new Set<number>(input.currentWs1NodeIds ?? [])) {
    if (!ws1Set.has(id) && !sharedSet.has(id)) droppedNodes.push(id);
  }
  for (const id of new Set<number>(input.currentWs2NodeIds ?? [])) {
    if (!ws2Set.has(id) && !sharedSet.has(id)) droppedNodes.push(id);
  }
  for (const id of new Set<number>(input.currentWs3NodeIds ?? [])) {
    if (!ws3Set.has(id) && !sharedSet.has(id)) droppedNodes.push(id);
  }
  const respec = computeGoldRespecCost(droppedNodes, input.graph, input.characterLevel);

  const ws1IdsSorted = [...ws1Set].sort((a, b) => a - b);
  const ws2IdsSorted = [...ws2Set].sort((a, b) => a - b);
  const ws3IdsSorted = [...ws3Set].sort((a, b) => a - b);
  const weaponSets = buildWeaponSetBudgetSummaries({
    weaponSetCount,
    maxPts,
    ws1Ids: ws1IdsSorted,
    ws2Ids: ws2IdsSorted,
    ws3Ids: ws3IdsSorted,
    ws1TotalGain,
    ws2TotalGain,
    ws3TotalGain,
    ws1Connected,
    ws2Connected,
    ws3Connected,
    setRoles: input.setRoles,
  });

  return {
    ok: true,
    weaponSetCount,
    maxWeaponSetPoints: maxPts,
    sharedNodeIds: [...sharedSet].sort((a, b) => a - b),
    ws1NodeIds: ws1IdsSorted,
    ws2NodeIds: ws2IdsSorted,
    ...(weaponSetCount === 3 ? { ws3NodeIds: ws3IdsSorted } : {}),
    allocModes,
    ws1PointsUsed: ws1Set.size,
    ws2PointsUsed: ws2Set.size,
    ...(weaponSetCount === 3 ? { ws3PointsUsed: ws3Set.size } : {}),
    ws1TotalGain,
    ws2TotalGain,
    ...(weaponSetCount === 3 ? { ws3TotalGain } : {}),
    ws1Connected,
    ws2Connected,
    ...(ws3Connected !== undefined ? { ws3Connected } : {}),
    weaponSets,
    assignments,
    respecGoldCost: respec.totalGold,
    rejectedNodeIds: rejectedNodeIds.sort((a, b) => a - b),
    warnings,
  };
}

export function auditWeaponSwapSurvival(opts: WeaponSwapAuditOptions): WeaponSwapSurvivalAudit {
  const overcapTarget = opts.overcapTargetPct ?? 15;
  const chaosFloor = opts.chaosFloorPct ?? 0;
  const maxEhpDropPct = opts.maxAcceptableEhpDropPct ?? 20;

  const findings: WeaponSwapGapFinding[] = [];
  const resWs1 = auditResistances(opts.ws1, overcapTarget, chaosFloor);
  const resWs2 = auditResistances(opts.ws2, overcapTarget, chaosFloor);

  for (let i = 0; i < resWs2.elements.length; i += 1) {
    const e2 = resWs2.elements[i];
    const e1 = resWs1.elements[i];
    if (e2 === undefined || e1 === undefined) {
      continue;
    }
    if (e2.element === "chaos") {
      if (!e2.capped) {
        findings.push({
          severity: "critical",
          code: "SWAP_CHAOS_RES_DROP",
          message: `Weapon Set 2 Chaos resistance drops to ${e2.total}% (below floor ${chaosFloor}%, WS1=${e1.total}%).`,
        });
      }
      continue;
    }
    if (!e2.capped) {
      findings.push({
        severity: "critical",
        code: "SWAP_RESISTANCE_CAP_DROP",
        message: `Weapon Set 2 ${e2.element} resistance drops below cap (${e2.total}%/${e2.maxCap}%, WS1=${e1.total}%/${e1.maxCap}%).`,
      });
    } else if (e1.overcapMet && !e2.overcapMet) {
      findings.push({
        severity: "warning",
        code: "SWAP_RESISTANCE_OVERCAP_DROP",
        message: `Weapon Set 2 ${e2.element} overcap drops to +${e2.overcap}% (target +${overcapTarget}%, WS1=+${e1.overcap}%).`,
      });
    }
  }

  const ws2Attrs = effectiveAttrDeficits({
    ...opts.ws2,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
  });
  for (const key of ["str", "dex", "int"] as const) {
    if (ws2Attrs[key] > 0) {
      findings.push({
        severity: "critical",
        code: "SWAP_ATTRIBUTE_SHORTFALL",
        message: `Weapon Set 2 has ${key.toUpperCase()} deficit of ${ws2Attrs[key]} (gear/gems will disable on swap).`,
      });
    }
  }

  const spDefWs2 = spiritDeficit(opts.ws2);
  if (spDefWs2 > 0) {
    findings.push({
      severity: "critical",
      code: "SWAP_SPIRIT_OVER_RESERVED",
      message: `Weapon Set 2 over-reserves Spirit by ${spDefWs2} (persistent buffs will deactivate on swap).`,
    });
  }

  const ehpDropPct =
    opts.ws1.totalEhp > 0
      ? roundDecimals(((opts.ws1.totalEhp - opts.ws2.totalEhp) / opts.ws1.totalEhp) * 100.0, 2)
      : 0.0;
  if (ehpDropPct > maxEhpDropPct) {
    findings.push({
      severity: "warning",
      code: "SWAP_EHP_DROP",
      message: `Weapon Set 2 TotalEHP drops by ${ehpDropPct}% (${opts.ws1.totalEhp.toFixed(0)} -> ${opts.ws2.totalEhp.toFixed(0)}, threshold ${maxEhpDropPct}%).`,
    });
  }

  const hasCritical = findings.some((f) => f.severity === "critical");
  return {
    ok: true,
    policy: RESISTANCE_POLICY,
    swapSafe: !hasCritical,
    overcapTargetPct: overcapTarget,
    chaosFloorPct: chaosFloor,
    ehpDropPct,
    findings,
    ws1Summary: {
      spiritUnreserved: opts.ws1.spiritUnreserved,
      totalEhp: opts.ws1.totalEhp,
    },
    ws2Summary: {
      spiritUnreserved: opts.ws2.spiritUnreserved,
      totalEhp: opts.ws2.totalEhp,
    },
  };
}
