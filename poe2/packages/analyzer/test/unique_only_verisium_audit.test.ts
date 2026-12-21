// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditUniqueOnlyVerisiumBases } from "../src/audit/unique_only_base_audit.js";
import { createTransportWorkerAdapter, inspectEquippedItems, runDeepAudit } from "../src/index.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

describe("@pob4agents/analyzer Verisium unique-only base equipment audit", () => {
  it("flags non-Unique equipped items on Class-A bases while passing legal Uniques and Class-B Rares", () => {
    const audit = auditUniqueOnlyVerisiumBases([
      {
        slotName: "Weapon 1",
        itemName: "Dread Crusher",
        baseName: "Runemastered Wooden Club",
        rarity: "RARE",
        rawText: "",
      },
      {
        slotName: "Weapon 2",
        itemName: "Frosty Spike",
        baseName: "Runeforged Slim Mace",
        rarity: "MAGIC",
        rawText: "",
      },
      {
        slotName: "Weapon 1 Swap",
        itemName: "Mjölner",
        baseName: "Runemastered Torment Club",
        rarity: "UNIQUE",
        rawText: "",
      },
      {
        slotName: "Boots",
        itemName: "Thunderstep",
        baseName: "Runemastered Studded Boots",
        rarity: "UNIQUE",
        rawText: "",
      },
      {
        slotName: "Gloves",
        itemName: "Gale Grip",
        baseName: "Runeforged Steelmail Gauntlets",
        rarity: "RARE",
        rawText: "",
      },
      {
        slotName: "Body Armour",
        itemName: "Breach Husk",
        baseName: "Runemastered Grasping Mail",
        rarity: "RARE",
        rawText: "",
      },
      {
        slotName: "Offhand",
        itemName: "Spaced Rare Club",
        baseName: "",
        rarity: "",
        rawText: `物品種類：單手錘\n稀 有 度${" ".repeat(128)}：稀有\n測試锤\nRunemastered Wooden Club\n--------`,
      },
    ]);

    assert.equal(audit.findings.length, 3);
    assert.equal(audit.warnings.length, 3);
    assert.equal(audit.findings[0]?.category, "unique_only_verisium_base");
    assert.equal(audit.findings[0]?.severity, "warning");
    assert.ok(audit.findings[0]?.message.includes("Runemastered Wooden Club"));
    assert.ok(audit.findings[0]?.message.includes("Brynhand's Mark"));
    assert.ok(audit.findings[1]?.message.includes("Runeforged Slim Mace"));
    assert.ok(audit.findings[1]?.message.includes("Frostbreath"));
    assert.ok(audit.findings[2]?.message.includes("Offhand"));
  });

  it("attaches warnings on inspectEquippedItems and findings on runDeepAudit only for non-Unique Class-A items", async () => {
    const { transport, getState } = createStatefulMockBridge();
    const state = getState();
    state.slots = [
      { name: "Weapon 1", selItemId: 1, shown: true },
      { name: "Weapon 2", selItemId: 2, shown: true },
      { name: "Gloves", selItemId: 3, shown: true },
    ];
    state.items = [
      {
        id: 1,
        name: "Bad Club",
        baseName: "Runeforged Wooden Club",
        rarity: "RARE",
        raw: "Rarity: RARE\nBad Club\nRuneforged Wooden Club",
      },
      {
        id: 2,
        name: "Frostbreath",
        baseName: "Runeforged Slim Mace",
        rarity: "UNIQUE",
        raw: "Rarity: UNIQUE\nFrostbreath\nRuneforged Slim Mace",
      },
      {
        id: 3,
        name: "Good Gloves",
        baseName: "Runeforged Steelmail Gauntlets",
        rarity: "RARE",
        raw: "Rarity: RARE\nGood Gloves\nRuneforged Steelmail Gauntlets",
      },
    ];
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.26.0" });

    const res = await inspectEquippedItems(worker);
    assert.ok(res.warnings !== undefined);
    assert.equal(res.warnings.length, 1);
    assert.ok(res.warnings[0]?.includes("Weapon 1"));
    assert.ok(res.warnings[0]?.includes("Runeforged Wooden Club"));

    const audit = await runDeepAudit(worker);
    const verisiumFindings = audit.findings.filter(
      (f) => f.category === "unique_only_verisium_base",
    );
    assert.equal(verisiumFindings.length, 1);
    assert.ok(verisiumFindings[0]?.message.includes("Runeforged Wooden Club"));
    assert.ok(verisiumFindings[0]?.message.includes("Brynhand's Mark"));
  });
});
