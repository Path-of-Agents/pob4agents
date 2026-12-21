// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readOptionalString } from "@pob4agents/core";
import type { WeGameTranslator } from "./translate.js";

export interface TreeVariantOption {
  readonly effectId: number;
  readonly name: string;
  readonly stats: readonly string[];
}

export interface TreeVariantNodeSpec {
  readonly nodeId: number;
  readonly name: string;
  readonly ascendancyName: string;
  readonly options: readonly TreeVariantOption[];
}

/**
 * PoE2 1.0 non-quest Ascendancy `isMultipleChoiceVariant = true` nodes from `TreeData/1_0/tree.lua`
 * (option order matches 1-based Lua `options` table so d2core 0-based indices map deterministically).
 */
export const ASCENDANCY_VARIANT_NODES_1_0: readonly TreeVariantNodeSpec[] = [
  {
    nodeId: 635,
    name: "Lessons in War",
    ascendancyName: "Master at Arms",
    options: [
      { effectId: 19007, name: "Redblade", stats: ["Grants Skill: Forge of the Molten One"] },
      { effectId: 19993, name: "Mutewind", stats: ["Grants Skill: Tempest of the Snowy Peaks"] },
      { effectId: 20051, name: "Brinerot", stats: ["Grants Skill: Conduit of the Stormy Seas"] },
    ],
  },
  {
    nodeId: 3781,
    name: "Threads of Chaos",
    ascendancyName: "Acolyte of Chayula",
    options: [
      {
        effectId: 63530,
        name: "Weaving Fire",
        stats: ["Chaos Damage from Hits also Contributes to Flammability and Ignite Magnitudes"],
      },
      {
        effectId: 48096,
        name: "Weaving Cold",
        stats: ["Chaos Damage from Hits also Contributes to Freeze Buildup"],
      },
      {
        effectId: 53592,
        name: "Weaving Lightning",
        stats: ["Chaos Damage from Hits also Contributes to Shock Chance"],
      },
      { effectId: 42427, name: "Unravelling", stats: ["Grants Unravelling"] },
    ],
  },
  {
    nodeId: 11312,
    name: "Into the Shadows",
    ascendancyName: "Assassin",
    options: [
      {
        effectId: 176,
        name: "Veil of Night",
        stats: ["Deflected Hits do not break Stealth", "Grants Skill: Into The Shadows"],
      },
      {
        effectId: 7897,
        name: "Elusive Shade",
        stats: ["Deflect all Hits while in Stealth", "Grants Skill: Into The Shadows"],
      },
    ],
  },
  {
    nodeId: 15622,
    name: "Target: Cadigan's Forge",
    ascendancyName: "Infiltrator",
    options: [
      {
        effectId: 53147,
        name: "Target: Cadigan's Forge",
        stats: [
          "+1 to maximum Runic Ward per 5 Armour and Evasion on Equipped Body Armour",
          "+2 to maximum Runic Ward per 5 Energy Shield on Equipped Body Armour",
          "Chosen Skill has 100% increased Runic Ward Cost Efficiency and no Reservation",
          "Grants Skill: Leylines",
        ],
      },
      {
        effectId: 51605,
        name: "Target: Cadigan's Forge",
        stats: [
          "+1 to maximum Runic Ward per 5 Armour and Evasion on Equipped Body Armour",
          "+2 to maximum Runic Ward per 5 Energy Shield on Equipped Body Armour",
          "Chosen Skill has 100% increased Runic Ward Cost Efficiency and no Reservation",
          "Grants Skill: Remnants of Kalguur",
        ],
      },
      {
        effectId: 9043,
        name: "Target: Cadigan's Forge",
        stats: [
          "+1 to maximum Runic Ward per 5 Armour and Evasion on Equipped Body Armour",
          "+2 to maximum Runic Ward per 5 Energy Shield on Equipped Body Armour",
          "Chosen Skill has 100% increased Runic Ward Cost Efficiency and no Reservation",
          "Grants Skill: Conductive Runes",
        ],
      },
      {
        effectId: 53928,
        name: "Target: Cadigan's Forge",
        stats: [
          "+1 to maximum Runic Ward per 5 Armour and Evasion on Equipped Body Armour",
          "+2 to maximum Runic Ward per 5 Energy Shield on Equipped Body Armour",
          "Chosen Skill has 100% increased Runic Ward Cost Efficiency and no Reservation",
          "Grants Skill: Fragments Of The Past",
        ],
      },
    ],
  },
  {
    nodeId: 16433,
    name: "Path Seeker",
    ascendancyName: "Pathfinder",
    options: [
      {
        effectId: 12795,
        name: "Path of the Sorceress",
        stats: [
          "Can Allocate Passive Skills from the Sorceress's starting point",
          "Grants 4 Passive Skill Points",
        ],
      },
      {
        effectId: 57253,
        name: "Path of the Warrior",
        stats: [
          "Can Allocate Passive Skills from the Warrior's starting point",
          "Grants 4 Passive Skill Points",
        ],
      },
    ],
  },
  {
    nodeId: 18158,
    name: "Infernal Covenant",
    ascendancyName: "Infernalist",
    options: [
      { effectId: 60556, name: "Surrender to Beidat", stats: ["Grants Skill: Covenant of Beidat"] },
      { effectId: 14424, name: "Surrender to Ghorr", stats: ["Grants Skill: Covenant of Ghorr"] },
      { effectId: 10155, name: "Surrender to K'Tash", stats: ["Grants Skill: Covenant of K'Tash"] },
    ],
  },
  {
    nodeId: 30726,
    name: "Formative Years",
    ascendancyName: "Master at Arms",
    options: [
      {
        effectId: 19496,
        name: "Blackguard Training",
        stats: ["Grants Skill: Blades of the Blackguard"],
      },
      { effectId: 49529, name: "Pit Fighter", stats: ["Grants Skill: Blood of the Arena"] },
      { effectId: 52303, name: "Slumborn Cunning", stats: ["Grants Skill: Sand of the Dunes"] },
    ],
  },
  {
    nodeId: 36189,
    name: "Bannerlord",
    ascendancyName: "Knight",
    options: [
      {
        effectId: 20710,
        name: "Bannerlord of the Maraketh",
        stats: ["Grants Skill: Maraketh Standard"],
      },
      { effectId: 21650, name: "Bannerlord of the Karui", stats: ["Grants Skill: Karui Standard"] },
      { effectId: 44073, name: "Bannerlord of the Vaal", stats: ["Grants Skill: Vaal Standard"] },
      {
        effectId: 55212,
        name: "Bannerlord of the Ezomyte",
        stats: ["Grants Skill: Ezomyte Standard"],
      },
      {
        effectId: 4106,
        name: "Bannerlord of the Kalguur",
        stats: ["Grants Skill: Kalguuran Standard"],
      },
    ],
  },
  {
    nodeId: 42151,
    name: "The Grand Heist",
    ascendancyName: "Infiltrator",
    options: [
      {
        effectId: 15108,
        name: "Maligaro's Perfection",
        stats: ["Grants Item: Maligaro's Perfection"],
      },
      { effectId: 42117, name: "Izaro's Prototype", stats: ["Grants Skill: Izaro's Prototype"] },
      {
        effectId: 54955,
        name: "Cadigan's Masterwork",
        stats: ["Grants Skill: Cadigan's Masterwork"],
      },
    ],
  },
  {
    nodeId: 42416,
    name: "Projectile Proximity Specialisation",
    ascendancyName: "Deadeye",
    options: [
      {
        effectId: 59542,
        name: "Far Shot",
        stats: [
          "Projectiles deal 0% more Hit damage to targets in the first 3.5 metres of their movement, scaling up with distance travelled to reach 20% after 7 metres",
        ],
      },
      {
        effectId: 41875,
        name: "Point Blank",
        stats: [
          "Projectiles deal 20% more Hit damage to targets in the first 3.5 metres of their movement, scaling down with distance travelled to reach 0% after 7 metres",
        ],
      },
    ],
  },
  {
    nodeId: 52121,
    name: "Lead the Crusade",
    ascendancyName: "Knight",
    options: [
      {
        effectId: 48839,
        name: "Crusade of Justice",
        stats: [
          "Skills which require Glory generate 3 Glory every 2 seconds",
          "15% more Damage while a single Rare or Unique enemy is in your Presence",
          "15% less Damage taken while Surrounded",
        ],
      },
      {
        effectId: 996,
        name: "Crusade of Faith",
        stats: [
          "Skills which require Glory generate 3 Glory every 2 seconds",
          "15% more Damage while Surrounded",
          "15% less Damage taken while a single Rare or Unique enemy is in your Presence",
        ],
      },
    ],
  },
  {
    nodeId: 52395,
    name: "Lucid Dreaming",
    ascendancyName: "Acolyte of Chayula",
    options: [
      {
        effectId: 664,
        name: "Choice of Power",
        stats: [
          "Remnants you create have 50% increased effect",
          "Remnants can be collected from 50% further away",
          "All Flames of Chayula that you manifest are Purple",
        ],
      },
      {
        effectId: 26283,
        name: "Choice of Mana",
        stats: [
          "Remnants you create have 50% increased effect",
          "Remnants can be collected from 50% further away",
          "All Flames of Chayula that you manifest are Blue",
        ],
      },
      {
        effectId: 56331,
        name: "Choice of Life",
        stats: [
          "Remnants you create have 50% increased effect",
          "Remnants can be collected from 50% further away",
          "All Flames of Chayula that you manifest are Red",
        ],
      },
    ],
  },
  {
    nodeId: 57008,
    name: "Defensive Styles",
    ascendancyName: "Master at Arms",
    options: [
      {
        effectId: 60964,
        name: "Restraint",
        stats: [
          "Prevent 0.5% of Life Loss from Hits per Rage, up to a maximum of 50%, then lose that much Life over 4 seconds",
          "30% less effects of Rage",
        ],
      },
      {
        effectId: 14514,
        name: "Abundance",
        stats: [
          "Life Leech can Overflow maximum Life",
          "80% less amount of Life Leeched while on Full Life",
        ],
      },
      {
        effectId: 25284,
        name: "Bait and Switch",
        stats: [
          "Deflect Hits you take if you haven't Deflected Recently",
          "Deflecting grants a Frenzy Charge if you haven't Deflected Recently",
        ],
      },
    ],
  },
  {
    nodeId: 57141,
    name: "Brew Concoction",
    ascendancyName: "Pathfinder",
    options: [
      {
        effectId: 38004,
        name: "Explosive Concoction",
        stats: ["Grants Skill: Explosive Concoction"],
      },
      {
        effectId: 18940,
        name: "Shattering Concoction",
        stats: ["Grants Skill: Shattering Concoction"],
      },
      {
        effectId: 56618,
        name: "Fulminating Concoction",
        stats: ["Grants Skill: Fulminating Concoction"],
      },
      { effectId: 58379, name: "Acidic Concoction", stats: ["Grants Skill: Acidic Concoction"] },
      { effectId: 9710, name: "Bleeding Concoction", stats: ["Grants Skill: Bleeding Concoction"] },
    ],
  },
  {
    nodeId: 60287,
    name: "Implanted Gems",
    ascendancyName: "Gemling Legionnaire",
    options: [
      {
        effectId: 32952,
        name: "Bolstering Implants",
        stats: ["+2 to Level of all Skills with a Strength requirement"],
      },
      {
        effectId: 63259,
        name: "Motoric Implants",
        stats: ["+2 to Level of all Skills with a Dexterity requirement"],
      },
      {
        effectId: 37397,
        name: "Neurological Implants",
        stats: ["+2 to Level of all Skills with an Intelligence requirement"],
      },
    ],
  },
];

export const ASCENDANCY_VARIANT_NODE_MAP: ReadonlyMap<number, TreeVariantNodeSpec> = new Map(
  ASCENDANCY_VARIANT_NODES_1_0.map((entry) => [entry.nodeId, entry] as const),
);

export function buildVariantNodeMap(
  dynamicNodes?: readonly TreeVariantNodeSpec[],
): ReadonlyMap<number, TreeVariantNodeSpec> {
  if (dynamicNodes === undefined || dynamicNodes.length === 0) {
    return ASCENDANCY_VARIANT_NODE_MAP;
  }
  const merged = new Map<number, TreeVariantNodeSpec>(ASCENDANCY_VARIANT_NODE_MAP);
  for (const node of dynamicNodes) {
    if (node.options.length > 0) {
      merged.set(node.nodeId, node);
    }
  }
  return merged;
}

function normStatCompare(raw: string): string {
  return raw
    .replaceAll("\\n", " ")
    .replace(/\s*\r?\n\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function extractGrantedSkillFromLine(line: string): string | null {
  const m = /^grants\s+(?:skill|item):\s*(.+)$/i.exec(line.trim());
  return m?.[1]?.trim().toLowerCase() ?? null;
}

/**
 * Resolve a PoB2 `<VariantOverride effectId="..."/>` for a non-quest Ascendancy
 * `isMultipleChoiceVariant = true` node from a WeGame `skill_overrides[nodeId]` object.
 */
export function resolveWeGameVariantOverrideEffectId(
  overrideObj: Readonly<Record<string, unknown>>,
  nodeSpec: TreeVariantNodeSpec,
  translator: WeGameTranslator,
): number | null {
  const options = nodeSpec.options;
  if (options.length === 0) {
    return null;
  }
  // 1. Direct numeric effectId / skill / hash field matching an option's effectId.
  for (const field of [
    "effectId",
    "variantEffectId",
    "selectedEffectId",
    "effect_id",
    "skill",
    "hash",
  ] as const) {
    const val = readOptionalNumber(overrideObj, field);
    if (val !== undefined && Number.isInteger(val) && val > 0) {
      const hit = options.find((o) => o.effectId === val);
      if (hit !== undefined) {
        return hit.effectId;
      }
    }
  }

  // 2. Explicit 0-based option index field if present.
  for (const field of ["optionIndex", "variantIndex", "choiceIndex", "index"] as const) {
    const val = readOptionalNumber(overrideObj, field);
    if (val !== undefined && Number.isInteger(val) && val >= 0 && val < options.length) {
      return options[val]?.effectId ?? null;
    }
  }

  // 3. Match override display name (EN direct or translated CN/TW passive name).
  const rawName = (readOptionalString(overrideObj, "name") ?? "").trim();
  if (rawName.length > 0) {
    const candidates = new Set<string>([rawName.toLowerCase()]);
    const translatedName = translator.translatePassiveName(rawName);
    if (translatedName !== null && translatedName.trim().length > 0) {
      candidates.add(translatedName.trim().toLowerCase());
    }
    const matchingByName = options.filter((o) => candidates.has(o.name.trim().toLowerCase()));
    if (matchingByName.length === 1 && matchingByName[0] !== undefined) {
      return matchingByName[0].effectId;
    }
  }

  // 4. Match translated override stat lines (and Grants Skill: <CN/EN gem>) against option stats.
  const translatedLines: string[] = [];
  const rawStats = Array.isArray(overrideObj.stats) ? overrideObj.stats : [];
  for (const rawStat of rawStats) {
    if (typeof rawStat !== "string") {
      continue;
    }
    const collapsed = rawStat.replace(/\s*\r?\n\s*/g, " ").trim();
    if (collapsed.length === 0) {
      continue;
    }
    const res = translator.translateStatLine(collapsed);
    translatedLines.push(normStatCompare(res.translated));
    // Also detect CN `赋予技能：...` / `获得技能：...` patterns by translating the skill name.
    const cnGrant = /^(?:赋予|获得|授予|贈予|獲得)(?:技能|物品)?\s*[:：]\s*(.+)$/.exec(collapsed);
    if (cnGrant?.[1] !== undefined) {
      const gemRes = translator.translateGem(cnGrant[1].trim(), false, { preferItemGranted: true });
      if (gemRes.candidate !== null) {
        translatedLines.push(`grants skill: ${gemRes.candidate.name.toLowerCase()}`);
      }
    }
  }
  if (translatedLines.length === 0) {
    return null;
  }
  const incomingSet = new Set(translatedLines);
  const incomingSkills = new Set(
    translatedLines
      .map(extractGrantedSkillFromLine)
      .filter((s): s is string => s !== null && s.length > 0),
  );

  let bestEffectId: number | null = null;
  let bestScore = 0;
  let tied = false;

  for (const opt of options) {
    let score = 0;
    for (const st of opt.stats) {
      const normOpt = normStatCompare(st);
      if (incomingSet.has(normOpt)) {
        score += 4;
        continue;
      }
      const optSkill = extractGrantedSkillFromLine(normOpt);
      if (optSkill !== null && incomingSkills.has(optSkill)) {
        score += 4;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestEffectId = opt.effectId;
      tied = false;
    } else if (score > 0 && score === bestScore) {
      tied = true;
    }
  }

  return bestScore > 0 && !tied ? bestEffectId : null;
}

/**
 * Resolve a PoB2 `<VariantOverride effectId="..."/>` for a d2core `activeRaw.attributes[nodeId]`
 * numeric entry (supports both 0-based option indices like `30726: 2` and direct `effectId`s).
 */
export function resolveD2CoreVariantOverrideEffectId(
  rawChoice: number,
  nodeSpec: TreeVariantNodeSpec,
): number | null {
  if (!Number.isInteger(rawChoice) || nodeSpec.options.length === 0) {
    return null;
  }
  const direct = nodeSpec.options.find((o) => o.effectId === rawChoice);
  if (direct !== undefined) {
    return direct.effectId;
  }
  if (rawChoice >= 0 && rawChoice < nodeSpec.options.length) {
    return nodeSpec.options[rawChoice]?.effectId ?? null;
  }
  return null;
}
