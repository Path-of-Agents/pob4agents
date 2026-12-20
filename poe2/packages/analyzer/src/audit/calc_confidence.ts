// SPDX-License-Identifier: GPL-3.0-only
/**
 * Aggregate calculation confidence (`high` / `medium` / `low`) and `partialCalc`
 * summary for `diagnose` / `runDeepAudit`.
 *
 * Pure aggregation over already-probed red-text, unsimulated skills, Squire Phase 1
 * state, and degraded probe warnings — zero extra engine RPCs and zero fake DPS estimates.
 */
import type {
  CalcConfidenceLevel,
  EngineDiagnostics,
  PartialCalcItem,
  PartialCalcItemKind,
  PartialCalcSummary,
  RedTextAffectedDimension,
  RedTextModEntry,
  SquireSummary,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import { hasEngineDiagnosticIssues, parseRunicWardDiagnostic } from "../inspect_slim.js";
import { readInteger, readOptionalRecord } from "../worker_adapter.js";

export type { CalcConfidenceLevel, PartialCalcItem, PartialCalcItemKind, PartialCalcSummary };

export interface CalcConfidenceResult {
  readonly calcConfidence: CalcConfidenceLevel;
  readonly partialCalc: PartialCalcSummary;
}

export interface CalcConfidenceInput {
  readonly unsupportedMods: UnsupportedModsAudit;
  readonly squire?: SquireSummary | undefined;
  readonly diag?: EngineDiagnostics | undefined;
  readonly warnings?: readonly string[] | undefined;
}

const MAX_PARTIAL_ITEMS = 12;
const DIMENSION_ORDER: readonly RedTextAffectedDimension[] = [
  "dps",
  "ehp",
  "sustain",
  "mechanics",
  "config_error",
];

function classifyEntryKind(entry: RedTextModEntry, isCore: boolean): PartialCalcItemKind {
  if (entry.kind === "unsimulated_mechanic" || entry.sourceKind === "skill_loop") {
    return "unsimulated_skill";
  }
  if (entry.kind === "untranslated_item") {
    return "untranslated_item";
  }
  if (entry.kind === "invalid_custom_mod") {
    return "invalid_custom_mod";
  }
  return isCore ? "core_red_text" : "impactful_red_text";
}

function toPartialCalcItem(entry: RedTextModEntry, isCore: boolean): PartialCalcItem {
  return {
    kind: classifyEntryKind(entry, isCore),
    sourceName: entry.sourceName,
    ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
    ...(entry.nodeId !== undefined ? { nodeId: entry.nodeId } : {}),
    affectedDimensions: entry.affectedDimensions,
    directionHint: entry.directionHint,
    summary: entry.impactSummary,
  };
}

function collectDegradedProbes(
  warnings: readonly string[] | undefined,
  diag: EngineDiagnostics | undefined,
): string[] {
  const out: string[] = [];
  if (warnings !== undefined) {
    for (const w of warnings) {
      if (w.includes("[red-text-probe-degraded]")) {
        out.push("red_text_probe");
      } else if (w.includes("[diagnose-degraded]")) {
        out.push("diagnose_probe");
      } else if (w.includes("[summary-degraded]")) {
        out.push("summary_probe");
      }
    }
  }
  if (diag !== undefined && hasEngineDiagnosticIssues(diag)) {
    const beforeLen = out.length;
    const shield = readOptionalRecord(diag, "mainOutputShield");
    if (
      shield !== undefined &&
      (shield.triggered === true ||
        shield.installed === false ||
        (typeof shield.status === "string" &&
          shield.status.length > 0 &&
          shield.status !== "healthy"))
    ) {
      out.push("main_output_shield");
    }
    const detector = readOptionalRecord(diag, "missingBaseDetector");
    if (
      detector !== undefined &&
      (detector.installed === false || readInteger(detector, "droppedCount", 0) > 0)
    ) {
      out.push("missing_base_detector");
    }
    const ward = parseRunicWardDiagnostic(diag.runicWardModel);
    if (ward !== undefined && (ward.status === "legacy" || ward.status === "unknown")) {
      out.push("runic_ward_model");
    }
    if (Array.isArray(diag.engineWarnings) && diag.engineWarnings.length > 0) {
      out.push("engine_warnings");
    }
    if (out.length === beforeLen) {
      out.push("engine_diagnostics");
    }
  }
  return [...new Set(out)];
}

function formatSquireUnsimulatedSummary(squire: SquireSummary): string {
  if (squire.equipmentStatus === "unavailable_from_source") {
    return "骑士侍从（Summon Squire）6 槽装备未随当前导入源带入，且 PoB2 尚未模拟其独立输出与承伤。";
  }
  if (squire.equipmentStatus === "empty_in_source") {
    return "骑士侍从（Summon Squire）在当前构筑中 6 槽装备均为空，且 PoB2 尚未模拟其独立输出与承伤。";
  }
  return "骑士侍从（Summon Squire）当前仅做静态体检，PoB2 尚未模拟其独立输出与承伤。";
}

export function computeCalcConfidence(input: CalcConfidenceInput): CalcConfidenceResult {
  const { unsupportedMods, squire, diag, warnings } = input;
  const coreEntries = unsupportedMods.coreSuspects;
  const impactfulEntries = unsupportedMods.impactful;
  const allRelevant = [...coreEntries, ...impactfulEntries];

  let unsimulatedSkillCount = 0;
  let untranslatedItemCount = 0;
  let invalidCustomModCount = 0;
  const dimSet = new Set<RedTextAffectedDimension>();

  for (const entry of allRelevant) {
    if (entry.kind === "unsimulated_mechanic" || entry.sourceKind === "skill_loop") {
      unsimulatedSkillCount += 1;
    } else if (entry.kind === "untranslated_item") {
      untranslatedItemCount += 1;
    } else if (entry.kind === "invalid_custom_mod") {
      invalidCustomModCount += 1;
    }
    for (const d of entry.affectedDimensions) {
      dimSet.add(d);
    }
  }

  const squireUnsimulated = squire !== undefined;
  if (squireUnsimulated) {
    dimSet.add("dps");
    dimSet.add("mechanics");
  }
  const degradedProbes = collectDegradedProbes(warnings, diag);

  const items: PartialCalcItem[] = [];
  for (const entry of coreEntries) {
    if (items.length < MAX_PARTIAL_ITEMS) {
      items.push(toPartialCalcItem(entry, true));
    }
  }
  for (const entry of impactfulEntries) {
    if (items.length < MAX_PARTIAL_ITEMS) {
      items.push(toPartialCalcItem(entry, false));
    }
  }
  if (squire !== undefined && items.length < MAX_PARTIAL_ITEMS) {
    items.push({
      kind: "squire_unsimulated",
      sourceName: "Summon Squire",
      affectedDimensions: ["dps", "mechanics"],
      directionHint: "likely_understated",
      summary: formatSquireUnsimulatedSummary(squire),
    });
  }
  for (const probeName of degradedProbes) {
    if (items.length < MAX_PARTIAL_ITEMS) {
      items.push({
        kind: "probe_degraded",
        sourceName: probeName,
        affectedDimensions: ["mechanics"],
        directionHint: "uncertain",
        summary: `探针 ${probeName} 降级，部分未解析机制可能漏检。`,
      });
    }
  }

  let calcConfidence: CalcConfidenceLevel;
  if (
    coreEntries.length > 0 ||
    unsimulatedSkillCount > 0 ||
    squireUnsimulated ||
    degradedProbes.length > 0 ||
    impactfulEntries.length >= 4
  ) {
    calcConfidence = "low";
  } else if (
    impactfulEntries.length > 0 ||
    untranslatedItemCount > 0 ||
    invalidCustomModCount > 0
  ) {
    calcConfidence = "medium";
  } else {
    calcConfidence = "high";
  }

  const affectedDimensions = DIMENSION_ORDER.filter((d) => dimSet.has(d));
  const isPartial = calcConfidence !== "high";
  const reason =
    calcConfidence === "high"
      ? "未检出核心红字、未模拟技能或探针降级，PoB2 面板计算完整度高。"
      : calcConfidence === "medium"
        ? `检出 ${impactfulEntries.length} 项非核心未解析/异常词条（涉及 ${affectedDimensions.join("/") || "机制"}），面板存在局部偏差。`
        : `存在 ${coreEntries.length} 项核心红字/盲区、${unsimulatedSkillCount} 项未模拟机制${squireUnsimulated ? "（含骑士侍从）" : ""}${degradedProbes.length > 0 ? `、${degradedProbes.length} 项探针降级` : ""}，PoB2 面板仅为部分计算结果。`;

  return {
    calcConfidence,
    partialCalc: {
      isPartial,
      coreBlindspotCount: coreEntries.length,
      impactfulBlindspotCount: impactfulEntries.length,
      unsimulatedSkillCount,
      untranslatedItemCount,
      invalidCustomModCount,
      squireUnsimulated,
      degradedProbes,
      affectedDimensions,
      items,
      reason,
    },
  };
}
