// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  type BuildProfileHintInput,
  bfsDistancesFromSources,
  classifyDistanceTier,
  isSocketRegionBridge,
  type PrimaryDamageType,
  type PrunableBranch,
  reconstructPath,
  type TreeGraph,
} from "@pob4agents/solvers";
import type { EquippedItemsResult } from "../inspect.js";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import type { RuntimeTreeTopology } from "../jewel/topology.js";
import type { GlobalPassiveTierItem } from "./plan_types.js";

const JEWEL_SLOT_NODE_RE = /^Jewel\s+(\d+)$/i;

export interface SocketOccupancySummary {
  readonly occupiedSocketIds: ReadonlySet<number>;
  readonly emptySocketIds: ReadonlySet<number>;
  readonly allocatedTotal: number;
  readonly allocatedOccupied: number;
  readonly allocatedEmptyIds: readonly number[];
}

export interface NodePowerSignal {
  readonly power: number;
  readonly pathPower: number;
  readonly nameZh?: string | undefined;
}

export interface PreparedSocketTarget {
  readonly key: string;
  readonly socketNodeId: number;
  readonly allocated: boolean;
  readonly occupied: boolean;
  readonly travelCost: number;
  readonly pathIds: readonly number[];
  readonly notableAlongPathCount: number;
  readonly isPostNotable1Pt: boolean;
  readonly isRegionBridge: boolean;
}

export function resolveNodePowerStatForMetric(metric: string): string {
  const norm = metric.trim();
  if (norm.length === 0 || norm.toLowerCase() === "balanced") {
    return "CombinedDPS";
  }
  return norm;
}

export function readEvalStat(
  stats: Readonly<Record<string, number>> | undefined,
  key: string,
): number | undefined {
  if (stats === undefined) {
    return undefined;
  }
  const v = ownValue(stats, key);
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function detectSocketOccupancyFromItems(
  itemsRes: EquippedItemsResult | null,
  topology: RuntimeTreeTopology,
  allocatedIds: readonly number[],
): SocketOccupancySummary {
  const allocSet = new Set<number>(allocatedIds);
  const allocSockets = topology.jewelSockets
    .filter((s) => allocSet.has(s.nodeId))
    .map((s) => s.nodeId);
  const occupied = new Set<number>();

  if (itemsRes !== null) {
    for (const sl of itemsRes.slots) {
      if (sl.inactive === true) {
        continue;
      }
      const rawNodeId = readOptionalNumber(sl, "nodeId");
      const slotName = readStringOr(sl, "name");
      const match = JEWEL_SLOT_NODE_RE.exec(slotName);
      const socketNodeId =
        rawNodeId !== undefined && rawNodeId > 0
          ? Math.trunc(rawNodeId)
          : match?.[1] !== undefined
            ? Number.parseInt(match[1], 10)
            : null;
      if (socketNodeId === null || !allocSet.has(socketNodeId)) {
        continue;
      }
      const selId =
        readOptionalNumber(sl, "selItemId") ??
        readOptionalNumber(sl, "selectedId") ??
        readOptionalNumber(sl, "itemId") ??
        0;
      if (selId > 0) {
        occupied.add(socketNodeId);
      }
    }
  }

  const emptyIds = allocSockets.filter((id) => !occupied.has(id)).sort((a, b) => a - b);
  return {
    occupiedSocketIds: occupied,
    emptySocketIds: new Set<number>(emptyIds),
    allocatedTotal: allocSockets.length,
    allocatedOccupied: occupied.size,
    allocatedEmptyIds: emptyIds,
  };
}

export function inferSkillProfileHints(
  skillsRes: SkillGroupsResult | null,
): BuildProfileHintInput["skillHints"] {
  if (skillsRes === null) {
    return undefined;
  }
  const mainIdx = Math.max(1, skillsRes.mainSocketGroup);
  const group = skillsRes.groups[mainIdx - 1] ?? skillsRes.groups[0];
  if (group === undefined) {
    return undefined;
  }
  const textParts: string[] = [readStringOr(group, "label"), readStringOr(group, "displayLabel")];
  const rawGems = Array.isArray(group.gems) ? group.gems : [];
  for (const g of rawGems) {
    if (isRecord(g) && g.enabled !== false) {
      textParts.push(readStringOr(g, "nameSpec"), readStringOr(g, "name"));
    }
  }
  const combined = textParts.join(" ").toLowerCase();
  const isMinion =
    /minion|skeleton|zombie|spectre|sniper|arsonist|reaver|golem|wolf|companion/.test(combined);
  const isSpell =
    !isMinion &&
    /spark|arc|fireball|comet|frost|ice nova|eye of winter|essence drain|contagion|detonate|hexblast|bonestorm|ball lightning|flame|orb|curse|cast on/.test(
      combined,
    );
  const isAttack =
    !isMinion &&
    (!isSpell ||
      /arrow|shot|strike|slam|cleave|sunder|tempest|flurry|bolt|spear|lance|whirl|bow|crossbow|mace|quarterstaff/.test(
        combined,
      ));
  const isDot = /poison|bleed|ignite|essence drain|contagion|burning|decompose|caustic/.test(
    combined,
  );
  let primaryDamageType: PrimaryDamageType = "physical";
  if (/lightning|spark|arc|shock|galvanic|volt|storm/.test(combined)) {
    primaryDamageType = "lightning";
  } else if (/cold|frost|ice|freeze|glacial|comet/.test(combined)) {
    primaryDamageType = "cold";
  } else if (/fire|flame|ignite|burn|incinerat|magma|solar|ember/.test(combined)) {
    primaryDamageType = "fire";
  } else if (/chaos|poison|wither|essence drain|contagion|hex|despair/.test(combined)) {
    primaryDamageType = "chaos";
  }
  return {
    isMinion,
    isSpell,
    isAttack,
    isDot,
    isCrit: !isDot,
    primaryDamageType,
  };
}

export function parseNodePowerMap(
  npRaw: Readonly<Record<string, unknown>>,
): Map<number, NodePowerSignal> {
  const out = new Map<number, NodePowerSignal>();
  const report = Array.isArray(npRaw.report) ? npRaw.report : [];
  for (const row of report) {
    if (!isRecord(row)) continue;
    const nid = readOptionalNumber(row, "id") ?? readOptionalNumber(row, "nodeId");
    if (nid === undefined) continue;
    const power = readOptionalNumber(row, "power") ?? 0;
    const pathPower = readOptionalNumber(row, "pathPower") ?? power;
    const nameZh = readNonBlankString(row, "nameZh");
    out.set(Math.trunc(nid), {
      power,
      pathPower,
      ...(nameZh !== undefined ? { nameZh } : {}),
    });
  }
  return out;
}

export function collectGlobalPassiveBuckets(
  graph: TreeGraph,
  allocatedIds: readonly number[],
  powerMap: ReadonlyMap<number, NodePowerSignal>,
  perTierPool = 10,
): {
  readonly scannedCount: number;
  readonly near: readonly GlobalPassiveTierItem[];
  readonly mid: readonly GlobalPassiveTierItem[];
  readonly far: readonly GlobalPassiveTierItem[];
} {
  const allocSet = new Set<number>(allocatedIds);
  const { dist, parent } = bfsDistancesFromSources(graph, allocSet);

  const near: GlobalPassiveTierItem[] = [];
  const mid: GlobalPassiveTierItem[] = [];
  const far: GlobalPassiveTierItem[] = [];
  let scannedCount = 0;

  for (const nd of graph.nodes.values()) {
    if (
      allocSet.has(nd.id) ||
      nd.isAscendancy ||
      (nd.kind !== "notable" && nd.kind !== "keystone")
    ) {
      continue;
    }
    const pathDist = dist.get(nd.id);
    if (pathDist === undefined || pathDist <= 0) {
      continue;
    }
    const sig = powerMap.get(nd.id);
    if (sig === undefined) {
      continue;
    }
    scannedCount += 1;
    if (sig.power <= 0) {
      continue;
    }
    const tier = classifyDistanceTier(pathDist);
    const pathIds = reconstructPath(nd.id, parent, allocSet);
    const nameZh = nd.nameZh?.trim() || sig.nameZh;
    const advice =
      tier === "far"
        ? nd.kind === "notable"
          ? "Do not path directly (>=10 pts); consider Amulet Instillation (`pob2 instill lookup/rank`) or a jump jewel (`From Nothing` / `Controlled Metamorphosis`)."
          : "Do not path directly (>=10 pts); evaluate a jump jewel (`From Nothing` / `Controlled Metamorphosis`) or full tree reroute."
        : tier === "mid"
          ? "Mid-range reroute/Steiner candidate (5-9 pts); compare net ROI against pruning weak branches."
          : "Direct near-term pickup (<=4 pts).";

    const entry: GlobalPassiveTierItem = {
      nodeId: nd.id,
      name: nd.name,
      ...(nameZh !== undefined && nameZh.length > 0 ? { nameZh } : {}),
      kind: nd.kind,
      tier,
      pathDist,
      pathIds,
      enginePower: sig.power,
      doNotPathDirectly: tier === "far",
      advice,
    };
    if (tier === "near") near.push(entry);
    else if (tier === "mid") mid.push(entry);
    else far.push(entry);
  }

  const byPower = (a: GlobalPassiveTierItem, b: GlobalPassiveTierItem): number =>
    b.enginePower / Math.max(1, b.pathDist) - a.enginePower / Math.max(1, a.pathDist) ||
    b.enginePower - a.enginePower ||
    a.nodeId - b.nodeId;

  near.sort(byPower);
  mid.sort(byPower);
  // Far passives are ranked by raw notable power (since you instill/jump rather than walk).
  far.sort(
    (a, b) => b.enginePower - a.enginePower || a.pathDist - b.pathDist || a.nodeId - b.nodeId,
  );

  return {
    scannedCount,
    near: near.slice(0, perTierPool),
    mid: mid.slice(0, perTierPool),
    far: far.slice(0, perTierPool),
  };
}

export function prepareSocketBenchmarkTargets(
  graph: TreeGraph,
  allocatedIds: readonly number[],
  socketOcc: SocketOccupancySummary,
  prunableBranches: readonly PrunableBranch[],
  maxNearbyDist = 8,
): readonly PreparedSocketTarget[] {
  const allocSet = new Set<number>(allocatedIds);
  const { dist, parent } = bfsDistancesFromSources(graph, allocSet);
  const targets: PreparedSocketTarget[] = [];
  const seen = new Set<number>();

  // 1. Already-allocated empty jewel sockets (0 travel cost).
  for (const sid of socketOcc.allocatedEmptyIds) {
    const nd = graph.nodes.get(sid);
    seen.add(sid);
    targets.push({
      key: `sock_empty:${sid}`,
      socketNodeId: sid,
      allocated: true,
      occupied: false,
      travelCost: 0,
      pathIds: [],
      notableAlongPathCount: 0,
      isPostNotable1Pt: false,
      isRegionBridge: nd !== undefined ? isSocketRegionBridge(graph, nd) : false,
    });
  }

  // 2. Nearby unallocated jewel sockets (<= 8 pts).
  const unallocCandidates: PreparedSocketTarget[] = [];
  for (const nd of graph.nodes.values()) {
    if (allocSet.has(nd.id) || nd.isAscendancy || (!nd.isJewelSocket && nd.kind !== "jewel")) {
      continue;
    }
    const d = dist.get(nd.id);
    if (d === undefined || d <= 0 || d > maxNearbyDist) {
      continue;
    }
    const pathIds = reconstructPath(nd.id, parent, allocSet);
    const notableAlongPathCount = pathIds.filter(
      (pid) => pid !== nd.id && graph.nodes.get(pid)?.kind === "notable",
    ).length;
    const isPostNotable1Pt =
      d === 1 &&
      nd.neighbors.some((nb) => allocSet.has(nb) && graph.nodes.get(nb)?.kind === "notable");
    unallocCandidates.push({
      key: `sock_near:${nd.id}`,
      socketNodeId: nd.id,
      allocated: false,
      occupied: false,
      travelCost: pathIds.length,
      pathIds,
      notableAlongPathCount,
      isPostNotable1Pt,
      isRegionBridge: isSocketRegionBridge(graph, nd),
    });
  }
  unallocCandidates.sort((a, b) => a.travelCost - b.travelCost || a.socketNodeId - b.socketNodeId);
  for (const item of unallocCandidates.slice(0, 12)) {
    if (!seen.has(item.socketNodeId)) {
      seen.add(item.socketNodeId);
      targets.push(item);
    }
  }

  // 3. Currently allocated long-detour sockets (>4 pts branch).
  for (const br of prunableBranches) {
    if (br.pointsFreed <= 4) continue;
    const detourSocketIds = [...br.includesEmptySocketIds, ...br.includesOccupiedSocketIds];
    for (const sid of detourSocketIds) {
      if (seen.has(sid)) continue;
      seen.add(sid);
      const nd = graph.nodes.get(sid);
      targets.push({
        key: `sock_detour:${sid}`,
        socketNodeId: sid,
        allocated: true,
        occupied: socketOcc.occupiedSocketIds.has(sid),
        travelCost: br.pointsFreed,
        pathIds: br.nodeIds,
        notableAlongPathCount: br.notableNames.length,
        isPostNotable1Pt: false,
        isRegionBridge: nd !== undefined ? isSocketRegionBridge(graph, nd) : false,
      });
    }
  }

  return targets;
}
