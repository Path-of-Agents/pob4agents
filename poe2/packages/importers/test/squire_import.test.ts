// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xmlToShareCode } from "@pob4agents/core";
import {
  parseSquireSignalsFromXml,
  SQUIRE_ASCENDANCY_NODE_ID,
  SQUIRE_GEM_GAME_ID,
  SQUIRE_SKILL_ID,
  SQUIRE_SKILL_NAME,
  SQUIRE_SKILL_NAME_ZH_CN,
} from "@pob4agents/game-data";
import { createNetHttpClient } from "@pob4agents/platform";
import type { D2CorePlanDetail } from "../src/build_import/d2core/client.js";
import { convertD2CorePlanToPob2Xml } from "../src/build_import/d2core/convert.js";
import {
  createEmptyD2CoreEngineTables,
  type D2CoreEngineTables,
  type D2CoreGemMeta,
  parseBasesLuaText,
} from "../src/build_import/d2core/engine_tables.js";
import { resolvePoeNinjaCharacterBuild } from "../src/build_import/poe_ninja.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";
import { enrichCatalogGemsFromEngineLua } from "../src/game_data/engine_triggered_skills.js";

function buildKnightD2CoreTables(): D2CoreEngineTables {
  const empty = createEmptyD2CoreEngineTables({ treeVersion: "1_0" });
  const baseByMetadata = new Map<string, { readonly name: string; readonly type: string }>();
  parseBasesLuaText(
    `
itemBases["Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/FourOneHandSword1"] = { name = "Broadsword", type = "One Hand Sword", }
itemBases["Metadata/Items/Armours/Shields/FourShieldStr2"] = { name = "Braced Tower Shield", type = "Shield", }
itemBases["Metadata/Items/Armours/Helmets/FourHelmetStr1"] = { name = "Soldier Greathelm", type = "Helmet", }
itemBases["Metadata/Items/Armours/BodyArmours/FourBodyStr1"] = { name = "Maraketh Cuirass", type = "Body Armour", }
itemBases["Metadata/Items/Armours/Gloves/FourGlovesStr1"] = { name = "Baroque Gloves", type = "Gloves", }
itemBases["Metadata/Items/Armours/Boots/FourBootsStr1"] = { name = "Cinched Boots", type = "Boots", }
itemBases["Metadata/Items/Rings/FourRing1"] = { name = "Iron Ring", type = "Ring", }
`,
    baseByMetadata,
  );
  const gemList: readonly D2CoreGemMeta[] = [
    {
      name: SQUIRE_SKILL_NAME,
      gemId: "Metadata/Items/Gems/SkillGemSquireCompanion",
      skillId: SQUIRE_SKILL_ID,
      variantId: "SquireCompanion",
      isSupport: false,
      isItemGranted: false,
    },
    {
      name: "Rapid Assault",
      gemId: "Metadata/Items/Gems/SkillGemRapidAssault",
      skillId: "RapidAssaultPlayer",
      variantId: "RapidAssault",
      isSupport: false,
      isItemGranted: false,
    },
    {
      name: "Intimidate",
      gemId: "Metadata/Items/Gems/SkillGemIntimidate",
      skillId: "IntimidatePlayer",
      variantId: "Intimidate",
      isSupport: false,
      isItemGranted: false,
    },
    {
      name: "Leap Slam",
      gemId: "Metadata/Items/Gems/SkillGemLeapSlam",
      skillId: "LeapSlamPlayer",
      variantId: "LeapSlam",
      isSupport: false,
      isItemGranted: false,
    },
    {
      name: "Meat Shield II",
      gemId: "Metadata/Items/Gems/SupportGemMeatShieldTwo",
      skillId: "SupportMeatShieldTwoPlayer",
      variantId: "MeatShieldTwo",
      isSupport: true,
      isItemGranted: false,
    },
    {
      name: "Rage III",
      gemId: "Metadata/Items/Gems/SkillGemRageSupportThree",
      skillId: "SupportRagePlayerThree",
      variantId: "RageSupportThree",
      isSupport: true,
      isItemGranted: false,
    },
  ];
  const gemByGameId = new Map<string, D2CoreGemMeta>();
  const gemByTailLower = new Map<string, D2CoreGemMeta>();
  const gemByVariantLower = new Map<string, D2CoreGemMeta>();
  const gemByNameLower = new Map<string, D2CoreGemMeta>();
  for (const g of gemList) {
    gemByGameId.set(g.gemId.toLowerCase(), g);
    if (g.skillId === SQUIRE_SKILL_ID) {
      gemByGameId.set(SQUIRE_GEM_GAME_ID.toLowerCase(), g);
      gemByTailLower.set("skillgemascendancysquirecompanion", g);
    }
    if (g.skillId === "SupportRagePlayerThree") {
      gemByGameId.set("metadata/items/gems/supportgemragethree", g);
      gemByTailLower.set("supportgemragethree", g);
    }
    const tail = g.gemId.split("/").pop()?.toLowerCase() ?? "";
    if (tail.length > 0) {
      gemByTailLower.set(tail, g);
    }
    gemByVariantLower.set(g.variantId.toLowerCase(), g);
    gemByNameLower.set(g.name.toLowerCase(), g);
  }
  return {
    ...empty,
    baseByMetadata,
    gemByGameId,
    gemByTailLower,
    gemByVariantLower,
    gemByNameLower,
  };
}

describe("importers/squire import support", () => {
  it("imports d2core multi-variant squireGear into non-active [Squire] ItemSets with multi-active skills", () => {
    const tables = buildKnightD2CoreTables();
    const makeItem = (base: string) => ({
      base,
      rarity: "rare",
      ilvl: 82,
      quality: 20,
      flags: 0,
      mods: [],
      sockets: [],
    });
    const plan: D2CorePlanDetail = {
      id: "synthetic-knight-01",
      game: "poe2",
      season: "poe2-conquerors",
      title: "Knight Squire Multi-Variant Fixture",
      owner: "synthetic",
      ownerNick: "tester",
      charClass: "Duelist",
      ascendancy: "Knight",
      updatedAt: undefined,
      desc: "",
      description: "",
      video: "",
      videoData: undefined,
      buildGuide: undefined,
      rawPassives: undefined,
      rawSkill: undefined,
      rawGear: undefined,
      rawSquireGear: undefined,
      commentCount: 0,
      variants: [
        {
          name: "Leveling",
          level: 70,
          passives: {
            version: 405,
            active: 0,
            variants: [{ history: [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] }],
          },
          gear: {
            schemaVersion: 1,
            active: 0,
            items: {
              "p-1": makeItem(
                "Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/FourOneHandSword1",
              ),
            },
            sets: [{ id: "set-0", slots: { Weapon: "p-1" } }],
          },
          skill: {
            "0_0": { key: SQUIRE_GEM_GAME_ID, name: SQUIRE_SKILL_NAME, level: 18, weaponSet: 0 },
            "1_0": {
              key: "Metadata/Items/Gems/SkillGemLeapSlam",
              name: "Leap Slam",
              level: 18,
              weaponSet: 0,
            },
          },
          skillGroupOrder: [0, 1],
        },
        {
          name: "Endgame",
          level: 94,
          passives: {
            version: 405,
            active: 0,
            variants: [{ history: [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] }],
          },
          gear: {
            schemaVersion: 1,
            active: 0,
            items: {
              "p-1": makeItem(
                "Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/FourOneHandSword1",
              ),
            },
            sets: [{ id: "set-0", slots: { Weapon: "p-1" } }],
          },
          squireGear: {
            schemaVersion: 1,
            active: 0,
            items: {
              "sq-1": makeItem(
                "Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/FourOneHandSword1",
              ),
              "sq-2": makeItem("Metadata/Items/Armours/Shields/FourShieldStr2"),
              "sq-3": makeItem("Metadata/Items/Armours/Helmets/FourHelmetStr1"),
              "sq-4": makeItem("Metadata/Items/Armours/BodyArmours/FourBodyStr1"),
              "sq-5": makeItem("Metadata/Items/Armours/Gloves/FourGlovesStr1"),
              "sq-6": makeItem("Metadata/Items/Armours/Boots/FourBootsStr1"),
              "sq-ring": makeItem("Metadata/Items/Rings/FourRing1"),
            },
            sets: [
              {
                id: "sq-set-0",
                slots: {
                  Weapon: "sq-1",
                  Offhand: "sq-2",
                  Helm: "sq-3",
                  BodyArmour: "sq-4",
                  Gloves: "sq-5",
                  Boots: "sq-6",
                  Ring: "sq-ring",
                },
              },
            ],
          },
          skill: {
            "0_0": { key: SQUIRE_GEM_GAME_ID, name: SQUIRE_SKILL_NAME, level: 20, weaponSet: 0 },
            "0_1": {
              key: "Metadata/Items/Gems/SkillGemRapidAssault",
              name: "Rapid Assault",
              level: 20,
              quality: 20,
              weaponSet: 0,
            },
            "0_2": {
              key: "Metadata/Items/Gems/SkillGemIntimidate",
              name: "Intimidate",
              level: 20,
              weaponSet: 0,
            },
            "0_3": {
              key: "Metadata/Items/Gems/SupportGemMeatShieldTwo",
              name: "Meat Shield II",
              level: 1,
            },
            "0_4": { key: "Metadata/Items/Gems/SupportGemRageThree", name: "Rage III", level: 1 },
            "1_0": {
              key: "Metadata/Items/Gems/SkillGemLeapSlam",
              name: "Leap Slam",
              level: 20,
              weaponSet: 0,
            },
          },
          skillGroupOrder: [0, 1],
        },
      ],
    };

    const res = convertD2CorePlanToPob2Xml(plan, { tables });
    // Active variant is #2 (Endgame); mainSocketGroup must skip Summon Squire (#1) and pick Leap Slam (#2).
    assert.match(res.xml, /mainSocketGroup="2"/);
    assert.match(res.xml, /activeItemSet="2"/);
    // Disabled Tree:52006 anchor prevents duplicate Summon Squire group on engine load.
    assert.match(res.xml, /<Skill enabled="false"[^>]*source="Tree:52006"/);
    // All 5 gems in the Summon Squire group stay together without splitting.
    assert.match(res.xml, /skillId="SquireCompanionPlayer"/);
    assert.match(res.xml, /skillId="RapidAssaultPlayer"/);
    assert.match(res.xml, /skillId="IntimidatePlayer"/);
    assert.match(res.xml, /skillId="SupportMeatShieldTwoPlayer"/);
    assert.match(res.xml, /skillId="SupportRagePlayerThree"/);

    // Non-active [Squire] Endgame ItemSet holds strictly the 6 Squire slots (Ring skipped).
    const parsed = parseSquireSignalsFromXml(res.xml);
    assert.equal(parsed.hasSquireItemSet, true);
    const sqSet = parsed.itemSets.find((s) => s.title === "[Squire] Endgame");
    assert.ok(sqSet !== undefined);
    assert.equal(sqSet.slots.length, 6);
    assert.ok(
      res.warnings.some((w) => w.includes("Non-Squire d2core squireGear slot skipped: Ring")),
    );
    // Variant 1 lacked squireGear and explicitly warns.
    assert.ok(
      res.warnings.some((w) => w.includes("variant 'Leveling'") && w.includes("squireGear")),
    );
  });

  it("imports sanitized CN WeGame Knight bundle with 召唤侍从 nested actives + explicit missing-gear warning", () => {
    const enrichedGems = enrichCatalogGemsFromEngineLua(
      [
        {
          name: "Lightning Spear",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemLightningSpear",
          skillId: "LightningSpearPlayer",
          variantId: "LightningSpear",
          isItemGranted: false,
          zhCn: "霹雳闪",
          zhTw: "霹靂閃",
        },
        {
          name: "Shattering Palm",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemShatteringPalm",
          skillId: "ShatteringPalmPlayer",
          variantId: "ShatteringPalm",
          isItemGranted: false,
          zhCn: "冰裂掌",
          zhTw: "冰裂掌",
        },
        {
          name: "Sunder",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemSunder",
          skillId: "SunderPlayer",
          variantId: "Sunder",
          isItemGranted: false,
          zhCn: "裂地斩",
          zhTw: "裂地斬",
        },
        {
          name: "Rage III",
          isSupport: true,
          gemId: "Metadata/Items/Gems/SkillGemRageSupportThree",
          skillId: "SupportRagePlayerThree",
          variantId: "RageSupportThree",
          isItemGranted: false,
          zhCn: "狂怒 III",
          zhTw: "狂怒 III",
        },
        {
          name: "Ricochet II",
          isSupport: true,
          gemId: "Metadata/Items/Gems/SupportGemRicochetTwo",
          skillId: "SupportRicochetTwoPlayer",
          variantId: "RicochetTwo",
          isItemGranted: false,
          zhCn: "弹射 II",
          zhTw: "彈射 II",
        },
      ],
      [],
      [],
    );
    const translator = new WeGameTranslator({ gems: enrichedGems });
    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 91, class_name: "Knight" },
      talent_tree: { hashes: [39383, 15395, SQUIRE_ASCENDANCY_NODE_ID] },
      equipments: [],
      jewel_data: "",
      skills: [
        {
          inventoryId: "AscendancySkills",
          baseType: SQUIRE_SKILL_NAME_ZH_CN,
          typeLine: SQUIRE_SKILL_NAME_ZH_CN,
          support: false,
          properties: [{ name: "等级", type: 5, values: [["20(最高等级)", 0]] }],
          socketedItems: [
            {
              baseType: "霹雳闪",
              typeLine: "霹雳闪",
              support: false,
              socket: 0,
              properties: [
                { name: "等级", type: 5, values: [["20", 0]] },
                { name: "[Quality|品质]", type: 6, values: [["+20%", 1]] },
              ],
            },
            { baseType: "狂怒 III", typeLine: "狂怒 III", support: true, socket: 1 },
            { baseType: "弹射 II", typeLine: "弹射 II", support: true, socket: 2 },
            {
              baseType: "冰裂掌",
              typeLine: "冰裂掌",
              support: false,
              socket: 3,
              properties: [{ name: "等级", type: 5, values: [["20", 0]] }],
            },
          ],
        },
        {
          inventoryId: "SkillSlots",
          baseType: "裂地斩",
          typeLine: "裂地斩",
          support: false,
          properties: [{ name: "等级", type: 5, values: [["20", 0]] }],
          socketedItems: [{ baseType: "狂怒 III", typeLine: "狂怒 III", support: true, socket: 0 }],
        },
      ],
    };

    const res = convertWeGameBundleToPob2Xml(bundle, { translator, treeVersion: "1_0" });
    assert.equal(res.className, "Duelist");
    assert.equal(res.ascendancyName, "Knight");
    // Disabled Tree:52006 anchor + enabled Summon Squire group (2 melee actives + 2 supports) + Sunder group (#3).
    assert.match(res.xml, /<Skill enabled="false"[^>]*source="Tree:52006"/);
    assert.match(res.xml, /skillId="SquireCompanionPlayer"/);
    assert.match(res.xml, /skillId="LightningSpearPlayer"/);
    assert.match(res.xml, /skillId="ShatteringPalmPlayer"/);
    assert.match(res.xml, /skillId="SupportRagePlayerThree"/);
    assert.match(res.xml, /skillId="SupportRicochetTwoPlayer"/);
    // Summon Squire is demoted so mainSocketGroup selects Sunder (#3), NOT Summon Squire (#2).
    assert.match(res.xml, /mainSocketGroup="3"/);
    // Explicit warning discloses CN WeGame omits Squire 6-slot equipment.
    assert.ok(res.warnings.some((w) => w.includes("CN WeGame API does not export Knight Squire")));
  });

  it("emits missing-gear warning for poe.ninja Knight XML without [Squire] ItemSet and stays silent for non-Squire", async () => {
    const knightXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Duelist" ascendClassName="Knight"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="39383,15395,${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;
    const rangerXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" className="Ranger" ascendClassName="Deadeye"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
</PathOfBuilding2>`;

    const runWithXml = async (xml: string) => {
      const code = xmlToShareCode(xml);
      const client = createNetHttpClient({
        transport: async (req) => {
          if (req.url.includes("snapshot-versions")) {
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(
                JSON.stringify([
                  { url: "conquerors", snapshotName: "conquerors", overviewType: 0 },
                ]),
              ),
              finalUrl: req.url,
            };
          }
          return {
            status: 200,
            headers: { "content-type": "text/plain" },
            body: Buffer.from(code),
            finalUrl: req.url,
          };
        },
      });
      return resolvePoeNinjaCharacterBuild(
        "https://poe.ninja/poe2/builds/conquerors/character/Synth-1/Hero",
        {
          leagueSlug: "conquerors",
          account: "Synth-1",
          characterName: "Hero",
          type: "exp",
        },
        { client, resolveHost: async () => ["93.184.216.34"] },
      );
    };

    const knightRes = await runWithXml(knightXml);
    assert.equal(knightRes.warnings.length, 1);
    assert.match(
      knightRes.warnings[0] ?? "",
      /poe\.ninja PoB2 export does not include Knight Squire/,
    );

    const rangerRes = await runWithXml(rangerXml);
    assert.deepEqual(rangerRes.warnings, []);
  });
});
