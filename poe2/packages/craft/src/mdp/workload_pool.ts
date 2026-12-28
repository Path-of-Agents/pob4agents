// SPDX-License-Identifier: GPL-3.0-only
/**
 * Workload S1 (`WORKLOAD_SPEC.md#s1-craft-mdp`) bit-packed state, mod-pool compiler,
 * and canonical `mergeDistCanonical`. Pure isomorphic module (0 node:* imports).
 */

import {
  createDynamicBitmask,
  exactThreeChoiceUnveilProbIndexed,
  setBitmaskBit,
} from "../catalog/bitmask_index.js";
import type { RawModEntry, RawModsViewData, WorkloadCraftCase } from "../catalog/schemas.js";

export const DESECRATED_DEFAULT_WEIGHT = 2500;

export interface WorkloadCompiledMod {
  readonly poolId: 0 | 1;
  readonly side: 1 | 2;
  readonly modId: string;
  readonly level: number;
  readonly weight: number;
  readonly family0: string;
  readonly families: readonly string[];
}

export interface WorkloadDistPair {
  readonly stateKey: number;
  readonly prob: number;
}

export interface WorkloadRawAction {
  readonly kind: "restart" | "lever";
  readonly rawCost: number;
  readonly numOmens: number;
  readonly trans: readonly WorkloadDistPair[];
}

export interface WorkloadHitProb {
  readonly idx: number;
  readonly prob: number;
}

export interface WorkloadAddProbs {
  readonly hits: readonly WorkloadHitProb[];
  readonly missP: number;
  readonly missS: number;
}

export interface WorkloadLeverPrice {
  readonly name: string;
  readonly cost: number;
}

export function packMdpState(
  rarity: number,
  hitMask: number,
  nPref: number,
  nSuff: number,
  hasCrafted: number,
  hasDesecrated: number,
  hasFractured: number,
  hasAbyss: number,
): number {
  return (
    ((rarity & 3) << 16) |
    ((hitMask & 63) << 10) |
    ((nPref & 7) << 7) |
    ((nSuff & 7) << 4) |
    ((hasCrafted & 1) << 3) |
    ((hasDesecrated & 1) << 2) |
    ((hasFractured & 1) << 1) |
    (hasAbyss & 1)
  );
}

function resolveWorkloadPrice(
  name: string,
  prices: Readonly<Record<string, number>>,
  fallbacks: Readonly<Record<string, number>>,
  poolCat?: "essence" | "perfect_essence" | "alloy",
): number | null {
  const direct = prices[name];
  if (direct !== undefined) return direct;
  if (poolCat === "essence") {
    if (name.startsWith("Lesser ")) return fallbacks.lesser_essence ?? 0.2;
    if (name.startsWith("Greater ")) return fallbacks.greater_essence ?? 3.5;
    return fallbacks.essence ?? 1.0;
  }
  if (poolCat === "perfect_essence") return fallbacks.perfect_essence ?? 42.0;
  if (poolCat === "alloy") return fallbacks.alloy ?? 55.0;
  return null;
}

interface CompiledWorkloadPoolIndex {
  readonly count: number;
  readonly familyCount: number;
  readonly ladderCount: number;
  readonly modSide: Uint8Array;
  readonly modLevel: Int32Array;
  readonly modWeight: Float64Array;
  readonly modLadderId: Int32Array;
  readonly modTargetMask: Int32Array;
  readonly modFamilyOffsets: Int32Array;
  readonly modFamilyIds: Int32Array;
  readonly targetFamilyIds: Int32Array;
}

function buildWorkloadPoolIndex(
  mods: readonly WorkloadCompiledMod[],
  tSets: readonly ReadonlySet<string>[],
  tFams: readonly string[],
): CompiledWorkloadPoolIndex {
  const count = mods.length;
  const familyToId = new Map<string, number>();
  const ladderToId = new Map<string, number>();
  const modSide = new Uint8Array(count);
  const modLevel = new Int32Array(count);
  const modWeight = new Float64Array(count);
  const modLadderId = new Int32Array(count);
  const modTargetMask = new Int32Array(count);
  const modFamilyOffsets = new Int32Array(count + 1);
  const rawFamilyIds: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const m = mods[i];
    if (m === undefined) continue;
    modSide[i] = m.side;
    modLevel[i] = m.level;
    modWeight[i] = m.weight;
    const ladKey = `${m.poolId}:${m.side}:${m.family0}`;
    let lid = ladderToId.get(ladKey);
    if (lid === undefined) {
      lid = ladderToId.size;
      ladderToId.set(ladKey, lid);
    }
    modLadderId[i] = lid;

    let tMask = 0;
    for (let t = 0; t < tSets.length; t += 1) {
      if (tSets[t]?.has(m.modId)) tMask |= 1 << t;
    }
    modTargetMask[i] = tMask;

    modFamilyOffsets[i] = rawFamilyIds.length;
    for (let f = 0; f < m.families.length; f += 1) {
      const fam = m.families[f];
      if (fam === undefined) continue;
      let fid = familyToId.get(fam);
      if (fid === undefined) {
        fid = familyToId.size;
        familyToId.set(fam, fid);
      }
      rawFamilyIds.push(fid);
    }
  }
  modFamilyOffsets[count] = rawFamilyIds.length;

  const targetFamilyIds = new Int32Array(tFams.length);
  for (let t = 0; t < tFams.length; t += 1) {
    const fam = tFams[t];
    targetFamilyIds[t] = fam !== undefined ? (familyToId.get(fam) ?? -1) : -1;
  }

  return {
    count,
    familyCount: familyToId.size,
    ladderCount: ladderToId.size,
    modSide,
    modLevel,
    modWeight,
    modLadderId,
    modTargetMask,
    modFamilyOffsets,
    modFamilyIds: Int32Array.from(rawFamilyIds),
    targetFamilyIds,
  };
}

function filterWorkloadPoolIndexed(
  idx: CompiledWorkloadPoolIndex,
  openP: boolean,
  openS: boolean,
  ilvl: number,
  floor: number,
  hitMask: number,
): Int32Array {
  const { count, modSide, modLevel, modLadderId, modFamilyOffsets, modFamilyIds } = idx;
  if (count === 0 || (!openP && !openS)) return new Int32Array(0);

  let blockedMask: Uint32Array | null = null;
  if (hitMask !== 0 && idx.familyCount > 0) {
    blockedMask = createDynamicBitmask(idx.familyCount);
    for (let t = 0; t < idx.targetFamilyIds.length; t += 1) {
      if ((hitMask & (1 << t)) !== 0) {
        const fid = idx.targetFamilyIds[t] ?? -1;
        if (fid >= 0) setBitmaskBit(blockedMask, fid);
      }
    }
  }

  const sideMask = (openP ? 1 : 0) | (openS ? 2 : 0);
  const preIdx = new Int32Array(count);
  let preLen = 0;
  const maxReqByLadder = floor > 1 ? new Int32Array(idx.ladderCount).fill(-1) : null;

  for (let i = 0; i < count; i += 1) {
    if (((modSide[i] ?? 0) & sideMask) === 0) continue;
    const lvl = modLevel[i] ?? 0;
    if (lvl > ilvl) continue;
    if (blockedMask !== null) {
      const fStart = modFamilyOffsets[i] ?? 0;
      const fEnd = modFamilyOffsets[i + 1] ?? fStart;
      let isBlocked = false;
      for (let p = fStart; p < fEnd; p += 1) {
        const fid = modFamilyIds[p] ?? -1;
        if (fid >= 0 && ((blockedMask[fid >>> 5] ?? 0) & (1 << (fid & 31))) !== 0) {
          isBlocked = true;
          break;
        }
      }
      if (isBlocked) continue;
    }
    preIdx[preLen] = i;
    preLen += 1;
    if (maxReqByLadder !== null) {
      const lid = modLadderId[i] ?? 0;
      if (lvl > (maxReqByLadder[lid] ?? -1)) maxReqByLadder[lid] = lvl;
    }
  }

  if (floor <= 1 || preLen === 0 || maxReqByLadder === null) {
    return preIdx.subarray(0, preLen);
  }
  let outLen = 0;
  for (let k = 0; k < preLen; k += 1) {
    const i = preIdx[k] ?? 0;
    const lvl = modLevel[i] ?? 0;
    const mr = maxReqByLadder[modLadderId[i] ?? 0] ?? -1;
    if (mr >= floor ? lvl >= floor : lvl === mr) {
      preIdx[outLen] = i;
      outLen += 1;
    }
  }
  return preIdx.subarray(0, outLen);
}

export function mergeDistCanonical(items: readonly WorkloadDistPair[]): WorkloadDistPair[] {
  const acc = new Map<number, number>();
  for (const it of items) {
    if (it.prob > 1e-12) {
      acc.set(it.stateKey, (acc.get(it.stateKey) ?? 0.0) + it.prob);
    }
  }
  if (acc.size === 0) return [];
  const keys = [...acc.keys()].sort((a, b) => a - b);
  let tot = 0.0;
  for (const k of keys) tot += acc.get(k) ?? 0.0;
  if (tot <= 0.0) return [];
  if (Math.abs(tot - 1.0) <= 1e-9) {
    return keys.map((k) => ({ stateKey: k, prob: acc.get(k) ?? 0.0 }));
  }
  const inv = 1.0 / tot;
  return keys.map((k) => ({ stateKey: k, prob: (acc.get(k) ?? 0.0) * inv }));
}

function compileWorkloadPool(
  rawMods: readonly RawModEntry[],
  ilvl: number,
  poolId: 0 | 1,
): WorkloadCompiledMod[] {
  const out: WorkloadCompiledMod[] = [];
  for (const m of rawMods) {
    const gt = Math.trunc(m.gen_type_id ?? 0);
    const lvl = Math.trunc(m.level ?? 1);
    const rawW = Math.trunc(m.drop_chance ?? 0);
    const w = poolId === 0 ? rawW : rawW > 1 ? rawW : DESECRATED_DEFAULT_WEIGHT;
    if ((gt === 1 || gt === 2) && lvl <= ilvl && (poolId === 1 || w > 0)) {
      const fams = m.families.length > 0 ? m.families : ["Unknown"];
      out.push({
        poolId,
        side: gt,
        modId: m.mod_id ?? "None",
        level: lvl,
        weight: w,
        family0: fams[0] ?? "Unknown",
        families: fams,
      });
    }
  }
  return out;
}

function compileWorkloadEssences(
  rawMods: readonly RawModEntry[],
  tSets: readonly ReadonlySet<string>[],
  prices: Readonly<Record<string, number>>,
  fallbacks: Readonly<Record<string, number>>,
  isPerfect: boolean,
): WorkloadLeverPrice[][] {
  const matched: WorkloadLeverPrice[][] = tSets.map(() => []);
  const seen: Set<string>[] = tSets.map(() => new Set<string>());
  for (const m of rawMods) {
    const mid = m.mod_id ?? "";
    const nm = m.name ?? "";
    const cat = isPerfect ? (m.is_alloy ? "alloy" : "perfect_essence") : "essence";
    const cost = resolveWorkloadPrice(nm, prices, fallbacks, cat);
    if (cost === null) continue;
    for (let i = 0; i < tSets.length; i += 1) {
      const ts = tSets[i];
      const si = seen[i];
      const mi = matched[i];
      if (ts !== undefined && si !== undefined && mi !== undefined) {
        if (ts.has(mid) && !si.has(nm) && mi.length < 2) {
          si.add(nm);
          mi.push({ name: nm, cost });
        }
      }
    }
  }
  return matched;
}

export class CompiledWorkloadContext {
  readonly slug: string;
  readonly ilvl: number;
  readonly maxP: number;
  readonly maxS: number;
  readonly boneFamily: string | null;
  readonly baseCostEx: number;
  readonly prices: Readonly<Record<string, number>>;
  readonly nTargets: number;
  readonly fullMask: number;
  readonly tSets: readonly ReadonlySet<string>[];
  readonly tSides: Int32Array;
  readonly tFams: readonly string[];
  readonly startKey: number;
  readonly normMods: readonly WorkloadCompiledMod[];
  readonly desecMods: readonly WorkloadCompiledMod[];
  readonly matchEss: readonly (readonly WorkloadLeverPrice[])[];
  readonly matchPerf: readonly (readonly WorkloadLeverPrice[])[];
  private readonly normIdx: CompiledWorkloadPoolIndex;
  private readonly desecIdx: CompiledWorkloadPoolIndex;
  private readonly ncache = new Map<number, WorkloadAddProbs>();
  private readonly dcache = new Map<number, WorkloadAddProbs>();

  constructor(
    weightsData: RawModsViewData,
    craftCase: WorkloadCraftCase,
    prices: Readonly<Record<string, number>>,
    fallbacks: Readonly<Record<string, number>>,
  ) {
    this.slug = craftCase.slug;
    this.ilvl = craftCase.ilvl;
    this.maxP = craftCase.maxPrefixes;
    this.maxS = craftCase.maxSuffixes;
    this.boneFamily = craftCase.boneFamily;
    this.baseCostEx = craftCase.baseCostEx;
    this.prices = prices;
    this.nTargets = craftCase.targets.length;
    this.fullMask = (1 << this.nTargets) - 1;
    this.tSets = craftCase.targets.map((t) => new Set(t.matchingModIds));
    this.tSides = new Int32Array(this.nTargets);
    const fams: string[] = [];
    for (let i = 0; i < this.nTargets; i += 1) {
      const t = craftCase.targets[i];
      if (t !== undefined) {
        this.tSides[i] = t.side === "prefix" ? 1 : 2;
        fams.push(t.family);
      }
    }
    this.tFams = fams;
    this.startKey = packMdpState(0, 0, 0, 0, 0, 0, 0, 0);

    const pools = weightsData.classes[this.slug]?.pools;
    this.normMods = compileWorkloadPool(pools?.normal ?? [], this.ilvl, 0);
    this.desecMods = compileWorkloadPool(pools?.desecrated ?? [], this.ilvl, 1);
    this.normIdx = buildWorkloadPoolIndex(this.normMods, this.tSets, this.tFams);
    this.desecIdx = buildWorkloadPoolIndex(this.desecMods, this.tSets, this.tFams);
    this.matchEss = compileWorkloadEssences(
      pools?.essence ?? [],
      this.tSets,
      prices,
      fallbacks,
      false,
    );
    this.matchPerf = compileWorkloadEssences(
      pools?.perfect_essence ?? [],
      this.tSets,
      prices,
      fallbacks,
      true,
    );
  }

  priceOf(name: string): number {
    return this.prices[name] ?? 0.0;
  }

  normalAddProbs(openP: boolean, openS: boolean, floor: number, hitMask: number): WorkloadAddProbs {
    const key = (openP ? 1 : 0) | (openS ? 2 : 0) | (floor << 2) | (hitMask << 10);
    const cached = this.ncache.get(key);
    if (cached !== undefined) return cached;

    const matched = filterWorkloadPoolIndexed(
      this.normIdx,
      openP,
      openS,
      this.ilvl,
      floor,
      hitMask,
    );
    const { modWeight, modSide, modTargetMask } = this.normIdx;
    const unhitMask = this.fullMask & ~hitMask;
    const targetWeights = new Float64Array(this.nTargets);
    let totW = 0;
    let prefW = 0;
    for (let k = 0; k < matched.length; k += 1) {
      const mi = matched[k] ?? 0;
      const w = modWeight[mi] ?? 0;
      totW += w;
      if ((modSide[mi] ?? 0) === 1) prefW += w;
      let bits = (modTargetMask[mi] ?? 0) & unhitMask;
      while (bits !== 0) {
        const lsb = bits & -bits;
        const tIdx = 31 - Math.clz32(lsb);
        targetWeights[tIdx] = (targetWeights[tIdx] ?? 0) + w;
        bits ^= lsb;
      }
    }
    if (totW <= 0) {
      const empty: WorkloadAddProbs = { hits: [], missP: 0.0, missS: 0.0 };
      this.ncache.set(key, empty);
      return empty;
    }
    const suffW = totW - prefW;
    const hits: WorkloadHitProb[] = [];
    let hwP = 0;
    let hwS = 0;
    for (let i = 0; i < this.nTargets; i += 1) {
      const wi = targetWeights[i] ?? 0;
      if (wi > 0) {
        hits.push({ idx: i, prob: wi / totW });
        if (this.tSides[i] === 1) hwP += wi;
        else hwS += wi;
      }
    }
    const res: WorkloadAddProbs = {
      hits,
      missP: Math.max(0.0, (prefW - hwP) / totW),
      missS: Math.max(0.0, (suffW - hwS) / totW),
    };
    this.ncache.set(key, res);
    return res;
  }

  desecrateProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    echoes: boolean,
  ): WorkloadAddProbs {
    const key =
      (openP ? 1 : 0) | (openS ? 2 : 0) | (echoes ? 4 : 0) | (floor << 3) | (hitMask << 11);
    const cached = this.dcache.get(key);
    if (cached !== undefined) return cached;

    const normMatched = filterWorkloadPoolIndexed(
      this.normIdx,
      openP,
      openS,
      this.ilvl,
      floor,
      hitMask,
    );
    const desMatched = filterWorkloadPoolIndexed(
      this.desecIdx,
      openP,
      openS,
      this.ilvl,
      floor,
      hitMask,
    );
    const totalElig = normMatched.length + desMatched.length;
    if (totalElig === 0) {
      const empty: WorkloadAddProbs = { hits: [], missP: 0.0, missS: 0.0 };
      this.dcache.set(key, empty);
      return empty;
    }

    const eligWeights = new Float64Array(totalElig);
    const eligTargetMasks = new Int32Array(totalElig);
    let totW = 0;
    let prefW = 0;
    let cursor = 0;
    for (let k = 0; k < normMatched.length; k += 1) {
      const mi = normMatched[k] ?? 0;
      const w = this.normIdx.modWeight[mi] ?? 0;
      eligWeights[cursor] = w;
      eligTargetMasks[cursor] = this.normIdx.modTargetMask[mi] ?? 0;
      totW += w;
      if ((this.normIdx.modSide[mi] ?? 0) === 1) prefW += w;
      cursor += 1;
    }
    for (let k = 0; k < desMatched.length; k += 1) {
      const mi = desMatched[k] ?? 0;
      const w = this.desecIdx.modWeight[mi] ?? 0;
      eligWeights[cursor] = w;
      eligTargetMasks[cursor] = this.desecIdx.modTargetMask[mi] ?? 0;
      totW += w;
      if ((this.desecIdx.modSide[mi] ?? 0) === 1) prefW += w;
      cursor += 1;
    }

    const isTarget = new Uint8Array(totalElig);
    const hits: WorkloadHitProb[] = [];
    let rem = 1.0;
    for (let i = 0; i < this.nTargets; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const bit = 1 << i;
      for (let k = 0; k < totalElig; k += 1) {
        isTarget[k] = ((eligTargetMasks[k] ?? 0) & bit) !== 0 ? 1 : 0;
      }
      let p3 = exactThreeChoiceUnveilProbIndexed(eligWeights, isTarget, totalElig);
      if (echoes) p3 = 1.0 - (1.0 - p3) ** 2;
      if (p3 > 0.0) {
        const eff = Math.min(rem, p3);
        hits.push({ idx: i, prob: eff });
        rem = Math.max(0.0, rem - eff);
      }
    }
    const fracP = totW > 0 ? prefW / totW : 0.5;
    const res: WorkloadAddProbs = { hits, missP: rem * fracP, missS: rem * (1.0 - fracP) };
    this.dcache.set(key, res);
    return res;
  }

  addDist(
    rar: number,
    hm: number,
    np: number,
    ns: number,
    hc: number,
    hd: number,
    hf: number,
    ha: number,
    hits: readonly WorkloadHitProb[],
    mp: number,
    ms: number,
    nextRar?: number,
    setDes = false,
    clrMark = false,
  ): WorkloadDistPair[] {
    const r2 = nextRar === undefined ? rar : nextRar;
    const d2 = setDes ? 1 : hd;
    const a2 = clrMark ? 0 : ha;
    const dist: WorkloadDistPair[] = [];
    for (const h of hits) {
      const isP = this.tSides[h.idx] === 1 ? 1 : 0;
      dist.push({
        stateKey: packMdpState(r2, hm | (1 << h.idx), np + isP, ns + (1 - isP), hc, d2, hf, a2),
        prob: h.prob,
      });
    }
    if (mp > 0.0)
      dist.push({ stateKey: packMdpState(r2, hm, np + 1, ns, hc, d2, hf, a2), prob: mp });
    if (ms > 0.0)
      dist.push({ stateKey: packMdpState(r2, hm, np, ns + 1, hc, d2, hf, a2), prob: ms });
    return mergeDistCanonical(dist);
  }
}
