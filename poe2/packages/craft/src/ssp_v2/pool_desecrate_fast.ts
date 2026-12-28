// SPDX-License-Identifier: GPL-3.0-only
/**
 * Zero-Set / zero-Map flat typed-array desecration probability evaluator for CraftSolver v2 (`ssp_v2`).
 * Pure isomorphic module (0 `node:*` imports, strictly re-entrant with zero shared mutable scratch).
 */

import {
  confidenceFromRank,
  exactBossOmenUnveilProbIndexed,
  exactThreeChoiceUnveilProbIndexed,
  filterCompiledPoolIndices,
} from "../catalog/bitmask_index.js";
import type { ModEntry, WeightConfidence } from "../types.js";
import {
  buildBlockedMaskForHitMask,
  modMatchesTargetIdx,
  type PreparedV2PoolData,
  type PreparedV2SubPool,
} from "./pool_eval_fast.js";
import type { V2AddProbs } from "./pool_transitions.js";

interface DesecrateCandidateArrays {
  readonly totalElig: number;
  readonly totW: number;
  readonly eligWeights: Float64Array;
  readonly eligSides: Uint8Array;
  readonly eligReqLvls: Int32Array;
  readonly eligUniqueIds: Int32Array;
  readonly eligSourcePool: Uint8Array;
  readonly eligModIdx: Int32Array;
  readonly minConfRank: number;
  readonly bossCount: number;
  readonly bossWeights: Float64Array | null;
  readonly bossUniqueIds: Int32Array | null;
  readonly bossModIdx: Int32Array | null;
  readonly singleBossMod: ModEntry | null;
}

function assembleDesecrateCandidateArrays(
  normSub: PreparedV2SubPool,
  desSub: PreparedV2SubPool,
  normMatched: Int32Array,
  desMatched: Int32Array,
  bossTag: string | null,
): DesecrateCandidateArrays | null {
  const totalElig = normMatched.length + desMatched.length;
  const targetBossTagId = bossTag === null ? -1 : (desSub.index.bossTagToId.get(bossTag) ?? -2);

  let bossCount = 0;
  if (bossTag !== null && targetBossTagId >= 0) {
    const bArr = desSub.index.modBossTagId;
    for (let k = 0; k < desMatched.length; k += 1) {
      if ((bArr[desMatched[k] ?? 0] ?? -1) === targetBossTagId) {
        bossCount += 1;
      }
    }
  }

  let totW = 0;
  for (let k = 0; k < normMatched.length; k += 1) {
    totW += normSub.index.modWeight[normMatched[k] ?? 0] ?? 0;
  }
  for (let k = 0; k < desMatched.length; k += 1) {
    totW += desSub.index.modWeight[desMatched[k] ?? 0] ?? 0;
  }
  if (totW <= 0 || (bossTag !== null && bossCount === 0)) {
    return null;
  }

  const eligWeights = new Float64Array(totalElig);
  const eligSides = new Uint8Array(totalElig);
  const eligReqLvls = new Int32Array(totalElig);
  const eligUniqueIds = new Int32Array(totalElig);
  const eligSourcePool = new Uint8Array(totalElig);
  const eligModIdx = new Int32Array(totalElig);
  let minConfRank = 3;

  let cursor = 0;
  for (let k = 0; k < normMatched.length; k += 1) {
    const mi = normMatched[k] ?? 0;
    eligWeights[cursor] = normSub.index.modWeight[mi] ?? 0;
    eligSides[cursor] = normSub.index.modSide[mi] ?? 0;
    eligReqLvls[cursor] = normSub.index.modReqLevel[mi] ?? 0;
    eligUniqueIds[cursor] = normSub.modUniqueId[mi] ?? -1;
    eligSourcePool[cursor] = 0;
    eligModIdx[cursor] = mi;
    const cr = normSub.index.modConfRank[mi] ?? 0;
    if (cr < minConfRank) minConfRank = cr;
    cursor += 1;
  }

  const bossWeights = bossCount > 0 ? new Float64Array(bossCount) : null;
  const bossUniqueIds = bossCount > 0 ? new Int32Array(bossCount) : null;
  const bossModIdx = bossCount > 0 ? new Int32Array(bossCount) : null;
  let bossCursor = 0;
  let singleBossMod: ModEntry | null = null;

  for (let k = 0; k < desMatched.length; k += 1) {
    const mi = desMatched[k] ?? 0;
    eligWeights[cursor] = desSub.index.modWeight[mi] ?? 0;
    eligSides[cursor] = desSub.index.modSide[mi] ?? 0;
    eligReqLvls[cursor] = desSub.index.modReqLevel[mi] ?? 0;
    eligUniqueIds[cursor] = desSub.modUniqueId[mi] ?? -1;
    eligSourcePool[cursor] = 1;
    eligModIdx[cursor] = mi;
    const cr = desSub.index.modConfRank[mi] ?? 0;
    if (cr < minConfRank) minConfRank = cr;
    if (
      bossWeights !== null &&
      bossUniqueIds !== null &&
      bossModIdx !== null &&
      (desSub.index.modBossTagId[mi] ?? -1) === targetBossTagId
    ) {
      bossWeights[bossCursor] = 1000;
      bossUniqueIds[bossCursor] = desSub.modUniqueId[mi] ?? -1;
      bossModIdx[bossCursor] = mi;
      if (bossCount === 1) {
        singleBossMod = desSub.index.mods[mi] ?? null;
      }
      bossCursor += 1;
    }
    cursor += 1;
  }

  return {
    totalElig,
    totW,
    eligWeights,
    eligSides,
    eligReqLvls,
    eligUniqueIds,
    eligSourcePool,
    eligModIdx,
    minConfRank,
    bossCount,
    bossWeights,
    bossUniqueIds,
    bossModIdx,
    singleBossMod,
  };
}

export function evalV2DesecrateProbs(params: {
  readonly data: PreparedV2PoolData;
  readonly ilvl: number;
  readonly heldCutoffLvl: number;
  readonly openP: boolean;
  readonly openS: boolean;
  readonly floor: number;
  readonly hitMask: number;
  readonly echoes: boolean;
  readonly bossTag: string | null;
  readonly effSpellLockMask: number;
}): V2AddProbs {
  const { data } = params;
  const normSub = data.normal;
  const desSub = data.desecrated;
  const normMatched = filterCompiledPoolIndices(normSub.index, {
    openP: params.openP,
    openS: params.openS,
    ilvl: params.ilvl,
    minModLevel: params.floor,
    blockedFamilyMask: buildBlockedMaskForHitMask(normSub, params.hitMask),
    effectiveSpellLockMask: params.effSpellLockMask,
  });
  const desMatched = filterCompiledPoolIndices(desSub.index, {
    openP: params.openP,
    openS: params.openS,
    ilvl: params.ilvl,
    minModLevel: params.floor,
    blockedFamilyMask: buildBlockedMaskForHitMask(desSub, params.hitMask),
    effectiveSpellLockMask: params.effSpellLockMask,
  });

  const assembled = assembleDesecrateCandidateArrays(
    normSub,
    desSub,
    normMatched,
    desMatched,
    params.bossTag,
  );
  if (assembled === null) {
    return {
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
      rawTotalWeight: 0,
      rawTargetWeight: 0,
      guaranteedModId: null,
    };
  }

  const {
    totalElig,
    totW,
    eligWeights,
    eligSides,
    eligReqLvls,
    eligUniqueIds,
    eligSourcePool,
    eligModIdx,
    minConfRank,
    bossCount,
    bossWeights,
    bossUniqueIds,
    bossModIdx,
    singleBossMod,
  } = assembled;
  const bossTag = params.bossTag;
  const targetCount = normSub.targetCount;
  const cumEligIsTarget = new Uint8Array(totalElig);
  const cumBossIsTarget = bossCount > 0 ? new Uint8Array(bossCount) : null;
  const rawPicks: Array<readonly [number, number]> = [];
  let prevCumProb = 0;

  for (let i = 0; i < targetCount; i += 1) {
    if ((params.hitMask & (1 << i)) !== 0) continue;
    for (let k = 0; k < totalElig; k += 1) {
      if ((cumEligIsTarget[k] ?? 0) !== 0) continue;
      const sub = (eligSourcePool[k] ?? 0) === 0 ? normSub : desSub;
      if (modMatchesTargetIdx(sub, eligModIdx[k] ?? 0, i)) {
        cumEligIsTarget[k] = 1;
      }
    }
    if (cumBossIsTarget !== null && bossModIdx !== null) {
      for (let b = 0; b < bossCount; b += 1) {
        if ((cumBossIsTarget[b] ?? 0) === 0 && modMatchesTargetIdx(desSub, bossModIdx[b] ?? 0, i)) {
          cumBossIsTarget[b] = 1;
        }
      }
    }
    const cumProb =
      bossTag !== null && bossWeights !== null && cumBossIsTarget !== null && bossUniqueIds !== null
        ? exactBossOmenUnveilProbIndexed(
            bossWeights,
            cumBossIsTarget,
            bossUniqueIds,
            bossCount,
            eligWeights,
            cumEligIsTarget,
            eligUniqueIds,
            totalElig,
          )
        : exactThreeChoiceUnveilProbIndexed(eligWeights, cumEligIsTarget, totalElig);
    const delta = Math.max(0, cumProb - prevCumProb);
    if (delta > 1e-12) {
      rawPicks.push([i, delta]);
    }
    prevCumProb = Math.max(prevCumProb, cumProb);
  }

  const singleMissProb = Math.max(0, 1.0 - prevCumProb);
  const echoMult = params.echoes ? 1.0 + singleMissProb : 1.0;
  const hitProbs = new Map<number, number>();
  for (let k = 0; k < rawPicks.length; k += 1) {
    const pair = rawPicks[k];
    if (pair !== undefined) {
      hitProbs.set(pair[0], pair[1] * echoMult);
    }
  }
  const rem = params.echoes ? singleMissProb * singleMissProb : singleMissProb;

  const heldCutoffLvl = params.heldCutoffLvl;
  let nonTargetTotW = 0;
  let ntPLow = 0;
  let ntPEq = 0;
  let ntPHigh = 0;
  let ntSLow = 0;
  let ntSEq = 0;
  let ntSHigh = 0;
  for (let k = 0; k < totalElig; k += 1) {
    if ((cumEligIsTarget[k] ?? 0) !== 0) continue;
    const w = eligWeights[k] ?? 0;
    nonTargetTotW += w;
    const req = eligReqLvls[k] ?? 0;
    if ((eligSides[k] ?? 0) === 1) {
      if (req < heldCutoffLvl) ntPLow += w;
      else if (req === heldCutoffLvl) ntPEq += w;
      else ntPHigh += w;
    } else {
      if (req < heldCutoffLvl) ntSLow += w;
      else if (req === heldCutoffLvl) ntSEq += w;
      else ntSHigh += w;
    }
  }

  const ntScale = nonTargetTotW > 0 ? rem / nonTargetTotW : 0;
  const conf: WeightConfidence =
    totalElig > 0 ? confidenceFromRank(minConfRank) : "empirical_estimate";
  const guaranteedModId =
    bossTag !== null && bossCount === 1 ? (singleBossMod?.modId ?? null) : null;

  return {
    hitProbs,
    missPrefLowLvl: ntPLow * ntScale,
    missPrefEqLvl: ntPEq * ntScale,
    missPrefHighLvl: nonTargetTotW > 0 ? ntPHigh * ntScale : params.openP ? rem : 0,
    missSuffLowLvl: ntSLow * ntScale,
    missSuffEqLvl: ntSEq * ntScale,
    missSuffHighLvl: nonTargetTotW > 0 ? ntSHigh * ntScale : params.openP ? 0 : rem,
    heavyMissFrac: 0,
    heavyMissPrefFrac: 0,
    heavyMissSuffFrac: 0,
    jackpotProb: 0,
    jackpotAvgResaleEx: 0,
    jackpotOutcomes: [],
    confidence: conf,
    rawTotalWeight: totW,
    rawTargetWeight: Math.max(0, totW - nonTargetTotW),
    guaranteedModId,
  };
}
