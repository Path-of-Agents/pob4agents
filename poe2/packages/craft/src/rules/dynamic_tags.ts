// SPDX-License-Identifier: GPL-3.0-only
/**
 * Shared dynamic tag resolution (`addsTags` elemental spell locks), PoB2 `ModItem.lua`-verified
 * tag eligibility checks, and bounded prototype-safe cache helpers shared by `pool/`, `ssp_v2/`,
 * and `mdp/`. Pure isomorphic module (0 node:* imports).
 */

import type { AffixSide, CraftingMod, ModEntry, TargetSpec } from "../types.js";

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

export interface StartingTagLockContext {
  readonly extraTags: readonly string[];
  readonly carrierCount: number;
  readonly lockFractured: boolean;
  readonly fracturedNonTargetSide: AffixSide | null;
  readonly isDesecrated: boolean;
  /**
   * Affix side holding the sole non-fractured non-target `addsTags` carrier when
   * `carrierCount === 1 && !lockFractured`; `null` when `lockFractured` or `carrierCount !== 1`.
   */
  readonly carrierSide?: AffixSide | null | undefined;
}

export const EMPTY_STARTING_TAG_LOCK_CONTEXT: StartingTagLockContext = {
  extraTags: [],
  carrierCount: 0,
  lockFractured: false,
  fracturedNonTargetSide: null,
  isDesecrated: false,
  carrierSide: null,
};

export interface RemovableJunkCounts {
  readonly remJunkP: number;
  readonly remJunkS: number;
  readonly remJunkTot: number;
  readonly fracJunkP: number;
  readonly fracJunkS: number;
}

/**
 * Extracts full starting non-target `addsTags` lock metadata from a concrete starting item:
 * extra tags beyond `baseTags`, number of non-target carrier mods, whether a carrier is
 * fractured (and which side it occupies), and whether a single carrier is the Desecrated mod.
 */
export function extractStartingTagLockContext(
  baseTags: readonly string[],
  mods: readonly Pick<
    CraftingMod,
    "modId" | "affixSide" | "addsTags" | "fractured" | "isDesecrated"
  >[],
  targets: readonly TargetSpec[],
): StartingTagLockContext {
  if (mods.length === 0) return EMPTY_STARTING_TAG_LOCK_CONTEXT;
  const baseSet = new Set<string>(baseTags);
  const targetModIds = new Set<string>();
  for (const t of targets) {
    for (const id of t.matchingModIds) {
      targetModIds.add(id);
    }
  }
  const extra = new Set<string>();
  let carrierCount = 0;
  let lockFractured = false;
  let fracturedNonTargetSide: AffixSide | null = null;
  let singleCarrierSide: AffixSide | null = null;
  let desecratedCarrierCount = 0;

  for (const m of mods) {
    if (targetModIds.has(m.modId)) continue;
    let carriesExtra = false;
    for (const tag of m.addsTags) {
      if (!baseSet.has(tag)) {
        extra.add(tag);
        carriesExtra = true;
      }
    }
    if (!carriesExtra) continue;
    carrierCount += 1;
    if (m.affixSide === "prefix" || m.affixSide === "suffix") {
      singleCarrierSide = carrierCount === 1 ? m.affixSide : null;
    } else {
      singleCarrierSide = null;
    }
    if (m.fractured) {
      lockFractured = true;
      if (m.affixSide === "prefix" || m.affixSide === "suffix") {
        fracturedNonTargetSide = m.affixSide;
      }
    }
    if (m.isDesecrated) {
      desecratedCarrierCount += 1;
    }
  }
  if (extra.size === 0) return EMPTY_STARTING_TAG_LOCK_CONTEXT;
  return {
    extraTags: [...extra].sort(),
    carrierCount,
    lockFractured,
    fracturedNonTargetSide,
    isDesecrated: carrierCount === 1 && desecratedCarrierCount === 1,
    carrierSide: !lockFractured && carrierCount === 1 ? singleCarrierSide : null,
  };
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
 * Excludes a fractured non-target tag-lock carrier from removable junk counts and side
 * denominators while `hasStartingTagLock` is active (restarting clears `hasStartingTagLock`,
 * automatically restoring full removable counts).
 */
export function computeRemovableJunkCounts(
  hasStartingTagLock: boolean | undefined,
  rawJunkP: number,
  rawJunkS: number,
  ctx: StartingTagLockContext,
): RemovableJunkCounts {
  const activeFracSide =
    hasStartingTagLock === true && ctx.lockFractured ? ctx.fracturedNonTargetSide : null;
  const fracJunkP = activeFracSide === "prefix" && rawJunkP > 0 ? 1 : 0;
  const fracJunkS = activeFracSide === "suffix" && rawJunkS > 0 ? 1 : 0;
  const remJunkP = Math.max(0, rawJunkP - fracJunkP);
  const remJunkS = Math.max(0, rawJunkS - fracJunkS);
  return {
    remJunkP,
    remJunkS,
    remJunkTot: remJunkP + remJunkS,
    fracJunkP,
    fracJunkS,
  };
}

/**
 * Splits a non-target junk-removal transition when `hasStartingTagLock` is active:
 * - If `lockFractured` is true, removing 1 removable junk mod never clears the lock.
 * - If `carrierCount >= 2`, removing 1 junk mod cannot clear all carriers at once while
 *   `remainingJunk > 0` (`cleared = 0`); it clears only when the final removable junk mod
 *   is removed (`remainingJunk === 0`).
 * - Otherwise (`carrierCount <= 1`), removing 1 of `junkPoolCount` removable junk mods clears
 *   the single carrier with probability `1 / junkPoolCount`.
 */
export function splitStartingTagLockRemoval<
  S extends { readonly hasStartingTagLock?: boolean | undefined },
>(
  state: S,
  junkPoolCount: number,
  nextWithLockKept: S,
  prob: number,
  lockCtx: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
): Array<readonly [S, number]> {
  if (state.hasStartingTagLock !== true || lockCtx.lockFractured || junkPoolCount <= 0) {
    return [[nextWithLockKept, prob]];
  }
  const remainingJunk = junkPoolCount - 1;
  const cleared: S = { ...nextWithLockKept, hasStartingTagLock: false };
  if (lockCtx.carrierCount >= 2) {
    return remainingJunk <= 0 ? [[cleared, prob]] : [[nextWithLockKept, prob]];
  }
  if (remainingJunk <= 0) {
    return [[cleared, prob]];
  }
  const pClear = 1.0 / junkPoolCount;
  return [
    [cleared, prob * pClear],
    [nextWithLockKept, prob * (1.0 - pClear)],
  ];
}

/**
 * Side-conditioned non-target junk-removal tag-lock splitter:
 * - When `lockFractured` is true or `carrierCount >= 2`, removing 1 junk mod never clears the lock
 *   (except defensive clear when `totalJunkCount <= 1` and unfractured).
 * - When `carrierCount === 1` and `lockCtx.carrierSide` is known (`"prefix" | "suffix"`):
 *   - Removing junk on the OPPOSITE side (`removedSide !== carrierSide`) clears with prob `0`.
 *   - Removing junk on `carrierSide` clears with exact prob `1 / junkOnRemovedSide`.
 * - Falls back to global `splitStartingTagLockRemoval` only if a synthetic context omits `carrierSide`.
 */
export function splitSideScopedTagLockRemoval<
  S extends { readonly hasStartingTagLock?: boolean | undefined },
>(
  state: S,
  removedSide: AffixSide,
  junkOnRemovedSide: number,
  totalJunkCount: number,
  nextWithLockKept: S,
  prob: number,
  lockCtx: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
): Array<readonly [S, number]> {
  if (state.hasStartingTagLock !== true || lockCtx.lockFractured || junkOnRemovedSide <= 0) {
    return [[nextWithLockKept, prob]];
  }
  const remainingTotalJunk = totalJunkCount - 1;
  const cleared: S = { ...nextWithLockKept, hasStartingTagLock: false };
  if (lockCtx.carrierCount >= 2) {
    return remainingTotalJunk <= 0 ? [[cleared, prob]] : [[nextWithLockKept, prob]];
  }
  const knownSide = lockCtx.carrierSide;
  if (knownSide === "prefix" || knownSide === "suffix") {
    if (knownSide !== removedSide) {
      return remainingTotalJunk <= 0 ? [[cleared, prob]] : [[nextWithLockKept, prob]];
    }
    if (junkOnRemovedSide <= 1) {
      return [[cleared, prob]];
    }
    const pClear = 1.0 / junkOnRemovedSide;
    return [
      [cleared, prob * pClear],
      [nextWithLockKept, prob * (1.0 - pClear)],
    ];
  }
  return splitStartingTagLockRemoval(state, totalJunkCount, nextWithLockKept, prob, lockCtx);
}

/**
 * Side-conditioned coupled desecrated-junk + starting-tag-lock removal splitter for `ssp_v2` & `mdp`:
 * - When `isDesecrated && carrierCount === 1`, both flags belong to the exact same affix so they
 *   clear strictly in lockstep on `removedSide === st.desecratedJunkSide` (prob `1 / junkOnRemovedSide`)
 *   and never clear when removing junk on the opposite side.
 * - When `!isDesecrated && carrierCount === 1` and a separate desecrated junk exists, each affix is
 *   conditioned on its own side (`st.desecratedJunkSide` vs `lockCtx.carrierSide`), preventing both
 *   impossible cross-side clears and impossible single-removal clears of two distinct affixes.
 */
export function splitDesecratedTagLockRemoval<
  S extends {
    readonly hasDesecrated: boolean;
    readonly desecratedJunkSide?: AffixSide | null | undefined;
    readonly hasStartingTagLock?: boolean | undefined;
  },
>(
  st: S,
  removedSide: AffixSide,
  junkOnRemovedSide: number,
  nextBase: S,
  prob: number,
  totalJunkCount: number,
  lockCtx: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
): Array<readonly [S, number]> {
  const lockActive = st.hasStartingTagLock === true && !lockCtx.lockFractured;
  // Defensive invariant (PoE2 1.0 forbids fractured Desecrated mods): never remove a fractured
  // desecrated carrier if synthetic caller data marks both flags true.
  const desProtectedByFracture =
    st.hasStartingTagLock === true && lockCtx.lockFractured && lockCtx.isDesecrated;
  const desOnRemovedSide =
    !desProtectedByFracture &&
    st.hasDesecrated &&
    st.desecratedJunkSide === removedSide &&
    junkOnRemovedSide > 0;

  if (lockActive && lockCtx.isDesecrated && lockCtx.carrierCount === 1 && st.hasDesecrated) {
    if (!desOnRemovedSide) {
      return [[nextBase, prob]];
    }
    const pClear = 1.0 / junkOnRemovedSide;
    const bothCleared: S = {
      ...nextBase,
      hasDesecrated: false,
      desecratedJunkSide: null,
      hasStartingTagLock: false,
    };
    if (junkOnRemovedSide <= 1) {
      return [[bothCleared, prob]];
    }
    return [
      [bothCleared, prob * pClear],
      [nextBase, prob * (1.0 - pClear)],
    ];
  }

  if (
    lockActive &&
    !lockCtx.isDesecrated &&
    lockCtx.carrierCount === 1 &&
    st.hasDesecrated &&
    (st.desecratedJunkSide === "prefix" || st.desecratedJunkSide === "suffix")
  ) {
    const knownSide = lockCtx.carrierSide;
    if (knownSide === "prefix" || knownSide === "suffix") {
      const carrierOnRemovedSide = knownSide === removedSide;
      if (!desOnRemovedSide && !carrierOnRemovedSide) {
        return [[nextBase, prob]];
      }
      if (!desOnRemovedSide && carrierOnRemovedSide) {
        return splitSideScopedTagLockRemoval(
          st,
          removedSide,
          junkOnRemovedSide,
          totalJunkCount,
          nextBase,
          prob,
          lockCtx,
        );
      }
      const pDes = 1.0 / junkOnRemovedSide;
      const desCleared: S = {
        ...nextBase,
        hasDesecrated: false,
        desecratedJunkSide: null,
        ...(totalJunkCount <= 1 ? { hasStartingTagLock: false } : {}),
      };
      if (!carrierOnRemovedSide) {
        if (junkOnRemovedSide <= 1) return [[desCleared, prob]];
        return [
          [desCleared, prob * pDes],
          [nextBase, prob * (1.0 - pDes)],
        ];
      }
      // Both distinct affixes (desecrated junk & non-desecrated carrier) sit on `removedSide`:
      // removing 1 affix on `removedSide` can clear at most one of them (mutually exclusive).
      if (junkOnRemovedSide <= 1) {
        return [[desCleared, prob]];
      }
      const lockCleared: S = { ...nextBase, hasStartingTagLock: false };
      const out: Array<readonly [S, number]> = [
        [desCleared, prob * pDes],
        [lockCleared, prob * pDes],
      ];
      if (junkOnRemovedSide > 2) {
        out.push([nextBase, prob * ((junkOnRemovedSide - 2) / junkOnRemovedSide)]);
      }
      return out;
    }

    const nonDesJunk = Math.max(0, totalJunkCount - 1);
    if (!desOnRemovedSide) {
      return splitStartingTagLockRemoval(st, Math.max(1, nonDesJunk), nextBase, prob, lockCtx);
    }
    const pDes = 1.0 / junkOnRemovedSide;
    const desCleared: S = {
      ...nextBase,
      hasDesecrated: false,
      desecratedJunkSide: null,
      ...(totalJunkCount <= 1 ? { hasStartingTagLock: false } : {}),
    };
    const out: Array<readonly [S, number]> = [[desCleared, prob * pDes]];
    if (junkOnRemovedSide > 1) {
      for (const b of splitStartingTagLockRemoval(
        st,
        Math.max(1, nonDesJunk),
        nextBase,
        prob * (1.0 - pDes),
        lockCtx,
      )) {
        out.push(b);
      }
    }
    return out;
  }

  const desBranches: Array<readonly [S, number]> = [];
  if (!desOnRemovedSide) {
    desBranches.push([nextBase, prob]);
  } else {
    const pClear = 1.0 / junkOnRemovedSide;
    desBranches.push([
      { ...nextBase, hasDesecrated: false, desecratedJunkSide: null },
      prob * pClear,
    ]);
    if (junkOnRemovedSide > 1) {
      desBranches.push([nextBase, prob * (1.0 - pClear)]);
    }
  }
  if (!lockActive || totalJunkCount <= 0) {
    return desBranches;
  }
  const out: Array<readonly [S, number]> = [];
  for (const [bSt, bProb] of desBranches) {
    for (const split of splitSideScopedTagLockRemoval(
      st,
      removedSide,
      junkOnRemovedSide,
      totalJunkCount,
      bSt,
      bProb,
      lockCtx,
    )) {
      out.push(split);
    }
  }
  return out;
}

/**
 * Deterministic `Omen of Light` desecrated-junk removal update for `hasStartingTagLock`:
 * synchronously clears the lock iff the single carrier IS the desecrated mod (or no removable
 * junk remains and the carrier is unfractured).
 */
export function splitOmenOfLightTagLockRemoval<
  S extends { readonly hasStartingTagLock?: boolean | undefined },
>(
  st: S,
  remainingJunkAfterRemoval: number,
  cleanedDesecratedState: S,
  lockCtx: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
): Array<readonly [S, number]> {
  if (st.hasStartingTagLock === true && lockCtx.lockFractured && lockCtx.isDesecrated) {
    return [];
  }
  if (st.hasStartingTagLock !== true || lockCtx.lockFractured) {
    return [[cleanedDesecratedState, 1.0]];
  }
  if ((lockCtx.isDesecrated && lockCtx.carrierCount === 1) || remainingJunkAfterRemoval <= 0) {
    return [[{ ...cleanedDesecratedState, hasStartingTagLock: false }, 1.0]];
  }
  return [[cleanedDesecratedState, 1.0]];
}
