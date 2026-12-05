// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  convertWeGameBundleToPob2Xml,
  matchQuestRewardsFromStats,
  parseGemsLuaText,
  WeGameTranslator,
} from "@pob4agents/importers/pure";

describe("WeGame gem gameId fidelity, signed remainder direction, and blank baseType fallback", () => {
  it("parses gem.gameId from Data/Gems.lua and emits real gameId on <Gem> for ambiguous item-granted skills", () => {
    const parsedGems = parseGemsLuaText(`return {
      ["Metadata/Items/Gems/SkillGemLightningBolt"] = {
        name = "Lightning Bolt",
        gameId = "Metadata/Items/Gems/SkillGemLightningBolt",
        variantId = "LightningBolt",
        grantedEffectId = "LightningBoltPlayer",
        tags = { grants_active_skill = true, spell = true },
        gemType = "Spell",
      },
      ["Metadata/Items/Gems/SkillGemUniqueBreachLightningBolt"] = {
        name = "Lightning Bolt",
        gameId = "Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt",
        variantId = "UniqueBreachLightningBolt",
        grantedEffectId = "UniqueBreachLightningBoltPlayer",
        tags = { grants_active_skill = true, spell = true },
        gemType = "Spell",
      },
    }`);

    const breach = parsedGems.find((g) => g.grantedEffectId === "UniqueBreachLightningBoltPlayer");
    assert.equal(breach?.gemId, "Metadata/Items/Gems/SkillGemUniqueBreachLightningBolt");
    assert.equal(breach?.gameId, "Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt");

    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Lightning Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemLightningBolt",
          gameId: "Metadata/Items/Gems/SkillGemLightningBolt",
          skillId: "LightningBoltPlayer",
          variantId: "LightningBolt",
          isItemGranted: false,
          zhCn: "闪电",
        },
        {
          name: "Lightning Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemUniqueBreachLightningBolt",
          gameId: "Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt",
          skillId: "UniqueBreachLightningBoltPlayer",
          variantId: "UniqueBreachLightningBolt",
          isItemGranted: true,
          zhCn: "闪电",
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
            inventoryId: "Ring",
            baseType: "Topaz Ring",
            name: "Choir of the Storm",
            frameType: 3,
            ilvl: 82,
            grantedSkills: [{ name: "获得技能", values: [["等级 19 闪电", 25]] }],
          },
        ],
        jewel_data: "[]",
        skills: [
          {
            baseType: "闪电",
            inventoryId: "Ring",
            support: false,
            properties: [
              { type: 5, values: [["19", 0]] },
              { type: 6, values: [["+20%", 1]] },
            ],
            socketedItems: [],
          },
        ],
      },
      { translator },
    );

    // Emits PoB2 gemsByGameId key (singular `Gem`) so SkillsTab:LoadSkill resolves the exact variant and preserves quality=20
    assert.ok(
      converted.xml.includes(
        'skillId="UniqueBreachLightningBoltPlayer" gemId="Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt" variantId="UniqueBreachLightningBolt" nameSpec="Lightning Bolt" level="19" quality="20"',
      ),
    );
  });

  it("flips reduced -> increased cleanly when a reduced line precedes an increased line with a positive remainder", () => {
    const res = matchQuestRewardsFromStats(
      [
        "15% reduced Global Armour, Evasion and Energy Shield",
        "45% increased Global Armour, Evasion and Energy Shield",
      ],
      [
        {
          configKey: "questInterlude 2QimahSeven Pillars",
          useConfig: true,
          isPermanent: true,
          options: ["15% increased Global Armour, Evasion and Energy Shield"],
          hasOptions: true,
        },
      ],
    );
    assert.deepEqual(res.remainingCustomMods, [
      "15% increased Global Armour, Evasion and Energy Shield",
    ]);
    assert.equal(
      res.remainingCustomMods.some((ln) => ln.includes("reduced")),
      false,
    );

    const negOnly = matchQuestRewardsFromStats(
      ["15% reduced Movement Speed"],
      [
        {
          configKey: "questTest",
          useConfig: true,
          isPermanent: true,
          stat: "5% reduced Movement Speed",
        },
      ],
    );
    assert.deepEqual(negOnly.remainingCustomMods, ["10% reduced Movement Speed"]);
  });

  it("falls back to typeLine when baseType is blank or whitespace on items, runes, active gems, and support gems", () => {
    const translator = new WeGameTranslator({
      runes: [{ name: "Greater Storm Rune", zhCn: "高阶风暴符文" }],
      gems: [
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
            inventoryId: "Boots",
            baseType: "   ",
            typeLine: "Cinched Boots",
            name: "Blank Base Boots",
            frameType: 2,
            ilvl: 80,
            sockets: [{ type: "rune" }],
            socketedItems: [{ socket: 0, baseType: "", typeLine: "高阶风暴符文" }],
          },
        ],
        jewel_data: "[]",
        skills: [
          {
            baseType: "",
            typeLine: "冰川弩箭",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["17", 0]] }],
            socketedItems: [{ baseType: "  ", typeLine: "过度延伸", support: true }],
          },
        ],
      },
      { translator },
    );

    assert.ok(converted.xml.includes("Blank Base Boots\nCinched Boots"));
    assert.ok(converted.xml.includes("Rune: Greater Storm Rune"));
    assert.ok(converted.xml.includes('nameSpec="Glacial Bolt"'));
    assert.ok(converted.xml.includes('nameSpec="Overreach"'));
  });
});
