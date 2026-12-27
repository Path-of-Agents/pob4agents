// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { parseBuildInfoFromXml, resolveFullPoe2BuildSource } from "@pob4agents/analyzer";
import { extractXmlImportSummaryAndStats, scanLocalPob2Builds } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isRecord,
  isTruthyEnv,
  readStringOr,
} from "@pob4agents/core";
import { resolveLocalizedPoe2ClassName, resolvePoe2ClassLocale } from "@pob4agents/game-data";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { callDaemon } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput, sanitizeClipboardBuildImportError } from "../../clipboard.js";
import { normalizeLocalizedBuildClassFields, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
import { applyD2CoreVariantFlag } from "./build_io_format.js";

export function localizeClassName(enName: string, lang: string, zhName?: string): string {
  const locale = resolvePoe2ClassLocale(lang);
  if (locale === null) {
    return enName;
  }
  return resolveLocalizedPoe2ClassName(enName, zhName, locale) ?? enName;
}

type ImportOutputFormat = "xml" | "code" | "summary";

function parseImportFormat(raw: string | undefined): ImportOutputFormat {
  if (raw === undefined) {
    return "summary";
  }
  const low = raw.trim().toLowerCase();
  if (low === "xml" || low === "code" || low === "summary") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --format '${echoArg(raw)}' for import (expected xml|code|summary).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function formatLocalListMarkdown(
  scan: ReturnType<typeof scanLocalPob2Builds>,
  lang = "en",
): string {
  const lines: string[] = [
    `### Local PoB2 Desktop Builds (${scan.count} found, skipped ${scan.skippedPoe1Count} PoE1)`,
    `- Searched dirs: ${scan.searchedDirs.join(", ") || "(none)"}`,
  ];
  if (scan.builds.length === 0) {
    lines.push("- No local PoE2 `<PathOfBuilding2>` XML builds found.");
    return lines.join("\n");
  }
  for (const b of scan.builds.slice(0, 40)) {
    const cls = b.className ? localizeClassName(b.className, lang) : "?";
    const asc = b.ascendClassName ? ` / ${localizeClassName(b.ascendClassName, lang)}` : "";
    const lvl = b.level !== null ? ` Lv${b.level}` : "";
    lines.push(`- \`${b.name}\` (${cls}${asc}${lvl}) — ${b.relativePath}`);
  }
  return lines.join("\n");
}

function formatImportSummaryMarkdown(params: {
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly lang: string;
  readonly xmlBytes: number;
  readonly codeLength: number;
  readonly extracted: ReturnType<typeof extractXmlImportSummaryAndStats>;
  readonly mergedStats: Readonly<Record<string, number | string>>;
  readonly statsSource: string;
  readonly writtenXmlPath: string | null;
  readonly warnings: readonly string[];
  readonly wegameChecklist?: readonly unknown[] | undefined;
  readonly loadedResult: Record<string, unknown> | undefined;
}): string {
  const isTwLocale = resolvePoe2ClassLocale(params.lang) === "tw";
  const loadedBuildInfo =
    params.loadedResult !== undefined && isRecord(params.loadedResult.buildInfo)
      ? params.loadedResult.buildInfo
      : undefined;
  const engineClsZh =
    loadedBuildInfo !== undefined ? readStringOr(loadedBuildInfo, "classNameZh").trim() : "";
  const engineAscZh =
    loadedBuildInfo !== undefined ? readStringOr(loadedBuildInfo, "ascendClassNameZh").trim() : "";
  const payloadClsZh = engineClsZh || (isTwLocale ? "" : params.extracted.summary.classNameZh);
  const payloadAscZh =
    engineAscZh || (isTwLocale ? "" : params.extracted.summary.ascendClassNameZh);
  const displayCls = localizeClassName(
    params.extracted.summary.className,
    params.lang,
    payloadClsZh,
  );
  const displayAsc = params.extracted.summary.ascendClassName
    ? localizeClassName(params.extracted.summary.ascendClassName, params.lang, payloadAscZh)
    : "None";
  const lines: string[] = [
    `### Imported PoE2 Build (${params.sourceKind}: ${params.sourceLabel})`,
    `- Class: ${displayCls} / ${displayAsc} | Lv${params.extracted.summary.level} | tree=${params.extracted.summary.treeVersion}`,
    `- Main Skill: ${params.extracted.summary.mainSkillLabel || `Group #${params.extracted.summary.mainSocketGroup}`} | Nodes: ${params.extracted.summary.allocatedNodesCount} | Equipped: ${params.extracted.summary.equippedItemsCount} | Skill Groups: ${params.extracted.summary.skillGroupsCount}`,
    `- XML: ${params.xmlBytes} bytes | Share code: ${params.codeLength} chars | PlayerStats: ${Object.keys(params.mergedStats).length} (${params.statsSource})`,
  ];
  if (params.writtenXmlPath !== null) {
    lines.push(`- Written XML: ${params.writtenXmlPath}`);
  }
  if (params.wegameChecklist !== undefined && params.wegameChecklist.length > 0) {
    lines.push("#### WeGame Completion Checklist");
    for (const entry of params.wegameChecklist) {
      if (!isRecord(entry)) continue;
      const title = readStringOr(entry, "title");
      const action = readStringOr(entry, "action");
      const status = readStringOr(entry, "status", "verify_required");
      const tag = status === "detected" ? "[CHECK]" : "[TODO]";
      if (title.length > 0) {
        lines.push(`- ${tag} **${title}**${action.length > 0 ? `: ${action}` : ""}`);
      }
    }
  }
  for (const w of params.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

function resolveImportFileSourceHint(resolvedInput: {
  readonly fromClipboard: boolean;
  readonly sourceLabel: string;
}): string | undefined {
  if (
    resolvedInput.fromClipboard ||
    resolvedInput.sourceLabel === "inline" ||
    resolvedInput.sourceLabel === "stdin"
  ) {
    return undefined;
  }
  return path.basename(resolvedInput.sourceLabel);
}

function writeOptionalImportXmlOut(
  xml: string,
  xmlOutRaw: string | undefined,
  cwd: string,
): string | null {
  if (xmlOutRaw === undefined || xmlOutRaw.trim().length === 0) {
    return null;
  }
  const dest = path.resolve(cwd, xmlOutRaw);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, xml.endsWith("\n") ? xml : `${xml}\n`, "utf8");
  return dest;
}

async function handleImportCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--clipboard", "--list-local", "--load", "--strict"],
      strings: [
        "--builds-dir",
        "--format",
        "--xml-out",
        "--file",
        "--target",
        "--slot",
        "--timeout",
        "--var",
      ],
    },
    "import",
  );

  const buildsDirRaw = parsed.strings.get("--builds-dir");
  const buildsDirs = buildsDirRaw !== undefined ? [path.resolve(ctx.cwd, buildsDirRaw)] : undefined;

  if (parsed.booleans.get("--list-local") === true) {
    const scan = scanLocalPob2Builds({
      buildsDirs,
      env: ctx.env,
      homeDir: ctx.options.homeDir,
      platform: ctx.options.platform,
    });
    return emitCommandOutput(
      ctx,
      { ...scan },
      formatLocalListMarkdown(scan, resolveDisplayLang(ctx)),
    );
  }

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const fileFlag = parsed.strings.get("--file");
  const inlinePos = parsed.positionals[0];
  const resolvedInput = resolveCliInput({
    inline: inlinePos,
    filePath: fileFlag,
    useClipboard,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });

  const timeoutSec = parseFloatFlag(parsed.strings.get("--timeout"), "--timeout", { min: 1 });
  const strictImport = parsed.booleans.get("--strict") === true;
  const variantFlag = parseIntFlag(parsed.strings.get("--var"), "--var", { min: 1 });
  const engineDir = resolveEngineRoot(ctx.runtimeDir, {
    env: ctx.env,
    platform: ctx.options.platform,
  });
  const lowerSourceLabel = resolvedInput.sourceLabel.toLowerCase();
  const isJsonFile =
    !resolvedInput.fromClipboard &&
    (lowerSourceLabel.endsWith(".json") || lowerSourceLabel.endsWith(".build")) &&
    fs.existsSync(resolvedInput.sourceLabel);

  if (isJsonFile && variantFlag !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flag --var on 'import' is only supported for d2core.com PoE2 planner URLs (e.g. 'https://www.d2core.com/poe2/planner?bd=<id>').",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const effectiveSource = isJsonFile
    ? resolvedInput.sourceLabel
    : applyD2CoreVariantFlag(resolvedInput.content, variantFlag, "import");

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const fileSourceHint = resolveImportFileSourceHint(resolvedInput);
  let resolved: Awaited<ReturnType<typeof resolveFullPoe2BuildSource>>;
  try {
    resolved = await resolveFullPoe2BuildSource(effectiveSource, {
      engineDir,
      buildsDirs,
      env: ctx.env,
      offline: isOffline ? true : undefined,
      strict: strictImport ? true : undefined,
      platform: ctx.options.platform,
      timeoutMs: timeoutSec !== undefined ? Math.round(timeoutSec * 1000) : undefined,
      ...(fileSourceHint !== undefined ? { sourceHint: fileSourceHint } : {}),
    });
  } catch (err) {
    if (resolvedInput.fromClipboard && err instanceof AppError) {
      throw sanitizeClipboardBuildImportError(err);
    }
    throw err;
  }

  const fmt = parseImportFormat(parsed.strings.get("--format"));
  const writtenXmlPath = writeOptionalImportXmlOut(
    resolved.xml,
    parsed.strings.get("--xml-out"),
    ctx.cwd,
  );

  let loadedResult: Record<string, unknown> | undefined;
  if (parsed.booleans.get("--load") === true) {
    const target = resolveTargetSlot(
      parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
      ctx.env,
    );
    loadedResult = await callDaemon(
      "load",
      {
        target,
        code: resolved.code,
        sourceLabel: resolved.sourceLabel,
        ...(isOffline ? { offline: true } : {}),
      },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
  }

  const lang = resolveDisplayLang(ctx);
  if (loadedResult !== undefined && isRecord(loadedResult.buildInfo)) {
    loadedResult = {
      ...loadedResult,
      buildInfo: normalizeLocalizedBuildClassFields(loadedResult.buildInfo, lang),
    };
  }

  const buildInfo = parseBuildInfoFromXml(resolved.xml);
  const extracted = extractXmlImportSummaryAndStats(resolved.xml);
  const rawMergedSummary: Record<string, unknown> = {
    ...resolved.summary,
    ...extracted.summary,
  };
  const isTwLocale = resolvePoe2ClassLocale(lang) === "tw";
  const mergedSummary: Record<string, unknown> = isTwLocale
    ? normalizeLocalizedBuildClassFields(rawMergedSummary, lang)
    : rawMergedSummary;
  const hasXmlStats = Object.keys(extracted.stats).length > 0;
  const mergedStats: Readonly<Record<string, number | string>> = hasXmlStats
    ? extracted.stats
    : resolved.stats;
  const statsSource = hasXmlStats
    ? "xml_player_stat"
    : Object.keys(resolved.stats).length > 0
      ? "importer"
      : "none";

  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    sourceKind: resolved.sourceKind,
    sourceLabel: resolved.sourceLabel,
    format: fmt,
    xmlBytes: Buffer.byteLength(resolved.xml, "utf8"),
    xmlPath: writtenXmlPath,
    buildInfo,
    summary: mergedSummary,
    stats: mergedStats,
    statsSource,
    warnings: resolved.warnings,
    ...(fmt === "xml" ? { xml: resolved.xml } : {}),
    ...(fmt === "code" ? { code: resolved.code } : {}),
    ...(loadedResult !== undefined ? { loaded: loadedResult } : {}),
  };

  if (fmt === "xml") {
    return emitCommandOutput(ctx, payload, resolved.xml);
  }
  if (fmt === "code") {
    return emitCommandOutput(ctx, payload, resolved.code);
  }

  return emitCommandOutput(
    ctx,
    payload,
    formatImportSummaryMarkdown({
      sourceKind: resolved.sourceKind,
      sourceLabel: resolved.sourceLabel,
      lang,
      xmlBytes: Buffer.byteLength(resolved.xml, "utf8"),
      codeLength: resolved.code.length,
      extracted,
      mergedStats,
      statsSource,
      writtenXmlPath,
      warnings: resolved.warnings,
      wegameChecklist: Array.isArray(mergedSummary.wegameChecklist)
        ? mergedSummary.wegameChecklist
        : undefined,
      loadedResult,
    }),
  );
}

export function registerImportCommand(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "import", handleImportCommand);
}
