// SPDX-License-Identifier: GPL-3.0-only
import {
  type BuyVsCraftOrchestratorReport,
  type CraftForSlotReport,
  type CraftSlotCandidateBundle,
  cxToCraftPriceBook,
  optimizeCraftForSlot,
  orchestrateBuyVsCraft,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import { computeIlvlSweetspot } from "@pob4agents/craft";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import { loadCraftEngine, parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { fetchLiveSlotRedTextGateWarning, isNoBuildError } from "../live_build.js";
import {
  createCliSecurableMarketPricer,
  mergeDeduplicatedWarnings,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "../trade/helpers.js";
import { formatSweetspotMarkdown } from "./format.js";

export function rejectLegacyCraftTarget(args: readonly string[]): void {
  for (const token of args) {
    if (token === "--") {
      break;
    }
    if (token === "--target" || token.startsWith("--target=")) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`pob2 craft` uses repeatable `--want <mod>` for target modifiers (`--target` is reserved for daemon build slots).",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: 'Replace `--target` with `--want`, e.g. `--want "T2 maximum Life"`.',
          ruleId: "POE2_CLI_CRAFT_TARGET_TO_WANT",
        },
      );
    }
  }
}

export function runCraftSweetspotCommand(ctx: CliCommandContext, args: readonly string[]): number {
  rejectLegacyCraftTarget(args);
  const parsed = parseSubFlags(
    args,
    {
      strings: ["--base", "--lever", "--max-ilvl", "--baseline-ilvl", "--max-blocked"],
      multiples: ["--want", "--omen"],
    },
    "craft sweetspot",
  );
  const baseName = parsed.strings.get("--base");
  const wants = parsed.multiples.get("--want") ?? [];
  if (baseName === undefined || baseName.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft sweetspot requires --base <BaseName>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (wants.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft sweetspot requires at least one --want <mod>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const maxSearchIlvl = parseIntFlag(parsed.strings.get("--max-ilvl"), "--max-ilvl", {
    min: 1,
    max: 100,
  });
  const baselineIlvl = parseIntFlag(parsed.strings.get("--baseline-ilvl"), "--baseline-ilvl", {
    min: 1,
    max: 100,
  });
  const maxBlockedMods = parseIntFlag(parsed.strings.get("--max-blocked"), "--max-blocked", {
    min: 1,
    max: 100,
  });
  const leverName = parsed.strings.get("--lever");
  const omens = parsed.multiples.get("--omen");

  const report = computeIlvlSweetspot(engine, baseName, wants, {
    ...(maxSearchIlvl !== undefined ? { maxSearchIlvl } : {}),
    ...(baselineIlvl !== undefined ? { baselineIlvl } : {}),
    ...(maxBlockedMods !== undefined ? { maxBlockedMods } : {}),
    ...(leverName !== undefined ? { leverName } : {}),
    ...(omens !== undefined ? { omens } : {}),
  });

  return emitCommandOutput(
    ctx,
    { ...report },
    formatSweetspotMarkdown(report, { engine, lang: resolveDisplayLang(ctx) }),
  );
}

function formatBuyVsCraftMarkdown(
  rep: BuyVsCraftOrchestratorReport,
  warnings: readonly string[],
): string {
  const cmp = rep.comparison;
  const verdict = cmp !== null ? cmp.recommendation : "unmeasured";
  const normalExpStr =
    rep.normalPlan.expectedCostEx !== null &&
    rep.normalPlan.p50CostEx !== null &&
    rep.normalPlan.p80CostEx !== null
      ? `**${rep.normalPlan.expectedCostEx.toFixed(1)} Ex** (P50=${rep.normalPlan.p50CostEx.toFixed(1)}, P80=${rep.normalPlan.p80CostEx.toFixed(1)})`
      : "N/A (unmeasured target weight)";
  const lines = [
    `### PoE2 Buy-vs-Craft (#23) — ${rep.baseName} (ilvl ${rep.ilvl}) | Verdict: \`${verdict}\``,
    `- Targets: ${rep.targets.join(", ")} | authTier=\`${rep.authTier}\` | securableLocked=true`,
    `- Normal craft expected: ${normalExpStr}`,
    ...(cmp !== null
      ? [
          `- Best acquisition: **${cmp.bestExpectedEx.toFixed(1)} Ex** | Savings vs 2nd best: ${cmp.savingsVsSecondBestEx.toFixed(1)} Ex`,
        ]
      : []),
  ];
  if (rep.finishedQuote !== null) {
    lines.push(
      `- Market finished quote (securable): median=${rep.finishedQuote.medianEx ?? "N/A"} Ex (samples=${rep.finishedQuote.sampleCount})`,
    );
  }
  for (const w of warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

function formatCraftForSlotMarkdown(rep: CraftForSlotReport, warnings: readonly string[]): string {
  const lines = [
    `### PoE2 Craft For-Slot M3 (#18) — ${rep.slot} (Budget=${rep.budgetEx} Ex | Gradient=${rep.gradientUsed} | WithinBudget=${rep.withinBudgetCount}/${rep.candidates.length})`,
  ];
  for (const c of rep.candidates.slice(0, 10)) {
    const tag = c.bestAcquisitionEx === null ? "UNMEASURED" : c.withinBudget ? "OK" : "OVER";
    const expStr = c.expectedCostEx !== null ? `${c.expectedCostEx} Ex` : "N/A";
    const p80Str = c.p80CostEx !== null ? `${c.p80CostEx} Ex` : "N/A";
    lines.push(
      `- #${c.rank} [${tag}] ${c.label}: expected=${expStr} (P80=${p80Str}), verdict=\`${c.recommendation}\`, optIlvl=${c.optimalIlvl ?? c.requestedIlvl}`,
    );
  }
  for (const w of warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

export async function runCraftBuyVsCraftCommand(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--base",
        "--ilvl",
        "--realm",
        "--league",
        "--base-cost",
        "--fractured-target",
        "--sims",
        "--seed",
      ],
      multiples: ["--want", "--exclude"],
    },
    "craft buy-vs-craft",
  );
  const baseName = parsed.strings.get("--base");
  const wants = parsed.multiples.get("--want") ?? [];
  if (baseName === undefined || baseName.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft buy-vs-craft requires --base <BaseName>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (wants.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft buy-vs-craft requires at least one --want <mod>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const ilvl =
    parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100, fallback: 82 }) ?? 82;
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const baseCostEx = parseFloatFlag(parsed.strings.get("--base-cost"), "--base-cost", { min: 0 });
  const fracturedTargetIndex = parseIntFlag(
    parsed.strings.get("--fractured-target"),
    "--fractured-target",
    { min: 0 },
  );
  const nSims =
    parseIntFlag(parsed.strings.get("--sims"), "--sims", { min: 10, max: 50_000, fallback: 300 }) ??
    300;
  const seed = parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42;
  const excluded = parsed.multiples.get("--exclude") ?? [];

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const cxBook = await resolveCliCxPriceBook(ctx, league, realm);
  const pricer = createCliSecurableMarketPricer(ctx, realm, league, cxBook);
  const priceBook = cxToCraftPriceBook(cxBook, excluded);

  const report = await orchestrateBuyVsCraft({
    engine,
    baseName,
    ilvl,
    targets: wants,
    realm,
    pricer,
    priceBook,
    baseCostEx,
    fracturedTargetIndex,
    nSims,
    seed,
  });

  const warnings = mergeDeduplicatedWarnings(report.warnings, pricer.getTradeWarnings());
  return emitCommandOutput(
    ctx,
    { ...report, warnings, cxSource: cxBook.sourceSummary },
    formatBuyVsCraftMarkdown(report, warnings),
  );
}

/** A candidate as the CLI builds it: plain-text targets, so it also goes over the daemon RPC. */
interface CraftCandidate extends CraftSlotCandidateBundle {
  readonly targets: readonly string[];
}

function parseCandidatesJson(raw: unknown): CraftCandidate[] {
  if (!Array.isArray(raw)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "--candidates must be a JSON array of { label, baseName, ilvl, targets } objects.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const out: CraftCandidate[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const baseName = typeof entry.baseName === "string" ? entry.baseName.trim() : "";
    const targets = Array.isArray(entry.targets)
      ? entry.targets.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    if (baseName.length === 0 || targets.length === 0) continue;
    out.push({
      label:
        typeof entry.label === "string" && entry.label.trim().length > 0
          ? entry.label.trim()
          : `${baseName} (${targets.join(", ")})`,
      baseName,
      ilvl: typeof entry.ilvl === "number" && Number.isFinite(entry.ilvl) ? entry.ilvl : 82,
      targets,
      estimatedDpsGainPct:
        typeof entry.estimatedDpsGainPct === "number" ? entry.estimatedDpsGainPct : undefined,
      estimatedEhpGainPct:
        typeof entry.estimatedEhpGainPct === "number" ? entry.estimatedEhpGainPct : undefined,
    });
  }
  return out;
}

export async function runCraftForSlotCommand(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--slot",
        "--budget",
        "--base",
        "--ilvl",
        "--candidates",
        "--realm",
        "--league",
        "--target",
        "--sims",
        "--seed",
      ],
      multiples: ["--want", "--exclude"],
    },
    "craft for-slot",
  );

  const rawSlot = parsed.strings.get("--slot");
  if (rawSlot === undefined || rawSlot.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft for-slot requires --slot <EquipmentSlot>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "craft for-slot" });
  const budgetEx =
    parseFloatFlag(parsed.strings.get("--budget"), "--budget", {
      min: 0.01,
      fallback: 100,
    }) ?? 100;
  const ilvl =
    parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100, fallback: 82 }) ?? 82;
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(ctx, realm, parsed.strings.get("--league"));
  const nSims =
    parseIntFlag(parsed.strings.get("--sims"), "--sims", { min: 10, max: 50_000, fallback: 250 }) ??
    250;
  const seed = parseIntFlag(parsed.strings.get("--seed"), "--seed", { fallback: 42 }) ?? 42;
  const excluded = parsed.multiples.get("--exclude") ?? [];

  let candidates: CraftCandidate[] = [];
  const candidatesRaw = parsed.strings.get("--candidates");
  if (candidatesRaw !== undefined) {
    candidates = parseCandidatesJson(parseJsonOrFile(candidatesRaw, ctx.cwd));
  } else {
    const baseName = parsed.strings.get("--base");
    const wants = parsed.multiples.get("--want") ?? [];
    if (baseName !== undefined && wants.length > 0) {
      candidates = [
        {
          label: `${baseName} (${wants.join(" + ")})`,
          baseName,
          ilvl,
          targets: wants,
        },
      ];
    }
  }

  if (candidates.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "craft for-slot requires --candidates <json|@file> OR --base <Base> --want <mod>...",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const explicitTarget = parsed.strings.get("--target");
  // Prefer live daemon gradient optimization when a daemon is already running and online/build loaded.
  if (!ctx.flags.offline && readDaemonState(ctx.runtimeDir) !== null) {
    try {
      const target = resolveTargetSlot(explicitTarget, ctx.env);
      const liveRes = await callDaemon(
        "craft_for_slot",
        {
          target,
          slot: canonSlot,
          budgetEx,
          candidates,
          realm,
          nSims,
          seed,
          ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
          ...(ctx.flags.autonomous ? { autonomous: true } : {}),
        },
        {
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          platform: ctx.options.platform,
          autoStart: false,
          timeoutMs: 90_000,
        },
      );
      const liveWarnings = Array.isArray(liveRes.warnings)
        ? liveRes.warnings.filter((w): w is string => typeof w === "string" && w.length > 0)
        : [];
      const liveMd = [
        `### PoE2 Craft For-Slot M3 (#18) — ${canonSlot} (live daemon)`,
        ...liveWarnings.map((w) => `- [warning] ${w}`),
      ].join("\n");
      return emitCommandOutput(ctx, liveRes, liveMd);
    } catch (err) {
      if (err instanceof AppError && err.code === "RED_TEXT_GATE_REQUIRED") {
        throw err;
      }
      if (explicitTarget !== undefined && isNoBuildError(err)) {
        throw err;
      }
      // Fall through gracefully to offline/pricer optimization.
    }
  }

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const cxBook = await resolveCliCxPriceBook(ctx, league, realm);
  const pricer = createCliSecurableMarketPricer(ctx, realm, league, cxBook);
  const priceBook = cxToCraftPriceBook(cxBook, excluded);

  const report = await optimizeCraftForSlot({
    slot: canonSlot,
    budgetEx,
    engine,
    candidates,
    pricer,
    priceBook,
    realm,
    nSims,
    seed,
  });
  const gateWarn = await fetchLiveSlotRedTextGateWarning(
    ctx,
    resolveTargetSlot(explicitTarget, ctx.env),
  );
  const warnings = mergeDeduplicatedWarnings(
    report.warnings,
    pricer.getTradeWarnings(),
    gateWarn !== null ? [gateWarn] : [],
  );
  return emitCommandOutput(
    ctx,
    { ...report, warnings, cxSource: cxBook.sourceSummary },
    formatCraftForSlotMarkdown(report, warnings),
  );
}
