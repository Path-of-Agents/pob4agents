// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  appendRedTextGateWarningIfNeeded,
  buildTreePlan,
  collectLockedTopologyNodeIds,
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
  buildUnlockContextFromInfo,
  EXIT_CODES,
  GAME_ID,
  type NodeUnlockContext,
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
import { handleTreeWeaponSetClearRpc } from "./tree_weapon_set_clear.js";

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
  lockedNodeIds?: ReadonlySet<number>,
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
    for (const nd of findNodesInRadius(
      topology,
      keystone.x,
      keystone.y,
      outerRadius,
      0,
      lockedNodeIds,
    )) {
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
  lockedNodeIds?: ReadonlySet<number>,
): Promise<Set<number>> {
  if (topology.keystones.length === 0) {
    return new Set<number>();
  }
  return (await discoverJumpRootsWithItems(worker, topology, allocatedIds, lockedNodeIds)).roots;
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
  readonly lockedNodeIds: ReadonlySet<number>;
  readonly unlockContext: NodeUnlockContext;
  readonly gainMap: ReadonlyMap<number, number>;
  readonly metric: TreeOptimizeMetric;
  readonly charLevel: number;
  readonly maxPts: number;
  readonly topologySource: DiscoveredTopology["source"];
}): Record<string, unknown> {
  const candidates: WeaponSetCandidateNode[] = [];
  for (const nd of params.graphNodes) {
    if (
      params.allocSet.has(nd.id) ||
      params.lockedNodeIds.has(nd.id) ||
      nd.kind !== "notable" ||
      nd.isAscendancy
    ) {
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
    unlockContext: params.unlockContext,
  });
  return {
    ...plan,
    game: GAME_ID,
    mode: "weapon-set",
    topologySource: params.topologySource,
  };
}

async function dispatchSecondaryTreeOptimizeMode(ctx: {
  readonly host: DaemonRpcHost;
  readonly worker: AnalyzerWorker;
  readonly params: Readonly<Record<string, unknown>>;
  readonly mode: string;
  readonly target: string | undefined;
  readonly metric: TreeOptimizeMetric;
  readonly limit: number;
  readonly charLevel: number;
  readonly topology: DiscoveredTopology;
  readonly goldPrices: readonly number[];
  readonly baseGraph: ReturnType<typeof buildTreeGraph>;
  readonly baseGraphNodes: readonly ReturnType<typeof topologyToTreeGraph>["nodes"][number][];
  readonly allocatedIds: readonly number[];
  readonly allocSet: ReadonlySet<number>;
  readonly unlockContext: NodeUnlockContext;
  readonly lockedNodeIds: ReadonlySet<number>;
}): Promise<Record<string, unknown>> {
  const { gainMap, pruneLossMap, nodeNameZhMap } =
    ctx.mode === "rank-wheels" || ctx.mode === "weapon-set"
      ? await fetchNodePowerSignals(ctx.worker, ctx.metric, ctx.allocSet)
      : {
          gainMap: new Map<number, number>(),
          pruneLossMap: new Map<number, number>(),
          nodeNameZhMap: new Map<number, string>(),
        };

  const needsNameZhMerge =
    nodeNameZhMap.size > 0 &&
    ctx.baseGraphNodes.some((nd) => nd.nameZh === undefined && nodeNameZhMap.has(nd.id));
  const graphNodes = needsNameZhMerge
    ? ctx.baseGraphNodes.map((nd) => {
        if (nd.nameZh !== undefined) return nd;
        const zh = nodeNameZhMap.get(nd.id);
        return zh !== undefined ? { ...nd, nameZh: zh } : nd;
      })
    : ctx.baseGraphNodes;
  const graph = needsNameZhMerge ? buildTreeGraph(graphNodes, ctx.goldPrices) : ctx.baseGraph;

  if (ctx.mode === "rank-wheels") {
    const wheels = rankWheels({
      graph,
      allocatedIds: ctx.allocatedIds,
      metricName: ctx.metric,
      nodeMetricGain: gainMap,
      maxPointsNeeded: readOptionalNumber(ctx.params, "maxPoints") ?? 12,
      limit: ctx.limit,
      unlockContext: ctx.unlockContext,
    });
    return {
      ok: true,
      game: GAME_ID,
      mode: ctx.mode,
      topologySource: ctx.topology.source,
      metric: ctx.metric,
      allocatedCount: ctx.allocatedIds.length,
      wheels,
    };
  }

  if (ctx.mode === "prune") {
    const { roots: independentRootIds, itemsRes } = await discoverJumpRootsWithItems(
      ctx.worker,
      ctx.topology,
      ctx.allocatedIds,
      ctx.lockedNodeIds,
    );
    return handleLivePruneMode({
      host: ctx.host,
      worker: ctx.worker,
      params: ctx.params,
      target: ctx.target,
      metric: ctx.metric,
      limit: ctx.limit,
      charLevel: ctx.charLevel,
      topology: ctx.topology,
      graph,
      allocatedIds: ctx.allocatedIds,
      allocSet: ctx.allocSet,
      independentRootIds,
      itemsRes,
      pruneLossMap,
    });
  }

  if (ctx.mode === "steiner") {
    const targetNodeIds = readNumList(ctx.params, "targetNodeIds");
    if (targetNodeIds.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "tree steiner requires non-empty --targets <id1,id2,...>.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const independentRootIds = await discoverIndependentJumpRoots(
      ctx.worker,
      ctx.topology,
      ctx.allocatedIds,
      ctx.lockedNodeIds,
    );
    const steiner = steinerShortestPath(
      graph,
      ctx.allocatedIds,
      targetNodeIds,
      independentRootIds,
      ctx.unlockContext,
    );
    return {
      ...steiner,
      game: GAME_ID,
      mode: ctx.mode,
      topologySource: ctx.topology.source,
    };
  }

  if (ctx.mode === "weapon-set") {
    return handleLiveWeaponSetMode({
      graph,
      graphNodes,
      allocatedIds: ctx.allocatedIds,
      allocSet: ctx.allocSet,
      lockedNodeIds: ctx.lockedNodeIds,
      unlockContext: ctx.unlockContext,
      gainMap,
      metric: ctx.metric,
      charLevel: ctx.charLevel,
      maxPts: readOptionalNumber(ctx.params, "maxWeaponSetPoints") ?? 24,
      topologySource: ctx.topology.source,
    });
  }

  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported tree_optimize mode '${ctx.mode}'.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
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
  if (mode === "weapon-set-clear") {
    return handleTreeWeaponSetClearRpc(host, params);
  }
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
    const unlockContext = buildUnlockContextFromInfo({
      buildInfo: info,
      treeState: {
        ...(treeState.variantOverrides !== undefined
          ? { variantOverrides: treeState.variantOverrides }
          : {}),
      },
      ascendancyName: treeState.ascendClassName,
      ascendancyInternalId: treeState.ascendClassInternalId,
      allocatedNodeIds: allocSet,
    });
    const lockedNodeIds = collectLockedTopologyNodeIds(topology, unlockContext);

    if (mode === "plan") {
      const rec = host.requireLoadedSlot(target);
      const gate = await ensureSlotRedTextGate(rec, worker);
      const { roots: independentRootIds, itemsRes } = await discoverJumpRootsWithItems(
        worker,
        topology,
        allocatedIds,
        lockedNodeIds,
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

    return dispatchSecondaryTreeOptimizeMode({
      host,
      worker,
      params,
      mode,
      target,
      metric,
      limit,
      charLevel,
      topology,
      goldPrices,
      baseGraph,
      baseGraphNodes,
      allocatedIds,
      allocSet,
      unlockContext,
      lockedNodeIds,
    });
  });
}
