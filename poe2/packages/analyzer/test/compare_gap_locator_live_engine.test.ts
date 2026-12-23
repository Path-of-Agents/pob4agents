// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { compareBuilds, createBridgeClientWorkerAdapter } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  isValidEngineDir,
  locatePoe2Assets,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import { classifyWeaponHandKind } from "../src/compare/compare_slots_plan.js";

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

const JARNGREIPR_MAIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Warrior" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="6" ascendClassId="0" nodes="47175"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Default Attack" skillId="DefaultAttack" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Starter Club
Wooden Club
Implicits: 0
20% increased Physical Damage
</Item>
    <Item id="2">Rarity: UNIQUE
Jarngreipr
Ringmail Gauntlets
Implicits: 0
50% increased Armour and Evasion
+40 to maximum Life
Strength can satisfy other Attribute Requirements of Melee Weapons and Melee Skills
</Item>
    <Item id="3">Rarity: RARE
Titan Band
Iron Ring
Implicits: 0
+140 to Strength
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Gloves" itemId="2"/>
      <Slot name="Ring 1" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const JARNGREIPR_REF_XML = JARNGREIPR_MAIN_XML.replace(
  "Starter Club\nWooden Club\nImplicits: 0\n20% increased Physical Damage",
  "Iron Pike\nStalking Spear\nImplicits: 0\n120% increased Physical Damage",
);

const PAIR_MAIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Warrior" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="6" ascendClassId="0" nodes="47175"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Default Attack" skillId="DefaultAttack" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Plain Staff
Ashen Staff
Implicits: 0
+20 to maximum Mana
</Item>
    <Item id="2">Rarity: RARE
Agility Ring
Iron Ring
Implicits: 0
+93 to Dexterity
+60 to Strength
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const PAIR_ORDERED_REF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Warrior" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="6" ascendClassId="0" nodes="47175"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Default Attack" skillId="DefaultAttack" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Enabler Spear
Hardwood Spear
Implicits: 0
+30 to Dexterity
80% increased Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Dune Guard
Desert Buckler
Implicits: 0
+100 to maximum Life
</Item>
    <Item id="3">Rarity: RARE
Agility Ring
Iron Ring
Implicits: 0
+93 to Dexterity
+60 to Strength
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 2" itemId="2"/>
      <Slot name="Ring 1" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const PAIR_DEADLOCK_REF_XML = PAIR_ORDERED_REF_XML.replace(
  "Enabler Spear\nHardwood Spear\nImplicits: 0\n+30 to Dexterity\n80% increased Physical Damage",
  "Deadlock Spear\nStalking Spear\nImplicits: 0\n+35 to Dexterity\n120% increased Physical Damage",
).replace(
  "Dune Guard\nDesert Buckler\nImplicits: 0\n+100 to maximum Life",
  "Deadlock Buckler\nDesert Buckler\nImplicits: 0\n+35 to Dexterity\n+100 to maximum Life",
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

  it("classifies 100% of live PoB2 Data/Bases/*.lua tags.twohand=true bases without Item Class headers (0 misclassified as 1h/unknown)", () => {
    const basesDir = path.join(resolveGameDir(LIVE_ENGINE_DIR), "Data", "Bases");
    let totalTwoHand = 0;
    const misses: string[] = [];

    for (const file of fs.readdirSync(basesDir)) {
      if (!file.endsWith(".lua")) continue;
      const text = fs.readFileSync(path.join(basesDir, file), "utf8");
      for (const blk of text.split("itemBases[").slice(1)) {
        if (!/\btwohand\s*=\s*true\b/.test(blk)) continue;
        const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(blk);
        const typeMatch = /\btype\s*=\s*"([^"]+)"/.exec(blk);
        if (nameMatch?.[1] === undefined) continue;
        totalTwoHand += 1;
        const baseName = nameMatch[1];
        const expected = typeMatch?.[1] === "Bow" ? "bow" : "2h";
        const rawNoClass = `Rarity: RARE\nEngine Sample\n${baseName}\nImplicits: 0`;
        const got = classifyWeaponHandKind(rawNoClass, baseName, { engineDir: LIVE_ENGINE_DIR });
        if (got !== expected) {
          misses.push(`${baseName} (${typeMatch?.[1] ?? "?"}): got=${got}, expected=${expected}`);
        }
      }
    }

    assert.ok(
      totalTwoHand >= 200,
      `Expected >=200 twohand bases in live PoB2, got ${totalTwoHand}`,
    );
    assert.deepEqual(misses, [], `Misclassified twohand bases: ${misses.slice(0, 10).join("; ")}`);
  });

  it("aligns live PoB2 StrengthSatisfiesMeleeWeaponsAndSkills (Jarngreipr) and atomic weapon pair ordered equipability vs mutual deadlock", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-compare-req-rules-live-"));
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

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });

      // A. Jarngreipr Str-satisfies-melee-Dex check
      const jarnCode = xmlToShareCode(JARNGREIPR_MAIN_XML);
      await client.call("import_code", { code: jarnCode, mode: "replace" }, 30_000);
      worker.lastGoodCode = jarnCode;
      const jarnReport = await compareBuilds(worker, {
        refXml: JARNGREIPR_REF_XML,
        includeSlotGaps: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const spearRow = jarnReport.slotAttribution?.allSlots.find((r) => r.slot === "Weapon 1");
      assert.ok(spearRow !== undefined);
      assert.equal(
        spearRow.equipable,
        true,
        `Expected Jarngreipr StrengthSatisfiesMeleeWeaponsAndSkills to satisfy Stalking Spear Dex req, got: ${JSON.stringify(spearRow)}`,
      );
      assert.deepEqual(spearRow.unmetRequirements, []);

      // B. Ordered legal atomic pair (Hardwood Spear +30 Dex enables Desert Buckler req 115 Dex)
      const pairCode = xmlToShareCode(PAIR_MAIN_XML);
      await client.call("import_code", { code: pairCode, mode: "replace" }, 30_000);
      const beforeStats = await client.call("get_stats", {}, 20_000);
      const beforeXml = await client.call("save_xml", {}, 20_000);
      worker.lastGoodCode = pairCode;

      const orderedReport = await compareBuilds(worker, {
        refXml: PAIR_ORDERED_REF_XML,
        includeSlotGaps: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const orderedPair = orderedReport.slotAttribution?.allSlots.find((r) => r.atomicWeaponPair);
      assert.ok(orderedPair !== undefined, "Expected atomic Weapon 1 + Weapon 2 pair");
      assert.equal(
        orderedPair.equipable,
        true,
        `Expected ordered atomic pair (Hardwood Spear +30 Dex -> Desert Buckler req 115 Dex) to be equipable, got: ${JSON.stringify(orderedPair)}`,
      );
      assert.deepEqual(orderedPair.unmetRequirements, []);

      // C. Mutual deadlock atomic pair (both require >100 Dex, each adds +35 Dex -> neither equipable first)
      const deadlockReport = await compareBuilds(worker, {
        refXml: PAIR_DEADLOCK_REF_XML,
        includeSlotGaps: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const deadlockPair = deadlockReport.slotAttribution?.blockedByRequirements.find(
        (r) => r.atomicWeaponPair,
      );
      assert.ok(
        deadlockPair !== undefined,
        `Expected mutually deadlocked atomic weapon pair in blockedByRequirements, got: ${JSON.stringify(deadlockReport.slotAttribution?.allSlots)}`,
      );
      assert.equal(deadlockPair.equipable, false);
      assert.ok(
        deadlockPair.unmetRequirements.some((u) => u.stat === "Dex" && u.current < u.required),
        `Expected Dex deficit on deadlocked pair, got: ${JSON.stringify(deadlockPair.unmetRequirements)}`,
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
