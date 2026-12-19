// SPDX-License-Identifier: GPL-3.0-only
import { stripNumbersToPattern } from "@pob4agents/core";
import type {
  AffixSide,
  BaseItemEntry,
  CraftingMod,
  CraftingState,
  ItemRarity,
  ModEntry,
  ModValueRange,
  TargetSpec,
  WeightConfidence,
} from "../types.js";
import { CRAFT_VERSION_RULES } from "./version_rules.js";

export const MARK_OF_ABYSS_MOD_ID = "MarkOfTheAbyssalLord";

export const CRAFTED_SOURCE_POOLS: ReadonlySet<string> = new Set([
  "essence",
  "perfect_essence",
  "alloy",
  "liquid",
  "crafted",
]);

const CONFIDENCE_RANK: Readonly<Record<WeightConfidence, number>> = {
  exact_deterministic: 3,
  verified_community: 2,
  empirical_estimate: 1,
  unmeasured: 0,
};

export function lowestConfidence(values: readonly WeightConfidence[]): WeightConfidence {
  if (values.length === 0) {
    return "unmeasured";
  }
  let best: WeightConfidence = values[0] ?? "unmeasured";
  let bestRank = CONFIDENCE_RANK[best];
  for (let i = 1; i < values.length; i += 1) {
    const cur = values[i];
    if (cur !== undefined) {
      const r = CONFIDENCE_RANK[cur];
      if (r < bestRank) {
        best = cur;
        bestRank = r;
      }
    }
  }
  return best;
}

const MOD_PAREN_RANGE_RE = /([+-]?)\(\s*([+-]?\d+(?:\.\d+)?)\s*-\s*([+-]?\d+(?:\.\d+)?)\s*\)/g;
const MOD_ADDS_FIXED_RE = /\badds\s+([+-]?\d+(?:\.\d+)?)\s+to\s+([+-]?\d+(?:\.\d+)?)\b/i;
const MOD_NUM_RE = /(?<![A-Za-z0-9_.])([+-]?\d+(?:\.\d+)?)/;

function cleanNum(val: number): number {
  return Number.isInteger(val) ? val : Math.round(val * 10_000) / 10_000;
}

export function extractModValueRange(statText: string): ModValueRange | null {
  if (!statText) {
    return null;
  }
  const pairs: Array<readonly [number, number]> = [];
  MOD_PAREN_RANGE_RE.lastIndex = 0;
  let m = MOD_PAREN_RANGE_RE.exec(statText);
  while (m !== null) {
    const outerNeg = m[1] === "-";
    const ra = m[2] ?? "0";
    const rb = m[3] ?? "0";
    const fa = outerNeg && !ra.startsWith("-") && !ra.startsWith("+") ? -Number(ra) : Number(ra);
    const fb = outerNeg && !rb.startsWith("-") && !rb.startsWith("+") ? -Number(rb) : Number(rb);
    pairs.push([cleanNum(Math.min(fa, fb)), cleanNum(Math.max(fa, fb))]);
    m = MOD_PAREN_RANGE_RE.exec(statText);
  }
  if (pairs.length === 1 && pairs[0] !== undefined) {
    return pairs[0];
  }
  if (pairs.length > 1) {
    return pairs;
  }

  const fixedPairs: Array<readonly [number, number]> = [];
  for (const rawLn of statText.split(/\r?\n/)) {
    const ln = rawLn.trim();
    if (ln.length === 0) {
      continue;
    }
    const mAdds = MOD_ADDS_FIXED_RE.exec(ln);
    if (mAdds !== null) {
      const va = cleanNum(Number(mAdds[1]));
      const vb = cleanNum(Number(mAdds[2]));
      fixedPairs.push([va, va], [vb, vb]);
      continue;
    }
    const mNum = MOD_NUM_RE.exec(ln);
    if (mNum !== null) {
      const vn = cleanNum(Number(mNum[1]));
      fixedPairs.push([vn, vn]);
    }
  }
  if (fixedPairs.length === 0) {
    return null;
  }
  if (fixedPairs.length === 1 && fixedPairs[0] !== undefined) {
    return fixedPairs[0];
  }
  return fixedPairs;
}

// ============================================================================
// CraftingMod & CraftingState Helpers
// ============================================================================

export function isModEntryCraftedPool(
  modId: string,
  statText: string,
  sourcePool: string,
  isAlloy: boolean,
): boolean {
  if (modId === MARK_OF_ABYSS_MOD_ID || statText.includes("Mark of the Abyssal Lord")) {
    return false;
  }
  return CRAFTED_SOURCE_POOLS.has(sourcePool) || isAlloy;
}

export function craftingModFromEntry(
  entry: ModEntry,
  options?: {
    readonly fractured?: boolean;
    readonly isCrafted?: boolean;
    readonly isDesecrated?: boolean;
    readonly affixSide?: AffixSide;
  },
): CraftingMod {
  const isMark =
    entry.statText.includes("Mark of the Abyssal Lord") || entry.modId === MARK_OF_ABYSS_MOD_ID;
  const isDesecrated =
    options?.isDesecrated !== undefined ? options.isDesecrated : entry.sourcePool === "desecrated";
  const isCrafted =
    options?.isCrafted !== undefined
      ? options.isCrafted
      : isMark || isDesecrated
        ? false
        : entry.isCraftedPool;
  return {
    modId: entry.modId,
    modType: entry.modType,
    familyId: entry.familyId,
    families: entry.families,
    affixSide: options?.affixSide ?? entry.affixSide,
    displayTier: entry.displayTier,
    requiredLevel: entry.requiredLevel,
    statText: entry.statText,
    sourcePool: entry.sourcePool,
    addsTags: entry.addsTags,
    modTags: entry.modTags,
    fractured: options?.fractured ?? false,
    isCrafted,
    isDesecrated,
    isAbyssMark: isMark,
  };
}

/** Fracturing a mod locks it forever and PRESERVES `isCrafted` (PoE2 0.5.0+ rule). */
export function withFracturedMod(mod: CraftingMod): CraftingMod {
  return {
    ...mod,
    fractured: true,
  };
}

export function createCraftingState(
  base: BaseItemEntry,
  ilvl: number,
  options?: {
    readonly rarity?: ItemRarity;
    readonly mods?: readonly CraftingMod[];
    readonly quality?: number;
    readonly catalystTag?: string | null;
    readonly corrupted?: boolean;
    readonly sanctified?: boolean;
  },
): CraftingState {
  return {
    base,
    ilvl,
    rarity: options?.rarity ?? "NORMAL",
    mods: options?.mods ? [...options.mods] : [],
    quality: options?.quality ?? 0,
    catalystTag: options?.catalystTag ?? null,
    corrupted: options?.corrupted ?? false,
    sanctified: options?.sanctified ?? false,
  };
}

export function cloneCraftingState(state: CraftingState): CraftingState {
  return {
    base: state.base,
    ilvl: state.ilvl,
    rarity: state.rarity,
    mods: [...state.mods],
    quality: state.quality,
    catalystTag: state.catalystTag,
    corrupted: state.corrupted,
    sanctified: state.sanctified,
  };
}

export function maxSlotsForRarity(
  state: CraftingState,
  rarity?: ItemRarity,
): readonly [number, number] {
  const rar = rarity ?? state.rarity;
  if (rar === "NORMAL" || rar === "UNIQUE") {
    return [0, 0];
  }
  if (rar === "MAGIC") {
    return [1, 1];
  }
  return [state.base.maxPrefixes, state.base.maxSuffixes];
}

export function countPrefixes(state: CraftingState): number {
  let n = 0;
  for (const m of state.mods) {
    if (m.affixSide === "prefix") {
      n += 1;
    }
  }
  return n;
}

export function countSuffixes(state: CraftingState): number {
  let n = 0;
  for (const m of state.mods) {
    if (m.affixSide === "suffix") {
      n += 1;
    }
  }
  return n;
}

export function countUnknownSideMods(state: CraftingState): number {
  let n = 0;
  for (const m of state.mods) {
    if (m.affixSide === "none") {
      n += 1;
    }
  }
  return n;
}

export interface OpenSlotCounts {
  readonly openPrefixes: number;
  readonly openSuffixes: number;
  readonly openTotal: number;
}

/**
 * Computes conservative per-side and total open affix slot counts for craftable items.
 * Guarantees `openPrefixes + openSuffixes <= openTotal` for all non-negative counts:
 * when one side is full (e.g. 3P + 2S + 1U on Rare), unknown-side mods necessarily occupy
 * the remaining side so open slots become `0P / 0S`; when neither side is full (e.g. 2P + 2S + 1U),
 * neither side claims an unguaranteed slot beyond `openTotal`.
 */
export function computeOpenSlots(params: {
  readonly maxP: number;
  readonly maxS: number;
  readonly knownP: number;
  readonly knownS: number;
  readonly unknown: number;
}): OpenSlotCounts {
  const maxTotal = Math.max(0, params.maxP + params.maxS);
  const totalExplicit = params.knownP + params.knownS + params.unknown;
  const openTotal = Math.max(0, maxTotal - totalExplicit);
  const capP = Math.max(0, params.maxP - params.knownP);
  const capS = Math.max(0, params.maxS - params.knownS);
  const openPrefixes = Math.max(0, Math.min(openTotal, capP - params.unknown));
  const openSuffixes = Math.max(0, Math.min(openTotal, capS - params.unknown));
  return { openPrefixes, openSuffixes, openTotal };
}

export interface EffectiveAffixCounts {
  readonly nPref: number;
  readonly nSuff: number;
}

/**
 * Computes effective occupied `(nPref, nSuff)` counts for a `CraftingState`,
 * accounting for unknown-side explicit mods (`affixSide === "none"`):
 * - Total occupied slots `nPref + nSuff` always equals `Math.min(maxP + maxS, knownP + knownS + unknown)`.
 * - When one side is already full (`knownP >= maxP` or `knownS >= maxS`), all unknown mods fill
 *   the other side up to its cap (exact deduction).
 * - When neither side is full, unknown mods deterministically fill remaining capacity up to each
 *   side's cap so solvers never leak phantom open slots on 5-mod Rare / 2-mod Magic items.
 */
export function effectiveAffixCounts(
  state: CraftingState,
  rarity?: ItemRarity,
): EffectiveAffixCounts {
  const [maxP, maxS] = maxSlotsForRarity(state, rarity);
  const knownP = countPrefixes(state);
  const knownS = countSuffixes(state);
  const unknown = countUnknownSideMods(state);
  const cappedP = Math.min(knownP, maxP);
  const cappedS = Math.min(knownS, maxS);
  const addP = Math.min(unknown, Math.max(0, maxP - cappedP));
  const addS = Math.min(unknown - addP, Math.max(0, maxS - cappedS));
  return {
    nPref: cappedP + addP,
    nSuff: cappedS + addS,
  };
}

export function hasOpenPrefix(state: CraftingState, rarity?: ItemRarity): boolean {
  const [maxP, maxS] = maxSlotsForRarity(state, rarity);
  const knownP = countPrefixes(state);
  const knownS = countSuffixes(state);
  const unknown = countUnknownSideMods(state);
  const openTotal = Math.max(0, maxP + maxS - knownP - knownS - unknown);
  return openTotal > 0 && knownP < maxP;
}

export function hasOpenSuffix(state: CraftingState, rarity?: ItemRarity): boolean {
  const [maxP, maxS] = maxSlotsForRarity(state, rarity);
  const knownP = countPrefixes(state);
  const knownS = countSuffixes(state);
  const unknown = countUnknownSideMods(state);
  const openTotal = Math.max(0, maxP + maxS - knownP - knownS - unknown);
  return openTotal > 0 && knownS < maxS;
}

export function countCraftedMods(state: CraftingState): number {
  let n = 0;
  for (const m of state.mods) {
    if (m.isCrafted) {
      n += 1;
    }
  }
  return n;
}

export function hasCraftedMod(state: CraftingState): boolean {
  return countCraftedMods(state) >= CRAFT_VERSION_RULES.singleItemModCaps.maxCrafted;
}

export function hasFracturedMod(state: CraftingState): boolean {
  return state.mods.some((m) => m.fractured);
}

export function hasFracturedCraftedMod(state: CraftingState): boolean {
  return state.mods.some((m) => m.isCrafted && m.fractured);
}

export function countDesecratedMods(state: CraftingState): number {
  let n = 0;
  for (const m of state.mods) {
    if (m.isDesecrated) {
      n += 1;
    }
  }
  return n;
}

export function hasDesecratedMod(state: CraftingState): boolean {
  return countDesecratedMods(state) >= CRAFT_VERSION_RULES.singleItemModCaps.maxDesecrated;
}

export function hasAbyssMark(state: CraftingState): boolean {
  return state.mods.some((m) => m.isAbyssMark);
}

export function blockedFamiliesOf(state: CraftingState): Set<string> {
  const blocked = new Set<string>();
  for (const m of state.mods) {
    for (const f of m.families) {
      blocked.add(f);
    }
  }
  return blocked;
}

export function effectiveTagsOf(state: CraftingState): Set<string> {
  const tags = new Set<string>(state.base.tags);
  for (const m of state.mods) {
    for (const t of m.addsTags) {
      tags.add(t);
    }
  }
  tags.add("default");
  return tags;
}

export function isModTagEligible(
  mod: Pick<ModEntry, "modTags" | "statText">,
  effectiveTags: ReadonlySet<string>,
): boolean {
  if (mod.modTags.includes("caster") || mod.statText.includes("Spell")) {
    for (const el of ["fire", "cold", "lightning", "chaos", "physical"]) {
      if (mod.modTags.includes(el) && effectiveTags.has(`no_${el}_spell_mods`)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Official GGG / Craft of Exile 2 `Greater`/`Perfect` mod-family floor exemption:
 * - Filter `mod.requiredLevel <= ilvl` first.
 * - If a family/ladder's highest ilvl-eligible tier has `maxReq >= minModLevel`,
 *   prune lower tiers with `requiredLevel < minModLevel`.
 * - If `maxReq < minModLevel`, the family is EXEMPTED and retains `requiredLevel === maxReq`.
 */
export function filterPoolWithFamilyExemption(
  candidates: readonly ModEntry[],
  ilvl: number,
  minModLevel: number,
): ModEntry[] {
  const ilvlOk = candidates.filter((m) => m.requiredLevel <= ilvl);
  if (minModLevel <= 1 || ilvlOk.length === 0) {
    return ilvlOk;
  }
  const maxReqByLadder = new Map<string, number>();
  for (const m of ilvlOk) {
    const key = `${m.sourcePool}\0${m.affixSide}\0${m.familyId}\0${stripNumbersToPattern(m.statText)}`;
    const prev = maxReqByLadder.get(key);
    if (prev === undefined || m.requiredLevel > prev) {
      maxReqByLadder.set(key, m.requiredLevel);
    }
  }
  const out: ModEntry[] = [];
  for (const m of ilvlOk) {
    const key = `${m.sourcePool}\0${m.affixSide}\0${m.familyId}\0${stripNumbersToPattern(m.statText)}`;
    const maxReq = maxReqByLadder.get(key) ?? -1;
    if (maxReq >= minModLevel) {
      if (m.requiredLevel >= minModLevel) {
        out.push(m);
      }
    } else if (m.requiredLevel === maxReq) {
      out.push(m);
    }
  }
  return out;
}

export function isTargetSatisfied(target: TargetSpec, state: CraftingState): boolean {
  return state.mods.some((m) => target.matchingModIds.has(m.modId));
}

export const UNMEASURED_TARGET_NOTE_TAG = "target_weight_unmeasured";

export const UNMEASURED_TARGET_NOTE = `${UNMEASURED_TARGET_NOTE_TAG}: target mod spawn weight is unmeasured in the current craft data snapshot (weight=0 backfill from PoB2 ModItem.lua; 0% reflects missing weight data rather than impossibility)`;

export function hasUnmeasuredTargetNote(notes: string): boolean {
  return notes.includes(UNMEASURED_TARGET_NOTE_TAG);
}

export interface UnmeasuredTargetCheckOptions {
  readonly sideConstraint?: AffixSide | null;
  readonly openPrefix?: boolean;
  readonly openSuffix?: boolean;
  readonly blockedFamilies?: ReadonlySet<string>;
  readonly effectiveTags?: ReadonlySet<string>;
  readonly minModLevel?: number;
}

/**
 * Returns true when at least one eligible target mod entry in `mods` is an unmeasured
 * `weight <= 0` backfill and zero eligible target mod entries have positive spawn weight.
 * Mirrors `ModPoolEngine.eligiblePool` filtering (side, open slots, blocked families,
 * `no_*_spell_mods` tag eligibility, ilvl, and `minModLevel` family exemption).
 */
export function hasOnlyUnmeasuredTargets(
  mods: readonly ModEntry[],
  targetIds: ReadonlySet<string>,
  ilvl: number,
  opts?: UnmeasuredTargetCheckOptions,
): boolean {
  if (targetIds.size === 0) return false;
  const sideCon = opts?.sideConstraint ?? null;
  const openP = opts?.openPrefix ?? true;
  const openS = opts?.openSuffix ?? true;
  const blocked = opts?.blockedFamilies;
  const effTags = opts?.effectiveTags;
  const minModLevel = opts?.minModLevel ?? 1;

  const preFiltered: ModEntry[] = [];
  for (const m of mods) {
    if (m.affixSide !== "prefix" && m.affixSide !== "suffix") continue;
    if (sideCon !== null && m.affixSide !== sideCon) continue;
    if (m.affixSide === "prefix" && !openP) continue;
    if (m.affixSide === "suffix" && !openS) continue;
    if (blocked !== undefined && m.families.some((f) => blocked.has(f))) continue;
    if (effTags !== undefined && !isModTagEligible(m, effTags)) continue;
    preFiltered.push(m);
  }

  let foundUnmeasured = false;
  for (const m of filterPoolWithFamilyExemption(preFiltered, ilvl, minModLevel)) {
    if (!targetIds.has(m.modId)) continue;
    if (m.weight > 0) return false;
    if (m.weightConfidence === "unmeasured") foundUnmeasured = true;
  }
  return foundUnmeasured;
}

/**
 * Returns true when a resolved `TargetSpec` only matches unmeasured `ModItem.lua` normal-pool
 * backfills (`weight <= 0`, `weightConfidence === "unmeasured"`) with no measured rollable entry
 * or deterministic crafted lever in `matchingEntries`.
 */
export function isUnmeasuredWeightOnlyTarget(target: TargetSpec): boolean {
  let hasUnmeasuredNormal = false;
  for (const m of target.matchingEntries) {
    if (CRAFTED_SOURCE_POOLS.has(m.sourcePool)) return false;
    if (m.weight > 0) return false;
    if (m.sourcePool === "normal" && m.weightConfidence === "unmeasured") {
      hasUnmeasuredNormal = true;
    }
  }
  return hasUnmeasuredNormal;
}

export interface UnmeasuredSubstateGuardOptions {
  readonly targetRarity?: ItemRarity;
  readonly sideConstraint?: AffixSide | null;
  readonly minModLevel?: number;
}

export function guardUnmeasuredTargetEval<
  T extends {
    readonly hitProbability: number;
    readonly eligiblePoolWeight: number;
    readonly weightConfidence: WeightConfidence;
    readonly notes: string;
  },
>(
  mods: readonly ModEntry[],
  subStates: readonly CraftingState[],
  targetIds: ReadonlySet<string>,
  result: T,
  opts?: UnmeasuredSubstateGuardOptions,
): T {
  if (
    result.hitProbability > 0 ||
    result.eligiblePoolWeight <= 0 ||
    targetIds.size === 0 ||
    subStates.length === 0
  ) {
    return result;
  }
  const anyUnmeasured = subStates.some((sub) => {
    const rar = opts?.targetRarity ?? sub.rarity;
    return hasOnlyUnmeasuredTargets(mods, targetIds, sub.ilvl, {
      sideConstraint: opts?.sideConstraint ?? null,
      openPrefix: hasOpenPrefix(sub, rar),
      openSuffix: hasOpenSuffix(sub, rar),
      blockedFamilies: blockedFamiliesOf(sub),
      effectiveTags: effectiveTagsOf(sub),
      minModLevel: opts?.minModLevel ?? 1,
    });
  });
  if (!anyUnmeasured) return result;
  return {
    ...result,
    weightConfidence: "unmeasured",
    notes:
      result.notes.length > 0
        ? `${result.notes}; ${UNMEASURED_TARGET_NOTE}`
        : UNMEASURED_TARGET_NOTE,
  };
}

export function formatUnmeasuredTargetWarning(targetLabel: string, baseSlug: string): string {
  return `[UNMEASURED_TARGET_WEIGHT] 目标 \`${targetLabel}\` 在 \`${baseSlug}\` 当前权重快照中常规池权重未实测（weight=0，来自 PoB2 ModItem.lua 回填），无法计算真实命中概率与期望成本（0% 仅代表缺少权重数据，不代表无法洗出）。`;
}
