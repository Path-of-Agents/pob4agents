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
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  Xorshift64Star,
} from "../src/index.js";
import {
  createFreshMdpState,
  decodeMdpState,
  encodeMdpState,
  type MdpState,
  stateToMdpKey,
} from "../src/mdp/cache.js";
import { extractStartingTagLockContext } from "../src/rules/dynamic_tags.js";
import { synthesizeHyperedgeActions } from "../src/ssp_v2/hypergraph_actions.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import {
  craftingStateToV2State,
  createFreshV2State,
  decodeV2State,
  encodeV2State,
} from "../src/ssp_v2/state_codec.js";
import type { SspV2State } from "../src/ssp_v2/types.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

function zScore(observed: number, expected: number, n: number): number {
  const sigma = Math.sqrt(Math.max(1e-9, (expected * (1 - expected)) / n));
  return Math.abs(observed - expected) / sigma;
}

describe("Abyss desecration cycle trio and dual-omen stacking across ssp_v2 and mdp", () => {
  const engine = loadRealEngine();
  const pb = PriceBook.build();

  it("round-trips desecratedJunkSide and abyssMarkSide losslessly in both ssp_v2 and mdp codecs", () => {
    const v2Mark: SspV2State = {
      rarity: "RARE",
      hitMask: 0b0101,
      nPref: 3,
      nSuff: 2,
      whittleState: 3,
      sideWhittleMask: 0,
      heavyPad: false,
      hasCrafted: false,
      hasAbyssMark: true,
      abyssMarkSide: "suffix",
      hasDesecrated: false,
      desecratedJunkSide: null,
      fracturedTargetIdx: 0,
      hasStartingTagLock: true,
    };
    assert.deepEqual(decodeV2State(encodeV2State(v2Mark)), v2Mark);

    const v2Plain: SspV2State = {
      rarity: "RARE",
      hitMask: 0b11,
      nPref: 2,
      nSuff: 2,
      whittleState: 1,
      sideWhittleMask: 1,
      heavyPad: false,
      hasCrafted: false,
      hasAbyssMark: false,
      hasDesecrated: true,
      desecratedJunkSide: "prefix",
      fracturedTargetIdx: -1,
    };
    const plainCode = encodeV2State(v2Plain);
    assert.ok(plainCode >= 0 && plainCode < 1 << 29);
    assert.deepEqual(decodeV2State(plainCode), v2Plain);

    const mdpSample: MdpState = {
      rarity: "RARE",
      hitMask: 0b101,
      nPref: 3,
      nSuff: 2,
      hasCrafted: true,
      hasDesecrated: true,
      desecratedJunkSide: "suffix",
      hasFracturedTarget: true,
      hasAbyssMark: true,
      abyssMarkSide: "prefix",
      hasStartingTagLock: true,
    };
    assert.deepEqual(decodeMdpState(encodeMdpState(mdpSample)), mdpSample);
    assert.equal(encodeMdpState(createFreshMdpState()), 0);
  });

  it("aligns dual-omen Necromancy + Abyssal Echoes probabilities (< 1e-12) across single-step, ssp_v2, mdp, and Monte Carlo", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tMana = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Mana", ilvl);
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, ilvl, {
      mustHave: ["T1 maximum Life", "T1 maximum Mana"],
    }).resolved;

    // 2 unhit prefix targets -> tests exact joint inclusion-exclusion + Echoes reroll in BOTH solvers
    const baseMods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const coldRes = baseMods.find(
      (m) => m.affixSide === "suffix" && m.familyId === "ColdResistance" && m.displayTier === 2,
    );
    assert.ok(coldRes !== undefined);
    const startItem = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(coldRes)],
    });

    const unionTargetIds = new Set<string>([...tLife.matchingModIds, ...tMana.matchingModIds]);
    const dualOmens = ["Omen of Sinistral Necromancy", "Omen of Abyssal Echoes"] as const;
    const singleEval = engine.evaluateAction(
      startItem,
      unionTargetIds,
      "Ancient Collarbone",
      dualOmens,
    );
    assert.ok(singleEval.hitProbability > 0 && singleEval.hitProbability < 1);

    // ssp_v2 probability parity
    const priceModel = new OrderBookPriceModel(pb, null);
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, ilvl, goal, priceModel, jp);
    const v2State = craftingStateToV2State(startItem, goal, v2Cache.modWeightsById);
    const v2Acts = synthesizeHyperedgeActions(
      v2State,
      createFreshV2State(),
      v2Cache,
      5,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const v2Dual = v2Acts.find(
      (a) =>
        a.leverName === "Ancient Collarbone" &&
        a.omens.length === 2 &&
        a.omens.includes("Omen of Sinistral Necromancy") &&
        a.omens.includes("Omen of Abyssal Echoes"),
    );
    assert.ok(
      v2Dual !== undefined,
      "ssp_v2 must emit Ancient Collarbone + Sinistral Necromancy + Abyssal Echoes",
    );
    const v2HitProb = v2Dual.transitions
      .filter(([ns]) => ns.hitMask !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    assert.ok(
      Math.abs(v2HitProb - singleEval.hitProbability) < 1e-12,
      `ssp_v2 dual-omen hitProb (${v2HitProb}) must match single-step (${singleEval.hitProbability}) within 1e-12`,
    );

    // mdp probability parity (exact joint cumIds + echoMult, zero multi-target overcount!)
    const mdpCache = new PoolStatsCache(engine, ring, ilvl, [tLife, tMana], pb);
    const mdpKey = stateToMdpKey(startItem, [tLife, tMana]);
    const mdpActs = actionsForMdpState(
      mdpKey,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tMana],
      mdpCache,
      5,
    );
    const mdpDual = mdpActs.find(
      (a) =>
        a.leverName === "Ancient Collarbone" &&
        a.omens.length === 2 &&
        a.omens.includes("Omen of Sinistral Necromancy") &&
        a.omens.includes("Omen of Abyssal Echoes"),
    );
    assert.ok(
      mdpDual !== undefined,
      "mdp must emit Ancient Collarbone + Sinistral Necromancy + Abyssal Echoes",
    );
    const mdpHitProb = mdpDual.transitions
      .filter(([ns]) => ns.hitMask !== 0)
      .reduce((acc, [, p]) => acc + p, 0);
    assert.ok(
      Math.abs(mdpHitProb - singleEval.hitProbability) < 1e-12,
      `mdp dual-omen hitProb (${mdpHitProb}) must match single-step (${singleEval.hitProbability}) within 1e-12`,
    );
    const expectedCost = pb.actionCost(
      engine.resolveLever("Ancient Collarbone"),
      dualOmens.map((o) => engine.resolveLever(o)),
    );
    assert.ok(Math.abs(v2Dual.currencyCostEx - expectedCost) < 1e-9);
    assert.ok(Math.abs(mdpDual.costEx - expectedCost) < 1e-9);

    // Monte Carlo verification via concrete sampler (N = 4,000)
    const rng = Xorshift64Star.fromSeed(20261228);
    const nSims = 4_000;
    let hits = 0;
    for (let i = 0; i < nSims; i += 1) {
      const next = engine.sampleTransition(
        startItem,
        "Ancient Collarbone",
        dualOmens,
        unionTargetIds,
        rng,
      );
      if (next.mods.some((m) => unionTargetIds.has(m.modId))) hits += 1;
    }
    const mcRate = hits / nSims;
    assert.ok(
      zScore(mcRate, singleEval.hitProbability, nSims) < 4.5,
      `MC rate ${mcRate.toFixed(4)} diverged from exact ${singleEval.hitProbability.toFixed(4)}`,
    );
  });

  it("tracks exact abyssMarkSide on Essence of the Abyss + Crystallisation and releases the marked side on Bone unveil", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, ilvl, {
      mustHave: ["T1 maximum Life", "T1 Cast Speed"],
    }).resolved;

    // 3P/3S with 1 prefix hit (Life), 2 prefix junk, 0 suffix hit, 3 suffix junk:
    // Dextral Crystallisation marks a SUFFIX -> Bone Phase B MUST free a SUFFIX slot (3P/2S -> unveils Cast Speed!)
    const priceModel = new OrderBookPriceModel(pb, null);
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, ilvl, goal, priceModel, jp);
    const fullV2: SspV2State = {
      rarity: "RARE",
      hitMask: 0b01,
      nPref: 3,
      nSuff: 3,
      whittleState: 3,
      sideWhittleMask: 0,
      heavyPad: false,
      hasCrafted: false,
      hasAbyssMark: false,
      hasDesecrated: false,
      desecratedJunkSide: null,
      fracturedTargetIdx: -1,
    };
    const phaseA = synthesizeHyperedgeActions(
      fullV2,
      createFreshV2State(),
      v2Cache,
      50,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const dexAbyss = phaseA.find(
      (a) =>
        a.leverName === "Essence of the Abyss" &&
        a.omens.includes("Omen of Dextral Crystallisation"),
    );
    assert.ok(
      dexAbyss !== undefined,
      "ssp_v2 must emit Essence of the Abyss + Dextral Crystallisation",
    );
    assert.equal(dexAbyss.transitions.length, 1);
    const markedV2 = dexAbyss.transitions[0]?.[0];
    assert.ok(markedV2 !== undefined);
    assert.equal(markedV2.hasAbyssMark, true);
    assert.equal(markedV2.abyssMarkSide, "suffix");

    const phaseB = synthesizeHyperedgeActions(
      markedV2,
      createFreshV2State(),
      v2Cache,
      50,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const preservedBone = phaseB.find(
      (a) => a.leverName === "Preserved Collarbone" && a.omens.length === 0,
    );
    assert.ok(
      preservedBone !== undefined,
      "ssp_v2 Phase B must offer cheaper Preserved Collarbone alongside Ancient",
    );
    assert.ok(
      preservedBone.transitions.some(
        ([ns]) => (ns.hitMask & 0b10) !== 0 && ns.nPref === 3 && ns.nSuff === 3,
      ),
      "Bone replacing a suffix Mark on 3P/3S must free suffix (3P/2S) and hit suffix Cast Speed with 0% collateral to Life",
    );
    assert.ok(
      preservedBone.transitions.every(
        ([ns]) => (ns.hitMask & 0b01) !== 0 && !ns.hasAbyssMark && ns.hasDesecrated,
      ),
      "Bone replacing Mark must have 0% collateral risk to existing Life prefix",
    );

    // Identical verification in mdp
    const mdpCache = new PoolStatsCache(engine, ring, ilvl, [tLife, tCast], pb);
    const fullMdp: MdpState = {
      rarity: "RARE",
      hitMask: 0b01,
      nPref: 3,
      nSuff: 3,
      hasCrafted: false,
      hasDesecrated: false,
      hasFracturedTarget: false,
      hasAbyssMark: false,
    };
    const mdpPhaseA = actionsForMdpState(
      fullMdp,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      50,
    );
    const mdpDexAbyss = mdpPhaseA.find(
      (a) =>
        a.leverName === "Essence of the Abyss" &&
        a.omens.includes("Omen of Dextral Crystallisation"),
    );
    assert.ok(
      mdpDexAbyss !== undefined,
      "mdp must emit Essence of the Abyss + Dextral Crystallisation",
    );
    const markedMdp = mdpDexAbyss.transitions[0]?.[0];
    assert.ok(markedMdp !== undefined);
    assert.equal(markedMdp.hasAbyssMark, true);
    assert.equal(markedMdp.abyssMarkSide, "suffix");

    const mdpPhaseB = actionsForMdpState(
      markedMdp,
      createFreshMdpState(),
      ring,
      ilvl,
      [tLife, tCast],
      mdpCache,
      50,
    );
    const mdpBone = mdpPhaseB.find(
      (a) => a.leverName === "Preserved Collarbone" && a.omens.length === 0,
    );
    assert.ok(mdpBone !== undefined, "mdp Phase B must emit Preserved Collarbone Mark replacement");
    assert.ok(
      mdpBone.transitions.some(
        ([ns]) => (ns.hitMask & 0b10) !== 0 && ns.hasDesecrated && !ns.hasAbyssMark,
      ),
    );
    assert.ok(mdpBone.transitions.every(([ns]) => (ns.hitMask & 0b01) !== 0));
  });

  it("discovers Omen of Light reversible desecration and dual-omen Necromancy + Echoes end-to-end in both ssp_v2 and mdp", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tMana = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Mana", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const manaT1 = tMana.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const junkDesecrated = mods.find(
      (m) =>
        m.affixSide === "suffix" &&
        !tCast.matchingModIds.has(m.modId) &&
        m.familyId !== tCast.familyId &&
        m.requiredLevel <= ilvl,
    );
    assert.ok(lifeT1 !== undefined && manaT1 !== undefined && junkDesecrated !== undefined);

    // Start on an expensive 2-hit rare ring carrying a missed Desecrated suffix junk mod
    const startWithMissedDes = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeT1, { fractured: true }),
        craftingModFromEntry(manaT1),
        craftingModFromEntry(junkDesecrated, { isDesecrated: true }),
      ],
    });

    // Price Omen of Light + Bone + Dual-Omen attractively vs very expensive Restart / Exalt / Chaos / Annul
    const customPrices: Record<string, number> = {
      "Orb of Annulment": 5,
      "Omen of Light": 5,
      "Ancient Collarbone": 8,
      "Preserved Collarbone": 2,
      "Omen of Dextral Necromancy": 3,
      "Omen of Abyssal Echoes": 4,
      "Exalted Orb": 200,
      "Greater Exalted Orb": 300,
      "Perfect Exalted Orb": 400,
      "Chaos Orb": 200,
      "Greater Chaos Orb": 300,
      "Perfect Chaos Orb": 400,
      "Omen of Whittling": 500,
    };
    const customPb = PriceBook.build(customPrices);

    const v2Solver = new CraftSspV2Solver(engine);
    const v2Plan = v2Solver.planCraftV2(
      ring,
      ilvl,
      { mustHave: ["T1 maximum Life", "T1 maximum Mana", "T1 Cast Speed"] },
      {
        startingState: startWithMissedDes,
        priceBook: customPb,
        baseCostEx: 5000,
        nSims: 60,
        seed: 42,
      },
    );
    const v2Min = v2Plan.routes.find((r) => r.profileId === "min_cost");
    assert.ok(v2Min !== undefined);
    assert.equal(v2Min.policySteps[0]?.action, "Orb of Annulment");
    assert.deepEqual(v2Min.policySteps[0]?.omens, ["Omen of Light"]);
    assert.ok(
      v2Min.policySteps.some(
        (s) =>
          s.action.includes("Collarbone") &&
          s.omens.includes("Omen of Dextral Necromancy") &&
          s.omens.includes("Omen of Abyssal Echoes"),
      ),
      `ssp_v2 must discover Dextral Necromancy + Abyssal Echoes after Omen of Light, got: ${JSON.stringify(v2Min.policySteps.map((s) => [s.action, s.omens]))}`,
    );

    // Confirm Why-A-beats-B JSON payload stays compact (<= 16 KB) and displays dual-omen cleanly
    const jsonBytes = Buffer.byteLength(JSON.stringify(v2Plan), "utf8");
    assert.ok(jsonBytes <= 16_384, `Default plan-v2 JSON (${jsonBytes}B) must stay <= 16 KB`);

    // Identical end-to-end discovery in mdp
    const mdpSolver = new CraftMdpSolver(engine);
    const mdpPlan = mdpSolver.planCraft(
      ring,
      ilvl,
      ["T1 maximum Life", "T1 maximum Mana", "T1 Cast Speed"],
      {
        startingState: startWithMissedDes,
        priceBook: customPb,
        baseCostEx: 5000,
        nSims: 60,
        seed: 42,
      },
    );
    assert.equal(mdpPlan.policySteps[0]?.action, "Orb of Annulment");
    assert.deepEqual(mdpPlan.policySteps[0]?.omens, ["Omen of Light"]);
    assert.ok(
      mdpPlan.policySteps.some(
        (s) =>
          s.action.includes("Collarbone") &&
          s.omens.includes("Omen of Dextral Necromancy") &&
          s.omens.includes("Omen of Abyssal Echoes"),
      ),
      `mdp must discover Dextral Necromancy + Abyssal Echoes after Omen of Light, got: ${JSON.stringify(mdpPlan.policySteps.map((s) => [s.action, s.omens]))}`,
    );
  });

  it("discovers Essence of the Abyss + Crystallisation cleansing loop in both ssp_v2 and mdp when full-side junk blocks unveil", () => {
    const ring = engine.resolveBase("Amethyst Ring");
    const ilvl = 82;
    const tLife = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Life", ilvl);
    const tMana = engine.resolveTarget(ring.poe2dbSlug, "T1 maximum Mana", ilvl);
    const tCast = engine.resolveTarget(ring.poe2dbSlug, "T1 Cast Speed", ilvl);
    const lifeT1 = tLife.matchingEntries[0];
    const manaT1 = tMana.matchingEntries[0];
    const mods = engine.getModTiers(ring.poe2dbSlug, "normal");
    const thirdPrefix = mods.find(
      (m) =>
        m.affixSide === "prefix" &&
        m.familyId !== tLife.familyId &&
        m.familyId !== tMana.familyId &&
        m.requiredLevel <= ilvl,
    );
    const suffixJunk: typeof mods = [];
    const seenSuffFam = new Set<string>([tCast.familyId]);
    for (const m of mods) {
      if (m.affixSide === "suffix" && !seenSuffFam.has(m.familyId) && m.requiredLevel <= ilvl) {
        seenSuffFam.add(m.familyId);
        suffixJunk.push(m);
        if (suffixJunk.length === 3) break;
      }
    }
    const [s1, s2, s3] = suffixJunk;
    assert.ok(
      lifeT1 !== undefined &&
        manaT1 !== undefined &&
        thirdPrefix !== undefined &&
        s1 !== undefined &&
        s2 !== undefined &&
        s3 !== undefined,
    );

    // 3P/3S full item: 2 prefix targets (Life fractured, Mana) + 1 prefix junk + 3 suffix junk; want T1 Cast Speed (suffix)
    const fullStart = createCraftingState(ring, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(lifeT1, { fractured: true }),
        craftingModFromEntry(manaT1),
        craftingModFromEntry(thirdPrefix),
        craftingModFromEntry(s1),
        craftingModFromEntry(s2),
        craftingModFromEntry(s3),
      ],
    });

    // Price Essence of the Abyss + Dextral Crystallisation + Bone + Omen of Light below Dextral Necromancy / Annul / Erasure / Whittling / Restart
    const cleanPrices: Record<string, number> = {
      "Essence of the Abyss": 4,
      "Omen of Dextral Crystallisation": 3,
      "Preserved Collarbone": 2,
      "Ancient Collarbone": 4,
      "Omen of Abyssal Echoes": 2,
      "Omen of Dextral Necromancy": 120,
      "Omen of Sinistral Necromancy": 120,
      "Omen of Light": 3,
      "Orb of Annulment": 15,
      "Omen of Dextral Annulment": 300,
      "Omen of Sinistral Annulment": 300,
      "Omen of Dextral Erasure": 300,
      "Omen of Sinistral Erasure": 300,
      "Omen of Whittling": 500,
      "Chaos Orb": 200,
      "Greater Chaos Orb": 300,
      "Perfect Chaos Orb": 400,
      "Exalted Orb": 200,
      "Greater Exalted Orb": 300,
      "Perfect Exalted Orb": 400,
    };
    const cleanPb = PriceBook.build(cleanPrices);

    const v2Plan = new CraftSspV2Solver(engine).planCraftV2(
      ring,
      ilvl,
      { mustHave: ["T1 maximum Life", "T1 maximum Mana", "T1 Cast Speed"] },
      { startingState: fullStart, priceBook: cleanPb, baseCostEx: 5000, nSims: 60, seed: 42 },
    );
    const v2Min = v2Plan.routes.find((r) => r.profileId === "min_cost");
    assert.ok(v2Min !== undefined);
    assert.equal(v2Min.policySteps[0]?.action, "Essence of the Abyss");
    assert.deepEqual(v2Min.policySteps[0]?.omens, ["Omen of Dextral Crystallisation"]);
    assert.ok(v2Min.policySteps[1]?.action.includes("Collarbone"));

    const mdpPlan = new CraftMdpSolver(engine).planCraft(
      ring,
      ilvl,
      ["T1 maximum Life", "T1 maximum Mana", "T1 Cast Speed"],
      { startingState: fullStart, priceBook: cleanPb, baseCostEx: 5000, nSims: 60, seed: 42 },
    );
    assert.equal(mdpPlan.policySteps[0]?.action, "Essence of the Abyss");
    assert.deepEqual(mdpPlan.policySteps[0]?.omens, ["Omen of Dextral Crystallisation"]);
    assert.ok(mdpPlan.policySteps[1]?.action.includes("Collarbone"));
  });

  it("preserves PR #488 dynamic addsTags lock under Omen of Light and never leaks retired 1.0 omens", () => {
    const wand = engine.resolveBase("Attuned Wand");
    const ilvl = 82;
    const mods = engine.getModTiers(wand.poe2dbSlug, "normal");
    const fireLockMod = mods.find((m) => m.addsTags.includes("no_cold_spell_mods"));
    const coldTarget = engine.resolveTarget(wand.poe2dbSlug, "T2 Gain Extra Cold Damage", ilvl);
    assert.ok(fireLockMod !== undefined);

    // Single desecrated non-target tag-lock carrier -> Omen of Light clears BOTH hasDesecrated and hasStartingTagLock
    const lockedStart = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [craftingModFromEntry(fireLockMod, { isDesecrated: true })],
    });
    const lockCtx = extractStartingTagLockContext(wand.tags, lockedStart.mods, [coldTarget]);
    assert.equal(lockCtx.isDesecrated, true);
    assert.equal(lockCtx.carrierCount, 1);

    const mdpCache = new PoolStatsCache(engine, wand, ilvl, [coldTarget], pb, lockCtx);
    const mdpKey = stateToMdpKey(lockedStart, [coldTarget]);
    const mdpActs = actionsForMdpState(
      mdpKey,
      createFreshMdpState(),
      wand,
      ilvl,
      [coldTarget],
      mdpCache,
      50,
    );
    const lightAct = mdpActs.find(
      (a) => a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Light"),
    );
    assert.ok(lightAct !== undefined);
    assert.equal(lightAct.transitions.length, 1);
    const cleanedMdp = lightAct.transitions[0]?.[0];
    assert.ok(cleanedMdp !== undefined);
    assert.equal(cleanedMdp.hasDesecrated, false);
    assert.equal(cleanedMdp.hasStartingTagLock, false);

    // Zero retired 1.0 omens ever emitted by ssp_v2 or mdp
    const retiredNames = new Set(
      Object.values(CRAFT_VERSION_RULES.disabledLegacyCurrencies).map((e) => e.name),
    );
    for (const act of mdpActs) {
      assert.equal(retiredNames.has(act.leverName), false);
      for (const om of act.omens) assert.equal(retiredNames.has(om), false);
    }
  });
});
