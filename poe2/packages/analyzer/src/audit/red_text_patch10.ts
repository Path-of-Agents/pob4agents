// SPDX-License-Identifier: GPL-3.0-only
import type { RedTextAffectedDimension } from "@pob4agents/schema";

/**
 * PoE2 1.0 new and reworked mechanics red-text classification rules.
 * Covers zero-modeled 1.0 player/ailment reworks, 6 new keystones, ascendancy
 * reworks, all four Duelist/Shadow 1.0 ascendancies (Master at Arms, Knight,
 * Assassin, Infiltrator), and global skill/support reworks.
 *
 * Every RegExp below is strictly linear O(n) (no nested quantifiers, no `.*`).
 */

const PATCH_1_0_DPS_PATTERNS: readonly RegExp[] = [
  /\b(?:necrotic\s+poison|opening\s+blows?|wither(?:ed|ing)|withering\s+disintegration|withered\s+collapse|critical\s+weakness|corrupted\s+blood|hazards?|impale[ds]?|surpassing|aftershocks?|added\s+attack\s+time|minimum\s+(?:attack|use)\s+time|trarthan\s+ingenuity|grenade\s+skills?|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|bonuses\s+gained\s+from\s+equipped\s+wand|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|tribute\s+of\s+beidat|vassal\s+of\s+k'?tash|summon\s+demon\s+magus|dominion\s+of\s+blood|exsanguinate|blood\s+(?:reservoir|vessel|boil)|sanguine\s+(?:tides|dominance)|crimson\s+beam|order\s+of\s+the\s+keepers|keeper\s+of\s+the\s+flame|shared\s+teachings|dreamer'?s\s+path|flame\s+training|unravelling|ancestral(?:ly)?\s+boost(?:ed)?|spirit\s+strikes?|ancestral\s+(?:spirits?|jadecaster|jade\s+hulk|warhorn)|maximum\s+glory|glory\s+(?:requirement|to\s+use|from\s+attacking)|banner\s+(?:aura|limit|skills?)|reload\s+in\s+the\s+background|barrage\s+of\s+grenades|consumes?\s+\d+\s+heat|overheats?|bolts?\s+reloaded|hollow\s+form|throwing\s+a\s+trap|attacks?\s+that\s+do\s+not\s+hit|traps?\b|shades?\b|shadow\s+(?:illusion|assault|extraction)|stealth\b|arcane\s+parry|gladiator'?s\s+prowess|echoing\s+strikes|blade\s+(?:conduit|of\s+night|vortex)|haemorrhage|seething\s+metal|worldcutter|grim\s+bargain|soul\s+(?:extraction|rend)|decaying\s+hex|profane\s+decay|danced\s+with\s+death)\b|(?<!\b(?:rage|combo)\s)\bdecay\b/i,
  // Duelist 1.0 Ascendancies (Master at Arms & Knight)
  /\b(?:thrown\s+weapon(?:'s)?|additional\s+weapon\s+set|weapon\s+mastery\s+for\s+each\s+weapon\s+set|redblade-forged|forged\s+mirage|molten\s+eruptions?|forge\s+of\s+the\s+molten\s+one|tempest\s+of\s+the\s+snowy\s+peaks|tempests?\s+destroyed\s+by\s+projectiles|create\s+\d+\s+tempests?|tempests?\s+no\s+longer\s+copy|icy\s+slam|conduit\s+of\s+the\s+stormy\s+seas|brinerot\s+arc|sand\s+disks?|wind\s+blade|aggravate\s+bleeding|ambushing\s+(?:hits?|skills?)|final\s+strikes?\s+can\s+be\s+performed\s+twice|fissures?\s+branch\s+an\s+additional\s+time|repeatable\s+attacks?|additional\s+chance\s+to\s+chain|vampirically\s+boosted|parried\s+debuff|intimidate\s+enemies|strikes?\s+deal\s+splash\s+damage|generate\s+\d+\s+glory|honourbound(?:\s+blade)?|valour|liberator'?s\s+chariot|(?:maraketh|karui|vaal|ezomyte|kalguuran)\s+standard|summon\s+squire)\b/i,
  // Shadow 1.0 Ascendancies (Assassin & Infiltrator)
  /\b(?:soul\s+contracts?|prospero'?s\s+coins?|reaper'?s\s+touch|killstreak|darkness\s+remnants?|shadowcloak|consume\s+darkness|bloodstalker|stolen\s+sight|impales?\s+inflicted\s+are\s+spectral|spectral\s+impales?|neurotoxin|dart\s+traps?|maligaro'?s\s+perfection|izaro'?s\s+prototype|cadigan'?s\s+masterwork|are\s+detonators?|detonated\s+by\s+detonators?)\b|\+\d+\s+cooldown\s+uses?\b/i,
];

const PATCH_1_0_EHP_PATTERNS: readonly RegExp[] = [
  /\b(?:embrace\s+the\s+night|nightguard|corrupted\s+blood|sorcery\s+ward|obsessive\s+rituals|indomitable\s+will|unwavering\s+will|emergency\s+aid|companions?\s+use\s+your\s+life\s+flasks?|cloak\s+of\s+darkness|unwavering\s+stance|pain\s+attunement|dance\s+with\s+death|danced\s+with\s+death|covenant\s+of\s+(?:ghorr|gula|k'?tash|kotashe)|wooden\s+wall|taken\s+from\s+your\s+nearest\s+totem|ancestral\s+spirit\s+turtle|banner\s+aura|stealth\b|parr(?:y|ied|ying)|sprinting)\b/i,
  // Duelist 1.0 Ascendancies (Master at Arms & Knight)
  /\b(?:prevent\s+\d+(?:\.\d+)?%\s+of\s+life\s+loss\s+from\s+hits|life\s+loss\s+from\s+hits\s+per\s+rage|life\s+leech\s+can\s+overflow\s+maximum\s+life|maximum\s+darkness|parried\s+debuff|honourbound|valour|liberator'?s\s+chariot|(?:maraketh|karui|vaal|ezomyte|kalguuran)\s+standard|summon\s+squire)\b/i,
  // Shadow 1.0 Ascendancies (Assassin & Infiltrator)
  /\b(?:darkness\s+(?:per\s+second|remnants?)|shadowcloak|into\s+the\s+shadows|taken\s+from\s+your\s+nearest\s+shade(?:'s)?\s+life|scapegoat|runic\s+ward|stolen\s+sight|cadigan'?s\s+masterwork)\b/i,
];

const PATCH_1_0_SUSTAIN_PATTERNS: readonly RegExp[] = [
  /\b(?:embrace\s+the\s+night|nightguard|trarthan\s+ingenuity|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|emergency\s+aid|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|blood\s+(?:reservoir|vessel)|sanguine\s+(?:tides|dominance)|skills?\s+used\s+by\s+totems?|cost\s+efficiency\s+of\s+skills?\s+used\s+by\s+totems?|totems?\s+(?:use\s+your\s+cooldown|consume\s+your\s+(?:charges?|infusions?))|pay\s+their\s+costs?\s+on\s+skill\s+use|mana\s+flask\s+charges?|life\s+flasks?\s+when\s+reaching\s+low\s+life|draining\s+your\s+(?:mana|life|energy\s+shield))\b/i,
  // Duelist & Shadow 1.0 Ascendancy resources (Rage life-loss delay, Vampiric, Glory/Valour, Darkness, Runic Ward cost)
  /\b(?:prevent\s+\d+(?:\.\d+)?%\s+of\s+life\s+loss\s+from\s+hits|life\s+leech\s+can\s+overflow\s+maximum\s+life|maximum\s+darkness|vampirically\s+boosted|generate\s+\d+\s+glory|valour|glory\s+consumed|darkness\s+(?:per\s+second|remnants?)|shadowcloak|consume\s+darkness|runic\s+ward\s+cost\s+efficiency|no\s+reservation)\b/i,
];

const PATCH_1_0_CORE_MECHANIC_PATTERNS: readonly RegExp[] = [
  /\b(?:embrace\s+the\s+night|nightguard|reserved\s+from\s+nightguard|necrotic\s+poison|poison(?:s)?\s+(?:you\s+inflict\s+)?(?:to\s+be|are|is)\s+necrotic|opening\s+blows?|withering\s+disintegration|withered\s+collapse|withered\s+you\s+inflict\s+also|withered\s+(?:applies|inflicts|debuff|stacks?)|inflicts?\s+withered|critical\s+weakness|corrupted\s+blood|extract(?:s|ed|ing)?\s+impale|impale\s+(?:explosion|stored\s+damage|limit)|cannot\s+extract\s+impale|inflicts?\s+impale|inflicts?\b[^\n]{0,20}\bexposure|(?:elemental|fire|cold|lightning)\s+exposure|exposure\s+applies|hazards?\b[^\n]{0,40}\b(?:armed|rearm|trigger(?:ed|ing|s)?|detonat(?:e|ed|ion))|only\s+(?:be\s+)?triggered\s+while\s+(?:they\s+are\s+)?armed|inflicts?\b[^\n]{0,30}\bdecay\b|removes?\s+decay\b|decay\s+per\s+second|decay\s+inflicted|profane\s+decay|decaying\s+hex|soul\s+(?:extraction|rend)|trarthan\s+ingenuity|grenade\s+skills?\s+(?:with\s+any|require\s+consuming)|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|emergency\s+aid|companions?\s+use\s+your\s+life\s+flasks?|sorcery\s+ward|obsessive\s+rituals|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|tribute\s+of\s+beidat|vassal\s+of\s+k'?tash|summon\s+demon\s+magus|dominion\s+of\s+blood|exsanguinate|blood\s+(?:reservoir|vessel)|sanguine\s+(?:tides|dominance)|crimson\s+beam|order\s+of\s+the\s+keepers|keeper\s+of\s+the\s+flame|shared\s+teachings|dreamer'?s\s+path|flame\s+training|unravelling|chaos\s+damage\s+also\s+contributes\s+to\s+(?:freeze|flammability|ignite|shock)|surpassing\s+chance|slam\s+skills?\b[^\n]{0,40}\baftershocks?|cause\s+(?:an\s+)?(?:additional\s+)?aftershocks?|ancestral(?:ly)?\s+boost(?:ed)?|spirit\s+strikes?|reload\s+in\s+the\s+background|barrage\s+of\s+grenades|consumes?\s+1\s+cooldown\s+per\s+grenade|skills?\s+used\s+by\s+totems?|totems?\s+(?:use\s+your\s+cooldown|consume\s+your\s+(?:charges?|infusions?))|store\s+up\s+to\s+double\s+their\s+maximum\s+glory|no\s+shared\s+global\s+limit|matching\s+the\s+skill\s+it\s+is\s+supporting|hollow\s+form|attacks?\s+that\s+do\s+not\s+hit|trap(?:'s)?\s+triggered\s+skill|shadow\s+(?:illusion|assault|extraction)|cloak\s+of\s+darkness|grim\s+bargain|arcane\s+parry|danced\s+with\s+death|does\s+not\s+break\s+stealth|added\s+attack\s+time)\b/i,
  // Duelist 1.0 Ascendancies (Master at Arms & Knight)
  /\b(?:thrown\s+weapon(?:'s)?|additional\s+weapon\s+set|weapon\s+mastery\s+for\s+each\s+weapon\s+set|redblade-forged|forged\s+mirage|molten\s+eruptions?|forge\s+of\s+the\s+molten\s+one|tempest\s+of\s+the\s+snowy\s+peaks|tempests?\s+destroyed\s+by\s+projectiles|create\s+\d+\s+tempests?|tempests?\s+no\s+longer\s+copy|icy\s+slam|conduit\s+of\s+the\s+stormy\s+seas|brinerot\s+arc|freeze\s+you\s+inflict\s+can\s+be\s+consumed|ignites?\s+you\s+inflict\s+spread|targets?\s+you\s+electrocute\s+are\s+shocked|does\s+not\s+contribute\s+to\s+shock|cold\s+damage\s+from\s+hits\s+also\s+contributes\s+to\s+flammability|sand\s+disks?|wind\s+blade|aggravate\s+bleeding|added\s+physical\s+damage\s+equal\s+to\s+\d+%\s+of\s+their\s+life\s+cost|using\s+a\s+mana\s+flask\s+grants?\s+guard\s+equal\s+to|life\s+loss\s+from\s+hits\s+per\s+rage|life\s+leech\s+can\s+overflow\s+maximum\s+life|empowered\s+attacks?\s+impale|ambushing\s+hits?|blood\s+loss\s+on\s+enemies\s+leeched|final\s+strikes?\s+can\s+be\s+performed\s+twice|fissures?\s+branch\s+an\s+additional\s+time|repeatable\s+attacks?|vampirically\s+boosted|strikes?\s+deal\s+splash\s+damage|honourbound(?:\s+blade)?|gain\s+\d+\s+valour|liberator'?s\s+chariot|(?:maraketh|karui|vaal|ezomyte|kalguuran)\s+standard|summon\s+squire|gain\s+guard\s+for\s+\d+\s+seconds?\s+equal\s+to\s+\d+%\s+of\s+damage\s+blocked)\b/i,
  // Shadow 1.0 Ascendancies (Assassin & Infiltrator)
  /\b(?:soul\s+contracts?|prospero'?s\s+coins?|reaper'?s\s+touch|killstreak|cannot\s+inflict\s+non-necrotic\s+poison|re-inflicted\s+as\s+necrotic\s+poison|darkness\s+(?:per\s+second|remnants?)|shadowcloak|bloodstalker|into\s+the\s+shadows|taken\s+from\s+your\s+nearest\s+shade(?:'s)?\s+life|scapegoat|maximum\s+runic\s+ward\s+per|runic\s+ward\s+cost\s+efficiency|stolen\s+sight|impales?\s+inflicted\s+are\s+spectral|spectral\s+impales?|neurotoxin|dart\s+traps?|maligaro'?s\s+perfection|izaro'?s\s+prototype|cadigan'?s\s+masterwork|are\s+detonators?|detonated\s+by\s+detonators?|skills?\s+with\s+cooldowns?\s+have\s+\+\d+\s+cooldown\s+uses?)\b/i,
];

/**
 * Mechanics that represent genuine two-sided trade-offs (upside paired with a
 * resource, defense, or playstyle penalty) so directionHint stays `uncertain`.
 */
const PATCH_1_0_TRADE_OFF_PATTERNS: readonly RegExp[] = [
  /\b(?:embrace\s+the\s+night|nightguard|trarthan\s+ingenuity|grenade\s+skills?\s+require\s+consuming|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|withering\s+disintegration|withered\s+collapse|withered\s+you\s+inflict\s+also|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|pain\s+attunement|dance\s+with\s+death|danced\s+with\s+death|ancestral(?:ly)?\s+boost(?:ed)?|corrupted\s+blood)\b/i,
  /\b(?:tempests?\s+no\s+longer\s+copy|with\s+\d+%\s+less\s+durability|does\s+not\s+contribute\s+to\s+shock|lose\s+that\s+much\s+life\s+over|less\s+effects?\s+of\s+rage|cannot\s+inflict\s+non-necrotic\s+poison|re-inflicted\s+as\s+necrotic\s+poison)\b/i,
];

export interface Patch10UntranslatedStatRule {
  readonly label: string;
  readonly dimension: RedTextAffectedDimension;
  readonly keywords: readonly string[];
}

export const PATCH_1_0_UNTRANSLATED_STAT_RULES: readonly Patch10UntranslatedStatRule[] = [
  {
    label: "夜卫/拥抱黑夜",
    dimension: "ehp",
    keywords: ["夜卫", "夜衛", "拥抱黑夜", "擁抱黑夜", "nightguard", "embrace the night"],
  },
  {
    label: "腐化之血",
    dimension: "ehp",
    keywords: ["腐化之血", "腐化鮮血", "corrupted blood"],
  },
  {
    label: "凋零/衰败",
    dimension: "dps",
    keywords: [
      "凋零",
      "凋零崩解",
      "衰败",
      "衰敗",
      "坏死中毒",
      "壞死中毒",
      "先手一击",
      "先手一擊",
      "暴击弱点",
      "暴擊弱點",
      "穿刺",
      "withered",
      "necrotic poison",
      "opening blows",
      "critical weakness",
      "impale",
    ],
  },
  {
    label: "战旗/荣耀/图腾/陷阱",
    dimension: "mechanics",
    keywords: [
      "荣耀",
      "榮耀",
      "战旗",
      "戰旗",
      "图腾",
      "圖騰",
      "陷阱",
      "暗影",
      "潜行",
      "潛行",
      "先祖加持",
      "glory",
      "banner",
      "totem",
      "trap",
      "stealth",
    ],
  },
  {
    label: "投掷武器/战帮/武器专精",
    dimension: "dps",
    keywords: [
      "投掷武器",
      "投擲武器",
      "武器大师",
      "武器大師",
      "武器专精",
      "武器專精",
      "第三武器套",
      "额外武器套",
      "額外武器套",
      "战帮",
      "戰幫",
      "赤刃",
      "哑风",
      "啞風",
      "盐腐",
      "鹽腐",
      "thrown weapon",
      "weapon mastery",
      "redblade-forged",
      "forged mirage",
    ],
  },
  {
    label: "护卫/符文结界/荣耀值",
    dimension: "ehp",
    keywords: [
      "护卫",
      "護衛",
      "符文结界",
      "符文結界",
      "替死暗影",
      "暗影披风",
      "暗影披風",
      "暗影分担",
      "暗影分擔",
      "荣耀值",
      "榮耀值",
      "英勇",
      "骑士",
      "騎士",
      "runic ward",
      "shadowcloak",
      "scapegoat",
      "valour",
      "honourbound",
    ],
  },
  {
    label: "黑暗资源/荣耀消耗",
    dimension: "sustain",
    keywords: [
      "黑暗残骸",
      "黑暗殘骸",
      "黑暗值",
      "回复黑暗",
      "回復黑暗",
      "荣耀值",
      "榮耀值",
      "符文结界消耗",
      "符文結界消耗",
      "darkness remnants",
      "regenerate darkness",
      "valour",
      "runic ward cost",
    ],
  },
  {
    label: "神经毒素/连杀/爆破器",
    dimension: "dps",
    keywords: [
      "神经毒素",
      "神經毒素",
      "幽灵穿刺",
      "幽靈穿刺",
      "连杀",
      "連殺",
      "爆破器",
      "飞镖陷阱",
      "飛鏢陷阱",
      "收割者之触",
      "收割者之觸",
      "普罗斯佩罗",
      "普羅斯佩羅",
      "灵魂契约",
      "靈魂契約",
      "neurotoxin",
      "spectral impale",
      "killstreak",
      "detonator",
      "dart traps",
      "reaper's touch",
      "prospero's coins",
      "soul contracts",
    ],
  },
];

export function isPatch10CoreMechanicLine(line: string): boolean {
  return PATCH_1_0_CORE_MECHANIC_PATTERNS.some((re) => re.test(line));
}

export function isPatch10TradeOffLine(line: string): boolean {
  return PATCH_1_0_TRADE_OFF_PATTERNS.some((re) => re.test(line));
}

export function classifyPatch10ExtraDimensions(line: string): readonly RedTextAffectedDimension[] {
  const dims: RedTextAffectedDimension[] = [];
  if (PATCH_1_0_DPS_PATTERNS.some((re) => re.test(line))) {
    dims.push("dps");
  }
  if (PATCH_1_0_EHP_PATTERNS.some((re) => re.test(line))) {
    dims.push("ehp");
  }
  if (PATCH_1_0_SUSTAIN_PATTERNS.some((re) => re.test(line))) {
    dims.push("sustain");
  }
  return dims;
}
