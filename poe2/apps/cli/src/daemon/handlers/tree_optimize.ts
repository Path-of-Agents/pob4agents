// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  buildTreePlan,
  discoverRuntimeTreeTopology,
  type EquippedItemsResult,
  ensureSlotRedTextGate,
  extractJewelSlotNodeId,
  findNodesInRadius,
  inspectAllocatedTree,
  inspectEquippedItems,
  normalizeJewelRadiusTierKey,
  normalizeTreeOptimizeMetric,
  rankTreeWheelsLive,
  resolveJewelRadius,
  resolveNodePowerStatsForMetric,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  readNonBlankString,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import type { TreeOptimizeMetric } from "@pob4agents/schema";
import {
  buildTreeGraph,
  planWeaponSetAllocation,
  rankWheels,
  steinerShortestPath,
  type WeaponSetCandidateNode,
} from "@pob4agents/solvers";
import { loadRuneInstillCatalog } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";
import { handleLivePruneMode, readNumList, readRecordList } from "./tree_prune_live.js";

type DiscoveredTopology = Awaited<ReturnType<typeof discoverRuntimeTreeTopology>>;

const FROM_NOTHING_KEYSTONE_RE =
  /passives\s+in\s+radius\s+of\s+([^\r\n]+?)\s+can\s+be\s+allocated/i;
const JEWEL_RADIUS_LINE_RE = /^Radius:\s*([A-Za-z ]+)$/im;

function resolveFromNothingRadiusOuter(topology: DiscoveredTopology, rawText: string): number {
  const m = JEWEL_RADIUS_LINE_RE.exec(rawText);
  const tierKey = normalizeJewelRadiusTierKey(m?.[1] ?? "small");
  return resolveJewelRadius(topology, tierKey, "small").outer;
}

async function discoverJumpRootsWithItems(
  worker: AnalyzerWorker,
  topology: DiscoveredTopology,
  allocatedIds: readonly number[],
): Promise<{
  readonly roots: Set<number>;
  readonly itemsRes: EquippedItemsResult | null;
}> {
  const roots = new Set<number>();
  let itemsRes: EquippedItemsResult | null = null;
  try {
    itemsRes = await inspectEquippedItems(worker, { includeRaw: topology.keystones.length > 0 });
  } catch {
    return { roots, itemsRes: null };
  }
  if (topology.keystones.length === 0) {
    return { roots, itemsRes };
  }
  const allocSet = new Set<number>(allocatedIds);
  const equippedIds = new Set<number>();
  for (const sl of itemsRes.slots) {
    if (sl.inactive === true) {
      continue;
    }
    const socketNodeId = extractJewelSlotNodeId(sl);
    if (socketNodeId !== null && !allocSet.has(socketNodeId)) {
      continue;
    }
    const selId =
      readOptionalNumber(sl, "selItemId") ??
      readOptionalNumber(sl, "selectedId") ??
      readOptionalNumber(sl, "itemId") ??
      0;
    if (selId > 0) {
      equippedIds.add(Math.trunc(selId));
    }
  }
  for (const item of itemsRes.items) {
    const itemId = Math.trunc(readOptionalNumber(item, "id") ?? 0);
    if (itemId <= 0 || !equippedIds.has(itemId)) {
      continue;
    }
    const raw = readStringOr(item, "raw");
    if (raw.length === 0) {
      continue;
    }
    const match = FROM_NOTHING_KEYSTONE_RE.exec(raw);
    const ksName = match?.[1]?.trim().toLowerCase();
    if (ksName === undefined || ksName.length === 0) {
      continue;
    }
    const keystone = topology.keystones.find((k) => k.name.trim().toLowerCase() === ksName);
    if (keystone === undefined) {
      continue;
    }
    const outerRadius = resolveFromNothingRadiusOuter(topology, raw);
    for (const nd of findNodesInRadius(topology, keystone.x, keystone.y, outerRadius)) {
      if (allocSet.has(nd.nodeId)) {
        roots.add(nd.nodeId);
      }
    }
  }
  return { roots, itemsRes };
}

export async function discoverIndependentJumpRoots(
  worker: AnalyzerWorker,
  topology: DiscoveredTopology,
  allocatedIds: readonly number[],
): Promise<Set<number>> {
  if (topology.keystones.length === 0) {
    return new Set<number>();
  }
  return (await discoverJumpRootsWithItems(worker, topology, allocatedIds)).roots;
}

async function fetchNodePowerSignals(
  worker: AnalyzerWorker,
  metric: TreeOptimizeMetric,
  allocSet: ReadonlySet<number>,
): Promise<{
  readonly gainMap: Map<number, number>;
  readonly pruneLossMap: Map<number, number>;
  readonly nodeNameZhMap: Map<number, string>;
}> {
  const gainMap = new Map<number, number>();
  const pruneLossMap = new Map<number, number>();
  const nodeNameZhMap = new Map<number, string>();
  const npStat = resolveNodePowerStatsForMetric(metric)[0] ?? "CombinedDPS";
  const npRes = await worker.call("node_power", { maxDepth: 4, stat: npStat }, 30_000);
  for (const row of readRecordList(npRes, "report")) {
    const nid = readOptionalNumber(row, "id") ?? readOptionalNumber(row, "nodeId");
    const nameZh = readNonBlankString(row, "nameZh");
    if (nid !== undefined && nameZh !== undefined) {
      nodeNameZhMap.set(Math.trunc(nid), nameZh);
    }
    const val =
      readOptionalNumber(row, "power") ??
      readOptionalNumber(row, "dpsPct") ??
      readOptionalNumber(row, "deltaDps");
    if (nid === undefined || val === undefined) {
      continue;
    }
    const intId = Math.trunc(nid);
    if (row.allocated === true || allocSet.has(intId)) {
      pruneLossMap.set(intId, -val);
    } else {
      gainMap.set(intId, val);
    }
  }
  return { gainMap, pruneLossMap, nodeNameZhMap };
}

function handleLiveWeaponSetMode(params: {
  readonly graph: ReturnType<typeof buildTreeGraph>;
  readonly graphNodes: readonly ReturnType<typeof topologyToTreeGraph>["nodes"][number][];
  readonly allocatedIds: readonly number[];
  readonly allocSet: ReadonlySet<number>;
  readonly gainMap: ReadonlyMap<number, number>;
  readonly metric: TreeOptimizeMetric;
  readonly charLevel: number;
  readonly maxPts: number;
  readonly topologySource: DiscoveredTopology["source"];
}): Record<string, unknown> {
  const candidates: WeaponSetCandidateNode[] = [];
  for (const nd of params.graphNodes) {
    if (params.allocSet.has(nd.id) || nd.kind !== "notable" || nd.isAscendancy) {
      continue;
    }
    const gain = params.gainMap.get(nd.id) ?? 0;
    if (gain > 0) {
      candidates.push({
        nodeId: nd.id,
        preferredSet: candidates.length % 2 === 0 ? 1 : 2,
        metricGain: gain,
        metricName: params.metric,
      });
    }
  }
  const plan = planWeaponSetAllocation({
    graph: params.graph,
    sharedNodeIds: params.allocatedIds,
    candidates: candidates.slice(0, 40),
    characterLevel: params.charLevel,
    maxWeaponSetPoints: params.maxPts,
  });
  return {
    ...plan,
    game: GAME_ID,
    mode: "weapon-set",
    topologySource: params.topologySource,
  };
}

export async function handleTreeOptimizeRpc(
  host: DaemonRpcHost,
  params: Readonly<Record<string, unknown>>,
  runAnalyzerOnSlot: <T extends object>(
    host: DaemonRpcHost,
    rawTarget: string | undefined,
    fn: (worker: AnalyzerWorker) => Promise<T>,
  ) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const mode = readNonBlankString(params, "mode") ?? "rank-wheels";
  const target = readNonBlankString(params, "target");
  const metric = normalizeTreeOptimizeMetric(readNonBlankString(params, "metric"));
  const limit = readOptionalNumber(params, "limit") ?? 20;

  return runAnalyzerOnSlot(host, target, async (worker) => {
    const treeState = await inspectAllocatedTree(worker, { includeHealthHints: false });
    const info = await worker.call("get_build_info", {}).catch(() => ({}));
    const charLevel = Math.max(1, Math.min(100, readOptionalNumber(info, "level") ?? 90));
    const topology = await discoverRuntimeTreeTopology(worker, {
      engineDir: host.engineDir,
      treeVersion: treeState.versionStamp.treeVersion,
    });

    let goldPrices: readonly number[] = [];
    try {
      const cat = loadRuneInstillCatalog({
        assetsDir: host.assetsDir,
        env: host.getEnv(),
      });
      goldPrices = cat.goldRespecPrices;
    } catch {
      goldPrices = [];
    }

    const { graph: baseGraph, nodes: baseGraphNodes } = topologyToTreeGraph(topology, goldPrices);
    const allocatedIds = treeState.allocatedNodes;
    const allocSet = new Set<number>(allocatedIds);

    if (mode === "plan") {
      const rec = host.requireLoadedSlot(target);
      const gate = await ensureSlotRedTextGate(rec, worker);
      const { roots: independentRootIds, itemsRes } = await discoverJumpRootsWithItems(
        worker,
        topology,
        allocatedIds,
      );
      const protectedNodeIds = readNumList(params, "protectedNodeIds");
      const plan = await buildTreePlan(worker, {
        metric,
        maxPoints: readOptionalNumber(params, "maxPoints") ?? 12,
        limit: readOptionalNumber(params, "limit") ?? 8,
        maxClusterSize: readOptionalNumber(params, "maxClusterSize"),
        ...(protectedNodeIds.length > 0 ? { protectedNodeIds } : {}),
        engineDir: host.engineDir,
        goldRespecPrices: goldPrices,
        independentRootIds,
        topologyOverride: topology,
        graphOverride: baseGraph,
        treeStateOverride: treeState,
        buildInfoOverride: info,
        itemsOverride: itemsRes,
      });
      return appendRedTextGateWarningIfNeeded(
        rec,
        gate,
        readNonBlankString(params, "red_text_ack"),
        { ...plan },
      );
    }

    if (mode === "rank-wheels" && worker.getCaps().evalNodePaths === true) {
      return rankTreeWheelsLive(worker, {
        metric,
        maxPoints: readOptionalNumber(params, "maxPoints") ?? 12,
        limit,
        engineDir: host.engineDir,
        goldRespecPrices: goldPrices,
        topologyOverride: topology,
        graphOverride: baseGraph,
        treeStateOverride: treeState,
      });
    }

    // Live paths NEVER prefill or mix offline regex heuristics (`scoreStatLinesOffline`).
    const { gainMap, pruneLossMap, nodeNameZhMap } =
      mode === "rank-wheels" || mode === "weapon-set"
        ? await fetchNodePowerSignals(worker, metric, allocSet)
        : {
            gainMap: new Map<number, number>(),
            pruneLossMap: new Map<number, number>(),
            nodeNameZhMap: new Map<number, string>(),
          };

    const needsNameZhMerge =
      nodeNameZhMap.size > 0 &&
      baseGraphNodes.some((nd) => nd.nameZh === undefined && nodeNameZhMap.has(nd.id));
    const graphNodes = needsNameZhMerge
      ? baseGraphNodes.map((nd) => {
          if (nd.nameZh !== undefined) return nd;
          const zh = nodeNameZhMap.get(nd.id);
          return zh !== undefined ? { ...nd, nameZh: zh } : nd;
        })
      : baseGraphNodes;
    const graph = needsNameZhMerge ? buildTreeGraph(graphNodes, goldPrices) : baseGraph;

    if (mode === "rank-wheels") {
      const wheels = rankWheels({
        graph,
        allocatedIds,
        metricName: metric,
        nodeMetricGain: gainMap,
        maxPointsNeeded: readOptionalNumber(params, "maxPoints") ?? 12,
        limit,
      });
      return {
        ok: true,
        game: GAME_ID,
        mode,
        topologySource: topology.source,
        metric,
        allocatedCount: allocatedIds.length,
        wheels,
      };
    }

    if (mode === "prune") {
      const { roots: independentRootIds, itemsRes } = await discoverJumpRootsWithItems(
        worker,
        topology,
        allocatedIds,
      );
      return handleLivePruneMode({
        host,
        worker,
        params,
        target,
        metric,
        limit,
        charLevel,
        topology,
        graph,
        allocatedIds,
        allocSet,
        independentRootIds,
        itemsRes,
        pruneLossMap,
      });
    }

    if (mode === "steiner") {
      const targetNodeIds = readNumList(params, "targetNodeIds");
      if (targetNodeIds.length === 0) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "tree steiner requires non-empty --targets <id1,id2,...>.",
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const independentRootIds = await discoverIndependentJumpRoots(worker, topology, allocatedIds);
      const steiner = steinerShortestPath(graph, allocatedIds, targetNodeIds, independentRootIds);
      return {
        ...steiner,
        game: GAME_ID,
        mode,
        topologySource: topology.source,
      };
    }

    if (mode === "weapon-set") {
      return handleLiveWeaponSetMode({
        graph,
        graphNodes,
        allocatedIds,
        allocSet,
        gainMap,
        metric,
        charLevel,
        maxPts: readOptionalNumber(params, "maxWeaponSetPoints") ?? 24,
        topologySource: topology.source,
      });
    }

    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported tree_optimize mode '${mode}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  });
}
