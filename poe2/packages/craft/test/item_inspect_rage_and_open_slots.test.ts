// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import { hasOpenPrefix, hasOpenSuffix } from "../src/rules/state_helpers.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("item inspect PoE2 1.0 Maximum Rage, unknown-side open slots, and Unique modifiers", () => {
  const engine = loadRealEngine();

  it("matches +7 to Maximum Rage as T2 Suffix on Crown Mace (3P/3S, 0P/0S open, zero not-in-base-pool warning)", () => {
    const crownMace = [
      "Rarity: RARE",
      "Apocalypse Bash",
      "Crown Mace",
      "Quality: +20%",
      "Item Level: 82",
      "Sockets: S",
      "Implicits: 1",
      "20% Surpassing chance for Empowered Slams to cause an Aftershock",
      "{fractured}Adds 13 to 24 Physical Damage",
      "+7 to Maximum Rage",
      "{desecrated}Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");

    const rep = inspectItemText(crownMace, engine);
    assert.equal(rep.baseSlug, "One_Hand_Maces");
    assert.equal(rep.prefixes.length, 3);
    assert.equal(rep.suffixes.length, 3);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 0);
    assert.equal(rep.openTotal, 0);
    assert.equal(hasOpenPrefix(rep.state), false);
    assert.equal(hasOpenSuffix(rep.state), false);

    const rageMod = rep.suffixes.find((m) => m.rawText.includes("Maximum Rage"));
    assert.ok(rageMod !== undefined, "expected +7 to Maximum Rage in suffixes");
    assert.equal(rageMod.modId, "MaximumRage1");
    assert.equal(rageMod.affixSide, "suffix");
    assert.equal(rageMod.sourcePool, "normal");
    assert.equal(rageMod.displayTier, 2);
    assert.equal(rageMod.requiredLevel, 55);
    assert.equal(rageMod.resolved, true);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "NOT_IN_BASE_POOL"),
      false,
    );
  });

  it("resolves Maximum Rage suffixes across sibling PoE2 1.0 weapon bases and CN text", () => {
    const cases: ReadonlyArray<{
      readonly base: string;
      readonly slug: string;
      readonly line: string;
      readonly expectedModId: string;
      readonly expectedTier: number;
    }> = [
      {
        base: "Massive Greathammer",
        slug: "Two_Hand_Maces",
        line: "+15 to Maximum Rage",
        expectedModId: "MaximumRageTwoHand2",
        expectedTier: 1,
      },
      {
        base: "Crown Mace",
        slug: "One_Hand_Maces",
        line: "+7 怒火上限",
        expectedModId: "MaximumRage1",
        expectedTier: 2,
      },
      {
        base: "Shortsword",
        slug: "One_Hand_Swords",
        line: "+10 to Maximum Rage",
        expectedModId: "MaximumRage2",
        expectedTier: 1,
      },
      {
        base: "Changeling Talisman",
        slug: "Talismans",
        line: "+10 to Maximum Rage",
        expectedModId: "MaximumRageTwoHand1",
        expectedTier: 2,
      },
    ];

    for (const tc of cases) {
      const text = [
        "Rarity: RARE",
        "Rage Sample",
        tc.base,
        "Item Level: 82",
        "Implicits: 0",
        tc.line,
      ].join("\n");
      const rep = inspectItemText(text, engine);
      assert.equal(rep.baseSlug, tc.slug);
      assert.equal(rep.suffixes.length, 1, `expected suffix on ${tc.base}`);
      assert.equal(rep.prefixes.length, 0);
      assert.equal(rep.unknownAffixes.length, 0);
      assert.equal(rep.suffixes[0]?.modId, tc.expectedModId);
      assert.equal(rep.suffixes[0]?.displayTier, tc.expectedTier);
      assert.equal(rep.suffixes[0]?.resolved, true);
    }
  });

  it("never inflates prefixes or reports phantom open slots for unknown-side mods across Rare/Magic/Jewel", () => {
    const unknownLine = "Grants +7 Phantom Mystery Power on Tuesday";

    // Rare 3P + 2S + 1 truly unknown -> 0P / 0S, prefixes <= 3 (never 4P / 2S + 0P / 1S)
    const rare3P2S1U = [
      "Rarity: RARE",
      "Full Six",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
      "Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const r1 = inspectItemText(rare3P2S1U, engine);
    assert.equal(r1.prefixes.length, 3);
    assert.equal(r1.suffixes.length, 2);
    assert.equal(r1.unknownAffixes.length, 1);
    assert.equal(r1.openPrefixes, 0);
    assert.equal(r1.openSuffixes, 0);
    assert.equal(r1.openTotal, 0);
    assert.equal(hasOpenPrefix(r1.state), false);
    assert.equal(hasOpenSuffix(r1.state), false);

    // Rare 2P + 3S + 1 truly unknown -> 0P / 0S
    const rare2P3S1U = [
      "Rarity: RARE",
      "Full Suffixes",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
      "+7 to Maximum Rage",
    ].join("\n");
    const r2 = inspectItemText(rare2P3S1U, engine);
    assert.equal(r2.prefixes.length, 2);
    assert.equal(r2.suffixes.length, 3);
    assert.equal(r2.unknownAffixes.length, 1);
    assert.equal(r2.openPrefixes, 0);
    assert.equal(r2.openSuffixes, 0);
    assert.equal(r2.openTotal, 0);
    assert.equal(hasOpenPrefix(r2.state), false);
    assert.equal(hasOpenSuffix(r2.state), false);

    // Rare 2P + 2S + 1 truly unknown -> openTotal === 1, openP + openS <= openTotal
    const rare2P2S1U = [
      "Rarity: RARE",
      "Five Mod",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const r3 = inspectItemText(rare2P2S1U, engine);
    assert.equal(r3.prefixes.length, 2);
    assert.equal(r3.suffixes.length, 2);
    assert.equal(r3.unknownAffixes.length, 1);
    assert.equal(r3.openTotal, 1);
    assert.equal(r3.openPrefixes, 0);
    assert.equal(r3.openSuffixes, 0);
    assert.ok(r3.openPrefixes + r3.openSuffixes <= r3.openTotal);

    // Magic 1P + 1 unknown -> 0P / 0S
    const magic1P1U = [
      "Rarity: MAGIC",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
    ].join("\n");
    const r4 = inspectItemText(magic1P1U, engine);
    assert.equal(r4.maxPrefixes, 1);
    assert.equal(r4.maxSuffixes, 1);
    assert.equal(r4.openPrefixes, 0);
    assert.equal(r4.openSuffixes, 0);
    assert.equal(r4.openTotal, 0);

    // Rare Jewel 2P + 1S + 1 unknown -> 0P / 0S (2P/2S jewel limits)
    const jewel2P1S1U = [
      "Item Class: Jewels",
      "Rarity: RARE",
      "Blood Shard",
      "Ruby",
      "Item Level: 82",
      "Implicits: 0",
      "12% increased Armour",
      "+2 to Maximum Rage",
      "+10% to Fire Resistance",
      unknownLine,
    ].join("\n");
    const r5 = inspectItemText(jewel2P1S1U, engine);
    assert.equal(r5.maxPrefixes, 2);
    assert.equal(r5.maxSuffixes, 2);
    assert.equal(r5.prefixes.length, 2);
    assert.equal(r5.suffixes.length, 1);
    assert.equal(r5.unknownAffixes.length, 1);
    assert.equal(r5.openPrefixes, 0);
    assert.equal(r5.openSuffixes, 0);
    assert.equal(r5.openTotal, 0);
  });

  it("preserves unambiguous cross-pool suffix side while retaining the not-in-base-pool warning", () => {
    const maceWithCrossPoolSuffix = [
      "Rarity: RARE",
      "Cross Pool Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      "+30% to Fire Resistance",
    ].join("\n");

    const rep = inspectItemText(maceWithCrossPoolSuffix, engine);
    assert.equal(rep.prefixes.length, 1);
    assert.equal(rep.suffixes.length, 1);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.suffixes[0]?.rawText, "+30% to Fire Resistance");
    assert.equal(rep.suffixes[0]?.affixSide, "suffix");
    assert.equal(rep.suffixes[0]?.resolved, false);
    assert.equal(rep.openPrefixes, 2);
    assert.equal(rep.openSuffixes, 2);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "NOT_IN_BASE_POOL" && w.severity === "warning"),
      true,
    );
  });

  it("reports Belly of the Beast (6-mod Unique) with 0P/0S open slots and zero bogus 4P/2S split or warning spam", () => {
    const belly = [
      "Rarity: UNIQUE",
      "Belly of the Beast",
      "Runemastered Explorer Armour",
      "Quality: +20%",
      "Sockets: S S S",
      "Rune: Greater Storm Rune",
      "Rune: Greater Storm Rune",
      "Rune: Greater Glacial Rune",
      "Item Level: 78",
      "Implicits: 0",
      "107% increased Armour and Evasion",
      "+125 to maximum Life",
      "Life Recovery from Flasks can Overflow Maximum Life",
      "26 to 38 Physical Thorns damage",
      "+149 to Stun Threshold",
      "Life Recovery from Flasks is instant",
      "Corrupted",
    ].join("\n");

    const rep = inspectItemText(belly, engine);
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.maxPrefixes, 0);
    assert.equal(rep.maxSuffixes, 0);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 0);
    assert.equal(rep.openTotal, 0);
    assert.equal(rep.prefixes.length, 0);
    assert.equal(rep.suffixes.length, 0);
    assert.equal(rep.unknownAffixes.length, 6);
    assert.equal(
      rep.unknownAffixes.every((m) => m.affixSide === "none" && m.sourcePool === "unique"),
      true,
    );
    assert.equal(
      rep.warnings.some((w) => w.includes("[not-in-base-pool]")),
      false,
    );
    const infoNotInPool = rep.structuredWarnings.filter(
      (w) => w.code === "NOT_IN_BASE_POOL" && w.severity === "info",
    );
    assert.equal(infoNotInPool.length, 2);
  });
});
