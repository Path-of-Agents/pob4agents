// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readNumberOr, readStringOr } from "@pob4agents/core";
import {
  type BasePoolInspectionReport,
  type CraftPlan,
  type DivineEvReport,
  type InspectedMod,
  type ItemInspectionReport,
  isOmenOfPutrefactionItem,
  type SweetspotReport,
} from "@pob4agents/craft";
import type { AffinityAuditResult } from "@pob4agents/schema";
import { pickLocalizedField } from "../../display_lang.js";
import {
  type CraftDisplayContext,
  formatCraftBaseDisplay,
  formatCraftTermDisplay,
} from "./craft_l10n.js";

export function formatBasePoolMarkdown(
  baseReport: BasePoolInspectionReport,
  display?: CraftDisplayContext,
): string {
  const baseLabel = formatCraftBaseDisplay(baseReport.baseType, display);
  const lines: string[] = [
    `### PoE2 ${baseReport.patch} Base Pool — ${baseLabel} (\`${baseReport.baseSlug}\`, ilvl ${baseReport.ilvl})`,
    `- Category: ${baseReport.itemCategory} | Slots: ${baseReport.maxPrefixes}P/${baseReport.maxSuffixes}S | Measured weights: ${baseReport.hasMeasuredWeights}`,
    `- Families: ${baseReport.outcomesReport.familyCount} | Total weight: ${baseReport.outcomesReport.totalPoolWeight}`,
  ];
  for (const w of baseReport.warnings) {
    lines.push(`- [Warning] ${w}`);
  }
  return lines.join("\n");
}

export function serializeInspectionReport(rep: ItemInspectionReport): Record<string, unknown> {
  return {
    patch: rep.patch,
    realmHint: rep.realmHint,
    itemCategory: rep.itemCategory,
    rarity: rep.rarity,
    itemName: rep.itemName,
    baseType: rep.baseType,
    baseSlug: rep.baseSlug,
    ilvl: rep.ilvl,
    quality: rep.quality,
    catalystTag: rep.catalystTag,
    usesRemaining: rep.usesRemaining,
    corrupted: rep.corrupted,
    sanctified: rep.sanctified,
    existingRunes: rep.existingRunes,
    socketBoundRunes: rep.socketBoundRunes,
    replaceableRuneSockets: rep.replaceableRuneSockets,
    maxPrefixes: rep.maxPrefixes,
    maxSuffixes: rep.maxSuffixes,
    openPrefixes: rep.openPrefixes,
    openSuffixes: rep.openSuffixes,
    ...(rep.unknownAffixes.length > 0 ? { openTotal: rep.openTotal } : {}),
    prefixes: rep.prefixes,
    suffixes: rep.suffixes,
    ...(rep.unknownAffixes.length > 0 ? { unknownAffixes: rep.unknownAffixes } : {}),
    implicits: rep.implicits,
    ...(rep.affinities.length > 0 ? { affinities: rep.affinities } : {}),
    craftedModCount: rep.craftedModCount,
    craftedSlot: {
      count: rep.craftedSlot.count,
      max: rep.craftedSlot.max,
      occupied: rep.craftedSlot.occupied,
    },
    desecratedModCount: rep.desecratedModCount,
    fracturedCraftedLocked: rep.fracturedCraftedLocked,
    isLegal055: rep.isLegal055,
    legalityIssues: rep.legalityIssues,
    warnings: rep.warnings,
    structuredWarnings: rep.structuredWarnings,
    staleBaseWarning: rep.staleBaseWarning,
    boundaryDisclosure: rep.boundaryDisclosure,
    whittlingPreview: rep.whittlingPreview,
  };
}

function formatModBullet(mod: InspectedMod): string {
  if (mod.affinity !== undefined) {
    return `  - [Affinity:${mod.affinity.tier} ${mod.affinity.statId}] ${mod.rawText}`;
  }
  return `  - [T${mod.displayTier} ${mod.sourcePool}] ${mod.rawText}`;
}

function collectInspectRawHighlights(rep: ItemInspectionReport): {
  readonly metadataParts: readonly string[];
  readonly implicitLines: readonly string[];
} {
  const rawLines = rep.document.rawText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);

  const metadataParts: string[] = [];
  if (rep.quality > 0 || rep.catalystTag !== null) {
    const catPart = rep.catalystTag !== null ? ` (${rep.catalystTag} Catalyst)` : "";
    metadataParts.push(`Quality: +${rep.quality}%${catPart}`);
  }
  const runicWardMatch = rawLines
    .map((ln) => /^Runic Ward:\s*(\d+)/i.exec(ln))
    .find((m) => m?.[1] !== undefined);
  if (runicWardMatch?.[1] !== undefined) {
    metadataParts.push(`Runic Ward ${runicWardMatch[1]}`);
  }
  const hasTwiceCorrupted = rawLines.some((ln) => /^Twice Corrupted$/i.test(ln));
  if (hasTwiceCorrupted) {
    metadataParts.push("Twice Corrupted");
  } else if (rep.corrupted) {
    metadataParts.push("Corrupted");
  }
  if (rep.sanctified) {
    metadataParts.push("Sanctified");
  }
  if (rawLines.some((ln) => /^Mirrored$/i.test(ln))) {
    metadataParts.push("Mirrored");
  }

  const taggedImplicitLines = rawLines.filter((ln) => /^\{(?:enchant|rune)\}/i.test(ln));
  const implicitLines: string[] = [];
  // Keep `{enchant}`/`{rune}` tags in the deduplication key and count occurrences so an
  // untagged base implicit with identical stat text is never suppressed by a rune/enchant line.
  const exactKey = (s: string): string => s.trim().toLowerCase();
  const taggedCounts = new Map<string, number>();
  for (const ln of taggedImplicitLines) {
    implicitLines.push(ln);
    const k = exactKey(ln);
    taggedCounts.set(k, (taggedCounts.get(k) ?? 0) + 1);
  }
  for (const imp of rep.implicits) {
    const trimmed = imp.trim();
    if (trimmed.length === 0) continue;
    const k = exactKey(trimmed);
    const remaining = taggedCounts.get(k) ?? 0;
    if (remaining > 0) {
      taggedCounts.set(k, remaining - 1);
      continue;
    }
    implicitLines.push(trimmed);
  }
  return { metadataParts, implicitLines };
}

export function formatBuildAffinityAuditMarkdown(affinityAudit: AffinityAuditResult): string {
  const lines: string[] = ["#### Build Affinity Audit"];
  for (const entry of affinityAudit.affinities) {
    const nextPart =
      entry.nextThreshold !== null
        ? ` (next ${entry.nextThreshold}, missing ${entry.missingForNext})`
        : " (MAX)";
    lines.push(
      `- ${entry.nameEn} (\`${entry.statId}\`): ${entry.matchedSlotCount} items -> tier ${entry.unlockedThreshold}/${entry.maxThreshold}${nextPart}`,
    );
    if (entry.matchedSlots.length > 0) {
      lines.push(
        `  - Matched slots: ${entry.matchedSlots.map((s) => `${s.slotName} (${s.matchedModLine})`).join("; ")}`,
      );
    }
  }
  for (const c of affinityAudit.conflicts) {
    lines.push(`- [${c.severity.toUpperCase()} CONFLICT] ${c.message}`);
  }
  return lines.join("\n");
}

export function formatInspectMarkdown(
  rep: ItemInspectionReport,
  affinityAudit?: AffinityAuditResult | null,
  display?: CraftDisplayContext,
): string {
  const isPutrefaction = isOmenOfPutrefactionItem({
    rarity: rep.rarity,
    corrupted: rep.corrupted,
    totalExplicitMods: rep.prefixes.length + rep.suffixes.length + rep.unknownAffixes.length,
    maxTotalExplicitMods: rep.maxPrefixes + rep.maxSuffixes,
    desecratedModCount: rep.desecratedModCount,
  });
  const desecratedDisplay =
    rep.rarity === "UNIQUE"
      ? rep.desecratedModCount > 0
        ? `${rep.desecratedModCount} (unique intrinsic)`
        : "0"
      : isPutrefaction
        ? `${rep.desecratedModCount}/${rep.maxPrefixes + rep.maxSuffixes} (Omen of Putrefaction)`
        : `${rep.desecratedModCount}/1`;
  const openSlotsDisplay =
    rep.rarity !== "UNIQUE" &&
    rep.unknownAffixes.length > 0 &&
    rep.openTotal > rep.openPrefixes + rep.openSuffixes
      ? `${rep.openPrefixes}P / ${rep.openSuffixes}S (${rep.openTotal} total open, ${rep.unknownAffixes.length} unknown-side)`
      : `${rep.openPrefixes}P / ${rep.openSuffixes}S`;
  const highlights = collectInspectRawHighlights(rep);
  const baseLabel = formatCraftBaseDisplay(rep.baseType, display);
  const lines: string[] = [
    `### PoE2 ${rep.patch} Item Inspection — ${rep.itemName} (${baseLabel}, \`${rep.baseSlug}\`, ilvl ${rep.ilvl})`,
    `- Rarity: ${rep.rarity} | Open slots: ${openSlotsDisplay} | Legal(1.0+): ${rep.isLegal055}`,
    `- Crafted: ${rep.craftedModCount}/${rep.craftedSlot.max} | Desecrated: ${desecratedDisplay} | Fractured-Crafted lock: ${rep.fracturedCraftedLocked}`,
  ];
  if (highlights.metadataParts.length > 0) {
    lines.push(`- Properties: ${highlights.metadataParts.join(" | ")}`);
  }
  if (rep.existingRunes.length > 0) {
    const boundSet = new Set(rep.socketBoundRunes.map((r) => r.toLowerCase()));
    const formattedRunes = rep.existingRunes.map((r) =>
      boundSet.has(r.toLowerCase()) ? `${r} [插槽绑定、不可覆盖]` : r,
    );
    const replText =
      rep.replaceableRuneSockets !== null ? ` | 可替换孔: ${rep.replaceableRuneSockets}` : "";
    lines.push(`- Socketed Runes: ${formattedRunes.join(", ")}${replText}`);
  }
  if (highlights.implicitLines.length > 0) {
    lines.push(`- Implicits (${highlights.implicitLines.length}):`);
    for (const imp of highlights.implicitLines) {
      lines.push(`  - ${imp}`);
    }
  }
  if (rep.prefixes.length > 0) {
    lines.push("- Prefixes:");
    for (const p of rep.prefixes) {
      lines.push(formatModBullet(p));
    }
  }
  if (rep.suffixes.length > 0) {
    lines.push("- Suffixes:");
    for (const s of rep.suffixes) {
      lines.push(formatModBullet(s));
    }
  }
  if (rep.unknownAffixes.length > 0) {
    if (rep.rarity === "UNIQUE") {
      lines.push("- Unique Modifiers:");
      for (const u of rep.unknownAffixes) {
        const tag = u.isDesecrated ? "unique/desecrated" : "unique";
        lines.push(`  - [${tag}] ${u.rawText}`);
      }
    } else {
      lines.push("- Unknown-side Modifiers:");
      for (const u of rep.unknownAffixes) {
        lines.push(`  - [unknown] ${u.rawText}`);
      }
    }
  }
  if (rep.affinities.length > 0) {
    lines.push("- Affinities:");
    const evalByStatId = new Map(
      (affinityAudit?.affinities ?? []).map((entry) => [entry.statId, entry]),
    );
    for (const aff of rep.affinities) {
      const live = evalByStatId.get(aff.statId);
      const livePart =
        live !== undefined
          ? ` | Build: ${live.matchedSlotCount} items -> tier ${live.unlockedThreshold}/${live.maxThreshold}${live.nextThreshold !== null ? ` (next ${live.nextThreshold}, missing ${live.missingForNext})` : " (MAX)"}`
          : "";
      lines.push(
        `  - ${aff.nameEn} (\`${aff.statId}\`, ${aff.tier}, Tag: ${aff.requiredTags.join("/")}, max ${aff.maxThreshold})${livePart}`,
      );
      if (live !== undefined && live.matchedSlots.length > 0) {
        lines.push(
          `    - Matched slots: ${live.matchedSlots.map((s) => `${s.slotName} (${s.matchedModLine})`).join("; ")}`,
        );
      }
      const thrSummary = aff.thresholds.map((t) => `[${t.minItems}] ${t.effectCn}`).join(" | ");
      lines.push(`    - Thresholds: ${thrSummary}`);
    }
    for (const c of affinityAudit?.conflicts ?? []) {
      lines.push(`  - [${c.severity.toUpperCase()} CONFLICT] ${c.message}`);
    }
  }
  for (const issue of rep.legalityIssues) {
    lines.push(`- [Legality] ${issue}`);
  }
  for (const w of rep.warnings) {
    lines.push(`- [Warning] ${w}`);
  }
  return lines.join("\n");
}

export function formatCraftPlanMarkdown(
  plan: CraftPlan,
  title: string,
  extraWarnings: readonly string[] = [],
  display?: CraftDisplayContext,
): string {
  const divPart = plan.expectedCostDiv !== null ? ` (~${plan.expectedCostDiv.toFixed(2)} Div)` : "";
  const costLine =
    plan.expectedCostEx !== null &&
    plan.p50CostEx !== null &&
    plan.p80CostEx !== null &&
    plan.p95CostEx !== null &&
    plan.restartRate !== null
      ? `- Expected cost: **${plan.expectedCostEx.toFixed(1)} Ex**${divPart} | P50=${plan.p50CostEx.toFixed(1)} / P80=${plan.p80CostEx.toFixed(1)} / P95=${plan.p95CostEx.toFixed(1)} Ex | Restart=${(plan.restartRate * 100).toFixed(1)}% (MDP ${plan.mdpStatesSolved} states / ${plan.mdpIterations} iters)`
      : `- Expected cost: N/A (unmeasured target weight; MDP cost estimation skipped)`;
  const baseLabel = formatCraftBaseDisplay(plan.baseType, display);
  const lines: string[] = [
    `### ${title} [PoE2 ${plan.patch}] — ${baseLabel} (\`${plan.baseSlug}\`, ilvl ${plan.ilvl})`,
    `- Targets: ${plan.targets.join(", ")}`,
    `- Recommendation: \`${plan.recommendation}\` | Confidence: \`${plan.weightConfidence}\``,
    costLine,
  ];
  for (const step of plan.policySteps) {
    const actionLabel = formatCraftTermDisplay(step.action, display);
    const omens =
      step.omens.length > 0
        ? ` + ${step.omens.map((o) => formatCraftTermDisplay(o, display)).join(" + ")}`
        : "";
    lines.push(
      `  ${step.stepIndex}. [${step.stage}] ${actionLabel}${omens} (${step.stepCostEx.toFixed(2)} Ex, ${(step.hitProbability * 100).toFixed(2)}%) — ${step.goal}`,
    );
  }
  const seen = new Set<string>();
  for (const w of [...plan.warnings, ...extraWarnings]) {
    if (w.length > 0 && !seen.has(w)) {
      seen.add(w);
      lines.push(`- [Note] ${w}`);
    }
  }
  return lines.join("\n");
}

export function formatDivineEvMarkdown(report: DivineEvReport): string {
  if (!report.ok) {
    return `- [Divine EV Blocked: ${report.gateCode}] ${report.message}`;
  }
  const lines: string[] = [
    `- Divine EV (${report.scalableModCount} scalable mod(s), ${report.excludedUnscalableLines.length} unscalable stripped):`,
  ];
  for (const mod of report.mods) {
    const curPart = mod.currentValue !== null ? ` cur=${mod.currentValue}` : "";
    const beatPart =
      mod.probBeatCurrent !== null
        ? ` | P(beat cur)=${(mod.probBeatCurrent * 100).toFixed(1)}%`
        : "";
    lines.push(`  - [${mod.mode}] ${mod.lineText} (EV=${mod.expectedValue}${curPart}${beatPart})`);
  }
  return lines.join("\n");
}

export function formatSweetspotMarkdown(
  report: SweetspotReport,
  display?: CraftDisplayContext,
): string {
  const baseLabel = formatCraftBaseDisplay(report.baseType, display);
  const leverLabel = formatCraftTermDisplay(report.lever, display);
  const lines: string[] = [
    `### PoE2 ${report.patch} ilvl Sweetspot — ${baseLabel} (\`${report.baseSlug}\`, lever=${leverLabel})`,
    `- Optimal ilvl window: **${report.optimalMinIlvl}..${report.optimalMaxIlvl}** (minLegal=${report.minLegalIlvl}, baseline=${report.baselineIlvl})`,
    `- Hit probability: ${(report.optimalCombinedHitProb * 100).toFixed(3)}% vs baseline ${(report.baselineCombinedHitProb * 100).toFixed(3)}% (gain ${report.relativeGainPct >= 0 ? "+" : ""}${report.relativeGainPct.toFixed(2)}%, saved weight ${report.weightSavedVsBaseline})`,
    `- Reforge 3-to-1: ${report.reforgeNote}`,
  ];
  for (const w of report.warnings) {
    lines.push(`- [Warning] ${w}`);
  }
  return lines.join("\n");
}

export function formatAblationMarkdown(
  res: Readonly<Record<string, unknown>>,
  lang = "en",
): string {
  const rows: readonly unknown[] = isUnknownArray(res.ablations) ? res.ablations : [];
  const itemName = pickLocalizedField(res, ["itemNameZh"], ["itemName"], lang);
  const lines = [
    `### PoE2 Affix Ablation (#37) — [${readStringOr(res, "slot")}] ${itemName}`,
    `- Mode: \`${readStringOr(res, "evaluationMode")}\` | Baseline DPS=${readNumberOr(res, "baselineDps", 0).toFixed(1)} | EHP=${readNumberOr(res, "baselineEhp", 0).toFixed(1)} | Affixes=${rows.length}`,
  ];
  for (const row of rows.slice(0, 12)) {
    if (!isRecord(row)) continue;
    const lb = row.isLoadBearing === true ? " [LOAD-BEARING]" : "";
    const dLife = readNumberOr(row, "marginalLife", 0);
    const dSpirit = readNumberOr(row, "marginalSpirit", 0);
    const dMana = readNumberOr(row, "marginalMana", 0);
    const dManaRegen = readNumberOr(row, "marginalManaRegen", 0);
    const lifePart =
      Math.abs(dLife) >= 1 ? ` | dLife ${dLife >= 0 ? "+" : ""}${dLife.toFixed(0)}` : "";
    const spiritPart =
      Math.abs(dSpirit) >= 1 ? ` | dSpirit ${dSpirit >= 0 ? "+" : ""}${dSpirit.toFixed(0)}` : "";
    const manaPart =
      Math.abs(dMana) >= 1 ? ` | dMana ${dMana >= 0 ? "+" : ""}${dMana.toFixed(0)}` : "";
    const manaRegenPart =
      Math.abs(dManaRegen) >= 1
        ? ` | dManaRegen ${dManaRegen >= 0 ? "+" : ""}${dManaRegen.toFixed(1)}/s`
        : "";
    const side = readStringOr(row, "affixSide");
    const lock = readStringOr(row, "lockStatus");
    const sacRank = readNumberOr(row, "sacrificeRank", 0);
    const metaParts: string[] = [];
    if (side.length > 0 && side !== "unknown") metaParts.push(side);
    if (lock.length > 0 && lock !== "open") metaParts.push(lock);
    if (sacRank > 0) metaParts.push(`sacrifice#${sacRank}`);
    const metaTag = metaParts.length > 0 ? ` [${metaParts.join("/")}]` : "";
    lines.push(
      `- #${readNumberOr(row, "rank", 0)} (${readStringOr(row, "section")})${metaTag} ${readStringOr(row, "affixLine")} -> dDPS ${readNumberOr(row, "marginalDpsPct", 0).toFixed(2)}% | dEHP ${readNumberOr(row, "marginalEhpPct", 0).toFixed(2)}%${lifePart}${spiritPart}${manaPart}${manaRegenPart}${lb}`,
    );
  }
  const sac = isRecord(res.sacrificeAnalysis) ? res.sacrificeAnalysis : null;
  if (sac !== null) {
    const sideRisk = isRecord(sac.sideRisk) ? sac.sideRisk : null;
    if (sideRisk !== null) {
      const omen = readStringOr(sideRisk, "recommendedLockOmen", "none");
      const advice = readStringOr(sideRisk, "forgemarkAdvice");
      lines.push(`- Sacrifice / Lock Omen: \`${omen}\`${advice.length > 0 ? ` — ${advice}` : ""}`);
    }
    const whittle = isRecord(sac.whittlingTargetAlert) ? sac.whittlingTargetAlert : null;
    if (whittle !== null) {
      const wMsg = readStringOr(whittle, "message");
      if (wMsg.length > 0) {
        lines.push(`- Whittling: ${wMsg}`);
      }
    }
  }
  if (isUnknownArray(res.warnings)) {
    for (const w of res.warnings) {
      if (typeof w === "string" && w.trim().length > 0) {
        lines.push(`- [Warning] ${w.trim()}`);
      }
    }
  }
  return lines.join("\n");
}
