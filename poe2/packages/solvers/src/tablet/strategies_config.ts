// SPDX-License-Identifier: GPL-3.0-only
import type { TabletStrategy } from "./types.js";

export interface TabletWaystoneSlotThreshold {
  readonly maxMods: number;
  readonly slots: number;
}

export interface TabletVersionConfig {
  readonly patch: string;
  readonly defaultSlots: number;
  readonly minElasticSlots: number;
  readonly maxElasticSlots: number;
  readonly waystoneSlotThresholds: readonly TabletWaystoneSlotThreshold[];
  readonly mapHintTemplates: {
    readonly uniqueMap: string;
    readonly grandProjectTower: string;
  };
  readonly strategyNotes: Readonly<Record<TabletStrategy, string>>;
}

export const DEFAULT_TABLET_SLOTS = 3;
export const MAX_ELASTIC_TABLET_SLOTS = 6;

export const TABLET_VERSION_CONFIG: TabletVersionConfig = {
  patch: "1.0.0",
  defaultSlots: DEFAULT_TABLET_SLOTS,
  minElasticSlots: 1,
  maxElasticSlots: MAX_ELASTIC_TABLET_SLOTS,
  waystoneSlotThresholds: [
    { maxMods: 2, slots: 1 },
    { maxMods: 5, slots: 2 },
  ],
  mapHintTemplates: {
    uniqueMap:
      "Map hint: in PoE2 1.0 rules, Unique Maps generally do not accept Map Device Tablets.",
    grandProjectTower:
      "Map hint: 'The Grand Project' is typically restricted to Precursor Tower maps (pass --tower when targeting a Tower).",
  },
  strategyNotes: {
    breach:
      "1.0.0 PN: Core Atlas Tree recreated (75 points max); league Pinnacle Bosses award 3 Atlas Passive Points (was 6).",
    ritual:
      "1.0.0 PN: League Pinnacle Bosses award 3 Atlas Passive Points (was 6); Omen of Chaotic Rarity/Quantity/Monsters/Effectiveness are no longer obtainable.",
    abyss:
      "1.0.0 PN: League Pinnacle Bosses award 3 Atlas Passive Points (was 6); Amanamu's Void Omen is now chance-based (was 100%) and Abyssal Omens scale with quantity.",
    delirium:
      "1.0.0 PN: Simulacrum Splinter drops are no longer withheld until the end of Delirium Encounters; league Pinnacle Atlas points lowered 6 -> 3.",
    expedition:
      "1.0.0 PN: Expedition Pinnacle Atlas Passive Points are unchanged (other league Pinnacles lowered 6 -> 3).",
    boss: "1.0.0 PN: 5 Boss Fragments (Ancient/Faded/Weathered Crisis Fragments, Origin Cradle, Origin Spark) no longer scale with Tablet 'increased Waystones found' mods (only Waystone mods apply); league Pinnacle Bosses award 3 Atlas points (Expedition unchanged).",
    temple:
      "1.0.0 PN: Ancient modifiers no longer appear in City Biomes; Doryani options updated (Dam the River lets Azmeri Spirits influence Rare Monsters; Archaic Corruption gives 13% chance for an extra Essence corruption).",
    xp: "1.0.0 PN: Ancient modifiers no longer appear in City Biomes; Conquerors of Wraeclast also adds Commander Atlas clearing as an alternative Waystone sink.",
    safe: "1.0.0 PN: 6 maps now fail permanently on death (The Jade Isles, Sacred Reservoir, Derelict Mansion, Sealed Vault, The Patriarch Halls, The Matriarch Halls); Conquerors of Wraeclast adds Commander Atlas clearing for Waystones.",
  },
};

export const TABLET_MAP_HINT_TEMPLATES = TABLET_VERSION_CONFIG.mapHintTemplates;

export const STRATEGY_BASES: Readonly<Record<TabletStrategy, readonly string[]>> = {
  breach: ["Breach Tablet", "Breach Tablet", "Irradiated Tablet"],
  ritual: ["Ritual Tablet", "Ritual Tablet", "Irradiated Tablet"],
  abyss: ["Abyss Tablet", "Abyss Tablet", "Irradiated Tablet"],
  delirium: ["Delirium Tablet", "Delirium Tablet", "Irradiated Tablet"],
  expedition: ["Expedition Tablet", "Expedition Tablet", "Irradiated Tablet"],
  boss: ["Overseer Tablet", "Overseer Tablet", "Irradiated Tablet"],
  temple: ["Temple Tablet", "Temple Tablet", "Irradiated Tablet"],
  xp: ["Irradiated Tablet", "Irradiated Tablet", "Irradiated Tablet"],
  safe: ["Irradiated Tablet", "Irradiated Tablet"],
};

export const STRATEGY_INTENTS: Readonly<Record<TabletStrategy, readonly string[]>> = {
  breach: ["breach_wombgifts", "breach_hiveblood", "monster_effectiveness", "pack_size"],
  ritual: ["ritual_extra_reroll", "ritual_omen", "ritual_zero_reroll", "ritual_tribute"],
  abyss: ["abyss_extra", "abyss_desecrated", "abyss_double_rewards", "abyss_depths"],
  delirium: ["delirium_pause", "delirium_splinters", "delirium_duration", "pack_size"],
  expedition: ["expedition_duplicate_runic", "expedition_logbooks", "expedition_verisium"],
  boss: ["boss_quantity", "boss_rarity", "boss_waystones", "monster_effectiveness"],
  temple: ["temple_crystal", "temple_pack_size", "temple_rare_chests", "pack_size"],
  xp: ["experience", "pack_size", "magic_monsters"],
  safe: ["rare_monsters", "waystone_quantity", "safe_shrine", "safe_strongbox"],
};
