// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isRecord,
  parseCsvTokens,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import {
  buildTreeGraph,
  type PassiveNodeKind,
  planWeaponSetAllocation,
  pruneNodes,
  rankWheels,
  scoreStatLinesOffline,
  steinerShortestPath,
  type TreeGraph,
  type TreeNode,
  type WeaponSetCandidateNode,
} from "@pob4agents/solvers";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import {
  parseTrade2CurrencyFlag,
  parseTrade2RealmFlag,
  resolveDefaultLeagueForRealm,
} from "../trade/helpers.js";
import {
  formatTreeInspectMarkdown,
  formatTreePruneMarkdown,
  formatTreeRankWheelsMarkdown,
} from "./tree_format.js";
import { formatJewelRadarTradeMarkdown, runJewelRadarTradeSearch } from "./tree_jewel_trade.js";

function parseIntCsv(raw: string | undefined, flagName: string): number[] {
  const tokens = parseCsvTokens(raw);
  const out: number[] = [];
  for (const tok of tokens) {
    if (!/^\d+$/.test(tok)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' expects comma-separated node IDs (invalid token '${echoArg(tok)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    out.push(Number.parseInt(tok, 10));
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

function parseOfflineGraphDoc(rawDoc: unknown): {
  readonly graph: TreeGraph;
  readonly allocatedIds: readonly number[];
  readonly metricGains: ReadonlyMap<number, number>;
  readonly wsCandidates: readonly WeaponSetCandidateNode[];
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
      const pref = readNumberOr(c, "preferredSet", 1) === 2 ? 2 : 1;
      if (nodeId >= 0) {
        wsCandidates.push({
          nodeId,
          preferredSet: pref,
          metricGain: readNumberOr(c, "metricGain", 0),
          metricName: readStringOr(c, "metricName", "CombinedDPS"),
          roleTag: readStringOr(c, "roleTag") || undefined,
        });
      }
    }
  }

  return {
    graph: buildTreeGraph(nodes, goldPrices),
    allocatedIds,
    metricGains,
    wsCandidates,
  };
}

async function handleTreeInspect(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(args, { strings: ["--target", "--slot"] }, "tree inspect");
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree",
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatTreeInspectMarkdown(res, resolveDisplayLang(ctx)));
}

async function handleTreeRankWheels(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: ["--target", "--slot", "--metric", "--max-points", "--limit", "--graph-file"],
    },
    "tree rank-wheels",
  );
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const maxPoints = parseIntFlag(parsed.strings.get("--max-points"), "--max-points", {
    min: 1,
    max: 50,
    fallback: 12,
  });
  const limit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 100,
    fallback: 20,
  });
  const graphFile = parsed.strings.get("--graph-file");

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const gainMap = new Map(doc.metricGains);
    for (const nd of doc.graph.nodes.values()) {
      if (!gainMap.has(nd.id)) {
        gainMap.set(nd.id, scoreStatLinesOffline(nd.stats, metric));
      }
    }
    const wheels = rankWheels({
      graph: doc.graph,
      allocatedIds: doc.allocatedIds,
      metricName: metric,
      nodeMetricGain: gainMap,
      maxPointsNeeded: maxPoints,
      limit,
    });
    const payload = {
      ok: true,
      game: GAME_ID,
      mode: "rank-wheels",
      topologySource: "offline_graph_file",
      metric,
      allocatedCount: doc.allocatedIds.length,
      wheels,
    };
    return emitCommandOutput(
      ctx,
      payload,
      formatTreeRankWheelsMarkdown(payload, metric, resolveDisplayLang(ctx)),
    );
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    { mode: "rank-wheels", target, metric, maxPoints, limit },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatTreeRankWheelsMarkdown(res, metric, resolveDisplayLang(ctx)),
  );
}

async function handleTreePrune(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--target",
        "--slot",
        "--metric",
        "--level",
        "--max-cluster",
        "--protect",
        "--limit",
        "--graph-file",
      ],
    },
    "tree prune",
  );
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const level =
    parseIntFlag(parsed.strings.get("--level"), "--level", { min: 1, max: 100, fallback: 90 }) ??
    90;
  const maxClusterSize = parseIntFlag(parsed.strings.get("--max-cluster"), "--max-cluster", {
    min: 1,
    max: 30,
    fallback: 6,
  });
  const limit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 100,
    fallback: 20,
  });
  const protectedNodeIds = parseIntCsv(parsed.strings.get("--protect"), "--protect");
  const graphFile = parsed.strings.get("--graph-file");

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const lossMap = new Map(doc.metricGains);
    for (const nd of doc.graph.nodes.values()) {
      if (!lossMap.has(nd.id)) {
        lossMap.set(nd.id, scoreStatLinesOffline(nd.stats, metric));
      }
    }
    const candidates = pruneNodes({
      graph: doc.graph,
      allocatedIds: doc.allocatedIds,
      characterLevel: level,
      metricName: metric,
      nodeMetricLoss: lossMap,
      protectedNodeIds: new Set(protectedNodeIds),
      maxClusterSize,
      limit,
    });
    const payload = {
      ok: true,
      game: GAME_ID,
      mode: "prune",
      topologySource: "offline_graph_file",
      characterLevel: level,
      metric,
      candidates,
    };
    return emitCommandOutput(
      ctx,
      payload,
      `### PoE2 Tree Prune Candidates (${metric}, ${candidates.length} candidate(s))`,
    );
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "prune",
      target,
      metric,
      maxClusterSize,
      protectedNodeIds,
      limit,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatTreePruneMarkdown(res, metric, resolveDisplayLang(ctx)));
}

async function handleTreeSteiner(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    { positionals: 1, strings: ["--target", "--slot", "--targets", "--allocated", "--graph-file"] },
    "tree steiner",
  );
  const targetNodeIds = parseIntCsv(
    parsed.strings.get("--targets") ?? parsed.positionals[0],
    "--targets",
  );
  if (targetNodeIds.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree steiner requires --targets <id1,id2,...>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const graphFile = parsed.strings.get("--graph-file");

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const overrideAlloc = parseIntCsv(parsed.strings.get("--allocated"), "--allocated");
    const alloc = overrideAlloc.length > 0 ? overrideAlloc : doc.allocatedIds;
    const steiner = steinerShortestPath(doc.graph, alloc, targetNodeIds);
    const payload = {
      ...steiner,
      game: GAME_ID,
      mode: "steiner",
      topologySource: "offline_graph_file",
    };
    return emitCommandOutput(
      ctx,
      payload,
      `### PoE2 Steiner Tree Path (${steiner.algorithm}): +${steiner.totalPoints} pts -> [${steiner.addedNodeIds.join(", ")}]`,
    );
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    { mode: "steiner", target, targetNodeIds },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    `### PoE2 Steiner Tree Path: +${readNumberOr(res, "totalPoints", 0)} pts`,
  );
}

async function handleTreeWeaponSet(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: ["--target", "--slot", "--max-points", "--level", "--metric", "--graph-file"],
    },
    "tree weapon-set",
  );
  const maxWeaponSetPoints =
    parseIntFlag(parsed.strings.get("--max-points"), "--max-points", {
      min: 0,
      max: 24,
      fallback: 24,
    }) ?? 24;
  const level =
    parseIntFlag(parsed.strings.get("--level"), "--level", { min: 1, max: 100, fallback: 90 }) ??
    90;
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const graphFile = parsed.strings.get("--graph-file");

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const plan = planWeaponSetAllocation({
      graph: doc.graph,
      sharedNodeIds: doc.allocatedIds,
      candidates: doc.wsCandidates,
      characterLevel: level,
      maxWeaponSetPoints,
    });
    const payload = {
      ...plan,
      game: GAME_ID,
      mode: "weapon-set",
      topologySource: "offline_graph_file",
    };
    return emitCommandOutput(
      ctx,
      payload,
      `### PoE2 WS1/WS2 24-pt Plan: WS1=${plan.ws1PointsUsed}/${plan.maxWeaponSetPoints}, WS2=${plan.ws2PointsUsed}/${plan.maxWeaponSetPoints}, respec=${plan.respecGoldCost} Gold`,
    );
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    { mode: "weapon-set", target, maxWeaponSetPoints, metric },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    `### PoE2 WS1/WS2 24-pt Plan: WS1=${readNumberOr(res, "ws1PointsUsed", 0)}/${maxWeaponSetPoints}, WS2=${readNumberOr(res, "ws2PointsUsed", 0)}/${maxWeaponSetPoints}`,
  );
}

async function handleTreeJewelRadar(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--include-timeless", "--trade"],
      strings: [
        "--target",
        "--slot",
        "--families",
        "--radius",
        "--top-stage2",
        "--main-skill",
        "--realm",
        "--league",
        "--budget",
        "--currency",
        "--fetch",
        "--meta-dir",
      ],
    },
    "tree jewel-radar",
  );
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const families = parseCsvTokens(parsed.strings.get("--families"));
  const topStage2 = parseIntFlag(parsed.strings.get("--top-stage2"), "--top-stage2", {
    min: 1,
    max: 50,
    fallback: 12,
  });

  const res = await callDaemon(
    "tree_jewel_radar",
    {
      target,
      ...(families.length > 0 ? { families } : {}),
      ...(parsed.strings.get("--radius") !== undefined
        ? { radiusTier: parsed.strings.get("--radius") }
        : {}),
      topStage2,
      includeTimelessQuery: parsed.booleans.get("--include-timeless") === true,
      ...(parsed.strings.get("--main-skill") !== undefined
        ? { mainSkillName: parsed.strings.get("--main-skill") }
        : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  const cands = Array.isArray(res.candidates) ? res.candidates : [];
  const hotspots = Array.isArray(res.overlapHotspots)
    ? res.overlapHotspots.filter((h): h is Record<string, unknown> => isRecord(h))
    : [];
  const hotspotSummary = hotspots
    .map((h) => {
      const socks = Array.isArray(h.socketNodeIds) ? h.socketNodeIds.join("+") : "";
      return `${readNumberOr(h, "overlapCount", 0)}x[${socks}](notables=${readNumberOr(h, "allocatedNotableCount", 0)})`;
    })
    .join("; ");
  const mdLines = [
    `### PoE2 Dynamic Special Jewel Radar (sockets=${readNumberOr(res, "discoveredSocketCount", 0)}, source=${readStringOr(res, "topologySource", "bridge_runtime")})`,
    `- Candidates: ${cands.length} (Stage 2 evaluated: ${readNumberOr(res, "stage2EvaluatedCount", 0)})`,
    ...(hotspotSummary.length > 0
      ? [`- Overlap hotspots (Top ${hotspots.length}): ${hotspotSummary}`]
      : []),
    `- ${readStringOr(res, "r01Disclosure", "")}`,
  ];

  let payload: Record<string, unknown> = { ...res };
  if (parsed.booleans.get("--trade") === true) {
    const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
    const metaDir = parsed.strings.get("--meta-dir");
    const league = resolveDefaultLeagueForRealm(
      ctx,
      realm,
      parsed.strings.get("--league"),
      metaDir,
    );
    const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
    const currency = parseTrade2CurrencyFlag(parsed.strings.get("--currency"));
    const fetchLimit = parseIntFlag(parsed.strings.get("--fetch"), "--fetch", {
      min: 0,
      max: 50,
      fallback: 10,
    });
    const tradeAtt = await runJewelRadarTradeSearch(ctx, res, {
      realm,
      league,
      budget,
      currency,
      fetchLimit,
      metaDir,
    });
    const baseWarnings = Array.isArray(res.warnings)
      ? res.warnings.filter((w): w is string => typeof w === "string")
      : [];
    payload = {
      ...res,
      trade: {
        ...tradeAtt.report,
        statusOption: tradeAtt.statusOption,
        cxSource: tradeAtt.cxSource,
      },
      warnings: [...baseWarnings, ...tradeAtt.warnings],
    };
    mdLines.push(...formatJewelRadarTradeMarkdown(tradeAtt));
  }

  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}

async function handleTreeGroup(ctx: CliCommandContext): Promise<number> {
  const first = ctx.subArgs[0];
  if (first === undefined || first.startsWith("-")) {
    return handleTreeInspect(ctx, ctx.subArgs);
  }
  const rest = ctx.subArgs.slice(1);
  switch (first) {
    case "inspect":
      return handleTreeInspect(ctx, rest);
    case "rank-wheels":
      return handleTreeRankWheels(ctx, rest);
    case "prune":
      return handleTreePrune(ctx, rest);
    case "steiner":
      return handleTreeSteiner(ctx, rest);
    case "weapon-set":
      return handleTreeWeaponSet(ctx, rest);
    case "jewel-radar":
      return handleTreeJewelRadar(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown tree subcommand '${echoArg(first)}'. Expected one of: inspect, rank-wheels, prune, steiner, weapon-set, jewel-radar.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerTreeCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "tree",
    summary:
      "Inspect allocated passive tree, rank wheels, prune nodes, solve Steiner paths, plan 24-pt WS1/WS2, and run Special Jewel Radar.",
    usage: "[inspect|rank-wheels|prune|steiner|weapon-set|jewel-radar] [options]",
    subcommands: [
      {
        name: "inspect",
        usage: "[--target main|compare]",
        summary: "Inspect allocated PoE2 passive tree nodes, overrides, and weapon-set state.",
      },
      {
        name: "rank-wheels",
        usage: "[--target main] [--metric CombinedDPS] [--max-points 12] [--graph-file <json>]",
        summary: "Rank reachable unallocated passive wheels by gain-per-point (#29).",
      },
      {
        name: "prune",
        usage: "[--target main] [--metric CombinedDPS] [--max-cluster 6] [--protect <ids>]",
        summary: "Identify lowest-loss prunable passive clusters with Gold respec cost (#29).",
      },
      {
        name: "steiner",
        usage: "--targets <id1,id2,...> [--target main] [--graph-file <json>]",
        summary: "Solve shortest Steiner tree path connecting target passive nodes (#29).",
      },
      {
        name: "weapon-set",
        usage: "[--target main] [--max-points 24] [--level 90] [--graph-file <json>]",
        summary: "Plan 24-point WS1/WS2 split allocations with connectivity and Gold audit (#30).",
      },
      {
        name: "jewel-radar",
        usage:
          "[--target main] [--families <csv>] [--radius large] [--include-timeless] [--trade [--realm intl|tw|cn] [--league <L>] [--budget <N>] [--currency exalted|chaos|divine]]",
        summary:
          "Dynamic anti-1.0 Special Jewel Radar across runtime jewel sockets (#14) with optional --trade securable search (#21).",
      },
    ],
    handler: handleTreeGroup,
  });
}
