// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { compareBuilds, createBridgeClientWorkerAdapter } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

const MAIN_1H_CLEAN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="72" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Setup">
        <Gem nameSpec="Arc" level="16" quality="0" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" level="16" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Apprentice Wand
Attuned Wand
Quality: 20
Implicits: 0
30% increased Spell Damage
+40 to maximum Mana
</Item>
    <Item id="2">Rarity: RARE
Basic Focus
Twig Focus
Quality: 20
Implicits: 0
+30 to maximum Energy Shield
+20 to maximum Mana
</Item>
    <Item id="3">Rarity: RARE
Simple Vest
Hexer's Robe
Quality: 20
Implicits: 0
+60 to maximum Life
+50 to maximum Energy Shield
</Item>
    <Item id="4">Rarity: RARE
Plain Ring
Iron Ring
Implicits: 0
+20 to maximum Life
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
      <Slot name="Ring 1" itemId="4"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="conditionKilledRecently" boolean="false"/>
      <Input name="usePowerCharges" boolean="false"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

const REF_2H_INFLATED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Setup">
        <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Controlled Destruction" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Considered Casting" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Curse Setup">
        <Gem nameSpec="Conductivity" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Pillar
Ashen Staff
Quality: 20
Implicits: 0
140% increased Spell Damage
+4 to Level of all Lightning Spell Skills
30% increased Cast Speed
</Item>
    <Item id="2">Rarity: RARE
Endgame Regalia
Vile Robe
LevelReq: 84
Quality: 20
Implicits: 0
+160 to maximum Life
+320 to maximum Energy Shield
+120 to Spirit
</Item>
    <Item id="3">Rarity: RARE
Storm Loop
Ruby Ring
Implicits: 0
+80 to maximum Life
25% increased Lightning Damage
15% increased Cast Speed
</Item>
    <Item id="4">Rarity: RARE
Swap Wand
Attuned Wand
Implicits: 0
90% increased Spell Damage
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Ring 1" itemId="3"/>
      <Slot name="Weapon 1 Swap" itemId="4"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="None"/>
      <Input name="conditionKilledRecently" boolean="true"/>
      <Input name="usePowerCharges" boolean="true"/>
      <Input name="useFrenzyCharges" boolean="true"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

const GRANTED_SKILL_MAIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Firebolt" skillId="FireboltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Considered Casting" gemId="Metadata/Items/Gem/SupportGemConsideredCasting" variantId="ConsideredCastingSupport" skillId="SupportConsideredCastingPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Ember Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
+20 to Intelligence
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const GRANTED_SKILL_REF_XML = GRANTED_SKILL_MAIN_XML.replace(
  "Ember Pillar\nAshen Staff\nImplicits: 1\nGrants Skill: Level 10 Firebolt\n+20 to Intelligence",
  "Inferno Pillar\nAshen Staff\nImplicits: 1\nGrants Skill: Level 14 Firebolt\n+40 to Intelligence\n80% increased Spell Damage",
);

describe("compare gap locator live PoB2 engine integration", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("runs bilateral PinnacleSustained normalization, atomic 1H+Focus->2H CoW slot attribution, unmetRequirements gating, WS2 skip, and zero source drift", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-compare-gaps-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);

      const code = xmlToShareCode(MAIN_1H_CLEAN_XML);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const beforeStats = await client.call("get_stats", {}, 20_000);
      const beforeXml = await client.call("save_xml", {}, 20_000);

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      worker.lastGoodCode = code;

      const report = await compareBuilds(worker, {
        refXml: REF_2H_INFLATED_XML,
        normalizeConfig: true,
        engineDir: LIVE_ENGINE_DIR,
      });

      assert.equal(report.ok, true);
      assert.ok(report.configNormalization !== undefined);
      assert.equal(report.configNormalization.preset, "PinnacleSustained");
      assert.ok(
        report.configNormalization.dps.rawRatio !== null &&
          report.configNormalization.dps.normalizedRatio !== null &&
          report.configNormalization.dps.configInflationRatio !== null,
      );
      assert.ok(
        report.configNormalization.dps.configInflationRatio > 1,
        `Expected ref guide config padding to yield configInflationRatio > 1, got ${String(report.configNormalization.dps.configInflationRatio)}`,
      );
      assert.ok(
        report.configNormalization.ref.strippedConfigDiffs.includes(
          "enemyIsBoss: None -> Pinnacle",
        ),
      );

      assert.ok(report.slotAttribution !== undefined);
      assert.equal(report.slotAttribution.normalizedConfig, true);
      assert.equal(report.slotAttribution.mainActiveWeaponSet, 1);

      // Atomic weapon pair (1H Wand + Focus -> 2H Staff) evaluated via lua_cow and ranked positively
      const weaponRow = report.slotAttribution.allSlots.find((r) => r.atomicWeaponPair);
      assert.ok(weaponRow !== undefined, "Expected atomic Weapon 1 + Weapon 2 row");
      assert.equal(weaponRow.slot, "Weapon 1 + Weapon 2");
      assert.equal(weaponRow.evalMode, "lua_cow");
      assert.ok(
        weaponRow.deltaDpsPct > 10,
        `Expected 2H +4 Lightning Staff atomic swap to gain DPS%, got ${weaponRow.deltaDpsPct}`,
      );

      // Endgame Robe (LevelReq 84 vs Lv 72) gated into blockedByRequirements, excluded from topGaps
      const blockedBody = report.slotAttribution.blockedByRequirements.find(
        (r) => r.slot === "Body Armour",
      );
      assert.ok(
        blockedBody !== undefined,
        `Expected LevelReq 84 Body Armour in blockedByRequirements, got: ${JSON.stringify(report.slotAttribution.allSlots)}`,
      );
      assert.equal(blockedBody.equipable, false);
      assert.ok(
        blockedBody.unmetRequirements.some(
          (u) => u.stat === "Level" && u.required >= 84 && u.current === 72,
        ),
        `Expected Level requirement gap, got: ${JSON.stringify(blockedBody.unmetRequirements)}`,
      );
      assert.equal(
        report.slotAttribution.topGaps.some((r) => r.slot === "Body Armour"),
        false,
        "Unequipable Body Armour must not pollute equipable topGaps",
      );

      // WS2 Swap weapon respected & skipped while activeWeaponSet=1
      assert.equal(report.slotAttribution.skippedInactiveWeaponSet.length, 1);
      assert.equal(report.slotAttribution.skippedInactiveWeaponSet[0]?.slot, "Weapon 1 Swap");

      // Prerequisite diff card
      assert.equal(report.prereqDiff.mainSkill.levelDelta, 4);
      assert.equal(report.prereqDiff.mainSkill.qualityDelta, 20);
      assert.equal(report.prereqDiff.progression.level.delta, 20);
      assert.ok(report.prereqDiff.missingUtilityGroups.some((g) => g.name === "Conductivity"));

      // Source build zero contamination
      const afterStats = await client.call("get_stats", {}, 20_000);
      const afterXml = await client.call("save_xml", {}, 20_000);
      assert.deepEqual(afterStats.stats, beforeStats.stats);
      assert.equal(afterXml.xml, beforeXml.xml);
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("carries item-granted skill supports in live PoB2 CoW slot attribution without cliff-negative DPS", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-compare-carry-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);

      const code = xmlToShareCode(GRANTED_SKILL_MAIN_XML);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const beforeStats = await client.call("get_stats", {}, 20_000);
      const beforeXml = await client.call("save_xml", {}, 20_000);

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      worker.lastGoodCode = code;

      const report = await compareBuilds(worker, {
        refXml: GRANTED_SKILL_REF_XML,
        includeSlotGaps: true,
        engineDir: LIVE_ENGINE_DIR,
      });

      assert.ok(report.slotAttribution !== undefined);
      const staffRow = report.slotAttribution.allSlots.find((r) => r.slot === "Weapon 1");
      assert.ok(staffRow !== undefined);
      assert.equal(staffRow.evalMode, "lua_cow");
      assert.ok(
        staffRow.deltaDpsPct > 20,
        `Expected upgraded Firebolt staff with carried supports to gain >20% DPS, got ${staffRow.deltaDpsPct}%`,
      );
      assert.ok(
        (staffRow.carriedGrantedSkills?.length ?? 0) >= 1,
        `Expected carriedGrantedSkills to preserve supports, got ${JSON.stringify(staffRow)}`,
      );

      const afterStats = await client.call("get_stats", {}, 20_000);
      const afterXml = await client.call("save_xml", {}, 20_000);
      assert.deepEqual(afterStats.stats, beforeStats.stats);
      assert.equal(afterXml.xml, beforeXml.xml);
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks candidate gear that tries to self-satisfy its own Int requirement in live PoB2 engine", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-compare-self-req-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    // Main is Lv 85 Sorceress with ~80 Int (base + 65 Int ring), < 121 Int required by Sacramental Robe.
    // Ref Body Armour is Sacramental Robe (req Int=121) WITH +55 to Intelligence, so post-equip out.Int >= 135,
    // which would falsely pass if candidate's own Int were counted toward its own requirement.
    const selfReqMainXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Setup">
        <Gem nameSpec="Arc" level="16" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Simple Vest
Hexer's Robe
Quality: 20
Implicits: 0
+40 to maximum Life
</Item>
    <Item id="2">Rarity: RARE
Mind Band
Iron Ring
Implicits: 0
+65 to Intelligence
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

    const selfReqRefXml = selfReqMainXml.replace(
      "Simple Vest\nHexer's Robe\nQuality: 20\nImplicits: 0\n+40 to maximum Life",
      "Self-Padded Mantle\nSacramental Robe\nQuality: 20\nImplicits: 0\n+55 to Intelligence\n+250 to maximum Energy Shield\n+120 to maximum Life",
    );

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);

      const code = xmlToShareCode(selfReqMainXml);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const beforeStats = await client.call("get_stats", {}, 20_000);
      const beforeXml = await client.call("save_xml", {}, 20_000);

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      worker.lastGoodCode = code;

      const report = await compareBuilds(worker, {
        refXml: selfReqRefXml,
        includeSlotGaps: true,
        engineDir: LIVE_ENGINE_DIR,
      });

      assert.ok(report.slotAttribution !== undefined);
      const blockedBody = report.slotAttribution.blockedByRequirements.find(
        (r) => r.slot === "Body Armour",
      );
      assert.ok(
        blockedBody !== undefined,
        `Expected self-satisfying Sacramental Robe (+55 Int, req 121 Int) to be blocked, got: ${JSON.stringify(report.slotAttribution.allSlots)}`,
      );
      assert.equal(blockedBody.equipable, false);
      const intUnmet = blockedBody.unmetRequirements.find((u) => u.stat === "Int");
      assert.ok(
        intUnmet !== undefined && intUnmet.required >= 121 && intUnmet.current < intUnmet.required,
        `Expected Int requirement deficit with stripped Int < 121, got: ${JSON.stringify(blockedBody.unmetRequirements)}`,
      );
      assert.equal(
        report.slotAttribution.topGaps.some((r) => r.slot === "Body Armour"),
        false,
      );

      const afterStats = await client.call("get_stats", {}, 20_000);
      const afterXml = await client.call("save_xml", {}, 20_000);
      assert.deepEqual(afterStats.stats, beforeStats.stats);
      assert.equal(afterXml.xml, beforeXml.xml);
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
