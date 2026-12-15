// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import {
  type D2CoreEngineTables,
  type D2CoreGemMeta,
  extractMetadataTail,
  normalizeGemMetadataKey,
} from "./engine_tables.js";
import type { D2CoreItemGrantedSkill } from "./items.js";

export interface D2CoreRenderedGem {
  readonly meta: D2CoreGemMeta;
  readonly level: number;
  readonly quality: number;
}

export interface D2CoreRenderedSkillGroup {
  readonly gems: readonly D2CoreRenderedGem[];
  readonly enabled: boolean;
  readonly set1: boolean;
  readonly set2: boolean;
  readonly set3: boolean;
  readonly source?: string | undefined;
  readonly slot?: string | undefined;
  readonly label?: string | undefined;
}

interface RawSkillSlotEntry {
  readonly slotIdx: number;
  readonly key: string;
  readonly name: string;
  readonly level: number;
  readonly quality: number;
  readonly weaponSet: number;
  readonly fromItem: boolean;
}

function resolveD2CoreGem(
  key: string,
  name: string,
  tables: D2CoreEngineTables,
): D2CoreGemMeta | null {
  if (key.length > 0) {
    const normGame = normalizeGemMetadataKey(key);
    const byGame = tables.gemByGameId.get(normGame);
    if (byGame !== undefined) return byGame;
    const tail = extractMetadataTail(key);
    const byTail = tables.gemByTailLower.get(tail) ?? tables.gemByVariantLower.get(tail);
    if (byTail !== undefined) return byTail;
    // Legacy short key fallback (e.g. "FasterAttackSupport" -> strip trailing "Support")
    if (tail.endsWith("support") && tail.length > 7) {
      const stripped = tail.slice(0, -7);
      const hit =
        tables.gemByVariantLower.get(stripped) ??
        tables.gemByTailLower.get(`supportgem${stripped}`);
      if (hit !== undefined) return hit;
    }
    const asSkillTail = tables.gemByTailLower.get(`skillgem${tail}`);
    if (asSkillTail !== undefined) return asSkillTail;
  }
  if (name.length > 0) {
    const byName = tables.gemByNameLower.get(name.trim().toLowerCase());
    if (byName !== undefined) return byName;
  }
  return null;
}

function parseWeaponSetFlags(weaponSet: number): {
  readonly set1: boolean;
  readonly set2: boolean;
  readonly set3: boolean;
} {
  if (weaponSet === 1) return { set1: true, set2: false, set3: false };
  if (weaponSet === 2) return { set1: false, set2: true, set3: false };
  if (weaponSet === 3) return { set1: false, set2: false, set3: true };
  return { set1: true, set2: true, set3: true };
}

function matchItemGrantedSkillRef(
  gemMeta: D2CoreGemMeta,
  rawKey: string,
  equippedGrantedSkills: readonly D2CoreItemGrantedSkill[],
  usedIndices: Set<number>,
): D2CoreItemGrantedSkill | null {
  const normKey = normalizeGemMetadataKey(rawKey);
  const normName = gemMeta.name.toLowerCase();
  for (let i = 0; i < equippedGrantedSkills.length; i += 1) {
    if (usedIndices.has(i)) continue;
    const ref = equippedGrantedSkills[i];
    if (ref === undefined) continue;
    if (
      normalizeGemMetadataKey(ref.gemId) === normKey ||
      ref.skillId === gemMeta.skillId ||
      ref.name.toLowerCase() === normName ||
      ref.grantName.toLowerCase() === normName
    ) {
      usedIndices.add(i);
      return ref;
    }
  }
  return null;
}

/**
 * Pre-extract item-granted skill levels from a variant's `skill` map so item rendering
 * can emit `Grants Skill: Level <N> <Name>` for PoB2 `CalcSetup.lua`.
 * Prioritizes explicit `fromItem: true` entries, then falls back to `isItemGranted` / `WeaponSkill`
 * entries (some d2core 1.0 builds omit `fromItem` on sceptre/wand granted skills).
 */
export function extractD2CoreFromItemSkillLevels(
  rawSkill: unknown,
  tables: D2CoreEngineTables,
): ReadonlyMap<string, number> {
  const levels = new Map<string, number>();
  if (!isRecord(rawSkill)) return levels;
  const entries = Object.values(rawSkill).filter((v): v is Readonly<Record<string, unknown>> =>
    isRecord(v),
  );
  const ingest = (onlyExplicitFromItem: boolean): void => {
    for (const val of entries) {
      const explicitFromItem = readOptionalBoolean(val, "fromItem") === true;
      if (onlyExplicitFromItem && !explicitFromItem) continue;
      const rawLevel = readOptionalNumber(val, "level");
      if (rawLevel === undefined || !Number.isFinite(rawLevel) || Math.trunc(rawLevel) < 1) {
        continue;
      }
      const key = (readOptionalString(val, "key") ?? readOptionalString(val, "id") ?? "").trim();
      const name = (readOptionalString(val, "name") ?? "").trim();
      const meta = resolveD2CoreGem(key, name, tables);
      if (
        !onlyExplicitFromItem &&
        !explicitFromItem &&
        meta?.isItemGranted !== true &&
        !key.toLowerCase().includes("weaponskill")
      ) {
        continue;
      }
      const level = Math.trunc(rawLevel);
      const register = (k: string): void => {
        if (k.length > 0 && !levels.has(k)) levels.set(k, level);
      };
      register(normalizeGemMetadataKey(key));
      register(name.toLowerCase());
      if (meta !== null) {
        register(normalizeGemMetadataKey(meta.gemId));
        register(meta.skillId.trim().toLowerCase());
        register(meta.name.trim().toLowerCase());
        if (meta.baseTypeName !== undefined) {
          register(meta.baseTypeName.trim().toLowerCase());
        }
      }
    }
  };
  ingest(true);
  ingest(false);
  return levels;
}

/**
 * Convert d2core `variant.skill` (`"<groupIdx>_<slotIdx>"`) + `skillGroupOrder` into PoB2
 * `<Skill>` groups with `weaponSet (0|1|2|3)` and `fromItem: true` item-granted alignment.
 */
export function buildD2CoreSkillGroups(
  rawSkillMap: unknown,
  rawGroupOrder: unknown,
  tables: D2CoreEngineTables,
  equippedGrantedSkills: readonly D2CoreItemGrantedSkill[],
  warnings: Set<string>,
): D2CoreRenderedSkillGroup[] {
  if (!isRecord(rawSkillMap)) return [];

  const buckets = new Map<number, RawSkillSlotEntry[]>();
  for (const [slotKey, val] of Object.entries(rawSkillMap)) {
    const parts = slotKey.split("_");
    if (parts.length !== 2 || !isRecord(val)) continue;
    const grpIdx = Number.parseInt(parts[0] ?? "", 10);
    const slotIdx = Number.parseInt(parts[1] ?? "", 10);
    if (!Number.isInteger(grpIdx) || !Number.isInteger(slotIdx)) continue;
    const key = (readOptionalString(val, "key") ?? "").trim();
    const name = (readOptionalString(val, "name") ?? "").trim();
    if (key.length === 0 && name.length === 0) continue;
    const level = Math.max(1, Math.trunc(readOptionalNumber(val, "level") ?? 1));
    const quality = Math.max(0, Math.trunc(readOptionalNumber(val, "quality") ?? 0));
    const weaponSet = Math.trunc(readOptionalNumber(val, "weaponSet") ?? 0);
    const fromItem = readOptionalBoolean(val, "fromItem") === true;
    const list = buckets.get(grpIdx) ?? [];
    list.push({ slotIdx, key, name, level, quality, weaponSet, fromItem });
    buckets.set(grpIdx, list);
  }

  const orderedGroupIds: number[] = [];
  const seenGroups = new Set<number>();
  if (isUnknownArray(rawGroupOrder)) {
    for (const rawId of rawGroupOrder) {
      if (
        typeof rawId === "number" &&
        Number.isInteger(rawId) &&
        buckets.has(rawId) &&
        !seenGroups.has(rawId)
      ) {
        seenGroups.add(rawId);
        orderedGroupIds.push(rawId);
      }
    }
  }
  const remaining = [...buckets.keys()].filter((id) => !seenGroups.has(id)).sort((a, b) => a - b);
  orderedGroupIds.push(...remaining);

  const groups: D2CoreRenderedSkillGroup[] = [];
  const usedGranted = new Set<number>();

  for (const grpId of orderedGroupIds) {
    const rawSlots = buckets.get(grpId);
    if (rawSlots === undefined || rawSlots.length === 0) continue;
    rawSlots.sort((a, b) => a.slotIdx - b.slotIdx);

    const activeSlot = rawSlots[0];
    if (activeSlot === undefined) continue;
    const wsFlags = parseWeaponSetFlags(activeSlot.weaponSet);

    const resolvedGems: Array<{ readonly slot: RawSkillSlotEntry; readonly meta: D2CoreGemMeta }> =
      [];
    for (const entry of rawSlots) {
      const meta = resolveD2CoreGem(entry.key, entry.name, tables);
      if (meta === null) {
        warnings.add(`Unresolved d2core gem skipped: ${entry.key || entry.name}`);
        continue;
      }
      resolvedGems.push({ slot: entry, meta });
    }
    if (resolvedGems.length === 0) continue;

    const first = resolvedGems[0];
    if (first === undefined) continue;
    if (first.slot.fromItem) {
      const itemMatch = matchItemGrantedSkillRef(
        first.meta,
        first.slot.key,
        equippedGrantedSkills,
        usedGranted,
      );
      if (itemMatch !== null) {
        const supports = resolvedGems.slice(1).map((g) => ({
          meta: g.meta,
          level: g.slot.level,
          quality: g.slot.quality,
        }));
        groups.push({
          enabled: true,
          ...wsFlags,
          source: `Item:${itemMatch.itemId}:${itemMatch.itemName}`,
          slot: itemMatch.slotName,
          gems: [
            {
              meta: first.meta,
              level: itemMatch.level ?? first.slot.level,
              quality: first.slot.quality,
            },
          ],
        });
        if (supports.length > 0) {
          groups.push({
            enabled: true,
            ...wsFlags,
            slot: itemMatch.slotName,
            label: `${first.meta.name} (Supports)`,
            gems: supports,
          });
        }
        continue;
      }
    }

    groups.push({
      enabled: true,
      ...wsFlags,
      gems: resolvedGems.map((g) => ({
        meta: g.meta,
        level: g.slot.level,
        quality: g.slot.quality,
      })),
    });
  }

  return groups;
}
