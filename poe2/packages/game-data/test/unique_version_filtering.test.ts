// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUniqueItemBlock } from "@pob4agents/core";
import {
  classifyGemObtainability,
  getPatch10RemovedGemNote,
  parseUniquesLuaText,
} from "@pob4agents/game-data";

const DEATHS_HARP_LUA = `return {
[[
Death's Harp
Dualstring Bow
Version: Pre 0.2.0
Version: Pre 0.3.0
Version: Pre 0.5.0
Version: Pre 1.0.0
Version: Current
Version: Pre 0.4.0
Selected Version: 5
Implicits: 2
{version:1,2,6}{tags:attack}Bow Attacks fire an additional Arrow
{version:3,4,5}{tags:attack}Bow Attacks have +50% Surpassing chance to fire an additional Projectile
{version:1}{tags:damage,attack,critical}+(50-70)% to Critical Damage Bonus
{version:2}{tags:damage,attack,critical}+(30-40)% to Critical Damage Bonus
{version:3,4,5,6}{tags:damage,attack,critical}+(20-25)% to Critical Damage Bonus
{version:1,2,3,6}{tags:attack}Bow Attacks fire 3 additional Arrows
{tags:resource,life}Gain (20-30) Life per enemy killed
{tags:resource,mana}Gain (12-18) Mana per enemy killed
{version:4,5}{tags:attack}Bow Attacks have +(250-330)% Surpassing chance to fire an additional Projectile
{version:5}{tags:attack}Projectile Attacks with this weapon advance Death's Chords
]],
}`;

const SPLINTERHEART_LUA = `return {
[[
Splinterheart
Recurve Bow
Variant: Pre 0.1.1
Variant: Current
{variant:1}{tags:physical_damage,damage,physical,attack}(60-80)% increased Physical Damage
{variant:2}{tags:physical_damage,damage,physical,attack}(120-160)% increased Physical Damage
{tags:attack}+(50-70) to Accuracy Rating
{tags:speed}(20-30)% increased Projectile Speed
Projectiles Split towards +2 targets
]],
}`;

const FLASK_VERSIONED_LUA = `return {
[[
Melting Maelstrom
Ultimate Mana Flask
Source: Drops from unique{Kosis, The Revelation}
Version: Pre 0.2.0
Version: Pre 0.4.0
Version: Current
{tags:flask,resource,mana}Effect is not removed when Unreserved Mana is Filled
{tags:flask,resource,mana}(200-250)% increased Duration
{version:1,2}{tags:flask,chaos}Every 3 seconds during Effect, deal 50% of Mana spent in those seconds as Chaos Damage to Enemies within 3 metres
{version:3}{tags:flask,chaos}Every 3 seconds during Effect, deal 100% of Mana spent in those seconds as Chaos Damage to Enemies within 3 metres
{version:1}{tags:flask,resource,mana}Recover all Mana when Used
{tags:flask}Deals 25% of current Mana as Chaos Damage to you when Effect ends
]],
[[
Olroth's Resolve
Ultimate Life Flask
Source: Drops from unique{Olroth, Origin of the Fall}
Version: Pre 0.4.0
Version: Pre 0.5.0
Version: Pre 1.0.0
Version: Current
{version:1,2}{tags:flask}Instant Recovery
{tags:flask}(100-150)% increased Charges per use
{version:3}Regenerate (2.5-5)% of maximum Runic Ward per second during Effect
{version:3}Gain Guard equal to Current Runic Ward for 10 seconds when Effect ends
{version:1}Excess Life Recovery added as Guard for 10 seconds
{version:2}Excess Life Recovery added as Guard for 20 seconds
{version:4}Lose 50% of current Runic Ward when Effect ends to gain
{version:4}200% of that amount as Guard for 10 seconds
]],
}`;

const REAL_HISTORICAL_SUFFIX_UNIQUES_LUA = `return {
[[
Ingenuity
Utility Belt
Variant: Pre 0.2.0
Variant: Pre 0.2.0F
Variant: Pre 1.0.0
Variant: Current
Implicits: 4
{variant:1,2}{tags:charm}Has 1 Charm Slot
{variant:3}{tags:charm}Has (1-3) Charm Slot
{variant:4}{tags:charm}Has (1-2) Charm Slot
20% of Flask Recovery applied Instantly
{variant:2}{tags:charm}Has +(1-2) Charm Slot
{variant:2,3,4}(20-30)% increased bonuses gained from left Equipped Ring
{variant:1}(40-80)% increased bonuses gained from Equipped Rings
]],
[[
Zerphi's Genesis
Heavy Belt
Variant: Pre 0.2.0f
Variant: Pre 0.5.0
Variant: Pre 1.0.0
Variant: Current
Implicits: 4
{variant:1}{tags:charm}Has 1 Charm Slot
{variant:2,3}{tags:charm}Has (1-3) Charm Slot
{variant:4}{tags:charm}Has (1-2) Charm Slot
(20-30)% increased Stun Threshold
{variant:3,4}{tags:charm}(25-50)% increased Corrupted Charms effect duration
{variant:1,2}{tags:charm}(10-30)% increased Charm Charges used
]],
[[
Ghostmarch
Threaded Shoes
Variant: Pre 0.4.0.
Variant: Current
{variant:2}{tags:speed}15% increased Movement Speed
{tags:defences,evasion,energy_shield}(100-150)% increased Evasion and Energy Shield
Dodge Roll passes through Enemies
]],
[[
Guiding Palm
Shrine Sceptre
Variant: Fire (Pre 0.2.1 )
Variant: Cold (Pre 0.2.1 )
Variant: Lightning (Pre 0.2.1 )
Variant: Fire
Variant: Cold
Variant: Lightning
Requires Level 65
Implicits: 3
{variant:1,4}Grants Skill: Level (1-20) Purity of Fire
{variant:2,5}Grants Skill: Level (1-20) Purity of Ice
{variant:3,6}Grants Skill: Level (1-20) Purity of Lightning
{variant:1}{tags:fire}Allies in your Presence deal (4-6) to (7-10) added Attack Fire Damage
{variant:4}{tags:fire}Allies in your Presence deal (15-23) to (28-35) added Attack Fire Damage
{variant:2}{tags:cold}Allies in your Presence deal (3-5) to (6-8) added Attack Cold Damage
{variant:5}{tags:cold}Allies in your Presence deal (15-23) to (28-35) added Attack Cold Damage
{variant:3}{tags:lightning}Allies in your Presence deal 1 to (10-15) added Attack Lightning Damage
{variant:6}{tags:lightning}Allies in your Presence deal 1 to (56-70) added Attack Lightning Damage
{variant:4,5,6}Shared surviving variant mod
{tags:attribute}+(5-10) to all Attributes
]],
[[
The Unborn Lich
Ravenous Staff
League: Rise of the Abyssal
Crafted: true
Version: Pre 0.4.0
Version: Current
Variant: His Dark Horizon
Variant: His Foul Emergence
{version:1}{variant:1}(80-120)% increased Elemental Damage
{version:2}{variant:1}(100-160)% increased Elemental Damage
{variant:2}(25-35)% increased Cast Speed
]],
}`;

describe("@pob4agents/game-data unique historical version/variant filtering and gem obtainability", () => {
  it("retains only Version: Current mods and exact implicit slot on Death's Harp", () => {
    const parsed = parseUniquesLuaText(DEATHS_HARP_LUA, "Bow");
    assert.equal(parsed.length, 1);
    const harp = parsed[0];
    assert.ok(harp !== undefined);
    assert.equal(harp.name, "Death's Harp");
    assert.deepEqual(harp.implicits, [
      "{tags:attack}Bow Attacks have +50% Surpassing chance to fire an additional Projectile",
    ]);
    assert.deepEqual(harp.mods, [
      "{tags:attack}Bow Attacks have +50% Surpassing chance to fire an additional Projectile",
      "{tags:damage,attack,critical}+(20-25)% to Critical Damage Bonus",
      "{tags:resource,life}Gain (20-30) Life per enemy killed",
      "{tags:resource,mana}Gain (12-18) Mana per enemy killed",
      "{tags:attack}Bow Attacks have +(250-330)% Surpassing chance to fire an additional Projectile",
      "{tags:attack}Projectile Attacks with this weapon advance Death's Chords",
    ]);
    assert.equal(
      harp.mods.some((m) => m.includes("fire 3 additional Arrows") || m.includes("{version:")),
      false,
    );
  });

  it("drops obsolete Pre 0.1.1 variant on Splinterheart, strips {variant:2}, and sets variantCount=1", () => {
    const parsed = parseUniquesLuaText(SPLINTERHEART_LUA, "Bow");
    assert.equal(parsed.length, 1);
    const bow = parsed[0];
    assert.ok(bow !== undefined);
    assert.deepEqual(bow.mods, [
      "{tags:physical_damage,damage,physical,attack}(120-160)% increased Physical Damage",
      "{tags:attack}+(50-70) to Accuracy Rating",
      "{tags:speed}(20-30)% increased Projectile Speed",
      "Projectiles Split towards +2 targets",
    ]);
    assert.equal(
      bow.mods.some((m) => m.includes("(60-80)%") || m.includes("{variant:")),
      false,
    );
    const block = parseUniqueItemBlock(
      SPLINTERHEART_LUA.slice(
        SPLINTERHEART_LUA.indexOf("[[") + 2,
        SPLINTERHEART_LUA.lastIndexOf("]]"),
      ),
    );
    assert.equal(block.variantCount, 1);
  });

  it("retains only Current version lines on versioned flask.lua uniques ({version:3} / {version:4})", () => {
    const parsed = parseUniquesLuaText(FLASK_VERSIONED_LUA, "Flask");
    assert.equal(parsed.length, 2);

    const maelstrom = parsed[0];
    assert.equal(maelstrom?.name, "Melting Maelstrom");
    assert.ok(maelstrom?.mods.some((m) => m.includes("deal 100% of Mana spent")));
    assert.equal(
      maelstrom?.mods.some(
        (m) => m.includes("deal 50% of Mana spent") || m.includes("Recover all Mana when Used"),
      ),
      false,
    );

    const olroth = parsed[1];
    assert.equal(olroth?.name, "Olroth's Resolve");
    assert.ok(olroth?.mods.some((m) => m.includes("Lose 50% of current Runic Ward")));
    assert.equal(
      olroth?.mods.some(
        (m) =>
          m.includes("Instant Recovery") ||
          m.includes("Excess Life Recovery") ||
          m.includes("Regenerate (2.5-5)%"),
      ),
      false,
    );
  });

  it("handles real PoB2 letter suffixes, trailing dots, parenthesized Pre tags, remapped {variant:1,4}, and Crafted: metadata", () => {
    const parsed = parseUniquesLuaText(REAL_HISTORICAL_SUFFIX_UNIQUES_LUA, "Mixed");
    assert.equal(parsed.length, 5);

    const ingenuity = parsed[0];
    assert.equal(ingenuity?.name, "Ingenuity");
    assert.deepEqual(ingenuity?.implicits, [
      "{tags:charm}Has (1-2) Charm Slot",
      "20% of Flask Recovery applied Instantly",
    ]);
    assert.deepEqual(ingenuity?.mods, [
      "{tags:charm}Has (1-2) Charm Slot",
      "20% of Flask Recovery applied Instantly",
      "(20-30)% increased bonuses gained from left Equipped Ring",
    ]);
    assert.equal(
      ingenuity?.mods.some((m) => m.includes("{variant:") || m.includes("40-80")),
      false,
    );

    const zerphi = parsed[1];
    assert.equal(zerphi?.name, "Zerphi's Genesis");
    assert.deepEqual(zerphi?.implicits, [
      "{tags:charm}Has (1-2) Charm Slot",
      "(20-30)% increased Stun Threshold",
    ]);
    assert.ok(
      zerphi?.mods.includes("{tags:charm}(25-50)% increased Corrupted Charms effect duration"),
    );
    assert.equal(
      zerphi?.mods.some((m) => m.includes("10-30") || m.includes("{variant:")),
      false,
    );

    const ghostmarch = parsed[2];
    assert.equal(ghostmarch?.name, "Ghostmarch");
    assert.deepEqual(ghostmarch?.mods, [
      "{tags:speed}15% increased Movement Speed",
      "{tags:defences,evasion,energy_shield}(100-150)% increased Evasion and Energy Shield",
      "Dodge Roll passes through Enemies",
    ]);

    const palm = parsed[3];
    assert.equal(palm?.name, "Guiding Palm");
    assert.deepEqual(palm?.implicits, [
      "{variant:1}Grants Skill: Level (1-20) Purity of Fire",
      "{variant:2}Grants Skill: Level (1-20) Purity of Ice",
      "{variant:3}Grants Skill: Level (1-20) Purity of Lightning",
    ]);
    assert.deepEqual(palm?.mods, [
      "{variant:1}Grants Skill: Level (1-20) Purity of Fire",
      "{variant:2}Grants Skill: Level (1-20) Purity of Ice",
      "{variant:3}Grants Skill: Level (1-20) Purity of Lightning",
      "{variant:1}{tags:fire}Allies in your Presence deal (15-23) to (28-35) added Attack Fire Damage",
      "{variant:2}{tags:cold}Allies in your Presence deal (15-23) to (28-35) added Attack Cold Damage",
      "{variant:3}{tags:lightning}Allies in your Presence deal 1 to (56-70) added Attack Lightning Damage",
      "Shared surviving variant mod",
      "{tags:attribute}+(5-10) to all Attributes",
    ]);
    assert.equal(
      palm?.mods.some((m) => m.includes("(4-6)") || m.includes("{variant:1,4}")),
      false,
    );

    const lich = parsed[4];
    assert.equal(lich?.name, "The Unborn Lich");
    assert.equal(
      lich?.mods.some((m) => m.includes("Crafted:")),
      false,
    );
    assert.deepEqual(lich?.mods, [
      "{variant:1}(100-160)% increased Elemental Damage",
      "{variant:2}(25-35)% increased Cast Speed",
    ]);
  });

  it("remaps mixed selectable variants cleanly and preserves pure multi-variants (Controlled Metamorphosis, Mageblood, Megalomaniac)", () => {
    const mixedLua = `return {
[[
The Vertex
Tribal Mask
Variant: Pre 0.4.0
Variant: Equipment
Variant: Skill Gems
Has no Attribute Requirements
{variant:2}Equipment has no Attribute Requirements
{variant:3}Skill Gems have no Attribute Requirements
{variant:1}Equipment and Skill Gems have 50% reduced Attribute Requirements
]],
[[
Mageblood
Utility Belt
Version: Pre 1.0.0
Version: Current
Variant: Legacy of Amethyst
Variant: Legacy of Ruby
Implicits: 2
{version:1}Has (1-3) Charm Slot
{version:2}Has (1-2) Charm Slot
{variant:1}Legacy of Amethyst
{variant:2}Legacy of Ruby
]],
[[
Controlled Metamorphosis
Diamond
Version: Pre 0.4.0
Version: Current
Variant: Very Small Ring
Variant: Small Ring
{variant:1}Only affects Passives in Very Small Ring
{variant:2}Only affects Passives in Small Ring
{version:1}-(23-3)% to Chaos Resistance
]],
[[
Megalomaniac
Diamond
Variant: Mod A
Variant: Mod B
{variant:1}Allocates Pure Power
{variant:2}Allocates Deep Breathing
]],
}`;
    const parsed = parseUniquesLuaText(mixedLua, "Mixed");
    assert.equal(parsed.length, 4);
    assert.deepEqual(parsed[0]?.mods, [
      "Has no Attribute Requirements",
      "{variant:1}Equipment has no Attribute Requirements",
      "{variant:2}Skill Gems have no Attribute Requirements",
    ]);
    assert.deepEqual(parsed[1]?.mods, [
      "Has (1-2) Charm Slot",
      "{variant:1}Legacy of Amethyst",
      "{variant:2}Legacy of Ruby",
    ]);
    assert.deepEqual(parsed[2]?.mods, [
      "{variant:1}Only affects Passives in Very Small Ring",
      "{variant:2}Only affects Passives in Small Ring",
    ]);
    assert.deepEqual(parsed[3]?.mods, [
      "{variant:1}Allocates Pure Power",
      "{variant:2}Allocates Deep Breathing",
    ]);
  });

  it("marks legacy 0.5.5 Fire Penetration I as unobtainable in 1.0 gem obtainability catalog", () => {
    assert.ok(getPatch10RemovedGemNote("Fire Penetration I")?.includes("Elemental Penetration"));
    const res = classifyGemObtainability({
      name: "Fire Penetration I",
      isSupport: true,
      hasLoadedEngineGems: false,
    });
    assert.equal(res.obtainable, false);
    assert.ok(res.reasons.includes("patch_1_0_removed"));
  });
});
