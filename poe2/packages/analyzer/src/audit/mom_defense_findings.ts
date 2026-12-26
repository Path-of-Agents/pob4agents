// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr } from "@pob4agents/core";
import type { DiagnoseFinding, UnsupportedModsAudit } from "@pob4agents/schema";
import { readFiniteNumber } from "../worker_adapter.js";

const SPLIT_MOM_KEYS = [
  ["physicalMindOverMatter", "PhysicalMindOverMatter", "Physical"],
  ["fireMindOverMatter", "FireMindOverMatter", "Fire"],
  ["coldMindOverMatter", "ColdMindOverMatter", "Cold"],
  ["lightningMindOverMatter", "LightningMindOverMatter", "Lightning"],
  ["chaosMindOverMatter", "ChaosMindOverMatter", "Chaos"],
] as const;

function readMomProfile(esCi: Readonly<Record<string, unknown>>): {
  readonly shared: number;
  readonly chaos: number;
  readonly maxPct: number;
  readonly splitLabels: readonly string[];
} {
  const shared = Math.max(0, Math.min(100, readFiniteNumber(esCi, "sharedMindOverMatter", 0)));
  let chaos = shared;
  let maxPct = Math.max(
    shared,
    Math.min(100, readFiniteNumber(esCi, "effectiveMindOverMatter", 0)),
  );
  const splitLabels: string[] = [];
  for (const [camelKey, pascalKey, label] of SPLIT_MOM_KEYS) {
    const addon = Math.max(
      readFiniteNumber(esCi, camelKey, 0),
      readFiniteNumber(esCi, pascalKey, 0),
    );
    if (addon > 0) {
      const eff = Math.min(100, shared + addon);
      if (eff > maxPct) {
        maxPct = eff;
      }
      if (label === "Chaos" && eff > chaos) {
        chaos = eff;
      }
      splitLabels.push(`${label} ${Math.round(eff)}%`);
    }
  }
  return { shared, chaos, maxPct, splitLabels };
}

/**
 * Evaluate CI stun/freeze lock risk and Non-CI Chaos 2x ES / Poison bypass warnings,
 * accounting for PoE2 Mind over Matter (`sharedMindOverMatter` + per-damage-type
 * `*MindOverMatter` + `manaUnreserved`) so 100% MoM / 100% Chaos MoM builds do not
 * trigger false-positive "Poison bypasses ES directly to Life" alarms.
 */
export function appendEsChaosCiFinding(
  esCi: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
): void {
  if (readBooleanOr(esCi, "ciStunFreezeLockRisk", false)) {
    findings.push({
      category: "ci_1life_stun_freeze_lock",
      severity: "critical",
      message:
        "Chaos Inoculation (1 Life) without ES-based Stun/Freeze threshold or immunity exposes the character to permanent stun/freeze locks.",
      details: esCi,
    });
    return;
  }
  if (!readBooleanOr(esCi, "chaosDoubleEsDamage", false)) {
    return;
  }
  const energyShield = readFiniteNumber(esCi, "energyShield", 0);
  const life = readFiniteNumber(esCi, "life", 0);
  const lifeUnreserved = readFiniteNumber(esCi, "lifeUnreserved", life);
  const manaUnreserved = readFiniteNumber(esCi, "manaUnreserved", 0);
  const mom = readMomProfile(esCi);
  const chaosMomPct = mom.chaos;
  const momLabel =
    chaosMomPct <= mom.shared
      ? `${Math.round(chaosMomPct)}% MoM`
      : `${Math.round(chaosMomPct)}% Chaos MoM`;

  if (chaosMomPct >= 100 && manaUnreserved > 0) {
    const momPool = manaUnreserved + Math.max(0, lifeUnreserved);
    const isNegligibleResidualEs = energyShield < 100 || energyShield < momPool * 0.05;
    if (isNegligibleResidualEs) {
      return;
    }
    findings.push({
      category: "chaos_2x_es_and_poison_bypass",
      severity: "advisory",
      message: `Non-CI Energy Shield (${energyShield.toFixed(0)} ES / ${manaUnreserved.toFixed(0)} unreserved Mana, ${momLabel}) takes 2x Chaos damage to ES; Poison/Bleed bypass ES into Mana first before Life (effective MoM pool ${momPool.toFixed(0)} = ${manaUnreserved.toFixed(0)} Mana + ${lifeUnreserved.toFixed(0)} unreserved Life).`,
      details: esCi,
    });
    return;
  }

  if (chaosMomPct > 0 && manaUnreserved > 0) {
    const momEffectivePool =
      Math.max(0, lifeUnreserved) + manaUnreserved * Math.min(1, chaosMomPct / 100);
    const referencePool = Math.max(life, momEffectivePool);
    const isNegligibleEs =
      energyShield < 100 || (referencePool > 0 && energyShield < referencePool * 0.05);
    if (!isNegligibleEs) {
      findings.push({
        category: "chaos_2x_es_and_poison_bypass",
        severity: "warning",
        message: `Non-CI Energy Shield (${energyShield.toFixed(0)} ES / ${life.toFixed(0)} Life, ${momLabel} with ${manaUnreserved.toFixed(0)} unreserved Mana) takes 2x Chaos damage to ES; Poison bypasses ES with ${Math.round(chaosMomPct)}% absorbed by Mana before Life.`,
        details: esCi,
      });
    }
    return;
  }

  const isNegligibleEs = energyShield < 100 || (life > 0 && energyShield < life * 0.05);
  if (!isNegligibleEs) {
    findings.push({
      category: "chaos_2x_es_and_poison_bypass",
      severity: "warning",
      message: `Non-CI Energy Shield (${energyShield.toFixed(0)} ES / ${life.toFixed(0)} Life) takes 2x Chaos damage to ES and Poison bypasses ES directly to Life.`,
      details: esCi,
    });
  }
}

/**
 * Emit an explicit R-06 defense advisory whenever Mind over Matter (shared or per-damage-type)
 * is active alongside significant Mana regeneration, Mana recoup, or unmapped defensive skills
 * (e.g. Guard / Ward / Mana Remnants overflow) so downstream optimization never cuts real
 * defensive layers or strips flat ES/Mana prefixes based solely on static panel TotalEHP.
 */
export function buildMomStaticEhpBlindspotFinding(
  esCi: Readonly<Record<string, unknown>> | undefined,
  unsupportedMods: UnsupportedModsAudit,
): DiagnoseFinding | null {
  if (esCi === undefined) {
    return null;
  }
  const mom = readMomProfile(esCi);
  const momPct = mom.maxPct;
  if (momPct <= 0) {
    return null;
  }
  const manaUnreserved = readFiniteNumber(esCi, "manaUnreserved", 0);
  const life = readFiniteNumber(esCi, "life", 0);
  const lifeUnreserved = readFiniteNumber(esCi, "lifeUnreserved", life);
  const manaRegen = readFiniteNumber(esCi, "manaRegenRecovery", 0);
  const manaRecoup = readFiniteNumber(esCi, "manaRecoup", 0);

  const allRedEntries = [...unsupportedMods.coreSuspects, ...unsupportedMods.impactful];
  const unmappedDefenseNames = allRedEntries
    .filter((e) => e.line.includes("unmapped_defensive_stat"))
    .map((e) => e.sourceName);

  const hasSignificantSustain = manaRegen >= 50 || manaRecoup >= 8;
  if (!hasSignificantSustain && unmappedDefenseNames.length === 0) {
    return null;
  }

  const sustainParts: string[] = [];
  if (manaRegen > 0) {
    sustainParts.push(`回蓝 ${manaRegen.toFixed(1)}/s`);
  }
  if (manaRecoup > 0) {
    sustainParts.push(`魔力吸纳 ${manaRecoup.toFixed(0)}%`);
  }
  if (unmappedDefenseNames.length > 0) {
    sustainParts.push(`未映射防御技能(${unmappedDefenseNames.join(", ")})`);
  }
  const momDesc =
    mom.shared >= momPct
      ? `${Math.round(momPct)}%`
      : mom.splitLabels.length > 0
        ? mom.splitLabels.join(", ")
        : `${Math.round(momPct)}%`;

  return {
    category: "mom_static_ehp_blindspot",
    severity: "warning",
    code: "POE2-MOM-EHP-BLINDSPOT-R06",
    message: `MoM (${momDesc}) 面板静态 TotalEHP 仅计单次裸蓝血池（${manaUnreserved.toFixed(0)} 未保留蓝 + ${lifeUnreserved.toFixed(0)} 未保留血），未计入持续回蓝、魔力吸纳、魔力残片溢出与未映射护卫技能（${sustainParts.join(" / ")}）；严禁仅凭面板 EHP 建议砍掉护卫或拆胸甲平盾换未保留血。`,
    details: {
      sharedMindOverMatter: mom.shared,
      effectiveMindOverMatter: momPct,
      ...(mom.splitLabels.length > 0 ? { splitMindOverMatter: mom.splitLabels } : {}),
      manaUnreserved,
      lifeUnreserved,
      manaRegenRecovery: manaRegen,
      manaRecoup,
      unmappedDefensiveSkills: unmappedDefenseNames,
    },
  };
}
