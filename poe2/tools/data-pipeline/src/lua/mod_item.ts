// SPDX-License-Identifier: GPL-3.0-only
import { stripNumbersToPattern } from "@pob4agents/core";
import type { ModsviewClass, ModsviewModEntry, ModsviewWeightsDoc } from "../common/schemas.js";
import type { Pob2BaseItem } from "../schemas.js";
import {
  isLuaTable,
  luaNumber,
  luaString,
  luaStringArray,
  parseLuaReturnTable,
} from "./lua_reader.js";

export interface Pob2ItemMod {
  readonly id: string;
  readonly type: "Prefix" | "Suffix";
  readonly affix: string;
  readonly statText: string;
  readonly level: number;
  readonly group: string;
  readonly weightKey: readonly string[];
  readonly weightVal: readonly number[];
  readonly modTags: readonly string[];
}

export interface ReconcileModsviewResult {
  readonly doc: ModsviewWeightsDoc;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly updatedCount: number;
  readonly updatedSlugs: readonly string[];
}

function isExcludedBaseTag(tag: string): boolean {
  return (
    tag === "ezomyte_basetype" ||
    tag.startsWith("genesis_tree_") ||
    tag.startsWith("no_") ||
    tag.endsWith("_implicit_skill")
  );
}

/**
 * Parses normal Prefix/Suffix item modifiers from PoB2 `Data/ModItem.lua`.
 * Entries without stat text or non-Prefix/Suffix types (e.g. Corrupted, Enchant) are skipped.
 */
export function parseModItemLua(source: string): Pob2ItemMod[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2ItemMod[] = [];

  for (const [id, rawVal] of Object.entries(tbl.entries)) {
    if (!isLuaTable(rawVal)) {
      continue;
    }
    const e = rawVal.entries;
    const rawType = luaString(e.type);
    if (rawType !== "Prefix" && rawType !== "Suffix") {
      continue;
    }
    const stats = luaStringArray(rawVal)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (stats.length === 0) {
      continue;
    }
    const weightKey = luaStringArray(e.weightKey);
    const weightVal: number[] = [];
    if (isLuaTable(e.weightVal)) {
      for (const v of e.weightVal.array) {
        if (typeof v === "number" && Number.isFinite(v)) {
          weightVal.push(v);
        }
      }
    }
    if (weightKey.length === 0 || weightVal.length === 0) {
      continue;
    }
    out.push({
      id,
      type: rawType,
      affix: luaString(e.affix) ?? "",
      statText: stats.join("\n"),
      level: Math.max(1, Math.trunc(luaNumber(e.level) ?? 1)),
      group: luaString(e.group) ?? id,
      weightKey,
      weightVal,
      modTags: luaStringArray(e.modTags),
    });
  }

  out.sort(
    (a, b) => a.group.localeCompare(b.group) || a.level - b.level || a.id.localeCompare(b.id),
  );
  return out;
}

/**
 * Collects exact per-base craft tag sets grouped by `baseSlug` from PoB2 `Data/Bases/*.lua`.
 * Excludes non-craftable reward/untradeable bases (`demigods`, `not_for_sale`) and strips
 * non-normal-pool / per-base runtime-lock tags (`genesis_tree_*`, `no_*`, `*_implicit_skill`,
 * `ezomyte_basetype`), while NEVER merging tags across different bases into synthetic tag sets.
 */
export function collectCraftableBaseTagSetsBySlug(
  bases: readonly Pob2BaseItem[],
): Map<string, readonly ReadonlySet<string>[]> {
  const out = new Map<string, ReadonlySet<string>[]>();
  for (const base of bases) {
    if (base.tags.includes("demigods") || base.tags.includes("not_for_sale")) {
      continue;
    }
    const baseTags = new Set<string>(["default"]);
    for (const tag of base.tags) {
      if (!isExcludedBaseTag(tag)) {
        baseTags.add(tag);
      }
    }
    const list = out.get(base.baseSlug);
    if (list !== undefined) {
      list.push(baseTags);
    } else {
      out.set(base.baseSlug, [baseTags]);
    }
  }
  return out;
}

/** Evaluates PoE first-match-wins `weightKey` / `weightVal` lookup against a base's tag set. */
export function evaluateModItemWeight(
  mod: Pick<Pob2ItemMod, "weightKey" | "weightVal">,
  baseTags: ReadonlySet<string>,
): number {
  const len = Math.min(mod.weightKey.length, mod.weightVal.length);
  for (let i = 0; i < len; i += 1) {
    const key = mod.weightKey[i];
    if (key !== undefined && baseTags.has(key)) {
      return mod.weightVal[i] ?? 0;
    }
  }
  return 0;
}

/**
 * Evaluates a `ModItem.lua` entry against each real craftable base in a slug independently
 * (exact PoB2 `Classes/Item.lua:GetModSpawnWeight` first-match rule per base) and returns true
 * when a strict majority of craftable bases in the slug can roll the mod.
 * Evaluating per real base avoids synthetic tag-set merging bugs (where mutually exclusive or
 * per-base blocking tags get dropped or combined across distinct bases) while still preventing
 * single-base outliers (e.g. untagged Demigod bases or niche sub-bases) from polluting or vetoing
 * the slug-wide pool.
 */
export function isModEligibleForSlugBases(
  mod: Pick<Pob2ItemMod, "weightKey" | "weightVal">,
  baseTagSets: readonly ReadonlySet<string>[],
): boolean {
  if (baseTagSets.length === 0) {
    return false;
  }
  const threshold = Math.floor(baseTagSets.length / 2) + 1;
  let matchingBases = 0;
  for (const baseTags of baseTagSets) {
    if (evaluateModItemWeight(mod, baseTags) > 0) {
      matchingBases += 1;
      if (matchingBases >= threshold) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true when at least one real craftable base in the slug evaluates to positive spawn weight
 * in `ModItem.lua`. Used to retire obsolete normal-pool entries whose weight is 0 across every
 * craftable base without falsely removing legitimate sub-base-exclusive modifiers.
 */
export function hasAnyEligibleSlugBase(
  mod: Pick<Pob2ItemMod, "weightKey" | "weightVal">,
  baseTagSets: readonly ReadonlySet<string>[],
): boolean {
  for (const baseTags of baseTagSets) {
    if (evaluateModItemWeight(mod, baseTags) > 0) {
      return true;
    }
  }
  return false;
}

function makeSidePatternKey(genTypeId: number | null | undefined, statText: string): string {
  const side = genTypeId === 1 ? "P" : genTypeId === 2 ? "S" : String(genTypeId ?? 0);
  return `${side}\0${stripNumbersToPattern(statText)}`;
}

function makeNullModMatchKey(
  genTypeId: number,
  affixName: string,
  level: number,
  statText: string,
): string {
  return `${genTypeId}\0${affixName}\0${level}\0${stripNumbersToPattern(statText)}`;
}

interface ReconcileSlugNormalResult {
  readonly normal: readonly ModsviewModEntry[];
  readonly addedCount: number;
  readonly removedCount: number;
  readonly updatedCount: number;
}

function reconcileSlugNormalPool(
  cls: ModsviewClass,
  itemMods: readonly Pob2ItemMod[],
  modById: ReadonlyMap<string, Pob2ItemMod>,
  baseTagSets: readonly ReadonlySet<string>[],
): ReconcileSlugNormalResult {
  const existingNormal = cls.pools.normal ?? [];
  const eligibleSlugMods: Pob2ItemMod[] = [];
  const eligibleByNullKey = new Map<string, Pob2ItemMod[]>();

  for (const mod of itemMods) {
    if (!isModEligibleForSlugBases(mod, baseTagSets)) {
      continue;
    }
    eligibleSlugMods.push(mod);
    if (mod.affix.length > 0) {
      const modGenTypeId = mod.type === "Prefix" ? 1 : 2;
      const nullKey = makeNullModMatchKey(modGenTypeId, mod.affix, mod.level, mod.statText);
      const bucket = eligibleByNullKey.get(nullKey);
      if (bucket !== undefined) {
        bucket.push(mod);
      } else {
        eligibleByNullKey.set(nullKey, [mod]);
      }
    }
  }

  const existingNonNullIds = new Set<string>();
  for (const entry of existingNormal) {
    if (entry.mod_id !== null && entry.mod_id.length > 0) {
      existingNonNullIds.add(entry.mod_id);
    }
  }

  const keptNormal: ModsviewModEntry[] = [];
  let removedCount = 0;
  let updatedCount = 0;

  for (const entry of existingNormal) {
    if (entry.mod_id !== null && entry.mod_id.length > 0) {
      const luaMod = modById.get(entry.mod_id);
      if (luaMod === undefined) {
        keptNormal.push(entry);
        continue;
      }
      if (!hasAnyEligibleSlugBase(luaMod, baseTagSets)) {
        removedCount += 1;
        continue;
      }
      const luaGenTypeId = luaMod.type === "Prefix" ? 1 : 2;
      if (entry.gen_type_id !== luaGenTypeId) {
        const { weight: _staleWeight, ...rest } = entry;
        keptNormal.push({
          ...rest,
          gen_type_id: luaGenTypeId,
          stat_text: luaMod.statText,
          level: luaMod.level,
          drop_chance: cls.has_measured_normal_weights ? 0 : 1,
        });
        updatedCount += 1;
        continue;
      }
      if (entry.stat_text !== luaMod.statText || entry.level !== luaMod.level) {
        keptNormal.push({
          ...entry,
          stat_text: luaMod.statText,
          level: luaMod.level,
        });
        updatedCount += 1;
        continue;
      }
      keptNormal.push(entry);
      continue;
    }

    const genTypeId = entry.gen_type_id;
    const affixName = entry.name;
    const level = entry.level;
    const statText = entry.stat_text;
    if (
      (genTypeId === 1 || genTypeId === 2) &&
      typeof affixName === "string" &&
      affixName.length > 0 &&
      typeof level === "number" &&
      typeof statText === "string" &&
      statText.length > 0
    ) {
      const nullKey = makeNullModMatchKey(genTypeId, affixName, level, statText);
      const matches = eligibleByNullKey.get(nullKey);
      const uniqueMatch = matches !== undefined && matches.length === 1 ? matches[0] : undefined;
      if (uniqueMatch !== undefined && !existingNonNullIds.has(uniqueMatch.id)) {
        existingNonNullIds.add(uniqueMatch.id);
        keptNormal.push({
          ...entry,
          mod_id: uniqueMatch.id,
          stat_text: uniqueMatch.statText,
          level: uniqueMatch.level,
        });
        updatedCount += 1;
        continue;
      }
    }
    keptNormal.push(entry);
  }

  const keptIds = new Set<string>();
  const keptSidePatterns = new Set<string>();
  for (const entry of keptNormal) {
    if (entry.mod_id !== null && entry.mod_id.length > 0) {
      keptIds.add(entry.mod_id);
    }
    if (typeof entry.stat_text === "string" && entry.stat_text.length > 0) {
      keptSidePatterns.add(makeSidePatternKey(entry.gen_type_id, entry.stat_text));
    }
  }

  const additions: ModsviewModEntry[] = [];
  for (const mod of eligibleSlugMods) {
    if (keptIds.has(mod.id)) {
      continue;
    }
    const modGenTypeId = mod.type === "Prefix" ? 1 : 2;
    if (keptSidePatterns.has(makeSidePatternKey(modGenTypeId, mod.statText))) {
      continue;
    }
    additions.push({
      mod_id: mod.id,
      name: mod.affix,
      gen_type_id: modGenTypeId,
      level: mod.level,
      stat_text: mod.statText,
      families: mod.group.length > 0 ? [mod.group] : [mod.id],
      tags: [...mod.modTags],
      drop_chance: cls.has_measured_normal_weights ? 0 : 1,
      internal_rank_asc: 1,
      display_tier: 1,
    });
  }

  return {
    normal: additions.length > 0 ? [...keptNormal, ...additions] : keptNormal,
    addedCount: additions.length,
    removedCount,
    updatedCount,
  };
}

/**
 * Reconciles `modsview_weights` normal pools against PoB2 `Data/ModItem.lua`:
 * - Retires normal-pool entries whose `mod_id` exists in `ModItem.lua` and evaluates to weight 0
 *   across every craftable base in the slug (leaving non-normal pools, unmapped slugs, sub-base
 *   exclusive mods, and entries absent from `ModItem.lua` untouched).
 * - Refreshes active matched entries' `stat_text` and `level` to `ModItem.lua` truth while
 *   preserving measured community weights when the side is unchanged; resets weight to honest
 *   unmeasured (`0` on measured classes, `1` on unmeasured classes) if the same `mod_id` flipped
 *   between Prefix and Suffix.
 * - Adds eligible normal Prefix/Suffix modifiers whose `(side, strippedPattern)` is absent from
 *   the slug's reconciled `pools.normal`, strictly obeying R-10 (`drop_chance: 0` on measured
 *   classes, `1` on unmeasured classes).
 */
export function reconcileModsviewWithModItemLua(
  doc: ModsviewWeightsDoc,
  itemMods: readonly Pob2ItemMod[],
  bases: readonly Pob2BaseItem[],
): ReconcileModsviewResult {
  const slugBaseTagSets = collectCraftableBaseTagSetsBySlug(bases);
  const modById = new Map<string, Pob2ItemMod>();
  for (const mod of itemMods) {
    modById.set(mod.id, mod);
  }

  const nextClassEntries: Array<readonly [string, ModsviewClass]> = [];
  const updatedSlugs: string[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let updatedCount = 0;

  for (const slug of Object.keys(doc.classes).sort()) {
    const cls = Object.hasOwn(doc.classes, slug) ? doc.classes[slug] : undefined;
    if (cls === undefined) {
      continue;
    }
    const baseTagSets = slugBaseTagSets.get(slug);
    if (baseTagSets === undefined || baseTagSets.length === 0) {
      nextClassEntries.push([slug, cls]);
      continue;
    }

    const res = reconcileSlugNormalPool(cls, itemMods, modById, baseTagSets);
    if (res.addedCount === 0 && res.removedCount === 0 && res.updatedCount === 0) {
      nextClassEntries.push([slug, cls]);
      continue;
    }

    addedCount += res.addedCount;
    removedCount += res.removedCount;
    updatedCount += res.updatedCount;
    updatedSlugs.push(slug);
    nextClassEntries.push([
      slug,
      {
        ...cls,
        pools: {
          ...cls.pools,
          normal: [...res.normal],
        },
      },
    ]);
  }

  return {
    doc: {
      ...doc,
      classes: Object.fromEntries(nextClassEntries),
    },
    addedCount,
    removedCount,
    updatedCount,
    updatedSlugs,
  };
}
