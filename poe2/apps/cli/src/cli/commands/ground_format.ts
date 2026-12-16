// SPDX-License-Identifier: GPL-3.0-only
import {
  echoArg,
  type GroundCookbookMatch,
  type GroundVerificationReport,
  isRecord,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  type DataQueryKind,
  type EnrichedFactCard,
  type FilteredUnobtainableGemSummary,
  type GroundBatchLookupResult,
  type GroundLookupResult,
  UNOBTAINABLE_1_0_LABEL,
} from "@pob4agents/importers";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";
import { DEFAULT_COOKBOOK_BASE_URL } from "./cookbook.js";

const COOKBOOK_MISS_GUIDANCE = `Browse verified mechanics at ${DEFAULT_COOKBOOK_BASE_URL}; if you verified an in-game PoB2 discrepancy, run \`pob2 cookbook draft\` to generate a submission link.`;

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
  }
  appendFactCardsMarkdown(lines, res.cards);
  appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
  appendReferenceEntriesMarkdown(lines, res.referenceEntries);
  return lines.join("\n");
}

export function renderGroundBatchLookupMarkdown(res: GroundBatchLookupResult): string {
  const enginePatchSuffix =
    res.activeEnginePatch !== null ? `, enginePatch=${res.activeEnginePatch}` : "";
  const cookbookSuffix = res.cookbookCount > 0 ? `, ${res.cookbookCount} cookbook entry(ies)` : "";
  const referenceSuffix = res.referenceCount > 0 ? `, ${res.referenceCount} ref entry(ies)` : "";
  const lines = [
    `### PoE2 ${res.patch} Mechanics Grounding Batch (${res.queryCount} quer${res.queryCount === 1 ? "y" : "ies"}, ${res.hitQueryCount} hit / ${res.missQueryCount} miss, ${res.elapsedMs.toFixed(2)} ms, ${res.count} card(s)${cookbookSuffix}${referenceSuffix}${enginePatchSuffix})`,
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
  if (allMissed) {
    lines.push(
      `- No verified mechanics fact card or cookbook entry matched any query in this batch. ${COOKBOOK_MISS_GUIDANCE}`,
    );
  }
  appendFactCardsMarkdown(lines, res.cards);
  appendCookbookEntriesMarkdown(lines, res.cookbookEntries);
  appendReferenceEntriesMarkdown(lines, res.referenceEntries);
  return lines.join("\n");
}

function readStrArray(obj: Readonly<Record<string, unknown>>, key: string): string[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

function formatUnlockConstraintTag(raw: unknown): string {
  if (!isRecord(raw)) {
    return "";
  }
  const parts: string[] = [];
  const asc = readStringOr(raw, "ascendancy");
  if (asc.length > 0) {
    parts.push(asc);
  }
  const reqNodes = Array.isArray(raw.nodes)
    ? raw.nodes.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
    : [];
  if (asc.length === 0 && reqNodes.length > 0) {
    parts.push(reqNodes.map((n) => `#${n}`).join("+"));
  }
  const vr = isRecord(raw.variantRequirement) ? raw.variantRequirement : null;
  const vrNodeId = vr !== null ? readOptionalNumber(vr, "nodeId") : undefined;
  if (vrNodeId !== undefined && Number.isInteger(vrNodeId) && vrNodeId > 0) {
    const vrEff = vr !== null ? readOptionalNumber(vr, "effectId") : undefined;
    const effSuffix =
      vrEff !== undefined && Number.isInteger(vrEff) && vrEff > 0 ? `@${vrEff}` : "";
    parts.push(`variant #${vrNodeId}${effSuffix}`);
  }
  return parts.length > 0 ? ` · Unlock: ${parts.join(", ")}` : "";
}

function formatTreeDataItemLines(item: Readonly<Record<string, unknown>>): string[] {
  const entryType = readStringOr(item, "entryType");
  if (entryType === "jewel_sockets") {
    const rawIds = Array.isArray(item.nodeIds)
      ? item.nodeIds.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
      : [];
    const count = readOptionalNumber(item, "count") ?? rawIds.length;
    const idsText = rawIds
      .slice(0, 12)
      .map((n) => `#${Math.trunc(n)}`)
      .join(", ");
    const more = rawIds.length > 12 ? ", ..." : "";
    return [`- **Jewel Sockets** (${Math.trunc(count)})${idsText ? `: ${idsText}${more}` : ""}`];
  }
  if (entryType === "class_spec") {
    const cls = readStringOr(item, "className");
    const asc = readStringOr(item, "ascendancyName");
    const classId = readOptionalNumber(item, "classId");
    const title = asc ? `${asc} (${cls})` : cls || "Class";
    const idTag = classId !== undefined ? ` [classId=${Math.trunc(classId)}]` : "";
    return [`- **${title}**${idTag}`];
  }
  const name = readStringOr(item, "name") || entryType || "node";
  const nodeId = readOptionalNumber(item, "nodeId");
  const idTag = nodeId !== undefined && nodeId > 0 ? ` (#${Math.trunc(nodeId)})` : "";
  const zh = readStringOr(item, "zhCn") || readStringOr(item, "localizedName");
  const zhPart = zh && zh !== name ? ` — ${zh}` : "";
  const ascName = readStringOr(item, "ascendancyName");
  const unlockTag = formatUnlockConstraintTag(item.unlockConstraint);

  let kindTag = "";
  if (entryType === "keystone") {
    kindTag = ` [Keystone${unlockTag}]`;
  } else if (entryType === "ascendancy_notable") {
    kindTag = ` [Ascendancy${ascName ? `: ${ascName}` : ""}]`;
  } else if (entryType === "notable") {
    kindTag = ` [Notable${unlockTag}]`;
  } else if (entryType === "ascendancy_passive") {
    kindTag = ` [Ascendancy Passive${ascName ? `: ${ascName}` : ""}]`;
  } else if (entryType === "passive_node") {
    kindTag = ` [Passive${unlockTag}]`;
  } else if (unlockTag.length > 0) {
    kindTag = ` [${unlockTag.slice(3)}]`;
  }

  const lines = [`- **${name}**${idTag}${zhPart}${kindTag}`];
  for (const st of readStrArray(item, "stats").slice(0, 8)) {
    lines.push(`  - ${st}`);
  }
  return lines;
}

export function formatDataItemLines(
  kind: DataQueryKind,
  item: Readonly<Record<string, unknown>>,
): string[] {
  if (kind === "tree") {
    return formatTreeDataItemLines(item);
  }

  if (kind === "unique") {
    const name = readStringOr(item, "name") || "Unique";
    const baseType = readStringOr(item, "baseType");
    const itemClass = readStringOr(item, "itemClass");
    const local = readStringOr(item, "localizedName");
    const header = `- **${name}**${local && local !== name ? ` (${local})` : ""}${baseType ? ` — ${baseType}` : ""}${itemClass ? ` [${itemClass}]` : ""}`;
    const lines = [header];
    const implicits = readStrArray(item, "implicits");
    const impSet = new Set(implicits);
    for (const imp of implicits) {
      lines.push(`  - [implicit] ${imp}`);
    }
    for (const mod of readStrArray(item, "mods")) {
      if (!impSet.has(mod)) {
        lines.push(`  - ${mod}`);
      }
    }
    return lines;
  }

  if (kind === "gem") {
    const name = readStringOr(item, "name") || "Gem";
    const zh = readStringOr(item, "zhCn") || readStringOr(item, "zhTw");
    const kindLabel = item.isSupport === true ? "Support" : "Active";
    const unobtainableTag =
      item.obtainable === false
        ? ` ${readStringOr(item, "obtainabilityLabel") || UNOBTAINABLE_1_0_LABEL}`
        : "";
    const lines = [`- **${name}**${zh ? ` (${zh})` : ""} [${kindLabel}]${unobtainableTag}`];
    const unobtainableNote = readStringOr(item, "unobtainableNote");
    if (item.obtainable === false && unobtainableNote.length > 0) {
      lines.push(`  - Obtainability: ${unobtainableNote}`);
    }
    const tags = readStrArray(item, "tags");
    if (tags.length > 0) {
      lines.push(`  - Tags: ${tags.join(", ")}`);
    }
    const metaParts: string[] = [];
    const maxLv = readOptionalNumber(item, "naturalMaxLevel");
    if (maxLv !== undefined) metaParts.push(`Max Lv ${maxLv}`);
    const reqLv = readOptionalNumber(item, "levelRequirement");
    if (reqLv !== undefined && reqLv > 0) metaParts.push(`Req Lv ${reqLv}`);
    const spiritCost = readOptionalNumber(item, "spiritCost");
    if (spiritCost !== undefined && spiritCost > 0) metaParts.push(`Spirit ${spiritCost}`);
    const manaCost = readOptionalNumber(item, "manaCost");
    if (manaCost !== undefined && manaCost > 0) metaParts.push(`Mana ${manaCost}`);
    const castTime = readOptionalNumber(item, "castTime");
    if (castTime !== undefined && castTime > 0) metaParts.push(`Cast ${castTime}s`);
    if (metaParts.length > 0) {
      lines.push(`  - Meta: ${metaParts.join(" | ")}`);
    }
    const qualityStats = readStrArray(item, "qualityStats");
    if (qualityStats.length > 0) {
      lines.push(`  - Quality (inherent): ${qualityStats.join("; ")}`);
    }
    const gemlingAltQualityStats = readStrArray(item, "gemlingAltQualityStats");
    if (gemlingAltQualityStats.length > 0) {
      lines.push(
        `  - Gemling Alt Quality (requires Advanced Thaumaturgy): ${gemlingAltQualityStats.join("; ")}`,
      );
    }
    const desc = readStringOr(item, "description");
    if (desc.length > 0) {
      lines.push(`  - ${desc}`);
    }
    for (const st of readStrArray(item, "stats").slice(0, 8)) {
      lines.push(`  - ${st}`);
    }
    return lines;
  }

  if (kind === "translate") {
    const en = readStringOr(item, "en") || readStringOr(item, "name") || "term";
    const domain = readStringOr(item, "kind") || readStringOr(item, "domain");
    const targetVal =
      readStringOr(item, "targetRealmValue") ||
      readStringOr(item, "localized") ||
      readStringOr(item, "cn") ||
      readStringOr(item, "tw");
    const cn = readStringOr(item, "cn");
    const tw = readStringOr(item, "tw");
    const detail = cn && tw && cn !== tw ? `${targetVal} (CN: ${cn} | TW: ${tw})` : targetVal || en;
    return [`- ${en}${domain ? ` [${domain}]` : ""} — ${detail}`];
  }

  const label =
    readStringOr(item, "name") ||
    readStringOr(item, "en") ||
    readStringOr(item, "modId") ||
    readStringOr(item, "id") ||
    readStringOr(item, "entryType") ||
    "entry";
  const extra =
    readStringOr(item, "zhCn") ||
    readStringOr(item, "localizedName") ||
    readStringOr(item, "baseType") ||
    readStringOr(item, "slug") ||
    readStringOr(item, "text");
  return [`- ${label}${extra ? ` — ${extra}` : ""}`];
}

export function formatFilteredUnobtainableGemsLines(
  filteredCount: number,
  summaries: readonly FilteredUnobtainableGemSummary[],
): string[] {
  if (filteredCount <= 0) {
    return [];
  }
  const shown = summaries.slice(0, 20);
  const lines = [
    `> ${UNOBTAINABLE_1_0_LABEL} 已默认过滤 ${filteredCount} 个不可获取宝石（使用 \`--include-unobtainable\` 可包含并标注查看）：`,
  ];
  for (const s of shown) {
    const zh = s.zhCn || s.zhTw;
    const zhPart = zh && zh !== s.name ? ` (${zh})` : "";
    const notePart = s.note !== undefined && s.note.length > 0 ? ` — ${s.note}` : "";
    lines.push(`> - ${s.label} **${s.name}**${zhPart}${notePart}`);
  }
  if (filteredCount > shown.length) {
    lines.push(`> - ... 及另外 ${filteredCount - shown.length} 个不可获取宝石`);
  }
  return lines;
}
