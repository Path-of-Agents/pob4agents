// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr, readOptionalBoolean, readStringOr } from "@pob4agents/core";
import type { ResOverrideScanResult } from "@pob4agents/importers/pure";
import type { DiagnoseFinding, ResistanceAudit, UnsupportedModsAudit } from "@pob4agents/schema";
import {
  detectDuplicateFreeSpiritGroups,
  parseEngineSpiritReservations,
} from "@pob4agents/solvers";
import type { BuildSummaryResult } from "../inspect.js";
import {
  readFiniteNumber,
  readInteger,
  readOptionalRecord,
  readRecord,
  readRecordArray,
} from "../worker_adapter.js";
import type { HerbalismSynergyNote } from "./flask_synergy.js";
import type { CampaignQuestRewardsAudit, LineageSupportAudit } from "./l2_quest_lineage.js";
import type { IncursionLimbsAudit, ManaSustainabilityAudit } from "./mana_limbs.js";
import { buildRedTextSummaryFinding } from "./red_text_rules.js";
import {
  classifyWeaponSetSwapFinding,
  type DirtyConfigAudit,
  type PaddingEhpSupportWarning,
} from "./rules.js";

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

function formatWhatIfTargetSlot(rawTarget: string | undefined): string {
  const trimmed = rawTarget?.trim() ?? "";
  return trimmed.length > 0 && /^[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : "main";
}

function buildCampaignSpiritQuestGuidance(
  questRewards: CampaignQuestRewardsAudit,
  context: {
    readonly isWeGameImport?: boolean | undefined;
    readonly charLevel?: number | undefined;
    readonly target?: string | undefined;
  },
): { readonly note: string; readonly command: string; readonly keys: readonly string[] } | null {
  if (questRewards.missingSpiritTotal <= 0) {
    return null;
  }
  const isWeGame = context.isWeGameImport === true;
  const charLevel = context.charLevel;
  const isEndgame = charLevel !== undefined && charLevel >= 65;
  if (!isWeGame && !isEndgame) {
    return null;
  }
  const spiritKeys = questRewards.missedRewards
    .filter((r) => r.category === "spirit" && r.kind === "boolean")
    .map((r) => r.key);
  if (spiritKeys.length === 0) {
    return null;
  }
  const configVars: Record<string, true> = {};
  for (const key of spiritKeys) {
    configVars[key] = true;
  }
  const targetSlot = formatWhatIfTargetSlot(context.target);
  const command = `pob2 what-if apply --target ${targetSlot} --spec '${JSON.stringify({ configVars })}' --apply`;
  const sourceLead = isWeGame
    ? "WeGame 导入未导出主线任务奖励"
    : `终局角色（Lv${charLevel}）未勾选主线精魂奖励`;
  const note = ` （${sourceLead}：上述 +${questRewards.missingSpiritTotal} 精魂均为无分支必得项，其余含分支选择的任务奖励不会静默代填。可一键补齐精魂任务：\`${command}\`）`;
  return { note, command, keys: spiritKeys };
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

function buildSpiritOverloadedFinding(
  sp: Readonly<Record<string, unknown>>,
  wsSwap: Readonly<Record<string, unknown>>,
): DiagnoseFinding {
  const unreserved = readFiniteNumber(sp, "unreserved", 0);
  const total = readFiniteNumber(sp, "total", 0);
  const ws2Populated = readBooleanOr(wsSwap, "ws2Populated", false);
  const ws2TreeConfigured = readBooleanOr(wsSwap, "ws2TreeConfigured", false);
  const reservations = parseEngineSpiritReservations(sp.reservations);
  const duplicateFreeGroups = detectDuplicateFreeSpiritGroups(reservations, unreserved);
  const totalRecoverableSpirit = duplicateFreeGroups.reduce(
    (acc, dup) => acc + dup.recoverableSpirit,
    0,
  );
  const unreservedAfterDedup = unreserved + totalRecoverableSpirit;
  const dupSummary = duplicateFreeGroups
    .map((dup) => {
      const slotTag = dup.freeSourceSlot !== undefined ? ` [${dup.freeSourceSlot}]` : "";
      return `delete manual Group #${dup.manualGroupIndex} ${dup.skillName} (duplicates item-granted Group #${dup.freeGroupIndex}${slotTag}, recovers ${dup.recoverableSpirit} Spirit)`;
    })
    .join("; ");
  const afterText =
    unreservedAfterDedup >= 0
      ? `+${unreservedAfterDedup.toFixed(0)}`
      : unreservedAfterDedup.toFixed(0);

  if (duplicateFreeGroups.length > 0 && ws2Populated) {
    const resolvedNote =
      unreservedAfterDedup >= 0
        ? `removing duplicate group(s) restores Spirit to ${afterText} (legal)`
        : `removing duplicate group(s) leaves ${afterText} unreserved`;
    return {
      category: "spirit_overloaded",
      severity: "warning",
      message: `Spirit shows negative (${unreserved.toFixed(0)} unreserved / ${total.toFixed(0)} total). Duplicate free item-granted skill(s) detected: ${dupSummary} (${resolvedNote}). Also note Weapon Set 2 is populated: PoB2 does not yet toggle generic persistent Spirit skills separately per WS1/WS2, so imports often stack both sets' auras into a false-positive negative Spirit balance — confirm active auras per weapon set with the user before treating any remaining deficit as a hard overload.`,
      details: {
        ...sp,
        ws2Populated: true,
        duplicateFreeGroups,
        totalRecoverableSpirit,
        unreservedAfterDedup,
        classification: "duplicate_and_dual_weapon_set",
      },
    };
  }

  if (duplicateFreeGroups.length > 0) {
    const resolvedByDedup = unreservedAfterDedup >= 0;
    return {
      category: "spirit_overloaded",
      severity: resolvedByDedup ? "warning" : "critical",
      message: resolvedByDedup
        ? `Spirit appears overloaded (${unreserved.toFixed(0)} unreserved / ${total.toFixed(0)} total), caused by duplicate manual + item-granted free skill(s): ${dupSummary}; deleting the manual duplicate(s) restores unreserved Spirit to ${afterText} (legal).`
        : `Spirit is overloaded (${unreserved.toFixed(0)} unreserved / ${total.toFixed(0)} total). Duplicate manual + item-granted free skill(s) detected: ${dupSummary}; deleting them recovers ${totalRecoverableSpirit} Spirit (to ${afterText}), leaving a remaining deficit.`,
      details: {
        ...sp,
        ws2Populated: false,
        duplicateFreeGroups,
        totalRecoverableSpirit,
        unreservedAfterDedup,
        classification: resolvedByDedup ? "duplicate_free_resolves" : "duplicate_free_partial",
      },
    };
  }

  if (ws2Populated) {
    return {
      category: "spirit_overloaded",
      severity: "warning",
      message: `Spirit shows negative (${unreserved.toFixed(0)} unreserved / ${total.toFixed(0)} total) on a dual-weapon-set build (ws2Populated=true). PoB2 does not yet support toggling generic persistent Spirit skills separately for WS1 vs WS2, so imported builds often stack both sets' auras into a false-positive negative Spirit balance — confirm with the user which auras are enabled on each weapon set before declaring Spirit truly overloaded.`,
      details: {
        ...sp,
        ws2Populated: true,
        duplicateFreeGroups: [],
        classification: "dual_weapon_set_possible_false_positive",
      },
    };
  }

  const ws2TreeNote = ws2TreeConfigured
    ? " (WS2 passive tree nodes are allocated, but no Swap weapon or WS2-exclusive skill is equipped, so overload severity is not downgraded.)"
    : "";
  return {
    category: "spirit_overloaded",
    severity: "critical",
    message: `Spirit is overloaded (${unreserved.toFixed(0)} unreserved / ${total.toFixed(0)} total).${ws2TreeNote}`,
    details: {
      ...sp,
      ws2Populated: false,
      ...(ws2TreeConfigured ? { ws2TreeConfigured: true } : {}),
      duplicateFreeGroups: [],
      classification: "overloaded",
    },
  };
}

export function appendCoreProbeFindings(
  probe: Readonly<Record<string, unknown>>,
  dehydration: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
  currentPrimaryDps = 0,
  evadeChance = 0,
  hasFoxIdolFromRedText = false,
  isWeGameImport = false,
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

  const esCi = readRecord(probe, "esChaosCi");
  if (readBooleanOr(esCi, "ciStunFreezeLockRisk", false)) {
    findings.push({
      category: "ci_1life_stun_freeze_lock",
      severity: "critical",
      message:
        "Chaos Inoculation (1 Life) without ES-based Stun/Freeze threshold or immunity exposes the character to permanent stun/freeze locks.",
      details: esCi,
    });
  } else if (readBooleanOr(esCi, "chaosDoubleEsDamage", false)) {
    findings.push({
      category: "chaos_2x_es_and_poison_bypass",
      severity: "warning",
      message: `Non-CI Energy Shield (${readFiniteNumber(esCi, "energyShield", 0).toFixed(0)} ES / ${readFiniteNumber(esCi, "life", 0).toFixed(0)} Life) takes 2x Chaos damage to ES and Poison bypasses ES directly to Life.`,
      details: esCi,
    });
  }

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

  const dpsRatio = readFiniteNumber(dehydration, "dpsInflationRatio", 0);
  const ehpRatio = readFiniteNumber(dehydration, "ehpInflationRatio", 0);
  if (dpsRatio >= 1.5 || ehpRatio >= 1.5) {
    const scenarios = readRecord(dehydration, "scenarios");
    const rawSc = readRecord(scenarios, "Raw");
    const pinSc = readRecord(scenarios, "PinnacleSustained");
    const rawDps = readFiniteNumber(rawSc, "dps", 0);
    const pinDps = readFiniteNumber(pinSc, "dps", 0);
    const rawEhp = readFiniteNumber(rawSc, "totalEhp", 0);
    const pinEhp = readFiniteNumber(pinSc, "totalEhp", 0);
    const dpsPart =
      rawDps > 0 && pinDps > 0
        ? `DPS Raw ${rawDps.toFixed(0)} -> PinnacleSustained ${pinDps.toFixed(0)} (${dpsRatio}x)`
        : `DPS ${dpsRatio}x`;
    const ehpPart =
      rawEhp > 0 && pinEhp > 0
        ? `EHP Raw ${rawEhp.toFixed(0)} -> PinnacleSustained ${pinEhp.toFixed(0)} (${ehpRatio}x)`
        : `EHP ${ehpRatio}x`;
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
      message: `Raw panel is inflated vs PinnacleSustained (${dpsPart}; ${ehpPart})${baselineNote}`,
      details: {
        dpsInflationRatio: dpsRatio,
        ehpInflationRatio: ehpRatio,
        ...(rawDps > 0 ? { rawDps, pinnacleSustainedDps: pinDps } : {}),
        ...(rawEhp > 0 ? { rawEhp, pinnacleSustainedEhp: pinEhp } : {}),
        headlineAlreadyPinnacleSustained: headlineMatchesPin,
      },
    });
  }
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
  buildContext: {
    readonly isWeGameImport?: boolean | undefined;
    readonly charLevel?: number | undefined;
    readonly target?: string | undefined;
  } = {},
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
  if (questRewards.missedRewards.length > 0) {
    const spiritGuidance = buildCampaignSpiritQuestGuidance(questRewards, buildContext);
    findings.push({
      category: "missing_campaign_quest_rewards",
      severity: questRewards.missingSpiritTotal > 0 ? "warning" : "advisory",
      message: `Missed ${questRewards.missedRewards.length} permanent campaign quest reward(s) (${questRewards.missingSpiritTotal} Spirit, ${questRewards.missingSkillPointsTotal} skill pts).${spiritGuidance?.note ?? ""}`,
      details: {
        source: questRewards.source,
        missedKeys: questRewards.missedRewards.map((r) => r.key),
        missingSpiritTotal: questRewards.missingSpiritTotal,
        missingResists: questRewards.missingResists,
        ...(spiritGuidance !== null
          ? {
              missingSpiritKeys: spiritGuidance.keys,
              spiritQuestCommand: spiritGuidance.command,
            }
          : {}),
        ...(buildContext.isWeGameImport === true ? { isWeGameImport: true } : {}),
        ...(buildContext.charLevel !== undefined ? { charLevel: buildContext.charLevel } : {}),
      },
    });
  }
  for (const conflict of lineage.conflicts) {
    findings.push({
      category: conflict.kind,
      severity: conflict.severity,
      message: conflict.message,
      details: { gemName: conflict.gemName, groups: conflict.groups },
    });
  }
  if (manaAudit.firstOomLevelDelta !== null && manaAudit.firstOomLevelDelta <= 3) {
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
}
