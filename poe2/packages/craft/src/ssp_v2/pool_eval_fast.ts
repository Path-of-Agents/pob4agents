// SPDX-License-Identifier: GPL-3.0-only
/**
 * Zero-Set / zero-Map flat typed-array pool probability evaluator for CraftSolver v2 (`ssp_v2`).
 * Pure isomorphic module (0 `node:*` imports, strictly re-entrant with zero shared mutable scratch).
 */

import {
  type CompiledModPoolIndex,
  catalystBitForTag,
  confidenceFromRank,
  createDynamicBitmask,
  filterCompiledPoolIndices,
  setBitmaskBit,
  spellLockMaskFromTags,
} from "../catalog/bitmask_index.js";
import { catalysingModWeight } from "../rules/catalyst_rules.js";
import { guaranteedAddsTagsForTarget } from "../rules/dynamic_tags.js";
import type { TargetSpec, WeightConfidence } from "../types.js";
import type { CompiledJackpotPool } from "./jackpot_whitelist.js";
import type { V2AddProbs } from "./pool_transitions.js";
import { HEAVY_PAD_WEIGHT_THRESHOLD } from "./state_codec.js";

export const MAX_BITMASK_TARGETS = 30;

export interface PreparedV2SubPool {
  readonly index: CompiledModPoolIndex;
  readonly targetCount: number;
  readonly targetFamilyIds: Int32Array;
  /** Bit `t` set iff `targets[t].matchingModIds.has(mod.modId)` (`targetCount <= 30`). */
  readonly modTargetMask: Int32Array;
  /** Dense modId integer shared across normal & desecrated pools for exact Boss Omen exclusion. */
  readonly modUniqueId: Int32Array;
}

export interface PreparedV2PoolData {
  readonly normal: PreparedV2SubPool;
  readonly desecrated: PreparedV2SubPool;
  readonly normalMagicResale: Float64Array;
  readonly normalRareResale: Float64Array;
  readonly hasUserJackpot: boolean;
  readonly baseSpellLockMask: number;
  readonly startingSpellLockMask: number;
  readonly targetSpellLockMasks: Uint8Array;
  readonly allTargetMask: number;
}

function prepareSubPool(
  index: CompiledModPoolIndex,
  targets: readonly TargetSpec[],
  modIdToUnique: Map<string, number>,
): PreparedV2SubPool {
  const count = index.count;
  const targetCount = targets.length;
  if (targetCount > MAX_BITMASK_TARGETS) {
    throw new RangeError(
      `V2PoolCache supports at most ${MAX_BITMASK_TARGETS} targets in a 32-bit hitMask (got ${targetCount}).`,
    );
  }
  const targetFamilyIds = new Int32Array(targetCount);
  for (let t = 0; t < targetCount; t += 1) {
    const fam = targets[t]?.familyId;
    targetFamilyIds[t] = fam !== undefined ? (index.familyToId.get(fam) ?? -1) : -1;
  }

  const modTargetMask = new Int32Array(count);
  const modUniqueId = new Int32Array(count);

  for (let i = 0; i < count; i += 1) {
    const m = index.mods[i];
    if (m === undefined) continue;
    let uid = modIdToUnique.get(m.modId);
    if (uid === undefined) {
      uid = modIdToUnique.size;
      modIdToUnique.set(m.modId, uid);
    }
    modUniqueId[i] = uid;

    let mask = 0;
    for (let t = 0; t < targetCount; t += 1) {
      if (targets[t]?.matchingModIds.has(m.modId)) {
        mask |= 1 << t;
      }
    }
    modTargetMask[i] = mask;
  }

  return {
    index,
    targetCount,
    targetFamilyIds,
    modTargetMask,
    modUniqueId,
  };
}

export function prepareV2PoolData(
  normalIndex: CompiledModPoolIndex,
  desecIndex: CompiledModPoolIndex,
  targets: readonly TargetSpec[],
  jackpot: CompiledJackpotPool,
  baseTags: readonly string[],
  startingExtraTags: readonly string[],
): PreparedV2PoolData {
  const modIdToUnique = new Map<string, number>();
  const normal = prepareSubPool(normalIndex, targets, modIdToUnique);
  const desecrated = prepareSubPool(desecIndex, targets, modIdToUnique);

  const hasUserJackpot = jackpot.enabled && jackpot.valuationSource === "user_assumption";
  const normalMagicResale = new Float64Array(normalIndex.count);
  const normalRareResale = new Float64Array(normalIndex.count);
  if (hasUserJackpot) {
    for (let i = 0; i < normalIndex.count; i += 1) {
      const m = normalIndex.mods[i];
      if (m !== undefined && jackpot.jackpotModIds.has(m.modId)) {
        normalMagicResale[i] = jackpot.magicResaleByModId.get(m.modId) ?? 0;
        normalRareResale[i] = jackpot.rareResaleByModId.get(m.modId) ?? 0;
      }
    }
  }

  const targetSpellLockMasks = new Uint8Array(targets.length);
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i];
    if (t !== undefined) {
      targetSpellLockMasks[i] = spellLockMaskFromTags(guaranteedAddsTagsForTarget(t));
    }
  }

  const allTargetMask = (1 << targets.length) - 1;

  return {
    normal,
    desecrated,
    normalMagicResale,
    normalRareResale,
    hasUserJackpot,
    baseSpellLockMask: spellLockMaskFromTags(baseTags),
    startingSpellLockMask: spellLockMaskFromTags(startingExtraTags),
    targetSpellLockMasks,
    allTargetMask,
  };
}

export function resolveV2SpellLockMask(
  data: PreparedV2PoolData,
  hitMask: number,
  useStartingTagLock: boolean,
): number {
  let mask = data.baseSpellLockMask;
  if (useStartingTagLock) {
    mask |= data.startingSpellLockMask;
  }
  if (hitMask !== 0) {
    const perTarget = data.targetSpellLockMasks;
    for (let i = 0; i < perTarget.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        mask |= perTarget[i] ?? 0;
      }
    }
  }
  return mask;
}

export function buildBlockedMaskForHitMask(sub: PreparedV2SubPool, hitMask: number): Uint32Array {
  if (hitMask === 0 || sub.index.familyWordCount === 0) {
    return new Uint32Array(0);
  }
  const mask = createDynamicBitmask(sub.index.familyCount);
  const fids = sub.targetFamilyIds;
  for (let i = 0; i < fids.length; i += 1) {
    if ((hitMask & (1 << i)) !== 0) {
      const fid = fids[i] ?? -1;
      if (fid >= 0) setBitmaskBit(mask, fid);
    }
  }
  return mask;
}

export function modMatchesTargetIdx(
  sub: PreparedV2SubPool,
  modIdx: number,
  targetIdx: number,
): boolean {
  if (targetIdx < 0 || targetIdx >= MAX_BITMASK_TARGETS) return false;
  return ((sub.modTargetMask[modIdx] ?? 0) & (1 << targetIdx)) !== 0;
}

export function evalV2NormalAddProbs(params: {
  readonly data: PreparedV2PoolData;
  readonly ilvl: number;
  readonly avgHeavyPadWeight: number;
  readonly heldCutoffLvl: number;
  readonly openP: boolean;
  readonly openS: boolean;
  readonly floor: number;
  readonly hitMask: number;
  readonly heavyPad: boolean;
  readonly resultRarity: "MAGIC" | "RARE";
  readonly allowJackpotLiquidation: boolean;
  readonly catalystTag: string | null;
  readonly catalystQuality: number;
  readonly effSpellLockMask: number;
}): V2AddProbs {
  const { data } = params;
  const sub = data.normal;
  const idx = sub.index;
  const blockedMask = buildBlockedMaskForHitMask(sub, params.hitMask);
  const matched = filterCompiledPoolIndices(idx, {
    openP: params.openP,
    openS: params.openS,
    ilvl: params.ilvl,
    minModLevel: params.floor,
    blockedFamilyMask: blockedMask,
    effectiveSpellLockMask: params.effSpellLockMask,
  });

  const mLen = matched.length;
  const targetCount = sub.targetCount;
  const useCat = params.catalystTag !== null && params.catalystQuality > 0;
  const catBit = useCat ? catalystBitForTag(params.catalystTag) : 0;
  const catTagStr = params.catalystTag;
  const catQual = params.catalystQuality;
  const checkJackpot =
    params.allowJackpotLiquidation && params.hitMask === 0 && data.hasUserJackpot;
  const resaleArr =
    params.resultRarity === "MAGIC" ? data.normalMagicResale : data.normalRareResale;

  const targetWeights = new Float64Array(targetCount);
  const unhitMask = data.allTargetMask & ~params.hitMask;

  let rawTotW = 0;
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
  let jpWeightByResale: Map<number, number> | null = null;
  let minConfRank = 3;

  const { modWeight, modSide, modReqLevel, modConfRank, modCatalystMask, mods } = idx;
  const { modTargetMask } = sub;
  const heldCutoffLvl = params.heldCutoffLvl;

  for (let k = 0; k < mLen; k += 1) {
    const mi = matched[k] ?? 0;
    const baseW = modWeight[mi] ?? 0;
    let mw = baseW;
    if (useCat) {
      const hasTag =
        catBit !== 0
          ? ((modCatalystMask[mi] ?? 0) & catBit) !== 0
          : catTagStr !== null && (mods[mi]?.modTags.includes(catTagStr) ?? false);
      if (hasTag) {
        mw = catalysingModWeight(baseW, catQual);
      }
    }
    rawTotW += mw;
    const cr = modConfRank[mi] ?? 0;
    if (cr < minConfRank) minConfRank = cr;

    let activeBits = (modTargetMask[mi] ?? 0) & unhitMask;
    if (activeBits !== 0) {
      while (activeBits !== 0) {
        const lsb = activeBits & -activeBits;
        const tIdx = 31 - Math.clz32(lsb);
        targetWeights[tIdx] = (targetWeights[tIdx] ?? 0) + mw;
        activeBits ^= lsb;
      }
      continue;
    }

    if (checkJackpot) {
      const resale = resaleArr[mi] ?? 0;
      if (resale > 0) {
        jpW += mw;
        jpResaleWeighted += mw * resale;
        if (jpWeightByResale === null) jpWeightByResale = new Map<number, number>();
        jpWeightByResale.set(resale, (jpWeightByResale.get(resale) ?? 0) + mw);
        continue;
      }
    }

    const isHeavy = baseW >= HEAVY_PAD_WEIGHT_THRESHOLD;
    const req = modReqLevel[mi] ?? 0;
    if ((modSide[mi] ?? 0) === 1) {
      if (isHeavy) heavyMissPrefW += mw;
      if (req < heldCutoffLvl) missPLowW += mw;
      else if (req === heldCutoffLvl) missPEqW += mw;
      else missPHighW += mw;
    } else {
      if (isHeavy) heavyMissSuffW += mw;
      if (req < heldCutoffLvl) missSLowW += mw;
      else if (req === heldCutoffLvl) missSEqW += mw;
      else missSHighW += mw;
    }
  }

  let totalTargetW = 0;
  for (let t = 0; t < targetCount; t += 1) {
    const wI = targetWeights[t] ?? 0;
    if (wI > 0) totalTargetW += wI;
  }

  const nonTargetW = Math.max(0, rawTotW - totalTargetW);
  const padDeduction = params.heavyPad ? Math.min(nonTargetW * 0.2, params.avgHeavyPadWeight) : 0;
  const totW = Math.max(1, rawTotW - padDeduction);
  const hitProbs = new Map<number, number>();
  let hitSum = 0;
  for (let t = 0; t < targetCount; t += 1) {
    const wI = targetWeights[t] ?? 0;
    if (wI > 0) {
      const p = Math.min(1.0, wI / totW);
      hitProbs.set(t, p);
      hitSum += p;
    }
  }

  const totalMissPrefW = missPLowW + missPEqW + missPHighW;
  const totalMissSuffW = missSLowW + missSEqW + missSHighW;
  const totalMissW = totalMissPrefW + totalMissSuffW;
  const heavyMissW = heavyMissPrefW + heavyMissSuffW;
  const remNonTargetProb = Math.max(0, 1 - hitSum);
  const totalNonTargetPoolW = jpW + totalMissW;
  const nonTargetScale = totalNonTargetPoolW > 0 ? remNonTargetProb / totalNonTargetPoolW : 0;
  const jpProb = jpW * nonTargetScale;
  const jackpotOutcomes: Array<readonly [number, number]> = [];
  if (jpWeightByResale !== null) {
    for (const [resale, w] of jpWeightByResale.entries()) {
      const p = w * nonTargetScale;
      if (p > 1e-12) jackpotOutcomes.push([p, resale]);
    }
  }
  const conf: WeightConfidence = mLen > 0 ? confidenceFromRank(minConfRank) : "unmeasured";

  return {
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
    rawTotalWeight: rawTotW,
    rawTargetWeight: totalTargetW,
    guaranteedModId: null,
  };
}
