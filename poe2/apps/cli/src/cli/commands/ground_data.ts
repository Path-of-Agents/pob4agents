// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, echoArg, isRecord, readStringOr } from "@pob4agents/core";
import {
  evaluateFactCardAssertionValue,
  type FactCardProbeAssertion,
  type FactCardProbeOutcome,
  type FactCardProbeRunner,
  type GroundVerificationReport,
} from "@pob4agents/game-data";
import {
  createEngineDirFactProbeRunner,
  type DataQueryKind,
  detectInstalledEnginePatch,
  groundBatchQuery,
  groundQuery,
  queryGameData,
  verifyGroundFactCards,
} from "@pob4agents/game-store";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { callDaemon, isPidAlive, readDaemonState } from "../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../args.js";
import { emitCommandOutput } from "../output.js";
import { parsePositiveIntCsv, parseTrade2RealmFlag } from "../realm_flag.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";
import { formatDataItemLines, formatFilteredUnobtainableGemsLines } from "./data_format.js";
import {
  renderGroundBatchLookupMarkdown,
  renderGroundLookupMarkdown,
  renderGroundVerifyMarkdown,
} from "./ground_format.js";

const VALID_DATA_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "gem",
  "unique",
  "mod",
  "base",
  "rune",
  "companion",
  "translate",
  "tree",
]);

function isDataQueryKind(value: string): value is DataQueryKind {
  return VALID_DATA_SUBCOMMANDS.has(value);
}

interface DaemonGroundProbeInfo {
  readonly daemonProbed: boolean;
  readonly daemonEngineDir: string | null;
  readonly daemonPatch: string | null;
  readonly runner: FactCardProbeRunner;
}

async function buildDaemonAwareFactProbe(
  ctx: CliCommandContext,
  initialEngineDir: string,
  target: string,
  assetsDir?: string | undefined,
): Promise<DaemonGroundProbeInfo> {
  let daemonEngineDir: string | null = null;
  let daemonPatch: string | null = null;
  let daemonProbed = false;

  const state = readDaemonState(ctx.runtimeDir);
  if (state !== null && isPidAlive(state.pid)) {
    if (typeof state.pob_dir === "string" && state.pob_dir.trim().length > 0) {
      daemonEngineDir = state.pob_dir.trim();
    }
    try {
      const versionResp = await callDaemon(
        "bridge_rpc",
        { target, method: "version", params: {} },
        {
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          platform: ctx.options.platform,
          autoStart: false,
          timeoutMs: 5_000,
        },
      );
      daemonProbed = true;
      const inner = isRecord(versionResp.result) ? versionResp.result : versionResp;
      const rawVer =
        readStringOr(inner, "pobVersion") ||
        readStringOr(inner, "dataVersion") ||
        readStringOr(inner, "version");
      if (rawVer.length > 0) {
        daemonPatch = rawVer;
      }
    } catch {
      // Best-effort live daemon probe; degrade cleanly to engine_fs / offline_unprobed.
    }
  }

  const effectiveEngineDir = fs.existsSync(initialEngineDir)
    ? initialEngineDir
    : (daemonEngineDir ?? initialEngineDir);
  const fsRunner = createEngineDirFactProbeRunner(effectiveEngineDir, {
    assetsDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  });
  let cachedDaemonStats: Record<string, unknown> | null | undefined;

  const loadDaemonStats = async (): Promise<Record<string, unknown> | null> => {
    if (cachedDaemonStats !== undefined) {
      return cachedDaemonStats;
    }
    if (!daemonProbed) {
      cachedDaemonStats = null;
      return null;
    }
    try {
      const statsResp = await callDaemon(
        "bridge_rpc",
        { target, method: "get_stats", params: {} },
        {
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          platform: ctx.options.platform,
          autoStart: false,
          timeoutMs: 5_000,
        },
      );
      const inner = isRecord(statsResp.result) ? statsResp.result : statsResp;
      const statsObj = isRecord(inner.stats) ? inner.stats : inner;
      cachedDaemonStats = statsObj;
      return statsObj;
    } catch {
      // Fall back cleanly when slot has no loaded build or daemon closed mid-probe.
    }
    cachedDaemonStats = null;
    return null;
  };

  const runner: FactCardProbeRunner = async (
    assertion: FactCardProbeAssertion,
    card,
    activeEnginePatch,
  ): Promise<FactCardProbeOutcome> => {
    if (assertion.kind === "engine_stat") {
      const stats = await loadDaemonStats();
      if (stats === null) {
        return {
          assertionId: assertion.id,
          passed: false,
          skipped: true,
          actual: null,
          detail: "No active daemon build stats available for engine_stat probe; skipped.",
        };
      }
      const rawVal = stats[assertion.key];
      const normalized: number | boolean | string | null =
        typeof rawVal === "number" || typeof rawVal === "boolean" || typeof rawVal === "string"
          ? rawVal
          : null;
      return evaluateFactCardAssertionValue(assertion, normalized, undefined, activeEnginePatch);
    }
    return fsRunner(assertion, card, activeEnginePatch);
  };

  return { daemonProbed, daemonEngineDir, daemonPatch, runner };
}

interface GroundVerifyParams {
  readonly query: string;
  readonly strict: boolean;
  readonly limit: number;
  readonly category: string | undefined;
  readonly patch: string | undefined;
  readonly engineDir: string;
  readonly effectiveAssetsDir: string | undefined;
  readonly targetSlotRaw: string | undefined;
}

async function handleGroundVerify(
  ctx: CliCommandContext,
  params: GroundVerifyParams,
): Promise<number> {
  const { query, strict, limit, category, patch, engineDir, effectiveAssetsDir, targetSlotRaw } =
    params;
  const slot = resolveTargetSlot(targetSlotRaw, ctx.env);
  const probe = await buildDaemonAwareFactProbe(ctx, engineDir, slot, effectiveAssetsDir);
  const effectiveEngineDir = fs.existsSync(engineDir)
    ? engineDir
    : (probe.daemonEngineDir ?? engineDir);
  const treeLookupOptions = {
    assetsDir: effectiveAssetsDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  };
  const { detectLocalVersions } = await import("@pob4agents/updater");
  const localVersions = detectLocalVersions(effectiveEngineDir, ctx.runtimeDir, {
    env: ctx.env,
  });
  const detectedInstalledPatch = detectInstalledEnginePatch(effectiveEngineDir, treeLookupOptions);
  const fallbackEnginePatch =
    probe.daemonPatch ?? localVersions.dataVersion ?? localVersions.localPobVersion ?? undefined;
  const activeEnginePatch = patch ?? detectedInstalledPatch ?? fallbackEnginePatch;
  // Preserve automatic tree-overlay vs native engine data patch splitting unless the user
  // explicitly passed --patch or local filesystem patch detection returned null.
  const verifyOverridePatch =
    patch ?? (detectedInstalledPatch !== null ? undefined : fallbackEnginePatch);

  let slugs: readonly string[] | undefined;
  if (query.length > 0) {
    const matched = groundQuery(query, {
      assetsDir: effectiveAssetsDir,
      engineDir: effectiveEngineDir,
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      category,
      limit,
      patch,
      activeEnginePatch: verifyOverridePatch,
    });
    slugs = matched.cards.map((c) => c.slug);
  }

  const report: GroundVerificationReport =
    slugs !== undefined && slugs.length === 0
      ? {
          ok: true,
          game: "poe2",
          activeEnginePatch: activeEnginePatch ?? null,
          totalCards: 0,
          verifiedCount: 0,
          needsReviewCount: 0,
          unprobedCount: 0,
          entries: [],
        }
      : await verifyGroundFactCards(probe.runner, {
          assetsDir: effectiveAssetsDir,
          engineDir: effectiveEngineDir,
          activeEnginePatch: verifyOverridePatch,
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          slugs,
          category,
        });

  const hasLocalEngine = fs.existsSync(effectiveEngineDir);
  const probeMode = probe.daemonProbed
    ? "daemon+engine_fs"
    : hasLocalEngine
      ? "engine_fs"
      : "offline_unprobed";
  const md = renderGroundVerifyMarkdown(report, probeMode, query, strict);
  const hasDrift = report.needsReviewCount > 0;
  const hasStrictUnprobed = strict && report.unprobedCount > 0;
  const hasFailures = hasDrift || hasStrictUnprobed;
  const failureReason =
    hasDrift && hasStrictUnprobed
      ? "drift_and_unprobed"
      : hasDrift
        ? "drift_detected"
        : hasStrictUnprobed
          ? "strict_unprobed"
          : undefined;
  emitCommandOutput(
    ctx,
    {
      ...report,
      ok: !hasFailures,
      ...(hasFailures
        ? {
            code: "POE2-DRIFT-CIRCUIT-BREAKER",
            errorKind: "DriftCircuitBreaker",
            failureReason,
          }
        : {}),
      strict,
      probeMode,
      daemonProbed: probe.daemonProbed,
      ...(query.length > 0 ? { query } : {}),
    },
    md,
  );
  return hasFailures ? EXIT_CODES.VERIFICATION_FAILED : EXIT_CODES.OK;
}

async function handleGroundCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--verify", "--strict", "--verbose"],
      strings: ["--category", "--limit", "--patch", "--engine-dir", "--target", "--slot"],
      multiples: ["--query"],
      aliases: { "-q": "--query" },
    },
    "ground",
  );
  const verify = parsed.booleans.get("--verify") === true;
  const strict = parsed.booleans.get("--strict") === true;
  const verbose = parsed.booleans.get("--verbose") === true;
  const batchQueries = parsed.multiples.get("--query") ?? [];
  const hasBatchQueries = batchQueries.length > 0;
  const hasPositionals = parsed.positionals.length > 0;
  const query = parsed.positionals.join(" ").trim();

  if (hasPositionals && hasBatchQueries) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot mix positional query arguments with '-q'/'--query'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: 'Use either positional `pob2 ground "<term>"` or repeatable `pob2 ground -q "<k1>" -q "<k2>"`. For quiet output use `--quiet` or place `-q` before `ground`.',
      },
    );
  }
  if (strict && !verify) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--strict' is only valid with '--verify'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 ground --verify --strict' to fail when unprobed entries remain.",
      },
    );
  }
  if (verify && hasBatchQueries) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--verify' touches the daemon/engine and is not supported with batch '-q'/'--query'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: 'Run single-query `pob2 ground "<term>" --verify` or `pob2 ground --verify` instead.',
      },
    );
  }
  if (!verify && !hasBatchQueries && query.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "ground requires a query string (e.g. `pob2 ground armour`), repeatable `-q`/`--query`, or `--verify`.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 50, fallback: 5 }) ?? 5;
  const category = parsed.strings.get("--category");
  const patch = parsed.strings.get("--patch");
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const engineDir =
    engineDirRaw !== undefined
      ? path.resolve(ctx.cwd, engineDirRaw)
      : resolveEngineRoot(ctx.runtimeDir, { env: ctx.env, platform: ctx.options.platform });

  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  if (verify) {
    return handleGroundVerify(ctx, {
      query,
      strict,
      limit,
      category,
      patch,
      engineDir,
      effectiveAssetsDir,
      targetSlotRaw: parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    });
  }

  const groundOpts = {
    assetsDir: effectiveAssetsDir,
    engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    category,
    limit,
    patch,
    activeEnginePatch: patch,
  };
  if (hasBatchQueries) {
    const batchRes = groundBatchQuery(batchQueries, groundOpts);
    return emitCommandOutput(
      ctx,
      { ...batchRes },
      renderGroundBatchLookupMarkdown(batchRes, { verbose }),
    );
  }
  const res = groundQuery(query, groundOpts);
  return emitCommandOutput(ctx, { ...res }, renderGroundLookupMarkdown(res));
}

async function handleDataGroup(ctx: CliCommandContext): Promise<number> {
  const rawKind = ctx.subArgs[0]?.trim().toLowerCase();
  if (rawKind === "supports") {
    const { handleDataSupports } = await import("./supports_format.js");
    return handleDataSupports(ctx);
  }
  if (rawKind === undefined || !isDataQueryKind(rawKind)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      rawKind === undefined
        ? "Missing data subcommand. Expected one of: gem, unique, mod, base, rune, companion, translate, tree, supports."
        : `Unknown data subcommand '${echoArg(rawKind)}'. Expected one of: gem, unique, mod, base, rune, companion, translate, tree, supports.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--tameable", "--include-unobtainable", "--neighbors"],
      strings: ["--realm", "--limit", "--max-spirit", "--engine-dir", "--spectres-lua"],
      multiples: ["--id"],
    },
    `data ${rawKind}`,
  );
  const includeUnobtainable = parsed.booleans.get("--include-unobtainable") === true;
  if (includeUnobtainable && rawKind !== "gem") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--include-unobtainable' is only valid for 'pob2 data gem'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const rawIdArgs = parsed.multiples.get("--id") ?? [];
  const includeNeighbors = parsed.booleans.get("--neighbors") === true;
  if ((rawIdArgs.length > 0 || includeNeighbors) && rawKind !== "tree") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--id' and '--neighbors' are only valid for 'pob2 data tree'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const treeNodeIds: number[] = [];
  const seenTreeIds = new Set<number>();
  for (const rawIdChunk of rawIdArgs) {
    for (const nid of parsePositiveIntCsv(rawIdChunk, "--id")) {
      if (!seenTreeIds.has(nid)) {
        seenTreeIds.add(nid);
        treeNodeIds.push(nid);
      }
    }
  }
  if (includeNeighbors && treeNodeIds.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--neighbors' requires '--id <id1,id2,...>'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const query = parsed.positionals.join(" ").trim();
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 20 }) ??
    20;
  const maxSpirit = parseIntFlag(parsed.strings.get("--max-spirit"), "--max-spirit", {
    min: 0,
    max: 1000,
  });
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const spectresRaw = parsed.strings.get("--spectres-lua");
  const engineDir =
    engineDirRaw !== undefined
      ? path.resolve(ctx.cwd, engineDirRaw)
      : resolveEngineRoot(ctx.runtimeDir, { env: ctx.env, platform: ctx.options.platform });

  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const res = queryGameData(rawKind, query, {
    assetsDir: effectiveAssetsDir,
    engineDir,
    ...(spectresRaw !== undefined ? { spectresLuaPath: path.resolve(ctx.cwd, spectresRaw) } : {}),
    realm,
    limit,
    tameableOnly: parsed.booleans.get("--tameable") === true,
    maxSpirit,
    includeUnobtainable,
    ...(treeNodeIds.length > 0
      ? {
          treeNodeIds,
          includeNeighbors,
          preferBundledTree: engineDirRaw === undefined,
        }
      : {}),
  });

  const countLabel =
    res.totalMatched !== undefined && res.totalMatched > res.count
      ? `${res.count}/${res.totalMatched}`
      : String(res.count);
  const lines = [
    `### PoE2 Offline Data — \`${res.kind}\` (query=\`${echoArg(res.query) || "*"}\`, realm=${res.realm}, count=${countLabel})`,
  ];
  const MAX_DATA_MD_CHARS = 14_000;
  let renderedChars = lines[0]?.length ?? 0;
  let renderedCount = 0;
  for (const item of res.items) {
    const itemLines = formatDataItemLines(res.kind, item);
    const itemChars = itemLines.reduce((sum, ln) => sum + ln.length + 1, 0);
    if (renderedCount > 0 && renderedChars + itemChars > MAX_DATA_MD_CHARS) {
      break;
    }
    lines.push(...itemLines);
    renderedChars += itemChars;
    renderedCount += 1;
  }
  if (renderedCount < res.items.length) {
    lines.push(
      `- ... omitted ${res.items.length - renderedCount} additional item(s) from Markdown output (use \`--json\`, narrow your query, or lower \`--limit\`).`,
    );
  }
  if (res.totalMatched !== undefined && res.totalMatched > res.count) {
    lines.push(
      `- Showing ${res.count} of ${res.totalMatched} matches; pass \`--limit <N>\` or narrow your query to see more.`,
    );
  }
  if (
    res.kind === "gem" &&
    res.filteredUnobtainableCount !== undefined &&
    res.filteredUnobtainableCount > 0
  ) {
    lines.push(
      ...formatFilteredUnobtainableGemsLines(
        res.filteredUnobtainableCount,
        res.filteredUnobtainable ?? [],
      ),
    );
  }
  if (res.r05Disclosure !== undefined) {
    lines.push(`- ${res.r05Disclosure}`);
  }
  if (res.missingNodeIds !== undefined && res.missingNodeIds.length > 0) {
    lines.push(`- Missing node IDs: [${res.missingNodeIds.join(", ")}]`);
  }
  for (const w of res.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return emitCommandOutput(ctx, { ...res }, lines.join("\n"));
}

export function registerGroundAndDataCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "ground",
    summary:
      "Fast (<15ms, daemon-free) PoE2 mechanics grounding (single or `-q`/`--query` batch), formulas, trap checks, and `--verify` self-check.",
    usage:
      "[<query...>] [-q|--query <term>]... [--verbose] [--verify [--strict]] [--category <cat>] [--limit 5] [--patch <ver>] [--engine-dir <dir>]",
    handler: handleGroundCommand,
  });

  registry.register({
    name: "data",
    summary:
      "Offline PoE2 encyclopedia (#40 & #20 619 Spectres/Beasts): gem, unique, mod, base, rune, companion, translate, tree, supports.",
    usage:
      "<gem|unique|mod|base|rune|companion|translate|tree|supports> [<query...>] [--realm intl|tw|cn] [--limit 20]",
    subcommands: [
      {
        name: "gem",
        usage: "[<query>] [--limit 20] [--include-unobtainable]",
        summary: "Search PoE2 active & support gems (filters 1.0 unobtainable gems by default).",
      },
      {
        name: "unique",
        usage: "[<query>] [--realm intl|tw|cn] [--limit 20]",
        summary: "Search PoE2 unique items & tablet uniques.",
      },
      {
        name: "mod",
        usage: "[<query>] [--limit 20]",
        summary: "Search PoE2 crafting mod pool summaries.",
      },
      {
        name: "base",
        usage: "[<query>] [--realm intl|tw|cn] [--limit 20]",
        summary: "Search PoE2 item/tablet/relic bases (with stale-base warnings).",
      },
      {
        name: "rune",
        usage: "[<query>] [--limit 20]",
        summary: "Search PoE2 runes, soul cores, and idols.",
      },
      {
        name: "companion",
        usage: "[<query>] [--tameable] [--max-spirit <N>] [--limit 20]",
        summary: "Query 619 PoE2 Spectres & Tame Beasts (#20, R-05 factual).",
      },
      {
        name: "translate",
        usage: "<term> [--realm intl|tw|cn] [--limit 20]",
        summary: "Tri-realm EN/TW/CN term & stat translation lookup.",
      },
      {
        name: "tree",
        usage: "[<query>] [--id <id1,id2,...> [--neighbors]] [--limit 20]",
        summary: "Search passive tree notables/classes/sockets or look up exact node IDs (<15ms).",
      },
      {
        name: "supports",
        usage:
          '"<skill>" [--part <p>|--only-part <p>|--all-parts] [--exclude-part <p>] [--require-type <T>|--only-require <T>] [--lineage|--no-lineage] [--tier <n>] [--family <f>] [--with-supports "<a,b>"] | --by "<support>" [--skill "<skill>"]',
        summary:
          "Offline sub-skill support matcher (--part includes all-part supports; --only-part is exclusive to that part; bounded addSkillTypes fixed-point).",
      },
    ],
    handler: handleDataGroup,
  });
}
