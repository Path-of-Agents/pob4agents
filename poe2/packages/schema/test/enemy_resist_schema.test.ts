// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ActiveSkillDetailSchema,
  BridgeListSkillsGemMetaSchema,
  EnemyEleResistsContextSchema,
} from "../src/index.js";
import { SkillStatSetOptionSchema } from "../src/inspect.js";

function makeValidEnemyEleResists(): Record<string, unknown> {
  const elem = {
    baseResist: 50,
    exposureMagnitude: 12,
    rawExposureMagnitude: 25,
    exposureSources: ["Oil Barrage"],
    curseReduction: 0,
    curseSources: [],
    preInversionResist: 38,
    penetration: 15,
    penetrationMin: 0,
    effectiveResist: -38,
  };
  return {
    enemyIsBoss: "Pinnacle",
    exposureEffectOnSelf: 0.5,
    hitsInvertEleResChance: 1,
    hasInversion: true,
    elementalPenetration: 15,
    penetration: { elemental: 15, Fire: 15, Cold: 15, Lightning: 15 },
    hasElementalDamage: true,
    elementalDamageSharePct: 88.2,
    activeExposureSources: ["Oil Barrage"],
    activeCurseSources: [],
    elements: {
      Fire: { ...elem },
      Cold: { ...elem },
      Lightning: { ...elem },
    },
  };
}

describe("@pob4agents/schema — enemy elemental resist & skill statSet strict schemas", () => {
  it("validates EnemyEleResistsContextSchema and rejects out-of-range invertChance or unknown keys", () => {
    const valid = makeValidEnemyEleResists();
    const parsed = EnemyEleResistsContextSchema.parse(valid);
    assert.equal(parsed.enemyIsBoss, "Pinnacle");
    assert.equal(parsed.hitsInvertEleResChance, 1);
    assert.equal(parsed.exposureEffectOnSelf, 0.5);
    assert.equal(parsed.elements.Fire.preInversionResist, 38);
    assert.equal(parsed.elements.Fire.effectiveResist, -38);
    assert.equal(parsed.elements.Fire.ignoresResistance, undefined);

    // Optional hasHitDamage boolean is accepted when true/false and rejects non-booleans.
    assert.equal(
      EnemyEleResistsContextSchema.parse({ ...valid, hasHitDamage: true }).hasHitDamage,
      true,
    );
    assert.equal(
      EnemyEleResistsContextSchema.parse({ ...valid, hasHitDamage: false }).hasHitDamage,
      false,
    );
    assert.equal(
      EnemyEleResistsContextSchema.safeParse({ ...valid, hasHitDamage: "yes" }).success,
      false,
    );

    // Optional ignoresResistance boolean is accepted when true and rejects non-booleans.
    const parsedIgnore = EnemyEleResistsContextSchema.parse({
      ...valid,
      elements: {
        Fire: { ...parsed.elements.Fire, effectiveResist: 0, ignoresResistance: true },
        Cold: { ...parsed.elements.Cold },
        Lightning: { ...parsed.elements.Lightning },
      },
    });
    assert.equal(parsedIgnore.elements.Fire.ignoresResistance, true);
    assert.equal(parsedIgnore.elements.Fire.effectiveResist, 0);
    assert.equal(
      EnemyEleResistsContextSchema.safeParse({
        ...valid,
        elements: {
          Fire: { ...parsed.elements.Fire, ignoresResistance: "yes" },
          Cold: { ...parsed.elements.Cold },
          Lightning: { ...parsed.elements.Lightning },
        },
      }).success,
      false,
    );

    // Reject 100x scaling bug (> 1.0 probability fraction).
    assert.equal(
      EnemyEleResistsContextSchema.safeParse({ ...valid, hitsInvertEleResChance: 100 }).success,
      false,
    );
    assert.equal(
      EnemyEleResistsContextSchema.safeParse({ ...valid, hitsInvertEleResChance: -0.1 }).success,
      false,
    );

    // Strict mode rejects unknown keys and prototype-pollution payloads parsed from JSON.
    assert.equal(
      EnemyEleResistsContextSchema.safeParse({ ...valid, extraKey: true }).success,
      false,
    );
    const polluted: unknown = JSON.parse(
      `{"enemyIsBoss":"Pinnacle","exposureEffectOnSelf":0.5,"hitsInvertEleResChance":1,"hasInversion":true,"elementalPenetration":0,"penetration":{"elemental":0,"Fire":0,"Cold":0,"Lightning":0},"hasElementalDamage":true,"activeExposureSources":[],"activeCurseSources":[],"elements":{"Fire":{"baseResist":50,"exposureMagnitude":0,"exposureSources":[],"curseReduction":0,"curseSources":[],"preInversionResist":50,"penetration":0,"penetrationMin":0,"effectiveResist":-50},"Cold":{"baseResist":50,"exposureMagnitude":0,"exposureSources":[],"curseReduction":0,"curseSources":[],"preInversionResist":50,"penetration":0,"penetrationMin":0,"effectiveResist":-50},"Lightning":{"baseResist":50,"exposureMagnitude":0,"exposureSources":[],"curseReduction":0,"curseSources":[],"preInversionResist":50,"penetration":0,"penetrationMin":0,"effectiveResist":-50}},"__proto__":{"polluted":true}}`,
    );
    assert.equal(EnemyEleResistsContextSchema.safeParse(polluted).success, false);
  });

  it("validates multi-statSet metadata on BridgeListSkillsGemMetaSchema and ActiveSkillDetailSchema", () => {
    const statSets = [
      { index: 1, label: "Base" },
      { index: 2, label: "Oil Ground" },
      { index: 3, label: "Empowered" },
    ];
    for (const s of statSets) {
      assert.equal(SkillStatSetOptionSchema.safeParse(s).success, true);
    }
    assert.equal(SkillStatSetOptionSchema.safeParse({ index: 0, label: "Invalid" }).success, false);

    const gemMeta = BridgeListSkillsGemMetaSchema.parse({
      effectiveQuality: 20,
      statSetIndex: 3,
      statSetLabel: "Empowered",
      statSetCount: 3,
      availableStatSets: statSets,
    });
    assert.equal(gemMeta.statSetIndex, 3);
    assert.equal(gemMeta.statSetLabel, "Empowered");
    assert.equal(gemMeta.availableStatSets?.length, 3);

    // Single-statSet array (< 2 items) must not be placed in availableStatSets.
    assert.equal(
      BridgeListSkillsGemMetaSchema.safeParse({
        statSetIndex: 1,
        statSetLabel: "Base",
        statSetCount: 1,
        availableStatSets: [{ index: 1, label: "Base" }],
      }).success,
      false,
    );

    const detail = ActiveSkillDetailSchema.parse({
      groupIndex: 4,
      gemIndex: 1,
      isMainGroup: true,
      name: "Oil Barrage",
      skillId: "OilBarragePlayer",
      level: 20,
      gemQuality: 20,
      statSetIndex: 1,
      statSetLabel: "Base",
      statSetCount: 3,
      availableStatSets: statSets,
      inherentQualityStats: [
        {
          stat: "skill_base_oil_exposure_-_to_total_elemental_resistance",
          label: "+0.25 skill base oil exposure - to total elemental resistance per 1% Q",
          valuePerQuality: 0.25,
          totalAtGemQuality: 5,
          source: "skill_inherent_quality",
        },
      ],
      gemlingAltQualityStats: [
        {
          stat: "charge_skip_consume_chance_%",
          label: "+1 charge skip consume chance % per 1% Q",
          valuePerQuality: 1,
          totalAtGemQuality: 0,
          active: false,
          source: "ascendancy_gemling_alt_quality",
        },
      ],
      qualitySourceNote: "Inherent skill quality only.",
    });
    assert.equal(detail.statSetIndex, 1);
    assert.equal(detail.statSetLabel, "Base");
    assert.equal(detail.statSetCount, 3);
  });
});
