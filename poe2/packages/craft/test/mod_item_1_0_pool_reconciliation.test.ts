// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CraftMdpSolver,
  CraftSspV2Solver,
  createCraftingState,
  inspectBasePool,
  inspectItemText,
  PriceBook,
} from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoE2 1.0 ModItem.lua reconciled affix pools across caster gear, sceptres, gloves, and boots", () => {
  const engine = loadRealEngine();

  it("reconciles Bone Wand spell skill levels to Prefix (+3 cap), refreshes Cast Speed T1 to (28-30)%, and refuses unmeasured odds in plan-v2", () => {
    const wandNormal = engine.getModTiers("Wands", "normal");

    // Old 0.x +4 Suffix and old increased Spell Damage Prefixes are retired
    assert.equal(
      wandNormal.some((m) => m.modId === "GlobalSpellGemsLevelWeapon4"),
      false,
    );
    assert.equal(
      wandNormal.some((m) => m.modId.startsWith("SpellDamageOnWeapon")),
      false,
    );

    // 1.0 +1..+3 Spell Skills are Prefix with honest weight=0 (unmeasured)
    const spellGemMods = wandNormal.filter((m) => m.statText.includes("Level of all Spell Skills"));
    assert.equal(spellGemMods.length, 3);
    assert.equal(
      spellGemMods.every((m) => m.affixSide === "prefix" && m.weight === 0),
      true,
    );
    assert.equal(
      spellGemMods.some((m) => m.modId === "GlobalSpellGemsLevelWeaponPrefix3"),
      true,
    );

    // T1 Cast Speed refreshed to PoE2 1.0 (28-30)% while retaining measured weight
    const castT1 = wandNormal.find((m) => m.modId === "IncreasedCastSpeed7");
    assert.ok(castT1 !== undefined);
    assert.equal(castT1.affixSide, "suffix");
    assert.equal(castT1.statText, "(28-30)% increased Cast Speed");
    assert.ok(castT1.weight > 1);

    // craft inspect classifies +3 Spell Skills as Prefix on Bone Wand
    const inspected = inspectItemText(
      [
        "Item Class: Wands",
        "Rarity: Rare",
        "Spell Spire",
        "Bone Wand",
        "--------",
        "Item Level: 82",
        "--------",
        "+3 to Level of all Spell Skills",
        "29% increased Cast Speed",
      ].join("\n"),
      engine,
    );
    assert.equal(inspected.prefixes.length, 1);
    assert.equal(inspected.prefixes[0]?.modId, "GlobalSpellGemsLevelWeaponPrefix3");
    assert.equal(inspected.suffixes.length, 1);
    assert.equal(inspected.suffixes[0]?.modId, "IncreasedCastSpeed7");

    // Target resolution & plan-v2 honestly report [UNMEASURED_TARGET_WEIGHT] instead of fabricating odds
    const spellTarget = engine.resolveTarget("Wands", "+3 to Level of all Spell Skills", 82);
    assert.equal(spellTarget.affixSide, "prefix");
    assert.equal(spellTarget.matchingModIds.has("GlobalSpellGemsLevelWeaponPrefix3"), true);

    const solver = new CraftSspV2Solver(engine);
    const plan = solver.planCraftV2(
      "Bone Wand",
      82,
      { mustHave: ["+3 to Level of all Spell Skills", "T1 increased Cast Speed"] },
      { priceBook: PriceBook.build(), nSims: 25, seed: 42 },
    );
    assert.equal(plan.feasible, false);
    assert.ok(
      plan.warnings.some((w) => w.includes("[UNMEASURED_TARGET_WEIGHT]") && w.includes("weight=0")),
      `Expected [UNMEASURED_TARGET_WEIGHT] warning, got: ${JSON.stringify(plan.warnings)}`,
    );

    // v1 MDP planner must refuse to fabricate costs or recommend "craft" for unmeasured targets
    const mdpSolver = new CraftMdpSolver(engine);
    const unmeasuredV1 = mdpSolver.planCraft("Attuned Wand", 82, ["T2 Spell Damage"], {
      priceBook: PriceBook.build(),
      nSims: 40,
      seed: 42,
    });
    assert.equal(unmeasuredV1.recommendation, "unmeasured");
    assert.notEqual(unmeasuredV1.recommendation, "craft");
    assert.equal(unmeasuredV1.weightConfidence, "unmeasured");
    assert.equal(unmeasuredV1.expectedCostEx, null);
    assert.equal(unmeasuredV1.expectedCostDiv, null);
    assert.equal(unmeasuredV1.p50CostEx, null);
    assert.equal(unmeasuredV1.p80CostEx, null);
    assert.equal(unmeasuredV1.p95CostEx, null);
    assert.equal(unmeasuredV1.restartRate, null);
    assert.equal(unmeasuredV1.policySteps.length, 0);
    assert.equal(unmeasuredV1.candidateActions.length, 0);
    assert.equal(unmeasuredV1.buyVsCraft, null);
    assert.ok(
      unmeasuredV1.warnings.some(
        (w) => w.includes("[UNMEASURED_TARGET_WEIGHT]") && w.includes("weight=0"),
      ),
    );

    // Measured Wand target still produces a normal v1 MDP cost estimate and craft recommendation
    const measuredV1 = mdpSolver.planCraft("Attuned Wand", 82, ["T2 Gain Extra Lightning Damage"], {
      priceBook: PriceBook.build(),
      nSims: 40,
      seed: 42,
    });
    assert.equal(measuredV1.recommendation, "craft");
    assert.equal(measuredV1.weightConfidence, "verified_community");
    assert.ok(measuredV1.expectedCostEx !== null && measuredV1.expectedCostEx > 0);
    assert.ok(measuredV1.p50CostEx !== null && measuredV1.p50CostEx > 0);
    assert.ok(measuredV1.policySteps.length > 0);
  });

  it("guards non-NORMAL v1 plans against fresh-base 1e6 sentinel leakage and unmeasured target loss", () => {
    const mdpSolver = new CraftMdpSolver(engine);

    // Scenario 1: Rare 1P/0S Attuned Wand already has unmeasured 55% more Spell Damage;
    // finishing Cast Speed (Suffix) never touches Prefix, so crafting cost is finite,
    // while buyVsCraft must omit the unreachable craft_from_normal (~1,002,855 Ex) sentinel.
    const wand1P0S = inspectItemText(
      [
        "Item Class: Wands",
        "Rarity: Rare",
        "Spell Spire",
        "Attuned Wand",
        "--------",
        "Item Level: 82",
        "--------",
        "55% more Spell Damage",
      ].join("\n"),
      engine,
    ).state;
    const planNextSuffix = mdpSolver.planCraft(
      wand1P0S.base,
      82,
      ["T2 Spell Damage", "T2 Cast Speed"],
      {
        startingState: wand1P0S,
        priceBook: PriceBook.build(),
        buyPriceEx: 100,
        nSims: 200,
        seed: 42,
      },
    );
    assert.ok(
      planNextSuffix.expectedCostEx !== null &&
        planNextSuffix.expectedCostEx > 0 &&
        planNextSuffix.expectedCostEx < 1000,
      `Expected finite suffix-finishing cost, got ${planNextSuffix.expectedCostEx}`,
    );
    assert.equal(planNextSuffix.restartRate, 0);
    assert.ok(planNextSuffix.buyVsCraft !== null);
    assert.equal(
      planNextSuffix.buyVsCraft.options.some((o) => o.strategy === "craft_from_normal"),
      false,
      "Unreachable craft_from_normal sentinel must be omitted from buyVsCraft",
    );
    assert.equal(planNextSuffix.buyVsCraft.savingsVsSecondBestEx, 0);
    assert.ok(
      planNextSuffix.buyVsCraft.options.every((o) => o.totalExpectedEx < 10000),
      `Expected no 1e6 sentinel cost in buyVsCraft options: ${JSON.stringify(planNextSuffix.buyVsCraft)}`,
    );

    // Scenario 2: Rare 3P/1S Attuned Wand has full prefixes (55% more Spell Damage + 2 junk prefixes);
    // adding another Prefix requires Annul/Alloy that risks destroying the unmeasured Spell Damage mod,
    // so v1 planner must return recommendation="unmeasured" with all null costs and retain warning.
    const wand3P1S = inspectItemText(
      [
        "Item Class: Wands",
        "Rarity: Rare",
        "Full Prefix Wand",
        "Attuned Wand",
        "--------",
        "Item Level: 82",
        "--------",
        "55% more Spell Damage",
        "Gain 25% of Damage as Extra Lightning Damage",
        "+100 to maximum Mana",
        "20% increased Cast Speed",
      ].join("\n"),
      engine,
    ).state;
    for (const secondTarget of ["T2 Gain Extra Fire Damage", "T1 Gain Extra Fire Damage"]) {
      const planFullPrefix = mdpSolver.planCraft(
        wand3P1S.base,
        82,
        ["T2 Spell Damage", secondTarget],
        {
          startingState: wand3P1S,
          priceBook: PriceBook.build(),
          buyPriceEx: 100,
          nSims: 200,
          seed: 42,
        },
      );
      assert.equal(planFullPrefix.recommendation, "unmeasured", secondTarget);
      assert.equal(planFullPrefix.weightConfidence, "unmeasured", secondTarget);
      assert.equal(planFullPrefix.expectedCostEx, null, secondTarget);
      assert.equal(planFullPrefix.expectedCostDiv, null, secondTarget);
      assert.equal(planFullPrefix.p50CostEx, null, secondTarget);
      assert.equal(planFullPrefix.p80CostEx, null, secondTarget);
      assert.equal(planFullPrefix.p95CostEx, null, secondTarget);
      assert.equal(planFullPrefix.restartRate, null, secondTarget);
      assert.equal(planFullPrefix.buyVsCraft, null, secondTarget);
      assert.ok(
        planFullPrefix.warnings.some((w) => w.includes("[UNMEASURED_TARGET_WEIGHT]")),
        secondTarget,
      );
    }
  });

  it("reconciles Staves, Foci, Sceptres, Gloves (Massive Mitts), and Boots T1 Life to PoE2 1.0 ModItem.lua truth", () => {
    // Staves: +1..+4 all Spell Skills as Prefix, no retired SpellDamageOnTwoHandWeapon
    const stavesNormal = engine.getModTiers("Staves", "normal");
    const staffSpellLevels = stavesNormal.filter((m) =>
      m.statText.includes("Level of all Spell Skills"),
    );
    assert.equal(staffSpellLevels.length, 4);
    assert.equal(
      staffSpellLevels.every((m) => m.affixSide === "prefix"),
      true,
    );
    assert.equal(
      stavesNormal.some((m) => m.modId.startsWith("SpellDamageOnTwoHandWeapon")),
      false,
    );

    // Foci: +1 all Spell Skills as Prefix, no retired SpellDamageOnWeapon
    const fociNormal = engine.getModTiers("Foci", "normal");
    const fociSpellLevels = fociNormal.filter((m) =>
      m.statText.includes("Level of all Spell Skills"),
    );
    assert.equal(fociSpellLevels.length, 1);
    assert.equal(fociSpellLevels[0]?.modId, "GlobalSpellGemsLevelFociPrefix1");
    assert.equal(fociSpellLevels[0]?.affixSide, "prefix");
    assert.equal(
      fociNormal.some((m) => m.modId.startsWith("SpellDamageOnWeapon")),
      false,
    );

    // Sceptres: +1..+4 Minion Skills moved from Suffix to Prefix
    const sceptreNormal = engine.getModTiers("Sceptres", "normal");
    const minionLevels = sceptreNormal.filter((m) =>
      m.statText.includes("Level of all Minion Skills"),
    );
    assert.equal(minionLevels.length, 4);
    assert.equal(
      minionLevels.every((m) => m.affixSide === "prefix" && m.weight === 0),
      true,
    );
    assert.equal(
      sceptreNormal.some((m) => m.modId === "GlobalMinionSpellSkillGemLevelWeapon1"),
      false,
    );

    // Gloves (Massive Mitts): Critical Damage Bonus retired; 1.0 Critical Hit Chance present as Suffix with honest unmeasured guard
    const mittsPool = inspectBasePool("Massive Mitts", engine, { ilvl: 82 });
    assert.equal(mittsPool.baseSlug, "Gloves_str");
    const glovesNormal = engine.getModTiers("Gloves_str", "normal");
    assert.equal(
      glovesNormal.some((m) => m.modId.startsWith("CriticalMultiplier")),
      false,
    );
    const glovesCrit = glovesNormal.filter((m) => m.modId.startsWith("CriticalStrikeChance"));
    assert.equal(glovesCrit.length, 5);
    assert.equal(
      glovesCrit.every((m) => m.affixSide === "suffix" && m.weight === 0),
      true,
    );
    const glovesCritTarget = engine.resolveTarget(
      "Gloves_str",
      "T1 increased Critical Hit Chance",
      82,
    );
    const glovesRare = createCraftingState(engine.resolveBase("Massive Mitts"), 82, {
      rarity: "RARE",
    });
    const exaltCrit = engine.evaluateAction(
      glovesRare,
      glovesCritTarget.matchingModIds,
      "Exalted Orb",
    );
    assert.equal(exaltCrit.hitProbability, 0);
    assert.equal(exaltCrit.weightConfidence, "unmeasured");

    // Boots (all 6 armor variants, including formerly null-mod_id Boots_str_int): T1 Life refreshed to +(140-159)
    for (const bootSlug of [
      "Boots_str",
      "Boots_dex",
      "Boots_int",
      "Boots_str_dex",
      "Boots_str_int",
      "Boots_dex_int",
    ]) {
      const lifeT1 = engine
        .getModTiers(bootSlug, "normal")
        .find((m) => m.familyId === "IncreasedLife" && m.displayTier === 1);
      assert.ok(lifeT1 !== undefined, `Missing T1 Life on ${bootSlug}`);
      assert.equal(lifeT1.modId, "IncreasedLife9", `${bootSlug} T1 Life modId`);
      assert.equal(
        lifeT1.statText,
        "+(140-159) to maximum Life",
        `${bootSlug} T1 Life should reflect PoE2 1.0 +(140-159)`,
      );
      assert.ok(lifeT1.weight > 1, `${bootSlug} T1 Life should preserve measured weight`);
    }
  });
});
