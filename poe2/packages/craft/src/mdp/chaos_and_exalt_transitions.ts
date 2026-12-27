// SPDX-License-Identifier: GPL-3.0-only
/**
 * Compressed-state MDP Chaos & Greater Exaltation transitions:
 * - Omen of Greater Exaltation (2-draw Exalted Orb composition with open-slot caps)
 * - Naked Chaos / Greater Chaos / Perfect Chaos Orb (fractured-immune uniform removal)
 * - Omen of Whittling and Omen of Sinistral / Dextral Erasure
 * Pure isomorphic module (0 node:* imports).
 */

import { type RemovableJunkCounts, splitDesecratedTagLockRemoval } from "../rules/dynamic_tags.js";
import { CHAOS_ORB_FLOORS, EXALT_ORB_FLOORS } from "../rules/version_rules.js";
import type { AffixSide, BaseItemEntry, TargetSpec, WeightConfidence } from "../types.js";
import { addMdpDist, isMdpUnitDist, isTarget0LockedOnSide } from "./abyss_transitions.js";
import { type MdpAction, type MdpState, mergeMdpDist, type PoolStatsCache } from "./cache.js";

/** Exact 2-draw Exalted Orb composition for `Omen of Greater Exaltation` (+ optional Sinistral/Dextral). */
export function appendMdpGreaterExaltActions(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
): void {
  if (st.hasAbyssMark) return;
  const openPCount = Math.max(0, base.maxPrefixes - st.nPref);
  const openSCount = Math.max(0, base.maxSuffixes - st.nSuff);
  if (openPCount + openSCount < 2) return;

  const variants: ReadonlyArray<readonly [readonly string[], AffixSide | null]> = [
    [["Omen of Greater Exaltation"], null],
    ...(openPCount >= 2
      ? ([[["Omen of Greater Exaltation", "Omen of Sinistral Exaltation"], "prefix"]] as const)
      : []),
    ...(openSCount >= 2
      ? ([[["Omen of Greater Exaltation", "Omen of Dextral Exaltation"], "suffix"]] as const)
      : []),
  ];

  for (const [lname, floor] of EXALT_ORB_FLOORS) {
    for (const [omens, sideOnly] of variants) {
      const c = cache.leverCost(lname, omens);
      if (c === null) continue;
      let frontier: Array<readonly [MdpState, number]> = [[st, 1.0]];
      let conf: WeightConfidence = "verified_community";
      for (let draw = 0; draw < 2; draw += 1) {
        const nextAcc: Array<readonly [MdpState, number]> = [];
        for (const [cur, pCur] of frontier) {
          if (pCur <= 1e-12) continue;
          const op = sideOnly !== "suffix" && cur.nPref < base.maxPrefixes;
          const os = sideOnly !== "prefix" && cur.nSuff < base.maxSuffixes;
          if (!op && !os) {
            nextAcc.push([cur, pCur]);
            continue;
          }
          const probs = cache.normalAddProbs(
            op,
            os,
            floor,
            cur.hitMask,
            cur.hasStartingTagLock === true,
          );
          conf = probs.confidence;
          for (const [ns, pStep] of addMdpDist(cur, targets, probs, {
            allowMissPref: op,
            allowMissSuff: os,
          })) {
            nextAcc.push([ns, pCur * pStep]);
          }
        }
        frontier = mergeMdpDist(nextAcc);
      }
      if (frontier.length > 0) {
        actions.push({
          kind: "lever",
          leverName: lname,
          omens,
          costEx: c,
          transitions: frontier,
          confidence: conf,
          note: "高阶崇高预兆：单次消耗追加 2 条词缀",
        });
      }
    }
  }
}

function pushMdpChaosFromSubBranches(
  actions: MdpAction[],
  subSources: readonly (readonly [MdpState, number])[],
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  omens: readonly string[],
  note: string,
): void {
  for (const [lname, floor] of CHAOS_ORB_FLOORS) {
    const c = cache.leverCost(lname, omens);
    if (c === null) continue;
    const dist: Array<readonly [MdpState, number]> = [];
    let conf: WeightConfidence = "verified_community";
    for (const [sub, subW] of subSources) {
      const probs = cache.normalAddProbs(
        sub.nPref < base.maxPrefixes,
        sub.nSuff < base.maxSuffixes,
        floor,
        sub.hitMask,
        sub.hasStartingTagLock === true,
      );
      conf = probs.confidence;
      for (const [ns, p] of addMdpDist(sub, targets, probs)) {
        dist.push([ns, subW * p]);
      }
    }
    if (dist.length > 0) {
      actions.push({
        kind: "lever",
        leverName: lname,
        omens,
        costEx: c,
        transitions: mergeMdpDist(dist),
        confidence: conf,
        note,
      });
    }
  }
}

/**
 * Chaos Orb family for MDP:
 * 1. Naked Chaos / Greater Chaos / Perfect Chaos (fractured-immune uniform removal)
 * 2. Omen of Whittling (junk removal)
 * 3. Omen of Sinistral / Dextral Erasure (side-scoped removal)
 */
export function appendMdpChaosAndErasureActions(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  jk: RemovableJunkCounts,
  hitP: number,
  hitS: number,
): void {
  if (st.hasAbyssMark || jk.remJunkTot <= 0) return;

  const fracP = isTarget0LockedOnSide(st, targets, "prefix") ? 1 : 0;
  const fracS = isTarget0LockedOnSide(st, targets, "suffix") ? 1 : 0;
  const remP = st.nPref - fracP - jk.fracJunkP;
  const remS = st.nSuff - fracS - jk.fracJunkS;
  const remTot = remP + remS;

  // 1. Naked Chaos / Greater Chaos / Perfect Chaos (no removal omen)
  if (remTot > 0) {
    const nakedSubs: Array<readonly [MdpState, number]> = [];
    for (const [side, remSide, sideJunk, dp, ds] of [
      ["prefix", remP, jk.remJunkP, 1, 0],
      ["suffix", remS, jk.remJunkS, 0, 1],
    ] as const) {
      if (remSide <= 0 || sideJunk <= 0) continue;
      for (const b of splitDesecratedTagLockRemoval(
        st,
        side,
        sideJunk,
        { ...st, nPref: st.nPref - dp, nSuff: st.nSuff - ds },
        sideJunk / remTot,
        jk.remJunkTot,
        cache.startingTagLock,
      )) {
        nakedSubs.push(b);
      }
    }
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      if (t === undefined || (st.hitMask & (1 << idx)) === 0) continue;
      if (st.hasFracturedTarget && idx === 0) continue;
      const dp = t.affixSide === "prefix" ? 1 : 0;
      nakedSubs.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << idx),
          nPref: st.nPref - dp,
          nSuff: st.nSuff - (1 - dp),
        },
        1.0 / remTot,
      ]);
    }
    if (isMdpUnitDist(nakedSubs)) {
      const hasFrac =
        st.hasFracturedTarget ||
        (st.hasStartingTagLock === true && cache.startingTagLock.lockFractured);
      pushMdpChaosFromSubBranches(
        actions,
        nakedSubs,
        base,
        targets,
        cache,
        [],
        hasFrac ? "裸混沌石重洗分裂底（分裂词缀免疫移除）" : "裸混沌石等概率替换非分裂词缀",
      );
    }
  }

  // 2. Omen of Whittling
  const whittleSubs: Array<readonly [MdpState, number]> = [];
  for (const [side, sideJunk, dp, ds] of [
    ["prefix", jk.remJunkP, 1, 0],
    ["suffix", jk.remJunkS, 0, 1],
  ] as const) {
    if (sideJunk <= 0) continue;
    for (const b of splitDesecratedTagLockRemoval(
      st,
      side,
      sideJunk,
      { ...st, nPref: st.nPref - dp, nSuff: st.nSuff - ds },
      sideJunk / jk.remJunkTot,
      jk.remJunkTot,
      cache.startingTagLock,
    )) {
      whittleSubs.push(b);
    }
  }
  if (whittleSubs.length > 0) {
    pushMdpChaosFromSubBranches(
      actions,
      whittleSubs,
      base,
      targets,
      cache,
      ["Omen of Whittling"],
      "",
    );
  }

  // 3. Omen of Sinistral / Dextral Erasure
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
      remP,
      hitS > 0 ||
        st.nSuff >= base.maxSuffixes ||
        st.nPref >= base.maxPrefixes ||
        prefHasTargetedJunk,
    ],
    [
      "suffix",
      "Omen of Dextral Erasure",
      jk.remJunkS,
      remS,
      hitP > 0 ||
        st.nPref >= base.maxPrefixes ||
        st.nSuff >= base.maxSuffixes ||
        suffHasTargetedJunk,
    ],
  ];
  for (const [side, omenName, sideJunk, remSide, protectOpp] of erasureSides) {
    if (!protectOpp || sideJunk <= 0 || remSide <= 0) continue;
    const erasureSubs: Array<readonly [MdpState, number]> = [];
    const dp = side === "prefix" ? 1 : 0;
    for (const b of splitDesecratedTagLockRemoval(
      st,
      side,
      sideJunk,
      { ...st, nPref: st.nPref - dp, nSuff: st.nSuff - (1 - dp) },
      sideJunk / remSide,
      jk.remJunkTot,
      cache.startingTagLock,
    )) {
      erasureSubs.push(b);
    }
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      if (t === undefined || (st.hitMask & (1 << idx)) === 0) continue;
      if (t.affixSide !== side || (st.hasFracturedTarget && idx === 0)) continue;
      erasureSubs.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << idx),
          nPref: st.nPref - dp,
          nSuff: st.nSuff - (1 - dp),
        },
        1.0 / remSide,
      ]);
    }
    if (isMdpUnitDist(erasureSubs)) {
      pushMdpChaosFromSubBranches(
        actions,
        erasureSubs,
        base,
        targets,
        cache,
        [omenName],
        `${omenName} 仅抹除${side === "prefix" ? "前缀" : "后缀"}，保护对侧已成词缀`,
      );
    }
  }
}
