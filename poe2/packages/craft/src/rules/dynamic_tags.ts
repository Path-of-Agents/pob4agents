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
 * Exact PoB2 1.0 `ModItem.lua` non-caster-tagged mod families whose `weightKey` assigns weight 0
 * to `no_<el>_spell_mods` on caster weapons (Wands/Staves).
 *
 * Verified against `PoE2/Data/ModItem.lua`:
 * - Ailment suffixes (`IgniteChanceIncrease`, `FreezeDamageIncrease`, `ShockChanceIncrease`) carry
 *   `modTags = ["elemental", "<el>", "ailment"]` (without `"caster"` or `"Spell"` text), yet have
 *   `weightKey = { "no_<el>_spell_mods", "wand", "staff", "default" }`, `weightVal = { 0, 1, 1, 0 }`.
 * - Utility suffixes (`WitheredEffect`, `IncreasedDecay`, `AdditionalPowerChargeChance`) likewise
 *   carry `no_chaos_spell_mods = 0` / `no_physical_spell_mods = 0` without `"caster"` or `"Spell"`.
 * - Legacy/Focus elemental damage prefixes (`*DamageWeaponPrefix`) carry `no_<el>_spell_mods = 0`.
 * - Conversely, `SpellDamageGainedAs{Fire,Cold,Lightning}` and `ElementalExposureEffect` do NOT
 *   have `no_*_spell_mods` in `ModItem.lua` and intentionally remain eligible.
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
  readonly familyId?: string | undefined;
  readonly families?: readonly string[] | undefined;
};

export function isModTagEligible(
  mod: TagEligibleModInput,
  effectiveTags: ReadonlySet<string>,
): boolean {
  if (mod.familyId !== undefined) {
    const blockTag = FAMILY_SPELL_LOCK_BLOCK_TAG.get(mod.familyId);
    if (blockTag !== undefined && effectiveTags.has(blockTag)) {
      return false;
    }
  }
  if (mod.families !== undefined) {
    for (const fam of mod.families) {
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
