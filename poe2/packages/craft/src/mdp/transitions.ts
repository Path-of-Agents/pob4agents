// SPDX-License-Identifier: GPL-3.0-only
/**
 * Compressed-state MDP Bellman transition synthesis for PoE2 1.0 crafting.
 * Enforces max-1 Crafted slot lock, independent max-1 Desecrated slot (unfracturable in 1.0),
 * and fractured-target immunity on both Annulment and Perfect Essence / Alloy.
 * Pure isomorphic module (0 node:* imports).
 */

import { splitStartingTagLockRemoval } from "../rules/dynamic_tags.js";
import {
  AUGMENT_ORB_FLOORS,
  boneFamilyForSlug,
  CHAOS_ORB_FLOORS,
  CRAFT_VERSION_RULES,
  EXALT_ORB_FLOORS,
  REGAL_ORB_FLOORS,
  selectBoneTierForIlvl,
  TRANSMUTE_ORB_FLOORS,
} from "../rules/version_rules.js";
import type {
  AffixSide,
  BaseItemEntry,
  ItemRarity,
  TargetSpec,
  WeightConfidence,
} from "../types.js";
import {
  type AddProbSummary,
  type MdpAction,
  type MdpState,
  mdpStatesEqual,
  mergeMdpDist,
  normMdpDist,
  type PoolStatsCache,
} from "./cache.js";

interface AddDistOpts {
  readonly nextRarity?: ItemRarity;
  readonly setDesecrated?: boolean;
  readonly clearMark?: boolean;
  readonly allowMissPref?: boolean;
  readonly allowMissSuff?: boolean;
}

function addDist(
  st: MdpState,
  targets: readonly TargetSpec[],
  probs: AddProbSummary,
  opts?: AddDistOpts,
): Array<readonly [MdpState, number]> {
  const rar = opts?.nextRarity ?? st.rarity;
  const des = opts?.setDesecrated === true ? true : st.hasDesecrated;
  const mrk = opts?.clearMark === true ? false : st.hasAbyssMark;
  const allowMP = opts?.allowMissPref ?? true;
  const allowMS = opts?.allowMissSuff ?? true;
  const keepLock = st.rarity !== "NORMAL" && st.hasStartingTagLock === true;
  const dist: Array<readonly [MdpState, number]> = [];
  for (const [idx, p] of probs.hitProbs.entries()) {
    const isP = targets[idx]?.affixSide === "prefix";
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask | (1 << idx),
        nPref: st.nPref + (isP ? 1 : 0),
        nSuff: st.nSuff + (isP ? 0 : 1),
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      p,
    ]);
  }
  if (allowMP && probs.missPref > 0) {
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask,
        nPref: st.nPref + 1,
        nSuff: st.nSuff,
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      probs.missPref,
    ]);
  }
  if (allowMS && probs.missSuff > 0) {
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask,
        nPref: st.nPref,
        nSuff: st.nSuff + 1,
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      probs.missSuff,
    ]);
  }
  return dist;
}

function isTarget0LockedOnSide(
  st: MdpState,
  targets: readonly TargetSpec[],
  sideOnly: AffixSide | null,
): boolean {
  if (!st.hasFracturedTarget || (st.hitMask & 1) === 0) return false;
  if (sideOnly === null) return true;
  return targets[0]?.affixSide === sideOnly;
}

function appendAnnulActions(
  actions: MdpAction[],
  st: MdpState,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  junkP: number,
  junkS: number,
): void {
  const variants: ReadonlyArray<readonly [readonly string[], AffixSide | null]> = [
    [[], null],
    [["Omen of Sinistral Annulment"], "prefix"],
    [["Omen of Dextral Annulment"], "suffix"],
  ];
  for (const [omens, sideOnly] of variants) {
    const remP = sideOnly !== "suffix" ? st.nPref : 0;
    const remS = sideOnly !== "prefix" ? st.nSuff : 0;
    const fracLocked = isTarget0LockedOnSide(st, targets, sideOnly);
    const remTot = remP + remS - (fracLocked ? 1 : 0);
    if (remTot <= 0) continue;
    const c = cache.leverCost("Orb of Annulment", omens);
    if (c === null) continue;
    const dist: Array<readonly [MdpState, number]> = [];
    const junkTot = junkP + junkS;
    if (remP > 0 && junkP > 0) {
      for (const b of splitStartingTagLockRemoval(
        st,
        junkTot,
        { ...st, nPref: st.nPref - 1 },
        junkP / remTot,
        cache.startingTagLockFractured,
      )) {
        dist.push(b);
      }
    }
    if (remS > 0 && junkS > 0) {
      for (const b of splitStartingTagLockRemoval(
        st,
        junkTot,
        { ...st, nSuff: st.nSuff - 1 },
        junkS / remTot,
        cache.startingTagLockFractured,
      )) {
        dist.push(b);
      }
    }
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      if (t === undefined || (st.hitMask & (1 << idx)) === 0) continue;
      if (sideOnly !== null && t.affixSide !== sideOnly) continue;
      if (st.hasFracturedTarget && idx === 0) continue;
      const dp = t.affixSide === "prefix" ? 1 : 0;
      dist.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << idx),
          nPref: st.nPref - dp,
          nSuff: st.nSuff - (1 - dp),
        },
        1.0 / remTot,
      ]);
    }
    if (dist.length > 0) {
      actions.push({
        kind: "lever",
        leverName: "Orb of Annulment",
        omens,
        costEx: c,
        transitions: normMdpDist(dist),
        confidence: "exact_deterministic",
        note: "",
      });
    }
  }
}

function appendChaosWhittlingActions(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  junkP: number,
  junkS: number,
): void {
  const junkTot = junkP + junkS;
  if (junkTot <= 0) return;
  const pJp = junkP / junkTot;
  const orbs = CHAOS_ORB_FLOORS;
  const whittleOmens: readonly string[] = ["Omen of Whittling"];
  for (const [lname, floor] of orbs) {
    const c = cache.leverCost(lname, whittleOmens);
    if (c === null) continue;
    const dist: Array<readonly [MdpState, number]> = [];
    let conf: WeightConfidence = "verified_community";
    const sides: ReadonlyArray<readonly [boolean, number]> = [
      [true, pJp],
      [false, 1.0 - pJp],
    ];
    for (const [remPFlag, ws] of sides) {
      if (ws <= 0) continue;
      const baseSub: MdpState = {
        ...st,
        nPref: st.nPref - (remPFlag ? 1 : 0),
        nSuff: st.nSuff - (remPFlag ? 0 : 1),
      };
      for (const [sub, subW] of splitStartingTagLockRemoval(
        st,
        junkTot,
        baseSub,
        ws,
        cache.startingTagLockFractured,
      )) {
        const probs = cache.normalAddProbs(
          sub.nPref < base.maxPrefixes,
          sub.nSuff < base.maxSuffixes,
          floor,
          st.hitMask,
          sub.hasStartingTagLock === true,
        );
        conf = probs.confidence;
        for (const [ns, p] of addDist(sub, targets, probs)) {
          dist.push([ns, subW * p]);
        }
      }
    }
    if (dist.length > 0) {
      actions.push({
        kind: "lever",
        leverName: lname,
        omens: whittleOmens,
        costEx: c,
        transitions: mergeMdpDist(dist),
        confidence: conf,
        note: "",
      });
    }
  }
}

function appendPerfectEssenceActions(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  junkP: number,
  junkS: number,
): void {
  // STRICTLY gated by `!st.hasCrafted` per PoE2 0.5.0+ single Crafted mod cap
  if (st.hasCrafted || st.nPref + st.nSuff <= 0) return;
  const maxP = base.maxPrefixes;
  const maxS = base.maxSuffixes;
  const variants: ReadonlyArray<readonly [readonly string[], AffixSide | null]> = [
    [[], null],
    [["Omen of Sinistral Crystallisation"], "prefix"],
    [["Omen of Dextral Crystallisation"], "suffix"],
  ];

  for (const [idx, plist] of cache.matchingPerfEssences.entries()) {
    if ((st.hitMask & (1 << idx)) !== 0) continue;
    const isP = targets[idx]?.affixSide === "prefix";
    const dpAdd = isP ? 1 : 0;
    const dsAdd = isP ? 0 : 1;
    for (const lv of plist.slice(0, 2)) {
      for (const [omens, sideOnly] of variants) {
        const c = cache.leverCost(lv.name, omens);
        if (c === null) continue;
        const fracLocked = isTarget0LockedOnSide(st, targets, sideOnly);
        const remP = sideOnly !== "suffix" ? st.nPref : 0;
        const remS = sideOnly !== "prefix" ? st.nSuff : 0;
        const remTot = remP + remS - (fracLocked ? 1 : 0);
        if (remTot <= 0) continue;

        const junkTot = junkP + junkS;
        const dist: Array<readonly [MdpState, number]> = [];
        if (remP > 0 && junkP > 0 && ((isP && st.nPref - 1 < maxP) || (!isP && st.nSuff < maxS))) {
          const nextSt: MdpState = {
            ...st,
            hitMask: st.hitMask | (1 << idx),
            nPref: st.nPref - 1 + dpAdd,
            nSuff: st.nSuff + dsAdd,
            hasCrafted: true,
          };
          for (const b of splitStartingTagLockRemoval(
            st,
            junkTot,
            nextSt,
            junkP / remTot,
            cache.startingTagLockFractured,
          )) {
            dist.push(b);
          }
        }
        if (remS > 0 && junkS > 0 && ((!isP && st.nSuff - 1 < maxS) || (isP && st.nPref < maxP))) {
          const nextSt: MdpState = {
            ...st,
            hitMask: st.hitMask | (1 << idx),
            nPref: st.nPref + dpAdd,
            nSuff: st.nSuff - 1 + dsAdd,
            hasCrafted: true,
          };
          for (const b of splitStartingTagLockRemoval(
            st,
            junkTot,
            nextSt,
            junkS / remTot,
            cache.startingTagLockFractured,
          )) {
            dist.push(b);
          }
        }
        for (let hI = 0; hI < targets.length; hI += 1) {
          const ht = targets[hI];
          if (ht === undefined || (st.hitMask & (1 << hI)) === 0) continue;
          if (sideOnly !== null && ht.affixSide !== sideOnly) continue;
          if (st.hasFracturedTarget && hI === 0) continue;
          const dp = ht.affixSide === "prefix" ? 1 : 0;
          const np2 = st.nPref - dp + dpAdd;
          const ns2 = st.nSuff - (1 - dp) + dsAdd;
          if (np2 <= maxP && ns2 <= maxS) {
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
        if (dist.length > 0) {
          actions.push({
            kind: "lever",
            leverName: lv.name,
            omens,
            costEx: c,
            transitions: mergeMdpDist(dist),
            confidence: "exact_deterministic",
            note: "",
          });
        }
      }
    }
  }
}

function appendDesecrateAndFractureActions(
  actions: MdpAction[],
  st: MdpState,
  startKey: MdpState,
  base: BaseItemEntry,
  ilvl: number,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  hitP: number,
  hitS: number,
): void {
  const openP = st.nPref < base.maxPrefixes;
  const openS = st.nSuff < base.maxSuffixes;
  const bfam = boneFamilyForSlug(base.poe2dbSlug);
  if (bfam !== null && !st.hasDesecrated && (openP || openS)) {
    const boneSpec = selectBoneTierForIlvl(ilvl, bfam);
    const bname = boneSpec.name;
    const floor = boneSpec.minModLevelFloor;
    const boneVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean, boolean]> = [
      [[], openP, openS, false],
      [["Omen of Sinistral Necromancy"], openP, false, false],
      [["Omen of Dextral Necromancy"], false, openS, false],
      [["Omen of Abyssal Echoes"], openP, openS, true],
    ];
    for (const [omens, op, os, ech] of boneVariants) {
      if (!op && !os) continue;
      const c = cache.leverCost(bname, omens);
      if (c === null) continue;
      const probs = cache.desecrateProbs(
        op,
        os,
        floor,
        st.hitMask,
        null,
        ech,
        st.hasStartingTagLock === true,
      );
      const dist = addDist(st, targets, probs, {
        setDesecrated: true,
        clearMark: true,
        allowMissPref: openP,
        allowMissSuff: openS,
      });
      if (dist.length > 0) {
        actions.push({
          kind: "lever",
          leverName: bname,
          omens,
          costEx: c,
          transitions: normMdpDist(dist),
          confidence: probs.confidence,
          note: "",
        });
      }
    }
  }

  const minFracturable = CRAFT_VERSION_RULES.singleItemModCaps.fractureMinFracturableMods;
  const nonFracturableCount =
    !CRAFT_VERSION_RULES.singleItemModCaps.desecratedFracturable && st.hasDesecrated ? 1 : 0;
  const fracturableCount = st.nPref + st.nSuff - nonFracturableCount;
  // Conservative lower bound: compressed MdpState does not track which hit target is Desecrated,
  // so when `hasDesecrated` is true (e.g. `hitP + hitS === 1`), subtract 1 potential Desecrated
  // hit to avoid treating an unfracturable Desecrated target as fracturable.
  const fracturableHits = Math.max(0, hitP + hitS - nonFracturableCount);
  if (fracturableCount >= minFracturable && !st.hasFracturedTarget && fracturableHits > 0) {
    const c = cache.leverCost("Fracturing Orb");
    if (c !== null) {
      const pLock = Math.min(1.0, fracturableHits / fracturableCount);
      actions.push({
        kind: "lever",
        leverName: "Fracturing Orb",
        omens: [],
        costEx: c,
        transitions: mergeMdpDist([
          [{ ...st, hasFracturedTarget: true }, pLock],
          [startKey, 1.0 - pLock],
        ]),
        confidence: "exact_deterministic",
        note: "",
      });
    }
  }
}

export function actionsForMdpState(
  st: MdpState,
  startKey: MdpState,
  base: BaseItemEntry,
  ilvl: number,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  baseCostEx: number,
): MdpAction[] {
  const actions: MdpAction[] = [];
  const fullMask = (1 << targets.length) - 1;
  if (st.hitMask === fullMask) return actions;

  if (!mdpStatesEqual(st, startKey)) {
    actions.push({
      kind: "restart",
      leverName: "Restart (Fresh Base)",
      omens: [],
      costEx: Math.max(0.1, baseCostEx),
      transitions: [[startKey, 1.0]],
      confidence: "exact_deterministic",
      note: "止损重开",
    });
  }

  if (st.rarity === "NORMAL") {
    const trans = TRANSMUTE_ORB_FLOORS;
    for (const [lname, floor] of trans) {
      const c = cache.leverCost(lname);
      if (c === null) continue;
      const probs = cache.normalAddProbs(true, true, floor, 0);
      const dist = addDist(st, targets, probs, { nextRarity: "MAGIC" });
      if (dist.length > 0) {
        actions.push({
          kind: "lever",
          leverName: lname,
          omens: [],
          costEx: c,
          transitions: normMdpDist(dist),
          confidence: probs.confidence,
          note: "",
        });
      }
    }
    return actions;
  }

  if (st.rarity === "MAGIC") {
    const openP = st.nPref < 1;
    const openS = st.nSuff < 1;
    if (openP || openS) {
      const augs = AUGMENT_ORB_FLOORS;
      for (const [lname, floor] of augs) {
        const c = cache.leverCost(lname);
        if (c === null) continue;
        const probs = cache.normalAddProbs(
          openP,
          openS,
          floor,
          st.hitMask,
          st.hasStartingTagLock === true,
        );
        const dist = addDist(st, targets, probs);
        if (dist.length > 0) {
          actions.push({
            kind: "lever",
            leverName: lname,
            omens: [],
            costEx: c,
            transitions: normMdpDist(dist),
            confidence: probs.confidence,
            note: "",
          });
        }
      }
    }
    const regals = REGAL_ORB_FLOORS;
    for (const [lname, floor] of regals) {
      const c = cache.leverCost(lname, []);
      if (c === null) continue;
      const probs = cache.normalAddProbs(
        true,
        true,
        floor,
        st.hitMask,
        st.hasStartingTagLock === true,
      );
      const dist = addDist(st, targets, probs, { nextRarity: "RARE" });
      if (dist.length > 0) {
        actions.push({
          kind: "lever",
          leverName: lname,
          omens: [],
          costEx: c,
          transitions: normMdpDist(dist),
          confidence: probs.confidence,
          note: "",
        });
      }
    }
    if (!st.hasCrafted) {
      for (const [idx, essList] of cache.matchingEssences.entries()) {
        if ((st.hitMask & (1 << idx)) !== 0) continue;
        const isP = targets[idx]?.affixSide === "prefix";
        for (const ess of essList.slice(0, 2)) {
          const c = cache.leverCost(ess.name);
          if (c === null) continue;
          const ns: MdpState = {
            ...st,
            rarity: "RARE",
            hitMask: st.hitMask | (1 << idx),
            nPref: st.nPref + (isP ? 1 : 0),
            nSuff: st.nSuff + (isP ? 0 : 1),
            hasCrafted: true,
          };
          actions.push({
            kind: "lever",
            leverName: ess.name,
            omens: [],
            costEx: c,
            transitions: [[ns, 1.0]],
            confidence: "exact_deterministic",
            note: "",
          });
        }
      }
    }
    return actions;
  }

  // RARE state actions
  const openP = st.nPref < base.maxPrefixes;
  const openS = st.nSuff < base.maxSuffixes;
  if (openP || openS) {
    const exalts = EXALT_ORB_FLOORS;
    const exVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean]> = [
      [[], openP, openS],
      [["Omen of Sinistral Exaltation"], openP, false],
      [["Omen of Dextral Exaltation"], false, openS],
    ];
    for (const [lname, floor] of exalts) {
      for (const [omens, op, os] of exVariants) {
        if (!op && !os) continue;
        const c = cache.leverCost(lname, omens);
        if (c === null) continue;
        const probs = cache.normalAddProbs(
          op,
          os,
          floor,
          st.hitMask,
          st.hasStartingTagLock === true,
        );
        const dist = addDist(st, targets, probs, {
          allowMissPref: openP,
          allowMissSuff: openS,
        });
        if (dist.length > 0) {
          actions.push({
            kind: "lever",
            leverName: lname,
            omens,
            costEx: c,
            transitions: normMdpDist(dist),
            confidence: probs.confidence,
            note: "",
          });
        }
      }
    }
  }

  let hitP = 0;
  let hitS = 0;
  for (let i = 0; i < targets.length; i += 1) {
    if ((st.hitMask & (1 << i)) === 0) continue;
    if (targets[i]?.affixSide === "prefix") hitP += 1;
    else hitS += 1;
  }
  const junkP = Math.max(0, st.nPref - hitP);
  const junkS = Math.max(0, st.nSuff - hitS);
  if (st.nPref + st.nSuff > 0) {
    appendAnnulActions(actions, st, targets, cache, junkP, junkS);
  }
  appendChaosWhittlingActions(actions, st, base, targets, cache, junkP, junkS);
  appendPerfectEssenceActions(actions, st, base, targets, cache, junkP, junkS);
  appendDesecrateAndFractureActions(actions, st, startKey, base, ilvl, targets, cache, hitP, hitS);
  return actions;
}
