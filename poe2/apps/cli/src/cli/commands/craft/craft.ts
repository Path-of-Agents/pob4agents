// SPDX-License-Identifier: GPL-3.0-only
import { cxToCraftPriceBook, orchestrateBuyVsCraft } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { CraftMdpSolver, inspectItemText } from "@pob4agents/craft";
import { TRADE2_LOCKED_STATUS } from "@pob4agents/schema";
import { loadCraftEngine } from "../../../assets/data_loader.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
import {
  createCliSecurableMarketPricer,
  mergeDeduplicatedWarnings,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "../trade/helpers.js";
import { autoTargetForPlan } from "./auto_target.js";
import { runCraftEmulateCommand } from "./emulate_cmd.js";
import {
  formatCraftPlanMarkdown,
  formatInspectMarkdown,
  serializeInspectionReport,
} from "./format.js";
import { handleCraftInspect, staleBaseFields } from "./inspect_cmd.js";
import {
  rejectLegacyCraftTarget,
  runCraftBuyVsCraftCommand,
  runCraftForSlotCommand,
  runCraftSweetspotCommand,
} from "./m2_m3.js";
import { handleCraftOdds } from "./odds_cmd.js";
import { handleCraftOmens, runCraftBasePriceCommand } from "./omens_price.js";
import { runCraftVerifyPlaybookCommand } from "./playbook_cmd.js";
import { runCraftNextV2Command, runCraftPlanV2Command } from "./ssp_v2_cmd.js";

async function handleCraftPlan(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  // `--target` stays reserved for the build slot, but `--auto-target` is the one
  // mode that reads it, so the legacy mod-target refusal applies only without it.
  if (!args.includes("--auto-target")) {
    rejectLegacyCraftTarget(args);
  }
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--compare-market", "--auto-target"],
      strings: [
        "--base",
        "--ilvl",
        "--base-cost",
        "--buy-price",
        "--fractured-buyout",
        "--sims",
        "--seed",
        "--realm",
        "--league",
        "--slot",
        "--target",
      ],
      multiples: ["--want", "--exclude"],
    },
    "craft plan",
  );
  const baseName = parsed.strings.get("--base");
  let wants = parsed.multiples.get("--want") ?? [];
  const autoTarget = parsed.booleans.get("--auto-target") === true;
  if (baseName === undefined || baseName.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft plan requires --base <BaseName>.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  if (wants.length === 0 && !autoTarget) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft plan requires at least one --want <mod>, or --auto-target with --slot <S>.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  const ilvl =
    parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100, fallback: 82 }) ?? 82;
  const baseCostEx =
    parseFloatFlag(parsed.strings.get("--base-cost"), "--base-cost", { min: 0, fallback: 2.0 }) ??
    2.0;
  const buyPriceEx = parseFloatFlag(parsed.strings.get("--buy-price"), "--buy-price", { min: 0 });
  const fracturedBuyoutEx = parseFloatFlag(
    parsed.strings.get("--fractured-buyout"),
    "--fractured-buyout",
    { min: 0 },
  );
  const nSims =
    parseIntFlag(parsed.strings.get("--sims"), "--sims", { min: 10, max: 50_000, fallback: 600 }) ??
    600;
  const seed = parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42;
  const excluded = parsed.multiples.get("--exclude") ?? [];
  const compareMarket = parsed.booleans.get("--compare-market") === true;
  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const cxBook = await resolveCliCxPriceBook(ctx, league, realm);
  const pb = cxToCraftPriceBook(cxBook, excluded);
  const stale = staleBaseFields(engine, baseName);
  const staleNotes = stale.staleBaseWarning === undefined ? [] : [stale.staleBaseWarning.message];
  const autoTargetPlan = await autoTargetForPlan(ctx, engine, {
    enabled: autoTarget,
    slot: parsed.strings.get("--slot"),
    baseName,
    ilvl,
    league: parsed.strings.get("--league"),
    target: parsed.strings.get("--target"),
  });
  const autoTargetWarnings = autoTargetPlan.warnings;
  if (autoTargetPlan.wants.length > 0) {
    wants = [...autoTargetPlan.wants];
  }

  if (compareMarket) {
    const pricer = createCliSecurableMarketPricer(ctx, realm, league, cxBook);
    const bvc = await orchestrateBuyVsCraft({
      engine,
      baseName,
      ilvl,
      targets: wants,
      realm,
      pricer,
      priceBook: pb,
      baseCostEx,
      nSims,
      seed,
    });
    const tradeWarnings = mergeDeduplicatedWarnings(bvc.warnings, pricer.getTradeWarnings());
    const mergedWarnings = mergeDeduplicatedWarnings(
      bvc.normalPlan.warnings,
      tradeWarnings,
      autoTargetWarnings,
    );
    return emitCommandOutput(
      ctx,
      {
        ...bvc.normalPlan,
        warnings: mergedWarnings,
        cxSource: cxBook.sourceSummary,
        securableLocked: true,
        authTier: bvc.authTier,
        buyVsCraft: bvc.comparison,
        finishedQuote: bvc.finishedQuote,
        fracturedQuote: bvc.fracturedQuote,
        ...stale,
      },
      formatCraftPlanMarkdown(
        bvc.normalPlan,
        "PoE2 Crafting MDP Plan (Buy-vs-Craft)",
        [...staleNotes, ...autoTargetWarnings, ...tradeWarnings],
        { engine, lang: resolveDisplayLang(ctx) },
      ),
    );
  }

  const solver = new CraftMdpSolver(engine);
  const plan = solver.planCraft(baseName, ilvl, wants, {
    priceBook: pb,
    baseCostEx,
    buyPriceEx: buyPriceEx ?? null,
    fracturedBaseBuyoutEx: fracturedBuyoutEx ?? null,
    excluded: excluded.length > 0 ? excluded : null,
    nSims,
    seed,
  });

  const mergedWarnings = mergeDeduplicatedWarnings(plan.warnings, autoTargetWarnings);
  return emitCommandOutput(
    ctx,
    { ...plan, warnings: mergedWarnings, cxSource: cxBook.sourceSummary, ...stale },
    formatCraftPlanMarkdown(plan, "PoE2 Crafting MDP Plan", [...staleNotes, ...mergedWarnings], {
      engine,
      lang: resolveDisplayLang(ctx),
    }),
  );
}

async function handleCraftNext(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  rejectLegacyCraftTarget(args);
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--protect-existing", "--clipboard", "--compare-market"],
      strings: [
        "--text",
        "--file",
        "--base",
        "--ilvl",
        "--base-cost",
        "--buy-price",
        "--sims",
        "--seed",
        "--realm",
        "--league",
      ],
      multiples: ["--want", "--exclude"],
    },
    "craft next",
  );
  const wants = parsed.multiples.get("--want") ?? [];
  if (wants.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft next requires at least one --want <mod>.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  const resolved = resolveCliInput({
    inline: parsed.strings.get("--text") ?? parsed.positionals[0],
    filePath: parsed.strings.get("--file"),
    useClipboard: parsed.booleans.get("--clipboard") === true,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });
  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const baseOverride = parsed.strings.get("--base");
  const ilvlOverride = parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100 });
  const rep = inspectItemText(resolved.content, engine, {
    ...(baseOverride !== undefined ? { baseOverride } : {}),
    ...(ilvlOverride !== undefined ? { ilvlOverride } : {}),
  });

  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const cxBook = await resolveCliCxPriceBook(ctx, league, realm);
  const excluded = parsed.multiples.get("--exclude") ?? [];
  const pb = cxToCraftPriceBook(cxBook, excluded);

  let buyPriceEx =
    parseFloatFlag(parsed.strings.get("--buy-price"), "--buy-price", { min: 0 }) ?? null;
  let marketQuote: Record<string, unknown> | undefined;
  let tradeWarnings: readonly string[] = [];
  if (parsed.booleans.get("--compare-market") === true) {
    const pricer = createCliSecurableMarketPricer(ctx, realm, league, cxBook);
    const q = await pricer.quoteFinishedItem({
      baseName: rep.state.base.name,
      ilvl: rep.state.ilvl,
      targets: wants,
      realm,
      statusOption: TRADE2_LOCKED_STATUS,
    });
    if (buyPriceEx === null && q.medianEx !== null && q.medianEx > 0) {
      buyPriceEx = q.medianEx;
    }
    marketQuote = { ...q };
    tradeWarnings = pricer.getTradeWarnings();
  }

  const solver = new CraftMdpSolver(engine);
  const plan = solver.planCraft(rep.state.base, rep.state.ilvl, wants, {
    startingState: rep.state,
    priceBook: pb,
    protectExisting: parsed.booleans.get("--protect-existing") === true,
    baseCostEx:
      parseFloatFlag(parsed.strings.get("--base-cost"), "--base-cost", { min: 0, fallback: 2.0 }) ??
      2.0,
    buyPriceEx,
    excluded: excluded.length > 0 ? excluded : null,
    nSims:
      parseIntFlag(parsed.strings.get("--sims"), "--sims", {
        min: 10,
        max: 50_000,
        fallback: 400,
      }) ?? 400,
    seed: parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42,
  });

  const mergedWarnings = mergeDeduplicatedWarnings(plan.warnings, tradeWarnings);
  const display = { engine, lang: resolveDisplayLang(ctx) };
  const md = `${formatInspectMarkdown(rep, undefined, display)}\n\n${formatCraftPlanMarkdown(plan, "PoE2 Next-Step Craft Evaluation", tradeWarnings, display)}`;
  return emitCommandOutput(
    ctx,
    {
      ...plan,
      warnings: mergedWarnings,
      cxSource: cxBook.sourceSummary,
      inspection: serializeInspectionReport(rep),
      ...(marketQuote !== undefined ? { marketQuote } : {}),
    },
    md,
  );
}

async function handleCraftGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "inspect":
      return handleCraftInspect(ctx, rest);
    case "odds":
      return handleCraftOdds(ctx, rest);
    case "plan":
      return handleCraftPlan(ctx, rest);
    case "plan-v2":
      return runCraftPlanV2Command(ctx, rest);
    case "next":
      return handleCraftNext(ctx, rest);
    case "next-v2":
      return runCraftNextV2Command(ctx, rest);
    case "sweetspot":
      return runCraftSweetspotCommand(ctx, rest);
    case "buy-vs-craft":
      return runCraftBuyVsCraftCommand(ctx, rest);
    case "for-slot":
      return runCraftForSlotCommand(ctx, rest);
    case "omens":
      return handleCraftOmens(ctx, rest);
    case "base-price":
      return runCraftBasePriceCommand(ctx, rest);
    case "verify-playbook":
      return runCraftVerifyPlaybookCommand(ctx, rest);
    case "emulate":
      return runCraftEmulateCommand(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing craft subcommand. Expected one of: inspect, odds, plan, plan-v2, next, next-v2, sweetspot, buy-vs-craft, for-slot, omens, base-price, verify-playbook, emulate."
          : `Unknown craft subcommand '${echoArg(sub)}'. Expected one of: inspect, odds, plan, plan-v2, next, next-v2, sweetspot, buy-vs-craft, for-slot, omens, base-price, verify-playbook, emulate.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerCraftCommands(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "craft", handleCraftGroup);
}
