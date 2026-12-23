// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, isTruthyEnv, shareCodeToXml } from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcParams } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
import { formatCompareMarkdown, formatDiffMarkdown } from "./compare_format.js";

export { formatCompareMarkdown, formatDiffMarkdown };

const COMPARE_SLOT_NAME_RE = /^[a-zA-Z0-9._-]{1,48}$/;
const BUILD_FILE_EXT_RE = /\.(?:xml|json|build|txt|pob)$/i;

function isNamedCompareSlotArg(raw: string, cwd: string): boolean {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "-" ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("<") ||
    trimmed.startsWith("@") ||
    trimmed.includes("://") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /\s/.test(trimmed)
  ) {
    return false;
  }
  if (BUILD_FILE_EXT_RE.test(trimmed)) {
    return false;
  }
  if (fs.existsSync(trimmed) || fs.existsSync(path.resolve(cwd, trimmed))) {
    return false;
  }
  if (!COMPARE_SLOT_NAME_RE.test(trimmed)) {
    return false;
  }
  // Distinguish a very short valid PoB share code (<=48 base64url chars) from a named slot.
  try {
    if (shareCodeToXml(trimmed).trim().startsWith("<")) {
      return false;
    }
  } catch {
    // Not a PoB share code; treat as a named build slot.
  }
  return true;
}

function resolveOptionalBuildSourceArg(
  ctx: CliCommandContext,
  inline: string | undefined,
  fileFlag: string | undefined,
  useClipboard: boolean,
): string | undefined {
  if (!useClipboard && fileFlag === undefined && inline === undefined) {
    return undefined;
  }
  const resolved = resolveCliInput({
    inline,
    filePath: fileFlag,
    useClipboard,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });
  const isJsonFile =
    !resolved.fromClipboard &&
    resolved.sourceLabel.toLowerCase().endsWith(".json") &&
    fs.existsSync(resolved.sourceLabel);
  return isJsonFile ? resolved.sourceLabel : resolved.content;
}

async function handleCompareCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 2,
      booleans: ["--clipboard", "--normalize-config", "--slot-gaps"],
      strings: ["--target", "--slot", "--ref-target", "--file"],
    },
    "compare",
  );

  const targetFlag = parsed.strings.get("--target");
  const slotFlag = parsed.strings.get("--slot");
  let mainSlot = resolveTargetSlot(targetFlag ?? slotFlag, ctx.env);
  let refTargetRaw = parsed.strings.get("--ref-target");
  let refInline = parsed.positionals[0];
  const extraPos = parsed.positionals[1];
  const fileFlag = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const normalizeConfig = parsed.booleans.get("--normalize-config") === true;
  const slotGaps = parsed.booleans.get("--slot-gaps") === true;

  if (extraPos !== undefined && refInline !== undefined) {
    if (targetFlag !== undefined || slotFlag !== undefined || refTargetRaw !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine two positional arguments with --target, --slot, or --ref-target.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    mainSlot = normalizeSlotName(refInline);
    if (isNamedCompareSlotArg(extraPos, ctx.cwd)) {
      refInline = undefined;
      refTargetRaw = extraPos;
    } else {
      refInline = extraPos;
    }
  } else if (
    extraPos === undefined &&
    refInline !== undefined &&
    fileFlag === undefined &&
    !useClipboard &&
    isNamedCompareSlotArg(refInline, ctx.cwd)
  ) {
    if (refTargetRaw !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot specify both a positional reference slot and --ref-target.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    refTargetRaw = refInline;
    refInline = undefined;
  }

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const refSource = resolveOptionalBuildSourceArg(ctx, refInline, fileFlag, useClipboard);
  const rpcParams: DaemonRpcParams<"compare"> = {
    target: mainSlot,
    ...(isOffline ? { offline: true } : {}),
    ...(normalizeConfig ? { normalize_config: true } : {}),
    ...(slotGaps ? { slot_gaps: true } : {}),
  };
  if (refSource !== undefined) {
    rpcParams.ref_source = refSource;
  } else {
    const normRef = normalizeSlotName(refTargetRaw ?? (mainSlot === "main" ? "compare" : "main"));
    if (normRef === mainSlot) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Cannot compare build slot '${mainSlot}' against itself.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    rpcParams.ref_target = normRef;
  }

  const res = await callDaemon("compare", rpcParams, {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
    timeoutMs: 120_000,
  });
  return emitCommandOutput(ctx, res, formatCompareMarkdown(res, resolveDisplayLang(ctx)));
}

async function handleDiffCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    { positionals: 1, booleans: ["--clipboard"], strings: ["--target", "--slot", "--file"] },
    "diff",
  );

  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const source = resolveOptionalBuildSourceArg(
    ctx,
    parsed.positionals[0],
    parsed.strings.get("--file"),
    parsed.booleans.get("--clipboard") === true,
  );
  if (source === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "diff requires <other-source>, --file <path>, or --clipboard.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const res = await callDaemon(
    "diff",
    { target, source, ...(isOffline ? { offline: true } : {}) },
    {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
      timeoutMs: 120_000,
    },
  );
  return emitCommandOutput(ctx, res, formatDiffMarkdown(res, resolveDisplayLang(ctx)));
}

export function registerCompareDiffCommands(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "compare", handleCompareCommand);
  registerCommandFromSpec(registry, "diff", handleDiffCommand);
}
