// SPDX-License-Identifier: GPL-3.0-only
/**
 * Compact integer ID & dynamically-sized `Uint32Array` bitmask pool index for `@pob4agents/craft`.
 * Pure isomorphic module (0 `node:*` imports, zero shared mutable scratch state).
 */

import { stripNumbersToPattern } from "@pob4agents/core";
import { isModTagEligible } from "../rules/dynamic_tags.js";
import type { ModEntry, WeightConfidence } from "../types.js";

export const SPELL_LOCK_TAGS = [
  "no_fire_spell_mods",
  "no_cold_spell_mods",
  "no_lightning_spell_mods",
  "no_chaos_spell_mods",
  "no_physical_spell_mods",
] as const;

const SPELL_LOCK_TAG_BIT: ReadonlyMap<string, number> = new Map(
  SPELL_LOCK_TAGS.map((tag, idx) => [tag, 1 << idx]),
);

const SINGLE_SPELL_LOCK_SETS: readonly ReadonlySet<string>[] = SPELL_LOCK_TAGS.map(
  (tag) => new Set<string>([tag]),
);

export const KNOWN_CATALYST_TAGS = [
  "life",
  "mana",
  "defence",
  "physical",
  "fire",
  "cold",
  "lightning",
  "chaos",
  "attack",
  "caster",
  "speed",
  "attribute",
] as const;

const CATALYST_TAG_BIT: ReadonlyMap<string, number> = new Map(
  KNOWN_CATALYST_TAGS.map((tag, idx) => [tag, 1 << idx]),
);

const CONFIDENCE_BY_RANK = [
  "unmeasured",
  "empirical_estimate",
  "verified_community",
  "exact_deterministic",
] as const satisfies readonly WeightConfidence[];

const CONFIDENCE_TO_RANK: Readonly<Record<WeightConfidence, number>> = {
  unmeasured: 0,
  empirical_estimate: 1,
  verified_community: 2,
  exact_deterministic: 3,
};

/** Returns the number of 32-bit words needed to store `count` dense integer IDs without cap. */
export function bitmaskWordCount(count: number): number {
  return count > 0 ? (count + 31) >>> 5 : 0;
}

/** Allocates a zero-initialized multi-word bitmask for `count` IDs (no 32/64-bit limit). */
export function createDynamicBitmask(count: number): Uint32Array {
  return new Uint32Array(bitmaskWordCount(count));
}

/** Sets bit `id` in a dynamic `Uint32Array` bitmask. */
export function setBitmaskBit(mask: Uint32Array, id: number): void {
  if (id < 0) return;
  const word = id >>> 5;
  if (word >= mask.length) return;
  mask[word] = (mask[word] ?? 0) | (1 << (id & 31));
}

/** Tests whether bit `id` is set in a dynamic `Uint32Array` bitmask. */
export function hasBitmaskBit(mask: Uint32Array, id: number): boolean {
  if (id < 0) return false;
  const word = id >>> 5;
  if (word >= mask.length) return false;
  return ((mask[word] ?? 0) & (1 << (id & 31))) !== 0;
}

/** Returns true iff two dynamic `Uint32Array` bitmasks share at least one set bit. */
export function hasBitmaskOverlap(a: Uint32Array, b: Uint32Array): boolean {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (((a[i] ?? 0) & (b[i] ?? 0)) !== 0) {
      return true;
    }
  }
  return false;
}

/** Maps a tag collection to its 5-bit `no_<element>_spell_mods` bitmask. */
export function spellLockMaskFromTags(tags: Iterable<string>): number {
  let mask = 0;
  for (const tag of tags) {
    const bit = SPELL_LOCK_TAG_BIT.get(tag);
    if (bit !== undefined) {
      mask |= bit;
    }
  }
  return mask;
}

/**
 * Computes the exact 5-bit `no_<element>_spell_mods` exclusion mask for a mod entry by
 * delegating directly to `isModTagEligible` (single source of truth, incl. `DecayInfluence*`).
 */
export function computeModSpellLockMask(mod: ModEntry): number {
  let mask = 0;
  for (let i = 0; i < SINGLE_SPELL_LOCK_SETS.length; i += 1) {
    const single = SINGLE_SPELL_LOCK_SETS[i];
    if (single !== undefined && !isModTagEligible(mod, single)) {
      mask |= 1 << i;
    }
  }
  return mask;
}

/** Maps a standard catalyst tag string to its 12-bit mask, or `0` if non-standard/null. */
export function catalystBitForTag(tag: string | null): number {
  if (tag === null) return 0;
  return CATALYST_TAG_BIT.get(tag) ?? 0;
}

/** Maps a compact confidence rank `0..3` back to `WeightConfidence`. */
export function confidenceFromRank(rank: number): WeightConfidence {
  if (rank <= 0) return CONFIDENCE_BY_RANK[0];
  if (rank === 1) return CONFIDENCE_BY_RANK[1];
  if (rank === 2) return CONFIDENCE_BY_RANK[2];
  return CONFIDENCE_BY_RANK[3];
}

export function confidenceToRank(conf: WeightConfidence): number {
  return CONFIDENCE_TO_RANK[conf];
}

/**
 * Immutable, pre-indexed flat typed-array representation of a mod pool (e.g. `normal` or
 * `desecrated` for a base slug). Safe to share across concurrent readers and re-entrant calls.
 */
export interface CompiledModPoolIndex {
  readonly mods: readonly ModEntry[];
  readonly count: number;
  readonly familyCount: number;
  readonly familyWordCount: number;
  readonly familyToId: ReadonlyMap<string, number>;
  readonly ladderCount: number;
  readonly bossTagToId: ReadonlyMap<string, number>;
  /** `1` = prefix, `2` = suffix, `0` = other. */
  readonly modSide: Uint8Array;
  readonly modReqLevel: Int32Array;
  readonly modWeight: Float64Array;
  readonly modConfRank: Uint8Array;
  readonly modSpellLockMask: Uint8Array;
  readonly modCatalystMask: Uint16Array;
  readonly modLadderId: Int32Array;
  /** `-1` when `bossTag === null`, else dense ID `0..bossTagCount-1`. */
  readonly modBossTagId: Int32Array;
  /** CSR offsets (length `count + 1`) into `modFamilyIds`. */
  readonly modFamilyOffsets: Int32Array;
  /** Dense family IDs (`0..familyCount-1`) for every family in `mod.families`. */
  readonly modFamilyIds: Int32Array;
}

/**
 * Compiles a list of `ModEntry` records into dense sequential integer IDs and flat typed arrays.
 * Preserves exact mod order so downstream weighted summations match set-based reference loops.
 */
export function compileModPoolIndex(mods: readonly ModEntry[]): CompiledModPoolIndex {
  const count = mods.length;
  const familyToId = new Map<string, number>();
  const ladderToId = new Map<string, number>();
  const bossTagToId = new Map<string, number>();

  const modSide = new Uint8Array(count);
  const modReqLevel = new Int32Array(count);
  const modWeight = new Float64Array(count);
  const modConfRank = new Uint8Array(count);
  const modSpellLockMask = new Uint8Array(count);
  const modCatalystMask = new Uint16Array(count);
  const modLadderId = new Int32Array(count);
  const modBossTagId = new Int32Array(count);
  const modFamilyOffsets = new Int32Array(count + 1);

  const rawFamilyIds: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const m = mods[i];
    if (m === undefined) continue;
    modSide[i] = m.affixSide === "prefix" ? 1 : m.affixSide === "suffix" ? 2 : 0;
    modReqLevel[i] = m.requiredLevel;
    modWeight[i] = m.weight;
    modConfRank[i] = CONFIDENCE_TO_RANK[m.weightConfidence];
    modSpellLockMask[i] = computeModSpellLockMask(m);

    let catMask = 0;
    for (let t = 0; t < m.modTags.length; t += 1) {
      const tag = m.modTags[t];
      if (tag === undefined) continue;
      const bit = CATALYST_TAG_BIT.get(tag);
      if (bit !== undefined) catMask |= bit;
    }
    modCatalystMask[i] = catMask;

    const ladKey = `${m.sourcePool}\0${m.affixSide}\0${m.familyId}\0${stripNumbersToPattern(m.statText)}`;
    let ladId = ladderToId.get(ladKey);
    if (ladId === undefined) {
      ladId = ladderToId.size;
      ladderToId.set(ladKey, ladId);
    }
    modLadderId[i] = ladId;

    if (m.bossTag !== null) {
      let bId = bossTagToId.get(m.bossTag);
      if (bId === undefined) {
        bId = bossTagToId.size;
        bossTagToId.set(m.bossTag, bId);
      }
      modBossTagId[i] = bId;
    } else {
      modBossTagId[i] = -1;
    }

    if (!familyToId.has(m.familyId)) {
      familyToId.set(m.familyId, familyToId.size);
    }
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

  const familyCount = familyToId.size;
  return {
    mods,
    count,
    familyCount,
    familyWordCount: bitmaskWordCount(familyCount),
    familyToId,
    ladderCount: ladderToId.size,
    bossTagToId,
    modSide,
    modReqLevel,
    modWeight,
    modConfRank,
    modSpellLockMask,
    modCatalystMask,
    modLadderId,
    modBossTagId,
    modFamilyOffsets,
    modFamilyIds: Int32Array.from(rawFamilyIds),
  };
}

/** Checks whether mod `modIdx` in `index` shares any family ID with `blockedFamilyMask`. */
export function isModBlockedByFamilyMask(
  index: CompiledModPoolIndex,
  modIdx: number,
  blockedFamilyMask: Uint32Array,
): boolean {
  if (blockedFamilyMask.length === 0) return false;
  const start = index.modFamilyOffsets[modIdx] ?? 0;
  const end = index.modFamilyOffsets[modIdx + 1] ?? start;
  const famIds = index.modFamilyIds;
  for (let p = start; p < end; p += 1) {
    const fid = famIds[p] ?? -1;
    if (fid >= 0 && ((blockedFamilyMask[fid >>> 5] ?? 0) & (1 << (fid & 31))) !== 0) {
      return true;
    }
  }
  return false;
}

/** Builds a dynamic `Uint32Array` blocked-family bitmask from family names against `index`. */
export function buildBlockedFamilyMaskFromNames(
  index: CompiledModPoolIndex,
  blockedFamilyNames: Iterable<string>,
): Uint32Array {
  const mask = createDynamicBitmask(index.familyCount);
  const fMap = index.familyToId;
  for (const fam of blockedFamilyNames) {
    const fid = fMap.get(fam);
    if (fid !== undefined) {
      setBitmaskBit(mask, fid);
    }
  }
  return mask;
}

export interface CompiledPoolFilterOptions {
  readonly openP: boolean;
  readonly openS: boolean;
  readonly ilvl: number;
  readonly minModLevel: number;
  readonly blockedFamilyMask: Uint32Array;
  readonly effectiveSpellLockMask: number;
  /** `-1` for no boss constraint; `-2` when a requested bossTag is absent from this index. */
  readonly bossTagId?: number | undefined;
  /** When true, overrides weights to `1000` (desecrated boss-omen pool semantics). */
  readonly forceBossWeight?: boolean | undefined;
}

/**
 * Zero-Set / zero-Map filter over a `CompiledModPoolIndex` preserving exact GGG/CoE2
 * `filterPoolWithFamilyExemption` semantics and exact mod iteration order.
 * Allocates only local stack-scoped typed arrays — strictly re-entrant & thread-safe.
 */
export function filterCompiledPoolIndices(
  index: CompiledModPoolIndex,
  opts: CompiledPoolFilterOptions,
): Int32Array {
  const { count, modSide, modReqLevel, modWeight, modSpellLockMask, modBossTagId, modLadderId } =
    index;
  if (count === 0 || (!opts.openP && !opts.openS)) {
    return new Int32Array(0);
  }
  const bossTagId = opts.bossTagId ?? -1;
  if (bossTagId === -2) {
    return new Int32Array(0);
  }
  const sideMask = (opts.openP ? 1 : 0) | (opts.openS ? 2 : 0);
  const ilvl = opts.ilvl;
  const floor = opts.minModLevel;
  const spellMask = opts.effectiveSpellLockMask;
  const blockedMask = opts.blockedFamilyMask;
  const hasBlocked = blockedMask.length > 0;
  const forceBossW = opts.forceBossWeight === true;

  const preIdx = new Int32Array(count);
  let preLen = 0;

  if (floor <= 1) {
    for (let i = 0; i < count; i += 1) {
      const side = modSide[i] ?? 0;
      if ((side & sideMask) === 0) continue;
      if ((modReqLevel[i] ?? 0) > ilvl) continue;
      if (bossTagId >= 0 && (modBossTagId[i] ?? -1) !== bossTagId) continue;
      if (!forceBossW && (modWeight[i] ?? 0) <= 0) continue;
      if (((modSpellLockMask[i] ?? 0) & spellMask) !== 0) continue;
      if (hasBlocked && isModBlockedByFamilyMask(index, i, blockedMask)) continue;
      preIdx[preLen] = i;
      preLen += 1;
    }
    return preIdx.subarray(0, preLen);
  }

  const maxReqByLadder = new Int32Array(index.ladderCount);
  maxReqByLadder.fill(-1);

  for (let i = 0; i < count; i += 1) {
    const side = modSide[i] ?? 0;
    if ((side & sideMask) === 0) continue;
    const req = modReqLevel[i] ?? 0;
    if (req > ilvl) continue;
    if (bossTagId >= 0 && (modBossTagId[i] ?? -1) !== bossTagId) continue;
    if (!forceBossW && (modWeight[i] ?? 0) <= 0) continue;
    if (((modSpellLockMask[i] ?? 0) & spellMask) !== 0) continue;
    if (hasBlocked && isModBlockedByFamilyMask(index, i, blockedMask)) continue;
    preIdx[preLen] = i;
    preLen += 1;
    const lad = modLadderId[i] ?? 0;
    if (req > (maxReqByLadder[lad] ?? -1)) {
      maxReqByLadder[lad] = req;
    }
  }

  if (preLen === 0) {
    return new Int32Array(0);
  }

  let outLen = 0;
  for (let k = 0; k < preLen; k += 1) {
    const i = preIdx[k] ?? 0;
    const req = modReqLevel[i] ?? 0;
    const mr = maxReqByLadder[modLadderId[i] ?? 0] ?? -1;
    if (mr >= floor) {
      if (req >= floor) {
        preIdx[outLen] = i;
        outLen += 1;
      }
    } else if (req === mr) {
      preIdx[outLen] = i;
      outLen += 1;
    }
  }
  return preIdx.subarray(0, outLen);
}

/**
 * Exact probability that >=1 of 3 without-replacement weighted draws hits a mod whose flag is set
 * in `isTarget[k] === 1`, operating on flat typed arrays with zero `Set`/`Map` string overhead.
 */
export function exactThreeChoiceUnveilProbIndexed(
  weights: Float64Array,
  isTarget: Uint8Array,
  count: number,
): number {
  let totalW = 0;
  let hitW = 0;
  let missCount = 0;
  const uniqW: number[] = [];
  const uniqC: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const w = weights[i] ?? 0;
    if (w <= 0) continue;
    totalW += w;
    if ((isTarget[i] ?? 0) !== 0) {
      hitW += w;
    } else {
      missCount += 1;
      let found = false;
      for (let u = 0; u < uniqW.length; u += 1) {
        if (uniqW[u] === w) {
          uniqC[u] = (uniqC[u] ?? 0) + 1;
          found = true;
          break;
        }
      }
      if (!found) {
        uniqW.push(w);
        uniqC.push(1);
      }
    }
  }
  if (totalW <= 0 || hitW <= 0) return 0.0;
  if (missCount < 3) return 1.0;

  const uLen = uniqW.length;
  for (let i = 1; i < uLen; i += 1) {
    const kw = uniqW[i] ?? 0;
    const kc = uniqC[i] ?? 0;
    let j = i - 1;
    while (j >= 0 && (uniqW[j] ?? 0) > kw) {
      uniqW[j + 1] = uniqW[j] ?? 0;
      uniqC[j + 1] = uniqC[j] ?? 0;
      j -= 1;
    }
    uniqW[j + 1] = kw;
    uniqC[j + 1] = kc;
  }

  const missSum = totalW - hitW;
  let pAllMiss = 0.0;
  for (let i = 0; i < uLen; i += 1) {
    const wi = uniqW[i] ?? 0;
    const ci = uniqC[i] ?? 0;
    const rem1 = totalW - wi;
    if (rem1 <= 0) continue;
    const p1 = wi / totalW;
    let inner = 0.0;
    for (let j = 0; j < uLen; j += 1) {
      const wj = uniqW[j] ?? 0;
      const cj = uniqC[j] ?? 0;
      const cntJ = j === i ? cj - 1 : cj;
      if (cntJ <= 0) continue;
      const rem2 = rem1 - wj;
      if (rem2 <= 0) continue;
      const remMw = missSum - wi - wj;
      if (remMw > 0) {
        inner += cntJ * (wj / rem1) * (remMw / rem2);
      }
    }
    pAllMiss += ci * p1 * inner;
  }
  return Math.max(0.0, Math.min(1.0, 1.0 - pAllMiss));
}

function exactTwoChoiceExcludingModId(
  weights: Float64Array,
  isTarget: Uint8Array,
  modUniqueIds: Int32Array,
  count: number,
  excludeModUniqueId: number,
): number {
  let totalW = 0;
  let hitW = 0;
  let missCount = 0;
  for (let i = 0; i < count; i += 1) {
    if ((modUniqueIds[i] ?? -1) === excludeModUniqueId) continue;
    const w = weights[i] ?? 0;
    if (w <= 0) continue;
    totalW += w;
    if ((isTarget[i] ?? 0) !== 0) {
      hitW += w;
    } else {
      missCount += 1;
    }
  }
  if (totalW <= 0 || hitW <= 0) return 0.0;
  if (missCount < 2) return 1.0;
  const missSum = totalW - hitW;
  let pAllMiss = 0.0;
  for (let i = 0; i < count; i += 1) {
    if ((modUniqueIds[i] ?? -1) === excludeModUniqueId || (isTarget[i] ?? 0) !== 0) continue;
    const wi = weights[i] ?? 0;
    if (wi <= 0) continue;
    const rem1 = totalW - wi;
    const remMiss = missSum - wi;
    if (rem1 > 0 && remMiss > 0) {
      pAllMiss += (wi / totalW) * (remMiss / rem1);
    }
  }
  return Math.max(0.0, Math.min(1.0, 1.0 - pAllMiss));
}

/**
 * Exact Boss Omen 3-choice unveil probability over indexed arrays:
 * `bossModUniqueIds[k]` and `combinedModUniqueIds[i]` share dense integer IDs for `mod.modId`.
 */
export function exactBossOmenUnveilProbIndexed(
  bossWeights: Float64Array,
  bossIsTarget: Uint8Array,
  bossModUniqueIds: Int32Array,
  bossCount: number,
  combinedWeights: Float64Array,
  combinedIsTarget: Uint8Array,
  combinedModUniqueIds: Int32Array,
  combinedCount: number,
): number {
  let bossTotW = 0;
  for (let k = 0; k < bossCount; k += 1) {
    const w = bossWeights[k] ?? 0;
    if (w > 0) bossTotW += w;
  }
  if (bossTotW <= 0) {
    return exactThreeChoiceUnveilProbIndexed(combinedWeights, combinedIsTarget, combinedCount);
  }
  let pHit = 0.0;
  for (let k = 0; k < bossCount; k += 1) {
    const w1 = bossWeights[k] ?? 0;
    if (w1 <= 0) continue;
    const p1 = w1 / bossTotW;
    if ((bossIsTarget[k] ?? 0) !== 0) {
      pHit += p1;
      continue;
    }
    const excludeModId = bossModUniqueIds[k] ?? -1;
    const p2 = exactTwoChoiceExcludingModId(
      combinedWeights,
      combinedIsTarget,
      combinedModUniqueIds,
      combinedCount,
      excludeModId,
    );
    pHit += p1 * p2;
  }
  return Math.max(0.0, Math.min(1.0, pHit));
}
