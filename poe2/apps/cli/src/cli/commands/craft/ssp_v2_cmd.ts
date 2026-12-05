// SPDX-License-Identifier: GPL-3.0-only
import {
  type CraftBaseQuoteRarity,
  cxToCraftPriceBook,
  orchestrateCraftV2,
} from "@pob4agents/analyzer";
import { AppError, checkInputItemRaw, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  DEFAULT_V2_GATE_CONFIG,
  type FinisherSpec,
  type FlexibleGoalGroupInput,
  type GoalSetInput,
  type HumanGateConfig,
  inspectItemText,
  type JackpotWhitelistDoc,
  type ModPoolEngine,
} from "@pob4agents/craft";
import { loadCraftEngine, loadCraftJackpotWhitelist } from "../../../assets/data_loader.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import {
  createCliSecurableMarketPricer,
  mergeDeduplicatedWarnings,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "../trade/helpers.js";
import { formatInspectMarkdown, serializeInspectionReport } from "./format.js";
import { rejectLegacyCraftTarget } from "./m2_m3.js";
import { formatCraftV2Markdown } from "./ssp_v2_format.js";

function parseFlexibleGroups(
  flexSpecs: readonly string[],
  defaultMinCount: number,
): FlexibleGoalGroupInput[] {
  const groups: FlexibleGoalGroupInput[] = [];
  for (const raw of flexSpecs) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const eqIdx = trimmed.indexOf(":");
    let minCount = defaultMinCount;
    let body = trimmed;
    if (eqIdx > 0 && /^\d+$/.test(trimmed.slice(0, eqIdx).trim())) {
      minCount = Math.max(1, Number(trimmed.slice(0, eqIdx).trim()));
      body = trimmed.slice(eqIdx + 1).trim();
    }
    const cands = body
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (cands.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Flexible group '${echoArg(trimmed)}' has no candidate mods; use '[K:]<mod1|mod2>'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (minCount > cands.length) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Flexible group '${echoArg(trimmed)}' requires minCount=${minCount}, exceeding its ${cands.length} candidate(s).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    groups.push({ candidates: cands, minCount });
  }
  return groups;
}

function parseBaseRarityFlag(raw: string | undefined): CraftBaseQuoteRarity | undefined {
  if (raw === undefined) return undefined;
  const low = raw.trim().toLowerCase();
  if (low === "normal" || low === "magic" || low === "any") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `--base-rarity must be normal, magic, or any (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function parseStrictFloatFlag(
  raw: string | undefined,
  flag: string,
  opts?: { readonly min?: number; readonly fallback?: number },
): number | undefined {
  if (raw !== undefined && raw.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flag}' requires a non-empty numeric value.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parseFloatFlag(raw, flag, opts);
}

function parseUnitProbFlag(raw: string | undefined, flag: string, minVal = 0): number | undefined {
  const val = parseStrictFloatFlag(raw, flag, { min: minVal });
  if (val !== undefined && val > 1) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `${flag} must be <= 1 (got ${val}).`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  return val;
}

function parseV2GateConfig(strings: ReadonlyMap<string, string>): Partial<HumanGateConfig> {
  const stepGate = parseUnitProbFlag(strings.get("--step-gate"), "--step-gate", 0);
  const fallbackK = parseIntFlag(strings.get("--fallback-k"), "--fallback-k", { min: 1, max: 20 });
  const maxRestarts = parseIntFlag(strings.get("--max-restarts"), "--max-restarts", {
    min: 1,
    max: 10_000,
  });
  const maxClicks = parseIntFlag(strings.get("--max-clicks"), "--max-clicks", {
    min: 1,
    max: 50_000,
  });
  return {
    stepProbGate: stepGate ?? DEFAULT_V2_GATE_CONFIG.stepProbGate,
    minFallbackActionsPerState: fallbackK ?? DEFAULT_V2_GATE_CONFIG.minFallbackActionsPerState,
    maxExpectedRestarts: maxRestarts ?? DEFAULT_V2_GATE_CONFIG.maxExpectedRestarts,
    maxExpectedClicks: maxClicks ?? DEFAULT_V2_GATE_CONFIG.maxExpectedClicks,
  };
}

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function parseJackpotResaleOverrides(rawSpecs: readonly string[]): Record<string, number> | null {
  if (rawSpecs.length === 0) return null;
  const entries: Array<readonly [string, number]> = [];
  for (const raw of rawSpecs) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `--jackpot-resale expects '<entryId>=<ex>' (got '${echoArg(trimmed)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const id = trimmed.slice(0, eqIdx).trim();
    const val = Number(trimmed.slice(eqIdx + 1).trim());
    if (id.length === 0 || FORBIDDEN_RECORD_KEYS.has(id) || !Number.isFinite(val) || val < 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `--jackpot-resale requires a valid entry id and finite non-negative Ex value (got '${echoArg(trimmed)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    entries.push([id, val]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

const MIRRORED_LINE_RE = /^\s*(?:Mirrored|已复制|已複製)\s*$/i;
const UNIDENTIFIED_LINE_RE = /^\s*(?:Unidentified|未鉴定|未鑑定)\s*$/i;

function assertCraftableClipboardText(rawText: string): void {
  for (const ln of rawText.split(/\r?\n/)) {
    if (MIRRORED_LINE_RE.test(ln)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot craft on a Mirrored item (already copied/locked).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (UNIDENTIFIED_LINE_RE.test(ln)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot craft on an Unidentified item; identify the item first.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
}

function collectKnownFamiliesBySlug(engine: ModPoolEngine): Map<string, Set<string>> {
  const bySlug = new Map<string, Set<string>>();
  for (const slug of Object.keys(engine.store.catalog.modsView.classes)) {
    const famSet = new Set<string>();
    for (const m of engine.getModTiers(slug, "normal")) {
      famSet.add(m.familyId);
      for (const f of m.families) famSet.add(f);
    }
    bySlug.set(slug, famSet);
  }
  return bySlug;
}

function parseFinisherSpec(strings: ReadonlyMap<string, string>): FinisherSpec | null {
  const divineProb = parseUnitProbFlag(strings.get("--divine-prob"), "--divine-prob", 0.001);
  const corruptProb = parseUnitProbFlag(strings.get("--corrupt-prob"), "--corrupt-prob", 0.001);
  const corruptCost = parseStrictFloatFlag(strings.get("--corrupt-cost"), "--corrupt-cost", {
    min: 0,
  });
  if (divineProb === undefined && corruptProb === undefined && corruptCost === undefined) {
    return null;
  }
  return {
    ...(divineProb !== undefined ? { divineRollHitProb: divineProb } : {}),
    ...(corruptProb !== undefined ? { finalCorruptSuccessProb: corruptProb } : {}),
    ...(corruptCost !== undefined ? { finalCorruptCostEx: corruptCost } : {}),
    label: strings.get("--finisher-label")?.trim() || undefined,
  };
}

function resolveJackpotConfig(
  ctx: CliCommandContext,
  enableFlag: boolean,
  customFile: string | undefined,
  resaleOverrides: Record<string, number> | null,
  engine: ModPoolEngine,
): { readonly enabled: boolean; readonly doc: JackpotWhitelistDoc | null } {
  if (customFile !== undefined && customFile.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--jackpot-file' requires a non-empty file path (omit it and pass '--jackpot' to use the packaged whitelist).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const enabled = enableFlag || customFile !== undefined || resaleOverrides !== null;
  if (!enabled) {
    return { enabled: false, doc: null };
  }
  const knownBaseSlugs = new Set(Object.keys(engine.store.catalog.modsView.classes));
  const knownFamiliesBySlug = collectKnownFamiliesBySlug(engine);
  const doc = loadCraftJackpotWhitelist(customFile, {
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
    expectedPatch: engine.patch,
    knownBaseSlugs,
    knownFamiliesBySlug,
  });
  return { enabled: true, doc };
}

export async function runCraftPlanV2Command(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  rejectLegacyCraftTarget(args);
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--compare-market", "--compare-v1", "--jackpot"],
      strings: [
        "--base",
        "--ilvl",
        "--flex-min",
        "--base-cost",
        "--base-rarity",
        "--base-stock",
        "--buy-price",
        "--fractured-buyout",
        "--fractured-target",
        "--step-gate",
        "--fallback-k",
        "--max-restarts",
        "--max-clicks",
        "--jackpot-file",
        "--divine-prob",
        "--corrupt-prob",
        "--corrupt-cost",
        "--finisher-label",
        "--sims",
        "--seed",
        "--realm",
        "--league",
      ],
      multiples: ["--want", "--flex", "--exclude", "--jackpot-resale"],
    },
    "craft plan-v2",
  );

  const baseName = parsed.strings.get("--base");
  if (baseName === undefined || baseName.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft plan-v2 requires --base <BaseName>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const wants = parsed.multiples.get("--want") ?? [];
  const flexRaw = parsed.multiples.get("--flex") ?? [];
  const flexMin =
    parseIntFlag(parsed.strings.get("--flex-min"), "--flex-min", { min: 1, max: 8, fallback: 1 }) ??
    1;
  const flexGroups = parseFlexibleGroups(flexRaw, flexMin);
  if (wants.length === 0 && flexGroups.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft plan-v2 requires at least one --want <mod> or --flex <mod1|mod2>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ilvl =
    parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100, fallback: 82 }) ?? 82;
  const baseCostEx = parseStrictFloatFlag(parsed.strings.get("--base-cost"), "--base-cost", {
    min: 0,
  });
  const baseRarity = parseBaseRarityFlag(parsed.strings.get("--base-rarity"));
  const baseStockCount = parseIntFlag(parsed.strings.get("--base-stock"), "--base-stock", {
    min: 0,
  });
  const buyPriceEx = parseStrictFloatFlag(parsed.strings.get("--buy-price"), "--buy-price", {
    min: 0,
  });
  const fracturedBuyoutEx = parseStrictFloatFlag(
    parsed.strings.get("--fractured-buyout"),
    "--fractured-buyout",
    { min: 0 },
  );
  const fracturedTarget = parsed.strings.get("--fractured-target")?.trim() || null;
  const nSims =
    parseIntFlag(parsed.strings.get("--sims"), "--sims", { min: 20, max: 50_000, fallback: 600 }) ??
    600;
  const seed = parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42;
  const excluded = parsed.multiples.get("--exclude") ?? [];
  const compareMarket = parsed.booleans.get("--compare-market") === true;
  const compareV1 = parsed.booleans.get("--compare-v1") === true;

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const cxBook = await resolveCliCxPriceBook(ctx, league);
  const pb = cxToCraftPriceBook(cxBook, excluded);
  const pricer = compareMarket
    ? createCliSecurableMarketPricer(ctx, realm, league, cxBook)
    : undefined;
  const jpResale = parseJackpotResaleOverrides(parsed.multiples.get("--jackpot-resale") ?? []);
  const jp = resolveJackpotConfig(
    ctx,
    parsed.booleans.get("--jackpot") === true,
    parsed.strings.get("--jackpot-file"),
    jpResale,
    engine,
  );

  const goalSet: GoalSetInput = { mustHave: wants, flexibleGroups: flexGroups };
  const staleWarning = engine.resolveBaseDetailed(baseName).staleBaseWarning;
  const res = await orchestrateCraftV2({
    engine,
    baseName,
    ilvl,
    goalSet,
    realm,
    pricer,
    priceBook: pb,
    baseCostEx,
    baseRarity,
    baseStockCount: baseStockCount ?? null,
    buyPriceEx: buyPriceEx ?? null,
    fracturedBaseBuyoutEx: fracturedBuyoutEx ?? null,
    fracturedTarget,
    gateConfig: parseV2GateConfig(parsed.strings),
    finisher: parseFinisherSpec(parsed.strings),
    jackpotWhitelist: jp.doc,
    jackpotResaleOverridesEx: jpResale,
    enableJackpot: jp.enabled,
    compareWithV1: compareV1,
    nSims,
    seed,
  });

  const tradeWarnings = pricer !== undefined ? pricer.getTradeWarnings() : [];
  const staleNotes = staleWarning !== null ? [staleWarning.message] : [];
  const mergedWarnings = mergeDeduplicatedWarnings(res.warnings, tradeWarnings, staleNotes);
  if (!res.plan.feasible) {
    throw new AppError(
      "POE2-CRAFT-UNREACHABLE",
      "InvalidArgs",
      res.plan.infeasibleReason ??
        `Crafting goal is unreachable for ${res.plan.baseType} (ilvl ${res.plan.ilvl}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          feasible: false,
          recommendedProfile: res.plan.recommendedProfile,
          baseType: res.plan.baseType,
          baseSlug: res.plan.baseSlug,
          ilvl: res.plan.ilvl,
          graphStats: res.plan.graphStats,
          warnings: mergedWarnings,
        },
      },
    );
  }
  const md = formatCraftV2Markdown(res.plan, "PoE2 Crafting Hypergraph SSP Plan (v2)", {
    extraWarnings: mergedWarnings,
    v1Comparison: res.v1Comparison,
    lang: resolveDisplayLang(ctx),
  });

  return emitCommandOutput(
    ctx,
    {
      ...res.plan,
      warnings: mergedWarnings,
      cxSource: cxBook.sourceSummary,
      securableLocked: res.securableLocked,
      authTier: res.authTier,
      ...(res.finishedQuote !== null ? { finishedQuote: res.finishedQuote } : {}),
      ...(res.normalBaseQuote !== null ? { normalBaseQuote: res.normalBaseQuote } : {}),
      ...(res.v1Comparison !== null ? { v1Comparison: res.v1Comparison } : {}),
      ...(staleWarning !== null ? { staleBaseWarning: staleWarning } : {}),
    },
    md,
  );
}

export async function runCraftNextV2Command(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  rejectLegacyCraftTarget(args);
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--clipboard", "--compare-market", "--compare-v1", "--jackpot"],
      strings: [
        "--text",
        "--file",
        "--base",
        "--ilvl",
        "--flex-min",
        "--base-cost",
        "--base-rarity",
        "--base-stock",
        "--buy-price",
        "--fractured-buyout",
        "--fractured-target",
        "--step-gate",
        "--fallback-k",
        "--max-restarts",
        "--max-clicks",
        "--jackpot-file",
        "--divine-prob",
        "--corrupt-prob",
        "--corrupt-cost",
        "--finisher-label",
        "--sims",
        "--seed",
        "--realm",
        "--league",
      ],
      multiples: ["--want", "--flex", "--exclude", "--jackpot-resale"],
    },
    "craft next-v2",
  );

  const wants = parsed.multiples.get("--want") ?? [];
  const flexRaw = parsed.multiples.get("--flex") ?? [];
  const flexMin =
    parseIntFlag(parsed.strings.get("--flex-min"), "--flex-min", { min: 1, max: 8, fallback: 1 }) ??
    1;
  const flexGroups = parseFlexibleGroups(flexRaw, flexMin);
  if (wants.length === 0 && flexGroups.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft next-v2 requires at least one --want <mod> or --flex <mod1|mod2>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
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
  checkInputItemRaw(resolved.content, { expectedGame: "poe2" });
  assertCraftableClipboardText(resolved.content);
  const rep = inspectItemText(resolved.content, engine, {
    ...(baseOverride !== undefined ? { baseOverride } : {}),
    ...(ilvlOverride !== undefined ? { ilvlOverride } : {}),
  });
  if (rep.document.mirrored) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot craft on a Mirrored item (already copied/locked).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (rep.document.unidentified) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot craft on an Unidentified item; identify the item first.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const cxBook = await resolveCliCxPriceBook(ctx, league);
  const excluded = parsed.multiples.get("--exclude") ?? [];
  const pb = cxToCraftPriceBook(cxBook, excluded);
  const compareMarket = parsed.booleans.get("--compare-market") === true;
  const pricer = compareMarket
    ? createCliSecurableMarketPricer(ctx, realm, league, cxBook)
    : undefined;
  const jpResale = parseJackpotResaleOverrides(parsed.multiples.get("--jackpot-resale") ?? []);
  const jp = resolveJackpotConfig(
    ctx,
    parsed.booleans.get("--jackpot") === true,
    parsed.strings.get("--jackpot-file"),
    jpResale,
    engine,
  );

  const res = await orchestrateCraftV2({
    engine,
    baseName: rep.state.base.name,
    ilvl: rep.state.ilvl,
    goalSet: { mustHave: wants, flexibleGroups: flexGroups },
    startingState: rep.state,
    realm,
    pricer,
    priceBook: pb,
    baseCostEx: parseStrictFloatFlag(parsed.strings.get("--base-cost"), "--base-cost", { min: 0 }),
    baseRarity: parseBaseRarityFlag(parsed.strings.get("--base-rarity")),
    baseStockCount:
      parseIntFlag(parsed.strings.get("--base-stock"), "--base-stock", { min: 0 }) ?? null,
    buyPriceEx:
      parseStrictFloatFlag(parsed.strings.get("--buy-price"), "--buy-price", { min: 0 }) ?? null,
    fracturedBaseBuyoutEx:
      parseStrictFloatFlag(parsed.strings.get("--fractured-buyout"), "--fractured-buyout", {
        min: 0,
      }) ?? null,
    fracturedTarget: parsed.strings.get("--fractured-target")?.trim() || null,
    gateConfig: parseV2GateConfig(parsed.strings),
    finisher: parseFinisherSpec(parsed.strings),
    jackpotWhitelist: jp.doc,
    jackpotResaleOverridesEx: jpResale,
    enableJackpot: jp.enabled,
    compareWithV1: parsed.booleans.get("--compare-v1") === true,
    nSims:
      parseIntFlag(parsed.strings.get("--sims"), "--sims", {
        min: 20,
        max: 50_000,
        fallback: 400,
      }) ?? 400,
    seed: parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42,
  });

  const tradeWarnings = pricer !== undefined ? pricer.getTradeWarnings() : [];
  const mergedWarnings = mergeDeduplicatedWarnings(res.warnings, tradeWarnings);
  if (!res.plan.feasible) {
    throw new AppError(
      "POE2-CRAFT-UNREACHABLE",
      "InvalidArgs",
      res.plan.infeasibleReason ??
        `Crafting goal is unreachable from current item (${res.plan.baseType}, ilvl ${res.plan.ilvl}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          feasible: false,
          recommendedProfile: res.plan.recommendedProfile,
          baseType: res.plan.baseType,
          baseSlug: res.plan.baseSlug,
          ilvl: res.plan.ilvl,
          graphStats: res.plan.graphStats,
          warnings: mergedWarnings,
        },
      },
    );
  }
  const md = `${formatInspectMarkdown(rep)}\n\n${formatCraftV2Markdown(
    res.plan,
    "PoE2 Next-Step Hypergraph Evaluation (v2)",
    {
      extraWarnings: mergedWarnings,
      v1Comparison: res.v1Comparison,
      lang: resolveDisplayLang(ctx),
    },
  )}`;

  return emitCommandOutput(
    ctx,
    {
      ...res.plan,
      warnings: mergedWarnings,
      cxSource: cxBook.sourceSummary,
      securableLocked: res.securableLocked,
      authTier: res.authTier,
      inspection: serializeInspectionReport(rep),
      ...(res.normalBaseQuote !== null ? { normalBaseQuote: res.normalBaseQuote } : {}),
      ...(res.finishedQuote !== null ? { finishedQuote: res.finishedQuote } : {}),
      ...(res.v1Comparison !== null ? { v1Comparison: res.v1Comparison } : {}),
    },
    md,
  );
}
