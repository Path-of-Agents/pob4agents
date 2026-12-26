// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeXmlEntities } from "@pob4agents/build-import";
import { auditLineageSupportConflicts } from "../src/audit/l2_quest_lineage.js";
import { detectQualityBreakpoints } from "../src/audit/quality_breakpoints.js";
import { auditCampaignQuestRewards } from "../src/audit/quest_rewards.js";
import { spliceDimensionXml } from "../src/xml_splice.js";
import {
  findXmlTagBlocks,
  parseActiveConfigSetInputsFromXml,
  parseActiveTreeSpecFromXml,
  parseXmlAttributes,
  removeTagAttribute,
  setTagAttribute,
} from "../src/xml_utils.js";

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

  it("converts self-closing Skill tags to paired tags when splicing gems", () => {
    const selfClosingMain = `<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1"/>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
    const refWithGems = `<PathOfBuilding2>
  <Build level="95" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Comet" skillId="CometPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const splicedMainSkill = spliceDimensionXml(selfClosingMain, refWithGems, "main_skill");
    assert.equal(splicedMainSkill.includes("/>\n<Gem"), false);
    const parsedSkills = findXmlTagBlocks(splicedMainSkill, "Skill");
    assert.equal(parsedSkills.length, 1);
    assert.equal(parsedSkills[0]?.selfClosing, false);
    const parsedGems = findXmlTagBlocks(parsedSkills[0]?.inner ?? "", "Gem").map(
      (g) => parseXmlAttributes(g.header).nameSpec,
    );
    assert.deepEqual(parsedGems, ["Comet"]);
  });

  it("handles quote boundaries, entity-encoded item names, and Build attribute escaping cleanly", () => {
    // 1. Mixed-quote attribute value containing fake `source='...'` must not be modified or stripped.
    const trickySkill = `<Skill enabled="true" label="keep source='Item:9:Fake'" source="Item:1:Real">`;
    const updatedSkill = setTagAttribute(trickySkill, "source", "Item:6:New & Improved");
    const updatedAttrs = parseXmlAttributes(updatedSkill);
    assert.equal(updatedAttrs.label, "keep source='Item:9:Fake'");
    assert.equal(decodeXmlEntities(updatedAttrs.source ?? ""), "Item:6:New & Improved");

    const removedSkill = removeTagAttribute(trickySkill, "source");
    const removedAttrs = parseXmlAttributes(removedSkill);
    assert.equal(removedAttrs.label, "keep source='Item:9:Fake'");
    assert.equal(removedAttrs.source, undefined);

    const noRealSource = `<Skill enabled="true" label="keep source='Item:9:Fake'">`;
    assert.equal(removeTagAttribute(noRealSource, "source"), noRealSource);

    // 2. Item name containing `&amp;` must match decoded old source and avoid `&amp;amp;` double-escape.
    const mainEntityXml = `<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Fire &amp; Ice
Ashen Staff
    </Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="note source='Item:99:Decoy'" slot="Weapon 1" source="Item:1:Fire &amp; Ice, Ashen Staff">
        <Gem nameSpec="Controlled Destruction" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const refEntityXml = `<PathOfBuilding2>
  <Build level='95' className='Witch "Alt"' ascendClassName='Blood &amp; Bone' mainSocketGroup='1'/>
  <Tree activeSpec='1'><Spec treeVersion='1_0' nodes='10'/></Tree>
  <Items activeItemSet="1">
    <Item id="6">
Rarity: RARE
Fire &amp; Ice
Ashen Staff
    </Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="6"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

    const splicedItems = spliceDimensionXml(mainEntityXml, refEntityXml, "items");
    assert.equal(splicedItems.includes("&amp;amp;"), false);
    const skillBlock = findXmlTagBlocks(splicedItems, "Skill")[0];
    assert.ok(skillBlock !== undefined);
    const skillAttrs = parseXmlAttributes(skillBlock.header);
    assert.equal(skillAttrs.label, "note source='Item:99:Decoy'");
    assert.equal(decodeXmlEntities(skillAttrs.source ?? ""), "Item:6:Fire & Ice, Ashen Staff");

    // 3. Single-quoted Build attribute containing unescaped `"` and `&amp;` re-escapes cleanly.
    const splicedTree = spliceDimensionXml(mainEntityXml, refEntityXml, "tree");
    assert.equal(splicedTree.includes("&amp;amp;"), false);
    const buildBlock = findXmlTagBlocks(splicedTree, "Build")[0];
    assert.ok(buildBlock !== undefined);
    const buildAttrs = parseXmlAttributes(buildBlock.header);
    assert.equal(decodeXmlEntities(buildAttrs.className ?? ""), 'Witch "Alt"');
    assert.equal(decodeXmlEntities(buildAttrs.ascendClassName ?? ""), "Blood & Bone");
    assert.equal(buildAttrs.level, "95");
  });

  it("scans quoted '>' attributes linearly without dropping Spec nodes or Config inputs, expands self-closing Sockets, preserves zh-CN granted sources, and clears item-granted main_skill residue", () => {
    // 1. Unescaped '>' inside quoted XML attributes in <Spec> and <Config>
    const arrowXml = `<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Act 1 -> Endgame" treeVersion="1_0" nodes="50986,59915,7741,97,62386"/>
  </Tree>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Act 1 -> Boss">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="usePowerCharges" boolean="false"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

    const parsedTree = parseActiveTreeSpecFromXml(arrowXml);
    assert.equal(parsedTree.treeVersion, "1_0");
    assert.deepEqual(
      [...parsedTree.nodes].sort((a, b) => a - b),
      [97, 7741, 50986, 59915, 62386],
    );
    const parsedCfg = parseActiveConfigSetInputsFromXml(arrowXml);
    assert.equal(parsedCfg.get("enemyIsBoss"), "Pinnacle");
    assert.equal(parsedCfg.get("usePowerCharges"), false);

    // 2. Self-closing <Sockets/> must expand to preserve allocated jewels on BOTH tree and items splices
    const buildWithJewel = `<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" nodes="10,26725">
      <Sockets>
        <Socket nodeId="26725" itemId="3"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="3">Rarity: RARE\nMy Emerald\nEmerald\nImplicits: 0\n+10% to Critical Damage Bonus</Item>
    <ItemSet id="1"><Slot name="Jewel 26725" itemId="3"/></ItemSet>
  </Items>
</PathOfBuilding2>`;

    const buildWithSelfClosingSockets = `<PathOfBuilding2>
  <Build level="95" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Act 1 -> Endgame" treeVersion="1_0" nodes="10,26725">
      <Sockets/>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <ItemSet id="1"/>
  </Items>
</PathOfBuilding2>`;

    const afterTreeSplice = spliceDimensionXml(buildWithJewel, buildWithSelfClosingSockets, "tree");
    const treeSockAfter = findXmlTagBlocks(afterTreeSplice, "Socket").map((s) => ({
      ...parseXmlAttributes(s.header),
    }));
    assert.deepEqual(treeSockAfter, [{ nodeId: "26725", itemId: "3" }]);

    const afterItemsSplice = spliceDimensionXml(
      buildWithSelfClosingSockets,
      buildWithJewel,
      "items",
    );
    const itemsSockAfter = findXmlTagBlocks(afterItemsSplice, "Socket").map((s) => ({
      ...parseXmlAttributes(s.header),
    }));
    assert.deepEqual(itemsSockAfter, [{ nodeId: "26725", itemId: "3" }]);

    // 3. Chinese 赋予技能: preserves source="Item:1:..." across items splice
    const zhBuild = `<PathOfBuilding2>
  <Build level="90" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="10"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
虚空之杖
枯萎法杖
Implicits: 1
赋予技能: 等级 20 力量抽取
    </Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:虚空之杖, 枯萎法杖">
        <Gem nameSpec="Arcane Tempo" support="true" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const zhSpliced = spliceDimensionXml(zhBuild, zhBuild, "items");
    const zhSkill = findXmlTagBlocks(zhSpliced, "Skill")[0];
    assert.ok(zhSkill !== undefined);
    assert.equal(parseXmlAttributes(zhSkill.header).source, "Item:1:虚空之杖, 枯萎法杖");

    // 4. main_skill splice when ref uses an item-granted skill must NOT retain main's Spark gem
    const mainSpark = `<PathOfBuilding2>
  <Build level="90" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" skillId="SparkPlayer" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Arcane Tempo" support="true" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const refGranted = `<PathOfBuilding2>
  <Build level="95" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Attuned Wand">
        <Gem nameSpec="Considered Casting" support="true" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

    const splicedMain = spliceDimensionXml(mainSpark, refGranted, "main_skill");
    const mainSkillAfter = findXmlTagBlocks(splicedMain, "Skill")[0];
    assert.ok(mainSkillAfter !== undefined);
    const mainSkillAttrs = parseXmlAttributes(mainSkillAfter.header);
    assert.equal(mainSkillAttrs.source, "Item:1:Attuned Wand");
    assert.equal(mainSkillAttrs.slot, "Weapon 1");
    const gemsAfter = findXmlTagBlocks(mainSkillAfter.inner, "Gem").map(
      (g) => parseXmlAttributes(g.header).nameSpec,
    );
    assert.deepEqual(gemsAfter, ["Arcane Tempo"]);

    // 5. Hand-crafted item-granted Skill with an explicit active <Gem> still copies source and slot
    const refGrantedExplicitActive = `<PathOfBuilding2>
  <Build level="95" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Withered Wand">
        <Gem nameSpec="Chaos Bolt" skillId="ChaosBoltPlayer" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Considered Casting" support="true" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
    const splicedExplicit = spliceDimensionXml(mainSpark, refGrantedExplicitActive, "main_skill");
    const explicitSkillAfter = findXmlTagBlocks(splicedExplicit, "Skill")[0];
    assert.ok(explicitSkillAfter !== undefined);
    const explicitAttrs = parseXmlAttributes(explicitSkillAfter.header);
    assert.equal(explicitAttrs.source, "Item:1:Withered Wand");
    assert.equal(explicitAttrs.slot, "Weapon 1");
  });
});
