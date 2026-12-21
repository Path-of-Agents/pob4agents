// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { formatExtremeMarkdownReport } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
  EXTREME_PROFILES,
  ExtremeOutputSchema,
  type ExtremeProfile,
  ExtremeProfileSchema,
  type ExtremeUserOverrides,
  ExtremeUserOverridesSchema,
} from "@pob4agents/schema";
import { parseInjectAllocatesSpecs } from "@pob4agents/solvers";
import { callDaemon } from "../../../daemon/index.js";
import {
  parseFloatFlag,
  parseIntFlag,
  parseSubFlags,
  requireNonBlankFlag,
  resolveTargetSlot,
} from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

const EXTREME_USAGE =
  "[--target <slot>] [--autonomous] [--profile <budget|balanced|endgame|boss|all>] [--budget-div <n>] [--overcap <n>] [--chaos-floor <n>] [--max-rounds <n>] [--max-seconds <n>] [--inject-allocates <slot:n1,n2>]... [--override-json <file|json>] [--allow-in-game-unverified] [--out-dir <path>] [--json]";

const EXTREME_HELP_NOTICE = [
  `WARNING: ${EXTREME_EXPERIMENTAL_WARNING_EN}`,
  `注意：${EXTREME_EXPERIMENTAL_WARNING_ZH}`,
].join("\n");

function parseProfileFlag(raw: string | undefined): ExtremeProfile {
  if (raw === undefined) {
    return "all";
  }
  const parsed = ExtremeProfileSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid --profile '${echoArg(raw)}'; expected one of: ${EXTREME_PROFILES.join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed.data;
}

function parseOverrideJsonFlag(
  raw: string | undefined,
  cwd: string,
): ExtremeUserOverrides | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--override-json' requires a JSON string or file path.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let text = trimmed;
  if (trimmed.startsWith("@")) {
    const filePath = path.resolve(cwd, trimmed.slice(1));
    if (!fs.existsSync(filePath)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Override JSON file not found: '${echoArg(trimmed.slice(1))}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    text = fs.readFileSync(filePath, "utf8");
  } else if (!trimmed.startsWith("{")) {
    const candidatePath = path.resolve(cwd, trimmed);
    if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
      text = fs.readFileSync(candidatePath, "utf8");
    }
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid JSON in '--override-json': ${msg}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const checked = ExtremeUserOverridesSchema.safeParse(parsedRaw);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid --override-json schema: ${where}${issue?.message ?? "validation failed"}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return checked.data;
}

async function handleExtremeCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--allow-in-game-unverified"],
      strings: [
        "--target",
        "--profile",
        "--budget-div",
        "--overcap",
        "--chaos-floor",
        "--max-rounds",
        "--max-seconds",
        "--override-json",
        "--out-dir",
      ],
      multiples: ["--inject-allocates"],
      aliases: { "--slot": "--target" },
    },
    "extreme",
  );

  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const profile = parseProfileFlag(parsed.strings.get("--profile"));
  const budgetDiv = parseFloatFlag(parsed.strings.get("--budget-div"), "--budget-div", { min: 0 });
  const overcap = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });
  const chaosFloor = parseIntFlag(parsed.strings.get("--chaos-floor"), "--chaos-floor", {
    min: -60,
    max: 90,
    fallback: 75,
  });
  const maxRounds = parseIntFlag(parsed.strings.get("--max-rounds"), "--max-rounds", {
    min: 1,
    max: 10,
    fallback: 3,
  });
  const maxSeconds = parseFloatFlag(parsed.strings.get("--max-seconds"), "--max-seconds", {
    min: 5,
    fallback: 180,
  });
  if (maxSeconds !== undefined && maxSeconds > 3600) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--max-seconds' must be <= 3600 (got ${maxSeconds}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const injectAllocatesRaw = parsed.multiples.get("--inject-allocates") ?? [];
  if (injectAllocatesRaw.length > 0) {
    // Validate syntax upfront before hitting the daemon.
    parseInjectAllocatesSpecs(injectAllocatesRaw);
  }
  const userOverrides = parseOverrideJsonFlag(parsed.strings.get("--override-json"), ctx.cwd);
  const allowInGameUnverified = parsed.booleans.get("--allow-in-game-unverified") === true;
  const rawOutDir = requireNonBlankFlag(parsed.strings.get("--out-dir"), "--out-dir");
  const outDir = rawOutDir !== undefined ? path.resolve(ctx.cwd, rawOutDir) : undefined;

  const effectiveMaxSeconds = maxSeconds ?? 180;
  const res = await callDaemon(
    "extreme",
    {
      target,
      profile,
      ...(budgetDiv !== undefined ? { budget_div: budgetDiv } : {}),
      overcap,
      chaos_floor: chaosFloor,
      max_rounds: maxRounds,
      max_seconds: effectiveMaxSeconds,
      ...(injectAllocatesRaw.length > 0 ? { inject_allocates: injectAllocatesRaw } : {}),
      ...(userOverrides !== undefined ? { user_overrides: userOverrides } : {}),
      allow_in_game_unverified: allowInGameUnverified,
      ...(outDir !== undefined ? { out_dir: outDir } : {}),
      ...(ctx.flags.offline ? { offline: true } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
      autoStart: true,
      timeoutMs: Math.max(120_000, Math.round((effectiveMaxSeconds + 60) * 1000)),
    },
  );

  const validated = ExtremeOutputSchema.safeParse(res);
  const markdown = validated.success ? formatExtremeMarkdownReport(validated.data) : undefined;
  return emitCommandOutput(ctx, res, markdown);
}

export function registerExtremeCommand(registry: CliCommandRegistry): void {
  registry.register({
    name: "extreme",
    summary: `[EXPERIMENTAL] Native 7-phase CoW Pareto optimizer & 7-gate veto auditor (${EXTREME_EXPERIMENTAL_WARNING_EN})`,
    usage: EXTREME_USAGE,
    helpNotice: EXTREME_HELP_NOTICE,
    handler: handleExtremeCommand,
  });
}
