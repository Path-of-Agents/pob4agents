// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  evaluateFactCardAssertionValue,
  type FactCardProbeAssertion,
  type FactCardProbeOutcome,
  type FactCardProbeRunner,
  type GroundVerificationReport,
  isRecord,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  createEngineDirFactProbeRunner,
  type DataQueryKind,
  detectInstalledEnginePatch,
  groundQuery,
  queryGameData,
  verifyGroundFactCards,
} from "@pob4agents/importers";
import { detectLocalVersions, resolveEngineRoot } from "@pob4agents/updater";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { callDaemon, isPidAlive, readDaemonState } from "../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../args.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";
import { parseTrade2RealmFlag } from "./trade/helpers.js";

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
  const fsRunner = createEngineDirFactProbeRunner(effectiveEngineDir);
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

function renderGroundVerifyMarkdown(
  report: GroundVerificationReport,
  probeMode: string,
  query: string,
  strict: boolean,
): string {
  const querySuffix = query.length > 0 ? `, query=\`${query}\`` : "";
  const strictSuffix = strict ? ", strict=true" : "";
  const lines = [
    `### PoE2 Mechanics Grounding Verification (enginePatch=\`${report.activeEnginePatch ?? "unknown"}\`, mode=${probeMode}${strictSuffix}${querySuffix})`,
    `- **Summary**: total=${report.totalCards} | verified=${report.verifiedCount} | needs_review=${report.needsReviewCount} | unprobed=${report.unprobedCount}`,
  ];
  if (report.unprobedCount > 0) {
    const reason =
      probeMode === "offline_unprobed"
        ? "no local PoB2 engine or loaded build available"
        : probeMode === "engine_fs"
          ? "no running daemon/loaded build for live probes or cards without static assertions"
          : "no loaded build in daemon slot or cards without live probe assertions";
    const strictNote = strict
      ? " Failing because `--strict` requires 0 unprobed entries."
      : " Pass `--strict` to exit non-zero when unprobed entries remain.";
    lines.push(
      `- **Unprobed Notice**: ${report.unprobedCount} card(s) were not probed (${reason}) and are not counted as verified.${strictNote}`,
    );
  }
  if (report.entries.length === 0) {
    lines.push("- No mechanics fact cards matched the requested filter.");
    return lines.join("\n");
  }
  const ordered = [
    ...report.entries.filter((e) => e.status === "needs_review"),
    ...report.entries.filter((e) => e.status === "verified"),
    ...report.entries.filter((e) => e.status === "unprobed"),
  ];
  for (const entry of ordered) {
    const riskTag = entry.riskLevel !== null ? ` [1.0:${entry.riskLevel}]` : "";
    lines.push(
      `- ${entry.badge} \`${entry.slug}\` — ${entry.title} (verified \`${entry.patchVerified}\`, assertions ${entry.assertionsPassed}/${entry.assertionsTotal} pass, ${entry.assertionsFailed} fail)${riskTag}`,
    );
    for (const reason of entry.reasons) {
      lines.push(`  - ${reason}`);
    }
  }
  return lines.join("\n");
}

async function handleGroundCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--verify", "--strict"],
      strings: ["--category", "--limit", "--patch", "--engine-dir", "--target", "--slot"],
    },
    "ground",
  );
  const verify = parsed.booleans.get("--verify") === true;
  const strict = parsed.booleans.get("--strict") === true;
  const query = parsed.positionals.join(" ").trim();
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
  if (!verify && query.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "ground requires a query string (e.g. `pob2 ground armour` or `pob2 ground spirit`) or `--verify`.",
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
    const slot = resolveTargetSlot(
      parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
      ctx.env,
    );
    const probe = await buildDaemonAwareFactProbe(ctx, engineDir, slot);
    const effectiveEngineDir = fs.existsSync(engineDir)
      ? engineDir
      : (probe.daemonEngineDir ?? engineDir);
    const localVersions = detectLocalVersions(effectiveEngineDir, ctx.runtimeDir, {
      env: ctx.env,
    });
    const activeEnginePatch =
      patch ??
      detectInstalledEnginePatch(effectiveEngineDir) ??
      probe.daemonPatch ??
      localVersions.dataVersion ??
      localVersions.localPobVersion ??
      undefined;

    let slugs: readonly string[] | undefined;
    if (query.length > 0) {
      const matched = groundQuery(query, {
        assetsDir: effectiveAssetsDir,
        engineDir: effectiveEngineDir,
        category,
        limit,
        patch,
        activeEnginePatch,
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
            activeEnginePatch,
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

  const detectedPatch = detectInstalledEnginePatch(engineDir);
  const activeEnginePatch = patch ?? detectedPatch ?? undefined;
  const res = groundQuery(query, {
    assetsDir: effectiveAssetsDir,
    engineDir,
    category,
    limit,
    patch,
    activeEnginePatch,
  });

  const enginePatchSuffix =
    res.activeEnginePatch !== null ? `, enginePatch=${res.activeEnginePatch}` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding (\`${echoArg(res.query)}\`, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${enginePatchSuffix})`,
  ];
  for (const w of res.warnings) {
    lines.push(`> [WARN/${w.ruleId}] ${w.warning} (${w.sourceRef})`);
  }
  if (res.cards.length === 0) {
    lines.push("- No verified mechanics fact card matched this query.");
  }
  for (const c of res.cards) {
    const badgePrefix = c.reviewBadge !== undefined ? `${c.reviewBadge} ` : "";
    lines.push(`\n#### ${badgePrefix}${c.title} (\`${c.slug}\` · ${c.category})`);
    lines.push(`- **Live Rule**: ${c.poe2LiveRule}`);
    if (c.formulaExpr) {
      lines.push(`- **Formula**: \`${c.formulaExpr}\``);
    }
    lines.push(`- **PoE1 / Stale Trap**: ${c.poe1OrStaleTrap}`);
    lines.push(`- **Source**: \`${c.sourceRef}\` (patch \`${c.patchVerified}\`)`);
    if (c.reviewBadge !== undefined && c.risk10 !== null) {
      lines.push(
        `- **1.0 Drift Notice**: ${c.reviewBadge} (${c.risk10.risk}) ${c.risk10.driftReason}`,
      );
    }
  }

  return emitCommandOutput(ctx, { ...res }, lines.join("\n"));
}

function readStrArray(obj: Readonly<Record<string, unknown>>, key: string): string[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

function formatDataItemLines(
  kind: DataQueryKind,
  item: Readonly<Record<string, unknown>>,
): string[] {
  if (kind === "unique") {
    const name = readStringOr(item, "name") || "Unique";
    const baseType = readStringOr(item, "baseType");
    const itemClass = readStringOr(item, "itemClass");
    const local = readStringOr(item, "localizedName");
    const header = `- **${name}**${local && local !== name ? ` (${local})` : ""}${baseType ? ` — ${baseType}` : ""}${itemClass ? ` [${itemClass}]` : ""}`;
    const lines = [header];
    const implicits = readStrArray(item, "implicits");
    const impSet = new Set(implicits);
    for (const imp of implicits) {
      lines.push(`  - [implicit] ${imp}`);
    }
    for (const mod of readStrArray(item, "mods")) {
      if (!impSet.has(mod)) {
        lines.push(`  - ${mod}`);
      }
    }
    return lines;
  }

  if (kind === "gem") {
    const name = readStringOr(item, "name") || "Gem";
    const zh = readStringOr(item, "zhCn") || readStringOr(item, "zhTw");
    const kindLabel = item.isSupport === true ? "Support" : "Active";
    const lines = [`- **${name}**${zh ? ` (${zh})` : ""} [${kindLabel}]`];
    const tags = readStrArray(item, "tags");
    if (tags.length > 0) {
      lines.push(`  - Tags: ${tags.join(", ")}`);
    }
    const metaParts: string[] = [];
    const maxLv = readOptionalNumber(item, "naturalMaxLevel");
    if (maxLv !== undefined) metaParts.push(`Max Lv ${maxLv}`);
    const reqLv = readOptionalNumber(item, "levelRequirement");
    if (reqLv !== undefined && reqLv > 0) metaParts.push(`Req Lv ${reqLv}`);
    const spiritCost = readOptionalNumber(item, "spiritCost");
    if (spiritCost !== undefined && spiritCost > 0) metaParts.push(`Spirit ${spiritCost}`);
    const manaCost = readOptionalNumber(item, "manaCost");
    if (manaCost !== undefined && manaCost > 0) metaParts.push(`Mana ${manaCost}`);
    const castTime = readOptionalNumber(item, "castTime");
    if (castTime !== undefined && castTime > 0) metaParts.push(`Cast ${castTime}s`);
    if (metaParts.length > 0) {
      lines.push(`  - Meta: ${metaParts.join(" | ")}`);
    }
    const qualityStats = readStrArray(item, "qualityStats");
    if (qualityStats.length > 0) {
      lines.push(`  - Quality: ${qualityStats.join("; ")}`);
    }
    const desc = readStringOr(item, "description");
    if (desc.length > 0) {
      lines.push(`  - ${desc}`);
    }
    for (const st of readStrArray(item, "stats").slice(0, 8)) {
      lines.push(`  - ${st}`);
    }
    return lines;
  }

  if (kind === "translate") {
    const en = readStringOr(item, "en") || readStringOr(item, "name") || "term";
    const domain = readStringOr(item, "kind") || readStringOr(item, "domain");
    const targetVal =
      readStringOr(item, "targetRealmValue") ||
      readStringOr(item, "localized") ||
      readStringOr(item, "cn") ||
      readStringOr(item, "tw");
    const cn = readStringOr(item, "cn");
    const tw = readStringOr(item, "tw");
    const detail = cn && tw && cn !== tw ? `${targetVal} (CN: ${cn} | TW: ${tw})` : targetVal || en;
    return [`- ${en}${domain ? ` [${domain}]` : ""} — ${detail}`];
  }

  const label =
    readStringOr(item, "name") ||
    readStringOr(item, "en") ||
    readStringOr(item, "modId") ||
    readStringOr(item, "id") ||
    readStringOr(item, "entryType") ||
    "entry";
  const extra =
    readStringOr(item, "zhCn") ||
    readStringOr(item, "localizedName") ||
    readStringOr(item, "baseType") ||
    readStringOr(item, "slug") ||
    readStringOr(item, "text");
  return [`- ${label}${extra ? ` — ${extra}` : ""}`];
}

function handleDataGroup(ctx: CliCommandContext): number {
  const rawKind = ctx.subArgs[0]?.trim().toLowerCase();
  if (rawKind === undefined || !isDataQueryKind(rawKind)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      rawKind === undefined
        ? "Missing data subcommand. Expected one of: gem, unique, mod, base, rune, companion, translate, tree."
        : `Unknown data subcommand '${echoArg(rawKind)}'. Expected one of: gem, unique, mod, base, rune, companion, translate, tree.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--tameable"],
      strings: ["--realm", "--limit", "--max-spirit", "--engine-dir", "--spectres-lua"],
    },
    `data ${rawKind}`,
  );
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
  });

  const lines = [
    `### PoE2 Offline Data — \`${res.kind}\` (query=\`${echoArg(res.query) || "*"}\`, realm=${res.realm}, count=${res.count})`,
  ];
  for (const item of res.items.slice(0, 20)) {
    lines.push(...formatDataItemLines(res.kind, item));
  }
  if (res.r05Disclosure !== undefined) {
    lines.push(`- ${res.r05Disclosure}`);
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
      "Fast (<15ms, daemon-free) PoE2 mechanics grounding, formulas, trap checks, and `--verify` self-check.",
    usage:
      "[<query...>] [--verify [--strict]] [--category <cat>] [--limit 5] [--patch <ver>] [--engine-dir <dir>]",
    handler: handleGroundCommand,
  });

  registry.register({
    name: "data",
    summary:
      "Offline PoE2 encyclopedia (#40 & #20 619 Spectres/Beasts): gem, unique, mod, base, rune, companion, translate, tree.",
    usage:
      "<gem|unique|mod|base|rune|companion|translate|tree> [<query...>] [--realm intl|tw|cn] [--limit 20]",
    subcommands: [
      {
        name: "gem",
        usage: "[<query>] [--limit 20]",
        summary: "Search PoE2 active & support gems.",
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
        usage: "[<query>] [--limit 20]",
        summary: "Search passive tree notables, classes, and jewel sockets.",
      },
    ],
    handler: handleDataGroup,
  });
}
