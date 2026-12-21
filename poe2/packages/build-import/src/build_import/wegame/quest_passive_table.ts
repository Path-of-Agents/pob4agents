// SPDX-License-Identifier: GPL-3.0-only
import { normalizeQuestStatText, parseMultiLineDeltas, QUEST_STAT_EPS } from "./quest_atoms.js";

export interface WeGameQuestChoiceOption {
  readonly effectId: number;
  readonly name: string;
  readonly stats: readonly string[];
}

export interface WeGameFixedQuestPassive {
  readonly kind: "fixed";
  readonly hash: number;
  readonly passiveId: string;
  readonly name: string;
  readonly configKey: string | null;
  readonly statText: string;
}

export interface WeGameChoiceQuestPassive {
  readonly kind: "choice";
  readonly hash: number;
  readonly passiveId: string;
  readonly name: string;
  readonly configKey: string;
  readonly optionsHint: string;
  readonly options: readonly WeGameQuestChoiceOption[];
}

export type WeGameQuestPassiveSpec = WeGameFixedQuestPassive | WeGameChoiceQuestPassive;

export interface WeGameTreeQuestNodeInput {
  readonly nodeId: number;
  readonly name: string;
  readonly stringId: string;
  readonly isFreeAllocate: boolean;
  readonly isChoice: boolean;
  readonly stats: readonly string[];
  readonly options: readonly {
    readonly effectId: number;
    readonly name: string;
    readonly stats: readonly string[];
  }[];
}

/**
 * PoE2 1.0 permanent campaign (16) + Expedition Logbook (3) quest reward passives
 * (`isQuestReward = true`, `isFreeAllocate = true` in PoB2 `v0.27.0+` `TreeData/1_0/tree.lua`).
 */
export const WEGAME_QUEST_PASSIVE_ENTRIES: readonly WeGameQuestPassiveSpec[] = [
  {
    kind: "fixed",
    hash: 34570,
    passiveId: "QuestFlagRewardPassiveCroneDropUsed",
    name: "Head of the Winter Wolf",
    configKey: "questAct 1ClearfellBeira",
    statText: "+10% to Cold Resistance",
  },
  {
    kind: "fixed",
    hash: 46213,
    passiveId: "QuestFlagRewardPassiveSpiritDraught1Used",
    name: "Gembloom Skull",
    configKey: "questAct 1FreythornKing In The Mists",
    statText: "+30 to Spirit",
  },
  {
    kind: "fixed",
    hash: 17386,
    passiveId: "QuestFlagRewardPassiveManorGargoyleUsed",
    name: "Candlemass' Essence",
    configKey: "questAct 1Ogham ManorCandlemass",
    statText: "+20 to maximum Life",
  },
  {
    kind: "fixed",
    hash: 49308,
    passiveId: "QuestFlagRewardPassiveKinarhaShrineActivated",
    name: "Sisters of Garukhan",
    configKey: "questAct 2Spires of DesharSisters of Garukhan Shrine",
    statText: "+10% to Lightning Resistance",
  },
  {
    kind: "fixed",
    hash: 14354,
    passiveId: "QuestFlagRewardPassiveSpiritDraught2Used",
    name: "Gemrot Skull",
    configKey: "questAct 3Azak BogIgnagduk",
    statText: "+30 to Spirit",
  },
  {
    kind: "fixed",
    hash: 49123,
    passiveId: "QuestFlagRewardPassiveSoulCoreConsumableUsed",
    name: "The Flame Core",
    configKey: "questAct 3Jiquani's MachinariumBlackjaw",
    statText: "+10% to Fire Resistance",
  },
  {
    kind: "fixed",
    hash: 9654,
    passiveId: "QuestFlagRewardPassiveNavaliCorpseActivated",
    name: "Eye of Hinekora",
    configKey: "questAct 4Eye of HinekoraSilent Hall",
    statText: "5% increased Maximum Mana",
  },
  {
    kind: "fixed",
    hash: 48343,
    passiveId: "QuestFlagRewardPassiveWaterWheelVial-TitansHeadUsed",
    name: "Mysterious Vial",
    configKey: "questInterlude 2Khari CrossingMolten Shrine",
    statText: "5% increased maximum Life",
  },
  {
    kind: "fixed",
    hash: 55625,
    passiveId: "QuestFlagRewardPassiveGemcrustSkullUsed",
    name: "Gemcrust Skull",
    configKey: "questInterlude 3Kriar VillageLythara",
    statText: "+40 to Spirit",
  },
  // 3 Expedition Logbook permanent quest reward nodes (v0.27.0+ TreeData/1_0/tree.lua)
  {
    kind: "fixed",
    hash: 7753,
    passiveId: "QuestFlagRewardPassiveLogbookQuestRune3Used",
    name: "Uhtred's Boon",
    configKey: null,
    statText: "+10 to Spirit",
  },
  {
    kind: "fixed",
    hash: 44745,
    passiveId: "QuestFlagRewardPassiveLogbookQuestRune2Used_",
    name: "Vorana's Boon",
    configKey: null,
    statText: "+5% to all Elemental Resistances",
  },
  {
    kind: "fixed",
    hash: 57906,
    passiveId: "QuestFlagRewardPassiveLogbookQuestRune4Used__",
    name: "Medved's Boon",
    configKey: null,
    statText: "5% increased maximum Life\n5% increased maximum Mana",
  },
  {
    kind: "choice",
    hash: 22820,
    passiveId: "QuestFlagRewardPassiveMedallion",
    name: "Clan Relics",
    configKey: "questAct 2Valley of the TitansMedallion",
    optionsHint: "+1 Charm Slot + 30% Charm Charges / Duration",
    options: [
      {
        effectId: 59392,
        name: "Kabala Clan Relic",
        stats: ["+1 Charm Slot", "30% increased Charm Charges gained"],
      },
      {
        effectId: 53229,
        name: "Sun Clan Relic",
        stats: ["30% increased Charm Effect Duration", "+1 Charm Slot"],
      },
    ],
  },
  {
    kind: "choice",
    hash: 52660,
    passiveId: "QuestFlagRewardPassiveSnakeLadyPotion_",
    name: "Venom Draught",
    configKey: "questAct 3Venom CryptsVenom Draught",
    optionsHint: "25% Stun Threshold / 30% Ailment Threshold / 25% Mana Regen",
    options: [
      { effectId: 51539, name: "Venom Draught of Stone", stats: ["25% increased Stun Threshold"] },
      {
        effectId: 1322,
        name: "Venom Draught of the Veil",
        stats: ["30% increased Elemental Ailment Threshold"],
      },
      {
        effectId: 23584,
        name: "Venom Draught of Clarity",
        stats: ["25% increased Mana Regeneration Rate"],
      },
    ],
  },
  {
    kind: "choice",
    hash: 61963,
    passiveId: "QuestFlagRewardPassiveAct4Totem",
    name: "Karui Lesson",
    configKey: "questAct 4Eye of HinekoraTribal Medicine",
    optionsHint: "30% Global Defences / Armour-to-Ele + Deflection + ES Recharge",
    options: [
      {
        effectId: 53541,
        name: "Kaom's Lesson",
        stats: ["30% increased Armour, Evasion and Energy Shield"],
      },
      {
        effectId: 28333,
        name: "Rakiata's Lesson",
        stats: [
          "+15% of Armour also applies to Elemental Damage",
          "Gain Deflection Rating equal to 12% of Evasion Rating",
          "12% faster start of Energy Shield Recharge",
        ],
      },
    ],
  },
  {
    kind: "choice",
    hash: 30762,
    passiveId: "QuestFlagRewardPassiveTattoo1_",
    name: "Tattoo of Tawhoa",
    configKey: "questAct 4Halls Of The DeadTawhoa's Test",
    optionsHint: "+5 Dex / +5% Lightning Res",
    options: [
      { effectId: 27836, name: "Dexterity Tattoo of Tawhoa", stats: ["+5 to Dexterity"] },
      {
        effectId: 24890,
        name: "Lightning Tattoo of Tawhoa",
        stats: ["+5% to Lightning Resistance"],
      },
    ],
  },
  {
    kind: "choice",
    hash: 61559,
    passiveId: "QuestFlagRewardPassiveTattoo2",
    name: "Tattoo of Tasalio",
    configKey: "questAct 4Halls Of The DeadTasalio's Test",
    optionsHint: "+5 Int / +5% Cold Res",
    options: [
      { effectId: 29191, name: "Intelligence Tattoo of Tasalio", stats: ["+5 to Intelligence"] },
      { effectId: 37405, name: "Cold Tattoo of Tasalio", stats: ["+5% to Cold Resistance"] },
    ],
  },
  {
    kind: "choice",
    hash: 7855,
    passiveId: "QuestFlagRewardPassiveTattoo3",
    name: "Tattoo of Ngamahu",
    configKey: "questAct 4Halls Of The DeadNgamahu's Test",
    optionsHint: "+5 Str / +5% Fire Res",
    options: [
      { effectId: 28411, name: "Strength Tattoo of Ngamahu", stats: ["+5 to Strength"] },
      { effectId: 47471, name: "Fire Tattoo of Ngamahu", stats: ["+5% to Fire Resistance"] },
    ],
  },
  {
    kind: "choice",
    hash: 64768,
    passiveId: "QuestFlagRewardPassiveJusticeScaleActive",
    name: "Goddess of Justice",
    configKey: "questAct 4Abandoned PrisonGoddess of Justice",
    optionsHint: "30% Life / Mana Flask Recovery",
    options: [
      {
        effectId: 37114,
        name: "Goddess of Justice",
        stats: ["30% increased Life Recovery from Flasks"],
      },
      {
        effectId: 57480,
        name: "Goddess of Justice",
        stats: ["30% increased Mana Recovery from Flasks"],
      },
    ],
  },
];

export const WEGAME_QUEST_PASSIVE_MAP: ReadonlyMap<number, WeGameQuestPassiveSpec> = new Map(
  WEGAME_QUEST_PASSIVE_ENTRIES.map((entry) => [entry.hash, entry] as const),
);

function normalizeOptionStatForCompare(line: string): string {
  return normalizeQuestStatText(line)
    .toLowerCase()
    .replace(
      /\bglobal\s+armour,\s*evasion\s+and\s+energy\s+shield\b/g,
      "armour, evasion and energy shield",
    );
}

function deltasMatch(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size === 0 || a.size !== b.size) {
    return false;
  }
  for (const [k, v] of a.entries()) {
    const bv = b.get(k);
    if (bv === undefined || Math.abs(v - bv) > QUEST_STAT_EPS) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve a PoB2 `<VariantOverride effectId="..."/>` for a choice quest node by matching
 * translated WeGame `skill_overrides` stat lines against engine `TreeData/1_0/tree.lua` options.
 */
export function matchChoiceQuestEffectId(
  statLines: readonly string[],
  options: readonly WeGameQuestChoiceOption[],
): number | null {
  if (statLines.length === 0 || options.length === 0) {
    return null;
  }
  const incomingNorms = new Set(statLines.map(normalizeOptionStatForCompare));
  const incomingDeltas = parseMultiLineDeltas(statLines.join("\n")).deltas;

  let bestEffectId: number | null = null;
  let bestScore = 0;

  for (const opt of options) {
    if (!Number.isInteger(opt.effectId) || opt.effectId <= 0 || opt.stats.length === 0) {
      continue;
    }
    const optDeltas = parseMultiLineDeltas(opt.stats.join("\n")).deltas;
    if (deltasMatch(incomingDeltas, optDeltas)) {
      return opt.effectId;
    }
    const optNorms = opt.stats.map(normalizeOptionStatForCompare);
    let hits = 0;
    for (const norm of optNorms) {
      if (incomingNorms.has(norm)) {
        hits += 1;
      }
    }
    if (hits === optNorms.length && hits > bestScore) {
      bestScore = hits;
      bestEffectId = opt.effectId;
    }
  }

  return bestEffectId;
}
