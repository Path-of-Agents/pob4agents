// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { formatExtremeMarkdownReport } from "@pob4agents/analyzer";
import { isD2CoreUrl, isWeGameShareUrl, resolvePoe2BuildSource } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isTruthyEnv,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  ensurePoe2XmlSkeletonSections,
  escapeQuotedGtInXmlTags,
  validateBuildXml,
  validateUrl,
} from "@pob4agents/game-data";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveProxy } from "@pob4agents/platform";
import {
  EXTREME_EXPORT_FORMATS,
  EXTREME_PROFILES,
  EXTREME_TIERS,
  type ExtremeExportFormat,
  ExtremeExportFormatSchema,
  type ExtremeOutput,
  ExtremeOutputSchema,
  type ExtremeProfile,
  ExtremeProfileSchema,
  type ExtremeTierName,
  ExtremeTierNameSchema,
  type ExtremeUserOverrides,
  ExtremeUserOverridesSchema,
  type Trade2Realm,
  Trade2RealmSchema,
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
import { resolveCliInput, sanitizeClipboardBuildImportError } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";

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

function parseApplyTierFlag(
  raw: string | undefined,
  apply: boolean,
  profile: ExtremeProfile,
): ExtremeTierName | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!apply) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--apply-tier' requires explicit '--apply'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const parsed = ExtremeTierNameSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid --apply-tier '${echoArg(raw)}'; expected one of: ${EXTREME_TIERS.join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (profile !== "all" && profile !== parsed.data) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Conflicting --apply-tier '${parsed.data}' with --profile '${profile}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed.data;
}

function parseExportFormatsFlag(
  rawList: readonly string[],
  isOffline: boolean,
): readonly ExtremeExportFormat[] {
  const out: ExtremeExportFormat[] = [];
  for (const raw of rawList) {
    const parts = raw.split(",");
    for (const part of parts) {
      const norm = part.trim().toLowerCase();
      if (norm.length === 0) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid --export-format '${echoArg(raw)}'; expected one or more of: ${EXTREME_EXPORT_FORMATS.join(", ")}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const checked = ExtremeExportFormatSchema.safeParse(norm);
      if (!checked.success) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid --export-format '${echoArg(norm)}'; expected one of: ${EXTREME_EXPORT_FORMATS.join(", ")}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      if (!out.includes(checked.data)) {
        out.push(checked.data);
      }
    }
  }
  if (isOffline && out.includes("poe2db")) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot use '--export-format poe2db' in offline mode; poe2db sharing requires an outbound network request. Use 'code' or 'build' for offline export.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return out;
}

function parseRealmFlag(raw: string | undefined): Trade2Realm | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Trade2RealmSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid --realm '${echoArg(raw)}'; expected one of: intl, tw, cn.`,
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

async function resolveDirectExtremeSource(
  ctx: CliCommandContext,
  inlinePos: string | undefined,
  useClipboard: boolean,
  isOffline: boolean,
): Promise<{ readonly source: string; readonly sourceLabel: string } | undefined> {
  if (inlinePos === undefined && !useClipboard) {
    return undefined;
  }
  const resolvedInput = resolveCliInput({
    inline: inlinePos,
    useClipboard,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });
  const lowerLabel = resolvedInput.sourceLabel.toLowerCase();
  const isBuildFile = lowerLabel.endsWith(".build");
  const isJsonFile =
    !resolvedInput.fromClipboard &&
    (lowerLabel.endsWith(".json") || isBuildFile) &&
    fs.existsSync(resolvedInput.sourceLabel);

  const sourceLabel =
    resolvedInput.sourceLabel === "inline" && /^https?:\/\//i.test(resolvedInput.content.trim())
      ? resolvedInput.content.trim()
      : resolvedInput.fromClipboard
        ? resolvedInput.sourceLabel
        : resolvedInput.sourceLabel !== "inline" && resolvedInput.sourceLabel !== "stdin"
          ? path.basename(resolvedInput.sourceLabel)
          : resolvedInput.sourceLabel;

  const effectiveProxy = resolveProxy(undefined, ctx.env);
  try {
    if (isJsonFile && isBuildFile) {
      const engineDir = resolveEngineRoot(ctx.runtimeDir, {
        env: ctx.env,
        platform: ctx.options.platform,
      });
      const resolved = await resolvePoe2BuildSource(resolvedInput.sourceLabel, {
        engineDir,
        env: ctx.env,
        proxy: effectiveProxy ?? undefined,
        offline: isOffline ? true : undefined,
      });
      return { source: resolved.code, sourceLabel: resolved.sourceLabel || sourceLabel };
    }
    if (isJsonFile) {
      return { source: resolvedInput.sourceLabel, sourceLabel };
    }
    const trimmed = resolvedInput.content.trim();
    validateUrl(trimmed, { expectedGame: "poe2", cliSubcommand: "extreme" });
    if (trimmed.startsWith("<")) {
      validateBuildXml(trimmed, { expectedGame: "poe2", sourceHint: sourceLabel });
      const escaped = escapeQuotedGtInXmlTags(trimmed);
      const skel = ensurePoe2XmlSkeletonSections(escaped);
      return { source: xmlToShareCode(skel.xml), sourceLabel };
    }
    if (/^[A-Za-z0-9_-]{32,}$/.test(trimmed)) {
      try {
        const xml = shareCodeToXml(trimmed);
        validateBuildXml(xml, { expectedGame: "poe2", sourceHint: sourceLabel });
        const escaped = escapeQuotedGtInXmlTags(xml);
        const skel = ensurePoe2XmlSkeletonSections(escaped);
        return {
          source: skel.changed || escaped !== xml ? xmlToShareCode(skel.xml) : trimmed,
          sourceLabel,
        };
      } catch (err) {
        if (err instanceof AppError && err.category === "CrossGameBlock") {
          throw err;
        }
      }
      return { source: trimmed, sourceLabel };
    }
    if (
      trimmed.startsWith("{") ||
      /^https?:\/\//i.test(trimmed) ||
      /^pob2:\/\//i.test(trimmed) ||
      isWeGameShareUrl(trimmed) ||
      isD2CoreUrl(trimmed)
    ) {
      const engineDir = resolveEngineRoot(ctx.runtimeDir, {
        env: ctx.env,
        platform: ctx.options.platform,
      });
      const resolved = await resolvePoe2BuildSource(trimmed, {
        engineDir,
        env: ctx.env,
        proxy: effectiveProxy ?? undefined,
        offline: isOffline ? true : undefined,
      });
      return { source: resolved.code, sourceLabel: resolved.sourceLabel || sourceLabel };
    }
    return { source: trimmed, sourceLabel };
  } catch (err) {
    if (resolvedInput.fromClipboard && err instanceof AppError) {
      throw sanitizeClipboardBuildImportError(err);
    }
    throw err;
  }
}

function compactCliffNotesForDefaultJson(notes: readonly string[]): readonly string[] {
  if (notes.length <= 2) {
    return notes;
  }
  const cliffLabels: string[] = [];
  const otherNotes: string[] = [];
  const cliffPrefix = "Cliff detected on '";
  for (const note of notes) {
    if (note.startsWith(cliffPrefix)) {
      const endQuote = note.indexOf("'; ", cliffPrefix.length);
      if (endQuote > cliffPrefix.length) {
        cliffLabels.push(note.slice(cliffPrefix.length, endQuote));
        continue;
      }
    }
    otherNotes.push(note);
  }
  const compact: string[] = [];
  if (cliffLabels.length > 1) {
    const preview = cliffLabels.slice(0, 2).join(", ");
    const extra = cliffLabels.length > 2 ? ` (+${cliffLabels.length - 2} more)` : "";
    compact.push(
      `Cliff detected on ${cliffLabels.length} candidates (see vetoLedger): ${preview}${extra}.`,
    );
  } else if (cliffLabels.length === 1) {
    const first = notes.find((n) => n.startsWith("Cliff detected on '"));
    if (first !== undefined) {
      compact.push(first);
    }
  }
  const maxOther = 2;
  compact.push(...otherNotes.slice(0, maxOther));
  if (otherNotes.length > maxOther) {
    compact.push(
      `+${otherNotes.length - maxOther} more remediation notes (pass --full for full log).`,
    );
  }
  return compact;
}

function compactExtremeJsonOutput(data: ExtremeOutput): ExtremeOutput {
  return {
    ...data,
    tiers: data.tiers.map((tier) => ({
      ...tier,
      cliffRemediationNotes: compactCliffNotesForDefaultJson(tier.cliffRemediationNotes),
    })),
  };
}

async function handleExtremeCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--allow-in-game-unverified", "--clipboard", "--apply", "--full"],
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
        "--apply-tier",
        "--realm",
      ],
      multiples: ["--inject-allocates", "--export-format"],
      aliases: { "--slot": "--target" },
    },
    "extreme",
  );

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const hasExplicitTarget = parsed.strings.has("--target");
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const profile = parseProfileFlag(parsed.strings.get("--profile"));
  const apply = parsed.booleans.get("--apply") === true;
  const full = parsed.booleans.get("--full") === true;
  const applyTier = parseApplyTierFlag(parsed.strings.get("--apply-tier"), apply, profile);
  const exportFormats = parseExportFormatsFlag(
    parsed.multiples.get("--export-format") ?? [],
    isOffline,
  );
  const realm = parseRealmFlag(parsed.strings.get("--realm"));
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
    parseInjectAllocatesSpecs(injectAllocatesRaw);
  }
  const userOverrides = parseOverrideJsonFlag(parsed.strings.get("--override-json"), ctx.cwd);
  const allowInGameUnverified = parsed.booleans.get("--allow-in-game-unverified") === true;
  const rawOutDir = requireNonBlankFlag(parsed.strings.get("--out-dir"), "--out-dir");
  const outDir = rawOutDir !== undefined ? path.resolve(ctx.cwd, rawOutDir) : undefined;

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  if (parsed.positionals[0] !== undefined && useClipboard) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine positional [source] with '--clipboard'; provide only one input source.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const hasDirectInput = parsed.positionals[0] !== undefined || useClipboard;
  if (hasDirectInput && apply && !hasExplicitTarget) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Combining a direct [source] (or '--clipboard') with '--apply' requires an explicit '--target <slot>' so your default 'main' slot is never overwritten unexpectedly.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const directSource = await resolveDirectExtremeSource(
    ctx,
    parsed.positionals[0],
    useClipboard,
    isOffline,
  );
  const ephemeralSlot = directSource !== undefined && !hasExplicitTarget && !apply;
  const effectiveMaxSeconds = maxSeconds ?? 180;

  const res = await callDaemon(
    "extreme",
    {
      ...(ephemeralSlot ? {} : { target }),
      ...(directSource !== undefined
        ? {
            source: directSource.source,
            source_label: directSource.sourceLabel,
            ephemeral_slot: ephemeralSlot,
          }
        : {}),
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
      ...(exportFormats.length > 0 ? { export_formats: exportFormats } : {}),
      ...(full ? { full: true } : {}),
      ...(apply ? { apply: true } : {}),
      ...(applyTier !== undefined ? { apply_tier: applyTier } : {}),
      ...(realm !== undefined ? { realm } : {}),
      lang: resolveDisplayLang(ctx),
      ...(isOffline ? { offline: true } : {}),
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
  const outputPayload: Readonly<Record<string, unknown>> =
    validated.success && ctx.flags.json && !full ? compactExtremeJsonOutput(validated.data) : res;
  return emitCommandOutput(ctx, outputPayload, markdown);
}

export function registerExtremeCommand(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "extreme", handleExtremeCommand);
}
