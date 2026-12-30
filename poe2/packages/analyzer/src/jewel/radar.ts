// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, boundedErrorMessage, GAME_ID, readStringOr } from "@pob4agents/core";
import { buildUnlockContextFromInfo } from "@pob4agents/game-data";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readNumberArray,
  readRecord,
  readRecordArray,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  applySocketPathPenalty,
  buildOccupancyMeta,
  computeOverlapHotspots,
  type JewelOverlapHotspot,
  prefilterGlobalAndKeystoneJewels,
  type Stage1Draft,
  selectBoundedCandidates,
  selectStage2Indices,
} from "./radar_cluster.js";
import { detectSocketOccupancyFromItems, type SocketOccupancySummary } from "./socket_occupancy.js";
import {
  buildTopologyAdjacency,
  collectLockedTopologyNodeIds,
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  type JEWEL_RADIUS_SIZES,
  type RuntimeTreeTopology,
  resolveJewelRadius,
  type TopologyAdjacency,
  type TopologyNode,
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
  readonly occupied?: boolean | undefined;
  readonly equippedJewelName?: string | undefined;
  readonly overwriteWarning?: string | undefined;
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
  readonly radiusEligibleSocketCount?: number | undefined;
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
  "R-01: Single-build Timeless Jewel (`Undying Hate` / `Heroic Tragedy`) conquered notables and desecrated overrides are simulated live via Zero-LUT TinyMT32; 60-socket offline seed-hunting LUTs are NOT fabricated (check `red_text_probe` for unparsed Tribute threshold mods).";

function occupancyDraftFields(
  occ: ReturnType<typeof buildOccupancyMeta>,
): Pick<Stage1Draft, "occupied" | "equippedJewelName" | "overwriteWarning"> {
  return {
    ...(occ.occupied ? { occupied: true } : {}),
    ...(occ.equippedJewelName !== undefined ? { equippedJewelName: occ.equippedJewelName } : {}),
    ...(occ.overwriteWarning !== undefined ? { overwriteWarning: occ.overwriteWarning } : {}),
  };
}

function prefilterRingAndHopSocket(params: {
  readonly topology: RuntimeTreeTopology;
  readonly sock: TopologyNode;
  readonly allocated: boolean;
  readonly pathCost: number | null;
  readonly hasAllocatedTree: boolean;
  readonly allocatedIds: ReadonlySet<number>;
  readonly families: ReadonlySet<SpecialJewelFamily>;
  readonly lockedNodeIds: ReadonlySet<number>;
  readonly adjacency: TopologyAdjacency;
  readonly occupancy: SocketOccupancySummary | null;
  readonly skippedDuplicates: string[];
  readonly drafts: Stage1Draft[];
}): void {
  const { topology, sock, allocated, pathCost, hasAllocatedTree, allocatedIds, families } = params;
  if (families.has("Controlled Metamorphosis")) {
    const occ = buildOccupancyMeta(
      "Controlled Metamorphosis",
      sock.nodeId,
      params.occupancy,
      params.skippedDuplicates,
    );
    const ringSpec = resolveJewelRadius(topology, "ring_large");
    const ringNodes = findNodesInRadius(
      topology,
      sock.x,
      sock.y,
      ringSpec.outer,
      ringSpec.inner,
      params.lockedNodeIds,
    );
    const ringNotables = ringNodes.filter((n) => n.isNotable && !allocatedIds.has(n.nodeId));
    if (!occ.skip && ringNotables.length > 0) {
      params.drafts.push({
        jewelFamily: "Controlled Metamorphosis",
        socketNodeId: sock.nodeId,
        allocated,
        ...occupancyDraftFields(occ),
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
    const occ = buildOccupancyMeta(
      "Split Personality",
      sock.nodeId,
      params.occupancy,
      params.skippedDuplicates,
    );
    const hops = computeShortestPathHops(
      topology,
      topology.classStartNodeIds,
      sock.nodeId,
      params.adjacency,
    );
    if (!occ.skip && hops !== null && hops > 0) {
      params.drafts.push({
        jewelFamily: "Split Personality",
        socketNodeId: sock.nodeId,
        allocated,
        ...occupancyDraftFields(occ),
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

function prefilterRadiusSockets(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  families: ReadonlySet<SpecialJewelFamily>,
  radiusTier: string,
  drafts: Stage1Draft[],
  lockedNodeIds: ReadonlySet<number>,
  occupancy: SocketOccupancySummary | null,
  skippedDuplicates: string[],
): void {
  const radSpec = resolveJewelRadius(topology, radiusTier);
  const radiusOpt = radiusTierToTradeOption(radiusTier);
  const allocatedList = [...allocatedIds];
  const hasAllocatedTree = allocatedList.length > 0;
  const adjacency = buildTopologyAdjacency(topology, lockedNodeIds);

  for (const sock of topology.jewelSockets) {
    if (sock.noRadius === true) continue;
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
      const occ = buildOccupancyMeta("Time-Lost", sock.nodeId, occupancy, skippedDuplicates);
      const baseScore = allocNotables.length * 4 + allocSmalls.length * 1.5;
      const score = applySocketPathPenalty(baseScore, pathCost, hasAllocatedTree);
      if (!occ.skip && (score > 0 || inRad.length > 0)) {
        drafts.push({
          jewelFamily: "Time-Lost",
          socketNodeId: sock.nodeId,
          allocated,
          ...occupancyDraftFields(occ),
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
      const occ = buildOccupancyMeta(
        "Against the Darkness",
        sock.nodeId,
        occupancy,
        skippedDuplicates,
      );
      const baseScore = allocNotables.length * 5 + allocSmalls.length * 1.2;
      const score = applySocketPathPenalty(baseScore, pathCost, hasAllocatedTree);
      if (!occ.skip && allocInRad.length > 0) {
        drafts.push({
          jewelFamily: "Against the Darkness",
          socketNodeId: sock.nodeId,
          allocated,
          ...occupancyDraftFields(occ),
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

    prefilterRingAndHopSocket({
      topology,
      sock,
      allocated,
      pathCost,
      hasAllocatedTree,
      allocatedIds,
      families,
      lockedNodeIds,
      adjacency,
      occupancy,
      skippedDuplicates,
      drafts,
    });
  }
}

async function evaluateStage2Drafts(
  worker: AnalyzerWorker,
  drafts: readonly Stage1Draft[],
  stage2Selected: ReadonlySet<number>,
): Promise<{
  readonly evaluated: Array<Omit<SpecialJewelCandidate, "rank">>;
  readonly stage2Count: number;
}> {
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
      ...(draft.occupied === true ? { occupied: true } : {}),
      ...(draft.equippedJewelName !== undefined
        ? { equippedJewelName: draft.equippedJewelName }
        : {}),
      ...(draft.overwriteWarning !== undefined ? { overwriteWarning: draft.overwriteWarning } : {}),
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
  return { evaluated, stage2Count };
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

  let occupancy: SocketOccupancySummary | null = null;
  try {
    const itemsRes = await worker.call("list_items", {});
    occupancy = detectSocketOccupancyFromItems(
      { items: readRecordArray(itemsRes, "items"), slots: readRecordArray(itemsRes, "slots") },
      topology,
      [...allocatedIds],
    );
  } catch (err) {
    occupancy = null;
    const reason = boundedErrorMessage(err)
      .replace(/[\r\n\u2028\u2029]+/g, " ")
      .trim()
      .slice(0, 160);
    warnings.push(
      `[jewel-radar-degraded] Failed to query equipped jewels via list_items (${reason}); socket occupancy, duplicate-unique suppression, and overwrite warnings are unavailable.`,
    );
  }

  const radiusEligibleSockets = topology.jewelSockets.filter((s) => s.noRadius !== true);
  const noRadiusSocketCount = topology.jewelSockets.length - radiusEligibleSockets.length;
  if (noRadiusSocketCount > 0) {
    warnings.push(
      `Excluded ${noRadiusSocketCount} noRadius / alias socket(s) from radius & path-hop scoring (${radiusEligibleSockets.length} radius-eligible passive tree sockets out of ${topology.jewelSockets.length} total sockets).`,
    );
  }

  const preferredGlobalSocketId =
    occupancy?.allocatedEmptyIds.find((id) => topology.nodes.get(id)?.noRadius !== true) ??
    radiusEligibleSockets.find((s) => !allocatedIds.has(s.nodeId))?.nodeId ??
    radiusEligibleSockets[0]?.nodeId ??
    topology.jewelSockets[0]?.nodeId ??
    null;

  const skippedDuplicates: string[] = [];
  const drafts: Stage1Draft[] = [];
  prefilterRadiusSockets(
    topology,
    allocatedIds,
    activeFamilies,
    radiusTier,
    drafts,
    lockedNodeIds,
    occupancy,
    skippedDuplicates,
  );
  prefilterGlobalAndKeystoneJewels(
    topology,
    allocatedIds,
    activeFamilies,
    mainSkillName,
    drafts,
    lockedNodeIds,
    preferredGlobalSocketId,
  );
  for (const note of skippedDuplicates.slice(0, 6)) {
    warnings.push(note);
  }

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
  const { evaluated, stage2Count } = await evaluateStage2Drafts(worker, drafts, stage2Selected);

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
  const occupiedTargets = candidates.filter((c) => c.occupied === true);
  if (occupiedTargets.length > 0) {
    const uniqueOccupiedLabels: string[] = [];
    const seenOccupiedSocketIds = new Set<number | null>();
    for (const c of occupiedTargets) {
      if (seenOccupiedSocketIds.has(c.socketNodeId)) {
        continue;
      }
      seenOccupiedSocketIds.add(c.socketNodeId);
      uniqueOccupiedLabels.push(`#${c.socketNodeId}(${c.equippedJewelName ?? "equipped"})`);
    }
    const sample = uniqueOccupiedLabels.slice(0, 4).join(", ");
    warnings.push(
      `Overwrite net-delta warning: ${occupiedTargets.length} candidate(s) target already-occupied jewel socket(s) [${sample}]; compare net delta against replacing the equipped jewel rather than treating as an empty socket.`,
    );
  }
  const tradeDescriptors: readonly JewelTradeQueryDescriptor[] = candidates.map(
    (c) => c.tradeQuery,
  );

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      topologySource: topology.source,
      discoveredSocketCount: topology.jewelSockets.length,
      ...(noRadiusSocketCount > 0
        ? { radiusEligibleSocketCount: radiusEligibleSockets.length }
        : {}),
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
