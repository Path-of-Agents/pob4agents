// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsForMdpState,
  CraftMdpSolver,
  CraftSspV2Solver,
  craftingModFromEntry,
  createCraftingState,
  createFreshMdpState,
  DEFAULT_V2_GATE_CONFIG,
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  withFracturedMod,
} from "../src/index.js";
import { replayConcretePolicy } from "../src/mdp/bellman.js";
import { encodeMdpState, type MdpAction, type MdpState, stateToMdpKey } from "../src/mdp/cache.js";
import {
  boundedMapSet,
  extractNonTargetStartingAddsTags,
  extractStartingTagLockContext,
  guaranteedAddsTagsForTarget,
  hasFracturedNonTargetAddsTags,
  isModTagEligible,
  resolveDynamicEffectiveTags,
} from "../src/rules/dynamic_tags.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import { createFreshV2State } from "../src/ssp_v2/state_codec.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("dynamic addsTags elemental lock, ModItem.lua isTagEligible & Why-A-beats-B", () => {
  it("enforces PoB2 1.0 ModItem.lua caster-weapon ailment/utility locks without over-excluding Gain-as-Extra or Exposure", () => {
    const engine = loadRealEngine();
    const volatileWand = engine.resolveBase("Volatile Wand");
    const ashenStaff = engine.resolveBase("Ashen Staff");
    const wandMods = engine.getModTiers("Wands", "normal");

    const igniteMod = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const freezeMod = wandMods.find((m) => m.familyId === "FreezeDamageIncrease");
    const shockMod = wandMods.find((m) => m.familyId === "ShockChanceIncrease");
    const witherMod = wandMods.find((m) => m.familyId === "WitheredEffect");
    const decayMod = wandMods.find((m) => m.familyId === "IncreasedDecay");
    const powerChargeMod = wandMods.find((m) => m.familyId === "AdditionalPowerChargeChance");
    const extraColdMod = wandMods.find((m) => m.modId.startsWith("SpellDamageGainedAsCold"));
    const extraLightMod = wandMods.find((m) => m.modId.startsWith("SpellDamageGainedAsLightning"));
    const exposureMod = wandMods.find((m) => m.familyId === "ElementalExposureEffect");

    assert.ok(igniteMod && freezeMod && shockMod, "Wand normal pool must contain ailment suffixes");
    assert.ok(witherMod && decayMod && powerChargeMod, "Wand pool must contain utility suffixes");
    assert.ok(
      extraColdMod && extraLightMod && exposureMod,
      "Wand pool must contain non-locked mods",
    );

    // Volatile Wand (fire-locked base): keeps fire ailment, blocks cold/lightning/chaos/physical locks
    const volatileTags = new Set<string>([...volatileWand.tags, "default"]);
    assert.equal(engine.isTagEligible(igniteMod, volatileTags), true);
    assert.equal(engine.isTagEligible(freezeMod, volatileTags), false);
    assert.equal(engine.isTagEligible(shockMod, volatileTags), false);
    assert.equal(engine.isTagEligible(witherMod, volatileTags), false);
    assert.equal(engine.isTagEligible(decayMod, volatileTags), false);
    assert.equal(engine.isTagEligible(powerChargeMod, volatileTags), false);

    // ModItem.lua does NOT put no_*_spell_mods on Gain-as-Extra or ExposureEffect
    assert.equal(engine.isTagEligible(extraColdMod, volatileTags), true);
    assert.equal(engine.isTagEligible(extraLightMod, volatileTags), true);
    assert.equal(engine.isTagEligible(exposureMod, volatileTags), true);

    // Ashen Staff (fire-locked staff): same ModItem.lua exclusion on Staff ailment suffixes
    const staffMods = engine.getModTiers("Staves", "normal");
    const staffFreeze = staffMods.find((m) => m.familyId === "FreezeDamageIncrease");
    const staffIgnite = staffMods.find((m) => m.familyId === "IgniteChanceIncrease");
    assert.ok(staffFreeze && staffIgnite);
    const ashenTags = new Set<string>([...ashenStaff.tags, "default"]);
    assert.equal(engine.isTagEligible(staffIgnite, ashenTags), true);
    assert.equal(engine.isTagEligible(staffFreeze, ashenTags), false);

    // ModItem.lua ailment addsTags: opposing 3 elemental/chaos spell locks (no physical lock)
    assert.deepEqual([...igniteMod.addsTags].sort(), [
      "no_chaos_spell_mods",
      "no_cold_spell_mods",
      "no_lightning_spell_mods",
    ]);
    assert.deepEqual([...freezeMod.addsTags].sort(), [
      "no_chaos_spell_mods",
      "no_fire_spell_mods",
      "no_lightning_spell_mods",
    ]);
    assert.deepEqual([...shockMod.addsTags].sort(), [
      "no_chaos_spell_mods",
      "no_cold_spell_mods",
      "no_fire_spell_mods",
    ]);

    // Prototype-safe direct check on isModTagEligible with prototype property names
    assert.equal(
      isModTagEligible(
        { familyId: "constructor", families: ["__proto__", "toString"], modTags: [], statText: "" },
        new Set(["no_fire_spell_mods"]),
      ),
      true,
    );

    // ModItem.lua L2643-2644 DecayInfluenceWitherMagnitude1..2 share group WitheredEffect with
    // weightKey={decay, default} (no no_chaos_spell_mods) and must NOT be blocked by no_chaos_spell_mods
    assert.equal(
      isModTagEligible(
        {
          modId: "DecayInfluenceWitherMagnitude1",
          familyId: "WitheredEffect",
          families: ["WitheredEffect"],
          modTags: ["chaos"],
          statText: "(15-24)% increased Withered Magnitude",
        },
        new Set(["no_chaos_spell_mods"]),
      ),
      true,
    );
    assert.equal(
      isModTagEligible(
        {
          modId: "WitherEffect1",
          familyId: "WitheredEffect",
          families: ["WitheredEffect"],
          modTags: ["chaos"],
          statText: "(19-29)% increased Withered Magnitude",
        },
        new Set(["no_chaos_spell_mods"]),
      ),
      false,
    );
  });

  it("narrows ssp_v2 and mdp pools identically to single-step ModPoolEngine when hitMask or starting mods carry addsTags without cache pollution", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);
    const ilvl = 82;

    const { resolved: goalSet } = resolveGoalSet(engine, attuned.poe2dbSlug, ilvl, {
      mustHave: ["increased Flammability Magnitude", "T2 Cast Speed"],
    });
    assert.equal(goalSet.allTargets.length, 2);
    const igniteTarget = goalSet.allTargets[0];
    const castTarget = goalSet.allTargets[1];
    assert.ok(igniteTarget && castTarget);
    assert.deepEqual(guaranteedAddsTagsForTarget(igniteTarget), [
      "no_chaos_spell_mods",
      "no_cold_spell_mods",
      "no_lightning_spell_mods",
    ]);

    const jp = compileJackpotPoolForBase(null, false, attuned.poe2dbSlug, [], goalSet.allTargets);
    const v2Cache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp);
    const mdpCache = new PoolStatsCache(engine, attuned, ilvl, goalSet.allTargets, pb);

    // Unhit state (hitMask=0): suffix pool includes Freeze + Shock (8,000 weight)
    const v2Before = v2Cache.normalAddProbs(false, true, 1, 0, false);
    const mdpBefore = mdpCache.normalAddProbs(false, true, 1, 0);
    const pCastBeforeV2 = v2Before.hitProbs.get(1) ?? 0;
    const pCastBeforeMdp = mdpBefore.hitProbs.get(1) ?? 0;
    assert.ok(pCastBeforeV2 > 0);
    assert.ok(Math.abs(pCastBeforeV2 - pCastBeforeMdp) < 1e-12);

    // Hit state (hitMask=1, IgniteChanceIncrease landed): Freeze + Shock excluded -> Cast Speed odds rise
    const v2After = v2Cache.normalAddProbs(false, true, 1, 1, false);
    const mdpAfter = mdpCache.normalAddProbs(false, true, 1, 1);
    const pCastAfterV2 = v2After.hitProbs.get(1) ?? 0;
    const pCastAfterMdp = mdpAfter.hitProbs.get(1) ?? 0;

    // Cross-check against exact single-step ModPoolEngine.eligiblePool
    const igniteEntry = igniteTarget.matchingEntries[0];
    assert.ok(igniteEntry);
    const concreteHitState = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(igniteEntry)],
    });
    const singlePool = engine.eligiblePool(concreteHitState, { sideConstraint: "suffix" });
    let singleTotalW = 0;
    let singleCastW = 0;
    for (const [m, w] of singlePool) {
      singleTotalW += w;
      if (castTarget.matchingModIds.has(m.modId)) singleCastW += w;
      assert.notEqual(m.familyId, "FreezeDamageIncrease");
      assert.notEqual(m.familyId, "ShockChanceIncrease");
    }
    const singleExactProb = singleCastW / singleTotalW;

    assert.ok(
      pCastAfterV2 > pCastBeforeV2 * 1.15,
      `Expected Cast Speed odds to increase materially after Ignite addsTags lock (${pCastBeforeV2} -> ${pCastAfterV2})`,
    );
    assert.ok(
      Math.abs(pCastAfterV2 - singleExactProb) < 1e-12,
      `ssp_v2 hitMask=1 prob (${pCastAfterV2}) must match single-step ModPoolEngine (${singleExactProb})`,
    );
    assert.ok(
      Math.abs(pCastAfterMdp - singleExactProb) < 1e-12,
      `mdp hitMask=1 prob (${pCastAfterMdp}) must match single-step ModPoolEngine (${singleExactProb})`,
    );

    // Desecrate pool also narrows cleanly under hitMask=1 in both ssp_v2 and mdp
    const v2DesBefore = v2Cache.desecrateProbs(false, true, 1, 0, false);
    const v2DesAfter = v2Cache.desecrateProbs(false, true, 1, 1, false);
    const mdpDesBefore = mdpCache.desecrateProbs(false, true, 1, 0, null, false);
    const mdpDesAfter = mdpCache.desecrateProbs(false, true, 1, 1, null, false);
    assert.ok((v2DesAfter.hitProbs.get(1) ?? 0) > (v2DesBefore.hitProbs.get(1) ?? 0));
    assert.ok((mdpDesAfter.hitProbs.get(1) ?? 0) > (mdpDesBefore.hitProbs.get(1) ?? 0));

    // Re-querying hitMask=0 must remain completely unpolluted
    const v2BeforeAgain = v2Cache.normalAddProbs(false, true, 1, 0, false);
    const mdpBeforeAgain = mdpCache.normalAddProbs(false, true, 1, 0);
    assert.equal(v2BeforeAgain.hitProbs.get(1), pCastBeforeV2);
    assert.equal(mdpBeforeAgain.hitProbs.get(1), pCastBeforeMdp);

    // Pre-existing non-target starting mod carrying addsTags (e.g. Ignite present, chasing Cast Speed only)
    const { resolved: castOnlyGoal } = resolveGoalSet(engine, attuned.poe2dbSlug, ilvl, {
      mustHave: ["T2 Cast Speed"],
    });
    const lockCtx = extractStartingTagLockContext(
      attuned.tags,
      concreteHitState.mods,
      castOnlyGoal.allTargets,
    );
    assert.deepEqual(lockCtx.extraTags, [
      "no_chaos_spell_mods",
      "no_cold_spell_mods",
      "no_lightning_spell_mods",
    ]);
    const v2LockCache = new V2PoolCache(engine, attuned, ilvl, castOnlyGoal, priceModel, jp, {
      startingTagLock: lockCtx,
    });
    const mdpLockCache = new PoolStatsCache(
      engine,
      attuned,
      ilvl,
      castOnlyGoal.allTargets,
      pb,
      lockCtx,
    );
    const v2Locked = v2LockCache.normalAddProbs(
      false,
      true,
      1,
      0,
      false,
      "RARE",
      true,
      null,
      0,
      true,
    );
    const v2Fresh = v2LockCache.normalAddProbs(
      false,
      true,
      1,
      0,
      false,
      "RARE",
      true,
      null,
      0,
      false,
    );
    const mdpLocked = mdpLockCache.normalAddProbs(false, true, 1, 0, true);
    const mdpFresh = mdpLockCache.normalAddProbs(false, true, 1, 0, false);
    assert.ok((v2Locked.hitProbs.get(0) ?? 0) > (v2Fresh.hitProbs.get(0) ?? 0));
    assert.ok((mdpLocked.hitProbs.get(0) ?? 0) > (mdpFresh.hitProbs.get(0) ?? 0));
    assert.ok(Math.abs((v2Locked.hitProbs.get(0) ?? 0) - (mdpLocked.hitProbs.get(0) ?? 0)) < 1e-12);

    // Bounded FIFO cache & prototype-safe tag keys
    const tiny = new Map<string, number>();
    boundedMapSet(tiny, "constructor", 1, 2);
    boundedMapSet(tiny, "__proto__", 2, 2);
    boundedMapSet(tiny, "toString", 3, 2);
    assert.equal(tiny.size, 2);
    assert.equal(tiny.has("constructor"), false);
    assert.equal(tiny.get("__proto__"), 2);
    assert.equal(tiny.get("toString"), 3);

    const dyn = resolveDynamicEffectiveTags(new Set(["default"]), 1, [["b", "a"]], ["a", "c"]);
    assert.equal(dyn.dynamicTagKey, "a,b,c");
    assert.equal(dyn.effectiveTags.has("c"), true);

    // End-to-end MDP solve starting from concrete non-target Ignite wand stays valid and finite
    const mdpSolver = new CraftMdpSolver(engine);
    const mdpPlan = mdpSolver.planCraft(attuned, ilvl, ["T2 Cast Speed"], {
      startingState: concreteHitState,
      priceBook: pb,
      nSims: 40,
      seed: 42,
    });
    assert.ok(mdpPlan.expectedCostEx !== null && Number.isFinite(mdpPlan.expectedCostEx));
  });

  it("clears mdp bit-10 hasStartingTagLock on Restart/Annul, splits 1/junkTot removal mass for junkTot=2 unless fractured, and decodes bit-10 in replay", () => {
    const engine = loadRealEngine();
    const attuned = engine.resolveBase("Attuned Wand");
    const pb = PriceBook.build();
    const ilvl = 82;

    const { resolved: goalSet } = resolveGoalSet(engine, attuned.poe2dbSlug, ilvl, {
      mustHave: ["T2 Cast Speed"],
    });
    const wandMods = engine.getModTiers("Wands", "normal");
    const igniteEntry = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    const manaEntry = wandMods.find((m) => m.familyId === "IncreasedMana");
    assert.ok(igniteEntry && manaEntry);

    // Concrete RARE item with 2 non-target junk mods (1P mana + 1S ignite carrying addsTags)
    const twoJunkUnfractured = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(manaEntry), craftingModFromEntry(igniteEntry)],
    });
    const twoJunkFractured = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(manaEntry), withFracturedMod(craftingModFromEntry(igniteEntry))],
    });

    const extraTags = extractNonTargetStartingAddsTags(
      attuned.tags,
      twoJunkUnfractured.mods,
      goalSet.allTargets,
    );
    const unfracLockCtx = extractStartingTagLockContext(
      attuned.tags,
      twoJunkUnfractured.mods,
      goalSet.allTargets,
    );
    const fracLockCtx = extractStartingTagLockContext(
      attuned.tags,
      twoJunkFractured.mods,
      goalSet.allTargets,
    );
    assert.equal(extraTags.length, 3);
    assert.equal(
      hasFracturedNonTargetAddsTags(attuned.tags, twoJunkUnfractured.mods, goalSet.allTargets),
      false,
    );
    assert.equal(
      hasFracturedNonTargetAddsTags(attuned.tags, twoJunkFractured.mods, goalSet.allTargets),
      true,
    );

    // 1. MDP bit-10 encoding distinctness & Restart reset edge
    const startKey = stateToMdpKey(twoJunkUnfractured, goalSet.allTargets);
    const unlockedSameShape: MdpState = { ...startKey, hasStartingTagLock: false };
    assert.equal(startKey.hasStartingTagLock, true);
    assert.notEqual(encodeMdpState(startKey), encodeMdpState(unlockedSameShape));
    const freshKey = createFreshMdpState();

    // 2. MDP Annul on junkTot=2 (unfractured): 50% cleared (hasStartingTagLock=false), 50% kept
    const mdpCacheUnfrac = new PoolStatsCache(
      engine,
      attuned,
      ilvl,
      goalSet.allTargets,
      pb,
      unfracLockCtx,
    );
    const mdpActsUnfrac = actionsForMdpState(
      startKey,
      freshKey,
      attuned,
      ilvl,
      goalSet.allTargets,
      mdpCacheUnfrac,
      2.0,
    );
    const mdpRestart = mdpActsUnfrac.find((a) => a.kind === "restart");
    assert.ok(mdpRestart !== undefined);
    assert.equal(mdpRestart.transitions[0]?.[0].hasStartingTagLock ?? false, false);

    const mdpAnnul = mdpActsUnfrac.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(mdpAnnul !== undefined, "expected bare Orb of Annulment action in MDP");
    let mdpClearedMass = 0;
    let mdpKeptMass = 0;
    for (const [ns, p] of mdpAnnul.transitions) {
      if (ns.hasStartingTagLock === true) mdpKeptMass += p;
      else mdpClearedMass += p;
    }
    assert.ok(
      Math.abs(mdpClearedMass - 0.5) < 1e-9 && Math.abs(mdpKeptMass - 0.5) < 1e-9,
      `Expected 0.5/0.5 split on junkTot=2 MDP Annul, got cleared=${mdpClearedMass}, kept=${mdpKeptMass}`,
    );

    // 3. MDP Chaos + Whittling on junkTot=2 (unfractured) also transfers 0.5 mass to hasStartingTagLock=false
    const mdpChaos = mdpActsUnfrac.find(
      (a) => a.leverName === "Chaos Orb" && a.omens.includes("Omen of Whittling"),
    );
    assert.ok(mdpChaos !== undefined, "expected Chaos + Whittling in MDP");
    const mdpChaosClearedMass = mdpChaos.transitions.reduce(
      (acc, [ns, p]) => acc + (ns.hasStartingTagLock === true ? 0 : p),
      0,
    );
    assert.ok(
      Math.abs(mdpChaosClearedMass - 0.5) < 1e-9,
      `Expected 0.5 cleared mass on junkTot=2 MDP Chaos+Whittling, got ${mdpChaosClearedMass}`,
    );

    // 4. MDP Annul on junkTot=2 when starting addsTags carrier is fractured: 0% cleared, Restart still clears
    const mdpCacheFrac = new PoolStatsCache(
      engine,
      attuned,
      ilvl,
      goalSet.allTargets,
      pb,
      fracLockCtx,
    );
    const mdpActsFrac = actionsForMdpState(
      startKey,
      freshKey,
      attuned,
      ilvl,
      goalSet.allTargets,
      mdpCacheFrac,
      2.0,
    );
    const mdpFracAnnul = mdpActsFrac.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(mdpFracAnnul !== undefined);
    const fracClearedMass = mdpFracAnnul.transitions.reduce(
      (acc, [ns, p]) => acc + (ns.hasStartingTagLock === true ? 0 : p),
      0,
    );
    assert.equal(fracClearedMass, 0, "Fractured starting tag-lock mod must not clear on Annul");
    const mdpFracRestart = mdpActsFrac.find((a) => a.kind === "restart");
    assert.equal(mdpFracRestart?.transitions[0]?.[0].hasStartingTagLock ?? false, false);
  });

  it("decodes mdp bit-10 hasStartingTagLock through replayConcretePolicy and splits junkTot=2 Annul mass 50/50 in ssp_v2", () => {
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

    const twoJunkUnfractured = createCraftingState(attuned, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(manaEntry), craftingModFromEntry(igniteEntry)],
    });
    const unfracLockCtx = extractStartingTagLockContext(
      attuned.tags,
      twoJunkUnfractured.mods,
      goalSet.allTargets,
    );
    const fracLockCtx = extractStartingTagLockContext(
      attuned.tags,
      [craftingModFromEntry(manaEntry), withFracturedMod(craftingModFromEntry(igniteEntry))],
      goalSet.allTargets,
    );
    const startKey = stateToMdpKey(twoJunkUnfractured, goalSet.allTargets);
    const unlockedSameShape: MdpState = { ...startKey, hasStartingTagLock: false };
    const freshKey = createFreshMdpState();

    // MDP replayConcretePolicy decodes bit-10 state keys accurately through Annul -> goal & Restart
    const goalSt: MdpState = { ...unlockedSameShape, hitMask: 1, nSuff: 2 };
    const startCode = encodeMdpState(startKey);
    const clearedCode = encodeMdpState({ ...startKey, nPref: 0, hasStartingTagLock: false });
    const keptCode = encodeMdpState({ ...startKey, nPref: 0, hasStartingTagLock: true });
    const freshCode = encodeMdpState(freshKey);
    const synthPolicy = new Map<number, MdpAction>([
      [
        startCode,
        {
          kind: "lever",
          leverName: "Orb of Annulment",
          omens: [],
          costEx: 2,
          transitions: [
            [{ ...startKey, nPref: 0, hasStartingTagLock: false }, 0.5],
            [{ ...startKey, nPref: 0, hasStartingTagLock: true }, 0.5],
          ],
          confidence: "exact_deterministic",
          note: "",
        },
      ],
      [
        clearedCode,
        {
          kind: "lever",
          leverName: "Exalted Orb",
          omens: [],
          costEx: 1,
          transitions: [[goalSt, 1.0]],
          confidence: "exact_deterministic",
          note: "",
        },
      ],
      [
        keptCode,
        {
          kind: "restart",
          leverName: "Restart (Fresh Base)",
          omens: [],
          costEx: 2,
          transitions: [[freshKey, 1.0]],
          confidence: "exact_deterministic",
          note: "",
        },
      ],
      [
        freshCode,
        {
          kind: "lever",
          leverName: "Orb of Transmutation",
          omens: [],
          costEx: 0.5,
          transitions: [[goalSt, 1.0]],
          confidence: "exact_deterministic",
          note: "",
        },
      ],
    ]);
    const replay = replayConcretePolicy(
      twoJunkUnfractured,
      goalSet.allTargets,
      synthPolicy,
      2.0,
      100,
      7,
    );
    assert.equal(replay.incompleteRate, 0);
    assert.ok(replay.restartRate > 0.2 && replay.restartRate < 0.8);

    // 6. ssp_v2 Annul on junkTot=2 (hasStartingTagLock=true) splits 0.5 cleared / 0.5 kept
    const jp = compileJackpotPoolForBase(null, false, attuned.poe2dbSlug, [], goalSet.allTargets);
    const v2Cache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: unfracLockCtx,
    });
    const v2TwoJunk = {
      ...createFreshV2State(),
      rarity: "RARE" as const,
      nPref: 1,
      nSuff: 1,
      whittleState: 1 as const,
      hasStartingTagLock: true,
    };
    const synth = synthesizeHyperedgeActions(
      v2TwoJunk,
      createFreshV2State(),
      v2Cache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    );
    const v2Annul = synth.actions.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(v2Annul !== undefined, "expected bare Orb of Annulment in ssp_v2");
    let v2ClearedMass = 0;
    let v2KeptMass = 0;
    for (const [ns, p] of v2Annul.transitions) {
      if (ns.hasStartingTagLock === true) v2KeptMass += p;
      else v2ClearedMass += p;
    }
    assert.ok(
      Math.abs(v2ClearedMass - 0.5) < 1e-9 && Math.abs(v2KeptMass - 0.5) < 1e-9,
      `Expected 0.5/0.5 split on junkTot=2 ssp_v2 Annul, got cleared=${v2ClearedMass}, kept=${v2KeptMass}`,
    );

    // 7. ssp_v2 Annul on junkTot=2 when starting addsTags carrier is fractured: 0% cleared, Restart still clears
    const v2FracCache = new V2PoolCache(engine, attuned, ilvl, goalSet, priceModel, jp, {
      startingTagLock: fracLockCtx,
    });
    const fracSynth = synthesizeHyperedgeActions(
      v2TwoJunk,
      createFreshV2State(),
      v2FracCache,
      2.0,
      DEFAULT_V2_GATE_CONFIG,
    );
    const v2FracAnnul = fracSynth.actions.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.length === 0,
    );
    assert.ok(v2FracAnnul !== undefined, "expected bare Orb of Annulment in ssp_v2 fractured test");
    const v2FracCleared = v2FracAnnul.transitions.reduce(
      (acc, [ns, p]) => acc + (ns.hasStartingTagLock === true ? 0 : p),
      0,
    );
    assert.equal(
      v2FracCleared,
      0,
      "Fractured starting tag-lock mod must not clear on ssp_v2 Annul",
    );
    const v2FracRestart = fracSynth.actions.find((a) => a.kind === "restart");
    assert.ok(v2FracRestart !== undefined);
    assert.equal(v2FracRestart.transitions[0]?.[0].hasStartingTagLock ?? false, false);
  });

  it("emits 1-2 deterministic finite Why-A-beats-B comparisons in planCraftV2 and omits them cleanly when only 1 action exists or infeasible", () => {
    const engine = loadRealEngine();
    const solver = new CraftSspV2Solver(engine);

    const planA = solver.planCraftV2(
      "Attuned Wand",
      82,
      { mustHave: ["T2 Gain Extra Lightning Damage", "T2 Cast Speed"] },
      { nSims: 60, seed: 42 },
    );
    const planB = solver.planCraftV2(
      "Attuned Wand",
      82,
      { mustHave: ["T2 Gain Extra Lightning Damage", "T2 Cast Speed"] },
      { nSims: 60, seed: 42 },
    );
    assert.equal(planA.feasible, true);
    assert.ok(
      planA.rejectedAlternatives.length >= 1 && planA.rejectedAlternatives.length <= 2,
      `Expected 1-2 rejectedAlternatives, got ${planA.rejectedAlternatives.length}`,
    );
    assert.deepEqual(planA.rejectedAlternatives, planB.rejectedAlternatives);

    const primaryRoute = planA.routes.find((r) => r.profileId === planA.recommendedProfile);
    assert.ok(primaryRoute);
    for (const alt of planA.rejectedAlternatives) {
      assert.ok(Number.isFinite(alt.recommended.expectedTotalCostEx));
      assert.ok(Number.isFinite(alt.rejected.expectedTotalCostEx));
      assert.ok(alt.rejected.expectedTotalCostEx < 1e9);
      assert.ok(alt.summary.length > 0);
      if (alt.stepIndex === 1) {
        assert.ok(
          Math.abs(alt.recommended.expectedTotalCostEx - primaryRoute.expectedCostEx) <= 0.1,
        );
      }
      if (alt.reasonCode === "higher_expected_cost") {
        assert.ok(alt.deltaExpectedCostEx > 0);
      }
    }

    // Single feasible opener (exclude Greater/Perfect Transmute & Alchemy) on a 1-target craft -> empty array
    const singleOpener = solver.planCraftV2(
      "Kamasan Tiara",
      82,
      { mustHave: ["Life"] },
      {
        excluded: [
          "Greater Orb of Transmutation",
          "Perfect Orb of Transmutation",
          "Orb of Alchemy",
        ],
        nSims: 40,
        seed: 42,
      },
    );
    assert.equal(singleOpener.feasible, true);
    assert.equal(singleOpener.rejectedAlternatives.length, 0);

    // Infeasible plan -> rejectedAlternatives is cleanly empty []
    const infeasible = solver.planCraftV2(
      "Kamasan Tiara",
      82,
      { mustHave: ["Life"] },
      {
        excluded: [
          "Orb of Transmutation",
          "Greater Orb of Transmutation",
          "Perfect Orb of Transmutation",
          "Orb of Alchemy",
        ],
        nSims: 40,
        seed: 42,
      },
    );
    assert.equal(infeasible.feasible, false);
    assert.deepEqual(infeasible.rejectedAlternatives, []);
  });
});
