// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isRecord,
  isTruthyEnv,
  POB2_ENV_KEYS,
  parseCsvTokens,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import {
  findEntwinedRealitiesNativeStats,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";
import { WEAPON_SET_POINTS_CEILING } from "@pob4agents/schema";
import {
  buildTreeGraph,
  type PassiveNodeKind,
  pruneNodes,
  rankWheels,
  scoreStatLinesOffline,
  type TreeGraph,
  type TreeNode,
  validateProtectedNodeIds,
  type WeaponSetCandidateNode,
} from "@pob4agents/solvers";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import {
  slimTreePruneLivePayload,
  slimTreeRankWheelsPayload,
} from "../../../daemon/handlers/tree_display_slim.js";

export function parseIntCsv(raw: string | undefined, flagName: string): number[] {
  if (raw === undefined) {
    return [];
  }
  const tokens = parseCsvTokens(raw);
  if (tokens.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' expects at least one positive integer node ID (got '${echoArg(raw)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const out: number[] = [];
  for (const tok of tokens) {
    if (!/^[1-9]\d*$/.test(tok)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' expects comma-separated positive integer node IDs (invalid token '${echoArg(tok)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const parsed = Number.parseInt(tok, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' node ID '${echoArg(tok)}' exceeds safe integer range.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    out.push(parsed);
  }
  return out;
}

function parseNodeKind(raw: string): PassiveNodeKind {
  const low = raw.trim().toLowerCase();
  if (
    low === "small" ||
    low === "notable" ||
    low === "keystone" ||
    low === "mastery" ||
    low === "jewel" ||
    low === "start" ||
    low === "ascendancy" ||
    low === "ascendancystart"
  ) {
    return low === "ascendancystart" ? "ascendancyStart" : low;
  }
  return "small";
}

export function parseOfflineGraphDoc(rawDoc: unknown): {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly metricGains: ReadonlyMap<number, number>;
  readonly wsCandidates: readonly WeaponSetCandidateNode[];
  readonly weaponSetCount?: 2 | 3 | undefined;
  readonly maxWeaponSetPoints?: number | undefined;
} {
  if (!isRecord(rawDoc) || !Array.isArray(rawDoc.nodes)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Offline --graph-file must be a JSON object with a 'nodes' array.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const nodes: TreeNode[] = [];
  const metricGains = new Map<number, number>();
  for (const rawNode of rawDoc.nodes) {
    if (!isRecord(rawNode)) continue;
    const id = Math.trunc(readNumberOr(rawNode, "id", -1));
    if (id < 0) continue;
    const stats = Array.isArray(rawNode.stats)
      ? rawNode.stats.filter((s): s is string => typeof s === "string")
      : [];
    const neighbors = Array.isArray(rawNode.neighbors)
      ? rawNode.neighbors
          .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
          .map((n) => Math.trunc(n))
      : [];
    const kind = parseNodeKind(readStringOr(rawNode, "kind", "small"));
    const nameZh = readStringOr(rawNode, "nameZh").trim();
    nodes.push({
      id,
      name: readStringOr(rawNode, "name", `Node_${id}`),
      ...(nameZh.length > 0 ? { nameZh } : {}),
      kind,
      isAscendancy: rawNode.isAscendancy === true || kind === "ascendancy",
      isClassStart: rawNode.isClassStart === true || kind === "start",
      isAscendancyStart: rawNode.isAscendancyStart === true || kind === "ascendancyStart",
      isJewelSocket: rawNode.isJewelSocket === true || kind === "jewel",
      groupId: Math.trunc(readNumberOr(rawNode, "groupId", Math.floor(id / 100))),
      stats,
      neighbors,
      disallowWeaponSet: rawNode.disallowWeaponSet === true,
    });
    const explicitGain = rawNode.metricGain;
    if (typeof explicitGain === "number" && Number.isFinite(explicitGain)) {
      metricGains.set(id, explicitGain);
    }
  }
  const goldPrices = Array.isArray(rawDoc.goldRespecPrices)
    ? rawDoc.goldRespecPrices.filter(
        (n): n is number => typeof n === "number" && Number.isFinite(n),
      )
    : [];
  const allocatedIds = Array.isArray(rawDoc.allocatedIds)
    ? rawDoc.allocatedIds
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n))
    : [];

  if (isRecord(rawDoc.metricGains)) {
    for (const [k, v] of Object.entries(rawDoc.metricGains)) {
      const id = Number.parseInt(k, 10);
      if (Number.isInteger(id) && typeof v === "number" && Number.isFinite(v)) {
        metricGains.set(id, v);
      }
    }
  }

  const wsCandidates: WeaponSetCandidateNode[] = [];
  if (Array.isArray(rawDoc.candidates)) {
    for (const c of rawDoc.candidates) {
      if (!isRecord(c)) continue;
      const nodeId = Math.trunc(readNumberOr(c, "nodeId", -1));
      const rawPref = Math.trunc(readNumberOr(c, "preferredSet", 1));
      const pref: 1 | 2 | 3 = rawPref === 3 ? 3 : rawPref === 2 ? 2 : 1;
      const reason = readStringOr(c, "reason").trim();
      if (nodeId >= 0) {
        wsCandidates.push({
          nodeId,
          preferredSet: pref,
          metricGain: readNumberOr(c, "metricGain", 0),
          metricName: readStringOr(c, "metricName", "CombinedDPS"),
          roleTag: readStringOr(c, "roleTag") || undefined,
          ...(reason.length > 0 ? { reason } : {}),
        });
      }
    }
  }

  const rawWsCount =
    typeof rawDoc.weaponSetCount === "number" && Number.isFinite(rawDoc.weaponSetCount)
      ? Math.trunc(rawDoc.weaponSetCount)
      : undefined;
  const weaponSetCount: 2 | 3 | undefined = rawWsCount === 3 ? 3 : rawWsCount === 2 ? 2 : undefined;
  const rawMaxWsPts =
    typeof rawDoc.maxWeaponSetPoints === "number" && Number.isFinite(rawDoc.maxWeaponSetPoints)
      ? Math.max(0, Math.min(WEAPON_SET_POINTS_CEILING, Math.trunc(rawDoc.maxWeaponSetPoints)))
      : undefined;

  const treeVersion = readStringOr(rawDoc, "treeVersion").trim() || undefined;
  const entwinedRadius = resolveEntwinedRealitiesRadius({
    treeVersion,
    previewDisabled: isTruthyEnv(process.env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]),
    nativeStats: findEntwinedRealitiesNativeStats(nodes),
  }).radius;

  return {
    graph: buildTreeGraph(nodes, goldPrices, entwinedRadius),
    allocatedIds,
    metricGains,
    wsCandidates,
    ...(weaponSetCount !== undefined ? { weaponSetCount } : {}),
    ...(rawMaxWsPts !== undefined ? { maxWeaponSetPoints: rawMaxWsPts } : {}),
  };
}

export function buildOfflineRankWheelsPayloads(options: {
  readonly graphFile: string;
  readonly cwd: string;
  readonly metric: string;
  readonly maxPoints: number | undefined;
  readonly explicitLimit: number | undefined;
  readonly full: boolean;
  readonly slimForJson: boolean;
}): {
  readonly jsonPayload: Record<string, unknown>;
  readonly fullPayload: Record<string, unknown>;
} {
  const doc = parseOfflineGraphDoc(parseJsonOrFile(options.graphFile, options.cwd));
  const gainMap = new Map(doc.metricGains);
  for (const nd of doc.graph.nodes.values()) {
    if (!gainMap.has(nd.id)) {
      gainMap.set(nd.id, scoreStatLinesOffline(nd.stats, options.metric));
    }
  }
  const wheels = rankWheels({
    graph: doc.graph,
    allocatedIds: doc.allocatedIds,
    metricName: options.metric,
    nodeMetricGain: gainMap,
    maxPointsNeeded: options.maxPoints,
    limit: options.explicitLimit ?? 20,
  });
  const fullPayload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    mode: "rank-wheels",
    topologySource: "offline_graph_file",
    metric: options.metric,
    allocatedCount: doc.allocatedIds.length,
    wheels,
  };
  const jsonPayload = options.slimForJson
    ? slimTreeRankWheelsPayload(fullPayload, {
        full: options.full,
        hasExplicitLimit: options.explicitLimit !== undefined,
      })
    : fullPayload;
  return { jsonPayload, fullPayload };
}

export function buildOfflinePrunePayloads(options: {
  readonly graphFile: string;
  readonly cwd: string;
  readonly metric: string;
  readonly level: number;
  readonly maxClusterSize: number | undefined;
  readonly explicitLimit: number | undefined;
  readonly protectedNodeIds: readonly number[];
  readonly full: boolean;
  readonly slimForJson: boolean;
}): {
  readonly jsonPayload: Record<string, unknown>;
  readonly fullPayload: Record<string, unknown>;
  readonly allocatedIds: readonly number[];
} {
  const doc = parseOfflineGraphDoc(parseJsonOrFile(options.graphFile, options.cwd));
  const validatedProtect = validateProtectedNodeIds(
    options.protectedNodeIds,
    doc.graph,
    doc.allocatedIds,
  );
  const lossMap = new Map(doc.metricGains);
  for (const nd of doc.graph.nodes.values()) {
    if (!lossMap.has(nd.id)) {
      lossMap.set(nd.id, scoreStatLinesOffline(nd.stats, options.metric));
    }
  }
  const candidates = pruneNodes({
    graph: doc.graph,
    allocatedIds: doc.allocatedIds,
    characterLevel: options.level,
    metricName: options.metric,
    nodeMetricLoss: lossMap,
    protectedNodeIds: new Set(validatedProtect.validIds),
    maxClusterSize: options.maxClusterSize,
    limit: options.explicitLimit ?? 20,
  });
  const fullPayload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    mode: "prune",
    topologySource: "offline_graph_file",
    characterLevel: options.level,
    metric: options.metric,
    candidates,
    ...(validatedProtect.warnings.length > 0 ? { warnings: [...validatedProtect.warnings] } : {}),
  };
  const jsonPayload = options.slimForJson
    ? slimTreePruneLivePayload(fullPayload, {
        full: options.full,
        hasExplicitLimit: options.explicitLimit !== undefined,
      })
    : fullPayload;
  return { jsonPayload, fullPayload, allocatedIds: doc.allocatedIds };
}
