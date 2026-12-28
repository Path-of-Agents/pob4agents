// SPDX-License-Identifier: GPL-3.0-only
/**
 * Zero-Set / zero-Map flat typed-array pool probability evaluator for `mdp` (`PoolStatsCache`).
 * Pure isomorphic module (0 `node:*` imports, strictly re-entrant with zero shared mutable scratch).
 */

import {
  type CompiledModPoolIndex,
  confidenceFromRank,
  createDynamicBitmask,
  exactThreeChoiceUnveilProbIndexed,
  filterCompiledPoolIndices,
  setBitmaskBit,
} from "../catalog/bitmask_index.js";
import type { TargetSpec, WeightConfidence } from "../types.js";
import type { AddProbSummary } from "./cache.js";

export const MAX_MDP_BITMASK_TARGETS = 30;

export interface PreparedMdpSubPool {
  readonly index: CompiledModPoolIndex;
  readonly targetFamilyIds: Int32Array;
  readonly modTargetMask: Int32Array;
}

export function prepareMdpSubPool(
  index: CompiledModPoolIndex,
  targets: readonly TargetSpec[],
): PreparedMdpSubPool {
  const count = index.count;
  const targetCount = targets.length;
  if (targetCount > MAX_MDP_BITMASK_TARGETS) {
    throw new RangeError(
      `PoolStatsCache supports at most ${MAX_MDP_BITMASK_TARGETS} targets in a 32-bit hitMask (got ${targetCount}).`,
    );
  }
  const targetFamilyIds = new Int32Array(targetCount);
  for (let i = 0; i < targetCount; i += 1) {
    const fam = targets[i]?.familyId;
    targetFamilyIds[i] = fam !== undefined ? (index.familyToId.get(fam) ?? -1) : -1;
  }
  const modTargetMask = new Int32Array(count);
  for (let mIdx = 0; mIdx < count; mIdx += 1) {
    const m = index.mods[mIdx];
    if (m === undefined) continue;
    let mask = 0;
    for (let t = 0; t < targetCount; t += 1) {
      if (targets[t]?.matchingModIds.has(m.modId)) mask |= 1 << t;
    }
    modTargetMask[mIdx] = mask;
  }
  return { index, targetFamilyIds, modTargetMask };
}

function mdpSubPoolMatchesTarget(
  sub: PreparedMdpSubPool,
  modIdx: number,
  targetIdx: number,
): boolean {
  if (targetIdx < 0 || targetIdx >= MAX_MDP_BITMASK_TARGETS) return false;
  return ((sub.modTargetMask[modIdx] ?? 0) & (1 << targetIdx)) !== 0;
}

function buildMdpBlockedMask(sub: PreparedMdpSubPool, hitMask: number): Uint32Array {
  if (hitMask === 0 || sub.index.familyWordCount === 0) return new Uint32Array(0);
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

export function evalMdpNormalAddProbs(params: {
  readonly sub: PreparedMdpSubPool;
  readonly targetCount: number;
  readonly targetIsPrefix: Uint8Array;
  readonly allTargetMask: number;
  readonly ilvl: number;
  readonly openP: boolean;
  readonly openS: boolean;
  readonly floor: number;
  readonly hitMask: number;
  readonly effSpellLockMask: number;
}): AddProbSummary {
  const { sub, targetCount } = params;
  const idx = sub.index;
  const matched = filterCompiledPoolIndices(idx, {
    openP: params.openP,
    openS: params.openS,
    ilvl: params.ilvl,
    minModLevel: params.floor,
    blockedFamilyMask: buildMdpBlockedMask(sub, params.hitMask),
    effectiveSpellLockMask: params.effSpellLockMask,
  });

  const targetWeights = new Float64Array(targetCount);
  const unhitMask = params.allTargetMask & ~params.hitMask;
  let totW = 0;
  let prefW = 0;
  let minConfRank = 3;
  for (let k = 0; k < matched.length; k += 1) {
    const mi = matched[k] ?? 0;
    const w = idx.modWeight[mi] ?? 0;
    totW += w;
    if ((idx.modSide[mi] ?? 0) === 1) prefW += w;
    const cr = idx.modConfRank[mi] ?? 0;
    if (cr < minConfRank) minConfRank = cr;
    let bits = (sub.modTargetMask[mi] ?? 0) & unhitMask;
    while (bits !== 0) {
      const lsb = bits & -bits;
      const tIdx = 31 - Math.clz32(lsb);
      targetWeights[tIdx] = (targetWeights[tIdx] ?? 0) + w;
      bits ^= lsb;
    }
  }

  if (totW <= 0) {
    return {
      hitProbs: new Map(),
      missPref: 0.0,
      missSuff: 0.0,
      confidence: "unmeasured",
    };
  }

  const hitProbs = new Map<number, number>();
  let hitWP = 0;
  let hitWS = 0;
  const suffW = totW - prefW;
  for (let i = 0; i < targetCount; i += 1) {
    const wi = targetWeights[i] ?? 0;
    if (wi > 0) {
      hitProbs.set(i, wi / totW);
      if ((params.targetIsPrefix[i] ?? 0) !== 0) hitWP += wi;
      else hitWS += wi;
    }
  }
  return {
    hitProbs,
    missPref: Math.max(0.0, (prefW - hitWP) / totW),
    missSuff: Math.max(0.0, (suffW - hitWS) / totW),
    confidence: confidenceFromRank(minConfRank),
  };
}

export function evalMdpDesecrateProbs(params: {
  readonly normalSub: PreparedMdpSubPool;
  readonly desecSub: PreparedMdpSubPool;
  readonly targetCount: number;
  readonly ilvl: number;
  readonly openP: boolean;
  readonly openS: boolean;
  readonly floor: number;
  readonly hitMask: number;
  readonly bossTag: string | null;
  readonly echoes: boolean;
  readonly effSpellLockMask: number;
}): AddProbSummary {
  const { normalSub, desecSub, bossTag } = params;
  const normMatched =
    bossTag !== null
      ? new Int32Array(0)
      : filterCompiledPoolIndices(normalSub.index, {
          openP: params.openP,
          openS: params.openS,
          ilvl: params.ilvl,
          minModLevel: params.floor,
          blockedFamilyMask: buildMdpBlockedMask(normalSub, params.hitMask),
          effectiveSpellLockMask: params.effSpellLockMask,
        });

  const bossTagId = bossTag === null ? -1 : (desecSub.index.bossTagToId.get(bossTag) ?? -2);
  const desMatched =
    bossTagId === -2
      ? new Int32Array(0)
      : filterCompiledPoolIndices(desecSub.index, {
          openP: params.openP,
          openS: params.openS,
          ilvl: params.ilvl,
          minModLevel: params.floor,
          blockedFamilyMask: buildMdpBlockedMask(desecSub, params.hitMask),
          effectiveSpellLockMask: params.effSpellLockMask,
          bossTagId,
          forceBossWeight: bossTag !== null,
        });

  const conf: WeightConfidence = bossTag !== null ? "exact_deterministic" : "empirical_estimate";
  const totalElig = normMatched.length + desMatched.length;
  if (totalElig === 0) {
    return {
      hitProbs: new Map(),
      missPref: 0.0,
      missSuff: 0.0,
      confidence: conf,
    };
  }

  const eligWeights = new Float64Array(totalElig);
  const eligSides = new Uint8Array(totalElig);
  const eligSource = new Uint8Array(totalElig);
  const eligModIdx = new Int32Array(totalElig);
  let cursor = 0;
  for (let k = 0; k < normMatched.length; k += 1) {
    const mi = normMatched[k] ?? 0;
    eligWeights[cursor] = normalSub.index.modWeight[mi] ?? 0;
    eligSides[cursor] = normalSub.index.modSide[mi] ?? 0;
    eligSource[cursor] = 0;
    eligModIdx[cursor] = mi;
    cursor += 1;
  }
  for (let k = 0; k < desMatched.length; k += 1) {
    const mi = desMatched[k] ?? 0;
    eligWeights[cursor] = bossTag !== null ? 1000 : (desecSub.index.modWeight[mi] ?? 0);
    eligSides[cursor] = desecSub.index.modSide[mi] ?? 0;
    eligSource[cursor] = 1;
    eligModIdx[cursor] = mi;
    cursor += 1;
  }

  const cumIsTarget = new Uint8Array(totalElig);
  const rawPicks: Array<readonly [number, number]> = [];
  let prevCumProb = 0.0;
  for (let i = 0; i < params.targetCount; i += 1) {
    if ((params.hitMask & (1 << i)) !== 0) continue;
    for (let k = 0; k < totalElig; k += 1) {
      if ((cumIsTarget[k] ?? 0) !== 0) continue;
      const sub = (eligSource[k] ?? 0) === 0 ? normalSub : desecSub;
      if (mdpSubPoolMatchesTarget(sub, eligModIdx[k] ?? 0, i)) {
        cumIsTarget[k] = 1;
      }
    }
    const cumProb = exactThreeChoiceUnveilProbIndexed(eligWeights, cumIsTarget, totalElig);
    const delta = Math.max(0.0, cumProb - prevCumProb);
    if (delta > 1e-12) {
      rawPicks.push([i, delta]);
    }
    prevCumProb = Math.max(prevCumProb, cumProb);
  }

  const singleMissProb = Math.max(0.0, 1.0 - prevCumProb);
  const echoMult = params.echoes ? 1.0 + singleMissProb : 1.0;
  const hitProbs = new Map<number, number>();
  for (const [i, p] of rawPicks) {
    hitProbs.set(i, p * echoMult);
  }
  const remProb = params.echoes ? singleMissProb * singleMissProb : singleMissProb;

  let nonTargetTotW = 0;
  let nonTargetPrefW = 0;
  let totW = 0;
  let prefW = 0;
  for (let k = 0; k < totalElig; k += 1) {
    const w = eligWeights[k] ?? 0;
    const isP = (eligSides[k] ?? 0) === 1;
    totW += w;
    if (isP) prefW += w;
    if ((cumIsTarget[k] ?? 0) === 0) {
      nonTargetTotW += w;
      if (isP) nonTargetPrefW += w;
    }
  }
  const fracP =
    nonTargetTotW > 0
      ? nonTargetPrefW / nonTargetTotW
      : totW > 0
        ? prefW / totW
        : params.openP && !params.openS
          ? 1.0
          : !params.openP && params.openS
            ? 0.0
            : 0.5;
  return {
    hitProbs,
    missPref: remProb * fracP,
    missSuff: remProb * (1.0 - fracP),
    confidence: conf,
  };
}
