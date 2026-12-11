// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";

export type PrimaryDamageType = "physical" | "fire" | "cold" | "lightning" | "chaos";

export interface Poe2BuildProfile {
  readonly isEsPrimary: boolean;
  readonly isCi: boolean;
  readonly isEvasionPrimary: boolean;
  readonly isArmourPrimary: boolean;
  readonly isBlockBuild: boolean;
  readonly isAttack: boolean;
  readonly isSpell: boolean;
  readonly isMinion: boolean;
  readonly isCrit: boolean;
  readonly isDot: boolean;
  readonly primaryDamageType: PrimaryDamageType;
}

export interface Poe2ProxyJewelTemplate {
  readonly proxyBenchmark: true;
  readonly jewelBase: "Sapphire" | "Emerald" | "Ruby" | "Hybrid";
  readonly summary: string;
  readonly modLines: readonly string[];
}

export interface BuildProfileHintInput {
  readonly baseStats: Readonly<Record<string, number>>;
  readonly skillHints?:
    | {
        readonly isAttack?: boolean | undefined;
        readonly isSpell?: boolean | undefined;
        readonly isMinion?: boolean | undefined;
        readonly isCrit?: boolean | undefined;
        readonly isDot?: boolean | undefined;
        readonly primaryDamageType?: PrimaryDamageType | undefined;
      }
    | undefined;
}

function readNum(stats: Readonly<Record<string, number>>, key: string): number {
  const v = ownValue(stats, key);
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function inferPoe2BuildProfile(input: BuildProfileHintInput): Poe2BuildProfile {
  const s = input.baseStats;
  const life = readNum(s, "Life");
  const es = readNum(s, "EnergyShield");
  const armour = readNum(s, "Armour");
  const evasion = readNum(s, "Evasion");
  const block = readNum(s, "EffectiveBlockChance") || readNum(s, "BlockChance");
  const totalDps = readNum(s, "TotalDPS") || readNum(s, "CombinedDPS");
  const dotDps = readNum(s, "TotalDotDPS");

  const isCi = life <= 1 && es > 0;
  const isEsPrimary = isCi || (es >= life * 0.8 && es >= 500);
  const isEvasionPrimary = !isEsPrimary && evasion >= armour && evasion >= 400;
  const isArmourPrimary = !isEsPrimary && !isEvasionPrimary && armour >= 400;
  const isBlockBuild = block >= 20;

  const hints = input.skillHints ?? {};
  const isMinion = hints.isMinion === true;
  const isDot = hints.isDot ?? (totalDps > 0 && dotDps / totalDps >= 0.45);
  const isAttack = hints.isAttack ?? !hints.isSpell;
  const isSpell = hints.isSpell === true && !isAttack;
  const isCrit = hints.isCrit ?? !isDot;
  const primaryDamageType: PrimaryDamageType = hints.primaryDamageType ?? "physical";

  return {
    isEsPrimary,
    isCi,
    isEvasionPrimary,
    isArmourPrimary,
    isBlockBuild,
    isAttack,
    isSpell,
    isMinion,
    isCrit,
    isDot,
    primaryDamageType,
  };
}

/**
 * Build a 3-4 mod PoE2 Rare Jewel `[Proxy Benchmark]` template whose mod lines come
 * verbatim from PoB2 `Data/ModJewel.lua` (mid-high roll within real PoE2 ranges) so every
 * line parses and calculates in PoB2 with zero unparsed red lines.
 */
export function buildPoe2ProxyJewelTemplate(profile: Poe2BuildProfile): Poe2ProxyJewelTemplate {
  const modLines: string[] = [];
  const labels: string[] = [];
  let defenseBase: "Sapphire" | "Emerald" | "Ruby";

  // 1. Defense prefix (100% real PoE2 jewel mod lines — note PoE2 has no % max Life on rare jewels).
  if (profile.isEsPrimary || profile.isCi) {
    defenseBase = "Sapphire";
    modLines.push("15% increased maximum Energy Shield");
    labels.push("15% ES");
  } else if (profile.isEvasionPrimary) {
    defenseBase = "Emerald";
    modLines.push("15% increased Evasion Rating");
    labels.push("15% Evasion");
  } else if (profile.isArmourPrimary || profile.isBlockBuild) {
    defenseBase = "Ruby";
    modLines.push("15% increased Armour");
    labels.push("15% Armour");
  } else {
    defenseBase = profile.isSpell || profile.isMinion ? "Sapphire" : "Emerald";
    if (defenseBase === "Sapphire") {
      modLines.push("15% increased maximum Energy Shield");
      labels.push("15% ES");
    } else {
      modLines.push("15% increased Evasion Rating");
      labels.push("15% Evasion");
    }
  }

  let offenseFamily: "int" | "dex_str" | "any";
  // 2. Offense prefixes/suffixes matched to build archetype (verbatim Data/ModJewel.lua text).
  if (profile.isMinion) {
    offenseFamily = "int";
    modLines.push("Minions deal 12% increased Damage");
    modLines.push("Minions have 3% increased Attack and Cast Speed");
    labels.push("12% Minion Dmg", "3% Minion Spd");
    if (profile.isCrit) {
      modLines.push("Minions have 20% increased Critical Damage Bonus");
      labels.push("20% Minion Crit Bonus");
    } else {
      modLines.push("Minions have 12% increased maximum Life");
      labels.push("12% Minion Life");
    }
  } else if (profile.isDot && !profile.isCrit) {
    offenseFamily = "any";
    modLines.push("12% increased Magnitude of Ailments you inflict");
    modLines.push("Damaging Ailments deal damage 5% faster");
    labels.push("12% Ailment Mag", "5% Faster Ailments");
    switch (profile.primaryDamageType) {
      case "fire":
        modLines.push("12% increased Fire Damage");
        labels.push("12% Fire Dmg");
        break;
      case "cold":
        modLines.push("12% increased Cold Damage");
        labels.push("12% Cold Dmg");
        break;
      case "lightning":
        modLines.push("12% increased Lightning Damage");
        labels.push("12% Light Dmg");
        break;
      case "chaos":
        modLines.push("10% increased Chaos Damage");
        labels.push("10% Chaos Dmg");
        break;
      default:
        modLines.push("12% increased Global Physical Damage");
        labels.push("12% Phys Dmg");
        break;
    }
  } else if (profile.isAttack && !profile.isSpell) {
    offenseFamily = "dex_str";
    modLines.push("12% increased Attack Damage");
    modLines.push("3% increased Attack Speed");
    labels.push("12% Attack Dmg", "3% IAS");
    if (profile.isCrit) {
      modLines.push("16% increased Critical Damage Bonus for Attack Damage");
      labels.push("16% Attack Crit Bonus");
    } else if (
      profile.primaryDamageType === "fire" ||
      profile.primaryDamageType === "cold" ||
      profile.primaryDamageType === "lightning"
    ) {
      modLines.push("12% increased Elemental Damage");
      labels.push("12% Ele Dmg");
    } else {
      modLines.push("12% increased Global Physical Damage");
      labels.push("12% Phys Dmg");
    }
  } else {
    offenseFamily = "int";
    modLines.push("12% increased Spell Damage");
    modLines.push("3% increased Cast Speed");
    labels.push("12% Spell Dmg", "3% Cast Spd");
    if (profile.isCrit) {
      modLines.push("16% increased Critical Spell Damage Bonus");
      labels.push("16% Spell Crit Bonus");
    } else if (profile.primaryDamageType === "chaos") {
      modLines.push("10% increased Chaos Damage");
      labels.push("10% Chaos Dmg");
    } else {
      modLines.push("12% increased Elemental Damage");
      labels.push("12% Ele Dmg");
    }
  }

  const isHybridPool =
    (offenseFamily === "int" && defenseBase !== "Sapphire") ||
    (offenseFamily === "dex_str" && defenseBase === "Sapphire");
  const jewelBase: Poe2ProxyJewelTemplate["jewelBase"] = isHybridPool ? "Hybrid" : defenseBase;
  const baseLabel =
    jewelBase === "Hybrid" ? `Rare Jewel (${defenseBase}/hybrid mod pool)` : `Rare ${jewelBase}`;

  return {
    proxyBenchmark: true,
    jewelBase,
    summary: `[Proxy Benchmark] 4-mod ${baseLabel} (${labels.join(" + ")})`,
    modLines,
  };
}
