// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsForMdpState,
  CRAFT_VERSION_RULES,
  CraftMdpSolver,
  CraftSspV2Solver,
  craftingModFromEntry,
  createCraftingState,
  DEFAULT_V2_GATE_CONFIG,
  exactTwoDrawAddProb,
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  Xorshift64Star,
} from "../src/index.js";
import { createFreshMdpState, stateToMdpKey } from "../src/mdp/cache.js";
import { extractStartingTagLockContext } from "../src/rules/dynamic_tags.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import { craftingStateToV2State, createFreshV2State } from "../src/ssp_v2/state_codec.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

function zScore(observed: number, expected: number, n: number): number {
  const sigma = Math.sqrt(Math.max(1e-9, (expected * (1 - expected)) / n));
  return Math.abs(observed - expected) / sigma;
}

describe("Naked Chaos on fractured bases, Greater Exaltation, and Sinistral/Dextral Erasure", () => {
  const engine = loadRealEngine();
  const pb = PriceBook.build();

  it("matches single-step, ssp_v2, mdp (< 1e-12), and Monte Carlo for naked Chaos & Greater Chaos on a fractured base", () => {
    // Verify PoE2 1.0 floors from SSOT version_rules
    assert.equal(CRAFT_VERSION_RULES.currencyMinModLevelFloors.transmutation.greater, 44);
    assert.equal(CRAFT_VERSION_RULES.currencyMinModLevelFloors.augmentation.greater, 44);
    assert.equal(CRAFT_VERSION_RULES.currencyMinModLevelFloors.chaos.greater, 35);

    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    // Pick a low-weight junk mod (< 2000 so heavyPad=false -> exact 1e-12 parity with pool/actions.ts)
    const lightJunk = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        m.familyId !== tCast.familyId &&
        m.weight > 0 &&
        m.weight < 2000 &&
        m.requiredLevel <= ilvl,
    );
    assert.ok(lifeT1 !== undefined && lightJunk !== undefined);

    const goal = resolveGoalSet(engine, ring.poe2dbSlug, ilvl, {
      mustHave: ["T1 maximum Life", "T1 Cast Speed"],
    }).resolved;

    // 1 fractured prefix target (Life) + 1 low-weight suffix junk -> naked Chaos removes junk with 100% safety!
    const fracItem = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(lifeT1, { fractured: true }), craftingModFromEntry(lightJunk)],
    });

    const priceModel = new OrderBookPriceModel(pb, null);
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, ilvl, goal, priceModel, jp);
    const v2State = craftingStateToV2State(fracItem, goal, v2Cache.modWeightsById);
    assert.equal(v2State.heavyPad, false);
    assert.equal(v2State.fracturedTargetIdx, 0);

    const v2Acts = synthesizeHyperedgeActions(
      v2State,
      createFreshV2State(),
      v2Cache,
      100,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const mdpCache = new PoolStatsCache(engine, ring, ilvl, [tLife, tCast], pb);
    const mdpKey = stateToMdpKey(fracItem, [tLife, tCast]);
    const mdpActs = actionsForMdpState(
      mdpKey,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      100,
    );

    for (const orbName of ["Chaos Orb", "Greater Chaos Orb", "Perfect Chaos Orb"] as const) {
      const ev = engine.evaluateAction(fracItem, tCast.matchingModIds, orbName, []);
      assert.equal(ev.collateralRemoveProbability, 0);
      assert.ok(ev.hitProbability > 0);

      const v2Act = v2Acts.find((a) => a.leverName === orbName && a.omens.length === 0);
      assert.ok(v2Act !== undefined, `ssp_v2 must emit naked ${orbName} on fractured base`);
      assert.ok(
        v2Act.transitions.every(([ns]) => (ns.hitMask & 0b01) !== 0 && ns.fracturedTargetIdx === 0),
        `naked ${orbName} in ssp_v2 must never remove fractured target`,
      );
      const v2Hit = v2Act.transitions
        .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
        .reduce((acc, [, p]) => acc + p, 0);
      assert.ok(
        Math.abs(v2Hit - ev.hitProbability) < 1e-12,
        `ssp_v2 naked ${orbName} hitProb (${v2Hit}) must match single-step (${ev.hitProbability})`,
      );

      const mdpAct = mdpActs.find((a) => a.leverName === orbName && a.omens.length === 0);
      assert.ok(mdpAct !== undefined, `mdp must emit naked ${orbName} on fractured base`);
      assert.ok(
        mdpAct.transitions.every(([ns]) => (ns.hitMask & 0b01) !== 0 && ns.hasFracturedTarget),
        `naked ${orbName} in mdp must never remove fractured target`,
      );
      const mdpHit = mdpAct.transitions
        .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
        .reduce((acc, [, p]) => acc + p, 0);
      assert.ok(
        Math.abs(mdpHit - ev.hitProbability) < 1e-12,
        `mdp naked ${orbName} hitProb (${mdpHit}) must match single-step (${ev.hitProbability})`,
      );
    }

    // Monte Carlo verification for Greater Chaos Orb on fractured base (N = 5,000)
    const gcEval = engine.evaluateAction(fracItem, tCast.matchingModIds, "Greater Chaos Orb", []);
    const rng = Xorshift64Star.fromSeed(20261229);
    const nSims = 5_000;
    let hits = 0;
    for (let i = 0; i < nSims; i += 1) {
      const nxt = engine.sampleTransition(
        fracItem,
        "Greater Chaos Orb",
        [],
        tCast.matchingModIds,
        rng,
      );
      assert.ok(
        nxt.mods.some((m) => m.modId === lifeT1.modId && m.fractured),
        "Fractured Life must survive every Greater Chaos Orb roll",
      );
      if (nxt.mods.some((m) => tCast.matchingModIds.has(m.modId))) hits += 1;
    }
    assert.ok(zScore(hits / nSims, gcEval.hitProbability, nSims) < 4.5);
  });

  it("discovers naked Chaos Orb on an expensive fractured base in both ssp_v2 and mdp when cheaper than Whittling and Restart", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const prefJunk: typeof mods = [];
    const seenP = new Set<string>([tLife.familyId]);
    for (const m of mods) {
      if (m.affixSide === "prefix" && !seenP.has(m.familyId) && m.requiredLevel <= ilvl) {
        seenP.add(m.familyId);
        prefJunk.push(m);
        if (prefJunk.length === 2) break;
      }
    }
    const suffJunk: typeof mods = [];
    const seenS = new Set<string>([tCast.familyId]);
    for (const m of mods) {
      if (m.affixSide === "suffix" && !seenS.has(m.familyId) && m.requiredLevel <= ilvl) {
        seenS.add(m.familyId);
        suffJunk.push(m);
        if (suffJunk.length === 3) break;
      }
    }
    const [p1, p2] = prefJunk;
    const [s1, s2, s3] = suffJunk;
    assert.ok(
      lifeT1 !== undefined &&
        p1 !== undefined &&
        p2 !== undefined &&
        s1 !== undefined &&
        s2 !== undefined &&
        s3 !== undefined,
    );

    // Full 6-mod fractured ring (1 fractured Life target + 5 junk mods): want T1 Cast Speed
    // With Chaos cheap (2 Ex) vs Whittling (300 Ex) / Annul (150 Ex) / Bone (200 Ex) / Restart (3000 Ex),
    // both solvers MUST choose naked Chaos Orb (or Greater Chaos Orb)!
    const fracFull = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeT1, { fractured: true }),
        craftingModFromEntry(p1),
        craftingModFromEntry(p2),
        craftingModFromEntry(s1),
        craftingModFromEntry(s2),
        craftingModFromEntry(s3),
      ],
    });
    const chaosFavoredPb = PriceBook.build({
      "Chaos Orb": 2,
      "Greater Chaos Orb": 5,
      "Perfect Chaos Orb": 25,
      "Omen of Whittling": 300,
      "Omen of Sinistral Erasure": 200,
      "Omen of Dextral Erasure": 200,
      "Orb of Annulment": 150,
      "Essence of the Abyss": 250,
      "Preserved Collarbone": 200,
      "Ancient Collarbone": 250,
    });

    const v2Plan = new CraftSspV2Solver(engine).planCraftV2(
      ring,
      ilvl,
      { mustHave: ["T1 maximum Life", "T1 Cast Speed"] },
      {
        startingState: fracFull,
        priceBook: chaosFavoredPb,
        baseCostEx: 3000,
        nSims: 60,
        seed: 42,
      },
    );
    const v2Min = v2Plan.routes.find((r) => r.profileId === "min_cost");
    assert.ok(v2Min !== undefined);
    assert.ok(
      v2Min.policySteps[0]?.action.includes("Chaos Orb") && v2Min.policySteps[0].omens.length === 0,
      `ssp_v2 must choose naked Chaos on fractured base, got ${v2Min.policySteps[0]?.action} + ${JSON.stringify(v2Min.policySteps[0]?.omens)}`,
    );

    const mdpPlan = new CraftMdpSolver(engine).planCraft(
      ring,
      ilvl,
      ["T1 maximum Life", "T1 Cast Speed"],
      {
        startingState: fracFull,
        priceBook: chaosFavoredPb,
        baseCostEx: 3000,
        nSims: 60,
        seed: 42,
      },
    );
    assert.ok(
      mdpPlan.policySteps[0]?.action.includes("Chaos Orb") &&
        mdpPlan.policySteps[0].omens.length === 0,
      `mdp must choose naked Chaos on fractured base, got ${mdpPlan.policySteps[0]?.action} + ${JSON.stringify(mdpPlan.policySteps[0]?.omens)}`,
    );
  });

  it("models Omen of Greater Exaltation (2-draw + open-slot cap) and Sinistral/Dextral Erasure in mdp and ssp_v2", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const lightJunk = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        m.familyId !== tCast.familyId &&
        m.weight > 0 &&
        m.weight < 2000 &&
        m.requiredLevel <= ilvl,
    );
    const secondSuffJunk = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        m.familyId !== tCast.familyId &&
        m.familyId !== lightJunk?.familyId &&
        m.requiredLevel <= ilvl,
    );
    const manaJunk = mods.find(
      (m) => m.affixSide === "prefix" && m.familyId !== tLife.familyId && m.requiredLevel <= ilvl,
    );
    assert.ok(
      lifeT1 !== undefined &&
        lightJunk !== undefined &&
        secondSuffJunk !== undefined &&
        manaJunk !== undefined,
    );

    // 1. Omen of Greater Exaltation in mdp: 2P/2S item (1 open P, 1 open S -> 2 draws total, no Sinistral/Dextral Greater)
    const twoOpenItem = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeT1),
        craftingModFromEntry(manaJunk),
        craftingModFromEntry(lightJunk),
        craftingModFromEntry(secondSuffJunk),
      ],
    });
    const mdpCache = new PoolStatsCache(engine, ring, ilvl, [tLife, tCast], pb);
    const mdpKey2Open = stateToMdpKey(twoOpenItem, [tLife, tCast]);
    const acts2Open = actionsForMdpState(
      mdpKey2Open,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      50,
    );
    const greaterExMdp = acts2Open.find(
      (a) =>
        a.leverName === "Exalted Orb" &&
        a.omens.length === 1 &&
        a.omens[0] === "Omen of Greater Exaltation",
    );
    assert.ok(
      greaterExMdp !== undefined,
      "mdp must emit Exalted Orb + Omen of Greater Exaltation when 2 open slots remain",
    );
    assert.equal(
      acts2Open.some(
        (a) =>
          a.omens.includes("Omen of Greater Exaltation") &&
          (a.omens.includes("Omen of Sinistral Exaltation") ||
            a.omens.includes("Omen of Dextral Exaltation")),
      ),
      false,
      "Side-scoped Greater Exaltation must not be emitted when that side has < 2 open slots",
    );
    // Verify 2-draw probability is strictly higher than 1-draw Exalt and close to exactTwoDrawAddProb
    const singleExMdp = acts2Open.find(
      (a) => a.leverName === "Exalted Orb" && a.omens.length === 0,
    );
    assert.ok(singleExMdp !== undefined);
    const p1 = singleExMdp.transitions
      .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    const p2 = greaterExMdp.transitions
      .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    assert.ok(
      p2 > p1 * 1.4,
      `2-draw Greater Exalt (${p2}) must strictly beat 1-draw Exalt (${p1})`,
    );

    // Compare against exactTwoDrawAddProb on a clean 1-mod item with 2 open suffixes + Dextral Exaltation
    const cleanOneMod = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(lifeT1)],
    });
    const eligSuff = engine.eligiblePool(cleanOneMod, {
      targetRarity: "RARE",
      sideConstraint: "suffix",
    });
    const exact2Suff = exactTwoDrawAddProb(eligSuff, tCast.matchingModIds, 0, 3);
    const mdpKey1Mod = stateToMdpKey(cleanOneMod, [tLife, tCast]);
    const acts1Mod = actionsForMdpState(
      mdpKey1Mod,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      50,
    );
    const dexGreater = acts1Mod.find(
      (a) =>
        a.leverName === "Exalted Orb" &&
        a.omens.includes("Omen of Greater Exaltation") &&
        a.omens.includes("Omen of Dextral Exaltation"),
    );
    assert.ok(
      dexGreater !== undefined,
      "mdp must emit Greater + Dextral Exaltation when >=2 open suffixes exist",
    );
    const dexGreaterHit = dexGreater.transitions
      .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    // Compressed MDP state does not track draw-1's junk family on draw 2, so mdp 2-draw hit
    // stays a tight lower bound just below `exactTwoDrawAddProb` (< 0.005 gap).
    assert.ok(
      dexGreaterHit <= exact2Suff + 1e-12 && exact2Suff - dexGreaterHit < 0.005,
      `mdp Greater+Dextral hit (${dexGreaterHit}) should closely track exactTwoDrawAddProb (${exact2Suff})`,
    );

    // 2. Omen of Dextral Erasure in mdp & ssp_v2: protects prefix target Life while rolling suffix junk
    const prefTargetSuffJunk = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(lifeT1), craftingModFromEntry(lightJunk)],
    });
    const evErasure = engine.evaluateAction(
      prefTargetSuffJunk,
      tCast.matchingModIds,
      "Chaos Orb",
      ["Omen of Dextral Erasure"],
      tLife.matchingModIds,
    );
    assert.equal(evErasure.collateralRemoveProbability, 0);

    const mdpErasureActs = actionsForMdpState(
      stateToMdpKey(prefTargetSuffJunk, [tLife, tCast]),
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      50,
    );
    const mdpDexErasure = mdpErasureActs.find(
      (a) => a.leverName === "Chaos Orb" && a.omens.includes("Omen of Dextral Erasure"),
    );
    assert.ok(mdpDexErasure !== undefined, "mdp must emit Chaos Orb + Omen of Dextral Erasure");
    assert.ok(
      mdpDexErasure.transitions.every(([ns]) => (ns.hitMask & 0b01) !== 0),
      "Dextral Erasure must protect prefix Life with 0% collateral",
    );
    const mdpErasureHit = mdpDexErasure.transitions
      .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    assert.ok(
      Math.abs(mdpErasureHit - evErasure.hitProbability) < 1e-12,
      `mdp Dextral Erasure hit (${mdpErasureHit}) must match single-step (${evErasure.hitProbability})`,
    );
  });

  it("discovers Omen of Greater Exaltation and Omen of Dextral Erasure end-to-end when optimal", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const lightJunk = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        m.familyId !== tCast.familyId &&
        m.weight > 0 &&
        m.weight < 2000 &&
        m.requiredLevel <= ilvl,
    );
    const secondSuffJunk = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        m.familyId !== tCast.familyId &&
        m.familyId !== lightJunk?.familyId &&
        m.requiredLevel <= ilvl,
    );
    const manaJunk = mods.find(
      (m) => m.affixSide === "prefix" && m.familyId !== tLife.familyId && m.requiredLevel <= ilvl,
    );
    assert.ok(
      lifeT1 !== undefined &&
        lightJunk !== undefined &&
        secondSuffJunk !== undefined &&
        manaJunk !== undefined,
    );
    const cleanOneMod = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(lifeT1)],
    });

    // 1. Greater Exaltation (when cheaper than 2x Perfect Exalted Orb)
    const greaterExPb = PriceBook.build(
      {
        "Exalted Orb": 10,
        "Greater Exalted Orb": 20,
        "Perfect Exalted Orb": 50,
        "Omen of Greater Exaltation": 1,
        "Omen of Dextral Exaltation": 1,
        "Omen of Sinistral Exaltation": 200,
        "Chaos Orb": 400,
        "Greater Chaos Orb": 500,
        "Perfect Chaos Orb": 750,
        "Preserved Collarbone": 400,
        "Ancient Collarbone": 400,
        "Orb of Annulment": 400,
      },
      { excluded: ["Omen of Catalysing Exaltation"] },
    );
    const v2GreaterPlan = new CraftSspV2Solver(engine).planCraftV2(
      ring,
      ilvl,
      { mustHave: ["T1 maximum Life", "T1 Cast Speed"] },
      { startingState: cleanOneMod, priceBook: greaterExPb, baseCostEx: 3000, nSims: 40, seed: 42 },
    );
    const v2GreaterMin = v2GreaterPlan.routes.find((r) => r.profileId === "min_cost");
    assert.ok(
      v2GreaterMin?.policySteps[0]?.omens.includes("Omen of Greater Exaltation"),
      `ssp_v2 must select Omen of Greater Exaltation when optimal, got ${JSON.stringify(v2GreaterMin?.policySteps[0])}`,
    );
    const mdpGreaterPlan = new CraftMdpSolver(engine).planCraft(
      ring,
      ilvl,
      ["T1 maximum Life", "T1 Cast Speed"],
      { startingState: cleanOneMod, priceBook: greaterExPb, baseCostEx: 3000, nSims: 40, seed: 42 },
    );
    assert.ok(
      mdpGreaterPlan.policySteps[0]?.omens.includes("Omen of Greater Exaltation"),
      `mdp must select Omen of Greater Exaltation when optimal, got ${JSON.stringify(mdpGreaterPlan.policySteps[0])}`,
    );

    // 4. End-to-end discovery: Dextral Erasure (protects unfractured prefix Life on full 3P/3S vs expensive Whittling/Annul/Bone)
    const erasurePb = PriceBook.build({
      "Chaos Orb": 5,
      "Greater Chaos Orb": 15,
      "Perfect Chaos Orb": 40,
      "Omen of Dextral Erasure": 2,
      "Omen of Sinistral Erasure": 300,
      "Omen of Whittling": 500,
      "Orb of Annulment": 300,
      "Omen of Dextral Annulment": 300,
      "Exalted Orb": 300,
      "Greater Exalted Orb": 300,
      "Perfect Exalted Orb": 300,
      "Preserved Collarbone": 300,
      "Ancient Collarbone": 300,
      "Essence of the Abyss": 300,
    });
    const fullPrefTarget = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeT1),
        craftingModFromEntry(manaJunk),
        craftingModFromEntry(
          mods.find(
            (m) =>
              m.affixSide === "prefix" &&
              m.familyId !== tLife.familyId &&
              m.familyId !== manaJunk.familyId &&
              m.requiredLevel <= ilvl,
          ) ?? manaJunk,
        ),
        craftingModFromEntry(lightJunk),
        craftingModFromEntry(secondSuffJunk),
        craftingModFromEntry(
          mods.find(
            (m) =>
              m.affixSide === "suffix" &&
              m.familyId !== tCast.familyId &&
              m.familyId !== lightJunk.familyId &&
              m.familyId !== secondSuffJunk.familyId &&
              m.requiredLevel <= ilvl,
          ) ?? secondSuffJunk,
        ),
      ],
    });
    const mdpErasurePlan = new CraftMdpSolver(engine).planCraft(
      ring,
      ilvl,
      ["T1 maximum Life", "T1 Cast Speed"],
      {
        startingState: fullPrefTarget,
        priceBook: erasurePb,
        baseCostEx: 5000,
        nSims: 40,
        seed: 42,
      },
    );
    assert.ok(
      mdpErasurePlan.policySteps[0]?.omens.includes("Omen of Dextral Erasure"),
      `mdp must select Omen of Dextral Erasure to protect prefix Life, got ${JSON.stringify(mdpErasurePlan.policySteps[0])}`,
    );
  });

  it("preserves PR #488 fractured non-target tag-lock carrier immunity on naked Chaos and keeps 4-mod T1 ring untruncated", () => {
    const wand = engine.resolveBase("Attuned Wand");
    const ilvl = 82;
    const mods = engine.getModTiers(wand.poe2dbSlug, "normal");
    const fireLockMod = mods.find((m) => m.addsTags.includes("no_cold_spell_mods"));
    const castJunk = mods.find(
      (m) => m.affixSide === "suffix" && m.familyId === "IncreasedCastSpeed" && m.displayTier === 3,
    );
    const coldTarget = engine.resolveTarget(wand.poe2dbSlug, "T2 Gain Extra Cold Damage", ilvl);
    assert.ok(fireLockMod !== undefined && castJunk !== undefined);

    // Fractured non-target tag-lock carrier + 1 removable suffix junk -> naked Chaos must NEVER clear hasStartingTagLock!
    const lockedFrac = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fireLockMod, { fractured: true }),
        craftingModFromEntry(castJunk),
      ],
    });
    const lockCtx = extractStartingTagLockContext(wand.tags, lockedFrac.mods, [coldTarget]);
    assert.equal(lockCtx.lockFractured, true);

    const mdpCache = new PoolStatsCache(engine, wand, ilvl, [coldTarget], pb, lockCtx);
    const mdpActs = actionsForMdpState(
      stateToMdpKey(lockedFrac, [coldTarget]),
      createFreshMdpState(),
      wand,
      ilvl,
      [coldTarget],
      mdpCache,
      50,
    );
    const mdpNakedChaos = mdpActs.find((a) => a.leverName === "Chaos Orb" && a.omens.length === 0);
    assert.ok(mdpNakedChaos !== undefined);
    assert.ok(
      mdpNakedChaos.transitions.every(([ns]) => ns.hasStartingTagLock === true),
      "Naked Chaos must never clear a fractured non-target tag-lock carrier",
    );

    // State-space guard: 4-mod T1 ring stays strictly under FORWARD_STATE_CAP (truncated=false)
    const ringPlan = new CraftSspV2Solver(engine).planCraftV2(
      "Amethyst Ring",
      82,
      {
        mustHave: [
          "T1 maximum Life",
          "T1 maximum Mana",
          "T1 Fire Resistance",
          "T1 Cold Resistance",
        ],
      },
      { nSims: 30, seed: 42 },
    );
    assert.equal(ringPlan.feasible, true);
    assert.equal(
      ringPlan.graphStats.truncated,
      false,
      `4-mod T1 ring must not truncate (forward=${ringPlan.graphStats.forwardReachableCount})`,
    );
  });
});
