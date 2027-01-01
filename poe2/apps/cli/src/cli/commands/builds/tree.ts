// SPDX-License-Identifier: GPL-3.0-only
import { normalizeTreeOptimizeMetric, parseWeaponSetIndex } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, echoArg, GAME_ID, parseCsvTokens } from "@pob4agents/core";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_CHARACTER_LEVEL,
  MAX_WEAPON_SET_POINTS,
  WEAPON_SET_POINTS_CEILING,
} from "@pob4agents/schema";
import {
  planWeaponSetAllocation,
  pruneNodes,
  rankWheels,
  scoreStatLinesOffline,
  validateProtectedNodeIds,
} from "@pob4agents/solvers";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { slimTreeRankWheelsPayload } from "../../../daemon/handlers/tree_display_slim.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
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
import {
  formatTreeJewelRadarMarkdown,
  formatTreeWeaponSetMarkdown,
} from "./tree_radar_ws_format.js";
import { handleTreeRoute } from "./tree_route.js";
import { handleTreeSteiner } from "./tree_steiner.js";
import { handleTreeView } from "./tree_view.js";
import { parseTimelessConquerorFilter } from "./tree_viz_live_context.js";
import {
  buildSceneFromJewelRadar,
  buildSceneFromTreePlan,
  buildSceneFromTreePrune,
  fetchLiveTreeContextBestEffort,
} from "./tree_viz_scenes.js";
import { finalizeTreeCommandViz, loadBaseMapForCli } from "./tree_viz_store.js";

async function handleTreeInspect(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    { booleans: ["--full"], strings: ["--target", "--slot"] },
    "tree inspect",
  );
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const full = parsed.booleans.get("--full") === true;
  const res = await callDaemon(
    "tree",
    { target, ...(full ? { full: true } : {}) },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatTreeInspectMarkdown(res, resolveDisplayLang(ctx), { full }),
  );
}

async function handleTreePlan(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--viz", "--full"],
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
  const explicitLimit = parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 30 });
  const maxClusterSize = parseIntFlag(parsed.strings.get("--max-cluster"), "--max-cluster", {
    min: 1,
    max: 24,
    fallback: 14,
  });
  const protectedNodeIds = parseIntCsv(parsed.strings.get("--protect"), "--protect");
  const emitViz = parsed.booleans.get("--viz") === true;
  const full = parsed.booleans.get("--full") === true;
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "plan",
      target,
      metric,
      maxPoints,
      ...(explicitLimit !== undefined ? { limit: explicitLimit } : {}),
      maxClusterSize,
      ...(full ? { full: true } : {}),
      ...(protectedNodeIds.length > 0 ? { protectedNodeIds } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  const live = await fetchLiveTreeContextBestEffort(ctx, target);
  const { sceneInput, anchorNodeIds } = buildSceneFromTreePlan(res, metric, live);
  const vizOut = finalizeTreeCommandViz(ctx, {
    sourceCommand: "tree plan",
    targetSlot: target,
    sceneInput,
    anchorNodeIds,
    emitViz,
  });
  const payload: Record<string, unknown> =
    vizOut.viz !== undefined ? { ...res, viz: vizOut.viz } : res;
  const md = `${formatTreePlanMarkdown(res, metric, resolveDisplayLang(ctx))}${vizOut.markdownSuffix}`;
  return emitCommandOutput(ctx, payload, md);
}

async function handleTreeRankWheels(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--full"],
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
  const explicitLimit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 100,
  });
  const full = parsed.booleans.get("--full") === true;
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
      limit: explicitLimit ?? (full ? 100 : 20),
    });
    const payload = slimTreeRankWheelsPayload(
      {
        ok: true,
        game: GAME_ID,
        mode: "rank-wheels",
        topologySource: "offline_graph_file",
        metric,
        allocatedCount: doc.allocatedIds.length,
        wheels,
      },
      { full, hasExplicitLimit: explicitLimit !== undefined },
    );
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
    {
      mode: "rank-wheels",
      target,
      metric,
      maxPoints,
      ...(explicitLimit !== undefined ? { limit: explicitLimit } : {}),
      ...(full ? { full: true } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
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
      booleans: ["--include-unsafe", "--include-occupied-sockets", "--viz", "--full"],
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
    parseIntFlag(parsed.strings.get("--level"), "--level", {
      min: 1,
      max: MAX_CHARACTER_LEVEL,
      fallback: 90,
    }) ?? 90;
  const maxClusterSize = parseIntFlag(parsed.strings.get("--max-cluster"), "--max-cluster", {
    min: 1,
    max: 24,
    fallback: 14,
  });
  const explicitLimit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 100,
  });
  const protectedNodeIds = parseIntCsv(parsed.strings.get("--protect"), "--protect");
  const emitViz = parsed.booleans.get("--viz") === true;
  const full = parsed.booleans.get("--full") === true;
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
      limit: explicitLimit ?? (full ? 100 : 20),
    });
    const basePayload: Record<string, unknown> = {
      ok: true,
      game: GAME_ID,
      mode: "prune",
      topologySource: "offline_graph_file",
      characterLevel: level,
      metric,
      candidates,
      ...(validatedProtect.warnings.length > 0 ? { warnings: [...validatedProtect.warnings] } : {}),
    };
    const { sceneInput, anchorNodeIds } = buildSceneFromTreePrune(
      basePayload,
      metric,
      null,
      doc.allocatedIds,
    );
    const vizOut = finalizeTreeCommandViz(ctx, {
      sourceCommand: "tree prune",
      sceneInput,
      anchorNodeIds,
      emitViz,
      skipBaseMapAnchors: true,
    });
    const payload: Record<string, unknown> =
      vizOut.viz !== undefined ? { ...basePayload, viz: vizOut.viz } : basePayload;
    return emitCommandOutput(
      ctx,
      payload,
      `${formatTreePruneMarkdown(basePayload, metric, resolveDisplayLang(ctx))}${vizOut.markdownSuffix}`,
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
      ...(explicitLimit !== undefined ? { limit: explicitLimit } : {}),
      ...(full ? { full: true } : {}),
      ...(parsed.booleans.get("--include-unsafe") === true ? { includeUnsafe: true } : {}),
      ...(parsed.booleans.get("--include-occupied-sockets") === true
        ? { includeOccupiedSockets: true }
        : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const live = await fetchLiveTreeContextBestEffort(ctx, target);
  const { sceneInput, anchorNodeIds } = buildSceneFromTreePrune(res, metric, live);
  const vizOut = finalizeTreeCommandViz(ctx, {
    sourceCommand: "tree prune",
    targetSlot: target,
    sceneInput,
    anchorNodeIds,
    emitViz,
  });
  const payload: Record<string, unknown> =
    vizOut.viz !== undefined ? { ...res, viz: vizOut.viz } : res;
  return emitCommandOutput(
    ctx,
    payload,
    `${formatTreePruneMarkdown(res, metric, resolveDisplayLang(ctx))}${vizOut.markdownSuffix}`,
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
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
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
  const explicitMaxPts = parseIntFlag(parsed.strings.get("--max-points"), "--max-points", {
    min: 0,
    max: WEAPON_SET_POINTS_CEILING,
  });
  const level =
    parseIntFlag(parsed.strings.get("--level"), "--level", {
      min: 1,
      max: MAX_CHARACTER_LEVEL,
      fallback: 90,
    }) ?? 90;
  const metric = normalizeTreeOptimizeMetric(parsed.strings.get("--metric"));
  const graphFile = parsed.strings.get("--graph-file");

  if (graphFile !== undefined) {
    const doc = parseOfflineGraphDoc(parseJsonOrFile(graphFile, ctx.cwd));
    const maxWeaponSetPoints =
      explicitMaxPts ??
      doc.maxWeaponSetPoints ??
      (doc.weaponSetCount === 3 ? MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS : MAX_WEAPON_SET_POINTS);
    const plan = planWeaponSetAllocation({
      graph: doc.graph,
      sharedNodeIds: doc.allocatedIds,
      candidates: doc.wsCandidates,
      characterLevel: level,
      maxWeaponSetPoints,
      ...(doc.weaponSetCount !== undefined ? { weaponSetCount: doc.weaponSetCount } : {}),
    });
    const payload = {
      ...plan,
      game: GAME_ID,
      mode: "weapon-set",
      metric,
      topologySource: "offline_graph_file",
    };
    return emitCommandOutput(
      ctx,
      payload,
      formatTreeWeaponSetMarkdown(payload, resolveDisplayLang(ctx)),
    );
  }

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const res = await callDaemon(
    "tree_optimize",
    {
      mode: "weapon-set",
      target,
      ...(explicitMaxPts !== undefined ? { maxWeaponSetPoints: explicitMaxPts } : {}),
      metric,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatTreeWeaponSetMarkdown(res, resolveDisplayLang(ctx)));
}

async function handleTreeJewelRadar(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--include-timeless", "--trade", "--viz", "--full"],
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
  const timelessFilter = parseTimelessConquerorFilter(families);
  const includeTimeless =
    parsed.booleans.get("--include-timeless") === true || timelessFilter.hasTimelessToken;
  const topStage2 = parseIntFlag(parsed.strings.get("--top-stage2"), "--top-stage2", {
    min: 1,
    max: 50,
  });
  const emitViz = parsed.booleans.get("--viz") === true;
  const full = parsed.booleans.get("--full") === true;

  const res = await callDaemon(
    "tree_jewel_radar",
    {
      target,
      ...(families.length > 0 ? { families } : {}),
      ...(parsed.strings.get("--radius") !== undefined
        ? { radiusTier: parsed.strings.get("--radius") }
        : {}),
      ...(topStage2 !== undefined ? { topStage2 } : {}),
      includeTimelessQuery: includeTimeless,
      ...(full ? { full: true } : {}),
      ...(parsed.strings.get("--main-skill") !== undefined
        ? { mainSkillName: parsed.strings.get("--main-skill") }
        : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  const mdLines = formatTreeJewelRadarMarkdown(res, resolveDisplayLang(ctx));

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

  const live = await fetchLiveTreeContextBestEffort(ctx, target);
  let baseMapForKeystones = null;
  try {
    baseMapForKeystones = loadBaseMapForCli(ctx, {
      className: live?.className,
      ascendClassName: live?.ascendClassName,
    });
  } catch {
    baseMapForKeystones = null;
  }
  const { sceneInput, anchorNodeIds } = buildSceneFromJewelRadar(res, live, baseMapForKeystones, {
    requestedFamilies: families,
    includeTimeless,
  });
  const vizOut = finalizeTreeCommandViz(ctx, {
    sourceCommand: "tree jewel-radar",
    targetSlot: target,
    sceneInput,
    anchorNodeIds,
    emitViz,
  });
  if (vizOut.viz !== undefined) {
    payload = { ...payload, viz: vizOut.viz };
  }
  return emitCommandOutput(ctx, payload, `${mdLines.join("\n")}${vizOut.markdownSuffix}`);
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
    case "route":
      return handleTreeRoute(ctx, rest);
    case "weapon-set":
      return handleTreeWeaponSet(ctx, rest);
    case "jewel-radar":
      return handleTreeJewelRadar(ctx, rest);
    case "view":
      return handleTreeView(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown tree subcommand '${echoArg(first)}'. Expected one of: inspect, plan, rank-wheels, prune, steiner, route, weapon-set, jewel-radar, view.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerTreeCommands(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "tree", handleTreeGroup);
}
