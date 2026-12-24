// SPDX-License-Identifier: GPL-3.0-only

/**
 * Targeted payload game-text field names scanned for residual untranslated English proper nouns.
 * Deliberately excludes paths, CLI flags, headings, error codes, and generic metadata keys.
 */
export const GAME_TEXT_FIELD_KEYS: ReadonlySet<string> = new Set([
  "line",
  "lines",
  "rawText",
  "mods",
  "stats",
  "implicits",
  "poe2LiveRule",
  "action",
  "omens",
  "onMiss",
  "recoveryAction",
  "lever",
  "effect",
  "summary",
  "description",
  "redText",
  "redTextLines",
  "unverifiedLines",
  "flaggedLines",
  "affixLine",
  "statText",
]);

/** Common generic English words/phrases that should never be emitted as glossary footnotes. */
export const GENERIC_SKIP_TERMS: ReadonlySet<string> = new Set(
  [
    "Active|Ailment|Amulet|Area Damage|Armour|Attack|Attack Damage|Attack Speed",
    "Attribute|Attributes|Aura|Base|Belt|Bleed|Bleeding|Blind|Block|Block Chance",
    "Body Armour|Boots|Bow|Buff|Cast Speed|Catalyst|Chaos|Chaos Damage|Chaos Resistance",
    "Charge|Charm|Chill|Chilled|Claw|Cold|Cold Damage|Cold Resistance|Companion",
    "Corrupted|Crafted|Critical|Critical Damage|Critical Hit|Critical Strike|Curse",
    "Dagger|Damage|Debuff|Desecrated|Dexterity|Dodge|Duration|Elemental",
    "Elemental Damage|Elemental Resistance|Endurance|Energy Shield|Essence|Evasion",
    "Explicit|Fire|Fire Damage|Fire Resistance|Flail|Flask|Focus|Fractured|Freeze",
    "Frenzy|Frozen|Gloves|Helmet|Herald|Hit|Ignite|Ignited|Implicit|Intelligence",
    "Item|Jewel|Keystone|Leech|Level|Life|Life Leech|Light|Lightning|Lightning Damage",
    "Lightning Resistance|Mace|Magic|Mana|Mana Leech|Mark|Maximum Life|Maximum Mana",
    "Melee|Melee Damage|Mine|Minion|Mirrored|Modifier|Movement Speed|Normal|Notable",
    "Omen|Passive|Physical|Physical Damage|Poison|Poisoned|Power|Prefix|Presence",
    "Projectile|Projectile Damage|Quality|Quarterstaff|Quiver|Radius|Rage|Rare|Relic",
    "Resistance|Ring|Rune|Sanctified|Sceptre|Shield|Shock|Shocked|Skill|Socket|Spear",
    "Spectre|Spell|Spell Damage|Spirit|Staff|Strength|Stun|Stunned|Suffix|Support",
    "Sword|Tablet|Tier|Totem|Trap|Trigger|Unique|Wand|Warcry|Waystone|Weapon",
  ]
    .join("|")
    .split("|"),
);
