// SPDX-License-Identifier: GPL-3.0-only
import { echoArg, type GroundVerificationReport } from "@pob4agents/core";
import type { GroundLookupResult } from "@pob4agents/importers";

export function renderGroundVerifyMarkdown(
  report: GroundVerificationReport,
  probeMode: string,
  query: string,
  strict: boolean,
): string {
  const querySuffix = query.length > 0 ? `, query=\`${query}\`` : "";
  const strictSuffix = strict ? ", strict=true" : "";
  const lines = [
    `### PoE2 Mechanics Grounding Verification (enginePatch=\`${report.activeEnginePatch ?? "unknown"}\`, mode=${probeMode}${strictSuffix}${querySuffix})`,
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
  for (const w of res.warnings) {
    lines.push(`> [WARN/${w.ruleId}] ${w.warning} (${w.sourceRef})`);
  }
  if (res.cards.length === 0 && res.cookbookEntries.length === 0) {
    lines.push("- No verified mechanics fact card or cookbook entry matched this query.");
  }
  for (const c of res.cards) {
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
  if (res.cookbookEntries.length > 0) {
    lines.push("\n#### Verified Mechanics Cookbook Matches");
    for (const entry of res.cookbookEntries) {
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
  return lines.join("\n");
}
