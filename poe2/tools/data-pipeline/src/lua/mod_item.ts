// SPDX-License-Identifier: GPL-3.0-only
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

const NUMBER_RE = /[+-]?\d+(?:\.\d+)?/g;
const MULTI_WS_RE = /\s+/g;

function replaceParenRanges(text: string): string {
  if (!text.includes("(")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("(", cursor);
    if (open === -1) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf(")", open + 1);
    if (close === -1) {
      out += text.slice(cursor);
      break;
    }
    const start =
      open > cursor && (text.charAt(open - 1) === "+" || text.charAt(open - 1) === "-")
        ? open - 1
        : open;
    out += text.slice(cursor, start);
    out += "#";
    cursor = close + 1;
  }
  return out;
}

/** Matches `@pob4agents/craft`'s `stripNumbersToPattern` without violating package DAG boundaries. */
export function normalizeModStatPattern(text: string): string {
  return replaceParenRanges(text)
    .replace(NUMBER_RE, "#")
    .replace(MULTI_WS_RE, " ")
    .trim()
    .toLowerCase();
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
 * Derives canonical item tag sets per `baseSlug` from PoB2 `Data/Bases/*.lua` entries.
 * Excludes special non-craftable bases (`demigods`, `not_for_sale`) and keeps modal tags
 * (>= 50% prevalence within the slug) plus `"default"`.
 */
export function deriveSlugTagsFromBases(
  bases: readonly Pob2BaseItem[],
): Map<string, ReadonlySet<string>> {
  const bySlug = new Map<string, Pob2BaseItem[]>();
  for (const base of bases) {
    if (base.tags.includes("demigods") || base.tags.includes("not_for_sale")) {
      continue;
    }
    const list = bySlug.get(base.baseSlug);
    if (list !== undefined) {
      list.push(base);
    } else {
      bySlug.set(base.baseSlug, [base]);
    }
  }

  const out = new Map<string, ReadonlySet<string>>();
  for (const [slug, list] of bySlug.entries()) {
    const counts = new Map<string, number>();
    for (const base of list) {
      for (const tag of base.tags) {
        if (!isExcludedBaseTag(tag)) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
    }
    const threshold = Math.ceil(list.length / 2);
    const canonical = new Set<string>(["default"]);
    for (const [tag, count] of counts.entries()) {
      if (count >= threshold) {
        canonical.add(tag);
      }
    }
    out.set(slug, canonical);
  }
  return out;
}

/** Evaluates PoE first-match-wins `weightKey` / `weightVal` lookup against a base's tag set. */
export function evaluateModItemWeight(
  mod: Pick<Pob2ItemMod, "weightKey" | "weightVal">,
  slugTags: ReadonlySet<string>,
): number {
  const len = Math.min(mod.weightKey.length, mod.weightVal.length);
  for (let i = 0; i < len; i += 1) {
    const key = mod.weightKey[i];
    if (key !== undefined && slugTags.has(key)) {
      return mod.weightVal[i] ?? 0;
    }
  }
  return 0;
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
  const slugTagMap = deriveSlugTagsFromBases(bases);
  const nextClasses: Record<string, ModsviewClass> = {};
  const updatedSlugs: string[] = [];
  let addedCount = 0;

  for (const slug of Object.keys(doc.classes).sort()) {
    const cls = doc.classes[slug];
    if (cls === undefined) {
      continue;
    }
    const slugTags = slugTagMap.get(slug);
    const existingNormal = cls.pools.normal ?? [];
    if (slugTags === undefined) {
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
        existingPatterns.add(normalizeModStatPattern(entry.stat_text));
      }
    }

    const additions: ModsviewModEntry[] = [];
    for (const mod of itemMods) {
      if (evaluateModItemWeight(mod, slugTags) <= 0) {
        continue;
      }
      if (existingIds.has(mod.id)) {
        continue;
      }
      if (existingPatterns.has(normalizeModStatPattern(mod.statText))) {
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
