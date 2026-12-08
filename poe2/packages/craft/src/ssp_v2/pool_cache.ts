// SPDX-License-Identifier: GPL-3.0-only
/**
 * CraftSolver v2 (`ssp_v2`) mod-pool probability cache with 22-bit whittle-level tracking,
 * heavy-pad denominator adjustment, and jackpot byproduct probability extraction.
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 */

import type { ModPoolEngine } from "../pool/engine.js";
import { exactThreeChoiceUnveilProb, filterPoolWithFamilyExemption } from "../pool/outcomes.js";
import { lowestConfidence } from "../rules/state_helpers.js";
import type { BaseItemEntry, LeverEntry, ModEntry, WeightConfidence } from "../types.js";
import type { CompiledJackpotPool } from "./jackpot_whitelist.js";
import type { OrderBookPriceModel } from "./orderbook_prices.js";
import { encodeV2State, HEAVY_PAD_WEIGHT_THRESHOLD } from "./state_codec.js";
import type { ResolvedGoalSet, SspV2Rarity, SspV2State, WhittleSafetyCode } from "./types.js";

export interface V2AddProbs {
  readonly hitProbs: ReadonlyMap<number, number>;
  readonly missPrefLowLvl: number;
  readonly missPrefEqLvl: number;
  readonly missPrefHighLvl: number;
  readonly missSuffLowLvl: number;
  readonly missSuffEqLvl: number;
  readonly missSuffHighLvl: number;
  readonly heavyMissFrac: number;
  readonly heavyMissPrefFrac: number;
  readonly heavyMissSuffFrac: number;
  readonly jackpotProb: number;
  readonly jackpotAvgResaleEx: number;
  readonly jackpotOutcomes: ReadonlyArray<readonly [number, number]>;
  readonly confidence: WeightConfidence;
}

export class V2PoolCache {
  readonly engine: ModPoolEngine;
  readonly base: BaseItemEntry;
  readonly ilvl: number;
  readonly goalSet: ResolvedGoalSet;
  readonly priceModel: OrderBookPriceModel;
  readonly jackpot: CompiledJackpotPool;
  readonly matchingEssences = new Map<number, LeverEntry[]>();
  readonly matchingPerfEssences = new Map<number, LeverEntry[]>();
  readonly minTargetReqLevel: number;
  readonly targetMinReqLevelByIdx: readonly number[];
  readonly modWeightsById: ReadonlyMap<string, number>;

  private readonly normalPool: readonly ModEntry[];
  private readonly desecratedPool: readonly ModEntry[];
  private readonly effectiveTags: ReadonlySet<string>;
  private readonly normalCache = new Map<string, V2AddProbs>();
  private readonly desecrateCache = new Map<string, V2AddProbs>();
  private readonly leverCache = new Map<string, LeverEntry | null>();
  private readonly avgHeavyPadWeight: number;

  constructor(
    engine: ModPoolEngine,
    base: BaseItemEntry,
    ilvl: number,
    goalSet: ResolvedGoalSet,
    priceModel: OrderBookPriceModel,
    jackpot: CompiledJackpotPool,
  ) {
    this.engine = engine;
    this.base = base;
    this.ilvl = ilvl;
    this.goalSet = goalSet;
    this.priceModel = priceModel;
    this.jackpot = jackpot;
    this.normalPool = engine.getModTiers(base.poe2dbSlug, "normal");
    this.desecratedPool = engine.getModTiers(base.poe2dbSlug, "desecrated");
    this.effectiveTags = new Set<string>([...base.tags, "default"]);

    const wMap = new Map<string, number>();
    let heavySum = 0;
    let heavyCnt = 0;
    for (const m of this.normalPool) {
      wMap.set(m.modId, m.weight);
      if (m.requiredLevel <= ilvl && m.weight >= HEAVY_PAD_WEIGHT_THRESHOLD) {
        heavySum += m.weight;
        heavyCnt += 1;
      }
    }
    this.modWeightsById = wMap;
    this.avgHeavyPadWeight = heavyCnt > 0 ? heavySum / heavyCnt : 0;

    let minTargetLvl = ilvl;
    const perTargetMin: number[] = [];
    for (const t of goalSet.allTargets) {
      let tMin = ilvl;
      for (const m of t.matchingEntries) {
        if (m.requiredLevel > 0 && m.requiredLevel < tMin) {
          tMin = m.requiredLevel;
        }
      }
      perTargetMin.push(tMin);
      if (tMin < minTargetLvl) minTargetLvl = tMin;
    }
    this.targetMinReqLevelByIdx = perTargetMin;
    this.minTargetReqLevel = minTargetLvl;

    const slug = base.poe2dbSlug;
    for (const lv of engine.listLevers(undefined, true)) {
      if (priceModel.baseBook.isExcluded(lv)) continue;
      const mid = lv.forcedMods[slug];
      if (!mid) continue;
      for (let i = 0; i < goalSet.allTargets.length; i += 1) {
        const t = goalSet.allTargets[i];
        if (t === undefined || !t.matchingModIds.has(mid)) continue;
        if (lv.category === "essence") {
          const list = this.matchingEssences.get(i) ?? [];
          list.push(lv);
          this.matchingEssences.set(i, list);
        } else if (
          lv.category === "perfect_or_corrupted_essence" ||
          lv.category === "alloy" ||
          lv.category === "liquid_emotion"
        ) {
          const list = this.matchingPerfEssences.get(i) ?? [];
          list.push(lv);
          this.matchingPerfEssences.set(i, list);
        }
      }
    }
  }

  private minHeldTargetReqLevel(hitMask: number): number {
    if (hitMask === 0) return this.minTargetReqLevel;
    let minLvl = this.ilvl;
    let found = false;
    for (let i = 0; i < this.targetMinReqLevelByIdx.length; i += 1) {
      if ((hitMask & (1 << i)) === 0) continue;
      const lvl = this.targetMinReqLevelByIdx[i] ?? this.ilvl;
      if (!found || lvl < minLvl) {
        minLvl = lvl;
        found = true;
      }
    }
    return found ? minLvl : this.minTargetReqLevel;
  }

  resolveLeverSafe(name: string): LeverEntry | null {
    const cached = this.leverCache.get(name);
    if (cached !== undefined) return cached;
    try {
      const lv = this.engine.resolveLever(name);
      this.leverCache.set(name, lv);
      return lv;
    } catch {
      this.leverCache.set(name, null);
      return null;
    }
  }

  normalAddProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    heavyPad: boolean,
    resultRarity: "MAGIC" | "RARE" = "RARE",
    allowJackpotLiquidation = true,
  ): V2AddProbs {
    const key = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${heavyPad ? 1 : 0}:${resultRarity}:${allowJackpotLiquidation ? 1 : 0}`;
    const cached = this.normalCache.get(key);
    if (cached !== undefined) return cached;

    const blocked = new Set<string>();
    for (let i = 0; i < this.goalSet.allTargets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        const fam = this.goalSet.allTargets[i]?.familyId;
        if (fam !== undefined) blocked.add(fam);
      }
    }

    const preMods: ModEntry[] = [];
    for (const m of this.normalPool) {
      const sideOk = (m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS);
      if (!sideOk || m.weight <= 0) continue;
      if (m.families.some((f) => blocked.has(f))) continue;
      if (!this.engine.isTagEligible(m, this.effectiveTags)) continue;
      preMods.push(m);
    }

    const mods = filterPoolWithFamilyExemption(preMods, this.ilvl, floor);
    let rawTotW = 0;
    for (const m of mods) rawTotW += m.weight;

    const targetWeightsByIdx = new Map<number, number>();
    const targetModIds = new Set<string>();
    let totalTargetW = 0;
    for (let i = 0; i < this.goalSet.allTargets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const t = this.goalSet.allTargets[i];
      if (t === undefined) continue;
      let wI = 0;
      for (const m of mods) {
        if (t.matchingModIds.has(m.modId)) {
          wI += m.weight;
          targetModIds.add(m.modId);
        }
      }
      if (wI > 0) {
        targetWeightsByIdx.set(i, wI);
        totalTargetW += wI;
      }
    }

    const nonTargetW = Math.max(0, rawTotW - totalTargetW);
    const padDeduction = heavyPad ? Math.min(nonTargetW * 0.2, this.avgHeavyPadWeight) : 0;
    const totW = Math.max(1, rawTotW - padDeduction);
    const hitProbs = new Map<number, number>();
    for (const [i, wI] of targetWeightsByIdx.entries()) {
      hitProbs.set(i, Math.min(1.0, wI / totW));
    }

    const heldCutoffLvl = this.minHeldTargetReqLevel(hitMask);
    let missPLowW = 0;
    let missPEqW = 0;
    let missPHighW = 0;
    let missSLowW = 0;
    let missSEqW = 0;
    let missSHighW = 0;
    let heavyMissPrefW = 0;
    let heavyMissSuffW = 0;
    let jpW = 0;
    let jpResaleWeighted = 0;
    const jpWeightByResale = new Map<number, number>();

    for (const m of mods) {
      if (targetModIds.has(m.modId)) continue;
      if (
        allowJackpotLiquidation &&
        hitMask === 0 &&
        this.jackpot.enabled &&
        this.jackpot.valuationSource === "user_assumption" &&
        this.jackpot.jackpotModIds.has(m.modId)
      ) {
        const resale =
          resultRarity === "MAGIC"
            ? (this.jackpot.magicResaleByModId.get(m.modId) ?? 0)
            : (this.jackpot.rareResaleByModId.get(m.modId) ?? 0);
        if (resale > 0) {
          jpW += m.weight;
          jpResaleWeighted += m.weight * resale;
          jpWeightByResale.set(resale, (jpWeightByResale.get(resale) ?? 0) + m.weight);
          continue;
        }
      }
      const isHeavy = m.weight >= HEAVY_PAD_WEIGHT_THRESHOLD;
      if (m.affixSide === "prefix") {
        if (isHeavy) heavyMissPrefW += m.weight;
        if (m.requiredLevel < heldCutoffLvl) missPLowW += m.weight;
        else if (m.requiredLevel === heldCutoffLvl) missPEqW += m.weight;
        else missPHighW += m.weight;
      } else {
        if (isHeavy) heavyMissSuffW += m.weight;
        if (m.requiredLevel < heldCutoffLvl) missSLowW += m.weight;
        else if (m.requiredLevel === heldCutoffLvl) missSEqW += m.weight;
        else missSHighW += m.weight;
      }
    }

    const totalMissPrefW = missPLowW + missPEqW + missPHighW;
    const totalMissSuffW = missSLowW + missSEqW + missSHighW;
    const totalMissW = totalMissPrefW + totalMissSuffW;
    const heavyMissW = heavyMissPrefW + heavyMissSuffW;
    const hitSum = [...hitProbs.values()].reduce((acc, v) => acc + v, 0);
    // Allocate heavyPad deduction proportionally across all non-target outcomes (jackpot + junk)
    // so undiscounted jackpot weight cannot extinguish ordinary miss mass.
    const remNonTargetProb = Math.max(0, 1 - hitSum);
    const totalNonTargetPoolW = jpW + totalMissW;
    const nonTargetScale = totalNonTargetPoolW > 0 ? remNonTargetProb / totalNonTargetPoolW : 0;
    const jpProb = jpW * nonTargetScale;
    const jackpotOutcomes: Array<readonly [number, number]> = [];
    for (const [resale, w] of jpWeightByResale.entries()) {
      const p = w * nonTargetScale;
      if (p > 1e-12) jackpotOutcomes.push([p, resale]);
    }
    const conf: WeightConfidence =
      mods.length > 0 ? lowestConfidence(mods.map((m) => m.weightConfidence)) : "unmeasured";

    const res: V2AddProbs = {
      hitProbs,
      missPrefLowLvl: missPLowW * nonTargetScale,
      missPrefEqLvl: missPEqW * nonTargetScale,
      missPrefHighLvl: missPHighW * nonTargetScale,
      missSuffLowLvl: missSLowW * nonTargetScale,
      missSuffEqLvl: missSEqW * nonTargetScale,
      missSuffHighLvl: missSHighW * nonTargetScale,
      heavyMissFrac: totalMissW > 0 ? heavyMissW / totalMissW : 0,
      heavyMissPrefFrac: totalMissPrefW > 0 ? heavyMissPrefW / totalMissPrefW : 0,
      heavyMissSuffFrac: totalMissSuffW > 0 ? heavyMissSuffW / totalMissSuffW : 0,
      jackpotProb: jpProb,
      jackpotAvgResaleEx: jpW > 0 ? jpResaleWeighted / jpW : 0,
      jackpotOutcomes,
      confidence: conf,
    };
    this.normalCache.set(key, res);
    return res;
  }

  desecrateProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    echoes: boolean,
  ): V2AddProbs {
    const key = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${echoes ? 1 : 0}`;
    const cached = this.desecrateCache.get(key);
    if (cached !== undefined) return cached;

    const blocked = new Set<string>();
    for (let i = 0; i < this.goalSet.allTargets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        const fam = this.goalSet.allTargets[i]?.familyId;
        if (fam !== undefined) blocked.add(fam);
      }
    }

    const elig: Array<readonly [ModEntry, number]> = [];
    for (const pool of [this.normalPool, this.desecratedPool]) {
      const pre: ModEntry[] = [];
      for (const m of pool) {
        const sideOk = (m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS);
        if (!sideOk || m.weight <= 0) continue;
        if (m.families.some((f) => blocked.has(f))) continue;
        if (!this.engine.isTagEligible(m, this.effectiveTags)) continue;
        pre.push(m);
      }
      for (const m of filterPoolWithFamilyExemption(pre, this.ilvl, floor)) {
        elig.push([m, m.weight]);
      }
    }

    let totW = 0;
    for (const [, w] of elig) {
      totW += w;
    }

    if (totW <= 0) {
      const emptyRes: V2AddProbs = {
        hitProbs: new Map<number, number>(),
        missPrefLowLvl: 0,
        missPrefEqLvl: 0,
        missPrefHighLvl: 0,
        missSuffLowLvl: 0,
        missSuffEqLvl: 0,
        missSuffHighLvl: 0,
        heavyMissFrac: 0,
        heavyMissPrefFrac: 0,
        heavyMissSuffFrac: 0,
        jackpotProb: 0,
        jackpotAvgResaleEx: 0,
        jackpotOutcomes: [],
        confidence: "empirical_estimate",
      };
      this.desecrateCache.set(key, emptyRes);
      return emptyRes;
    }

    // Exact joint 3-choice unveil allocation under target priority order:
    // P(pick target_i) = P(any of target_0..i in offer) - P(any of target_0..i-1 in offer).
    // Under Abyssal Echoes, we reroll iff NO target appeared in offer 1 (prob 1 - P_all),
    // multiplying every target's acceptance probability by (1 + (1 - P_all)).
    const cumIds = new Set<string>();
    const rawPicks: Array<readonly [number, number]> = [];
    let prevCumProb = 0;
    for (let i = 0; i < this.goalSet.allTargets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const t = this.goalSet.allTargets[i];
      if (t === undefined) continue;
      for (const id of t.matchingModIds) cumIds.add(id);
      const cumProb = exactThreeChoiceUnveilProb(elig, cumIds);
      const delta = Math.max(0, cumProb - prevCumProb);
      if (delta > 1e-12) {
        rawPicks.push([i, delta]);
      }
      prevCumProb = Math.max(prevCumProb, cumProb);
    }
    const singleMissProb = Math.max(0, 1.0 - prevCumProb);
    const echoMult = echoes ? 1.0 + singleMissProb : 1.0;
    const hitProbs = new Map<number, number>();
    for (const [i, p] of rawPicks) {
      hitProbs.set(i, p * echoMult);
    }
    const rem = echoes ? singleMissProb * singleMissProb : singleMissProb;

    // Derive miss-side & required-level split strictly from non-target choices
    const heldCutoffLvl = this.minHeldTargetReqLevel(hitMask);
    let nonTargetTotW = 0;
    let ntPLow = 0;
    let ntPEq = 0;
    let ntPHigh = 0;
    let ntSLow = 0;
    let ntSEq = 0;
    let ntSHigh = 0;
    for (const [m, w] of elig) {
      if (cumIds.has(m.modId)) continue;
      nonTargetTotW += w;
      if (m.affixSide === "prefix") {
        if (m.requiredLevel < heldCutoffLvl) ntPLow += w;
        else if (m.requiredLevel === heldCutoffLvl) ntPEq += w;
        else ntPHigh += w;
      } else {
        if (m.requiredLevel < heldCutoffLvl) ntSLow += w;
        else if (m.requiredLevel === heldCutoffLvl) ntSEq += w;
        else ntSHigh += w;
      }
    }
    const ntScale = nonTargetTotW > 0 ? rem / nonTargetTotW : 0;
    const res: V2AddProbs = {
      hitProbs,
      missPrefLowLvl: ntPLow * ntScale,
      missPrefEqLvl: ntPEq * ntScale,
      missPrefHighLvl: nonTargetTotW > 0 ? ntPHigh * ntScale : openP ? rem : 0,
      missSuffLowLvl: ntSLow * ntScale,
      missSuffEqLvl: ntSEq * ntScale,
      missSuffHighLvl: nonTargetTotW > 0 ? ntSHigh * ntScale : openP ? 0 : rem,
      heavyMissFrac: 0,
      heavyMissPrefFrac: 0,
      heavyMissSuffFrac: 0,
      jackpotProb: 0,
      jackpotAvgResaleEx: 0,
      jackpotOutcomes: [],
      confidence: "empirical_estimate",
    };
    this.desecrateCache.set(key, res);
    return res;
  }
}

export function mergeTransitions(
  items: ReadonlyArray<readonly [SspV2State, number]>,
): Array<readonly [SspV2State, number]> {
  const acc = new Map<number, { st: SspV2State; p: number }>();
  let tot = 0;
  for (const [st, p] of items) {
    if (p <= 1e-12) continue;
    const code = encodeV2State(st);
    const prev = acc.get(code);
    if (prev !== undefined) prev.p += p;
    else acc.set(code, { st, p });
    tot += p;
  }
  if (tot <= 0) return [];
  const inv = Math.abs(tot - 1.0) <= 1e-9 ? 1.0 : 1.0 / tot;
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => [v.st, v.p * inv]);
}

function combineWhittleWithNewJunk(
  cur: WhittleSafetyCode,
  rel: "low" | "eq" | "high",
): WhittleSafetyCode {
  if (rel === "low") return 1;
  if (cur === 1) return 1;
  if (rel === "eq") return 2;
  if (cur === 2) return 2;
  return 3;
}

function minTargetReqLevel(goalSet: ResolvedGoalSet, idx: number): number {
  const entries = goalSet.allTargets[idx]?.matchingEntries ?? [];
  let minLvl = 100;
  for (const m of entries) {
    if (m.requiredLevel > 0 && m.requiredLevel < minLvl) minLvl = m.requiredLevel;
  }
  return minLvl;
}

export function buildAddTransitions(
  st: SspV2State,
  freshState: SspV2State,
  goalSet: ResolvedGoalSet,
  probs: V2AddProbs,
  opts?: { readonly nextRarity?: SspV2Rarity; readonly setDesecrated?: boolean },
): Array<readonly [SspV2State, number]> {
  const rar = opts?.nextRarity ?? st.rarity;
  const des = opts?.setDesecrated === true ? true : st.hasDesecrated;
  const dist: Array<readonly [SspV2State, number]> = [];

  const pushMiss = (isPref: boolean, rel: "low" | "eq" | "high", p: number): void => {
    if (p <= 1e-12) return;
    const nextW = combineWhittleWithNewJunk(st.whittleState, rel);
    const sideHeavyFrac = isPref ? probs.heavyMissPrefFrac : probs.heavyMissSuffFrac;
    const baseNext = {
      ...st,
      rarity: rar,
      nPref: st.nPref + (isPref ? 1 : 0),
      nSuff: st.nSuff + (isPref ? 0 : 1),
      whittleState: nextW,
      hasDesecrated: des,
    };
    if (st.heavyPad || sideHeavyFrac <= 1e-9 || sideHeavyFrac >= 1 - 1e-9) {
      dist.push([{ ...baseNext, heavyPad: st.heavyPad || sideHeavyFrac >= 1 - 1e-9 }, p]);
    } else {
      dist.push([{ ...baseNext, heavyPad: true }, p * sideHeavyFrac]);
      dist.push([{ ...baseNext, heavyPad: false }, p * (1 - sideHeavyFrac)]);
    }
  };

  let curHeldMinLvl = 100;
  for (let h = 0; h < goalSet.allTargets.length; h += 1) {
    if ((st.hitMask & (1 << h)) !== 0) {
      const lvl = minTargetReqLevel(goalSet, h);
      if (lvl < curHeldMinLvl) curHeldMinLvl = lvl;
    }
  }

  for (const [idx, p] of probs.hitProbs.entries()) {
    const isP = goalSet.allTargets[idx]?.affixSide === "prefix";
    const newTargetLvl = minTargetReqLevel(goalSet, idx);
    // Conservatively drop Whittle safety guarantee if the newly landed target can sit below
    // previously held targets (so it might now be the lowest-level affix on the item).
    const nextW: WhittleSafetyCode =
      (st.whittleState === 1 || st.whittleState === 2) &&
      (st.hitMask === 0 || newTargetLvl < curHeldMinLvl)
        ? 3
        : st.whittleState;
    dist.push([
      {
        ...st,
        rarity: rar,
        hitMask: st.hitMask | (1 << idx),
        nPref: st.nPref + (isP ? 1 : 0),
        nSuff: st.nSuff + (isP ? 0 : 1),
        whittleState: nextW,
        hasDesecrated: des,
      },
      p,
    ]);
  }

  pushMiss(true, "low", probs.missPrefLowLvl);
  pushMiss(true, "eq", probs.missPrefEqLvl);
  pushMiss(true, "high", probs.missPrefHighLvl);
  pushMiss(false, "low", probs.missSuffLowLvl);
  pushMiss(false, "eq", probs.missSuffEqLvl);
  pushMiss(false, "high", probs.missSuffHighLvl);
  if (probs.jackpotProb > 1e-12) {
    dist.push([freshState, probs.jackpotProb]);
  }
  return mergeTransitions(dist);
}
