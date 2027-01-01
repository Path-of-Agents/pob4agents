// SPDX-License-Identifier: GPL-3.0-only

import type { ResOverrideScanResult } from "@pob4agents/build-import/pure";
import { readBooleanOr, readOptionalBoolean, readStringOr } from "@pob4agents/core";
import type { DiagnoseFinding, ResistanceAudit, UnsupportedModsAudit } from "@pob4agents/schema";
import {
  classifySpiritOverloadContext,
  parseEngineSpiritReservations,
  type WeaponSetSpiritSnapshot,
} from "@pob4agents/solvers";
import type { BuildSummaryResult } from "../inspect.js";
import {
  readFiniteNumber,
  readInteger,
  readOptionalRecord,
  readRecord,
  readRecordArray,
} from "../worker_adapter.js";
import { appendEnemyResistAndInversionFindings } from "./enemy_resist_audit.js";
import type { HerbalismSynergyNote } from "./flask_synergy.js";
import type { CampaignQuestRewardsAudit, LineageSupportAudit } from "./l2_quest_lineage.js";
import type { IncursionLimbsAudit, ManaSustainabilityAudit } from "./mana_limbs.js";
import {
  appendEsChaosCiFinding,
  buildMomStaticEhpBlindspotFinding,
} from "./mom_defense_findings.js";
import type { QualityBreakpointsAudit } from "./quality_breakpoints.js";
import {
  buildCampaignQuestRewardsFinding,
  buildExpeditionLogbookBoonsFinding,
  type CampaignQuestFindingContext,
} from "./quest_rewards.js";
import { buildRedTextSummaryFinding } from "./red_text_rules.js";
import {
  classifyWeaponSetSwapFinding,
  type DirtyConfigAudit,
  type PaddingEhpSupportWarning,
} from "./rules.js";
import {
  type EquippedItemBaseAuditInput,
  runAndAppendUniqueOnlyBaseAudit,
} from "./unique_only_base_audit.js";

const ATTR_REQ_WARNING_RE =
  /do not meet the (?:Strength|Dexterity|Intelligence|attribute) requirement/i;

export function isWeGameImportedNotes(notesText: string | undefined): boolean {
  if (notesText === undefined || notesText.length === 0) {
    return false;
  }
  return (
    notesText.includes("WeGame PoE2 CN Import") ||
    notesText.includes("WeGame does not export skill weapon-set bindings")
  );
}

export function annotateWs2MetAttributeWarnings(
  summary: BuildSummaryResult,
  weaponSetSwapAudit: Readonly<Record<string, unknown>>,
): BuildSummaryResult {
  if (summary.warnings.length === 0) {
    return summary;
  }
  const ws2Populated = readBooleanOr(weaponSetSwapAudit, "ws2Populated", false);
  const ws2 = readOptionalRecord(weaponSetSwapAudit, "ws2");
  const ws2Met =
    ws2Populated && ws2 !== undefined && readBooleanOr(ws2, "hasAttrDeficit", true) === false;
  if (!ws2Met) {
    return summary;
  }
  let changed = false;
  const nextWarnings = summary.warnings.map((w) => {
    if (ATTR_REQ_WARNING_RE.test(w) && !w.includes("WS2")) {
      changed = true;
      return `${w}（副手 WS2 达标，切套后可正常使用）`;
    }
    return w;
  });
  return changed ? { ...summary, warnings: nextWarnings } : summary;
}

function readWeaponSetSpiritSnapshots(
  wsSwap: Readonly<Record<string, unknown>>,
): WeaponSetSpiritSnapshot[] {
  const out: WeaponSetSpiritSnapshot[] = [];
  for (const [key, wsNum, popKey] of [
    ["ws1", 1, "ws1Populated"],
    ["ws2", 2, "ws2Populated"],
    ["ws3", 3, "ws3Populated"],
  ] as const) {
    const rec = readOptionalRecord(wsSwap, key);
    if (rec === undefined) {
      continue;
    }
    const spiritTotal = readFiniteNumber(rec, "spirit", Number.NaN);
    if (!Number.isFinite(spiritTotal)) {
      continue;
    }
    const populated = readBooleanOr(rec, "populated", readBooleanOr(wsSwap, popKey, wsNum === 1));
    const spiritUnreserved = readFiniteNumber(rec, "spiritUnreserved", Number.NaN);
    out.push({
      weaponSet: wsNum,
      populated,
      spiritTotal,
      ...(Number.isFinite(spiritUnreserved) ? { spiritUnreserved } : {}),
    });
  }
  return out;
}

function buildSpiritOverloadedFinding(
  sp: Readonly<Record<string, unknown>>,
  wsSwap: Readonly<Record<string, unknown>>,
): DiagnoseFinding {
  const classified = classifySpiritOverloadContext({
    spiritTotal: readFiniteNumber(sp, "total", 0),
    spiritUnreserved: readFiniteNumber(sp, "unreserved", 0),
    reservations: parseEngineSpiritReservations(sp.reservations),
    ws2Populated: readBooleanOr(wsSwap, "ws2Populated", false),
    ws2TreeConfigured: readBooleanOr(wsSwap, "ws2TreeConfigured", false),
    ws3Populated: readBooleanOr(wsSwap, "ws3Populated", false),
    ws3TreeConfigured: readBooleanOr(wsSwap, "ws3TreeConfigured", false),
    weaponSetSnapshots: readWeaponSetSpiritSnapshots(wsSwap),
  });
  return {
    category: "spirit_overloaded",
    severity: classified.severity,
    message: classified.message,
    details: {
      ...sp,
      ws2Populated: classified.ws2Populated,
      ...(classified.ws2TreeConfigured ? { ws2TreeConfigured: true } : {}),
      ...(classified.ws3Populated ? { ws3Populated: true } : {}),
      ...(classified.ws3TreeConfigured ? { ws3TreeConfigured: true } : {}),
      duplicateFreeGroups: classified.duplicateFreeGroups,
      ...(classified.duplicateFreeGroups.length > 0
        ? {
            totalRecoverableSpirit: classified.totalRecoverableSpirit,
            unreservedAfterDedup: classified.unreservedAfterDedup,
          }
        : {}),
      ...(classified.allWeaponSetReservedSpirit !== undefined
        ? {
            allWeaponSetReservedSpirit: classified.allWeaponSetReservedSpirit,
            allWeaponSetSkills: classified.allWeaponSetSkills,
          }
        : {}),
      ...(classified.overloadedWeaponSets !== undefined
        ? { overloadedWeaponSets: classified.overloadedWeaponSets }
        : {}),
      classification: classified.classification,
    },
  };
}

function appendDehydrationDeltaFinding(
  dehydration: Readonly<Record<string, unknown>>,
  currentPrimaryDps: number,
  findings: DiagnoseFinding[],
): void {
  const dpsRatio = readFiniteNumber(dehydration, "dpsInflationRatio", 0);
  const ehpRatio = readFiniteNumber(dehydration, "ehpInflationRatio", 0);
  if (dpsRatio < 1.5 && ehpRatio < 1.5) {
    return;
  }
  const scenarios = readRecord(dehydration, "scenarios");
  const asLoadedSc = readOptionalRecord(scenarios, "asLoaded");
  const sameEnemySc = readOptionalRecord(scenarios, "SameEnemySustained");
  const rawSc = asLoadedSc ?? readRecord(scenarios, "Raw");
  const pinSc = readRecord(scenarios, "PinnacleSustained");
  const rawDps = readFiniteNumber(rawSc, "dps", 0);
  const sameEnemyDps = readFiniteNumber(sameEnemySc ?? {}, "dps", 0);
  const pinDps = readFiniteNumber(pinSc, "dps", 0);
  const rawEhp = readFiniteNumber(rawSc, "totalEhp", 0);
  const sameEnemyEhp = readFiniteNumber(sameEnemySc ?? {}, "totalEhp", 0);
  const pinEhp = readFiniteNumber(pinSc, "totalEhp", 0);
  const condDpsRatio = readFiniteNumber(dehydration, "conditionDependencyDpsRatio", 0);
  const condEhpRatio = readFiniteNumber(dehydration, "conditionDependencyEhpRatio", 0);
  const scenDpsRatio = readFiniteNumber(dehydration, "scenarioDeltaDpsRatio", 0);
  const scenEhpRatio = readFiniteNumber(dehydration, "scenarioDeltaEhpRatio", 0);
  const dpsPart =
    rawDps > 0 && pinDps > 0
      ? `DPS ${rawDps.toFixed(0)} -> PinnacleSustained ${pinDps.toFixed(0)} (${dpsRatio}x)`
      : `DPS ${dpsRatio}x`;
  const ehpPart =
    rawEhp > 0 && pinEhp > 0
      ? `EHP ${rawEhp.toFixed(0)} -> PinnacleSustained ${pinEhp.toFixed(0)} (${ehpRatio}x)`
      : `EHP ${ehpRatio}x`;
  const sliceParts: string[] = [];
  if (condDpsRatio > 0 || condEhpRatio > 0) {
    sliceParts.push(
      `条件依赖/Condition: ${condDpsRatio > 0 ? `${condDpsRatio}x DPS` : "n/a"}, ${condEhpRatio > 0 ? `${condEhpRatio}x EHP` : "n/a"}`,
    );
  }
  if (scenDpsRatio > 0 || scenEhpRatio > 0) {
    sliceParts.push(
      `场景差/Scenario: ${scenDpsRatio > 0 ? `${scenDpsRatio}x DPS` : "n/a"}, ${scenEhpRatio > 0 ? `${scenEhpRatio}x EHP` : "n/a"}`,
    );
  }
  const sliceNote = sliceParts.length > 0 ? ` [${sliceParts.join(" | ")}]` : "";
  const headlineMatchesPin =
    pinDps > 0 && currentPrimaryDps > 0 && Math.abs(currentPrimaryDps - pinDps) / pinDps <= 0.02;
  const baselineNote = headlineMatchesPin
    ? `; current headline CombinedDPS (${currentPrimaryDps.toFixed(0)}) is ALREADY PinnacleSustained (do not divide again).`
    : pinDps > 0
      ? `; use PinnacleSustained (${pinDps.toFixed(0)}) as Pinnacle Boss baseline.`
      : ".";
  findings.push({
    category: "panel_inflation",
    severity: "warning",
    message: `Panel delta vs PinnacleSustained (${dpsPart}; ${ehpPart})${sliceNote}${baselineNote}`,
    details: {
      dpsInflationRatio: dpsRatio,
      ehpInflationRatio: ehpRatio,
      ...(condDpsRatio > 0 ? { conditionDependencyDpsRatio: condDpsRatio } : {}),
      ...(condEhpRatio > 0 ? { conditionDependencyEhpRatio: condEhpRatio } : {}),
      ...(scenDpsRatio > 0 ? { scenarioDeltaDpsRatio: scenDpsRatio } : {}),
      ...(scenEhpRatio > 0 ? { scenarioDeltaEhpRatio: scenEhpRatio } : {}),
      ...(rawDps > 0 ? { rawDps, pinnacleSustainedDps: pinDps } : {}),
      ...(sameEnemyDps > 0 ? { sameEnemySustainedDps: sameEnemyDps } : {}),
      ...(rawEhp > 0 ? { rawEhp, pinnacleSustainedEhp: pinEhp } : {}),
      ...(sameEnemyEhp > 0 ? { sameEnemySustainedEhp: sameEnemyEhp } : {}),
      headlineAlreadyPinnacleSustained: headlineMatchesPin,
    },
  });
}

export function appendCoreProbeFindings(
  probe: Readonly<Record<string, unknown>>,
  dehydration: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
  currentPrimaryDps = 0,
  evadeChance = 0,
  hasFoxIdolFromRedText = false,
  isWeGameImport = false,
  qualityBreakpoints?: QualityBreakpointsAudit,
): void {
  const conv = readRecord(probe, "conversion");
  for (const dm of readRecordArray(conv, "deadMods")) {
    const src = readStringOr(dm, "sourceDamageType", "Unknown");
    const inc = readFiniteNumber(dm, "wastedIncPct", 0);
    const more = readFiniteNumber(dm, "wastedMorePct", 0);
    findings.push({
      category: "conversion_dead_mod",
      severity: "warning",
      message: `100%-converted \`${src}\` has 0% dead source-type modifiers (+${inc.toFixed(0)}% inc / +${more.toFixed(0)}% more) due to PoE2 two-step terminal conversion.`,
      details: dm,
    });
  }

  const arm = readRecord(probe, "armour");
  const ladder = readRecordArray(arm, "physicalLadder");
  const armourVal = readFiniteNumber(arm, "armour", 0);
  if (armourVal > 0 && ladder.length >= 4) {
    const m1k = readFiniteNumber(ladder[0] ?? {}, "mitigationPct", 0);
    const m20k = readFiniteNumber(ladder[ladder.length - 1] ?? {}, "mitigationPct", 0);
    if (m1k - m20k >= 25.0) {
      findings.push({
        category: "armour_big_hit_dropoff",
        severity: "warning",
        message: `Armour (${armourVal.toFixed(0)}, ArmourRatio=10) mitigates ${m1k.toFixed(1)}% of a 1k hit but drops to ${m20k.toFixed(1)}% against a 20k slam.`,
        details: {
          armour: armourVal,
          mitigation1kPct: m1k,
          mitigation20kPct: m20k,
          hasElementalArmour: readBooleanOr(arm, "hasElementalArmour", false),
        },
      });
    }
  }

  const defl = readRecord(probe, "deflection");
  if (readBooleanOr(defl, "isIllusionRisk", false)) {
    const ch = readFiniteNumber(defl, "chance", 0);
    const cap = readFiniteNumber(defl, "chanceCap", 95);
    const tehp = readFiniteNumber(defl, "totalEhp", 0);
    const rPhys = readFiniteNumber(defl, "rawPhysMaxHit", 0);
    const rEle = readFiniteNumber(defl, "rawEleMinMaxHit", 0);
    const evade = Math.max(evadeChance, readFiniteNumber(defl, "evadeChance", 0));
    const message =
      evade > 0
        ? `Avoidance/Deflection (Evade ${evade.toFixed(0)}%, Deflection ${ch.toFixed(0)}% / ${cap.toFixed(0)}% cap) inflate expected TotalEHP (${tehp.toFixed(0)}), while raw un-evaded/un-deflected MaxHit is ${rPhys.toFixed(0)} Phys / ${rEle.toFixed(0)} Ele.`
        : `Deflection (${ch.toFixed(0)}% / ${cap.toFixed(0)}% cap) inflates expected TotalEHP (${tehp.toFixed(0)}), but raw un-deflected MaxHit is ${rPhys.toFixed(0)} Phys / ${rEle.toFixed(0)} Ele.`;
    findings.push({
      category: "deflection_ehp_illusion",
      severity: "warning",
      message,
      details: evade > 0 ? { ...defl, evadeChance: evade } : defl,
    });
  }

  const blk = readRecord(probe, "block");
  const blkOver = readFiniteNumber(blk, "overcap", 0);
  if (blkOver > 0) {
    const maxCap = readFiniteNumber(blk, "maxCap", 50);
    findings.push({
      category: "block_cap_overcap",
      severity: "advisory",
      message: `Block Chance exceeds PoE2 ${maxCap.toFixed(0)}% cap by +${blkOver.toFixed(1)}%.`,
      details: blk,
    });
  }

  const xbow = readOptionalRecord(probe, "crossbow");
  if (xbow !== undefined && readFiniteNumber(xbow, "reloadDpsLossPct", 0) >= 10) {
    const effRt = readFiniteNumber(xbow, "effectiveReloadTime", 0);
    const lossPct = readFiniteNumber(xbow, "reloadDpsLossPct", 0);
    const fireRate = readFiniteNumber(xbow, "firingRate", 0);
    const cycleRate = readFiniteNumber(xbow, "effectiveCycleRate", 0);
    const ratePart =
      fireRate > 0 && cycleRate > 0
        ? `, firingRate=${fireRate.toFixed(2)}/s -> effectiveCycleRate=${cycleRate.toFixed(2)}/s`
        : "";
    findings.push({
      category: "crossbow_reload_cycle",
      severity: "advisory",
      message: `Crossbow reload cycle (EffectiveReloadTime=${effRt.toFixed(2)}s${ratePart}) reduces sustained DPS rate by ${lossPct.toFixed(1)}% vs burst firing rate; headline CombinedDPS already includes reload cycle (do not multiply again).`,
      details: xbow,
    });
  }

  appendEsChaosCiFinding(readRecord(probe, "esChaosCi"), findings);

  const sp = readRecord(probe, "spirit");
  const wsSwap = readRecord(probe, "weaponSetSwapAudit");
  if (readBooleanOr(sp, "overloaded", false)) {
    findings.push(buildSpiritOverloadedFinding(sp, wsSwap));
  }

  const wsFinding = classifyWeaponSetSwapFinding(wsSwap, { isWeGameImport });
  if (wsFinding !== null) {
    findings.push({
      category: wsFinding.category,
      severity: wsFinding.severity,
      message: wsFinding.message,
      details: wsFinding.details,
    });
  }

  const bonded = readRecord(probe, "bondedRunes");
  const affectedItems = readRecordArray(bonded, "affectedItems");
  const affCnt = readInteger(bonded, "affectedItemCount", affectedItems.length);
  const canUseBonded = readOptionalBoolean(bonded, "canUseBonded");
  const hasFoxIdol = readBooleanOr(bonded, "hasFoxIdol", false) || hasFoxIdolFromRedText;
  const bondedAsc = readStringOr(bonded, "ascendClassName") || "None";
  const isShaman =
    readBooleanOr(bonded, "isShaman", false) || bondedAsc.trim().toLowerCase() === "shaman";
  if (affCnt > 0 && canUseBonded === false && (isShaman || hasFoxIdol)) {
    const slots = affectedItems.map((it) => readStringOr(it, "slot")).filter((s) => s.length > 0);
    findings.push({
      category: "inactive_bonded_runes",
      severity: "warning",
      message: `Build (${bondedAsc}) lacks Shaman's 'Wisdom of the Maji' (CanUseBondedModifiers); only the extra \`Bonded:\` bonus lines on ${affCnt} item(s) (${slots.join(", ")}) are inactive — each rune's primary modifiers still apply.`,
      details: { ascendClassName: bondedAsc, affectedSlots: slots },
    });
  }

  const cb = readRecord(probe, "charmBloat");
  if (readBooleanOr(cb, "hasForUtopia", false) || readBooleanOr(cb, "conditionUsingCharm", false)) {
    findings.push({
      category: "charm_for_utopia_bloat",
      severity: "warning",
      message:
        "Detected `For Utopia` / conditional Charm active config inflating EHP; stripped in PinnacleSustained.",
      details: cb,
    });
  }

  appendDehydrationDeltaFinding(dehydration, currentPrimaryDps, findings);

  appendEnemyResistAndInversionFindings(probe, dehydration, findings, qualityBreakpoints);
}

export function appendExtensionFindings(
  resAudit: ResistanceAudit,
  resOverride: ResOverrideScanResult,
  dirtyConfig: DirtyConfigAudit,
  paddingSupports: readonly PaddingEhpSupportWarning[],
  unsupportedMods: UnsupportedModsAudit,
  questRewards: CampaignQuestRewardsAudit,
  lineage: LineageSupportAudit,
  manaAudit: ManaSustainabilityAudit,
  limbsAudit: IncursionLimbsAudit,
  findings: DiagnoseFinding[],
  herbalismSynergies: readonly HerbalismSynergyNote[] = [],
  buildContext: CampaignQuestFindingContext = {},
  patch10MigrationFindings: readonly DiagnoseFinding[] = [],
  esChaosCi?: Readonly<Record<string, unknown>>,
): void {
  for (const iss of resAudit.issues) {
    findings.push({
      category: "resistance_audit",
      severity: iss.severity,
      code: iss.code,
      message: iss.message,
      details: { element: iss.element, final: iss.final, cap: iss.cap },
    });
  }
  for (const warnText of resOverride.warnings) {
    findings.push({
      category: "resistance_override_line",
      severity: "warning",
      code: "res_override_line",
      message: warnText,
      details: {
        affectedElements: resOverride.affectedElements,
        affectedSlots: resOverride.affectedSlots,
      },
    });
  }
  for (const entry of dirtyConfig.dirtyEntries) {
    findings.push({
      category: "dirty_config_attribution",
      severity: entry.reason === "hidden_varctrl_dirty" ? "warning" : "advisory",
      code: entry.reason,
      message: entry.message,
      details: { varName: entry.varName, isShown: entry.isShown },
    });
  }
  for (const pad of paddingSupports) {
    findings.push({
      category: "padding_ehp_support",
      severity: "warning",
      code: pad.supportId,
      message: `Support \`${pad.gemName}\` in group #${pad.groupIndex} (${pad.groupLabel}) pads conditional EHP: ${pad.caveat}`,
      details: { supportId: pad.supportId, mechanism: pad.mechanism },
    });
  }
  for (const syn of herbalismSynergies) {
    const lessNote =
      syn.lessRecoveryPct !== undefined
        ? `${syn.lessRecoveryPct}% less Life Flask Recovery`
        : "% less Life Flask Recovery";
    findings.push({
      category: "constant_life_flask_synergy",
      severity: "info",
      code: "herbalism_constant_life_flask",
      message: `Support \`${syn.gemName}\` in group #${syn.groupIndex} (${syn.groupLabel}) synergizes with \`${syn.sourceItemName}\`'s constant Non-Unique Life Flask effect (\`${syn.flaskName}\`) to provide sustained life recovery (exempted from padding_ehp_support); note that \`${syn.sourceItemName}\`'s \`${lessNote}\` is not modeled by PoB2.`,
      details: {
        gemName: syn.gemName,
        groupIndex: syn.groupIndex,
        sourceItemName: syn.sourceItemName,
        flaskName: syn.flaskName,
        ...(syn.lessRecoveryPct !== undefined ? { lessRecoveryPct: syn.lessRecoveryPct } : {}),
      },
    });
  }
  const redTextFinding = buildRedTextSummaryFinding(unsupportedMods);
  if (redTextFinding !== null) {
    findings.push(redTextFinding);
  }
  const momBlindspotFinding = buildMomStaticEhpBlindspotFinding(esChaosCi, unsupportedMods);
  if (momBlindspotFinding !== null) {
    findings.push(momBlindspotFinding);
  }
  const questFinding = buildCampaignQuestRewardsFinding(questRewards, buildContext);
  if (questFinding !== null) {
    findings.push(questFinding);
  }
  const logbookFinding = buildExpeditionLogbookBoonsFinding(questRewards);
  if (logbookFinding !== null) {
    findings.push(logbookFinding);
  }
  for (const conflict of lineage.conflicts) {
    findings.push({
      category: conflict.kind,
      severity: conflict.severity,
      message: conflict.message,
      details: { gemName: conflict.gemName, groups: conflict.groups },
    });
  }
  if (manaAudit.currentOomFinding !== undefined) {
    const cur = manaAudit.currentOomFinding;
    findings.push({
      category: "mana_oom_level_redline",
      severity:
        cur.status === "cannot_cast" || cur.status === "critical_oom" ? "critical" : "warning",
      message: cur.message,
      details: {
        firstOomLevelDelta: 0,
        maxSustainableLevelDelta: manaAudit.maxSustainableLevelDelta,
        timeToOomSec: cur.timeToOomSec,
        netDrainPerSec: cur.netDrainPerSec,
        status: cur.status,
      },
    });
  } else if (manaAudit.firstOomLevelDelta !== null && manaAudit.firstOomLevelDelta <= 3) {
    findings.push({
      category: "mana_oom_level_redline",
      severity: manaAudit.firstOomLevelDelta === 1 ? "warning" : "advisory",
      message: `Main skill \`${manaAudit.skillName}\` hits OOM redline at +${manaAudit.firstOomLevelDelta} gem level (max sustainable delta: +${manaAudit.maxSustainableLevelDelta}).`,
      details: {
        firstOomLevelDelta: manaAudit.firstOomLevelDelta,
        maxSustainableLevelDelta: manaAudit.maxSustainableLevelDelta,
      },
    });
  }
  if (limbsAudit.hasEquippedLimbs && limbsAudit.lostOnDeathWarning !== null) {
    findings.push({
      category: "incursion_limb_lost_on_death",
      severity: limbsAudit.attrBrickOnDeath.length > 0 ? "critical" : "warning",
      message: limbsAudit.lostOnDeathWarning,
      details: {
        dpsDependencyPct: limbsAudit.dpsDependencyPct,
        ehpDependencyPct: limbsAudit.ehpDependencyPct,
        resistsDropOnDeath: limbsAudit.resistsDropOnDeath,
        attrBrickOnDeath: limbsAudit.attrBrickOnDeath,
      },
    });
  }
  for (const mig of patch10MigrationFindings) {
    findings.push(mig);
  }
}

export function collectDeepAuditWarnings(
  resOverride: ResOverrideScanResult,
  redTextRun: { readonly probeOk: boolean; readonly cookbookWarnings: readonly string[] },
  incursionLimbs: IncursionLimbsAudit,
  findings?: DiagnoseFinding[],
  equippedItems?: readonly EquippedItemBaseAuditInput[],
): string[] {
  const warnings = [...resOverride.warnings, ...redTextRun.cookbookWarnings];
  if (!redTextRun.probeOk) {
    warnings.push(
      "[red-text-probe-degraded] red_text_probe failed; red-text gate cache skipped for this call.",
    );
  }
  if (incursionLimbs.lostOnDeathWarning !== null) {
    warnings.push(incursionLimbs.lostOnDeathWarning);
  }
  if (findings !== undefined && equippedItems !== undefined) {
    warnings.push(...runAndAppendUniqueOnlyBaseAudit(findings, equippedItems));
  }
  return warnings;
}
