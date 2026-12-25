// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateFactCardAssertionValue,
  FACT_CARD_PROBE_ASSERTIONS,
  getFactCardProbeAssertions,
} from "@pob4agents/game-data";

describe("@pob4agents/game-data #38 fact card probe assertions", () => {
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

  it("evaluates dual-version 0.5.5 vs 1.0.0 probes for Necrotic Poison, Decay, Gas Cloud, and Max Charges", () => {
    const necrotic = getFactCardProbeAssertions("necrotic_poison_1_0");
    const decay = getFactCardProbeAssertions("decay_debuff_1_0");
    const gasCloud = getFactCardProbeAssertions("gas_cloud_1_0_mechanics");
    const maxCharges = getFactCardProbeAssertions("maximum_charges_1_0_tree_cap");

    assert.equal(necrotic.length, 2);
    assert.equal(decay.length, 2);
    assert.equal(gasCloud.length, 2);
    assert.equal(maxCharges.length, 3);

    const poisonDur = necrotic.find((a) => a.id === "poison_base_duration_4s");
    const lethalOverride = necrotic.find((a) => a.id === "assassin_necrotic_poison_16000ms");
    const decayStat = decay.find((a) => a.id === "decay_inflict_stat_present");
    const gasArrow = gasCloud.find((a) => a.id === "gas_arrow_necrotic_poison_1_0");
    const maxPower = maxCharges.find((a) => a.id === "max_power_charges_base_3");
    assert.ok(
      poisonDur !== undefined &&
        lethalOverride !== undefined &&
        decayStat !== undefined &&
        gasArrow !== undefined &&
        maxPower !== undefined,
    );

    assert.equal(evaluateFactCardAssertionValue(poisonDur, 2, undefined, "0.5.5").passed, true);
    assert.equal(evaluateFactCardAssertionValue(poisonDur, 4, undefined, "1.0.0").passed, true);
    assert.equal(evaluateFactCardAssertionValue(poisonDur, 2, undefined, "1.0.0").passed, false);

    assert.equal(
      evaluateFactCardAssertionValue(lethalOverride, false, undefined, "0.5.5").passed,
      true,
    );
    assert.equal(
      evaluateFactCardAssertionValue(lethalOverride, true, undefined, "1.0.0").passed,
      true,
    );
    assert.equal(evaluateFactCardAssertionValue(decayStat, false, undefined, "0.5.5").passed, true);
    assert.equal(evaluateFactCardAssertionValue(decayStat, true, undefined, "1.0.0").passed, true);
    assert.equal(evaluateFactCardAssertionValue(gasArrow, false, undefined, "0.5.5").passed, true);
    assert.equal(evaluateFactCardAssertionValue(gasArrow, true, undefined, "1.0.0").passed, true);
    assert.equal(evaluateFactCardAssertionValue(maxPower, 3, undefined, "0.5.5").passed, true);
    assert.equal(evaluateFactCardAssertionValue(maxPower, 3, undefined, "1.0.0").passed, true);
    assert.equal(evaluateFactCardAssertionValue(maxPower, 4, undefined, "1.0.0").passed, false);
  });

  it("declares TreeData/1_0/tree.lua isQuestReward fallback on spirit_quest_rewards_present", () => {
    const spiritProbe = FACT_CARD_PROBE_ASSERTIONS.find(
      (a) => a.id === "spirit_quest_rewards_present",
    );
    assert.ok(spiritProbe !== undefined);
    assert.equal(spiritProbe.target, "Data/QuestRewards.lua");
    assert.deepEqual(spiritProbe.fallbackTargets, [
      { target: "TreeData/1_0/tree.lua", key: "isQuestReward" },
    ]);
  });

  it("evaluates Blueflame Bracers, Frostflame, and Elemental Discharge probes across 0.5.5 and 1.0.0", () => {
    const coreProbes = getFactCardProbeAssertions(
      "blueflame_bracers_frostflame_elemental_discharge_core_1_0",
    );
    const gateProbes = getFactCardProbeAssertions(
      "elemental_discharge_damage_gate_and_blueflame_pipeline_1_0",
    );
    const deadlockProbes = getFactCardProbeAssertions(
      "blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0",
    );

    assert.equal(coreProbes.length, 5);
    assert.equal(gateProbes.length, 3);
    assert.equal(deadlockProbes.length, 3);

    const crossVersionIds = new Set([
      "elemental_discharge_deal_no_cold_gate",
      "blueflame_bracers_fire_to_cold_conversion",
      "support_ed_never_freeze_shock_ignite",
      "support_embitter_damage_gain_only_cold",
    ]);

    let crossVersionCount = 0;
    let patch10OnlyCount = 0;
    for (const probe of [...coreProbes, ...gateProbes, ...deadlockProbes]) {
      if (crossVersionIds.has(probe.id)) {
        crossVersionCount += 1;
        assert.equal(
          evaluateFactCardAssertionValue(probe, true, undefined, "0.5.5").passed,
          true,
          `${probe.id} must hold on 0.5.5`,
        );
        assert.equal(
          evaluateFactCardAssertionValue(probe, false, undefined, "0.5.5").passed,
          false,
          `${probe.id} drift on 0.5.5`,
        );
      } else {
        patch10OnlyCount += 1;
        assert.equal(
          evaluateFactCardAssertionValue(probe, false, undefined, "0.5.5").passed,
          true,
          `${probe.id} absent on 0.5.5`,
        );
      }
      assert.equal(
        evaluateFactCardAssertionValue(probe, true, undefined, "1.0.0").passed,
        true,
        `${probe.id} on 1.0.0`,
      );
      assert.equal(
        evaluateFactCardAssertionValue(probe, false, undefined, "1.0.0").passed,
        false,
        `${probe.id} drift on 1.0.0`,
      );
    }
    assert.equal(crossVersionCount, 4);
    assert.equal(patch10OnlyCount, 7);
  });
});
