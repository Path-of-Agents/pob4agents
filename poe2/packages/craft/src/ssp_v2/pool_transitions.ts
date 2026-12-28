// SPDX-License-Identifier: GPL-3.0-only
/**
 * CraftSolver v2 (`ssp_v2`) transition distribution builders and merging helpers.
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 */

import { encodeV2State } from "./state_codec.js";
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
  readonly confidence: import("../types.js").WeightConfidence;
  /** Exact raw eligible pool weight sum before heavyPad deduction (for Why-A-beats-B reporting). */
  readonly rawTotalWeight?: number | undefined;
  /** Exact raw unhit target weight sum in the eligible pool (for Why-A-beats-B reporting). */
  readonly rawTargetWeight?: number | undefined;
  /**
   * Mod id a boss omen is guaranteed to offer (its slot draws from a single-mod boss pool), or
   * null. Kept out of `confidence` so "weight source is exact" and "this outcome is certain"
   * stay separate signals.
   */
  readonly guaranteedModId?: string | null;
}

/** Exact raw target/total pool weight share from `V2AddProbs`, or null when unavailable. */
export function poolWeightShareOf(
  probs: Pick<V2AddProbs, "rawTotalWeight" | "rawTargetWeight">,
): number | null {
  return probs.rawTotalWeight !== undefined &&
    probs.rawTotalWeight > 0 &&
    probs.rawTargetWeight !== undefined
    ? probs.rawTargetWeight / probs.rawTotalWeight
    : null;
}

/** True when a transition list sums to 1 (within 1e-6); never silently renormalize a gap away. */
export function isUnitDistribution(items: ReadonlyArray<readonly [SspV2State, number]>): boolean {
  let tot = 0;
  for (const [, p] of items) tot += p;
  return Math.abs(tot - 1.0) <= 1e-6;
}

export function mergeTransitions(
  items: ReadonlyArray<readonly [SspV2State, number]>,
): Array<readonly [SspV2State, number]> {
  const n = items.length;
  if (n === 0) return [];
  if (n === 1) {
    const first = items[0];
    return first !== undefined && first[1] > 1e-12 ? [[first[0], 1.0]] : [];
  }
  const codes: number[] = [];
  const states: SspV2State[] = [];
  const probs: number[] = [];
  let tot = 0;

  if (n <= 12) {
    // Small-list linear merge avoids Map allocation overhead for typical 2..8 outcome transitions.
    for (let i = 0; i < n; i += 1) {
      const entry = items[i];
      if (entry === undefined) continue;
      const p = entry[1];
      if (p <= 1e-12) continue;
      const code = encodeV2State(entry[0]);
      let found = -1;
      for (let j = 0; j < codes.length; j += 1) {
        if (codes[j] === code) {
          found = j;
          break;
        }
      }
      if (found >= 0) {
        probs[found] = (probs[found] ?? 0) + p;
      } else {
        codes.push(code);
        states.push(entry[0]);
        probs.push(p);
      }
      tot += p;
    }
  } else {
    const idxByCode = new Map<number, number>();
    for (let i = 0; i < n; i += 1) {
      const entry = items[i];
      if (entry === undefined) continue;
      const p = entry[1];
      if (p <= 1e-12) continue;
      const code = encodeV2State(entry[0]);
      const found = idxByCode.get(code);
      if (found !== undefined) {
        probs[found] = (probs[found] ?? 0) + p;
      } else {
        idxByCode.set(code, codes.length);
        codes.push(code);
        states.push(entry[0]);
        probs.push(p);
      }
      tot += p;
    }
  }

  const m = codes.length;
  if (m === 0 || tot <= 0) return [];
  // Insertion sort ascending by `codes` (exact match to numeric sort order)
  for (let i = 1; i < m; i += 1) {
    const kc = codes[i] ?? 0;
    const ks = states[i];
    const kp = probs[i] ?? 0;
    let j = i - 1;
    while (j >= 0 && (codes[j] ?? 0) > kc) {
      codes[j + 1] = codes[j] ?? 0;
      const sj = states[j];
      if (sj !== undefined) states[j + 1] = sj;
      probs[j + 1] = probs[j] ?? 0;
      j -= 1;
    }
    codes[j + 1] = kc;
    if (ks !== undefined) states[j + 1] = ks;
    probs[j + 1] = kp;
  }

  const inv = Math.abs(tot - 1.0) <= 1e-9 ? 1.0 : 1.0 / tot;
  const out: Array<readonly [SspV2State, number]> = [];
  for (let i = 0; i < m; i += 1) {
    const st = states[i];
    if (st !== undefined) {
      out.push([st, (probs[i] ?? 0) * inv]);
    }
  }
  return out;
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
  const setDes = opts?.setDesecrated === true;
  const des = setDes ? true : st.hasDesecrated;
  const keepDesJunkSide = st.hasDesecrated ? (st.desecratedJunkSide ?? null) : null;
  const curSideW = st.sideWhittleMask ?? 0;
  const dist: Array<readonly [SspV2State, number]> = [];

  const pushMiss = (isPref: boolean, rel: "low" | "eq" | "high", p: number): void => {
    if (p <= 1e-12) return;
    const nextW = combineWhittleWithNewJunk(st.whittleState, rel);
    // `sideWhittleMask` now survives every branch that still holds junk. A bit is only *added*
    // for a freshly landed junk while the global whittle is unsafe (nextW >= 2): once nextW === 1
    // the plain `Omen of Whittling` edge already removes that same lowest junk, so the extra bit
    // would duplicate it and multiply the state space (it pushed the Soaring Spear graph past the
    // 8k forward cap and lost a cheaper route).
    const keepSideW =
      rar === "RARE" && st.hitMask !== 0 && nextW !== 0
        ? rel === "low" && nextW !== 1
          ? curSideW | (isPref ? 1 : 2)
          : curSideW
        : 0;
    const sideHeavyFrac = isPref ? probs.heavyMissPrefFrac : probs.heavyMissSuffFrac;
    const baseNext: SspV2State = {
      ...st,
      rarity: rar,
      nPref: st.nPref + (isPref ? 1 : 0),
      nSuff: st.nSuff + (isPref ? 0 : 1),
      whittleState: nextW,
      sideWhittleMask: keepSideW,
      hasDesecrated: des,
      desecratedJunkSide: setDes ? (isPref ? "prefix" : "suffix") : keepDesJunkSide,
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
    const nextSideW = curSideW & ~(isP ? 1 : 2);
    dist.push([
      {
        ...st,
        rarity: rar,
        hitMask: st.hitMask | (1 << idx),
        nPref: st.nPref + (isP ? 1 : 0),
        nSuff: st.nSuff + (isP ? 0 : 1),
        whittleState: nextW,
        sideWhittleMask: nextSideW,
        hasDesecrated: des,
        desecratedJunkSide: setDes ? null : keepDesJunkSide,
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
