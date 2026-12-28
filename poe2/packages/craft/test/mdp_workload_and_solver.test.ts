// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsForMdpState,
  CraftMdpSolver,
  craftingModFromEntry,
  createCraftingState,
  createFreshMdpState,
  DEFAULT_V2_GATE_CONFIG,
  type MdpState,
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  solveCraftWorkloadCase,
  Xorshift64Star,
} from "../src/index.js";
import { boneFamilyForSlug } from "../src/rules/version_rules.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import { createFreshV2State } from "../src/ssp_v2/state_codec.js";
import type { SspV2State } from "../src/ssp_v2/types.js";
import { loadRealCatalog, loadRealEngine, loadWorkloadCraftCases } from "./ssot_fixture_loader.js";

describe("Normative PRNG, Workload S1 Golden Parity & Production CraftMdpSolver", () => {
  const catalog = loadRealCatalog();
  const engine = loadRealEngine();
  const workloadDoc = loadWorkloadCraftCases();
  const solver = new CraftMdpSolver(engine);

  // =========================================================================
  // WORKLOAD_SPEC.md#S1.7 Normative xorshift64* Verification Vectors
  // =========================================================================
  it("matches WORKLOAD_SPEC.md#S1.7 xorshift64* 5-step normative vectors bit-for-bit", () => {
    const expected = [
      { stateHex: "0x03F721DFFE39B342", outputHex: "0x0D83B3E29A21487A", u: 0.052790873358508184 },
      { stateHex: "0x5830920757D41153", outputHex: "0x54C44C79F1FE9D67", u: 0.33112028100185353 },
      { stateHex: "0x44DA53DEC8EB16D8", outputHex: "0xA845F342007A0E78", u: 0.65731735574124894 },
      { stateHex: "0xB334115D4185B10D", outputHex: "0x7D6E0B878A794779", u: 0.48996040400604546 },
      { stateHex: "0x8B97815F8AA18089", outputHex: "0x90D8D6E5A10DD485", u: 0.56580870729617705 },
    ];
    const rng = new Xorshift64Star();
    for (const exp of expected) {
      const step = rng.nextStep();
      assert.equal(step.stateHex, exp.stateHex);
      assert.equal(step.outputHex, exp.outputHex);
      assert.ok(Math.abs(step.u - exp.u) <= 1e-15);
    }
  });

  // =========================================================================
  // WORKLOAD_SPEC.md#S1.8 Exact Golden Parity on craft_cases.json
  // =========================================================================
  it("achieves exact golden parity on Workload S1 craft_cases.json (wand_3t, wand_4t, ring_5t)", () => {
    assert.equal(workloadDoc.cases.length, 3);
    for (const c of workloadDoc.cases) {
      assert.ok(c.golden !== undefined, `Missing golden expectation for ${c.caseId}`);
      const res = solveCraftWorkloadCase(
        catalog.modsView,
        c,
        workloadDoc.pricesEx,
        workloadDoc.categoryFallbackPricesEx,
      );
      assert.equal(res.caseId, c.golden.caseId);
      assert.equal(res.stateCount, c.golden.stateCount, `${c.caseId} stateCount mismatch`);
      assert.equal(res.policyIters, c.golden.policyIters, `${c.caseId} policyIters mismatch`);
      assert.ok(
        Math.abs(res.expectedEx - c.golden.expectedEx) <= 1e-3,
        `${c.caseId} expectedEx ${res.expectedEx} vs golden ${c.golden.expectedEx}`,
      );
      assert.equal(res.p50Ex, c.golden.p50Ex, `${c.caseId} p50Ex mismatch`);
      assert.equal(res.p80Ex, c.golden.p80Ex, `${c.caseId} p80Ex mismatch`);
      assert.equal(res.p95Ex, c.golden.p95Ex, `${c.caseId} p95Ex mismatch`);
      assert.equal(res.restartRate, c.golden.restartRate, `${c.caseId} restartRate mismatch`);
    }
  });

  // =========================================================================
  // 558ae24 Regression: Amethyst Ring 5-target Bellman convergence
  // =========================================================================
  it("converges cleanly on 5-target Amethyst Ring (558ae24 non-restart init & tol cap regression)", () => {
    const plan = solver.planCraft(
      "Amethyst Ring",
      82,
      [
        "T2 Maximum Life",
        "T2 Maximum Mana",
        "T2 Fire Resistance",
        "T2 Cold Resistance",
        "T2 Lightning Resistance",
      ],
      { nSims: 300, seed: 42 },
    );

    assert.ok(plan.mdpIterations > 1, `Expected mdpIterations > 1, got ${plan.mdpIterations}`);
    assert.ok(
      plan.expectedCostEx !== null && plan.expectedCostEx > 0 && plan.expectedCostEx < 1e9,
      `Expected finite cost, got ${plan.expectedCostEx}`,
    );
    assert.ok(
      plan.policySteps.length >= 2,
      `Expected multi-step playbook, got ${plan.policySteps.length}`,
    );
    assert.notEqual(plan.policySteps[0]?.action, "Restart (Fresh Base)");
    assert.notEqual(plan.policySteps[1]?.action, "Restart (Fresh Base)");
    assert.ok(
      plan.p50CostEx !== null &&
        plan.p80CostEx !== null &&
        plan.p95CostEx !== null &&
        plan.p50CostEx > 0 &&
        plan.p95CostEx >= plan.p80CostEx &&
        plan.p80CostEx >= plan.p50CostEx,
    );
  });

  // =========================================================================
  // Fractured Target Immunity on Perfect Essence / Alloy + Sinistral/Dextral
  // =========================================================================
  it("protects fractured target bit 0 on Perfect Essence / Alloy and omits illegal Sinistral Crystallisation", () => {
    const base = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();

    // Find a prefix target (Spell Damage) and a second target satisfied by a Perfect Essence on Wands
    const t0 = engine.resolveTarget(base.poe2dbSlug, "T2 Spell Damage", 82);
    assert.equal(t0.affixSide, "prefix");

    const wandPerfEss = engine.listLevers("perfect_or_corrupted_essence").find((lv) => {
      const mid = lv.forcedMods[base.poe2dbSlug];
      if (!mid || lv.name === "Essence of the Abyss") return false;
      const entry = engine.getModTiers(base.poe2dbSlug).find((m) => m.modId === mid);
      return entry !== undefined && entry.familyId !== t0.familyId;
    });
    assert.ok(wandPerfEss, "Expected a Perfect Essence applicable to Wands");
    const forcedModId = wandPerfEss.forcedMods[base.poe2dbSlug];
    assert.ok(forcedModId);
    const forcedEntry = engine.getModTiers(base.poe2dbSlug).find((m) => m.modId === forcedModId);
    assert.ok(forcedEntry);
    const t1 = engine.resolveTarget(base.poe2dbSlug, { modId: forcedEntry.modId }, 82);
    const targets = [t0, t1];
    const cache = new PoolStatsCache(engine, base, 82, targets, pb);
    const freshKey = createFreshMdpState();

    // Case 1: fractured target0 (prefix) + 1 junk prefix + 1 junk suffix (2P/1S)
    const stCase1: MdpState = {
      rarity: "RARE",
      hitMask: 1, // bit 0 hit
      nPref: 2,
      nSuff: 1,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: true,
      hasAbyssMark: false,
    };
    const acts1 = actionsForMdpState(stCase1, freshKey, base, 82, targets, cache, 2.0);
    const essPlain = acts1.find((a) => a.leverName === wandPerfEss.name && a.omens.length === 0);
    const essSinistral = acts1.find(
      (a) =>
        a.leverName === wandPerfEss.name && a.omens.includes("Omen of Sinistral Crystallisation"),
    );
    assert.ok(essPlain, "Expected unconstrained Perfect Essence action in Case 1");
    assert.ok(essSinistral, "Expected Sinistral Crystallisation action in Case 1");

    // Bit 0 MUST be preserved in 100% of outcomes!
    for (const [ns] of essPlain.transitions) {
      assert.equal(
        (ns.hitMask & 1) !== 0,
        true,
        "Unconstrained Perfect Essence must never remove fractured target 0",
      );
      assert.equal(ns.hasCrafted, true);
    }
    assert.equal(essPlain.transitions.length, 2);
    assert.ok(Math.abs((essPlain.transitions[0]?.[1] ?? 0) - 0.5) < 1e-6);

    assert.equal(essSinistral.transitions.length, 1);
    const sinNext = essSinistral.transitions[0];
    assert.ok(sinNext);
    assert.equal(Math.abs(sinNext[1] - 1.0) < 1e-6, true);
    assert.equal((sinNext[0].hitMask & 1) !== 0, true);

    // Case 2: ONLY fractured target0 on prefix side (1P/2S) -> Sinistral Crystallisation MUST be omitted!
    const stCase2: MdpState = {
      rarity: "RARE",
      hitMask: 1,
      nPref: 1,
      nSuff: 2,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: true,
      hasAbyssMark: false,
    };
    const acts2 = actionsForMdpState(stCase2, freshKey, base, 82, targets, cache, 2.0);
    const illegalSinistral = acts2.find(
      (a) =>
        a.leverName === wandPerfEss.name && a.omens.includes("Omen of Sinistral Crystallisation"),
    );
    assert.equal(
      illegalSinistral,
      undefined,
      "Sinistral Crystallisation must be omitted when the only prefix is fractured",
    );
  });

  // =========================================================================
  // #23 Buy-vs-Craft hook, SSF exclusions, and already-satisfied zero cost
  // =========================================================================
  it("integrates #23 Buy-vs-Craft, SSF excluded levers, and 0-cost already-satisfied items", () => {
    const planBuy = solver.planCraft(
      "Amethyst Ring",
      82,
      ["T2 Maximum Life", "T2 Fire Resistance"],
      {
        buyPriceEx: 1.0,
        baseCostEx: 2.0,
        nSims: 200,
        seed: 7,
      },
    );
    assert.equal(planBuy.recommendation, "buy");
    assert.ok(planBuy.buyVsCraft !== null);
    assert.equal(planBuy.buyVsCraft.recommendation, "buy_finished");

    const planSsf = solver.planCraft(
      "Amethyst Ring",
      82,
      ["T2 Maximum Life", "T2 Fire Resistance"],
      {
        excluded: ["Omen of Whittling", "Omen of Sinistral Exaltation"],
        nSims: 200,
        seed: 7,
      },
    );
    for (const step of planSsf.policySteps) {
      assert.equal(step.omens.includes("Omen of Whittling"), false);
      assert.equal(step.omens.includes("Omen of Sinistral Exaltation"), false);
    }

    // Already-satisfied rare ring -> 0 expected crafting cost
    const ring = engine.resolveBase("Amethyst Ring");
    const tLife = engine.resolveTarget("Rings", "T2 Maximum Life", 82);
    const hitId = [...tLife.matchingModIds][0];
    const hitEntry = engine.getModTiers("Rings", "normal").find((m) => m.modId === hitId);
    assert.ok(hitEntry);
    const doneState = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [craftingModFromEntry(hitEntry)],
    });
    const planDone = solver.planCraft(ring, 82, ["T2 Maximum Life"], {
      startingState: doneState,
      nSims: 50,
      seed: 1,
    });
    assert.equal(planDone.expectedCostEx, 0);
    assert.equal(planDone.policySteps.length, 0);
  });

  it("maps 1.0 weapon/trap/subdivided-shield slugs to bone families and gates MDP Fracturing Orb on fracturable mods", () => {
    for (const slug of ["Traps", "Daggers", "One_Hand_Swords", "Two_Hand_Swords"]) {
      assert.equal(boneFamilyForSlug(slug), "Jawbone", slug);
    }
    for (const slug of [
      "Shields_str",
      "Shields_str_dex",
      "Shields_str_int",
      "Bucklers",
      "Tower_Shields",
      "Crest_Shields",
      "Targes",
    ]) {
      assert.equal(boneFamilyForSlug(slug), "Rib", slug);
    }

    const ring = engine.resolveBase("Amethyst Ring");
    const pb = PriceBook.build();
    const tLife = engine.resolveTarget("Rings", "T2 Maximum Life", 82);
    const tFire = engine.resolveTarget("Rings", "T2 Fire Resistance", 82);
    const tCold = engine.resolveTarget("Rings", "T2 Cold Resistance", 82);
    const targets = [tLife, tFire, tCold];
    const cache = new PoolStatsCache(engine, ring, 82, targets, pb);
    const freshKey = createFreshMdpState();

    // 4 total mods with 1 Desecrated = only 3 fracturable -> Fracturing Orb MUST be omitted
    const st4WithDes: MdpState = {
      rarity: "RARE",
      hitMask: 1,
      nPref: 2,
      nSuff: 2,
      hasCrafted: false,
      hasDesecrated: true,
      hasFracturedTarget: false,
      hasAbyssMark: false,
    };
    const acts4WithDes = actionsForMdpState(st4WithDes, freshKey, ring, 82, targets, cache, 2.0);
    assert.equal(
      acts4WithDes.some((a) => a.leverName === "Fracturing Orb"),
      false,
    );

    // 5 total mods with 1 Desecrated + only 1 hit -> conservatively omitted (cannot prove single hit is non-Desecrated)
    const st5OneHitDes: MdpState = {
      rarity: "RARE",
      hitMask: 1,
      nPref: 3,
      nSuff: 2,
      hasCrafted: false,
      hasDesecrated: true,
      hasFracturedTarget: false,
      hasAbyssMark: false,
    };
    const acts5OneHitDes = actionsForMdpState(
      st5OneHitDes,
      freshKey,
      ring,
      82,
      targets,
      cache,
      2.0,
    );
    assert.equal(
      acts5OneHitDes.some((a) => a.leverName === "Fracturing Orb"),
      false,
    );

    // 5 total mods with 1 Desecrated = 4 fracturable + 2 hit targets -> Fracturing Orb allowed with >= 1 guaranteed fracturable hit
    const st5WithDes: MdpState = {
      rarity: "RARE",
      hitMask: 3,
      nPref: 3,
      nSuff: 2,
      hasCrafted: false,
      hasDesecrated: true,
      hasFracturedTarget: false,
      hasAbyssMark: false,
    };
    const acts5WithDes = actionsForMdpState(st5WithDes, freshKey, ring, 82, targets, cache, 2.0);
    const frac5 = acts5WithDes.find((a) => a.leverName === "Fracturing Orb");
    assert.ok(frac5 !== undefined);
    const lockProb = frac5.transitions.find(([ns]) => ns.hasFracturedTarget)?.[1] ?? 0;
    assert.ok(Math.abs(lockProb - 0.25) < 1e-6);

    // 5 and 6 fracturable mods without Desecrated also allow Fracturing Orb with denominators 5 and 6
    for (const [nPref, nSuff, expectedDenom] of [
      [3, 2, 5],
      [3, 3, 6],
    ] as const) {
      const stMulti: MdpState = {
        rarity: "RARE",
        hitMask: 1,
        nPref,
        nSuff,
        hasCrafted: false,
        hasDesecrated: false,
        hasFracturedTarget: false,
        hasAbyssMark: false,
      };
      const actsMulti = actionsForMdpState(stMulti, freshKey, ring, 82, targets, cache, 2.0);
      const fracMulti = actsMulti.find((a) => a.leverName === "Fracturing Orb");
      assert.ok(fracMulti !== undefined, `Expected Fracturing Orb at ${expectedDenom} mods`);
      const pMulti = fracMulti.transitions.find(([ns]) => ns.hasFracturedTarget)?.[1] ?? 0;
      assert.ok(Math.abs(pMulti - 1 / expectedDenom) < 1e-6);
    }

    // Concrete CraftMdpSolver.evaluateNextActions: 3 normal + 1 Desecrated omits Fracturing Orb
    const normalMods = engine.getModTiers("Rings", "normal");
    const lifeEntry = normalMods.find((m) => tLife.matchingModIds.has(m.modId));
    const fireEntry = normalMods.find((m) => tFire.matchingModIds.has(m.modId));
    const coldEntry = normalMods.find((m) => m.familyId === "ColdResistance");
    const manaEntry = normalMods.find((m) => m.familyId === "IncreasedMana");
    const desEntry = engine.getModTiers("Rings", "desecrated")[0];
    assert.ok(lifeEntry && fireEntry && coldEntry && manaEntry && desEntry);

    const state3PlusDes = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeEntry),
        craftingModFromEntry(coldEntry),
        craftingModFromEntry(manaEntry),
        craftingModFromEntry(desEntry, { isDesecrated: true }),
      ],
    });
    const nextBlocked = solver.evaluateNextActions(state3PlusDes, targets, pb);
    assert.equal(
      nextBlocked.some((a) => a.lever === "Fracturing Orb"),
      false,
    );

    const state4PlusDes = createCraftingState(ring, 82, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeEntry),
        craftingModFromEntry(fireEntry),
        craftingModFromEntry(coldEntry),
        craftingModFromEntry(manaEntry),
        craftingModFromEntry(desEntry, { isDesecrated: true }),
      ],
    });
    const nextAllowed = solver.evaluateNextActions(
      state4PlusDes,
      [tLife, engine.resolveTarget("Rings", "T2 Lightning Resistance", 82)],
      pb,
    );
    const fracNext = nextAllowed.find((a) => a.lever === "Fracturing Orb");
    assert.ok(fracNext !== undefined);
    assert.equal(fracNext.hitProbability, 0.25);
  });

  it("blocks bare Perfect Essence on full-prefix rare with removable suffix and matches ssp_v2 action set and transition probabilities", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const pb = PriceBook.build();
    const ilvl = 82;
    const tFire = engine.resolveTarget(ring.poe2dbSlug, "T2 Fire Resistance", ilvl);
    assert.equal(tFire.affixSide, "suffix");

    const prefixPerfEss = engine.listLevers("perfect_or_corrupted_essence").find((lv) => {
      const mid = lv.forcedMods[ring.poe2dbSlug];
      if (!mid || lv.name === "Essence of the Abyss") return false;
      const entry = engine.getModTiers(ring.poe2dbSlug).find((m) => m.modId === mid);
      return (
        entry !== undefined && entry.affixSide === "prefix" && entry.familyId !== tFire.familyId
      );
    });
    assert.ok(prefixPerfEss, "Expected a prefix Perfect Essence applicable to Amethyst Ring");
    const forcedModId = prefixPerfEss.forcedMods[ring.poe2dbSlug];
    assert.ok(forcedModId);
    const tPrefixPerf = engine.resolveTarget(ring.poe2dbSlug, { modId: forcedModId }, ilvl);
    assert.equal(tPrefixPerf.affixSide, "prefix");

    const targets = [tFire, tPrefixPerf] as const;
    const mdpCache = new PoolStatsCache(engine, ring, ilvl, targets, pb);
    const perfPrefixList = mdpCache.matchingPerfEssences.get(1) ?? [];
    assert.ok(
      perfPrefixList.length > 0,
      "Expected at least one Perfect Essence matching prefix target on Amethyst Ring",
    );
    const perfNames = new Set(perfPrefixList.map((lv) => lv.name));

    const goal = resolveGoalSet(engine, ring.poe2dbSlug, ilvl, {
      mustHave: ["T2 Fire Resistance", { modId: forcedModId }],
    }).resolved;
    const priceModel = new OrderBookPriceModel(pb, null);
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, ilvl, goal, priceModel, jp);

    // Full prefixes (3/3) + 1 removable suffix (no fracture): bare Perfect Essence for a prefix
    // target must be excluded so opposite-side removal is never renormalized into a free Sinistral Crystallisation.
    const fullPrefMdpState: MdpState = {
      rarity: "RARE",
      hitMask: 0,
      nPref: 3,
      nSuff: 1,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: false,
      hasAbyssMark: false,
    };
    const fullPrefV2State: SspV2State = {
      rarity: "RARE",
      hitMask: 0,
      nPref: 3,
      nSuff: 1,
      whittleState: 0,
      heavyPad: false,
      hasCrafted: false,
      hasDesecrated: false,
      fracturedTargetIdx: -1,
      hasAbyssMark: false,
    };

    const mdpActs = actionsForMdpState(
      fullPrefMdpState,
      createFreshMdpState(),
      ring,
      ilvl,
      targets,
      mdpCache,
      2.0,
    );
    const v2Acts = synthesizeHyperedgeActions(
      fullPrefV2State,
      createFreshV2State(),
      v2Cache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;

    const mdpPerfActs = mdpActs.filter((a) => perfNames.has(a.leverName));
    const v2PerfActs = v2Acts.filter((a) => perfNames.has(a.leverName));

    assert.equal(
      mdpPerfActs.some((a) => a.omens.length === 0),
      false,
      "MDP must not emit bare Perfect Essence on 3P+1S rare",
    );
    assert.equal(
      mdpPerfActs.some((a) => a.omens.includes("Omen of Dextral Crystallisation")),
      false,
      "MDP must not emit Dextral Crystallisation for a prefix Perfect Essence on 3P+1S rare",
    );
    assert.ok(
      mdpPerfActs.some((a) => a.omens.includes("Omen of Sinistral Crystallisation")),
      "MDP must keep Sinistral Crystallisation for a prefix Perfect Essence on 3P+1S rare",
    );

    const actionKeys = (
      list: ReadonlyArray<{ readonly leverName: string; readonly omens: readonly string[] }>,
    ): string[] => list.map((a) => `${a.leverName}|${a.omens.join("+")}`).sort();
    assert.deepEqual(actionKeys(mdpPerfActs), actionKeys(v2PerfActs));

    for (const ma of mdpPerfActs) {
      const va = v2PerfActs.find(
        (a) => a.leverName === ma.leverName && a.omens.join("+") === ma.omens.join("+"),
      );
      if (va === undefined) {
        assert.fail(`Missing matching ssp_v2 action for ${ma.leverName}`);
      }
      const mdpProbSum = ma.transitions.reduce((acc, [, p]) => acc + p, 0);
      assert.ok(Math.abs(mdpProbSum - 1.0) <= 1e-12);
      assert.equal(ma.transitions.length, va.transitions.length);
      for (const [ms, mp] of ma.transitions) {
        let matchedProb: number | undefined;
        for (const [ds, vp] of va.transitions) {
          if (
            ds.hitMask === ms.hitMask &&
            ds.nPref === ms.nPref &&
            ds.nSuff === ms.nSuff &&
            ds.hasCrafted === ms.hasCrafted
          ) {
            matchedProb = vp;
            break;
          }
        }
        assert.ok(
          matchedProb !== undefined,
          `Missing matching ssp_v2 transition for ${ma.leverName}`,
        );
        assert.ok(Math.abs(mp - matchedProb) <= 1e-12);
      }
    }

    // When the single suffix IS the fractured target 0, remS === 0 -> bare Perfect Essence for a
    // prefix target has probability 1.0 of removing a prefix and remains legal in both MDP and ssp_v2.
    const fracSuffMdpState: MdpState = {
      ...fullPrefMdpState,
      hitMask: 1,
      hasFracturedTarget: true,
    };
    const fracSuffV2State: SspV2State = {
      ...fullPrefV2State,
      hitMask: 1,
      fracturedTargetIdx: 0,
    };
    const mdpFracPerf = actionsForMdpState(
      fracSuffMdpState,
      createFreshMdpState(),
      ring,
      ilvl,
      targets,
      mdpCache,
      2.0,
    ).filter((a) => perfNames.has(a.leverName));
    const v2FracPerf = synthesizeHyperedgeActions(
      fracSuffV2State,
      createFreshV2State(),
      v2Cache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions.filter((a) => perfNames.has(a.leverName));
    assert.equal(
      mdpFracPerf.some((a) => a.omens.length === 0),
      true,
      "Bare Perfect Essence must remain legal when the only opposite-side affix is fractured",
    );
    assert.deepEqual(actionKeys(mdpFracPerf), actionKeys(v2FracPerf));
  });
});
