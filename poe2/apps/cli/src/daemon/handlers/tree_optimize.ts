// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  discoverRuntimeTreeTopology,
  findNodesInRadius,
  inspectAllocatedTree,
  inspectEquippedItems,
  JEWEL_RADIUS_SIZES,
  topologyToTreeGraph,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  buildTreeGraph,
  planWeaponSetAllocation,
  pruneNodes,
  rankWheels,
  scoreStatLinesOffline,
  steinerShortestPath,
  type WeaponSetCandidateNode,
} from "@pob4agents/solvers";
import { loadRuneInstillCatalog } from "../../assets/data_loader.js";
import type { DaemonRpcHost } from "../types.js";
import { appendRedTextGateWarningIfNeeded, ensureSlotRedTextGate } from "./red_text_gate.js";

type DiscoveredTopology = Awaited<ReturnType<typeof discoverRuntimeTreeTopology>>;

const FROM_NOTHING_KEYSTONE_RE =
  /passives\s+in\s+radius\s+of\s+([^\r\n]+?)\s+can\s+be\s+allocated/i;
const JEWEL_RADIUS_LINE_RE = /^Radius:\s*([A-Za-z ]+)$/im;

function readNumList(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(Math.trunc(item));
    }
  }
  return out;
}

function readRecordList(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown>[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    if (isRecord(item)) {
      out.push(item);
    }
  }
  return out;
}

const JEWEL_SLOT_NODE_RE = /^Jewel\s+(\d+)$/i;

function resolveFromNothingRadiusOuter(rawText: string): number {
  const m = JEWEL_RADIUS_LINE_RE.exec(rawText);
  const tierKey = (m?.[1] ?? "small").trim().toLowerCase().replace(/\s+/g, "_");
  const entry = ownValue(JEWEL_RADIUS_SIZES, tierKey);
  return entry !== undefined ? entry.outer : (JEWEL_RADIUS_SIZES.small?.outer ?? 1200);
}

export async function discoverIndependentJumpRoots(
  worker: AnalyzerWorker,
  topology: DiscoveredTopology,
  allocatedIds: readonly number[],
): Promise<Set<number>> {
  const roots = new Set<number>();
  if (topology.keystones.length === 0) {
    return roots;
  }
  let itemsRes: Awaited<ReturnType<typeof inspectEquippedItems>>;
  try {
    itemsRes = await inspectEquippedItems(worker, { includeRaw: true });
  } catch {
    return roots;
  }
  const allocSet = new Set<number>(allocatedIds);
  const equippedIds = new Set<number>();
  for (const sl of itemsRes.slots) {
    if (sl.inactive === true) {
      continue;
    }
    const rawNodeId = readOptionalNumber(sl, "nodeId");
    const slotName = readStringOr(sl, "name");
    const nameMatch = JEWEL_SLOT_NODE_RE.exec(slotName);
    const socketNodeId =
      rawNodeId !== undefined && rawNodeId > 0
        ? Math.trunc(rawNodeId)
        : nameMatch?.[1] !== undefined
          ? Number.parseInt(nameMatch[1], 10)
          : null;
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
    const outerRadius = resolveFromNothingRadiusOuter(raw);
    for (const nd of findNodesInRadius(topology, keystone.x, keystone.y, outerRadius)) {
      if (allocSet.has(nd.nodeId)) {
        roots.add(nd.nodeId);
      }
    }
  }
  return roots;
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
  const metric = readNonBlankString(params, "metric") ?? "CombinedDPS";
  const limit = readOptionalNumber(params, "limit") ?? 20;

  return runAnalyzerOnSlot(host, target, async (worker) => {
    const treeState = await inspectAllocatedTree(worker);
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

    const gainMap = new Map<number, number>();
    const pruneLossMap = new Map<number, number>();
    const nodeNameZhMap = new Map<number, string>();
    for (const nd of baseGraphNodes) {
      const offlineScore = scoreStatLinesOffline(nd.stats, metric);
      gainMap.set(nd.id, offlineScore);
      pruneLossMap.set(nd.id, offlineScore);
    }
    try {
      const npRes = await worker.call("node_power", { maxDepth: 4 }, 30_000);
      for (const row of readRecordList(npRes, "report")) {
        const nid = readOptionalNumber(row, "id") ?? readOptionalNumber(row, "nodeId");
        const nameZh = readNonBlankString(row, "nameZh");
        if (nid !== undefined && nameZh !== undefined) {
          nodeNameZhMap.set(Math.trunc(nid), nameZh);
        }
        const val =
          readOptionalNumber(row, "dpsPct") ??
          readOptionalNumber(row, "power") ??
          readOptionalNumber(row, "deltaDps");
        if (nid === undefined || val === undefined) {
          continue;
        }
        const intId = Math.trunc(nid);
        const isAllocated = row.allocated === true || allocSet.has(intId);
        if (isAllocated) {
          // PoB2 node_power reports (afterRemove - baseline) for allocated nodes,
          // so removing a core node yields negative power (e.g. -23906) => positive metricLoss (+23906).
          pruneLossMap.set(intId, -val);
        } else {
          gainMap.set(intId, val);
        }
      }
    } catch {
      // Offline stat heuristic fallback already populated.
    }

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
      const rec = host.requireLoadedSlot(target);
      const gate = await ensureSlotRedTextGate(rec, worker);
      const protectedIds = new Set(readNumList(params, "protectedNodeIds"));
      const independentRootIds = await discoverIndependentJumpRoots(worker, topology, allocatedIds);
      const candidates = pruneNodes({
        graph,
        allocatedIds,
        characterLevel: charLevel,
        metricName: metric,
        nodeMetricLoss: pruneLossMap,
        protectedNodeIds: protectedIds,
        independentRootIds,
        maxClusterSize: readOptionalNumber(params, "maxClusterSize") ?? 6,
        limit,
      });
      return appendRedTextGateWarningIfNeeded(
        rec,
        gate,
        readNonBlankString(params, "red_text_ack"),
        {
          ok: true,
          game: GAME_ID,
          mode,
          topologySource: topology.source,
          characterLevel: charLevel,
          metric,
          candidates,
        },
      );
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
      const steiner = steinerShortestPath(graph, allocatedIds, targetNodeIds);
      return {
        ...steiner,
        game: GAME_ID,
        mode,
        topologySource: topology.source,
      };
    }

    if (mode === "weapon-set") {
      const maxPts = readOptionalNumber(params, "maxWeaponSetPoints") ?? 24;
      const candidates: WeaponSetCandidateNode[] = [];
      for (const nd of graphNodes) {
        if (allocSet.has(nd.id) || nd.kind !== "notable" || nd.isAscendancy) {
          continue;
        }
        const gain = gainMap.get(nd.id) ?? 0;
        if (gain > 0) {
          candidates.push({
            nodeId: nd.id,
            preferredSet: candidates.length % 2 === 0 ? 1 : 2,
            metricGain: gain,
            metricName: metric,
          });
        }
      }
      const plan = planWeaponSetAllocation({
        graph,
        sharedNodeIds: allocatedIds,
        candidates: candidates.slice(0, 40),
        characterLevel: charLevel,
        maxWeaponSetPoints: maxPts,
      });
      return {
        ...plan,
        game: GAME_ID,
        mode,
        topologySource: topology.source,
      };
    }

    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported tree_optimize mode '${mode}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  });
}
