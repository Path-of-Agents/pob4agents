// SPDX-License-Identifier: GPL-3.0-only
import { echoArg, type GroundCookbookMatch, type GroundVerificationReport } from "@pob4agents/core";
import type {
  EnrichedFactCard,
  GroundBatchLookupResult,
  GroundLookupResult,
} from "@pob4agents/importers";
import type { HallucinationWarning } from "@pob4agents/schema";

function appendGroundWarnings(lines: string[], warnings: readonly HallucinationWarning[]): void {
  for (const w of warnings) {
    lines.push(`> [WARN/${w.ruleId}] ${w.warning} (${w.sourceRef})`);
  }
}

function appendFactCardsMarkdown(lines: string[], cards: readonly EnrichedFactCard[]): void {
  for (const c of cards) {
    const badgePrefix = c.reviewBadge !== undefined ? `${c.reviewBadge} ` : "";
    lines.push(`\n#### ${badgePrefix}${c.title} (\`${c.slug}\` · ${c.category})`);
    lines.push(`- **Live Rule**: ${c.poe2LiveRule}`);
    if (c.formulaExpr) {
      lines.push(`- **Formula**: \`${c.formulaExpr}\``);
    }
    lines.push(`- **PoE1 / Stale Trap**: ${c.poe1OrStaleTrap}`);
    lines.push(`- **Source**: \`${c.sourceRef}\` (patch \`${c.patchVerified}\`)`);
    if (c.reviewBadge !== undefined && c.risk10 !== null) {
      lines.push(
        `- **1.0 Drift Notice**: ${c.reviewBadge} (${c.risk10.risk}) ${c.risk10.driftReason}`,
      );
    }
  }
}

function appendCookbookEntriesMarkdown(
  lines: string[],
  entries: readonly GroundCookbookMatch[],
): void {
  if (entries.length === 0) {
    return;
  }
  lines.push("\n#### Verified Mechanics Cookbook Matches");
  for (const entry of entries) {
    const statusTag = entry.historical
      ? `[HISTORICAL:${entry.status}]`
      : `[${entry.effectiveSeverity.toUpperCase()}]`;
    const staleTag = entry.staleNotice !== undefined ? ` ${entry.staleNotice}` : "";
    lines.push(
      `- ${statusTag} **${entry.title}** / ${entry.titleZh} (\`${entry.slug}\` · ${entry.category} · ${entry.evidenceTier} · patch \`${entry.patchVerified}\`)${staleTag}`,
    );
    if (entry.summary !== undefined) {
      lines.push(`  - **Summary**: ${entry.summary}`);
    }
    if (entry.summaryZh !== undefined) {
      lines.push(`  - **摘要**: ${entry.summaryZh}`);
    }
    if (entry.gateQuestion !== undefined) {
      lines.push(`  - **Gate Question**: ${entry.gateQuestion}`);
    }
    const refs = entry.sources.map((s) => `${s.type}:${s.ref}`).join("; ");
    lines.push(`  - **Sources**: ${refs}`);
  }
}

export function renderGroundVerifyMarkdown(
  report: GroundVerificationReport,
  probeMode: string,
  query: string,
  strict: boolean,
): string {
  const querySuffix = query.length > 0 ? `, query=\`${query}\`` : "";
  const strictSuffix = strict ? ", strict=true" : "";
  const nativeDataSuffix =
    report.nativeEngineDataPatch !== undefined &&
    report.nativeEngineDataPatch !== null &&
    report.nativeEngineDataPatch.length > 0 &&
    report.nativeEngineDataPatch !== report.activeEnginePatch
      ? `, nativeDataPatch=\`${report.nativeEngineDataPatch}\``
      : "";
  const lines = [
    `### PoE2 Mechanics Grounding Verification (enginePatch=\`${report.activeEnginePatch ?? "unknown"}\`${nativeDataSuffix}, mode=${probeMode}${strictSuffix}${querySuffix})`,
    `- **Summary**: total=${report.totalCards} | verified=${report.verifiedCount} | needs_review=${report.needsReviewCount} | unprobed=${report.unprobedCount}`,
  ];
  if (report.unprobedCount > 0) {
    const reason =
      probeMode === "offline_unprobed"
        ? "no local PoB2 engine or loaded build available"
        : probeMode === "engine_fs"
          ? "no running daemon/loaded build for live probes or cards without static assertions"
          : "no loaded build in daemon slot or cards without live probe assertions";
    const strictNote = strict
      ? " Failing because `--strict` requires 0 unprobed entries."
      : " Pass `--strict` to exit non-zero when unprobed entries remain.";
    lines.push(
      `- **Unprobed Notice**: ${report.unprobedCount} card(s) were not probed (${reason}) and are not counted as verified.${strictNote}`,
    );
  }
  if (report.entries.length === 0) {
    lines.push("- No mechanics fact cards matched the requested filter.");
    return lines.join("\n");
  }
  const ordered = [
    ...report.entries.filter((e) => e.status === "needs_review"),
    ...report.entries.filter((e) => e.status === "verified"),
    ...report.entries.filter((e) => e.status === "unprobed"),
  ];
  for (const entry of ordered) {
    const riskTag = entry.riskLevel !== null ? ` [1.0:${entry.riskLevel}]` : "";
    lines.push(
      `- ${entry.badge} \`${entry.slug}\` — ${entry.title} (verified \`${entry.patchVerified}\`, assertions ${entry.assertionsPassed}/${entry.assertionsTotal} pass, ${entry.assertionsFailed} fail)${riskTag}`,
    );
    for (const reason of entry.reasons) {
      lines.push(`  - ${reason}`);
    }
  }
  return lines.join("\n");
}

export function renderGroundLookupMarkdown(res: GroundLookupResult): string {
  const enginePatchSuffix =
    res.activeEnginePatch !== null ? `, enginePatch=${res.activeEnginePatch}` : "";
  const cookbookSuffix = res.cookbookCount > 0 ? `, ${res.cookbookCount} cookbook entry(ies)` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding (\`${echoArg(res.query)}\`, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${cookbookSuffix}${enginePatchSuffix})`,
  ];
  appendGroundWarnings(lines, res.warnings);
  if (res.cards.length === 0 && res.cookbookEntries.length === 0) {
    lines.push("- No verified mechanics fact card or cookbook entry matched this query.");
  }
  appendFactCardsMarkdown(lines, res.cards);
  appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
  return lines.join("\n");
}

export function renderGroundBatchLookupMarkdown(res: GroundBatchLookupResult): string {
  const enginePatchSuffix =
    res.activeEnginePatch !== null ? `, enginePatch=${res.activeEnginePatch}` : "";
  const cookbookSuffix = res.cookbookCount > 0 ? `, ${res.cookbookCount} cookbook entry(ies)` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding Batch (${res.queryCount} quer${res.queryCount === 1 ? "y" : "ies"}, ${res.hitQueryCount} hit / ${res.missQueryCount} miss, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${cookbookSuffix}${enginePatchSuffix})`,
    "- **Queries**:",
  ];
  for (const item of res.results) {
    if (!item.hit) {
      lines.push(`  - \`${echoArg(item.query)}\` — **0 hits**`);
      continue;
    }
    const parts: string[] = [];
    if (item.cardCount > 0) {
      parts.push(`${item.cardCount} card(s): ${item.cardSlugs.map((s) => `\`${s}\``).join(", ")}`);
    }
    if (item.cookbookCount > 0) {
      parts.push(
        `${item.cookbookCount} cookbook: ${item.cookbookSlugs.map((s) => `\`${s}\``).join(", ")}`,
      );
    }
    const omittedCards = item.omittedCardCount ?? 0;
    const omittedCookbook = item.omittedCookbookCount ?? 0;
    if (omittedCards > 0 || omittedCookbook > 0) {
      const omittedParts: string[] = [];
      if (omittedCards > 0) {
        omittedParts.push(`${omittedCards} card(s)`);
      }
      if (omittedCookbook > 0) {
        omittedParts.push(`${omittedCookbook} cookbook`);
      }
      parts.push(`omitted by cap: ${omittedParts.join(", ")}`);
    }
    lines.push(`  - \`${echoArg(item.query)}\` — hit (${parts.join("; ")})`);
  }
  if (res.missedQueries.length > 0) {
    lines.push(
      `- **Missed Queries (0 hits)**: ${res.missedQueries.map((q) => `\`${echoArg(q)}\``).join(", ")}`,
    );
  }
  if (res.truncated) {
    lines.push(
      `- **Batch Cap Notice**: showing ${res.count}/${res.totalUniqueCards} unique card(s) and ${res.cookbookCount}/${res.totalUniqueCookbookEntries} cookbook entry(ies) (limit=${res.limitPerQuery}/query); narrow queries or adjust \`--limit\`.`,
    );
  }
  appendGroundWarnings(lines, res.warnings);
  if (res.cards.length === 0 && res.cookbookEntries.length === 0) {
    lines.push(
      "- No verified mechanics fact card or cookbook entry matched any query in this batch.",
    );
  }
  appendFactCardsMarkdown(lines, res.cards);
  appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
  return lines.join("\n");
}
