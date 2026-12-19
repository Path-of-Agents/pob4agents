// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildSummary,
  createBridgeClientWorkerAdapter,
  diagnoseBuild,
  evaluateSetSwitch,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
} from "@pob4agents/analyzer";
import { AppError, isRecord, xmlToShareCode } from "@pob4agents/core";
import { parseSquireSignalsFromXml, SQUIRE_ASCENDANCY_NODE_ID } from "@pob4agents/game-data";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { SquireSummarySchema } from "@pob4agents/schema";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildKnightXml(includeSquireGear: boolean): string {
  const squireItems = includeSquireGear
    ? `
    <Item id="101">
Rarity: RARE
Squire Extreme Blade
Broadsword
Implicits: 0
+500 to Strength
Adds 500 to 1000 Physical Damage
    </Item>
    <Item id="102">
Rarity: RARE
Squire Extreme Shield
Braced Tower Shield
Implicits: 0
+5000 to maximum Life
+200% to Fire Resistance
    </Item>
    <Item id="103">
Rarity: RARE
Squire Extreme Helm
Soldier Greathelm
Implicits: 0
+500 to Dexterity
+200% to Cold Resistance
    </Item>
    <Item id="104">
Rarity: RARE
Squire Extreme Chest
Maraketh Cuirass
Implicits: 0
+5000 to maximum Energy Shield
+200% to Lightning Resistance
    </Item>
    <Item id="105">
Rarity: RARE
Squire Extreme Gloves
Baroque Gloves
Implicits: 0
+500 to Intelligence
+200% to Chaos Resistance
    </Item>
    <Item id="106">
Rarity: RARE
Squire Extreme Boots
Cinched Boots
Implicits: 0
+100 to Spirit
50% increased Movement Speed
    </Item>`
    : "";

  const squireItemSet = includeSquireGear
    ? `
    <ItemSet id="2" useSecondWeaponSet="false" weaponSet="1" title="[Squire] Equipment">
      <Slot name="Weapon 1" itemId="101"/>
      <Slot name="Weapon 2" itemId="102"/>
      <Slot name="Helmet" itemId="103"/>
      <Slot name="Body Armour" itemId="104"/>
      <Slot name="Gloves" itemId="105"/>
      <Slot name="Boots" itemId="106"/>
    </ItemSet>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Duelist" ascendClassName="Knight" characterLevelAutoMode="false"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="3" classInternalId="3" ascendClassId="2" secondaryAscendClassId="nil" ascendancyInternalId="Duelist2" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}" masteryEffects="">
      <WeaponSet1 nodes=""/>
      <WeaponSet2 nodes=""/>
      <Sockets/>
      <Overrides/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="nil" label="">
        <Gem count="1" skillId="LeapSlamPlayer" gemId="Metadata/Items/Gems/SkillGemLeapSlam" variantId="LeapSlam" nameSpec="Leap Slam" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="nil" includeInFullDPS="nil" label="Summon Squire">
        <Gem count="1" skillId="SquireCompanionPlayer" gemId="Metadata/Items/Gems/SkillGemAscendancySquireCompanion" variantId="SquireCompanion" nameSpec="Summon Squire" level="20" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
        <Gem count="1" skillId="RapidAssaultPlayer" gemId="Metadata/Items/Gems/SkillGemRapidAssault" variantId="RapidAssault" nameSpec="Rapid Assault" level="20" quality="20" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
        <Gem count="1" skillId="IntimidatePlayer" gemId="Metadata/Items/Gems/SkillGemIntimidate" variantId="Intimidate" nameSpec="Intimidate" level="20" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
        <Gem count="1" skillId="SupportRagePlayerThree" gemId="Metadata/Items/Gems/SkillGemRageSupportThree" variantId="RageSupportThree" nameSpec="Rage III" level="1" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
      <Skill enabled="false" mainActiveSkill="nil" includeInFullDPS="nil" label="" source="Tree:${SQUIRE_ASCENDANCY_NODE_ID}">
        <Gem count="1" skillId="SquireCompanionPlayer" gemId="Metadata/Items/Gems/SkillGemAscendancySquireCompanion" variantId="SquireCompanion" nameSpec="Summon Squire" level="1" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="nil"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
  <Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">
    <Item id="1">
Rarity: RARE
Player Baseline Sword
Broadsword
Implicits: 0
+20 to Strength
Adds 20 to 40 Physical Damage
    </Item>${squireItems}
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>${squireItemSet}
  </Items>
  <Notes></Notes>
</PathOfBuilding2>`;
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("live PoB2 engine: Knight Summon Squire zero-pollution and round-trip", () => {
  it("preserves 100% zero stat pollution, round-trips [Squire] ItemSet and nested skills, and stays 0-drift on non-Squire", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "POB2_ENGINE_DIR not configured" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-squire-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_squire_engine",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    try {
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      const baseCode = xmlToShareCode(buildKnightXml(false));
      const squireCode = xmlToShareCode(buildKnightXml(true));

      // 1. Baseline without [Squire] ItemSet.
      await client.call("import_code", { code: baseCode, mode: "replace" });
      const baseStats = await client.call("get_stats", {});
      const baseItemsRes = await inspectEquippedItems(worker, {});
      assert.equal(baseItemsRes.squire?.equipmentStatus, "unavailable_from_source");

      // 2. With 6 extreme-stat Squire items in non-active [Squire] ItemSet.
      await client.call("import_code", { code: squireCode, mode: "replace" });
      const sqStats = await client.call("get_stats", {});
      const keysToCompare = [
        "TotalDPS",
        "CombinedDPS",
        "TotalEHP",
        "Life",
        "EnergyShield",
        "Spirit",
        "SpiritUnreserved",
        "FireResist",
        "ColdResist",
        "LightningResist",
        "ChaosResist",
        "Str",
        "Dex",
        "Int",
      ];
      for (const k of keysToCompare) {
        assert.equal(sqStats[k], baseStats[k], `expected 0 stat pollution on ${k}`);
      }

      // 3. agent_probes.lua list_items exposes squireItemSets; items/skills/summary/diagnose surface Squire cleanly.
      const rawListItems = await client.call("list_items", {});
      assert.equal(Array.isArray(rawListItems.squireItemSets), true);

      const sqItems = await inspectEquippedItems(worker, { squire: true });
      assert.ok(sqItems.squire !== undefined);
      assert.equal(SquireSummarySchema.safeParse(sqItems.squire).success, true);
      assert.equal(sqItems.squire.equipmentStatus, "equipped");
      assert.equal(sqItems.squire.equippedSlotCount, 6);
      assert.equal(sqItems.squire.defensiveOffhandRisk?.kind, "shield");
      assert.equal(
        sqItems.squire.defensiveOffhandRisk?.hiddenStat,
        "does_not_use_item_granted_skills_except_block_parry",
      );
      // P1-1: Player itemSets hide [Squire] and switch-set rejects activating [Squire].
      assert.deepEqual(
        sqItems.itemSets.map((s) => s.title),
        ["Default"],
      );
      const liveSets = await inspectBuildSets(worker);
      assert.deepEqual(
        liveSets.itemSets.map((s) => s.title),
        ["Default"],
      );
      await assert.rejects(
        () => evaluateSetSwitch(worker, { itemSetId: 2 }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );

      const sqSkills = await inspectSkillGroups(worker);
      assert.equal(sqSkills.squire?.skillGroups.length, 1);
      assert.deepEqual(
        sqSkills.squire?.skillGroups[0]?.activeSkills.map((g) => g.name),
        ["Rapid Assault", "Intimidate"],
      );

      const sqSummary = await buildSummary(worker);
      assert.equal(sqSummary.squire?.equippedSlotCount, 6);

      const sqDiag = await diagnoseBuild(worker);
      assert.equal(sqDiag.audit.squire?.equippedSlotCount, 6);
      assert.ok(sqDiag.findings.some((f) => f.category === "squire_defensive_offhand_ai_loop"));

      // 4. save_xml -> import_code round-trip preserves [Squire] ItemSet and all 6 slots.
      const saved = await client.call("save_xml", {});
      const savedXml = typeof saved.xml === "string" ? saved.xml : "";
      const rtSig = parseSquireSignalsFromXml(savedXml);
      assert.equal(rtSig.hasSquireItemSet, true);
      const rtSet = rtSig.itemSets.find((s) => s.title === "[Squire] Equipment");
      assert.equal(rtSet?.slots.length, 6);

      // 5. Non-Squire build has zero squireItemSets and zero squire fields.
      const rangerXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="80" targetVersion="0_1" mainSocketGroup="1" className="Ranger" ascendClassName="Deadeye" characterLevelAutoMode="false"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="2" classInternalId="2" ascendClassId="1" nodes="" masteryEffects=""/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;
      await client.call("import_code", { code: xmlToShareCode(rangerXml), mode: "replace" });
      const nonSqRaw = await client.call("list_items", {});
      assert.equal(Object.hasOwn(nonSqRaw, "squireItemSets"), false);
      const nonSqItems = await inspectEquippedItems(worker, {});
      assert.equal(nonSqItems.squire, undefined);
      const nonSqSum = await buildSummary(worker);
      assert.equal(isRecord(nonSqSum.squire), false);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
