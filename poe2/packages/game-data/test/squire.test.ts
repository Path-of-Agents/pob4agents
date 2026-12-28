// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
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
  selectSquireItemSetForActiveSet,
} from "@pob4agents/game-data";
import { SquireSummarySchema } from "@pob4agents/schema";
import { parseSquireItemSetTitle, SQUIRE_HIDDEN_OFFHAND_STAT } from "../src/mechanics/squire.js";

describe("game-data/squire primitives", () => {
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

  it("formats, parses, and matches [Squire] ItemSet titles without cross-variant mis-fallback", () => {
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

    // P2-1: Active variant "Endgame" must NOT fall back to another named variant "[Squire] Leveling".
    const partialVariantSets = [
      { id: 1, title: "Leveling" },
      { id: 2, title: "Endgame" },
      { id: 3, title: "[Squire] Leveling" },
    ];
    assert.equal(selectSquireItemSetForActiveSet(partialVariantSets, 2), null);

    // Generic "[Squire] Equipment" remains a valid fallback for named variants.
    const genericFallbackSets = [
      { id: 1, title: "Endgame" },
      { id: 2, title: "[Squire] Equipment" },
    ];
    assert.equal(selectSquireItemSetForActiveSet(genericFallbackSets, 1)?.id, 2);
  });

  it("identifies Summon Squire skill gems across EN, CN, TW, skillId, and gemId", () => {
    assert.equal(isSquireSkillGemIdentity({ skillId: "SquireCompanionPlayer" }), true);
    assert.equal(isSquireSkillGemIdentity({ skillId: "SquireCompanionSupport" }), true);
    assert.equal(
      isSquireSkillGemIdentity({ gemId: "Metadata/Items/Gems/SkillGemAscendancySquireCompanion" }),
      true,
    );
    assert.equal(isSquireSkillGemIdentity({ nameSpec: "Summon Squire" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "召唤侍从" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "召喚侍從" }), true);
    assert.equal(isSquireSkillGemIdentity({ name: "Rapid Assault" }), false);
  });

  it("detects Shield/Buckler/Parry off-hand and 2H Weapon 1 Parry without 1H or bare-mod false positives", () => {
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Shield",
        baseName: "Braced Tower Shield",
      }),
      "shield",
    );
    // Runemastered Crucible Tower Shield: Shield base with explicit Grants Skill: Parry.
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Shield",
        baseName: "Crucible Tower Shield",
        raw: "Rarity: UNIQUE\nRunemastered Crucible Tower Shield\nCrucible Tower Shield\nGrants Skill: Parry",
      }),
      "parry",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Buckler",
        baseName: "Leather Buckler",
      }),
      "parry",
    );
    // Split PoB2 v0.28.0 shield subtypes: Tower Shield / Crest Shield -> shield; Targe -> parry.
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Tower Shield",
        baseName: "Splintered Tower Shield",
      }),
      "shield",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Crest Shield",
        baseName: "Blazon Crest Shield",
      }),
      "shield",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "Targe",
        baseName: "Hardwood Targe",
      }),
      "parry",
    );
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        baseName: "Hardwood Targe",
      }),
      "parry",
    );
    // 1H Sword in Weapon 2 grants Parry (OnlyGrantedFromOffhand=true).
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 2",
        itemType: "One Hand Sword",
        baseName: "Runic Sword",
        raw: "Rarity: RARE\nTest Sword\nRunic Sword\nImplicits: 1\nGrants Skill: Parry\n+50 to maximum Life",
      }),
      "parry",
    );
    // 1H Sword in Weapon 1 stays exempt even with Grants Skill: Parry / Off-Hand Parry.
    assert.equal(
      classifySquireDefensiveOffhandItem({
        slot: "Weapon 1",
        itemType: "One Hand Sword",
        baseName: "Broadsword",
        raw: "Grants Skill: Parry\nGrants Skill: Off-Hand Parry",
      }),
      undefined,
    );
    // P1-2: Two-Handed Sword in Weapon 1 with Grants Skill: Parry DOES trigger when Weapon 2 is empty.
    const twoHandParryRisk = detectSquireDefensiveOffhandRisk([
      {
        slot: "Weapon 1",
        name: "Grand Greatsword",
        itemType: "Two Hand Sword",
        baseName: "Iron Greatsword",
        raw: "Rarity: RARE\nGrand Greatsword\nIron Greatsword\nImplicits: 1\nGrants Skill: Parry",
      },
    ]);
    assert.ok(twoHandParryRisk !== undefined);
    assert.equal(twoHandParryRisk.slot, "Weapon 1");
    assert.equal(twoHandParryRisk.kind, "parry");
    assert.equal(twoHandParryRisk.hiddenStat, SQUIRE_HIDDEN_OFFHAND_STAT);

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

  it("parses active <Spec> and <Skills> only, ignoring <Notes>/<Item> mentions and inactive specs", () => {
    const crlfXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Tree activeSpec="2">',
      `    <Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/>`,
      '    <Spec treeVersion="1_0" nodes="100,200,300"/>',
      "  </Tree>",
      '  <Skills activeSkillSet="2">',
      '    <SkillSet id="1">',
      '      <Skill enabled="true"><Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire"/></Skill>',
      "    </SkillSet>",
      '    <SkillSet id="2">',
      '      <Skill enabled="true"><Gem skillId="LeapSlamPlayer" nameSpec="Leap Slam"/></Skill>',
      "    </SkillSet>",
      "  </Skills>",
      '  <Items activeItemSet="1">',
      '    <Item id="1">Rarity: RARE\r\nNote about skillId="SquireCompanionPlayer"</Item>',
      '    <ItemSet id="1" title="Default"><Slot name="Weapon 1" itemId="1"/></ItemSet>',
      "  </Items>",
      '  <Notes>Do not trigger on nameSpec="Summon Squire" or SkillGemAscendancySquireCompanion in notes!</Notes>',
      "</PathOfBuilding2>",
    ].join("\r\n");

    const inactiveParsed = parseSquireSignalsFromXml(crlfXml);
    assert.equal(inactiveParsed.hasAscendancyNode, false);
    assert.equal(inactiveParsed.hasSquireSkill, false);
    assert.equal(inactiveParsed.hasSquireItemSet, false);

    // Active Spec + Active SkillSet with XML entities & strict 6-slot filter.
    const activeXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem nameSpec="&#x53ec;&#x5524;Summon Squire" skillId="SquireCompanionPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <ItemSet id="1" title="Default"><Slot name="Weapon 1" itemId="1"/></ItemSet>
    <ItemSet id="2" title="[Squire] Boss &amp; Clear">
      <Slot name="Weapon 1" itemId="10"/>
      <Slot name="Weapon 2" itemId="11"/>
      <Slot name="Ring 1" itemId="99"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;
    const parsed = parseSquireSignalsFromXml(activeXml);
    assert.equal(parsed.hasAscendancyNode, true);
    assert.equal(parsed.hasSquireSkill, true);
    assert.equal(parsed.hasSquireItemSet, true);
    const sqSet = parsed.itemSets.find((s) => s.id === 2);
    assert.equal(sqSet?.title, "[Squire] Boss & Clear");
    assert.deepEqual(sqSet?.slots, [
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

  it("parses Squire signals and 6-slot ItemSets when XML tag attributes contain literal '>' arrows", () => {
    const arrowXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Tree note="Campaign -> Endgame" activeSpec="1">',
      `    <Spec title="Lv 70 -> 90" treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}">`,
      '      <WeaponSet1 nodes=""/>',
      "    </Spec>",
      "  </Tree>",
      '  <Skills note="Lv 70 -> 90" activeSkillSet="1">',
      '    <SkillSet title="Act 1 -> 2" id="1">',
      '      <Skill enabled="true">',
      '        <Gem note="Lv 1 -> 20" skillId="SquireCompanionPlayer" nameSpec="Summon Squire" level="20" enabled="true"/>',
      "      </Skill>",
      "    </SkillSet>",
      "  </Skills>",
      '  <Items note="Main -> Swap" activeItemSet="1">',
      '    <ItemSet id="1" title="Act 1 -> [Squire]">',
      '      <Slot note="Main -> Off" name="Weapon 1" itemId="1"/>',
      "    </ItemSet>",
      '    <ItemSet title="[Squire] Act 1 -> Endgame" id="2">',
      '      <Slot note="Squire -> Sword" name="Weapon 1" itemId="10"/>',
      '      <Slot note="Squire -> Helm" name="Helmet" itemId="11"/>',
      '      <Slot name="Ring 1" itemId="99"/>',
      "    </ItemSet>",
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\r\n");

    const parsed = parseSquireSignalsFromXml(arrowXml);
    assert.equal(parsed.hasAscendancyNode, true);
    assert.equal(parsed.hasSquireSkill, true);
    assert.equal(parsed.hasSquireItemSet, true);
    assert.equal(parsed.activeItemSetId, 1);

    const set1 = parsed.itemSets.find((s) => s.id === 1);
    assert.equal(set1?.title, "Act 1 -> [Squire]");
    assert.deepEqual(set1?.slots, []);

    const set2 = parsed.itemSets.find((s) => s.id === 2);
    assert.equal(set2?.title, "[Squire] Act 1 -> Endgame");
    assert.deepEqual(set2?.slots, [
      { name: "Weapon 1", itemId: 10 },
      { name: "Helmet", itemId: 11 },
    ]);
  });
});
