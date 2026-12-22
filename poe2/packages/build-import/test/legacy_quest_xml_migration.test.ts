// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractActiveSpecNodeIds, resolvePoe2BuildSource } from "@pob4agents/build-import";
import { migrateLegacyQuestRewardsXml } from "../src/build_import/legacy_quest_migrate.js";

const LEGACY_SPARSE_NINJA_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build ascendClassName="Infernalist" className="Witch" level="91" mainSocketGroup="1" targetVersion="0_1"/>
\t<Tree activeSpec="1">
\t\t<Spec ascendClassId="1" classId="1" masteryEffects="" nodes="517,1433,1826" treeVersion="1_0">
\t\t\t<Overrides>
\t\t\t\t<AttributeOverride dexNodes="1433" intNodes="1826" strNodes="517"/>
\t\t\t</Overrides>
\t\t</Spec>
\t</Tree>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="questAct 2Valley of the TitansMedallion" string="30% increased Charm Effect Duration
\t+1 Charm Slot"/>
\t\t\t<Input name="questAct 3Venom CryptsVenom Draught" string="25% increased Stun Threshold"/>
\t\t\t<Input name="questAct 4Abandoned PrisonGoddess of Justice" string="30% increased Life Recovery from Flasks"/>
\t\t\t<Input name="questAct 4Eye of HinekoraTribal Medicine" string="30% increased Global Armour, Evasion and Energy Shield"/>
\t\t\t<Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="+5% to Fire Resistance"/>
\t\t\t<Input name="questAct 4Halls Of The DeadTasalio&apos;s Test" string="+5% to Cold Resistance"/>
\t\t\t<Input name="questAct 4Halls Of The DeadTawhoa&apos;s Test" string="+5% to Lightning Resistance"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;

describe("legacy Config quest rewards XML migration to TreeData/1_0 nodes", () => {
  it("migrates sparse poe.ninja-style Lv91 TreeData/1_0 XML choice + default-ON fixed quests without Logbook boons and stays idempotent", async () => {
    const res = migrateLegacyQuestRewardsXml(LEGACY_SPARSE_NINJA_XML);
    assert.equal(res.changed, true);
    assert.equal(res.unmappedInputs.length, 0);
    assert.ok(res.warnings.some((w) => w.startsWith("[legacy-quest-migrated]")));

    const nodes = new Set(extractActiveSpecNodeIds(res.xml));
    // All 7 explicit choice nodes + 9 default-ON fixed campaign nodes = 16 migrated nodes
    for (const fixedId of [34570, 46213, 17386, 49308, 14354, 49123, 9654, 48343, 55625]) {
      assert.equal(nodes.has(fixedId), true, `expected fixed campaign quest node #${fixedId}`);
    }
    for (const choiceId of [22820, 52660, 64768, 61963, 7855, 61559, 30762]) {
      assert.equal(nodes.has(choiceId), true, `expected choice campaign quest node #${choiceId}`);
    }
    // Never auto-allocate Expedition Logbook boons
    for (const logbookId of [7753, 44745, 57906]) {
      assert.equal(
        nodes.has(logbookId),
        false,
        `must not auto-allocate Logbook boon #${logbookId}`,
      );
    }
    // Choice VariantOverrides inserted cleanly inside <Overrides>
    assert.ok(res.xml.includes('<VariantOverride nodeId="22820" effectId="53229"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="52660" effectId="51539"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="64768" effectId="37114"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="61963" effectId="53541"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="7855" effectId="47471"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="61559" effectId="37405"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="30762" effectId="24890"/>'));

    // Re-running on migrated XML is strictly idempotent
    const second = migrateLegacyQuestRewardsXml(res.xml);
    assert.equal(second.changed, false);
    assert.equal(second.migratedNodes.length, 0);
    assert.deepEqual(second.warnings, []);

    // End-to-end through resolvePoe2BuildSource
    const resolved = await resolvePoe2BuildSource(LEGACY_SPARSE_NINJA_XML);
    assert.ok(resolved.warnings.some((w) => w.startsWith("[legacy-quest-migrated]")));
    assert.equal(extractActiveSpecNodeIds(resolved.xml).includes(46213), true);
  });

  it("migrates strictly explicit boolean=true and matched choices when explicit booleans are present, honoring boolean=false", () => {
    const explicitXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build className="Witch" level="90"/>
\t<Tree activeSpec="1">
\t\t<Spec classId="1" nodes="517" treeVersion="1_0"/>
\t</Tree>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="questAct 1FreythornKing In The Mists" boolean="true"/>
\t\t\t<Input name="questAct 3Azak BogIgnagduk" boolean="false"/>
\t\t\t<Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="+5% to Fire Resistance"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;

    const res = migrateLegacyQuestRewardsXml(explicitXml);
    assert.equal(res.changed, true);
    const nodes = new Set(extractActiveSpecNodeIds(res.xml));
    assert.equal(nodes.has(46213), true);
    assert.equal(nodes.has(7855), true);
    assert.equal(nodes.has(14354), false, "must respect explicit boolean=false");
    assert.equal(
      nodes.has(55625),
      false,
      "must not fabricate omitted quests when explicit booleans exist",
    );
    assert.ok(res.xml.includes('<VariantOverride nodeId="7855" effectId="47471"/>'));
  });

  it("emits [legacy-quest-xml] warning for unmappable quest inputs and avoids touching modern or 0.x builds", () => {
    const unmappedXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build className="Witch" level="40"/>
\t<Tree activeSpec="1">
\t\t<Spec classId="1" nodes="517" treeVersion="1_0"/>
\t</Tree>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="questAct 9Unknown AltarReward" string="+99% Mystery Stat"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;
    const unmapped = migrateLegacyQuestRewardsXml(unmappedXml);
    assert.equal(unmapped.changed, false);
    assert.deepEqual(unmapped.unmappedInputs, ["questAct 9Unknown AltarReward"]);
    assert.ok(unmapped.warnings.some((w) => w.startsWith("[legacy-quest-xml]")));

    const modernXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build className="Witch" level="91"/>
\t<Tree activeSpec="1">
\t\t<Spec classId="1" nodes="517,46213,14354,55625" treeVersion="1_0"/>
\t</Tree>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="enemyIsBoss" string="Pinnacle"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;
    const modern = migrateLegacyQuestRewardsXml(modernXml);
    assert.equal(modern.changed, false);
    assert.deepEqual(modern.warnings, []);

    const legacyTree05 = LEGACY_SPARSE_NINJA_XML.replace('treeVersion="1_0"', 'treeVersion="0_5"');
    const res05 = migrateLegacyQuestRewardsXml(legacyTree05);
    assert.equal(res05.changed, false);
    assert.deepEqual(res05.warnings, []);
  });

  it("ignores commented-out <Tree><Spec> blocks when locating the active Spec", () => {
    const commentedXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build className="Witch" level="90"/>
\t<!-- <Tree activeSpec="1"><Spec classId="1" nodes="1" treeVersion="1_0"/></Tree> -->
\t<Tree activeSpec="1">
\t\t<Spec classId="1" nodes="517" treeVersion="1_0"/>
\t</Tree>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="questAct 1FreythornKing In The Mists" boolean="true"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;
    const res = migrateLegacyQuestRewardsXml(commentedXml);
    assert.equal(res.changed, true);
    assert.ok(
      res.xml.includes(
        '<!-- <Tree activeSpec="1"><Spec classId="1" nodes="1" treeVersion="1_0"/></Tree> -->',
      ),
    );
    assert.equal(extractActiveSpecNodeIds(res.xml).includes(46213), true);
  });
});
