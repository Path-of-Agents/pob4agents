// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { redactJsonValue, redactSecrets, redactSecretsForXml } from "@pob4agents/core";
import type {
  ExtremeArtifacts,
  ExtremeEngineMissingGem,
  ExtremeExportPlaceholder,
  ExtremeOutput,
  ExtremeTierResult,
  ExtremeVetoEntry,
} from "@pob4agents/schema";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function appendNoteToBuildXml(xml: string, noteLine: string): string {
  const safeLine = noteLine.replace(/[<>&]/g, " ").trim();
  if (/<Notes>([\s\S]*?)<\/Notes>/i.test(xml)) {
    return xml.replace(/<Notes>([\s\S]*?)<\/Notes>/i, (_m, existing: string) => {
      const trimmed = existing.trimEnd();
      return `<Notes>${trimmed.length > 0 ? `${trimmed}\n` : ""}${safeLine}\n</Notes>`;
    });
  }
  if (/<\/PathOfBuilding2>/i.test(xml)) {
    return xml.replace(
      /<\/PathOfBuilding2>/i,
      `\t<Notes>${safeLine}\n</Notes>\n</PathOfBuilding2>`,
    );
  }
  return xml;
}

/**
 * Replace engine-missing 1.0 gem names in exported XML with safe placeholder gems and record
 * the mapping both in XML `<Notes>` and `exportPlaceholders[]`.
 */
export function applyExportGemPlaceholders(
  xml: string,
  missingGems: readonly ExtremeEngineMissingGem[],
): {
  readonly xml: string;
  readonly placeholders: readonly ExtremeExportPlaceholder[];
} {
  if (missingGems.length === 0) {
    return { xml, placeholders: [] };
  }
  let outXml = xml;
  const placeholders: ExtremeExportPlaceholder[] = [];

  for (const miss of missingGems) {
    const attrRe = new RegExp(`(nameSpec=")${escapeRegExp(miss.gemName)}(")`, "gi");
    const replaced = outXml.replace(attrRe, `$1${miss.fallbackPlaceholder}$2`);
    const note = `[pob2 extreme placeholder] Replaced missing 1.0 gem '${miss.gemName}' with '${miss.fallbackPlaceholder}' for PoB2 import safety.`;
    outXml = appendNoteToBuildXml(replaced, note);
    placeholders.push({
      originalGemName: miss.gemName,
      placeholderGemName: miss.fallbackPlaceholder,
      ...(miss.groupIndex !== undefined ? { groupIndex: miss.groupIndex } : {}),
      note,
    });
  }

  return { xml: outXml, placeholders };
}

/**
 * Deterministic Phase P6 artifact exporter (Invariant I7 & I8):
 * Writes `extreme-base.xml`, `extreme-cand-<tier>.xml`, `veto-ledger.json`, and
 * `extreme-replay.log` with full credential/token redaction.
 */
export function writeExtremeArtifacts(params: {
  readonly outDir: string;
  readonly baseXml: string;
  readonly shadowXml: string;
  readonly tiers: readonly ExtremeTierResult[];
  readonly vetoLedger: readonly ExtremeVetoEntry[];
  readonly replayLines: readonly string[];
  readonly missingGems: readonly ExtremeEngineMissingGem[];
}): {
  readonly artifacts: ExtremeArtifacts;
  readonly exportPlaceholders: readonly ExtremeExportPlaceholder[];
  readonly tiersWithPaths: readonly ExtremeTierResult[];
} {
  const resolvedOutDir = path.resolve(params.outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const baseMapped = applyExportGemPlaceholders(params.baseXml, params.missingGems);
  const safeBaseXml = redactSecretsForXml(baseMapped.xml);
  const baseXmlPath = path.join(resolvedOutDir, "extreme-base.xml");
  fs.writeFileSync(baseXmlPath, safeBaseXml, "utf8");

  const shadowMapped = applyExportGemPlaceholders(params.shadowXml, params.missingGems);
  const candidateXmlPaths: Record<string, string> = {};
  const tiersWithPaths: ExtremeTierResult[] = [];

  for (const tier of params.tiers) {
    const candPath = path.join(resolvedOutDir, `extreme-cand-${tier.tier}.xml`);
    const summaryNote = `[pob2 extreme ${tier.tier}] selected=${tier.selectedCandidates.map((c) => c.label).join("; ") || "none"} | stackedDps=${tier.stackedDeltaDpsPct}% | stackedEhp=${tier.stackedDeltaEhpPct}%`;
    const tierXml = redactSecretsForXml(appendNoteToBuildXml(shadowMapped.xml, summaryNote));
    fs.writeFileSync(candPath, tierXml, "utf8");
    candidateXmlPaths[tier.tier] = candPath;
    tiersWithPaths.push({
      ...tier,
      exportXmlPath: candPath,
    });
  }

  const vetoLedgerPath = path.join(resolvedOutDir, "veto-ledger.json");
  const safeLedger = redactJsonValue(params.vetoLedger);
  fs.writeFileSync(vetoLedgerPath, `${JSON.stringify(safeLedger, null, 2)}\n`, "utf8");

  const replayLogPath = path.join(resolvedOutDir, "extreme-replay.log");
  const safeReplay = redactSecrets(params.replayLines.join("\n"));
  fs.writeFileSync(replayLogPath, `${safeReplay}\n`, "utf8");

  return {
    artifacts: {
      outDir: resolvedOutDir,
      baseXmlPath,
      candidateXmlPaths,
      vetoLedgerPath,
      replayLogPath,
    },
    exportPlaceholders: baseMapped.placeholders,
    tiersWithPaths,
  };
}

/**
 * Format bilingual Markdown Pareto report with prominent EXPERIMENTAL token/quota banner.
 */
export function formatExtremeMarkdownReport(output: ExtremeOutput): string {
  const lines: string[] = [
    `> **[EXPERIMENTAL]** ${output.experimentalWarning}`,
    `> **【高度实验性功能】** ${output.experimentalWarningZh}`,
    "",
    `# PoE2 Extreme Optimization Report (\`--target ${output.targetSlot}\`, profile=\`${output.profile}\`)`,
    "",
    `- **Baseline**: Lv${output.baseline.level} ${output.baseline.className} (${output.baseline.ascendClassName || "Unascended"}) | DPS \`${output.baseline.dps}\` | EHP \`${output.baseline.ehp}\` | Life \`${output.baseline.life}\` | ES \`${output.baseline.energyShield}\` | Mana \`${output.baseline.mana}\` | Unreserved Spirit \`${output.baseline.spiritUnreserved}\` | HardFloorsMet=\`${String(output.baseline.hardFloorsMet)}\``,
    `- **Red-Text Gate**: state=\`${output.gate.state ?? "CLEAR"}\`, coreCount=\`${output.gate.coreCount}\`, gateKey=\`${output.gate.gateKey ?? "none"}\``,
    `- **Source Integrity (I1)**: unmodified=\`${String(output.hygiene.sourceUnmodified)}\` (SHA-256 \`${output.hygiene.sourceSha256Before.slice(0, 12)}...\`)`,
    `- **Trigger / Frequency Model**: kind=\`${output.triggerModel.kind}\`, skill=\`${output.triggerModel.skillName}\`, rawDPS=\`${output.triggerModel.rawPanelDps}\`, modeledRealDPS=\`${output.triggerModel.modeledRealDps}\`, cappedByMinUseTime=\`${String(output.triggerModel.cappedByMinUseTime)}\``,
    `- **Convergence**: rounds=\`${output.convergence.roundsExecuted}/${output.convergence.maxRounds}\`, elapsed=\`${output.convergence.elapsedSeconds}s/${output.convergence.maxSeconds}s\`, reason=\`${output.convergence.stoppedReason}\``,
  ];

  if (output.shadowConfigs.length > 0) {
    lines.push("", "## Shadow Configs (Native PoB2 Config Only, Zero Custom Mods)");
    for (const sc of output.shadowConfigs) {
      const pairs = Object.entries(sc.configOverrides)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(", ");
      lines.push(`- **${sc.name}** (\`${pairs}\`): ${sc.reason}`);
    }
  }

  lines.push("", "## Pareto Frontier Tiers");
  for (const tier of output.tiers) {
    const capText = tier.budgetDivCap !== undefined ? ` (budget <= ${tier.budgetDivCap} div)` : "";
    lines.push(
      `### Tier: \`${tier.tier}\`${capText} — Stacked DPS \`${tier.stackedDeltaDpsPct >= 0 ? "+" : ""}${tier.stackedDeltaDpsPct}%\` | EHP \`${tier.stackedDeltaEhpPct >= 0 ? "+" : ""}${tier.stackedDeltaEhpPct}%\` | HardFloorsMet=\`${String(tier.hardFloorsMet)}\``,
    );
    if (tier.selectedCandidates.length === 0) {
      lines.push("- No surviving upgrades for this tier.");
    } else {
      for (const c of tier.selectedCandidates) {
        lines.push(
          `- [${c.verdict}] **${c.label}** (\`${c.kind}\`): raw DPS \`${c.deltaDpsPct}%\`, true DPS \`${c.trueDpsDeltaPct ?? c.deltaDpsPct}%\`, EHP \`${c.deltaEhpPct}%\``,
        );
      }
    }
    for (const rem of tier.cliffRemediationNotes) {
      lines.push(`  - Remediation: ${rem}`);
    }
  }

  if (output.vetoLedger.length > 0) {
    lines.push("", `## 7-Gate Veto Ledger (${output.vetoLedger.length} entries)`);
    for (const entry of output.vetoLedger.slice(0, 25)) {
      const tag =
        entry.overriddenByUser === true
          ? `OVERRIDDEN:${entry.overrideSource ?? "user"}`
          : entry.verdict;
      lines.push(`- [${entry.gateId}][${tag}] **${entry.candidateLabel}**: ${entry.reason}`);
    }
  }

  if (output.nonLinearOverlays.length > 0) {
    lines.push("", "## Non-Linear & Unsimulated Overlays (R-06 Preserved)");
    for (const ov of output.nonLinearOverlays) {
      lines.push(
        `- **${ov.mechanic}** (${ov.source}, \`${ov.status}\`): ${ov.reason} — ${ov.directionHint}`,
      );
    }
  }

  if (output.inGameChecks.length > 0) {
    lines.push("", "## NEEDS-IN-GAME-CHECK");
    for (const chk of output.inGameChecks) {
      lines.push(`- [${chk.category}] **${chk.target}**: ${chk.reason} -> ${chk.actionRequired}`);
    }
  }

  if (output.artifacts !== undefined) {
    lines.push(
      "",
      "## Exported Artifacts",
      `- Base XML: \`${output.artifacts.baseXmlPath}\``,
      `- Veto Ledger: \`${output.artifacts.vetoLedgerPath}\``,
      `- Replay Log: \`${output.artifacts.replayLogPath}\``,
    );
  }

  if (output.warnings.length > 0) {
    lines.push("", "## Warnings");
    for (const w of output.warnings) {
      lines.push(`- ${w}`);
    }
  }

  return redactSecrets(lines.join("\n"));
}
