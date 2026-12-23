// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  ownValue,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { collectLockedNodeIds, type NodeUnlockContext } from "@pob4agents/game-data";
import { TREE_OPTIMIZE_METRICS, type TreeOptimizeMetric } from "@pob4agents/schema";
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
import type { NodePowerSignal } from "./plan_signals.js";
import type { GlobalPassiveTierItem } from "./plan_types.js";

const JEWEL_SLOT_NODE_RE = /^Jewel\s+(\d+)$/i;

export interface SocketOccupancySummary {
  readonly occupiedSocketIds: ReadonlySet<number>;
  readonly occupiedUniqueSocketIds: ReadonlySet<number>;
  readonly splitPersonalitySocketIds: ReadonlySet<number>;
  readonly occupiedSocketNames: ReadonlyMap<number, string>;
  readonly emptySocketIds: ReadonlySet<number>;
  readonly allocatedTotal: number;
  readonly allocatedOccupied: number;
  readonly allocatedEmptyIds: readonly number[];
}

export interface PreparedSocketTarget {
  readonly key: string;
  readonly socketNodeId: number;
  readonly allocated: boolean;
  readonly occupied: boolean;
  readonly travelCost: number;
  readonly pathIds: readonly number[];
  readonly pruneBranchKey?: string | undefined;
  readonly notableAlongPathCount: number;
  readonly isPostNotable1Pt: boolean;
  readonly isRegionBridge: boolean;
}

const VALID_TREE_METRIC_MAP: ReadonlyMap<string, TreeOptimizeMetric> = new Map(
  TREE_OPTIMIZE_METRICS.map((m) => [m.toLowerCase(), m]),
);

export function normalizeTreeOptimizeMetric(raw: string | undefined): TreeOptimizeMetric {
  if (raw === undefined || raw.trim().length === 0) {
    return "CombinedDPS";
  }
  const canonical = VALID_TREE_METRIC_MAP.get(raw.trim().toLowerCase());
  if (canonical !== undefined) {
    return canonical;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --metric '${echoArg(raw)}'. Expected one of: ${TREE_OPTIMIZE_METRICS.join(", ")}.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function resolveNodePowerStatsForMetric(metric: TreeOptimizeMetric): readonly string[] {
  if (metric === "balanced") {
    return ["CombinedDPS", "TotalEHP"];
  }
  return [metric];
}

export function extractJewelSlotNodeId(slot: Readonly<Record<string, unknown>>): number | null {
  const rawNodeId = readOptionalNumber(slot, "nodeId");
  if (rawNodeId !== undefined && rawNodeId > 0) {
    return Math.trunc(rawNodeId);
  }
  const slotName = readStringOr(slot, "name");
  const match = JEWEL_SLOT_NODE_RE.exec(slotName);
  if (match?.[1] !== undefined) {
    return Number.parseInt(match[1], 10);
  }
  return null;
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
  const occupiedUnique = new Set<number>();
  const splitPersonality = new Set<number>();
  const occupiedNames = new Map<number, string>();

  if (itemsRes !== null) {
    const itemsById = new Map<number, Readonly<Record<string, unknown>>>();
    for (const it of itemsRes.items) {
      const id = readOptionalNumber(it, "id");
      if (id !== undefined && id > 0) {
        itemsById.set(Math.trunc(id), it);
      }
    }
    for (const sl of itemsRes.slots) {
      if (sl.inactive === true) {
        continue;
      }
      const socketNodeId = extractJewelSlotNodeId(sl);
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
        const item = itemsById.get(Math.trunc(selId));
        if (item !== undefined) {
          const itemName =
            readStringOr(item, "name").trim() || readStringOr(item, "baseName").trim();
          const rarity = readStringOr(item, "rarity").trim().toUpperCase();
          const raw = readStringOr(item, "raw");
          if (itemName.length > 0) {
            occupiedNames.set(socketNodeId, itemName);
          }
          if (rarity === "UNIQUE" || /^Rarity:\s*UNIQUE\b/im.test(raw)) {
            occupiedUnique.add(socketNodeId);
          }
          if (
            itemName.toLowerCase().includes("split personality") ||
            /\bsplit personality\b/i.test(raw)
          ) {
            splitPersonality.add(socketNodeId);
          }
        }
      }
    }
  }

  const emptyIds = allocSockets.filter((id) => !occupied.has(id)).sort((a, b) => a - b);
  return {
    occupiedSocketIds: occupied,
    occupiedUniqueSocketIds: occupiedUnique,
    splitPersonalitySocketIds: splitPersonality,
    occupiedSocketNames: occupiedNames,
    emptySocketIds: new Set<number>(emptyIds),
    allocatedTotal: allocSockets.length,
    allocatedOccupied: occupied.size,
    allocatedEmptyIds: emptyIds,
  };
}

export function inferSkillProfileHints(
  skillsRes: SkillGroupsResult | null,
  selectedGroupIndex?: number | undefined,
): BuildProfileHintInput["skillHints"] {
  if (skillsRes === null) {
    return undefined;
  }
  const mainIdx = Math.max(1, selectedGroupIndex ?? skillsRes.mainSocketGroup);
  const group = skillsRes.groups[mainIdx - 1] ?? skillsRes.groups[0];
  if (group === undefined) {
    return undefined;
  }
  const mainDetail =
    skillsRes.activeSkillDetails?.find((d) => d.groupIndex === mainIdx) ??
    skillsRes.activeSkillDetails?.find((d) => d.isMainGroup) ??
    skillsRes.activeSkillDetails?.[0];
  const skillTypes = mainDetail?.skillTypes;
  const typeSet = new Set(
    (skillTypes ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0),
  );

  const textParts: string[] = [readStringOr(group, "label"), readStringOr(group, "displayLabel")];
  const rawGems = Array.isArray(group.gems)
    ? group.gems
    : Array.isArray(group.gemList)
      ? group.gemList
      : [];
  let hasControlledDestruction = false;
  for (const g of rawGems) {
    if (isRecord(g) && g.enabled !== false) {
      const nameSpec = readStringOr(g, "nameSpec");
      const name = readStringOr(g, "name");
      textParts.push(nameSpec, name);
      if (`${nameSpec} ${name}`.toLowerCase().includes("controlled destruction")) {
        hasControlledDestruction = true;
      }
    }
  }
  if (mainDetail?.name) {
    textParts.push(mainDetail.name);
  }
  const combined = textParts.join(" ").toLowerCase();
  const isMinion =
    typeSet.has("minion") ||
    /minion|skeleton|zombie|spectre|sniper|arsonist|reaver|golem|wolf|companion/.test(combined);
  const hasSpellType = typeSet.has("spell") || typeSet.has("areaspell");
  const hasAttackType = typeSet.has("attack") || typeSet.has("melee");
  const isSpell =
    !isMinion &&
    (hasSpellType ||
      (!hasAttackType &&
        /spark|arc|fireball|comet|frost|ice nova|eye of winter|essence drain|contagion|detonate|hexblast|bonestorm|ball lightning|flame|orb|curse|cast on|storm caster|tornado|conduit|nova|tempest/.test(
          combined,
        )));
  const isAttack =
    !isMinion &&
    (hasAttackType ||
      (!isSpell &&
        /arrow|shot|strike|slam|cleave|sunder|tempest|flurry|bolt|spear|lance|whirl|bow|crossbow|mace|quarterstaff|slash|blade/.test(
          combined,
        )));
  const isDot =
    typeSet.has("damageovertime") ||
    /poison|bleed|ignite|essence drain|contagion|burning|decompose|caustic/.test(combined);
  const isTriggered =
    typeSet.has("triggered") ||
    typeSet.has("inbuilttrigger") ||
    typeSet.has("meta") ||
    /cast on|invocation|trigger|storm caster|lundara|thundergod|thunderous impact/.test(combined);
  const isProjectile =
    typeSet.has("projectile") ||
    /projectile|spark|arrow|bolt|spear|tornado|frostbolt|fireball|eye of winter|ball lightning|scattershot|multishot|fork|chain|pierce/.test(
      combined,
    );
  let primaryDamageType: PrimaryDamageType = "physical";
  if (typeSet.has("cold")) {
    primaryDamageType = "cold";
  } else if (typeSet.has("lightning")) {
    primaryDamageType = "lightning";
  } else if (typeSet.has("fire")) {
    primaryDamageType = "fire";
  } else if (typeSet.has("chaos")) {
    primaryDamageType = "chaos";
  } else if (/lightning|spark|arc|shock|galvanic|volt|storm/.test(combined)) {
    primaryDamageType = "lightning";
  } else if (/cold|frost|ice|freeze|glacial|comet/.test(combined)) {
    primaryDamageType = "cold";
  } else if (/fire|flame|ignite|burn|incinerat|magma|solar|ember/.test(combined)) {
    primaryDamageType = "fire";
  } else if (/chaos|poison|wither|essence drain|contagion|hex|despair/.test(combined)) {
    primaryDamageType = "chaos";
  }
  return {
    ...(skillTypes !== undefined && skillTypes.length > 0 ? { skillTypes } : {}),
    isMinion,
    isSpell,
    isAttack: !isMinion && !isSpell && (isAttack || (!hasSpellType && !hasAttackType)),
    isDot,
    ...(hasControlledDestruction ? { hasControlledDestruction: true, isCrit: false } : {}),
    ...(isTriggered ? { isTriggered: true } : {}),
    isProjectile,
    primaryDamageType,
  };
}

export function collectGlobalPassiveBuckets(
  graph: TreeGraph,
  allocatedIds: readonly number[],
  powerMap: ReadonlyMap<number, NodePowerSignal>,
  perTierPool = 10,
  unlockContext?: NodeUnlockContext,
): {
  readonly scannedCount: number;
  readonly nearTotal: number;
  readonly midTotal: number;
  readonly farTotal: number;
  readonly near: readonly GlobalPassiveTierItem[];
  readonly mid: readonly GlobalPassiveTierItem[];
  readonly far: readonly GlobalPassiveTierItem[];
} {
  const allocSet = new Set<number>(allocatedIds);
  const lockedSet =
    unlockContext !== undefined
      ? collectLockedNodeIds(graph.nodes.values(), unlockContext)
      : new Set<number>();
  const { dist, parent } = bfsDistancesFromSources(graph, allocSet, lockedSet);

  const near: GlobalPassiveTierItem[] = [];
  const mid: GlobalPassiveTierItem[] = [];
  const far: GlobalPassiveTierItem[] = [];
  let scannedCount = 0;

  for (const nd of graph.nodes.values()) {
    if (
      allocSet.has(nd.id) ||
      lockedSet.has(nd.id) ||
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
      ...(sig.dpsPct !== undefined ? { dpsPct: sig.dpsPct } : {}),
      ...(sig.ehpPct !== undefined ? { ehpPct: sig.ehpPct } : {}),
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
    nearTotal: near.length,
    midTotal: mid.length,
    farTotal: far.length,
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
  unlockContext?: NodeUnlockContext,
): readonly PreparedSocketTarget[] {
  const allocSet = new Set<number>(allocatedIds);
  const lockedSet =
    unlockContext !== undefined
      ? collectLockedNodeIds(graph.nodes.values(), unlockContext)
      : new Set<number>();
  const { dist, parent } = bfsDistancesFromSources(graph, allocSet, lockedSet);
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

  // 3. Currently allocated long-detour sockets (>4 pts branch): choose the MAXIMAL detour branch
  // for each socket so we never silently target a shorter sub-spur that could be evicted.
  const maxDetourBySocket = new Map<number, PrunableBranch>();
  for (const br of prunableBranches) {
    if (br.pointsFreed <= 4) continue;
    const detourSocketIds = [...br.includesEmptySocketIds, ...br.includesOccupiedSocketIds];
    for (const sid of detourSocketIds) {
      if (seen.has(sid)) continue;
      const prev = maxDetourBySocket.get(sid);
      if (
        prev === undefined ||
        br.pointsFreed > prev.pointsFreed ||
        (br.pointsFreed === prev.pointsFreed && br.anchorNodeId < prev.anchorNodeId)
      ) {
        maxDetourBySocket.set(sid, br);
      }
    }
  }
  for (const [sid, br] of [...maxDetourBySocket.entries()].sort((a, b) => a[0] - b[0])) {
    seen.add(sid);
    const nd = graph.nodes.get(sid);
    targets.push({
      key: `sock_detour:${sid}`,
      socketNodeId: sid,
      allocated: true,
      occupied: socketOcc.occupiedSocketIds.has(sid),
      travelCost: br.pointsFreed,
      pathIds: br.nodeIds,
      pruneBranchKey: br.key,
      notableAlongPathCount: br.notableNames.length,
      isPostNotable1Pt: false,
      isRegionBridge: nd !== undefined ? isSocketRegionBridge(graph, nd) : false,
    });
  }

  return targets;
}

export function collectProtectedHealthHintIds(
  evaluated: readonly {
    readonly nodeIds: readonly number[];
    readonly pointsFreed: number;
    readonly guardrails: { readonly safe: boolean };
  }[],
): Set<number> {
  const safeNodeIds = new Set<number>();
  const protectedNodeIds = new Set<number>();
  const singleProtectedIds = new Set<number>();
  for (const br of evaluated) {
    if (br.guardrails.safe) {
      for (const id of br.nodeIds) safeNodeIds.add(id);
    } else {
      for (const id of br.nodeIds) protectedNodeIds.add(id);
      if (br.pointsFreed === 1 && br.nodeIds[0] !== undefined) {
        singleProtectedIds.add(br.nodeIds[0]);
      }
    }
  }
  const out = new Set<number>(singleProtectedIds);
  for (const id of protectedNodeIds) {
    if (!safeNodeIds.has(id)) out.add(id);
  }
  return out;
}

export function recordUnparsedProxyWarnings(
  results: readonly { readonly unparsedExtraModLines?: readonly string[] | undefined }[],
  warnings: string[],
): void {
  const seen = new Set<string>();
  for (const row of results) {
    if (row.unparsedExtraModLines === undefined) continue;
    for (const line of row.unparsedExtraModLines) {
      const trimmed = line.trim();
      if (trimmed.length > 0) seen.add(trimmed);
    }
  }
  if (seen.size > 0) {
    warnings.push(
      `[proxy-jewel-unparsed] PoB2 did not parse ${seen.size} proxy jewel mod line(s): ${[...seen].join(" | ")}; jewel socket ROI may be understated.`,
    );
  }
}
