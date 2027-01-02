// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isChaosInoculationFromStats, isRecord } from "@pob4agents/core";
import { alignChaosInoculationMaxHit } from "../src/inspect_slim.js";
import { slimDehydrationRecord } from "../src/output_slim.js";

describe("Slim dehydration 3-stage passthrough and strict Chaos Inoculation boundaries", () => {
  it("preserves SameEnemySustained, conditionDependency*, and scenarioDelta* while omitting redundant Raw", () => {
    const slimmed = slimDehydrationRecord({
      baselineMode: "asLoaded",
      dpsInflationRatio: 2.0,
      ehpInflationRatio: 1.2,
      conditionDependencyDpsRatio: 1.25,
      conditionDependencyEhpRatio: 1.2,
      scenarioDeltaDpsRatio: 1.6,
      scenarioDeltaEhpRatio: 1.0,
      scenarios: {
        asLoaded: { dps: 200_000, totalEhp: 24_000 },
        SameEnemySustained: { dps: 160_000, totalEhp: 20_000 },
        PinnacleSustained: { dps: 100_000, totalEhp: 20_000 },
        fullBuffedCeiling: { dps: 350_000, totalEhp: 30_000 },
        Raw: { dps: 350_000, totalEhp: 30_000 },
      },
    });

    assert.equal(slimmed.conditionDependencyDpsRatio, 1.25);
    assert.equal(slimmed.conditionDependencyEhpRatio, 1.2);
    assert.equal(slimmed.scenarioDeltaDpsRatio, 1.6);
    assert.equal(slimmed.scenarioDeltaEhpRatio, 1.0);
    assert.ok(isRecord(slimmed.scenarios));
    assert.deepEqual(Object.keys(slimmed.scenarios).sort(), [
      "PinnacleSustained",
      "SameEnemySustained",
      "asLoaded",
      "fullBuffedCeiling",
    ]);
    assert.deepEqual(slimmed.scenarios.SameEnemySustained, { dps: 160_000, totalEhp: 20_000 });
  });

  it("alignChaosInoculationMaxHit requires strict life > 0 && life <= 1 or +Infinity (never misclassifies life=0 or NaN)", () => {
    for (const badLife of [0, -1, Number.NaN]) {
      const def: Record<string, number | null> = {
        EnergyShield: 5000,
        ChaosResist: 0,
        ChaosMaximumHitTaken: 4200,
      };
      const core: Record<string, number | string | null> = { ChaosMaximumHitTaken: 4200 };
      alignChaosInoculationMaxHit(badLife, def, core, { ChaosMaximumHitTaken: 4200 });
      assert.equal(
        def.ChaosMaximumHitTaken,
        4200,
        `life=${String(badLife)} must not trigger Chaos Inoculation alignment`,
      );
      assert.equal(core.ChaosMaximumHitTaken, 4200);
    }

    // Genuine CI build (life === 1, ES > 0) aligns to null.
    const ciDef: Record<string, number | null> = {
      EnergyShield: 8000,
      ChaosResist: 100,
      ChaosMaximumHitTaken: 999999,
    };
    const ciCore: Record<string, number | string | null> = { ChaosMaximumHitTaken: 999999 };
    alignChaosInoculationMaxHit(1, ciDef, ciCore, { ChaosMaximumHitTaken: 999999 });
    assert.equal(ciDef.ChaosMaximumHitTaken, null);
    assert.equal(ciCore.ChaosMaximumHitTaken, null);

    // Non-CI build with NaN, -Infinity, or "-inf" does NOT trigger CI; +Infinity / "inf" DOES.
    for (const nonCiRaw of [Number.NaN, Number.NEGATIVE_INFINITY, "-inf", "-Infinity"] as const) {
      assert.equal(
        isChaosInoculationFromStats({ life: 2500, energyShield: 0, rawChaosMaxHit: nonCiRaw }),
        false,
        `rawChaosMaxHit=${String(nonCiRaw)} must not trigger CI`,
      );
      const testDef: Record<string, number | null> = {
        EnergyShield: 0,
        ChaosResist: 0,
        ChaosMaximumHitTaken: 1200,
      };
      const testCore: Record<string, number | string | null> = { ChaosMaximumHitTaken: 1200 };
      alignChaosInoculationMaxHit(2500, testDef, testCore, { ChaosMaximumHitTaken: nonCiRaw });
      assert.equal(testDef.ChaosMaximumHitTaken, 1200);
    }

    for (const posInfRaw of [Number.POSITIVE_INFINITY, "inf", "+Infinity"] as const) {
      assert.equal(
        isChaosInoculationFromStats({ life: 2500, energyShield: 0, rawChaosMaxHit: posInfRaw }),
        true,
        `rawChaosMaxHit=${String(posInfRaw)} should trigger CI`,
      );
    }
  });
});
