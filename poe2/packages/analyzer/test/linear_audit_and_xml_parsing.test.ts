// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditLineageSupportConflicts } from "../src/audit/l2_quest_lineage.js";
import { detectQualityBreakpoints } from "../src/audit/quality_breakpoints.js";
import { auditCampaignQuestRewards } from "../src/audit/quest_rewards.js";
import { spliceDimensionXml } from "../src/xml_splice.js";
import { findXmlTagBlocks, parseXmlAttributes, setTagAttribute } from "../src/xml_utils.js";

describe("@pob4agents/analyzer linear audit and XML attribute parsing", () => {
  it("strips Support suffix linearly in lineage and quality breakpoint audits", () => {
    const longSpaces = `custom${" ".repeat(20_000)}x`;
    const lineage = auditLineageSupportConflicts([
      {
        enabled: true,
        gems: [
          { enabled: true, nameSpec: "Rakiata's Flow   Support" },
          { enabled: true, nameSpec: longSpaces },
        ],
      },
      {
        enabled: true,
        gems: [{ enabled: true, nameSpec: "Rakiata's Flow" }],
      },
    ]);
    assert.equal(lineage.conflicts.length, 1);
    assert.equal(lineage.conflicts[0]?.kind, "lineage_limit_1_conflict");

    const bp = detectQualityBreakpoints(
      [{ enabled: true, gems: [{ enabled: true, nameSpec: longSpaces, quality: 0 }] }],
      {
        qualityRules: [
          {
            gemPattern: "spark",
            exactGemName: `Spark${" ".repeat(20_000)}Support`,
            statLabel: "+1 Projectile",
            valuePerQuality: 0.2,
          },
        ],
      },
    );
    assert.equal(bp.gemsInspected, 1);
  });

  it("parses skill point quest bonuses linearly on multiline and adversarial stat text", () => {
    const audit = auditCampaignQuestRewards(
      { vars: {} },
      {
        questMetadata: [
          {
            key: "questAct1SkillPoints",
            act: "Act 1",
            area: "Clearfell",
            stat: "+2 to Weapon Set Passive Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questMultilineSkillPoints",
            act: "Act 1",
            area: "Ogham",
            stat: "+2\nto Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questMultilinePassiveSkillPoints",
            act: "Act 2",
            area: "Keth",
            stat: "+1\nto Passive\nSkill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questSeparateLineNonMatch",
            act: "Act 2",
            area: "Spire",
            stat: "+3\nto Fire Resistance\nSkill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questSecondPlusSameLineMultiline",
            act: "Act 2",
            area: "Valley",
            stat: "+1 to Strength and +2\nto Skill Points",
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialNewlineRuns",
            act: "Act 3",
            area: "Canyon",
            stat: `${"+0\n".repeat(20_000)}skill point`,
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialSpaces",
            act: "Act 2",
            area: "Desert",
            stat: `+0 ${" ".repeat(20_000)}`,
            useConfig: true,
            isPermanent: true,
          },
          {
            key: "questAdversarialPlusRuns",
            act: "Act 3",
            area: "Marsh",
            stat: "+0 ".repeat(15_000),
            useConfig: true,
            isPermanent: true,
          },
        ],
      },
    );
    assert.equal(audit.missingSkillPointsTotal, 7);
    assert.equal(audit.checkedCount, 8);
  });

  it("parses XML attributes linearly on normal headers and long unclosed identifier runs", () => {
    const attrs = parseXmlAttributes(
      ' level="95" className="Witch" __proto__="ignored" treeVersion = "0_5" ',
    );
    assert.equal(attrs.level, "95");
    assert.equal(attrs.className, "Witch");
    assert.equal(attrs.treeVersion, "0_5");
    assert.equal(Object.hasOwn(attrs, "__proto__"), false);

    const longIdent = "A".repeat(20_000);
    assert.deepEqual(Object.keys(parseXmlAttributes(longIdent)), []);
  });

  it("parses and updates both double-quoted and single-quoted XML attributes", () => {
    const attrs = parseXmlAttributes(
      ` level='95' className="Sorceress" ascendClassName='Stormweaver' __proto__='ignored' `,
    );
    assert.equal(attrs.level, "95");
    assert.equal(attrs.className, "Sorceress");
    assert.equal(attrs.ascendClassName, "Stormweaver");
    assert.equal(Object.hasOwn(attrs, "__proto__"), false);

    const updated = setTagAttribute("<Build level='90' className='Witch'/>", "level", "96");
    assert.equal(updated, "<Build level=\"96\" className='Witch'/>");
    assert.equal((updated.match(/\blevel=/g) ?? []).length, 1);

    const added = setTagAttribute("<Build className='Witch'/>", "level", "96");
    assert.equal(added, "<Build className='Witch' level=\"96\"/>");
  });

  it("keeps Cast on Critical multi-active gems and classifies first-position item-granted supports", () => {
    const mainCocXml = `<PathOfBuilding2>
  <Build level='92' className='Sorceress' ascendClassName='Stormweaver' mainSocketGroup='1'/>
  <Skills activeSkillSet='1'>
    <SkillSet id='1'>
      <Skill enabled='true' mainActiveSkill='2'>
        <Gem nameSpec='Cast on Critical' gemId='Metadata/Items/Gems/SkillGemCastOnCritical' skillId='MetaCastOnCritPlayer' level='20' quality='20' enabled='true'/>
        <Gem nameSpec='Comet' gemId='Metadata/Items/Gems/SkillGemComet' skillId='CometPlayer' level='20' quality='20' enabled='true'/>
        <Gem nameSpec='Controlled Destruction' gemId='Metadata/Items/Gems/SupportGemControlledDestruction' skillId='SupportControlledDestructionPlayer' level='20' quality='0' enabled='true'/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const refSupportsXml = `<PathOfBuilding2>
  <Build level="95" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Rakiata&apos;s Flow" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Considered Casting" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Custom Support Tag" support="true" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const withRefSupports = spliceDimensionXml(mainCocXml, refSupportsXml, "supports");
    const gemsAfterSupports = findXmlTagBlocks(withRefSupports, "Gem").map(
      (g) => parseXmlAttributes(g.header).nameSpec,
    );
    assert.deepEqual(gemsAfterSupports, [
      "Cast on Critical",
      "Comet",
      "Rakiata&apos;s Flow",
      "Considered Casting",
      "Custom Support Tag",
    ]);

    const itemGrantedWithRefActive = spliceDimensionXml(refSupportsXml, mainCocXml, "main_skill");
    const gemsAfterMainSkill = findXmlTagBlocks(itemGrantedWithRefActive, "Gem").map(
      (g) => parseXmlAttributes(g.header).nameSpec,
    );
    assert.deepEqual(gemsAfterMainSkill, [
      "Cast on Critical",
      "Comet",
      "Rakiata&apos;s Flow",
      "Considered Casting",
      "Custom Support Tag",
    ]);
  });

  it("remaps or strips conflicting Sockets itemIds and reconciles Skill item sources on items/tree splicing", () => {
    const mainXml = `<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="10,100,300">
      <Sockets>
        <Socket nodeId="100" itemId="2"/>
        <Socket nodeId="300" itemId="5"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Ember Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
    </Item>
    <Item id="2">
Rarity: RARE
Main Emerald
Emerald
Implicits: 0
+10% to Critical Damage Bonus
    </Item>
    <Item id="3">
Rarity: RARE
Storm Conduit
Jade Amulet
Implicits: 1
Grants Skill: Level 10 Lightning Bolt
    </Item>
    <Item id="4">
Rarity: RARE
Main Body Armour
Rusted Cuirass
    </Item>
    <Item id="5">
Rarity: RARE
Main Ruby
Ruby
    </Item>
    <Item id="7">
Rarity: RARE
Main Boots
Wrapped Boots
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Amulet" itemId="3"/>
      <Slot name="Body Armour" itemId="4"/>
      <Slot name="Boots" itemId="7"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Controlled Destruction" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" slot="Amulet" source="Item:3:Storm Conduit, Jade Amulet">
        <Gem nameSpec="Considered Casting" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const refXml = `<PathOfBuilding2>
  <Build level="95" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="10,100,200">
      <Sockets>
        <Socket nodeId='100' itemId='4'/>
        <Socket nodeId='200' itemId='7'/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Ref Ring
Ruby Ring
    </Item>
    <Item id="4">
Rarity: RARE
Ref Sapphire
Sapphire
    </Item>
    <Item id="5">
Rarity: RARE
Ref Bow
Warmonger Bow
    </Item>
    <Item id="6">
Rarity: RARE
Inferno Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 14 Firebolt
    </Item>
    <Item id="7">
Rarity: RARE
Ref Diamond
Time-Lost Diamond
    </Item>
    <Item id="8">
Rarity: RARE
Plain Amulet
Jade Amulet
Implicits: 0
+50 to maximum Life
    </Item>
    <ItemSet id="1">
      <Slot name="Ring 1" itemId="1"/>
      <Slot name="Weapon 1" itemId="6"/>
      <Slot name="Amulet" itemId="8"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    // Tree splice keeps Main's Items: socket 100 remaps Ref itemId 4 -> Main jewel 2;
    // socket 200 (absent in Main) is stripped so it cannot mispoint to Main's Boots (id=7).
    const splicedTree = spliceDimensionXml(mainXml, refXml, "tree");
    const treeSockets = findXmlTagBlocks(splicedTree, "Socket").map((s) => ({
      ...parseXmlAttributes(s.header),
    }));
    assert.deepEqual(treeSockets, [{ nodeId: "100", itemId: "2" }]);

    // Items splice keeps Main's Tree & Skills: socket 100 remaps Main itemId 2 -> Ref jewel 4;
    // socket 300 (absent in Ref) is stripped so it cannot mispoint to Ref's Bow (id=5);
    // Weapon 1 Skill source remaps to Ref's skill-granting Staff (id=6), while Amulet's stale
    // Item:3 source is stripped because Ref's Amulet grants no skill.
    const splicedItems = spliceDimensionXml(mainXml, refXml, "items");
    const itemSockets = findXmlTagBlocks(splicedItems, "Socket").map((s) => ({
      ...parseXmlAttributes(s.header),
    }));
    assert.deepEqual(itemSockets, [{ nodeId: "100", itemId: "4" }]);

    const skillsAfterItems = findXmlTagBlocks(splicedItems, "Skill").map((s) =>
      parseXmlAttributes(s.header),
    );
    assert.equal(skillsAfterItems[0]?.source, "Item:6:Inferno Pillar, Ashen Staff");
    assert.equal(skillsAfterItems[1]?.source, undefined);
  });
});
