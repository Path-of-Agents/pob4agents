// SPDX-License-Identifier: GPL-3.0-only
/**
 * Compressed MDP state/action representations and precomputed mod-pool probability cache.
 * Pure isomorphic module (0 node:* imports).
 */

import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { ModPoolEngine } from "../pool/engine.js";
import { exactThreeChoiceUnveilProb, filterPoolWithFamilyExemption } from "../pool/outcomes.js";
import type { PriceBook } from "../price_book.js";
import {
  boundedMapSet,
  EMPTY_STARTING_TAG_LOCK_CONTEXT,
  extractNonTargetStartingAddsTags,
  guaranteedAddsTagsForTarget,
  resolveDynamicEffectiveTags,
  type StartingTagLockContext,
} from "../rules/dynamic_tags.js";
import {
  effectiveAffixCounts,
  hasAbyssMark,
  hasCraftedMod,
  hasDesecratedMod,
  lowestConfidence,
} from "../rules/state_helpers.js";
import type {
  AffixSide,
  BaseItemEntry,
  CraftingState,
  ItemRarity,
  LeverEntry,
  ModEntry,
  TargetSpec,
  WeightConfidence,
} from "../types.js";

export interface MdpState {
  readonly rarity: ItemRarity;
  readonly hitMask: number;
  readonly nPref: number;
  readonly nSuff: number;
  readonly hasCrafted: boolean;
  readonly hasDesecrated: boolean;
  /** When `hasDesecrated` is true and the desecrated mod is non-target junk, records its side for Omen of Light removal. */
  readonly desecratedJunkSide?: AffixSide | null | undefined;
  readonly hasFracturedTarget: boolean;
  readonly hasAbyssMark: boolean;
  /** Affix side occupied by `Mark of the Abyssal Lord` when `hasAbyssMark` is true. */
  readonly abyssMarkSide?: AffixSide | null | undefined;
  readonly hasStartingTagLock?: boolean | undefined;
}

export interface MdpAction {
  readonly kind: "lever" | "restart";
  readonly leverName: string;
  readonly omens: readonly string[];
  readonly costEx: number;
  readonly transitions: ReadonlyArray<readonly [MdpState, number]>;
  readonly confidence: WeightConfidence;
  readonly note: string;
}

export interface AddProbSummary {
  readonly hitProbs: ReadonlyMap<number, number>;
  readonly missPref: number;
  readonly missSuff: number;
  readonly confidence: WeightConfidence;
}

export function createFreshMdpState(): MdpState {
  return {
    rarity: "NORMAL",
    hitMask: 0,
    nPref: 0,
    nSuff: 0,
    hasCrafted: false,
    hasDesecrated: false,
    hasFracturedTarget: false,
    hasAbyssMark: false,
  };
}

const MDP_LOW_MOD = 32_768; // 15 low bits (safe up to 38 targets within IEEE-754 integers)

/**
 * Lossless integer key encoding for `MdpState` (safe up to 38 targets within IEEE-754 integers).
 * Avoids string allocations in hot Bellman / BFS / transition-merging loops.
 */
export function encodeMdpState(st: MdpState): number {
  const rar = st.rarity === "NORMAL" ? 0 : st.rarity === "MAGIC" ? 1 : 2;
  const desJunkCode = st.hasDesecrated
    ? st.desecratedJunkSide === "prefix"
      ? 1
      : st.desecratedJunkSide === "suffix"
        ? 2
        : 0
    : 0;
  const markSideCode = st.hasAbyssMark
    ? st.abyssMarkSide === "prefix"
      ? 1
      : st.abyssMarkSide === "suffix"
        ? 2
        : 0
    : 0;
  const low =
    rar |
    ((st.nPref & 3) << 2) |
    ((st.nSuff & 3) << 4) |
    (st.hasCrafted ? 1 << 6 : 0) |
    (st.hasDesecrated ? 1 << 7 : 0) |
    (st.hasFracturedTarget ? 1 << 8 : 0) |
    (st.hasAbyssMark ? 1 << 9 : 0) |
    (st.hasStartingTagLock ? 1 << 10 : 0) |
    ((desJunkCode & 3) << 11) |
    ((markSideCode & 3) << 13);
  return st.hitMask * MDP_LOW_MOD + low;
}

export function decodeMdpState(code: number): MdpState {
  const hitMask = Math.floor(code / MDP_LOW_MOD);
  const low = code - hitMask * MDP_LOW_MOD;
  const rarBits = low & 3;
  const rarity: ItemRarity = rarBits === 0 ? "NORMAL" : rarBits === 1 ? "MAGIC" : "RARE";
  const hasDesecrated = ((low >> 7) & 1) !== 0;
  const hasAbyssMark = ((low >> 9) & 1) !== 0;
  const desJunkBits = (low >> 11) & 3;
  const desecratedJunkSide: AffixSide | null | undefined = hasDesecrated
    ? desJunkBits === 1
      ? "prefix"
      : desJunkBits === 2
        ? "suffix"
        : null
    : undefined;
  const markSideBits = (low >> 13) & 3;
  const abyssMarkSide: AffixSide | undefined =
    hasAbyssMark && markSideBits === 1
      ? "prefix"
      : hasAbyssMark && markSideBits === 2
        ? "suffix"
        : undefined;
  return {
    rarity,
    hitMask,
    nPref: (low >> 2) & 3,
    nSuff: (low >> 4) & 3,
    hasCrafted: ((low >> 6) & 1) !== 0,
    hasDesecrated,
    ...(desecratedJunkSide !== undefined ? { desecratedJunkSide } : {}),
    hasFracturedTarget: ((low >> 8) & 1) !== 0,
    hasAbyssMark,
    ...(abyssMarkSide !== undefined ? { abyssMarkSide } : {}),
    ...(((low >> 10) & 1) !== 0 ? { hasStartingTagLock: true } : {}),
  };
}

export function mdpStatesEqual(a: MdpState, b: MdpState): boolean {
  return encodeMdpState(a) === encodeMdpState(b);
}

export function stateToMdpKey(state: CraftingState, targets: readonly TargetSpec[]): MdpState {
  let mask = 0;
  let hasFracTarget = false;
  const targetModIds = new Set<string>();
  for (let idx = 0; idx < targets.length; idx += 1) {
    const t = targets[idx];
    if (t === undefined) continue;
    const hitMod = state.mods.find((m) => t.matchingModIds.has(m.modId));
    if (hitMod !== undefined) {
      mask |= 1 << idx;
      targetModIds.add(hitMod.modId);
      if (hitMod.fractured) {
        hasFracTarget = true;
      }
    }
  }
  const { nPref, nSuff } = effectiveAffixCounts(state);
  const hasStartingTagLock =
    extractNonTargetStartingAddsTags(state.base.tags, state.mods, targets).length > 0;
  const hasDes = hasDesecratedMod(state);
  const hasMark = hasAbyssMark(state);
  let desecratedJunkSide: AffixSide | null = null;
  let abyssMarkSide: AffixSide | undefined;
  for (const m of state.mods) {
    if (
      m.isDesecrated &&
      !m.fractured &&
      !targetModIds.has(m.modId) &&
      (m.affixSide === "prefix" || m.affixSide === "suffix")
    ) {
      desecratedJunkSide = m.affixSide;
    }
    if (m.isAbyssMark && (m.affixSide === "prefix" || m.affixSide === "suffix")) {
      abyssMarkSide = m.affixSide;
    }
  }
  return {
    rarity: state.rarity,
    hitMask: mask,
    nPref,
    nSuff,
    hasCrafted: hasCraftedMod(state),
    hasDesecrated: hasDes,
    ...(hasDes ? { desecratedJunkSide } : {}),
    hasFracturedTarget: hasFracTarget,
    hasAbyssMark: hasMark,
    ...(hasMark && abyssMarkSide !== undefined ? { abyssMarkSide } : {}),
    ...(hasStartingTagLock ? { hasStartingTagLock: true } : {}),
  };
}

export function mergeMdpDist(
  items: ReadonlyArray<readonly [MdpState, number]>,
): Array<readonly [MdpState, number]> {
  if (items.length === 0) return [];
  if (items.length === 1) {
    const first = items[0];
    return first !== undefined && first[1] > 1e-12 ? [[first[0], 1.0]] : [];
  }
  const acc = new Map<number, { st: MdpState; p: number }>();
  let tot = 0.0;
  for (const [st, p] of items) {
    if (p <= 1e-12) continue;
    const key = encodeMdpState(st);
    const prev = acc.get(key);
    if (prev !== undefined) {
      prev.p += p;
    } else {
      acc.set(key, { st, p });
    }
    tot += p;
  }
  if (tot <= 0.0) return [];
  const out: Array<readonly [MdpState, number]> = [];
  for (const entry of acc.values()) {
    out.push([entry.st, entry.p / tot]);
  }
  return out;
}

export function normMdpDist(
  items: ReadonlyArray<readonly [MdpState, number]>,
): Array<readonly [MdpState, number]> {
  let tot = 0.0;
  for (const [, p] of items) {
    if (p > 1e-12) tot += p;
  }
  if (tot <= 0.0) return [];
  if (Math.abs(tot - 1.0) <= 1e-9) {
    return items.filter(([, p]) => p > 1e-12);
  }
  const inv = 1.0 / tot;
  const out: Array<readonly [MdpState, number]> = [];
  for (const [st, p] of items) {
    if (p > 1e-12) {
      out.push([st, p * inv]);
    }
  }
  return out;
}

/**
 * A lever the solver names itself. Missing or retired in the data it is a fault in the data
 * (an internal error), not the user's mistake that resolveLever reports as invalid input.
 */
export function resolveBuiltInLever(engine: ModPoolEngine, name: string): LeverEntry {
  try {
    return engine.resolveLever(name);
  } catch (err) {
    if (err instanceof AppError && err.exitCode === EXIT_CODES.INVALID_ARGS) {
      throw new Error(`Built-in crafting lever unusable in the craft data: ${name}`, {
        cause: err,
      });
    }
    throw err;
  }
}

export class PoolStatsCache {
  readonly engine: ModPoolEngine;
  readonly base: BaseItemEntry;
  readonly ilvl: number;
  readonly targets: readonly TargetSpec[];
  readonly priceBook: PriceBook;
  readonly matchingEssences = new Map<number, LeverEntry[]>();
  readonly matchingPerfEssences = new Map<number, LeverEntry[]>();
  readonly startingTagLock: StartingTagLockContext;

  private readonly normalCache = new Map<string, AddProbSummary>();
  private readonly desecrateCache = new Map<string, AddProbSummary>();
  private readonly leverCostCache = new Map<string, number | null>();
  private readonly normalPool: readonly ModEntry[];
  private readonly desecratedPool: readonly ModEntry[];
  private readonly effectiveBaseTags: ReadonlySet<string>;
  private readonly targetAddsTagsByIdx: readonly (readonly string[])[];

  constructor(
    engine: ModPoolEngine,
    base: BaseItemEntry,
    ilvl: number,
    targets: readonly TargetSpec[],
    priceBook: PriceBook,
    startingTagLock: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
  ) {
    this.engine = engine;
    this.base = base;
    this.ilvl = ilvl;
    this.targets = targets;
    this.priceBook = priceBook;
    this.normalPool = engine.getModTiers(base.poe2dbSlug, "normal");
    this.desecratedPool = engine.getModTiers(base.poe2dbSlug, "desecrated");
    this.effectiveBaseTags = new Set<string>([...base.tags, "default"]);
    this.targetAddsTagsByIdx = targets.map(guaranteedAddsTagsForTarget);
    this.startingTagLock = startingTagLock;

    const slug = base.poe2dbSlug;
    for (const lv of engine.listLevers(undefined, true)) {
      if (priceBook.isExcluded(lv)) continue;
      const mid = lv.forcedMods[slug];
      if (!mid) continue;
      for (let idx = 0; idx < targets.length; idx += 1) {
        const t = targets[idx];
        if (t === undefined || !t.matchingModIds.has(mid)) continue;
        if (lv.category === "essence") {
          const list = this.matchingEssences.get(idx) ?? [];
          list.push(lv);
          this.matchingEssences.set(idx, list);
        } else if (
          lv.category === "perfect_or_corrupted_essence" ||
          lv.category === "alloy" ||
          lv.category === "liquid_emotion"
        ) {
          const list = this.matchingPerfEssences.get(idx) ?? [];
          list.push(lv);
          this.matchingPerfEssences.set(idx, list);
        }
      }
    }
  }

  normalAddProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    useStartingTagLock = false,
  ): AddProbSummary {
    const { effectiveTags, dynamicTagKey } = resolveDynamicEffectiveTags(
      this.effectiveBaseTags,
      hitMask,
      this.targetAddsTagsByIdx,
      useStartingTagLock ? this.startingTagLock.extraTags : undefined,
    );
    const key = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${dynamicTagKey}`;
    const cached = this.normalCache.get(key);
    if (cached !== undefined) return cached;

    const blocked = new Set<string>();
    for (let i = 0; i < this.targets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        const fam = this.targets[i]?.familyId;
        if (fam !== undefined) blocked.add(fam);
      }
    }
    const preMods: ModEntry[] = [];
    for (const m of this.normalPool) {
      const sideOk = (m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS);
      if (!sideOk || m.weight <= 0) continue;
      if (m.families.some((f) => blocked.has(f))) continue;
      if (!this.engine.isTagEligible(m, effectiveTags)) continue;
      preMods.push(m);
    }
    const mods = filterPoolWithFamilyExemption(preMods, this.ilvl, floor);
    let totW = 0;
    let prefW = 0;
    for (const m of mods) {
      totW += m.weight;
      if (m.affixSide === "prefix") prefW += m.weight;
    }
    if (totW <= 0) {
      const empty: AddProbSummary = {
        hitProbs: new Map(),
        missPref: 0.0,
        missSuff: 0.0,
        confidence: "unmeasured",
      };
      boundedMapSet(this.normalCache, key, empty);
      return empty;
    }
    const conf = lowestConfidence(mods.map((m) => m.weightConfidence));
    const hitProbs = new Map<number, number>();
    let hitWP = 0;
    let hitWS = 0;
    const suffW = totW - prefW;
    for (let i = 0; i < this.targets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const t = this.targets[i];
      if (t === undefined) continue;
      let wi = 0;
      for (const m of mods) {
        if (t.matchingModIds.has(m.modId)) wi += m.weight;
      }
      if (wi > 0) {
        hitProbs.set(i, wi / totW);
        if (t.affixSide === "prefix") hitWP += wi;
        else hitWS += wi;
      }
    }
    const res: AddProbSummary = {
      hitProbs,
      missPref: Math.max(0.0, (prefW - hitWP) / totW),
      missSuff: Math.max(0.0, (suffW - hitWS) / totW),
      confidence: conf,
    };
    boundedMapSet(this.normalCache, key, res);
    return res;
  }

  leverCost(leverName: string, omens: readonly string[] = []): number | null {
    const key = `${leverName}|${omens.join("+")}`;
    if (this.leverCostCache.has(key)) {
      return this.leverCostCache.get(key) ?? null;
    }
    const lv = resolveBuiltInLever(this.engine, leverName);
    if (this.priceBook.isExcluded(lv)) {
      this.leverCostCache.set(key, null);
      return null;
    }
    const omEntries: LeverEntry[] = [];
    for (const o of omens) {
      const oe = resolveBuiltInLever(this.engine, o);
      if (this.priceBook.isExcluded(oe)) {
        this.leverCostCache.set(key, null);
        return null;
      }
      omEntries.push(oe);
    }
    let cost: number | null;
    try {
      cost = this.priceBook.actionCost(lv, omEntries);
    } catch {
      cost = null;
    }
    this.leverCostCache.set(key, cost);
    return cost;
  }

  desecrateProbs(
    openP: boolean,
    openS: boolean,
    floor: number,
    hitMask: number,
    bossTag: string | null,
    echoes: boolean,
    useStartingTagLock = false,
  ): AddProbSummary {
    const { effectiveTags, dynamicTagKey } = resolveDynamicEffectiveTags(
      this.effectiveBaseTags,
      hitMask,
      this.targetAddsTagsByIdx,
      useStartingTagLock ? this.startingTagLock.extraTags : undefined,
    );
    const key = `${openP ? 1 : 0}:${openS ? 1 : 0}:${floor}:${hitMask}:${bossTag ?? ""}:${echoes ? 1 : 0}:${dynamicTagKey}`;
    const cached = this.desecrateCache.get(key);
    if (cached !== undefined) return cached;

    const blocked = new Set<string>();
    for (let i = 0; i < this.targets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) {
        const fam = this.targets[i]?.familyId;
        if (fam !== undefined) blocked.add(fam);
      }
    }
    const pools: ReadonlyArray<readonly [string, readonly ModEntry[]]> =
      bossTag !== null
        ? [["desecrated", this.desecratedPool]]
        : [
            ["normal", this.normalPool],
            ["desecrated", this.desecratedPool],
          ];
    const elig: Array<readonly [ModEntry, number]> = [];
    for (const [pname, src] of pools) {
      const preDes: ModEntry[] = [];
      for (const m of src) {
        if (bossTag !== null && m.bossTag !== bossTag) continue;
        const sideOk = (m.affixSide === "prefix" && openP) || (m.affixSide === "suffix" && openS);
        if (!sideOk) continue;
        if (m.families.some((f) => blocked.has(f))) continue;
        if (!this.engine.isTagEligible(m, effectiveTags)) continue;
        const w = bossTag !== null && pname === "desecrated" ? 1000 : m.weight;
        if (w <= 0) continue;
        preDes.push(m);
      }
      for (const m of filterPoolWithFamilyExemption(preDes, this.ilvl, floor)) {
        const w = bossTag !== null && pname === "desecrated" ? 1000 : m.weight;
        elig.push([m, w]);
      }
    }
    const conf: WeightConfidence = bossTag !== null ? "exact_deterministic" : "empirical_estimate";
    if (elig.length === 0) {
      const empty: AddProbSummary = {
        hitProbs: new Map(),
        missPref: 0.0,
        missSuff: 0.0,
        confidence: conf,
      };
      boundedMapSet(this.desecrateCache, key, empty);
      return empty;
    }
    // Exact joint 3-choice unveil allocation under target priority order, matching `pool/actions.ts`
    // and `ssp_v2/pool_cache.ts`: P(pick target_i) = P(any of target_0..i) - P(any of target_0..i-1).
    // Under Abyssal Echoes, reroll iff NO target appeared in offer 1 (prob 1 - P_all), multiplying
    // each target acceptance probability by (1 + (1 - P_all)).
    const cumIds = new Set<string>();
    const rawPicks: Array<readonly [number, number]> = [];
    let prevCumProb = 0.0;
    for (let i = 0; i < this.targets.length; i += 1) {
      if ((hitMask & (1 << i)) !== 0) continue;
      const t = this.targets[i];
      if (t === undefined) continue;
      for (const id of t.matchingModIds) cumIds.add(id);
      const cumProb = exactThreeChoiceUnveilProb(elig, cumIds);
      const delta = Math.max(0.0, cumProb - prevCumProb);
      if (delta > 1e-12) {
        rawPicks.push([i, delta]);
      }
      prevCumProb = Math.max(prevCumProb, cumProb);
    }
    const singleMissProb = Math.max(0.0, 1.0 - prevCumProb);
    const echoMult = echoes ? 1.0 + singleMissProb : 1.0;
    const hitProbs = new Map<number, number>();
    for (const [i, p] of rawPicks) {
      hitProbs.set(i, p * echoMult);
    }
    const remProb = echoes ? singleMissProb * singleMissProb : singleMissProb;

    let nonTargetTotW = 0;
    let nonTargetPrefW = 0;
    let totW = 0;
    let prefW = 0;
    for (const [m, w] of elig) {
      totW += w;
      if (m.affixSide === "prefix") prefW += w;
      if (!cumIds.has(m.modId)) {
        nonTargetTotW += w;
        if (m.affixSide === "prefix") nonTargetPrefW += w;
      }
    }
    const fracP =
      nonTargetTotW > 0
        ? nonTargetPrefW / nonTargetTotW
        : totW > 0
          ? prefW / totW
          : openP && !openS
            ? 1.0
            : !openP && openS
              ? 0.0
              : 0.5;
    const res: AddProbSummary = {
      hitProbs,
      missPref: remProb * fracP,
      missSuff: remProb * (1.0 - fracP),
      confidence: conf,
    };
    boundedMapSet(this.desecrateCache, key, res);
    return res;
  }
}
