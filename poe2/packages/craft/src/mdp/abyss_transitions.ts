// SPDX-License-Identifier: GPL-3.0-only
/**
 * Compressed-state MDP Abyss desecration cycle transitions & shared state-distribution helpers:
 * - `Orb of Annulment + Omen of Light` (reversible removal of missed desecrated mod)
 * - `Essence of the Abyss` (+ optional Sinistral/Dextral Crystallisation) -> Mark of the Abyssal Lord
 * - Bone unveil: 0%-collateral Mark replacement & open-slot/full-side unveil with dual-omen
 *   `Sinistral/Dextral Necromancy + Abyssal Echoes`
 * Pure isomorphic module (0 node:* imports).
 */

import {
  type RemovableJunkCounts,
  splitOmenOfLightTagLockRemoval,
  splitSideScopedTagLockRemoval,
} from "../rules/dynamic_tags.js";
import { boneFamilyForSlug, CRAFT_VERSION_RULES } from "../rules/version_rules.js";
import type { AffixSide, BaseItemEntry, ItemRarity, TargetSpec } from "../types.js";
import {
  type AddProbSummary,
  type MdpAction,
  type MdpState,
  mergeMdpDist,
  normMdpDist,
  type PoolStatsCache,
} from "./cache.js";

export interface MdpAddDistOpts {
  readonly nextRarity?: ItemRarity;
  readonly setDesecrated?: boolean;
  readonly clearMark?: boolean;
  readonly allowMissPref?: boolean;
  readonly allowMissSuff?: boolean;
}

export function addMdpDist(
  st: MdpState,
  targets: readonly TargetSpec[],
  probs: AddProbSummary,
  opts?: MdpAddDistOpts,
): Array<readonly [MdpState, number]> {
  const rar = opts?.nextRarity ?? st.rarity;
  const setDes = opts?.setDesecrated === true;
  const des = setDes ? true : st.hasDesecrated;
  const mrk = opts?.clearMark === true ? false : st.hasAbyssMark;
  const keepMarkSide = !mrk ? undefined : st.abyssMarkSide;
  const allowMP = opts?.allowMissPref ?? true;
  const allowMS = opts?.allowMissSuff ?? true;
  const keepLock = st.rarity !== "NORMAL" && st.hasStartingTagLock === true;
  const keepDesJunkSide = st.hasDesecrated ? st.desecratedJunkSide : undefined;
  const dist: Array<readonly [MdpState, number]> = [];
  for (const [idx, p] of probs.hitProbs.entries()) {
    const isP = targets[idx]?.affixSide === "prefix";
    const nextDesSide = setDes ? null : keepDesJunkSide;
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask | (1 << idx),
        nPref: st.nPref + (isP ? 1 : 0),
        nSuff: st.nSuff + (isP ? 0 : 1),
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        ...(nextDesSide !== undefined ? { desecratedJunkSide: nextDesSide } : {}),
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepMarkSide !== undefined ? { abyssMarkSide: keepMarkSide } : {}),
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      p,
    ]);
  }
  if (allowMP && probs.missPref > 0) {
    const nextDesSide = setDes ? "prefix" : keepDesJunkSide;
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask,
        nPref: st.nPref + 1,
        nSuff: st.nSuff,
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        ...(nextDesSide !== undefined ? { desecratedJunkSide: nextDesSide } : {}),
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepMarkSide !== undefined ? { abyssMarkSide: keepMarkSide } : {}),
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      probs.missPref,
    ]);
  }
  if (allowMS && probs.missSuff > 0) {
    const nextDesSide = setDes ? "suffix" : keepDesJunkSide;
    dist.push([
      {
        rarity: rar,
        hitMask: st.hitMask,
        nPref: st.nPref,
        nSuff: st.nSuff + 1,
        hasCrafted: st.hasCrafted,
        hasDesecrated: des,
        ...(nextDesSide !== undefined ? { desecratedJunkSide: nextDesSide } : {}),
        hasFracturedTarget: st.hasFracturedTarget,
        hasAbyssMark: mrk,
        ...(keepMarkSide !== undefined ? { abyssMarkSide: keepMarkSide } : {}),
        ...(keepLock ? { hasStartingTagLock: true } : {}),
      },
      probs.missSuff,
    ]);
  }
  return dist;
}

export function isTarget0LockedOnSide(
  st: MdpState,
  targets: readonly TargetSpec[],
  sideOnly: AffixSide | null,
): boolean {
  if (!st.hasFracturedTarget || (st.hitMask & 1) === 0) return false;
  if (sideOnly === null) return true;
  return targets[0]?.affixSide === sideOnly;
}

export function isMdpUnitDist(items: ReadonlyArray<readonly [MdpState, number]>): boolean {
  let tot = 0;
  for (const [, p] of items) tot += p;
  return Math.abs(tot - 1.0) <= 1e-6;
}

interface MdpBoneTier {
  readonly name: string;
  readonly minModLevelFloor: number;
}

function legalMdpBoneTiers(bfam: string, ilvl: number): MdpBoneTier[] {
  if (bfam === "Cranium" || bfam === "Vertebrae") {
    return [
      {
        name: `Preserved ${bfam}`,
        minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.preserved,
      },
    ];
  }
  const out: MdpBoneTier[] = [];
  if (ilvl <= CRAFT_VERSION_RULES.boneMaxItemLevels.gnawed) {
    out.push({
      name: `Gnawed ${bfam}`,
      minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.gnawed,
    });
  }
  out.push({
    name: `Preserved ${bfam}`,
    minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.preserved,
  });
  if (ilvl >= CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.ancient) {
    out.push({
      name: `Ancient ${bfam}`,
      minModLevelFloor: CRAFT_VERSION_RULES.currencyMinModLevelFloors.bone.ancient,
    });
  }
  return out;
}

function appendMdpBoneVariants(
  actions: MdpAction[],
  sub: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  boneTiers: readonly MdpBoneTier[],
  clearMark: boolean,
  note: string,
): void {
  const openP = sub.nPref < base.maxPrefixes;
  const openS = sub.nSuff < base.maxSuffixes;
  if (!openP && !openS) return;
  const boneVariants: ReadonlyArray<readonly [readonly string[], boolean, boolean, boolean]> = [
    [[], openP, openS, false],
    [["Omen of Sinistral Necromancy"], openP, false, false],
    [["Omen of Dextral Necromancy"], false, openS, false],
    [["Omen of Abyssal Echoes"], openP, openS, true],
    [["Omen of Sinistral Necromancy", "Omen of Abyssal Echoes"], openP, false, true],
    [["Omen of Dextral Necromancy", "Omen of Abyssal Echoes"], false, openS, true],
  ];
  for (const boneSpec of boneTiers) {
    for (const [omens, op, os, ech] of boneVariants) {
      if (!op && !os) continue;
      const c = cache.leverCost(boneSpec.name, omens);
      if (c === null) continue;
      const probs = cache.desecrateProbs(
        op,
        os,
        boneSpec.minModLevelFloor,
        sub.hitMask,
        null,
        ech,
        sub.hasStartingTagLock === true,
      );
      const dist = addMdpDist(sub, targets, probs, {
        setDesecrated: true,
        clearMark,
        allowMissPref: openP,
        allowMissSuff: openS,
      });
      if (dist.length > 0) {
        actions.push({
          kind: "lever",
          leverName: boneSpec.name,
          omens,
          costEx: c,
          transitions: normMdpDist(dist),
          confidence: probs.confidence,
          note,
        });
      }
    }
  }
}

export function appendMdpAbyssCycleActions(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  ilvl: number,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  jk: RemovableJunkCounts,
  hitP: number,
  hitS: number,
): void {
  // 1. Omen of Light: deterministic removal of junk desecrated mod
  const desBlockedByFracture =
    st.hasStartingTagLock === true &&
    cache.startingTagLock.lockFractured &&
    cache.startingTagLock.isDesecrated;
  if (
    !desBlockedByFracture &&
    st.rarity === "RARE" &&
    st.hasDesecrated &&
    (st.desecratedJunkSide === "prefix" || st.desecratedJunkSide === "suffix")
  ) {
    const isP = st.desecratedJunkSide === "prefix";
    if ((isP && st.nPref > 0 && jk.remJunkP > 0) || (!isP && st.nSuff > 0 && jk.remJunkS > 0)) {
      const c = cache.leverCost("Orb of Annulment", ["Omen of Light"]);
      if (c !== null) {
        const cleaned: MdpState = {
          ...st,
          nPref: st.nPref - (isP ? 1 : 0),
          nSuff: st.nSuff - (isP ? 0 : 1),
          hasDesecrated: false,
          desecratedJunkSide: undefined,
        };
        const trans = mergeMdpDist(
          splitOmenOfLightTagLockRemoval(st, jk.remJunkTot - 1, cleaned, cache.startingTagLock),
        );
        if (trans.length > 0) {
          actions.push({
            kind: "lever",
            leverName: "Orb of Annulment",
            omens: ["Omen of Light"],
            costEx: c,
            transitions: trans,
            confidence: "exact_deterministic",
            note: "光明预兆 + 剥离石：100% 精准剥离废渎灵词缀，开启可逆深渊重洗循环",
          });
        }
      }
    }
  }

  const bfam = boneFamilyForSlug(base.poe2dbSlug);
  if (bfam === null || st.hasDesecrated) return;
  const boneTiers = legalMdpBoneTiers(bfam, ilvl);

  // 2. Bone Phase B: 0%-collateral Mark replacement when item bears Mark of the Abyssal Lord
  if (st.hasAbyssMark) {
    const markSide: AffixSide | null =
      st.abyssMarkSide === "prefix" || st.abyssMarkSide === "suffix"
        ? st.abyssMarkSide
        : jk.remJunkP > 0
          ? "prefix"
          : jk.remJunkS > 0
            ? "suffix"
            : null;
    if (
      markSide === null ||
      (markSide === "prefix" && st.nPref <= 0) ||
      (markSide === "suffix" && st.nSuff <= 0)
    ) {
      return;
    }
    const sub: MdpState = {
      ...st,
      nPref: markSide === "prefix" ? st.nPref - 1 : st.nPref,
      nSuff: markSide === "suffix" ? st.nSuff - 1 : st.nSuff,
      hasAbyssMark: false,
      abyssMarkSide: undefined,
    };
    appendMdpBoneVariants(
      actions,
      sub,
      base,
      targets,
      cache,
      boneTiers,
      true,
      "骨头 100% 定点吞掉深渊领主之印（零误伤其余词缀）",
    );
    return;
  }

  // 3. Regular open-slot Bone unveil (incl. dual-omen Sinistral/Dextral Necromancy + Abyssal Echoes)
  appendMdpBoneVariants(actions, st, base, targets, cache, boneTiers, false, "");

  // 4. Essence of the Abyss Phase A (bare + Sinistral/Dextral Crystallisation)
  appendMdpAbyssMarkPhaseA(actions, st, base, targets, cache, jk, hitP, hitS);
}

function appendMdpAbyssMarkPhaseA(
  actions: MdpAction[],
  st: MdpState,
  base: BaseItemEntry,
  targets: readonly TargetSpec[],
  cache: PoolStatsCache,
  jk: RemovableJunkCounts,
  hitP: number,
  hitS: number,
): void {
  const hitCount = hitP + hitS;
  const hasFullSide = st.nPref >= base.maxPrefixes || st.nSuff >= base.maxSuffixes;
  const hasFrac =
    st.hasFracturedTarget ||
    (st.hasStartingTagLock === true && cache.startingTagLock.lockFractured);
  if (
    jk.remJunkTot <= 0 ||
    !(
      (st.nPref + st.nSuff >= 5 && hitCount >= 2) ||
      (hasFullSide && hitCount >= 1 && st.nPref + st.nSuff >= 4) ||
      (hasFrac && st.nPref + st.nSuff >= 3)
    )
  ) {
    return;
  }

  const fracP = isTarget0LockedOnSide(st, targets, "prefix") ? 1 : 0;
  const fracS = isTarget0LockedOnSide(st, targets, "suffix") ? 1 : 0;
  const remP = st.nPref - fracP - jk.fracJunkP;
  const remS = st.nSuff - fracS - jk.fracJunkS;
  const remTotAll = remP + remS;

  const bareCost = remTotAll > 0 ? cache.leverCost("Essence of the Abyss", []) : null;
  if (bareCost !== null && remTotAll > 0) {
    const bareDist: Array<readonly [MdpState, number]> = [];
    for (const [side, remSide, sideJunk] of [
      ["prefix", remP, jk.remJunkP],
      ["suffix", remS, jk.remJunkS],
    ] as const) {
      if (remSide <= 0 || sideJunk <= 0) continue;
      for (const b of splitSideScopedTagLockRemoval(
        st,
        side,
        sideJunk,
        jk.remJunkTot,
        { ...st, hasAbyssMark: true, abyssMarkSide: side },
        sideJunk / remTotAll,
        cache.startingTagLock,
      )) {
        bareDist.push(b);
      }
    }
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      if (t === undefined || (st.hitMask & (1 << idx)) === 0) continue;
      if (st.hasFracturedTarget && idx === 0) continue;
      bareDist.push([
        {
          ...st,
          hitMask: st.hitMask & ~(1 << idx),
          hasAbyssMark: true,
          abyssMarkSide: t.affixSide,
        },
        1.0 / remTotAll,
      ]);
    }
    if (isMdpUnitDist(bareDist)) {
      actions.push({
        kind: "lever",
        leverName: "Essence of the Abyss",
        omens: [],
        costEx: bareCost,
        transitions: mergeMdpDist(bareDist),
        confidence: "exact_deterministic",
        note: "裸深渊精华：将非分裂词缀转为深渊领主之印，供后续骨头零风险定点替换",
      });
    }
  }

  const crystVariants: ReadonlyArray<readonly [readonly string[], AffixSide, number, number]> = [
    ...(jk.remJunkP > 0 && remP > 0
      ? ([[["Omen of Sinistral Crystallisation"], "prefix", jk.remJunkP, remP]] as const)
      : []),
    ...(jk.remJunkS > 0 && remS > 0
      ? ([[["Omen of Dextral Crystallisation"], "suffix", jk.remJunkS, remS]] as const)
      : []),
  ];
  for (const [omens, side, sideJunk, remSide] of crystVariants) {
    const c = cache.leverCost("Essence of the Abyss", omens);
    if (c === null) continue;
    const dist: Array<readonly [MdpState, number]> = splitSideScopedTagLockRemoval(
      st,
      side,
      sideJunk,
      jk.remJunkTot,
      { ...st, hasAbyssMark: true, abyssMarkSide: side },
      sideJunk / remSide,
      cache.startingTagLock,
    );
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      if (t === undefined || (st.hitMask & (1 << idx)) === 0) continue;
      if (t.affixSide !== side || (st.hasFracturedTarget && idx === 0)) continue;
      dist.push([
        { ...st, hitMask: st.hitMask & ~(1 << idx), hasAbyssMark: true, abyssMarkSide: side },
        1.0 / remSide,
      ]);
    }
    if (isMdpUnitDist(dist)) {
      actions.push({
        kind: "lever",
        leverName: "Essence of the Abyss",
        omens,
        costEx: c,
        transitions: mergeMdpDist(dist),
        confidence: "exact_deterministic",
        note: `深渊精华 + ${omens[0]}：将${side === "prefix" ? "前缀" : "后缀"}废词转为深渊领主之印，供后续骨头零风险定点替换`,
      });
    }
  }
}
