// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type BaseItemEntry,
  type CraftingDataCatalog,
  createCraftingState,
  ModPoolEngine,
} from "@pob4agents/craft";
import {
  computeDiscreteUniformHitProb,
  computeDivineRollHitProb,
  computeDualRollAvgHitProb,
  convolveDiscreteUniformRanges,
  evaluateItemDivineEv,
  MAX_DIVINE_CONVOLUTION_STATES,
} from "../src/item/divine_ev.js";
import { computeEmpiricalSensitivityRange, computeNextStepOutcomes } from "../src/pool/outcomes.js";

describe("Divine Orb discrete-uniform & dual-roll convolution EV (6 hard gates)", () => {
  it("computes exact discrete uniform probabilities and verifies strict monotonicity", () => {
    // X ~ Uniform{10..19} (10 values)
    assert.equal(computeDiscreteUniformHitProb(10, 19, 10), 1);
    assert.equal(computeDiscreteUniformHitProb(10, 19, 15), 0.5);
    assert.equal(computeDiscreteUniformHitProb(10, 19, 19), 0.1);
    assert.equal(computeDiscreteUniformHitProb(10, 19, 20), 0);

    // Direction "lte" (lower-is-better stats)
    assert.equal(computeDiscreteUniformHitProb(10, 19, 12, "lte"), 0.3);
    assert.equal(computeDiscreteUniformHitProb(10, 19, 9, "lte"), 0);
    assert.equal(computeDiscreteUniformHitProb(10, 19, 19, "lte"), 1);

    // Monotonicity check across all targets
    let prevGte = 1;
    let prevLte = 0;
    for (let t = 9; t <= 21; t += 1) {
      const pGte = computeDiscreteUniformHitProb(10, 19, t, "gte");
      const pLte = computeDiscreteUniformHitProb(10, 19, t, "lte");
      assert.ok(Number.isFinite(pGte) && pGte >= 0 && pGte <= 1);
      assert.ok(Number.isFinite(pLte) && pLte >= 0 && pLte <= 1);
      assert.ok(pGte <= prevGte + 1e-12);
      assert.ok(pLte >= prevLte - 1e-12);
      prevGte = pGte;
      prevLte = pLte;
    }
  });

  it("computes exact dual-roll convolution PMF and average damage hit probability", () => {
    // Two 6-sided dice: X ~ {1..6}, Y ~ {1..6}, 36 equally likely outcomes.
    // P(X + Y >= 10) = |{(4,6),(5,5),(5,6),(6,4),(6,5),(6,6)}| / 36 = 6/36 = 1/6.
    const conv = convolveDiscreteUniformRanges([
      { min: 1, max: 6 },
      { min: 1, max: 6 },
    ]);
    assert.equal(conv.ok, true);
    if (!conv.ok) return;
    assert.equal(conv.minSum, 2);
    assert.equal(conv.maxSum, 12);
    assert.equal(conv.stateCount, 11);
    assert.equal(conv.expectedSum, 7);
    assert.ok(Math.abs((conv.pmf[5] ?? 0) - 6 / 36) < 1e-12); // sum = 7

    // Average >= 5 <=> sum >= 10 <=> 6/36 = 0.16666667
    const dual = computeDualRollAvgHitProb({ min: 1, max: 6 }, { min: 1, max: 6 }, 5);
    assert.equal(dual.ok, true);
    if (!dual.ok) return;
    assert.ok(Math.abs(dual.hitProb - 1 / 6) < 1e-7);
    assert.equal(dual.expectedDivines, 6);
    assert.ok(dual.p50Divines !== null && dual.p50Divines >= 4);

    // Joint target across two independent mods (usable as ssp_v2 FinisherSpec.divineRollHitProb)
    const joint = computeDivineRollHitProb([
      { ranges: [{ min: 100, max: 119 }], target: 115 }, // 5/20 = 0.25
      {
        ranges: [
          { min: 1, max: 6 },
          { min: 1, max: 6 },
        ],
        target: 5,
        mode: "average",
      }, // 1/6
    ]);
    assert.equal(joint.ok, true);
    if (!joint.ok) return;
    assert.ok(Math.abs(joint.hitProb - 0.25 / 6) < 1e-7);
    assert.equal(joint.expectedDivines, 24);
  });

  it("Gate 1: refuses Corrupted, Sanctified, and Mirrored items", () => {
    for (const flag of ["Corrupted", "Sanctified", "Mirrored"]) {
      const res = evaluateItemDivineEv(
        [
          "Rarity: Unique",
          "Ingenuity",
          "Utility Belt",
          "--------",
          "65(40-80)% increased bonuses gained from Equipped Rings",
          "--------",
          flag,
        ].join("\n"),
      );
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.equal(res.gateCode, "immutable_item");
      assert.ok(res.message.includes(flag));
    }
  });

  it("Gate 2: strips Unscalable lines cleanly and refuses when only Unscalable lines exist", () => {
    const mixed = evaluateItemDivineEv(
      [
        "Rarity: Unique",
        "Sample Ring",
        "Ruby Ring",
        "--------",
        "+1 to Maximum Frenzy Charges — Unscalable Value",
        "32(25-40)% increased Elemental Damage",
      ].join("\n"),
    );
    assert.equal(mixed.ok, true);
    if (!mixed.ok) return;
    assert.equal(mixed.scalableModCount, 1);
    assert.equal(mixed.excludedUnscalableLines.length, 1);
    assert.equal(mixed.mods[0]?.expectedValue, 32.5);
    assert.equal(mixed.mods[0]?.currentValue, 32);

    const onlyUnscalable = evaluateItemDivineEv(
      [
        "Rarity: Unique",
        "Fixed Ring",
        "Ruby Ring",
        "--------",
        "+1 to Level of all Skill Gems — Unscalable Value",
      ].join("\n"),
    );
    assert.equal(onlyUnscalable.ok, false);
    if (onlyUnscalable.ok) return;
    assert.equal(onlyUnscalable.gateCode, "no_scalable_mods");
  });

  it("Gate 2: skips {implicit}, {rune}, and rangeless {enchant} via rawLine and sideHint without tripping Gate 3", () => {
    const res = evaluateItemDivineEv(
      [
        "Rarity: Rare",
        "Aether Band",
        "Ruby Ring",
        "--------",
        "Item Level: 82",
        "--------",
        "{enchant}Allocates Spaghettification",
        "{implicit}+25(20-30)% to Fire Resistance",
        "{rune}+12% to Cold Resistance",
        '{ Implicit Modifier "Ruby" }',
        "+22(20-30)% to Fire Resistance",
        '{ Prefix Modifier "Vigorous" (Tier: 1) }',
        "+105(100-119) to Maximum Life",
      ].join("\n"),
    );
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.scalableModCount, 1);
    assert.ok(res.mods[0]?.lineText.includes("Maximum Life"));
    assert.equal(res.mods[0]?.expectedValue, 109.5);
  });

  it("scales decimal-step ranges (0.3(0.2-0.4)%, 1.4(1.0-2.0)%) onto exact integer grids and rejects >2 decimal places", () => {
    const dec = evaluateItemDivineEv(
      [
        "Rarity: Unique",
        "Precision Jewel",
        "Diamond",
        "--------",
        "0.3(0.2-0.4)% of Physical Attack Damage Leeched as Life",
        "1.4(1.0-2.0)% to Critical Hit Chance",
      ].join("\n"),
    );
    assert.equal(dec.ok, true);
    if (!dec.ok) return;
    assert.equal(dec.scalableModCount, 2);

    // 0.3(0.2-0.4) -> integer grid {2, 3, 4} / 10: EV = 0.3, P(>=0.4) = 1/3, P(>=0.3) = 2/3
    const m0 = dec.mods[0];
    assert.ok(m0 !== undefined);
    assert.deepEqual(m0.ranges, [{ min: 0.2, max: 0.4 }]);
    assert.equal(m0.expectedValue, 0.3);
    assert.equal(m0.currentValue, 0.3);
    assert.ok(m0.probBeatCurrent !== null && Math.abs(m0.probBeatCurrent - 1 / 3) < 1e-7);
    assert.ok(m0.probAtLeastCurrent !== null && Math.abs(m0.probAtLeastCurrent - 2 / 3) < 1e-7);

    // 1.4(1.0-2.0) -> integer grid {10..20} / 10 (11 steps): EV = 1.5, P(>=1.5) = 6/11, P(>=1.4) = 7/11
    const m1 = dec.mods[1];
    assert.ok(m1 !== undefined);
    assert.deepEqual(m1.ranges, [{ min: 1.0, max: 2.0 }]);
    assert.equal(m1.expectedValue, 1.5);
    assert.equal(m1.currentValue, 1.4);
    assert.ok(m1.probBeatCurrent !== null && Math.abs(m1.probBeatCurrent - 6 / 11) < 1e-7);
    assert.ok(m1.probAtLeastCurrent !== null && Math.abs(m1.probAtLeastCurrent - 7 / 11) < 1e-7);

    // >2 decimal places refused cleanly
    const tooFine = evaluateItemDivineEv(
      [
        "Rarity: Unique",
        "Fine Jewel",
        "Diamond",
        "--------",
        "0.125(0.100-0.200)% increased Effect",
      ].join("\n"),
    );
    assert.equal(tooFine.ok, false);
    if (!tooFine.ok) {
      assert.equal(tooFine.gateCode, "invalid_numeric_input");
    }
  });

  it("Gate 3: refuses merged/plain Ctrl+C Rare lines and prompts Ctrl+Alt+C", () => {
    const plainCtrlC = evaluateItemDivineEv(
      [
        "Rarity: Rare",
        "Doom Edge",
        "Warmonger Bow",
        "--------",
        "Item Level: 82",
        "--------",
        "185% increased Physical Damage",
        "+240 to Accuracy Rating",
      ].join("\n"),
    );
    assert.equal(plainCtrlC.ok, false);
    if (plainCtrlC.ok) return;
    assert.equal(plainCtrlC.gateCode, "merged_mod_line_requires_ctrl_alt_c");
    assert.ok(plainCtrlC.message.includes("Ctrl+Alt+C"));

    // Out-of-bounds current value (classic merged hybrid Phys + Pure Phys) also refused
    const mergedRange = evaluateItemDivineEv(
      [
        "Rarity: Rare",
        "Doom Edge",
        "Warmonger Bow",
        "--------",
        "Item Level: 82",
        "--------",
        '{ Prefix Modifier "Merciless" (Tier: 1) }',
        "220(155-169)% increased Physical Damage",
      ].join("\n"),
    );
    assert.equal(mergedRange.ok, false);
    if (mergedRange.ok) return;
    assert.equal(mergedRange.gateCode, "merged_mod_line_requires_ctrl_alt_c");

    // Clean Ctrl+Alt+C Rare passes cleanly
    const cleanCtrlAltC = evaluateItemDivineEv(
      [
        "Rarity: Rare",
        "Doom Edge",
        "Warmonger Bow",
        "--------",
        "Item Level: 82",
        "--------",
        '{ Prefix Modifier "Merciless" (Tier: 1) }',
        "160(155-169)% increased Physical Damage",
        '{ Prefix Modifier "Flaring" (Tier: 1) }',
        "Adds 30(25-35) to 55(50-60) Physical Damage",
      ].join("\n"),
      {
        targets: [
          { ranges: [{ min: 155, max: 169 }], target: 165 }, // 5/15 = 1/3
        ],
        divinePriceEx: 100,
      },
    );
    assert.equal(cleanCtrlAltC.ok, true);
    if (!cleanCtrlAltC.ok) return;
    assert.equal(cleanCtrlAltC.scalableModCount, 2);
    assert.equal(cleanCtrlAltC.mods[1]?.mode, "dual_avg");
    assert.equal(cleanCtrlAltC.mods[1]?.expectedValue, 42.5);
    assert.equal(cleanCtrlAltC.expectedDivines, 3);
    assert.equal(cleanCtrlAltC.expectedCostEx, 300);
  });

  it("Gate 4: refuses Unique items without (lo-hi) roll ranges", () => {
    const res = evaluateItemDivineEv(
      [
        "Rarity: Unique",
        "Ingenuity",
        "Utility Belt",
        "--------",
        "65% increased bonuses gained from Equipped Rings",
      ].join("\n"),
    );
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.gateCode, "unique_missing_ranges");
  });

  it("Gate 5 & Gate 6: enforces convolution state-space cap and rejects NaN/Inf/inverted bounds", () => {
    const exploded = convolveDiscreteUniformRanges([
      { min: 1, max: 19_000 },
      { min: 1, max: 19_000 },
      { min: 1, max: 19_000 },
    ]);
    assert.equal(exploded.ok, false);
    if (!exploded.ok) {
      assert.equal(exploded.gateCode, "state_space_limit_exceeded");
      assert.ok(exploded.message.includes(String(MAX_DIVINE_CONVOLUTION_STATES)));
    }

    const nanRes = computeDivineRollHitProb([
      { ranges: [{ min: 1, max: 10 }], target: Number.NaN },
    ]);
    assert.equal(nanRes.ok, false);
    if (!nanRes.ok) assert.equal(nanRes.gateCode, "invalid_numeric_input");

    const invertedRes = computeDivineRollHitProb([{ ranges: [{ min: 20, max: 10 }], target: 15 }]);
    assert.equal(invertedRes.ok, false);
    if (!invertedRes.ok) assert.equal(invertedRes.gateCode, "invalid_numeric_input");

    const infRes = computeDivineRollHitProb([
      { ranges: [{ min: 1, max: Number.POSITIVE_INFINITY }], target: 5 },
    ]);
    assert.equal(infRes.ok, false);
    if (!infRes.ok) assert.equal(infRes.gateCode, "invalid_numeric_input");
  });
});

describe("pool/outcomes sensitivityRange (+/-25% log-odds strictly for empirical_estimate)", () => {
  const base: BaseItemEntry = {
    id: "RubyRing",
    name: "Ruby Ring",
    itemClass: "Rings",
    poe2dbSlug: "Rings",
    dropLevel: 1,
    itemCategory: "equipment",
    maxPrefixes: 3,
    maxSuffixes: 3,
    tags: ["ring"],
    implicits: [],
    hasMeasuredWeights: true,
  };

  function makeFakeEngine(confidence: "verified_community" | "empirical_estimate"): ModPoolEngine {
    const rawMods = [
      {
        mod_id: "Life1",
        name: "Healthy",
        level: 1,
        gen_type_id: 1,
        families: ["IncreasedLife"],
        tags: ["life"],
        drop_chance: 1000,
        boss_tag: null,
        is_alloy: false,
        removes_mod: false,
        stat_text: "+50 to Maximum Life",
      },
      {
        mod_id: "Mana1",
        name: "Beryl",
        level: 1,
        gen_type_id: 1,
        families: ["IncreasedMana"],
        tags: ["mana"],
        drop_chance: 1000,
        boss_tag: null,
        is_alloy: false,
        removes_mod: false,
        stat_text: "+50 to Maximum Mana",
      },
    ];
    const overridesMap =
      confidence === "empirical_estimate"
        ? {
            Life1: { weight: 1000, confidence: "empirical_estimate" },
            Mana1: { weight: 1000, confidence: "empirical_estimate" },
          }
        : {};
    const catalog: CraftingDataCatalog = {
      modsView: {
        patch: "1.0.0",
        classes: {
          Rings: {
            has_measured_normal_weights: true,
            pools: {
              normal: rawMods,
              desecrated: [],
              essence: [],
              perfect_essence: [],
              liquid: [],
            },
          },
        },
      },
      overrides: {
        patch: "1.0.0",
        defaults: {
          desecrated_unomen_weight: 500,
          unmeasured_normal_pool_weight: 1000,
        },
        removed_levers_in_patch: [],
        dormant_poe1_currencies_blacklist: [],
        mod_weight_overrides: overridesMap,
      },
    };
    return new ModPoolEngine(catalog);
  }

  it("computes bounded monotone log-odds sensitivity intervals", () => {
    assert.deepEqual(computeEmpiricalSensitivityRange(0), [0, 0]);
    assert.deepEqual(computeEmpiricalSensitivityRange(1), [1, 1]);
    assert.deepEqual(computeEmpiricalSensitivityRange(Number.NaN), [0, 0]);

    const [lo, hi] = computeEmpiricalSensitivityRange(0.5);
    assert.ok(lo > 0.43 && lo < 0.45);
    assert.ok(hi > 0.55 && hi < 0.57);
    assert.ok(Math.abs(lo + hi - 1) < 1e-6);
  });

  it("attaches sensitivityRange ONLY to empirical_estimate and NEVER to verified_community", () => {
    const engine = makeFakeEngine("verified_community");
    const verifiedState = createCraftingState(base, 82, { rarity: "RARE", quality: 0 });
    const verifiedReport = computeNextStepOutcomes(engine, verifiedState, {
      leverName: "Exalted Orb",
    });
    assert.equal(verifiedReport.weightConfidence, "verified_community");
    for (const o of verifiedReport.outcomes) {
      assert.equal(o.sensitivityRange, undefined);
      assert.equal(Object.hasOwn(o, "sensitivityRange"), false);
    }

    // Catalysing Exaltation with quality=0 boosts nothing -> remains verified_community (no sensitivityRange).
    const catZeroReport = computeNextStepOutcomes(engine, verifiedState, {
      leverName: "Exalted Orb",
      omens: ["Omen of Catalysing Exaltation"],
    });
    assert.equal(catZeroReport.weightConfidence, "verified_community");
    for (const o of catZeroReport.outcomes) {
      assert.equal(o.sensitivityRange, undefined);
    }

    // Catalysing Exaltation with quality=20 uses empirical weight scalar -> empirical_estimate + sensitivityRange.
    const empiricalState = createCraftingState(base, 82, {
      rarity: "RARE",
      quality: 20,
      catalystTag: "life",
    });
    const empiricalReport = computeNextStepOutcomes(engine, empiricalState, {
      leverName: "Exalted Orb",
      omens: ["Omen of Catalysing Exaltation"],
    });
    assert.equal(empiricalReport.weightConfidence, "empirical_estimate");
    assert.equal(empiricalReport.outcomes.length, 2);
    for (const o of empiricalReport.outcomes) {
      assert.ok(o.sensitivityRange !== undefined);
      const [lo, hi] = o.sensitivityRange;
      assert.ok(lo < o.probability && o.probability < hi);
    }
  });
});
