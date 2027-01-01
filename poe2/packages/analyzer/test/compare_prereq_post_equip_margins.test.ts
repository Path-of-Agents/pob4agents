// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeComparePrereqDiff } from "../src/compare/compare_prereqs.js";

function makeXml(params: {
  readonly spirit: number;
  readonly spiritUnreserved: number;
  readonly str?: number;
  readonly dex?: number;
  readonly int?: number;
  readonly reqStr?: number;
  readonly reqInt?: number;
  readonly itemsXml: string;
  readonly slotsXml: string;
}): string {
  const stats = [
    `<PlayerStat stat="Spirit" value="${params.spirit}"/>`,
    `<PlayerStat stat="SpiritUnreserved" value="${params.spiritUnreserved}"/>`,
    ...(params.str !== undefined ? [`<PlayerStat stat="Str" value="${params.str}"/>`] : []),
    ...(params.dex !== undefined ? [`<PlayerStat stat="Dex" value="${params.dex}"/>`] : []),
    ...(params.int !== undefined ? [`<PlayerStat stat="Int" value="${params.int}"/>`] : []),
    ...(params.reqStr !== undefined
      ? [`<PlayerStat stat="ReqStr" value="${params.reqStr}"/>`]
      : []),
    ...(params.reqInt !== undefined
      ? [`<PlayerStat stat="ReqInt" value="${params.reqInt}"/>`]
      : []),
  ].join("\n    ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1">
    ${stats}
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="1,10"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Arc" skillId="ArcPlayer" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1">
    ${params.itemsXml}
    <ItemSet id="1" weaponSet="1">
      ${params.slotsXml}
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

describe("compare_prereqs post-equip net Spirit and attribute margins", () => {
  it("eliminates false Spirit shortfall when Ref gear supplies the needed Spirit", () => {
    const mainXml = makeXml({
      spirit: 120,
      spiritUnreserved: 60,
      str: 40,
      dex: 40,
      int: 160,
      itemsXml: `<Item id="1">Rarity: RARE\nPlain Amulet\nJade Amulet\nImplicits: 0\n+20 to Dexterity\n</Item>`,
      slotsXml: `<Slot name="Amulet" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 220,
      spiritUnreserved: 40,
      str: 60,
      dex: 40,
      int: 220,
      reqInt: 200,
      itemsXml: `<Item id="1">Rarity: RARE\nSolar Pendant\nSolar Amulet\nImplicits: 1\n+15 to Spirit\n+65 to Spirit\n+50 to Intelligence\n</Item>`,
      slotsXml: `<Slot name="Amulet" itemId="1"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    // Main base Spirit=120 + gearSpiritDelta (+80) = 200 >= refUsed (180) -> net margin +20, shortfall 0!
    assert.equal(prereq.spirit.gearSpiritDelta, 80);
    assert.equal(prereq.spirit.mainPostEquipTotal, 200);
    assert.equal(prereq.spirit.netMarginAfterEquip, 20);
    assert.equal(prereq.spirit.refReservedExceedsMainTotal, false);
    assert.equal(prereq.spirit.shortfallForRefSetup, 0);

    // Int: Main 160 + gearDelta (+50) = 210 >= 200 -> net margin +10, shortfall 0!
    assert.ok(prereq.attributes !== undefined);
    assert.equal(prereq.attributes.int.gearDelta, 50);
    assert.equal(prereq.attributes.int.mainPostEquip, 210);
    assert.equal(prereq.attributes.int.netMarginAfterEquip, 10);
    assert.equal(prereq.attributes.int.shortfall, 0);
    assert.equal(prereq.attributes.hasShortfall, false);
  });

  it("exposes real Spirit and Attribute shortfalls when replacing Main's Spirit/Attribute gear drops net pool below Ref requirements", () => {
    const mainXml = makeXml({
      spirit: 200,
      spiritUnreserved: 80,
      str: 120,
      dex: 50,
      int: 150,
      itemsXml: `<Item id="1">Rarity: RARE\nOld Sceptre\nRattling Sceptre\nSpirit: 100\nImplicits: 0\n+40 to Strength\n</Item>`,
      slotsXml: `<Slot name="Weapon 2" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 160,
      spiritUnreserved: 10,
      str: 120,
      dex: 50,
      int: 150,
      reqStr: 100,
      itemsXml: `<Item id="1">Rarity: RARE\nRef Focus\nCrystal Focus\nRequires Level 80, 100 Str\nImplicits: 0\n+120 to maximum Energy Shield\n</Item>`,
      slotsXml: `<Slot name="Weapon 2" itemId="1"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    // Naive (refUsed 150 - mainTotal 200) would report 0 shortfall, but losing Sceptre drops Spirit to 100 -> real shortfall 50!
    assert.equal(prereq.spirit.gearSpiritDelta, -100);
    assert.equal(prereq.spirit.mainPostEquipTotal, 100);
    assert.equal(prereq.spirit.netMarginAfterEquip, -50);
    assert.equal(prereq.spirit.refReservedExceedsMainTotal, true);
    assert.equal(prereq.spirit.shortfallForRefSetup, 50);

    // Losing +40 Str on Old Sceptre drops Main Str 120 -> 80 < 100 req -> shortfall 20!
    assert.ok(prereq.attributes !== undefined);
    assert.equal(prereq.attributes.str.gearDelta, -40);
    assert.equal(prereq.attributes.str.mainPostEquip, 80);
    assert.equal(prereq.attributes.str.netMarginAfterEquip, -20);
    assert.equal(prereq.attributes.str.shortfall, 20);
    assert.equal(prereq.attributes.hasShortfall, true);
  });

  it("blocks circular self-grant where an item's own +30 Str cannot satisfy its own 150 Str equip requirement", () => {
    const mainXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 125,
      dex: 50,
      int: 50,
      itemsXml: `<Item id="1">Rarity: RARE\nLight Tunic\nSimple Robe\nImplicits: 0\n+50 to maximum Life\n</Item>`,
      slotsXml: `<Slot name="Body Armour" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 155,
      dex: 50,
      int: 50,
      reqStr: 150,
      itemsXml: `<Item id="1">Rarity: RARE\nTitan Plate\nFull Plate\nRequires Level 80, 150 Str\nImplicits: 0\n+30 to Strength\n</Item>`,
      slotsXml: `<Slot name="Body Armour" itemId="1"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    assert.ok(prereq.attributes !== undefined);
    // Post-equip total would be 155 >= 150, but pre-equip Str is only 125 < 150 -> shortfall 25!
    assert.equal(prereq.attributes.str.mainPostEquip, 155);
    assert.equal(prereq.attributes.str.preEquipAvailable, 125);
    assert.equal(prereq.attributes.str.equipShortfall, 25);
    assert.equal(prereq.attributes.str.shortfall, 25);
    assert.equal(prereq.attributes.str.netMarginAfterEquip, -25);
    assert.equal(prereq.attributes.hasShortfall, true);
  });

  it("allows another equippable item's attribute grant to unlock a higher-requirement item in legal equip order", () => {
    const mainXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 125,
      dex: 50,
      int: 50,
      itemsXml: `<Item id="1">Rarity: RARE\nLight Tunic\nSimple Robe\nImplicits: 0\n+50 to maximum Life\n</Item>`,
      slotsXml: `<Slot name="Body Armour" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 195,
      dex: 50,
      int: 50,
      reqStr: 150,
      itemsXml: [
        `<Item id="1">Rarity: RARE\nTitan Plate\nFull Plate\nRequires Level 80, 150 Str\nImplicits: 0\n+30 to Strength\n</Item>`,
        `<Item id="2">Rarity: RARE\nAmber Charm\nAmber Amulet\nImplicits: 0\n+40 to Strength\n</Item>`,
      ].join("\n    "),
      slotsXml: `<Slot name="Body Armour" itemId="1"/>\n      <Slot name="Amulet" itemId="2"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    assert.ok(prereq.attributes !== undefined);
    // Amber Amulet (req 0 <= 125) equips first -> 165 Str >= 150 -> Titan Plate equips cleanly!
    assert.equal(prereq.attributes.str.mainPostEquip, 195);
    assert.equal(prereq.attributes.str.shortfall, 0);
    assert.equal(prereq.attributes.str.netMarginAfterEquip, 45);
    assert.equal(prereq.attributes.hasShortfall, false);
  });

  it("avoids phantom shortfalls when a main attribute stat is missing/null while gear grants that attribute", () => {
    const mainXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      // mainStr intentionally omitted (null) while main gear grants +40 Str!
      int: 160,
      itemsXml: `<Item id="1">Rarity: RARE\nBrawn Band\nHeavy Belt\nImplicits: 0\n+40 to Strength\n</Item>`,
      slotsXml: `<Slot name="Belt" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      int: 160,
      itemsXml: `<Item id="1">Rarity: RARE\nCloth Sash\nCloth Belt\nImplicits: 0\n+60 to maximum Energy Shield\n</Item>`,
      slotsXml: `<Slot name="Belt" itemId="1"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    assert.ok(prereq.attributes !== undefined);
    assert.equal(prereq.attributes.str.shortfall, 0);
    assert.equal(prereq.attributes.str.equipShortfall, undefined);
    assert.equal(prereq.attributes.dex.shortfall, 0);
    assert.equal(prereq.attributes.int.shortfall, 0);
    assert.equal(prereq.attributes.hasShortfall, false);
  });

  it("detects a 2-item circular attribute deadlock where each item requires the other item's grant", () => {
    const mainXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 100,
      dex: 100,
      int: 80,
      itemsXml: `<Item id="1">Rarity: RARE\nPlain Gloves\nLinen Wraps\nImplicits: 0\n+20 to maximum Life\n</Item>`,
      slotsXml: `<Slot name="Gloves" itemId="1"/>`,
    });
    const refXml = makeXml({
      spirit: 100,
      spiritUnreserved: 50,
      str: 130,
      dex: 130,
      int: 80,
      itemsXml: [
        `<Item id="1">Rarity: RARE\nItem A\nFull Plate\nRequires Level 70, 130 Dex\nImplicits: 0\n+30 to Strength\n</Item>`,
        `<Item id="2">Rarity: RARE\nItem B\nFalcon Jacket\nRequires Level 70, 130 Str\nImplicits: 0\n+30 to Dexterity\n</Item>`,
      ].join("\n    "),
      slotsXml: `<Slot name="Body Armour" itemId="1"/>\n      <Slot name="Gloves" itemId="2"/>`,
    });

    const prereq = computeComparePrereqDiff(mainXml, refXml);
    assert.ok(prereq.attributes !== undefined);
    // Post-equip totals would be 130/130, but starting at 100/100 neither Item A nor Item B can be equipped first!
    assert.equal(prereq.attributes.str.mainPostEquip, 130);
    assert.equal(prereq.attributes.dex.mainPostEquip, 130);
    assert.equal(prereq.attributes.str.equipShortfall, 30);
    assert.equal(prereq.attributes.dex.equipShortfall, 30);
    assert.equal(prereq.attributes.str.shortfall, 30);
    assert.equal(prereq.attributes.dex.shortfall, 30);
    assert.equal(prereq.attributes.hasShortfall, true);
  });
});
