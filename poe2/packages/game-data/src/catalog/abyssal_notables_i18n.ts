// SPDX-License-Identifier: GPL-3.0-only

export interface AbyssalNotableI18nEntry {
  readonly id: string;
  readonly hash: number;
  readonly en: string;
  readonly cn: string;
  readonly tw: string;
  readonly statEn: string;
  readonly statCn: string;
}

/**
 * Verified official PoE2 1.0 Abyssal Timeless Jewel (Undying Hate) historic override notables
 * that are absent from the main passive tree and anoint tables.
 *
 * Sources:
 * - `id`, `hash`, `en`, `statEn`: upstream PathOfBuilding-PoE2 PR #3194 `LegionPassives.lua` `["overrides"]` (25/25).
 * - `cn`, `statCn`: official `poe2db.tw/cn/Undying_Hate` (25/25, zero traditional-character leakage).
 * - `tw`: official `poe2db.tw/tw/Undying_Hate`, cross-verified 25/25 against `zh-rTW/passives.json`.
 */
export const POE2_ABYSSAL_NOTABLES_I18N: readonly AbyssalNotableI18nEntry[] = [
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_1",
    hash: 32578,
    en: "Ephemeral Contact",
    cn: "短暂接触",
    tw: "短暫接觸",
    statEn: "+1% to all maximum Resistances if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，所有抗性上限 +1%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_2",
    hash: 50654,
    en: "Ancient Reserve",
    cn: "远古储备",
    tw: "遠古儲備",
    statEn:
      "Non-Instant skills with Cooldowns have +1 Cooldown use if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，具有冷却时间的非瞬发技能有 +1 次冷却使用次数",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_3",
    hash: 45061,
    en: "Unburdened Shadow",
    cn: "脱负暗影",
    tw: "無拘暗影",
    statEn: "Ignore all Movement Penalties from Armour if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，忽略护甲的所有移动惩罚",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_4",
    hash: 15375,
    en: "Unbuckling Resilience",
    cn: "坚毅不倒",
    tw: "鬆動韌性",
    statEn: "+1 to Maximum Endurance Charges if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，耐力球数量上限 +1",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_5",
    hash: 24389,
    en: "Uncompromising Efficacy",
    cn: "决不妥协效能",
    tw: "堅定效能",
    statEn: "+1 to Maximum Power Charges if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，暴击球数量上限 +1",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_6",
    hash: 14833,
    en: "Unfettered Hysteria",
    cn: "无缚浮夸",
    tw: "自由狂躁",
    statEn: "+1 to Maximum Frenzy Charges if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，狂怒球数量上限 +1",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_7",
    hash: 11615,
    en: "Enduring Threats",
    cn: "持久威胁",
    tw: "恆久威脅",
    statEn: "Warcries Empower an additional Attack if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，战吼额外被强化 1 次攻击",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_8",
    hash: 9390,
    en: "Calloused Marrow",
    cn: "顽石髓质",
    tw: "硬結骨髓",
    statEn: "5% increased maximum Life if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，生命上限提高 5%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_9",
    hash: 26534,
    en: "Vainglorious",
    cn: "虚荣之辉",
    tw: "自負",
    statEn: "40% increased Glory generation if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，荣耀产生速度提高 40%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_10",
    hash: 63475,
    en: "Twisted Steel",
    cn: "异形钢铁",
    tw: "扭曲堅鋼",
    statEn: "+40% of Armour also applies to Elemental Damage if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，+40% 的护甲同样作用于元素伤害",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_11",
    hash: 57206,
    en: "Grand Tribute",
    cn: "宏伟贡品",
    tw: "宏偉貢禮",
    statEn: "Remnants can be collected from 80% further away if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，收集残片的距离延长 80%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_12",
    hash: 55477,
    en: "Toll of Agony",
    cn: "苦痛重负",
    tw: "苦痛代價",
    statEn:
      "5% of Thorns Damage Leeched as Life if you have at least 100 Tribute / 25% chance for Thorns to Retaliate against Non-Melee Hits if you have at least 200 Tribute",
    statCn:
      "至少有 100 个贡品时，荆棘伤害的 5% 转化为生命偷取 / 至少有 200 个贡品时，荆棘有 25% 的几率对非近战击中发起反击",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_13",
    hash: 4617,
    en: "Deep Venom",
    cn: "深度剧毒",
    tw: "深沉劇毒",
    statEn:
      "Targets can be affected by +1 of your Poisons at the same time if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，目标可以同时受到你造成的 +1 个中毒效果影响",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_14",
    hash: 11642,
    en: "Unrighteous Rally",
    cn: "邪恶集结",
    tw: "不義集結",
    statEn: "Minions Revive 20% faster if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，召唤生物复活速度提高 20%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_15",
    hash: 38544,
    en: "Terse Curses",
    cn: "凛冽诅咒",
    tw: "扼要詛咒",
    statEn: "50% increased Curse Duration if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，诅咒持续时间延长 50%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_16",
    hash: 58943,
    en: "Heightened Shadows",
    cn: "强化暗影",
    tw: "高聳暗影",
    statEn: "15% increased Aura Magnitudes if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，光环强度提高 15%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_17",
    hash: 55791,
    en: "Stratified Wards",
    cn: "层护结界",
    tw: "分層守護",
    statEn:
      "Charms gain 1 charges per Second if you have at least 200 Tribute / +1 Charm Slot if you have at least 100 Tribute",
    statCn: "至少有 200 个贡品时，咒符每秒获得 1 次充能 / 至少有 100 个贡品时，咒符栏 +1 个",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_18",
    hash: 58078,
    en: "Unsavored Feast",
    cn: "弃宴之席",
    tw: "作嘔盛宴",
    statEn: "Leech Life 35% faster if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，生命偷取速度提高 35%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_19",
    hash: 20452,
    en: "Certain Hand",
    cn: "稳握之手",
    tw: "無疑之手",
    statEn: "20% increased Block chance if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，格挡几率提高 20%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_20",
    hash: 25341,
    en: "Diabolical Opportunity",
    cn: "魔机诡遇",
    tw: "惡魔機會",
    statEn: "5% increased Maximum Mana if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，魔力上限提高 5%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_21",
    hash: 46501,
    en: "Spiritkeeper",
    cn: "守魂者",
    tw: "魂靈守護者",
    statEn: "8% increased Spirit if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，精魂提高 8%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_22",
    hash: 63656,
    en: "Grim Grit",
    cn: "冷酷坚韧",
    tw: "冷酷毅力",
    statEn: "5% increased maximum Life if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，生命上限提高 5%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_23",
    hash: 34953,
    en: "Lavish Soul",
    cn: "奢魂华贵",
    tw: "慷慨靈魂",
    statEn: "5% increased Maximum Mana if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，魔力上限提高 5%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_24",
    hash: 64435,
    en: "Kingslayer",
    cn: "弑君者",
    tw: "弒君者",
    statEn:
      "50% increased Damage with Hits against Rare and Unique Enemies if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，对稀有和传奇敌人的击中伤害提高 50%",
  },
  {
    id: "AbyssJewelHistoricOverrideNotable_T_T_25",
    hash: 12628,
    en: "Twice Bled",
    cn: "重创之血",
    tw: "二度出血",
    statEn: "20% of Physical Damage prevented Recouped as Life if you have at least 100 Tribute",
    statCn: "至少有 100 个贡品时，阻挡的物理伤害的 20% 吸纳为生命",
  },
];

export interface DesecratedModNameI18nEntry {
  readonly modId: string;
  readonly nameEn: string;
  readonly cn: string;
  readonly tw: string;
  readonly affix: "Prefix" | "Suffix";
  readonly group: string;
  readonly ilvl: number;
  readonly itemClassSlug: string;
  readonly textEn: string;
  readonly textCn: string;
  readonly statId: string;
}

/**
 * Verified PoE2 1.0 Abyssal desecrated modifier localizations from engine `Data/ModVeiled.lua`,
 * `poe2db.tw/cn` (`阿曼娜姆之`), and `zh-rTW` `affixes_by_id.json` (`阿姆那姆之`).
 * Zero traditional TW leakage in `cn`.
 */
export const POE2_DESECRATED_MOD_NAME_I18N: readonly DesecratedModNameI18nEntry[] = [
  {
    modId: "AbyssModHelmAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Helmets",
    textEn: "(4-8)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (4-8)%",
    statId: "explicit.stat_53386210",
  },
  {
    modId: "AbyssModBodyArmourAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Body_Armours",
    textEn: "(6-12)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (6-12)%",
    statId: "explicit.stat_53386210",
  },
  {
    modId: "AbyssModGenWeaponAmanamuSuffixSpiritReservationEfficiency",
    nameEn: "of Amanamu",
    cn: "阿曼娜姆之",
    tw: "阿姆那姆之",
    affix: "Suffix",
    group: "SpiritReservationEfficiency",
    ilvl: 65,
    itemClassSlug: "Weapons",
    textEn: "(5-10)% increased Spirit Reservation Efficiency",
    textCn: "精魂保留效能提高 (5-10)%",
    statId: "explicit.stat_53386210",
  },
];
