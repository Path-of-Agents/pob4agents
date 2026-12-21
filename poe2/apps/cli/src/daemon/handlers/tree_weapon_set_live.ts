// SPDX-License-Identifier: GPL-3.0-only
import type {
  AllocatedTreeResult,
  AnalyzerWorker,
  discoverRuntimeTreeTopology,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import {
  GAME_ID,
  isRecord,
  isUnknownArray,
  readNonBlankString,
  readOptionalNumber,
} from "@pob4agents/core";
import type { NodeUnlockContext } from "@pob4agents/game-data";
import { callEvalUnallocatedNotables } from "@pob4agents/lua-bridge";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_WEAPON_SET_POINTS,
  type TreeOptimizeMetric,
  WEAPON_SET_POINTS_CEILING,
} from "@pob4agents/schema";
import {
  bfsDistancesFromSources,
  type buildTreeGraph,
  MANIFOLD_MASTER_NODE_ID,
  planWeaponSetAllocation,
  type TreeGraph,
  type WeaponSetCandidateNode,
} from "@pob4agents/solvers";

type DiscoveredTopology = Awaited<ReturnType<typeof discoverRuntimeTreeTopology>>;

const DEFENSIVE_STAT_RE =
  /\b(?:maximum life|energy shield|armour|evasion|deflection|block|resistance|life regeneration|recoup|damage taken|stun threshold|ailment threshold)\b/i;
const OFFENSIVE_STAT_RE =
  /\b(?:damage|attack speed|cast speed|skill speed|critical|penetrates|exposure|impale|bleed|ignite|poison|shock|rage|projectile|area of effect|accuracy)\b/i;

export interface ResolvedWeaponSetBudget {
  readonly weaponSetCount: 2 | 3;
  readonly maxWeaponSetPoints: number;
  readonly setRoles: Readonly<Record<number, string>>;
}

function readSkillWeaponSetRoles(
  weaponSetState: Readonly<Record<string, unknown>>,
  weaponSetCount: 2 | 3,
): Record<number, string> {
  const exclusiveNames: Record<1 | 2 | 3, string[]> = { 1: [], 2: [], 3: [] };
  const rawSkills = isUnknownArray(weaponSetState.skillWeaponSets)
    ? weaponSetState.skillWeaponSets
    : [];
  for (const row of rawSkills) {
    if (!isRecord(row) || row.enabled === false) continue;
    const label =
      readNonBlankString(row, "label") ??
      readNonBlankString(row, "skillName") ??
      readNonBlankString(row, "name");
    if (label === undefined) continue;
    const s1 = row.set1 === true;
    const s2 = row.set2 === true;
    const s3 = row.set3 === true;
    if (s1 && !s2 && !s3 && exclusiveNames[1].length < 2) exclusiveNames[1].push(label);
    if (s2 && !s1 && !s3 && exclusiveNames[2].length < 2) exclusiveNames[2].push(label);
    if (s3 && !s1 && !s2 && exclusiveNames[3].length < 2) exclusiveNames[3].push(label);
  }
  const roles: Record<number, string> = {
    1:
      exclusiveNames[1].length > 0
        ? `Primary DPS (${exclusiveNames[1].join(", ")})`
        : "Primary DPS",
    2:
      exclusiveNames[2].length > 0
        ? `Defense / Swap (${exclusiveNames[2].join(", ")})`
        : "Defense / Swap",
  };
  if (weaponSetCount === 3) {
    roles[3] =
      exclusiveNames[3].length > 0
        ? `Hybrid / Utility (${exclusiveNames[3].join(", ")})`
        : "Hybrid / Utility";
  }
  return roles;
}

export function resolveBuildWeaponSetBudget(
  treeState: Pick<AllocatedTreeResult, "points" | "weaponSetState" | "ascendClassName"> & {
    readonly allocatedNodes?: readonly number[] | undefined;
  },
  explicitMaxPts?: number | undefined,
  graph?: TreeGraph | undefined,
): ResolvedWeaponSetBudget {
  let detectedCount: 2 | 3 = 2;
  let detectedMax: number | undefined;
  let hasEngine3SetSignal = false;

  const rawPointsWs = treeState.points.weaponSets;
  if (isUnknownArray(rawPointsWs)) {
    if (rawPointsWs.length >= 3) {
      hasEngine3SetSignal = true;
    }
    for (const entry of rawPointsWs) {
      if (!isRecord(entry)) continue;
      const m = readOptionalNumber(entry, "max");
      if (m !== undefined && m > 0) {
        detectedMax =
          detectedMax === undefined ? Math.trunc(m) : Math.max(detectedMax, Math.trunc(m));
      }
    }
  } else if (isRecord(rawPointsWs)) {
    const s3 = readOptionalNumber(rawPointsWs, "set3") ?? readOptionalNumber(rawPointsWs, "3");
    if (s3 !== undefined && s3 > 0) {
      hasEngine3SetSignal = true;
    }
  }

  const wsState = treeState.weaponSetState;
  const stateWsCount = readOptionalNumber(wsState, "weaponSetCount");
  const activeWs = readOptionalNumber(wsState, "activeWeaponSet");
  const ws3Used =
    readOptionalNumber(wsState, "weaponSet3Used") ??
    readOptionalNumber(treeState.points, "weaponSet3Used");
  const hasSkillSet3 =
    isUnknownArray(wsState.skillWeaponSets) &&
    wsState.skillWeaponSets.some((s) => isRecord(s) && s.enabled !== false && s.set3 === true);
  if (
    (stateWsCount !== undefined && stateWsCount >= 3) ||
    activeWs === 3 ||
    (ws3Used !== undefined && ws3Used > 0) ||
    hasSkillSet3
  ) {
    hasEngine3SetSignal = true;
  }

  // Only Duelist Master at Arms with Manifold Master (#50042) unlocks Weapon Set 3;
  // all other classes/ascendancies (e.g. Titan) are hard-capped at 2 weapon sets.
  const isMasterAtArms = treeState.ascendClassName.trim().toLowerCase() === "master at arms";
  if (isMasterAtArms) {
    const hasManifoldMaster = treeState.allocatedNodes?.includes(MANIFOLD_MASTER_NODE_ID) === true;
    const graphHasManifoldMaster = graph?.nodes.has(MANIFOLD_MASTER_NODE_ID) === true;
    if (hasManifoldMaster) {
      detectedCount = 3;
    } else if (!graphHasManifoldMaster && hasEngine3SetSignal) {
      detectedCount = 3;
    }
  }

  const fallbackMax =
    detectedCount === 3 && isMasterAtArms
      ? MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS
      : MAX_WEAPON_SET_POINTS;
  const resolvedMax =
    explicitMaxPts !== undefined
      ? Math.max(0, Math.min(WEAPON_SET_POINTS_CEILING, Math.trunc(explicitMaxPts)))
      : Math.max(
          0,
          Math.min(
            detectedCount === 2 ? MAX_WEAPON_SET_POINTS : WEAPON_SET_POINTS_CEILING,
            detectedMax ?? fallbackMax,
          ),
        );

  return {
    weaponSetCount: detectedCount,
    maxWeaponSetPoints: resolvedMax,
    setRoles: readSkillWeaponSetRoles(wsState, detectedCount),
  };
}

interface ScoredNotableEntry {
  readonly nodeId: number;
  readonly pathDist: number;
  readonly metricGain: number;
  readonly roiPerPt: number;
  readonly dpsPct?: number | undefined;
  readonly ehpPct?: number | undefined;
  readonly preferredSet: 1 | 2 | 3;
  readonly reason: string;
}

function classifyNotableSet(params: {
  readonly weaponSetCount: 2 | 3;
  readonly dpsPct?: number | undefined;
  readonly ehpPct?: number | undefined;
  readonly fallbackGain: number;
  readonly stats: readonly string[];
  readonly metric: TreeOptimizeMetric;
}): { readonly preferredSet: 1 | 2 | 3; readonly reason: string } {
  if (params.dpsPct !== undefined && params.ehpPct !== undefined) {
    const dpsPos = Math.max(0, params.dpsPct);
    const ehpPos = Math.max(0, params.ehpPct);
    const fmt = (v: number): string => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
    if (dpsPos > 0 && (ehpPos <= 0 || dpsPos >= ehpPos * 1.25)) {
      return {
        preferredSet: 1,
        reason: `DPS-dominant (${fmt(params.dpsPct)} DPS, ${fmt(params.ehpPct)} EHP)`,
      };
    }
    if (ehpPos > 0 && (dpsPos <= 0 || ehpPos > dpsPos * 1.25)) {
      return {
        preferredSet: 2,
        reason: `Defense/EHP-dominant (${fmt(params.ehpPct)} EHP, ${fmt(params.dpsPct)} DPS)`,
      };
    }
    if (params.weaponSetCount === 3) {
      return {
        preferredSet: 3,
        reason: `Hybrid DPS+EHP (${fmt(params.dpsPct)} DPS, ${fmt(params.ehpPct)} EHP)`,
      };
    }
    const set: 1 | 2 = dpsPos >= ehpPos ? 1 : 2;
    return {
      preferredSet: set,
      reason:
        set === 1
          ? `Balanced leaning DPS (${fmt(params.dpsPct)} DPS, ${fmt(params.ehpPct)} EHP)`
          : `Balanced leaning EHP (${fmt(params.ehpPct)} EHP, ${fmt(params.dpsPct)} DPS)`,
    };
  }

  const statText = params.stats.join(" ");
  const hasDef = DEFENSIVE_STAT_RE.test(statText);
  const hasOff = OFFENSIVE_STAT_RE.test(statText);
  const gainStr = `+${params.fallbackGain.toFixed(2)} ${params.metric}`;
  if (hasDef && hasOff && params.weaponSetCount === 3) {
    return { preferredSet: 3, reason: `Hybrid offense+defense notable (${gainStr})` };
  }
  if (hasDef && !hasOff) {
    return { preferredSet: 2, reason: `Defense-focused notable (${gainStr})` };
  }
  return { preferredSet: 1, reason: `Offense-focused notable (${gainStr})` };
}

function rebalanceEmptySetBuckets(
  scored: readonly ScoredNotableEntry[],
  weaponSetCount: 2 | 3,
): ScoredNotableEntry[] {
  const result = [...scored];
  const targetSets: readonly (1 | 2 | 3)[] = weaponSetCount === 3 ? [1, 2, 3] : [1, 2];
  for (const targetSet of targetSets) {
    if (result.some((entry) => entry.preferredSet === targetSet)) {
      continue;
    }
    const counts = new Map<1 | 2 | 3, number>([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    for (const entry of result) {
      counts.set(entry.preferredSet, (counts.get(entry.preferredSet) ?? 0) + 1);
    }
    // Deterministically promote secondary high-ROI candidates from the largest bucket so
    // an active weapon set is never starved when the build is mono-stat (e.g. pure DPS).
    let donor: 1 | 2 | 3 = 1;
    let maxCount = 0;
    for (const s of targetSets) {
      const c = counts.get(s) ?? 0;
      if (c > maxCount) {
        maxCount = c;
        donor = s;
      }
    }
    if (maxCount < 2) continue;
    let moved = 0;
    const maxMove = Math.min(8, Math.floor(maxCount / 2));
    let skippedTop = false;
    for (let i = 0; i < result.length && moved < maxMove; i += 1) {
      const cur = result[i];
      if (cur === undefined || cur.preferredSet !== donor) continue;
      if (!skippedTop) {
        skippedTop = true;
        continue;
      }
      result[i] = {
        ...cur,
        preferredSet: targetSet,
        reason: `Secondary high-ROI allocation for WS${targetSet} budget (${cur.reason})`,
      };
      moved += 1;
    }
  }
  return result;
}

export async function handleLiveWeaponSetMode(params: {
  readonly worker: AnalyzerWorker;
  readonly treeState: AllocatedTreeResult;
  readonly graph: ReturnType<typeof buildTreeGraph>;
  readonly graphNodes: readonly ReturnType<typeof topologyToTreeGraph>["nodes"][number][];
  readonly allocatedIds: readonly number[];
  readonly allocSet: ReadonlySet<number>;
  readonly lockedNodeIds: ReadonlySet<number>;
  readonly unlockContext: NodeUnlockContext;
  readonly gainMap: ReadonlyMap<number, number>;
  readonly fetchFallbackGainMap?: (() => Promise<ReadonlyMap<number, number>>) | undefined;
  readonly metric: TreeOptimizeMetric;
  readonly charLevel: number;
  readonly explicitMaxPts?: number | undefined;
  readonly topologySource: DiscoveredTopology["source"];
}): Promise<Record<string, unknown>> {
  const budget = resolveBuildWeaponSetBudget(params.treeState, params.explicitMaxPts, params.graph);
  const { dist } = bfsDistancesFromSources(params.graph, params.allocSet, params.lockedNodeIds);
  const warnings: string[] = [];
  let effectiveGainMap: ReadonlyMap<number, number> = params.gainMap;

  const liveById = new Map<
    number,
    { readonly dpsPct: number; readonly ehpPct: number; readonly metricPct?: number | undefined }
  >();
  if (params.worker.getCaps().evalUnallocatedNotables === true) {
    try {
      const concreteExtra =
        params.metric === "TotalDPS" ||
        params.metric === "Life" ||
        params.metric === "EnergyShield" ||
        params.metric === "Armour" ||
        params.metric === "Evasion" ||
        params.metric === "Spirit"
          ? params.metric
          : undefined;
      const batch = await callEvalUnallocatedNotables(
        params.worker,
        {
          includeKeystones: false,
          useFullDPS: params.metric === "FullDPS",
          ...(concreteExtra !== undefined ? { metric: concreteExtra } : {}),
        },
        60_000,
      );
      if (batch.errorCount > 0) {
        warnings.push(
          `[tree-plan-degraded] eval_unallocated_notables(${params.metric}) skipped ${batch.errorCount} node(s) due to calculation errors.`,
        );
      }
      for (const n of batch.nodes) {
        liveById.set(n.id, {
          dpsPct: n.dpsPct,
          ehpPct: n.ehpPct,
          ...(n.metricPct !== undefined ? { metricPct: n.metricPct } : {}),
        });
      }
    } catch (error) {
      liveById.clear();
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(
        `[tree-plan-degraded] eval_unallocated_notables(${params.metric}) failed (${msg}); falling back to node_power.`,
      );
      if (effectiveGainMap.size === 0 && params.fetchFallbackGainMap !== undefined) {
        try {
          effectiveGainMap = await params.fetchFallbackGainMap();
        } catch (fbError) {
          const fbMsg = fbError instanceof Error ? fbError.message : String(fbError);
          warnings.push(
            `[tree-plan-degraded] fallback node_power(${params.metric}) also failed (${fbMsg}); weapon-set candidate discovery degraded.`,
          );
        }
      }
    }
  }

  const scored: ScoredNotableEntry[] = [];
  for (const nd of params.graphNodes) {
    if (
      params.allocSet.has(nd.id) ||
      params.lockedNodeIds.has(nd.id) ||
      nd.kind !== "notable" ||
      nd.isAscendancy ||
      nd.disallowWeaponSet === true
    ) {
      continue;
    }
    const pathDist = dist.get(nd.id);
    if (pathDist === undefined || pathDist <= 0 || pathDist > budget.maxWeaponSetPoints) {
      continue;
    }
    const live = liveById.get(nd.id);
    let metricGain: number;
    if (live !== undefined) {
      if (params.metric === "TotalEHP") {
        metricGain = live.ehpPct;
      } else if (params.metric === "balanced") {
        metricGain = live.dpsPct + 0.6 * live.ehpPct;
      } else if (live.metricPct !== undefined) {
        metricGain = live.metricPct;
      } else {
        metricGain = live.dpsPct;
      }
      if (metricGain <= 0 && live.ehpPct <= 0 && live.dpsPct <= 0) {
        continue;
      }
      // Keep pure-EHP defense notables eligible for WS2 even when metric is CombinedDPS.
      if (metricGain <= 0 && live.ehpPct > 0) {
        metricGain = live.ehpPct * 0.6;
      }
    } else {
      metricGain = effectiveGainMap.get(nd.id) ?? 0;
    }
    if (metricGain <= 0) {
      continue;
    }
    const cls = classifyNotableSet({
      weaponSetCount: budget.weaponSetCount,
      dpsPct: live?.dpsPct,
      ehpPct: live?.ehpPct,
      fallbackGain: metricGain,
      stats: nd.stats,
      metric: params.metric,
    });
    scored.push({
      nodeId: nd.id,
      pathDist,
      metricGain,
      roiPerPt: metricGain / Math.max(1, pathDist),
      dpsPct: live?.dpsPct,
      ehpPct: live?.ehpPct,
      preferredSet: cls.preferredSet,
      reason: cls.reason,
    });
  }

  scored.sort(
    (a, b) =>
      b.roiPerPt - a.roiPerPt ||
      b.metricGain - a.metricGain ||
      a.pathDist - b.pathDist ||
      a.nodeId - b.nodeId,
  );
  const balancedEntries = rebalanceEmptySetBuckets(scored.slice(0, 60), budget.weaponSetCount);
  const candidates: WeaponSetCandidateNode[] = balancedEntries.map((entry) => ({
    nodeId: entry.nodeId,
    preferredSet: entry.preferredSet,
    metricGain: entry.metricGain,
    metricName: params.metric,
    reason: entry.reason,
    ...(entry.dpsPct !== undefined ? { dpsPct: entry.dpsPct } : {}),
    ...(entry.ehpPct !== undefined ? { ehpPct: entry.ehpPct } : {}),
  }));

  const plan = planWeaponSetAllocation({
    graph: params.graph,
    sharedNodeIds: params.allocatedIds,
    candidates,
    characterLevel: params.charLevel,
    maxWeaponSetPoints: budget.maxWeaponSetPoints,
    weaponSetCount: budget.weaponSetCount,
    setRoles: budget.setRoles,
    unlockContext: params.unlockContext,
  });

  const activeWsNum = readOptionalNumber(params.treeState.weaponSetState, "activeWeaponSet");
  const mergedWarnings = [...warnings, ...plan.warnings];
  return {
    ...plan,
    warnings: mergedWarnings,
    game: GAME_ID,
    mode: "weapon-set",
    metric: params.metric,
    topologySource: params.topologySource,
    ...(activeWsNum !== undefined && activeWsNum > 0
      ? { activeWeaponSet: Math.trunc(activeWsNum) }
      : {}),
  };
}
