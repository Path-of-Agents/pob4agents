// SPDX-License-Identifier: GPL-3.0-only
import { extractLuaTableBody, splitTopLevelLuaEntries } from "../lua/lua_table.js";

/**
 * PoE2 1.0 non-contiguous class integer IDs aligned with the official GGG 1.0.0
 * passive tree export (`3: Duelist`, `4: Shadow`, plus 0.5.5 classes), used as
 * offline fallback when dynamic `TreeData/<ver>/tree.lua` is unavailable.
 */
export const POE2_FALLBACK_CLASS_NAMES: Readonly<Record<number, string>> = {
  1: "Witch",
  2: "Ranger",
  3: "Duelist",
  4: "Shadow",
  6: "Warrior",
  7: "Sorceress",
  8: "Huntress",
  9: "Mercenary",
  10: "Monk",
  11: "Druid",
} as const;

const LUA_CLASS_HEADER_RE = /(?:\[\s*"name"\s*\]|\bname)\s*=\s*"([^"]+)"/;
const LUA_INT_ID_RE = /(?:\[\s*"integerId"\s*\]|\bintegerId)\s*=\s*(\d+)/;

/**
 * Dynamically parse `integerId -> className` from PoB2 `TreeData/<ver>/tree.lua` text.
 */
export function parseClassesFromTreeLua(luaText: string): Record<number, string> {
  const body = extractLuaTableBody(luaText, "classes", { topLevelReturn: true });
  if (body === null || body.length === 0) {
    return {};
  }
  const out: Record<number, string> = {};
  for (const entry of splitTopLevelLuaEntries(body)) {
    const ascBody = extractLuaTableBody(entry, "ascendancies");
    const head = ascBody !== null ? entry.replace(ascBody, "") : entry;
    const nameMatch = LUA_CLASS_HEADER_RE.exec(head);
    const idMatch = LUA_INT_ID_RE.exec(head);
    if (
      nameMatch !== null &&
      nameMatch[1] !== undefined &&
      idMatch !== null &&
      idMatch[1] !== undefined
    ) {
      out[Number.parseInt(idMatch[1], 10)] = nameMatch[1].trim();
    }
  }
  return out;
}

export function resolvePoe2Classes(dynamicTreeLuaText?: string | null): Record<number, string> {
  if (
    dynamicTreeLuaText !== undefined &&
    dynamicTreeLuaText !== null &&
    dynamicTreeLuaText.length > 0
  ) {
    const parsed = parseClassesFromTreeLua(dynamicTreeLuaText);
    if (Object.keys(parsed).length > 0) {
      return parsed;
    }
  }
  return { ...POE2_FALLBACK_CLASS_NAMES };
}

export function getValidPoe2ClassNames(dynamicTreeLuaText?: string | null): ReadonlySet<string> {
  const dynamic = resolvePoe2Classes(dynamicTreeLuaText);
  const names = new Set<string>();
  for (const name of Object.values(dynamic)) {
    if (name.trim().length > 0) {
      names.add(name.trim().toLowerCase());
    }
  }
  return names;
}

/**
 * Build a prototype-safe `lowercased className -> integerId` map from PoE2 class tables
 * (`POE2_FALLBACK_CLASS_NAMES` by default, or dynamically resolved 1.0+ `tree.lua` classes).
 */
export function buildPoe2ClassNameToIdMap(
  classes: Readonly<Record<number, string>> = POE2_FALLBACK_CLASS_NAMES,
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const [rawId, rawName] of Object.entries(classes)) {
    if (!/^\d+$/.test(rawId)) {
      continue;
    }
    const id = Number.parseInt(rawId, 10);
    const name = rawName.trim().toLowerCase();
    if (Number.isSafeInteger(id) && id >= 0 && name.length > 0 && !out.has(name)) {
      out.set(name, id);
    }
  }
  return out;
}
