// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractActiveSpecWeaponSetNodeIds,
  extractEquippedItemsFromXml,
  parseBuildMetaFromXml,
} from "../src/build_import/fixups/scan.js";
import { sanitizePoe2DbImportedXml } from "../src/build_import/poe2db_sanitize.js";
import { extractXmlImportSummaryAndStats } from "../src/build_import/xml_summary.js";

describe("build-import quote-aware XML scanning", () => {
  it("parses Build, Spec, WeaponSet, Items, Slots, and SkillSets containing quoted '>'", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="92" note="Act 1 -> Endgame" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="2"/>',
      '  <Tree activeSpec="1" note="v1 -> v2">',
      '    <Spec title="Act 1 -> Endgame" treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447">',
      '      <WeaponSet1 label="clear -> boss" nodes="101,102"/>',
      "    </Spec>",
      "  </Tree>",
      '  <Skills activeSkillSet="1" note="old -> new">',
      '    <SkillSet id="1" label="act1 -> maps">',
      '      <Skill enabled="true" label="dup -> drop">',
      '        <Gem skillId="SparkPlayer" nameSpec="Spark" note="a -> b"/>',
      "      </Skill>",
      '      <Skill enabled="true" source="Item:1:Weapon 1" label="item -> keep">',
      '        <Gem skillId="SparkPlayer" nameSpec="Spark"/>',
      "      </Skill>",
      "    </SkillSet>",
      "  </Skills>",
      '  <Items activeItemSet="1" note="starter -> end">',
      '    <Item id="1" note="old -> new">Rarity: RARE',
      "Storm Rod",
      "Withered Wand",
      "Implicits: 0",
      "Rune: Spark",
      "+20% to Fire Resistance",
      "</Item>",
      '    <ItemSet id="1">',
      '      <Slot name="Weapon 1" note="slot -> main" itemId="1"/>',
      "    </ItemSet>",
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");

    const meta = parseBuildMetaFromXml(xml);
    assert.equal(meta.className, "Witch");
    assert.equal(meta.ascendClassName, "Blood Mage");
    assert.equal(meta.classId, 1);
    assert.equal(meta.level, 92);
    assert.equal(meta.treeVersion, "1_0");

    const ws = extractActiveSpecWeaponSetNodeIds(xml);
    assert.deepEqual([...ws.ws1], [101, 102]);

    const items = extractEquippedItemsFromXml(xml);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.slotName, "Weapon 1");

    const sanitized = sanitizePoe2DbImportedXml(xml);
    assert.equal(sanitized.changed, true);
    assert.ok(sanitized.xml.includes('mainSocketGroup="1"'));
    assert.equal(sanitized.xml.includes("Rune: Spark"), false);
  });

  it("extractXmlImportSummaryAndStats preserves mainSocketGroup=2 and mainSkillLabel with double-quoted, single-quoted, and &gt; Build/Skill/Gem attributes", () => {
    const buildVariants = [
      '<Build level="92" title="Act 1 -> Endgame" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="2"/>',
      "<Build level='92' title='Act 1 -> Endgame' className='Witch' ascendClassName='Blood Mage' mainSocketGroup='2'/>",
      '<Build level="92" title="Act 1 -&gt; Endgame" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="2"/>',
    ];
    for (const buildTag of buildVariants) {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PathOfBuilding2>",
        `  ${buildTag}`,
        '  <Tree activeSpec="1"><Spec title="Act 1 -> Endgame" treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447,100"/></Tree>',
        '  <Skills activeSkillSet="1" note="old -> new">',
        '    <SkillSet id="1" label="act1 -> maps">',
        '      <Skill enabled="true" note="clear -> starter">',
        '        <Gem note="a -> b" nameSpec="Spark" enabled="true"/>',
        "      </Skill>",
        '      <Skill enabled="true" note="boss -> main">',
        '        <Gem note="x -> y" nameSpec="Comet" enabled="true"/>',
        "      </Skill>",
        "    </SkillSet>",
        "  </Skills>",
        '  <PlayerStat note="p -> q" stat="CombinedDPS" value="123456"/>',
        "</PathOfBuilding2>",
      ].join("\n");

      const extracted = extractXmlImportSummaryAndStats(xml);
      assert.equal(extracted.summary.mainSocketGroup, 2);
      assert.equal(extracted.summary.mainSkillLabel, "Comet");
      assert.equal(extracted.summary.skillGroupsCount, 2);
      assert.equal(extracted.summary.className, "Witch");
      assert.equal(extracted.summary.allocatedNodesCount, 2);
      assert.equal(extracted.stats.CombinedDPS, 123456);
    }
  });
});
