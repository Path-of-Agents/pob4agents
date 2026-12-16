// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  isRecord,
  isTruthyEnv,
  readNumberOr,
  readStringOr,
  shareCodeToXml,
} from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcParams } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import {
  isZhDisplayLang,
  pickLocalizedClassField,
  pickLocalizedField,
  resolveDisplayLang,
} from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

export function formatCompareMarkdown(res: Readonly<Record<string, unknown>>, lang = "en"): string {
  const main = isRecord(res.main) ? res.main : {};
  const ref = isRecord(res.ref) ? res.ref : {};
  const gap = isRecord(res.gap) ? res.gap : {};
  const dims = Array.isArray(res.dimensions) ? res.dimensions : [];
  const mainCls = pickLocalizedClassField(main, "classNameZh", "className", lang, "?");
  const refCls = pickLocalizedClassField(ref, "classNameZh", "className", lang, "?");
  const rawBottleneck = readStringOr(res, "topBottleneck", "none");
  let bottleneckLabel = rawBottleneck;
  if (isZhDisplayLang(lang)) {
    const matched = dims.find(
      (row): row is Readonly<Record<string, unknown>> =>
        isRecord(row) && readStringOr(row, "dimension") === rawBottleneck,
    );
    if (matched !== undefined) {
      bottleneckLabel = pickLocalizedField(
        matched,
        ["labelZh"],
        ["label", "dimension"],
        lang,
        rawBottleneck,
      );
    }
  }
  const lines = [
    `### PoE2 5-Dimension Compare Report (vs \`${readStringOr(res, "reference", "ref")}\`)`,
    `- Main: ${mainCls} Lv${readNumberOr(main, "level", 1)} | DPS=${readNumberOr(main, "primaryDps", 0).toFixed(1)} | EHP=${readNumberOr(main, "totalEhp", 0).toFixed(1)}`,
    `- Ref:  ${refCls} Lv${readNumberOr(ref, "level", 1)} | DPS=${readNumberOr(ref, "primaryDps", 0).toFixed(1)} | EHP=${readNumberOr(ref, "totalEhp", 0).toFixed(1)}`,
    `- Gap:  dDPS ${readNumberOr(gap, "deltaDpsPct", 0) >= 0 ? "+" : ""}${readNumberOr(gap, "deltaDpsPct", 0).toFixed(1)}% | dEHP ${readNumberOr(gap, "deltaEhpPct", 0) >= 0 ? "+" : ""}${readNumberOr(gap, "deltaEhpPct", 0).toFixed(1)}% | Top bottleneck: \`${bottleneckLabel}\``,
    "",
    "| Rank | Dimension | dDPS % | dEHP % | Impact |",
    "|---:|---|---:|---:|---:|",
  ];
  for (const row of dims) {
    if (!isRecord(row)) continue;
    const dimLabel = pickLocalizedField(row, ["labelZh"], ["label", "dimension"], lang, "");
    lines.push(
      `| ${readNumberOr(row, "rank", 0)} | ${dimLabel} | ${readNumberOr(row, "deltaDpsPct", 0).toFixed(1)}% | ${readNumberOr(row, "deltaEhpPct", 0).toFixed(1)}% | ${readNumberOr(row, "impactScore", 0).toFixed(1)} |`,
    );
  }
  const treeDiff = isRecord(res.treeDiff) ? res.treeDiff : null;
  if (treeDiff !== null) {
    lines.push(
      `\n- Tree diff: +${readNumberOr(treeDiff, "addedCount", 0)} / -${readNumberOr(treeDiff, "removedCount", 0)} nodes | Gold respec: ${readNumberOr(treeDiff, "goldRespecTotal", 0)}`,
    );
  }
  return lines.join("\n");
}

export function formatDiffMarkdown(res: Readonly<Record<string, unknown>>, lang = "en"): string {
  const before = isRecord(res.before) ? res.before : {};
  const after = isRecord(res.after) ? res.after : {};
  const treeDiff = isRecord(res.treeDiff) ? res.treeDiff : {};
  const targetLabel = pickLocalizedField(res, ["targetSourceZh"], ["targetSource"], lang, "other");
  const lines = [
    `### PoE2 Build Diff (target=\`${targetLabel}\`)`,
    `- Primary DPS (${readStringOr(before, "primaryDpsKey", "CombinedDPS")}): ${String(before.primaryDps ?? 0)} -> ${String(after.primaryDps ?? 0)}`,
    `- TotalEHP: ${String(before.totalEhp ?? 0)} -> ${String(after.totalEhp ?? 0)} | Life: ${String(before.life ?? 0)} -> ${String(after.life ?? 0)} | Spirit: ${String(before.spirit ?? 0)} -> ${String(after.spirit ?? 0)}`,
    `- Passive Tree: +${readNumberOr(treeDiff, "addedCount", 0)} / -${readNumberOr(treeDiff, "removedCount", 0)} nodes | Gold respec: ${readNumberOr(treeDiff, "goldRespecTotal", 0)}`,
  ];
  return lines.join("\n");
}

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
      booleans: ["--clipboard"],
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
  registry.register({
    name: "compare",
    summary: "5-dimension Compare Power Report (Items/Tree/Main Skill/Supports/Config) + treeDiff.",
    usage:
      "[<slot|other-source>] [<ref-slot|other-source>] [--ref-target <slot>] [--target main|ref|compare] [--clipboard]",
    handler: handleCompareCommand,
  });

  registry.register({
    name: "diff",
    summary:
      "Diff the active PoE2 build slot against another build (stats + passive/WS1-WS2/gold respec).",
    usage: "<other-source> [--target main|compare] [--clipboard]",
    handler: handleDiffCommand,
  });
}
