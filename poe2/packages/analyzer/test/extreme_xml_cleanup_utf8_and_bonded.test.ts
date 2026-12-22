// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createBridgeClientWorkerAdapter, runExtremePipeline } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { applyRunesToItemRaw } from "@pob4agents/solvers";
import { collectXmlItemIds, sanitizeExtremeClonedItemsXml } from "../src/extreme/p5_xml_cleanup.js";
import { loadRuneInstillCatalogFromDir } from "../src/ssot_loaders.js";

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

describe("extreme XML cleanup: orphan intermediate clones and non-Shaman Bonded stripping", () => {
  it("prunes only newly cloned unreferenced orphan items while preserving original spare, Squire, Swap, Socket, and Skill-source items", () => {
    const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Implicits: 0
+120 to maximum Life
</Item>
    <Item id="2">Rarity: UNIQUE
Squire Buckler
Ornate Buckler
Implicits: 0
</Item>
    <Item id="3">Rarity: RARE
Swap Mace
Great Hammer
Implicits: 0
</Item>
    <Item id="4">Rarity: RARE
Original Stash Spare Ring
Ruby Ring
Implicits: 0
</Item>
    <ItemSet id="1" title="Main">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="3"/>
    </ItemSet>
    <ItemSet id="2" title="[Squire] Companion">
      <Slot name="Weapon 2" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    const exportedWithClones = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="100">
      <Sockets>
        <Socket nodeId="500" itemId="26"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" source="Item:27:Granted Staff"/>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Implicits: 0
+120 to maximum Life
</Item>
    <Item id="2">Rarity: UNIQUE
Squire Buckler
Ornate Buckler
Implicits: 0
</Item>
    <Item id="3">Rarity: RARE
Swap Mace
Great Hammer
Implicits: 0
</Item>
    <Item id="4">Rarity: RARE
Original Stash Spare Ring
Ruby Ring
Implicits: 0
</Item>
    <Item id="23">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Rune: Perfect Body Rune
Implicits: 1
{enchant}{rune}+90 to maximum Life
</Item>
    <Item id="24">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Rune: Perfect Body Rune
Rune: Soul Core of Tacati
Implicits: 2
{enchant}{rune}+90 to maximum Life
{enchant}{rune}+13% to Chaos Resistance
</Item>
    <Item id="25">Rarity: RARE
乱世 保身
Slipstrike Vest
Sockets: S S
Rune: Soul Core of Tacati
Rune: Soul Core of Tacati
Implicits: 3
{enchant}{rune}+26% to Chaos Resistance
{enchant}{rune}Bonded: +40 to maximum Life
{enchant}{rune}Bonded: +40 to maximum Mana
+120 to maximum Life
<ModRange id="1" range="0.5"/>
</Item>
    <Item id="26">Rarity: RARE
New Socketed Jewel
Ruby
Implicits: 0
</Item>
    <Item id="27">Rarity: UNIQUE
Granted Staff
Quarterstaff
Implicits: 0
</Item>
    <ItemSet id="1" title="Main">
      <Slot name="Body Armour" itemId="25"/>
      <Slot name="Weapon 1 Swap" itemId="3"/>
    </ItemSet>
    <ItemSet id="2" title="[Squire] Companion">
      <Slot name="Weapon 2" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    const originalIds = collectXmlItemIds(baseXml);
    const cleaned = sanitizeExtremeClonedItemsXml({
      xml: exportedWithClones,
      originalItemIds: originalIds,
      ascendClassName: "Titan",
    });

    assert.equal(cleaned.includes('<Item id="23">'), false);
    assert.equal(cleaned.includes('<Item id="24">'), false);
    for (const keepId of ["1", "2", "3", "4", "25", "26", "27"]) {
      assert.ok(cleaned.includes(`<Item id="${keepId}">`), `Expected Item id=${keepId} preserved`);
    }
    assert.equal(cleaned.includes("Bonded:"), false);
    assert.ok(cleaned.includes("Implicits: 1"));
    assert.ok(cleaned.includes('<ModRange id="1" range="0.5"/>'));
    assert.ok(cleaned.includes("乱世 保身"));

    const shamanCleaned = sanitizeExtremeClonedItemsXml({
      xml: exportedWithClones,
      originalItemIds: originalIds,
      ascendClassName: "Shaman",
    });
    assert.equal(shamanCleaned.includes('<Item id="23">'), false);
    assert.equal(shamanCleaned.includes('<Item id="24">'), false);
    assert.ok(shamanCleaned.includes("{enchant}{rune}Bonded: +40 to maximum Life"));
    assert.ok(shamanCleaned.includes("Implicits: 3"));
  });

  it("preserves Fox Idol local Idol Bonded lines on Body Armour for non-Shaman while stripping other-slot Bonded lines", () => {
    const baseXml = `<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nBase\nSlipstrike Vest\nImplicits: 0\n</Item></Items></PathOfBuilding2>`;
    const clonedXml = `<PathOfBuilding2><Items activeItemSet="1">
  <Item id="21">Rarity: RARE
Fox Vest
Slipstrike Vest
Sockets: S S
Rune: Fox Idol
Rune: Panther Idol
Implicits: 2
{enchant}{rune}Idols socketed in this item gain the benefits of their Bonded modifiers
{enchant}{rune}Bonded: +8% to Chaos Resistance
</Item>
  <Item id="22">Rarity: RARE
Hunt Mace
Great Hammer
Sockets: S
Rune: Farrul's Rune of the Hunt
Implicits: 2
{enchant}{rune}50% increased Attack Damage against Rare or Unique Enemies
{enchant}{rune}Bonded: +1 to Level of all Attack Skills
</Item>
  <ItemSet id="1">
    <Slot name="Body Armour" itemId="21"/>
    <Slot name="Weapon 1" itemId="22"/>
  </ItemSet>
</Items></PathOfBuilding2>`;

    const cleaned = sanitizeExtremeClonedItemsXml({
      xml: clonedXml,
      originalItemIds: collectXmlItemIds(baseXml),
      ascendClassName: "Titan",
    });
    assert.ok(cleaned.includes("Bonded: +8% to Chaos Resistance"));
    assert.equal(cleaned.includes("Bonded: +1 to Level of all Attack Skills"), false);
  });

  it("applyRunesToItemRaw preserves UTF-8 CJK rare name and omits Bonded lines for non-Shaman while keeping them for Shaman", () => {
    const assets = locatePoe2Assets({});
    const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
    const rawCjk = [
      "Rarity: RARE",
      "乱世 保身",
      "Slipstrike Vest",
      "Sockets: S S",
      "Rune: Greater Iron Rune",
      "Implicits: 2",
      "{enchant}{rune}18% increased Armour, Evasion and Energy Shield",
      "Bonded: +20 to maximum Life",
      "+120 to maximum Life",
    ].join("\n");

    const titanRes = applyRunesToItemRaw(
      rawCjk,
      ["Perfect Body Rune", "Soul Core of Tacati"],
      catalog,
      {
        itemType: "Body Armour",
        baseName: "Slipstrike Vest",
        charLevel: 95,
        isShaman: false,
      },
    );
    assert.equal(titanRes.ok, true);
    if (titanRes.ok) {
      assert.ok(titanRes.value.includes("乱世 保身"));
      assert.equal(titanRes.value.includes("Bonded:"), false);
      assert.ok(titanRes.value.includes("+90 to maximum Life"));
      assert.ok(titanRes.value.includes("+13% to Chaos Resistance"));
    }

    const shamanRes = applyRunesToItemRaw(rawCjk, ["Perfect Body Rune"], catalog, {
      itemType: "Body Armour",
      baseName: "Slipstrike Vest",
      charLevel: 95,
      isShaman: true,
    });
    assert.equal(shamanRes.ok, true);
    if (shamanRes.ok) {
      assert.ok(shamanRes.value.includes("乱世 保身"));
      assert.ok(shamanRes.value.includes("Bonded: +20 to maximum Life"));
    }
  });
});

describe("extreme live PoB2 engine: CJK UTF-8 item name preservation, non-Shaman vs Shaman Bonded cloning, and zero orphan clones", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("preserves CJK rare name '乱世 保身', strips re-injected Bonded lines on Titan while keeping them on Shaman, and cleans orphan intermediate clones", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-utf8-bonded-live-"));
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

    const makeXml = (
      ascendClassName: string,
      className: string,
      classId: number,
      ascendClassId: number,
    ): string =>
      `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="${classId}" ascendClassId="${ascendClassId}" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Leap Slam" skillId="LeapSlamPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
乱世 保身
Slipstrike Vest
Evasion: 1500
Quality: 20
Sockets: S S
Rune: Lesser Iron Rune
Implicits: 1
{enchant}{rune}10% increased Armour, Evasion and Energy Shield
+120 to maximum Life
</Item>
    <Item id="2">Rarity: RARE
Squire Reserve Shield
Ornate Buckler
Implicits: 0
+50 to maximum Life
</Item>
    <ItemSet id="1" title="Main">
      <Slot name="Body Armour" itemId="1"/>
    </ItemSet>
    <ItemSet id="2" title="[Squire] Companion">
      <Slot name="Weapon 2" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

    try {
      await client.start();
      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);

      const titanXml = makeXml("Titan", "Warrior", 6, 1);
      const titanCode = xmlToShareCode(titanXml);
      await client.call("import_code", { code: titanCode, mode: "replace" }, 30_000);
      worker.lastGoodCode = titanCode;

      const clonedRawRes = applyRunesToItemRaw(
        "Rarity: RARE\n乱世 保身\nSlipstrike Vest\nEvasion: 1500\nQuality: 20\nSockets: S S\nImplicits: 0\n+120 to maximum Life",
        ["Perfect Body Rune", "Soul Core of Tacati"],
        catalog,
        { itemType: "Body Armour", baseName: "Slipstrike Vest", charLevel: 92, isShaman: false },
      );
      assert.equal(clonedRawRes.ok, true);
      if (clonedRawRes.ok) {
        await client.call("add_item", { raw: clonedRawRes.value, slotName: "Body Armour" }, 20_000);
        const saved = await client.call("save_xml", {}, 20_000);
        const savedXml = typeof saved.xml === "string" ? saved.xml : "";
        assert.ok(
          savedXml.includes("乱世 保身"),
          "Live PoB2 add_item must preserve UTF-8 CJK item name",
        );
        assert.equal(
          savedXml.includes("a??"),
          false,
          "Must not corrupt CJK bytes via Windows-1252 sanitiseText",
        );
      }

      await client.call("import_code", { code: titanCode, mode: "replace" }, 30_000);
      worker.lastGoodCode = titanCode;
      const titanOutDir = path.join(tmpDir, "titan-out");
      const titanOut = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "budget",
        chaosFloor: 75,
        overcap: 0,
        maxRounds: 3,
        maxSeconds: 90,
        outDir: titanOutDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        extraCandidates: clonedRawRes.ok
          ? [
              {
                id: "rune:body_armour:perfect_body_rune",
                label: "Socket #1 on Body Armour: Perfect Body Rune",
                kind: "rune",
                tierHint: "budget",
                slot: "Body Armour",
                baseName: "Slipstrike Vest",
                deltaDpsPct: 1,
                deltaEhpPct: 5,
                estimatedCostDiv: 0.2,
                mutation: {
                  kind: "equip_item",
                  slot: "Body Armour",
                  rawItemText: clonedRawRes.value,
                },
              },
            ]
          : [],
      });
      const titanCandXml = fs.readFileSync(titanOut.tiers[0]?.exportXmlPath ?? "", "utf8");
      assert.ok(titanCandXml.includes("乱世 保身"));
      assert.equal(titanCandXml.includes("Bonded:"), false);
      assert.ok(titanCandXml.includes('<Item id="2">'), "[Squire] item must be preserved");
      const origIds = collectXmlItemIds(titanXml);
      for (const id of collectXmlItemIds(titanCandXml)) {
        if (!origIds.has(id)) {
          assert.ok(
            titanCandXml.includes(`itemId="${id}"`),
            `Orphan cloned Item id=${id} leaked into exported XML`,
          );
        }
      }

      const shamanXml = makeXml("Shaman", "Druid", 11, 2);
      const shamanCode = xmlToShareCode(shamanXml);
      await client.call("import_code", { code: shamanCode, mode: "replace" }, 30_000);
      worker.lastGoodCode = shamanCode;
      const shamanCloned = applyRunesToItemRaw(
        "Rarity: RARE\n乱世 保身\nSlipstrike Vest\nEvasion: 1500\nQuality: 20\nSockets: S S\nImplicits: 0\n+120 to maximum Life",
        ["Perfect Body Rune"],
        catalog,
        { itemType: "Body Armour", baseName: "Slipstrike Vest", charLevel: 92, isShaman: true },
      );
      const shamanOutDir = path.join(tmpDir, "shaman-out");
      const shamanOut = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "budget",
        chaosFloor: 0,
        overcap: 0,
        maxRounds: 1,
        maxSeconds: 90,
        outDir: shamanOutDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
        extraCandidates: shamanCloned.ok
          ? [
              {
                id: "rune:body_armour:perfect_body_rune_shaman",
                label: "Socket #1 on Body Armour: Perfect Body Rune",
                kind: "rune",
                tierHint: "budget",
                slot: "Body Armour",
                baseName: "Slipstrike Vest",
                deltaDpsPct: 1,
                deltaEhpPct: 5,
                estimatedCostDiv: 0.2,
                mutation: {
                  kind: "equip_item",
                  slot: "Body Armour",
                  rawItemText: shamanCloned.value,
                },
              },
            ]
          : [],
      });
      const shamanCandXml = fs.readFileSync(shamanOut.tiers[0]?.exportXmlPath ?? "", "utf8");
      assert.ok(shamanCandXml.includes("乱世 保身"));
      assert.ok(
        shamanCandXml.includes("Bonded:"),
        "Shaman build must retain Bonded: lines on Perfect Body Rune",
      );
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
