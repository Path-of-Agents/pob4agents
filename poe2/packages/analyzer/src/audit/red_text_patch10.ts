// SPDX-License-Identifier: GPL-3.0-only
import type { RedTextAffectedDimension } from "@pob4agents/schema";

/**
 * PoE2 1.0 new and reworked mechanics red-text classification rules.
 * Covers zero-modeled 1.0 player/ailment reworks, 6 new keystones, ascendancy
 * reworks, new classes (The Duelist / The Shadow), and global skill/support reworks.
 */

const PATCH_1_0_DPS_RE =
  /\b(?:necrotic\s+poison|opening\s+blows?|wither(?:ed|ing)|withering\s+disintegration|withered\s+collapse|critical\s+weakness|corrupted\s+blood|hazards?|impale[ds]?|surpassing|aftershocks?|added\s+attack\s+time|minimum\s+(?:attack|use)\s+time|trarthan\s+ingenuity|grenade\s+skills?|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|bonuses\s+gained\s+from\s+equipped\s+wand|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|tribute\s+of\s+beidat|vassal\s+of\s+k'?tash|summon\s+demon\s+magus|dominion\s+of\s+blood|exsanguinate|blood\s+(?:reservoir|vessel|boil)|sanguine\s+(?:tides|dominance)|crimson\s+beam|order\s+of\s+the\s+keepers|keeper\s+of\s+the\s+flame|shared\s+teachings|dreamer'?s\s+path|flame\s+training|unravelling|ancestral(?:ly)?\s+boost(?:ed)?|spirit\s+strikes?|ancestral\s+(?:spirits?|jadecaster|jade\s+hulk|warhorn)|maximum\s+glory|glory\s+(?:requirement|to\s+use|from\s+attacking)|banner\s+(?:aura|limit|skills?)|reload\s+in\s+the\s+background|barrage\s+of\s+grenades|consumes?\s+\d+\s+heat|overheats?|bolts?\s+reloaded|hollow\s+form|throwing\s+a\s+trap|attacks?\s+that\s+do\s+not\s+hit|traps?\b|shades?\b|shadow\s+(?:illusion|assault|extraction)|stealth\b|arcane\s+parry|gladiator'?s\s+prowess|echoing\s+strikes|blade\s+(?:conduit|of\s+night|vortex)|haemorrhage|seething\s+metal|worldcutter|grim\s+bargain|soul\s+(?:extraction|rend)|decaying\s+hex|profane\s+decay|danced\s+with\s+death)\b|(?<!\b(?:rage|combo)\s)\bdecay\b/i;

const PATCH_1_0_EHP_RE =
  /\b(?:embrace\s+the\s+night|nightguard|corrupted\s+blood|sorcery\s+ward|obsessive\s+rituals|indomitable\s+will|unwavering\s+will|emergency\s+aid|companions?\s+use\s+your\s+life\s+flasks?|cloak\s+of\s+darkness|unwavering\s+stance|pain\s+attunement|dance\s+with\s+death|danced\s+with\s+death|covenant\s+of\s+(?:ghorr|gula|k'?tash|kotashe)|wooden\s+wall|taken\s+from\s+your\s+nearest\s+totem|ancestral\s+spirit\s+turtle|banner\s+aura|stealth\b|parr(?:y|ied|ying)|sprinting)\b/i;

const PATCH_1_0_SUSTAIN_RE =
  /\b(?:embrace\s+the\s+night|nightguard|trarthan\s+ingenuity|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|emergency\s+aid|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|blood\s+(?:reservoir|vessel)|sanguine\s+(?:tides|dominance)|skills?\s+used\s+by\s+totems?|cost\s+efficiency\s+of\s+skills?\s+used\s+by\s+totems?|totems?\s+(?:use\s+your\s+cooldown|consume\s+your\s+(?:charges?|infusions?))|pay\s+their\s+costs?\s+on\s+skill\s+use|mana\s+flask\s+charges?|life\s+flasks?\s+when\s+reaching\s+low\s+life|draining\s+your\s+(?:mana|life|energy\s+shield))\b/i;

const PATCH_1_0_CORE_MECHANIC_RE =
  /\b(?:embrace\s+the\s+night|nightguard|reserved\s+from\s+nightguard|necrotic\s+poison|poison(?:s)?\s+(?:you\s+inflict\s+)?(?:to\s+be|are|is)\s+necrotic|opening\s+blows?|withering\s+disintegration|withered\s+collapse|withered\s+you\s+inflict\s+also|withered\s+(?:applies|inflicts|debuff|stacks?)|inflicts?\s+withered|critical\s+weakness|corrupted\s+blood|extract(?:s|ed|ing)?\s+impale|impale\s+(?:explosion|stored\s+damage|limit)|cannot\s+extract\s+impale|inflicts?\s+impale|inflicts?\b[^\n]{0,20}\bexposure|(?:elemental|fire|cold|lightning)\s+exposure|exposure\s+applies|hazards?\b[^\n]{0,40}\b(?:armed|rearm|trigger(?:ed|ing|s)?|detonat(?:e|ed|ion))|only\s+(?:be\s+)?triggered\s+while\s+(?:they\s+are\s+)?armed|inflicts?\b[^\n]{0,30}\bdecay\b|removes?\s+decay\b|decay\s+per\s+second|decay\s+inflicted|profane\s+decay|decaying\s+hex|soul\s+(?:extraction|rend)|trarthan\s+ingenuity|grenade\s+skills?\s+(?:with\s+any|require\s+consuming)|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|emergency\s+aid|companions?\s+use\s+your\s+life\s+flasks?|sorcery\s+ward|obsessive\s+rituals|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|tribute\s+of\s+beidat|vassal\s+of\s+k'?tash|summon\s+demon\s+magus|dominion\s+of\s+blood|exsanguinate|blood\s+(?:reservoir|vessel)|sanguine\s+(?:tides|dominance)|crimson\s+beam|order\s+of\s+the\s+keepers|keeper\s+of\s+the\s+flame|shared\s+teachings|dreamer'?s\s+path|flame\s+training|unravelling|chaos\s+damage\s+also\s+contributes\s+to\s+(?:freeze|flammability|ignite|shock)|surpassing\s+chance|slam\s+skills?\b[^\n]{0,40}\baftershocks?|cause\s+(?:an\s+)?(?:additional\s+)?aftershocks?|ancestral(?:ly)?\s+boost(?:ed)?|spirit\s+strikes?|reload\s+in\s+the\s+background|barrage\s+of\s+grenades|consumes?\s+1\s+cooldown\s+per\s+grenade|skills?\s+used\s+by\s+totems?|totems?\s+(?:use\s+your\s+cooldown|consume\s+your\s+(?:charges?|infusions?))|store\s+up\s+to\s+double\s+their\s+maximum\s+glory|no\s+shared\s+global\s+limit|matching\s+the\s+skill\s+it\s+is\s+supporting|hollow\s+form|attacks?\s+that\s+do\s+not\s+hit|trap(?:'s)?\s+triggered\s+skill|shadow\s+(?:illusion|assault|extraction)|cloak\s+of\s+darkness|grim\s+bargain|arcane\s+parry|danced\s+with\s+death|does\s+not\s+break\s+stealth|added\s+attack\s+time)\b/i;

/**
 * Mechanics that represent genuine two-sided trade-offs (upside paired with a
 * resource, defense, or playstyle penalty) so directionHint stays `uncertain`.
 */
const PATCH_1_0_TRADE_OFF_RE =
  /\b(?:embrace\s+the\s+night|nightguard|trarthan\s+ingenuity|grenade\s+skills?\s+require\s+consuming|arcane\s+archery|equip\s+a\s+wand\s+while\s+wielding\s+a\s+bow|withering\s+disintegration|withered\s+collapse|withered\s+you\s+inflict\s+also|indomitable\s+will|unwavering\s+will|maximum\s+mana\s+to\s+your\s+stun\s+or\s+ailment\s+threshold|pyromantic\s+pact|while\s+you\s+have\s+high\s+mana|infernal\s+(?:covenant|pact)|covenant\s+of\s+(?:beidat|ghorr|gula|k'?tash|kotashe)|pain\s+attunement|dance\s+with\s+death|danced\s+with\s+death|ancestral(?:ly)?\s+boost(?:ed)?|corrupted\s+blood)\b/i;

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
];

export function isPatch10CoreMechanicLine(line: string): boolean {
  return PATCH_1_0_CORE_MECHANIC_RE.test(line);
}

export function isPatch10TradeOffLine(line: string): boolean {
  return PATCH_1_0_TRADE_OFF_RE.test(line);
}

export function classifyPatch10ExtraDimensions(line: string): readonly RedTextAffectedDimension[] {
  const dims: RedTextAffectedDimension[] = [];
  if (PATCH_1_0_DPS_RE.test(line)) {
    dims.push("dps");
  }
  if (PATCH_1_0_EHP_RE.test(line)) {
    dims.push("ehp");
  }
  if (PATCH_1_0_SUSTAIN_RE.test(line)) {
    dims.push("sustain");
  }
  return dims;
}
