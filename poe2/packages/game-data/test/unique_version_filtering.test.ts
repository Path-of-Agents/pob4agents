// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

  it("drops obsolete Pre 0.1.1 variant on Splinterheart and strips historical {variant:2} prefix", () => {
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

  it("preserves selectable multi-variant options while removing only obsolete Pre 0.x lines on mixed uniques", () => {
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
Megalomaniac
Diamond
Variant: Mod A
Variant: Mod B
{variant:1}Allocates Pure Power
{variant:2}Allocates Deep Breathing
]],
}`;
    const parsed = parseUniquesLuaText(mixedLua, "Mixed");
    assert.equal(parsed.length, 2);
    const vertex = parsed[0];
    assert.deepEqual(vertex?.mods, [
      "Has no Attribute Requirements",
      "{variant:2}Equipment has no Attribute Requirements",
      "{variant:3}Skill Gems have no Attribute Requirements",
    ]);
    const mega = parsed[1];
    assert.deepEqual(mega?.mods, [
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
