// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  convertWeGameBundleToPob2Xml,
  matchQuestRewardsFromStats,
  parseQuestRewardsLuaText,
  sanitizeWeGameResponses,
  WeGameTranslator,
} from "@pob4agents/importers/pure";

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

    // Item-granted skills bound with PoB2 Item:<id>:<name> + slot, and Gemini Surge supports preserved in Weapon 1
    assert.ok(
      res.xml.includes('slot="Weapon 1" source="Item:1:Double Vision, Runemastered Dyad Crossbow"'),
    );
    assert.ok(res.xml.includes('label="Gemini Surge (Supports)" slot="Weapon 1"'));
    assert.ok(res.xml.includes('nameSpec="Overreach"'));
    assert.ok(res.xml.includes('nameSpec="Culling Strike II"'));
    assert.ok(res.xml.includes('slot="Weapon 1 Swap" source="Item:2:Test Wand, Attuned Wand"'));
    assert.ok(
      res.xml.includes('slot="Weapon 2 Swap" source="Item:3:Arvil&apos;s Wheel, Hardwood Targe"'),
    );

    // Regular SkillSlots gem stays unsourced and unslotted
    const glacialSkill = /<Skill([^>]*)>[\s\S]*?nameSpec="Glacial Bolt"/.exec(res.xml)?.[1] ?? "";
    assert.equal(glacialSkill.includes("source="), false);
    assert.equal(glacialSkill.includes("slot="), false);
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

    // Must not drop the support gem attached to an ascendancy skill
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
});
