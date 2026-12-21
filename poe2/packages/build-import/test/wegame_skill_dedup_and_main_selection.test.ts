// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function createDuelistTranslator(): WeGameTranslator {
  return new WeGameTranslator({
    gems: [
      {
        name: "Sand of the Dunes",
        isSupport: false,
        gemId: "Metadata/Items/Gems/SkillGemWeaponmasterEncrust",
        gameId: "Metadata/Items/Gems/SkillGemAscendancySandOfTheSlums",
        skillId: "SandDiskPlayer",
        variantId: "WeaponmasterEncrust",
        isItemGranted: true,
        zhCn: "沙丘之沙",
      },
      {
        name: "Wind Dancer",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemWindDancer",
        skillId: "WindDancerPlayer",
        variantId: "WindDancer",
        isItemGranted: false,
        zhCn: "风舞者",
      },
      {
        name: "Raise Shield",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemShieldBlock",
        skillId: "ShieldBlockPlayer",
        variantId: "ShieldBlock",
        isItemGranted: true,
        zhCn: "架盾",
      },
      {
        name: "Lightning Spear",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemLightningSpear",
        skillId: "LightningSpearPlayer",
        variantId: "LightningSpear",
        isItemGranted: false,
        zhCn: "闪电之矛",
      },
      {
        name: "Whirling Slash",
        isSupport: false,
        gemId: "Metadata/Items/Gem/SkillGemWhirlingSlash",
        skillId: "WhirlingSlashPlayer",
        variantId: "WhirlingSlash",
        isItemGranted: false,
        zhCn: "旋风斩击",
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
      {
        name: "Martial Tempo",
        isSupport: true,
        gemId: "Metadata/Items/Gem/SupportGemMartialTempo",
        skillId: "SupportMartialTempoPlayer",
        variantId: "MartialTempoSupport",
        isItemGranted: false,
        zhCn: "武术节奏",
      },
      {
        name: "Primal Armament",
        isSupport: true,
        gemId: "Metadata/Items/Gem/SupportGemPrimalArmament",
        skillId: "SupportPrimalArmamentPlayer",
        variantId: "PrimalArmamentSupport",
        isItemGranted: false,
        zhCn: "原始武装",
      },
      {
        name: "Volt",
        isSupport: true,
        gemId: "Metadata/Items/Gem/SupportGemVolt",
        skillId: "SupportVoltPlayer",
        variantId: "VoltSupport",
        isItemGranted: false,
        zhCn: "伏特",
      },
    ],
  });
}

describe("WeGame skill deduplication and default mainSocketGroup heuristic", () => {
  it("deduplicates repeated Sand of the Dunes groups and selects the highest-linked primary active skill", () => {
    const translator = createDuelistTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 94, class_name: "Master at Arms" },
        talent_tree: { hashes: [30726], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          // #1 Ascendancy granted skill (0 supports)
          {
            baseType: "沙丘之沙",
            inventoryId: "AscendancySkills",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [],
          },
          // #2 Spirit buff with 2 supports
          {
            baseType: "风舞者",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [
              { baseType: "过度延伸", support: true },
              { baseType: "终结 II", support: true },
            ],
          },
          // #3 3-link secondary active skill
          {
            baseType: "旋风斩击",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [
              { baseType: "武术节奏", support: true },
              { baseType: "过度延伸", support: true },
            ],
          },
          // #4 6-link primary active skill (5 supports) -> expected mainSocketGroup="4"
          {
            baseType: "闪电之矛",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [
              { baseType: "武术节奏", support: true },
              { baseType: "原始武装", support: true },
              { baseType: "伏特", support: true },
              { baseType: "过度延伸", support: true },
              { baseType: "终结 II", support: true },
            ],
          },
          // #5 Duplicate Sand of the Dunes entry (0 supports, unsourced) -> must be deduped!
          {
            baseType: "沙丘之沙",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [],
          },
        ],
      },
      {
        translator,
        treeVersion: "1_0",
        treeGrantedSkills: [{ nodeId: 30726, skillName: "Sand of the Dunes", level: 1 }],
        treeGrantedSkillsVersion: "1_0",
      },
    );

    const sandMatches = res.xml.match(/nameSpec="Sand of the Dunes"/g) ?? [];
    assert.equal(sandMatches.length, 1, "Sand of the Dunes must appear exactly once after dedup");
    assert.ok(
      res.xml.includes('source="Tree:30726"'),
      "Bound to Tree:30726 to stop engine respawn",
    );
    assert.equal(res.stats.skillGroups, 4);
    assert.ok(
      res.xml.includes('mainSocketGroup="4"'),
      `Expected mainSocketGroup="4" (6-link Lightning Spear), got:\n${res.xml}`,
    );
    assert.match(
      res.xml,
      /<Skill[^>]*mainActiveSkill="1" mainActiveSkillCalcs="1"[^>]*>\s*<Gem[^>]*nameSpec="Lightning Spear"/,
    );
  });

  it("preserves distinct support link setups for the same active skill and breaks ties deterministically", () => {
    const translator = createDuelistTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Master at Arms" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          {
            baseType: "架盾",
            inventoryId: "",
            support: false,
            properties: [],
            socketedItems: [],
          },
          // Same active skill with support A
          {
            baseType: "闪电之矛",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [{ baseType: "武术节奏", support: true }],
          },
          // Same active skill with support B (distinct support setup -> must NOT be deduped!)
          {
            baseType: "闪电之矛",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [{ baseType: "原始武装", support: true }],
          },
          // Exact duplicate of the first Lightning Spear setup -> must be deduped!
          {
            baseType: "闪电之矛",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["19", 0]] }],
            socketedItems: [{ baseType: "武术节奏", support: true }],
          },
        ],
      },
      { translator, treeVersion: "1_0" },
    );

    const spearMatches = res.xml.match(/nameSpec="Lightning Spear"/g) ?? [];
    assert.equal(spearMatches.length, 2, "Distinct support setups preserved, exact dup dropped");
    assert.equal(res.stats.skillGroups, 3);
    // Group #2 and #3 tie on 1 support each -> deterministic input-order tie-break picks #2.
    assert.ok(res.xml.includes('mainSocketGroup="2"'));
  });

  it("gracefully falls back to the first active skill on single-skill zero-support builds", () => {
    const translator = createDuelistTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 10, class_name: "Duelist" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          {
            baseType: "沙丘之沙",
            inventoryId: "AscendancySkills",
            support: false,
            properties: [{ type: 5, values: [["1", 0]] }],
            socketedItems: [],
          },
        ],
      },
      { translator, treeVersion: "1_0" },
    );

    assert.ok(res.xml.includes('mainSocketGroup="1"'));
  });

  it("preserves same-name triggered weapon skills across distinct weapon slots by label", () => {
    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Crater",
          isSupport: false,
          gemId: "",
          skillId: "CraterTriggerPlayer",
          variantId: "",
          isItemGranted: true,
          zhCn: "陨石坑",
        },
      ],
    });
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Master at Arms" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [
          {
            inventoryId: "Weapon",
            baseType: "Dyad Crossbow",
            name: "Primary Crossbow",
            frameType: 2,
            ilvl: 82,
            grantedSkills: [{ name: "获得技能", values: [["等级 18 陨石坑", 25]] }],
          },
          {
            inventoryId: "Weapon2",
            baseType: "Dyad Crossbow",
            name: "Swap Crossbow",
            frameType: 2,
            ilvl: 82,
            grantedSkills: [{ name: "获得技能", values: [["等级 18 陨石坑", 25]] }],
          },
        ],
        jewel_data: "[]",
        skills: [
          {
            baseType: "陨石坑",
            inventoryId: "Weapon",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "陨石坑",
            inventoryId: "Weapon2",
            support: false,
            properties: [{ type: 5, values: [["18", 0]] }],
            socketedItems: [],
          },
        ],
      },
      { translator, treeVersion: "1_0" },
    );

    assert.ok(res.xml.includes('label="Crater (Weapon 1)"'));
    assert.ok(res.xml.includes('label="Crater (Weapon 1 Swap)"'));
    assert.equal(res.stats.skillGroups, 2);
  });
});
