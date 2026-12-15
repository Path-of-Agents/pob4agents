// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateFactCardAssertionValue,
  FACT_CARD_PROBE_ASSERTIONS,
  getFactCardProbeAssertions,
} from "@pob4agents/core";

describe("@pob4agents/core #38 fact card probe assertions", () => {
  it("provides deterministic probe assertions and evaluates eq/gte/lte/contains/exists", () => {
    assert.ok(FACT_CARD_PROBE_ASSERTIONS.length >= 20);
    const armourAssertions = getFactCardProbeAssertions("armour_formula_and_before_resistances");
    assert.equal(armourAssertions.length, 1);
    const armourRule = armourAssertions[0];
    assert.ok(armourRule !== undefined);

    const pass = evaluateFactCardAssertionValue(armourRule, 10);
    assert.equal(pass.passed, true);
    assert.equal(pass.actual, 10);

    const fail = evaluateFactCardAssertionValue(armourRule, 12);
    assert.equal(fail.passed, false);
    assert.equal(fail.actual, 12);
    assert.ok((fail.detail ?? "").includes("Expected ArmourRatio"));

    const missing = evaluateFactCardAssertionValue(armourRule, null);
    assert.equal(missing.passed, false);
    assert.equal(missing.actual, null);

    const gtePass = evaluateFactCardAssertionValue(
      {
        id: "t_gte",
        slug: "test",
        kind: "tree_classes",
        description: "classes >= 8",
        target: "TreeData/tree.lua",
        key: "classCount",
        expected: 8,
        comparator: "gte",
      },
      10,
    );
    assert.equal(gtePass.passed, true);

    const containsPass = evaluateFactCardAssertionValue(
      {
        id: "t_contains",
        slug: "test",
        kind: "lua_pattern",
        description: "contains text",
        target: "Data/Misc.lua",
        key: "foo",
        expected: "spirit",
        comparator: "contains",
      },
      "+30 to Spirit",
    );
    assert.equal(containsPass.passed, true);
  });

  it("resolves patch-versioned expected values for 0.5.5 vs 1.0.0 and blocks prototype-chain lookups", () => {
    const ignite = getFactCardProbeAssertions("ignite_flammability_system")[0];
    const classes = getFactCardProbeAssertions("classes_released_vs_1_0_upcoming")[0];
    const armour = getFactCardProbeAssertions("armour_formula_and_before_resistances")[0];
    const sorceryWard = getFactCardProbeAssertions("sorcery_ward_barrier_cap")[0];
    const metaTriggers = getFactCardProbeAssertions("meta_gems_energy_mechanics")[0];
    assert.ok(
      ignite !== undefined &&
        classes !== undefined &&
        armour !== undefined &&
        sorceryWard !== undefined &&
        metaTriggers !== undefined,
    );

    // 0.5.5 / unset defaults stay unchanged
    for (const patch05 of [undefined, null, "0.5.5", "0_5"]) {
      assert.equal(evaluateFactCardAssertionValue(ignite, 4, undefined, patch05).passed, true);
      assert.equal(evaluateFactCardAssertionValue(ignite, 5, undefined, patch05).passed, false);
      assert.equal(evaluateFactCardAssertionValue(classes, 8, undefined, patch05).passed, true);
      assert.equal(evaluateFactCardAssertionValue(classes, 10, undefined, patch05).passed, false);
      assert.equal(
        evaluateFactCardAssertionValue(sorceryWard, false, undefined, patch05).passed,
        true,
      );
      assert.equal(
        evaluateFactCardAssertionValue(sorceryWard, true, undefined, patch05).passed,
        false,
      );
      assert.equal(
        evaluateFactCardAssertionValue(metaTriggers, false, undefined, patch05).passed,
        true,
      );
      assert.equal(
        evaluateFactCardAssertionValue(metaTriggers, true, undefined, patch05).passed,
        false,
      );
    }

    // 1.0 / 1.0.0 / 1_0 / 1_0_beta resolve 1.0 expected values
    for (const patch10 of ["1.0", "1.0.0", "1_0", "1_0_beta", "v1.0.0-rc1"]) {
      assert.equal(
        evaluateFactCardAssertionValue(ignite, 5, undefined, patch10).passed,
        true,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(classes, 10, undefined, patch10).passed,
        true,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(armour, 10, undefined, patch10).passed,
        true,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(sorceryWard, true, undefined, patch10).passed,
        true,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(sorceryWard, false, undefined, patch10).passed,
        false,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(metaTriggers, true, undefined, patch10).passed,
        true,
        patch10,
      );
      assert.equal(
        evaluateFactCardAssertionValue(metaTriggers, false, undefined, patch10).passed,
        false,
        patch10,
      );
    }
    const igniteDrifted10 = evaluateFactCardAssertionValue(ignite, 4, undefined, "1.0.0");
    assert.equal(igniteDrifted10.passed, false);
    assert.ok((igniteDrifted10.detail ?? "").includes("5"));
    assert.equal(evaluateFactCardAssertionValue(classes, 8, undefined, "1_0").passed, false);

    // Prototype-chain keys must never override expected
    for (const protoKey of ["constructor", "__proto__", "toString", "valueOf"]) {
      assert.equal(
        evaluateFactCardAssertionValue(ignite, 4, undefined, protoKey).passed,
        true,
        protoKey,
      );
      assert.equal(
        evaluateFactCardAssertionValue(ignite, 5, undefined, protoKey).passed,
        false,
        protoKey,
      );
    }
  });
});
