// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tradeListingToPob2ItemText } from "../src/trade/live/listings_valuation.js";
import { extractTradeSocketHeaders } from "../src/trade/live/socketed_runes.js";
import { stripConsumablesFromItemRaw } from "../src/trade/strip_consumables.js";

function headerLines(text: string): string[] {
  return text.split("\n").filter((line) => line.startsWith("Sockets:") || line.startsWith("Rune:"));
}

describe("Trade2 socketed rune header preservation", () => {
  it("preserves multiple socketed runes in socket-index order including duplicates", () => {
    const text = tradeListingToPob2ItemText({
      id: "anon_bow_1",
      item: {
        name: "Gale Arc",
        typeLine: "Gemini Bow",
        baseType: "Gemini Bow",
        rarity: "Rare",
        ilvl: 82,
        sockets: [
          { group: 0, type: "rune" },
          { group: 1, type: "rune" },
          { group: 2, type: "rune" },
        ],
        socketedItems: [
          { socket: 2, frameType: 5, frameTypeId: "Currency", baseType: "Soul Core of Tacati" },
          { socket: 0, frameType: 5, frameTypeId: "Currency", baseType: "Greater Iron Rune" },
          { socket: 1, frameType: 5, frameTypeId: "Currency", baseType: "Greater Iron Rune" },
        ],
        runeMods: ["50% increased Physical Damage", "11% increased Chaos Damage"],
        explicitMods: ["+120 to Accuracy Rating"],
      },
    });

    assert.deepEqual(headerLines(text), [
      "Sockets: S S S",
      "Rune: Greater Iron Rune",
      "Rune: Greater Iron Rune",
      "Rune: Soul Core of Tacati",
    ]);
    assert.ok(text.includes("{enchant}{rune}50% increased Physical Damage"));
  });

  it("keeps total rune socket count for sparse occupied sockets without emitting Rune: None", () => {
    const text = tradeListingToPob2ItemText({
      id: "anon_xbow_sparse",
      item: {
        name: "Iron Volley",
        typeLine: "Desolate Crossbow",
        baseType: "Desolate Crossbow",
        rarity: "Rare",
        sockets: [
          { group: 0, type: "rune" },
          { group: 1, type: "rune" },
        ],
        socketedItems: [
          { socket: 1, frameType: 5, frameTypeId: "Currency", baseType: "Passion of Aldur" },
        ],
        runeMods: ["Attacks with this Weapon have +1 to Maximum Chain"],
      },
    });

    assert.deepEqual(headerLines(text), ["Sockets: S S", "Rune: Passion of Aldur"]);
    assert.equal(text.includes("Rune: None"), false);
  });

  it("skips granted skill gems and support gems while preserving real runes on the same item", () => {
    const gemOnlyBelt = tradeListingToPob2ItemText({
      id: "anon_belt_gem",
      item: {
        name: "Storm Sash",
        typeLine: "Utility Belt",
        baseType: "Utility Belt",
        rarity: "Rare",
        sockets: [],
        socketedItems: [
          { frameType: 4, frameTypeId: "Gem", support: false, baseType: "Blood Nova" },
          { frameType: 4, frameTypeId: "gem", support: true, baseType: "Overextend" },
        ],
      },
    });
    assert.deepEqual(headerLines(gemOnlyBelt), []);

    const weaponWithGrantedSkillAndRune = tradeListingToPob2ItemText({
      id: "anon_xbow_mixed_gem",
      item: {
        name: "Frost Bolt",
        typeLine: "Extravagant Crossbow",
        baseType: "Extravagant Crossbow",
        rarity: "Rare",
        sockets: [
          { group: 0, type: "rune" },
          { group: 1, type: "rune" },
        ],
        socketedItems: [
          { frameType: 4, frameTypeId: "Gem", support: false, baseType: "Ice Fragments" },
          { socket: 1, frameType: 5, frameTypeId: "Currency", baseType: "Passion of Aldur" },
        ],
      },
    });
    assert.deepEqual(headerLines(weaponWithGrantedSkillAndRune), [
      "Sockets: S S",
      "Rune: Passion of Aldur",
    ]);

    const activeSkillGem = tradeListingToPob2ItemText({
      id: "anon_skill_gem",
      item: {
        typeLine: "Incendiary Shot",
        baseType: "Incendiary Shot",
        frameType: 4,
        sockets: [
          { group: 0, type: "gem" },
          { group: 1, type: "gem" },
          { group: 2, type: "gem" },
          { group: 3, type: "gem" },
          { group: 4, type: "gem" },
        ],
        socketedItems: [],
      },
    });
    assert.deepEqual(headerLines(activeSkillGem), []);
  });

  it("separates rune and jewel sockets, skips socketed jewels, and preserves artificer socket counts", () => {
    const text = tradeListingToPob2ItemText({
      id: "anon_gloves_mixed",
      item: {
        name: "Grim Mitts",
        typeLine: "Massive Mitts",
        baseType: "Massive Mitts",
        rarity: "Rare",
        sockets: [
          { group: 0, type: "rune" },
          { group: 1, type: "jewel" },
        ],
        socketedItems: [
          { socket: 0, frameType: 5, frameTypeId: "Currency", baseType: "Cadigan's Epiphany" },
          { socket: 1, frameType: 2, name: "Bramble Heart", typeLine: "Ruby", baseType: "Ruby" },
        ],
      },
    });

    assert.deepEqual(headerLines(text), ["Sockets: S", "Rune: Cadigan's Epiphany", "Sockets: J"]);

    const stripped = stripConsumablesFromItemRaw(text, { slot: "Gloves" });
    assert.equal(stripped.artificerSocketCount, 1);
  });

  it("handles rich links, name fallbacks, unindexed runes, missing sockets, and empty socketedItems", () => {
    const inferred = extractTradeSocketHeaders({
      socketedItems: [
        { socket: 1, typeLine: "[Soul Core of Puhuarte|Soul Core of Puhuarte]" },
        { name: "Greater Desert Rune" },
        { socket: 0, baseType: "None" },
        { baseType: "Time-Lost Sapphire" },
        { baseType: "   " },
      ],
    });
    assert.deepEqual(inferred, {
      runeSocketCount: 2,
      jewelSocketCount: 0,
      runeNames: ["Soul Core of Puhuarte", "Greater Desert Rune"],
    });

    const emptySockets = extractTradeSocketHeaders({
      sockets: [{ type: "augment" }, { type: "" }, {}],
      socketedItems: [],
    });
    assert.deepEqual(emptySockets, {
      runeSocketCount: 3,
      jewelSocketCount: 0,
      runeNames: [],
    });
  });

  it("maps rune socket indices past intervening jewel sockets without inflating runeSocketCount", () => {
    const extracted = extractTradeSocketHeaders({
      sockets: [
        { group: 0, type: "rune" },
        { group: 1, type: "jewel" },
        { group: 2, type: "rune" },
      ],
      socketedItems: [
        { socket: 2, baseType: "Greater Storm Rune" },
        { socket: 1, baseType: "Emerald" },
        { socket: 0, baseType: "Greater Glacial Rune" },
      ],
    });
    assert.deepEqual(extracted, {
      runeSocketCount: 2,
      jewelSocketCount: 1,
      runeNames: ["Greater Glacial Rune", "Greater Storm Rune"],
    });
  });
});
