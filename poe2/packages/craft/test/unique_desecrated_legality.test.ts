// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("Unique Abyssal items vs craftable Desecrated modifier cap", () => {
  const engine = loadRealEngine();

  it("allows Heart of the Well (Unique Diamond) with 4 intrinsic {desecrated} modifiers", () => {
    const heartOfTheWell = [
      "Rarity: UNIQUE",
      "Heart of the Well",
      "Diamond",
      "Item Level: 82",
      "LevelReq: 0",
      "Implicits: 0",
      "{desecrated}8% increased Skill Speed",
      "{desecrated}9% increased Stun Buildup",
      "{desecrated}Recover 1% of maximum Mana on Kill",
      "{desecrated}8% increased Attack Speed while a Rare or Unique Enemy is in your Presence",
    ].join("\n");

    const rep = inspectItemText(heartOfTheWell, engine);
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.itemName, "Heart of the Well");
    assert.equal(rep.desecratedModCount, 4);
    assert.equal(rep.isLegal055, true);
    assert.deepEqual(rep.legalityIssues, []);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "DESECRATED_SLOT_OVERFLOW"),
      false,
    );
  });

  it("allows Grip of Kulemak (Unique Ring) with multiple intrinsic {desecrated} modifiers", () => {
    const gripOfKulemak = [
      "Rarity: UNIQUE",
      "Grip of Kulemak",
      "Amethyst Ring",
      "Item Level: 82",
      "Implicits: 1",
      "+13% to Chaos Resistance",
      "{desecrated}+40 to maximum Life",
      "{desecrated}+25% to Cold Resistance",
      "{desecrated}+20% to Fire Resistance",
    ].join("\n");

    const rep = inspectItemText(gripOfKulemak, engine);
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.desecratedModCount, 3);
    assert.equal(rep.isLegal055, true);
    assert.deepEqual(rep.legalityIssues, []);
  });

  it("still enforces the single-Desecrated cap on craftable RARE items", () => {
    const illegalRareRing = [
      "Rarity: RARE",
      "Doom Coil",
      "Amethyst Ring",
      "Item Level: 82",
      "Implicits: 1",
      "+13% to Chaos Resistance",
      "{desecrated}+14% to Lightning and Chaos Resistances",
      "{desecrated}11% increased Skill Effect Duration",
    ].join("\n");

    const rep = inspectItemText(illegalRareRing, engine);
    assert.equal(rep.rarity, "RARE");
    assert.equal(rep.desecratedModCount, 2);
    assert.equal(rep.isLegal055, false);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "DESECRATED_SLOT_OVERFLOW"),
      true,
    );
  });

  it("still enforces the single-Desecrated cap on craftable RARE jewels", () => {
    const illegalRareRuby = [
      "Rarity: RARE",
      "Bramble Cut",
      "Ruby",
      "Item Level: 82",
      "Implicits: 0",
      "{desecrated}9% increased Stun Buildup",
      "{desecrated}Recover 1% of maximum Mana on Kill",
    ].join("\n");

    const rep = inspectItemText(illegalRareRuby, engine);
    assert.equal(rep.rarity, "RARE");
    assert.equal(rep.desecratedModCount, 2);
    assert.equal(rep.isLegal055, false);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "DESECRATED_SLOT_OVERFLOW"),
      true,
    );
  });

  it("strips Runic Ward defence headers and accepts corrupted Omen of Putrefaction rare items without essence misclassification", () => {
    const putrefactionCrown = [
      "Rarity: RARE",
      "Lost Coronet",
      "Runeforged Cryptic Crown",
      "Armour: 86",
      "Energy Shield: 24",
      "Runic Ward: 254",
      "Item Level: 81",
      "LevelReq: 80",
      "Sockets: S S",
      "Rune: Vorana's Carnage",
      "Implicits: 1",
      "{enchant}{rune}Can roll Berserking modifiers",
      "{desecrated}+146 to maximum Life",
      "{desecrated}+25 to Intelligence",
      "{desecrated}+34% to Lightning Resistance",
      "{desecrated}50% increased Warcry Speed",
      "{desecrated}46% increased Rage Cost Efficiency",
      "{desecrated}74% increased Glory generation",
      "Corrupted",
    ].join("\n");

    const rep = inspectItemText(putrefactionCrown, engine);
    assert.equal(rep.rarity, "RARE");
    assert.equal(rep.corrupted, true);
    assert.equal(rep.baseType, "Runeforged Cryptic Crown");
    assert.equal(rep.prefixes.length + rep.suffixes.length + rep.unknownAffixes.length, 6);
    assert.equal(
      [...rep.prefixes, ...rep.suffixes, ...rep.unknownAffixes].some((m) =>
        m.rawText.includes("Runic Ward"),
      ),
      false,
    );
    const lightningRes = rep.suffixes.find((m) => m.rawText.includes("Lightning Resistance"));
    assert.ok(lightningRes !== undefined, "expected Lightning Resistance suffix");
    assert.equal(lightningRes.sourcePool, "normal");
    assert.equal(lightningRes.isCrafted, false);
    assert.equal(lightningRes.isDesecrated, true);
    assert.equal(rep.craftedModCount, 0);
    assert.equal(rep.desecratedModCount, 6);
    assert.equal(rep.isLegal055, true);
    assert.deepEqual(rep.legalityIssues, []);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "DESECRATED_SLOT_OVERFLOW"),
      false,
    );
  });

  it("strips simplified and traditional Chinese Runic Ward headers during clipboard inspection", () => {
    for (const wardLine of ["符文结界: 254", "符文結界: 254"]) {
      const text = [
        "Rarity: RARE",
        "Runic Test Crown",
        "Runeforged Cryptic Crown",
        wardLine,
        "Item Level: 81",
        "Implicits: 0",
        "+146 to maximum Life",
        "{desecrated}74% increased Glory generation",
      ].join("\n");
      const rep = inspectItemText(text, engine);
      assert.equal(rep.prefixes.length + rep.suffixes.length, 2);
      assert.equal(rep.desecratedModCount, 1);
      assert.equal(rep.isLegal055, true);
    }
  });

  it("rejects corrupted rare items mixing multiple desecrated modifiers with non-desecrated modifiers", () => {
    const mixedCorruptedRare = [
      "Rarity: RARE",
      "Corrupted Mismatch",
      "Amethyst Ring",
      "Item Level: 82",
      "Implicits: 1",
      "+13% to Chaos Resistance",
      "+120 to maximum Life",
      "{desecrated}+14% to Lightning and Chaos Resistances",
      "{desecrated}11% increased Skill Effect Duration",
      "Corrupted",
    ].join("\n");

    const rep = inspectItemText(mixedCorruptedRare, engine);
    assert.equal(rep.corrupted, true);
    assert.equal(rep.desecratedModCount, 2);
    assert.equal(rep.isLegal055, false);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "DESECRATED_SLOT_OVERFLOW"),
      true,
    );
  });
});
