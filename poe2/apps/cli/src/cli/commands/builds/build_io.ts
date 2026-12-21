// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  buildPoe2DbWeaponSet3Warning,
  inspectBuildXmlWeaponSets,
  parseWeaponSetIndex,
  stripWeaponSetFromBuildXml,
  type WeaponSetIndex,
} from "@pob4agents/analyzer";
import {
  type BuildShareProvider,
  isD2CoreUrl,
  isWeGameShareUrl,
  type Poe2DbPageLang,
  type Poe2DbShareResult,
  parseWeGameShareUrl,
  type ResolvedBuildSource,
  resolvePoe2BuildSource,
  shareBuildToPoe2Db,
} from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isTruthyEnv,
  parseChangelogLang,
  readStringOr,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml, validateUrl } from "@pob4agents/game-data";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveProxy } from "@pob4agents/platform";
import { callDaemon, hasRunningDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput, sanitizeClipboardBuildImportError } from "../../clipboard.js";
import {
  normalizeLocalizedBuildClassFields,
  pickLocalizedClassField,
  resolveDisplayLang,
} from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { handleD2CoreNotesCommand } from "./d2core_notes.js";
import { formatEngineWarningText } from "./engine_warnings_format.js";
import { formatSquireSummaryLine } from "./squire_format.js";

function resolveTargetSlotFlag(
  parsed: ReturnType<typeof parseSubFlags>,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  const raw = parsed.strings.get("--target") ?? parsed.strings.get("--slot");
  return resolveTargetSlot(raw, env);
}

export function formatLoadMarkdown(
  res: Readonly<Record<string, unknown>>,
  target: string,
  lang = "en",
): string {
  const info = isRecord(res.buildInfo) ? res.buildInfo : {};
  const cls = pickLocalizedClassField(info, "classNameZh", "className", lang, "?");
  const asc = pickLocalizedClassField(info, "ascendClassNameZh", "ascendClassName", lang, "None");
  const lvl = typeof info.level === "number" ? String(info.level) : "?";
  const srcKind = readStringOr(res, "sourceKind", "build");
  const lines: string[] = [
    `Loaded PoE2 build into slot \`${target}\` (${srcKind}): ${cls} / ${asc} Lv${lvl}`,
  ];
  const seen = new Set<string>();
  const pushWarn = (prefix: string, raw: unknown): void => {
    if (typeof raw !== "string") {
      return;
    }
    const text = raw.trim();
    if (text.length === 0 || seen.has(text)) {
      return;
    }
    seen.add(text);
    lines.push(prefix.length > 0 ? `- ${prefix} ${text}` : `- ${text}`);
  };
  const fixups = Array.isArray(res.fixupWarnings) ? res.fixupWarnings : [];
  for (const w of fixups) {
    pushWarn("", w);
  }
  const impWarns = Array.isArray(res.importWarnings) ? res.importWarnings : [];
  for (const w of impWarns) {
    pushWarn("[import]", w);
  }
  const merged = Array.isArray(res.warnings) ? res.warnings : [];
  for (const w of merged) {
    pushWarn("", w);
  }
  const engWarns = Array.isArray(res.engineWarnings) ? res.engineWarnings : [];
  for (const w of engWarns) {
    const text = formatEngineWarningText(w);
    if (text !== null) {
      pushWarn("[engine]", text);
    }
  }
  if (
    typeof res.disconnectedNodesDropped === "number" &&
    res.disconnectedNodesDropped > 0 &&
    !lines.some((ln) => ln.includes("[tree-disconnected]"))
  ) {
    const rawDropped = Array.isArray(res.droppedNodeIds)
      ? res.droppedNodeIds.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
      : [];
    const shown = rawDropped.slice(0, 20).map((n) => Math.trunc(n));
    const more = res.disconnectedNodesDropped - shown.length;
    const idTail =
      shown.length > 0
        ? ` (dropped: [${shown.join(", ")}${more > 0 ? `, +${more} more` : ""}])`
        : "";
    lines.push(
      `- [tree-disconnected] ${res.disconnectedNodesDropped} passive node(s) dropped on load${idTail}.`,
    );
  }
  const notes = isRecord(res.notes) ? res.notes : {};
  if (notes.hasNotes === true) {
    const cnt = typeof notes.lineCount === "number" ? notes.lineCount : 0;
    lines.push(`- Author Notes (${cnt} lines) available via \`pob2 notes\`.`);
  }
  const summary = isRecord(res.importSummary) ? res.importSummary : null;
  if (summary !== null && Array.isArray(summary.variants) && summary.variants.length > 1) {
    const activeIdx =
      typeof summary.activeVariantIndex === "number" ? summary.activeVariantIndex : 1;
    const varLabels = summary.variants
      .filter((v): v is Record<string, unknown> => isRecord(v))
      .map(
        (v) =>
          `#${String(v.index ?? "?")} ${readStringOr(v, "name", "?")}(Lv${String(v.level ?? "?")})`,
      );
    if (varLabels.length > 0) {
      lines.push(
        `- Active variant: #${activeIdx} of ${varLabels.length} (${varLabels.join(" | ")})`,
      );
    }
  }
  const squireLine = formatSquireSummaryLine(res.squire, lang);
  if (squireLine.length > 0) {
    lines.push(squireLine);
  }
  return lines.join("\n");
}

function formatNotesMarkdown(res: Readonly<Record<string, unknown>>): string {
  const hasNotes = res.hasNotes === true;
  if (!hasNotes) {
    return "No author build notes found.";
  }
  const text = readStringOr(res, "text");
  const count = typeof res.lineCount === "number" ? res.lineCount : 0;
  return `### Author Build Notes (${count} lines)\n\n${text}`;
}

async function handleLoadCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--clipboard", "--force"],
      strings: ["--target", "--slot", "--file", "--builds-dir"],
    },
    "load",
  );

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const forceReload = parsed.booleans.get("--force") === true;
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

  const target = resolveTargetSlotFlag(parsed, ctx.env);
  const buildsDirRaw = parsed.strings.get("--builds-dir");
  const lowerSourceLabel = resolvedInput.sourceLabel.toLowerCase();
  const isBuildFile = lowerSourceLabel.endsWith(".build");
  const isJsonFile =
    !resolvedInput.fromClipboard &&
    (lowerSourceLabel.endsWith(".json") || isBuildFile) &&
    fs.existsSync(resolvedInput.sourceLabel);

  const sourcePayload = isJsonFile ? resolvedInput.sourceLabel : resolvedInput.content;
  const sourceLabel =
    resolvedInput.sourceLabel === "inline" && /^https?:\/\//i.test(resolvedInput.content.trim())
      ? resolvedInput.content.trim()
      : resolvedInput.fromClipboard
        ? resolvedInput.sourceLabel
        : resolvedInput.sourceLabel !== "inline" && resolvedInput.sourceLabel !== "stdin"
          ? path.basename(resolvedInput.sourceLabel)
          : resolvedInput.sourceLabel;

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const effectiveProxy = resolveProxy(undefined, ctx.env);
  let preResolved: ResolvedBuildSource | null = null;
  // Fail fast on PoE1 XML/URL/share-code, .build planner JSON, AND pre-resolve remote URLs BEFORE contacting or auto-starting a daemon.
  if (isJsonFile && isBuildFile) {
    const engineDir = resolveEngineRoot(ctx.runtimeDir, {
      env: ctx.env,
      platform: ctx.options.platform,
    });
    preResolved = await resolvePoe2BuildSource(resolvedInput.sourceLabel, {
      engineDir,
      env: ctx.env,
      proxy: effectiveProxy ?? undefined,
      offline: isOffline ? true : undefined,
    });
  } else if (!isJsonFile) {
    const trimmed = resolvedInput.content.trim();
    validateUrl(trimmed, { expectedGame: "poe2", cliSubcommand: "load" });
    if (trimmed.startsWith("<")) {
      validateBuildXml(trimmed, { expectedGame: "poe2", sourceHint: sourceLabel });
    } else if (/^[A-Za-z0-9_-]{32,}$/.test(trimmed)) {
      try {
        validateBuildXml(shareCodeToXml(trimmed), {
          expectedGame: "poe2",
          sourceHint: sourceLabel,
        });
      } catch (err) {
        if (err instanceof AppError && err.category === "CrossGameBlock") {
          throw err;
        }
      }
    } else if (
      trimmed.startsWith("{") ||
      /^https?:\/\//i.test(trimmed) ||
      /^pob2:\/\//i.test(trimmed) ||
      isWeGameShareUrl(trimmed) ||
      isD2CoreUrl(trimmed)
    ) {
      let delegateWeGameToDaemon = false;
      if (isWeGameShareUrl(trimmed) && !isOffline) {
        try {
          parseWeGameShareUrl(trimmed);
          delegateWeGameToDaemon = await hasRunningDaemon({
            runtimeDir: ctx.runtimeDir,
            env: ctx.env,
            platform: ctx.options.platform,
          }).catch(() => false);
        } catch (err) {
          if (resolvedInput.fromClipboard && err instanceof AppError) {
            throw sanitizeClipboardBuildImportError(err);
          }
          throw err;
        }
      }
      if (!delegateWeGameToDaemon) {
        try {
          const engineDir = resolveEngineRoot(ctx.runtimeDir, {
            env: ctx.env,
            platform: ctx.options.platform,
          });
          preResolved = await resolvePoe2BuildSource(trimmed, {
            engineDir,
            env: ctx.env,
            proxy: effectiveProxy ?? undefined,
            offline: isOffline ? true : undefined,
          });
        } catch (err) {
          if (resolvedInput.fromClipboard && err instanceof AppError) {
            throw sanitizeClipboardBuildImportError(err);
          }
          throw err;
        }
      }
    }
  }

  const effectiveSourcePayload = preResolved !== null ? preResolved.code : sourcePayload;
  const effectiveSourceLabel =
    preResolved !== null && preResolved.sourceLabel.trim().length > 0
      ? preResolved.sourceLabel
      : sourceLabel;
  let rawRes: Record<string, unknown>;
  try {
    rawRes = await callDaemon(
      "load",
      {
        target,
        source: effectiveSourcePayload,
        sourceLabel: effectiveSourceLabel,
        ...(buildsDirRaw !== undefined ? { builds_dir: path.resolve(ctx.cwd, buildsDirRaw) } : {}),
        ...(effectiveProxy !== null ? { proxy: effectiveProxy } : {}),
        ...(isOffline ? { offline: true } : {}),
        ...(forceReload ? { force: true } : {}),
      },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
  } catch (err) {
    if (resolvedInput.fromClipboard && err instanceof AppError) {
      throw sanitizeClipboardBuildImportError(err);
    }
    throw err;
  }

  let res: Record<string, unknown> = rawRes;
  if (preResolved !== null) {
    const existingImportWarns = Array.isArray(rawRes.importWarnings)
      ? rawRes.importWarnings.filter((w): w is string => typeof w === "string")
      : [];
    const existingWarns = Array.isArray(rawRes.warnings)
      ? rawRes.warnings.filter((w): w is string => typeof w === "string")
      : [];
    const mergedImportWarns = Array.from(
      new Set([...preResolved.warnings, ...existingImportWarns]),
    );
    const mergedAllWarns = Array.from(new Set([...preResolved.warnings, ...existingWarns]));
    res = {
      ...rawRes,
      sourceKind: preResolved.sourceKind,
      importWarnings: mergedImportWarns,
      ...(Object.keys(preResolved.summary).length > 0
        ? { importSummary: preResolved.summary }
        : {}),
      ...(mergedAllWarns.length > 0 ? { warnings: mergedAllWarns } : {}),
    };
  }

  const lang = resolveDisplayLang(ctx);
  if (isRecord(res.buildInfo)) {
    res = {
      ...res,
      buildInfo: normalizeLocalizedBuildClassFields(res.buildInfo, lang),
    };
  }

  return emitCommandOutput(ctx, res, formatLoadMarkdown(res, target, lang));
}

function formatExportShareMarkdown(
  share: Poe2DbShareResult,
  warnings: readonly string[] = [],
): string {
  const lines: string[] = [`PoE2DB Share Link: ${share.url}`];
  if (share.url !== share.canonicalUrl) {
    lines.push(`Canonical URL: ${share.canonicalUrl}`);
  }
  lines.push(`Raw URL: ${share.rawUrl}`);
  for (const w of warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

async function handleExportCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--xml"],
      strings: ["--format", "--target", "--slot", "--share", "--lang", "--drop-weapon-set"],
    },
    "export",
  );

  const rawFmt = parsed.strings.get("--format")?.trim().toLowerCase();
  if (rawFmt !== undefined && rawFmt !== "code" && rawFmt !== "xml") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported --format '${echoArg(rawFmt)}' for export (expected code|xml).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const rawDropWs = parsed.strings.get("--drop-weapon-set");
  const dropWeaponSet: WeaponSetIndex | undefined =
    rawDropWs !== undefined ? parseWeaponSetIndex(rawDropWs, "--drop-weapon-set") : undefined;
  const rawShare = parsed.strings.get("--share");
  let shareProvider: BuildShareProvider | undefined;
  if (rawShare !== undefined) {
    const normShare = rawShare.trim().toLowerCase();
    if (normShare !== "poe2db") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unsupported --share '${echoArg(rawShare)}' for export (expected poe2db).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    shareProvider = "poe2db";
  }

  const rawLang = parsed.strings.get("--lang");
  let explicitLang: Poe2DbPageLang | undefined;
  if (rawLang !== undefined) {
    const parsedLang = parseChangelogLang(rawLang);
    if (parsedLang === null) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unsupported --lang '${echoArg(rawLang)}' for export (expected en, zh-CN, or zh-TW).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    explicitLang = parsedLang;
  }
  if (explicitLang !== undefined && shareProvider === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flag --lang is only supported when combined with --share poe2db.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const includeXml = parsed.booleans.get("--xml") === true || rawFmt === "xml";
  if (shareProvider !== undefined && includeXml) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine --share poe2db with --xml or --format xml; PoE2DB sharing requires a PoB2 share code.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  if (shareProvider !== undefined && isOffline) {
    throw new AppError(
      "POE2-OFFLINE-BLOCKED",
      "OfflineBlocked",
      "Cannot share build to PoE2DB while offline mode (--offline / POB2_OFFLINE) is enabled.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const target = resolveTargetSlotFlag(parsed, ctx.env);
  const res = await callDaemon(
    "export",
    { target, include_xml: includeXml, format: includeXml ? "xml" : "code" },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );

  let effectiveCode = readStringOr(res, "code").trim();
  let effectiveXml = includeXml ? readStringOr(res, "xml") : "";
  const resolveEffectiveXml = (): string => {
    if (effectiveXml.length > 0) {
      return effectiveXml;
    }
    if (effectiveCode.length > 0) {
      effectiveXml = shareCodeToXml(effectiveCode);
    }
    return effectiveXml;
  };

  let outPayload: Record<string, unknown> = { ...res };
  if (dropWeaponSet !== undefined) {
    const rawXml = resolveEffectiveXml();
    if (rawXml.trim().length > 0) {
      const stripped = stripWeaponSetFromBuildXml(rawXml, dropWeaponSet);
      if (stripped.changed) {
        validateBuildXml(stripped.xml, { expectedGame: "poe2", sourceHint: "export" });
        effectiveXml = stripped.xml;
        effectiveCode = xmlToShareCode(stripped.xml);
        outPayload = {
          ...outPayload,
          code: effectiveCode,
          ...(includeXml ? { xml: effectiveXml } : {}),
        };
      }
      outPayload = {
        ...outPayload,
        droppedWeaponSet: {
          weaponSet: stripped.weaponSet,
          changed: stripped.changed,
          removedNodeCount: stripped.removedNodeIds.length,
          removedNodeIds: stripped.removedNodeIds,
          removedAttributeOverrideIds: stripped.removedAttributeOverrideIds,
          removedSocketNodeIds: stripped.removedSocketNodeIds,
        },
      };
    }
  }

  if (shareProvider === "poe2db") {
    if (effectiveCode.length === 0) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Slot '${target}' exported an empty PoB2 share code.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const shareWarnings: string[] = [];
    const uploadXml = resolveEffectiveXml();
    if (uploadXml.trim().length > 0) {
      const wsInfo = inspectBuildXmlWeaponSets(uploadXml);
      if (wsInfo.hasWeaponSet3) {
        shareWarnings.push(buildPoe2DbWeaponSet3Warning(wsInfo.totalWs3Count));
      }
    }
    const shareLang: Poe2DbPageLang = explicitLang ?? resolveDisplayLang(ctx);
    const share = await shareBuildToPoe2Db(effectiveCode, {
      lang: shareLang,
      env: ctx.env,
      offline: false,
      transport: ctx.options.httpTransport,
    });
    const sharePayload: Record<string, unknown> = {
      ...outPayload,
      share,
      ...(shareWarnings.length > 0 ? { warnings: shareWarnings } : {}),
    };
    return emitCommandOutput(ctx, sharePayload, formatExportShareMarkdown(share, shareWarnings));
  }

  const body = includeXml ? readStringOr(outPayload, "xml") : readStringOr(outPayload, "code");
  return emitCommandOutput(ctx, outPayload, body, { bypassOutputValve: true });
}

async function handleNotesCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--no-comments", "--full"],
      strings: ["--target", "--slot", "--var"],
    },
    "notes",
  );
  const directUrl = parsed.positionals[0];
  if (directUrl !== undefined) {
    return handleD2CoreNotesCommand(ctx, parsed, directUrl);
  }
  if (
    parsed.booleans.get("--no-comments") === true ||
    parsed.booleans.get("--full") === true ||
    parsed.strings.has("--var") ||
    (ctx.flags.section !== undefined && ctx.flags.section.trim().length > 0)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flags --var, --no-comments, --full, and --section on 'notes' require a direct <d2core_url> positional argument.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const target = resolveTargetSlotFlag(parsed, ctx.env);
  const res = await callDaemon(
    "notes",
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(ctx, res, formatNotesMarkdown(res));
}

async function handleUndoRedoCommand(
  ctx: CliCommandContext,
  direction: "undo" | "redo",
): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      strings: ["--target", "--slot"],
    },
    direction,
  );
  const target = resolveTargetSlotFlag(parsed, ctx.env);
  const res = await callDaemon(
    direction,
    { target },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const verb = direction === "undo" ? "Undone" : "Redone";
  const undoDepth = typeof res.undoDepth === "number" ? res.undoDepth : 0;
  const redoDepth = typeof res.redoDepth === "number" ? res.redoDepth : 0;
  const md = `${verb} slot \`${target}\` (undoDepth=${undoDepth}, redoDepth=${redoDepth}).`;
  return emitCommandOutput(ctx, res, md);
}

export function registerBuildIoCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "load",
    summary:
      "Load a PoE2 build (code, XML, @file, stdin, --clipboard, pobb.in/poe2db/poe.ninja/solvedexile/d2core.com/WeGame, or local Builds/*.xml).",
    usage:
      "[<source>] [--clipboard] [--file <path>] [--target main|compare] [--builds-dir <dir>] [--force]",
    handler: handleLoadCommand,
  });

  registry.register({
    name: "export",
    summary: "Export the active PoE2 build slot as a PoB2 share code, XML, or PoE2DB share link.",
    usage:
      "[--format code|xml] [--xml] [--share poe2db] [--lang en|zh-CN|zh-TW] [--drop-weapon-set 1|2|3] [--target main|compare]",
    handler: handleExportCommand,
  });

  registry.register({
    name: "notes",
    summary:
      "Show loaded build Notes (daemon) or read full d2core.com PoE2 guide & comments directly without starting the engine.",
    usage:
      "[<d2core_url>] [--var <N>] [--no-comments] [--full] [--section <id>] [--target main|compare]",
    handler: handleNotesCommand,
  });

  registry.register({
    name: "undo",
    summary: "Undo the last committed edit on the target PoE2 build slot.",
    usage: "[--target main|compare]",
    handler: (ctx) => handleUndoRedoCommand(ctx, "undo"),
  });

  registry.register({
    name: "redo",
    summary: "Redo the previously undone edit on the target PoE2 build slot.",
    usage: "[--target main|compare]",
    handler: (ctx) => handleUndoRedoCommand(ctx, "redo"),
  });
}
