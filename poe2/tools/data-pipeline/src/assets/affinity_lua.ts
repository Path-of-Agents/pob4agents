// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isLuaTable, luaString, parseLuaReturnTable } from "../lua/lua_reader.js";
import { parseWithSchema } from "../schemas.js";
import {
  AFFINITY_CATALOG_FILE,
  type PipelineAffinityCatalog,
  PipelineAffinityCatalogSchema,
} from "./affinity_catalog.js";
import {
  AffinityTagSchema,
  deriveAffinityConflictFlags,
  type PipelineAffinityTag,
} from "./affinity_parser.js";

export interface ParsedLuaAffinityEntry {
  readonly nameKey: string;
  readonly tag: PipelineAffinityTag;
  readonly effects: readonly string[];
}

export interface AffinityLuaDriftItem {
  readonly nameEn: string;
  readonly kind:
    | "missing_in_lua"
    | "extra_in_lua"
    | "tag_mismatch"
    | "threshold_count_mismatch"
    | "effect_text_mismatch";
  readonly thresholdIndex?: number | undefined;
  readonly catalogValue: string;
  readonly luaValue: string;
}

export interface AffinityLuaCrossCheckResult {
  readonly ok: boolean;
  readonly luaPath: string;
  readonly luaEntryCount: number;
  readonly catalogEntryCount: number;
  readonly blankLuaSlotCount: number;
  readonly drifts: readonly AffinityLuaDriftItem[];
}

export interface ReconcileAffinityLuaResult {
  readonly catalog: PipelineAffinityCatalog;
  readonly updatedEffectsCount: number;
  readonly updatedTagsCount: number;
  readonly skippedBlankLuaCount: number;
}

const LUA_TAG_TO_CATALOG_TAG: ReadonlyMap<string, PipelineAffinityTag> = new Map([
  ["ailment", "Ailment"],
  ["armour", "Armour"],
  ["attack", "Attack"],
  ["aura", "Aura"],
  ["caster", "Caster"],
  ["chaos", "Chaos"],
  ["cold", "Cold"],
  ["critical", "Critical"],
  ["curse", "Curse"],
  ["energy_shield", "Energy Shield"],
  ["evasion", "Evasion"],
  ["fire", "Fire"],
  ["life", "Life"],
  ["lightning", "Lightning"],
  ["mana", "Mana"],
  ["minion", "Minion"],
  ["physical", "Physical"],
  ["resistance", "Resistance"],
  ["speed", "Speed"],
]);

function normalizeLuaAffinityTag(rawTag: string, entryKey: string): PipelineAffinityTag {
  const mapped = LUA_TAG_TO_CATALOG_TAG.get(rawTag.trim().toLowerCase());
  if (mapped !== undefined) {
    return mapped;
  }
  const titled = rawTag
    .trim()
    .split(/[_\s]+/)
    .filter((p) => p.length > 0)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(" ");
  return parseWithSchema(AffinityTagSchema, titled, `Affinities.lua[${entryKey}].tag`);
}

/**
 * Parse PoB2 `v0.27.0+` `Data/Affinities.lua` (`return { ["greater aegis affinity"] = { "eff1", ..., ["tag"] = "energy_shield" } }`).
 * Preserves positional empty strings `""` so threshold indices stay 1:1 aligned with `minItems`.
 */
export function parseAffinitiesLua(source: string): ReadonlyMap<string, ParsedLuaAffinityEntry> {
  const root = parseLuaReturnTable(source);
  const out = new Map<string, ParsedLuaAffinityEntry>();

  for (const [rawKey, rawVal] of Object.entries(root.entries)) {
    if (!isLuaTable(rawVal)) {
      continue;
    }
    const nameKey = rawKey.trim().toLowerCase();
    if (nameKey.length === 0) {
      continue;
    }
    const rawTag = luaString(rawVal.entries.tag) ?? "";
    if (rawTag.length === 0) {
      throw new Error(`Affinities.lua entry '${rawKey}' is missing ["tag"]`);
    }
    const tag = normalizeLuaAffinityTag(rawTag, rawKey);
    const effects: string[] = [];
    for (const item of rawVal.array) {
      if (typeof item === "string") {
        effects.push(item.replace(/\s+/g, " ").trim());
      }
    }
    if (effects.length === 0) {
      throw new Error(`Affinities.lua entry '${rawKey}' has 0 threshold effects`);
    }
    out.set(nameKey, { nameKey, tag, effects });
  }

  return out;
}

/**
 * Locate `<engineDir>/[PoE2/]Data/Affinities.lua` from explicit path or env vars (`POB2_ENGINE_DIR` / `POB2_ROOT`).
 * Returns `null` cleanly when no local PoB2 `v0.27.0+` engine is available (safe offline CI skip).
 */
export function resolveAffinitiesLuaPath(
  explicitPath?: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string | null {
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    const abs = path.resolve(explicitPath.trim());
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
  }
  const roots = [env.POB2_ENGINE_DIR, env.POB2_ROOT];
  for (const raw of roots) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length === 0) {
      continue;
    }
    const candidates = [
      path.join(trimmed, "PoE2", "Data", "Affinities.lua"),
      path.join(trimmed, "Data", "Affinities.lua"),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return cand;
      }
    }
  }
  return null;
}

/**
 * Cross-check `affinity_catalog.json.gz` against PoB2 `v0.27.0+` `Data/Affinities.lua`.
 * Blank positional strings `""` in upstream `Affinities.lua` are counted as `blankLuaSlotCount`
 * and do not trigger false drift violations against populated catalog effects.
 */
export function crossCheckAffinityCatalogWithLua(
  catalog: PipelineAffinityCatalog,
  luaPath: string,
): AffinityLuaCrossCheckResult {
  const luaMap = parseAffinitiesLua(fs.readFileSync(luaPath, "utf8"));
  const drifts: AffinityLuaDriftItem[] = [];
  const seenKeys = new Set<string>();
  let blankLuaSlotCount = 0;

  for (const entry of catalog.entries) {
    const key = entry.nameEn.trim().toLowerCase();
    seenKeys.add(key);
    const luaEntry = luaMap.get(key);
    if (luaEntry === undefined) {
      drifts.push({
        nameEn: entry.nameEn,
        kind: "missing_in_lua",
        catalogValue: entry.nameEn,
        luaValue: "<missing>",
      });
      continue;
    }
    if (!entry.requiredTags.includes(luaEntry.tag)) {
      drifts.push({
        nameEn: entry.nameEn,
        kind: "tag_mismatch",
        catalogValue: entry.requiredTags.join(","),
        luaValue: luaEntry.tag,
      });
    }
    if (entry.thresholds.length !== luaEntry.effects.length) {
      drifts.push({
        nameEn: entry.nameEn,
        kind: "threshold_count_mismatch",
        catalogValue: String(entry.thresholds.length),
        luaValue: String(luaEntry.effects.length),
      });
      continue;
    }
    for (let i = 0; i < entry.thresholds.length; i += 1) {
      const catEffect = entry.thresholds[i]?.effectEn ?? "";
      const luaEffect = luaEntry.effects[i] ?? "";
      if (luaEffect.length === 0) {
        blankLuaSlotCount += 1;
        continue;
      }
      if (catEffect !== luaEffect) {
        drifts.push({
          nameEn: entry.nameEn,
          kind: "effect_text_mismatch",
          thresholdIndex: i + 1,
          catalogValue: catEffect,
          luaValue: luaEffect,
        });
      }
    }
  }

  for (const luaKey of [...luaMap.keys()].sort()) {
    if (!seenKeys.has(luaKey)) {
      drifts.push({
        nameEn: luaKey,
        kind: "extra_in_lua",
        catalogValue: "<missing>",
        luaValue: luaKey,
      });
    }
  }

  return {
    ok: drifts.length === 0,
    luaPath,
    luaEntryCount: luaMap.size,
    catalogEntryCount: catalog.entries.length,
    blankLuaSlotCount,
    drifts,
  };
}

/**
 * Reconcile an existing `PipelineAffinityCatalog` with PoB2 `v0.27.0+` `Data/Affinities.lua`:
 * updates non-empty `effectEn` and `requiredTags` to match engine Lua truth while preserving
 * existing non-empty `effectEn` wherever upstream `Affinities.lua` emits `""`.
 */
export function reconcileAffinityCatalogWithLua(
  catalog: PipelineAffinityCatalog,
  luaSource: string,
): ReconcileAffinityLuaResult {
  const luaMap = parseAffinitiesLua(luaSource);
  let updatedEffectsCount = 0;
  let updatedTagsCount = 0;
  let skippedBlankLuaCount = 0;

  const nextEntries = catalog.entries.map((entry) => {
    const luaEntry = luaMap.get(entry.nameEn.trim().toLowerCase());
    if (luaEntry === undefined || luaEntry.effects.length !== entry.thresholds.length) {
      return entry;
    }
    let nextTags = entry.requiredTags;
    if (!entry.requiredTags.includes(luaEntry.tag)) {
      nextTags = [luaEntry.tag];
      updatedTagsCount += 1;
    }
    const nextThresholds = entry.thresholds.map((thr, idx) => {
      const luaEffect = luaEntry.effects[idx] ?? "";
      if (luaEffect.length === 0) {
        skippedBlankLuaCount += 1;
        return thr;
      }
      if (thr.effectEn !== luaEffect) {
        updatedEffectsCount += 1;
        return { ...thr, effectEn: luaEffect };
      }
      return thr;
    });
    const primaryTag = nextTags[0] ?? luaEntry.tag;
    return {
      ...entry,
      requiredTags: nextTags,
      thresholds: nextThresholds,
      conflictFlags: deriveAffinityConflictFlags(primaryTag, nextThresholds),
    };
  });

  const validated = parseWithSchema(
    PipelineAffinityCatalogSchema,
    { ...catalog, entries: nextEntries },
    AFFINITY_CATALOG_FILE,
  );
  return {
    catalog: validated,
    updatedEffectsCount,
    updatedTagsCount,
    skippedBlankLuaCount,
  };
}
