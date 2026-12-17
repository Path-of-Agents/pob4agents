// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue } from "@pob4agents/core";

const STORY_REWARD_OPTIONS: Readonly<
  Record<string, Readonly<Record<string, readonly [string, string]>>>
> = {
  "titan-medallion": {
    charges: [
      "questAct 2Valley of the TitansMedallion",
      "30% increased Charm Charges Gained\n\t+1 Charm Slot",
    ],
    duration: [
      "questAct 2Valley of the TitansMedallion",
      "30% increased Charm Effect Duration\n\t+1 Charm Slot",
    ],
  },
  "venom-draught": {
    stun: ["questAct 3Venom CryptsVenom Draught", "25% increased Stun Threshold"],
    ailments: ["questAct 3Venom CryptsVenom Draught", "30% increased Elemental Ailment Threshold"],
    ailment: ["questAct 3Venom CryptsVenom Draught", "30% increased Elemental Ailment Threshold"],
    mana: ["questAct 3Venom CryptsVenom Draught", "25% increased Mana Regeneration Rate"],
  },
  "great-white-one": {
    kaom: [
      "questAct 4Eye of HinekoraTribal Medicine",
      "30% increased Global Armour, Evasion and Energy Shield",
    ],
    rakiata: [
      "questAct 4Eye of HinekoraTribal Medicine",
      "+15% of Armour also applies to Elemental Damage\n\tGain Deflection Rating equal to 12% of Evasion Rating\n\t12% faster start of Energy Shield Recharge",
    ],
  },
  "tawhoa-tattoo": {
    dex: ["questAct 4Halls Of The DeadTawhoa's Test", "+5 to Dexterity"],
    dexterity: ["questAct 4Halls Of The DeadTawhoa's Test", "+5 to Dexterity"],
    lightning: ["questAct 4Halls Of The DeadTawhoa's Test", "+5% to Lightning Resistance"],
  },
  "tasalio-tattoo": {
    int: ["questAct 4Halls Of The DeadTasalio's Test", "+5 to Intelligence"],
    intelligence: ["questAct 4Halls Of The DeadTasalio's Test", "+5 to Intelligence"],
    cold: ["questAct 4Halls Of The DeadTasalio's Test", "+5% to Cold Resistance"],
  },
  "ngamahu-tattoo": {
    str: ["questAct 4Halls Of The DeadNgamahu's Test", "+5 to Strength"],
    strength: ["questAct 4Halls Of The DeadNgamahu's Test", "+5 to Strength"],
    fire: ["questAct 4Halls Of The DeadNgamahu's Test", "+5% to Fire Resistance"],
  },
  "goddess-of-justice": {
    life: [
      "questAct 4Abandoned PrisonGoddess of Justice",
      "30% increased Life Recovery from Flasks",
    ],
    mana: [
      "questAct 4Abandoned PrisonGoddess of Justice",
      "30% increased Mana Recovery from Flasks",
    ],
  },
  "seven-pillars": {
    resistances: ["questInterlude 2QimahSeven Pillars", "+5% to all Elemental Resistances"],
    movement: ["questInterlude 2QimahSeven Pillars", "3% increased Movement Speed"],
    speed: ["questInterlude 2QimahSeven Pillars", "3% increased Movement Speed"],
    defences: [
      "questInterlude 2QimahSeven Pillars",
      "15% increased Global Armour, Evasion and Energy Shield",
    ],
    defence: [
      "questInterlude 2QimahSeven Pillars",
      "15% increased Global Armour, Evasion and Energy Shield",
    ],
    presence: ["questInterlude 2QimahSeven Pillars", "20% increased Presence Area Of Effect"],
    aoe: ["questInterlude 2QimahSeven Pillars", "20% increased Presence Area Of Effect"],
    cooldown: ["questInterlude 2QimahSeven Pillars", "12% increased Cooldown Recovery Rate"],
    attributes: ["questInterlude 2QimahSeven Pillars", "+5 to all Attributes"],
    experience: [
      "questInterlude 2QimahSeven Pillars",
      "5% increased Experience Gain\n\t-5% to all Elemental Resistances\n\t3% reduced Movement Speed\n\t15% reduced Global Armour, Evasion and Energy Shield\n\t20% reduced Presence Area Of Effect\n\t12% reduced Cooldown Recovery Rate\n\t5% reduced Attributes",
    ],
  },
};

export function mapD2CoreStoryRewards(rawStory: unknown): Array<readonly [string, string]> {
  if (!isRecord(rawStory)) return [];
  const out: Array<readonly [string, string]> = [];
  for (const [questKey, choiceVal] of Object.entries(rawStory)) {
    if (typeof choiceVal !== "string") continue;
    const questTable = ownValue(STORY_REWARD_OPTIONS, questKey.trim().toLowerCase());
    if (questTable === undefined) continue;
    const mapped = ownValue(questTable, choiceVal.trim().toLowerCase());
    if (mapped !== undefined) {
      out.push(mapped);
    }
  }
  return out;
}
