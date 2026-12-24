// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { matchQuestRewardsFromStats } from "@pob4agents/build-import/pure";
import { parseGemsLuaText } from "@pob4agents/game-data";
import { GameDataStore } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

describe("WeGame gem gameId fidelity, signed remainder direction, and blank baseType fallback", () => {
  it("resolves the CN 1.0 gem rename 末日迫近 through GEM_CN_OVERRIDES", () => {
    // GGG's CN list still names both gems 末日将至, so the shipped bundle
    // gives two support gems the same CN name and the CN 1.0 name
    // (末日迫近) matches nothing at all.
    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Impending Doom",
          isSupport: true,
          gemId: "Metadata/Items/Gems/SupportGemImpendingDoom",
          skillId: "ViciousHexSupportPlayer",
          variantId: "ImpendingDoomSupport",
          isItemGranted: false,
          zhCn: "末日将至",
        },
        {
          name: "Imminent Doom",
          isSupport: true,
          gemId: "Metadata/Items/Gems/SupportGemImpendingDoomTwo",
          skillId: "SupportImpendingDoomTwoPlayer",
          variantId: "ImpendingDoomTwoSupport",
          isItemGranted: false,
          zhCn: "末日将至",
        },
      ],
    });

    // The CN 1.0 name resolves to the right gem instead of "Unknown gem".
    const renamed = translator.translateGem("末日迫近", true);
    assert.equal(renamed.candidate?.name, "Impending Doom");
    assert.equal(renamed.candidate?.skillId, "ViciousHexSupportPlayer");
    assert.equal(renamed.warning, null);

    // The pre-1.0 name is ambiguous and must still be reported as such,
    // rather than silently resolved to one of the two.
    const legacy = translator.translateGem("末日将至", true);
    assert.equal(legacy.ambiguous, true);
    assert.equal(legacy.candidate, null);
  });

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

    // M-H2-1: composite remainder substitutes +# placeholders cleanly without literal `+#`
    const allAttrRem = matchQuestRewardsFromStats(
      ["+5 to all Attributes"],
      [{ configKey: "qDex", useConfig: true, isPermanent: true, stat: "+5 to Dexterity" }],
    );
    assert.deepEqual(allAttrRem.remainingCustomMods, ["+5 to Strength", "+5 to Intelligence"]);

    // L1: negative-only sample flipped to positive remainder preserves leading `+` sign
    const negToPos = matchQuestRewardsFromStats(
      ["-5% to Fire Resistance", "+10% to all Elemental Resistances"],
      [{ configKey: "qCold", useConfig: true, isPermanent: true, stat: "+5% to Cold Resistance" }],
    );
    assert.deepEqual(negToPos.remainingCustomMods, [
      "+5% to Fire Resistance",
      "+5% to Cold Resistance",
      "+10% to Lightning Resistance",
    ]);

    // M-H2-2: single-atom line + partially consumed composite line merges full Cold contribution
    const mergedComposite = matchQuestRewardsFromStats(
      ["+5% to Cold Resistance", "+5% to all Elemental Resistances"],
      [
        {
          configKey: "questTest",
          useConfig: true,
          isPermanent: true,
          stat: "+5% to Fire Resistance",
        },
      ],
    );
    assert.deepEqual(mergedComposite.remainingCustomMods, [
      "+10% to Cold Resistance",
      "+5% to Lightning Resistance",
    ]);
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

  it("wires gameId and baseTypeName through createWeGameTranslatorFromStore from a real engineDir fixture", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-store-gameid-"));
    try {
      const dataDir = path.join(tmpDir, "Data");
      const skillsDir = path.join(dataDir, "Skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "Launch.lua"), "", "utf8");
      fs.writeFileSync(path.join(tmpDir, "GameVersions.lua"), "", "utf8");
      fs.writeFileSync(
        path.join(dataDir, "Gems.lua"),
        `return {
          ["Metadata/Items/Gems/SkillGemUniqueBreachLightningBolt"] = {
            name = "Lightning Bolt",
            gameId = "Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt",
            variantId = "UniqueBreachLightningBolt",
            grantedEffectId = "UniqueBreachLightningBoltPlayer",
            tags = { grants_active_skill = true, spell = true },
            gemType = "Spell",
          },
        }`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(skillsDir, "act_int.lua"),
        `skills["UniqueBreachLightningBoltPlayer"] = {
          name = "Lightning Bolt",
          baseTypeName = "Lightning Bolt",
          fromItem = true,
          qualityStats = { { "base_critical_strike_chance_+%", 1 } },
        }`,
        "utf8",
      );

      const store = new GameDataStore({ engineDir: tmpDir });
      const translator = createWeGameTranslatorFromStore(store, tmpDir);
      const res = translator.translateGem("Lightning Bolt", false, { preferItemGranted: true });
      assert.equal(res.candidate?.skillId, "UniqueBreachLightningBoltPlayer");
      assert.equal(res.candidate?.gameId, "Metadata/Items/Gem/SkillGemUniqueBreachLightningBolt");
      assert.equal(res.candidate?.baseTypeName, "Lightning Bolt");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("splits multiline quest_stats, guards long whitespace in reduced stats, and enforces composite joint witnesses & cancellation scoping", () => {
    // 1. CodeQL #81: whitespace-heavy reduced stats normalize cleanly without backtracking
    const paddedReduced = `15% reduced ${" ".repeat(4000)}Movement Speed`;
    const paddedEmpty = `0% reduced ${" ".repeat(4000)}`;
    const paddedZeroTail = `0% reduced ${" ".repeat(4000)}Movement Speed`;
    const paddedRes = matchQuestRewardsFromStats(
      [paddedReduced, paddedEmpty, paddedZeroTail],
      [{ configKey: "qMs", useConfig: true, isPermanent: true, stat: "5% reduced Movement Speed" }],
    );
    assert.equal(paddedRes.matchedKeys.has("qMs"), true);
    assert.deepEqual(paddedRes.remainingCustomMods, ["10% reduced Movement Speed", "0% reduced"]);

    // 2. Major 1: multiline quest_stats split cleanly in both matcher and converter
    const multiQuests = [
      { configKey: "qBeira", useConfig: true, isPermanent: true, stat: "+10% to Cold Resistance" },
      { configKey: "qKing", useConfig: true, isPermanent: true, stat: "+30 to Spirit" },
    ] as const;
    const multiDirect = matchQuestRewardsFromStats(
      ["+10% to Cold Resistance\n+30 to Spirit"],
      multiQuests,
    );
    assert.equal(multiDirect.matchedKeys.has("qBeira"), true);
    assert.equal(multiDirect.matchedKeys.has("qKing"), true);
    assert.deepEqual(multiDirect.remainingCustomMods, []);

    const multiXml = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: {
          hashes: [],
          specialisations: {},
          skill_overrides: {},
          quest_stats: ["+10% to Cold Resistance\r\n+30 to Spirit"],
        },
        equipments: [],
        jewel_data: "[]",
        skills: [],
      },
      { questRewards: multiQuests },
    );
    assert.ok(multiXml.xml.includes('<Input name="qBeira" boolean="true"/>'));
    assert.ok(multiXml.xml.includes('<Input name="qKing" boolean="true"/>'));

    // 3. Major 2: composite filteredCustomModLine requires a joint quest witness
    const fourResQuests = [
      {
        configKey: "qBlackjaw",
        useConfig: true,
        isPermanent: true,
        stat: "+10% to Fire Resistance",
      },
      {
        configKey: "qTasalio",
        useConfig: true,
        isPermanent: true,
        options: ["+5 to Intelligence", "+5% to Cold Resistance"],
        hasOptions: true,
      },
      {
        configKey: "qTawhoa",
        useConfig: true,
        isPermanent: true,
        options: ["+5 to Dexterity", "+5% to Lightning Resistance"],
        hasOptions: true,
      },
      {
        configKey: "qQimah",
        useConfig: true,
        isPermanent: true,
        options: ["+5% to all Elemental Resistances", "3% increased Movement Speed"],
        hasOptions: true,
      },
    ] as const;
    const rejectedComp = matchQuestRewardsFromStats([], fourResQuests, {
      filteredCustomModLines: ["+10% to all Elemental Resistances"],
    });
    assert.equal(rejectedComp.matchedKeys.size, 0);
    assert.deepEqual(rejectedComp.remainingCustomMods, ["+10% to all Elemental Resistances"]);

    const acceptedComp = matchQuestRewardsFromStats([], fourResQuests, {
      filteredCustomModLines: ["+5% to all Elemental Resistances"],
    });
    assert.equal(acceptedComp.matchedKeys.has("qQimah"), true);
    assert.equal(acceptedComp.matchedKeys.size, 1);

    // 4a. Rejected filteredCustomModLines must NOT enable allowCancellation
    const qNegOnly = [
      { configKey: "qNeg", useConfig: true, isPermanent: true, stat: "-5% to Fire Resistance" },
    ] as const;
    const withRejectedFilter = matchQuestRewardsFromStats(
      ["-5% to Fire Resistance", "+5% to Fire Resistance"],
      qNegOnly,
      { filteredCustomModLines: ["+20 to Spirit"] },
    );
    assert.equal(withRejectedFilter.matchedKeys.has("qNeg"), false);

    // 4b. hasOptions: true with empty options falls back to stat
    const emptyOptRes = matchQuestRewardsFromStats(
      ["+10% to Cold Resistance"],
      [
        {
          configKey: "qFallbackOpt",
          useConfig: true,
          isPermanent: true,
          stat: "+10% to Cold Resistance",
          options: [],
          hasOptions: true,
        },
      ],
    );
    assert.deepEqual(emptyOptRes.optionEntries, [["qFallbackOpt", "+10% to Cold Resistance"]]);
  });

  it("runs two-phase item-granted skill matching so explicit equipment slots are never stolen by earlier unslotted entries", () => {
    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Gemini Surge",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemGeminiSurge",
          skillId: "GeminiSurgePlayer",
          variantId: "GeminiSurge",
          isItemGranted: true,
          zhCn: "双灵涌动",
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
            baseType: "Dyad Crossbow",
            name: "Primary Crossbow",
            frameType: 2,
            ilvl: 82,
            grantedSkills: [{ name: "获得技能", values: [["等级 13 双灵涌动", 25]] }],
          },
          {
            inventoryId: "Weapon2",
            baseType: "Dyad Crossbow",
            name: "Swap Crossbow",
            frameType: 2,
            ilvl: 82,
            grantedSkills: [{ name: "获得技能", values: [["等级 13 双灵涌动", 25]] }],
          },
        ],
        jewel_data: "[]",
        skills: [
          // Unslotted entry comes FIRST, explicit Weapon (Weapon 1) comes SECOND with supports
          {
            baseType: "双灵涌动",
            inventoryId: "",
            support: false,
            properties: [{ type: 5, values: [["13", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "双灵涌动",
            inventoryId: "Weapon",
            support: false,
            properties: [{ type: 5, values: [["13", 0]] }],
            socketedItems: [{ baseType: "过度延伸", support: true }],
          },
        ],
      },
      { translator },
    );

    const swapIdx = converted.xml.indexOf(
      'slot="Weapon 1 Swap" source="Item:2:Swap Crossbow, Dyad Crossbow"',
    );
    const primaryIdx = converted.xml.indexOf(
      'slot="Weapon 1" source="Item:1:Primary Crossbow, Dyad Crossbow"',
    );
    assert.ok(swapIdx > 0, "Earlier unslotted skill must fall back to remaining Weapon 1 Swap");
    assert.ok(primaryIdx > 0, "Explicit Weapon skill must claim Weapon 1");
    assert.ok(swapIdx < primaryIdx, "Original skill output order must be preserved");
    const primaryBlock =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:Primary Crossbow, Dyad Crossbow"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        converted.xml,
      )?.[1] ?? "";
    assert.ok(primaryBlock.includes('nameSpec="Overreach"'));
    assert.equal(converted.xml.includes("Gemini Surge (Supports)"), false);
  });

  it("falls back to engine Data/Skills for qualityStats when custom skillsDir only contains fromItem metadata", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-skillsdir-fallback-"));
    try {
      const customSkillsDir = path.join(tmpRoot, "custom_skills");
      const engineDir = path.join(tmpRoot, "engine");
      const engineSkillsDir = path.join(engineDir, "Data", "Skills");
      fs.mkdirSync(customSkillsDir, { recursive: true });
      fs.mkdirSync(engineSkillsDir, { recursive: true });
      fs.writeFileSync(path.join(engineDir, "Launch.lua"), "", "utf8");
      fs.writeFileSync(path.join(engineDir, "GameVersions.lua"), "", "utf8");
      fs.writeFileSync(
        path.join(engineDir, "Data", "Gems.lua"),
        `return {
          ["Metadata/Items/Gems/SkillGemTestBolt"] = {
            name = "Test Bolt",
            gameId = "Metadata/Items/Gem/SkillGemTestBolt",
            variantId = "TestBolt",
            grantedEffectId = "TestBoltPlayer",
            tags = { grants_active_skill = true },
            gemType = "Spell",
          },
        }`,
        "utf8",
      );
      // Metadata-only custom skillsDir (no qualityStats)
      fs.writeFileSync(
        path.join(customSkillsDir, "item_only.lua"),
        `skills["ItemOnlySkill"] = {
          name = "Item Only",
          baseTypeName = "Item Only Base",
          fromItem = true,
        }`,
        "utf8",
      );
      // Engine Data/Skills contains real qualityStats
      fs.writeFileSync(
        path.join(engineSkillsDir, "act_int.lua"),
        `skills["TestBoltPlayer"] = {
          name = "Test Bolt",
          qualityStats = { { "base_number_of_projectiles", 0.1 } },
        }
        skills["ItemOnlySkill"] = {
          name = "Item Only",
          fromItem = true,
          qualityStats = { { "damage_+%", 1 } },
        }`,
        "utf8",
      );

      const store = new GameDataStore({ engineDir, skillsDir: customSkillsDir });
      const rules = store.getGemQualityRules();
      assert.equal(
        rules.some(
          (r) => r.grantedEffectId === "TestBoltPlayer" && r.stat === "base_number_of_projectiles",
        ),
        true,
      );
      const luaSkills = store.getGemLuaSource().skills;
      const itemOnlyEntries = luaSkills.filter((s) => s.skillId === "ItemOnlySkill");
      assert.equal(itemOnlyEntries.length, 1);
      assert.equal(itemOnlyEntries[0]?.baseTypeName, "Item Only Base");
      assert.equal(itemOnlyEntries[0]?.qualityStats.length, 1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("skips treeGrantedSkills when treeGrantedSkillsVersion does not match the bundle tree_version", () => {
    const translator = new WeGameTranslator({
      gems: [
        {
          name: "Virtuous Barrier",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemVirtuousBarrier",
          skillId: "VirtuousBarrierPlayer",
          variantId: "VirtuousBarrier",
          isItemGranted: false,
          zhCn: "美德壁垒",
        },
      ],
    });
    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 90, class_name: "Gemling Legionnaire" },
      talent_tree: {
        tree_version: "0_4",
        hashes: [11641],
        specialisations: {},
        skill_overrides: {},
        quest_stats: [],
      },
      equipments: [],
      jewel_data: "[]",
      skills: [
        {
          baseType: "美德壁垒",
          inventoryId: "AscendancySkills",
          support: false,
          properties: [{ type: 5, values: [["1", 0]] }],
          socketedItems: [],
        },
      ],
    };

    const mismatched = convertWeGameBundleToPob2Xml(bundle, {
      translator,
      treeGrantedSkills: [{ nodeId: 11641, skillName: "Virtuous Barrier", level: 1 }],
      treeGrantedSkillsVersion: "0_5",
    });
    assert.equal(mismatched.xml.includes('source="Tree:11641"'), false);

    const matched = convertWeGameBundleToPob2Xml(bundle, {
      translator,
      treeGrantedSkills: [{ nodeId: 11641, skillName: "Virtuous Barrier", level: 1 }],
      treeGrantedSkillsVersion: "0_4",
    });
    assert.equal(matched.xml.includes('source="Tree:11641"'), true);
  });

  it("picks the first enabled group with an active non-support gem as mainSocketGroup", () => {
    const translator = new WeGameTranslator({
      gems: [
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
          name: "Glacial Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gem/SkillGemGlacialBolt",
          skillId: "GlacialBoltAmmoPlayer",
          variantId: "GlacialBolt",
          isItemGranted: false,
          zhCn: "冰川弩箭",
        },
      ],
    });
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 90, class_name: "Gemling Legionnaire" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          {
            baseType: "过度延伸",
            inventoryId: "SkillSlots",
            support: true,
            properties: [{ type: 5, values: [["1", 0]] }],
            socketedItems: [],
          },
          {
            baseType: "冰川弩箭",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [],
          },
        ],
      },
      { translator },
    );
    assert.ok(res.xml.includes('mainSocketGroup="2"'));
    assert.match(
      res.xml,
      /<Skill[^>]*mainActiveSkill="1" mainActiveSkillCalcs="1"[^>]*>\s*<Gem[^>]*nameSpec="Glacial Bolt"/,
    );
  });
});
