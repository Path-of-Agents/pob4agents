// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bitmaskWordCount,
  buildBlockedFamilyMaskFromNames,
  compileModPoolIndex,
  createDynamicBitmask,
  filterCompiledPoolIndices,
  hasBitmaskBit,
  hasBitmaskOverlap,
  setBitmaskBit,
  spellLockMaskFromTags,
} from "../src/catalog/bitmask_index.js";
import {
  CraftDataStore,
  CraftSspV2Solver,
  craftingModFromEntry,
  createCraftingState,
  exactBossOmenUnveilProb,
  exactThreeChoiceUnveilProb,
  exactTwoDrawAddProb,
  filterPoolWithFamilyExemption,
  ModPoolEngine,
  PoolStatsCache,
  PriceBook,
  resolveGoalSet,
  withFracturedMod,
} from "../src/index.js";
import { catalysingModWeight } from "../src/rules/catalyst_rules.js";
import {
  extractStartingTagLockContext,
  guaranteedAddsTagsForTarget,
  isModTagEligible,
  resolveDynamicEffectiveTags,
} from "../src/rules/dynamic_tags.js";
import { compileJackpotPoolForBase } from "../src/ssp_v2/jackpot_whitelist.js";
import { OrderBookPriceModel } from "../src/ssp_v2/orderbook_prices.js";
import { V2PoolCache } from "../src/ssp_v2/pool_cache.js";
import type { ModEntry, TargetSpec } from "../src/types.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

const EPS = 1e-12;

function refNormalAddProbs(
  pool: readonly ModEntry[],
  baseTags: readonly string[],
  ilvl: number,
  targets: readonly TargetSpec[],
  openP: boolean,
  openS: boolean,
  floor: number,
  hitMask: number,
  catalystTag: string | null,
  catalystQuality: number,
  startingExtraTags?: readonly string[],
): { readonly hitProbs: Map<number, number>; readonly rawTotalWeight: number } {
  const baseTagSet = new Set<string>([...baseTags, "default"]);
  const targetAdds = targets.map(guaranteedAddsTagsForTarget);
  const { effectiveTags } = resolveDynamicEffectiveTags(
    baseTagSet,
    hitMask,
    targetAdds,
    startingExtraTags,
  );
  const blocked = new Set<string>();
  for (let i = 0; i < targets.length; i += 1) {
    if ((hitMask & (1 << i)) !== 0) {
      const fam = targets[i]?.familyId;
      if (fam !== undefined) blocked.add(fam);
    }
  }
  const pre: ModEntry[] = [];
  for (const m of pool) {
    const sideOk = (m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS);
    if (!sideOk || m.weight <= 0) continue;
    if (m.families.some((f) => blocked.has(f))) continue;
    if (!isModTagEligible(m, effectiveTags)) continue;
    pre.push(m);
  }
  const mods = filterPoolWithFamilyExemption(pre, ilvl, floor);
  const wOf = (m: ModEntry): number =>
    catalystTag !== null && catalystQuality > 0 && m.modTags.includes(catalystTag)
      ? catalysingModWeight(m.weight, catalystQuality)
      : m.weight;
  let totW = 0;
  for (const m of mods) totW += wOf(m);
  const hitProbs = new Map<number, number>();
  for (let i = 0; i < targets.length; i += 1) {
    if ((hitMask & (1 << i)) !== 0) continue;
    const t = targets[i];
    if (t === undefined) continue;
    let wi = 0;
    for (const m of mods) {
      if (t.matchingModIds.has(m.modId)) wi += wOf(m);
    }
    if (wi > 0) hitProbs.set(i, Math.min(1.0, wi / Math.max(1, totW)));
  }
  return { hitProbs, rawTotalWeight: totW };
}

function makeSyntheticMod(idx: number, opts?: Partial<ModEntry>): ModEntry {
  const fam = opts?.familyId ?? `Family_${idx}`;
  return {
    modId: opts?.modId ?? `SynthMod_${idx}`,
    modType: opts?.modType ?? `SynthType_${idx}`,
    familyId: fam,
    families: opts?.families ?? [fam],
    baseGroupSlug: "SyntheticBase",
    sourcePool: opts?.sourcePool ?? "normal",
    affixSide: opts?.affixSide ?? (idx % 2 === 0 ? "prefix" : "suffix"),
    affixName: `Affix_${idx}`,
    internalRankAsc: 1,
    displayTier: 1,
    requiredLevel: opts?.requiredLevel ?? 1 + (idx % 80),
    weight: opts?.weight ?? 500 + (idx % 7) * 100,
    weightConfidence: opts?.weightConfidence ?? "verified_community",
    bossTag: opts?.bossTag ?? null,
    currencyName: null,
    isAlloy: false,
    removesMod: false,
    addsTags: opts?.addsTags ?? [],
    modTags: opts?.modTags ?? [],
    statText: opts?.statText ?? `+(10-20) to Synthetic Stat ${idx}`,
    isCraftedPool: false,
  };
}

describe("bitmask pool index exact parity, multi-word boundaries & PR #488/#493 mechanics", () => {
  it("supports >128 distinct family IDs across 5 Uint32Array words with exact boundary isolation", () => {
    const familyCount = 160;
    assert.equal(bitmaskWordCount(familyCount), 5);
    const mods: ModEntry[] = [];
    for (let i = 0; i < familyCount; i += 1) {
      mods.push(makeSyntheticMod(i));
    }
    // Add prototype-polluting family names to guarantee Map safety
    mods.push(
      makeSyntheticMod(200, {
        modId: "ProtoMod_ctor",
        familyId: "constructor",
        families: ["constructor", "__proto__", "toString"],
      }),
    );

    const idx = compileModPoolIndex(mods);
    assert.ok(idx.familyCount >= 163);
    assert.equal(idx.familyWordCount, bitmaskWordCount(idx.familyCount));

    // Block exact word-boundary bits: word 0 (0, 31), word 1 (32, 63), word 2 (64, 95),
    // word 3 (96, 127), word 4 (128, 159), plus prototype property key "__proto__".
    const blockedNames = [
      "Family_0",
      "Family_31",
      "Family_32",
      "Family_63",
      "Family_64",
      "Family_95",
      "Family_96",
      "Family_127",
      "Family_128",
      "Family_159",
      "__proto__",
    ];
    const blockedSet = new Set(blockedNames);
    const blockedMask = buildBlockedFamilyMaskFromNames(idx, blockedNames);

    // Verify zero bit bleed onto immediate neighbor IDs (1, 30, 33, 62, 65, 94, 97, 126, 129, 158)
    for (const id of [0, 31, 32, 63, 64, 95, 96, 127, 128, 159]) {
      const fid = idx.familyToId.get(`Family_${id}`);
      assert.ok(fid !== undefined);
      assert.equal(hasBitmaskBit(blockedMask, fid), true, `bit ${id} must be set`);
    }
    for (const id of [1, 30, 33, 62, 65, 94, 97, 126, 129, 158]) {
      const fid = idx.familyToId.get(`Family_${id}`);
      assert.ok(fid !== undefined);
      assert.equal(hasBitmaskBit(blockedMask, fid), false, `neighbor bit ${id} must stay 0`);
    }

    // Compare bitmask filtering against reference set filtering across multiple floors & sides
    for (const floor of [1, 35, 65]) {
      for (const [openP, openS] of [
        [true, true],
        [true, false],
        [false, true],
      ] as const) {
        const fastIdx = filterCompiledPoolIndices(idx, {
          openP,
          openS,
          ilvl: 82,
          minModLevel: floor,
          blockedFamilyMask: blockedMask,
          effectiveSpellLockMask: 0,
        });
        const fastIds = Array.from(fastIdx, (i) => idx.mods[i]?.modId);

        const refPre = mods.filter(
          (m) =>
            ((m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS)) &&
            m.weight > 0 &&
            !m.families.some((f) => blockedSet.has(f)),
        );
        const refIds = filterPoolWithFamilyExemption(refPre, 82, floor).map((m) => m.modId);
        assert.deepEqual(fastIds, refIds);
      }
    }

    // Verify dynamic bitmask overlap helper across high words (>128)
    const mA = createDynamicBitmask(200);
    const mB = createDynamicBitmask(200);
    setBitmaskBit(mA, 159);
    setBitmaskBit(mB, 158);
    assert.equal(hasBitmaskOverlap(mA, mB), false);
    setBitmaskBit(mB, 159);
    assert.equal(hasBitmaskOverlap(mA, mB), true);
  });

  it("matches set-based reference (< 1e-12) across Wand addsTags locks, DecayInfluence carve-out & StartingTagLock", () => {
    const engine = loadRealEngine();
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);

    // 1. DecayInfluenceWitherMagnitude1 carve-out vs standard WitheredEffect under no_chaos_spell_mods
    const synthMods: ModEntry[] = [
      makeSyntheticMod(0, {
        modId: "DecayInfluenceWitherMagnitude1",
        familyId: "WitheredEffect",
        families: ["WitheredEffect"],
        modTags: ["chaos"],
        statText: "(15-24)% increased Withered Magnitude",
      }),
      makeSyntheticMod(1, {
        modId: "WitherEffect1",
        familyId: "WitheredEffect",
        families: ["WitheredEffect"],
        modTags: ["chaos"],
        statText: "(10-15)% increased Withered Effect",
      }),
      makeSyntheticMod(2, {
        modId: "IgniteChanceIncrease1",
        familyId: "IgniteChanceIncrease",
        families: ["IgniteChanceIncrease"],
        modTags: ["fire"],
        statText: "(20-30)% increased Chance to Ignite",
      }),
    ];
    const synthIdx = compileModPoolIndex(synthMods);
    const chaosLock = spellLockMaskFromTags(["no_chaos_spell_mods"]);
    const chaosAllowed = Array.from(
      filterCompiledPoolIndices(synthIdx, {
        openP: true,
        openS: true,
        ilvl: 82,
        minModLevel: 1,
        blockedFamilyMask: new Uint32Array(0),
        effectiveSpellLockMask: chaosLock,
      }),
      (i) => synthIdx.mods[i]?.modId,
    );
    assert.deepEqual(chaosAllowed, ["DecayInfluenceWitherMagnitude1", "IgniteChanceIncrease1"]);

    // 2. Real Attuned Wand pool with dynamic addsTags + fractured non-target starting lock
    const wand = engine.resolveBase("Attuned Wand");
    const wandMods = engine.getModTiers(wand.poe2dbSlug, "normal");
    const goal = resolveGoalSet(engine, wand.poe2dbSlug, 82, {
      mustHave: [
        "T2 + to Level of all Lightning Spell Skills",
        "T2 increased Cast Speed",
        "T2 Gain Extra Lightning Damage",
      ],
    }).resolved;

    const igniteMod = wandMods.find((m) => m.familyId === "IgniteChanceIncrease");
    assert.ok(igniteMod !== undefined);
    const startMods = [withFracturedMod(craftingModFromEntry(igniteMod))];
    const startLockCtx = extractStartingTagLockContext(wand.tags, startMods, goal.allTargets);
    assert.equal(startLockCtx.lockFractured, true);
    assert.ok(startLockCtx.extraTags.includes("no_lightning_spell_mods"));

    const jp = compileJackpotPoolForBase(null, false, wand.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, wand, 82, goal, priceModel, jp, {
      startingTagLock: startLockCtx,
    });
    const mdpCache = new PoolStatsCache(engine, wand, 82, goal.allTargets, pb, startLockCtx);

    for (const useLock of [false, true]) {
      for (const hitMask of [0, 1, 2, 3, 4, 5]) {
        for (const floor of [1, 35, 50, 70]) {
          for (const [openP, openS] of [
            [true, true],
            [true, false],
            [false, true],
          ] as const) {
            const v2 = v2Cache.normalAddProbs(
              openP,
              openS,
              floor,
              hitMask,
              false,
              "RARE",
              false,
              null,
              0,
              useLock,
            );
            const mdp = mdpCache.normalAddProbs(openP, openS, floor, hitMask, useLock);
            const ref = refNormalAddProbs(
              wandMods,
              wand.tags,
              82,
              goal.allTargets,
              openP,
              openS,
              floor,
              hitMask,
              null,
              0,
              useLock ? startLockCtx.extraTags : undefined,
            );

            assert.ok(Math.abs((v2.rawTotalWeight ?? 0) - ref.rawTotalWeight) < EPS);
            for (let t = 0; t < goal.allTargets.length; t += 1) {
              const pV2 = v2.hitProbs.get(t) ?? 0;
              const pMdp = mdp.hitProbs.get(t) ?? 0;
              const pRef = ref.hitProbs.get(t) ?? 0;
              assert.ok(
                Math.abs(pV2 - pRef) < EPS,
                `V2 mismatch t=${t} lock=${useLock} mask=${hitMask} floor=${floor}: ${pV2} vs ${pRef}`,
              );
              assert.ok(
                Math.abs(pMdp - pRef) < EPS,
                `MDP mismatch t=${t} lock=${useLock} mask=${hitMask} floor=${floor}: ${pMdp} vs ${pRef}`,
              );
            }
          }
        }
      }
    }
  });

  it("matches exact reference (< 1e-12) for Catalysts, Boss Omen / dual-omen desecration & Greater Exaltation 2-draw", () => {
    const engine = loadRealEngine();
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);

    const ring = engine.resolveBase("Ruby Ring");
    const ringNormal = engine.getModTiers(ring.poe2dbSlug, "normal");
    const ringDesec = engine.getModTiers(ring.poe2dbSlug, "desecrated");
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, 82, {
      mustHave: ["T2 + to maximum Life", "T2 + to Fire Resistance", "T2 increased Cast Speed"],
    }).resolved;
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, 82, goal, priceModel, jp);
    const mdpCache = new PoolStatsCache(engine, ring, 82, goal.allTargets, pb);

    // 1. Catalysing Exaltation with standard catalyst tag ("life") and non-standard tag ("caster")
    for (const catTag of ["life", "fire", "caster"]) {
      const v2 = v2Cache.normalAddProbs(true, true, 50, 0, false, "RARE", false, catTag, 20, false);
      const ref = refNormalAddProbs(
        ringNormal,
        ring.tags,
        82,
        goal.allTargets,
        true,
        true,
        50,
        0,
        catTag,
        20,
      );
      assert.ok(Math.abs((v2.rawTotalWeight ?? 0) - ref.rawTotalWeight) < EPS);
      for (let t = 0; t < goal.allTargets.length; t += 1) {
        assert.ok(Math.abs((v2.hitProbs.get(t) ?? 0) - (ref.hitProbs.get(t) ?? 0)) < EPS);
      }
    }

    // 2. Desecration + dual-omen (side + Abyssal Echoes) + Boss Omen parity vs reference unveil
    const bossTag =
      ringDesec.find((m) => m.bossTag !== null && m.requiredLevel <= 82)?.bossTag ?? null;
    for (const echoes of [false, true]) {
      for (const bTag of bossTag !== null ? [null, bossTag] : [null]) {
        const v2 = v2Cache.desecrateProbs(true, true, 50, 1, echoes, bTag, false);
        const blocked = new Set([goal.allTargets[0]?.familyId ?? ""]);
        const effTags = new Set<string>([...ring.tags, "default"]);
        const elig: Array<readonly [ModEntry, number]> = [];
        const bossElig: Array<readonly [ModEntry, number]> = [];
        for (const pool of [ringNormal, ringDesec]) {
          const pre = pool.filter(
            (m) =>
              (m.affixSide === "prefix" || m.affixSide === "suffix") &&
              m.weight > 0 &&
              !m.families.some((f) => blocked.has(f)) &&
              isModTagEligible(m, effTags),
          );
          for (const m of filterPoolWithFamilyExemption(pre, 82, 50)) {
            elig.push([m, m.weight]);
            if (bTag !== null && m.sourcePool === "desecrated" && m.bossTag === bTag) {
              bossElig.push([m, 1000]);
            }
          }
        }
        const cumIds = new Set<string>();
        let prevCum = 0;
        const rawPicks = new Map<number, number>();
        for (let i = 0; i < goal.allTargets.length; i += 1) {
          if ((1 & (1 << i)) !== 0) continue;
          for (const id of goal.allTargets[i]?.matchingModIds ?? []) cumIds.add(id);
          const cp =
            bTag !== null
              ? exactBossOmenUnveilProb(bossElig, elig, cumIds)
              : exactThreeChoiceUnveilProb(elig, cumIds);
          const delta = Math.max(0, cp - prevCum);
          if (delta > 1e-12) rawPicks.set(i, delta);
          prevCum = Math.max(prevCum, cp);
        }
        const miss1 = Math.max(0, 1 - prevCum);
        const mult = echoes ? 1 + miss1 : 1;
        for (let i = 0; i < goal.allTargets.length; i += 1) {
          const expected = (rawPicks.get(i) ?? 0) * mult;
          assert.ok(Math.abs((v2.hitProbs.get(i) ?? 0) - expected) < EPS);
        }
      }
    }

    // 3. MDP desecration parity (< 1e-12 vs independent set-based reference, incl. bossTag !== null)
    const mdpBossCandidates: readonly (string | null)[] =
      bossTag !== null ? [null, bossTag] : [null];
    for (const echoes of [false, true]) {
      for (const bTag of mdpBossCandidates) {
        for (const [openP, openS] of [
          [true, true],
          [true, false],
          [false, true],
        ] as const) {
          const hitMask = 1;
          const mdpDes = mdpCache.desecrateProbs(openP, openS, 50, hitMask, bTag, echoes, false);
          const blocked = new Set([goal.allTargets[0]?.familyId ?? ""]);
          const effTags = new Set<string>([...ring.tags, "default"]);
          const pools: ReadonlyArray<readonly [string, readonly ModEntry[]]> =
            bTag !== null
              ? [["desecrated", ringDesec]]
              : [
                  ["normal", ringNormal],
                  ["desecrated", ringDesec],
                ];
          const elig: Array<readonly [ModEntry, number]> = [];
          for (const [pname, src] of pools) {
            const pre = src.filter(
              (m) =>
                (bTag === null || m.bossTag === bTag) &&
                ((m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS)) &&
                !m.families.some((f) => blocked.has(f)) &&
                isModTagEligible(m, effTags) &&
                (bTag !== null && pname === "desecrated" ? 1000 : m.weight) > 0,
            );
            for (const m of filterPoolWithFamilyExemption(pre, 82, 50)) {
              elig.push([m, bTag !== null && pname === "desecrated" ? 1000 : m.weight]);
            }
          }
          if (elig.length === 0) {
            assert.equal(mdpDes.hitProbs.size, 0);
            assert.equal(mdpDes.missPref, 0);
            assert.equal(mdpDes.missSuff, 0);
            continue;
          }
          const cumIds = new Set<string>();
          let prevCum = 0;
          const rawPicks = new Map<number, number>();
          for (let i = 0; i < goal.allTargets.length; i += 1) {
            if ((hitMask & (1 << i)) !== 0) continue;
            for (const id of goal.allTargets[i]?.matchingModIds ?? []) cumIds.add(id);
            const cp = exactThreeChoiceUnveilProb(elig, cumIds);
            const delta = Math.max(0, cp - prevCum);
            if (delta > 1e-12) rawPicks.set(i, delta);
            prevCum = Math.max(prevCum, cp);
          }
          const miss1 = Math.max(0, 1 - prevCum);
          const mult = echoes ? 1 + miss1 : 1;
          const remProb = echoes ? miss1 * miss1 : miss1;
          let ntTot = 0;
          let ntPref = 0;
          let tot = 0;
          let pref = 0;
          for (const [m, w] of elig) {
            tot += w;
            if (m.affixSide === "prefix") pref += w;
            if (!cumIds.has(m.modId)) {
              ntTot += w;
              if (m.affixSide === "prefix") ntPref += w;
            }
          }
          const fracP =
            ntTot > 0
              ? ntPref / ntTot
              : tot > 0
                ? pref / tot
                : openP && !openS
                  ? 1
                  : !openP && openS
                    ? 0
                    : 0.5;
          for (let i = 0; i < goal.allTargets.length; i += 1) {
            const expected = (rawPicks.get(i) ?? 0) * mult;
            assert.ok(Math.abs((mdpDes.hitProbs.get(i) ?? 0) - expected) < EPS);
          }
          assert.ok(Math.abs(mdpDes.missPref - remProb * fracP) < EPS);
          assert.ok(Math.abs(mdpDes.missSuff - remProb * (1 - fracP)) < EPS);
        }
      }
    }
  });

  it("matches exact reference (< 1e-12) for engine.eligiblePool, Greater Exaltation 2-draw, fractional floor & freeze symmetry", () => {
    const engine = loadRealEngine();
    const pb = PriceBook.build();
    const priceModel = new OrderBookPriceModel(pb);

    const ring = engine.resolveBase("Ruby Ring");
    const ringNormal = engine.getModTiers(ring.poe2dbSlug, "normal");
    const ringDesec = engine.getModTiers(ring.poe2dbSlug, "desecrated");
    const goal = resolveGoalSet(engine, ring.poe2dbSlug, 82, {
      mustHave: ["T2 + to maximum Life", "T2 + to Fire Resistance", "T2 increased Cast Speed"],
    }).resolved;
    const jp = compileJackpotPoolForBase(null, false, ring.poe2dbSlug, [], goal.allTargets);
    const v2Cache = new V2PoolCache(engine, ring, 82, goal, priceModel, jp);
    const bossTag =
      ringDesec.find((m) => m.bossTag !== null && m.requiredLevel <= 82)?.bossTag ?? null;

    // 1. Single-step engine.eligiblePool parity (< 1e-12 vs independent set-based reference across
    //    normal, desecrated_combined, bossTag, useCatalyst, and Greater Exaltation 2-draw)
    const heldMod = ringNormal.find((m) => m.affixSide === "suffix" && m.requiredLevel <= 82);
    assert.ok(heldMod !== undefined);
    const startState = createCraftingState(ring, 82, {
      rarity: "RARE",
      quality: 20,
      catalystTag: "life",
      mods: [craftingModFromEntry(heldMod)],
    });
    const eligScenarios: ReadonlyArray<{
      readonly sourcePool: "normal" | "desecrated" | "desecrated_combined";
      readonly minModLevel: number;
      readonly bossTag: string | null;
      readonly useCatalyst: boolean;
    }> = [
      { sourcePool: "normal", minModLevel: 50, bossTag: null, useCatalyst: true },
      { sourcePool: "desecrated_combined", minModLevel: 50, bossTag: null, useCatalyst: false },
      ...(bossTag !== null
        ? [
            {
              sourcePool: "desecrated" as const,
              minModLevel: 1,
              bossTag,
              useCatalyst: false,
            },
          ]
        : []),
    ];
    for (const sc of eligScenarios) {
      const fastPool = engine.eligiblePool(startState, {
        targetRarity: "RARE",
        sourcePool: sc.sourcePool,
        minModLevel: sc.minModLevel,
        bossTag: sc.bossTag,
        useCatalyst: sc.useCatalyst,
      });
      const blocked = new Set(heldMod.families);
      const effTags = new Set<string>([...ring.tags, ...heldMod.addsTags, "default"]);
      const poolList =
        sc.sourcePool === "desecrated_combined"
          ? ([
              ["normal", ringNormal],
              ["desecrated", ringDesec],
            ] as const)
          : sc.sourcePool === "normal"
            ? ([["normal", ringNormal]] as const)
            : ([["desecrated", ringDesec]] as const);
      const refPool: Array<readonly [ModEntry, number]> = [];
      for (const [pname, src] of poolList) {
        const pre = src.filter(
          (m) =>
            (m.affixSide === "prefix" || m.affixSide === "suffix") &&
            (sc.bossTag === null || m.bossTag === sc.bossTag) &&
            !m.families.some((f) => blocked.has(f)) &&
            isModTagEligible(m, effTags) &&
            (sc.bossTag !== null && pname === "desecrated" ? 1000 : m.weight) > 0,
        );
        for (const m of filterPoolWithFamilyExemption(pre, 82, sc.minModLevel)) {
          let w = sc.bossTag !== null && pname === "desecrated" ? 1000 : m.weight;
          if (sc.useCatalyst && m.modTags.includes("life")) {
            w = catalysingModWeight(w, 20);
          }
          refPool.push([m, w]);
        }
      }
      assert.equal(fastPool.length, refPool.length);
      for (let i = 0; i < refPool.length; i += 1) {
        assert.equal(fastPool[i]?.[0].modId, refPool[i]?.[0].modId);
        assert.ok(Math.abs((fastPool[i]?.[1] ?? 0) - (refPool[i]?.[1] ?? 0)) < EPS);
      }
      if (sc.sourcePool === "normal") {
        const lifeTarget = goal.allTargets[0];
        assert.ok(lifeTarget !== undefined);
        const p2Fast = exactTwoDrawAddProb(fastPool, lifeTarget.matchingModIds, 3, 2);
        const p2Ref = exactTwoDrawAddProb(refPool, lifeTarget.matchingModIds, 3, 2);
        assert.ok(Math.abs(p2Fast - p2Ref) < EPS);
      }
    }

    // 5. Guard against fractional floor colliding in numeric cache key (P3-2)
    const pFloor50 = v2Cache.normalAddProbs(true, true, 50, 0, false);
    const pFloor50Half = v2Cache.normalAddProbs(true, true, 50.5, 0, false);
    assert.ok(pFloor50.rawTotalWeight !== undefined && pFloor50Half.rawTotalWeight !== undefined);
    const refFloor50Half = refNormalAddProbs(
      ringNormal,
      ring.tags,
      82,
      goal.allTargets,
      true,
      true,
      50.5,
      0,
      null,
      0,
    );
    assert.ok(Math.abs(pFloor50Half.rawTotalWeight - refFloor50Half.rawTotalWeight) < EPS);

    // 6. End-to-end CraftSspV2Solver stability + cold-vs-hydrated freeze symmetry (P2-3)
    const freshStore = new CraftDataStore(engine.store.catalog);
    assert.equal(Object.isFrozen(freshStore.levers), true);
    assert.equal(Object.isFrozen(freshStore.getCompiledPoolIndex("Rings", "normal").mods), true);
    const snap = freshStore.toPrecompiledSnapshot();
    const hydratedStore = new CraftDataStore(engine.store.catalog, snap);
    assert.equal(Object.isFrozen(hydratedStore.levers), true);
    assert.equal(Object.isFrozen(hydratedStore.getCompiledPoolIndex("Rings", "normal").mods), true);
    const hydratedEngine = new ModPoolEngine(hydratedStore);
    const solverA = new CraftSspV2Solver(engine);
    const solverB = new CraftSspV2Solver(hydratedEngine);
    const repA = solverA.planCraftV2(
      "Ruby Ring",
      82,
      { mustHave: ["T2 + to maximum Life"] },
      { nSims: 30, seed: 7 },
    );
    const repB = solverB.planCraftV2(
      "Ruby Ring",
      82,
      { mustHave: ["T2 + to maximum Life"] },
      { nSims: 30, seed: 7 },
    );
    assert.equal(repA.feasible, repB.feasible);
    assert.equal(repA.routes.length, repB.routes.length);
    for (let i = 0; i < repA.routes.length; i += 1) {
      assert.ok(
        Math.abs((repA.routes[i]?.expectedCostEx ?? 0) - (repB.routes[i]?.expectedCostEx ?? 0)) <
          EPS,
      );
    }
  });
});
