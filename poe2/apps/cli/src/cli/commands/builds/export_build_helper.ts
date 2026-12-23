// SPDX-License-Identifier: GPL-3.0-only
import { parseWeaponSetIndex, type WeaponSetIndex } from "@pob4agents/analyzer";
import {
  type BuildShareProvider,
  exportPob2XmlToBuildPlanner,
  type Poe2DbPageLang,
  writeBuildPlannerFileToGameDir,
} from "@pob4agents/build-import";
import { AppError, EXIT_CODES, echoArg, isTruthyEnv, parseChangelogLang } from "@pob4agents/core";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { formatExportBuildWriteMarkdown } from "./build_io_format.js";

export interface ParsedExportFlags {
  readonly target: string;
  readonly isBuildFormat: boolean;
  readonly includeXml: boolean;
  readonly mergeStages: boolean;
  readonly writeGameDir: boolean;
  readonly dropWeaponSet: WeaponSetIndex | undefined;
  readonly shareProvider: BuildShareProvider | undefined;
  readonly explicitLang: Poe2DbPageLang | undefined;
}

export function parseExportCommandFlags(ctx: CliCommandContext): ParsedExportFlags {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--xml", "--merge-stages", "--write-game-dir"],
      strings: ["--format", "--target", "--slot", "--share", "--lang", "--drop-weapon-set"],
    },
    "export",
  );

  const rawFmt = parsed.strings.get("--format")?.trim().toLowerCase();
  if (rawFmt !== undefined && rawFmt !== "code" && rawFmt !== "xml" && rawFmt !== "build") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported --format '${echoArg(rawFmt)}' for export (expected code|xml|build).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const isBuildFormat = rawFmt === "build";
  const mergeStages = parsed.booleans.get("--merge-stages") === true;
  const writeGameDir = parsed.booleans.get("--write-game-dir") === true;
  const xmlBool = parsed.booleans.get("--xml") === true;

  if (isBuildFormat && xmlBool) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine --xml with --format build.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if ((mergeStages || writeGameDir) && !isBuildFormat) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flags --merge-stages and --write-game-dir are only supported when combined with --format build.",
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
  if (shareProvider !== undefined && isBuildFormat) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine --share poe2db with --format build.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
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
  if (explicitLang !== undefined && shareProvider === undefined && !isBuildFormat) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Flag --lang is only supported when combined with --share poe2db or --format build.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const includeXml = xmlBool || rawFmt === "xml";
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

  const rawSlot = parsed.strings.get("--target") ?? parsed.strings.get("--slot");
  const target = resolveTargetSlot(rawSlot, ctx.env);

  return {
    target,
    isBuildFormat,
    includeXml,
    mergeStages,
    writeGameDir,
    dropWeaponSet,
    shareProvider,
    explicitLang,
  };
}

export function emitBuildPlannerExport(params: {
  readonly ctx: CliCommandContext;
  readonly rawXml: string;
  readonly target: string;
  readonly lang: Poe2DbPageLang;
  readonly mergeStages: boolean;
  readonly writeGameDir: boolean;
  readonly basePayload: Readonly<Record<string, unknown>>;
}): number {
  const { ctx, rawXml, target, lang, mergeStages, writeGameDir, basePayload } = params;
  if (rawXml.trim().length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Slot '${target}' exported empty PoB2 XML; cannot generate .build JSON.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const exportedBuild = exportPob2XmlToBuildPlanner(rawXml, {
    lang,
    mergeStages,
    assetsDir: ctx.options.assetsDir,
    env: ctx.env,
  });
  const warnings: string[] = [...exportedBuild.warnings];
  let written: ReturnType<typeof writeBuildPlannerFileToGameDir> | undefined;
  if (writeGameDir) {
    written = writeBuildPlannerFileToGameDir(exportedBuild.json, exportedBuild.filename, {
      platform: ctx.options.platform,
      env: ctx.env,
      homeDir: ctx.options.homeDir,
      knownFolderRunner: ctx.options.knownFolderRunner,
    });
    warnings.push(...written.warnings);
  }
  const buildPayload: Record<string, unknown> = {
    ...(Object.hasOwn(basePayload, "droppedWeaponSet")
      ? { droppedWeaponSet: basePayload.droppedWeaponSet }
      : {}),
    format: "build",
    lang: exportedBuild.lang,
    mergeStages: exportedBuild.mergeStages,
    filename: written?.filename ?? exportedBuild.filename,
    build: exportedBuild.build,
    stats: exportedBuild.stats,
    ...(written !== undefined
      ? {
          writtenPath: written.filePath,
          gameBuildsDir: written.dir,
          gameBuildsDirMethod: written.method,
          bytesWritten: written.bytesWritten,
        }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  const hasExplicitOut = ctx.flags.outPath !== undefined && ctx.flags.outPath.trim().length > 0;
  const textBody =
    written !== undefined && !hasExplicitOut
      ? formatExportBuildWriteMarkdown(exportedBuild, written, warnings)
      : exportedBuild.json;
  return emitCommandOutput(ctx, buildPayload, textBody, { bypassOutputValve: true });
}
