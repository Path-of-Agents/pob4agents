// SPDX-License-Identifier: GPL-3.0-only
import { collectLockedNodeIds } from "@pob4agents/core";
import {
  auditResistances,
  effectiveAttrDeficits,
  RESISTANCE_POLICY,
  spiritDeficit,
} from "../rebalance/types.js";
import { roundDecimals } from "../shared/guards.js";
import { computeGoldRespecCost, isSubgraphConnectedToRoots } from "./optimizers.js";
import type {
  TreeGraph,
  WeaponSetAllocMode,
  WeaponSetCandidateNode,
  WeaponSetPlanInput,
  WeaponSetPlanResult,
  WeaponSwapAuditOptions,
  WeaponSwapGapFinding,
  WeaponSwapSurvivalAudit,
} from "./types.js";

/** Default weapon set passive point cap (unchanged in 1.0 Patch Notes; verify against TreeData/1_0 on unpack). */
export const MAX_WEAPON_SET_POINTS = 24;

function isWeaponSetEligibleNode(graph: TreeGraph, nodeId: number): boolean {
  const nd = graph.nodes.get(nodeId);
  if (nd === undefined) {
    return false;
  }
  if (
    nd.isClassStart ||
    nd.isAscendancyStart ||
    nd.isAscendancy ||
    nd.isJewelSocket ||
    nd.kind === "keystone" ||
    nd.disallowWeaponSet === true
  ) {
    return false;
  }
  return true;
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

export function planWeaponSetAllocation(input: WeaponSetPlanInput): WeaponSetPlanResult {
  const maxPts = Math.max(0, Math.floor(input.maxWeaponSetPoints ?? MAX_WEAPON_SET_POINTS));
  const sharedSet = new Set<number>(input.sharedNodeIds);
  const lockedSet =
    input.unlockContext !== undefined
      ? collectLockedNodeIds(input.graph.nodes.values(), input.unlockContext)
      : new Set<number>();
  const ws1Set = new Set<number>();
  const ws2Set = new Set<number>();
  const rejectedNodeIds: number[] = [];
  const warnings: string[] = [];

  const sortedCandidates = [...input.candidates].sort(
    (a, b) => b.metricGain - a.metricGain || a.nodeId - b.nodeId,
  );

  const allocOneSet = (
    preferredSet: 1 | 2,
    ownSet: Set<number>,
    otherSet: ReadonlySet<number>,
  ): number => {
    let totalGain = 0.0;
    const gainByNode = new Map<number, number>();
    const setCands: WeaponSetCandidateNode[] = [];
    for (const c of sortedCandidates) {
      if (c.preferredSet === preferredSet) {
        setCands.push(c);
        gainByNode.set(c.nodeId, c.metricGain);
      }
    }

    for (const cand of setCands) {
      if (sharedSet.has(cand.nodeId) || ownSet.has(cand.nodeId)) {
        continue;
      }
      if (!isWeaponSetEligibleNode(input.graph, cand.nodeId) || lockedSet.has(cand.nodeId)) {
        if (!rejectedNodeIds.includes(cand.nodeId)) {
          rejectedNodeIds.push(cand.nodeId);
        }
        warnings.push(
          lockedSet.has(cand.nodeId)
            ? `Node ${cand.nodeId} cannot be assigned to WS${preferredSet} (unlockConstraint not satisfied).`
            : `Node ${cand.nodeId} cannot be assigned to WS${preferredSet} (start/ascendancy/jewel/keystone restricted).`,
        );
        continue;
      }
      const pool = new Set<number>([...sharedSet, ...ownSet]);
      const blocked = lockedSet.size > 0 ? new Set<number>([...otherSet, ...lockedSet]) : otherSet;
      const path = shortestPathToPool(input.graph, pool, cand.nodeId, blocked);
      if (path === null) {
        if (!rejectedNodeIds.includes(cand.nodeId)) {
          rejectedNodeIds.push(cand.nodeId);
        }
        continue;
      }
      if (ownSet.size + path.length > maxPts) {
        continue;
      }
      for (const pid of path) {
        ownSet.add(pid);
        totalGain += gainByNode.get(pid) ?? 0.0;
      }
    }
    return roundDecimals(totalGain, 4);
  };

  const ws1TotalGain = allocOneSet(1, ws1Set, ws2Set);
  const ws2TotalGain = allocOneSet(2, ws2Set, ws1Set);

  const allocModes: Record<number, WeaponSetAllocMode> = {};
  for (const id of [...sharedSet].sort((a, b) => a - b)) {
    allocModes[id] = 0;
  }
  for (const id of [...ws1Set].sort((a, b) => a - b)) {
    allocModes[id] = 1;
  }
  for (const id of [...ws2Set].sort((a, b) => a - b)) {
    allocModes[id] = 2;
  }

  const ws1Combined = new Set<number>([...sharedSet, ...ws1Set]);
  const ws2Combined = new Set<number>([...sharedSet, ...ws2Set]);
  const ws1Connected = isSubgraphConnectedToRoots(input.graph, ws1Combined);
  const ws2Connected = isSubgraphConnectedToRoots(input.graph, ws2Combined);

  if (!ws1Connected) {
    warnings.push("WS1 passive subgraph is disconnected from class start.");
  }
  if (!ws2Connected) {
    warnings.push("WS2 passive subgraph is disconnected from class start.");
  }

  const prevWs1 = new Set<number>(input.currentWs1NodeIds ?? []);
  const prevWs2 = new Set<number>(input.currentWs2NodeIds ?? []);
  const droppedNodes: number[] = [];
  for (const id of prevWs1) {
    if (!ws1Set.has(id) && !sharedSet.has(id)) {
      droppedNodes.push(id);
    }
  }
  for (const id of prevWs2) {
    if (!ws2Set.has(id) && !sharedSet.has(id)) {
      droppedNodes.push(id);
    }
  }
  const respec = computeGoldRespecCost(droppedNodes, input.graph, input.characterLevel);

  return {
    ok: true,
    maxWeaponSetPoints: maxPts,
    sharedNodeIds: [...sharedSet].sort((a, b) => a - b),
    ws1NodeIds: [...ws1Set].sort((a, b) => a - b),
    ws2NodeIds: [...ws2Set].sort((a, b) => a - b),
    allocModes,
    ws1PointsUsed: ws1Set.size,
    ws2PointsUsed: ws2Set.size,
    ws1TotalGain,
    ws2TotalGain,
    ws1Connected,
    ws2Connected,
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
