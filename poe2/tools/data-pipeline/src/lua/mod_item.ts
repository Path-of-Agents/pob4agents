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
 * Reconciles `modsview_weights` normal pools against PoB2 `Data/ModItem.lua`:
 * - Adds normal Prefix/Suffix modifiers whose normalized stat pattern is completely absent
 *   from a slug's `pools.normal` (e.g. PoE2 1.0 `MaximumRage`, `GloryOnKill`, `AftershockChance`,
 *   `LocalIncreasedCriticalStrikeChance`, `MaximumDarkness`, etc.).
 * - Never overwrites or duplicates patterns already present in `pools.normal` (preserving
 *   measured community weights and legacy side-flipped pools until community re-measurement).
 * - Strictly obeys R-10: newly added mods receive `drop_chance: 0` on measured classes (so they
 *   never fabricate probability denominators) and `drop_chance: 1` on unmeasured classes.
 */
export function reconcileModsviewWithModItemLua(
  doc: ModsviewWeightsDoc,
  itemMods: readonly Pob2ItemMod[],
  bases: readonly Pob2BaseItem[],
): ReconcileModsviewResult {
  const slugBaseTagSets = collectCraftableBaseTagSetsBySlug(bases);
  const nextClasses: Record<string, ModsviewClass> = {};
  const updatedSlugs: string[] = [];
  let addedCount = 0;

  for (const slug of Object.keys(doc.classes).sort()) {
    const cls = doc.classes[slug];
    if (cls === undefined) {
      continue;
    }
    const baseTagSets = slugBaseTagSets.get(slug);
    const existingNormal = cls.pools.normal ?? [];
    if (baseTagSets === undefined || baseTagSets.length === 0) {
      nextClasses[slug] = cls;
      continue;
    }

    const existingIds = new Set<string>();
    const existingPatterns = new Set<string>();
    for (const entry of existingNormal) {
      if (entry.mod_id !== null && entry.mod_id.length > 0) {
        existingIds.add(entry.mod_id);
      }
      if (typeof entry.stat_text === "string" && entry.stat_text.length > 0) {
        existingPatterns.add(stripNumbersToPattern(entry.stat_text));
      }
    }

    const additions: ModsviewModEntry[] = [];
    for (const mod of itemMods) {
      if (!isModEligibleForSlugBases(mod, baseTagSets)) {
        continue;
      }
      if (existingIds.has(mod.id)) {
        continue;
      }
      if (existingPatterns.has(stripNumbersToPattern(mod.statText))) {
        continue;
      }
      additions.push({
        mod_id: mod.id,
        name: mod.affix,
        gen_type_id: mod.type === "Prefix" ? 1 : 2,
        level: mod.level,
        stat_text: mod.statText,
        families: mod.group.length > 0 ? [mod.group] : [mod.id],
        tags: [...mod.modTags],
        drop_chance: cls.has_measured_normal_weights ? 0 : 1,
        internal_rank_asc: 1,
        display_tier: 1,
      });
    }

    if (additions.length === 0) {
      nextClasses[slug] = cls;
      continue;
    }

    addedCount += additions.length;
    updatedSlugs.push(slug);
    nextClasses[slug] = {
      ...cls,
      pools: {
        ...cls.pools,
        normal: [...existingNormal, ...additions],
      },
    };
  }

  return {
    doc: {
      ...doc,
      classes: nextClasses,
    },
    addedCount,
    updatedSlugs,
  };
}
