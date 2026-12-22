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
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput, sanitizeClipboardBuildImportError } from "../../clipboard.js";
import { normalizeLocalizedBuildClassFields, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
import {
  applyD2CoreVariantFlag,
  formatExportShareMarkdown,
  formatLoadMarkdown,
  formatNotesMarkdown,
} from "./build_io_format.js";
import { handleD2CoreNotesCommand } from "./d2core_notes.js";
import {
  CLI_INTAKE_WARNING_MAX_CHARS,
  enforceCliIntakeByteBudget,
  prioritizeIntakeWarnings,
  truncateWarningChars,
} from "./intake_budget.js";
import { formatLoadIntakeMarkdown } from "./intake_format.js";

export { formatLoadMarkdown };

function resolveTargetSlotFlag(
  parsed: ReturnType<typeof parseSubFlags>,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  const raw = parsed.strings.get("--target") ?? parsed.strings.get("--slot");
  return resolveTargetSlot(raw, env);
}

export function mergePreResolvedLoadResult(
  rawRes: Record<string, unknown>,
  preResolved: ResolvedBuildSource | null,
  intake: boolean,
): Record<string, unknown> {
  if (preResolved === null) {
    return rawRes;
  }
  const existingImportWarns = Array.isArray(rawRes.importWarnings)
    ? rawRes.importWarnings.filter((w): w is string => typeof w === "string")
    : [];
  const existingWarns = Array.isArray(rawRes.warnings)
    ? rawRes.warnings.filter((w): w is string => typeof w === "string")
    : [];
  const mergedImportWarns = Array.from(new Set([...preResolved.warnings, ...existingImportWarns]));
  const mergedAllWarns = Array.from(new Set([...preResolved.warnings, ...existingWarns]));
  if (intake) {
    const dedupedWarns = Array.from(
      new Set(
        mergedAllWarns
          .map((w) => truncateWarningChars(w, CLI_INTAKE_WARNING_MAX_CHARS))
          .filter((w) => w.length > 0),
      ),
    );
    const { pinned, others } = prioritizeIntakeWarnings(dedupedWarns);
    const cappedWarns = [...pinned, ...others].slice(0, Math.max(6, pinned.length));
    return {
      ...rawRes,
      sourceKind: preResolved.sourceKind,
      ...(cappedWarns.length > 0 ? { warnings: cappedWarns } : {}),
    };
  }
  return {
    ...rawRes,
    sourceKind: preResolved.sourceKind,
    importWarnings: mergedImportWarns,
    ...(Object.keys(preResolved.stats).length > 0 ? { importStats: preResolved.stats } : {}),
    ...(Object.keys(preResolved.summary).length > 0 ? { importSummary: preResolved.summary } : {}),
    ...(mergedAllWarns.length > 0 ? { warnings: mergedAllWarns } : {}),
  };
}

async function handleLoadCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--clipboard", "--force", "--strict", "--intake"],
      strings: ["--target", "--slot", "--file", "--builds-dir", "--var"],
    },
    "load",
  );

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const forceReload = parsed.booleans.get("--force") === true;
  const strictImport = parsed.booleans.get("--strict") === true;
  const intake = parsed.booleans.get("--intake") === true;
  const variantFlag = parseIntFlag(parsed.strings.get("--var"), "--var", { min: 1 });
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

  if (isJsonFile && variantFlag !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flag --var on 'load' is only supported for d2core.com PoE2 planner URLs (e.g. 'https://www.d2core.com/poe2/planner?bd=<id>').",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const effectiveContent = isJsonFile
    ? resolvedInput.content
    : applyD2CoreVariantFlag(resolvedInput.content, variantFlag, "load");

  const sourcePayload = isJsonFile ? resolvedInput.sourceLabel : effectiveContent;
  const sourceLabel =
    resolvedInput.sourceLabel === "inline" && /^https?:\/\//i.test(effectiveContent.trim())
      ? effectiveContent.trim()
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
      strict: strictImport ? true : undefined,
    });
  } else if (!isJsonFile) {
    const trimmed = effectiveContent.trim();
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
            strict: strictImport ? true : undefined,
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
        ...(strictImport ? { strict: true } : {}),
        ...(intake ? { intake: true } : {}),
        ...(intake && ctx.flags.redTextAck !== undefined
          ? { red_text_ack: ctx.flags.redTextAck }
          : {}),
        ...(intake && ctx.flags.autonomous ? { autonomous: true } : {}),
      },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
  } catch (err) {
    if (resolvedInput.fromClipboard && err instanceof AppError) {
      throw sanitizeClipboardBuildImportError(err);
    }
    throw err;
  }

  let res: Record<string, unknown> = mergePreResolvedLoadResult(rawRes, preResolved, intake);

  const lang = resolveDisplayLang(ctx);
  if (isRecord(res.buildInfo)) {
    res = {
      ...res,
      buildInfo: normalizeLocalizedBuildClassFields(res.buildInfo, lang),
    };
  }
  if (intake && isRecord(res.build)) {
    res = {
      ...res,
      build: normalizeLocalizedBuildClassFields(res.build, lang),
    };
  }
  if (intake) {
    res = enforceCliIntakeByteBudget(res);
  }

  return emitCommandOutput(
    ctx,
    res,
    intake ? formatLoadIntakeMarkdown(res, target, lang) : formatLoadMarkdown(res, target, lang),
  );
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
  registerCommandFromSpec(registry, "load", handleLoadCommand);
  registerCommandFromSpec(registry, "export", handleExportCommand);
  registerCommandFromSpec(registry, "notes", handleNotesCommand);
  registerCommandFromSpec(registry, "undo", (ctx) => handleUndoRedoCommand(ctx, "undo"));
  registerCommandFromSpec(registry, "redo", (ctx) => handleUndoRedoCommand(ctx, "redo"));
}
