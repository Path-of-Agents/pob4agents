// SPDX-License-Identifier: GPL-3.0-only
import {
  type AllocatedTreeResult,
  type AnalyzerWorker,
  buildTreePlan,
  collectLockedTopologyNodeIds,
  discoverRuntimeTreeTopology,
  type EquippedItemsResult,
  enforceSlotRedTextGate,
  ensureSlotRedTextGate,
  extractJewelSlotNodeId,
  findNodesInRadius,
  inspectAllocatedTree,
  inspectEquippedItems,
  normalizeJewelRadiusTierKey,
  normalizeTreeOptimizeMetric,
  type RedTextGateDecision,
  rankTreeWheelsLive,
  resolveJewelRadius,
  resolveNodePowerStatsForMetric,
  stampRedTextGateDecision,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  nonBlankString,
  readNonBlankString,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { buildUnlockContextFromInfo, type NodeUnlockContext } from "@pob4agents/game-data";
import {
  type DaemonRpcParsedParams,
  MAX_CHARACTER_LEVEL,
  type TreeOptimizeMetric,
} from "@pob4agents/schema";
import { buildTreeGraph, rankWheels, steinerShortestPath } from "@pob4agents/solvers";
import { loadRuneInstillCatalog } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";
import { slimTreePlanPayload, slimTreeRankWheelsPayload } from "./tree_display_slim.js";
import { handleLivePruneMode, readRecordList } from "./tree_prune_live.js";
import { handleTreeWeaponSetClearRpc } from "./tree_weapon_set_clear.js";
import { handleLiveWeaponSetMode } from "./tree_weapon_set_live.js";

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
  maxDepth = 4,
): Promise<{
  readonly gainMap: Map<number, number>;
  readonly pruneLossMap: Map<number, number>;
  readonly nodeNameZhMap: Map<number, string>;
}> {
  const gainMap = new Map<number, number>();
  const pruneLossMap = new Map<number, number>();
  const nodeNameZhMap = new Map<number, string>();
  const npStat = resolveNodePowerStatsForMetric(metric)[0] ?? "CombinedDPS";
  const depthParam = worker.getCaps().nodePowerKernel === true ? { maxDepth } : {};
  const npRes = await worker.call("node_power", { stat: npStat, ...depthParam }, 30_000);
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

async function dispatchSecondaryTreeOptimizeMode(ctx: {
  readonly host: DaemonRpcHost;
  readonly worker: AnalyzerWorker;
  readonly treeState: AllocatedTreeResult;
  readonly params: Readonly<DaemonRpcParsedParams<"tree_optimize">>;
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
  readonly gateDecision: RedTextGateDecision | undefined;
}): Promise<Record<string, unknown>> {
  const needsLegacyNodePower =
    ctx.mode === "rank-wheels" ||
    (ctx.mode === "weapon-set" && ctx.worker.getCaps().evalUnallocatedNotables !== true);
  const { gainMap, pruneLossMap, nodeNameZhMap } = needsLegacyNodePower
    ? await fetchNodePowerSignals(
        ctx.worker,
        ctx.metric,
        ctx.allocSet,
        ctx.mode === "weapon-set" ? 0 : 4,
      )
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
  const graph = needsNameZhMerge
    ? buildTreeGraph(graphNodes, ctx.goldPrices, ctx.baseGraph.entwinedRealitiesRadius)
    : ctx.baseGraph;

  if (ctx.mode === "rank-wheels") {
    const wheels = rankWheels({
      graph,
      allocatedIds: ctx.allocatedIds,
      metricName: ctx.metric,
      nodeMetricGain: gainMap,
      maxPointsNeeded: ctx.params.maxPoints ?? 12,
      limit: ctx.limit,
      unlockContext: ctx.unlockContext,
    });
    const out: Record<string, unknown> = {
      ok: true,
      game: GAME_ID,
      mode: ctx.mode,
      topologySource: ctx.topology.source,
      metric: ctx.metric,
      allocatedCount: ctx.allocatedIds.length,
      wheels,
    };
    const stamped =
      ctx.gateDecision !== undefined ? stampRedTextGateDecision(out, ctx.gateDecision) : out;
    return slimTreeRankWheelsPayload(stamped, {
      full: ctx.params.full === true,
      hasExplicitLimit: ctx.params.limit !== undefined && ctx.params.limit !== null,
    });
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
      treeState: ctx.treeState,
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
      gateDecision: ctx.gateDecision,
    });
  }

  if (ctx.mode === "steiner") {
    const targetNodeIds = ctx.params.targetNodeIds ?? [];
    if (targetNodeIds.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "tree steiner requires non-empty --targets <id1,id2,...>.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const forbidNodeIds = ctx.params.forbidNodeIds ?? [];
    const weaponSetEligibleOnly = ctx.params.weaponSetEligibleOnly === true;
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
      {
        ...(forbidNodeIds.length > 0 ? { forbidNodeIds: new Set<number>(forbidNodeIds) } : {}),
        ...(weaponSetEligibleOnly ? { weaponSetEligibleOnly: true } : {}),
      },
    );
    return {
      ...steiner,
      game: GAME_ID,
      mode: ctx.mode,
      topologySource: ctx.topology.source,
    };
  }

  if (ctx.mode === "weapon-set") {
    const wsOut = await handleLiveWeaponSetMode({
      worker: ctx.worker,
      treeState: ctx.treeState,
      graph,
      graphNodes,
      allocatedIds: ctx.allocatedIds,
      allocSet: ctx.allocSet,
      lockedNodeIds: ctx.lockedNodeIds,
      unlockContext: ctx.unlockContext,
      gainMap,
      fetchFallbackGainMap: async () =>
        (await fetchNodePowerSignals(ctx.worker, ctx.metric, ctx.allocSet, 0)).gainMap,
      metric: ctx.metric,
      charLevel: ctx.charLevel,
      explicitMaxPts: ctx.params.maxWeaponSetPoints ?? undefined,
      topologySource: ctx.topology.source,
    });
    return ctx.gateDecision !== undefined
      ? stampRedTextGateDecision(wsOut, ctx.gateDecision)
      : wsOut;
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
  params: Readonly<DaemonRpcParsedParams<"tree_optimize">>,
  runAnalyzerOnSlot: <T extends object>(
    host: DaemonRpcHost,
    rawTarget: string | undefined,
    fn: (worker: AnalyzerWorker) => Promise<T>,
  ) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const mode = params.mode ?? "rank-wheels";
  if (mode === "weapon-set-clear") {
    return handleTreeWeaponSetClearRpc(host, params);
  }
  const target = nonBlankString(params.target);
  const metric = normalizeTreeOptimizeMetric(params.metric ?? undefined);
  const limit = params.limit ?? 20;
  const isGatedMode =
    mode === "plan" || mode === "rank-wheels" || mode === "prune" || mode === "weapon-set";

  return runAnalyzerOnSlot(host, target, async (worker) => {
    let gateDecision: RedTextGateDecision | undefined;
    if (isGatedMode) {
      const rec = host.requireLoadedSlot(target);
      const gate = await ensureSlotRedTextGate(rec, worker);
      gateDecision = enforceSlotRedTextGate(rec, gate, {
        ack: nonBlankString(params.red_text_ack),
        autonomous: params.autonomous === true,
      });
    }
    const treeState = await inspectAllocatedTree(worker, { includeHealthHints: false });
    const info = await worker.call("get_build_info", {}).catch(() => ({}));
    const charLevel = Math.max(
      1,
      Math.min(MAX_CHARACTER_LEVEL, readOptionalNumber(info, "level") ?? 90),
    );
    const topology = await discoverRuntimeTreeTopology(worker, {
      engineDir: host.engineDir,
      treeVersion: treeState.versionStamp.treeVersion,
      className: treeState.className,
      ascendClassName: treeState.ascendClassName,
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

    const { graph: baseGraph, nodes: baseGraphNodes } = topologyToTreeGraph(topology, goldPrices, {
      className: treeState.className,
      ascendClassName: treeState.ascendClassName,
    });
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
      const { roots: independentRootIds, itemsRes } = await discoverJumpRootsWithItems(
        worker,
        topology,
        allocatedIds,
        lockedNodeIds,
      );
      const protectedNodeIds = params.protectedNodeIds ?? [];
      const plan = await buildTreePlan(worker, {
        metric,
        maxPoints: params.maxPoints ?? 12,
        limit: params.limit ?? 8,
        maxClusterSize: params.maxClusterSize ?? undefined,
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
      const stampedPlan =
        gateDecision !== undefined
          ? stampRedTextGateDecision({ ...plan }, gateDecision)
          : { ...plan };
      return slimTreePlanPayload(stampedPlan, {
        full: params.full === true,
        hasExplicitLimit: params.limit !== undefined && params.limit !== null,
      });
    }

    if (mode === "rank-wheels" && worker.getCaps().evalNodePaths === true) {
      const ranked = await rankTreeWheelsLive(worker, {
        metric,
        maxPoints: params.maxPoints ?? 12,
        limit,
        engineDir: host.engineDir,
        goldRespecPrices: goldPrices,
        topologyOverride: topology,
        graphOverride: baseGraph,
        treeStateOverride: treeState,
      });
      const stampedWheels =
        gateDecision !== undefined
          ? stampRedTextGateDecision({ ...ranked }, gateDecision)
          : { ...ranked };
      return slimTreeRankWheelsPayload(stampedWheels, {
        full: params.full === true,
        hasExplicitLimit: params.limit !== undefined && params.limit !== null,
      });
    }

    return dispatchSecondaryTreeOptimizeMode({
      host,
      worker,
      treeState,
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
      gateDecision,
    });
  });
}
