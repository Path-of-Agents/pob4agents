// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readStringOr } from "@pob4agents/core";
import { buildUnlockContextFromInfo } from "@pob4agents/game-data";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readNumberArray,
  readRecord,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  applySocketPathPenalty,
  computeOverlapHotspots,
  type JewelOverlapHotspot,
  prefilterGlobalAndKeystoneJewels,
  type Stage1Draft,
  selectBoundedCandidates,
  selectStage2Indices,
} from "./radar_cluster.js";
import {
  buildTopologyAdjacency,
  collectLockedTopologyNodeIds,
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  type JEWEL_RADIUS_SIZES,
  type RuntimeTreeTopology,
  resolveJewelRadius,
} from "./topology.js";
import {
  buildSecurableJewelDescriptor,
  type JewelTradeQueryDescriptor,
  radiusTierToTradeOption,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
} from "./trade_descriptor.js";

export type { JewelOverlapHotspot } from "./radar_cluster.js";
export {
  CONTROLLED_METAMORPHOSIS_RING_TIERS,
  type ControlledMetamorphosisRingTier,
  collectLockedTopologyNodeIds,
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  JEWEL_RADIUS_SIZES,
  loadTreeTopologyFromEngineDir,
  normalizeJewelRadiusTierKey,
  parseJewelRadiiFromLua,
  parseTreeTopologyFromLua,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  type TopologyNode,
} from "./topology.js";
export {
  type BuildJewelTradeDescriptorInput,
  buildSecurableJewelDescriptor,
  type JewelTradeQueryDescriptor,
  type JewelTradeStatFilter,
  radiusTierToTradeOption,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  type SpecialJewelTradeKind,
} from "./trade_descriptor.js";

export interface SpecialJewelCandidate {
  readonly rank: number;
  readonly jewelFamily: SpecialJewelFamily;
  readonly socketNodeId: number | null;
  readonly allocated?: boolean | undefined;
  readonly pathCost?: number | null | undefined;
  readonly anchorName?: string | undefined;
  readonly radiusTier?: string | undefined;
  readonly prefilterScore: number;
  readonly affectedNodeCount: number;
  readonly allocatedInRadiusCount: number;
  readonly unallocatedNotablesInRadius: readonly string[];
  readonly pathHopsFromStart?: number | undefined;
  readonly evaluatedInStage2: boolean;
  readonly deltaDps: number;
  readonly deltaDpsPct: number;
  readonly deltaEhp: number;
  readonly deltaEhpPct: number;
  readonly notes: string;
  readonly tradeQuery: JewelTradeQueryDescriptor;
}

export interface SpecialJewelRadarOptions {
  readonly families?: readonly SpecialJewelFamily[] | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
  readonly engineDir?: string | undefined;
  readonly radiusTier?: keyof typeof JEWEL_RADIUS_SIZES | undefined;
  readonly topStage2?: number | undefined;
  readonly maxHotspots?: number | undefined;
  readonly includeTimelessQuery?: boolean | undefined;
  readonly mainSkillName?: string | undefined;
}

export interface SpecialJewelRadarReport extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly topologySource: RuntimeTreeTopology["source"];
  readonly discoveredSocketCount: number;
  readonly discoveredSocketIds: readonly number[];
  readonly hardcodedSocketsUsed: false;
  readonly timelessSeedLutFabricated: false;
  readonly r01Disclosure: string;
  readonly stage1CandidateCount: number;
  readonly stage2EvaluatedCount: number;
  readonly overlapHotspots: readonly JewelOverlapHotspot[];
  readonly candidates: readonly SpecialJewelCandidate[];
  readonly tradeDescriptors: readonly JewelTradeQueryDescriptor[];
  readonly warnings: readonly string[];
}

const R01_DISCLOSURE =
  "R-01 enforced: Timeless Jewel (`Undying Hate` / `Heroic Tragedy`) notable seed LUTs are NEVER fabricated; evaluate concrete user-supplied seeds via live PoB2 engine only.";

function prefilterRadiusSockets(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  families: ReadonlySet<SpecialJewelFamily>,
  radiusTier: string,
  drafts: Stage1Draft[],
  lockedNodeIds: ReadonlySet<number>,
): void {
  const radSpec = resolveJewelRadius(topology, radiusTier);
  const radiusOpt = radiusTierToTradeOption(radiusTier);
  const allocatedList = [...allocatedIds];
  const hasAllocatedTree = allocatedList.length > 0;
  const adjacency = buildTopologyAdjacency(topology, lockedNodeIds);

  for (const sock of topology.jewelSockets) {
    const allocated = allocatedIds.has(sock.nodeId);
    const pathCost = allocated
      ? 0
      : hasAllocatedTree
        ? computeShortestPathHops(topology, allocatedList, sock.nodeId, adjacency)
        : null;
    const inRad = findNodesInRadius(
      topology,
      sock.x,
      sock.y,
      radSpec.outer,
      radSpec.inner,
      lockedNodeIds,
    );
    const allocInRad = inRad.filter((n) => allocatedIds.has(n.nodeId));
    const allocNotables = allocInRad.filter((n) => n.isNotable);
    const allocSmalls = allocInRad.filter((n) => n.isSmall);
    const unallocNotables = inRad.filter((n) => n.isNotable && !allocatedIds.has(n.nodeId));

    if (families.has("Time-Lost")) {
      const baseScore = allocNotables.length * 4 + allocSmalls.length * 1.5;
      const score = applySocketPathPenalty(baseScore, pathCost, hasAllocatedTree);
      if (score > 0 || inRad.length > 0) {
        drafts.push({
          jewelFamily: "Time-Lost",
          socketNodeId: sock.nodeId,
          allocated,
          pathCost,
          radiusTier,
          prefilterScore: score,
          affectedNodeCount: inRad.length,
          allocatedInRadiusCount: allocInRad.length,
          unallocatedNotablesInRadius: unallocNotables
            .slice(0, 6)
            .map((n) => n.name || String(n.nodeId)),
          probeNodeIds: allocNotables.slice(0, 2).map((n) => n.nodeId),
          notes: `Time-Lost socket #${sock.nodeId} covers ${allocNotables.length} allocated notable(s) and ${allocSmalls.length} allocated small passive(s).`,
          tradeQuery: buildSecurableJewelDescriptor({
            jewelFamily: "Time-Lost",
            jewelKind: "time_lost",
            baseType: "Time-Lost Diamond",
            socketNodeId: sock.nodeId,
            radiusTierOption: radiusOpt,
            statMatchMode: "and",
            queryMode: "special_builder",
            statFilters: [
              { id: `explicit.stat_3891355829|${radiusOpt}`, label: "Radius Upgrade Tier" },
              {
                id: "explicit.stat_1060572482",
                label: "#% increased Effect of Small Passive Skills in Radius",
              },
            ],
          }),
        });
      }
    }

    if (families.has("Against the Darkness")) {
      const baseScore = allocNotables.length * 5 + allocSmalls.length * 1.2;
      const score = applySocketPathPenalty(baseScore, pathCost, hasAllocatedTree);
      if (allocInRad.length > 0) {
        drafts.push({
          jewelFamily: "Against the Darkness",
          socketNodeId: sock.nodeId,
          allocated,
          pathCost,
          radiusTier: "large",
          prefilterScore: score,
          affectedNodeCount: inRad.length,
          allocatedInRadiusCount: allocInRad.length,
          unallocatedNotablesInRadius: unallocNotables
            .slice(0, 4)
            .map((n) => n.name || String(n.nodeId)),
          probeNodeIds: allocNotables.slice(0, 2).map((n) => n.nodeId),
          notes: `Against the Darkness at socket #${sock.nodeId} amplifies ${allocNotables.length} allocated notable(s).`,
          tradeQuery: buildSecurableJewelDescriptor({
            jewelFamily: "Against the Darkness",
            jewelKind: "against_the_darkness",
            uniqueName: "Against the Darkness",
            baseType: "Time-Lost Diamond",
            socketNodeId: sock.nodeId,
            statMatchMode: "and",
            queryMode: "unique_base_only",
            statFilters: [
              {
                id: "explicit.stat_1060572482",
                label: "Notable Passives in Radius also grant bonus",
              },
            ],
          }),
        });
      }
    }

    if (families.has("Controlled Metamorphosis")) {
      const ringSpec = resolveJewelRadius(topology, "ring_large");
      const ringNodes = findNodesInRadius(
        topology,
        sock.x,
        sock.y,
        ringSpec.outer,
        ringSpec.inner,
        lockedNodeIds,
      );
      const ringNotables = ringNodes.filter((n) => n.isNotable && !allocatedIds.has(n.nodeId));
      if (ringNotables.length > 0) {
        drafts.push({
          jewelFamily: "Controlled Metamorphosis",
          socketNodeId: sock.nodeId,
          allocated,
          pathCost,
          radiusTier: "ring_large",
          prefilterScore: applySocketPathPenalty(
            ringNotables.length * 3.5,
            pathCost,
            hasAllocatedTree,
          ),
          affectedNodeCount: ringNodes.length,
          allocatedInRadiusCount: ringNodes.filter((n) => allocatedIds.has(n.nodeId)).length,
          unallocatedNotablesInRadius: ringNotables
            .slice(0, 6)
            .map((n) => n.name || String(n.nodeId)),
          probeNodeIds: ringNotables.slice(0, 3).map((n) => n.nodeId),
          notes: `Controlled Metamorphosis ring at socket #${sock.nodeId} reaches ${ringNotables.length} unallocated notable(s) without pathing.`,
          tradeQuery: buildSecurableJewelDescriptor({
            jewelFamily: "Controlled Metamorphosis",
            jewelKind: "controlled_metamorphosis",
            uniqueName: "Controlled Metamorphosis",
            baseType: "Diamond",
            socketNodeId: sock.nodeId,
            ringSizeOption: 6,
            statMatchMode: "and",
            queryMode: "special_builder",
            statFilters: [
              { id: "explicit.stat_3642528642|6", label: "Only affects Passives in Large Ring" },
            ],
          }),
        });
      }
    }

    if (families.has("Split Personality")) {
      const hops = computeShortestPathHops(
        topology,
        topology.classStartNodeIds,
        sock.nodeId,
        adjacency,
      );
      if (hops !== null && hops > 0) {
        drafts.push({
          jewelFamily: "Split Personality",
          socketNodeId: sock.nodeId,
          allocated,
          pathCost,
          prefilterScore: applySocketPathPenalty(hops * 1.25, pathCost, hasAllocatedTree),
          affectedNodeCount: 1,
          allocatedInRadiusCount: allocated ? 1 : 0,
          unallocatedNotablesInRadius: [],
          probeNodeIds: [],
          pathHopsFromStart: hops,
          notes: `Split Personality at socket #${sock.nodeId} is ${hops} shortest-path hop(s) from class start (+${hops * 25}% scaling).`,
          tradeQuery: buildSecurableJewelDescriptor({
            jewelFamily: "Split Personality",
            jewelKind: "split_personality",
            uniqueName: "Split Personality",
            baseType: "Diamond",
            socketNodeId: sock.nodeId,
            statMatchMode: "and",
            queryMode: "unique_base_only",
            statFilters: [],
          }),
        });
      }
    }
  }
}

export async function scanSpecialJewelRadar(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: SpecialJewelRadarOptions = {},
): Promise<SpecialJewelRadarReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const warnings: string[] = [];

  if (options.includeTimelessQuery) {
    warnings.push(R01_DISCLOSURE);
  }

  let info: Record<string, unknown> = {};
  try {
    info = await worker.call("get_build_info", {});
  } catch {
    info = {};
  }
  const treeVersion = readStringOr(info, "treeVersion") || undefined;

  let treeStatePayload: Record<string, unknown> = {};
  let allocatedIds = new Set<number>();
  try {
    treeStatePayload = await worker.call("get_tree_state", {});
    allocatedIds = new Set(
      readNumberArray(treeStatePayload, "allocatedNodes").map((n) => Math.trunc(n)),
    );
  } catch {
    treeStatePayload = {};
    allocatedIds = new Set();
  }

  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion,
    className: readStringOr(info, "className") || undefined,
    ascendClassName: readStringOr(info, "ascendClassName") || undefined,
  });

  const activeFamilies = new Set<SpecialJewelFamily>(options.families ?? SPECIAL_JEWEL_FAMILIES);
  const radiusTier = options.radiusTier ?? "large";
  const mainSkillName = options.mainSkillName ?? "Main Skill";

  const lockedNodeIds = collectLockedTopologyNodeIds(
    topology,
    buildUnlockContextFromInfo({
      buildInfo: info,
      treeState: treeStatePayload,
      allocatedNodeIds: allocatedIds,
    }),
  );

  const drafts: Stage1Draft[] = [];
  prefilterRadiusSockets(topology, allocatedIds, activeFamilies, radiusTier, drafts, lockedNodeIds);
  prefilterGlobalAndKeystoneJewels(
    topology,
    allocatedIds,
    activeFamilies,
    mainSkillName,
    drafts,
    lockedNodeIds,
  );

  drafts.sort((a, b) => b.prefilterScore - a.prefilterScore);
  const topStage2 =
    options.topStage2 !== undefined && Number.isFinite(options.topStage2)
      ? Math.max(1, Math.trunc(options.topStage2))
      : 12;
  const stage2Selected = selectStage2Indices(drafts, topStage2);
  const overlapHotspots = computeOverlapHotspots(
    topology,
    allocatedIds,
    radiusTier,
    options.maxHotspots,
    lockedNodeIds,
  );

  // Stage 2: Exact bridge evaluation (`eval_isolated_node` on probe nodes) for family-balanced top-K drafts.
  const evaluated: Array<Omit<SpecialJewelCandidate, "rank">> = [];
  let stage2Count = 0;

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    if (draft === undefined) continue;
    let deltaDps = 0;
    let deltaDpsPct = 0;
    let deltaEhp = 0;
    let deltaEhpPct = 0;
    let evaluatedInStage2 = false;

    if (stage2Selected.has(i) && draft.probeNodeIds.length > 0) {
      try {
        for (const nid of draft.probeNodeIds) {
          const iso = await worker.call("eval_isolated_node", { id: nid });
          const d = readRecord(iso, "delta");
          deltaDps += readFiniteNumber(d, "primaryDps", 0);
          deltaDpsPct += readFiniteNumber(d, "primaryDpsPct", 0);
          deltaEhp += readFiniteNumber(d, "totalEhp", 0);
          deltaEhpPct += readFiniteNumber(d, "totalEhpPct", 0);
        }
        evaluatedInStage2 = true;
        stage2Count += 1;
      } catch {
        evaluatedInStage2 = false;
      }
    }

    evaluated.push({
      jewelFamily: draft.jewelFamily,
      socketNodeId: draft.socketNodeId,
      ...(draft.allocated !== undefined ? { allocated: draft.allocated } : {}),
      ...(draft.pathCost !== undefined ? { pathCost: draft.pathCost } : {}),
      ...(draft.anchorName !== undefined ? { anchorName: draft.anchorName } : {}),
      ...(draft.radiusTier !== undefined ? { radiusTier: draft.radiusTier } : {}),
      prefilterScore: draft.prefilterScore,
      affectedNodeCount: draft.affectedNodeCount,
      allocatedInRadiusCount: draft.allocatedInRadiusCount,
      unallocatedNotablesInRadius: draft.unallocatedNotablesInRadius,
      ...(draft.pathHopsFromStart !== undefined
        ? { pathHopsFromStart: draft.pathHopsFromStart }
        : {}),
      evaluatedInStage2,
      deltaDps: roundTo(deltaDps, 2),
      deltaDpsPct: roundTo(deltaDpsPct, 2),
      deltaEhp: roundTo(deltaEhp, 2),
      deltaEhpPct: roundTo(deltaEhpPct, 2),
      notes: draft.notes,
      tradeQuery: draft.tradeQuery,
    });
  }

  evaluated.sort(
    (a, b) =>
      b.deltaDpsPct - a.deltaDpsPct ||
      b.deltaEhpPct - a.deltaEhpPct ||
      b.prefilterScore - a.prefilterScore,
  );
  const maxCandidates = Math.max(topStage2 * 2, 24);
  const bounded = selectBoundedCandidates(evaluated, maxCandidates);
  const candidates: SpecialJewelCandidate[] = bounded.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));
  const tradeDescriptors: readonly JewelTradeQueryDescriptor[] = candidates.map(
    (c) => c.tradeQuery,
  );

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      topologySource: topology.source,
      discoveredSocketCount: topology.jewelSockets.length,
      discoveredSocketIds: topology.jewelSockets.map((s) => s.nodeId),
      hardcodedSocketsUsed: false as const,
      timelessSeedLutFabricated: false as const,
      r01Disclosure: R01_DISCLOSURE,
      stage1CandidateCount: drafts.length,
      stage2EvaluatedCount: stage2Count,
      overlapHotspots,
      candidates,
      tradeDescriptors,
      warnings,
    },
    workerStampOptions(worker, { treeVersion: topology.treeVersion }),
  );
}
