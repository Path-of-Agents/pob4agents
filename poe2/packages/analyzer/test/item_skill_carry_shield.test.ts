// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  APP_DIR_NAME,
  isRecord,
  isUnknownArray,
  ok,
  readStringOr,
  xmlToShareCode,
} from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { WhatIfOpResultSchema } from "@pob4agents/schema";
import { createTransportWorkerAdapter, rankUniquesForBuild, runWhatIf } from "../src/index.js";
import { applyEquipItemOp } from "../src/what_if/equip_op.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildGrantedSkillTestXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="80" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="2"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" groupCount="2" set1="true" set2="false" set3="false" mainActiveSkill="1" slot="Amulet" source="Item:1:Storm Conduit, Jade Amulet">
        <Gem nameSpec="Lightning Bolt" skillId="LightningBoltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Considered Casting" gemId="Metadata/Items/Gem/SupportGemConsideredCasting" variantId="ConsideredCastingSupport" skillId="SupportConsideredCastingPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1" slot="Weapon 1" source="Item:2:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Firebolt" skillId="FireboltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Considered Casting" gemId="Metadata/Items/Gem/SupportGemConsideredCasting" variantId="ConsideredCastingSupport" skillId="SupportConsideredCastingPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" mainActiveSkill="1" label="ManualSpark">
        <Gem nameSpec="Spark" gemId="Metadata/Items/Gems/SkillGemSpark" variantId="Spark" skillId="SparkPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Storm Conduit
Jade Amulet
Implicits: 1
Grants Skill: Level 10 Lightning Bolt
+20 to maximum Life
    </Item>
    <Item id="2">
Rarity: RARE
Ember Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
+20 to Intelligence
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Amulet" itemId="1"/>
      <Slot name="Weapon 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

const UPGRADED_AMULET_RAW = `Rarity: RARE
Tempest Conduit
Jade Amulet
Implicits: 1
Grants Skill: Level 12 Lightning Bolt
+60 to maximum Life`;

const UPGRADED_ASHEN_STAFF_RAW = `Rarity: RARE
Inferno Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 12 Firebolt
+40 to Intelligence
50% increased Spell Damage`;

const GELID_STAFF_RAW = `Rarity: RARE
Frost Pillar
Gelid Staff
Implicits: 1
Grants Skill: Level 12 Freezing Shards
+40 to Intelligence`;

const UPGRADED_DRUIDIC_RAW = `Rarity: RARE
Tremor Pillar
Druidic Staff
Implicits: 1
Grants Skill: Level 14 Crushing Earth
+40 to Intelligence`;

const UPGRADED_VOLTAIC_RAW = `Rarity: RARE
Tempest Pillar
Voltaic Staff
Implicits: 1
Grants Skill: Level 14 Lightning Bolt
+40 to Intelligence`;

function buildWs3MultiStageXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386,34463,50042"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="true" set1="true" set2="false" set3="false" mainActiveSkill="1" slot="Weapon 1" source="Item:1:Ember Pillar, Ashen Staff">
        <Gem nameSpec="Firebolt" skillId="FireboltPlayer" level="10" quality="0" enabled="true" count="1">
          <StatSetIndex grantedEffect="FireboltPlayer" index="2"/>
        </Gem>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Considered Casting" gemId="Metadata/Items/Gem/SupportGemConsideredCasting" variantId="ConsideredCastingSupport" skillId="SupportConsideredCastingPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" set1="false" set2="true" set3="false" mainActiveSkill="1" slot="Weapon 1 Swap" source="Item:2:Quake Pillar, Druidic Staff">
        <Gem nameSpec="Crushing Earth" skillId="CrushingEarthPlayer" level="10" quality="0" enabled="true" count="1" skillStageCount="3"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" set1="false" set2="false" set3="true" mainActiveSkill="1" slot="Weapon 1 Set 3" source="Item:3:Storm Pillar, Voltaic Staff">
        <Gem nameSpec="Lightning Bolt" skillId="LightningBoltPlayer" level="10" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Controlled Destruction" gemId="Metadata/Items/Gems/SupportGemControlledDestruction" variantId="ControlledDestructionSupport" skillId="SupportControlledDestructionPlayer" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Ember Pillar
Ashen Staff
Implicits: 1
Grants Skill: Level 10 Firebolt
+20 to Intelligence
    </Item>
    <Item id="2">
Rarity: RARE
Quake Pillar
Druidic Staff
Implicits: 1
Grants Skill: Level 10 Crushing Earth
+20 to Intelligence
    </Item>
    <Item id="3">
Rarity: RARE
Storm Pillar
Voltaic Staff
Implicits: 1
Grants Skill: Level 10 Lightning Bolt
+20 to Intelligence
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
      <Slot name="Weapon 1 Set 3" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

describe("poe2_item_skill_carry_shield and equip_op passthrough", () => {
  it("passes through carriedGrantedSkills and droppedGrantedSkills in equip_op without adding empty arrays", async () => {
    const base = createStatefulMockBridge();
    const transport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "add_item") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              item: { id: 99, raw: UPGRADED_ASHEN_STAFF_RAW, primarySlot: "Weapon 1" },
              slots: [{ name: "Weapon 1", selItemId: 99 }],
              carriedGrantedSkills: [
                {
                  slot: "Weapon 1",
                  skillId: "FireboltPlayer",
                  skillName: "Firebolt",
                  oldSource: "Item:2:Ember Pillar, Ashen Staff",
                  newSource: "Item:99:Inferno Pillar, Ashen Staff",
                  groupIndex: 2,
                  supportCount: 2,
                  supports: ["Controlled Destruction", "Considered Casting"],
                  preservedIncludeInFullDPS: true,
                },
              ],
            },
          });
        }
        return base.transport.request(req);
      },
    };
    const worker = createTransportWorkerAdapter(transport);
    const outcome = await applyEquipItemOp(worker, UPGRADED_ASHEN_STAFF_RAW, "Weapon 1");
    assert.equal(outcome.changed, true);
    WhatIfOpResultSchema.parse(outcome.op);
    assert.equal(outcome.op.carriedGrantedSkills?.length, 1);
    assert.equal(outcome.op.carriedGrantedSkills?.[0]?.skillId, "FireboltPlayer");
    assert.deepEqual(outcome.op.carriedGrantedSkills?.[0]?.supports, [
      "Controlled Destruction",
      "Considered Casting",
    ]);
    assert.equal(outcome.op.droppedGrantedSkills, undefined);
  });

  const engineDir = resolveLiveEngineDir();
  it("preserves supports, includeInFullDPS, set1..3, and mainSocketGroup on live PoB2 item swap, and reports droppedGrantedSkills on skill loss", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-carry-shield-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "carry-shield-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      const ver = await client.call("version", {}, 15_000);
      assert.equal(isRecord(ver.caps) && ver.caps.itemSkillCarryShield === true, true);

      const code = xmlToShareCode(buildGrantedSkillTestXml());
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const beforeStats = await client.call("get_stats", {}, 20_000);
      const beforeStatsMap = isRecord(beforeStats.stats) ? beforeStats.stats : {};
      const beforeDps = Number(beforeStatsMap.CombinedDPS ?? beforeStatsMap.FullDPS ?? 0);
      assert.ok(beforeDps > 0, `expected positive baseline DPS, got ${String(beforeDps)}`);

      // 1. Replace Amulet (same Lightning Bolt skillId): verify supports, includeInFullDPS, set1..3, and index preserved.
      const amuRes = await runWhatIf(
        worker,
        { itemText: UPGRADED_AMULET_RAW, slot: "Amulet" },
        { apply: true },
      );
      assert.equal(amuRes.ops.length, 1);
      const amuOp = amuRes.ops[0];
      assert.ok(amuOp !== undefined);
      WhatIfOpResultSchema.parse(amuOp);
      assert.equal(amuOp.carriedGrantedSkills?.length, 1);
      assert.equal(amuOp.carriedGrantedSkills?.[0]?.slot, "Amulet");
      assert.equal(amuOp.carriedGrantedSkills?.[0]?.supportCount, 2);
      assert.equal(amuOp.carriedGrantedSkills?.[0]?.preservedIncludeInFullDPS, true);
      assert.equal(amuOp.droppedGrantedSkills, undefined);

      // 2. Replace Weapon 1 Ashen Staff with upgraded Ashen Staff (same Firebolt skillId, currently mainSocketGroup=2).
      const staffRes = await runWhatIf(
        worker,
        { itemText: UPGRADED_ASHEN_STAFF_RAW, slot: "Weapon 1" },
        { apply: true },
      );
      const staffOp = staffRes.ops[0];
      assert.ok(staffOp !== undefined);
      WhatIfOpResultSchema.parse(staffOp);
      assert.equal(staffOp.carriedGrantedSkills?.length, 1);
      assert.equal(staffOp.carriedGrantedSkills?.[0]?.slot, "Weapon 1");
      assert.equal(staffOp.carriedGrantedSkills?.[0]?.supportCount, 2);
      assert.equal(staffOp.carriedGrantedSkills?.[0]?.groupIndex, 2);
      assert.equal(staffOp.droppedGrantedSkills, undefined);

      const skillsAfterCarry = await client.call("list_skills", {}, 20_000);
      const groupsAfterCarry = Array.isArray(skillsAfterCarry.groups)
        ? skillsAfterCarry.groups.filter(isRecord)
        : [];
      assert.equal(groupsAfterCarry.length, 3);
      assert.equal(Number(skillsAfterCarry.mainSocketGroup ?? 0), 2);
      const amuGrp = groupsAfterCarry[0];
      const staffGrp = groupsAfterCarry[1];
      assert.ok(amuGrp !== undefined && staffGrp !== undefined);
      assert.equal(amuGrp.includeInFullDPS, true);
      assert.equal(staffGrp.includeInFullDPS, true);
      const savedXmlRes = await client.call("save_xml", {}, 20_000);
      const savedXml = readStringOr(savedXmlRes, "xml");
      assert.match(
        savedXml,
        /<Skill[^>]*slot="Amulet"[^>]*set1="true"[^>]*set2="false"[^>]*set3="false"|<Skill[^>]*set1="true"[^>]*set2="false"[^>]*set3="false"[^>]*slot="Amulet"/,
        `expected Amulet granted skill XML to preserve set1=true set2=false set3=false: ${savedXml.slice(0, 1200)}`,
      );
      assert.match(
        savedXml,
        /<Skill[^>]*groupCount="2"[^>]*slot="Amulet"|<Skill[^>]*slot="Amulet"[^>]*groupCount="2"/,
        "expected Amulet granted skill XML to preserve groupCount=2",
      );
      const staffGems = Array.isArray(staffGrp.gems) ? staffGrp.gems.filter(isRecord) : [];
      const staffGemNames = staffGems.map(
        (g) => readStringOr(g, "nameSpec") || readStringOr(g, "name"),
      );
      assert.ok(staffGemNames.includes("Controlled Destruction"));
      assert.ok(staffGemNames.includes("Considered Casting"));

      const afterCarryStats = await client.call("get_stats", {}, 20_000);
      const afterCarryMap = isRecord(afterCarryStats.stats) ? afterCarryStats.stats : {};
      const afterCarryDps = Number(afterCarryMap.CombinedDPS ?? afterCarryMap.FullDPS ?? 0);
      assert.ok(
        afterCarryDps > beforeDps,
        `expected upgraded staff with carried supports to raise DPS (${beforeDps} -> ${afterCarryDps})`,
      );

      // 3. Switch mainSocketGroup to ManualSpark (#3), then replace Weapon 1 with Gelid Staff (drops Firebolt).
      await client.call("set_build_field", { field: "mainSocketGroup", value: 3 }, 20_000);
      const dropRes = await runWhatIf(
        worker,
        { itemText: GELID_STAFF_RAW, slot: "Weapon 1" },
        { apply: true },
      );
      const dropOp = dropRes.ops[0];
      assert.ok(dropOp !== undefined);
      WhatIfOpResultSchema.parse(dropOp);
      assert.equal(dropOp.carriedGrantedSkills, undefined);
      assert.equal(dropOp.droppedGrantedSkills?.length, 1);
      assert.equal(dropOp.droppedGrantedSkills?.[0]?.slot, "Weapon 1");
      assert.deepEqual(dropOp.droppedGrantedSkills?.[0]?.lostSupports, [
        "Controlled Destruction",
        "Considered Casting",
      ]);
      assert.equal(dropOp.droppedGrantedSkills?.[0]?.wasIncludeInFullDPS, true);

      // Verify mainSocketGroup stayed pointing to ManualSpark even after Firebolt group was removed.
      const skillsAfterDrop = await client.call("list_skills", {}, 20_000);
      const groupsAfterDrop = Array.isArray(skillsAfterDrop.groups)
        ? skillsAfterDrop.groups.filter(isRecord)
        : [];
      const mainIdxAfterDrop = Number(skillsAfterDrop.mainSocketGroup ?? 0);
      const mainGrpAfterDrop = groupsAfterDrop[mainIdxAfterDrop - 1];
      assert.ok(mainGrpAfterDrop !== undefined);
      assert.equal(readStringOr(mainGrpAfterDrop, "label"), "ManualSpark");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("zeroes synthetic Default Attack FullDPS when rank_uniques_slot drops an item-granted main skill and supports opt-in includeRaw", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-carry-fulldps-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "carry-fulldps-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      // Only the Weapon 1 Ashen Staff granted Firebolt has includeInFullDPS="true" and is mainSocketGroup=2.
      const xml = buildGrantedSkillTestXml().replace(
        'includeInFullDPS="true" groupCount="2"',
        'includeInFullDPS="false" groupCount="2"',
      );
      await client.call("import_code", { code: xmlToShareCode(xml), mode: "replace" }, 30_000);
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const ranked = await rankUniquesForBuild(worker, {
        slot: "Weapon 1",
        stat: "FullDPS",
        top: 10,
        maxScan: 15,
        evalSanctified: false,
        includeRaw: true,
      });
      assert.equal(ranked.stat, "FullDPS");
      assert.ok(ranked.baseDps > 0, `expected positive FullDPS baseline, got ${ranked.baseDps}`);
      assert.ok(ranked.results.length > 0, "expected unique candidates for Weapon 1");

      let sawRaw = false;
      for (const row of ranked.results) {
        const rawText = readStringOr(row, "raw");
        if (rawText.includes("Rarity:")) {
          sawRaw = true;
        }
        const grantsFirebolt = rawText.toLowerCase().includes("firebolt");
        if (!grantsFirebolt) {
          assert.equal(
            Number(row.dps ?? -1),
            0,
            `expected dropped item-granted main skill to zero FullDPS for '${readStringOr(row, "name")}', got ${String(row.dps)}`,
          );
        }
      }
      assert.equal(sawRaw, true, "expected includeRaw=true to attach raw item text");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves genuine FullDPS of other enabled includeInFullDPS groups when Weapon 1 item-granted main skill is dropped", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-carry-multi-fulldps-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "carry-multi-fulldps-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      // Both Amulet Lightning Bolt (group 1) and Weapon 1 Firebolt (group 2, mainSocketGroup=2)
      // have includeInFullDPS="true".
      const multiXml = buildGrantedSkillTestXml();
      await client.call("import_code", { code: xmlToShareCode(multiXml), mode: "replace" }, 30_000);
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const ranked = await rankUniquesForBuild(worker, {
        slot: "Weapon 1",
        stat: "FullDPS",
        top: 15,
        evalSanctified: false,
        includeRaw: true,
      });
      assert.equal(ranked.stat, "FullDPS");
      assert.ok(ranked.baseDps > 0, `expected positive multi-group FullDPS, got ${ranked.baseDps}`);
      assert.ok(ranked.results.length > 0, "expected unique Weapon 1 candidates");

      let sawPreservedNonFirebolt = false;
      for (const row of ranked.results) {
        const rawText = readStringOr(row, "raw");
        const grantsFirebolt = rawText.toLowerCase().includes("firebolt");
        if (!grantsFirebolt) {
          const candDps = Number(row.dps ?? 0);
          assert.ok(
            candDps > 0,
            `expected remaining enabled includeInFullDPS group (Amulet Lightning Bolt) to preserve genuine FullDPS > 0 for '${readStringOr(row, "name")}', got ${candDps}`,
          );
          sawPreservedNonFirebolt = true;
        }
      }
      assert.equal(
        sawPreservedNonFirebolt,
        true,
        "expected at least one non-Firebolt unique Weapon 1 candidate preserving Amulet FullDPS",
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves carried supports, multi-stage skillPart/skillStageCount metadata, and 3 weapon sets across trade_eval_items and item swaps", {
    skip: engineDir.length === 0,
    timeout: 90_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-carry-ws3-multistage-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "carry-ws3-multistage",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      await client.call(
        "import_code",
        { code: xmlToShareCode(buildWs3MultiStageXml()), mode: "replace" },
        30_000,
      );
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const baseStatsRes = await client.call("get_stats", {}, 20_000);
      const baseStats = isRecord(baseStatsRes.stats) ? baseStatsRes.stats : {};
      const baseDps = Number(baseStats.FullDPS ?? baseStats.CombinedDPS ?? 0);
      assert.ok(baseDps > 0, `expected positive WS1 Firebolt baseline DPS, got ${baseDps}`);

      // 1. trade_eval_items on Weapon 1: carries both supports (higher DPS on upgrade), drops on Gelid, restores cleanly
      const ws1Trade = await worker.call(
        "trade_eval_items",
        {
          slotName: "Weapon 1",
          items: [
            { id: "ws1_upgrade", itemText: UPGRADED_ASHEN_STAFF_RAW },
            { id: "ws1_drop", itemText: GELID_STAFF_RAW },
            { id: "ws1_unparsed", itemText: "not a valid item" },
          ],
        },
        30_000,
      );
      const ws1Rows = isUnknownArray(ws1Trade.results) ? ws1Trade.results.filter(isRecord) : [];
      const ws1Up = ws1Rows.find((r) => r.id === "ws1_upgrade");
      const ws1Drop = ws1Rows.find((r) => r.id === "ws1_drop");
      const ws1Bad = ws1Rows.find((r) => r.id === "ws1_unparsed");
      assert.ok(ws1Up !== undefined && ws1Up.valid === true);
      assert.ok(
        Number(ws1Up.dpsPct ?? 0) > 0,
        `expected positive dpsPct on upgraded Firebolt staff, got ${String(ws1Up.dpsPct)}`,
      );
      const ws1Carried = isUnknownArray(ws1Up.carriedGrantedSkills)
        ? ws1Up.carriedGrantedSkills.filter(isRecord)
        : [];
      assert.equal(ws1Carried.length, 1);
      assert.equal(ws1Carried[0]?.supportCount, 2);
      assert.ok(ws1Drop !== undefined && ws1Drop.valid === true);
      const ws1Dropped = isUnknownArray(ws1Drop.droppedGrantedSkills)
        ? ws1Drop.droppedGrantedSkills.filter(isRecord)
        : [];
      assert.equal(ws1Dropped.length, 1);
      assert.equal(ws1Bad?.valid, false);

      // Baseline stats and multi-stage metadata must be restored with zero drift after trade_eval_items
      const afterTradeStatsRes = await client.call("get_stats", {}, 20_000);
      const afterTradeStats = isRecord(afterTradeStatsRes.stats) ? afterTradeStatsRes.stats : {};
      const afterTradeDps = Number(afterTradeStats.FullDPS ?? afterTradeStats.CombinedDPS ?? 0);
      assert.equal(
        afterTradeDps,
        baseDps,
        "trade_eval_items must restore baseline DPS without drift",
      );

      // 2. trade_eval_items on Weapon 1 Swap (WS2) and Weapon 1 Set 3 (WS3)
      const ws2Trade = await worker.call(
        "trade_eval_items",
        {
          slotName: "Weapon 1 Swap",
          items: [
            { id: "ws2_carry", itemText: UPGRADED_DRUIDIC_RAW },
            { id: "ws2_drop", itemText: UPGRADED_ASHEN_STAFF_RAW },
          ],
        },
        30_000,
      );
      const ws2Rows = isUnknownArray(ws2Trade.results) ? ws2Trade.results.filter(isRecord) : [];
      const ws2CarryRow = ws2Rows.find((r) => r.id === "ws2_carry");
      const ws2DropRow = ws2Rows.find((r) => r.id === "ws2_drop");
      assert.ok(ws2CarryRow !== undefined && ws2CarryRow.valid === true);
      assert.ok(
        isUnknownArray(ws2CarryRow.carriedGrantedSkills) &&
          ws2CarryRow.carriedGrantedSkills.length === 1,
        `expected WS2 carriedGrantedSkills: ${JSON.stringify(ws2CarryRow)}`,
      );
      assert.ok(
        ws2DropRow !== undefined &&
          isUnknownArray(ws2DropRow.droppedGrantedSkills) &&
          ws2DropRow.droppedGrantedSkills.length === 1,
        `expected WS2 droppedGrantedSkills: ${JSON.stringify(ws2DropRow)}`,
      );

      // Verify Weapon 1 Set 3 slot support (if engine supports Set 3 slots)
      const ws3Trade = await worker.call(
        "trade_eval_items",
        {
          slotName: "Weapon 1 Set 3",
          items: [
            { id: "ws3_carry", itemText: UPGRADED_VOLTAIC_RAW },
            { id: "ws3_drop", itemText: UPGRADED_ASHEN_STAFF_RAW },
          ],
        },
        30_000,
      );
      const ws3Rows = isUnknownArray(ws3Trade.results) ? ws3Trade.results.filter(isRecord) : [];
      const ws3CarryRow = ws3Rows.find((r) => r.id === "ws3_carry");
      const ws3DropRow = ws3Rows.find((r) => r.id === "ws3_drop");
      assert.ok(ws3CarryRow !== undefined && ws3CarryRow.valid === true);
      assert.ok(
        isUnknownArray(ws3CarryRow.carriedGrantedSkills) &&
          ws3CarryRow.carriedGrantedSkills.length === 1,
        `expected WS3 carriedGrantedSkills: ${JSON.stringify(ws3CarryRow)}`,
      );
      assert.ok(
        ws3DropRow !== undefined &&
          ws3DropRow.valid === true &&
          isUnknownArray(ws3DropRow.droppedGrantedSkills) &&
          ws3DropRow.droppedGrantedSkills.length === 1,
        `expected WS3 droppedGrantedSkills: ${JSON.stringify(ws3DropRow)}`,
      );

      // 3. Live swaps on WS1 and WS2 preserve multi-statSet index="2", multi-stage skillStageCount="3", and set1/set2/set3
      const swapRes = await runWhatIf(
        worker,
        { itemText: UPGRADED_ASHEN_STAFF_RAW, slot: "Weapon 1" },
        { apply: true },
      );
      assert.equal(swapRes.ops[0]?.carriedGrantedSkills?.length, 1);
      const swapWs2Res = await runWhatIf(
        worker,
        { itemText: UPGRADED_DRUIDIC_RAW, slot: "Weapon 1 Swap" },
        { apply: true },
      );
      assert.equal(swapWs2Res.ops[0]?.carriedGrantedSkills?.length, 1);

      const xmlAfterSwap = readStringOr(await client.call("save_xml", {}, 20_000), "xml");
      assert.match(
        xmlAfterSwap,
        /<StatSetIndex[^>]*grantedEffect="FireboltPlayer"[^>]*index="2"|<StatSetIndex[^>]*index="2"[^>]*grantedEffect="FireboltPlayer"/,
        "expected carried multi-statSet Firebolt skill to preserve StatSetIndex index=2",
      );
      assert.match(
        xmlAfterSwap,
        /skillId="CrushingEarthPlayer"[^>]*skillStageCount="3"|skillStageCount="3"[^>]*skillId="CrushingEarthPlayer"/,
        "expected carried multi-stage Crushing Earth skill to preserve skillStageCount=3",
      );
      assert.match(
        xmlAfterSwap,
        /<Skill[^>]*slot="Weapon 1"[^>]*set1="true"[^>]*set2="false"[^>]*set3="false"|<Skill[^>]*set1="true"[^>]*set2="false"[^>]*set3="false"[^>]*slot="Weapon 1"/,
        "expected Weapon 1 carried skill to preserve set1/set2/set3",
      );
      assert.match(
        xmlAfterSwap,
        /<Skill[^>]*slot="Weapon 1 Swap"[^>]*set1="false"[^>]*set2="true"[^>]*set3="false"|<Skill[^>]*set1="false"[^>]*set2="true"[^>]*set3="false"[^>]*slot="Weapon 1 Swap"/,
        "expected Weapon 1 Swap carried skill to preserve set1/set2/set3",
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
