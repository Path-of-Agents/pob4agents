// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AppError,
  classifySquireDefensiveOffhandItem,
  detectSquireDefensiveOffhandRisk,
  formatSquireItemSetTitle,
  isSquireEquipmentSlotName,
  isSquireItemSetTitle,
  isSquireSkillGemIdentity,
  normalizeSquireEquipmentSlot,
  parseSquireSignalsFromXml,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_EQUIPMENT_SLOTS,
  SQUIRE_HIDDEN_OFFHAND_STAT,
  selectSquireItemSetForActiveSet,
} from "@pob4agents/core";
import { SquireSummarySchema } from "@pob4agents/schema";
import { parseSquireItemSetTitle } from "../src/squire.js";

describe("core/squire primitives", () => {
  it("validates strictly 6 Squire equipment slots and rejects player-only slots", () => {
    assert.deepEqual(SQUIRE_EQUIPMENT_SLOTS, [
      "Weapon 1",
      "Weapon 2",
      "Helmet",
      "Body Armour",
      "Gloves",
      "Boots",
    ]);
    assert.equal(normalizeSquireEquipmentSlot("weapon 1"), "Weapon 1");
    assert.equal(normalizeSquireEquipmentSlot("offhand"), "Weapon 2");
    assert.equal(normalizeSquireEquipmentSlot("helm"), "Helmet");
    assert.equal(normalizeSquireEquipmentSlot("chest"), "Body Armour");
    assert.equal(normalizeSquireEquipmentSlot("gloves"), "Gloves");
    assert.equal(normalizeSquireEquipmentSlot("boots"), "Boots");
    assert.equal(isSquireEquipmentSlotName("Ring 1"), false);
    assert.equal(isSquireEquipmentSlotName("constructor"), false);

    for (const invalid of ["Ring 1", "Amulet", "Belt", "Flask 1", "Weapon 1 Swap"]) {
      assert.throws(
        () => normalizeSquireEquipmentSlot(invalid),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-SLOT",
      );
    }
  });

  it("formats, parses, and matches [Squire] ItemSet titles across variants", () => {
    assert.equal(formatSquireItemSetTitle(), "[Squire] Equipment");
    assert.equal(formatSquireItemSetTitle("Default"), "[Squire] Equipment");
    assert.equal(formatSquireItemSetTitle("Endgame"), "[Squire] Endgame");

    assert.deepEqual(parseSquireItemSetTitle("[Squire] Equipment"), { isSquire: true });
    assert.deepEqual(parseSquireItemSetTitle("[squire] Endgame"), {
      isSquire: true,
      variantName: "Endgame",
    });
    assert.deepEqual(parseSquireItemSetTitle("[SQUIRE]: Bossing"), {
      isSquire: true,
      variantName: "Bossing",
    });
    assert.equal(isSquireItemSetTitle("[SquireX] Fake"), false);
    assert.equal(isSquireItemSetTitle("Default"), false);

    const sets = [
      { id: 1, title: "Leveling" },
      { id: 2, title: "Endgame" },
      { id: 3, title: "[Squire] Leveling" },
      { id: 4, title: "[Squire] Endgame" },
    ];
    assert.equal(selectSquireItemSetForActiveSet(sets, 2)?.id, 4);
    assert.equal(selectSquireItemSetForActiveSet(sets, 1)?.id, 3);
    assert.equal(selectSquireItemSetForActiveSet(sets, 99)?.id, 3);
  });

  it("identifies Summon Squire skill gems across EN, CN, TW, skillId, and gemId", () => {
    assert.equal(isSquireSkillGemIdentity({ skillId: "SquireCompanionPlayer" }), true);
    assert.equal(
      isSquireSkillGemIdentity({ gemId: "Metadata/Items/Gems/SkillGemAscendancySquireCompanion" }),
      true,
    );
    assert.equal(isSquireSkillGemIdentity({ nameSpec: "Summon Squire" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "召唤侍从" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "召喚侍從" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "Rapid Assault" }), false);
  });

  it("detects Shield/Buckler/Parry off-hand risk without false positives on parry mod text", () => {
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Shield",
        baseName: "Braced Tower Shield",
      }),
      "shield",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Buckler",
        baseName: "Leather Buckler",
      }),
      "parry",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "One Hand Sword",
        baseName: "Runic Sword",
        raw: "Rarity: RARE\nTest Sword\nRunic Sword\nImplicits: 1\nGrants Skill: Off-Hand Parry\n+50 to maximum Life",
      }),
      "parry",
    );
    // Weapon 1 sword with Off-Hand Parry must NOT trigger off-hand risk.
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 1",
        itemType: "One Hand Sword",
        raw: "Grants Skill: Off-Hand Parry",
      }),
      undefined,
    );
    // Non-shield offhand with bare "Parry" / "Parried" mod text must NOT false-positive.
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "One Hand Sword",
        baseName: "Broadsword",
        raw: "Rarity: RARE\nSafe Sword\nBroadsword\nParried enemies take 15% increased Damage\n20% increased Parry Damage",
      }),
      undefined,
    );

    const risk = detectSquireDefensiveOffhandRisk([
      { slot: "Weapon 1", name: "Main Sword", itemType: "One Hand Sword" },
      {
        slot: "Weapon 2",
        name: "Wall of Stone",
        itemType: "Shield",
        baseName: "Braced Tower Shield",
      },
    ]);
    assert.ok(risk !== undefined);
    assert.equal(risk.detected, true);
    assert.equal(risk.slot, "Weapon 2");
    assert.equal(risk.kind, "shield");
    assert.equal(risk.hiddenStat, SQUIRE_HIDDEN_OFFHAND_STAT);
  });

  it("parses Squire signals and strict 6-slot bindings from build XML", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <ItemSet id="1" title="Default">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
    <ItemSet id="2" title="[Squire] Equipment">
      <Slot name="Weapon 1" itemId="10"/>
      <Slot name="Weapon 2" itemId="11"/>
      <Slot name="Ring 1" itemId="99"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;
    const parsed = parseSquireSignalsFromXml(xml);
    assert.equal(parsed.hasAscendancyNode, true);
    assert.equal(parsed.hasSquireSkill, true);
    assert.equal(parsed.hasSquireItemSet, true);
    assert.equal(parsed.activeItemSetId, 1);
    const sqSet = parsed.itemSets.find((s) => s.id === 2);
    assert.ok(sqSet !== undefined);
    // Ring 1 inside [Squire] ItemSet is ignored by the strict 6-slot filter.
    assert.deepEqual(sqSet.slots, [
      { name: "Weapon 1", itemId: 10 },
      { name: "Weapon 2", itemId: 11 },
    ]);
  });

  it("enforces strict SquireSummarySchema rejecting unknown keys", () => {
    const valid = SquireSummarySchema.safeParse({
      present: true,
      simulationPhase: "phase1_import_only",
      equipmentStatus: "unavailable_from_source",
      equippedSlotCount: 0,
      missingSlots: [...SQUIRE_EQUIPMENT_SLOTS],
      slots: [],
      skillGroups: [],
    });
    assert.equal(valid.success, true);

    const invalid = SquireSummarySchema.safeParse({
      present: true,
      simulationPhase: "phase1_import_only",
      equipmentStatus: "unavailable_from_source",
      equippedSlotCount: 0,
      missingSlots: [...SQUIRE_EQUIPMENT_SLOTS],
      slots: [],
      skillGroups: [],
      extraField: 123,
    });
    assert.equal(invalid.success, false);
  });
});
