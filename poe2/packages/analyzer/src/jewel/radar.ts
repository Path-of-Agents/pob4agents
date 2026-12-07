// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readStringOr } from "@pob4agents/core";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readNumberArray,
  readRecord,
  resolveWorkerPobVersion,
  roundTo,
} from "../worker_adapter.js";
import {
  applySocketPathPenalty,
  computeOverlapHotspots,
  type JewelOverlapHotspot,
  selectBoundedCandidates,
  selectStage2Indices,
} from "./radar_cluster.js";
import {
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  type JEWEL_RADIUS_SIZES,
  type RuntimeTreeTopology,
  resolveJewelRadius,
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
  computeShortestPathHops,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  JEWEL_RADIUS_SIZES,
  loadTreeTopologyFromEngineDir,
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

interface Stage1Draft {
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
  readonly probeNodeIds: readonly number[];
  readonly pathHopsFromStart?: number | undefined;
  readonly notes: string;
  readonly tradeQuery: JewelTradeQueryDescriptor;
}

const R01_DISCLOSURE =
  "R-01 enforced: Timeless Jewel (`Undying Hate` / `Heroic Tragedy`) notable seed LUTs are NEVER fabricated; evaluate concrete user-supplied seeds via live PoB2 engine only.";

function prefilterRadiusSockets(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  families: ReadonlySet<SpecialJewelFamily>,
  radiusTier: string,
  drafts: Stage1Draft[],
): void {
  const radSpec = resolveJewelRadius(topology, radiusTier);
  const radiusOpt = radiusTierToTradeOption(radiusTier);
  const allocatedList = [...allocatedIds];
  const hasAllocatedTree = allocatedList.length > 0;

  for (const sock of topology.jewelSockets) {
    const allocated = allocatedIds.has(sock.nodeId);
    const pathCost = allocated
      ? 0
      : hasAllocatedTree
        ? computeShortestPathHops(topology, allocatedList, sock.nodeId)
        : null;
    const inRad = findNodesInRadius(topology, sock.x, sock.y, radSpec.outer, radSpec.inner);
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
      const ringNodes = findNodesInRadius(topology, sock.x, sock.y, ringSpec.outer, ringSpec.inner);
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
      const hops = computeShortestPathHops(topology, topology.classStartNodeIds, sock.nodeId);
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

function prefilterGlobalAndKeystoneJewels(
  topology: RuntimeTreeTopology,
  allocatedIds: ReadonlySet<number>,
  families: ReadonlySet<SpecialJewelFamily>,
  mainSkillName: string,
  drafts: Stage1Draft[],
): void {
  const firstSocketId = topology.jewelSockets[0]?.nodeId ?? null;

  if (families.has("From Nothing")) {
    const ksRadius = resolveJewelRadius(topology, "small").outer;
    for (const ks of topology.keystones) {
      const near = findNodesInRadius(topology, ks.x, ks.y, ksRadius, 0);
      const unallocNotables = near.filter((n) => n.isNotable && !allocatedIds.has(n.nodeId));
      if (unallocNotables.length === 0) continue;
      const ksHash = ks.hash ?? String(ks.nodeId);
      const anchorName = ks.name || `Keystone #${ks.nodeId}`;
      drafts.push({
        jewelFamily: "From Nothing",
        socketNodeId: firstSocketId,
        anchorName,
        radiusTier: "small",
        prefilterScore: roundTo(unallocNotables.length * 4.5, 2),
        affectedNodeCount: near.length,
        allocatedInRadiusCount: near.filter((n) => allocatedIds.has(n.nodeId)).length,
        unallocatedNotablesInRadius: unallocNotables
          .slice(0, 6)
          .map((n) => n.name || String(n.nodeId)),
        probeNodeIds: unallocNotables.slice(0, 3).map((n) => n.nodeId),
        notes: `From Nothing (${ks.name || ks.nodeId}) unlocks ${unallocNotables.length} disconnected notable(s) without pathing.`,
        tradeQuery: buildSecurableJewelDescriptor({
          jewelFamily: "From Nothing",
          jewelKind: "from_nothing",
          uniqueName: "From Nothing",
          baseType: "Diamond",
          socketNodeId: firstSocketId,
          anchorName,
          keystoneHash: ksHash,
          statMatchMode: "and",
          queryMode: "special_builder",
          statFilters: [
            {
              id: `explicit.stat_2422708892|${ksHash}`,
              label: `Passives in radius of ${ks.name || ks.nodeId} can be Allocated without being connected`,
            },
          ],
        }),
      });
    }
  }

  if (families.has("Megalomaniac")) {
    const unallocNotables: TopologyNode[] = [];
    for (const node of topology.nodes.values()) {
      if (node.isNotable && !node.isAscendancy && !allocatedIds.has(node.nodeId)) {
        unallocNotables.push(node);
      }
    }
    const sampleNotables = unallocNotables.slice(0, 6);
    if (sampleNotables.length > 0) {
      const top3 = sampleNotables.slice(0, 3);
      const hashes = top3.map((n) => n.hash ?? String(n.nodeId));
      drafts.push({
        jewelFamily: "Megalomaniac",
        socketNodeId: firstSocketId,
        prefilterScore: roundTo(sampleNotables.length * 3.0, 2),
        affectedNodeCount: sampleNotables.length,
        allocatedInRadiusCount: 0,
        unallocatedNotablesInRadius: sampleNotables.map((n) => n.name || String(n.nodeId)),
        probeNodeIds: top3.map((n) => n.nodeId),
        notes:
          "Megalomaniac queries strictly use `explicit.stat_2954116742|<notableHash>` (`explicit` domain, NEVER `enchant`!).",
        tradeQuery: buildSecurableJewelDescriptor({
          jewelFamily: "Megalomaniac",
          jewelKind: "megalomaniac",
          uniqueName: "Megalomaniac",
          baseType: "Diamond",
          socketNodeId: firstSocketId,
          statMatchMode: "count",
          minMatch: Math.min(2, hashes.length),
          notableHashes: hashes,
          queryMode: "special_builder",
          statFilters: top3.map((n) => ({
            id: `explicit.stat_2954116742|${n.hash ?? String(n.nodeId)}`,
            label: `Allocates ${n.name || n.nodeId} (explicit domain)`,
          })),
        }),
      });
    }
  }

  if (families.has("Prism of Belief")) {
    drafts.push({
      jewelFamily: "Prism of Belief",
      socketNodeId: firstSocketId,
      anchorName: mainSkillName,
      prefilterScore: 18.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes: `Prism of Belief (+1..+3 to Level of all ${mainSkillName} Skills) directly scales main skill gem level.`,
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Prism of Belief",
        jewelKind: "prism_of_belief",
        uniqueName: "Prism of Belief",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        anchorName: mainSkillName,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Heart of the Well")) {
    drafts.push({
      jewelFamily: "Heart of the Well",
      socketNodeId: firstSocketId,
      prefilterScore: 14.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes:
        "Heart of the Well provides multi-mod synergy combinations evaluated in any open jewel socket.",
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Heart of the Well",
        jewelKind: "heart_of_the_well",
        uniqueName: "Heart of the Well",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Flesh Crucible")) {
    drafts.push({
      jewelFamily: "Flesh Crucible",
      socketNodeId: firstSocketId,
      prefilterScore: 11.0,
      affectedNodeCount: 1,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes:
        "Flesh Crucible grants a Keystone directly in a jewel socket; verify downside before equipping.",
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Flesh Crucible",
        jewelKind: "flesh_crucible",
        uniqueName: "Flesh Crucible",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
  }

  if (families.has("Voices")) {
    drafts.push({
      jewelFamily: "Voices",
      socketNodeId: firstSocketId,
      prefilterScore: 8.0,
      affectedNodeCount: topology.jewelSockets.length,
      allocatedInRadiusCount: 0,
      unallocatedNotablesInRadius: [],
      probeNodeIds: [],
      notes: `Voices multi-socket expansion audited against ${topology.jewelSockets.length} dynamically discovered runtime jewel socket(s).`,
      tradeQuery: buildSecurableJewelDescriptor({
        jewelFamily: "Voices",
        jewelKind: "voices",
        uniqueName: "Voices",
        baseType: "Diamond",
        socketNodeId: firstSocketId,
        statMatchMode: "and",
        queryMode: "unique_base_only",
        statFilters: [],
      }),
    });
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

  let allocatedIds = new Set<number>();
  try {
    const ts = await worker.call("get_tree_state", {});
    allocatedIds = new Set(readNumberArray(ts, "allocatedNodes").map((n) => Math.trunc(n)));
  } catch {
    allocatedIds = new Set();
  }

  const topology = await discoverRuntimeTreeTopology(worker, {
    topologyOverride: options.topologyOverride,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion,
  });

  const activeFamilies = new Set<SpecialJewelFamily>(options.families ?? SPECIAL_JEWEL_FAMILIES);
  const radiusTier = options.radiusTier ?? "large";
  const mainSkillName = options.mainSkillName ?? "Main Skill";

  const drafts: Stage1Draft[] = [];
  prefilterRadiusSockets(topology, allocatedIds, activeFamilies, radiusTier, drafts);
  prefilterGlobalAndKeystoneJewels(topology, allocatedIds, activeFamilies, mainSkillName, drafts);

  drafts.sort((a, b) => b.prefilterScore - a.prefilterScore);
  const topStage2 = Math.max(1, options.topStage2 ?? 12);
  const stage2Selected = selectStage2Indices(drafts, topStage2);
  const overlapHotspots = computeOverlapHotspots(
    topology,
    allocatedIds,
    radiusTier,
    options.maxHotspots,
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
    {
      pob2Version: resolveWorkerPobVersion(worker),
      treeVersion: topology.treeVersion,
    },
  );
}
