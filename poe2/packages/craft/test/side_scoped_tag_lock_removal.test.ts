// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionsForMdpState,
  craftingModFromEntry,
  createCraftingState,
  DEFAULT_V2_GATE_CONFIG,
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
import type { CraftingState } from "../src/types.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

function zScore(observed: number, expected: number, n: number): number {
  const sigma = Math.sqrt(Math.max(1e-9, (expected * (1 - expected)) / n));
  return Math.abs(observed - expected) / sigma;
}

function approxEq(actual: number, expected: number, tol = 1e-12, label = ""): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual} (diff=${Math.abs(actual - expected)})`,
  );
}

function sumUnit(transitions: ReadonlyArray<readonly [unknown, number]>): void {
  const total = transitions.reduce((acc, [, p]) => acc + p, 0);
  approxEq(total, 1.0, 1e-9, "unit distribution sum");
}

function assertJointMarkDist(
  transitions: ReadonlyArray<
    readonly [
      {
        readonly hasAbyssMark?: boolean | undefined;
        readonly abyssMarkSide?: string | null | undefined;
        readonly hasStartingTagLock?: boolean | undefined;
      },
      number,
    ]
  >,
  expected: Readonly<Record<string, number>>,
  label: string,
): void {
  sumUnit(transitions);
  const actual = new Map<string, number>();
  for (const [ns, p] of transitions) {
    assert.equal(ns.hasAbyssMark, true, `${label}: Abyss Mark must be set`);
    const key = `${String(ns.abyssMarkSide)}:${ns.hasStartingTagLock === true ? "locked" : "unlocked"}`;
    actual.set(key, (actual.get(key) ?? 0) + p);
  }
  const allKeys = new Set([...Object.keys(expected), ...actual.keys()]);
  for (const k of allKeys) {
    approxEq(actual.get(k) ?? 0, expected[k] ?? 0, 1e-12, `${label}[${k}]`);
  }
}

describe("Side-scoped & joint (side, hasDesecrated, hasStartingTagLock) removal probabilities", () => {
  const engine = loadRealEngine();
  const pb = PriceBook.build();
  const wand = engine.resolveBase("Attuned Wand");
  const ilvl = 82;
  const wandMods = engine.getModTiers(wand.poe2dbSlug, "normal");

  // Prefix carrier & suffix carrier both add `no_lightning_spell_mods` (blocking IgniteChanceIncrease)
  const prefCarrier = wandMods.find(
    (m) => m.affixSide === "prefix" && m.addsTags.includes("no_lightning_spell_mods"),
  );
  const suffCarrier = wandMods.find(
    (m) =>
      m.affixSide === "suffix" &&
      m.addsTags.includes("no_lightning_spell_mods") &&
      m.weight > 0 &&
      m.weight < 2000,
  );
  // Non-target distractors whose family has 0 normal-pool weight so single-step `evaluateAction`
  // has zero unmodeled junk-family denominator shift -> exact < 1e-12 parity with ssp_v2 & mdp.
  const desWandMods = engine.getModTiers(wand.poe2dbSlug, "desecrated");
  const normalFamilyIds = new Set(wandMods.filter((m) => m.weight > 0).map((m) => m.familyId));
  const plainPref = desWandMods.find(
    (m) => m.affixSide === "prefix" && m.addsTags.length === 0 && !normalFamilyIds.has(m.familyId),
  );
  const plainSuff = desWandMods.find(
    (m) => m.affixSide === "suffix" && m.addsTags.length === 0 && !normalFamilyIds.has(m.familyId),
  );
  // Target 0 (fractured anchor, addsTags=[]) + Target 1 (blocked by no_lightning_spell_mods!)
  const tColdGain = engine.resolveTarget(wand.poe2dbSlug, "T1 Gain Extra Cold Damage", ilvl);
  const tIgnite = engine.resolveTarget(wand.poe2dbSlug, "T1 increased chance to Shock", ilvl);
  const fracAnchorMod = tColdGain.matchingEntries[0];
  const plainPref2 = plainPref;

  const makePlainMod = (m: NonNullable<typeof plainPref>) =>
    craftingModFromEntry(m, { isDesecrated: false });

  function buildSolversForState(item: CraftingState) {
    const targets = [tColdGain, tIgnite] as const;
    const goal = resolveGoalSet(engine, wand.poe2dbSlug, ilvl, {
      mustHave: ["T1 Gain Extra Cold Damage", "T1 increased chance to Shock"],
    }).resolved;
    const lockCtx = extractStartingTagLockContext(wand.tags, item.mods, targets);
    const priceModel = new OrderBookPriceModel(pb, null);
    const jp = compileJackpotPoolForBase(null, false, wand.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, wand, ilvl, goal, priceModel, jp, {
      startingTagLock: lockCtx,
    });
    const v2State = craftingStateToV2State(item, goal, v2Cache.modWeightsById);
    const v2Acts = synthesizeHyperedgeActions(
      v2State,
      createFreshV2State(),
      v2Cache,
      200,
      DEFAULT_V2_GATE_CONFIG,
    ).actions;
    const mdpCache = new PoolStatsCache(engine, wand, ilvl, targets, pb, lockCtx);
    const mdpKey = stateToMdpKey(item, targets);
    const mdpActs = actionsForMdpState(
      mdpKey,
      createFreshMdpState(),
      wand,
      ilvl,
      targets,
      mdpCache,
      200,
    );
    return { lockCtx, v2State, v2Acts, mdpKey, mdpActs };
  }

  it("matches exact joint (side, lock) and Chaos/Erasure/Annul/Essence parity for prefix-carrier and mirror suffix-carrier items", () => {
    assert.ok(
      prefCarrier !== undefined &&
        suffCarrier !== undefined &&
        plainPref !== undefined &&
        plainSuff !== undefined &&
        fracAnchorMod !== undefined &&
        plainPref2 !== undefined,
    );

    // (a) Prefix carrier + 1 suffix junk (+ fractured prefix anchor -> 3 mods, remJunkP=1, remJunkS=1)
    const prefCarrierItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fracAnchorMod, { fractured: true }),
        craftingModFromEntry(prefCarrier),
        makePlainMod(plainSuff),
      ],
    });
    const prefRes = buildSolversForState(prefCarrierItem);
    assert.equal(prefRes.lockCtx.carrierCount, 1);
    assert.equal(prefRes.lockCtx.carrierSide, "prefix");
    assert.equal(prefRes.lockCtx.lockFractured, false);

    // Essence of the Abyss: Sinistral=100% clear, Dextral=0% clear, bare={(prefix,unlocked):0.5, (suffix,locked):0.5}
    for (const [label, acts] of [
      ["ssp_v2", prefRes.v2Acts],
      ["mdp", prefRes.mdpActs],
    ] as const) {
      const sinAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Sinistral Crystallisation"),
      );
      const dexAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Dextral Crystallisation"),
      );
      const bareAbyss = acts.find(
        (a) => a.leverName === "Essence of the Abyss" && a.omens.length === 0,
      );
      assert.ok(sinAbyss !== undefined && dexAbyss !== undefined && bareAbyss !== undefined);
      assertJointMarkDist(sinAbyss.transitions, { "prefix:unlocked": 1.0 }, `${label}:pref:sin`);
      assertJointMarkDist(dexAbyss.transitions, { "suffix:locked": 1.0 }, `${label}:pref:dex`);
      assertJointMarkDist(
        bareAbyss.transitions,
        { "prefix:unlocked": 0.5, "suffix:locked": 0.5 },
        `${label}:pref:bare`,
      );

      // Annulment: Sinistral=100% clear, Dextral=0% clear, bare=50% (prefix removed -> unlocked, suffix removed -> locked)
      const sinAnn = acts.find(
        (a) =>
          a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Sinistral Annulment"),
      );
      const dexAnn = acts.find(
        (a) => a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Dextral Annulment"),
      );
      assert.ok(sinAnn !== undefined && dexAnn !== undefined);
      approxEq(
        sinAnn.transitions.reduce((s, [ns, p]) => s + (ns.hasStartingTagLock === true ? 0 : p), 0),
        1.0,
        1e-12,
        `${label}:sinAnn`,
      );
      approxEq(
        dexAnn.transitions.reduce((s, [ns, p]) => s + (ns.hasStartingTagLock === true ? 0 : p), 0),
        0.0,
        1e-12,
        `${label}:dexAnn`,
      );

      // Chaos & Sinistral/Dextral Erasure hit probability vs single-step engine (< 1e-12)
      for (const [omens, tag] of [
        [[], "nakedChaos"],
        [["Omen of Sinistral Erasure"], "sinErasure"],
        [["Omen of Dextral Erasure"], "dexErasure"],
      ] as const) {
        const ev = engine.evaluateAction(
          prefCarrierItem,
          tIgnite.matchingModIds,
          "Chaos Orb",
          omens,
        );
        const act = acts.find(
          (a) =>
            a.leverName === "Chaos Orb" &&
            a.omens.length === omens.length &&
            omens.every((o) => a.omens.includes(o)),
        );
        assert.ok(act !== undefined, `${label} missing Chaos Orb + ${tag}`);
        sumUnit(act.transitions);
        const hitP = act.transitions
          .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
          .reduce((s, [, p]) => s + p, 0);
        approxEq(hitP, ev.hitProbability, 1e-12, `${label}:pref:${tag}`);
        if (tag === "dexErasure") {
          approxEq(hitP, 0, 1e-12, `${label}:dexErasure must stay locked (0% ignite hit)`);
        } else {
          assert.ok(hitP > 0, `${label}:${tag} must unlock and allow Ignite hit`);
        }
      }
    }

    // (b) Mirror case: suffix carrier + 1 plain prefix junk (+ fractured prefix anchor)
    const suffCarrierItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fracAnchorMod, { fractured: true }),
        makePlainMod(plainPref2),
        craftingModFromEntry(suffCarrier),
      ],
    });
    const suffRes = buildSolversForState(suffCarrierItem);
    assert.equal(suffRes.lockCtx.carrierCount, 1);
    assert.equal(suffRes.lockCtx.carrierSide, "suffix");

    for (const [label, acts] of [
      ["ssp_v2", suffRes.v2Acts],
      ["mdp", suffRes.mdpActs],
    ] as const) {
      const sinAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Sinistral Crystallisation"),
      );
      const dexAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Dextral Crystallisation"),
      );
      const bareAbyss = acts.find(
        (a) => a.leverName === "Essence of the Abyss" && a.omens.length === 0,
      );
      assert.ok(sinAbyss !== undefined && dexAbyss !== undefined && bareAbyss !== undefined);
      assertJointMarkDist(sinAbyss.transitions, { "prefix:locked": 1.0 }, `${label}:suff:sin`);
      assertJointMarkDist(dexAbyss.transitions, { "suffix:unlocked": 1.0 }, `${label}:suff:dex`);
      assertJointMarkDist(
        bareAbyss.transitions,
        { "prefix:locked": 0.5, "suffix:unlocked": 0.5 },
        `${label}:suff:bare`,
      );

      for (const [omens, tag, required] of [
        [[], "nakedChaos", true],
        [["Omen of Dextral Erasure"], "dexErasure", true],
        [["Omen of Sinistral Erasure"], "sinErasure", false],
      ] as const) {
        const ev = engine.evaluateAction(
          suffCarrierItem,
          tIgnite.matchingModIds,
          "Chaos Orb",
          omens,
        );
        const act = acts.find(
          (a) =>
            a.leverName === "Chaos Orb" &&
            a.omens.length === omens.length &&
            omens.every((o) => a.omens.includes(o)),
        );
        if (!required && act === undefined) continue;
        assert.ok(act !== undefined, `${label} missing mirror Chaos Orb + ${tag}`);
        const hitP = act.transitions
          .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
          .reduce((s, [, p]) => s + p, 0);
        approxEq(hitP, ev.hitProbability, 1e-12, `${label}:suff:${tag}`);
      }
    }
  });

  it("matches exact 2-prefix-junk + 1-suffix-junk distractor probabilities against single-step and Monte Carlo", () => {
    assert.ok(
      prefCarrier !== undefined &&
        plainPref2 !== undefined &&
        plainSuff !== undefined &&
        fracAnchorMod !== undefined,
    );
    // 2 removable prefix junk (1 carrier + 1 plain) + 1 removable suffix junk (+ fractured prefix anchor -> 3P/1S)
    const distractorItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fracAnchorMod, { fractured: true }),
        craftingModFromEntry(prefCarrier),
        makePlainMod(plainPref2),
        makePlainMod(plainSuff),
      ],
    });
    const res = buildSolversForState(distractorItem);
    assert.equal(res.lockCtx.carrierCount, 1);
    assert.equal(res.lockCtx.carrierSide, "prefix");

    for (const [label, acts] of [
      ["ssp_v2", res.v2Acts],
      ["mdp", res.mdpActs],
    ] as const) {
      const sinAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Sinistral Crystallisation"),
      );
      const dexAbyss = acts.find(
        (a) =>
          a.leverName === "Essence of the Abyss" &&
          a.omens.includes("Omen of Dextral Crystallisation"),
      );
      const bareAbyss = acts.find(
        (a) => a.leverName === "Essence of the Abyss" && a.omens.length === 0,
      );
      assert.ok(sinAbyss !== undefined && dexAbyss !== undefined && bareAbyss !== undefined);
      // Sinistral=50% clear, Dextral=0% clear, bare={(prefix,unlocked):1/3, (prefix,locked):1/3, (suffix,locked):1/3}
      assertJointMarkDist(
        sinAbyss.transitions,
        { "prefix:unlocked": 0.5, "prefix:locked": 0.5 },
        `${label}:dist:sin`,
      );
      assertJointMarkDist(dexAbyss.transitions, { "suffix:locked": 1.0 }, `${label}:dist:dex`);
      assertJointMarkDist(
        bareAbyss.transitions,
        { "prefix:unlocked": 1 / 3, "prefix:locked": 1 / 3, "suffix:locked": 1 / 3 },
        `${label}:dist:bare`,
      );

      // Naked Chaos + Sinistral/Dextral Erasure exact < 1e-12 parity with pool/engine
      for (const omens of [
        [],
        ["Omen of Sinistral Erasure"],
        ["Omen of Dextral Erasure"],
      ] as const) {
        const ev = engine.evaluateAction(
          distractorItem,
          tIgnite.matchingModIds,
          "Chaos Orb",
          omens,
        );
        const act = acts.find(
          (a) =>
            a.leverName === "Chaos Orb" &&
            a.omens.length === omens.length &&
            omens.every((o) => a.omens.includes(o)),
        );
        assert.ok(act !== undefined);
        const hitP = act.transitions
          .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
          .reduce((s, [, p]) => s + p, 0);
        approxEq(hitP, ev.hitProbability, 1e-12, `${label}:dist:chaos:${omens.join("+")}`);
      }
    }

    // Seeded Monte Carlo verification for bare Essence of the Abyss joint (abyssMarkSide, carrierCleared)
    const rng = Xorshift64Star.fromSeed(202612281);
    const nSims = 6_000;
    const counts: Record<string, number> = {
      "prefix:unlocked": 0,
      "prefix:locked": 0,
      "suffix:locked": 0,
      "suffix:unlocked": 0,
    };
    for (let i = 0; i < nSims; i += 1) {
      const nxt = engine.sampleTransition(
        distractorItem,
        "Essence of the Abyss",
        [],
        new Set<string>(),
        rng,
      );
      const mark = nxt.mods.find((m) => m.isAbyssMark);
      assert.ok(mark !== undefined);
      const locked = nxt.mods.some((m) => m.modId === prefCarrier.modId);
      const key = `${mark.affixSide}:${locked ? "locked" : "unlocked"}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    assert.equal(
      counts["suffix:unlocked"],
      0,
      "MC must produce 0 impossible (suffix, unlocked) outcomes",
    );
    assert.ok(zScore((counts["prefix:unlocked"] ?? 0) / nSims, 1 / 3, nSims) < 4.0);
    assert.ok(zScore((counts["prefix:locked"] ?? 0) / nSims, 1 / 3, nSims) < 4.0);
    assert.ok(zScore((counts["suffix:locked"] ?? 0) / nSims, 1 / 3, nSims) < 4.0);
  });

  it("enforces lockFractured immunity, carrierCount>=2 non-clear, and coupled desecratedCarriesLock across prefix/suffix", () => {
    assert.ok(
      prefCarrier !== undefined &&
        suffCarrier !== undefined &&
        plainPref2 !== undefined &&
        plainSuff !== undefined &&
        fracAnchorMod !== undefined,
    );

    // (d) Fractured non-target carrier -> 0% lock clear across ALL sides in both ssp_v2 and mdp
    const fracCarrierItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(prefCarrier, { fractured: true }),
        makePlainMod(plainPref2),
        makePlainMod(plainSuff),
      ],
    });
    const fracCtx = extractStartingTagLockContext(wand.tags, fracCarrierItem.mods, [tIgnite]);
    assert.equal(fracCtx.lockFractured, true);
    assert.equal(fracCtx.carrierSide, null);
    const mdpFracCache = new PoolStatsCache(engine, wand, ilvl, [tIgnite], pb, fracCtx);
    const mdpFracActs = actionsForMdpState(
      stateToMdpKey(fracCarrierItem, [tIgnite]),
      createFreshMdpState(),
      wand,
      ilvl,
      [tIgnite],
      mdpFracCache,
      200,
    );
    for (const act of mdpFracActs.filter(
      (a) =>
        a.leverName === "Essence of the Abyss" ||
        a.leverName === "Chaos Orb" ||
        a.leverName === "Orb of Annulment",
    )) {
      assert.ok(
        act.transitions.every(([ns]) => ns.hasStartingTagLock === true),
        `Fractured carrier must remain locked under ${act.leverName} + ${act.omens.join("+")}`,
      );
    }

    // (e) carrierCount >= 2 (1 prefix carrier + 1 suffix carrier + fractured anchor) -> 0% clear on single removal
    const twoCarriersItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fracAnchorMod, { fractured: true }),
        craftingModFromEntry(prefCarrier),
        craftingModFromEntry(suffCarrier),
      ],
    });
    const twoRes = buildSolversForState(twoCarriersItem);
    assert.equal(twoRes.lockCtx.carrierCount, 2);
    assert.equal(twoRes.lockCtx.carrierSide, null);
    for (const [label, acts] of [
      ["ssp_v2", twoRes.v2Acts],
      ["mdp", twoRes.mdpActs],
    ] as const) {
      for (const act of acts.filter(
        (a) => a.leverName === "Essence of the Abyss" || a.leverName === "Orb of Annulment",
      )) {
        assert.ok(
          act.transitions.every(([ns]) => ns.hasStartingTagLock === true),
          `${label}: carrierCount=2 must never clear lock on 1 removal (${act.leverName} + ${act.omens.join("+")})`,
        );
      }
    }

    // (f) desecratedCarriesLock on prefix + 1 suffix junk: Sinistral clears BOTH atomically, Dextral clears NEITHER
    const desLockPrefItem = createCraftingState(wand, ilvl, {
      rarity: "RARE",
      mods: [
        craftingModFromEntry(fracAnchorMod, { fractured: true }),
        craftingModFromEntry(prefCarrier, { isDesecrated: true }),
        makePlainMod(plainSuff),
      ],
    });
    const desRes = buildSolversForState(desLockPrefItem);
    assert.equal(desRes.lockCtx.isDesecrated, true);
    assert.equal(desRes.lockCtx.carrierSide, "prefix");
    for (const [label, acts] of [
      ["ssp_v2", desRes.v2Acts],
      ["mdp", desRes.mdpActs],
    ] as const) {
      const sinAnn = acts.find(
        (a) =>
          a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Sinistral Annulment"),
      );
      const dexAnn = acts.find(
        (a) => a.leverName === "Orb of Annulment" && a.omens.includes("Omen of Dextral Annulment"),
      );
      const bareChaos = acts.find((a) => a.leverName === "Chaos Orb" && a.omens.length === 0);
      assert.ok(sinAnn !== undefined && dexAnn !== undefined && bareChaos !== undefined);
      assert.ok(
        sinAnn.transitions.every(([ns]) => !ns.hasDesecrated && ns.hasStartingTagLock !== true),
        `${label}: Sinistral Annul on prefix desecrated carrier must clear both flags atomically`,
      );
      assert.ok(
        dexAnn.transitions.every(([ns]) => ns.hasDesecrated && ns.hasStartingTagLock === true),
        `${label}: Dextral Annul on suffix junk must leave prefix desecrated carrier intact`,
      );
      const evChaos = engine.evaluateAction(
        desLockPrefItem,
        tIgnite.matchingModIds,
        "Chaos Orb",
        [],
      );
      const chaosHit = bareChaos.transitions
        .filter(([ns]) => (ns.hitMask & 0b10) !== 0)
        .reduce((s, [, p]) => s + p, 0);
      approxEq(chaosHit, evChaos.hitProbability, 1e-12, `${label}:desLockPref:bareChaos`);
    }
  });
});
