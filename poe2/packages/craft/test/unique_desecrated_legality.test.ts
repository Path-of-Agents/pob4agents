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
});
