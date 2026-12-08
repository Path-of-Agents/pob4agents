// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isTruthyEnv,
  readStringOr,
  shareCodeToXml,
  validateBuildXml,
  validateUrl,
} from "@pob4agents/core";
import {
  isWeGameShareUrl,
  type ResolvedBuildSource,
  resolvePoe2BuildSource,
} from "@pob4agents/importers";
import { resolveEngineRoot, resolveProxy } from "@pob4agents/updater";
import { callDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { pickLocalizedField, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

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
  const cls = pickLocalizedField(info, ["classNameZh"], ["className"], lang, "?");
  const asc = pickLocalizedField(info, ["ascendClassNameZh"], ["ascendClassName"], lang, "None");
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
    if (!isRecord(w)) {
      continue;
    }
    const msg = typeof w.message === "string" ? w.message.trim() : "";
    const reason = typeof w.reason === "string" ? w.reason.trim() : "";
    const code = typeof w.code === "string" ? w.code.trim() : "";
    if (msg.length > 0) {
      pushWarn("[engine]", msg);
    } else if (code.length > 0 && reason.length > 0) {
      pushWarn("[engine]", `${code}: ${reason}`);
    } else if (code.length > 0) {
      pushWarn("[engine]", code);
    }
  }
  if (
    typeof res.disconnectedNodesDropped === "number" &&
    res.disconnectedNodesDropped > 0 &&
    !lines.some((ln) => ln.includes("[tree-disconnected]"))
  ) {
    lines.push(
      `- [tree-disconnected] ${res.disconnectedNodesDropped} passive node(s) dropped on load.`,
    );
  }
  const notes = isRecord(res.notes) ? res.notes : {};
  if (notes.hasNotes === true) {
    const cnt = typeof notes.lineCount === "number" ? notes.lineCount : 0;
    lines.push(`- Author Notes (${cnt} lines) available via \`pob2 notes\`.`);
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
      booleans: ["--clipboard"],
      strings: ["--target", "--slot", "--file", "--builds-dir"],
    },
    "load",
  );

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

  const target = resolveTargetSlotFlag(parsed, ctx.env);
  const buildsDirRaw = parsed.strings.get("--builds-dir");
  const isJsonFile =
    !resolvedInput.fromClipboard &&
    resolvedInput.sourceLabel.toLowerCase().endsWith(".json") &&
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
  // Fail fast on PoE1 XML/URL/share-code AND pre-resolve remote URLs BEFORE contacting or auto-starting a daemon.
  if (!isJsonFile) {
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
      /^https?:\/\//i.test(trimmed) ||
      /^pob2:\/\//i.test(trimmed) ||
      isWeGameShareUrl(trimmed)
    ) {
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
          if (err.code === "POE2-OFFLINE-BLOCKED") {
            throw new AppError(
              "POE2-OFFLINE-BLOCKED",
              "OfflineBlocked",
              "Network request blocked because offline mode is enabled (clipboard URL).",
              { exitCode: EXIT_CODES.INVALID_ARGS },
            );
          }
          if (
            err.code === "POE2-IMPORT-ERROR" &&
            (err.details?.reason === "solvedexile_profile_page_unsupported" ||
              err.details?.reason === "solvedexile_unsupported_url")
          ) {
            throw new AppError(
              "POE2-IMPORT-ERROR",
              "ImportError",
              "Clipboard URL points to an unsupported Solved Exile page. Copy a specific build share URL (/u/<handle>/<slug> or /b/<id>) or press 'C' on Solved Exile and run `pob2 load --clipboard`.",
              {
                exitCode: EXIT_CODES.INVALID_ARGS,
                ...(err.hint !== undefined ? { hint: err.hint } : {}),
                details: { reason: err.details.reason },
              },
            );
          }
          if (
            err.code === "POE2-IMPORT-ERROR" &&
            err.details?.reason === "poe_ninja_overview_page_unsupported"
          ) {
            throw new AppError(
              "POE2-IMPORT-ERROR",
              "ImportError",
              "Clipboard URL points to an unsupported poe.ninja page (R-08: no HTML scraping). Copy a single character URL or click 'Copy PoB Code' and run `pob2 load --clipboard`.",
              {
                exitCode: EXIT_CODES.INVALID_ARGS,
                ...(err.hint !== undefined ? { hint: err.hint } : {}),
                details: { reason: "poe_ninja_overview_page_unsupported" },
              },
            );
          }
        }
        throw err;
      }
    }
  }

  const effectiveSourcePayload = preResolved !== null ? preResolved.code : sourcePayload;
  const effectiveSourceLabel =
    preResolved !== null && preResolved.sourceLabel.trim().length > 0
      ? preResolved.sourceLabel
      : sourceLabel;
  const rawRes = await callDaemon(
    "load",
    {
      target,
      source: effectiveSourcePayload,
      sourceLabel: effectiveSourceLabel,
      ...(buildsDirRaw !== undefined ? { builds_dir: path.resolve(ctx.cwd, buildsDirRaw) } : {}),
      ...(effectiveProxy !== null ? { proxy: effectiveProxy } : {}),
      ...(isOffline ? { offline: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );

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
      ...(mergedAllWarns.length > 0 ? { warnings: mergedAllWarns } : {}),
    };
  }

  return emitCommandOutput(ctx, res, formatLoadMarkdown(res, target, resolveDisplayLang(ctx)));
}

async function handleExportCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--xml"],
      strings: ["--format", "--target", "--slot"],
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
  const includeXml = parsed.booleans.get("--xml") === true || rawFmt === "xml";
  const target = resolveTargetSlotFlag(parsed, ctx.env);

  const res = await callDaemon(
    "export",
    { target, include_xml: includeXml, format: includeXml ? "xml" : "code" },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );

  const body = includeXml ? readStringOr(res, "xml") : readStringOr(res, "code");
  return emitCommandOutput(ctx, res, body);
}

async function handleNotesCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      strings: ["--target", "--slot"],
    },
    "notes",
  );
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
      "Load a PoE2 build (code, XML, @file, stdin, --clipboard, pobb.in/poe2db/poe.ninja/solvedexile/WeGame, or local Builds/*.xml).",
    usage: "[<source>] [--clipboard] [--file <path>] [--target main|compare] [--builds-dir <dir>]",
    handler: handleLoadCommand,
  });

  registry.register({
    name: "export",
    summary: "Export the active PoE2 build slot as a PoB2 share code or XML.",
    usage: "[--format code|xml] [--xml] [--target main|compare]",
    handler: handleExportCommand,
  });

  registry.register({
    name: "notes",
    summary: "Show author build Notes with PoB colour escape codes stripped.",
    usage: "[--target main|compare]",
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
