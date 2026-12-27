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
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  withFracturedMod,
} from "../src/index.js";
import { encodeMdpState, stateToMdpKey } from "../src/mdp/cache.js";
import {
  extractStartingTagLockContext,
  type StartingTagLockContext,
} from "../src/rules/dynamic_tags.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import { createFreshV2State } from "../src/ssp_v2/state_codec.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("starting tag-lock restart separation, fractured carrier slot exclusion & coupled removal", () => {
  it("routes CraftMdpSolver.planCraft to Restart into unlocked freshKey with exact baseCost + V(fresh) when clearing lock costs more than a fresh base", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const ilvl = 82;
    const wandMods = engine.getModTiers("Wands", "normal");
    const igniteEntry = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const freezeEntry = wandMods.find(
      (m) => m.familyId === "FreezeDamageIncrease" && m.requiredLevel <= ilvl && m.weight > 0,
    );
    assert.ok(
      igniteEntry && freezeEntry,
      "Wand pool must have Ignite & Freeze ailment suffixes (ModItem.lua no_cold_spell_mods)",
    );

    const freezeQuery = "increased Freeze Buildup";
    const targetSpec = engine.resolveTarget(attuned.poe2dbSlug, freezeQuery, ilvl);
    // Starting item has unfractured Ignite (blocks FreezeDamageIncrease via no_cold_spell_mods)
    // while Annul/Chaos are priced far above baseCostEx
    const lockedStart = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(igniteEntry)],
    });
    const baseCostEx = 2.0;
    const pb = PriceBook.build({
      orb_of_annulment: 500,
      chaos_orb: 500,
      greater_chaos_orb: 500,
      perfect_chaos_orb: 500,
    });

    const solver = new CraftMdpSolver(engine);
    const freshKey = createFreshMdpState();
    const startKey = stateToMdpKey(lockedStart, [targetSpec]);
    const lockCtx = extractStartingTagLockContext(attuned.tags, lockedStart.mods, [targetSpec]);
    assert.equal(startKey.hasStartingTagLock, true);
    assert.equal(lockCtx.extraTags.includes("no_cold_spell_mods"), true);

    const solFresh = solver.solveBellman(
      freshKey,
      freshKey,
      attuned,
      ilvl,
      [targetSpec],
      pb,
      baseCostEx,
    );
    const vFresh = solFresh.values.get(encodeMdpState(freshKey));
    assert.ok(vFresh !== undefined && Number.isFinite(vFresh) && vFresh > 0);

    const solLocked = solver.solveBellman(
      startKey,
      freshKey,
      attuned,
      ilvl,
      [targetSpec],
      pb,
      baseCostEx,
      lockCtx,
      solFresh.values,
    );
    const vLocked = solLocked.values.get(encodeMdpState(startKey));
    const startAct = solLocked.policy.get(encodeMdpState(startKey));
    assert.equal(startAct?.kind, "restart");
    assert.equal(startAct?.transitions[0]?.[0].hasStartingTagLock ?? false, false);
    assert.equal(
      encodeMdpState(startAct?.transitions[0]?.[0] ?? startKey),
      encodeMdpState(freshKey),
    );
    assert.ok(
      vLocked !== undefined && Math.abs(vLocked - (baseCostEx + vFresh)) < 1e-6,
      `Expected V(start)=baseCost+V(fresh)=${baseCostEx + vFresh}, got ${vLocked}`,
    );

    // End-to-end real CraftMdpSolver.planCraft verification
    const plan = solver.planCraft(attuned, ilvl, [freezeQuery], {
      startingState: lockedStart,
      priceBook: pb,
      baseCostEx,
      nSims: 250,
      seed: 42,
    });
    assert.equal(plan.recommendation, "stop_loss_restart");
    assert.equal(plan.policySteps[0]?.action, "Restart (Fresh Base)");
    assert.equal(plan.restartRate, 1);
    assert.ok(plan.expectedCostEx !== null);
    assert.ok(
      Math.abs(plan.expectedCostEx - (baseCostEx + vFresh)) <=
        Math.max(2.0, (baseCostEx + vFresh) * 0.15),
      `Expected plan cost near ${baseCostEx + vFresh}, got ${plan.expectedCostEx}`,
    );
  });

  it("excludes fractured non-target tag-lock carrier slots from removable junk and denominators in both mdp and ssp_v2", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);
    const ilvl = 82;
    const { resolved: goalSet } = resolveGoalSet(engine, attuned.poe2dbSlug, ilvl, {
      mustHave: ["T2 Cast Speed"],
    });
    const wandMods = engine.getModTiers("Wands", "normal");
    const igniteEntry = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const manaEntry = wandMods.find((m) => m.familyId === "IncreasedMana");
    assert.ok(igniteEntry && manaEntry);

    // Case 1: ONLY 1 fractured non-target carrier on suffix (0P/1S) -> zero junk-removal branch
    const onlyFracCarrier = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [withFracturedMod(craftingModFromEntry(igniteEntry))],
    });
    const fracCtx = extractStartingTagLockContext(
      attuned.tags,
      onlyFracCarrier.mods,
      goalSet.allTargets,
    );
    assert.equal(fracCtx.lockFractured, true);
    assert.equal(fracCtx.fracturedNonTargetSide, "suffix");
    assert.equal(fracCtx.carrierCount, 1);

    const mdpKeyOnlyFrac = stateToMdpKey(onlyFracCarrier, goalSet.allTargets);
    const freshMdp = createFreshMdpState();
    const mdpCache = new PoolStatsCache(engine, attuned, ilvl, goalSet.allTargets, pb, fracCtx);
    const mdpActsOnlyFrac = actionsForMdpState(
      mdpKeyOnlyFrac,
      freshMdp,
      attuned,
      ilvl,
      goalSet.allTargets,
      mdpCache,
      2.0,
    );
    assert.equal(
      mdpActsOnlyFrac.some((a) => a.leverName === "Orb of Annulment"),
      false,
      "MDP must not emit Annul when only a fractured non-target carrier exists",
    );
    assert.equal(
      mdpActsOnlyFrac.some((a) => a.omens.includes("Omen of Whittling")),
      false,
      "MDP must not emit Whittling when only a fractured non-target carrier exists",
    );

    const jp = compileJackpotPoolForBase(null, false, attuned.poe2dbSlug, [], goalSet.allTargets);
    const v2Cache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: fracCtx,
    });
    const v2OnlyFrac = {
      ...createFreshV2State(),
      rarity: "RARE" as const,
      nPref: 0,
      nSuff: 1,
      whittleState: 1 as const,
      hasStartingTagLock: true,
    };
    const v2ActsOnlyFrac = synthesizeHyperedgeActions(
      v2OnlyFrac,
      createFreshV2State(),
      v2Cache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.equal(
      v2ActsOnlyFrac.some((a) => a.leverName === "Orb of Annulment"),
      false,
      "ssp_v2 must not emit Annul when only a fractured non-target carrier exists",
    );
    assert.equal(
      v2ActsOnlyFrac.some((a) => a.omens.includes("Omen of Whittling")),
      false,
      "ssp_v2 must not emit Whittling when only a fractured non-target carrier exists",
    );

    // Case 2: 1 fractured carrier (suffix) + 1 normal junk (prefix) -> removing normal junk leaves
    // fractured suffix slot occupied (0P/1S) and keeps hasStartingTagLock=true with probability 1.0
    const fracPlusNormal = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(manaEntry), withFracturedMod(craftingModFromEntry(igniteEntry))],
    });
    const mdpKeyTwo = stateToMdpKey(fracPlusNormal, goalSet.allTargets);
    const mdpActsTwo = actionsForMdpState(
      mdpKeyTwo,
      freshMdp,
      attuned,
      ilvl,
      goalSet.allTargets,
      mdpCache,
      2.0,
    );
    const mdpBareAnnul = mdpActsTwo.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(mdpBareAnnul !== undefined, "MDP must allow annulling the normal prefix junk");
    assert.equal(mdpBareAnnul.transitions.length, 1);
    assert.equal(mdpBareAnnul.transitions[0]?.[0].nPref, 0);
    assert.equal(mdpBareAnnul.transitions[0]?.[0].nSuff, 1);
    assert.equal(mdpBareAnnul.transitions[0]?.[0].hasStartingTagLock, true);
    assert.equal(
      mdpActsTwo.some((a) => a.omens.includes("Omen of Dextral Annulment")),
      false,
      "MDP must not emit Dextral Annulment when the only suffix is fractured",
    );

    const v2Two = {
      ...createFreshV2State(),
      rarity: "RARE" as const,
      nPref: 1,
      nSuff: 1,
      whittleState: 1 as const,
      hasStartingTagLock: true,
    };
    const v2ActsTwo = synthesizeHyperedgeActions(
      v2Two,
      createFreshV2State(),
      v2Cache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const v2BareAnnul = v2ActsTwo.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(v2BareAnnul !== undefined, "ssp_v2 must allow annulling the normal prefix junk");
    assert.equal(v2BareAnnul.transitions.length, 1);
    assert.equal(v2BareAnnul.transitions[0]?.[0].nPref, 0);
    assert.equal(v2BareAnnul.transitions[0]?.[0].nSuff, 1);
    assert.equal(v2BareAnnul.transitions[0]?.[0].hasStartingTagLock, true);
    assert.equal(
      v2ActsTwo.some((a) => a.omens.includes("Omen of Dextral Annulment")),
      false,
      "ssp_v2 must not emit Dextral Annulment when the only suffix is fractured",
    );
  });

  it("keeps lock when removing 1 of >=2 tag-lock carriers and clears desecrated + lock strictly together for a single desecrated carrier", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);
    const ilvl = 82;
    const { resolved: goalSet } = resolveGoalSet(engine, attuned.poe2dbSlug, ilvl, {
      mustHave: ["T2 Cast Speed"],
    });
    const wandMods = engine.getModTiers("Wands", "normal");
    const igniteEntry = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const fireSpellPrefix = wandMods.find(
      (m) => m.affixSide === "prefix" && m.addsTags.length > 0 && m.requiredLevel <= ilvl,
    );
    assert.ok(igniteEntry && fireSpellPrefix, "Wand pool must contain two addsTags-bearing mods");

    // 1. Two non-target junk carriers: removing 1 junk yields cleared === 0 in both mdp & ssp_v2
    const twoCarriersState = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(fireSpellPrefix), craftingModFromEntry(igniteEntry)],
    });
    const multiCtx = extractStartingTagLockContext(
      attuned.tags,
      twoCarriersState.mods,
      goalSet.allTargets,
    );
    assert.equal(multiCtx.carrierCount, 2);
    assert.equal(multiCtx.lockFractured, false);

    const mdpMultiCache = new PoolStatsCache(
      engine,
      attuned,
      ilvl,
      goalSet.allTargets,
      pb,
      multiCtx,
    );
    const mdpMultiKey = stateToMdpKey(twoCarriersState, goalSet.allTargets);
    const mdpMultiAnnul = actionsForMdpState(
      mdpMultiKey,
      createFreshMdpState(),
      attuned,
      ilvl,
      goalSet.allTargets,
      mdpMultiCache,
      2.0,
    ).find((a) => a.leverName === "Orb of Annulment" && a.omens.length === 0);
    assert.ok(mdpMultiAnnul !== undefined);
    const mdpMultiCleared = mdpMultiAnnul.transitions.reduce(
      (acc, [ns, p]) => acc + (ns.hasStartingTagLock === true ? 0 : p),
      0,
    );
    assert.equal(mdpMultiCleared, 0, "MDP must not clear lock when 1 of 2 carriers is removed");

    const jp = compileJackpotPoolForBase(null, false, attuned.poe2dbSlug, [], goalSet.allTargets);
    const v2MultiCache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: multiCtx,
    });
    const v2MultiState = {
      ...createFreshV2State(),
      rarity: "RARE" as const,
      nPref: 1,
      nSuff: 1,
      whittleState: 1 as const,
      hasStartingTagLock: true,
    };
    const v2MultiAnnul = synthesizeHyperedgeActions(
      v2MultiState,
      createFreshV2State(),
      v2MultiCache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions.find((a) => a.leverName === "Orb of Annulment" && a.omens.length === 0);
    assert.ok(v2MultiAnnul !== undefined);
    const v2MultiCleared = v2MultiAnnul.transitions.reduce(
      (acc, [ns, p]) => acc + (ns.hasStartingTagLock === true ? 0 : p),
      0,
    );
    assert.equal(v2MultiCleared, 0, "ssp_v2 must not clear lock when 1 of 2 carriers is removed");

    // 2. Single carrier that is ALSO the desecrated mod (2 suffix junk total: 1 desecrated lock + 1 normal junk)
    const desLockCtx: StartingTagLockContext = {
      extraTags: igniteEntry.addsTags,
      carrierCount: 1,
      lockFractured: false,
      fracturedNonTargetSide: null,
      isDesecrated: true,
    };
    const v2DesCache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: desLockCtx,
    });
    const v2DesState = {
      ...createFreshV2State(),
      rarity: "RARE" as const,
      nPref: 0,
      nSuff: 2,
      whittleState: 1 as const,
      hasDesecrated: true,
      desecratedJunkSide: "suffix" as const,
      hasStartingTagLock: true,
    };
    const desActs = synthesizeHyperedgeActions(
      v2DesState,
      createFreshV2State(),
      v2DesCache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;

    const bareAnnul = desActs.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(bareAnnul !== undefined);
    let bothCleared = 0;
    let bothKept = 0;
    for (const [ns, p] of bareAnnul.transitions) {
      const desOn = ns.hasDesecrated === true;
      const lockOn = ns.hasStartingTagLock === true;
      assert.equal(
        desOn,
        lockOn,
        `Single desecrated lock carrier must clear/keep both flags together (des=${desOn}, lock=${lockOn})`,
      );
      if (desOn) bothKept += p;
      else bothCleared += p;
    }
    assert.ok(Math.abs(bothCleared - 0.5) < 1e-9 && Math.abs(bothKept - 0.5) < 1e-9);

    const omenLight = desActs.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Light"),
    );
    assert.ok(omenLight !== undefined, "Expected Omen of Light on desecrated junk state");
    assert.equal(omenLight.transitions.length, 1);
    assert.equal(omenLight.transitions[0]?.[0].hasDesecrated, false);
    assert.equal(omenLight.transitions[0]?.[0].hasStartingTagLock ?? false, false);

    // Defensive invariant: if synthetic context marks a desecrated carrier as fractured,
    // neither Omen of Light nor bare Annul may remove the fractured desecrated carrier.
    const synthFracDesCtx: StartingTagLockContext = {
      extraTags: igniteEntry.addsTags,
      carrierCount: 1,
      lockFractured: true,
      fracturedNonTargetSide: "suffix",
      isDesecrated: true,
    };
    const v2FracDesCache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: synthFracDesCtx,
    });
    const fracDesActs = synthesizeHyperedgeActions(
      v2DesState,
      createFreshV2State(),
      v2FracDesCache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    assert.equal(
      fracDesActs.some((a) => a.omens.includes("Omen of Light")),
      false,
      "Omen of Light must not remove a fractured desecrated carrier",
    );
    const fracDesAnnul = fracDesActs.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(
      fracDesAnnul !== undefined,
      "Bare Annul can still remove the non-fractured suffix junk",
    );
    assert.equal(fracDesAnnul.transitions.length, 1);
    assert.equal(fracDesAnnul.transitions[0]?.[0].hasDesecrated, true);
    assert.equal(fracDesAnnul.transitions[0]?.[0].hasStartingTagLock, true);
    assert.equal(fracDesAnnul.transitions[0]?.[0].nSuff, 1);
  });

  it("restarts fractured buyout onto fracKey at fracturedBaseBuyoutEx and keeps locked-out fractured bases unreachable", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const ilvl = 82;
    const wandMods = engine.getModTiers("Wands", "normal");
    const igniteEntry = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const freezeEntry = wandMods.find(
      (m) => m.familyId === "FreezeDamageIncrease" && m.requiredLevel <= ilvl && m.weight > 0,
    );
    const castSpeedEntry = wandMods.find(
      (m) => m.familyId === "IncreasedCastSpeed" && m.displayTier <= 2 && m.requiredLevel <= ilvl,
    );
    assert.ok(igniteEntry && freezeEntry && castSpeedEntry);

    const solver = new CraftMdpSolver(engine);

    // Case 1: Fractured TARGET mod (T2 Cast Speed) with Annul/Chaos excluded so full-prefix whiffs
    // MUST restart back onto `fracKey` (preserving hitMask & fractured target) priced at `fracBuyoutEx`
    const fracTargetBase = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [withFracturedMod(craftingModFromEntry(castSpeedEntry))],
    });
    const noCleansePb = PriceBook.build(undefined, {
      excluded: ["Orb of Annulment", "Chaos Orb", "Greater Chaos Orb", "Perfect Chaos Orb"],
    });
    const fracTargets = ["T2 Cast Speed", "T2 Gain Extra Lightning Damage"].map((q) =>
      engine.resolveTarget(attuned.poe2dbSlug, q, ilvl),
    );
    const fracKey = stateToMdpKey(fracTargetBase, fracTargets);
    assert.equal(fracKey.hasFracturedTarget, true);
    assert.equal(fracKey.hitMask, 1);

    const lowBuyoutEx = 15.0;
    const highBuyoutEx = 120.0;
    const solLow = solver.solveBellman(
      fracKey,
      fracKey,
      attuned,
      ilvl,
      fracTargets,
      noCleansePb,
      lowBuyoutEx,
    );
    const solHigh = solver.solveBellman(
      fracKey,
      fracKey,
      attuned,
      ilvl,
      fracTargets,
      noCleansePb,
      highBuyoutEx,
    );
    const vLow = solLow.values.get(encodeMdpState(fracKey));
    const vHigh = solHigh.values.get(encodeMdpState(fracKey));
    assert.ok(
      vLow !== undefined && vHigh !== undefined && Number.isFinite(vLow) && Number.isFinite(vHigh),
    );
    const restartActsLow = [...solLow.policy.values()].filter((a) => a.kind === "restart");
    const restartActsHigh = [...solHigh.policy.values()].filter((a) => a.kind === "restart");
    assert.ok(
      restartActsLow.length > 0 && restartActsHigh.length > 0,
      "Expected Restart actions in policy",
    );
    for (const rAct of restartActsLow) {
      assert.equal(rAct.costEx, lowBuyoutEx);
      assert.equal(
        encodeMdpState(rAct.transitions[0]?.[0] ?? createFreshMdpState()),
        encodeMdpState(fracKey),
      );
      assert.equal(rAct.transitions[0]?.[0].hasFracturedTarget, true);
    }
    for (const rAct of restartActsHigh) {
      assert.equal(rAct.costEx, highBuyoutEx);
      assert.equal(
        encodeMdpState(rAct.transitions[0]?.[0] ?? createFreshMdpState()),
        encodeMdpState(fracKey),
      );
    }
    assert.ok(
      vHigh > vLow + 50,
      `Restart cost must scale with fracturedBaseBuyoutEx (${highBuyoutEx} vs ${lowBuyoutEx}): vHigh=${vHigh}, vLow=${vLow}`,
    );

    // End-to-end planCraft buyVsCraft reflects fracBuyoutEx restart pricing (NOT normal baseCostEx=2)
    const planLow = solver.planCraft(
      attuned,
      ilvl,
      ["T2 Cast Speed", "T2 Gain Extra Lightning Damage"],
      {
        priceBook: noCleansePb,
        baseCostEx: 2.0,
        fracturedBaseBuyoutEx: lowBuyoutEx,
        fracturedStartingState: fracTargetBase,
        nSims: 60,
        seed: 42,
      },
    );
    const planHigh = solver.planCraft(
      attuned,
      ilvl,
      ["T2 Cast Speed", "T2 Gain Extra Lightning Damage"],
      {
        priceBook: noCleansePb,
        baseCostEx: 2.0,
        fracturedBaseBuyoutEx: highBuyoutEx,
        fracturedStartingState: fracTargetBase,
        nSims: 60,
        seed: 42,
      },
    );
    const fracOptLow = planLow.buyVsCraft?.options.find(
      (o) => o.strategy === "craft_from_fractured",
    );
    const fracOptHigh = planHigh.buyVsCraft?.options.find(
      (o) => o.strategy === "craft_from_fractured",
    );
    assert.ok(fracOptLow && fracOptHigh);
    assert.ok(Math.abs(fracOptLow.craftCostEx - vLow) < 0.05);
    assert.ok(Math.abs(fracOptHigh.craftCostEx - vHigh) < 0.05);
    assert.ok(fracOptHigh.craftCostEx > fracOptLow.craftCostEx + 50);

    // Case 2: Fractured NON-target Ignite wand permanently locks out FreezeDamageIncrease;
    // restarting onto `fracKey` keeps the lock so `craft_from_fractured` is unreachable and omitted.
    const fracColdBlockedBase = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [withFracturedMod(craftingModFromEntry(igniteEntry))],
    });
    const planBlocked = solver.planCraft(attuned, ilvl, ["increased Freeze Buildup"], {
      baseCostEx: 2.0,
      fracturedBaseBuyoutEx: 10.0,
      fracturedStartingState: fracColdBlockedBase,
      nSims: 120,
      seed: 42,
    });
    assert.ok(planBlocked.buyVsCraft !== null, "Expected buyVsCraft comparison");
    const normalOpt = planBlocked.buyVsCraft.options.find(
      (o) => o.strategy === "craft_from_normal",
    );
    const blockedFracOpt = planBlocked.buyVsCraft.options.find(
      (o) => o.strategy === "craft_from_fractured",
    );
    assert.ok(normalOpt !== undefined, "Normal crafting must remain reachable");
    assert.equal(
      blockedFracOpt,
      undefined,
      "Locked-out fractured base must be unreachable (not rescued by restarting onto normal white base)",
    );
    assert.equal(planBlocked.buyVsCraft.recommendation, "craft_from_normal");
  });
});
