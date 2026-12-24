// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, ownValue } from "@pob4agents/core";
import {
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  resolvePoe2ClassOrAscendancyEn,
} from "@pob4agents/game-data";

export interface ClassSpec {
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
  readonly ascendancyInternalId: string;
}

export const PASSIVE_JEWEL_SLOTS: Readonly<Record<number, number>> = {
  0: 26725,
  1: 36634,
  2: 33989,
  3: 41263,
  4: 60735,
  5: 61834,
  6: 31683,
  7: 28475,
  8: 6230,
  9: 48768,
  10: 34483,
  11: 7960,
  12: 46882,
  13: 55190,
  14: 61419,
  15: 2491,
  16: 54127,
  17: 32763,
  18: 26196,
  19: 33631,
  20: 21984,
  21: 59740,
  22: 63132,
  23: 36044,
  24: 17788,
  25: 62152,
  26: 26178,
  27: 23960,
  28: 39087,
  29: 3367,
  30: 11184,
};

function spec(
  className: string,
  ascendancyName: string,
  classId: number,
  ascendId: number,
  ascendancyInternalId: string,
): ClassSpec {
  return { className, ascendancyName, classId, ascendId, ascendancyInternalId };
}

export const CLASS_SPECS: readonly ClassSpec[] = [
  spec("Ranger", "", 2, 0, ""),
  spec("Ranger", "Deadeye", 2, 1, "Ranger1"),
  spec("Ranger", "Pathfinder", 2, 2, "Ranger3"),
  spec("Huntress", "", 8, 0, ""),
  spec("Huntress", "Amazon", 8, 1, "Huntress1"),
  spec("Huntress", "Spirit Walker", 8, 2, "Huntress2"),
  spec("Huntress", "Ritualist", 8, 3, "Huntress3"),
  spec("Warrior", "", 6, 0, ""),
  spec("Warrior", "Titan", 6, 1, "Warrior1"),
  spec("Warrior", "Warbringer", 6, 2, "Warrior2"),
  spec("Warrior", "Smith of Kitava", 6, 3, "Warrior3"),
  spec("Mercenary", "", 9, 0, ""),
  spec("Mercenary", "Tactician", 9, 1, "Mercenary1"),
  spec("Mercenary", "Witchhunter", 9, 2, "Mercenary2"),
  spec("Mercenary", "Gemling Legionnaire", 9, 3, "Mercenary3"),
  spec("Druid", "", 11, 0, ""),
  spec("Druid", "Oracle", 11, 1, "Druid1"),
  spec("Druid", "Shaman", 11, 2, "Druid2"),
  spec("Witch", "", 1, 0, ""),
  spec("Witch", "Infernalist", 1, 1, "Witch1"),
  spec("Witch", "Blood Mage", 1, 2, "Witch2"),
  spec("Witch", "Lich", 1, 3, "Witch3"),
  spec("Witch", "Abyssal Lich", 1, 4, "Witch3b"),
  spec("Sorceress", "", 7, 0, ""),
  spec("Sorceress", "Stormweaver", 7, 1, "Sorceress1"),
  spec("Sorceress", "Chronomancer", 7, 2, "Sorceress2"),
  spec("Sorceress", "Disciple of Varashta", 7, 3, "Sorceress3"),
  spec("Monk", "", 10, 0, ""),
  spec("Monk", "Martial Artist", 10, 1, "Monk1"),
  spec("Monk", "Invoker", 10, 2, "Monk2"),
  spec("Monk", "Acolyte of Chayula", 10, 3, "Monk3"),
  spec("Duelist", "", 3, 0, ""),
  spec("Duelist", "Master at Arms", 3, 1, "Duelist1"),
  spec("Duelist", "Knight", 3, 2, "Duelist2"),
  spec("Shadow", "", 4, 0, ""),
  spec("Shadow", "Assassin", 4, 1, "Shadow1"),
  spec("Shadow", "Infiltrator", 4, 2, "Shadow2"),
] as const;

function buildClassZhToEnFromCore(): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  const put = (raw: string, en: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || !/[^\x20-\x7e]/.test(trimmed)) {
      return;
    }
    if (!Object.hasOwn(out, trimmed)) {
      out[trimmed] = en;
    }
    const folded = foldHan(trimmed);
    if (folded.length > 0 && !Object.hasOwn(out, folded)) {
      out[folded] = en;
    }
  };
  for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
    put(entry.cn, entry.en);
    put(entry.tw, entry.en);
  }
  for (const entry of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
    for (const alias of entry.aliases) {
      put(alias, entry.en);
    }
  }
  return out;
}

export const CLASS_ZH_TO_EN: Readonly<Record<string, string>> = buildClassZhToEnFromCore();

export const EQUIPMENT_SLOT_MAP: Readonly<Record<string, string>> = {
  Weapon: "Weapon 1",
  Offhand: "Weapon 2",
  Weapon2: "Weapon 1 Swap",
  Offhand2: "Weapon 2 Swap",
  Weapon3: "Weapon 1 Set 3",
  Offhand3: "Weapon 2 Set 3",
  Helm: "Helmet",
  BodyArmour: "Body Armour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Belt: "Belt",
  Ring: "Ring 1",
  Ring2: "Ring 2",
  Ring3: "Ring 3",
  IncursionArmRight: "Arm 1",
  IncursionArmLeft: "Arm 2",
  IncursionLegRight: "Leg 1",
  IncursionLegLeft: "Leg 2",
};

export const CHARACTER_RUNE_SLOTS: Readonly<Record<string, string>> = {
  "0": "Helmet Rune #1",
  "1": "Body Armour Rune #1",
  "2": "Body Armour Rune #2",
  "3": "Gloves Rune #1",
  "4": "Boots Rune #1",
};

export const DEFAULT_QUEST_BOOLEAN_KEYS: readonly string[] = [
  "questAct 1ClearfellBeira",
  "questAct 1FreythornKing In The Mists",
  "questAct 1Ogham ManorCandlemass",
  "questAct 2Spires of DesharSisters of Garukhan Shrine",
  "questAct 3Azak BogIgnagduk",
  "questAct 3Jiquani's MachinariumBlackjaw",
  "questAct 4Eye of HinekoraSilent Hall",
  "questInterlude 2Khari CrossingMolten Shrine",
  "questInterlude 3Kriar VillageLythara",
] as const;

export const DEFAULT_QUEST_OPTION_KEYS: readonly string[] = [
  "questAct 2Valley of the TitansMedallion",
  "questAct 3Venom CryptsVenom Draught",
  "questAct 4Eye of HinekoraTribal Medicine",
  "questAct 4Halls Of The DeadTawhoa's Test",
  "questAct 4Halls Of The DeadTasalio's Test",
  "questAct 4Halls Of The DeadNgamahu's Test",
  "questAct 4Abandoned PrisonGoddess of Justice",
  "questInterlude 2QimahSeven Pillars",
] as const;

/**
 * Maps WeGame CN/TW `品质（X词缀）` quality descriptors to `Quality (<Descriptor> Modifiers)`
 * item text strings (distinct from PoB2 `Item.lua` `catalystList` item names like Flesh/Neural/Necrotic).
 */
export const CATALYST_ZH_TO_EN: Readonly<Record<string, string>> = {
  火焰: "Fire",
  冰霜: "Cold",
  冰冷: "Cold",
  闪电: "Lightning",
  混沌: "Chaos",
  物理: "Physical",
  攻击: "Attack",
  施法者: "Caster",
  施法: "Caster",
  法术: "Caster",
  防御: "Defence",
  生命: "Life",
  魔力: "Mana",
  属性: "Attribute",
  能力: "Attribute",
  能力值: "Attribute",
  速度: "Speed",
  召唤生物: "Minion",
  召唤物: "Minion",
  召唤: "Minion",
};

/**
 * Gem / support-gem CN names that GGG's own CN list has not caught up with.
 *
 * The CN realm renamed gems in 1.0 while GGG's CN stat list still carries the
 * pre-1.0 name, so the shipped `wegame_runes_gems.json.gz` gives two
 * different gems the same CN name:
 *
 *   gems[605] = ["Imminent Doom", 1, "…/SupportGemImpendingDoomTwo", …, "末日将至", "緊迫厄運"]
 *   gems[613] = ["Impending Doom",  1, "…/SupportGemImpendingDoom",    …, "末日将至", "末日厄運"]
 *
 * The CN realm actually calls them 末日将至 (Imminent Doom) and 末日迫近
 * (Impending Doom), so a CN character carrying 末日迫近 cannot be matched by
 * name and imports as an unknown support gem.
 *
 * This mirrors RUNE_CN_OVERRIDES below: a hand-kept CN name -> EN name map
 * for the cases a scrape cannot recover.
 */
export const GEM_CN_OVERRIDES: Readonly<Record<string, string>> = {
  // Impending Doom (SupportGemImpendingDoom) — CN 1.0 rename; GGG still says 末日将至.
  末日迫近: "Impending Doom",
};

export const RUNE_CN_OVERRIDES: Readonly<Record<string, string>> = {
  高级冰川符文: "Greater Glacial Rune",
  低级冰川符文: "Lesser Glacial Rune",
  高级沙漠符文: "Greater Desert Rune",
  低级沙漠符文: "Lesser Desert Rune",
  高级暴风符文: "Greater Storm Rune",
  低级暴风符文: "Lesser Storm Rune",
  高级风暴符文: "Greater Storm Rune",
  低级风暴符文: "Lesser Storm Rune",
  风暴符文: "Storm Rune",
  完美风暴符文: "Perfect Storm Rune",
  高级坚毅符文: "Greater Resolve Rune",
  低级坚毅符文: "Lesser Resolve Rune",
  坚毅符文: "Resolve Rune",
  完美坚毅符文: "Perfect Resolve Rune",
  高级锻铁符文: "Greater Iron Rune",
  高级钢铁符文: "Greater Iron Rune",
  低级钢铁符文: "Lesser Iron Rune",
  钢铁符文: "Iron Rune",
  完美钢铁符文: "Perfect Iron Rune",
  高级铁符文: "Greater Iron Rune",
  低级铁符文: "Lesser Iron Rune",
  铁符文: "Iron Rune",
  完美铁符文: "Perfect Iron Rune",
  巨狼之意志符文: "The Greatwolf's Rune of Willpower",
  提卡巴的灵核: "Soul Core of Ticaba",
  毒蛇雕像: "Snake Idol",
  雷尔德领主的春光符文: "Thane Leld's Rune of Spring",
  法瑞尔的狩猎符文: "Farrul's Rune of the Hunt",
  法瑞尔的优雅符文: "Farrul's Rune of Grace",
  法瑞尔的追击符文: "Farrul's Rune of the Chase",
  萨奇沃的苍空符文: "Saqawal's Rune of the Sky",
  萨奇沃的天空符文: "Saqawal's Rune of the Sky",
  萨奇沃的记忆符文: "Saqawal's Rune of Memory",
  萨奇沃的侵蚀符文: "Saqawal's Rune of Erosion",
  费努姆斯的痛苦符文: "Fenumus' Rune of Agony",
  费努姆斯的编织符文: "Fenumus' Rune of Spinning",
  费努姆斯的吸取符文: "Fenumus' Rune of Draining",
  克雷森的守卫符文: "Craiceann's Rune of Warding",
  克雷森的复苏符文: "Craiceann's Rune of Recovery",
  妙尔尼尔的遗产: "Legacy of Mjolner",
  雷神之锤的遗产: "Legacy of Mjolner",
  沉默之雷之遗产: "Legacy of Mjolner",
  佳华尼的暴风灵核: "Jiquani's Soul Core of Squalls",
};

export const RUNE_CN_TO_TW_BRIDGES: ReadonlyArray<readonly [string, string]> = [
  ["高级", "高阶"],
  ["低级", "低阶"],
  ["风暴", "暴风"],
  ["坚毅", "决心"],
  ["钢铁", "锻铁"],
  ["铁符文", "锻铁符文"],
  ["躯体", "肉体"],
  ["稳健", "坚实"],
  ["启迪", "启发"],
  ["视界", "远见"],
  ["磐石", "岩石"],
  ["的灵核", "灵魂核心"],
  ["灵核", "灵魂核心"],
  ["雕像", "魔偶"],
  ["毒蛇", "蝮蛇"],
  ["提卡巴", "堤卡巴"],
  ["法瑞尔", "费尔罗"],
  ["萨奇沃", "斯卡沃"],
  ["苍空", "天空"],
];

export const JEWEL_METADATA_ID_TO_BASE: Readonly<Record<string, string>> = {
  "metadata/items/jewels/jewelstr": "Ruby",
  "metadata/items/jewels/jeweldex": "Emerald",
  "metadata/items/jewels/jewelint": "Sapphire",
  "metadata/items/jewels/jeweldiamond": "Diamond",
  "metadata/items/jewels/jeweltimeless": "Timeless Jewel",
  "metadata/items/jewels/jewelstrradius": "Time-Lost Ruby",
  "metadata/items/jewels/jewelradiusstr": "Time-Lost Ruby",
  "metadata/items/jewels/jeweltimeloststr": "Time-Lost Ruby",
  "metadata/items/jewels/jeweldexradius": "Time-Lost Emerald",
  "metadata/items/jewels/jewelradiusdex": "Time-Lost Emerald",
  "metadata/items/jewels/jeweltimelostdex": "Time-Lost Emerald",
  "metadata/items/jewels/jewelintradius": "Time-Lost Sapphire",
  "metadata/items/jewels/jewelradiusint": "Time-Lost Sapphire",
  "metadata/items/jewels/jeweltimelostint": "Time-Lost Sapphire",
  "metadata/items/jewels/jeweldiamondradius": "Time-Lost Diamond",
  "metadata/items/jewels/jewelradiusdiamond": "Time-Lost Diamond",
  "metadata/items/jewels/jeweltimelostdiamond": "Time-Lost Diamond",
};

export const BUNDLED_COMMON_BASES: Readonly<Record<string, string>> = {
  红玉: "Ruby",
  红宝石: "Ruby",
  翡翠: "Emerald",
  绿宝石: "Emerald",
  翠绿珠宝: "Emerald",
  蓝玉: "Sapphire",
  蓝宝石: "Sapphire",
  宝钻: "Diamond",
  钻石: "Diamond",
  失落的红玉: "Time-Lost Ruby",
  时迭红宝石: "Time-Lost Ruby",
  时光消逝红宝石: "Time-Lost Ruby",
  失落的翡翠: "Time-Lost Emerald",
  时迭绿宝石: "Time-Lost Emerald",
  时光消逝翠绿珠宝: "Time-Lost Emerald",
  失落的蓝玉: "Time-Lost Sapphire",
  时迭蓝宝石: "Time-Lost Sapphire",
  时光消逝蓝宝石: "Time-Lost Sapphire",
  失落的宝钻: "Time-Lost Diamond",
  时迭钻石: "Time-Lost Diamond",
  失落时光钻石: "Time-Lost Diamond",
  终极生命药剂: "Ultimate Life Flask",
  终极魔力药剂: "Ultimate Mana Flask",
  巨大魔力药剂: "Gargantuan Mana Flask",
  恢弘魔力药剂: "Gargantuan Mana Flask",
  抗毒咒符: "Antidote Charm",
  解毒咒符: "Antidote Charm",
  解毒护符: "Antidote Charm",
  根基咒符: "Grounding Charm",
  接地咒符: "Grounding Charm",
  接地护符: "Grounding Charm",
  解冻咒符: "Thawing Charm",
  解冻护符: "Thawing Charm",
  融冰咒符: "Thawing Charm",
  磐石咒符: "Stone Charm",
  浸润咒符: "Dousing Charm",
  黄金咒符: "Golden Charm",
  紫晶戒指: "Amethyst Ring",
  裂隙戒指: "Breach Ring",
  裂痕戒指: "Breach Ring",
  棱光戒指: "Prismatic Ring",
  红玉戒指: "Ruby Ring",
  蓝玉戒指: "Sapphire Ring",
  黄玉戒指: "Topaz Ring",
  金光戒指: "Gold Ring",
  活力戒指: "Vitalic Ring",
  生机戒指: "Vitalic Ring",
  维生之戒: "Vitalic Ring",
  日曜项链: "Solar Amulet",
  太阳项链: "Solar Amulet",
  日耀项链: "Solar Amulet",
  恒星项链: "Stellar Amulet",
  琥珀项链: "Amber Amulet",
  翠玉项链: "Jade Amulet",
  海玉项链: "Lapis Amulet",
  血石项链: "Bloodstone Amulet",
  赤红项链: "Crimson Amulet",
  万用腰带: "Utility Belt",
  实用腰带: "Utility Belt",
  重革腰带: "Heavy Belt",
  双重腰带: "Double Belt",
  双弦弓: "Dualstring Bow",
  双联战弩: "Dyad Crossbow",
  双生十字弓: "Dyad Crossbow",
  轰鸣十字弓: "Dyad Crossbow",
  双灵战弩: "Gemini Crossbow",
  双子十字弓: "Gemini Crossbow",
  围攻十字弓: "Bombard Crossbow",
  攻城十字弓: "Siege Crossbow",
  调谐法杖: "Attuned Wand",
  调和法杖: "Attuned Wand",
  精绝法杖: "Attuned Wand",
  虹吸法杖: "Siphoning Wand",
  挥发法杖: "Volatile Wand",
  宽头箭袋: "Broadhead Quiver",
  火羽箭袋: "Fire Quiver",
  加固塔盾: "Braced Tower Shield",
  塔赫亚塔盾: "Tawhoan Tower Shield",
  硬木圆盾: "Hardwood Targe",
  潜行外套: "Swiftstalker Coat",
  猎鹰外套: "Falconer's Jacket",
  先祖长袍: "Vile Robe",
  朝圣者长衣: "Pilgrim Vestments",
  朝圣者法衣: "Pilgrim Vestments",
  束带长靴: "Cinched Boots",
  毒蝰帽: "Viper Cap",
  巴洛克手套: "Baroque Gloves",
  守护之臂: "Guarding Arm",
  守卫之臂: "Guarding Arm",
  战斗之臂: "Combat Arm",
  施法之臂: "Caster Arm",
  衰老之臂: "Decrepifying Arm",
  偏转之臂: "Deflective Arm",
  指挥之臂: "Commanding Arm",
  闪避之腿: "Evasive Leg",
  疾跑之腿: "Sprinters Leg",
  稳健之腿: "Sturdy Leg",
  稳步之腿: "Surefooted Leg",
  沉着之腿: "Calm Leg",
  恢复之腿: "Restorative Leg",
  庇护之剑: "Sanctuary Sword",
};

export const BUNDLED_COMMON_UNIQUES: Readonly<Record<string, string>> = {
  无根之源: "From Nothing",
  无尽之钻: "From Nothing",
  虚无: "From Nothing",
  妄想症: "Megalomaniac",
  独创: "Ingenuity",
  信念的棱镜: "Prism of Belief",
  拉维安加之灵: "Lavianga's Spirits",
  收缩指令: "Constricting Command",
  贝拉的苦楚: "Beira's Anguish",
  阿维尔之轮: "Arvil's Wheel",
  遍洒晨辉: "Enfolding Dawn",
  双生视界: "Double Vision",
  猎首: "Headhunter",
  掌控蜕变: "Controlled Metamorphosis",
  对抗黑暗: "Against the Darkness",
  永生之恨: "Undying Hate",
  无生之辱: "Morior Invictus",
  莫里奥的不可战胜: "Morior Invictus",
  黑暗王座: "Darkness Enthroned",
  智行之手: "Hand of Wisdom and Action",
  苍白王谕: "Pale Sovereign's Demand",
  蒼白君主的號令: "Pale Sovereign's Demand",
  苍白君主的号令: "Pale Sovereign's Demand",
  翠绿獠牙: "Greentusk",
};

export function resolveClassSpecPure(
  rawClassName: string,
  extraSpecs: readonly ClassSpec[] = [],
): ClassSpec | null {
  const cleaned = rawClassName.trim();
  if (cleaned.length === 0) {
    return null;
  }
  const byKey = new Map<string, ClassSpec>();
  for (const spec of [...CLASS_SPECS, ...extraSpecs]) {
    const key = (spec.ascendancyName || spec.className).toLowerCase();
    byKey.set(key, spec);
    if (spec.ascendancyInternalId.length > 0) {
      byKey.set(spec.ascendancyInternalId.toLowerCase(), spec);
    }
  }
  const direct = byKey.get(cleaned.toLowerCase());
  if (direct !== undefined) {
    return direct;
  }
  const coreEn = resolvePoe2ClassOrAscendancyEn(cleaned);
  if (coreEn !== undefined) {
    const coreHit = byKey.get(coreEn.toLowerCase());
    if (coreHit !== undefined) {
      return coreHit;
    }
  }
  const folded = foldHan(cleaned);
  const en = ownValue(CLASS_ZH_TO_EN, folded) ?? ownValue(CLASS_ZH_TO_EN, cleaned);
  return en !== undefined ? (byKey.get(en.toLowerCase()) ?? null) : null;
}

export function resolveJewelBaseFromMetadataId(rawId: string | null | undefined): string | null {
  if (rawId === undefined || rawId === null || rawId.trim().length === 0) {
    return null;
  }
  const norm = rawId.trim().replaceAll("\\", "/").toLowerCase();
  const direct = ownValue(JEWEL_METADATA_ID_TO_BASE, norm);
  if (direct !== undefined) {
    return direct;
  }
  if (norm.startsWith("metadata/items/jewels/")) {
    const tail = norm.split("/").pop() ?? "";
    const isRadius = tail.includes("radius") || tail.includes("timelost");
    if (tail.includes("diamond")) {
      return isRadius ? "Time-Lost Diamond" : "Diamond";
    }
    if (tail.includes("timeless")) {
      return "Timeless Jewel";
    }
    if (tail.includes("str") || tail.includes("ruby")) {
      return isRadius ? "Time-Lost Ruby" : "Ruby";
    }
    if (tail.includes("dex") || tail.includes("emerald")) {
      return isRadius ? "Time-Lost Emerald" : "Emerald";
    }
    if (tail.includes("int") || tail.includes("sapphire")) {
      return isRadius ? "Time-Lost Sapphire" : "Sapphire";
    }
  }
  return null;
}
