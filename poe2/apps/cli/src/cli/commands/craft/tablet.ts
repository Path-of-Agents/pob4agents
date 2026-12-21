// SPDX-License-Identifier: GPL-3.0-only
import { performance } from "node:perf_hooks";
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  normalizeLookupKey,
  ownValue,
} from "@pob4agents/core";
import { inspectItemText } from "@pob4agents/craft";
import { priceSingleItem } from "@pob4agents/market";
import { lockSecurableQuery } from "@pob4agents/market/pure";
import {
  type BuildStatsSnapshot,
  canonicalUniqueName,
  compileTabletRegex,
  extractBuildStatsSnapshot,
  inspectTablet,
  parseBudget,
  parseRealm,
  parseStrategy,
  planTablet,
  type Realm,
  STRATEGY_BASES,
  TABLET_UNIQUE_BASE_MAP,
  TABLET_VERSION_CONFIG,
  type TabletRegexPreset,
} from "@pob4agents/solvers";
import {
  loadCraftEngine,
  loadTrade2MetaBundle,
  parseJsonOrFile,
} from "../../../assets/data_loader.js";
import { callDaemon, isPidAlive, readDaemonState } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { loadOfflineBuildInput, parsePlayerStatsFromXml } from "../builds/rebalance_xml.js";
import { isNoBuildError } from "../live_build.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  resolveCliCxPriceBook,
} from "../trade/helpers.js";

function parseTabletPreset(raw: string | undefined): TabletRegexPreset {
  if (raw === undefined) {
    return "strategy";
  }
  const low = raw.trim().toLowerCase();
  if (low === "strategy" || low === "full_charge" || low === "safe_exclude") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --preset '${echoArg(raw)}' (expected strategy|full_charge|safe_exclude).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

async function resolveTabletPlanBuildSnapshot(
  ctx: CliCommandContext,
  parsed: ReturnType<typeof parseSubFlags>,
): Promise<BuildStatsSnapshot | undefined> {
  const buildSummaryRaw = parsed.strings.get("--build-summary");
  const buildFileRaw = parsed.strings.get("--build");
  if (buildSummaryRaw !== undefined && buildFileRaw !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Use either --build-summary or --build, not both.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (buildSummaryRaw !== undefined) {
    const rawDoc = parseJsonOrFile(buildSummaryRaw, ctx.cwd);
    const snapRes = extractBuildStatsSnapshot(rawDoc);
    if (!snapRes.ok) {
      throw snapRes.error;
    }
    return snapRes.value;
  }
  if (buildFileRaw !== undefined) {
    const loaded = loadOfflineBuildInput(buildFileRaw, ctx.cwd);
    const rawDoc: unknown =
      loaded.kind === "json" ? JSON.parse(loaded.rawText) : parsePlayerStatsFromXml(loaded.rawText);
    const snapRes = extractBuildStatsSnapshot(rawDoc);
    if (!snapRes.ok) {
      throw snapRes.error;
    }
    return snapRes.value;
  }

  const explicitTarget = parsed.strings.get("--target");
  const state = readDaemonState(ctx.runtimeDir);
  if (state === null || !isPidAlive(state.pid)) {
    return undefined;
  }
  const target = resolveTargetSlot(explicitTarget, ctx.env);
  try {
    const summaryRes = await callDaemon(
      "summary",
      { target },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        autoStart: false,
        timeoutMs: 15_000,
      },
    );
    const snapRes = extractBuildStatsSnapshot(summaryRes);
    return snapRes.ok ? snapRes.value : undefined;
  } catch (err) {
    if (explicitTarget !== undefined && isNoBuildError(err)) {
      throw err;
    }
    return undefined;
  }
}

async function handleTabletPlan(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--unique-map", "--tower"],
      strings: [
        "--strategy",
        "--realm",
        "--slots",
        "--waystone-mods",
        "--budget",
        "--build-summary",
        "--build",
        "--target",
        "--unique",
        "--min-uses",
        "--meta-dir",
      ],
    },
    "tablet plan",
  );

  const stratRaw = parsed.strings.get("--strategy");
  if (stratRaw === undefined || stratRaw.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tablet plan requires --strategy <breach|ritual|abyss|delirium|expedition|boss|temple|xp|safe>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const stratRes = parseStrategy(stratRaw);
  if (!stratRes.ok) {
    throw stratRes.error;
  }
  const realmRes = parseRealm(parsed.strings.get("--realm") ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const budgetRes = parseBudget(parsed.strings.get("--budget") ?? "mid");
  if (!budgetRes.ok) {
    throw budgetRes.error;
  }

  const slots = parseIntFlag(parsed.strings.get("--slots"), "--slots", { min: 1, max: 6 });
  const waystoneMods = parseIntFlag(parsed.strings.get("--waystone-mods"), "--waystone-mods", {
    min: 0,
    max: 12,
    ...(slots === undefined ? { fallback: 6 } : {}),
  });
  const minUses = parseIntFlag(parsed.strings.get("--min-uses"), "--min-uses", {
    min: 1,
    max: 10,
  });
  const uniqueName = parsed.strings.get("--unique");
  const uniqueMap = parsed.booleans.get("--unique-map") === true;
  const isTower = parsed.booleans.get("--tower") === true;

  const buildSummarySnapshot = await resolveTabletPlanBuildSnapshot(ctx, parsed);

  const metaBundle = loadTrade2MetaBundle(realmRes.value, {
    assetsDir: ctx.options.assetsDir,
    metaDir: parsed.strings.get("--meta-dir") ?? ctx.options.metaDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const plan = planTablet({
    strategy: stratRes.value,
    realm: realmRes.value,
    targetMeta: metaBundle.targetMeta,
    intlMeta: metaBundle.intlMeta,
    ...(slots !== undefined ? { slots } : {}),
    ...(waystoneMods !== undefined ? { waystoneMods } : {}),
    budget: budgetRes.value,
    buildSummary: buildSummarySnapshot,
    uniqueName: uniqueName ?? null,
    ...(uniqueMap ? { uniqueMap: true } : {}),
    ...(isTower ? { isTower: true } : {}),
    minUses,
  });

  const canonUnique = canonicalUniqueName(uniqueName);
  const rawCanonBase =
    (canonUnique !== null ? ownValue(TABLET_UNIQUE_BASE_MAP, canonUnique) : undefined) ??
    STRATEGY_BASES[stratRes.value][0] ??
    null;
  const canonicalBase =
    rawCanonBase !== null && metaBundle.targetMeta.canonicalToLocal.has(rawCanonBase)
      ? rawCanonBase
      : null;
  const localizedBase = plan.recommendedBases[0] ?? null;

  const payload: Record<string, unknown> = {
    ...plan,
    canonicalBase,
    localizedBase,
    uniqueName: plan.uniqueOverride,
  };

  const lines = [
    `### PoE2 Tablet Plan (${plan.strategy} | realm=${plan.realm} | league=${plan.league})`,
    `- Waystone mods: ${plan.waystoneMods} -> unlocked slots: ${plan.unlockedSlots} | budget=${plan.budget}`,
    `- Bases: ${plan.recommendedBases.join(", ")} | minUsesApplied=${plan.minUsesApplied}`,
    `- Instant Buyout URL (securable): ${plan.tradeUrl}`,
  ];
  if (plan.fallbackApplied) {
    lines.push(`- [1.0 Drift Fallback] ${plan.driftWarnings.join(" ; ")}`);
  }
  const strategyNote = ownValue(TABLET_VERSION_CONFIG.strategyNotes, plan.strategy) ?? "";
  if (strategyNote.length > 0) {
    lines.push(`- [1.0 note] ${strategyNote}`);
  }
  for (const hint of plan.mapHints) {
    lines.push(`- [hint] ${hint}`);
  }
  for (const bw of plan.buildWarnings) {
    lines.push(`- [${bw.severity.toUpperCase()} ${bw.code}] ${bw.message}`);
  }
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function normalizeTabletModKey(rawModText: string): string {
  return rawModText
    .split(/\r?\n/)
    .map((line) => normalizeLookupKey(line))
    .filter((line) => line.length > 0)
    .join("\n");
}

function buildCraftTabletSideResolver(
  ctx: CliCommandContext,
  rawText: string,
): ((modLine: string, index: number) => "prefix" | "suffix" | null) | undefined {
  let rep: ReturnType<typeof inspectItemText>;
  try {
    const engine = loadCraftEngine({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    rep = inspectItemText(rawText, engine);
  } catch (err) {
    if (err instanceof AppError && err.code !== "POE2-CROSS-GAME-BLOCK") {
      return undefined;
    }
    throw err;
  }
  if (rep.itemCategory !== "tablet" || rep.rarity === "UNIQUE") {
    return undefined;
  }
  const sidesByKey = new Map<string, Array<"prefix" | "suffix">>();
  const recordResolved = (rawModText: string, side: "prefix" | "suffix"): void => {
    const key = normalizeTabletModKey(rawModText);
    if (key.length === 0) {
      return;
    }
    const list = sidesByKey.get(key);
    if (list === undefined) {
      sidesByKey.set(key, [side]);
    } else {
      list.push(side);
    }
  };
  for (const mod of rep.prefixes) {
    if (mod.resolved) {
      recordResolved(mod.rawText, "prefix");
    }
  }
  for (const mod of rep.suffixes) {
    if (mod.resolved) {
      recordResolved(mod.rawText, "suffix");
    }
  }
  if (sidesByKey.size === 0) {
    return undefined;
  }

  // Deterministic index-keyed resolution: idempotent across repeated calls with the same (modLine, index).
  const assignedByIndex = new Map<number, "prefix" | "suffix" | null>();
  const usedCountByKey = new Map<string, number>();
  return (modLine: string, index: number): "prefix" | "suffix" | null => {
    const existing = assignedByIndex.get(index);
    if (existing !== undefined) {
      return existing;
    }
    const key = normalizeTabletModKey(modLine);
    const list = sidesByKey.get(key);
    if (list === undefined || list.length === 0) {
      assignedByIndex.set(index, null);
      return null;
    }
    const used = usedCountByKey.get(key) ?? 0;
    const resolved = used < list.length ? (list[used] ?? null) : null;
    if (resolved !== null) {
      usedCountByKey.set(key, used + 1);
    }
    assignedByIndex.set(index, resolved);
    return resolved;
  };
}

export function inspectTabletWithCraftPool(
  ctx: CliCommandContext,
  rawText: string,
  targetMeta: Parameters<typeof inspectTablet>[0]["targetMeta"],
  realm: Realm | undefined,
): ReturnType<typeof inspectTablet> {
  const resolveAffixSide = buildCraftTabletSideResolver(ctx, rawText);
  return inspectTablet({
    text: rawText,
    targetMeta,
    realm,
    ...(resolveAffixSide !== undefined ? { resolveAffixSide } : {}),
  });
}

async function handleTabletInspect(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--price", "--clipboard"],
      strings: ["--text", "--file", "--realm", "--meta-dir"],
    },
    "tablet inspect",
  );

  const resolvedInput = resolveCliInput({
    inline: parsed.strings.get("--text") ?? parsed.positionals[0],
    filePath: parsed.strings.get("--file"),
    useClipboard: parsed.booleans.get("--clipboard") === true,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });

  const explicitRealmRaw = parsed.strings.get("--realm");
  const realmRes = parseRealm(explicitRealmRaw ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }

  const metaBundle = loadTrade2MetaBundle(realmRes.value, {
    assetsDir: ctx.options.assetsDir,
    metaDir: parsed.strings.get("--meta-dir") ?? ctx.options.metaDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  let inspected: ReturnType<typeof inspectTablet>;
  try {
    inspected = inspectTabletWithCraftPool(
      ctx,
      resolvedInput.content,
      metaBundle.targetMeta,
      explicitRealmRaw !== undefined ? realmRes.value : undefined,
    );
  } catch (err) {
    if (
      resolvedInput.fromClipboard &&
      err instanceof AppError &&
      err.code === "POE2-CROSS-GAME-BLOCK"
    ) {
      throw new CrossGameError({
        trigger: "clipboard item",
        error:
          "Clipboard item belongs to Path of Exile 1; PoE2 `tablet inspect` supports Path of Exile 2 tablets only.",
        remediation: err.remediation ?? "Copy a Path of Exile 2 Precursor Tablet with Ctrl+C.",
        ...(err.ruleId !== undefined ? { ruleId: err.ruleId } : {}),
      });
    }
    throw err;
  }

  const payload: Record<string, unknown> = {
    realm: inspected.realm,
    baseType: inspected.baseType,
    canonicalBase: inspected.canonicalBase,
    rarity: inspected.rarity,
    uniqueName: inspected.uniqueName,
    usesRemaining: inspected.usesRemaining,
    maxUses: inspected.maxUses,
    corrupted: inspected.corrupted,
    cannotUseStandardVaalOrb: inspected.cannotUseStandardVaalOrb,
    prefixCount: inspected.prefixCount,
    suffixCount: inspected.suffixCount,
    openSlots: inspected.openSlots,
    unclassifiedModCount: inspected.unclassifiedModCount,
    overflowModCount: inspected.overflowModCount,
    mods: inspected.mods,
    synergyTags: inspected.synergyTags,
    verdict: inspected.verdict,
    weightDisclosure: inspected.weightDisclosure,
    queryPayload: inspected.queryPayload,
    tradeUrl: inspected.tradeUrl,
  };

  if (inspected.reverseRollAudit !== null) {
    payload.reverseRollAudit = inspected.reverseRollAudit;
  }
  let priceWarnings: string[] = [];
  if (parsed.booleans.get("--price") === true) {
    const session = createCliTrade2Session(ctx);
    const priceBook = await resolveCliCxPriceBook(
      ctx,
      metaBundle.targetMeta.league,
      inspected.realm,
    );
    const lockedQuery = lockSecurableQuery(inspected.queryPayload);
    const priced = await priceSingleItem({
      realm: inspected.realm,
      league: metaBundle.targetMeta.league,
      queryBody: lockedQuery,
      currency: "exalted",
      offline: session.offline,
      priceBook,
      client: session.client,
    });
    priceWarnings = collectRedactedTradeWarnings(session, [], {
      authFallback: priced.authFallback,
      degradedReason: priced.degradedReason,
      note: priced.note,
    });
    payload.price = {
      ...priced,
      ...(priced.note !== undefined ? { note: session.authProvider.redact(priced.note) } : {}),
    };
    if (priceWarnings.length > 0) {
      payload.warnings = priceWarnings;
    }
  }

  const allWarnings = [...inspected.warnings, ...priceWarnings];
  if (allWarnings.length > 0) {
    payload.warnings = allWarnings;
  }

  const lines = [
    `### PoE2 Tablet Inspect — ${inspected.canonicalBase} (${inspected.rarity}, ${inspected.usesRemaining}/${inspected.maxUses} uses)`,
    `- Verdict: \`${inspected.verdict}\` | Slots: ${inspected.prefixCount}P+${inspected.suffixCount}S (open ${inspected.openSlots.openPrefix}P/${inspected.openSlots.openSuffix}S) | Corrupted=${inspected.corrupted}`,
    `- Trade2 (securable): ${inspected.tradeUrl}`,
    `- ${inspected.weightDisclosure}`,
    ...allWarnings.map((w) => `- [warning] ${w}`),
  ];
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

function handleTabletRegex(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--strategy",
        "--realm",
        "--preset",
        "--max-chars",
        "--bench-iterations",
        "--meta-dir",
      ],
    },
    "tablet regex",
  );
  const stratRaw = parsed.strings.get("--strategy");
  if (stratRaw === undefined || stratRaw.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "tablet regex requires --strategy <breach|ritual|abyss|delirium|expedition|boss|temple|xp|safe>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const realmRes = parseRealm(parsed.strings.get("--realm") ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const preset = parseTabletPreset(parsed.strings.get("--preset"));
  const maxChars = parseIntFlag(parsed.strings.get("--max-chars"), "--max-chars", {
    min: 1,
    max: 50,
    fallback: 50,
  });
  const benchIterations = parseIntFlag(
    parsed.strings.get("--bench-iterations"),
    "--bench-iterations",
    { min: 1, max: 100_000 },
  );

  const metaBundle = loadTrade2MetaBundle(realmRes.value, {
    assetsDir: ctx.options.assetsDir,
    metaDir: parsed.strings.get("--meta-dir") ?? ctx.options.metaDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const t0 = performance.now();
  let res = compileTabletRegex({
    strategyRaw: stratRaw,
    realm: realmRes.value,
    targetMeta: metaBundle.targetMeta,
    intlMeta: metaBundle.intlMeta,
    preset,
    maxChars,
  });
  if (!res.ok) {
    throw res.error;
  }
  if (benchIterations !== undefined && benchIterations > 1) {
    for (let i = 1; i < benchIterations; i += 1) {
      res = compileTabletRegex({
        strategyRaw: stratRaw,
        realm: realmRes.value,
        targetMeta: metaBundle.targetMeta,
        intlMeta: metaBundle.intlMeta,
        preset,
        maxChars,
      });
    }
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(3));
  if (!res.ok) {
    throw res.error;
  }

  const out: Record<string, unknown> = {
    ...res.value,
    ...(benchIterations !== undefined
      ? {
          bench: {
            iterations: benchIterations,
            elapsedMs,
            perIterMs: Number((elapsedMs / benchIterations).toFixed(4)),
          },
        }
      : {}),
  };

  const md = [
    `### PoE2 Tablet Regex (${res.value.strategy}, realm=${res.value.realm})`,
    `- Regex (${res.value.charCount}/${res.value.maxChars} chars): \`${res.value.regex}\``,
    `- Covered (${res.value.coveredTargets.length}): ${res.value.coveredTargets.join(", ") || "(none)"}`,
    `- Omitted (${res.value.omittedTargets.length}): ${res.value.omittedTargets.join(", ") || "(none)"}`,
  ].join("\n");
  return emitCommandOutput(ctx, out, md);
}

async function handleTabletGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "plan":
      return handleTabletPlan(ctx, rest);
    case "inspect":
      return handleTabletInspect(ctx, rest);
    case "regex":
      return handleTabletRegex(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing tablet subcommand. Expected one of: plan, inspect, regex."
          : `Unknown tablet subcommand '${echoArg(sub)}'. Expected one of: plan, inspect, regex.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerTabletCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "tablet",
    summary:
      "Map Device Tablet tri-realm planner, Ctrl+C inspector, and <=50-char regex compressor.",
    usage: "<plan|inspect|regex> [options]",
    subcommands: [
      {
        name: "plan",
        usage:
          "--strategy <S> [--realm intl|tw|cn] [--slots 1..6] [--waystone-mods N] [--budget starter|mid|endgame] [--build-summary <path|json> | --build <file> | --target <slot>] [--unique <name>] [--unique-map] [--tower] [--min-uses N]",
        summary:
          "Plan PoE2 1.0 tablet slots, endgame strategy notes, build conflict hints, and securable Trade2 links.",
      },
      {
        name: "inspect",
        usage: "(--text <txt> | --file <path> | --clipboard) [--realm intl|tw|cn] [--price]",
        summary:
          "Parse EN/TW/CN tablet Ctrl+C text, reverse-roll audit, optional L1 pricing, and R-10 disclosure.",
      },
      {
        name: "regex",
        usage:
          "--strategy <S> [--realm intl|tw|cn] [--preset strategy|full_charge|safe_exclude] [--bench-iterations N]",
        summary: "Compile <=50-rune decoy-safe tablet regex for in-game stash search.",
      },
    ],
    handler: handleTabletGroup,
  });
}
