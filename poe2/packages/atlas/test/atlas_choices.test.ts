// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AtlasPriceBook,
  type AtlasPriceQuote,
  collectChoicePriceKeys,
  ECONOMIC_CHOICE_NODE_SPECS,
  loadAtlasStore,
  rankAtlasChoices,
} from "../src/index.js";

function makeSnapshotPriceBook(
  realm: "global" | "cn",
  pricesEx: Readonly<Record<string, number>>,
  divineRateEx = 338.84,
): AtlasPriceBook {
  const quotesByKey = new Map<string, AtlasPriceQuote>();
  for (const [key, exalted] of Object.entries(pricesEx)) {
    quotesByKey.set(key, {
      key,
      exalted,
      divine: Number((exalted / divineRateEx).toFixed(6)),
      source: realm === "cn" ? "poecurrency_cn" : "ggg_cx_api",
      volumeDiv: realm === "global" ? 100 : undefined,
      thinBookWarning: false,
      lowConfidence: false,
    });
  }
  return {
    realm,
    league: "Conquerors of Wraeclast",
    divineRateEx,
    chaosRateEx: pricesEx.chaos_orb ?? null,
    quotesByKey,
    missingKeys: [],
    sourceSummary: realm === "cn" ? "poecurrency_cn" : "ggg_cx_api",
    stale: false,
    cacheHit: false,
    warnings: [],
  };
}

describe("@pob4agents/atlas 47 variantEffects multi-choice live-price ranker", () => {
  const store = loadAtlasStore();

  it("verifies all 47 variantEffects nodes exist and every economic spec key/effectId is valid in SSOT", () => {
    const allChoices = rankAtlasChoices(
      store,
      makeSnapshotPriceBook("global", { exalted_orb: 1, chaos_orb: 14.37 }),
      { includeStructural: true },
    );
    assert.equal(allChoices.totalVariantNodesInAtlas, 47);
    assert.equal(allChoices.nodes.length, 47);

    // Every spec nodeId and effectId must match real atlas_1_0.json.gz
    for (const spec of ECONOMIC_CHOICE_NODE_SPECS) {
      const node = store.atlasById.get(spec.nodeId);
      assert.ok(node !== undefined, `Spec node ${spec.nodeId} missing in atlas_1_0.json.gz`);
      const realEffectIds = new Set((node.variants ?? []).map((v) => v.effectId));
      for (const effKey of Object.keys(spec.effects)) {
        const effId = Number.parseInt(effKey, 10);
        assert.ok(
          realEffectIds.has(effId),
          `Spec effectId ${effId} missing on node [${spec.nodeId}] ${node.nameEn}`,
        );
      }
    }

    // Every explicitly referenced CX key must exist in cx_catalog_1_0.json.gz
    for (const key of collectChoicePriceKeys()) {
      assert.ok(store.cxByKey.has(key), `Choice spec references unknown CX key '${key}'`);
    }
  });

  it("flags Swamp Mastery Chaos->Exalted as red-card pitfall and ranks Exalted->Chaos #1", () => {
    const book = makeSnapshotPriceBook("global", {
      exalted_orb: 1,
      chaos_orb: 14.37,
      regal_orb: 0.25,
      orb_of_alchemy: 0.9,
      breachstone: 177.58,
      fracturing_orb: 180,
      greater_exalted_orb: 16.5,
      perfect_exalted_orb: 1200,
      greater_chaos_orb: 30,
      perfect_chaos_orb: 120,
      greater_regal_orb: 2,
      perfect_regal_orb: 12,
      orb_of_transmutation: 0.05,
      greater_orb_of_transmutation: 0.3,
      orb_of_augmentation: 0.05,
      greater_orb_of_augmentation: 0.3,
    });

    const ranked = rankAtlasChoices(store, book, { nodeIds: [49430, 54111, 717, 63846, 35272] });
    const swamp = ranked.nodes.find((n) => n.nodeId === 49430);
    assert.ok(swamp !== undefined);
    // 15% Exalted -> Chaos (+2.0055 E) is recommended #1
    assert.equal(swamp.recommendedEffectId, 60555);
    assert.equal(swamp.options[0]?.effectId, 60555);
    assert.ok((swamp.options[0]?.scoreEx ?? 0) > 2.0);
    // 30% Chaos -> Exalted (-4.011 E) is flagged as red-card pitfall and ranked last!
    assert.deepEqual(swamp.pitfallEffectIds, [12379]);
    const trapOpt = swamp.options.find((o) => o.effectId === 12379);
    assert.equal(trapOpt?.pitfall, true);
    assert.ok(trapOpt?.pitfallReason?.includes("[避坑红牌]"));
    assert.equal(trapOpt?.rank, swamp.options.length);

    // Desert Mastery: Alchemy (0.9) > Regal (0.25) -> Regal->Alchemy recommended, Alchemy->Regal pitfall
    const desert = ranked.nodes.find((n) => n.nodeId === 54111);
    assert.equal(desert?.recommendedEffectId, 2700);
    assert.deepEqual(desert?.pitfallEffectIds, [57465]);

    // Tear Open the Rift: opportunity cost (-177.58 E) ranks below recommended structural option (22696)
    const rift = ranked.nodes.find((n) => n.nodeId === 63846);
    assert.equal(rift?.recommendedEffectId, 22696);
    assert.equal(rift?.options[0]?.effectId, 22696);
    assert.equal(rift?.options[0]?.rank, 1);
    assert.equal(rift?.options[1]?.effectId, 63198);
    assert.equal(rift?.options[1]?.rank, 2);
    assert.equal(rift?.options[1]?.scoreEx, -177.58);

    // Gift of the Cleansed: 5% Fracturing Orb = +9.0 E
    const cleansed = ranked.nodes.find((n) => n.nodeId === 35272);
    assert.equal(cleansed?.recommendedEffectId, 38874);
    assert.equal(cleansed?.options[0]?.scoreEx, 9);
  });

  it("ranks Essence 7-pick & 8-pick strictly by live basket prices and exposes missing CN quotes explicitly", () => {
    const book = makeSnapshotPriceBook("cn", {
      greater_essence_of_battle: 40,
      perfect_essence_of_battle: 260, // avg 150
      greater_essence_of_haste: 80,
      perfect_essence_of_haste: 520,
      greater_essence_of_alacrity: 60,
      perfect_essence_of_alacrity: 340, // avg 250 -> #1!
      greater_essence_of_sorcery: 10,
      perfect_essence_of_sorcery: 30, // avg 20
      greater_essence_of_the_body: 15,
      perfect_essence_of_the_body: 85, // avg 50
      greater_essence_of_ruin: 70,
      perfect_essence_of_ruin: 330, // avg 200 -> #1 in 8-pick!
    });

    const res = rankAtlasChoices(store, book, { nodeIds: [26988, 63810] });
    const sevenPick = res.nodes.find((n) => n.nodeId === 26988);
    assert.equal(sevenPick?.recommendedEffectId, 6806); // Haste/Alacrity
    assert.equal(sevenPick?.options[0]?.effectId, 6806);
    assert.equal(sevenPick?.options[0]?.scoreEx, 250);
    assert.equal(sevenPick?.options[1]?.effectId, 3847); // Battle = 150

    // Unpriced options explicitly list missing keys rather than fabricating 0 or global prices!
    const unpricedOpt = sevenPick?.options.find((o) => o.effectId === 41202);
    assert.equal(unpricedOpt?.scoreEx, null);
    assert.ok(unpricedOpt?.missingKeys.includes("perfect_essence_of_the_infinite"));

    const eightPick = res.nodes.find((n) => n.nodeId === 63810);
    assert.equal(eightPick?.recommendedEffectId, 46407); // Ruin = 200
    assert.ok(res.missingKeys.length > 0);
  });
});
