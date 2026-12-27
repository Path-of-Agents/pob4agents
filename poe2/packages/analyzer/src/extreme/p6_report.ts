// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { redactJsonValue, redactSecrets, redactSecretsForXml } from "@pob4agents/core";
import type {
  ExtremeArtifacts,
  ExtremeEngineMissingGem,
  ExtremeExportPlaceholder,
  ExtremeOutput,
  ExtremeTierName,
  ExtremeTierResult,
  ExtremeVetoEntry,
} from "@pob4agents/schema";

/**
 * Linear O(n) `<Notes>` appender using `indexOf` slicing (zero regex / ReDoS-proof).
 */
function appendNoteToBuildXml(xml: string, noteLine: string): string {
  const safeLine = noteLine.replace(/[<>&]/g, " ").trim();
  const low = xml.toLowerCase();
  const openIdx = low.indexOf("<notes>");
  if (openIdx >= 0) {
    const contentStart = openIdx + "<notes>".length;
    const closeIdx = low.indexOf("</notes>", contentStart);
    if (closeIdx >= contentStart) {
      const existing = xml.slice(contentStart, closeIdx).trimEnd();
      const updated = existing.length > 0 ? `${existing}\n${safeLine}\n` : `${safeLine}\n`;
      return `${xml.slice(0, contentStart)}${updated}${xml.slice(closeIdx)}`;
    }
  }
  const rootCloseIdx = low.lastIndexOf("</pathofbuilding2>");
  if (rootCloseIdx >= 0) {
    return `${xml.slice(0, rootCloseIdx)}\t<Notes>${safeLine}\n</Notes>\n${xml.slice(rootCloseIdx)}`;
  }
  return xml;
}

/**
 * Record engine-missing 1.0 gems in XML `<Notes>` and `exportPlaceholders[]` WITHOUT mutating
 * any `<Gem nameSpec="...">` tags, so neither `extreme-base.xml` nor `extreme-cand-*.xml` ever
 * corrupts valid gems in other groups or leaves mismatched `skillId` attributes behind.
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
  const seen = new Set<string>();

  for (const miss of missingGems) {
    const key = `${miss.groupIndex ?? 0}:${miss.gemName.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const groupTag = miss.groupIndex !== undefined ? ` (SkillGroup#${miss.groupIndex})` : "";
    const note = `[pob2 extreme missing-gem] Gem '${miss.gemName}'${groupTag} is absent from local PoB2 engine data; preserved untouched in exported XML (suggested manual fallback: '${miss.fallbackPlaceholder}').`;
    outXml = appendNoteToBuildXml(outXml, note);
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
 * Writes `extreme-base.xml`, each tier's genuinely mutated `extreme-cand-<tier>.xml`,
 * `veto-ledger.json`, and `extreme-replay.log` with full credential/token redaction.
 */
export function writeExtremeArtifacts(params: {
  readonly outDir: string;
  readonly baseXml: string;
  readonly shadowXml: string;
  readonly tiers: readonly ExtremeTierResult[];
  readonly tierXmlByTier: ReadonlyMap<ExtremeTierName, string>;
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

  // extreme-base.xml MUST stay a faithful baseline snapshot: never rewrite any nameSpec!
  const safeBaseXml = redactSecretsForXml(params.baseXml);
  const baseXmlPath = path.join(resolvedOutDir, "extreme-base.xml");
  fs.writeFileSync(baseXmlPath, safeBaseXml, "utf8");

  const candidateXmlPaths: Record<string, string> = {};
  const tiersWithPaths: ExtremeTierResult[] = [];
  const allPlaceholders: ExtremeExportPlaceholder[] = [];
  const seenPlaceholderKeys = new Set<string>();

  for (const tier of params.tiers) {
    const candPath = path.join(resolvedOutDir, `extreme-cand-${tier.tier}.xml`);
    const rawTierXml = params.tierXmlByTier.get(tier.tier) ?? params.shadowXml;
    const tierMapped = applyExportGemPlaceholders(rawTierXml, params.missingGems);
    for (const ph of tierMapped.placeholders) {
      const k = `${ph.groupIndex ?? 0}:${ph.originalGemName.toLowerCase()}`;
      if (!seenPlaceholderKeys.has(k)) {
        seenPlaceholderKeys.add(k);
        allPlaceholders.push(ph);
      }
    }
    const summaryNote = `[pob2 extreme ${tier.tier}] selected=${tier.selectedCandidates.map((c) => c.label).join("; ") || "none"} | stackedDps=${tier.stackedDeltaDpsPct}% | stackedEhp=${tier.stackedDeltaEhpPct}% | hardFloorsMet=${String(tier.hardFloorsMet)}`;
    const tierXml = redactSecretsForXml(appendNoteToBuildXml(tierMapped.xml, summaryNote));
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
    exportPlaceholders: allPlaceholders,
    tiersWithPaths,
  };
}

function shortSha256(hash: string): string {
  return hash.slice(0, 12);
}

/**
 * Format bilingual Markdown Pareto report with the two-tier xQc Mode (Beta) banner.
 */
export function formatExtremeMarkdownReport(output: ExtremeOutput): string {
  const bl = output.baseline;
  const lifeUnresPart =
    bl.lifeUnreserved !== undefined && Math.abs(bl.lifeUnreserved - bl.life) >= 1
      ? ` (unres \`${bl.lifeUnreserved}\`)`
      : "";
  const manaUnresPart =
    bl.manaUnreserved !== undefined && Math.abs(bl.manaUnreserved - bl.mana) >= 1
      ? ` (unres \`${bl.manaUnreserved}\`)`
      : "";
  const isMomOrMana =
    (bl.mindOverMatterPct ?? 0) > 0 ||
    (bl.mana >= 1500 && bl.mana >= Math.max(bl.life, bl.energyShield) * 1.5);
  const momParts: string[] = [];
  if (bl.mindOverMatterPct !== undefined && bl.mindOverMatterPct > 0) {
    momParts.push(`MoM \`${bl.mindOverMatterPct}%\``);
  }
  if (isMomOrMana && bl.manaRegenRecovery !== undefined) {
    momParts.push(`ManaRegen \`${bl.manaRegenRecovery}/s\``);
  }
  if (isMomOrMana && bl.manaRecoup !== undefined && bl.manaRecoup > 0) {
    momParts.push(`ManaRecoup \`${bl.manaRecoup}%\``);
  }
  const momSuffix = momParts.length > 0 ? ` | ${momParts.join(" | ")}` : "";
  const lines: string[] = [
    `> **[BETA · xQc Mode]** ${output.experimentalWarning}`,
    `> **【xQc 模式 · 公测】** ${output.experimentalWarningZh}`,
    "",
    `# PoE2 Extreme Optimization Report (\`--target ${output.targetSlot}\`, profile=\`${output.profile}\`)`,
    "",
    `- **Baseline**: Lv${bl.level} ${bl.className} (${bl.ascendClassName || "Unascended"}) | DPS \`${bl.dps}\` | EHP \`${bl.ehp}\` | Life \`${bl.life}\`${lifeUnresPart} | ES \`${bl.energyShield}\` | Mana \`${bl.mana}\`${manaUnresPart}${momSuffix} | Unreserved Spirit \`${bl.spiritUnreserved}\` | HardFloorsMet=\`${String(bl.hardFloorsMet)}\``,
    ...(output.baseline.mainSocketGroupCalibrated === true &&
    output.baseline.originalMainSocketGroup !== undefined &&
    output.baseline.selectedMainSocketGroup !== undefined
      ? [
          `- **Main Skill Calibration**: \`SkillGroup#${output.baseline.originalMainSocketGroup}${output.baseline.originalMainSkillName ? ` (${output.baseline.originalMainSkillName})` : ""} -> SkillGroup#${output.baseline.selectedMainSocketGroup}${output.baseline.selectedMainSkillName ? ` (${output.baseline.selectedMainSkillName})` : ""}\` (\`extreme-base.xml\` aligned for side-by-side GUI comparison; source slot unmodified)`,
        ]
      : []),
    `- **Red-Text Gate**: state=\`${output.gate.state ?? "CLEAR"}\`, coreCount=\`${output.gate.coreCount}\`, gateKey=\`${output.gate.gateKey ?? "none"}\``,
    `- **Source Integrity (I1)**: unmodified=\`${String(output.hygiene.sourceUnmodified)}\` (SHA-256 \`${shortSha256(output.hygiene.sourceSha256Before)}\`)`,
    `- **Trigger / Frequency Model**: kind=\`${output.triggerModel.kind}\`, skill=\`${output.triggerModel.skillName}\`, rawDPS=\`${output.triggerModel.rawPanelDps}\`, modeledRealDPS=\`${output.triggerModel.modeledRealDps}\`${output.triggerModel.durationSec !== undefined ? `, duration=\`${output.triggerModel.durationSec}s\`` : ""}${output.triggerModel.cdrPct !== undefined ? `, cdr=\`${output.triggerModel.cdrPct}%\`` : ""}, cappedByMinUseTime=\`${String(output.triggerModel.cappedByMinUseTime)}\``,
    `- **Convergence**: rounds=\`${output.convergence.roundsExecuted}/${output.convergence.maxRounds}\`, elapsed=\`${output.convergence.elapsedSeconds}s/${output.convergence.maxSeconds}s\`, reason=\`${output.convergence.stoppedReason}\``,
  ];

  if (output.shadowConfigs.length > 0) {
    lines.push("", "## Shadow Configs (Native PoB2 Config Only, Zero Custom Mods)");
    for (const sc of output.shadowConfigs) {
      const pairs = Object.entries(sc.configOverrides)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(", ");
      lines.push(
        `- **${sc.name}** (applied=\`${String(sc.applied)}\`, \`${pairs}\`): ${sc.reason}`,
      );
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
        if (c.feelTradeoff !== undefined) {
          lines.push(
            `  - Feel Tradeoff (\`${c.feelTradeoff.dimension}\`, recommended=\`${c.feelTradeoff.recommendedProfile}\`): ${c.feelTradeoff.summary}`,
          );
        }
        if (c.tradeLink !== undefined) {
          lines.push(
            `  - 0-API Securable Trade Link (\`${c.tradeLink.realm}\` / \`${c.tradeLink.league}\`): ${c.tradeLink.url}`,
          );
        }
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

  if (output.protectedSlotsSkipped !== undefined && output.protectedSlotsSkipped.length > 0) {
    lines.push("", `## Protected Slots Skipped (${output.protectedSlotsSkipped.length})`);
    for (const sk of output.protectedSlotsSkipped) {
      lines.push(`- **${sk.slot}** (\`${sk.itemName}\`): ${sk.reasons.join(", ")}`);
    }
  }

  if (output.applied !== undefined) {
    lines.push(
      "",
      "## Apply Result",
      output.applied !== null
        ? `- Applied tier \`${output.applied.tier}\` to slot \`${output.applied.slot}\` (SHA-256 \`${shortSha256(output.applied.sha256)}\`; run \`pob2 undo\` to revert).`
        : "- `--apply` did not modify the source slot (no surviving tier upgrades met apply criteria).",
    );
  }

  if (output.tierExports !== undefined && output.tierExports.length > 0) {
    lines.push("", "## Tier Exports");
    for (const exp of output.tierExports) {
      const parts: string[] = [];
      if (exp.codePath !== undefined) parts.push(`code=\`${exp.codePath}\``);
      else if (exp.code !== undefined) parts.push(`code=(\`${exp.code.length} chars\`)`);
      else if (exp.codeBytes !== undefined) parts.push(`code=(\`${exp.codeBytes} B\`)`);
      if (exp.buildPath !== undefined) parts.push(`build=\`${exp.buildPath}\``);
      else if (exp.buildFilename !== undefined) parts.push(`build=\`${exp.buildFilename}\``);
      if (exp.poe2dbUrl !== undefined) parts.push(`poe2db=${exp.poe2dbUrl}`);
      lines.push(`- **${exp.tier}**: ${parts.join(" | ")}`);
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
