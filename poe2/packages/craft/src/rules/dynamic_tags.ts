// SPDX-License-Identifier: GPL-3.0-only
/**
 * Shared dynamic tag resolution (`addsTags` elemental spell locks), PoB2 `ModItem.lua`-verified
 * tag eligibility checks, and bounded prototype-safe cache helpers shared by `pool/`, `ssp_v2/`,
 * and `mdp/`. Pure isomorphic module (0 node:* imports).
 */

import type { CraftingMod, ModEntry, TargetSpec } from "../types.js";

export const MAX_POOL_CACHE_ENTRIES = 4_096;

const SPELL_LOCK_ELEMENTS = ["fire", "cold", "lightning", "chaos", "physical"] as const;

/**
 * PoB2 1.0 `Data/ModItem.lua` non-caster-tagged mod families whose `weightKey` assigns weight 0
 * to `no_<el>_spell_mods` on caster weapons (Wands/Staves):
 * - `IgniteChanceIncrease1..5` (`IgniteChanceIncrease`): `weightKey` includes `no_fire_spell_mods = 0`
 * - `FreezeDamageIncrease1..5` (`FreezeDamageIncrease`): `weightKey` includes `no_cold_spell_mods = 0`
 * - `ShockChanceIncrease1..5` (`ShockChanceIncrease`): `weightKey` includes `no_lightning_spell_mods = 0`
 * - `ChanceForAdditionalPower1` (`AdditionalPowerChargeChance`): `weightKey` includes `no_physical_spell_mods = 0`
 * - `WitherEffect1..2` (`WitheredEffect`): `weightKey` includes `no_chaos_spell_mods = 0`
 *   (Note: `DecayInfluenceWitherMagnitude1..2` share group `WitheredEffect` with
 *   `weightKey = { "decay", "default" }` and no `no_chaos_spell_mods`, excluded by `modId` below.)
 * - `DecayGain1..2` (`IncreasedDecay`): `weightKey` includes `no_chaos_spell_mods = 0`
 * - `{Fire,Cold,Lightning,Chaos,Physical}DamagePrefixOn{,TwoHand}Weapon*`
 *   (`*DamageWeaponPrefix`): `weightKey` includes `no_<el>_spell_mods = 0`
 * - Conversely, `SpellDamageGainedAs{Fire,Cold,Lightning}` and `ElementalExposureEffect` have no
 *   `no_*_spell_mods` weightKey in `ModItem.lua` and intentionally remain eligible.
 */
const FAMILY_SPELL_LOCK_BLOCK_TAG: ReadonlyMap<string, string> = new Map([
  ["IgniteChanceIncrease", "no_fire_spell_mods"],
  ["FreezeDamageIncrease", "no_cold_spell_mods"],
  ["ShockChanceIncrease", "no_lightning_spell_mods"],
  ["WitheredEffect", "no_chaos_spell_mods"],
  ["IncreasedDecay", "no_chaos_spell_mods"],
  ["AdditionalPowerChargeChance", "no_physical_spell_mods"],
  ["FireDamageWeaponPrefix", "no_fire_spell_mods"],
  ["ColdDamageWeaponPrefix", "no_cold_spell_mods"],
  ["LightningDamageWeaponPrefix", "no_lightning_spell_mods"],
  ["ChaosDamageWeaponPrefix", "no_chaos_spell_mods"],
  ["PhysicalSpellDamageWeaponPrefix", "no_physical_spell_mods"],
]);

export type TagEligibleModInput = Pick<ModEntry, "modTags" | "statText"> & {
  readonly modId?: string | undefined;
  readonly familyId?: string | undefined;
  readonly families?: readonly string[] | undefined;
};

function isDecayInfluenceWitherMod(modId: string | undefined, family: string): boolean {
  return family === "WitheredEffect" && modId !== undefined && modId.startsWith("DecayInfluence");
}

export function isModTagEligible(
  mod: TagEligibleModInput,
  effectiveTags: ReadonlySet<string>,
): boolean {
  if (mod.familyId !== undefined && !isDecayInfluenceWitherMod(mod.modId, mod.familyId)) {
    const blockTag = FAMILY_SPELL_LOCK_BLOCK_TAG.get(mod.familyId);
    if (blockTag !== undefined && effectiveTags.has(blockTag)) {
      return false;
    }
  }
  if (mod.families !== undefined) {
    for (const fam of mod.families) {
      if (isDecayInfluenceWitherMod(mod.modId, fam)) continue;
      const blockTag = FAMILY_SPELL_LOCK_BLOCK_TAG.get(fam);
      if (blockTag !== undefined && effectiveTags.has(blockTag)) {
        return false;
      }
    }
  }
  if (mod.modTags.includes("caster") || mod.statText.includes("Spell")) {
    for (const el of SPELL_LOCK_ELEMENTS) {
      if (mod.modTags.includes(el) && effectiveTags.has(`no_${el}_spell_mods`)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Returns the sorted, deduplicated tags guaranteed to be added whenever `target` is satisfied
 * (intersection of `addsTags` across all `target.matchingEntries`).
 */
export function guaranteedAddsTagsForTarget(target: TargetSpec): readonly string[] {
  const entries = target.matchingEntries;
  const first = entries[0];
  if (first === undefined || first.addsTags.length === 0) {
    return [];
  }
  const common = new Set<string>(first.addsTags);
  for (let i = 1; i < entries.length && common.size > 0; i += 1) {
    const cur = entries[i];
    if (cur === undefined || cur.addsTags.length === 0) {
      return [];
    }
    const curSet = new Set<string>(cur.addsTags);
    for (const tag of common) {
      if (!curSet.has(tag)) {
        common.delete(tag);
      }
    }
  }
  return common.size > 0 ? [...common].sort() : [];
}

/**
 * Extracts sorted unique `addsTags` contributed by pre-existing mods on a concrete starting item
 * that are NOT already represented by `targets` (and not already present in `baseTags`).
 */
export function extractNonTargetStartingAddsTags(
  baseTags: readonly string[],
  mods: readonly Pick<CraftingMod, "modId" | "addsTags">[],
  targets: readonly TargetSpec[],
): readonly string[] {
  if (mods.length === 0) return [];
  const baseSet = new Set<string>(baseTags);
  const targetModIds = new Set<string>();
  for (const t of targets) {
    for (const id of t.matchingModIds) {
      targetModIds.add(id);
    }
  }
  const extra = new Set<string>();
  for (const m of mods) {
    if (targetModIds.has(m.modId)) continue;
    for (const tag of m.addsTags) {
      if (!baseSet.has(tag)) {
        extra.add(tag);
      }
    }
  }
  return extra.size > 0 ? [...extra].sort() : [];
}

export interface DynamicEffectiveTagsResult {
  readonly effectiveTags: ReadonlySet<string>;
  readonly dynamicTagKey: string;
}

/**
 * Merges static `baseTags` (which must already include `"default"`) with dynamic `addsTags`
 * from all targets active in `hitMask` plus optional `extraTags` (e.g., pre-existing non-target
 * starting-item mods). Returns a zero-allocation fast path when no extra tags are added, and a
 * canonical sorted `dynamicTagKey` for cache-key isolation.
 */
export function resolveDynamicEffectiveTags(
  baseTags: ReadonlySet<string>,
  hitMask: number,
  targetAddsTagsByIdx: readonly (readonly string[])[],
  extraTags?: readonly string[] | undefined,
): DynamicEffectiveTagsResult {
  let added: Set<string> | null = null;
  if (hitMask !== 0) {
    for (let i = 0; i < targetAddsTagsByIdx.length; i += 1) {
      if ((hitMask & (1 << i)) === 0) continue;
      const tags = targetAddsTagsByIdx[i];
      if (tags === undefined || tags.length === 0) continue;
      for (const tag of tags) {
        if (baseTags.has(tag)) continue;
        if (added === null) added = new Set<string>();
        added.add(tag);
      }
    }
  }
  if (extraTags !== undefined && extraTags.length > 0) {
    for (const tag of extraTags) {
      if (baseTags.has(tag)) continue;
      if (added === null) added = new Set<string>();
      added.add(tag);
    }
  }
  if (added === null || added.size === 0) {
    return { effectiveTags: baseTags, dynamicTagKey: "" };
  }
  const merged = new Set<string>(baseTags);
  for (const tag of added) {
    merged.add(tag);
  }
  return {
    effectiveTags: merged,
    dynamicTagKey: [...added].sort().join(","),
  };
}

/** Bounded FIFO insert for prototype-safe `Map` caches. */
export function boundedMapSet<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries = MAX_POOL_CACHE_ENTRIES,
): void {
  if (maxEntries <= 0) return;
  if (!map.has(key) && map.size >= maxEntries) {
    const oldest = map.keys().next();
    if (!oldest.done) {
      map.delete(oldest.value);
    }
  }
  map.set(key, value);
}

/**
 * Returns true when a concrete starting item has a fractured non-target mod carrying dynamic
 * `addsTags` not already in `baseTags` (so Annul/Chaos cannot clear `hasStartingTagLock`).
 */
export function hasFracturedNonTargetAddsTags(
  baseTags: readonly string[],
  mods: readonly Pick<CraftingMod, "modId" | "addsTags" | "fractured">[],
  targets: readonly TargetSpec[],
): boolean {
  if (mods.length === 0) return false;
  const baseSet = new Set<string>(baseTags);
  const targetModIds = new Set<string>();
  for (const t of targets) {
    for (const id of t.matchingModIds) {
      targetModIds.add(id);
    }
  }
  for (const m of mods) {
    if (!m.fractured || targetModIds.has(m.modId)) continue;
    if (m.addsTags.some((tag) => !baseSet.has(tag))) {
      return true;
    }
  }
  return false;
}

/**
 * Splits a non-target junk-removal transition when `hasStartingTagLock` is active:
 * removing 1 of `junkPoolCount` removable non-target affixes clears the single starting
 * non-target `addsTags` carrier with probability `1 / junkPoolCount` and preserves it
 * with probability `(junkPoolCount - 1) / junkPoolCount`, unless `lockFractured` is true.
 */
export function splitStartingTagLockRemoval<
  S extends { readonly hasStartingTagLock?: boolean | undefined },
>(
  state: S,
  junkPoolCount: number,
  nextWithLockKept: S,
  prob: number,
  lockFractured = false,
): Array<readonly [S, number]> {
  if (state.hasStartingTagLock !== true || lockFractured || junkPoolCount <= 0) {
    return [[nextWithLockKept, prob]];
  }
  const cleared: S = { ...nextWithLockKept, hasStartingTagLock: false };
  if (junkPoolCount <= 1) {
    return [[cleared, prob]];
  }
  const pClear = 1.0 / junkPoolCount;
  return [
    [cleared, prob * pClear],
    [nextWithLockKept, prob * (1.0 - pClear)],
  ];
}
