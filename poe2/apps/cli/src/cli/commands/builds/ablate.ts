// SPDX-License-Identifier: GPL-3.0-only
/**
 * `pob2 ablate` —rank what the build loses without each contribution.
 *
 * The daemon does the measuring (each candidate runs through the CoW `what-if`
 * transaction); this module owns the flag surface and the human report. The
 * report always says how complete the run was: a partial ranking is labelled,
 * never presented as the full picture.
 */
import {
  ABLATE_KINDS,
  type AblateKind,
  isAblateKind,
  isAblateMetric,
  parseKeyValueConfigOverrides,
  type ShadowConfigOverrides,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, isRecord, readStringOr } from "@pob4agents/core";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";

type AblateMetricFlag = "dps" | "ehp";

interface AblateFlags {
  readonly kind: AblateKind | "all";
  readonly metric: AblateMetricFlag;
  readonly top: number;
  readonly pairs: number;
  readonly maxSingles: number | undefined;
  readonly pairPool: number | undefined;
  readonly dryRun: boolean;
  readonly configOverrides: ShadowConfigOverrides | undefined;
  readonly target: string;
}

function parseFlags(ctx: CliCommandContext, args: readonly string[]): AblateFlags {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--dry-run"],
      multiples: ["--config"],
      strings: [
        "--kind",
        "--metric",
        "--top",
        "--pairs",
        "--max-singles",
        "--pair-pool",
        "--target",
      ],
    },
    "ablate",
  );
  const rawKind = (parsed.strings.get("--kind") ?? "node").trim().toLowerCase();
  if (rawKind !== "all" && !isAblateKind(rawKind)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `--kind must be one of all, ${ABLATE_KINDS.join(", ")} (got '${rawKind}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { kind: rawKind } },
    );
  }
  const rawMetric = (parsed.strings.get("--metric") ?? "dps").trim().toLowerCase();
  if (!isAblateMetric(rawMetric)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `--metric must be dps or ehp (got '${rawMetric}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { metric: rawMetric } },
    );
  }
  const rawConfigs = parsed.multiples.get("--config") ?? [];
  const configOverrides =
    rawConfigs.length > 0
      ? parseKeyValueConfigOverrides(rawConfigs, "--config", { allowCustomMods: false })
      : undefined;
  return {
    kind: rawKind === "all" ? "all" : rawKind,
    metric: rawMetric,
    top: parseIntFlag(parsed.strings.get("--top"), "--top", { min: 1, max: 500 }) ?? 20,
    pairs: parseIntFlag(parsed.strings.get("--pairs"), "--pairs", { min: 0, max: 200 }) ?? 0,
    maxSingles: parseIntFlag(parsed.strings.get("--max-singles"), "--max-singles", { min: 1 }),
    pairPool: parseIntFlag(parsed.strings.get("--pair-pool"), "--pair-pool", { min: 2 }),
    dryRun: parsed.booleans.get("--dry-run") === true,
    configOverrides,
    target: resolveTargetSlot(parsed.strings.get("--target"), ctx.env),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? "n/a" : value.toFixed(digits);
}

function formatAblateMarkdown(res: Readonly<Record<string, unknown>>): string {
  const kind = readStringOr(res, "kind", "node");
  const metric = readStringOr(res, "metric", "dps");
  const total = numberOrNull(res.candidateCount) ?? 0;
  const evaluated = numberOrNull(res.evaluated) ?? 0;
  const complete = res.complete === true;
  const quality = res.qualityComplete === true;
  const lines = [
    `### PoE2 Ablate (kind=${kind} | metric=${metric})`,
    `- candidates: ${total}, measured: ${evaluated}, complete=${String(complete)}, qualityComplete=${String(quality)}`,
  ];
  if (isRecord(res.shadowConfig) && Object.keys(res.shadowConfig).length > 0) {
    const pairsStr = Object.entries(res.shadowConfig)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(", ");
    lines.push(`- shadow config (zero-residue): ${pairsStr}`);
  }
  if (isRecord(res.baseline)) {
    const baseDps = numberOrNull(res.baseline.dps);
    const baseEhp = numberOrNull(res.baseline.ehp);
    const dpsKey = readStringOr(res.baseline, "dpsKey").trim();
    if (baseDps !== null || baseEhp !== null) {
      const dpsTag = dpsKey.length > 0 ? `dps(${dpsKey})=${fmt(baseDps)}` : `dps=${fmt(baseDps)}`;
      lines.push(`- baseline: ${dpsTag}, ehp=${fmt(baseEhp)}`);
    }
  }
  if (res.dryRun === true) {
    const candidates = Array.isArray(res.candidates) ? res.candidates : [];
    lines.push(`- dry run: ${candidates.length} candidate(s), nothing measured`);
    for (const entry of candidates.slice(0, 50)) {
      if (isRecord(entry)) {
        lines.push(`  - ${readStringOr(entry, "id")}: ${readStringOr(entry, "label")}`);
      }
    }
    return lines.join("\n");
  }

  const ranked = Array.isArray(res.ranked) ? res.ranked : [];
  if (ranked.length === 0) {
    lines.push("- nothing to rank");
  } else {
    lines.push("| # | kind | label | loss | loss% |");
    lines.push("|---|---|---|---|---|");
    for (const row of ranked) {
      if (!isRecord(row)) {
        continue;
      }
      lines.push(
        `| ${numberOrNull(row.rank) ?? 0} | ${readStringOr(row, "kind")} | ${readStringOr(row, "label")} | ${fmt(numberOrNull(row.loss))} | ${fmt(numberOrNull(row.lossPct))} |`,
      );
    }
  }

  const pairs = Array.isArray(res.pairs) ? res.pairs : [];
  if (pairs.length > 0) {
    lines.push("", "Pair interactions (positive = the two hurt more together than apart):");
    for (const entry of pairs) {
      if (!isRecord(entry)) {
        continue;
      }
      const labels = Array.isArray(entry.labels) ? entry.labels : [];
      lines.push(
        `- ${String(labels[0] ?? entry.a)} + ${String(labels[1] ?? entry.b)}: ${fmt(numberOrNull(entry.interaction))}`,
      );
    }
  }

  const skipped = Array.isArray(res.skippedCandidates) ? res.skippedCandidates : [];
  if (skipped.length > 0) {
    lines.push("", `Skipped (${skipped.length}):`);
    for (const entry of skipped.slice(0, 20)) {
      if (isRecord(entry)) {
        lines.push(`- ${readStringOr(entry, "id")}: ${readStringOr(entry, "reason")}`);
      }
    }
  }
  const warnings = Array.isArray(res.warnings)
    ? res.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  if (warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of warnings) {
      lines.push(`- ${w}`);
    }
  }
  return lines.join("\n");
}

async function handleAblate(ctx: CliCommandContext): Promise<number> {
  const flags = parseFlags(ctx, ctx.subArgs);
  const res = await callDaemon(
    "ablate",
    {
      target: flags.target,
      kind: flags.kind,
      metric: flags.metric,
      top: flags.top,
      pairs: flags.pairs,
      ...(flags.maxSingles === undefined ? {} : { max_singles: flags.maxSingles }),
      ...(flags.pairPool === undefined ? {} : { pair_pool: flags.pairPool }),
      dry_run: flags.dryRun,
      ...(flags.configOverrides !== undefined ? { config_overrides: flags.configOverrides } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
      timeoutMs: 900_000,
    },
  );
  return emitCommandOutput(ctx, res, formatAblateMarkdown(res));
}

export function registerAblateCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "ablate",
    summary:
      "Rank what the build loses without each passive node, gem, item or config switch (self vs path contribution is labelled).",
    usage:
      "[--kind all|node|gem|item|config] [--metric dps|ehp] [--top N] [--pairs K] [--max-singles N] [--pair-pool K] [--config key=val]... [--dry-run] [--target <slot>] [--json]",
    handler: handleAblate,
  });
}
