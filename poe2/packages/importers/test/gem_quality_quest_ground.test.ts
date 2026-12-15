// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createEngineDirFactProbeRunner,
  detectInstalledEnginePatch,
  GameDataStore,
  groundQuery,
  queryGameData,
  verifyGroundFactCards,
} from "@pob4agents/importers";
import {
  buildGemQualityRulesFromLua,
  GROUND_1_0_RISK_SLUGS,
  getGemGrantedEffectIds,
  parseGemsLuaText,
  parseQuestRewardsLuaText,
  parseSkillQualityStatsLuaText,
} from "@pob4agents/importers/pure";

const SAMPLE_GEMS_LUA = `
return {
  ["Metadata/Items/Gems/SkillGemArc"] = {
    name = "Arc",
    grantedEffectId = "ArcPlayer",
    gemType = "Spell",
    tags = { intelligence = true, grants_active_skill = true, spell = true },
    naturalMaxLevel = 20,
  },
  ["Metadata/Items/Gems/SkillGemBarrage"] = {
    name = "Barrage",
    grantedEffectId = "BarragePlayer",
    gemType = "Attack",
    tags = { dexterity = true, grants_active_skill = true, attack = true },
    naturalMaxLevel = 20,
  },
  ["Metadata/Items/Gems/SkillGemSpark"] = {
    name = "Spark",
    grantedEffectId = "SparkPlayer",
    gemType = "Spell",
    tags = { intelligence = true, grants_active_skill = true, spell = true },
    naturalMaxLevel = 20,
  },
  ["Metadata/Items/Gems/SupportGemLineageTest"] = {
    name = "Atalui's Bloodletting",
    grantedEffectId = "SupportBloodlettingPlayer",
    gemType = "Support",
    isLineage = true,
    tags = { support = true },
    naturalMaxLevel = 1,
  },
}
`;

const SAMPLE_SKILLS_LUA = `
local skills = ...
skills["ArcPlayer"] = {
  name = "Arc",
  qualityStats = {
    { "number_of_chains", 0.1, { 0 } },
  },
  altQualityStats = {
    { "active_skill_projectile_damage_+%_final_for_each_remaining_chain", 0.15, { } },
  },
}
skills["BarragePlayer"] = {
  name = "Barrage",
  qualityStats = {
    { "empower_barrage_damage_-%_final_with_repeated_projectiles", -0.25, { } },
  },
}
skills["SparkPlayer"] = {
  name = "Spark",
  qualityStats = {
    { "base_number_of_projectiles", 0.2, { 0 } },
    { "spell_damage_+%", 1, { 0 } },
  },
}
skills["SupportBloodlettingPlayer"] = {
  name = "Atalui's Bloodletting",
  support = true,
  qualityStats = {
    { "support_bloodletting_extra_phys_%", 0.05, { } },
  },
}
`;

const REAL_FORMAT_QUEST_REWARDS_LUA = `
return {
  {
    ["Act"] = 1,
    ["Description"] = "Act 1",
    ["Area"] = "Clearfell",
    ["Info"] = "Beira",
    ["Stat"] = "+10% to Cold Resistance",
    ["AreaLevel"] = 2,
    ["useConfig"] = true
  },
  {
    ["Act"] = 1,
    ["Description"] = "Act 1",
    ["Area"] = "Hunting Grounds",
    ["Info"] = "Crowbell",
    ["Stat"] = "+2 Weapon Set Passive Skill Points",
    ["questPoints"] = 2,
    ["AreaLevel"] = 10,
    ["useConfig"] = false
  },
  {
    ["Act"] = 2,
    ["Description"] = "Act 2",
    ["Area"] = "Valley of the Titans",
    ["Info"] = "Medallion",
    ["Options"] = {
      "30% increased Charm Charges Gained\\n\\t+1 Charm Slot",
      "30% increased Charm Effect Duration\\n\\t+1 Charm Slot",
    },
    ["AreaLevel"] = 26,
    ["useConfig"] = true
  },
  {
    ["Act"] = 5,
    ["Description"] = "Act 5",
    ["Area"] = "Oriath Docks",
    ["Info"] = "Act 5 Boss",
    ["Stat"] = "+30 to Spirit",
    ["AreaLevel"] = 58,
    ["useConfig"] = true
  },
}
`;

describe("@pob4agents/importers #19 gem qualityStats, #36 structured QuestRewards.lua, & #38 self-checking ground", () => {
  it("dynamically parses Data/Gems.lua + Data/Skills/*.lua qualityStats & integer breakpoint rules via GameDataStore", () => {
    const gems = parseGemsLuaText(SAMPLE_GEMS_LUA);
    assert.equal(gems.length, 4);
    assert.equal(gems.find((g) => g.name === "Atalui's Bloodletting")?.isLineage, true);

    const skills = parseSkillQualityStatsLuaText(SAMPLE_SKILLS_LUA);
    assert.equal(skills.length, 4);

    const allRules = buildGemQualityRulesFromLua(gems, skills);
    assert.equal(allRules.length, 5);

    const intOnly = buildGemQualityRulesFromLua(gems, skills, { integerBreakpointsOnly: true });
    assert.equal(intOnly.length, 4);
    const arc = intOnly.find((r) => r.gemName === "Arc");
    assert.equal(arc?.valuePerQuality, 0.1);
    assert.equal(arc?.perQualityStep, 10);
    assert.equal(arc?.isIntegerBreakpoint, true);

    const barrage = intOnly.find((r) => r.gemName === "Barrage");
    assert.equal(barrage?.valuePerQuality, -0.25);
    assert.equal(barrage?.perQualityStep, 4);
    assert.equal(barrage?.isIntegerBreakpoint, true);

    const withAlt = buildGemQualityRulesFromLua(gems, skills, {
      integerBreakpointsOnly: true,
      includeAltQuality: true,
    });
    assert.equal(withAlt.length, 5);

    // Via GameDataStore pointing at a mock runtime engineDir
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gem-q-"));
    try {
      fs.mkdirSync(path.join(tmp, "PoE2", "Data", "Skills"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "PoE2", "Data", "Gems.lua"), SAMPLE_GEMS_LUA, "utf8");
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Skills", "act_int.lua"),
        SAMPLE_SKILLS_LUA,
        "utf8",
      );
      const store = new GameDataStore({ engineDir: tmp });
      const storeRules = store.getGemQualityRules({ integerBreakpointsOnly: true });
      assert.equal(storeRules.length, 4);
      assert.ok(storeRules.some((r) => r.gemName === "Spark" && r.perQualityStep === 5));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strips Lua line and block comments when parsing gem levels and numeric fields without altering quoted strings", () => {
    const commentedSkillsLua = [
      "local skills = ...",
      'skills["CommentedBoltPlayer"] = {',
      '  name = "Commented Bolt",',
      '  description = "Fires a bolt -- keeps literal dashes",',
      "  -- castTime = 99,",
      "  castTime = 0.75,",
      "  levels = {",
      "    -- [1] = { Mana = 999, critChance = 99 },",
      "    [1] = {",
      "      -- critChance = 99,",
      "      --[[ baseMultiplier = 9.9, ]]",
      "      levelRequirement = 12,",
      "      Mana = 24, -- Mana = 888",
      "      critChance = 8.5,",
      "      baseMultiplier = 1.4,",
      "    },",
      "  },",
      "  qualityStats = {",
      '    { "base_cast_speed_+%", 1, { 0 } },',
      "  },",
      "}",
    ].join("\n");

    const parsed = parseSkillQualityStatsLuaText(commentedSkillsLua);
    assert.equal(parsed.length, 1);
    const bolt = parsed[0];
    assert.ok(bolt !== undefined);
    assert.equal(bolt.description, "Fires a bolt -- keeps literal dashes");
    assert.equal(bolt.castTime, 0.75);
    assert.equal(bolt.manaCost, 24);
    assert.equal(bolt.critChance, 8.5);
    assert.equal(bolt.baseMultiplier, 1.4);
    assert.equal(bolt.levels?.[1]?.critChance, 8.5);
    assert.equal(bolt.levels?.[1]?.manaCost, 24);
  });

  it("splits qualityStats vs altQualityStats, filters dummy_ stats, and aggregates additionalGrantedEffectId1..N for crossbow ammo gems", () => {
    const multiEffectGemsLua = `return {
      ["Metadata/Items/Gems/SkillGemIceShards"] = {
        name = "Ice Shards",
        grantedEffectId = "IceShardsAmmoPlayer",
        additionalGrantedEffectId2 = "IceShardsExtraPlayer",
        additionalGrantedEffectId1 = "IceShardsPlayer",
        gemType = "Crossbow",
        tags = { strength = true, dexterity = true, grants_active_skill = true },
        naturalMaxLevel = 20,
      },
      ["Metadata/Items/Gems/SkillGemGalvanicShards"] = {
        name = "Shockburst Shards",
        grantedEffectId = "ShockburstShardsAmmoPlayer",
        additionalGrantedEffectId1 = "ShockburstShardsPlayer",
        gemType = "Crossbow",
        tags = { dexterity = true, grants_active_skill = true },
        naturalMaxLevel = 20,
      },
    }`;
    const multiEffectSkillsLua = `local skills = ...
      skills["IceShardsAmmoPlayer"] = {
        name = "Load Ice Shards",
        qualityStats = {},
        altQualityStats = {},
      }
      skills["IceShardsPlayer"] = {
        name = "Ice Shards",
        hidden = true,
        qualityStats = { { "active_skill_chill_as_though_damage_+%_final", 5, { 1 } } },
        altQualityStats = { { "active_skill_hit_damage_freeze_multiplier_+%_final", 10, { 1 } } },
      }
      skills["ShockburstShardsAmmoPlayer"] = {
        name = "Load Shockburst Shards",
        qualityStats = { { "dummy_stat_display_nothing", 0.001, { 1 } } },
        altQualityStats = { { "base_number_of_crossbow_bolts", 0.1, { 1 } } },
      }
      skills["ShockburstShardsPlayer"] = {
        name = "Shockburst Shards",
        hidden = true,
        qualityStats = { { "base_number_of_projectiles", 0.1, { 1 } } },
        altQualityStats = {},
      }`;

    const gems = parseGemsLuaText(multiEffectGemsLua);
    const iceGem = gems.find((g) => g.name === "Ice Shards");
    assert.ok(iceGem !== undefined);
    assert.deepEqual(iceGem.additionalGrantedEffectIds, [
      "IceShardsPlayer",
      "IceShardsExtraPlayer",
    ]);
    assert.deepEqual(getGemGrantedEffectIds(iceGem), [
      "IceShardsAmmoPlayer",
      "IceShardsPlayer",
      "IceShardsExtraPlayer",
    ]);

    const skills = parseSkillQualityStatsLuaText(multiEffectSkillsLua);
    const icePlayer = skills.find((s) => s.skillId === "IceShardsPlayer");
    assert.equal(icePlayer?.qualityStats.length, 1);
    assert.equal(icePlayer?.qualityStats[0]?.isAltQuality, false);
    assert.equal(icePlayer?.altQualityStats.length, 1);
    assert.equal(icePlayer?.altQualityStats[0]?.isAltQuality, true);

    const galvAmmo = skills.find((s) => s.skillId === "ShockburstShardsAmmoPlayer");
    assert.deepEqual(galvAmmo?.qualityStats, []);
    assert.equal(galvAmmo?.altQualityStats.length, 1);

    // Regular rules include hidden sub-effects, exclude altQualityStats by default.
    const regularRules = buildGemQualityRulesFromLua(gems, skills);
    assert.equal(
      regularRules.some(
        (r) =>
          r.gemName === "Ice Shards" && r.stat === "active_skill_chill_as_though_damage_+%_final",
      ),
      true,
    );
    assert.equal(
      regularRules.some(
        (r) => r.gemName === "Shockburst Shards" && r.stat === "base_number_of_projectiles",
      ),
      true,
    );
    assert.equal(
      regularRules.some((r) => r.isAltQuality),
      false,
    );

    const allWithAlt = buildGemQualityRulesFromLua(gems, skills, { includeAltQuality: true });
    assert.equal(
      allWithAlt.some(
        (r) =>
          r.gemName === "Shockburst Shards" &&
          r.stat === "base_number_of_crossbow_bolts" &&
          r.isAltQuality === true,
      ),
      true,
    );

    // queryGameData('gem') aggregates hidden sub-effects and separates inherent vs gemling alt quality.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-query-gem-"));
    try {
      fs.mkdirSync(path.join(tmp, "PoE2", "Data", "Skills"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "PoE2", "Data", "Gems.lua"), multiEffectGemsLua, "utf8");
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Skills", "act_str.lua"),
        multiEffectSkillsLua,
        "utf8",
      );
      const store = new GameDataStore({ engineDir: tmp });
      const iceQuery = queryGameData("gem", "Ice Shards", { store });
      const iceItem = iceQuery.items.find((it) => it.name === "Ice Shards");
      assert.ok(iceItem !== undefined);
      assert.ok(
        Array.isArray(iceItem.qualityStats) &&
          iceItem.qualityStats.some((s) => typeof s === "string" && s.includes("chill")),
      );
      assert.ok(
        Array.isArray(iceItem.gemlingAltQualityStats) &&
          iceItem.gemlingAltQualityStats.some((s) => typeof s === "string" && s.includes("freeze")),
      );

      const galvQuery = queryGameData("gem", "Shockburst Shards", { store });
      const galvItem = galvQuery.items.find((it) => it.name === "Shockburst Shards");
      assert.ok(galvItem !== undefined);
      assert.ok(
        Array.isArray(galvItem.qualityStats) &&
          galvItem.qualityStats.some((s) => typeof s === "string" && s.includes("projectiles")),
      );
      assert.ok(
        Array.isArray(galvItem.gemlingAltQualityStats) &&
          galvItem.gemlingAltQualityStats.some(
            (s) => typeof s === "string" && s.includes("crossbow bolts"),
          ),
      );

      // Third fallback via grantedEffectId when gemId and display name differ from Gems.lua.
      const renamedGemsLua = `return {
        ["Metadata/Items/Gems/SkillGemIceShardsRenamed"] = {
          name = "Ice Shards Canonical",
          grantedEffectId = "IceShardsAmmoPlayer",
          additionalGrantedEffectId1 = "IceShardsPlayer",
          gemType = "Crossbow",
          tags = { strength = true, grants_active_skill = true },
          naturalMaxLevel = 20,
        },
      }`;
      fs.writeFileSync(path.join(tmp, "PoE2", "Data", "Gems.lua"), renamedGemsLua, "utf8");
      const fallbackStore = new GameDataStore({ engineDir: tmp });
      const byEffectHit = queryGameData("gem", "Ice Shards", { store: fallbackStore }).items.find(
        (it) => it.name === "Ice Shards",
      );
      assert.ok(byEffectHit !== undefined);
      assert.ok(
        Array.isArray(byEffectHit.qualityStats) &&
          byEffectHit.qualityStats.some((s) => typeof s === "string" && s.includes("chill")),
      );
      assert.ok(
        Array.isArray(byEffectHit.gemlingAltQualityStats) &&
          byEffectHit.gemlingAltQualityStats.some(
            (s) => typeof s === "string" && s.includes("freeze"),
          ),
      );

      // GameDataStore must preserve pure-altQualityStats skills and distinct stat:valuePerQuality entries.
      const altOnlySkillsLua = `local skills = ...
        skills["PureAltOnlyPlayer"] = {
          name = "Pure Alt Only",
          qualityStats = {},
          altQualityStats = {
            { "base_number_of_projectiles", 0.1, { 1 } },
            { "base_number_of_projectiles", 0.2, { 2 } },
          },
        }`;
      fs.writeFileSync(
        path.join(tmp, "PoE2", "Data", "Skills", "act_alt_only.lua"),
        altOnlySkillsLua,
        "utf8",
      );
      const altOnlyStore = new GameDataStore({ engineDir: tmp });
      const altOnlySkill = altOnlyStore
        .getGemLuaSource()
        .skills.find((s) => s.skillId === "PureAltOnlyPlayer");
      assert.ok(altOnlySkill !== undefined);
      assert.deepEqual(altOnlySkill.qualityStats, []);
      assert.equal(altOnlySkill.altQualityStats.length, 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exposes structured act, stat, questPoints, options, and exact PoB2 configKey from QuestRewards.lua", () => {
    const records = parseQuestRewardsLuaText(REAL_FORMAT_QUEST_REWARDS_LUA);
    assert.equal(records.length, 4);

    const beira = records[0];
    assert.equal(beira?.act, "Act 1");
    assert.equal(beira?.actNumber, 1);
    assert.equal(beira?.stat, "+10% to Cold Resistance");
    assert.equal(beira?.questPoints, 0);
    assert.equal(beira?.configKey, "questAct 1ClearfellBeira");
    assert.deepEqual(beira?.options, []);

    const crowbell = records[1];
    assert.equal(crowbell?.questPoints, 2);
    assert.equal(crowbell?.useConfig, false);
    assert.equal(crowbell?.configKey, null);

    const medallion = records[2];
    assert.equal(medallion?.configKey, "questAct 2Valley of the TitansMedallion");
    assert.equal(medallion?.hasOptions, true);
    assert.equal(medallion?.options.length, 2);
    assert.ok(medallion?.options[0]?.includes("+1 Charm Slot"));

    const act5 = records[3];
    assert.equal(act5?.act, "Act 5");
    assert.equal(act5?.stat, "+30 to Spirit");
    assert.equal(act5?.configKey, "questAct 5Oriath DocksAct 5 Boss");
  });

  it("verifies 57/57 mechanics_facts coverage and #38 verifyGroundFactCards auto-marks drift as needs_review ([待复核])", async () => {
    const store = new GameDataStore();
    const cards = store.getFactCardIndex().cards;
    assert.ok(cards.length >= 57, `expected >= 57 SSOT cards, got ${cards.length}`);
    const riskSet = new Set(GROUND_1_0_RISK_SLUGS);
    assert.ok(riskSet.size >= 57);
    assert.equal(riskSet.size, cards.length);
    for (const c of cards) {
      assert.equal(riskSet.has(c.slug), true, `Missing 1.0 risk entry for card '${c.slug}'`);
    }

    // Verified 1.0.0 cards carry no [待复核] badge on activeEnginePatch = 1.0,
    // while unverified 0.5.5 cards receive the [待复核] badge.
    const q10 = groundQuery("armour mitigation", { store, activeEnginePatch: "1.0" });
    assert.equal(q10.activeEnginePatch, "1.0");
    assert.equal(q10.cards[0]?.risk10?.status, "verified_1_0");
    assert.equal(q10.cards[0]?.reviewBadge, undefined);

    const tmpLegacy = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-legacy-055-"));
    try {
      const legacyCard = [
        {
          slug: "armour_formula_and_before_resistances",
          title: "Armour Mitigation Formula (10x Hit) & Applies BEFORE Elemental Resistances",
          category: "defence",
          tags: ["armour", "physical damage reduction"],
          poe1_or_stale_trap: "Using PoE1 5x divisor",
          poe2_live_rule: "Legacy 0.5.5 fixture",
          formula_expr: "DR = A / (A + 10 * Hit)",
          source_ref: "PoB2 Modules/Data.lua",
          patch_verified: "0.5.5",
        },
      ];
      fs.writeFileSync(
        path.join(tmpLegacy, "mechanics_facts.json"),
        JSON.stringify(legacyCard),
        "utf8",
      );
      const legacyStore = new GameDataStore({ dataDir: tmpLegacy });
      const legacyQ10 = groundQuery("armour mitigation", {
        store: legacyStore,
        activeEnginePatch: "1.0",
      });
      assert.equal(legacyQ10.activeEnginePatch, "1.0");
      assert.equal(legacyQ10.cards[0]?.reviewBadge, "[待复核]");
    } finally {
      fs.rmSync(tmpLegacy, { recursive: true, force: true });
    }

    // Custom live probe runner: ArmourRatio passes, Deflection mismatches -> auto-marked needs_review!
    const customReport = await verifyGroundFactCards(
      (assertion) => {
        if (assertion.id === "armour_ratio_10") {
          return { assertionId: assertion.id, passed: true, actual: 10 };
        }
        if (assertion.id === "deflection_base_40") {
          return {
            assertionId: assertion.id,
            passed: false,
            actual: 30,
            detail: "Expected BasePercentDamageDeflected == 40, got 30",
          };
        }
        return { assertionId: assertion.id, passed: false, skipped: true, actual: null };
      },
      {
        store,
        slugs: ["armour_formula_and_before_resistances", "deflection_0_5_formula"],
        activeEnginePatch: "0.5.5",
      },
    );

    assert.equal(customReport.ok, true);
    assert.equal(customReport.totalCards, 2);
    assert.equal(customReport.verifiedCount, 1);
    assert.equal(customReport.needsReviewCount, 1);

    const armourEntry = customReport.entries.find(
      (e) => e.slug === "armour_formula_and_before_resistances",
    );
    assert.equal(armourEntry?.status, "verified");
    assert.equal(armourEntry?.badge, "[已核验]");

    const deflectEntry = customReport.entries.find((e) => e.slug === "deflection_0_5_formula");
    assert.equal(deflectEntry?.status, "needs_review");
    assert.equal(deflectEntry?.badge, "[待复核]");
    assert.ok(deflectEntry?.reasons.some((r) => r.includes("got 30")));

    // Built-in engineDir filesystem probe runner detects live Lua drift (1.0 TreeData + changed ArmourRatio)
    const tmpEng = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-eng-"));
    try {
      fs.mkdirSync(path.join(tmpEng, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(tmpEng, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(tmpEng, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpEng, "PoE2", "Modules", "Data.lua"),
        "data.misc = { ArmourRatio = 12, AccuracyPerDexBase = 6 }\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpEng, "PoE2", "Data", "Misc.lua"),
        '["BasePercentDamageDeflected"] = 40,\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpEng, "PoE2", "TreeData", "1_0", "tree.lua"),
        "return { classes = {} }\n",
        "utf8",
      );

      assert.equal(detectInstalledEnginePatch(tmpEng), "1.0");
      const engReport = await verifyGroundFactCards(createEngineDirFactProbeRunner(tmpEng), {
        store,
        engineDir: tmpEng,
        slugs: [
          "armour_formula_and_before_resistances",
          "deflection_0_5_formula",
          "attribute_inherent_bonuses",
        ],
      });
      assert.equal(engReport.activeEnginePatch, "1.0");
      const armourDrifted = engReport.entries.find(
        (e) => e.slug === "armour_formula_and_before_resistances",
      );
      assert.equal(armourDrifted?.status, "needs_review");
      assert.equal(armourDrifted?.badge, "[待复核]");
      const deflectOk = engReport.entries.find((e) => e.slug === "deflection_0_5_formula");
      assert.equal(deflectOk?.status, "verified");
      assert.equal(deflectOk?.badge, "[已核验]");
    } finally {
      fs.rmSync(tmpEng, { recursive: true, force: true });
    }
  });

  it("branches fact-card probe expectations across 0.5.5 vs 1.0.0 in verifyGroundFactCards", async () => {
    const store = new GameDataStore();
    const makeClassesLua = (count: number): string => {
      const entries = Array.from(
        { length: count },
        (_, i) => `[${i + 1}] = { name = "Class${i + 1}", integerId = ${i + 1} }`,
      ).join(",\n");
      return `return {\n  classes = {\n${entries}\n  },\n}\n`;
    };

    const tmp055 = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-055-"));
    const tmp100 = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-100-"));
    try {
      // 0.5.5 engine: BaseIgniteDuration = 4, 8 classes -> both pass on 0.5.5
      fs.mkdirSync(path.join(tmp055, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(tmp055, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp055, "PoE2", "Data", "Misc.lua"),
        '["BaseIgniteDuration"] = 4,\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmp055, "PoE2", "TreeData", "0_5", "tree.lua"),
        makeClassesLua(8),
        "utf8",
      );

      // 1.0.0 engine: BaseIgniteDuration = 5, 10 classes -> both pass on 1.0.0, fail if forced to 0.5.5
      fs.mkdirSync(path.join(tmp100, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(tmp100, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp100, "PoE2", "Data", "Misc.lua"),
        '["BaseIgniteDuration"] = 5,\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmp100, "PoE2", "TreeData", "1_0", "tree.lua"),
        makeClassesLua(10),
        "utf8",
      );

      const slugs = ["ignite_flammability_system", "classes_released_vs_1_0_upcoming"];

      const rep055 = await verifyGroundFactCards(undefined, {
        store,
        engineDir: tmp055,
        slugs,
        activeEnginePatch: "0.5.5",
      });
      assert.equal(rep055.verifiedCount, 2);
      assert.equal(rep055.needsReviewCount, 0);

      const rep100 = await verifyGroundFactCards(undefined, {
        store,
        engineDir: tmp100,
        slugs,
        activeEnginePatch: "1.0.0",
      });
      assert.equal(rep100.verifiedCount, 2);
      assert.equal(rep100.needsReviewCount, 0);

      // Mismatched patch (0.5.5 engine evaluated under 1.0.0 expectations) must flag both as needs_review
      const repMismatch = await verifyGroundFactCards(undefined, {
        store,
        engineDir: tmp055,
        slugs,
        activeEnginePatch: "1.0.0",
      });
      assert.equal(repMismatch.verifiedCount, 0);
      assert.equal(repMismatch.needsReviewCount, 2);
    } finally {
      fs.rmSync(tmp055, { recursive: true, force: true });
      fs.rmSync(tmp100, { recursive: true, force: true });
    }
  });
});
