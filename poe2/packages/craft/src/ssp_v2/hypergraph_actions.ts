// SPDX-License-Identifier: GPL-3.0-only
/**
 * CraftSolver v2 (`ssp_v2`) hyperedge action synthesis & adaptive Top-K probability gating.
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 */

import {
  AUGMENT_ORB_FLOORS,
  boneFamilyForSlug,
  CHAOS_ORB_FLOORS,
  CRAFT_VERSION_RULES,
  EXALT_ORB_FLOORS,
  REGAL_ORB_FLOORS,
  TRANSMUTE_ORB_FLOORS,
} from "../rules/version_rules.js";
import type { AffixSide, LeverEntry, WeightConfidence } from "../types.js";
import {
  appendFullRareBoneOverwrite,
  calcProgressProb,
  computeActionExpectedMoneyCost,
  type HyperedgeAction,
  type PushLeverFn,
  pruneParetoDominatedActions,
  pushNormalAddWithOptionalLiquidation,
} from "./action_pruning.js";
import { computeJackpotNetRestartCost } from "./jackpot_whitelist.js";
import { buildAddTransitions, mergeTransitions, type V2PoolCache } from "./pool_cache.js";
import { countJunkSides, encodeV2State } from "./state_codec.js";
import type { HumanGateConfig, SspV2State } from "./types.js";

export type { V2PoolCache } from "./pool_cache.js";
export { computeActionExpectedMoneyCost, type HyperedgeAction };

function appendRareExaltAndDesecrate(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  const base = cache.base;
  const { goalSet } = cache;
  const openP = st.nPref < base.maxPrefixes;
  const openS = st.nSuff < base.maxSuffixes;

  if (openP || openS) {
    const exaltVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean]> = [
      [[], openP, openS],
      [["Omen of Sinistral Exaltation"], openP, false],
      [["Omen of Dextral Exaltation"], false, openS],
    ];
    for (const [lname, floor] of EXALT_ORB_FLOORS) {
      for (const [omens, op, os] of exaltVariants) {
        if (!op && !os) continue;
        pushNormalAddWithOptionalLiquidation(
          st,
          freshState,
          cache,
          pushLever,
          lname,
          omens,
          op,
          os,
          floor,
          "RARE",
        );
      }
    }
  }

  const bfam = boneFamilyForSlug(base.poe2dbSlug);
  if (bfam !== null && !st.hasDesecrated) {
    const boneTiers: Array<{ readonly name: string; readonly minModLevelFloor: number }> = [];
    if (cache.ilvl <= CRAFT_VERSION_RULES.boneMaxItemLevels.gnawed) {
      boneTiers.push({
        name: `Gnawed ${bfam}`,
        minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.gnawed,
      });
    }
    boneTiers.push({
      name: `Preserved ${bfam}`,
      minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.preserved,
    });
    if (cache.ilvl >= CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.ancient) {
      boneTiers.push({
        name: `Ancient ${bfam}`,
        minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.ancient,
      });
    }
    if (openP || openS) {
      const boneVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean, boolean]> = [
        [[], openP, openS, false],
        [["Omen of Sinistral Necromancy"], openP, false, false],
        [["Omen of Dextral Necromancy"], false, openS, false],
        [["Omen of Abyssal Echoes"], openP, openS, true],
      ];
      for (const boneSpec of boneTiers) {
        for (const [omens, op, os, ech] of boneVariants) {
          if (!op && !os) continue;
          const probs = cache.desecrateProbs(op, os, boneSpec.minModLevelFloor, st.hitMask, ech);
          const trans = buildAddTransitions(st, freshState, goalSet, probs, {
            setDesecrated: true,
          });
          pushLever(boneSpec.name, omens, trans, probs.confidence);
        }
      }
      // Side-constrained Necromancy omen on a full side overwrites that side even when opposite side is open
      if (!openP && openS) {
        appendFullRareBoneOverwrite(st, freshState, cache, boneTiers, pushLever, "prefix");
      } else if (openP && !openS) {
        appendFullRareBoneOverwrite(st, freshState, cache, boneTiers, pushLever, "suffix");
      }
    } else {
      appendFullRareBoneOverwrite(st, freshState, cache, boneTiers, pushLever);
    }
  }

  const totalMods = st.nPref + st.nSuff;
  const { fractureMinFracturableMods, desecratedFracturable } =
    CRAFT_VERSION_RULES.singleItemModCaps;
  const nonFracturableCount = !desecratedFracturable && st.hasDesecrated ? 1 : 0;
  const fracturableCount = totalMods - nonFracturableCount;
  const hitIndices: number[] = [];
  for (let i = 0; i < goalSet.allTargets.length; i += 1) {
    if ((st.hitMask & (1 << i)) !== 0) {
      hitIndices.push(i);
    }
  }
  // Conservative lower bound: compressed SspV2State does not track which hit target is Desecrated,
  // so subtract at most 1 potential Desecrated hit when Desecrated modifiers cannot be fractured.
  const fracturableHitCount = Math.max(0, hitIndices.length - nonFracturableCount);
  if (
    fracturableCount >= fractureMinFracturableMods &&
    st.fracturedTargetIdx < 0 &&
    fracturableHitCount > 0
  ) {
    const fracDist: Array<readonly [SspV2State, number]> = [];
    const perHitProb = fracturableHitCount / hitIndices.length / fracturableCount;
    for (const i of hitIndices) {
      fracDist.push([{ ...st, fracturedTargetIdx: i }, perHitProb]);
    }
    const missProb = Math.max(0, (fracturableCount - fracturableHitCount) / fracturableCount);
    if (missProb > 1e-12) {
      fracDist.push([freshState, missProb]);
    }
    pushLever("Fracturing Orb", [], mergeTransitions(fracDist), "exact_deterministic", {
      replacementReturnProb: missProb,
    });
  }
}

function appendRareWhittleAndAnnul(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  const base = cache.base;
  const { goalSet } = cache;
  const { junkP, junkS } = countJunkSides(st, goalSet);
  const junkTot = junkP + junkS;

  if (junkTot > 0 && (st.whittleState === 1 || st.whittleState === 2)) {
    const pSafe = st.whittleState === 1 ? 1.0 : 0.5;
    const pJp = junkP / junkTot;
    for (const [lname, floor] of CHAOS_ORB_FLOORS) {
      const dist: Array<readonly [SspV2State, number]> = [];
      let conf: WeightConfidence = "verified_community";
      let totalJpProb = 0;
      let totalJpResaleW = 0;
      const jpByResale = new Map<number, number>();
      for (const [remP, ws] of [
        [true, pJp],
        [false, 1 - pJp],
      ] as const) {
        if (ws <= 0) continue;
        // Removing the lowest-level junk mod consumes the safe-whittle guarantee for any remaining junk
        const nextWhittle = junkTot - 1 > 0 ? 3 : 0;
        const sub: SspV2State = {
          ...st,
          nPref: st.nPref - (remP ? 1 : 0),
          nSuff: st.nSuff - (remP ? 0 : 1),
          whittleState: nextWhittle,
          heavyPad: junkTot - 1 > 0 ? st.heavyPad : false,
        };
        const probs = cache.normalAddProbs(
          sub.nPref < base.maxPrefixes,
          sub.nSuff < base.maxSuffixes,
          floor,
          st.hitMask,
          sub.heavyPad,
        );
        conf = probs.confidence;
        if (probs.jackpotProb > 0) {
          totalJpProb += pSafe * ws * probs.jackpotProb;
          totalJpResaleW += pSafe * ws * probs.jackpotProb * probs.jackpotAvgResaleEx;
          for (const [jpP, resale] of probs.jackpotOutcomes) {
            jpByResale.set(resale, (jpByResale.get(resale) ?? 0) + pSafe * ws * jpP);
          }
        }
        for (const [ns, p] of buildAddTransitions(sub, freshState, goalSet, probs)) {
          dist.push([ns, pSafe * ws * p]);
        }
      }
      const tieBrickProb = st.whittleState === 2 ? 1 - pSafe : 0;
      if (tieBrickProb > 0) dist.push([freshState, tieBrickProb]);
      const jpOutcomes: Array<readonly [number, number]> = [...jpByResale.entries()].map(
        ([resale, p]) => [p, resale] as const,
      );
      pushLever(lname, ["Omen of Whittling"], mergeTransitions(dist), conf, {
        whittleTieRisk: st.whittleState === 2,
        replacementReturnProb: tieBrickProb + totalJpProb,
        jackpotProb: totalJpProb,
        jackpotResaleEx: totalJpProb > 0 ? totalJpResaleW / totalJpProb : 0,
        jackpotOutcomes: jpOutcomes,
        note:
          st.whittleState === 1
            ? "最低需求等级为废词，削切预兆 100% 精准剔除废词"
            : "废词与目标词最低等级平局，削切存在 50% 误伤风险",
      });
    }
  }
}

function appendAnnulActions(st: SspV2State, cache: V2PoolCache, pushLever: PushLeverFn): void {
  const { goalSet } = cache;
  const { junkP, junkS } = countJunkSides(st, goalSet);
  const junkTot = junkP + junkS;
  const annulVariants: ReadonlyArray<readonly [readonly string[], AffixSide | null]> = [
    [[], null],
    [["Omen of Sinistral Annulment"], "prefix"],
    [["Omen of Dextral Annulment"], "suffix"],
  ];
  for (const [omens, sideOnly] of annulVariants) {
    const remP = sideOnly !== "suffix" ? st.nPref : 0;
    const remS = sideOnly !== "prefix" ? st.nSuff : 0;
    const fracIdx = st.fracturedTargetIdx;
    const fracLock =
      fracIdx >= 0 &&
      (st.hitMask & (1 << fracIdx)) !== 0 &&
      (sideOnly === null || goalSet.allTargets[fracIdx]?.affixSide === sideOnly);
    const remTot = remP + remS - (fracLock ? 1 : 0);
    if (remTot <= 0) continue;
    const dist: Array<readonly [SspV2State, number]> = [];
    if (remP > 0 && junkP > 0) {
      const nextJunk = junkTot - 1;
      dist.push([
        {
          ...st,
          nPref: st.nPref - 1,
          whittleState: nextJunk > 0 ? 3 : 0,
          heavyPad: nextJunk > 0 ? st.heavyPad : false,
        },
        junkP / remTot,
      ]);
    }
    if (remS > 0 && junkS > 0) {
      const nextJunk = junkTot - 1;
      dist.push([
        {
          ...st,
          nSuff: st.nSuff - 1,
          whittleState: nextJunk > 0 ? 3 : 0,
          heavyPad: nextJunk > 0 ? st.heavyPad : false,
        },
        junkS / remTot,
      ]);
    }
    for (let i = 0; i < goalSet.allTargets.length; i += 1) {
      const t = goalSet.allTargets[i];
      if (t === undefined || (st.hitMask & (1 << i)) === 0) continue;
      if (sideOnly !== null && t.affixSide !== sideOnly) continue;
      if (i === fracIdx) continue;
      const dp = t.affixSide === "prefix" ? 1 : 0;
      dist.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << i),
          nPref: st.nPref - dp,
          nSuff: st.nSuff - (1 - dp),
        },
        1.0 / remTot,
      ]);
    }
    pushLever("Orb of Annulment", omens, mergeTransitions(dist), "exact_deterministic");
  }
}

function appendRarePerfectEssences(
  st: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  if (st.hasCrafted || st.nPref + st.nSuff <= 0) return;
  const base = cache.base;
  const { goalSet } = cache;
  const { junkP, junkS } = countJunkSides(st, goalSet);
  const fracIdx = st.fracturedTargetIdx;
  const fracSide =
    fracIdx >= 0 && (st.hitMask & (1 << fracIdx)) !== 0
      ? (goalSet.allTargets[fracIdx]?.affixSide ?? null)
      : null;
  const crystVariants: ReadonlyArray<readonly [readonly string[], AffixSide | null]> = [
    [[], null],
    [["Omen of Sinistral Crystallisation"], "prefix"],
    [["Omen of Dextral Crystallisation"], "suffix"],
  ];

  for (const [idx, plist] of cache.matchingPerfEssences.entries()) {
    if ((st.hitMask & (1 << idx)) !== 0) continue;
    const isP = goalSet.allTargets[idx]?.affixSide === "prefix";
    const dpAdd = isP ? 1 : 0;
    const dsAdd = isP ? 0 : 1;
    for (const lv of plist.slice(0, 2)) {
      for (const [omens, sideOnly] of crystVariants) {
        const remP = sideOnly !== "suffix" ? st.nPref - (fracSide === "prefix" ? 1 : 0) : 0;
        const remS = sideOnly !== "prefix" ? st.nSuff - (fracSide === "suffix" ? 1 : 0) : 0;
        const remTot = remP + remS;
        if (remTot <= 0) continue;
        // When the forced side is already full, removing an opposite-side affix cannot free a slot;
        // never renormalize away opposite-side removals into a free Crystallisation omen.
        if (isP && st.nPref >= base.maxPrefixes && remS > 0) continue;
        if (!isP && st.nSuff >= base.maxSuffixes && remP > 0) continue;
        const dist: Array<readonly [SspV2State, number]> = [];
        const junkTot = junkP + junkS;
        const nextJunkAfterRem = junkTot - 1;
        const nextWhittleAfterJunk =
          nextJunkAfterRem > 0 ? (st.whittleState === 1 ? 3 : st.whittleState) : 0;
        const nextHeavyAfterJunk = nextJunkAfterRem > 0 ? st.heavyPad : false;
        if (
          remP > 0 &&
          junkP > 0 &&
          ((isP && st.nPref - 1 < base.maxPrefixes) || (!isP && st.nSuff < base.maxSuffixes))
        ) {
          dist.push([
            {
              ...st,
              hitMask: st.hitMask | (1 << idx),
              nPref: st.nPref - 1 + dpAdd,
              nSuff: st.nSuff + dsAdd,
              whittleState: nextWhittleAfterJunk,
              heavyPad: nextHeavyAfterJunk,
              hasCrafted: true,
            },
            junkP / remTot,
          ]);
        }
        if (
          remS > 0 &&
          junkS > 0 &&
          ((!isP && st.nSuff - 1 < base.maxSuffixes) || (isP && st.nPref < base.maxPrefixes))
        ) {
          dist.push([
            {
              ...st,
              hitMask: st.hitMask | (1 << idx),
              nPref: st.nPref + dpAdd,
              nSuff: st.nSuff - 1 + dsAdd,
              whittleState: nextWhittleAfterJunk,
              heavyPad: nextHeavyAfterJunk,
              hasCrafted: true,
            },
            junkS / remTot,
          ]);
        }
        for (let hI = 0; hI < goalSet.allTargets.length; hI += 1) {
          const ht = goalSet.allTargets[hI];
          if (ht === undefined || (st.hitMask & (1 << hI)) === 0) continue;
          if (sideOnly !== null && ht.affixSide !== sideOnly) continue;
          if (hI === fracIdx) continue;
          const dp = ht.affixSide === "prefix" ? 1 : 0;
          const np2 = st.nPref - dp + dpAdd;
          const ns2 = st.nSuff - (1 - dp) + dsAdd;
          if (np2 <= base.maxPrefixes && ns2 <= base.maxSuffixes) {
            dist.push([
              {
                ...st,
                hitMask: (st.hitMask & ~(1 << hI)) | (1 << idx),
                nPref: np2,
                nSuff: ns2,
                hasCrafted: true,
              },
              1.0 / remTot,
            ]);
          }
        }
        const pSum = dist.reduce((acc, [, p]) => acc + p, 0);
        if (Math.abs(pSum - 1.0) > 1e-6) continue;
        pushLever(lv.name, omens, mergeTransitions(dist), "exact_deterministic");
      }
    }
  }
}

function appendMagicItemActions(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  const { goalSet } = cache;
  const openP = st.nPref < 1;
  const openS = st.nSuff < 1;
  if (openP || openS) {
    for (const [lname, floor] of AUGMENT_ORB_FLOORS) {
      pushNormalAddWithOptionalLiquidation(
        st,
        freshState,
        cache,
        pushLever,
        lname,
        [],
        openP,
        openS,
        floor,
        "MAGIC",
      );
    }
  }
  const rareOpenP = st.nPref < cache.base.maxPrefixes;
  const rareOpenS = st.nSuff < cache.base.maxSuffixes;
  const regalVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean]> = [
    [[], rareOpenP, rareOpenS],
    [["Omen of Sinistral Coronation"], rareOpenP, false],
    [["Omen of Dextral Coronation"], false, rareOpenS],
  ];
  for (const [lname, floor] of REGAL_ORB_FLOORS) {
    for (const [omens, op, os] of regalVariants) {
      if (!op && !os) continue;
      pushNormalAddWithOptionalLiquidation(
        st,
        freshState,
        cache,
        pushLever,
        lname,
        omens,
        op,
        os,
        floor,
        "RARE",
        "RARE",
      );
    }
  }
  if (!st.hasCrafted) {
    for (const [idx, essList] of cache.matchingEssences.entries()) {
      if ((st.hitMask & (1 << idx)) !== 0) continue;
      const isP = goalSet.allTargets[idx]?.affixSide === "prefix";
      if (isP ? !rareOpenP : !rareOpenS) continue;
      for (const ess of essList.slice(0, 2)) {
        const ns: SspV2State = {
          ...st,
          rarity: "RARE",
          hitMask: st.hitMask | (1 << idx),
          nPref: st.nPref + (isP ? 1 : 0),
          nSuff: st.nSuff + (isP ? 0 : 1),
          hasCrafted: true,
        };
        pushLever(ess.name, [], [[ns, 1.0]], "exact_deterministic");
      }
    }
  }
  if (st.nPref + st.nSuff > 0) {
    appendAnnulActions(st, cache, pushLever);
  }
}

export function synthesizeHyperedgeActions(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  baseCostEx: number,
  _gate: HumanGateConfig,
): {
  readonly actions: HyperedgeAction[];
  readonly gatedOutCount: number;
  readonly usedFallbackExemption: boolean;
} {
  const raw: HyperedgeAction[] = [];
  const { goalSet, priceModel, jackpot } = cache;
  const freshCode = encodeV2State(freshState);
  const stCode = encodeV2State(st);

  const pushLever: PushLeverFn = (leverName, omens, trans, confidence, opts) => {
    if (trans.length === 0) return;
    const lv = cache.resolveLeverSafe(leverName);
    if (lv === null) return;
    const omEntries: LeverEntry[] = [];
    for (const o of omens) {
      const oe = cache.resolveLeverSafe(o);
      if (oe === null) return;
      omEntries.push(oe);
    }
    const price = priceModel.effectiveActionCost(lv, omEntries, 1);
    if (price === null) return;

    let freshReturnProb = 0;
    for (const [ns, p] of trans) {
      if (encodeV2State(ns) === freshCode) freshReturnProb += p;
    }
    const replacementReturnProb = Math.min(freshReturnProb, opts?.replacementReturnProb ?? 0);
    const jpProb = Math.min(replacementReturnProb, opts?.jackpotProb ?? 0);
    const jpResale = opts?.jackpotResaleEx ?? 0;
    const jpOutcomes = opts?.jackpotOutcomes;
    const safeBase = Math.max(0.1, baseCostEx);
    const nonJpReplace = Math.max(0, replacementReturnProb - jpProb);
    let jpOffset = 0;
    let jpCost = 0;
    if (jpOutcomes !== undefined && jpOutcomes.length > 0) {
      for (const [p, resale] of jpOutcomes) {
        if (p <= 1e-12) continue;
        const net =
          resale > 0
            ? computeJackpotNetRestartCost(
                safeBase,
                resale,
                jackpot.haircut,
                jackpot.minNetRestartCostEx,
              )
            : safeBase;
        jpCost += p * net;
        jpOffset += p * Math.max(0, safeBase - net);
      }
    } else if (jpProb > 1e-12) {
      const net =
        jpResale > 0
          ? computeJackpotNetRestartCost(
              safeBase,
              jpResale,
              jackpot.haircut,
              jackpot.minNetRestartCostEx,
            )
          : safeBase;
      jpCost = jpProb * net;
      jpOffset = jpProb * Math.max(0, safeBase - net);
    }
    const expectedStepCost = price.unitCostEx + nonJpReplace * safeBase + jpCost;

    raw.push({
      kind: "lever",
      leverName: lv.name,
      omens,
      currencyCostEx: price.unitCostEx,
      baseCostEx: expectedStepCost,
      freshReturnProb,
      replacementReturnProb,
      jackpotProb: jpProb,
      ...(jpOutcomes !== undefined && jpOutcomes.length > 0 ? { jackpotOutcomes: jpOutcomes } : {}),
      jackpotAvgResaleEx: jpResale,
      jackpotHaircut: jackpot.haircut,
      jackpotMinNetRestartEx: jackpot.minNetRestartCostEx,
      transitions: trans,
      progressProb: calcProgressProb(st, trans, goalSet),
      confidence,
      stockTight: price.stockTight,
      stockWarning: price.stockWarning,
      whittleTieRisk: opts?.whittleTieRisk ?? false,
      jackpotOffsetEx: jpOffset,
      note: opts?.note ?? "",
    });
  };

  let restartAction: HyperedgeAction | null = null;
  if (stCode !== freshCode) {
    restartAction = {
      kind: "restart",
      leverName: "Restart (Fresh Base)",
      omens: [],
      currencyCostEx: 0,
      baseCostEx: Math.max(0.1, baseCostEx),
      freshReturnProb: 1.0,
      replacementReturnProb: 1.0,
      jackpotProb: 0,
      jackpotAvgResaleEx: 0,
      jackpotHaircut: 1.0,
      jackpotMinNetRestartEx: 0.05,
      transitions: [[freshState, 1.0]],
      progressProb: 1.0,
      confidence: "exact_deterministic",
      stockTight: false,
      stockWarning: null,
      whittleTieRisk: false,
      jackpotOffsetEx: 0,
      note: "止损换白底重开",
    };
  }

  if (st.rarity === "NORMAL") {
    for (const [lname, floor] of TRANSMUTE_ORB_FLOORS) {
      pushNormalAddWithOptionalLiquidation(
        st,
        freshState,
        cache,
        pushLever,
        lname,
        [],
        true,
        true,
        floor,
        "MAGIC",
        "MAGIC",
      );
    }
    return { actions: raw, gatedOutCount: 0, usedFallbackExemption: false };
  }

  if (st.rarity === "MAGIC") {
    appendMagicItemActions(st, freshState, cache, pushLever);
  } else if (st.rarity === "RARE") {
    appendRareExaltAndDesecrate(st, freshState, cache, pushLever);
    appendRareWhittleAndAnnul(st, freshState, cache, pushLever);
    appendAnnulActions(st, cache, pushLever);
    appendRarePerfectEssences(st, cache, pushLever);
  }

  const selected = pruneParetoDominatedActions(raw);
  const gatedOutCount = Math.max(0, raw.length - selected.length);
  if (restartAction !== null) selected.unshift(restartAction);
  return { actions: selected, gatedOutCount, usedFallbackExemption: false };
}
