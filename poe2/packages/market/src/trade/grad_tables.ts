// SPDX-License-Identifier: GPL-3.0-only
export const ARMOUR_SLOTS: ReadonlySet<string> = new Set([
  "body armour",
  "helmet",
  "gloves",
  "boots",
]);

export const WEAPON_SLOTS: ReadonlySet<string> = new Set(["weapon 1", "weapon 1 swap"]);

export const OFFHAND_SLOTS: ReadonlySet<string> = new Set(["weapon 2", "weapon 2 swap"]);

export const ATTACK_FLAT_SLOTS: ReadonlySet<string> = new Set([
  "gloves",
  "ring 1",
  "ring 2",
  "ring 3",
  "weapon 2",
  "weapon 2 swap",
]);

export const GEM_LEVEL_SLOTS: ReadonlySet<string> = new Set([
  "weapon 1",
  "weapon 2",
  "weapon 1 swap",
  "weapon 2 swap",
  "amulet",
  "helmet",
  "gloves",
]);

/**
 * Forbidden stat IDs that must NEVER be emitted into Weighted Sum:
 * - `explicit.stat_1898978455`: Monster Damage Penetrates #% Elemental Resistances (CN mistranslation trap!)
 * - `explicit.stat_518292764`: #% to Critical Hit Chance (base crit, non-linear with inc crit!)
 * - `explicit.stat_210067635`: #% increased Attack Speed (Local weapon speed, non-linear!)
 */
export const TRARTHAN_CANNON_IMPLICIT_STAT_ID = "implicit.stat_3663551379" as const;

export const FORBIDDEN_WEIGHTED_STAT_IDS: ReadonlySet<string> = new Set([
  "explicit.stat_1898978455",
  "explicit.stat_518292764",
  "explicit.stat_210067635",
]);

export interface GemLevelRule {
  readonly id: string;
  readonly requiredTags: readonly string[];
  readonly allowedSlots: readonly string[];
  readonly priority: number;
}

export const GEM_LEVEL_RULES: readonly GemLevelRule[] = [
  {
    id: "explicit.stat_2162097452",
    requiredTags: ["minion"],
    allowedSlots: ["weapon 1", "weapon 1 swap", "helmet", "amulet"],
    priority: 100,
  },
  {
    id: "explicit.stat_591105508",
    requiredTags: ["spell", "fire"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 95,
  },
  {
    id: "explicit.stat_2254480358",
    requiredTags: ["spell", "cold"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 95,
  },
  {
    id: "explicit.stat_1545858329",
    requiredTags: ["spell", "lightning"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 95,
  },
  {
    id: "explicit.stat_4226189338",
    requiredTags: ["spell", "chaos"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 95,
  },
  {
    id: "explicit.stat_1600707273",
    requiredTags: ["spell", "physical"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 95,
  },
  {
    id: "explicit.stat_124131830",
    requiredTags: ["spell"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 85,
  },
  {
    id: "explicit.stat_9187492",
    requiredTags: ["melee"],
    allowedSlots: ["weapon 1", "weapon 1 swap", "gloves", "amulet"],
    priority: 90,
  },
  {
    id: "explicit.stat_1202301673",
    requiredTags: ["projectile"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "gloves", "amulet"],
    priority: 90,
  },
  {
    id: "explicit.stat_239953100",
    requiredTags: ["trap"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 90,
  },
  {
    id: "explicit.stat_3035140377",
    requiredTags: ["attack"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "gloves", "amulet"],
    priority: 80,
  },
  {
    id: "explicit.stat_599749213",
    requiredTags: ["fire"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_1078455967",
    requiredTags: ["cold"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_1147690586",
    requiredTags: ["lightning"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_67169579",
    requiredTags: ["chaos"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 60,
  },
  {
    id: "explicit.stat_805298720",
    requiredTags: ["curse"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 70,
  },
  {
    id: "explicit.stat_1992191903",
    requiredTags: ["mark"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap", "amulet"],
    priority: 70,
  },
  {
    id: "explicit.stat_2901213448",
    requiredTags: ["elemental"],
    allowedSlots: ["weapon 1", "weapon 2", "weapon 1 swap", "weapon 2 swap"],
    priority: 55,
  },
  {
    id: "explicit.stat_4283407333",
    requiredTags: [],
    allowedSlots: ["amulet"],
    priority: 50,
  },
];

export const RESIST_STAT_IDS: Readonly<Record<"Fire" | "Cold" | "Lightning" | "Chaos", string>> = {
  Fire: "pseudo.pseudo_total_fire_resistance",
  Cold: "pseudo.pseudo_total_cold_resistance",
  Lightning: "pseudo.pseudo_total_lightning_resistance",
  Chaos: "pseudo.pseudo_total_chaos_resistance",
};

export const ATTR_STAT_IDS: Readonly<Record<"Str" | "Dex" | "Int", string>> = {
  Str: "pseudo.pseudo_total_strength",
  Dex: "pseudo.pseudo_total_dexterity",
  Int: "pseudo.pseudo_total_intelligence",
};

export interface SlotEquipmentDefencesHint {
  readonly ar?: number | undefined;
  readonly ev?: number | undefined;
  readonly es?: number | undefined;
  readonly pdps?: number | undefined;
  readonly edps?: number | undefined;
  readonly dps?: number | undefined;
}

const DEFAULT_SLOT_CATEGORIES: ReadonlyMap<string, string> = new Map([
  ["body armour", "armour.chest"],
  ["helmet", "armour.helmet"],
  ["gloves", "armour.gloves"],
  ["boots", "armour.boots"],
  ["amulet", "accessory.amulet"],
  ["ring 1", "accessory.ring"],
  ["ring 2", "accessory.ring"],
  ["ring 3", "accessory.ring"],
  ["belt", "accessory.belt"],
  ["flask 1", "flask.life"],
  ["flask 2", "flask.mana"],
  ["weapon 1", "weapon"],
  ["weapon 1 swap", "weapon"],
]);

const PASSIVE_JEWEL_SLOT_RE = /^jewel(?:\s+\d+)?$/;
const EQUIP_JEWEL_SOCKET_RE = /\bjewel\s+socket\s+\d+$/;

/**
 * Default Trade2 category for a canonical equipment slot.
 * `Weapon 2` and `Weapon 2 Swap` are intentionally left unbound (`undefined`) because offhands can
 * be shields, focuses, quivers, bucklers, or dual-wield weapons; callers narrow with an explicit
 * `category` or item `type` when known.
 */
export function defaultCategoryForSlot(slotLow: string): string | undefined {
  const norm = slotLow.trim().toLowerCase();
  const direct = DEFAULT_SLOT_CATEGORIES.get(norm);
  if (direct !== undefined) {
    return direct;
  }
  if (PASSIVE_JEWEL_SLOT_RE.test(norm) || EQUIP_JEWEL_SOCKET_RE.test(norm)) {
    return "jewel";
  }
  return undefined;
}

export function isArmourCategory(category: string | undefined): boolean {
  if (category === undefined) {
    return false;
  }
  const norm = category.trim().toLowerCase();
  return (norm === "armour" || norm.startsWith("armour.")) && norm !== "armour.quiver";
}

export function isWeaponCategory(category: string | undefined): boolean {
  if (category === undefined) {
    return false;
  }
  const norm = category.trim().toLowerCase();
  return norm === "weapon" || norm.startsWith("weapon.");
}

export function isCrossbowWeaponContext(
  isWeapon: boolean,
  category: string | undefined,
  tagSet: ReadonlySet<string>,
): boolean {
  if (!isWeapon) {
    return false;
  }
  const normCat = category?.trim().toLowerCase() ?? "";
  if (normCat === "weapon.crossbow") {
    return true;
  }
  return tagSet.has("crossbow") || tagSet.has("ammunition") || tagSet.has("bolt");
}

export function isSlotWeaponLike(
  slotLow: string,
  category?: string,
  defences?: SlotEquipmentDefencesHint,
): boolean {
  if (WEAPON_SLOTS.has(slotLow)) {
    return true;
  }
  if (!OFFHAND_SLOTS.has(slotLow)) {
    return false;
  }
  if (category !== undefined && category.trim().length > 0) {
    return isWeaponCategory(category);
  }
  return (defences?.pdps ?? 0) > 0 || (defences?.edps ?? 0) > 0 || (defences?.dps ?? 0) > 0;
}

export function isSlotArmourLike(
  slotLow: string,
  category?: string,
  defences?: SlotEquipmentDefencesHint,
): boolean {
  if (ARMOUR_SLOTS.has(slotLow)) {
    return true;
  }
  if (!OFFHAND_SLOTS.has(slotLow)) {
    return false;
  }
  if (category !== undefined && category.trim().length > 0) {
    return isArmourCategory(category);
  }
  if ((defences?.pdps ?? 0) > 0 || (defences?.edps ?? 0) > 0 || (defences?.dps ?? 0) > 0) {
    return false;
  }
  return (defences?.ar ?? 0) > 0 || (defences?.ev ?? 0) > 0 || (defences?.es ?? 0) > 0;
}
