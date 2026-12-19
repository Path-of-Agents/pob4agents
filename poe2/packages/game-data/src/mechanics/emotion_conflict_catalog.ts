// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Darkness vs Rage static catalog tables verified against PoB2 v0.26.0
 * (`TreeData/1_0/tree.lua`, `Data/Skills/*.lua`, `Data/Gems.lua`, `Data/TradeSiteStats.lua`)
 * and PobTools-zh `gems.json` (zh-rCN / zh-rTW).
 */

export const DARKNESS_PASSIVE_NODE_IDS: ReadonlySet<number> = new Set([
  63282, // Dark Fortune (Assassin)
  10414, // Darkness Effect (Assassin)
  162, // Ambush Damage and Maximum Darkness
  20445, // Maximum Darkness
  50587, // Maximum Darkness
  47569, // A Debt to Darkness
  49819, // Commandments of Silence
  8478, // Weapon Mastery: Malice (Master at Arms)
]);

export const DARKNESS_PASSIVE_NODE_LABELS = new Map<number, string>([
  [63282, "Dark Fortune"],
  [10414, "Darkness Effect"],
  [162, "Ambush Damage and Maximum Darkness"],
  [20445, "Maximum Darkness"],
  [50587, "Maximum Darkness"],
  [47569, "A Debt to Darkness"],
  [49819, "Commandments of Silence"],
  [8478, "Weapon Mastery: Malice"],
]);

/** False-positive node IDs that must NEVER trigger 1.0 Darkness emotion-resource detection. */
export const DARKNESS_FALSE_POSITIVE_NODE_IDS: ReadonlySet<number> = new Set([
  14793, // Embrace the Night (Nightguard, replaced old Chayula Darkness)
  8957, // Right Hand of Darkness (chaos/minion)
  19644, // Left Hand of Darkness (chaos/minion)
  61267, // Mastered Darkness (Infernalist Demonflame)
]);

export const DARKNESS_FALSE_POSITIVE_NAMES_LOW: ReadonlySet<string> = new Set([
  "embrace the night",
  "embrace the darkness",
  "right hand of darkness",
  "left hand of darkness",
  "mastered darkness",
  "against the darkness",
  "darkness enthroned",
  "vestige of darkness",
  "拥抱黑夜",
  "拥抱黑暗",
  "抗衡黑暗",
  "黑暗王座",
]);

export const DARKNESS_SKILL_IDS_LOW: ReadonlySet<string> = new Set([
  "eclipseplayer",
  "grimbargainplayer",
  "cloakofdarknessplayer",
  "engulfedindarknessplayer",
  "engulfedindarknessfromhitwithchaosskillsplayer",
  "bladeofnightplayer",
  "duplicityplayer",
  "nightmareplayer",
  "nulltrapthrowplayer",
  "shadowextractionplayer",
  "supportconcealplayer",
  "supportdarktortureplayer",
]);

export const DARKNESS_SUPPORT_IDS_LOW: ReadonlySet<string> = new Set([
  "supportconcealplayer",
  "supportdarktortureplayer",
]);

export const DARKNESS_SKILL_NAMES_LOW: ReadonlySet<string> = new Set([
  "eclipse",
  "grim bargain",
  "cloak of darkness",
  "grasp of darkness",
  "blade of night",
  "duplicity",
  "nightmare",
  "null trap",
  "shadow extraction",
  "月蚀",
  "月蚀（辅）",
  "月蚀(辅)",
  "黑暗斗篷",
  "暗影斗篷",
  "影蔽防护",
  "黑暗之握",
  "黑暗抓握",
  "暗夜之刃",
  "阴森交易",
]);

export const DARKNESS_SUPPORT_NAMES_LOW: ReadonlySet<string> = new Set([
  "conceal",
  "dark torture",
  "隐匿",
  "暗黑折磨",
]);

/** Support gems that generate Rage for the player (conflict with 1.0 Darkness). */
export const RAGE_GAIN_SUPPORT_IDS_LOW: ReadonlySet<string> = new Set([
  "supportrageplayer",
  "supportrageplayertwo",
  "supportrageplayerthree",
  "supportbloodrageplayer",
  "supportragingcryplayer",
  "supportrelentlessrageplayer",
  "supporthelbrymshideplayer",
  "supportmedvedsfelling",
  "metadata/items/gems/skillgemragesupport",
  "metadata/items/gems/skillgembloodragesupport",
  "metadata/items/gems/skillgemragingcrysupport",
  "metadata/items/gems/skillgemrelentlessragesupport",
  "metadata/items/gems/skillgemhelbrymshidesupport",
  "metadata/items/gems/skillgemmedvedsfellingsupport",
]);

/** Folded/lowercased support gem names (EN + verified PobTools-zh CN/TW). */
export const RAGE_GAIN_SUPPORT_NAMES_LOW: ReadonlySet<string> = new Set([
  "rage",
  "rage i",
  "rage ii",
  "rage iii",
  "bloodthirst",
  "raging cry",
  "relentless rage",
  "helbrym's hide",
  "medved's felling",
  "fount of rage",
  "狂怒",
  "狂怒 i",
  "狂怒 ii",
  "狂怒 iii",
  "盛怒",
  "盛怒 i",
  "盛怒 ii",
  "盛怒 iii",
  "怒火",
  "怒火 i",
  "怒火 ii",
  "怒火 iii",
  "嗜血",
  "愤怒战吼",
  "狂怒战吼",
  "无尽怒火",
  "无情怒火",
  "赫尔布林的隐瞒",
  "海尔宾姆的躲藏",
  "梅德维德的砍伐",
  "梅德伟的殒落",
  "怒火源泉",
  "怒火之泉",
]);

export const INNER_RAGE_BRIDGE_IDS_LOW: ReadonlySet<string> = new Set([
  "supportdeathsfuryplayer",
  "metadata/items/gems/skillgemdeathsfurysupport",
  "metadata/items/gems/supportgeminnerrage",
  "deathsfurysupport",
]);

export const INNER_RAGE_BRIDGE_NAMES_LOW: ReadonlySet<string> = new Set([
  "inner rage",
  "内在怒火",
  "内蕴怒火",
]);

export interface ActiveRageSkillInfo {
  readonly canonicalName: string;
  readonly detail: string;
}

/** Active & persistent skills verified in PoB2 `Data/Skills/*.lua` to generate player Rage. */
export const RAGE_GAIN_ACTIVE_SKILL_IDS = new Map<string, ActiveRageSkillInfo>([
  [
    "eternalrageplayer",
    {
      canonicalName: "Eternal Rage",
      detail: "Persistent buff constantly regenerates Rage while active",
    },
  ],
  [
    "metadata/items/gems/skillgemeternalrage",
    {
      canonicalName: "Eternal Rage",
      detail: "Persistent buff constantly regenerates Rage while active",
    },
  ],
  [
    "ferociousroarmetaplayer",
    {
      canonicalName: "Ferocious Roar",
      detail: "Warcry immediately grants Rage when enemies are nearby",
    },
  ],
  [
    "metadata/items/gems/skillgemferociousroar",
    {
      canonicalName: "Ferocious Roar",
      detail: "Warcry immediately grants Rage when enemies are nearby",
    },
  ],
  ["bearmaulplayer", { canonicalName: "Maul", detail: "Bear attack generates Rage on Attack Hit" }],
  [
    "metadata/items/gems/skillgembearmaul",
    { canonicalName: "Maul", detail: "Bear attack generates Rage on Attack Hit" },
  ],
  [
    "bearfuryofthemountainplayer",
    {
      canonicalName: "Fury of the Mountain",
      detail: "Bear attack generates Rage on Attack Hit",
    },
  ],
  [
    "metadata/items/gems/skillgembearfuryofthemountain",
    {
      canonicalName: "Fury of the Mountain",
      detail: "Bear attack generates Rage on Attack Hit",
    },
  ],
  [
    "walkingcalamityplayer",
    {
      canonicalName: "Walking Calamity",
      detail: "Generates Rage regeneration while active",
    },
  ],
  [
    "metadata/items/gems/skillgemwalkingcalamity",
    {
      canonicalName: "Walking Calamity",
      detail: "Generates Rage regeneration while active",
    },
  ],
  [
    "sanguinerevelryplayer",
    {
      canonicalName: "Sanguine Revelry",
      detail: "Hateful Remnant pickups grant Rage while active",
    },
  ],
  [
    "metadata/items/gems/skillgemsanguinerevelry",
    {
      canonicalName: "Sanguine Revelry",
      detail: "Hateful Remnant pickups grant Rage while active",
    },
  ],
]);

/** Folded/lowercased active Rage-gaining skill names (EN + verified PobTools-zh CN/TW). */
export const RAGE_GAIN_ACTIVE_SKILL_NAMES = new Map<string, ActiveRageSkillInfo>([
  [
    "eternal rage",
    { canonicalName: "Eternal Rage", detail: "Constantly regenerates Rage while active" },
  ],
  [
    "永恒狂怒",
    { canonicalName: "Eternal Rage", detail: "Constantly regenerates Rage while active" },
  ],
  [
    "无尽怒火",
    { canonicalName: "Eternal Rage", detail: "Constantly regenerates Rage while active" },
  ],
  [
    "ferocious roar",
    { canonicalName: "Ferocious Roar", detail: "Grants Rage when enemies are nearby" },
  ],
  ["凶蛮咆哮", { canonicalName: "Ferocious Roar", detail: "Grants Rage when enemies are nearby" }],
  ["凶猛怒吼", { canonicalName: "Ferocious Roar", detail: "Grants Rage when enemies are nearby" }],
  ["maul", { canonicalName: "Maul", detail: "Generates Rage on Attack Hit" }],
  ["重殴", { canonicalName: "Maul", detail: "Generates Rage on Attack Hit" }],
  ["爪击", { canonicalName: "Maul", detail: "Generates Rage on Attack Hit" }],
  [
    "fury of the mountain",
    { canonicalName: "Fury of the Mountain", detail: "Generates Rage on Attack Hit" },
  ],
  ["山岳之怒", { canonicalName: "Fury of the Mountain", detail: "Generates Rage on Attack Hit" }],
  ["山岭之怒", { canonicalName: "Fury of the Mountain", detail: "Generates Rage on Attack Hit" }],
  [
    "walking calamity",
    { canonicalName: "Walking Calamity", detail: "Generates Rage regeneration while active" },
  ],
  [
    "灾厄行者",
    { canonicalName: "Walking Calamity", detail: "Generates Rage regeneration while active" },
  ],
  [
    "行走灾厄",
    { canonicalName: "Walking Calamity", detail: "Generates Rage regeneration while active" },
  ],
  [
    "sanguine revelry",
    { canonicalName: "Sanguine Revelry", detail: "Grants Rage on Hateful Remnant pickup" },
  ],
  [
    "嗜血狂宴",
    { canonicalName: "Sanguine Revelry", detail: "Grants Rage on Hateful Remnant pickup" },
  ],
  [
    "腥红狂欢",
    { canonicalName: "Sanguine Revelry", detail: "Grants Rage on Hateful Remnant pickup" },
  ],
]);

export interface KnownRageUniqueInfo {
  readonly name: string;
  readonly defaultRequiredStr?: number | undefined;
}

export const KNOWN_RAGE_UNIQUES = new Map<string, KnownRageUniqueInfo>([
  ["meginord's girdle", { name: "Meginord's Girdle", defaultRequiredStr: 200 }],
  ["梅吉诺德的力量泉源", { name: "Meginord's Girdle", defaultRequiredStr: 200 }],
  ["bristleboar", { name: "Bristleboar" }],
  ["棘体猪肤", { name: "Bristleboar" }],
  ["blood of the warrior", { name: "Blood of the Warrior" }],
  ["hateforge", { name: "Hateforge" }],
  ["怨恨锻炉", { name: "Hateforge" }],
  ["horns of bynden", { name: "Horns of Bynden" }],
  ["wings of caelyn", { name: "Wings of Caelyn" }],
]);

/**
 * Official Trade2 stat ID suffixes verified in PoB2 `Data/TradeSiteStats.lua` to grant
 * player Rage (excludes ally/companion/minion, Max Rage, and decay-only stats).
 */
export const RAGE_GAIN_TRADE_STAT_SUFFIXES: ReadonlySet<string> = new Set([
  "stat_2709367754", // Gain # Rage on Melee Hit
  "stat_3292710273", // Gain # Rage when Hit by an Enemy
  "stat_2258007247", // Gain # Rage on Hit
  "stat_630587372", // Gain # Rage per second while Sprinting
  "stat_1466716929", // Gain # Rage (legacy/variant Rage gain)
  "stat_555311715", // Gain # Rage when Hit by an Enemy during effect
  "stat_3342433734", // Gain # Rage when any Life Flask effect ends if you have at least 200 Strength
  "stat_2934385135", // Gain # Rage when you kill an enemy affected by Abyssal Wasting
  "stat_2853314994", // Regenerate # Rage per second
  "stat_2969557004", // Notable Passive Skills in Radius also grant Gain # Rage on Melee Hit
  "stat_2131720304", // Notable Passive Skills in Radius also grant Gain # Rage when Hit by an Enemy
  "stat_1725749947", // Grants # Rage on Hit
  "stat_1531223780", // Warcries grant # Rage per 5 Power of Enemies in range
  "stat_3816212813", // Bonded: Gain # Rage on Melee Hit
  "eternal_rage", // Grants Skill: Level # Eternal Rage
]);
