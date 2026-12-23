// SPDX-License-Identifier: GPL-3.0-only
import type { ExtremeInGameCheck, ExtremeNonLinearOverlay } from "@pob4agents/schema";
import type { DiagnoseResult } from "../audit/deep_audit.js";
import { readFiniteNumber } from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";

/**
 * Collect R-06 non-linear / unsimulated mechanic overlays and NEEDS-IN-GAME-CHECK advisories
 * from Phase P0/P1 diagnostics, including unmapped defensive skill red cards and MoM static
 * TotalEHP blindspot disclosures.
 */
export function detectNonLinearOverlaysAndChecks(params: {
  readonly diagnose: DiagnoseResult;
  readonly p0: ExtremeP0Result;
  readonly primaryDps: number;
  readonly primarySkillName: string;
  readonly statsMap?: Readonly<Record<string, unknown>> | undefined;
}): {
  readonly overlays: readonly ExtremeNonLinearOverlay[];
  readonly checks: readonly ExtremeInGameCheck[];
  readonly hasLuckyAlready: boolean;
} {
  const overlays: ExtremeNonLinearOverlay[] = [];
  const checks: ExtremeInGameCheck[] = [];
  const xmlLow = params.p0.shadowXml.toLowerCase();
  const hasLuckyAlready =
    /\blucky\b/i.test(xmlLow) ||
    xmlLow.includes("esh's prowess") ||
    xmlLow.includes("lightning rod");

  if (xmlLow.includes("fulmination")) {
    overlays.push({
      mechanic: "Fulmination Affinity",
      source: "Pale Sovereign's Demand",
      status: "UNSIMULATED",
      reason:
        "PoB2 does not natively simulate Fulmination affinity stacks; excluded from panel edits (R-06).",
      directionHint: "Verify Lightning/Shock uptime in-game; never inject synthetic customMods.",
    });
  }
  if (xmlLow.includes("esh's prowess") || xmlLow.includes("lucky")) {
    overlays.push({
      mechanic: "Esh's Prowess × Lucky Damage",
      source: "Unique / Keystone",
      status: "NON_LINEAR",
      reason:
        "Double-Lucky rolls are non-additive and non-linear; treated as overlay rather than panel multiplier.",
      directionHint: "Avoid stacking redundant Lucky sources (enforced by G1_ILLUSION).",
    });
  }
  if (xmlLow.includes("crushing blows")) {
    overlays.push({
      mechanic: "Crushing Blows",
      source: "Ascendancy / Passive",
      status: "CONDITIONAL",
      reason: "Heavy Stun / Crushing Blows uptime depends on boss stun threshold.",
      directionHint: "Validate stun cadence against Pinnacle bosses in-game.",
    });
  }
  if (xmlLow.includes("agility")) {
    overlays.push({
      mechanic: "Agility",
      source: "Skill / Passive",
      status: "CONDITIONAL",
      reason: "Conditional movement/evasion buff uptime varies by encounter.",
      directionHint: "Verify average uptime in boss encounters.",
    });
  }

  const seenUnsim = new Set<string>();
  const allUnsimCandidates = [
    ...params.diagnose.audit.unsupportedMods.coreSuspects,
    ...params.diagnose.audit.unsupportedMods.impactful.filter((e) =>
      e.line.includes("unmapped_defensive_stat"),
    ),
  ];
  const unmappedDefenseNames: string[] = [];
  for (const suspect of allUnsimCandidates) {
    const key = `${suspect.sourceName.toLowerCase()}|${suspect.line.toLowerCase()}`;
    if (seenUnsim.has(key)) continue;
    seenUnsim.add(key);
    if (suspect.line.includes("unmapped_defensive_stat")) {
      unmappedDefenseNames.push(suspect.sourceName);
    }
    overlays.push({
      mechanic: suspect.sourceName,
      source: suspect.slot ?? suspect.sourceKind,
      status: "UNSIMULATED",
      reason: suspect.line,
      directionHint: suspect.impactSummary,
    });
    checks.push({
      id: `unsim:${suspect.sourceName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      category: "unsimulated_mechanic",
      target: suspect.slot ?? suspect.sourceName,
      reason: suspect.line,
      actionRequired: "Verify effective impact in-game; do not approximate via hidden customMods.",
    });
  }

  const esCi = params.diagnose.audit.esChaosCi;
  const momPct =
    readFiniteNumber(params.statsMap ?? {}, "sharedMindOverMatter", 0) ||
    readFiniteNumber(esCi, "sharedMindOverMatter", 0);
  const manaRegen =
    readFiniteNumber(params.statsMap ?? {}, "ManaRegenRecovery", 0) ||
    readFiniteNumber(esCi, "manaRegenRecovery", 0);
  const manaRecoup =
    readFiniteNumber(params.statsMap ?? {}, "ManaRecoup", 0) ||
    readFiniteNumber(esCi, "manaRecoup", 0);
  if (momPct > 0 && (manaRegen >= 50 || manaRecoup >= 8 || unmappedDefenseNames.length > 0)) {
    const extraDetail =
      unmappedDefenseNames.length > 0
        ? ` Unmapped defensive skills: ${unmappedDefenseNames.join(", ")}.`
        : "";
    overlays.push({
      mechanic: "MoM Static TotalEHP Blindspot",
      source: `Mind over Matter (${Math.round(momPct)}%)`,
      status: "UNSIMULATED",
      reason: `面板静态 TotalEHP 仅计单次裸蓝血池，未计入持续回蓝 (${manaRegen.toFixed(1)}/s)、魔力吸纳 (${manaRecoup.toFixed(0)}%)、魔力残片溢出与未映射护卫技能 (R-06)。${extraDetail}`,
      directionHint:
        "严禁仅凭面板 EHP 建议砍掉护卫或拆胸甲平盾换未保留血；优化评估必须同时核验 ManaUnreserved、ManaRegenRecovery 与未映射防御红牌。",
    });
  }

  if (params.primaryDps <= 0) {
    checks.push({
      id: "zero_dps_primary_skill",
      category: "zero_dps_skill",
      target: params.primarySkillName || "Primary Skill",
      reason:
        "Engine reports 0 DPS for primary skill (e.g., missing baseFlags or unsimulated trigger/interval skill).",
      actionRequired:
        "Confirm actual hit damage and proc cadence in-game before committing gear changes.",
    });
  }

  if (params.p0.parsed.hasUhtredsChalice && !params.p0.parsed.hasRunicWard) {
    checks.push({
      id: "sustain_uhtreds_chalice_no_ward",
      category: "sustain_check",
      target: "Uhtred's Chalice",
      reason:
        "Uhtred's Chalice equipped without Runic Ward; self life degen can create a lethal sustain timer.",
      actionRequired:
        "Confirm net positive life recovery in-game or pass --override-json '{\"sustainConfirmed\":true}'.",
    });
  }

  if (
    params.p0.parsed.blueflameConversionPct !== null &&
    params.p0.parsed.blueflameConversionPct < 100
  ) {
    checks.push({
      id: "blueflame_conversion_regression",
      category: "unsimulated_mechanic",
      target: "Blueflame Bracers",
      reason: `Equipped Blueflame conversion is ${params.p0.parsed.blueflameConversionPct}% (< 100%), leaving unconverted Cold/Lightning damage.`,
      actionRequired: "Verify intended partial conversion or upgrade to a 100% Blueflame roll.",
    });
  }

  for (const miss of params.p0.reportDraft.missingUniqueMetadata) {
    if (!miss.injected) {
      checks.push({
        id: `missing_meta:${miss.slot.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        category: "missing_metadata",
        target: `${miss.slot} (${miss.itemName})`,
        reason: miss.missingField,
        actionRequired:
          "Pass --inject-allocates '<slot>:<notable1>,<notable2>' to include missing notables.",
      });
    }
  }

  if (params.diagnose.audit.affinityAudit?.hasPaleSovereign === true) {
    checks.push({
      id: "affinity_zone_swap_bug",
      category: "zone_swap_bug",
      target: "Pale Sovereign's Demand",
      reason:
        "PoE2 1.0 zone transitions or weapon swaps can temporarily drop Affinity threshold buffs.",
      actionRequired: "Re-confirm active Affinity icon count after zone load / weapon swap.",
    });
  }

  return { overlays, checks, hasLuckyAlready };
}
