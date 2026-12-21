// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchQuestRewardsFromStats } from "@pob4agents/build-import/pure";
import { parseQuestRewardsLuaText, parseSkillQualityStatsLuaText } from "@pob4agents/game-data";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { extractWeGameItemGrantedSkills } from "../src/build_import/wegame/item_render.js";
import { sanitizeWeGameResponses } from "../src/build_import/wegame/sanitize.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

const SYNTHETIC_QUEST_REWARDS_LUA = `return {
  { ["Act"] = 1, ["Description"] = "Act 1", ["Area"] = "Clearfell", ["Info"] = "Beira", ["Stat"] = "+10% to Cold Resistance", ["useConfig"] = true },
  { ["Act"] = 1, ["Description"] = "Act 1", ["Area"] = "Freythorn", ["Info"] = "King In The Mists", ["Stat"] = "+30 to Spirit", ["useConfig"] = true },
  { ["Act"] = 1, ["Description"] = "Act 1", ["Area"] = "Ogham Manor", ["Info"] = "Candlemass", ["Stat"] = "+20 to maximum Life", ["useConfig"] = true },
  {
    ["Act"] = 2, ["Description"] = "Act 2", ["Area"] = "Valley of the Titans", ["Info"] = "Medallion",
    ["Options"] = {
      "30% increased Charm Charges Gained\\n\\t+1 Charm Slot",
      "30% increased Charm Effect Duration\\n\\t+1 Charm Slot",
    },
    ["useConfig"] = true
  },
  { ["Act"] = 2, ["Description"] = "Act 2", ["Area"] = "Spires of Deshar", ["Info"] = "Sisters of Garukhan Shrine", ["Stat"] = "+10% to Lightning Resistance", ["useConfig"] = true },
  { ["Act"] = 3, ["Description"] = "Act 3", ["Area"] = "Azak Bog", ["Info"] = "Ignagduk", ["Stat"] = "+30 to Spirit", ["useConfig"] = true },
  {
    ["Act"] = 3, ["Description"] = "Act 3", ["Area"] = "Venom Crypts", ["Info"] = "Venom Draught",
    ["Options"] = {
      "25% increased Stun Threshold",
      "30% increased Elemental Ailment Threshold",
      "25% increased Mana Regeneration Rate",
    },
    ["useConfig"] = true
  },
  { ["Act"] = 3, ["Description"] = "Act 3", ["Area"] = "Jiquani's Machinarium", ["Info"] = "Blackjaw", ["Stat"] = "+10% to Fire Resistance", ["useConfig"] = true },
  { ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Eye of Hinekora", ["Info"] = "Silent Hall", ["Stat"] = "5% increased Maximum Mana", ["useConfig"] = true },
  {
    ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Eye of Hinekora", ["Info"] = "Tribal Medicine",
    ["Options"] = {
      "30% increased Global Armour, Evasion and Energy Shield",
      "+15% of Armour also applies to Elemental Damage\\n\\tGain Deflection Rating equal to 12% of Evasion Rating\\n\\t12% faster start of Energy Shield Recharge",
    },
    ["useConfig"] = true
  },
  {
    ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Halls Of The Dead", ["Info"] = "Tawhoa's Test",
    ["Options"] = { "+5 to Dexterity", "+5% to Lightning Resistance" },
    ["useConfig"] = true
  },
  {
    ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Halls Of The Dead", ["Info"] = "Tasalio's Test",
    ["Options"] = { "+5 to Intelligence", "+5% to Cold Resistance" },
    ["useConfig"] = true
  },
  {
    ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Halls Of The Dead", ["Info"] = "Ngamahu's Test",
    ["Options"] = { "+5 to Strength", "+5% to Fire Resistance" },
    ["useConfig"] = true
  },
  {
    ["Act"] = 4, ["Description"] = "Act 4", ["Area"] = "Abandoned Prison", ["Info"] = "Goddess of Justice",
    ["Options"] = { "30% increased Life Recovery from Flasks", "30% increased Mana Recovery from Flasks" },
    ["useConfig"] = true
  },
  { ["Act"] = 5, ["Description"] = "Interlude 2", ["Area"] = "Khari Crossing", ["Info"] = "Molten Shrine", ["Stat"] = "5% increased maximum Life", ["useConfig"] = true },
  {
    ["Act"] = 5, ["Description"] = "Interlude 2", ["Area"] = "Qimah", ["Info"] = "Seven Pillars",
    ["Options"] = {
      "+5% to all Elemental Resistances",
      "3% increased Movement Speed",
      "15% increased Global Armour, Evasion and Energy Shield",
      "+5 to all Attributes",
      "5% increased Experience Gain\\n\\t-5% to all Elemental Resistances\\n\\t3% reduced Movement Speed\\n\\t15% reduced Global Armour, Evasion and Energy Shield\\n\\t20% reduced Presence Area Of Effect\\n\\t12% reduced Cooldown Recovery Rate\\n\\t5% reduced Attributes",
    },
    ["useConfig"] = true
  },
  { ["Act"] = 5, ["Description"] = "Interlude 3", ["Area"] = "Kriar Village", ["Info"] = "Lythara", ["Stat"] = "+40 to Spirit", ["useConfig"] = true },
}`;

function createSyntheticTranslator(): WeGameTranslator {
  return new WeGameTranslator({
    gems: [
      {
        name: "Virtuous Barrier",
        isSupport: false,
        gemId: "Metadata/Items/Gems/SkillGemAscendancyVirtuousBarrier",
        skillId: "VirtuousBarrierPlayer",
        variantId: "AscendancyGemlingVirtuousBarrier",
        isItemGranted: true,
        zhCn: "美德壁垒",
      },
      {
        name: "Gemini Surge",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemGeminiSurge",
        skillId: "GeminiSurgePlayer",
        variantId: "GeminiSurge",
        isItemGranted: false,
        zhCn: "双灵涌动",
      },
      {
        name: "Mana Drain",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemManaDrain",
        skillId: "ManaDrainPlayer",
        variantId: "ManaDrain",
        isItemGranted: false,
        zhCn: "魔力吸取",
      },
      {
        name: "Raise Shield",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemShieldBlock",
        skillId: "ShieldBlockPlayer",
        variantId: "ShieldBlock",
        isItemGranted: false,
        zhCn: "架盾",
      },
      {
        name: "Glacial Bolt",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemGlacialBolt",
        skillId: "GlacialBoltAmmoPlayer",
        variantId: "GlacialBolt",
        isItemGranted: false,
        zhCn: "冰川弩箭",
      },
      {
        name: "Overreach",
        isSupport: true,
        gemId: "Metadata/Items/Gem/SupportGemReach",
        skillId: "SupportOverreachPlayer",
        variantId: "OverreachSupport",
        isItemGranted: false,
        zhCn: "过度延伸",
      },
      {
        name: "Culling Strike II",
        isSupport: true,
        gemId: "Metadata/Items/Gem/SupportGemCullingStrikeTwo",
        skillId: "SupportCullingStrikePlayerTwo",
        variantId: "CullingStrikeSupportTwo",
        isItemGranted: false,
        zhCn: "终结 II",
      },
    ],
  });
}

describe("WeGame item/tree granted skill binding and data-driven quest reward config", () => {
  it("preserves equipment grantedSkills and skill inventoryId through sanitizeWeGameResponses", () => {
    const bundle = sanitizeWeGameResponses({
      GetRoleInfo: {
        result: { error_code: 0 },
        role: { level: 90, class_name: "Gemling Legionnaire", openid: "SECRET_OPENID" },
      },
      GetEquipments: {
        result: { error_code: 0 },
        equipments: [
          {
            inventoryId: "Weapon2",
            baseType: "调谐法杖",
            name: "Synthetic Wand",
            frameType: 2,
            ilvl: 81,
            grantedSkills: [{ name: "获得技能", values: [["等级 17 魔力吸取", 25]] }],
            explicitMods: [{ description: "[Attributes|属性]需求降低 30%" }],
          },
        ],
      },
      GetTalentTree: {
        result: { error_code: 0 },
        talent_tree: { hashes: [11641], specialisations: {}, skill_overrides: {}, quest_stats: [] },
      },
      GetJewels: { result: { error_code: 0 }, jewel_data: "[]" },
      GetSkills: {
        result: { error_code: 0 },
        skills: [
          {
            baseType: "美德壁垒",
            inventoryId: "AscendancySkills",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
          },
          {
            baseType: "魔力吸取",
            inventoryId: null,
            support: false,
            properties: [{ type: 5, values: [["17", 0]] }],
          },
        ],
      },
    });

    assert.equal(Array.isArray(bundle.equipments[0]?.grantedSkills), true);
    assert.equal(bundle.skills[0]?.inventoryId, "AscendancySkills");
    assert.equal(bundle.skills[1]?.inventoryId, null);
    assert.equal(JSON.stringify(bundle).includes("SECRET_OPENID"), false);
  });

  it("restores Grants Skill implicits, binds item/tree sources, and preserves linked supports in slot groups", () => {
    const translator = createSyntheticTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: {
          hashes: [11641],
          specialisations: {},
          skill_overrides: {},
          quest_stats: [],
        },
        equipments: [
          {
            inventoryId: "Weapon",
            baseType: "符文师匠双联战弩",
            name: "双生视界",
            frameType: 3,
            ilvl: 53,
            grantedSkills: [{ name: "获得技能", values: [["等级 13 双灵涌动", 25]] }],
            implicitMods: [{ description: "额外装填一支弩箭" }],
          },
          {
            inventoryId: "Weapon2",
            baseType: "调谐法杖",
            name: "Test Wand",
            frameType: 2,
            ilvl: 81,
            grantedSkills: [{ name: "获得技能", values: [["等级 17 魔力吸取", 25]] }],
            explicitMods: [{ description: "属性需求降低 30%" }],
          },
          {
            inventoryId: "Offhand2",
            baseType: "硬木圆盾",
            name: "阿维尔之轮",
            frameType: 3,
            ilvl: 66,
            grantedSkills: [{ name: "获得技能", values: [["架盾", 25]] }],
          },
        ],
        jewel_data: "[]",
        skills: [
          {
            baseType: "美德壁垒",
            inventoryId: "AscendancySkills",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "双灵涌动",
            inventoryId: null,
            support: false,
            properties: [{ type: 5, values: [["13", 0]] }],
            socketedItems: [
              { baseType: "过度延伸", support: true },
              { baseType: "终结 II", support: true },
            ],
          },
          {
            baseType: "魔力吸取",
            inventoryId: null,
            support: false,
            properties: [{ type: 5, values: [["17", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "架盾",
            inventoryId: null,
            support: false,
            properties: [],
            socketedItems: [],
          },
          {
            baseType: "冰川弩箭",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["17", 0]] }],
            socketedItems: [{ baseType: "过度延伸", support: true }],
          },
        ],
      },
      {
        translator,
        treeGrantedSkills: [{ nodeId: 11641, skillName: "Virtuous Barrier", level: 1 }],
      },
    );

    // Restored Grants Skill implicits on all 3 items
    assert.ok(res.xml.includes("Grants Skill: Level 13 Gemini Surge"));
    assert.ok(res.xml.includes("Grants Skill: Level 17 Mana Drain"));
    assert.ok(res.xml.includes("Grants Skill: Raise Shield"));
    assert.equal(
      res.warnings.some((w) => w.includes("Raise Shield")),
      false,
      "Item-granted Raise Shield without level property should not warn about missing gem level",
    );

    // Tree-granted skill bound to Tree:11641
    assert.ok(res.xml.includes('source="Tree:11641"'));

    // Item-granted skills bound with PoB2 Item:<id>:<name> + slot, and Gemini Surge supports attached directly (no synthetic (Supports) clone)
    const geminiBlock =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:Double Vision, Runemastered Dyad Crossbow"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        res.xml,
      )?.[1] ?? "";
    assert.ok(geminiBlock.length > 0, "Expected Item-sourced Gemini Surge block on Weapon 1");
    assert.ok(geminiBlock.includes('nameSpec="Overreach"'));
    assert.ok(geminiBlock.includes('nameSpec="Culling Strike II"'));
    assert.equal(res.xml.includes("Gemini Surge (Supports)"), false);
    assert.ok(res.xml.includes('slot="Weapon 1 Swap" source="Item:2:Test Wand, Attuned Wand"'));
    assert.ok(
      res.xml.includes('slot="Weapon 2 Swap" source="Item:3:Arvil&apos;s Wheel, Hardwood Targe"'),
    );

    // Regular SkillSlots gem stays unsourced and unslotted (inspect its own opening <Skill> tag)
    const glacialMatch = /<Skill([^>]*)>(?:(?!<\/Skill>)[\s\S])*?nameSpec="Glacial Bolt"/.exec(
      res.xml,
    );
    assert.ok(glacialMatch !== null, "Expected a <Skill> block containing Glacial Bolt");
    const glacialSkillAttrs = glacialMatch[1] ?? "";
    assert.equal(glacialSkillAttrs.includes("source="), false);
    assert.equal(glacialSkillAttrs.includes("slot="), false);
  });

  it("keeps linked supports when an ascendancy skill has socketed supports", () => {
    const translator = createSyntheticTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: { hashes: [11641] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          {
            baseType: "美德壁垒",
            inventoryId: "AscendancySkills",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [{ baseType: "过度延伸", support: true }],
          },
        ],
      },
      {
        translator,
        treeGrantedSkills: [{ nodeId: 11641, skillName: "Virtuous Barrier", level: 1 }],
      },
    );

    // Disabled Tree:11641 anchor suppresses duplicate active skill; enabled group keeps supports active
    assert.ok(res.xml.includes('enabled="false"') && res.xml.includes('source="Tree:11641"'));
    assert.ok(res.xml.includes('mainSocketGroup="2"'));
    assert.ok(res.xml.includes('label="Virtuous Barrier (Tree Supports)"'));
    assert.ok(res.xml.includes('nameSpec="Virtuous Barrier"'));
    assert.ok(res.xml.includes('nameSpec="Overreach"'));
  });

  it("maps aggregated WeGame quest_stats onto QuestRewards.lua config keys with zero double-counting and preserves remainders", () => {
    const questRecords = parseQuestRewardsLuaText(SYNTHETIC_QUEST_REWARDS_LUA);
    assert.equal(questRecords.length, 17);

    // Case A: 16/17 completed (missing only Act 4 Silent Hall 5% increased Maximum Mana)
    const translator = createSyntheticTranslator();
    const res16 = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: {
          hashes: [],
          quest_stats: [
            "移动速度提高 3%",
            "+20 生命上限",
            "生命上限提高 5%",
            "+100 [Spirit|精魂]",
            "[Charm|咒符]效果的持续时间提高 30%",
            "[Resistances|火焰抗性] +15%",
            "[Resistances|冰霜抗性] +15%",
            "[Resistances|闪电抗性] +15%",
            "[Flask|药剂]的生命回复提高 30%",
            "全局[Armour|护甲]，[Evasion|闪避]与[EnergyShield|能量护盾]提高 30%",
            "[StunThreshold|晕眩阈值]提高 25%",
            "[Charm|咒符]栏 +1",
            "60 个[BrokenFace|毁面首领]",
          ],
        },
        equipments: [],
        jewel_data: "[]",
        skills: [],
      },
      { translator, questRewards: questRecords },
    );

    assert.ok(res16.xml.includes('<Input name="questAct 1ClearfellBeira" boolean="true"/>'));
    assert.ok(
      res16.xml.includes('<Input name="questAct 1FreythornKing In The Mists" boolean="true"/>'),
    );
    assert.ok(res16.xml.includes('<Input name="questAct 3Azak BogIgnagduk" boolean="true"/>'));
    assert.ok(
      res16.xml.includes('<Input name="questInterlude 3Kriar VillageLythara" boolean="true"/>'),
    );
    assert.ok(
      res16.xml.includes('<Input name="questAct 4Eye of HinekoraSilent Hall" boolean="false"/>'),
    );
    assert.ok(
      res16.xml.includes(
        '<Input name="questAct 2Valley of the TitansMedallion" string="30% increased Charm Effect Duration\n\t+1 Charm Slot"/>',
      ),
    );
    assert.ok(
      res16.xml.includes(
        '<Input name="questInterlude 2QimahSeven Pillars" string="3% increased Movement Speed"/>',
      ),
    );
    assert.equal(
      res16.xml.includes('name="customMods"'),
      false,
      "All 12 quest_stats lines mapped cleanly; customMods must be omitted to prevent double-counting",
    );

    // Case B: Ambiguous Spirit totals (+40 -> Lythara only; +70 -> King + Lythara) via generic subset-sum
    const spirit40 = matchQuestRewardsFromStats(["+40 to Spirit"], questRecords);
    const map40 = new Map(spirit40.booleanEntries);
    assert.equal(map40.get("questAct 1FreythornKing In The Mists"), false);
    assert.equal(map40.get("questAct 3Azak BogIgnagduk"), false);
    assert.equal(map40.get("questInterlude 3Kriar VillageLythara"), true);
    assert.deepEqual(spirit40.remainingCustomMods, []);

    const spirit70 = matchQuestRewardsFromStats(["+70 to Spirit"], questRecords);
    const map70 = new Map(spirit70.booleanEntries);
    assert.equal(map70.get("questAct 1FreythornKing In The Mists"), true);
    assert.equal(map70.get("questAct 3Azak BogIgnagduk"), false);
    assert.equal(map70.get("questInterlude 3Kriar VillageLythara"), true);
    assert.deepEqual(spirit70.remainingCustomMods, []);

    // Case C: Partial/unmatched remainder preserved in customMods (zero stat loss)
    const overflow = matchQuestRewardsFromStats(
      ["+110 to Spirit", "+5% to Chaos Resistance"],
      questRecords,
    );
    assert.deepEqual(overflow.remainingCustomMods, ["+10 to Spirit", "+5% to Chaos Resistance"]);

    // Case D: Composite "+5% to all Elemental Resistances" resolved when Fire/Cold/Lightning each have +20%
    const allRes = matchQuestRewardsFromStats(
      ["+20% to Fire Resistance", "+20% to Cold Resistance", "+20% to Lightning Resistance"],
      questRecords,
    );
    const optMap = new Map(allRes.optionEntries);
    assert.equal(
      optMap.get("questInterlude 2QimahSeven Pillars"),
      "+5% to all Elemental Resistances",
    );
    assert.deepEqual(allRes.remainingCustomMods, []);
  });

  it("preserves charm utilityMods, top-level item state flags, and jewel level/radius metadata without fake red text", () => {
    const rawBundle = sanitizeWeGameResponses({
      GetRoleInfo: {
        result: { error_code: 0 },
        role: { level: 90, class_name: "Gemling Legionnaire" },
      },
      GetEquipments: {
        result: { error_code: 0 },
        equipments: [
          {
            inventoryId: "Flask",
            x: 2,
            baseType: "磐石咒符",
            name: "",
            frameType: 1,
            ilvl: 12,
            utilityMods: ["免疫[Stun|晕眩]"],
            implicitMods: [{ description: "当你被[Stun|晕眩]时使用" }],
            explicitMods: [{ description: "同时获得 51 [Guard|防卫]" }],
          },
          {
            inventoryId: "Flask",
            x: 3,
            baseType: "浸润咒符",
            name: "贝拉的苦楚",
            frameType: 3,
            ilvl: 67,
            utilityMods: ["可以免疫[Ignite|点燃]"],
            implicitMods: [{ description: "被[Ignite|点燃]时自动使用" }],
            explicitMods: [],
          },
          {
            inventoryId: "Flask",
            x: 4,
            baseType: "融冰咒符",
            name: "",
            frameType: 1,
            ilvl: 37,
            utilityMods: ["可以免疫[Freeze|冻结]"],
            implicitMods: [{ description: "陷入[Frozen|冻结]时自动使用" }],
            explicitMods: [],
          },
          {
            inventoryId: "Helm",
            baseType: "毒蝰帽",
            name: "收缩指令",
            frameType: 3,
            ilvl: 81,
            mutated: true,
            sanctified: true,
            explicitMods: [{ description: "+118 生命上限" }],
          },
        ],
      },
      GetTalentTree: {
        result: { error_code: 0 },
        talent_tree: {
          hashes: [46882, 2491],
          specialisations: {},
          skill_overrides: {},
          quest_stats: [],
          jewel_data: {
            "12": { type: "JewelDex", radius: 1300 },
            "15": { type: "JewelDiamond", radiusMin: 800, radius: 1100 },
          },
        },
      },
      GetJewels: {
        result: { error_code: 0 },
        jewel_data: JSON.stringify([
          {
            socket_id: "PassiveJewel_12",
            jewel: {
              id: "synthetic_hex_hash_1",
              display_name: "Test Emerald",
              name: "",
              rarity: 2,
              level: 60,
              mod_descriptions: [{ type: 0, values: ["+20 生命上限"] }],
            },
          },
          {
            socket_id: "PassiveJewel_15",
            jewel: {
              id: "synthetic_hex_hash_2",
              display_name: "Controlled Metamorphosis",
              name: "宝钻",
              rarity: 3,
              level: 76,
              corrupted: true,
              mod_descriptions: [{ type: 0, values: ["+15 全属性"] }],
            },
          },
        ]),
      },
      GetSkills: { result: { error_code: 0 }, skills: [] },
    });

    assert.deepEqual(rawBundle.equipments[0]?.utilityMods, ["免疫[Stun|晕眩]"]);
    assert.equal(rawBundle.equipments[3]?.mutated, true);
    assert.equal(rawBundle.equipments[3]?.sanctified, true);

    const translator = createSyntheticTranslator();
    const converted = convertWeGameBundleToPob2Xml(rawBundle, { translator });
    const untranslated = converted.warnings.filter((w) => /untranslated/i.test(w));
    assert.deepEqual(untranslated, []);

    // Charm utilityMods translated cleanly into PoB2 base buff strings
    assert.ok(converted.xml.includes("Cannot be Stunned"));
    assert.ok(converted.xml.includes("Immune to Ignite"));
    assert.ok(converted.xml.includes("Immune to Freeze"));

    // Sanctified emitted as PoB2 footer; standalone "Mutated" footer NEVER emitted (would cause fake red text)
    assert.ok(converted.xml.includes("\nSanctified\n"));
    assert.equal(/\nMutated\n/.test(converted.xml), false);

    // Jewel metadata: Item Level, Radius (Large / Variable), fallback base type from jewel_radius_meta, Corrupted
    assert.ok(converted.xml.includes("Emerald\nItem Level: 60\nRadius: Large\nImplicits: 0"));
    assert.ok(
      converted.xml.includes(
        "Diamond\nItem Level: 76\nRadius: Variable\nImplicits: 0\n+15 to all Attributes\nCorrupted",
      ),
    );
  });

  it("uses data-driven baseTypeName for Grants Skill, resolves Lightning Bolt isItemGranted, aligns level-less Raise Shield, and disambiguates dual-wield slots", () => {
    const parsedSkills = parseSkillQualityStatsLuaText(`
      skills["SummonSkeletalWarriorsPlayer"] = {
        name = "Skeletal Warrior Minion",
        baseTypeName = "Skeletal Warrior Minion",
        fromItem = true,
      }
      skills["CrossbowRequiemAmmoPlayer"] = {
        name = "Compose Requiem",
        baseTypeName = "Compose Requiem",
        fromItem = true,
      }
    `);
    const baseTypeBySkillId = new Map(
      parsedSkills
        .filter((s) => s.fromItem === true && s.baseTypeName !== undefined)
        .map((s) => [s.skillId, s.baseTypeName ?? s.name]),
    );
    assert.equal(baseTypeBySkillId.get("SummonSkeletalWarriorsPlayer"), "Skeletal Warrior Minion");
    assert.equal(baseTypeBySkillId.get("CrossbowRequiemAmmoPlayer"), "Compose Requiem");

    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Skeletal Warrior",
          baseTypeName: baseTypeBySkillId.get("SummonSkeletalWarriorsPlayer"),
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemSkeletalWarriorWeaponSkill",
          skillId: "SummonSkeletalWarriorsPlayer",
          variantId: "SkeletalWarrior",
          isItemGranted: true,
          zhCn: "魔侍武士",
        },
        {
          name: "Lightning Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemLightningBolt",
          skillId: "LightningBoltPlayer",
          variantId: "LightningBolt",
          isItemGranted: false,
          zhCn: "闪电",
        },
        {
          name: "Lightning Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemUniqueBreachLightningBolt",
          skillId: "UniqueBreachLightningBoltPlayer",
          variantId: "UniqueBreachLightningBolt",
          isItemGranted: true,
          zhCn: "闪电",
        },
        {
          name: "Raise Shield",
          isSupport: false,
          gemId: "Metadata/Items/Gem/SkillGemShieldBlock",
          skillId: "ShieldBlockPlayer",
          variantId: "ShieldBlock",
          isItemGranted: false,
          zhCn: "架盾",
        },
        {
          name: "Overreach",
          isSupport: true,
          gemId: "Metadata/Items/Gem/SupportGemReach",
          skillId: "SupportOverreachPlayer",
          variantId: "OverreachSupport",
          isItemGranted: false,
          zhCn: "过度延伸",
        },
      ],
    });

    const converted = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [
          {
            inventoryId: "Weapon",
            baseType: "Rattling Sceptre",
            name: "Main Sceptre",
            frameType: 2,
            ilvl: 80,
            grantedSkills: [{ name: "获得技能", values: [["等级 18 魔侍武士", 25]] }],
          },
          {
            inventoryId: "Offhand",
            baseType: "Hardwood Targe",
            name: "Main Shield",
            frameType: 3,
            ilvl: 66,
            grantedSkills: [{ name: "获得技能", values: [["架盾", 25]] }],
          },
          {
            inventoryId: "Weapon2",
            baseType: "Attuned Wand",
            name: "Swap Wand A",
            frameType: 2,
            ilvl: 81,
            grantedSkills: [{ name: "获得技能", values: [["等级 18 闪电", 25]] }],
          },
          {
            inventoryId: "Offhand2",
            baseType: "Attuned Wand",
            name: "Swap Wand B",
            frameType: 2,
            ilvl: 81,
            grantedSkills: [{ name: "获得技能", values: [["等级 18 闪电", 25]] }],
          },
        ],
        jewel_data: "[]",
        skills: [
          {
            typeLine: "魔侍武士",
            inventoryId: "Weapon",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [{ typeLine: "过度延伸", support: true }],
          },
          {
            baseType: "架盾",
            inventoryId: null,
            support: false,
            // Even when WeGame GetSkills reports level 18, level-less Grants Skill parses as level 1 in PoB2
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "闪电",
            inventoryId: "Offhand2",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "闪电",
            inventoryId: "Weapon2",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "闪电",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
        ],
      },
      { translator },
    );

    // H1: baseTypeName emitted for Skeletal Warrior
    assert.ok(converted.xml.includes("Grants Skill: Level 18 Skeletal Warrior Minion"));
    // H1: Item-granted Lightning Bolt selects UniqueBreachLightningBoltPlayer while regular SkillSlots selects LightningBoltPlayer
    assert.ok(
      converted.xml.includes(
        'slot="Weapon 2 Swap" source="Item:4:Swap Wand B, Attuned Wand">\n\t\t\t\t<Gem count="1" skillId="UniqueBreachLightningBoltPlayer"',
      ),
    );
    assert.ok(
      converted.xml.includes(
        'slot="Weapon 1 Swap" source="Item:3:Swap Wand A, Attuned Wand">\n\t\t\t\t<Gem count="1" skillId="UniqueBreachLightningBoltPlayer"',
      ),
    );
    assert.ok(converted.xml.includes('skillId="LightningBoltPlayer"'));
    // H2: Level-less Raise Shield emits level="1" to match Grants Skill: Raise Shield
    assert.ok(
      converted.xml.includes(
        'slot="Weapon 2" source="Item:2:Main Shield, Hardwood Targe">\n\t\t\t\t<Gem count="1" skillId="ShieldBlockPlayer" gemId="Metadata/Items/Gem/SkillGemShieldBlock" variantId="ShieldBlock" nameSpec="Raise Shield" level="1"',
      ),
    );
    // M1: typeLine fallback preserved both active Skeletal Warrior and Overreach support directly in the item-sourced group
    const skeletalBlock =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:[^"]*"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        converted.xml,
      )?.[1] ?? "";
    assert.ok(skeletalBlock.includes('nameSpec="Skeletal Warrior"'));
    assert.ok(skeletalBlock.includes('nameSpec="Overreach"'));
    assert.equal(converted.xml.includes("Skeletal Warrior (Supports)"), false);
  });

  it("solves Qimah Option 7 negative-resist tradeoffs and Act 4 Tests vs Qimah competition via joint backtracking", () => {
    const questRecords = parseQuestRewardsLuaText(SYNTHETIC_QUEST_REWARDS_LUA);

    // Case 1: Act 1-3 (+10% each res) + Tribal Medicine (30% global def) + Qimah Option 7 (-5% all res, 15% red global def, etc.)
    const opt7 = matchQuestRewardsFromStats(
      [
        "+5% to Fire Resistance",
        "+5% to Cold Resistance",
        "+5% to Lightning Resistance",
        "15% increased Global Armour, Evasion and Energy Shield",
        "5% increased Experience Gain",
        "3% reduced Movement Speed",
        "20% reduced Presence Area Of Effect",
        "12% reduced Cooldown Recovery Rate",
        "5% reduced Attributes",
      ],
      questRecords,
    );
    const opt7Bool = new Map(opt7.booleanEntries);
    const opt7Opts = new Map(opt7.optionEntries);
    assert.equal(opt7Bool.get("questAct 1ClearfellBeira"), true);
    assert.equal(opt7Bool.get("questAct 2Spires of DesharSisters of Garukhan Shrine"), true);
    assert.equal(opt7Bool.get("questAct 3Jiquani's MachinariumBlackjaw"), true);
    assert.equal(
      opt7Opts.get("questAct 4Eye of HinekoraTribal Medicine"),
      "30% increased Global Armour, Evasion and Energy Shield",
    );
    assert.ok(
      (opt7Opts.get("questInterlude 2QimahSeven Pillars") ?? "").includes(
        "5% increased Experience Gain",
      ),
    );
    assert.deepEqual(opt7.remainingCustomMods, []);

    // Case 2: Ngamahu (+5 Str) + Qimah (+5% all ele res) without Tawhoa/Tasalio stealing Fire/Cold/Lightning
    const compete = matchQuestRewardsFromStats(
      [
        "+5 to Strength",
        "+5% to Fire Resistance",
        "+5% to Cold Resistance",
        "+5% to Lightning Resistance",
      ],
      questRecords,
    );
    const compOpts = new Map(compete.optionEntries);
    assert.equal(compOpts.get("questAct 4Halls Of The DeadNgamahu's Test"), "+5 to Strength");
    assert.equal(compOpts.get("questAct 4Halls Of The DeadTawhoa's Test"), "None");
    assert.equal(compOpts.get("questAct 4Halls Of The DeadTasalio's Test"), "None");
    assert.equal(
      compOpts.get("questInterlude 2QimahSeven Pillars"),
      "+5% to all Elemental Resistances",
    );
    assert.deepEqual(compete.remainingCustomMods, []);
  });

  it("enforces jewel hex-id & radius whitelist safety and translates Silver/Cleansing/Elemental/Golden charms verbatim", () => {
    const translator = createSyntheticTranslator();
    const converted = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: {
          hashes: [46882, 2491],
          specialisations: {},
          skill_overrides: {},
          quest_stats: [],
          jewel_radius_meta: {
            "15": { type: "JewelInt", radius: "BogusRadius" },
          },
        },
        equipments: [
          {
            inventoryId: "Flask",
            x: 2,
            baseType: "Silver Charm",
            frameType: 1,
            implicitMods: [{ description: "被减速时自动使用" }],
            utilityMods: ["你的速度不受减速影响"],
          },
          {
            inventoryId: "Flask",
            x: 3,
            baseType: "Ruby Charm",
            frameType: 1,
            implicitMods: [{ description: "当你受到击中的火焰伤害时使用" }],
            utilityMods: ["+25% 火焰抗性"],
          },
          {
            inventoryId: "Flask",
            x: 4,
            baseType: "Golden Charm",
            frameType: 1,
            implicitMods: [{ description: "击败稀有或传奇敌人时自动使用" }],
            utilityMods: ["物品稀有度提高 15%"],
          },
        ],
        jewel_data: JSON.stringify([
          {
            socket_id: "PassiveJewel_12",
            jewel: {
              id: "c3e7f8901234567890abcdef1234567890abcdef1234567890abcdef12345678",
              display_name: "Nameless Jewel",
              name: "",
              rarity: 2,
              level: 65,
              mod_descriptions: [{ type: 0, values: ["+20 生命上限"] }],
            },
          },
          {
            socket_id: "PassiveJewel_15",
            jewel: {
              id: "d4f8a901234567890abcdef1234567890abcdef1234567890abcdef123456789",
              display_name: "Bad Radius Jewel",
              name: "",
              rarity: 2,
              level: 70,
              mod_descriptions: [{ type: 0, values: ["+20 魔力上限"] }],
            },
          },
        ]),
        skills: [],
      },
      { translator },
    );

    // M2: opaque hex hash NEVER emitted as jewel base; invalid string radius omitted
    assert.equal(converted.xml.includes("c3e7f89012345678"), false);
    assert.equal(converted.xml.includes("BogusRadius"), false);
    assert.ok(converted.xml.includes("Nameless Jewel\nRuby\nItem Level: 65\nImplicits: 0"));
    assert.ok(converted.xml.includes("Bad Radius Jewel\nSapphire\nItem Level: 70\nImplicits: 0"));

    // M3: exact PoB2 Data/Bases/flask.lua charm implicits and buffs
    assert.ok(converted.xml.includes("Used when you are affected by a Slow"));
    assert.ok(converted.xml.includes("Your speed is unaffected by Slows"));
    assert.ok(converted.xml.includes("Used when you take Fire damage from a Hit"));
    assert.ok(converted.xml.includes("+25% to Fire Resistance"));
    assert.ok(converted.xml.includes("Used when you kill a Rare or Unique enemy"));
    assert.ok(converted.xml.includes("15% increased Rarity of Items found"));
    assert.equal(
      translator.translateStatLine("被诅咒时自动使用").translated,
      "Used when you become Cursed",
    );
  });

  it("parses granted skill levels in linear time on whitespace-heavy values", () => {
    const translator = createSyntheticTranslator();
    // cleanWeGameText trims the ends, so the inner newlines are what defeat `.+$`.
    const hostile = `等级0${" ".repeat(50_000)}\n-\n-`;
    const started = performance.now();
    const skills = extractWeGameItemGrantedSkills(
      { grantedSkills: [{ values: [[hostile, 25]] }, { values: [["等级 17 魔力吸取", 25]] }] },
      translator,
    );
    assert.ok(performance.now() - started < 250, "granted skill level regex must not backtrack");
    assert.deepEqual(
      skills.map((s) => [s.name, s.level]),
      [["Mana Drain", 17]],
    );
  });
});
