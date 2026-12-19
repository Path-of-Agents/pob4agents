// SPDX-License-Identifier: GPL-3.0-only
import type { GuardrailScope } from "./matcher.js";

export interface FalseFriendRule {
  readonly ruleId: string;
  readonly scopes: readonly GuardrailScope[];
  readonly sourceRef: string;
  readonly category: "false_friend" | "legacy_patch";
  readonly patchVersion?: string;
  readonly enWords?: readonly string[];
  readonly zhPhrases?: readonly string[];
  readonly enExact?: readonly string[];
  readonly zhExact?: readonly string[];
  readonly excludeEnRe?: RegExp;
  readonly excludeZhCompounds?: readonly string[];
  readonly summary: string;
  readonly poe1Behavior: string;
  readonly poe2Behavior: string;
}

export interface VersionDriftBlockRule {
  readonly ruleId: string;
  readonly patchVersion: string;
  readonly scopes: readonly GuardrailScope[];
  readonly sourceRef: string;
  readonly enWords?: readonly string[];
  readonly zhPhrases?: readonly string[];
  readonly error: string;
  readonly remediation: string;
  readonly equivalentCommand?: string;
}

export interface ZhCollisionAdvisory {
  readonly ruleId: string;
  readonly scopes: readonly GuardrailScope[];
  readonly zhPhrases: readonly string[];
  readonly excludeZhCompounds?: readonly string[];
  readonly canonicalTerm: string;
  readonly sourceRef: string;
  readonly summary: string;
  readonly poe1Behavior: string;
  readonly poe2Behavior: string;
}

export const VERSION_DRIFT_BLOCKS_POE2: readonly VersionDriftBlockRule[] = [
  {
    ruleId: "POE2_REMOVED_HOMOGENISING_OMENS",
    patchVersion: "0.4.0",
    scopes: ["data_query", "stat_query", "item_raw", "command"],
    sourceRef: "PoE2 Patch 0.4.0 Notes; weights_overrides.json",
    enWords: [
      "omen of homogenising exaltation",
      "omen of homogenizing exaltation",
      "omen of homogenising coronation",
      "omen of homogenizing coronation",
    ],
    zhPhrases: ["同质化崇高预兆", "同质化富豪预兆", "同质化预兆"],
    error: "Omen of Homogenising Exaltation & Coronation were removed in PoE2 Patch 0.4.0.",
    remediation:
      "Use Greater/Perfect Exalt + Sinistral/Dextral Exaltation, Perfect Essences/Alloys (max 1 Crafted), or Abyssal Desecration.",
    equivalentCommand: "pob2 craft plan --base <base> --want <mod>",
  },
  {
    ruleId: "POE2_REMOVED_RECOMBINATOR",
    patchVersion: "0.5.0",
    scopes: ["data_query", "stat_query", "item_raw", "command"],
    sourceRef: "PoE2 Patch 0.5.0 Notes; weights_overrides.json",
    enWords: ["recombinator", "omen of recombination"],
    zhPhrases: ["重组器", "重组预兆", "重組器"],
    error: "Recombinators and Omen of Recombination were phased out in PoE2 Patch 0.5.0.",
    remediation:
      "Use 4-mod Fracturing Orb checkpoints + Verisium Alloys / Perfect Essences (max 1 Crafted) + Abyssal Desecration.",
    equivalentCommand: "pob2 craft plan --base <base> --want <mod>",
  },
] as const;

export const SAME_NAME_FALSE_FRIENDS_POE2: readonly FalseFriendRule[] = [
  {
    ruleId: "FF_CHARGES_ZERO_PASSIVE_BONUS",
    scopes: ["config_var", "calc_query", "stat_query", "data_query"],
    sourceRef: "PoE2/Modules/CalcSetup.lua",
    category: "false_friend",
    enWords: [
      "endurance charge",
      "endurance charges",
      "frenzy charge",
      "frenzy charges",
      "power charge",
      "power charges",
    ],
    zhPhrases: ["耐力球", "红球", "狂怒球", "绿球", "暴击球", "蓝球"],
    summary:
      "In PoE2, Endurance/Frenzy/Power Charges grant ZERO inherent passive stats per charge.",
    poe1Behavior: "4% DR per Endurance; 4% more dmg/speed per Frenzy; +50% Crit per Power.",
    poe2Behavior: "0% passive DR/Damage/Crit (CalcSetup.lua only sets base Max=3).",
  },
  {
    ruleId: "FF_DAMAGE_CONVERSION_POST_ONLY",
    scopes: ["calc_query", "stat_query", "data_query"],
    sourceRef: "PoE2/Modules/CalcOffence.lua; RePoE keywords.min.json[Conversion]",
    category: "false_friend",
    enWords: ["damage conversion", "converted to", "convert to", "avatar of fire"],
    zhPhrases: ["伤害转化", "转化为闪电", "转化为冰霜", "转化为火焰", "转化为混沌", "火之化身"],
    summary:
      "PoE2 Damage Conversion is 2-step (Skill -> Gear/Tree) and scales ONLY with the FINAL damage type's global % increased/% more.",
    poe1Behavior: "Converted damage scales with both source and target % increased.",
    poe2Behavior:
      "Pre-conversion global % increased Physical contributes 0% to converted Elemental damage.",
  },
  {
    ruleId: "FF_CI_ES_BLEED_POISON",
    scopes: ["calc_query", "stat_query", "data_query"],
    sourceRef: "PoE2/Modules/CalcDefence.lua:4075-4076",
    category: "false_friend",
    enExact: ["ci"],
    enWords: ["chaos inoculation", "bleed", "bleeding", "poison", "chaos damage"],
    zhPhrases: ["异灵之体", "流血", "中毒"],
    summary:
      "PoE2 inverted ES bypass rules: non-poison Chaos hits remove 2x ES; BOTH Poison and Bleeding bypass ES; CI grants Chaos + Bleed immunity.",
    poe1Behavior: "Chaos bypasses ES; Bleed damages ES first.",
    poe2Behavior:
      "Chaos hits deal 2x ES damage; Bleed & Poison bypass ES; CI is immune to Chaos & Bleed.",
  },
  {
    ruleId: "FF_SUPPORT_GEM_055_RULES",
    scopes: ["gem_name", "data_query"],
    sourceRef: "PoE2/Classes/SkillsTab.lua:1593; PoE2/Data/Gems.lua; Patch 0.3.0 Notes",
    category: "legacy_patch",
    patchVersion: "0.3.0->0.5.5",
    enWords: [
      "support gem",
      "awakened",
      "level 21 support",
      "one support per character",
      "lineage support",
    ],
    zhPhrases: ["辅助宝石", "强辅", "觉醒辅助", "全局限一", "血脉辅助"],
    summary:
      "Since Patch 0.3.0, standard Support Gems can repeat across different skills; only isLineage and global reservation supports are limited to 1 per character.",
    poe1Behavior: "PoE1 supports level 1..20; PoE2 0.1.0 limited all supports to 1 per character.",
    poe2Behavior:
      "0.5.5: Standard supports repeat across skills; max 1 per gemFamily per skill; max 1 per char for isLineage.",
  },
  {
    ruleId: "FF_ARMOUR_BEFORE_RESISTANCE_AND_BLOCK_50",
    scopes: ["calc_query", "stat_query", "data_query"],
    sourceRef: "PoE2/Modules/CalcDefence.lua:61-63,2364-2367; PoE2/Data/Misc.lua:150",
    category: "false_friend",
    enWords: ["armour", "block chance", "raise shield", "armour applies to elemental"],
    zhPhrases: ["护甲", "格挡几率", "架盾", "护甲作用于元素"],
    summary:
      "PoE2 Armour uses A/(A + 10*RawHit) and mitigates BEFORE Elemental/Chaos Resistances; base passive Block cap is 50%.",
    poe1Behavior: "PoE1 Armour divisor is 5x after Elemental Resistance; base Block cap is 75%.",
    poe2Behavior:
      "PoE2 Armour divisor is 10x before Elemental Resistance; base passive Block cap is 50%.",
  },
  {
    ruleId: "FF_RESISTANCE_CAP_AND_OVERCAP_BUFFER",
    scopes: ["calc_query", "stat_query", "data_query"],
    sourceRef: "PoE2/Modules/CalcDefence.lua:2360-2410",
    category: "false_friend",
    enWords: [
      "elemental resistance",
      "fire resistance",
      "cold resistance",
      "lightning resistance",
      "resistance overcap",
    ],
    zhPhrases: ["元素抗性", "三抗配平", "抗性配平", "抗性溢出"],
    summary:
      "Cap each resistance (Res >= MaxRes) and reserve Overcap Buffer (+15%..+30%) against curses/Exposure; NEVER equalize Fire/Cold/Lightning values.",
    poe1Behavior:
      "Overcap protects against curses/exposure (only Wise Oak cared about equal resists).",
    poe2Behavior: "Cap each resist + overcap buffer; never penalize or trim healthy overcap.",
  },
  {
    ruleId: "FF_STALE_01_DRIFT_GRIM_FEAST_RUNES_TABLETS",
    scopes: ["data_query", "gem_name", "stat_query", "item_raw"],
    sourceRef: "PoE2/Data/ModRunes.lua; RePoE keywords.min.json[Tablet,Augment]",
    category: "legacy_patch",
    patchVersion: "0.1.0->0.5.5",
    enWords: [
      "grim feast",
      "lost tower",
      "precursor tower",
      "tier 1 is worst",
      "runes are permanent",
    ],
    zhPhrases: ["冷酷盛宴", "失落之塔", "符文不可覆盖", "T1最差"],
    summary:
      "Stale 0.1 check: Grim Feast no longer overflows ES; standard Runes CAN be overwritten; Tablets go into the Map Device directly; Tier 1 is BEST since 0.2.1.",
    poe1Behavior:
      "PoE2 0.1.0 launch rules (Grim Feast ES overflow, permanent runes, tower tablets, inverted T1).",
    poe2Behavior: "PoE2 0.5.5 live rules verified in PoB2 Data/*.lua.",
  },
] as const;

export const POE1_ZH_TO_POE2_ALIAS: Readonly<Record<string, readonly [string, string]>> = {
  灵魂吸取: ["Essence Drain", "精华吸取"],
  亵渎之矛: ["Unearth", "开掘"],
  尸术矢: ["Unearth", "开掘"],
  活栓: ["Lifetap", "赤炼"],
  活栓辅助: ["Lifetap", "赤炼"],
  绝命之镰: ["Reap", "赤炼收割"],
  亢奋辅助: ["Innervate", "闪电支配"],
  牺牲辅助: ["Immolate", "献祭"],
  嗜血辅助: ["Bloodlust", "血怒"],
  分裂辅助: ["Fork", "分叉"],
  渎神: ["Blasphemy", "诅咒光环"],
  渎神辅助: ["Blasphemy", "诅咒光环"],
  病疫之难: ["Plague Bearer", "瘟疫使者"],
  灾难使徒: ["Plague Bearer", "瘟疫使者"],
  扑杀: ["Culling Strike", "终结"],
  极速苦痛: ["Swift Affliction", "极速腐化"],
  极速苦痛辅助: ["Swift Affliction", "极速腐化(辅)"],
  鬼舞: ["Ghost Dance", "幽灵舞步"],
  风魔舞者: ["Wind Dancer", "风舞者"],
  刺客印记: ["Assassin's Mark", "暗影印记"],
  侧身之击: ["Glancing Blows", "斗转星移"],
  不可知论: ["The Agnostic", "惘信者"],
  绯红舞蹈: ["Crimson Dance", "玫红之舞"],
  流顺之风: ["Tailwind", "提速尾流"],
  英勇悲剧: ["Heroic Tragedy", "英雄的悲歌"],
  轰天雷: ["Thunderfist", "雷拳"],
  碎潮者: ["Tidebreaker", "局势逆转者"],
  破浪者: ["Tidebreaker", "局势逆转者"],
  琥珀护身符: ["Amber Amulet", "琥珀项链"],
  翠玉护身符: ["Jade Amulet", "翠玉项链"],
  海玉护身符: ["Lapis Amulet", "海玉项链"],
  帝金护身符: ["Gold Amulet", "帝金项链"],
  顽疾: ["Contagion", "瘟疫"],
  致盲辅助: ["Blind", "盲目（辅）"],
} as const;

export const ZH_COLLISION_ADVISORIES: readonly ZhCollisionAdvisory[] = [
  {
    ruleId: "ZH_COLLISION_BLOODLUST",
    scopes: ["gem_name", "data_query"],
    zhPhrases: ["血怒"],
    excludeZhCompounds: ["鲜血狂怒"],
    canonicalTerm: "Bloodlust / 血怒",
    sourceRef: "Data/poe2/zh-rCN/gems.json",
    summary: "In PoE2 CN, 血怒 is Bloodlust support (NOT PoE1 Blood Rage / 鲜血狂怒).",
    poe1Behavior: "血怒 = Blood Rage slang.",
    poe2Behavior: "血怒 = Bloodlust support.",
  },
  {
    ruleId: "ZH_COLLISION_PIERCE_PENETRATION",
    scopes: ["gem_name", "stat_query", "data_query"],
    zhPhrases: ["箭矢穿透", "穿透(辅)", "穿透辅助"],
    excludeZhCompounds: ["元素穿透", "火焰穿透", "冰霜穿透", "闪电穿透", "混沌穿透", "抗性穿透"],
    canonicalTerm: "Pierce vs Penetration",
    sourceRef: "Data/poe2/zh-rCN/stats.json",
    summary:
      "In PoE2 CN, Projectile Pierce is translated as 穿透, colliding with Elemental Penetration.",
    poe1Behavior: "贯穿=Pierce; 穿透=Penetration.",
    poe2Behavior: "Both share 穿透; verify EN text.",
  },
  {
    ruleId: "ZH_COLLISION_BRITTLE_VULNERABILITY",
    scopes: ["gem_name", "stat_query", "data_query", "calc_query"],
    zhPhrases: ["脆弱"],
    canonicalTerm: "Brittle vs Vulnerability",
    sourceRef: "Data/poe2/zh-rCN/stats.json",
    summary: "In PoE2 CN, 脆弱 is used for BOTH Brittle and Vulnerability curse.",
    poe1Behavior: "易碎=Brittle; 脆弱=Vulnerability.",
    poe2Behavior: "Both share 脆弱; verify EN term.",
  },
  {
    ruleId: "ZH_COLLISION_CHARM_HU_ZHOU",
    scopes: ["slot", "category", "data_query"],
    zhPhrases: ["护符", "咒符"],
    excludeZhCompounds: ["琥珀护身符", "翠玉护身符", "海玉护身符", "帝金护身符"],
    canonicalTerm: "Charm (护符/咒符)",
    sourceRef: "Data/poe2/zh-rCN/{ui,items}.json",
    summary: "In PoE2 CN, Charm appears as both 护符 (ui.json) and 咒符 (items.json).",
    poe1Behavior: "PoE1 3.23 Wildwood 咒符.",
    poe2Behavior: "PoE2 Belt Charm 1..3 (护符/咒符).",
  },
] as const;
