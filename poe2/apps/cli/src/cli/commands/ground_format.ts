// SPDX-License-Identifier: GPL-3.0-only
import { countCodepoints, echoArg, sliceCodepoints } from "@pob4agents/core";
import type { GroundCookbookMatch, GroundVerificationReport } from "@pob4agents/game-data";
import type {
  EnrichedFactCard,
  GroundBatchLookupResult,
  GroundLookupResult,
} from "@pob4agents/game-store";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";
import { DEFAULT_COOKBOOK_BASE_URL } from "./cookbook.js";

const COOKBOOK_MISS_GUIDANCE = `Browse verified mechanics at ${DEFAULT_COOKBOOK_BASE_URL}; if you verified an in-game PoB2 discrepancy, run \`pob2 cookbook draft\` to generate a submission link.`;
const MAX_COMPACT_BATCH_MD_CODEPOINTS = 9_600 as const;

export interface GroundBatchMarkdownOptions {
  readonly verbose?: boolean | undefined;
}

function compactSummaryLine(raw: string, maxCodepoints: number): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (countCodepoints(oneLine) <= maxCodepoints) {
    return oneLine;
  }
  const clipped = sliceCodepoints(oneLine, Math.max(16, maxCodepoints - 1)).trimEnd();
  return `${clipped}…`;
}

function appendCompactBatchSections(lines: string[], res: GroundBatchLookupResult): void {
  lines.push(
    `- **Compact Batch Mode**: concise summaries for ${res.queryCount} queries; run single \`pob2 ground "<term|slug>"\` or pass \`--verbose\` for full rules & sources.`,
  );
  let usedChars = lines.reduce((sum, ln) => sum + countCodepoints(ln) + 1, 0);
  let omittedCount = 0;

  const tryPushBlock = (header: string, entries: readonly string[]): void => {
    if (entries.length === 0) {
      return;
    }
    const headerLen = countCodepoints(header) + 1;
    let pushedHeader = false;
    for (const line of entries) {
      const lineLen = countCodepoints(line) + 1;
      const needed = (pushedHeader ? 0 : headerLen) + lineLen;
      if (usedChars + needed > MAX_COMPACT_BATCH_MD_CODEPOINTS) {
        omittedCount += 1;
        continue;
      }
      if (!pushedHeader) {
        lines.push(header);
        usedChars += headerLen;
        pushedHeader = true;
      }
      lines.push(line);
      usedChars += lineLen;
    }
  };

  const cardLines = res.cards.map((c) => {
    const badge = c.reviewBadge !== undefined ? `${c.reviewBadge} ` : "";
    const rule = compactSummaryLine(c.poe2LiveRule, 190);
    const formula = c.formulaExpr ? ` | Formula: \`${compactSummaryLine(c.formulaExpr, 90)}\`` : "";
    return `- ${badge}\`${c.slug}\` **${c.title}** (\`${c.patchVerified}\`): ${rule}${formula}`;
  });
  tryPushBlock("\n#### Fact Cards (Compact)", cardLines);

  const cookbookLines = res.cookbookEntries.map((entry) => {
    const statusTag = entry.historical
      ? `[HISTORICAL:${entry.status}]`
      : `[${entry.effectiveSeverity.toUpperCase()}]`;
    const staleTag = entry.staleNotice !== undefined ? ` ${entry.staleNotice}` : "";
    const title = entry.titleZh || entry.title;
    const summary = compactSummaryLine(entry.summaryZh ?? entry.summary ?? entry.title, 160);
    return `- ${statusTag} \`${entry.slug}\` **${title}** (\`${entry.patchVerified}\`)${staleTag}: ${summary}`;
  });
  tryPushBlock("\n#### Verified Mechanics Cookbook Matches (Compact)", cookbookLines);

  const refLines = res.referenceEntries.map((entry) => {
    const zhSuffix = entry.nameZh !== undefined ? ` / ${entry.nameZh}` : "";
    const summary = compactSummaryLine(entry.summary, 140);
    const coverage = entry.coverage !== undefined ? ` [${entry.coverage}]` : "";
    return `- [${entry.kind.toUpperCase()}]${coverage} \`${entry.slug}\` **${entry.name}**${zhSuffix}: ${summary}`;
  });
  tryPushBlock("\n#### PoE2 1.0 Offline Reference Matches (Compact)", refLines);

  if (omittedCount > 0) {
    lines.push(
      `\n- ... omitted ${omittedCount} additional entry(ies) for compact batch budget; run single \`pob2 ground "<term>"\` or pass \`--verbose\` for full details.`,
    );
  }
}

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

function appendReferenceEntriesMarkdown(
  lines: string[],
  entries: readonly Poe2ReferenceEntry[],
): void {
  if (entries.length === 0) {
    return;
  }
  lines.push("\n#### PoE2 1.0 Offline Reference Matches");
  for (const entry of entries) {
    const zhSuffix = entry.nameZh !== undefined ? ` / ${entry.nameZh}` : "";
    const groupSuffix = entry.group !== undefined ? ` · ${entry.group}` : "";
    lines.push(
      `- [${entry.kind.toUpperCase()}] **${entry.name}**${zhSuffix} (\`${entry.slug}\`${groupSuffix} · \`${entry.source}\`)`,
    );
    lines.push(`  - ${entry.summary}`);
    if (entry.coverage !== undefined) {
      lines.push(
        `  - Data coverage: ${entry.coverage}; source patch: ${entry.sourcePatch ?? "unknown"}${entry.sourceUrl !== undefined ? ` · ${entry.sourceUrl}` : ""}`,
      );
    }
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
  const referenceSuffix = res.referenceCount > 0 ? `, ${res.referenceCount} ref entry(ies)` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding (\`${echoArg(res.query)}\`, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${cookbookSuffix}${referenceSuffix}${enginePatchSuffix})`,
  ];
  appendGroundWarnings(lines, res.warnings);
  if (
    res.cards.length === 0 &&
    res.cookbookEntries.length === 0 &&
    res.referenceEntries.length === 0
  ) {
    lines.push(
      `- No verified mechanics fact card or cookbook entry matched this query. ${COOKBOOK_MISS_GUIDANCE}`,
    );
    if (res.relatedCandidates !== undefined && res.relatedCandidates.length > 0) {
      const rel = res.relatedCandidates.map((c) => `\`${c.slug}\` (${c.title})`).join(", ");
      lines.push(`- **Related Candidates (below hit confidence)**: ${rel}`);
    }
  }
  appendFactCardsMarkdown(lines, res.cards);
  appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
  appendReferenceEntriesMarkdown(lines, res.referenceEntries);
  return lines.join("\n");
}

export function renderGroundBatchLookupMarkdown(
  res: GroundBatchLookupResult,
  options: GroundBatchMarkdownOptions = {},
): string {
  const enginePatchSuffix =
    res.activeEnginePatch !== null ? `, enginePatch=${res.activeEnginePatch}` : "";
  const cookbookSuffix = res.cookbookCount > 0 ? `, ${res.cookbookCount} cookbook entry(ies)` : "";
  const referenceSuffix = res.referenceCount > 0 ? `, ${res.referenceCount} ref entry(ies)` : "";
  const blockedCount = res.blockedQueryCount ?? 0;
  const blockedSuffix = blockedCount > 0 ? ` / ${blockedCount} isolated` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding Batch (${res.queryCount} quer${res.queryCount === 1 ? "y" : "ies"}, ${res.hitQueryCount} hit / ${res.missQueryCount} miss${blockedSuffix}, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${cookbookSuffix}${referenceSuffix}${enginePatchSuffix})`,
    "- **Queries**:",
  ];
  for (const item of res.results) {
    if (item.blocked === true) {
      const ruleTag = item.blockRuleId ?? item.blockCode ?? "BLOCKED";
      const remSuffix = item.blockRemediation ? ` — ${item.blockRemediation}` : "";
      lines.push(
        `  - \`${echoArg(item.query)}\` — **isolated [${ruleTag}]**: ${item.blockError ?? "Blocked by guardrail"}${remSuffix}`,
      );
      continue;
    }
    if (!item.hit) {
      const relSuffix =
        item.relatedCandidates !== undefined && item.relatedCandidates.length > 0
          ? ` (relatedCandidates: ${item.relatedCandidates.map((c) => `\`${c.slug}\``).join(", ")})`
          : "";
      lines.push(`  - \`${echoArg(item.query)}\` — **0 hits**${relSuffix}`);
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
    if (item.referenceCount > 0) {
      parts.push(
        `${item.referenceCount} ref: ${item.referenceSlugs.map((s) => `\`${s}\``).join(", ")}`,
      );
    }
    const omittedCards = item.omittedCardCount ?? 0;
    const omittedCookbook = item.omittedCookbookCount ?? 0;
    const omittedRefs = item.omittedReferenceCount ?? 0;
    if (omittedCards > 0 || omittedCookbook > 0 || omittedRefs > 0) {
      const omittedParts: string[] = [];
      if (omittedCards > 0) {
        omittedParts.push(`${omittedCards} card(s)`);
      }
      if (omittedCookbook > 0) {
        omittedParts.push(`${omittedCookbook} cookbook`);
      }
      if (omittedRefs > 0) {
        omittedParts.push(`${omittedRefs} ref`);
      }
      parts.push(`omitted by cap: ${omittedParts.join(", ")}`);
    }
    lines.push(`  - \`${echoArg(item.query)}\` — hit (${parts.join("; ")})`);
  }
  const allMissed =
    res.cards.length === 0 && res.cookbookEntries.length === 0 && res.referenceEntries.length === 0;
  if (res.missedQueries.length > 0) {
    const missSuffix = allMissed ? "" : ` (${COOKBOOK_MISS_GUIDANCE})`;
    lines.push(
      `- **Missed Queries (0 hits)**: ${res.missedQueries.map((q) => `\`${echoArg(q)}\``).join(", ")}${missSuffix}`,
    );
  }
  if (res.truncated) {
    lines.push(
      `- **Batch Cap Notice**: showing ${res.count}/${res.totalUniqueCards} unique card(s), ${res.cookbookCount}/${res.totalUniqueCookbookEntries} cookbook entry(ies), and ${res.referenceCount}/${res.totalUniqueReferenceEntries} ref entry(ies) (limit=${res.limitPerQuery}/query); narrow queries or adjust \`--limit\`.`,
    );
  }
  appendGroundWarnings(lines, res.warnings);
  if (allMissed && res.missQueryCount > 0) {
    lines.push(
      `- No verified mechanics fact card or cookbook entry matched any query in this batch. ${COOKBOOK_MISS_GUIDANCE}`,
    );
  }
  const useCompact = res.queryCount >= 2 && options.verbose !== true;
  if (useCompact && !allMissed) {
    appendCompactBatchSections(lines, res);
  } else {
    appendFactCardsMarkdown(lines, res.cards);
    appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
    appendReferenceEntriesMarkdown(lines, res.referenceEntries);
  }
  return lines.join("\n");
}
