// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  querySupportsForward,
  querySupportsReverse,
} from "../src/game_data/data_query_supports.js";
import {
  parseGemsSupportLuaText,
  parseSkillsSupportLuaText,
} from "../src/game_data/gem_support_parser.js";
import { clearGameDataStoreCache, GameDataStore } from "../src/game_data/store.js";
import { evaluatePatch10SupportGuard } from "../src/game_data/support_patch10_guard.js";

const SAMPLE_GEMS_LUA_PRE10 = [
  "-- Generated sample Gems.lua (pre-1.0 snapshot with CRLF & nested comments)",
  "return {",
  '\t["Metadata/Items/Gems/SkillGemAncestralCry"] = {',
  '\t\tname = "Ancestral Cry",',
  '\t\tbaseTypeName = "Ancestral Cry",',
  '\t\tgameId = "Metadata/Items/Gem/SkillGemAncestralCry",',
  '\t\tgrantedEffectId = "AncestralCryPlayer",',
  '\t\tadditionalGrantedEffectId1 = "AncestralCryShockwavePlayer",',
  '\t\tadditionalGrantedEffectId2 = "AncestralCryProjectilePlayer",',
  "\t\ttags = { warcry = true, strength = true, grants_active_skill = true, area = true, fire = true },",
  '\t\tgemType = "Warcry",',
  "\t\tTier = 13,",
  "\t\tnaturalMaxLevel = 20,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDeadRinger"] = {',
  '\t\tname = "Dead Ringer",',
  '\t\tgrantedEffectId = "DeadRingerPlayer",',
  "\t\ttags = { intelligence = true, grants_active_skill = true, minion = true },",
  '\t\tgemType = "Minion",',
  "\t\tTier = 9,",
  "\t\tnaturalMaxLevel = 20,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDiallasDesireSupport"] = {',
  '\t\tname = "Dialla\'s Desire",',
  '\t\tgameId = "Metadata/Items/Gem/SupportGemDiallasDesire",',
  '\t\tgrantedEffectId = "SupportDiallasDesirePlayer",',
  "\t\ttags = { support = true, lineage = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Dialla\'s Desire",',
  "\t\tTier = 0,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemEchoingCrySupport"] = {',
  '\t\tname = "Echoing Cry",',
  '\t\tgameId = "Metadata/Items/Gems/SupportGemEchoingCry",',
  '\t\tgrantedEffectId = "SupportEchoingCryPlayer",',
  "\t\ttags = { support = true, warcry = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Echoing Cry",',
  "\t\tTier = 4,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemRagingCrySupport"] = {',
  '\t\tname = "Raging Cry",',
  '\t\tgrantedEffectId = "SupportRagingCryPlayer",',
  "\t\ttags = { support = true, warcry = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Raging Cry",',
  "\t\tTier = 2,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemMagnifiedAreaSupport"] = {',
  '\t\tname = "Magnified Effect",',
  '\t\tgrantedEffectId = "SupportMagnifiedAreaPlayer",',
  "\t\ttags = { support = true, area = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Area of Effect",',
  "\t\tTier = 1,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemMinimalSupport"] = {',
  '\t\tname = "Bare Attack Support",',
  '\t\tgrantedEffectId = "SupportBareAttackPlayer",',
  "\t\ttags = { support = true, attack = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 1,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemMinionSpellBoost"] = {',
  '\t\tname = "Spell Echo",',
  '\t\tgrantedEffectId = "SupportSpellEchoPlayer",',
  "\t\ttags = { support = true, spell = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 2,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemIgnoreMinionSpell"] = {',
  '\t\tname = "Self Cast Only",',
  '\t\tgrantedEffectId = "SupportSelfCastOnlyPlayer",',
  "\t\ttags = { support = true, spell = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 2,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemAddsBrandType"] = {',
  '\t\tname = "Hazard Granter",',
  '\t\tgrantedEffectId = "SupportHazardGranterPlayer",',
  "\t\ttags = { support = true, warcry = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 2,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemNeedsHazard"] = {',
  '\t\tname = "Hazard Amplifier",',
  '\t\tgrantedEffectId = "SupportHazardAmplifierPlayer",',
  "\t\ttags = { support = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 3,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemArmourBreakSupport"] = {',
  '\t\tname = "Armour Break",',
  '\t\tgrantedEffectId = "SupportArmourBreakPlayer",',
  "\t\ttags = { support = true, physical = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Break Endurance",',
  "\t\tTier = 1,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemHiddenSupport"] = {',
  '\t\tname = "Hidden Debug Support",',
  '\t\tgrantedEffectId = "SupportHiddenDebugPlayer",',
  "\t\ttags = { support = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 1,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemLegacyTextSupport"] = {',
  '\t\tname = "Retired Support",',
  '\t\tgrantedEffectId = "SupportRetiredTextPlayer",',
  "\t\ttags = { support = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 1,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemZeroTierSupport"] = {',
  '\t\tname = "Unobtainable Zero Tier",',
  '\t\tgrantedEffectId = "SupportZeroTierPlayer",',
  "\t\ttags = { support = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 0,",
  "\t\tnaturalMaxLevel = 1,",
  "\t},",
  "}",
].join("\r\n");

const SAMPLE_SKILLS_LUA = [
  "local skills, mod, flag, skill = ...",
  'skills["AncestralCryPlayer"] = {',
  '\tname = "Ancestral Cry",',
  '\tdescription = "Perform a \\"Glory\\" Warcry.",',
  "\tskillTypes = { [SkillType.Buff] = true, [SkillType.Area] = true, [SkillType.Duration] = true, [SkillType.Warcry] = true, [SkillType.HasUsageCondition] = true, [SkillType.Fire] = true, },",
  "\tlevels = { [1] = { levelRequirement = 0, cost = { Mana = 10 } }, },",
  "}",
  'skills["AncestralCryShockwavePlayer"] = {',
  '\tname = "Volcanic Steps",',
  "\thidden = true,",
  "\tskillTypes = { [SkillType.Area] = true, [SkillType.Attack] = true, [SkillType.Hit] = true, [SkillType.Triggered] = true, [SkillType.Slam] = true, [SkillType.Fire] = true, },",
  "}",
  'skills["AncestralCryProjectilePlayer"] = {',
  '\tname = "Volcanic Eruption",',
  "\thidden = true,",
  "\tskillTypes = { [SkillType.Projectile] = true, [SkillType.Area] = true, [SkillType.Attack] = true, [SkillType.Hit] = true, [SkillType.Triggered] = true, [SkillType.Fire] = true, },",
  "}",
  'skills["DeadRingerPlayer"] = {',
  '\tname = "Dead Ringer",',
  "\tskillTypes = { [SkillType.Minion] = true, [SkillType.CreatesMinion] = true, [SkillType.Persistent] = true, },",
  "\tminionSkillTypes = { [SkillType.Spell] = true, },",
  "}",
  'skills["SupportDiallasDesirePlayer"] = {',
  '\tname = "Dialla\'s Desire",',
  "\tsupport = true,",
  "\tisLineage = true,",
  "\trequireSkillTypes = { },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  '\tgemFamily = { "DiallasDesire", },',
  "\tlevels = { [1] = { manaMultiplier = -10, reservationMultiplier = -10 }, },",
  "}",
  'skills["SupportEchoingCryPlayer"] = {',
  '\tname = "Echoing Cry",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Warcry, },",
  "\taddSkillTypes = { SkillType.HasUsageCondition, SkillType.SupportedByEchoingCry, },",
  "\texcludeSkillTypes = { SkillType.HasUsageCondition, SkillType.SupportedByEchoingCry, SkillType.NOT, SkillType.AND, SkillType.CannotHaveUsageCondition, },",
  '\tgemFamily = { "EchoingCry", },',
  "}",
  'skills["SupportRagingCryPlayer"] = {',
  '\tname = "Raging Cry",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Warcry, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  '\tgemFamily = { "RagingCry", },',
  "}",
  'skills["SupportMagnifiedAreaPlayer"] = {',
  '\tname = "Magnified Effect",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Area, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "}",
  // Pure support without description or qualityStats — must NOT be dropped by parser!
  'skills["SupportBareAttackPlayer"] = {',
  '\tname = "Bare Attack Support",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Attack, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportSpellEchoPlayer"] = {',
  '\tname = "Spell Echo",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Spell, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportSelfCastOnlyPlayer"] = {',
  '\tname = "Self Cast Only",',
  "\tsupport = true,",
  "\tignoreMinionTypes = true,",
  "\trequireSkillTypes = { SkillType.Spell, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportHazardGranterPlayer"] = {',
  '\tname = "Hazard Granter",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Warcry, },",
  "\taddSkillTypes = { SkillType.Hazard, },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportHazardAmplifierPlayer"] = {',
  '\tname = "Hazard Amplifier",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Hazard, },",
  "\taddSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportArmourBreakPlayer"] = {',
  '\tname = "Armour Break",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Hit, },",
  "\taddSkillTypes = { SkillType.GeneratesCharges, },",
  "\texcludeSkillTypes = { },",
  "}",
  'skills["SupportHiddenDebugPlayer"] = {',
  '\tname = "Hidden Debug Support",',
  "\tsupport = true,",
  "\thidden = true,",
  "\trequireSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
  'skills["SupportRetiredTextPlayer"] = {',
  '\tname = "Retired Support",',
  '\tdescription = "Can no longer be obtained in PoE2.",',
  "\tsupport = true,",
  "\trequireSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
  'skills["SupportZeroTierPlayer"] = {',
  '\tname = "Unobtainable Zero Tier",',
  "\tsupport = true,",
  "\trequireSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
].join("\r\n");

function createTempEngineDir(gemsLua: string, skillsLua: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-supports-fixture-"));
  const dataDir = path.join(dir, "Data");
  const skillsDir = path.join(dataDir, "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "Gems.lua"), gemsLua, "utf8");
  fs.writeFileSync(path.join(skillsDir, "fixture_skills.lua"), skillsLua, "utf8");
  return dir;
}

describe("gem_support_parser, patch 1.0 self-retiring guard, and data_query_supports", () => {
  it("parses Gems.lua and Skills/*.lua preserving ordered RPN arrays, minionSkillTypes, and pure supports without description", () => {
    const gems = parseGemsSupportLuaText(SAMPLE_GEMS_LUA_PRE10);
    const ancestral = gems.find((g) => g.name === "Ancestral Cry");
    assert.ok(ancestral !== undefined);
    assert.deepEqual(ancestral.additionalGrantedEffectIds, [
      "AncestralCryShockwavePlayer",
      "AncestralCryProjectilePlayer",
    ]);
    assert.equal(ancestral.tier, 13);

    const dialla = gems.find((g) => g.name === "Dialla's Desire");
    assert.ok(dialla !== undefined);
    assert.equal(dialla.isLineage, true);
    assert.equal(dialla.tier, 0);

    const skills = parseSkillsSupportLuaText(SAMPLE_SKILLS_LUA);
    const byId = new Map(skills.map((s) => [s.skillId, s]));

    // Strictly ordered RPN expression
    assert.deepEqual(byId.get("SupportEchoingCryPlayer")?.excludeSkillTypes, [
      "HasUsageCondition",
      "SupportedByEchoingCry",
      "NOT",
      "AND",
      "CannotHaveUsageCondition",
    ]);
    // Pure support without description/qualityStats is preserved
    assert.ok(byId.has("SupportBareAttackPlayer"));
    assert.deepEqual(byId.get("SupportBareAttackPlayer")?.requireSkillTypes, ["Attack"]);
    // minionSkillTypes parsed accurately
    assert.deepEqual(byId.get("DeadRingerPlayer")?.minionSkillTypes, ["Spell"]);
    // Escaped quotes inside Lua string do not break description parsing
    assert.equal(byId.get("AncestralCryPlayer")?.description, 'Perform a "Glory" Warcry.');
  });

  it("activates 1.0 guard on pre-1.0 Gems.lua and auto-retires once 1.0 anchor appears", () => {
    const pre10Gems = parseGemsSupportLuaText(SAMPLE_GEMS_LUA_PRE10);
    const preGuard = evaluatePatch10SupportGuard(pre10Gems, "0.5");
    assert.equal(preGuard.active, true);
    assert.deepEqual(preGuard.legacyTieredRemnants, ["Armour Break"]);
    assert.ok(preGuard.anchorsMissing.includes("Break Endurance"));
    assert.ok(preGuard.warnings.some((w) => w.includes("Armour Break")));

    // Add Break Endurance returning anchor -> guard auto-retires immediately
    const patchedGems = [
      ...pre10Gems,
      {
        gemId: "Metadata/Items/Gems/SkillGemBreakEnduranceSupport",
        name: "Break Endurance",
        grantedEffectId: "SupportBreakEndurancePlayer",
        additionalGrantedEffectIds: [],
        gemType: "Support",
        tier: 2,
        naturalMaxLevel: 1,
        isSupport: true,
        isLineage: false,
        tags: ["physical"],
        hasNoLongerObtainableText: false,
      },
    ];
    const retiredGuard = evaluatePatch10SupportGuard(patchedGems, "1.0");
    assert.equal(retiredGuard.active, false);
    assert.equal(retiredGuard.warnings.length, 0);
    assert.ok(retiredGuard.retiredReason?.includes("1.0_returning_anchor_present"));
  });

  it("splits Ancestral Cry into 3 sub-skills, filters unobtainables, supports --only-part/--all-parts/--only-require/--with-supports, and resolves CN queries", () => {
    const engineDir = createTempEngineDir(SAMPLE_GEMS_LUA_PRE10, SAMPLE_SKILLS_LUA);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });

      // Forward CN query ("先祖战吼")
      const full = querySupportsForward("先祖战吼", { store, realm: "cn", limit: 100 });
      assert.equal(full.skill.name, "Ancestral Cry");
      assert.equal(full.skill.partCount, 3);
      assert.deepEqual(
        full.skill.parts.map((p) => p.skillId),
        ["AncestralCryPlayer", "AncestralCryShockwavePlayer", "AncestralCryProjectilePlayer"],
      );
      assert.equal(full.patch10Guard.active, true);

      const names = full.items.map((i) => i.name);
      // Dialla's Desire (Lineage, Tier=0, empty req/excl) is RETAINED
      assert.ok(names.includes("Dialla's Desire"));
      // Magnified Effect supports all 3 parts (Area)
      assert.ok(names.includes("Magnified Effect"));
      // Raging Cry supports only part 1 (Warcry)
      assert.ok(names.includes("Raging Cry"));
      // Bare Attack Support supports parts 2 & 3
      assert.ok(names.includes("Bare Attack Support"));
      // Echoing Cry is excluded by HasUsageCondition on part 1 and misses Warcry on parts 2 & 3
      assert.ok(!names.includes("Echoing Cry"));
      // Hidden, Retired text, Tier=0 non-lineage, and pre-1.0 Armour Break are filtered by default
      assert.ok(!names.includes("Hidden Debug Support"));
      assert.ok(!names.includes("Retired Support"));
      assert.ok(!names.includes("Unobtainable Zero Tier"));
      assert.ok(!names.includes("Armour Break"));

      // --include-unobtainable exposes all filtered supports with explicit reasons
      const withUnobt = querySupportsForward("Ancestral Cry", {
        store,
        includeUnobtainable: true,
        limit: 100,
      });
      const armourBreak = withUnobt.items.find((i) => i.name === "Armour Break");
      assert.ok(armourBreak !== undefined);
      assert.equal(armourBreak.obtainable, false);
      assert.deepEqual(armourBreak.unobtainableReasons, ["patch_1_0_removed_guard"]);
      assert.ok(withUnobt.items.some((i) => i.name === "Hidden Debug Support"));
      assert.ok(withUnobt.items.some((i) => i.name === "Retired Support"));
      assert.ok(withUnobt.items.some((i) => i.name === "Unobtainable Zero Tier"));

      // --only-part 1 (or by skillId/name) returns only Warcry-part-1 supports
      const onlyPart1 = querySupportsForward("Ancestral Cry", { store, onlyPart: "1" });
      assert.deepEqual(onlyPart1.items.map((i) => i.name).sort(), ["Hazard Granter", "Raging Cry"]);

      // --all-parts returns supports matching all 3 parts
      const allParts = querySupportsForward("Ancestral Cry", { store, allParts: true });
      assert.deepEqual(allParts.items.map((i) => i.name).sort(), [
        "Dialla's Desire",
        "Magnified Effect",
      ]);

      // --only-require Warcry excludes Area/empty-req supports
      const onlyWarcry = querySupportsForward("Ancestral Cry", {
        store,
        onlyRequire: "Warcry",
      });
      assert.deepEqual(onlyWarcry.items.map((i) => i.name).sort(), [
        "Hazard Granter",
        "Raging Cry",
      ]);

      // --with-supports unlocks Hazard Amplifier via Hazard Granter's addSkillTypes = { Hazard }
      const withChain = querySupportsForward("Ancestral Cry", {
        store,
        withSupports: ["Hazard Granter"],
      });
      const unlocked = withChain.items.find((i) => i.name === "Hazard Amplifier");
      assert.ok(unlocked !== undefined, "Hazard Amplifier must be unlocked by Hazard Granter");
      assert.deepEqual(unlocked.unlockedBy, ["Hazard Granter"]);
      assert.deepEqual(unlocked.unlockedAddedSkillTypes, ["Hazard"]);

      // minionSkillTypes vs ignoreMinionTypes on Dead Ringer
      const deadRinger = querySupportsForward("Dead Ringer", { store });
      assert.ok(deadRinger.items.some((i) => i.name === "Spell Echo"));
      assert.ok(!deadRinger.items.some((i) => i.name === "Self Cast Only"));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("diagnoses Echoing Cry rejection reason (HasUsageCondition) in reverse mode and lists supported skills without --skill", () => {
    const engineDir = createTempEngineDir(SAMPLE_GEMS_LUA_PRE10, SAMPLE_SKILLS_LUA);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const diag = querySupportsReverse("Echoing Cry", {
        store,
        skill: "Ancestral Cry",
      });
      assert.equal(diag.mode, "reverse");
      assert.ok(diag.targetSkill !== undefined);
      assert.equal(diag.targetSkill.overallSupported, false);
      assert.equal(diag.targetSkill.parts.length, 3);
      assert.equal(diag.targetSkill.parts[0]?.supported, false);
      assert.equal(diag.targetSkill.parts[0]?.reason, "excludedBySkillType");
      assert.deepEqual(diag.targetSkill.parts[0]?.matchedExcludeTypes, ["HasUsageCondition"]);
      assert.equal(diag.targetSkill.parts[1]?.reason, "missingRequiredSkillType");

      const revList = querySupportsReverse("Magnified Effect", { store });
      assert.equal(revList.targetSkill, undefined);
      assert.ok(
        revList.items.some((item) => item.name === "Ancestral Cry" && item.supportsAllParts),
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("applies Lua last-wins deduplication for duplicate gemId/skillId entries without duplicating Elemental Penetration", () => {
    const dupGemsLua = [
      "return {",
      '\t["Metadata/Items/Gems/SkillGemAncestralCry"] = {',
      '\t\tname = "Ancestral Cry", grantedEffectId = "AncestralCryPlayer",',
      '\t\ttags = { grants_active_skill = true }, gemType = "Warcry", Tier = 13,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {',
      '\t\tname = "Elemental Penetration", grantedEffectId = "SupportElementalPenetrationPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {',
      '\t\tname = "Elemental Penetration", grantedEffectId = "SupportElementalPenetrationPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {',
      '\t\tname = "Elemental Penetration", grantedEffectId = "SupportElementalPenetrationPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 2,',
      "\t},",
      "}",
    ].join("\n");
    const dupSkillsLua = [
      "local skills = ...",
      'skills["AncestralCryPlayer"] = { name = "Ancestral Cry", skillTypes = { [SkillType.Fire] = true, [SkillType.Hit] = true } }',
      'skills["SupportElementalPenetrationPlayer"] = { name = "Elemental Penetration", support = true, requireSkillTypes = { SkillType.Cold }, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportElementalPenetrationPlayer"] = { name = "Elemental Penetration", support = true, requireSkillTypes = { SkillType.Fire }, excludeSkillTypes = {}, addSkillTypes = {} }',
    ].join("\n");

    const engineDir = createTempEngineDir(dupGemsLua, dupSkillsLua);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const parsedGems = parseGemsSupportLuaText(dupGemsLua);
      const elePenGems = parsedGems.filter((g) => g.name === "Elemental Penetration");
      assert.equal(elePenGems.length, 1);
      assert.equal(elePenGems[0]?.tier, 2);

      const res = querySupportsForward("Ancestral Cry", {
        store,
        includeUnobtainable: true,
      });
      const matches = res.items.filter((i) => i.name === "Elemental Penetration");
      assert.equal(matches.length, 1, "must not duplicate Elemental Penetration");
      assert.equal(matches[0]?.obtainable, true);
      assert.equal(matches[0]?.tier, 2);
      assert.deepEqual(matches[0]?.requireSkillTypes, ["Fire"]);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("treats fromItem=true Tier=0 active skills as isGem=false (obeying supportGemsOnly) yet obtainable in reverse lookup", () => {
    const itemSkillGemsLua = [
      "return {",
      '\t["Metadata/Items/Gems/SkillGemMoltenCrash"] = {',
      '\t\tname = "Molten Crash", grantedEffectId = "MoltenCrashPlayer",',
      '\t\ttags = { grants_active_skill = true, attack = true }, gemType = "Attack", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemGemsOnlySupport"] = {',
      '\t\tname = "Gem Exclusive Boost", grantedEffectId = "SupportGemExclusiveBoost",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 2,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemAnyAttackSupport"] = {',
      '\t\tname = "Universal Attack Boost", grantedEffectId = "SupportUniversalAttackBoost",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 2,',
      "\t},",
      "}",
    ].join("\n");
    const itemSkillsLua = [
      "local skills = ...",
      'skills["MoltenCrashPlayer"] = { name = "Molten Crash", fromItem = true, skillTypes = { [SkillType.Attack] = true, [SkillType.Hit] = true } }',
      'skills["SupportGemExclusiveBoost"] = { name = "Gem Exclusive Boost", support = true, supportGemsOnly = true, requireSkillTypes = { SkillType.Attack }, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportUniversalAttackBoost"] = { name = "Universal Attack Boost", support = true, requireSkillTypes = { SkillType.Attack }, excludeSkillTypes = {}, addSkillTypes = {} }',
    ].join("\n");

    const engineDir = createTempEngineDir(itemSkillGemsLua, itemSkillsLua);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const fwd = querySupportsForward("Molten Crash", { store });
      assert.equal(fwd.skill.isGem, false);
      assert.equal(fwd.skill.fromItem, true);
      assert.equal(fwd.skill.parts[0]?.isGem, false);
      assert.ok(fwd.items.some((i) => i.name === "Universal Attack Boost"));
      assert.ok(!fwd.items.some((i) => i.name === "Gem Exclusive Boost"));

      const diag = querySupportsReverse("Gem Exclusive Boost", { store, skill: "Molten Crash" });
      assert.equal(diag.targetSkill?.parts[0]?.supported, false);
      assert.equal(diag.targetSkill?.parts[0]?.reason, "supportGemsOnly");

      const revAll = querySupportsReverse("Universal Attack Boost", { store });
      assert.ok(
        revAll.items.some((i) => i.name === "Molten Crash" && i.isGem === false),
        "fromItem Tier=0 active skill must appear in default reverse lookup",
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("filters 1.0-removed v0.26.0 gems (Brutus' Brain, Catha's Brilliance, Alignment I/II, Catharsis, Refutation) even when pre-1.0 guard auto-retired", () => {
    const native10GemsLua = [
      "return {",
      '\t["Metadata/Items/Gems/SkillGemAncestralCry"] = {',
      '\t\tname = "Ancestral Cry", grantedEffectId = "AncestralCryPlayer",',
      '\t\ttags = { grants_active_skill = true }, gemType = "Warcry", Tier = 13,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemRefutation"] = {',
      '\t\tname = "Refutation", grantedEffectId = "RefutationPlayer",',
      '\t\ttags = { grants_active_skill = true }, gemType = "Buff", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemDecaySupport"] = {',
      '\t\tname = "Decay", grantedEffectId = "SupportDecayPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 3,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemBrutusBrainSupport"] = {',
      '\t\tname = "Brutus\' Brain", grantedEffectId = "SupportBrutusBrainPlayer",',
      '\t\ttags = { support = true, lineage = true }, gemType = "Support", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemCathasBrillianceSupport"] = {',
      '\t\tname = "Catha\'s Brilliance", grantedEffectId = "SupportCathasBrilliance",',
      '\t\ttags = { support = true, lineage = true }, gemType = "Support", Tier = 0,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemAlignmentSupport"] = {',
      '\t\tname = "Alignment I", grantedEffectId = "SupportAlignmentPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 3,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemAlignmentSupportTwo"] = {',
      '\t\tname = "Alignment II", grantedEffectId = "SupportAlignmentPlayerTwo",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 4,',
      "\t},",
      '\t["Metadata/Items/Gems/SkillGemCatharsisSupport"] = {',
      '\t\tname = "Catharsis", grantedEffectId = "SupportCatharsisPlayer",',
      '\t\ttags = { support = true }, gemType = "Support", Tier = 0,',
      "\t},",
      "}",
    ].join("\n");
    const native10SkillsLua = [
      "local skills = ...",
      'skills["AncestralCryPlayer"] = { name = "Ancestral Cry", skillTypes = { [SkillType.Area] = true, [SkillType.Warcry] = true } }',
      'skills["RefutationPlayer"] = { name = "Refutation", skillTypes = { [SkillType.Buff] = true, [SkillType.Area] = true } }',
      'skills["SupportDecayPlayer"] = { name = "Decay", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportBrutusBrainPlayer"] = { name = "Brutus\' Brain", support = true, isLineage = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportCathasBrilliance"] = { name = "Catha\'s Brilliance", support = true, isLineage = true, requireSkillTypes = {}, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportAlignmentPlayer"] = { name = "Alignment I", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportAlignmentPlayerTwo"] = { name = "Alignment II", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
      'skills["SupportCatharsisPlayer"] = { name = "Catharsis", support = true, requireSkillTypes = { SkillType.Area }, excludeSkillTypes = {}, addSkillTypes = {} }',
    ].join("\n");

    const engineDir = createTempEngineDir(native10GemsLua, native10SkillsLua);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      const defFwd = querySupportsForward("Ancestral Cry", { store });
      assert.equal(defFwd.patch10Guard.active, false);
      assert.deepEqual(
        defFwd.items.map((i) => i.name),
        ["Decay"],
      );

      const allFwd = querySupportsForward("Ancestral Cry", {
        store,
        includeUnobtainable: true,
      });
      for (const removedName of [
        "Brutus' Brain",
        "Catha's Brilliance",
        "Alignment I",
        "Alignment II",
        "Catharsis",
      ]) {
        const entry = allFwd.items.find((i) => i.name === removedName);
        assert.ok(entry !== undefined, `Expected ${removedName} with --include-unobtainable`);
        assert.equal(entry.obtainable, false);
        assert.ok(entry.unobtainableReasons.includes("patch_1_0_unobtainable"));
      }

      const revDefault = querySupportsReverse("Decay", { store });
      assert.ok(!revDefault.items.some((i) => i.name === "Refutation"));
      const revAll = querySupportsReverse("Decay", { store, includeUnobtainable: true });
      assert.ok(revAll.items.some((i) => i.name === "Refutation"));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("rejects empty filter strings and ambiguous tied --part selectors with POE2-INVALID-ARGS", () => {
    const engineDir = createTempEngineDir(SAMPLE_GEMS_LUA_PRE10, SAMPLE_SKILLS_LUA);
    clearGameDataStoreCache();
    try {
      const store = new GameDataStore({ engineDir });
      assert.throws(
        () => querySupportsForward("Ancestral Cry", { store, part: "Volcanic" }),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes("Ambiguous --part selector") &&
          err.message.includes("Volcanic Steps") &&
          err.message.includes("Volcanic Eruption"),
      );
      for (const badOpts of [
        { part: "" },
        { onlyPart: "   " },
        { excludePart: "" },
        { requireType: "" },
        { onlyRequire: "  " },
        { family: "" },
      ]) {
        assert.throws(
          () => querySupportsForward("Ancestral Cry", { store, ...badOpts }),
          /requires a non-empty/,
        );
      }
      assert.throws(
        () => querySupportsReverse("Echoing Cry", { store, skill: "   " }),
        /requires a non-empty/,
      );
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });
});
