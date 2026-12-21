// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  foldHan,
  GAME_ID,
  ownValue,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { type NodeUnlockConstraint, normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import { findTreeLua, readTreeLuaNodes } from "@pob4agents/lua-bridge";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import {
  lookupInstillByRecipe,
  lookupRune,
  normalizeEmotionName,
  priceInstillRecipe,
  rankInstillationsOffline,
  rankRunesOffline,
  resolveRunePriceEx,
  searchInstills,
} from "@pob4agents/solvers";
import { loadRuneInstillCatalog } from "../../../assets/data_loader.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { fetchLiveSlotRedTextGateWarning } from "../live_build.js";
import { formatParetoMarkdown, tryLiveRuneInstillRpc } from "./rune_instill_helpers.js";

const UNIQUE_TYPE_TO_SLOT: Readonly<Record<string, string>> = {
  "body armour": "Body Armour",
  "body armor": "Body Armour",
  chest: "Body Armour",
  helmet: "Helmet",
  helm: "Helmet",
  gloves: "Gloves",
  boots: "Boots",
  amulet: "Amulet",
  belt: "Belt",
  focus: "Weapon 2",
  shield: "Weapon 2",
  buckler: "Weapon 2",
  quiver: "Weapon 2",
};

function handleRuneList(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    { positionals: Number.POSITIVE_INFINITY, strings: ["--kind", "--search", "--limit"] },
    "rune list",
  );
  const catalog = loadRuneInstillCatalog({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const kindFilter = parsed.strings.get("--kind")?.trim().toLowerCase();
  const searchRaw = (parsed.strings.get("--search") ?? parsed.positionals.join(" ")).trim();
  const needleLow = searchRaw.toLowerCase();
  const needleFolded = foldHan(needleLow);
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 300, fallback: 50 }) ??
    50;

  const items: Record<string, unknown>[] = [];
  for (const rune of catalog.runes) {
    if (kindFilter !== undefined && rune.kind.toLowerCase() !== kindFilter) {
      continue;
    }
    if (needleLow.length > 0) {
      const hay = `${rune.name} ${rune.zhCn} ${rune.zhTw} ${rune.kind}`.toLowerCase();
      if (!hay.includes(needleLow) && !foldHan(hay).includes(needleFolded)) {
        continue;
      }
    }
    const [priceEx, priceSource] = resolveRunePriceEx(rune);
    items.push({
      name: rune.name,
      zhCn: rune.zhCn,
      zhTw: rune.zhTw,
      kind: rune.kind,
      reqLevel: rune.reqLevel,
      isSocketBound: rune.isSocketBound,
      priceEx,
      priceSource,
      slotKeys: Object.keys(rune.slots).sort(),
    });
    if (items.length >= limit) {
      break;
    }
  }

  const payload = {
    ok: true,
    game: GAME_ID,
    patch: catalog.version,
    count: items.length,
    totalInCatalog: catalog.runes.length,
    runes: items,
  };
  const lines = [`### PoE2 Runes / Soul Cores / Idols (${items.length}/${catalog.runes.length})`];
  for (const it of items.slice(0, 25)) {
    lines.push(
      `- ${readStringOr(it, "name")} (${readStringOr(it, "zhCn")}) [${readStringOr(it, "kind")}] ReqLv=${readNumberOr(it, "reqLevel")} ~${readNumberOr(it, "priceEx").toFixed(1)} Ex`,
    );
  }
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleRuneInspect(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(args, { positionals: Number.POSITIVE_INFINITY }, "rune inspect");
  const name = parsed.positionals.join(" ").trim();
  if (name.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "rune inspect requires <name>.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const catalog = loadRuneInstillCatalog({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const entry = lookupRune(catalog, name);
  if (entry === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown PoE2 rune/soul core/idol: '${echoArg(name)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const [priceEx, priceSource] = resolveRunePriceEx(entry);
  const payload = {
    ok: true,
    game: GAME_ID,
    patch: catalog.version,
    name: entry.name,
    zhCn: entry.zhCn,
    zhTw: entry.zhTw,
    kind: entry.kind,
    reqLevel: entry.reqLevel,
    isSocketBound: entry.isSocketBound,
    priceEx: Number(priceEx.toFixed(3)),
    priceSource,
    slots: entry.slots,
  };
  const md = `${entry.name} (${entry.zhCn}) | ${entry.kind} | ReqLv=${entry.reqLevel} | ~${priceEx.toFixed(1)} Ex`;
  return emitCommandOutput(ctx, payload, md);
}

async function handleRuneRank(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--offline-heuristic", "--shaman", "--no-shaman"],
      strings: [
        "--type",
        "--slot",
        "--base",
        "--level",
        "--target",
        "--metric",
        "--budget",
        "--limit",
        "--top-live",
      ],
    },
    "rune rank",
  );
  const itemType = (parsed.strings.get("--type") ?? "").trim();
  const baseName = (parsed.strings.get("--base") ?? "").trim();
  let slotRaw = parsed.strings.get("--slot");
  if (slotRaw === undefined) {
    if (itemType.length > 0) {
      slotRaw = ownValue(UNIQUE_TYPE_TO_SLOT, itemType.toLowerCase()) ?? "Weapon 1";
    } else {
      slotRaw = "Weapon 1";
    }
  }
  const canonSlot = normalizePoe2EquipmentSlot(slotRaw, { command: "rune rank" });
  const charLevel = parseIntFlag(parsed.strings.get("--level"), "--level", {
    min: 1,
    max: MAX_CHARACTER_LEVEL,
  });
  const isShaman =
    parsed.booleans.get("--shaman") === true
      ? true
      : parsed.booleans.get("--no-shaman") === true
        ? false
        : undefined;
  const offlineHeuristic = parsed.booleans.get("--offline-heuristic") === true;
  const explicitMetric = parsed.strings.get("--metric")?.trim();
  const metricParam =
    explicitMetric !== undefined && explicitMetric.length > 0 ? explicitMetric : undefined;
  const maxBudgetEx = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0 });
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 12 }) ??
    12;
  const topLive =
    parseIntFlag(parsed.strings.get("--top-live"), "--top-live", {
      min: 1,
      max: 80,
      fallback: 28,
    }) ?? 28;

  let dataOut: Record<string, unknown> | null = null;
  let fallbackNote: string | null = null;
  const explicitTarget = parsed.strings.get("--target");
  const target = resolveTargetSlot(explicitTarget, ctx.env);
  if (!offlineHeuristic) {
    const live = await tryLiveRuneInstillRpc(
      ctx,
      "rune_rank",
      {
        target,
        slot: canonSlot,
        item_type: itemType,
        base_name: baseName,
        ...(metricParam !== undefined ? { metric: metricParam } : {}),
        ...(maxBudgetEx !== undefined ? { budget: maxBudgetEx } : {}),
        limit,
        top_live_eval: topLive,
        ...(charLevel !== undefined ? { level: charLevel } : {}),
        ...(isShaman !== undefined ? { shaman: isShaman } : {}),
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      },
      {
        target,
        propagateNoBuild: explicitTarget !== undefined || itemType.length === 0,
        allowAutoStart: explicitTarget !== undefined,
      },
    );
    dataOut = live.data;
    fallbackNote = live.note;
  }

  if (dataOut === null) {
    if (itemType.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `${fallbackNote ?? "Offline heuristic mode requires --type."} Load a build via 'pob2 load <source>' or pass --type <ItemType> (e.g. --type Wand).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const report = rankRunesOffline({
      catalog,
      itemType,
      baseName,
      charLevel: charLevel ?? 90,
      isShaman: isShaman ?? false,
      metric: metricParam,
      maxBudgetEx,
      limit,
    });
    const gateWarn = await fetchLiveSlotRedTextGateWarning(
      ctx,
      resolveTargetSlot(explicitTarget, ctx.env),
    );
    const offlineWarnings =
      fallbackNote !== null && !offlineHeuristic
        ? [...report.warnings, fallbackNote]
        : [...report.warnings];
    if (gateWarn !== null && !offlineWarnings.includes(gateWarn)) {
      offlineWarnings.push(gateWarn);
    }
    dataOut = {
      ...report,
      ok: true,
      game: GAME_ID,
      patch: catalog.version,
      evalMode: "offline_heuristic",
      slot: canonSlot,
      itemType,
      warnings: offlineWarnings,
    };
  }

  return emitCommandOutput(ctx, dataOut, formatParetoMarkdown(dataOut, resolveDisplayLang(ctx)));
}

function handleInstillLookup(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    { positionals: Number.POSITIVE_INFINITY, strings: ["--emotions", "--limit"] },
    "instill lookup",
  );
  const catalog = loadRuneInstillCatalog({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const emotionsCsv = parsed.strings.get("--emotions");
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 10 }) ??
    10;
  const query = parsed.positionals.join(" ").trim();
  const warnings: string[] = [];

  let matches = searchInstills(catalog, query, limit);
  let reason: string | undefined;

  if (emotionsCsv !== undefined) {
    const parts = emotionsCsv
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length !== 3) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`--emotions` requires exactly 3 comma-separated emotions in Slot1,Slot2,Slot3 order.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const normed = parts.map((p) => {
      const r = normalizeEmotionName(p, catalog);
      if (!r.ok) {
        throw r.error;
      }
      return r.value;
    });
    const e1 = normed[0]?.short ?? "";
    const e2 = normed[1]?.short ?? "";
    const e3 = normed[2]?.short ?? "";
    const exact = lookupInstillByRecipe(catalog, e1, e2, e3);
    matches = exact !== null ? [exact] : [];
    if (matches.length === 0) {
      reason = `No PoE2 0.5.5 amulet instillation matches exact ordered triplet [${e1} -> ${e2} -> ${e3}].`;
      warnings.push(`[no-match] ${reason}`);
    }
  } else if (matches.length === 0) {
    reason = `No PoE2 0.5.5 amulet instillation matched '${echoArg(query)}'.`;
    warnings.push(`[no-match] ${reason}`);
  }

  const instills: Record<string, unknown>[] = [];
  for (const inst of matches) {
    const priced = priceInstillRecipe(inst, catalog);
    if (priced.ok) {
      instills.push({ ...priced.value, stats: [...inst.stats] });
    }
  }

  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    patch: catalog.version,
    count: instills.length,
    instills,
    warnings,
    ...(reason !== undefined ? { reason } : {}),
  };
  const lines =
    instills.length === 0
      ? [reason ?? "No matching PoE2 amulet instillation found."]
      : instills.map(
          (item) =>
            `- ${readStringOr(item, "name")} (${readStringOr(item, "zhCn")}) [node=${readNumberOr(item, "nodeId")}] | ~${readNumberOr(item, "totalCostEx").toFixed(1)} Ex | ${readStringOr(item, "orderedDisplayEn")}`,
        );
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleInstillBridge(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(args, { positionals: Number.POSITIVE_INFINITY }, "instill bridge");
  const emotion = parsed.positionals.join(" ").trim();
  if (emotion.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "instill bridge requires <emotion>.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const catalog = loadRuneInstillCatalog({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const res = normalizeEmotionName(emotion, catalog);
  if (!res.ok) {
    throw res.error;
  }
  const em = res.value;
  const payload = {
    ok: true,
    game: GAME_ID,
    short: em.short,
    legacyName: em.legacyName,
    liveName: em.liveName,
    tierLevel: em.tierLevel,
    zhCn: em.zhCn,
    zhTw: em.zhTw,
    radiusJewel: false,
  };
  const md = `${em.legacyName} <-> ${em.liveName} (${em.zhCn}, tierLevel=${em.tierLevel}, amulet-valid)`;
  return emitCommandOutput(ctx, payload, md);
}

function loadOfflineUnlockConstraints(ctx: CliCommandContext): Map<number, NodeUnlockConstraint> {
  const out = new Map<number, NodeUnlockConstraint>();
  try {
    const found = findTreeLua(ctx.env.POB2_ENGINE_DIR ?? "", undefined, {
      allowOverlay: true,
      assetsDir: ctx.options.assetsDir,
      runtimeDir: ctx.options.runtimeDir,
      env: ctx.env,
    });
    if (found === null) {
      return out;
    }
    for (const nd of readTreeLuaNodes(fs.readFileSync(found.filePath, "utf8"))) {
      if (nd.unlockConstraint !== undefined) {
        out.set(nd.id, nd.unlockConstraint);
      }
    }
  } catch {
    return out;
  }
  return out;
}

async function handleInstillRank(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--offline-heuristic", "--ignore-corrupted"],
      strings: ["--metric", "--budget", "--limit", "--target", "--slot", "--top-live"],
    },
    "instill rank",
  );
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const maxBudgetEx = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0 });
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 15 }) ??
    15;
  const topLive =
    parseIntFlag(parsed.strings.get("--top-live"), "--top-live", {
      min: 1,
      max: 80,
      fallback: 20,
    }) ?? 20;
  const offlineHeuristic = parsed.booleans.get("--offline-heuristic") === true;
  const ignoreCorrupted = parsed.booleans.get("--ignore-corrupted") === true;

  let dataOut: Record<string, unknown> | null = null;
  let fallbackNote: string | null = null;
  const explicitTarget = parsed.strings.get("--target") ?? parsed.strings.get("--slot");
  const target = resolveTargetSlot(explicitTarget, ctx.env);
  if (!offlineHeuristic) {
    const live = await tryLiveRuneInstillRpc(
      ctx,
      "rank_instill",
      {
        target,
        metric,
        ...(maxBudgetEx !== undefined ? { budget: maxBudgetEx } : {}),
        limit,
        top_live_eval: topLive,
        ...(ignoreCorrupted ? { ignore_corrupted: true } : {}),
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      },
      {
        target,
        propagateNoBuild: explicitTarget !== undefined,
        allowAutoStart: explicitTarget !== undefined,
      },
    );
    dataOut = live.data;
    fallbackNote = live.note;
  }

  if (dataOut === null) {
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const unlockConstraints = loadOfflineUnlockConstraints(ctx);
    const report = rankInstillationsOffline({
      catalog,
      metric,
      maxBudgetEx,
      limit,
      ...(unlockConstraints.size > 0 ? { unlockConstraints } : {}),
    });
    const gateWarn = await fetchLiveSlotRedTextGateWarning(ctx, target);
    const offlineWarnings =
      fallbackNote !== null && !offlineHeuristic
        ? [...report.warnings, fallbackNote]
        : [...report.warnings];
    if (ignoreCorrupted) {
      offlineWarnings.push(
        "--ignore-corrupted only applies in live mode (offline heuristic mode does not inspect the equipped Amulet).",
      );
    }
    if (gateWarn !== null && !offlineWarnings.includes(gateWarn)) {
      offlineWarnings.push(gateWarn);
    }
    dataOut = {
      ...report,
      ok: true,
      game: GAME_ID,
      patch: catalog.version,
      evalMode: "offline_heuristic",
      warnings: offlineWarnings,
    };
  }

  return emitCommandOutput(ctx, dataOut, formatParetoMarkdown(dataOut, resolveDisplayLang(ctx)));
}

async function handleRuneGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "rank":
      return handleRuneRank(ctx, rest);
    case "list":
      return handleRuneList(ctx, rest);
    case "inspect":
      return handleRuneInspect(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing rune subcommand. Expected one of: rank, list, inspect."
          : `Unknown rune subcommand '${echoArg(sub)}'. Expected one of: rank, list, inspect.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

async function handleInstillGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "rank":
      return handleInstillRank(ctx, rest);
    case "lookup":
      return handleInstillLookup(ctx, rest);
    case "bridge":
      return handleInstillBridge(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing instill subcommand. Expected one of: rank, lookup, bridge."
          : `Unknown instill subcommand '${echoArg(sub)}'. Expected one of: rank, lookup, bridge.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerRuneInstillCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "rune",
    summary: "Rank, list, and inspect PoE2 0.5.5+ runes, soul cores, and idols (live or offline).",
    usage: "<rank|list|inspect> [options]",
    subcommands: [
      {
        name: "rank",
        usage:
          "[--type <ItemType>] [--slot <S>] [--metric CombinedDPS|TotalEHP|Spirit] [--budget <ex>] [--offline-heuristic]",
        summary: "Pareto-rank legal runes/soul cores/idols (live daemon CoW or offline heuristic).",
      },
      {
        name: "list",
        usage: "[--kind <kind>] [--search <q>] [--limit 50]",
        summary: "List PoE2 runes, soul cores, and idols from offline catalog.",
      },
      {
        name: "inspect",
        usage: "<name>",
        summary:
          "Inspect a specific rune, soul core, or idol (slots, reqLevel, isSocketBound, price).",
      },
    ],
    handler: handleRuneGroup,
  });

  registry.register({
    name: "instill",
    summary: "Pareto-rank, lookup, and bridge 875 ordered PoE2 0.5.5+ amulet instillations.",
    usage: "<rank|lookup|bridge> [options]",
    subcommands: [
      {
        name: "rank",
        usage:
          "[--metric CombinedDPS|TotalEHP|balanced] [--budget <ex>] [--limit 15] [--ignore-corrupted] [--offline-heuristic]",
        summary:
          "Pareto-rank all unlocked amulet instillations in one live Lua batch (use --ignore-corrupted for hypothetical corrupted-amulet ranking).",
      },
      {
        name: "lookup",
        usage: "[<query>] [--emotions E1,E2,E3] [--limit 10]",
        summary:
          "Lookup ordered [Slot 1 -> Slot 2 -> Slot 3] instillation recipe and emotion cost.",
      },
      {
        name: "bridge",
        usage: "<emotion>",
        summary: "Bridge short/legacy Distilled/live 0.5.5 Liquid Emotion names.",
      },
    ],
    handler: handleInstillGroup,
  });
}
