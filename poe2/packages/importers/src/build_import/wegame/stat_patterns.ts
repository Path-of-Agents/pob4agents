// SPDX-License-Identifier: GPL-3.0-only
import { normalizeZhPunct, ownValue } from "@pob4agents/core";
import { ZH_STARTING_POINT_CLASSES } from "./template_conflicts.js";
import {
  LOCAL_PREFIX_RE,
  type SplitTagsResult,
  splitLeadingModTags,
  stripDupSign,
  WeGameStatTemplateIndex,
} from "./template_index.js";
import { signVal } from "./template_tokens.js";

export { type SplitTagsResult, splitLeadingModTags, WeGameStatTemplateIndex };

const SINGLE_NUM_RE = /[+-]?\d+(?:\.\d+)?/g;

const GROUND_TYPE_ZH: Readonly<Record<string, string>> = {
  点燃: "Ignited",
  燃烧: "Ignited",
  感电: "Shocked",
  冰缓: "Chilled",
};

const STARTING_POINT_CLASS_MAP: ReadonlyMap<string, string> = new Map(ZH_STARTING_POINT_CLASSES);
const STARTING_POINT_ZH_RE = new RegExp(
  `^可以从(${ZH_STARTING_POINT_CLASSES.map(([zh]) => zh).join("|")})的起点配置天赋(?:技能)?$`,
);

const DMG_TYPE_ZH: Readonly<Record<string, string>> = {
  物理: "Physical",
  火焰: "Fire",
  冰霜: "Cold",
  冰冷: "Cold",
  闪电: "Lightning",
  混沌: "Chaos",
  元素: "Elemental",
};

const WEAPON_PLURAL_ZH: Readonly<Record<string, string>> = {
  战弩: "Crossbows",
  十字弓: "Crossbows",
  弓: "Bows",
  法杖: "Wands",
  长杖: "Staves",
  细杖: "Quarterstaves",
  长锋: "Quarterstaves",
  战矛: "Spears",
  长矛: "Spears",
  单手锤: "One Handed Maces",
  双手锤: "Two Handed Maces",
  锤: "Maces",
  护身符: "Talismans",
  魔符: "Talismans",
  权杖: "Sceptres",
};

const SKILL_CAT_ZH: Readonly<Record<string, string>> = {
  攻击: "Attack",
  法术: "Spell",
  投射物: "Projectile",
  近战: "Melee",
  召唤生物: "Minion",
  印记: "Mark",
  战吼: "Warcry",
  火焰: "Fire",
  冰霜: "Cold",
  冰冷: "Cold",
  闪电: "Lightning",
  混沌: "Chaos",
  物理: "Physical",
  火焰法术: "Fire Spell",
  冰霜法术: "Cold Spell",
  冰冷法术: "Cold Spell",
  闪电法术: "Lightning Spell",
  混沌法术: "Chaos Spell",
  物理法术: "Physical Spell",
};

const FIXED_STAT_EXACT: Readonly<Record<string, string>> = {
  额外装填一支弩箭: "Loads an additional bolt",
  无法获得智慧的固有加成: "Gain no inherent bonus from Intelligence",
  "此药剂无法使用,但效果持续生效": "This Flask cannot be Used but applies its Effect constantly",
  "当你装填时,触发双灵涌动": "When you reload, triggers Gemini Surge to alternately",
  当你被晕眩时使用: "Used when you become Stunned",
  被晕眩时自动使用: "Used when you become Stunned",
  被点燃时自动使用: "Used when you become Ignited",
  当你被点燃时使用: "Used when you become Ignited",
  陷入冻结时自动使用: "Used when you become Frozen",
  当你被冻结时使用: "Used when you become Frozen",
  当你被感电时使用: "Used when you become Shocked",
  被感电时自动使用: "Used when you become Shocked",
  当你中毒时使用: "Used when you become Poisoned",
  中毒时自动使用: "Used when you become Poisoned",
  流血时自动使用: "Used when you start Bleeding",
  当你开始流血时使用: "Used when you start Bleeding",
  被冰缓时自动使用: "Used when you become Chilled",
  当你受到减速影响时使用: "Used when you are affected by a Slow",
  受到减速影响时自动使用: "Used when you are affected by a Slow",
  受减速影响时使用: "Used when you are affected by a Slow",
  被减速时自动使用: "Used when you are affected by a Slow",
  被减速时使用: "Used when you are affected by a Slow",
  当你被诅咒时使用: "Used when you become Cursed",
  被诅咒时自动使用: "Used when you become Cursed",
  当你击败稀有或传奇敌人时使用: "Used when you kill a Rare or Unique enemy",
  击败稀有或传奇敌人时自动使用: "Used when you kill a Rare or Unique enemy",
  当你击杀稀有或传奇敌人时使用: "Used when you kill a Rare or Unique enemy",
  击杀稀有或传奇敌人时自动使用: "Used when you kill a Rare or Unique enemy",
  击杀稀有或暗金敌人时自动使用: "Used when you kill a Rare or Unique enemy",
  被暴击时自动使用: "Used when you take a Critical Hit",
  免疫晕眩: "Cannot be Stunned",
  可以免疫晕眩: "Cannot be Stunned",
  无法被晕眩: "Cannot be Stunned",
  可以免疫点燃: "Immune to Ignite",
  免疫点燃: "Immune to Ignite",
  可以免疫冻结: "Immune to Freeze",
  免疫冻结: "Immune to Freeze",
  可以免疫感电: "Immune to Shock",
  免疫感电: "Immune to Shock",
  可以免疫中毒: "Immune to Poison",
  免疫中毒: "Immune to Poison",
  可以免疫流血: "You are Immune to Bleeding",
  免疫流血: "You are Immune to Bleeding",
  你的速度不受减速影响: "Your speed is unaffected by Slows",
  速度不受减速影响: "Your speed is unaffected by Slows",
  "可被元素地面效果加持的风系技能有:":
    "Wind Skills which can be boosted by Elemental Ground Surfaces have:",
};

type StatPatternEntry = readonly [RegExp, (m: RegExpExecArray) => string | null];

const NUM = "(\\d+(?:\\.\\d+)?)";
const SNUM = "([+-]?\\d+(?:\\.\\d+)?)";

const BUILTIN_PATTERNS: readonly StatPatternEntry[] = [
  // Life, Mana, ES, Spirit, Attributes, Stun, Accuracy
  [
    new RegExp(`^${SNUM}\\s*(?:最大生命|点最大生命|生命上限|点生命上限)$`),
    (m) => `${signVal(m[1] ?? "0")} to maximum Life`,
  ],
  [
    new RegExp(`^(?:最大生命|生命上限)\\s*${SNUM}$`),
    (m) => `${signVal(m[1] ?? "0")} to maximum Life`,
  ],
  [
    new RegExp(`^(?:最大生命|生命上限)提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased maximum Life`,
  ],
  [
    new RegExp(`^${SNUM}\\s*(?:最大魔力|点最大魔力|魔力上限|点魔力上限)$`),
    (m) => `${signVal(m[1] ?? "0")} to maximum Mana`,
  ],
  [
    new RegExp(`^(?:最大魔力|魔力上限)\\s*${SNUM}$`),
    (m) => `${signVal(m[1] ?? "0")} to maximum Mana`,
  ],
  [
    new RegExp(`^(?:最大魔力|魔力上限)提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased maximum Mana`,
  ],
  [
    new RegExp(`^${SNUM}\\s*(?:最大能量护盾|点最大能量护盾|能量护盾上限)$`),
    (m) => `${signVal(m[1] ?? "0")} to maximum Energy Shield`,
  ],
  [new RegExp(`^${SNUM}\\s*(?:点)?闪避值$`), (m) => `${signVal(m[1] ?? "0")} to Evasion Rating`],
  [new RegExp(`^${SNUM}\\s*(?:点)?护甲$`), (m) => `${signVal(m[1] ?? "0")} to Armour`],
  [new RegExp(`^${SNUM}\\s*(?:点)?命中值$`), (m) => `${signVal(m[1] ?? "0")} to Accuracy Rating`],
  [new RegExp(`^${SNUM}\\s*(?:精魂|灵魂)$`), (m) => `${signVal(m[1] ?? "0")} to Spirit`],
  [new RegExp(`^(?:精魂|灵魂)\\s*${SNUM}$`), (m) => `${signVal(m[1] ?? "0")} to Spirit`],
  [new RegExp(`^${SNUM}\\s*力量$`), (m) => `${signVal(m[1] ?? "0")} to Strength`],
  [new RegExp(`^力量\\s*${SNUM}$`), (m) => `${signVal(m[1] ?? "0")} to Strength`],
  [new RegExp(`^${SNUM}\\s*敏捷$`), (m) => `${signVal(m[1] ?? "0")} to Dexterity`],
  [new RegExp(`^敏捷\\s*${SNUM}$`), (m) => `${signVal(m[1] ?? "0")} to Dexterity`],
  [new RegExp(`^${SNUM}\\s*(?:智慧|智力)$`), (m) => `${signVal(m[1] ?? "0")} to Intelligence`],
  [new RegExp(`^(?:智慧|智力)\\s*${SNUM}$`), (m) => `${signVal(m[1] ?? "0")} to Intelligence`],
  [
    new RegExp(`^${SNUM}\\s*(?:所有属性|全属性)$`),
    (m) => `${signVal(m[1] ?? "0")} to all Attributes`,
  ],
  [
    new RegExp(`^(?:所有属性|全属性)\\s*${SNUM}$`),
    (m) => `${signVal(m[1] ?? "0")} to all Attributes`,
  ],
  [
    new RegExp(`^${SNUM}\\s*(?:晕眩阈值|眩晕门槛)$`),
    (m) => `${signVal(m[1] ?? "0")} to Stun Threshold`,
  ],
  [
    new RegExp(`^(?:晕眩阈值|眩晕门槛)提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Stun Threshold`,
  ],
  [
    new RegExp(`^元素异常状态(?:阈值|门槛)提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Elemental Ailment Threshold`,
  ],
  [new RegExp(`^生命每秒再生\\s*${NUM}$`), (m) => `${m[1] ?? "0"} Life Regeneration per second`],
  [
    new RegExp(`^每秒再生\\s*${NUM}%\\s*(?:最大生命|生命上限)$`),
    (m) => `Regenerate ${m[1] ?? "0"}% of Life per second`,
  ],
  [
    new RegExp(`^魔力(?:再生|回复)率提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Mana Regeneration Rate`,
  ],

  // Resistances (single, all ele, dual, max res)
  [
    new RegExp(`^${SNUM}%\\s*(火焰|冰霜|冰冷|闪电|混沌)抗性$`),
    (m) => `${signVal(m[1] ?? "0")}% to ${DMG_TYPE_ZH[m[2] ?? ""] ?? "Fire"} Resistance`,
  ],
  [
    new RegExp(`^(火焰|冰霜|冰冷|闪电|混沌)抗性\\s*${SNUM}%$`),
    (m) => `${signVal(m[2] ?? "0")}% to ${DMG_TYPE_ZH[m[1] ?? ""] ?? "Fire"} Resistance`,
  ],
  [
    new RegExp(`^${SNUM}%\\s*所有元素抗性$`),
    (m) => `${signVal(m[1] ?? "0")}% to all Elemental Resistances`,
  ],
  [
    new RegExp(`^所有元素抗性\\s*${SNUM}%$`),
    (m) => `${signVal(m[1] ?? "0")}% to all Elemental Resistances`,
  ],
  [
    new RegExp(`^${SNUM}%\\s*(火焰|冰霜|冰冷|闪电|混沌)与(火焰|冰霜|冰冷|闪电|混沌)抗性$`),
    (m) => {
      const a = DMG_TYPE_ZH[m[2] ?? ""];
      const b = DMG_TYPE_ZH[m[3] ?? ""];
      return a && b ? `${signVal(m[1] ?? "0")}% to ${a} and ${b} Resistances` : null;
    },
  ],
  [
    new RegExp(`^${SNUM}%\\s*(火焰|冰霜|冰冷|闪电|混沌)抗性上限$`),
    (m) => `${signVal(m[1] ?? "0")}% to Maximum ${DMG_TYPE_ZH[m[2] ?? ""] ?? "Fire"} Resistance`,
  ],

  // Defenses (single, hybrid, triple, global)
  [new RegExp(`^护甲提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Armour`],
  [new RegExp(`^闪避值?提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Evasion Rating`],
  [new RegExp(`^能量护盾提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Energy Shield`],
  [
    new RegExp(`^护甲(?:与|和)能量护盾提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Armour and Energy Shield`,
  ],
  [
    new RegExp(`^护甲(?:与|和)闪避值?提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Armour and Evasion`,
  ],
  [
    new RegExp(`^闪避值?(?:与|和)能量护盾提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Evasion and Energy Shield`,
  ],
  [
    new RegExp(`^护甲[,，、]闪避值?(?:与|和)能量护盾提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Armour, Evasion and Energy Shield`,
  ],
  [
    new RegExp(`^全局护甲[,，、]闪避值?(?:与|和)能量护盾提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Global Armour, Evasion and Energy Shield`,
  ],
  [
    new RegExp(`^每个镶嵌的插槽使全局护甲[,，、]闪避值?(?:与|和)能量护盾提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Global Armour, Evasion and Energy Shield per Socket filled`,
  ],

  // Flat added damage (attack & weapon/rune local)
  [
    new RegExp(
      `^攻击附加\\s*${NUM}\\s*[-–~至到]\\s*${NUM}\\s*(?:基础|点)*(物理|火焰|冰霜|冰冷|闪电|混沌)伤害$`,
    ),
    (m) => {
      const dt = DMG_TYPE_ZH[m[3] ?? ""];
      return dt ? `Adds ${m[1] ?? "0"} to ${m[2] ?? "0"} ${dt} Damage to Attacks` : null;
    },
  ],
  [
    new RegExp(
      `^附加\\s*${NUM}\\s*[-–~至到]\\s*${NUM}\\s*(?:基础|点)*(物理|火焰|冰霜|冰冷|闪电|混沌)伤害$`,
    ),
    (m) => {
      const dt = DMG_TYPE_ZH[m[3] ?? ""];
      return dt ? `Adds ${m[1] ?? "0"} to ${m[2] ?? "0"} ${dt} Damage` : null;
    },
  ],

  // Speed, Reload, Crit, Penetration, Extra damage, Leech, Thorns
  [new RegExp(`^移动速度提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Movement Speed`],
  [new RegExp(`^攻击速度提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Attack Speed`],
  [new RegExp(`^施法速度提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Cast Speed`],
  [new RegExp(`^技能速度提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Skill Speed`],
  [new RegExp(`^装填速度提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Reload Speed`],
  [new RegExp(`^装填速度降低\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% reduced Reload Speed`],
  [
    new RegExp(`^暴击(?:几率|率)\\s*${SNUM}%$`),
    (m) => `${signVal(m[1] ?? "0")}% to Critical Hit Chance`,
  ],
  [
    new RegExp(`^暴击(?:几率|率)提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Critical Hit Chance`,
  ],
  [
    new RegExp(`^暴击伤害加成提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Critical Damage Bonus`,
  ],
  [
    new RegExp(`^${SNUM}%\\s*暴击伤害加成$`),
    (m) => `${signVal(m[1] ?? "0")}% to Critical Damage Bonus`,
  ],
  [
    new RegExp(`^暴击伤害加成\\s*${SNUM}%$`),
    (m) => `${signVal(m[1] ?? "0")}% to Critical Damage Bonus`,
  ],
  [
    new RegExp(
      `^(战弩|十字弓|弓|法杖|长杖|细杖|长锋|战矛|长矛|单手锤|双手锤|锤|护身符|魔符|权杖)的攻击速度提高\\s*${NUM}%$`,
    ),
    (m) => {
      const w = WEAPON_PLURAL_ZH[m[1] ?? ""];
      return w ? `${m[2] ?? "0"}% increased Attack Speed with ${w}` : null;
    },
  ],
  [
    new RegExp(
      `^(战弩|十字弓|弓|法杖|长杖|细杖|长锋|战矛|长矛|单手锤|双手锤|锤|护身符|魔符|权杖)的伤害提高\\s*${NUM}%$`,
    ),
    (m) => {
      const w = WEAPON_PLURAL_ZH[m[1] ?? ""];
      return w ? `${m[2] ?? "0"}% increased Damage with ${w}` : null;
    },
  ],
  [
    new RegExp(`^(物理|火焰|冰霜|冰冷|闪电|混沌|元素)伤害提高\\s*${NUM}%$`),
    (m) => {
      const dt = DMG_TYPE_ZH[m[1] ?? ""];
      return dt ? `${m[2] ?? "0"}% increased ${dt} Damage` : null;
    },
  ],
  [new RegExp(`^法术伤害提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Spell Damage`],
  [new RegExp(`^攻击伤害提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Attack Damage`],
  [new RegExp(`^投射物伤害提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Projectile Damage`],
  [new RegExp(`^近战伤害提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Melee Damage`],
  [new RegExp(`^危害伤害提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Hazard Damage`],
  [
    new RegExp(`^印记技能的施法速度提高\\s*${NUM}%$`),
    (m) => `Mark Skills have ${m[1] ?? "0"}% increased Use Speed`,
  ],
  [
    new RegExp(
      `^获得(?:相当于|等同于)(?:伤害\\s*${NUM}%|${NUM}%\\s*伤害)的额外(火焰|冰霜|冰冷|闪电|混沌|物理)伤害$`,
    ),
    (m) => {
      const dt = DMG_TYPE_ZH[m[3] ?? ""];
      const pct = m[1] ?? m[2] ?? "0";
      return dt ? `Gain ${pct}% of Damage as Extra ${dt} Damage` : null;
    },
  ],
  [
    new RegExp(
      `^获得(?:相当于|等同于)(?:伤害\\s*${NUM}%|${NUM}%\\s*伤害)的(?:所有元素额外|额外所有元素)伤害$`,
    ),
    (m) => `Gain ${m[1] ?? m[2] ?? "0"}% of Damage as Extra Damage of all Elements`,
  ],
  [
    new RegExp(
      `^(?:你)?在场的友军获得(?:相当于|等同于)(?:伤害\\s*${NUM}%|${NUM}%\\s*伤害)的额外(火焰|冰霜|冰冷|闪电|混沌|物理)伤害$`,
    ),
    (m) => {
      const dt = DMG_TYPE_ZH[m[3] ?? ""];
      const pct = m[1] ?? m[2] ?? "0";
      return dt ? `Allies in your Presence Gain ${pct}% of Damage as Extra ${dt} Damage` : null;
    },
  ],
  [
    new RegExp(
      `^(?:你)?在场的友军获得(?:相当于|等同于)(?:伤害\\s*${NUM}%|${NUM}%\\s*伤害)的(?:所有元素额外|额外所有元素)伤害$`,
    ),
    (m) =>
      `Allies in your Presence Gain ${m[1] ?? m[2] ?? "0"}% of Damage as Extra Damage of all Elements`,
  ],
  [
    new RegExp(`^${NUM}%\\s*额外(火焰|冰霜|冰冷|闪电|混沌|物理)伤害$`),
    (m) => {
      const dt = DMG_TYPE_ZH[m[2] ?? ""];
      return dt ? `Gain ${m[1] ?? "0"}% of Damage as Extra ${dt} Damage` : null;
    },
  ],
  [
    new RegExp(`^伤害穿透\\s*${NUM}%\\s*的(火焰|冰霜|冰冷|闪电|混沌|元素)抗性$`),
    (m) => {
      const dt = DMG_TYPE_ZH[m[2] ?? ""];
      return dt ? `Damage Penetrates ${m[1] ?? "0"}% ${dt} Resistance` : null;
    },
  ],
  [
    new RegExp(`^物理攻击伤害的\\s*${NUM}%\\s*转化为(魔力|生命)偷取$`),
    (m) =>
      `Leech ${m[1] ?? "0"}% of Physical Attack Damage as ${m[2] === "生命" ? "Life" : "Mana"}`,
  ],
  [
    new RegExp(`^物理伤害的\\s*${NUM}%\\s*转化为(魔力|生命)偷取$`),
    (m) => `Leech ${m[1] ?? "0"}% of Physical Damage as ${m[2] === "生命" ? "Life" : "Mana"}`,
  ],
  [
    new RegExp(`^${NUM}\\s*[-–~至到]\\s*${NUM}\\s*物理荆棘伤害$`),
    (m) => `${m[1] ?? "0"} to ${m[2] ?? "0"} Physical Thorns damage`,
  ],

  // Category Skill Levels
  [
    new RegExp(
      `^所有(火焰法术|冰霜法术|冰冷法术|闪电法术|混沌法术|物理法术|攻击|法术|投射物|近战|召唤生物|印记|战吼|火焰|冰霜|冰冷|闪电|混沌|物理)技能等级\\s*${SNUM}$`,
    ),
    (m) => {
      const cat = SKILL_CAT_ZH[m[1] ?? ""];
      return cat ? `${signVal(m[2] ?? "1")} to Level of all ${cat} Skills` : null;
    },
  ],

  // Belt, Flask, Charm, Unique, Quest, Utility
  [
    new RegExp(`^(?:咒符|护符)栏\\s*\\+${NUM}$`),
    (m) => `+${m[1] ?? "1"} Charm Slot${m[1] === "1" ? "" : "s"}`,
  ],
  [
    new RegExp(`^(?:具有|拥有)\\s*${NUM}\\s*个(?:咒符|护符)(?:位|栏)$`),
    (m) => `Has ${m[1] ?? "1"} Charm Slot${m[1] === "1" ? "" : "s"}`,
  ],
  [
    new RegExp(`^获得的(?:咒符|护符)充能提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Charm Charges gained`,
  ],
  [
    new RegExp(`^(?:咒符|护符)效果的持续时间提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Charm Effect Duration`,
  ],
  [
    new RegExp(`^药剂的(生命|魔力)回复提高\\s*${NUM}%$`),
    (m) => `${m[2] ?? "0"}% increased ${m[1] === "生命" ? "Life" : "Mana"} Recovery from Flasks`,
  ],
  [new RegExp(`^回复量提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Amount Recovered`],
  [new RegExp(`^回复量降低\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% reduced Amount Recovered`],
  [new RegExp(`^同时获得\\s*${NUM}\\s*防卫$`), (m) => `Also grants ${m[1] ?? "0"} Guard`],
  [new RegExp(`^获得的充能提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Charges gained`],
  [new RegExp(`^充能次数提高\\s*${NUM}%$`), (m) => `${m[1] ?? "0"}% increased Charges`],
  [
    new RegExp(`^(?:能量球|充能)上限提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased maximum Charges`,
  ],
  [
    new RegExp(`^(?:能量球|充能)上限降低\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% reduced maximum Charges`,
  ],
  [
    new RegExp(`^击败敌人时有\\s*${NUM}%\\s*的几率获得一个能量球$`),
    (m) => `${m[1] ?? "0"}% Chance to gain a Charge when you kill an enemy`,
  ],
  [
    new RegExp(`^属性需求降低\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% reduced Attribute Requirements`,
  ],
  [
    new RegExp(`^属性需求提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Attribute Requirements`,
  ],
  [
    /^(?:当你)?受到(?:击中的)?(火焰|冰霜|冰冷|闪电|混沌)(?:击中)?伤害时(?:自动)?使用$/,
    (m) => {
      const dt = DMG_TYPE_ZH[m[1] ?? ""];
      return dt ? `Used when you take ${dt} damage from a Hit` : null;
    },
  ],
  [
    new RegExp(`^(?:发现|掉落)?物品的?稀有度提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Rarity of Items found`,
  ],
  [
    new RegExp(`^技能效果持续时间提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Skill Effect Duration`,
  ],
  [
    new RegExp(`^每击败一名敌人获得\\s*${NUM}\\s*点?(魔力|生命)$`),
    (m) => `Gain ${m[1] ?? "0"} ${m[2] === "生命" ? "Life" : "Mana"} per Enemy Killed`,
  ],
  [
    new RegExp(`^(生命|魔力)在击败敌人时失去\\s*${NUM}%$`),
    (m) => `Lose ${m[2] ?? "0"}% of maximum ${m[1] === "生命" ? "Life" : "Mana"} on Kill`,
  ],
  [
    new RegExp(`^被包围需要的敌人减少\\s*${NUM}\\s*名$`),
    (m) => `Require ${m[1] ?? "0"} fewer enemies to be Surrounded`,
  ],
  [
    new RegExp(`^交替获得\\s*${NUM}\\s*次冰霜涌动或\\s*${NUM}\\s*次火焰涌动$`),
    (m) => `gain ${m[1] ?? "0"} Cold Surges or ${m[2] ?? "0"} Fire Surges`,
  ],
  [
    new RegExp(
      `^使用时造成持续\\s*${NUM}\\s*秒的燃烧地面,地面点燃敌人时造成等同你生命上限\\s*${NUM}%\\s*的火焰伤害$`,
    ),
    (m) =>
      `Creates Ignited Ground for ${m[1] ?? "4"} seconds when used, Igniting enemies as though dealing Fire damage equal to ${m[2] ?? "500"}% of your maximum Life`,
  ],
  [
    new RegExp(`^冷却回复率提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Cooldown Recovery Rate`,
  ],
  [
    new RegExp(`^在场范围效果提高\\s*${NUM}%$`),
    (m) => `${m[1] ?? "0"}% increased Presence Area Of Effect`,
  ],
  [
    new RegExp(`^(?:有\\s*)?${NUM}%\\s*的几率视作被(点燃|燃烧|感电|冰缓)地面加持([,，])?$`),
    (m) => {
      const g = ownValue(GROUND_TYPE_ZH, m[2] ?? "");
      return g
        ? `${m[1] ?? "0"}% chance to count as being boosted by ${g} Ground${m[3] ? "," : ""}`
        : null;
    },
  ],
  [
    STARTING_POINT_ZH_RE,
    (m) => {
      const cls = STARTING_POINT_CLASS_MAP.get(m[1] ?? "");
      return cls !== undefined
        ? `Can Allocate Passive Skills from the ${cls}'s starting point`
        : null;
    },
  ],
];

function matchOnce(foldedKey: string): string | null {
  const norm = normalizeZhPunct(foldedKey).trim();
  const exact = ownValue(FIXED_STAT_EXACT, norm);
  if (exact !== undefined) {
    return exact;
  }
  for (const [pattern, formatter] of BUILTIN_PATTERNS) {
    const m = pattern.exec(norm);
    if (m !== null) {
      const rendered = formatter(m);
      if (rendered !== null) {
        return stripDupSign(rendered);
      }
    }
  }
  return null;
}

export function matchBuiltinStatPattern(foldedKey: string): string | null {
  const direct = matchOnce(foldedKey);
  if (direct !== null) {
    return direct;
  }
  const stripped = foldedKey.replace(LOCAL_PREFIX_RE, "").trim();
  if (stripped !== foldedKey && stripped.length > 0) {
    return matchOnce(stripped);
  }
  return null;
}

// Keep SINGLE_NUM_RE referenced for future template validation if needed.
export { SINGLE_NUM_RE };
