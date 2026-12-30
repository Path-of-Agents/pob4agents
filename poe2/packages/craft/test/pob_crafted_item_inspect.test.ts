// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import { detectDomainAndStrip } from "../src/item/clipboard_parser.js";
import { extractRollValues } from "../src/item/mod_matcher.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoB2 Crafted: true item inspect ({prefix}/{suffix} tags and unrolled ranges)", () => {
  const engine = loadRealEngine();

  it("strips {prefix}/{suffix} tags in detectDomainAndStrip while preserving sideHint", () => {
    const pref = detectDomainAndStrip(
      "{tags:resource,mana}{prefix}{range:0.888889}+(15-24) to maximum Mana",
    );
    assert.equal(pref.cleanedText, "+(15-24) to maximum Mana");
    assert.equal(pref.sideHint, "prefix");
    assert.equal(pref.domain, "explicit");

    const suff = detectDomainAndStrip(
      "{tags:cold_resistance,elemental_resistance}{suffix}{range:0}+(6-10)% to Cold Resistance",
    );
    assert.equal(suff.cleanedText, "+(6-10)% to Cold Resistance");
    assert.equal(suff.sideHint, "suffix");
    assert.equal(suff.domain, "explicit");
  });

  it("extracts range midpoints for PoB2 unrolled ranges without breaking rolled Ctrl+Alt+C values", () => {
    assert.deepEqual(
      extractRollValues("+(15-24) to maximum Mana", "+(15-24) to maximum Mana"),
      [19.5],
    );
    assert.deepEqual(
      extractRollValues(
        "Adds 1 to (10-15) Lightning damage to Attacks",
        "Adds 1 to (10-15) Lightning damage to Attacks",
      ),
      [1, 12.5],
    );
    assert.deepEqual(
      extractRollValues("+23(15-24) to maximum Mana", "+23(15-24) to maximum Mana"),
      [23],
    );
  });

  it("inspects a PoB2 Crafted Rare Belt (2P/2S) with exact mod IDs, 1P/1S open, and zero unknown affixes", () => {
    const pobBelt = [
      "Rarity: RARE",
      "Grim Cord",
      "Long Belt",
      "Charm Slots: 2",
      "Unique ID: eb116d0683fb7c0e7f0ce0a30e06f9db9edaaa071c4321167322c9819b6a360a",
      "Crafted: true",
      "Prefix: {range:0.889}IncreasedMana2",
      "Prefix: {range:0.2}BeltFlaskManaRecoveryRate2",
      "Prefix: None",
      "Suffix: {range:0}ColdResist1",
      "Suffix: {range:0}Strength1",
      "Suffix: None",
      "Item Level: 36",
      "LevelReq: 20",
      "Implicits: 2",
      "{tags:charm}{range:0.2}(15-20)% increased Charm Effect Duration",
      "{tags:charm}Has 2 Charm Slots",
      "{tags:resource,mana}{prefix}{range:0.888889}+(15-24) to maximum Mana",
      "{tags:flask,resource,mana}{prefix}{range:0.2}(11-16)% increased Flask Mana Recovery rate",
      "{tags:attribute}{suffix}{range:0}+(5-8) to Strength",
      "{tags:cold_resistance,elemental_resistance,elemental,cold,resistance}{suffix}{range:0}+(6-10)% to Cold Resistance",
    ].join("\n");

    const rep = inspectItemText(pobBelt, engine);
    assert.equal(rep.openPrefixes, 1);
    assert.equal(rep.openSuffixes, 1);
    assert.equal(rep.openTotal, 2);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.warnings.length, 0);
    assert.deepEqual(
      rep.prefixes.map((m) => m.modId),
      ["IncreasedMana2", "BeltFlaskManaRecoveryRate2"],
    );
    assert.deepEqual(
      rep.suffixes.map((m) => m.modId),
      ["Strength1", "ColdResist1"],
    );
  });

  it("inspects a PoB2 Crafted Rare Gloves (3P/2S) including mixed fixed+range attack damage mod", () => {
    const pobGloves = [
      "Rarity: RARE",
      "Woe Knuckle",
      "Ringmail Gauntlets",
      "Armour: 14",
      "Evasion: 11",
      "Crafted: true",
      "Prefix: {range:0.111}IncreasedLife2",
      "Prefix: {range:0.593}IncreasedAccuracy2",
      "Prefix: {range:1}AddedLightningDamage2",
      "Suffix: {range:1}ChaosResist1",
      "Suffix: {range:0.75}ItemFoundRarityIncrease1",
      "Suffix: None",
      "Item Level: 17",
      "Quality: 0",
      "LevelReq: 12",
      "Implicits: 0",
      "{tags:elemental_damage,damage,elemental,lightning,attack}{prefix}{range:1}Adds 1 to (10-15) Lightning damage to Attacks",
      "{tags:attack}{prefix}{range:0.592593}+(33-60) to Accuracy Rating",
      "{tags:resource,life}{prefix}{range:0.111111}+(20-29) to maximum Life",
      "{tags:drop}{suffix}{range:0.75}(6-10)% increased Rarity of Items found",
      "{tags:chaos_resistance,chaos,resistance}{suffix}{range:1}+(4-7)% to Chaos Resistance",
    ].join("\n");

    const rep = inspectItemText(pobGloves, engine);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 1);
    assert.equal(rep.openTotal, 1);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.warnings.length, 0);
    assert.equal(rep.prefixes.length, 3);
    assert.equal(rep.suffixes.length, 2);
  });

  it("inspects a PoB2 Crafted Magic Ring (1P/1S) cleanly without unknown-side warnings", () => {
    const pobMagicRing = [
      "Rarity: MAGIC",
      "Icy Amethyst Ring of the Narwhal",
      "Amethyst Ring",
      "Crafted: true",
      "Prefix: {range:0.5}AddedColdDamage3",
      "Suffix: {range:0.5}ColdResist3",
      "Item Level: 30",
      "Implicits: 1",
      "{tags:chaos_resistance,chaos,resistance}{range:0.166667}+(7-13)% to Chaos Resistance",
      "{prefix}Adds 6 to 10 Cold damage to Attacks",
      "{suffix}+(16-20)% to Cold Resistance",
    ].join("\n");

    const rep = inspectItemText(pobMagicRing, engine);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 0);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.warnings.length, 0);
    assert.equal(rep.prefixes.length, 1);
    assert.equal(rep.suffixes.length, 1);
  });

  it("accumulates rune sockets across multi-line Sockets headers so a trailing Sockets: J never resets replaceableRuneSockets", () => {
    const emptyTwoSocketsWithTrailingJ = [
      "Rarity: RARE",
      "Tempest Vest",
      "Hexer's Robe",
      "Item Level: 82",
      "Sockets: S S",
      "Rune: None",
      "Rune: None",
      "Sockets: J",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const rep2 = inspectItemText(emptyTwoSocketsWithTrailingJ, engine);
    assert.equal(rep2.replaceableRuneSockets, 2);

    const emptyThreeSocketsWithTrailingJ = [
      "Rarity: RARE",
      "Gale Coat",
      "Hexer's Robe",
      "Item Level: 82",
      "Sockets: S S S",
      "Sockets: J",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const rep3 = inspectItemText(emptyThreeSocketsWithTrailingJ, engine);
    assert.equal(rep3.replaceableRuneSockets, 3);

    const oneRuneInTwoSocketsWithTrailingJ = [
      "Rarity: RARE",
      "Iron Garb",
      "Hexer's Robe",
      "Item Level: 82",
      "Sockets: S S",
      "Rune: Iron Rune",
      "Sockets: J",
      "Implicits: 1",
      "{rune}20% increased Armour, Evasion and Energy Shield",
      "+80 to maximum Life",
    ].join("\n");
    const rep1 = inspectItemText(oneRuneInTwoSocketsWithTrailingJ, engine);
    assert.equal(rep1.replaceableRuneSockets, 2);
  });
});
