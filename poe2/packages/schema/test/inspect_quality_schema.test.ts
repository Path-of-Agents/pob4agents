// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ActiveSkillDetailSchema,
  SkillGemlingAltQualityStatSchema,
  SkillInherentQualityStatSchema,
} from "../src/index.js";

describe("@pob4agents/schema — skill quality split and totalAtEffectiveQuality contracts", () => {
  it("validates ActiveSkillDetailSchema, SkillInherentQualityStatSchema, and SkillGemlingAltQualityStatSchema discriminated union", () => {
    const activeSkill = ActiveSkillDetailSchema.parse({
      groupIndex: 1,
      gemIndex: 1,
      isMainGroup: true,
      name: "Spark",
      nameZh: "电球",
      skillId: "SparkPlayer",
      level: 20,
      gemQuality: 20,
      effectiveQuality: 25,
      castTime: 0.7,
      critChance: 9,
      manaCost: 56,
      inherentQualityStats: [
        {
          stat: "base_projectile_speed_+%",
          label: "+1.5 projectile speed +% per 1% Q",
          valuePerQuality: 1.5,
          totalAtGemQuality: 30,
          totalAtEffectiveQuality: 37.5,
          source: "skill_inherent_quality",
        },
      ],
      gemlingAltQualityStats: [
        {
          stat: "base_number_of_projectiles",
          label: "+1 number of projectiles (per 5% Q)",
          valuePerQuality: 0.2,
          totalAtGemQuality: 0,
          active: false,
          source: "ascendancy_gemling_alt_quality",
        },
      ],
      qualitySourceNote: "Inherent skill quality only.",
    });

    const inherent0 = activeSkill.inherentQualityStats[0];
    assert.equal(inherent0?.source, "skill_inherent_quality");
    assert.equal(inherent0?.totalAtGemQuality, 30);
    assert.equal(inherent0?.totalAtEffectiveQuality, 37.5);
    assert.equal(activeSkill.gemlingAltQualityStats[0]?.active, false);
    assert.equal(
      SkillInherentQualityStatSchema.safeParse({ ...inherent0, isAltQuality: true }).success,
      false,
    );

    const altBase = {
      stat: "base_number_of_projectiles",
      label: "+1 number of projectiles (per 5% Q)",
      valuePerQuality: 0.2,
      source: "ascendancy_gemling_alt_quality" as const,
    };
    assert.equal(
      SkillGemlingAltQualityStatSchema.safeParse({
        ...altBase,
        totalAtGemQuality: 4,
        totalAtEffectiveQuality: 5,
        active: true,
      }).success,
      true,
    );
    assert.equal(
      SkillGemlingAltQualityStatSchema.safeParse({
        ...altBase,
        totalAtGemQuality: 4,
        active: false,
      }).success,
      false,
    );
    assert.equal(
      SkillGemlingAltQualityStatSchema.safeParse({
        ...altBase,
        totalAtGemQuality: 0,
        totalAtEffectiveQuality: 5,
        active: false,
      }).success,
      false,
    );
  });
});
