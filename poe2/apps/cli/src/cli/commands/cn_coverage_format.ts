// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/game-store";
import { parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext } from "../types.js";

function renderMarkdown(
  report: ReturnType<ReturnType<typeof getGameDataStore>["getCnLexiconCoverage"]>,
): string {
  const lines: string[] = [];
  lines.push(`CN lexicon coverage (source: ${report.source}):`);
  lines.push("");
  lines.push("| dimension | covered | official | ratio | missing |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const entry of report.dimensions) {
    const ratio = entry.ratio === null ? "N/A" : `${(entry.ratio * 100).toFixed(1)}%`;
    lines.push(
      `| ${entry.label} | ${entry.covered} | ${entry.official} | ${ratio} | ${entry.missing} |`,
    );
  }
  lines.push("");
  if (report.weakest === null) {
    lines.push("Weakest dimension: N/A (no dimension could be measured).");
  } else {
    const ratio =
      report.weakestRatio === null ? "N/A" : `${(report.weakestRatio * 100).toFixed(1)}%`;
    lines.push(`Weakest dimension: ${report.weakest.label} (${report.weakest.id}) — ${ratio}.`);
  }
  lines.push("");
  lines.push(
    "Exact key match against the official snapshot. A real translator also normalises the key, so this is the strict share.",
  );
  lines.push(
    "The item-name dimension covers the official snapshot only — it is not a share of every CN item name.",
  );
  for (const entry of report.dimensions) {
    if (entry.missingSample.length === 0) {
      continue;
    }
    lines.push("");
    lines.push(`${entry.label} — first ${entry.missingSample.length} missing:`);
    for (const sample of entry.missingSample) {
      lines.push(`  - ${sample}`);
    }
  }
  for (const warning of report.warnings) {
    lines.push("");
    lines.push(`- [warning] ${warning}`);
  }
  return lines.join("\n");
}

/**
 * `pob2 data cn-coverage` — how much of the official CN list the lexicon covers.
 *
 * The pipeline refreshes the CN tables on every update; this reports what the
 * shipped tables actually cover, so a drop is visible before an import fails.
 */
export function handleDataCnCoverage(ctx: CliCommandContext): number {
  parseSubFlags(
    ctx.subArgs.slice(1),
    { positionals: Number.POSITIVE_INFINITY, booleans: [], strings: [], multiples: [] },
    "data cn-coverage",
  );
  const report = getGameDataStore({
    env: ctx.env,
    runtimeDir: ctx.runtimeDir,
  }).getCnLexiconCoverage();
  if (report.weakest === null) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      "The CN Trade2 snapshot is not available in this runtime's SSOT data, so its coverage cannot be measured.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return emitCommandOutput(ctx, { ...report }, renderMarkdown(report));
}
