// SPDX-License-Identifier: GPL-3.0-only
import {
  type BasePoolInspectionReport,
  type CraftPlan,
  type ItemInspectionReport,
  isOmenOfPutrefactionItem,
  type SweetspotReport,
} from "@pob4agents/craft";

export function formatBasePoolMarkdown(baseReport: BasePoolInspectionReport): string {
  const lines: string[] = [
    `### PoE2 ${baseReport.patch} Base Pool — ${baseReport.baseType} (\`${baseReport.baseSlug}\`, ilvl ${baseReport.ilvl})`,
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
    prefixes: rep.prefixes,
    suffixes: rep.suffixes,
    implicits: rep.implicits,
    craftedModCount: rep.craftedModCount,
    craftedSlot: {
      count: rep.craftedModCount,
      max: 1,
      occupied: rep.craftedModCount >= 1,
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

export function formatInspectMarkdown(rep: ItemInspectionReport): string {
  const isPutrefaction = isOmenOfPutrefactionItem({
    rarity: rep.rarity,
    corrupted: rep.corrupted,
    totalExplicitMods: rep.prefixes.length + rep.suffixes.length,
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
  const lines: string[] = [
    `### PoE2 ${rep.patch} Item Inspection — ${rep.itemName} (${rep.baseType}, \`${rep.baseSlug}\`, ilvl ${rep.ilvl})`,
    `- Rarity: ${rep.rarity} | Open slots: ${rep.openPrefixes}P / ${rep.openSuffixes}S | Legal(0.5.5+): ${rep.isLegal055}`,
    `- Crafted: ${rep.craftedModCount}/1 | Desecrated: ${desecratedDisplay} | Fractured-Crafted lock: ${rep.fracturedCraftedLocked}`,
  ];
  if (rep.existingRunes.length > 0) {
    const boundSet = new Set(rep.socketBoundRunes.map((r) => r.toLowerCase()));
    const formattedRunes = rep.existingRunes.map((r) =>
      boundSet.has(r.toLowerCase()) ? `${r} [插槽绑定、不可覆盖]` : r,
    );
    const replText =
      rep.replaceableRuneSockets !== null ? ` | 可替换孔: ${rep.replaceableRuneSockets}` : "";
    lines.push(`- Socketed Runes: ${formattedRunes.join(", ")}${replText}`);
  }
  if (rep.prefixes.length > 0) {
    lines.push("- Prefixes:");
    for (const p of rep.prefixes) {
      lines.push(`  - [T${p.displayTier} ${p.sourcePool}] ${p.rawText}`);
    }
  }
  if (rep.suffixes.length > 0) {
    lines.push("- Suffixes:");
    for (const s of rep.suffixes) {
      lines.push(`  - [T${s.displayTier} ${s.sourcePool}] ${s.rawText}`);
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
): string {
  const divPart = plan.expectedCostDiv !== null ? ` (~${plan.expectedCostDiv.toFixed(2)} Div)` : "";
  const lines: string[] = [
    `### ${title} [PoE2 ${plan.patch}] — ${plan.baseType} (\`${plan.baseSlug}\`, ilvl ${plan.ilvl})`,
    `- Targets: ${plan.targets.join(", ")}`,
    `- Recommendation: \`${plan.recommendation}\` | Confidence: \`${plan.weightConfidence}\``,
    `- Expected cost: **${plan.expectedCostEx.toFixed(1)} Ex**${divPart} | P50=${plan.p50CostEx.toFixed(1)} / P80=${plan.p80CostEx.toFixed(1)} / P95=${plan.p95CostEx.toFixed(1)} Ex | Restart=${(plan.restartRate * 100).toFixed(1)}% (MDP ${plan.mdpStatesSolved} states / ${plan.mdpIterations} iters)`,
  ];
  for (const step of plan.policySteps) {
    const omens = step.omens.length > 0 ? ` + ${step.omens.join(" + ")}` : "";
    lines.push(
      `  ${step.stepIndex}. [${step.stage}] ${step.action}${omens} (${step.stepCostEx.toFixed(2)} Ex, ${(step.hitProbability * 100).toFixed(2)}%) — ${step.goal}`,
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

export function formatSweetspotMarkdown(report: SweetspotReport): string {
  const lines: string[] = [
    `### PoE2 ${report.patch} ilvl Sweetspot — ${report.baseType} (\`${report.baseSlug}\`, lever=${report.lever})`,
    `- Optimal ilvl window: **${report.optimalMinIlvl}..${report.optimalMaxIlvl}** (minLegal=${report.minLegalIlvl}, baseline=${report.baselineIlvl})`,
    `- Hit probability: ${(report.optimalCombinedHitProb * 100).toFixed(3)}% vs baseline ${(report.baselineCombinedHitProb * 100).toFixed(3)}% (gain ${report.relativeGainPct >= 0 ? "+" : ""}${report.relativeGainPct.toFixed(2)}%, saved weight ${report.weightSavedVsBaseline})`,
    `- Reforge 3-to-1: ${report.reforgeNote}`,
  ];
  for (const w of report.warnings) {
    lines.push(`- [Warning] ${w}`);
  }
  return lines.join("\n");
}
