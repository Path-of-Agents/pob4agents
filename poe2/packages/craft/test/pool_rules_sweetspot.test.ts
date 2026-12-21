// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { MAX_ITEM_QUALITY } from "@pob4agents/schema";
import {
  AUGMENT_ORB_FLOORS,
  CHAOS_ORB_FLOORS,
  CRAFT_VERSION_RULES,
  CraftMdpSolver,
  CraftSspV2Solver,
  compareBuyVsCraft,
  computeIlvlSweetspot,
  computeNextStepOutcomes,
  craftingModFromEntry,
  createCraftingState,
  EXALT_ORB_FLOORS,
  exactThreeChoiceUnveilProb,
  filterPoolWithFamilyExemption,
  hasCraftedMod,
  hasDesecratedMod,
  hasFracturedCraftedMod,
  PriceBook,
  parseGggCxSnapshot,
  parsePoeNinjaExchangePayload,
  REGAL_ORB_FLOORS,
  RemovedLeverError,
  resolveBuiltInLever,
  selectBoneTierForIlvl,
  TRANSMUTE_ORB_FLOORS,
  withFracturedMod,
  Xorshift64Star,
} from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoE2 0.5.5+ Crafting Rules, Odds, PriceBook & #17 Sweetspot", () => {
  const engine = loadRealEngine();

  // =========================================================================
  // 0.5.0+ Single Crafted Mod Cap & Fractured Crafted Lock + Desecrated Cap
  // =========================================================================
  it("enforces 0.5.0+ max-1 Crafted mod cap even when the Crafted mod is fractured, while Desecrated is independent", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const perfEss = engine.listLevers("perfect_or_corrupted_essence")[0];
    assert.ok(perfEss);

    // Resolve real normal mods on Rings via engine targets
    const ringMods = engine.getModTiers("Rings", "normal");
    const pickFromTarget = (query: string) => {
      const spec = engine.resolveTarget("Rings", query, 82);
      return ringMods.find((m) => spec.matchingModIds.has(m.modId));
    };
    const lifeMod = pickFromTarget("Maximum Life");
    const resMod = pickFromTarget("Fire Resistance");
    const coldMod = pickFromTarget("Cold Resistance");
    const manaMod = pickFromTarget("Maximum Mana");
    assert.ok(lifeMod && resMod && coldMod && manaMod);

    // 1. Fractured Crafted mod preserves isCrafted=true and blocks further Perfect Essence
    const craftedLife = withFracturedMod(craftingModFromEntry(lifeMod, { isCrafted: true }));
    assert.equal(craftedLife.fractured, true);
    assert.equal(craftedLife.isCrafted, true);

    const stateLocked = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [
        craftedLife,
        craftingModFromEntry(resMod),
        craftingModFromEntry(coldMod),
        craftingModFromEntry(manaMod),
      ],
    });
    assert.equal(hasCraftedMod(stateLocked), true);
    assert.equal(hasFracturedCraftedMod(stateLocked), true);
    assert.equal(hasDesecratedMod(stateLocked), false);

    // Pick a perfect essence that applies to Rings
    const ringPerfEss = engine
      .listLevers("perfect_or_corrupted_essence")
      .find((lv) => lv.forcedMods.Rings !== undefined && lv.name !== "Essence of the Abyss");
    assert.ok(ringPerfEss);
    const forcedId = ringPerfEss.forcedMods.Rings;
    assert.ok(forcedId);

    const evBlocked = engine.evaluateAction(stateLocked, new Set([forcedId]), ringPerfEss.name);
    assert.equal(evBlocked.hitProbability, 0);
    assert.match(evBlocked.notes, /0\.5\.0\+|Crafted/);

    // 2. Desecrated slot is independent of Crafted slot: Bone still works on stateLocked (with open slot)!
    const stateOpen = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [craftedLife, craftingModFromEntry(resMod)],
    });
    const desMods = engine.getModTiers("Rings", "desecrated");
    assert.ok(desMods.length > 0);
    const desIds = new Set(desMods.map((m) => m.modId));
    const evBone = engine.evaluateAction(stateOpen, desIds, "Ancient Collarbone");
    assert.ok(
      evBone.hitProbability > 0,
      "Desecrated bone should remain legal when Crafted slot is occupied",
    );
  });

  // =========================================================================
  // Hard-blocked removed levers (PoE1 / 0.4 / 0.5)
  // =========================================================================
  it("hard-blocks removed PoE1/0.4/0.5 levers in EN and CN", () => {
    const blocked = [
      "Orb of Scouring",
      "Orb of Alteration",
      "Omen of Homogenising Exaltation",
      "Omen of Homogenising Coronation",
      "Omen of Recombination",
      "Recombinator",
      "重铸石",
      "重组器",
    ];
    for (const name of blocked) {
      assert.throws(
        () => engine.resolveLever(name),
        RemovedLeverError,
        `Expected RemovedLeverError for ${name}`,
      );
    }
    // An unknown lever, Object.prototype names included, is invalid input (exit 1), not a crash.
    for (const name of ["constructor", "__proto__", "toString", "Orb of Nothing"]) {
      assert.throws(
        () => engine.resolveLever(name),
        (err: unknown) =>
          err instanceof AppError && err.code === "POE2-INVALID-ARGS" && err.exitCode === 1,
        name,
      );
    }
    // A lever the plan solver names itself is a data fault when unusable, not invalid input.
    for (const name of ["Orb of Nothing", "Recombinator"]) {
      assert.throws(
        () => resolveBuiltInLever(engine, name),
        (err: unknown) => err instanceof Error && !(err instanceof AppError),
        name,
      );
    }
  });

  // =========================================================================
  // Omen of Whittling exact requiredLevel sorting & tied collateral alert
  // =========================================================================
  it("identifies exact lowest requiredLevel target and alerts on 50% tied protected Whittling risk", () => {
    const wand = engine.resolveBase("Attuned Wand");
    const wandNormal = engine.getModTiers("Wands", "normal");
    // Find two distinct-family mods with identical low requiredLevel, plus one higher-level mod
    const byLvl = new Map<number, typeof wandNormal>();
    for (const m of wandNormal) {
      if (m.requiredLevel >= 1 && m.requiredLevel <= 30) {
        const list = byLvl.get(m.requiredLevel) ?? [];
        if (!list.some((x) => x.familyId === m.familyId)) {
          list.push(m);
          byLvl.set(m.requiredLevel, list);
        }
      }
    }
    const tiedEntry = [...byLvl.entries()].find(([, list]) => list.length >= 2);
    assert.ok(
      tiedEntry,
      "Expected at least two distinct families sharing a low requiredLevel on Wands",
    );
    const [lowLvl, tiedMods] = tiedEntry;
    const modA = tiedMods[0];
    const modB = tiedMods[1];
    const highMod = wandNormal.find(
      (m) =>
        m.requiredLevel > lowLvl + 20 &&
        m.familyId !== modA?.familyId &&
        m.familyId !== modB?.familyId,
    );
    assert.ok(modA && modB && highMod);

    const state = createCraftingState(wand, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(modA), craftingModFromEntry(modB), craftingModFromEntry(highMod)],
    });
    const report = engine.analyzeWhittling(state, new Set([modA.modId]));
    assert.equal(report.minRequiredLevel, lowLvl);
    assert.equal(report.isTied, true);
    assert.equal(report.targets.length, 2);
    assert.equal(report.collateralAlert, true);
    assert.ok(Math.abs(report.collateralRisk - 0.5) < 1e-9);
  });

  // =========================================================================
  // Single-step combinatorics across 5 slots, Element Lock, Family Exemption, 3-choice unveil
  // =========================================================================
  it("computes exact single-step odds across 5 slots, Withered Wand element lock, and family exemption", () => {
    const slotCases: ReadonlyArray<readonly [string, string]> = [
      ["Attuned Wand", "Spell Damage"],
      ["Solar Amulet", "Maximum Life"],
      ["Amethyst Ring", "Fire Resistance"],
      ["Vile Robe", "Energy Shield"],
      ["Broadhead Quiver", "Attack Speed"],
    ];
    for (const [baseName, targetQuery] of slotCases) {
      const base = engine.resolveBase(baseName);
      const spec = engine.resolveTarget(base.poe2dbSlug, targetQuery, 82);
      const st = createCraftingState(base, 82, { rarity: "NORMAL" });
      const ev = engine.evaluateAction(st, spec.matchingModIds, "Orb of Transmutation");
      assert.ok(ev.eligiblePoolWeight > 0);
      assert.ok(ev.targetWeight > 0);
      const expectedP = ev.targetWeight / ev.eligiblePoolWeight;
      assert.ok(Math.abs(ev.hitProbability - expectedP) < 1e-6);

      const outcomes = computeNextStepOutcomes(engine, st, {
        leverName: "Orb of Transmutation",
        omens: [],
      });
      assert.ok(Math.abs(outcomes.probabilitySum - 1.0) < 1e-6);
    }

    // Withered Wand dynamic element lock: excludes fire/cold/lightning/physical spell mods
    const withered = engine.resolveBase("Withered Wand");
    const witheredState = createCraftingState(withered, 82, { rarity: "MAGIC" });
    const witheredPool = engine.eligiblePool(witheredState, { targetRarity: "RARE" });
    const hasFireSpell = witheredPool.some(
      ([m]) =>
        (m.modTags.includes("caster") || m.statText.includes("Spell")) &&
        m.modTags.includes("fire"),
    );
    assert.equal(hasFireSpell, false, "Withered Wand must block fire spell mods");

    // GGG/CoE2 family lower-tier exemption: a family whose max req_lvl < floor keeps its highest tier!
    const wandNormal = engine.getModTiers("Wands", "normal");
    const maxByFam = new Map<string, number>();
    for (const m of wandNormal) {
      if (m.requiredLevel <= 82) {
        maxByFam.set(m.familyId, Math.max(maxByFam.get(m.familyId) ?? 0, m.requiredLevel));
      }
    }
    const lowCapFam = [...maxByFam.entries()].find(([, lvl]) => lvl > 0 && lvl < 70);
    assert.ok(lowCapFam, "Expected a wand family whose max requiredLevel < 70");
    const filtered70 = filterPoolWithFamilyExemption(wandNormal, 82, 70);
    const survivors = filtered70.filter((m) => m.familyId === lowCapFam[0]);
    assert.ok(
      survivors.length >= 1,
      "Family lower-tier exemption must preserve top tier of sub-floor family",
    );
    assert.ok(survivors.every((m) => m.requiredLevel === lowCapFam[1]));

    // Exact 3-choice without-replacement unveil probability vs brute-force enumeration
    const toyPool = wandNormal.slice(0, 6).map((m, i) => [m, (i + 1) * 100] as const);
    const desired = new Set([toyPool[0]?.[0].modId ?? "", toyPool[3]?.[0].modId ?? ""]);
    const analytic = exactThreeChoiceUnveilProb(toyPool, desired);
    let bruteHit = 0;
    let bruteTot = 0;
    for (let i = 0; i < toyPool.length; i += 1) {
      const wi = toyPool[i]?.[1] ?? 0;
      for (let j = 0; j < toyPool.length; j += 1) {
        if (j === i) continue;
        const wj = toyPool[j]?.[1] ?? 0;
        for (let k = 0; k < toyPool.length; k += 1) {
          if (k === i || k === j) continue;
          const wk = toyPool[k]?.[1] ?? 0;
          const p = (wi / 2100) * (wj / (2100 - wi)) * (wk / (2100 - wi - wj));
          bruteTot += p;
          if (
            desired.has(toyPool[i]?.[0].modId ?? "") ||
            desired.has(toyPool[j]?.[0].modId ?? "") ||
            desired.has(toyPool[k]?.[0].modId ?? "")
          ) {
            bruteHit += p;
          }
        }
      }
    }
    assert.ok(Math.abs(bruteTot - 1.0) < 1e-9);
    assert.ok(Math.abs(analytic - bruteHit) < 1e-9);
  });

  // =========================================================================
  // PriceBook anti-poisoning & #23 Buy-vs-Craft deterministic comparison
  // =========================================================================
  it("enforces PriceBook anti-poisoning floors, tiered monotonicity, exchange parsers, and #23 Buy-vs-Craft", () => {
    const pb = PriceBook.build(
      {
        "Exalted Orb": 1.0,
        "Greater Exalted Orb": 0.5, // violates monotonicity vs Exalted=1.0
        "Omen of Whittling": 2.0, // poisoned thin-volume quote
        "Chaos Orb": -5, // invalid negative quote
      },
      { volumesDiv: { "Omen of Whittling": 0.01 } },
    );
    const ex = engine.resolveLever("Exalted Orb");
    const gEx = engine.resolveLever("Greater Exalted Orb");
    const whittle = engine.resolveLever("Omen of Whittling");
    assert.ok((pb.priceOf(gEx) ?? 0) >= (pb.priceOf(ex) ?? 0));
    assert.ok(
      (pb.priceOf(whittle) ?? 0) >= 50.0,
      "Thin-volume Omen of Whittling must clamp to >= 50 Ex floor",
    );
    assert.ok(pb.warnings.length >= 2);

    const cx = parseGggCxSnapshot(
      {
        markets: [
          {
            league: "Dawn",
            market_id: "divine|exalted",
            lowest_ratio: { divine: 1, exalted: 400 },
            volume_traded: { divine: 120, exalted: 48000 },
          },
          {
            league: "Dawn",
            market_id: "chaos|exalted",
            lowest_ratio: { chaos: 1, exalted: 14 },
            volume_traded: { chaos: 500, exalted: 7000 },
          },
        ],
      },
      "Dawn",
    );
    assert.equal(cx.pricesEx.divine_orb, 400);
    assert.equal(cx.pricesEx.chaos_orb, 14);

    const ninja = parsePoeNinjaExchangePayload({
      core: { rates: { exalted: 420 } },
      items: [{ id: "annul", name: "Orb of Annulment" }],
      lines: [{ id: "annul", primaryValue: 0.05, volumePrimaryValue: 30 }],
    });
    assert.ok(Math.abs((ninja.pricesEx.orb_of_annulment ?? 0) - 21) < 1e-6);

    // #23 Buy-vs-Craft: all 3 deterministic verdicts
    const vBuy = compareBuyVsCraft({
      normalBaseCostEx: 2,
      normalCraftExpectedCostEx: 900,
      finishedBuyoutEx: 450,
      fracturedBaseBuyoutEx: 300,
      fracturedCraftExpectedCostEx: 350,
    });
    assert.equal(vBuy.recommendation, "buy_finished");
    assert.equal(vBuy.bestExpectedEx, 450);

    const vFrac = compareBuyVsCraft({
      normalBaseCostEx: 2,
      normalCraftExpectedCostEx: 1100,
      finishedBuyoutEx: 900,
      fracturedBaseBuyoutEx: 250,
      fracturedCraftExpectedCostEx: 300,
    });
    assert.equal(vFrac.recommendation, "craft_from_fractured");
    assert.equal(vFrac.bestExpectedEx, 550);

    const vNorm = compareBuyVsCraft({
      normalBaseCostEx: 2,
      normalCraftExpectedCostEx: 280,
      finishedBuyoutEx: 600,
    });
    assert.equal(vNorm.recommendation, "craft_from_normal");
  });

  // =========================================================================
  // #17 `craft sweetspot`: legal-low-ilvl pool locking solver
  // =========================================================================
  it("#17 computeIlvlSweetspot finds optimal ilvl window blocking higher-ilvl dilution mods + 3-to-1 reforge note", () => {
    const report = computeIlvlSweetspot(engine, "Amethyst Ring", ["T3 Maximum Life"], {
      baselineIlvl: 84,
    });
    assert.equal(report.baseType, "Amethyst Ring");
    assert.ok(report.minLegalIlvl < report.baselineIlvl);
    assert.ok(report.optimalMinIlvl >= report.minLegalIlvl);
    assert.ok(report.optimalMaxIlvl >= report.optimalMinIlvl);
    assert.ok(report.optimalMaxIlvl < report.baselineIlvl);
    assert.ok(report.weightSavedVsBaseline > 0);
    assert.ok(report.optimalCombinedHitProb > report.baselineCombinedHitProb);
    assert.ok(report.blockedDilutionMods.length > 0);
    assert.ok(report.blockedDilutionMods.every((m) => m.requiredLevel > report.optimalMaxIlvl));
    assert.match(report.reforgeNote, /3\s*合\s*1|3-to-1/);
    assert.match(report.reforgeNote, /min\(ilvl/);
  });

  it("samples deterministic crafting transitions (Transmute -> Augment -> Regal -> Exalt -> Fracture)", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const rngA = Xorshift64Star.fromSeed(12345);
    const rngB = Xorshift64Star.fromSeed(12345);
    const desired = new Set<string>();

    const runSeq = (rng: Xorshift64Star) => {
      let s = createCraftingState(ring, 82, { rarity: "NORMAL" });
      s = engine.sampleTransition(s, "Orb of Transmutation", [], desired, rng);
      s = engine.sampleTransition(s, "Orb of Augmentation", [], desired, rng);
      s = engine.sampleTransition(s, "Regal Orb", [], desired, rng);
      s = engine.sampleTransition(s, "Exalted Orb", [], desired, rng);
      s = engine.sampleTransition(s, "Fracturing Orb", [], desired, rng);
      return s;
    };

    const outA = runSeq(rngA);
    const outB = runSeq(rngB);
    assert.equal(outA.rarity, "RARE");
    assert.equal(outA.mods.length, 4);
    assert.equal(
      outA.mods.filter((m) => m.fractured).length,
      1,
      "Fracturing Orb must lock exactly 1 of 4 mods",
    );
    assert.deepEqual(
      outA.mods.map((m) => [m.modId, m.fractured]),
      outB.mods.map((m) => [m.modId, m.fractured]),
    );
  });

  it("centralizes currency ilvl floors, mod caps, and disabled legacy currencies in version_rules.ts", () => {
    assert.deepEqual(TRANSMUTE_ORB_FLOORS, [
      ["Orb of Transmutation", 1],
      ["Greater Orb of Transmutation", 44],
      ["Perfect Orb of Transmutation", 70],
    ]);
    assert.deepEqual(AUGMENT_ORB_FLOORS, [
      ["Orb of Augmentation", 1],
      ["Greater Orb of Augmentation", 44],
      ["Perfect Orb of Augmentation", 70],
    ]);
    assert.deepEqual(REGAL_ORB_FLOORS, [
      ["Regal Orb", 1],
      ["Greater Regal Orb", 35],
      ["Perfect Regal Orb", 50],
    ]);
    assert.deepEqual(EXALT_ORB_FLOORS, [
      ["Exalted Orb", 1],
      ["Greater Exalted Orb", 35],
      ["Perfect Exalted Orb", 50],
    ]);
    assert.deepEqual(CHAOS_ORB_FLOORS, [
      ["Chaos Orb", 1],
      ["Greater Chaos Orb", 35],
      ["Perfect Chaos Orb", 50],
    ]);
    assert.equal(CRAFT_VERSION_RULES.patch, "1.0.0");
    assert.equal(CRAFT_VERSION_RULES.rulesPatch, "1.0.0");
    assert.equal(CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted, 1);
    assert.equal(CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated, 1);
    assert.equal(CRAFT_VERSION_RULES.singleItemModCaps.fractureMinMods, 4);
    assert.equal(CRAFT_VERSION_RULES.singleItemModCaps.fractureMinFracturableMods, 4);
    assert.equal(CRAFT_VERSION_RULES.singleItemModCaps.desecratedFracturable, false);
    assert.equal(CRAFT_VERSION_RULES.itemQualityCaps.onItemHardCap, MAX_ITEM_QUALITY);
    assert.equal(CRAFT_VERSION_RULES.itemQualityCaps.previousHardCap, 40);
    assert.equal(CRAFT_VERSION_RULES.itemQualityCaps.breachEssenceFracturedMaxQualityBonus, 20);
    assert.equal(CRAFT_VERSION_RULES.patch10Notes.benchNameEn, "Forgemaster's Bench");
    assert.equal(CRAFT_VERSION_RULES.patch10Notes.benchNameZh, "锻造大师工作台");
    assert.equal(CRAFT_VERSION_RULES.boneMaxItemLevels.gnawed, 64);
    assert.deepEqual(selectBoneTierForIlvl(35, "Jawbone"), {
      name: "Preserved Jawbone",
      minModLevelFloor: 1,
    });
    assert.deepEqual(selectBoneTierForIlvl(40, "Jawbone"), {
      name: "Ancient Jawbone",
      minModLevelFloor: 40,
    });
    for (const removedId of [
      "orb_of_scouring",
      "orb_of_alteration",
      "omen_of_homogenising_exaltation",
      "omen_of_homogenising_coronation",
      "omen_of_sinistral_coronation",
      "omen_of_dextral_coronation",
      "omen_of_sinistral_alchemy",
      "omen_of_dextral_alchemy",
      "omen_of_greater_annulment",
      "omen_of_corruption",
      "omen_of_recombination",
      "recombinator",
      "omen_of_chaotic_rarity",
      "omen_of_chaotic_quantity",
      "omen_of_chaotic_monsters",
      "omen_of_chaotic_effectiveness",
    ]) {
      assert.ok(CRAFT_VERSION_RULES.disabledLegacyCurrencies[removedId] !== undefined, removedId);
    }
    assert.equal(engine.resolveLever("Greater Orb of Transmutation").minModLevelFloor, 44);
    assert.equal(engine.resolveLever("Greater Orb of Augmentation").minModLevelFloor, 44);
    assert.equal(engine.resolveLever("Perfect Orb of Transmutation").minModLevelFloor, 70);
    assert.equal(engine.resolveLever("Greater Exalted Orb").minModLevelFloor, 35);
    assert.equal(engine.resolveLever("Perfect Chaos Orb").minModLevelFloor, 50);

    const retiredNames = new Set([
      "Omen of Corruption",
      "Omen of Sinistral Coronation",
      "Omen of Dextral Coronation",
      "Omen of Sinistral Alchemy",
      "Omen of Dextral Alchemy",
      "Omen of Greater Annulment",
    ]);
    for (const name of retiredNames) {
      assert.throws(() => engine.resolveLever(name), RemovedLeverError, name);
    }
    const mdpSolver = new CraftMdpSolver(engine);
    const v2Solver = new CraftSspV2Solver(engine);
    const wandBase = engine.resolveBase("Attuned Wand");
    const wandTargets = [
      engine.resolveTarget("Wands", "T2 Spell Damage", 82),
      engine.resolveTarget("Wands", "T2 Cast Speed", 82),
    ];
    const magicWand = createCraftingState(wandBase, 82, { rarity: "MAGIC", mods: [] });
    const nextActs = mdpSolver.evaluateNextActions(magicWand, wandTargets, PriceBook.build());
    for (const act of nextActs) {
      for (const om of act.omens) {
        assert.equal(
          retiredNames.has(om),
          false,
          `retired omen leaked in evaluateNextActions: ${om}`,
        );
      }
    }
    const v2Plan = v2Solver.planCraftV2(
      "Attuned Wand",
      82,
      { mustHave: ["T2 Spell Damage", "T2 Cast Speed"] },
      { nSims: 60, seed: 42 },
    );
    for (const route of v2Plan.routes) {
      for (const step of route.policySteps) {
        for (const om of step.omens) {
          assert.equal(retiredNames.has(om), false, `retired omen leaked in planCraftV2: ${om}`);
        }
        for (const br of step.missBranches ?? []) {
          for (const retired of retiredNames) {
            assert.equal(
              br.recoveryAction.includes(retired),
              false,
              `retired omen leaked in missBranch: ${br.recoveryAction}`,
            );
          }
        }
      }
    }
  });

  it("enforces PoE2 1.0 Fracturing Orb >= 4 fracturable mods rule excluding Desecrated modifiers", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ringMods = engine.getModTiers("Rings", "normal");
    const pickFromTarget = (query: string) => {
      const spec = engine.resolveTarget("Rings", query, 82);
      return ringMods.find((m) => spec.matchingModIds.has(m.modId));
    };
    const lifeMod = pickFromTarget("Maximum Life");
    const fireMod = pickFromTarget("Fire Resistance");
    const coldMod = pickFromTarget("Cold Resistance");
    const manaMod = pickFromTarget("Maximum Mana");
    const desMod = engine.getModTiers("Rings", "desecrated")[0];
    assert.ok(lifeMod && fireMod && coldMod && manaMod && desMod);

    const desCraftingMod = craftingModFromEntry(desMod, { isDesecrated: true });

    // 3 normal + 1 Desecrated = 4 total mods, but only 3 fracturable -> BLOCKED in 1.0
    const threePlusDes = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeMod),
        craftingModFromEntry(fireMod),
        craftingModFromEntry(coldMod),
        desCraftingMod,
      ],
    });
    const evBlocked = engine.evaluateAction(
      threePlusDes,
      new Set([lifeMod.modId]),
      "Fracturing Orb",
    );
    assert.equal(evBlocked.hitProbability, 0);
    assert.match(evBlocked.notes, /fracturable/i);
    assert.match(evBlocked.notes, /Desecrated/);

    assert.throws(
      () => computeNextStepOutcomes(engine, threePlusDes, { leverName: "Fracturing Orb" }),
      /Desecrated/,
    );

    const sampledBlocked = engine.sampleTransition(
      threePlusDes,
      "Fracturing Orb",
      [],
      new Set([lifeMod.modId]),
      Xorshift64Star.fromSeed(99),
    );
    assert.equal(
      sampledBlocked.mods.some((m) => m.fractured),
      false,
    );

    // 4 normal + 1 Desecrated = 5 total mods, 4 fracturable -> legal, 1/4 hit prob, Desecrated excluded
    const fourPlusDes = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeMod),
        craftingModFromEntry(fireMod),
        craftingModFromEntry(coldMod),
        craftingModFromEntry(manaMod),
        desCraftingMod,
      ],
    });
    const evHitNormal = engine.evaluateAction(
      fourPlusDes,
      new Set([lifeMod.modId]),
      "Fracturing Orb",
    );
    assert.equal(evHitNormal.hitProbability, 0.25);
    assert.equal(evHitNormal.eligiblePoolWeight, 4);
    assert.match(evHitNormal.notes, /1\/4/);

    const evHitDesecrated = engine.evaluateAction(
      fourPlusDes,
      new Set([desMod.modId]),
      "Fracturing Orb",
    );
    assert.equal(evHitDesecrated.hitProbability, 0);

    const fracOutcomes = computeNextStepOutcomes(engine, fourPlusDes, {
      leverName: "Fracturing Orb",
    });
    assert.equal(fracOutcomes.totalPoolWeight, 4);
    assert.equal(
      fracOutcomes.outcomes.some((o) => o.tiers.some((t) => t.modId === desMod.modId)),
      false,
    );

    for (let seed = 1; seed <= 25; seed += 1) {
      const sampled = engine.sampleTransition(
        fourPlusDes,
        "Fracturing Orb",
        [],
        new Set(),
        Xorshift64Star.fromSeed(seed),
      );
      const fractured = sampled.mods.filter((m) => m.fractured);
      assert.equal(fractured.length, 1);
      assert.equal(fractured[0]?.isDesecrated, false);
    }
  });

  it("aligns PoE2 1.0 Flux names, alloys, Essence of the Breach, Liquid Contempt, removed Ritual Omens, and Forgemaster's Bench wording", () => {
    assert.equal(engine.resolveLever("破溃宝珠").name, "Fracturing Orb");
    assert.equal(engine.resolveLever("天界合金").name, "Celestial Alloy");
    assert.equal(engine.resolveLever("迅捷合金").name, "Swift Alloy");
    assert.equal(engine.resolveLever("Swift Allow").name, "Swift Alloy");
    assert.equal(engine.resolveLever("裂隙精华").name, "Essence of the Breach");

    const fluxSampleBase = engine.resolveBase("Amethyst Ring");
    const fluxSampleMod = engine.getModTiers("Rings", "normal")[0];
    assert.ok(fluxSampleMod);
    const fluxSampleRare = createCraftingState(fluxSampleBase, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(fluxSampleMod)],
    });
    for (const [flux, expectedId] of [
      ["Chilling Flux", "chilling_flux"],
      ["Blazing Flux", "blazing_flux"],
      ["Crackling Flux", "crackling_flux"],
      ["Void Flux", "void_flux"],
      ["冰寒溶剂", "chilling_flux"],
      ["炽焰溶剂", "blazing_flux"],
      ["雷霆溶剂", "crackling_flux"],
      ["虚空溶剂", "void_flux"],
    ] as const) {
      const resolvedFlux = engine.resolveLever(flux);
      assert.equal(resolvedFlux.leverId, expectedId, flux);
      assert.equal(resolvedFlux.category, "flux", flux);
      assert.ok(
        resolvedFlux.description.includes("Chilling / Blazing / Crackling / Void Flux") &&
          resolvedFlux.description.includes("1 条随机词缀"),
        flux,
      );
      const fluxEval = engine.evaluateAction(fluxSampleRare, new Set([fluxSampleMod.modId]), flux);
      assert.equal(fluxEval.hitProbability, 0, flux);
      assert.ok(fluxEval.notes.includes("1 条随机词缀"), flux);
    }

    // Mistranslated non-official Solvent names are rejected as plain unknown levers, not Fluxes
    assert.throws(
      () => engine.resolveLever("Frigid Solvent"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Unknown PoE2 crafting lever"),
    );

    // 1.0 removed Ritual Omens are blocked with RemovedLeverError
    for (const removedOmen of [
      "Omen of Chaotic Rarity",
      "Omen of Chaotic Quantity",
      "Omen of Chaotic Monsters",
      "Omen of Chaotic Effectiveness",
    ]) {
      assert.throws(() => engine.resolveLever(removedOmen), RemovedLeverError, removedOmen);
    }

    // Essence of the Breach applies +20% to Maximum Quality as a Fractured Modifier in 1.0
    const ring = engine.resolveBase("Amethyst Ring");
    const ringMod = engine.getModTiers("Rings", "normal")[0];
    assert.ok(ringMod);
    const ringRare = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(ringMod)],
    });
    const breachLever = engine.resolveLever("Essence of the Breach");
    const breachModId = breachLever.forcedMods.Rings;
    assert.ok(breachModId);
    const evBreach = engine.evaluateAction(
      ringRare,
      new Set([breachModId]),
      "Essence of the Breach",
    );
    assert.match(evBreach.notes, /Essence of the Breach.*Fractured Modifier/);
    const sampledBreach = engine.sampleTransition(
      ringRare,
      "Essence of the Breach",
      [],
      new Set([breachModId]),
      Xorshift64Star.fromSeed(7),
    );
    const breachApplied = sampledBreach.mods.find((m) => m.modId === breachModId);
    assert.ok(breachApplied !== undefined);
    assert.equal(breachApplied.fractured, true);
    assert.equal(breachApplied.isCrafted, true);

    // Ancient Potent Liquid Contempt applies its Jewel +1 Prefix/Suffix mod as Fractured in 1.0
    const tlRuby = engine.resolveBase("Time-Lost Ruby");
    const tlMod = engine.getModTiers("Time-Lost_Ruby", "normal")[0];
    assert.ok(tlMod);
    const tlRare = createCraftingState(tlRuby, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(tlMod)],
    });
    const contemptLever = engine.resolveLever("Ancient Potent Liquid Contempt");
    const contemptModId = contemptLever.forcedMods["Time-Lost_Ruby"];
    assert.ok(contemptModId);
    const evContempt = engine.evaluateAction(
      tlRare,
      new Set([contemptModId]),
      "Ancient Potent Liquid Contempt",
    );
    assert.match(evContempt.notes, /Ancient Potent Liquid Contempt.*Fractured Modifier/);
    const sampledContempt = engine.sampleTransition(
      tlRare,
      "Ancient Potent Liquid Contempt",
      [],
      new Set([contemptModId]),
      Xorshift64Star.fromSeed(11),
    );
    const contemptApplied = sampledContempt.mods.find((m) => m.modId === contemptModId);
    assert.ok(contemptApplied !== undefined);
    assert.equal(contemptApplied.fractured, true);

    const bow = engine.resolveBase("Warmonger Bow");
    const bowNormal = engine.getModTiers("Bows", "normal");
    const bowMod = bowNormal[0];
    assert.ok(bowMod);
    const bowRare = createCraftingState(bow, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(bowMod)],
    });
    const celestial = engine.resolveLever("Celestial Alloy");
    const celForced = celestial.forcedMods.Bows;
    assert.ok(celForced);
    const evCel = engine.evaluateAction(bowRare, new Set([celForced]), "Celestial Alloy");
    assert.match(evCel.notes, /天界合金.*暴击率/);

    const belt = engine.resolveBase("Heavy Belt");
    const beltMod = engine.getModTiers("Belts", "normal")[0];
    assert.ok(beltMod);
    const beltRare = createCraftingState(belt, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(beltMod)],
    });
    const swift = engine.resolveLever("Swift Alloy");
    const swiftForced = swift.forcedMods.Belts;
    assert.ok(swiftForced);
    const evSwift = engine.evaluateAction(beltRare, new Set([swiftForced]), "Swift Alloy");
    assert.match(evSwift.notes, /迅捷合金.*腰带/);

    const sweet = computeIlvlSweetspot(engine, "Amethyst Ring", ["T3 Maximum Life"], {
      baselineIlvl: 84,
    });
    assert.match(sweet.reforgeNote, /锻造大师工作台.*Forgemaster's Bench/);
  });
});
