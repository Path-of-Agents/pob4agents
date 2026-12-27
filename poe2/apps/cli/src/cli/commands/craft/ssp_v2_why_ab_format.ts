// SPDX-License-Identifier: GPL-3.0-only
import type { ModPoolEngine, SspV2PlanReport, SspV2RejectedAlternative } from "@pob4agents/craft";
import { formatCraftTermDisplay } from "./craft_l10n.js";

function formatActionWithOmens(
  action: string,
  omens: readonly string[],
  display: { readonly engine?: ModPoolEngine | undefined; readonly lang?: string | undefined },
): string {
  const base = formatCraftTermDisplay(action, display);
  if (omens.length === 0) return base;
  return `${base} + ${omens.map((o) => formatCraftTermDisplay(o, display)).join(" + ")}`;
}

function formatRejectedAlternativeLine(
  alt: SspV2RejectedAlternative,
  idx: number,
  isZh: boolean,
  display: { readonly engine?: ModPoolEngine | undefined; readonly lang?: string | undefined },
): string {
  const recName = formatActionWithOmens(alt.recommended.action, alt.recommended.omens, display);
  const rejName = formatActionWithOmens(alt.rejected.action, alt.rejected.omens, display);
  const recHit = `${(alt.recommended.hitProbability * 100).toFixed(2)}%`;
  const rejHit = `${(alt.rejected.hitProbability * 100).toFixed(2)}%`;
  const sharePart =
    alt.recommended.poolWeightShare !== null && alt.rejected.poolWeightShare !== null
      ? isZh
        ? `，池权重占比 ${(alt.recommended.poolWeightShare * 100).toFixed(2)}% vs ${(alt.rejected.poolWeightShare * 100).toFixed(2)}%`
        : `, pool share ${(alt.recommended.poolWeightShare * 100).toFixed(2)}% vs ${(alt.rejected.poolWeightShare * 100).toFixed(2)}%`
      : alt.rejected.poolWeightShare !== null
        ? isZh
          ? `，备选池权重占比 ${(alt.rejected.poolWeightShare * 100).toFixed(2)}%`
          : `, alt pool share ${(alt.rejected.poolWeightShare * 100).toFixed(2)}%`
        : "";
  if (alt.reasonCode === "ergonomic_gate") {
    return isZh
      ? `  ${idx}. [第 ${alt.stepIndex} 步 · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex, ${alt.recommended.expectedRestarts.toFixed(1)} 重开 / ${alt.recommended.expectedClicks.toFixed(1)} 点击) 优于 **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, ${alt.rejected.expectedRestarts.toFixed(1)} 重开 / ${alt.rejected.expectedClicks.toFixed(1)} 点击) — 受体感门控淘汰`
      : `  ${idx}. [Step ${alt.stepIndex} · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex, ${alt.recommended.expectedRestarts.toFixed(1)} restarts / ${alt.recommended.expectedClicks.toFixed(1)} clicks) beats **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, ${alt.rejected.expectedRestarts.toFixed(1)} restarts / ${alt.rejected.expectedClicks.toFixed(1)} clicks) — filtered by ergonomic gate`;
  }
  if (alt.reasonCode === "fewer_clicks") {
    return isZh
      ? `  ${idx}. [第 ${alt.stepIndex} 步 · ${alt.stage}] **${recName}** (${alt.recommended.expectedClicks.toFixed(1)} 次点击) 优于 **${rejName}** (${alt.rejected.expectedClicks.toFixed(1)} 次点击, ${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex) — 单步推进 ${recHit} vs ${rejHit}${sharePart}`
      : `  ${idx}. [Step ${alt.stepIndex} · ${alt.stage}] **${recName}** (${alt.recommended.expectedClicks.toFixed(1)} clicks) beats **${rejName}** (${alt.rejected.expectedClicks.toFixed(1)} clicks, ${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex) — step hit ${recHit} vs ${rejHit}${sharePart}`;
  }
  const ratioPart = alt.costRatio !== null ? ` (${alt.costRatio.toFixed(2)}x)` : "";
  if (alt.recommended.action === "Restart (Fresh Base)") {
    return isZh
      ? `  ${idx}. [第 ${alt.stepIndex} 步 · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex) 优于 **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, 多花 +${alt.deltaExpectedCostEx.toFixed(1)} Ex${ratioPart}) — 重开底材 ${alt.recommended.stepCostEx.toFixed(2)} Ex vs 续点 ${alt.rejected.stepCostEx.toFixed(2)} Ex，备选推进率 ${rejHit}${sharePart}`
      : `  ${idx}. [Step ${alt.stepIndex} · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex) beats **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, +${alt.deltaExpectedCostEx.toFixed(1)} Ex${ratioPart}) — fresh-base reset ${alt.recommended.stepCostEx.toFixed(2)} Ex vs continuing at ${alt.rejected.stepCostEx.toFixed(2)} Ex, alt hit ${rejHit}${sharePart}`;
  }
  return isZh
    ? `  ${idx}. [第 ${alt.stepIndex} 步 · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex) 优于 **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, 多花 +${alt.deltaExpectedCostEx.toFixed(1)} Ex${ratioPart}) — 单步 ${alt.recommended.stepCostEx.toFixed(2)} vs ${alt.rejected.stepCostEx.toFixed(2)} Ex，推进率 ${recHit} vs ${rejHit}${sharePart}`
    : `  ${idx}. [Step ${alt.stepIndex} · ${alt.stage}] **${recName}** (${alt.recommended.expectedTotalCostEx.toFixed(1)} Ex) beats **${rejName}** (${alt.rejected.expectedTotalCostEx.toFixed(1)} Ex, +${alt.deltaExpectedCostEx.toFixed(1)} Ex${ratioPart}) — step ${alt.recommended.stepCostEx.toFixed(2)} vs ${alt.rejected.stepCostEx.toFixed(2)} Ex, hit ${recHit} vs ${rejHit}${sharePart}`;
}

export function appendRejectedAlternativesSection(
  lines: string[],
  report: SspV2PlanReport,
  isZh: boolean,
  display: { readonly engine?: ModPoolEngine | undefined; readonly lang?: string | undefined },
): void {
  if (report.rejectedAlternatives.length === 0) return;
  lines.push(
    "",
    isZh
      ? "#### 为什么选 A 不选 B（被淘汰的常见备选对比）"
      : "#### Why A Beats B (Rejected Alternatives)",
  );
  for (let i = 0; i < report.rejectedAlternatives.length; i += 1) {
    const alt = report.rejectedAlternatives[i];
    if (alt === undefined) continue;
    lines.push(formatRejectedAlternativeLine(alt, i + 1, isZh, display));
  }
}
