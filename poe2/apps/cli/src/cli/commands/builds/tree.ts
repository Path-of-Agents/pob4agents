// SPDX-License-Identifier: GPL-3.0-only
import { normalizeTreeOptimizeMetric, parseWeaponSetIndex } from "@pob4agents/analyzer";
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
  planWeaponSetAllocation,
  pruneNodes,
  rankWheels,
  scoreStatLinesOffline,
  steinerShortestPath,
  validateProtectedNodeIds,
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
  formatTreeWeaponSetClearMarkdown,
} from "./tree_format.js";
import { formatJewelRadarTradeMarkdown, runJewelRadarTradeSearch } from "./tree_jewel_trade.js";
import { parseIntCsv, parseOfflineGraphDoc } from "./tree_offline.js";
import { formatTreePlanMarkdown } from "./tree_plan_format.js";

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

async function handleTreePlan(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--target",
        "--slot",
        "--metric",
        "--max-points",
        "--limit",
        "--max-cluster",
        "--protect",
      ],
    },
    "tree plan",
  );
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const metric = normalizeTreeOptimizeMetric(parsed.strings.get("--metric"));
  const maxPoints = parseIntFlag(parsed.strings.get("--max-points"), "--max-points", {
    min: 1,
    max: 30,
    fallback: 12,
  });
  const limit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 30,
    fallback: 8,
  });
  const maxClusterSize = parseIntFlag(parsed.strings.get("--max-cluster"), "--max-cluster", {
    min: 1,
    max: 24,
    fallback: 14,
  });
  const protectedNodeIds = parseIntCsv(parsed.strings.get("--protect"), "--protect");
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "plan",
      target,
      metric,
      maxPoints,
      limit,
      maxClusterSize,
      ...(protectedNodeIds.length > 0 ? { protectedNodeIds } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  return emitCommandOutput(ctx, res, formatTreePlanMarkdown(res, metric, resolveDisplayLang(ctx)));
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
  const metric = normalizeTreeOptimizeMetric(parsed.strings.get("--metric"));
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
      booleans: ["--include-unsafe", "--include-occupied-sockets"],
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
  const metric = normalizeTreeOptimizeMetric(parsed.strings.get("--metric"));
  const level =
    parseIntFlag(parsed.strings.get("--level"), "--level", { min: 1, max: 100, fallback: 90 }) ??
    90;
  const maxClusterSize = parseIntFlag(parsed.strings.get("--max-cluster"), "--max-cluster", {
    min: 1,
    max: 24,
    fallback: 14,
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
    const validatedProtect = validateProtectedNodeIds(
      protectedNodeIds,
      doc.graph,
      doc.allocatedIds,
    );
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
      protectedNodeIds: new Set(validatedProtect.validIds),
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
      ...(validatedProtect.warnings.length > 0 ? { warnings: [...validatedProtect.warnings] } : {}),
    };
    return emitCommandOutput(
      ctx,
      payload,
      formatTreePruneMarkdown(payload, metric, resolveDisplayLang(ctx)),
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
      ...(parsed.booleans.get("--include-unsafe") === true ? { includeUnsafe: true } : {}),
      ...(parsed.booleans.get("--include-occupied-sockets") === true
        ? { includeOccupiedSockets: true }
        : {}),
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

async function handleTreeWeaponSetClear(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--apply", "--commit"],
      strings: ["--target", "--slot", "--weapon-set"],
    },
    "tree weapon-set clear",
  );
  const rawWs = parsed.strings.get("--weapon-set") ?? parsed.positionals[0] ?? "";
  if (rawWs.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tree weapon-set clear requires a weapon set number (1, 2, or 3).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const weaponSet = parseWeaponSetIndex(rawWs, "weapon-set");
  const apply = parsed.booleans.get("--apply") === true || parsed.booleans.get("--commit") === true;
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "weapon-set-clear",
      target,
      weaponSet,
      apply,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatTreeWeaponSetClearMarkdown(res));
}

async function handleTreeWeaponSet(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  if (args[0] === "clear") {
    return handleTreeWeaponSetClear(ctx, args.slice(1));
  }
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
  const metric = normalizeTreeOptimizeMetric(parsed.strings.get("--metric"));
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
    case "plan":
      return handleTreePlan(ctx, rest);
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
        `Unknown tree subcommand '${echoArg(first)}'. Expected one of: inspect, plan, rank-wheels, prune, steiner, weapon-set, jewel-radar.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerTreeCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "tree",
    summary:
      "Inspect allocated passive tree, rank wheels, prune nodes, solve Steiner paths, plan 24-pt WS1/WS2, and run Special Jewel Radar.",
    usage: "[inspect|plan|rank-wheels|prune|steiner|weapon-set|jewel-radar] [options]",
    subcommands: [
      {
        name: "inspect",
        usage: "[--target main|compare]",
        summary: "Inspect allocated PoE2 passive tree nodes, overrides, and weapon-set state.",
      },
      {
        name: "plan",
        usage:
          "[--target main] [--metric CombinedDPS|TotalEHP|balanced] [--max-points 12] [--limit 8] [--max-cluster 14] [--protect <ids>]",
        summary:
          "One-stop PoE2 tree planner: safe prune, distance-tiered global notables, wheel ROI & proxy jewel socket traffic light.",
      },
      {
        name: "rank-wheels",
        usage: "[--target main] [--metric CombinedDPS] [--max-points 12] [--graph-file <json>]",
        summary: "Rank reachable unallocated passive wheels by gain-per-point (#29).",
      },
      {
        name: "prune",
        usage:
          "[--target main] [--metric CombinedDPS] [--max-cluster 14] [--protect <ids>] [--include-unsafe]",
        summary:
          "Identify safe multi-dim prunable passive branches (empty sockets, dead twigs, low-ROI detours) with PoE2 guardrails.",
      },
      {
        name: "steiner",
        usage: "--targets <id1,id2,...> [--target main] [--graph-file <json>]",
        summary: "Solve shortest Steiner tree path connecting target passive nodes (#29).",
      },
      {
        name: "weapon-set",
        usage:
          "[clear <1|2|3> [--apply] [--target main]] | [--target main] [--max-points 24] [--level 90] [--graph-file <json>]",
        summary:
          "Plan WS1/WS2 split allocations (#30) or clear a weapon set (e.g. `tree weapon-set clear 3 --apply`).",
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
