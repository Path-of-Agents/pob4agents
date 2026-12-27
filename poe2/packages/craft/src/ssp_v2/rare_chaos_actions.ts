// SPDX-License-Identifier: GPL-3.0-only
/**
 * Rare-item Chaos Orb hyperedge synthesis for CraftSolver v2 (`ssp_v2`):
 * - Naked Chaos / Greater Chaos / Perfect Chaos Orb (uniform non-fractured removal, incl. fractured bases)
 * - Global Omen of Whittling (lowest requiredLevel across all non-fractured mods)
 * - Side-scoped Omen of Sinistral / Dextral Erasure
 * - Per-side Omen of Whittling + Sinistral / Dextral Erasure
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 *
 * `Omen of Whittling` + `Omen of Sinistral/Dextral Erasure` on one Chaos Orb is verified: Craft of
 * Exile's live PoE 2 0.5.5.5 emulator (`beta.craftofexile.com/packages/files/package_poe2.js`)
 * exposes `OmenOnChaosLowestLevelMod` together with `OmenOnChaosPrefix`/`OmenOnChaosSuffix`, its
 * `omenIncompatibilities` table (~byte 470001) only excludes Prefix-vs-Suffix, and `poe2_chaos()`
 * (~byte 496150) consumes both, filters out fractured and off-side affixes, then removes the
 * lowest `minlvl` one (ties uniformly at random) before rolling a new affix. Live reports agree.
 */

import {
  computeRemovableJunkCounts,
  splitDesecratedTagLockRemoval,
} from "../rules/dynamic_tags.js";
import { CHAOS_ORB_FLOORS } from "../rules/version_rules.js";
import type { AffixSide, WeightConfidence } from "../types.js";
import type { PushLeverFn } from "./action_pruning.js";
import {
  buildAddTransitions,
  isUnitDistribution,
  mergeTransitions,
  poolWeightShareOf,
  type V2PoolCache,
} from "./pool_cache.js";
import { countJunkSides } from "./state_codec.js";
import type { SspV2State } from "./types.js";

function pushChaosRollFromSubBranches(
  subSources: readonly (readonly [SspV2State, number])[],
  freshState: SspV2State,
  cache: V2PoolCache,
  omens: readonly string[],
  pushLever: PushLeverFn,
  opts: {
    readonly pSafe: number;
    readonly tieBrickProb: number;
    readonly whittleTieRisk: boolean;
    readonly note: string;
  },
): void {
  const { base, goalSet } = cache;
  for (const [lname, floor] of CHAOS_ORB_FLOORS) {
    const dist: Array<readonly [SspV2State, number]> = [];
    let conf: WeightConfidence = "verified_community";
    let shareSum = 0;
    let shareWeight = 0;
    let totalJpProb = 0;
    let totalJpResaleW = 0;
    const jpByResale = new Map<number, number>();
    for (const [sub, w] of subSources) {
      const probs = cache.normalAddProbs(
        sub.nPref < base.maxPrefixes,
        sub.nSuff < base.maxSuffixes,
        floor,
        sub.hitMask,
        sub.heavyPad,
        "RARE",
        true,
        null,
        0,
        sub.hasStartingTagLock === true,
      );
      conf = probs.confidence;
      const share = poolWeightShareOf(probs);
      if (share !== null) {
        shareSum += w * share;
        shareWeight += w;
      }
      if (probs.jackpotProb > 0) {
        totalJpProb += opts.pSafe * w * probs.jackpotProb;
        totalJpResaleW += opts.pSafe * w * probs.jackpotProb * probs.jackpotAvgResaleEx;
        for (const [jpP, resale] of probs.jackpotOutcomes) {
          jpByResale.set(resale, (jpByResale.get(resale) ?? 0) + opts.pSafe * w * jpP);
        }
      }
      for (const [ns, p] of buildAddTransitions(sub, freshState, goalSet, probs)) {
        dist.push([ns, opts.pSafe * w * p]);
      }
    }
    if (opts.tieBrickProb > 0) dist.push([freshState, opts.tieBrickProb]);
    const jpOutcomes: Array<readonly [number, number]> = [...jpByResale.entries()].map(
      ([resale, p]) => [p, resale] as const,
    );
    pushLever(lname, omens, mergeTransitions(dist), conf, {
      whittleTieRisk: opts.whittleTieRisk,
      replacementReturnProb: opts.tieBrickProb + totalJpProb,
      jackpotProb: totalJpProb,
      jackpotResaleEx: totalJpProb > 0 ? totalJpResaleW / totalJpProb : 0,
      jackpotOutcomes: jpOutcomes,
      poolWeightShare: shareWeight > 0 ? shareSum / shareWeight : null,
      note: opts.note,
    });
  }
}

/**
 * Naked `Chaos Orb` / `Greater Chaos Orb` / `Perfect Chaos Orb` (no removal omen):
 * uniformly removes 1 removable (non-fractured) affix and adds 1 normal-pool replacement.
 * Crucial on fractured bases (fractured target / fractured carrier strictly immune).
 */
export function appendRareNakedChaosActions(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  if (st.hasAbyssMark === true) return;
  const { goalSet } = cache;
  const { junkP, junkS } = countJunkSides(st, goalSet);
  const jk = computeRemovableJunkCounts(st.hasStartingTagLock, junkP, junkS, cache.startingTagLock);
  const fracIdx = st.fracturedTargetIdx;
  const fracSide =
    fracIdx >= 0 && (st.hitMask & (1 << fracIdx)) !== 0
      ? (goalSet.allTargets[fracIdx]?.affixSide ?? null)
      : null;
  const remP = st.nPref - (fracSide === "prefix" ? 1 : 0) - jk.fracJunkP;
  const remS = st.nSuff - (fracSide === "suffix" ? 1 : 0) - jk.fracJunkS;
  const remTot = remP + remS;
  if (remTot <= 0 || jk.remJunkTot <= 0) return;

  const subSources: Array<readonly [SspV2State, number]> = [];
  const nextJunk = jk.remJunkTot - 1;
  for (const [side, remSide, sideJunk, dp, ds, sideBit] of [
    ["prefix", remP, jk.remJunkP, 1, 0, 1],
    ["suffix", remS, jk.remJunkS, 0, 1, 2],
  ] as const) {
    if (remSide <= 0 || sideJunk <= 0) continue;
    const baseSub: SspV2State = {
      ...st,
      nPref: st.nPref - dp,
      nSuff: st.nSuff - ds,
      whittleState: nextJunk > 0 ? 3 : 0,
      sideWhittleMask: nextJunk > 0 ? (st.sideWhittleMask ?? 0) & ~sideBit : 0,
      heavyPad: nextJunk > 0 ? st.heavyPad : false,
    };
    for (const b of splitDesecratedTagLockRemoval(
      st,
      side,
      sideJunk,
      baseSub,
      sideJunk / remTot,
      jk.remJunkTot,
      cache.startingTagLock,
    )) {
      subSources.push(b);
    }
  }
  for (let i = 0; i < goalSet.allTargets.length; i += 1) {
    const t = goalSet.allTargets[i];
    if (t === undefined || (st.hitMask & (1 << i)) === 0 || i === fracIdx) continue;
    const isP = t.affixSide === "prefix";
    subSources.push([
      {
        ...st,
        hitMask: st.hitMask & ~(1 << i),
        nPref: st.nPref - (isP ? 1 : 0),
        nSuff: st.nSuff - (isP ? 0 : 1),
        sideWhittleMask: (st.sideWhittleMask ?? 0) & ~(isP ? 1 : 2),
      },
      1.0 / remTot,
    ]);
  }
  if (!isUnitDistribution(subSources)) return;

  const hasFracturedBase =
    fracIdx >= 0 || (st.hasStartingTagLock === true && cache.startingTagLock.lockFractured);
  pushChaosRollFromSubBranches(subSources, freshState, cache, [], pushLever, {
    pSafe: 1.0,
    tieBrickProb: 0,
    whittleTieRisk: false,
    note: hasFracturedBase
      ? "裸混沌石重洗分裂底（分裂词缀免疫移除，其余非分裂词缀等概率替换）"
      : "裸混沌石等概率移除 1 条非分裂词缀并重洗",
  });
}

export function appendRareWhittleAndErasure(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  const base = cache.base;
  const { goalSet } = cache;
  const { junkP, junkS, hitP, hitS } = countJunkSides(st, goalSet);
  const jk = computeRemovableJunkCounts(st.hasStartingTagLock, junkP, junkS, cache.startingTagLock);
  const fracIdx = st.fracturedTargetIdx;
  const fracSide =
    fracIdx >= 0 && (st.hitMask & (1 << fracIdx)) !== 0
      ? (goalSet.allTargets[fracIdx]?.affixSide ?? null)
      : null;

  // Global `Omen of Whittling` only; per-side `Whittling + Erasure` lives in `appendPerSideWhittleActions`.
  if (jk.remJunkTot > 0 && (st.whittleState === 1 || st.whittleState === 2)) {
    const pSafe = st.whittleState === 1 ? 1.0 : 0.5;
    const subSources: Array<readonly [SspV2State, number]> = [];
    for (const [remP, ws] of [
      [true, jk.remJunkP / jk.remJunkTot],
      [false, jk.remJunkS / jk.remJunkTot],
    ] as const) {
      if (ws <= 0) continue;
      const nextJunk = jk.remJunkTot - 1;
      const baseSub: SspV2State = {
        ...st,
        nPref: st.nPref - (remP ? 1 : 0),
        nSuff: st.nSuff - (remP ? 0 : 1),
        whittleState: nextJunk > 0 ? 3 : 0,
        sideWhittleMask: nextJunk > 0 ? (st.sideWhittleMask ?? 0) & ~(remP ? 1 : 2) : 0,
        heavyPad: nextJunk > 0 ? st.heavyPad : false,
      };
      for (const b of splitDesecratedTagLockRemoval(
        st,
        remP ? "prefix" : "suffix",
        remP ? jk.remJunkP : jk.remJunkS,
        baseSub,
        ws,
        jk.remJunkTot,
        cache.startingTagLock,
      )) {
        subSources.push(b);
      }
    }
    pushChaosRollFromSubBranches(subSources, freshState, cache, ["Omen of Whittling"], pushLever, {
      pSafe,
      tieBrickProb: st.whittleState === 2 ? 1 - pSafe : 0,
      whittleTieRisk: st.whittleState === 2,
      note:
        st.whittleState === 1
          ? "最低需求等级为废词，消减预兆 100% 精准剔除废词"
          : "废词与目标词最低等级平局，消减存在 50% 误伤风险",
    });
  }

  // Side-restricted Erasure Chaos: protects completed/occupied opposite side, opens a full side,
  // or deterministically targets a side carrying a starting tag-lock / desecrated junk mod.
  const prefHasTargetedJunk =
    (st.hasStartingTagLock === true &&
      !cache.startingTagLock.lockFractured &&
      cache.startingTagLock.carrierSide === "prefix") ||
    (st.hasDesecrated && st.desecratedJunkSide === "prefix");
  const suffHasTargetedJunk =
    (st.hasStartingTagLock === true &&
      !cache.startingTagLock.lockFractured &&
      cache.startingTagLock.carrierSide === "suffix") ||
    (st.hasDesecrated && st.desecratedJunkSide === "suffix");
  const erasureSides: ReadonlyArray<readonly [AffixSide, string, number, number, boolean]> = [
    [
      "prefix",
      "Omen of Sinistral Erasure",
      jk.remJunkP,
      st.nPref - (fracSide === "prefix" ? 1 : 0) - jk.fracJunkP,
      hitS > 0 ||
        st.nSuff >= base.maxSuffixes ||
        st.nPref >= base.maxPrefixes ||
        prefHasTargetedJunk,
    ],
    [
      "suffix",
      "Omen of Dextral Erasure",
      jk.remJunkS,
      st.nSuff - (fracSide === "suffix" ? 1 : 0) - jk.fracJunkS,
      hitP > 0 ||
        st.nPref >= base.maxPrefixes ||
        st.nSuff >= base.maxSuffixes ||
        suffHasTargetedJunk,
    ],
  ];
  for (const [side, omenName, sideJunk, remTot, protectOpp] of erasureSides) {
    if (!protectOpp || sideJunk <= 0 || remTot <= 0) continue;
    const subSources: Array<readonly [SspV2State, number]> = [];
    const nextJunk = jk.remJunkTot - 1;
    const sideBit = side === "prefix" ? 1 : 2;
    const baseJunkSub: SspV2State = {
      ...st,
      nPref: st.nPref - (side === "prefix" ? 1 : 0),
      nSuff: st.nSuff - (side === "suffix" ? 1 : 0),
      whittleState: nextJunk > 0 ? 3 : 0,
      sideWhittleMask: nextJunk > 0 ? (st.sideWhittleMask ?? 0) & ~sideBit : 0,
      heavyPad: nextJunk > 0 ? st.heavyPad : false,
    };
    for (const b of splitDesecratedTagLockRemoval(
      st,
      side,
      sideJunk,
      baseJunkSub,
      sideJunk / remTot,
      jk.remJunkTot,
      cache.startingTagLock,
    )) {
      subSources.push(b);
    }
    for (let i = 0; i < goalSet.allTargets.length; i += 1) {
      const t = goalSet.allTargets[i];
      if (t === undefined || (st.hitMask & (1 << i)) === 0 || i === fracIdx) continue;
      if (t.affixSide !== side) continue;
      subSources.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << i),
          nPref: st.nPref - (side === "prefix" ? 1 : 0),
          nSuff: st.nSuff - (side === "suffix" ? 1 : 0),
          sideWhittleMask: (st.sideWhittleMask ?? 0) & ~sideBit,
        },
        1.0 / remTot,
      ]);
    }
    pushChaosRollFromSubBranches(subSources, freshState, cache, [omenName], pushLever, {
      pSafe: 1.0,
      tieBrickProb: 0,
      whittleTieRisk: false,
      note: `${omenName} 仅抹除${side === "prefix" ? "前缀" : "后缀"}，保护对侧已成词缀`,
    });
  }
}

/**
 * Chaos Orb + `Omen of Whittling` + `Omen of Sinistral/Dextral Erasure`: the pair is legal and the
 * removal is the lowest required-level affix *of that side* (fractured and off-side affixes are
 * filtered first, ties are uniform). Only generated when `sideWhittleMask` proved that side has
 * junk strictly below that side's targets; a tie (`whittleState === 2`) is handled by
 * `appendRareWhittleAndErasure`, which models the uniform tie risk.
 */
export function appendPerSideWhittleActions(
  st: SspV2State,
  freshState: SspV2State,
  cache: V2PoolCache,
  pushLever: PushLeverFn,
): void {
  const sideW = st.sideWhittleMask ?? 0;
  if (sideW === 0) return;
  const { goalSet } = cache;
  const { junkP, junkS } = countJunkSides(st, goalSet);
  const jk = computeRemovableJunkCounts(st.hasStartingTagLock, junkP, junkS, cache.startingTagLock);
  const configs: ReadonlyArray<readonly [boolean, string, number]> = [
    ...((sideW & 1) !== 0 && jk.remJunkP > 0
      ? ([[true, "Omen of Sinistral Erasure", jk.remJunkP]] as const)
      : []),
    ...((sideW & 2) !== 0 && jk.remJunkS > 0
      ? ([[false, "Omen of Dextral Erasure", jk.remJunkS]] as const)
      : []),
  ];
  for (const [remP, erasureOmen, sideJunk] of configs) {
    const nextJunk = jk.remJunkTot - 1;
    const sub: SspV2State = {
      ...st,
      nPref: st.nPref - (remP ? 1 : 0),
      nSuff: st.nSuff - (remP ? 0 : 1),
      whittleState: nextJunk > 0 ? 3 : 0,
      sideWhittleMask: nextJunk > 0 ? sideW & ~(remP ? 1 : 2) : 0,
      heavyPad: nextJunk > 0 ? st.heavyPad : false,
    };
    const subSources = splitDesecratedTagLockRemoval(
      st,
      remP ? "prefix" : "suffix",
      sideJunk,
      sub,
      1.0,
      jk.remJunkTot,
      cache.startingTagLock,
    );
    pushChaosRollFromSubBranches(
      subSources,
      freshState,
      cache,
      ["Omen of Whittling", erasureOmen],
      pushLever,
      {
        pSafe: 1.0,
        tieBrickProb: 0,
        whittleTieRisk: false,
        note: `分侧消减（Whittling + ${erasureOmen}）：按同侧最低需求等级定点剔除${remP ? "前缀" : "后缀"}废词，跨侧保护对侧低级毕业词（平级不置安全位，不给该侧边）`,
      },
    );
  }
}
