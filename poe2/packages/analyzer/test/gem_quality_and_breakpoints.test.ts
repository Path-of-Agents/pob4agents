// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  detectQualityBreakpoints,
  resolveActiveSkillDetails,
  resolveAllocatedTreeHighlights,
} from "@pob4agents/analyzer";
import { ActiveSkillDetailSchema } from "@pob4agents/schema";
import { BUILTIN_INTEGER_QUALITY_RULES } from "../src/audit/quality_breakpoints.js";
import { resolveUseAltGemQualityFromPayloads } from "../src/inspect_details.js";

const REAL_0_5_5_TREE_LUA = `return {
  nodes = {
    [14429] = {
      name = "Advanced Thaumaturgy",
      ascendancyName = "Gemling Legionnaire",
      isNotable = true,
      stats = { "Gem Quality grants Socketed Skills an additional effect" },
    },
    [34882] = {
      name = "Skill Gem Quality",
      ascendancyName = "Gemling Legionnaire",
      stats = { "+2% to Quality of all Skills" },
    },
    [45248] = {
      name = "Skill Gem Quality",
      ascendancyName = "Gemling Legionnaire",
      stats = { "+2% to Quality of all Skills" },
    },
    [20686] = {
      name = "Paragon",
      isNotable = true,
      stats = { "+5% to Quality of all Skills", "+5 to all Attributes" },
    },
    [37397] = {
      name = "Neurological Implants",
      ascendancyName = "Gemling Legionnaire",
      isMultipleChoiceOption = true,
      stats = { "+2 to Level of all Skills with an Intelligence requirement" },
    },
    [90001] = {
      name = "Item Quality Decoy",
      isNotable = true,
      stats = { "10% increased Quality of items found", "20% increased Flask Quality" },
    },
  },
}`;

const REAL_0_5_5_GEMS_LUA = `return {
  ["Metadata/Items/Gems/SkillGemIceShards"] = {
    name = "Ice Shards",
    grantedEffectId = "IceShardsAmmoPlayer",
    additionalGrantedEffectId1 = "IceShardsPlayer",
    gemType = "Crossbow",
    naturalMaxLevel = 20,
    tags = { grants_active_skill = true, strength = true, dexterity = true },
  },
  ["Metadata/Items/Gems/SkillGemGalvanicShards"] = {
    name = "Galvanic Shards",
    grantedEffectId = "GalvanicShardsAmmoPlayer",
    additionalGrantedEffectId1 = "GalvanicShardsPlayer",
    gemType = "Crossbow",
    naturalMaxLevel = 20,
    tags = { grants_active_skill = true, dexterity = true },
  },
  ["Metadata/Items/Gems/SkillGemSpark"] = {
    name = "Spark",
    grantedEffectId = "SparkPlayer",
    gemType = "Spell",
    naturalMaxLevel = 20,
    tags = { grants_active_skill = true, intelligence = true },
  },
  ["Metadata/Items/Gems/SkillGemArc"] = {
    name = "Arc",
    grantedEffectId = "ArcPlayer",
    gemType = "Spell",
    naturalMaxLevel = 20,
    tags = { grants_active_skill = true, intelligence = true },
  },
}`;

const REAL_0_5_5_SKILLS_LUA = `local skills = ...
skills["IceShardsAmmoPlayer"] = {
  name = "Load Ice Shards",
  qualityStats = {},
  altQualityStats = {},
}
skills["IceShardsPlayer"] = {
  name = "Ice Shards",
  hidden = true,
  qualityStats = {
    { "active_skill_chill_as_though_damage_+%_final", 5, { 1 } },
  },
  altQualityStats = {
    { "active_skill_hit_damage_freeze_multiplier_+%_final", 10, { 1 } },
  },
}
skills["GalvanicShardsAmmoPlayer"] = {
  name = "Load Galvanic Shards",
  qualityStats = {
    { "dummy_stat_display_nothing", 0.001, { 1 } },
  },
  altQualityStats = {
    { "base_number_of_crossbow_bolts", 0.1, { 1 } },
  },
}
skills["GalvanicShardsPlayer"] = {
  name = "Galvanic Shards",
  hidden = true,
  qualityStats = {
    { "base_number_of_projectiles", 0.1, { 1 } },
  },
  altQualityStats = {},
}
skills["SparkPlayer"] = {
  name = "Spark",
  qualityStats = {
    { "base_projectile_speed_+%", 1.5, { } },
  },
  altQualityStats = {
    { "base_number_of_projectiles", 0.2, { } },
  },
}
skills["ArcPlayer"] = {
  name = "Arc",
  qualityStats = {
    { "number_of_chains", 0.1, { 0 } },
  },
  altQualityStats = {},
}`;

function createTemp055Engine(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gem-quality-055-"));
  fs.mkdirSync(path.join(root, "PoE2", "TreeData", "0_5"), { recursive: true });
  fs.mkdirSync(path.join(root, "PoE2", "Data", "Skills"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "PoE2", "TreeData", "0_5", "tree.lua"),
    REAL_0_5_5_TREE_LUA,
    "utf8",
  );
  fs.writeFileSync(path.join(root, "PoE2", "Data", "Gems.lua"), REAL_0_5_5_GEMS_LUA, "utf8");
  fs.writeFileSync(
    path.join(root, "PoE2", "Data", "Skills", "act_all.lua"),
    REAL_0_5_5_SKILLS_LUA,
    "utf8",
  );
  return root;
}

describe("@pob4agents/analyzer — Gemling alt quality separation, multi-effect aggregation, and breakpoint audit", () => {
  it("separates inherentQualityStats from gemlingAltQualityStats across non-Gemling, Gemling without Advanced Thaumaturgy, and Gemling with Advanced Thaumaturgy", () => {
    const engineDir = createTemp055Engine();
    try {
      const skillGroups = [
        {
          label: "Crossbow + Spark",
          enabled: true,
          gems: [
            {
              name: "Load Ice Shards",
              nameSpec: "Ice Shards",
              skillId: "IceShardsAmmoPlayer",
              level: 20,
              quality: 20,
              enabled: true,
            },
            {
              name: "Load Galvanic Shards",
              nameSpec: "Galvanic Shards",
              skillId: "GalvanicShardsAmmoPlayer",
              level: 20,
              quality: 20,
              enabled: true,
            },
            {
              name: "Spark",
              nameSpec: "Spark",
              skillId: "SparkPlayer",
              level: 20,
              quality: 20,
              enabled: true,
            },
          ],
        },
      ];

      // State 1: Non-Gemling build with regular notable Paragon (+5% Quality of all Skills)
      const nonGemlingTree = resolveAllocatedTreeHighlights({
        allocatedNodes: [20686],
        overrides: {},
        engineDir,
      });
      const nonGemling = resolveActiveSkillDetails({
        groups: skillGroups,
        mainSocketGroup: 1,
        engineDir,
        useAltGemQualityStats: false,
        allocatedAscendancyNotables: nonGemlingTree.ascendancyNotables,
        allocatedQualitySourceNodes: nonGemlingTree.qualitySourceNodes,
      });
      assert.equal(nonGemling.length, 3);

      const iceOff = ActiveSkillDetailSchema.parse(nonGemling[0]);
      assert.deepEqual(
        iceOff.inherentQualityStats.map((s) => s.stat),
        ["active_skill_chill_as_though_damage_+%_final"],
      );
      assert.equal(iceOff.inherentQualityStats[0]?.totalAtGemQuality, 100);
      assert.equal(iceOff.gemlingAltQualityStats.length, 1);
      assert.equal(
        iceOff.gemlingAltQualityStats[0]?.stat,
        "active_skill_hit_damage_freeze_multiplier_+%_final",
      );
      assert.equal(iceOff.gemlingAltQualityStats[0]?.active, false);
      assert.equal(iceOff.gemlingAltQualityStats[0]?.totalAtGemQuality, 0);
      assert.deepEqual(iceOff.externalQualitySources, [
        "[Quality Bonus] Paragon — +5% to Quality of all Skills",
      ]);

      const galvOff = ActiveSkillDetailSchema.parse(nonGemling[1]);
      assert.deepEqual(
        galvOff.inherentQualityStats.map((s) => s.stat),
        ["base_number_of_projectiles"],
      );
      assert.equal(galvOff.gemlingAltQualityStats[0]?.stat, "base_number_of_crossbow_bolts");
      assert.equal(galvOff.gemlingAltQualityStats[0]?.active, false);
      assert.equal(galvOff.gemlingAltQualityStats[0]?.totalAtGemQuality, 0);

      const sparkOff = ActiveSkillDetailSchema.parse(nonGemling[2]);
      assert.deepEqual(
        sparkOff.inherentQualityStats.map((s) => s.stat),
        ["base_projectile_speed_+%"],
      );
      assert.equal(sparkOff.gemlingAltQualityStats[0]?.stat, "base_number_of_projectiles");
      assert.equal(sparkOff.gemlingAltQualityStats[0]?.active, false);
      assert.equal(sparkOff.gemlingAltQualityStats[0]?.totalAtGemQuality, 0);

      // State 2: Gemling with 2x Skill Gem Quality small nodes, WITHOUT Advanced Thaumaturgy
      const gemlingNoAtTree = resolveAllocatedTreeHighlights({
        allocatedNodes: [34882, 45248, 37397],
        overrides: {},
        engineDir,
      });
      const gemlingNoAt = resolveActiveSkillDetails({
        groups: skillGroups,
        mainSocketGroup: 1,
        engineDir,
        allocatedAscendancyNotables: gemlingNoAtTree.ascendancyNotables,
        allocatedQualitySourceNodes: gemlingNoAtTree.qualitySourceNodes,
      });
      const sparkNoAt = ActiveSkillDetailSchema.parse(gemlingNoAt[2]);
      assert.equal(sparkNoAt.gemlingAltQualityStats[0]?.active, false);
      assert.equal(sparkNoAt.gemlingAltQualityStats[0]?.totalAtGemQuality, 0);
      assert.deepEqual(sparkNoAt.externalQualitySources, [
        "[Quality Bonus] Gemling Legionnaire: Skill Gem Quality (×2) — +2% to Quality of all Skills",
      ]);

      // State 3: Gemling WITH Advanced Thaumaturgy + 2x Skill Gem Quality + Paragon (effectiveQuality=29)
      const gemlingAtTree = resolveAllocatedTreeHighlights({
        allocatedNodes: [14429, 34882, 45248, 20686],
        overrides: {},
        engineDir,
      });
      const effectiveGroups = [
        {
          label: "Effective Q",
          enabled: true,
          gems: skillGroups[0]?.gems.map((g) => ({ ...g, effectiveQuality: 29 })) ?? [],
        },
      ];
      const gemlingAt = resolveActiveSkillDetails({
        groups: effectiveGroups,
        mainSocketGroup: 1,
        engineDir,
        useAltGemQualityStats: true,
        allocatedAscendancyNotables: gemlingAtTree.ascendancyNotables,
        allocatedQualitySourceNodes: gemlingAtTree.qualitySourceNodes,
      });
      const iceOn = ActiveSkillDetailSchema.parse(gemlingAt[0]);
      assert.equal(iceOn.gemQuality, 20);
      assert.equal(iceOn.effectiveQuality, 29);
      assert.deepEqual(
        iceOn.inherentQualityStats.map((s) => s.stat),
        ["active_skill_chill_as_though_damage_+%_final"],
      );
      assert.equal(iceOn.inherentQualityStats[0]?.totalAtGemQuality, 100);
      assert.equal(iceOn.inherentQualityStats[0]?.totalAtEffectiveQuality, 145);
      assert.equal(iceOn.gemlingAltQualityStats[0]?.active, true);
      assert.equal(iceOn.gemlingAltQualityStats[0]?.totalAtGemQuality, 200);
      assert.equal(iceOn.gemlingAltQualityStats[0]?.totalAtEffectiveQuality, 290);
      assert.deepEqual(iceOn.externalQualitySources, [
        "[Gemling Alt Quality Unlock] Gemling Legionnaire: Advanced Thaumaturgy — Gem Quality grants Socketed Skills an additional effect",
        "[Quality Bonus] Paragon — +5% to Quality of all Skills",
        "[Quality Bonus] Gemling Legionnaire: Skill Gem Quality (×2) — +2% to Quality of all Skills",
      ]);

      // Non-skill quality nodes (item/flask quality) must never enter qualitySourceNodes.
      const decoyTree = resolveAllocatedTreeHighlights({
        allocatedNodes: [90001],
        overrides: {},
        engineDir,
      });
      assert.equal(decoyTree.catalogAvailable, true);
      assert.deepEqual(decoyTree.qualitySourceNodes, []);

      // Missing tree catalog with allocated nodes must yield undefined (not fake false).
      const emptyEngineDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-empty-tree-"));
      try {
        const missingTree = resolveUseAltGemQualityFromPayloads({
          skillsPayload: { groups: [] },
          treePayload: { allocatedNodes: [14429], overrides: {} },
          engineDir: emptyEngineDir,
        });
        assert.equal(missingTree, undefined);
      } finally {
        fs.rmSync(emptyEngineDir, { recursive: true, force: true });
      }
      const readableNoAt = resolveUseAltGemQualityFromPayloads({
        skillsPayload: { groups: [] },
        treePayload: { allocatedNodes: [20686], overrides: {} },
        engineDir,
      });
      assert.equal(readableNoAt, false);
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("never falls back to BUILTIN_INTEGER_QUALITY_RULES under engine_lua and gates altQualityStats breakpoints on useAltGemQualityStats", () => {
    // Builtin fallback table must contain zero Gemling altQualityStats (e.g. Spark +0.2 proj or crossbow bolts).
    assert.equal(
      BUILTIN_INTEGER_QUALITY_RULES.some((r) => r.gemPattern === "spark"),
      false,
    );
    assert.equal(
      BUILTIN_INTEGER_QUALITY_RULES.some((r) => r.statLabel.toLowerCase().includes("bolt")),
      false,
    );

    const engineDir = createTemp055Engine();
    try {
      const groups = [
        {
          label: "Main",
          enabled: true,
          gems: [
            { nameSpec: "Spark", skillId: "SparkPlayer", quality: 16, enabled: true },
            {
              nameSpec: "Galvanic Shards",
              skillId: "GalvanicShardsAmmoPlayer",
              quality: 16,
              enabled: true,
            },
          ],
        },
      ];

      // Non-Gemling under engine_lua: Spark has NO integer breakpoint (must NOT fall back to builtin),
      // Galvanic Shards reports ONLY inherent +1 Projectile (from hidden GalvanicShardsPlayer), NEVER bolts.
      const nonGemlingBp = detectQualityBreakpoints(groups, {
        engineDir,
        useAltGemQualityStats: false,
      });
      assert.equal(nonGemlingBp.catalogSource, "engine_lua");
      assert.equal(
        nonGemlingBp.breakpoints.some((b) => b.gemName === "Spark"),
        false,
      );
      const galvNonGemling = nonGemlingBp.breakpoints.filter(
        (b) => b.gemName === "Galvanic Shards",
      );
      assert.equal(galvNonGemling.length, 1);
      assert.equal(galvNonGemling[0]?.statId, "base_number_of_projectiles");
      assert.equal(galvNonGemling[0]?.isAltQuality, false);

      // Gemling with Advanced Thaumaturgy: BOTH Spark alt-quality (+0.2 proj) AND Galvanic Shards
      // inherent (+0.1 proj) + alt-quality (+0.1 bolts) appear, with alt entries explicitly tagged.
      const gemlingBp = detectQualityBreakpoints(groups, {
        engineDir,
        useAltGemQualityStats: true,
      });
      assert.equal(gemlingBp.catalogSource, "engine_lua");
      const sparkAlt = gemlingBp.breakpoints.find((b) => b.gemName === "Spark");
      assert.ok(sparkAlt !== undefined);
      assert.equal(sparkAlt.statId, "base_number_of_projectiles");
      assert.equal(sparkAlt.isAltQuality, true);
      assert.equal(sparkAlt.qualitySource, "ascendancy_gemling_alt_quality");
      assert.match(sparkAlt.statLabel, /Advanced Thaumaturgy/);

      const galvGemling = gemlingBp.breakpoints.filter((b) => b.gemName === "Galvanic Shards");
      assert.equal(galvGemling.length, 2);
      assert.ok(
        galvGemling.some(
          (b) => b.statId === "base_number_of_projectiles" && b.isAltQuality === false,
        ),
      );
      assert.ok(
        galvGemling.some(
          (b) =>
            b.statId === "base_number_of_crossbow_bolts" &&
            b.isAltQuality === true &&
            b.statLabel.includes("Advanced Thaumaturgy"),
        ),
      );
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("evaluates integer quality breakpoints against gem.effectiveQuality to prevent false Q20 jumps and missed Q23 jumps", () => {
    const engineDir = createTemp055Engine();
    try {
      // Case (a): Arc (0.1/Q) at raw gem Q16 + Paragon (+5% external -> effectiveQuality=21, already 2 chains).
      // Upgrading gem Q16->Q20 (eff 21->25) or Q23 (eff 21->28) yields 0 chain gain; only Q30 (eff 35 -> 3) gains +1.
      const arcWithParagon = detectQualityBreakpoints(
        [
          {
            label: "Arc Main",
            enabled: true,
            gems: [
              {
                nameSpec: "Arc",
                skillId: "ArcPlayer",
                quality: 16,
                effectiveQuality: 21,
                enabled: true,
              },
            ],
          },
        ],
        { engineDir, useAltGemQualityStats: false },
      );
      const arcJump = arcWithParagon.breakpoints.find((b) => b.gemName === "Arc");
      assert.ok(arcJump !== undefined);
      assert.equal(arcJump.currentQuality, 16);
      assert.equal(arcJump.effectiveQuality, 21);
      assert.equal(arcJump.currentFloorValue, 2);
      assert.equal(
        arcJump.jumps.some((j) => j.targetQuality === 20),
        false,
      );
      assert.equal(
        arcJump.jumps.some((j) => j.targetQuality === 23),
        false,
      );
      const arcQ30 = arcJump.jumps.find((j) => j.targetQuality === 30);
      assert.ok(arcQ30 !== undefined);
      assert.equal(arcQ30.gain, 1);
      assert.equal(arcQ30.nextFloorValue, 3);
      assert.equal(arcQ30.qualityNeeded, 14);
      assert.equal(arcJump.nextExactBreakpointQuality, 25);

      // Case (b): Gemling Spark (alt 0.2/Q) at raw gem Q20 + 2x Skill Gem Quality (+4% -> effectiveQuality=24, 4 proj).
      // Corrupting to Q23 pushes effectiveQuality to 27 (5 proj, +1 gain), and exact next breakpoint is gem Q21 (eff 25).
      const sparkWithGemlingBonus = detectQualityBreakpoints(
        [
          {
            label: "Spark Main",
            enabled: true,
            gems: [
              {
                nameSpec: "Spark",
                skillId: "SparkPlayer",
                quality: 20,
                effectiveQuality: 24,
                enabled: true,
              },
            ],
          },
        ],
        { engineDir, useAltGemQualityStats: true },
      );
      const sparkJump = sparkWithGemlingBonus.breakpoints.find((b) => b.gemName === "Spark");
      assert.ok(sparkJump !== undefined);
      assert.equal(sparkJump.currentQuality, 20);
      assert.equal(sparkJump.effectiveQuality, 24);
      assert.equal(sparkJump.currentFloorValue, 4);
      assert.equal(sparkJump.isAltQuality, true);
      const sparkQ23 = sparkJump.jumps.find((j) => j.targetQuality === 23);
      assert.ok(sparkQ23 !== undefined);
      assert.equal(sparkQ23.gain, 1);
      assert.equal(sparkQ23.nextFloorValue, 5);
      assert.equal(sparkQ23.qualityNeeded, 3);
      assert.equal(sparkJump.nextExactBreakpointQuality, 21);
    } finally {
      fs.rmSync(engineDir, { recursive: true, force: true });
    }
  });

  it("never falls back to builtin Arc when engine_lua defines Arc without integer breakpoints, keeps extraRules unshadowed, and filters continuous worker stats", () => {
    const continuousArcRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-arc-cont-"));
    try {
      fs.mkdirSync(path.join(continuousArcRoot, "PoE2", "Data", "Skills"), { recursive: true });
      fs.writeFileSync(
        path.join(continuousArcRoot, "PoE2", "Data", "Gems.lua"),
        `return {
          ["Metadata/Items/Gems/SkillGemArc"] = {
            name = "Arc",
            grantedEffectId = "ArcPlayer",
            gemType = "Spell",
            naturalMaxLevel = 20,
            tags = { grants_active_skill = true, intelligence = true },
          },
          ["Metadata/Items/Gems/SkillGemGalvanicShards"] = {
            name = "Galvanic Shards",
            grantedEffectId = "GalvanicShardsAmmoPlayer",
            additionalGrantedEffectId1 = "GalvanicShardsPlayer",
            gemType = "Crossbow",
            naturalMaxLevel = 20,
            tags = { grants_active_skill = true, dexterity = true },
          },
        }`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(continuousArcRoot, "PoE2", "Data", "Skills", "act_all.lua"),
        `local skills = ...
        skills["ArcPlayer"] = {
          name = "Arc",
          qualityStats = { { "spell_damage_+%", 1, { 0 } } },
          altQualityStats = {},
        }
        skills["GalvanicShardsAmmoPlayer"] = {
          name = "Load Galvanic Shards",
          qualityStats = {},
          altQualityStats = {},
        }
        skills["GalvanicShardsPlayer"] = {
          name = "Galvanic Shards",
          hidden = true,
          qualityStats = { { "base_number_of_projectiles", 0.1, { 1 } } },
          altQualityStats = {},
        }`,
        "utf8",
      );

      // Independent control: BUILTIN_INTEGER_QUALITY_RULES has Arc (0.1/Q), but engine_lua Arc is continuous (1%/Q).
      const engineArcAudit = detectQualityBreakpoints(
        [
          {
            label: "Arc + Continuous Worker Stat",
            enabled: true,
            gems: [
              {
                nameSpec: "Arc",
                skillId: "ArcPlayer",
                quality: 16,
                enabled: true,
                qualityStats: [
                  {
                    stat: "base_projectile_speed_+%",
                    label: "+1.5% proj speed",
                    valuePerQuality: 1.5,
                  },
                ],
              },
            ],
          },
        ],
        { engineDir: continuousArcRoot, useAltGemQualityStats: false },
      );
      assert.equal(engineArcAudit.catalogSource, "engine_lua");
      assert.deepEqual(engineArcAudit.breakpoints, []);

      // Caller extraRules for Arc must NOT be shadowed by BUILTIN_INTEGER_QUALITY_RULES under builtin_fallback.
      const extraRuleAudit = detectQualityBreakpoints(
        [
          {
            label: "Arc Extra",
            enabled: true,
            gems: [{ nameSpec: "Arc", skillId: "ArcPlayer", quality: 16, enabled: true }],
          },
        ],
        {
          engineDir: path.join(continuousArcRoot, "nonexistent"),
          extraRules: [
            {
              gemPattern: "arc",
              statId: "custom_arc_split",
              statLabel: "+1 Custom Arc Split (per 5% Q)",
              valuePerQuality: 0.2,
            },
          ],
        },
      );
      assert.equal(extraRuleAudit.catalogSource, "builtin_fallback");
      assert.equal(
        extraRuleAudit.breakpoints.some((b) => b.statId === "custom_arc_split"),
        true,
      );
      assert.equal(
        extraRuleAudit.breakpoints.some((b) => b.statId === "number_of_chains"),
        true,
      );
    } finally {
      fs.rmSync(continuousArcRoot, { recursive: true, force: true });
    }
  });
});
