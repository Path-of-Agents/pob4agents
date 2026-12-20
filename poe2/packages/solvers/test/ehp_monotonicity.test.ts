// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectEhpMonotonicityAnomaly, evaluatePoe2PruneGuardrails } from "@pob4agents/solvers";
import { computeMinMaxHit, computeMinMaxHitDeltaPct } from "../src/shared/ehp_monotonicity.js";

describe("ISS #2656 EHP non-monotonicity detector and prune guardrails", () => {
  it("computes min(5 *MaximumHitTaken) and percentage delta accurately", () => {
    const base = {
      PhysicalMaximumHitTaken: 12_000,
      FireMaximumHitTaken: 24_000,
      ColdMaximumHitTaken: 24_000,
      LightningMaximumHitTaken: 24_000,
      ChaosMaximumHitTaken: 9_000,
    };
    const after = {
      PhysicalMaximumHitTaken: 11_500,
      FireMaximumHitTaken: 24_000,
      ColdMaximumHitTaken: 24_000,
      LightningMaximumHitTaken: 24_000,
      ChaosMaximumHitTaken: 8_100,
    };
    assert.equal(computeMinMaxHit(base), 9_000);
    const delta = computeMinMaxHitDeltaPct(base, after);
    assert.equal(delta.beforeMinMaxHit, 9_000);
    assert.equal(delta.afterMinMaxHit, 8_100);
    assert.equal(delta.minMaxHitPct, -10);
  });

  it("flags sign inversion when minMaxHit drops while TotalEHP jumps upward", () => {
    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 40_000,
        Life: 2_500,
        PhysicalMaximumHitTaken: 10_000,
        FireMaximumHitTaken: 20_000,
        ColdMaximumHitTaken: 20_000,
        LightningMaximumHitTaken: 20_000,
        ChaosMaximumHitTaken: 12_000,
      },
      {
        TotalEHP: 41_200, // +3% bogus upward jump
        Life: 2_300,
        PhysicalMaximumHitTaken: 9_200, // -8% real max hit drop
        FireMaximumHitTaken: 18_400,
        ColdMaximumHitTaken: 18_400,
        LightningMaximumHitTaken: 18_400,
        ChaosMaximumHitTaken: 11_000,
      },
    );
    assert.equal(report.isAnomalous, true);
    assert.equal(report.reason, "sign_inversion");
    assert.equal(report.minMaxHitPct, -8);
    assert.equal(report.ehpPct, 3);
    assert.equal(report.chassisDirection, "degraded");
    assert.ok(report.warning?.includes("ISS #2656"));
  });

  it("flags masked_max_hit_drop when TotalEHP stays flat while minMaxHit drops >= 3%", () => {
    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 50_000,
        PhysicalMaximumHitTaken: 10_000,
        FireMaximumHitTaken: 25_000,
        ColdMaximumHitTaken: 25_000,
        LightningMaximumHitTaken: 25_000,
        ChaosMaximumHitTaken: 15_000,
      },
      {
        TotalEHP: 49_800, // -0.4% almost flat
        PhysicalMaximumHitTaken: 9_500, // -5% real drop
        FireMaximumHitTaken: 25_000,
        ColdMaximumHitTaken: 25_000,
        LightningMaximumHitTaken: 25_000,
        ChaosMaximumHitTaken: 15_000,
      },
    );
    assert.equal(report.isAnomalous, true);
    assert.equal(report.reason, "masked_max_hit_drop");
    assert.equal(report.minMaxHitPct, -5);
    assert.ok(report.warning?.includes("minMaxHit"));
  });

  it("does not flag normal monotonic changes where TotalEHP and minMaxHit agree", () => {
    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 50_000,
        Life: 2_500,
        PhysicalMaximumHitTaken: 10_000,
        ChaosMaximumHitTaken: 12_000,
      },
      {
        TotalEHP: 54_000,
        Life: 2_700,
        PhysicalMaximumHitTaken: 10_800,
        ChaosMaximumHitTaken: 12_960,
      },
    );
    assert.equal(report.isAnomalous, false);
    assert.equal(report.warning, undefined);
  });

  it("does not false-alarm when minMaxHit is unchanged and only a higher max-hit element drops", () => {
    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 50_000,
        Life: 2_500,
        PhysicalMaximumHitTaken: 10_000,
        FireMaximumHitTaken: 20_000,
        ColdMaximumHitTaken: 20_000,
        LightningMaximumHitTaken: 20_000,
        ChaosMaximumHitTaken: 15_000,
      },
      {
        TotalEHP: 49_800,
        Life: 2_500,
        PhysicalMaximumHitTaken: 10_000,
        FireMaximumHitTaken: 18_000,
        ColdMaximumHitTaken: 20_000,
        LightningMaximumHitTaken: 20_000,
        ChaosMaximumHitTaken: 15_000,
      },
    );
    assert.equal(report.isAnomalous, false);
    assert.equal(report.minMaxHitPct, 0);
    assert.equal(report.warning, undefined);
  });

  it("blocks pruning a defense node when minMaxHit drops >= 3% even if TotalEHP jumps up", () => {
    const res = evaluatePoe2PruneGuardrails(
      {
        CombinedDPS: 100_000,
        TotalEHP: 40_000,
        Life: 2_500,
        PhysicalMaximumHitTaken: 10_000,
        FireMaximumHitTaken: 20_000,
        ColdMaximumHitTaken: 20_000,
        LightningMaximumHitTaken: 20_000,
        ChaosMaximumHitTaken: 12_000,
      },
      {
        CombinedDPS: 100_000,
        TotalEHP: 41_500, // bogus upward jump
        Life: 2_450, // only -2%, below the 4% Life threshold
        PhysicalMaximumHitTaken: 9_600, // -4% minMaxHit drop!
        FireMaximumHitTaken: 20_000,
        ColdMaximumHitTaken: 20_000,
        LightningMaximumHitTaken: 20_000,
        ChaosMaximumHitTaken: 12_000,
      },
      2,
    );
    assert.equal(res.safe, false);
    assert.ok(res.protectionReasons.includes("defense"));
    assert.ok(res.violations.some((v) => v.includes("minMaxHit drop")));
    assert.ok(res.violations.some((v) => v.includes("ISS #2656")));
  });
});
