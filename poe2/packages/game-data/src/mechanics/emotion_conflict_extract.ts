// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readStringOr } from "@pob4agents/core";
import type {
  DarknessItemInput,
  DarknessPassiveTextInput,
  DarknessSkillInput,
} from "./emotion_conflict.js";

const TOGGLEABLE_ACTIVE_ITEM_SLOT_RE = /^(?:flask|charm)\b/i;

/**
 * Only Flask and Charm slots honor PoB2's `slot.active` checkbox (`bridge.lua` reports
 * `active: false` on all non-flask/charm equipment & jewel slots).
 */
export function isToggleableActiveItemSlot(slotName: string): boolean {
  return TOGGLEABLE_ACTIVE_ITEM_SLOT_RE.test(slotName.trim());
}

function readRecordArrayField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): readonly Readonly<Record<string, unknown>>[] {
  const val = obj[key];
  if (!isUnknownArray(val)) {
    return [];
  }
  const out: Readonly<Record<string, unknown>>[] = [];
  for (const item of val) {
    if (isRecord(item)) {
      out.push(item);
    }
  }
  return out;
}

function readPositiveIntField(obj: Readonly<Record<string, unknown>>, key: string): number {
  const val = obj[key];
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(Math.trunc(val), 0);
  }
  return 0;
}

/**
 * Extract enabled skill & support identities from PoB2 skill group payloads
 * (`list_skills` / daemon `skills` response). Shared across `analyzer` and `pob2-cli`.
 */
export function extractDarknessSkillsFromGroups(
  groups: readonly Readonly<Record<string, unknown>>[],
): DarknessSkillInput[] {
  const out: DarknessSkillInput[] = [];
  for (const grp of groups) {
    if (grp.enabled === false) {
      continue;
    }
    const g1 = readRecordArrayField(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArrayField(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const gemId = readStringOr(gem, "gemId").trim();
      if (name.length > 0 || skillId.length > 0 || gemId.length > 0) {
        out.push({
          ...(name.length > 0 ? { name } : {}),
          ...(skillId.length > 0 ? { skillId } : {}),
          ...(gemId.length > 0 ? { gemId } : {}),
          isSupport: gem.support === true,
        });
      }
    }
  }
  return out;
}

/**
 * Extract integer allocated node IDs from a PoB2 `get_tree_state` / daemon `tree` payload.
 */
export function extractAllocatedNodeIdsFromTree(
  treePayload: Readonly<Record<string, unknown>> | undefined,
): number[] {
  if (treePayload === undefined || !isUnknownArray(treePayload.allocatedNodes)) {
    return [];
  }
  const out: number[] = [];
  for (const raw of treePayload.allocatedNodes) {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      out.push(Math.trunc(raw));
    }
  }
  return out;
}

/**
 * Extract allocated passive node names/stats from a PoB2 tree payload and optional `agent_probe_build` payload.
 */
export function extractAllocatedPassiveTextsFromTree(
  treePayload: Readonly<Record<string, unknown>> | undefined,
  probe?: Readonly<Record<string, unknown>> | undefined,
): DarknessPassiveTextInput[] {
  const out: DarknessPassiveTextInput[] = [];
  if (treePayload !== undefined) {
    for (const node of readRecordArrayField(treePayload, "nodes")) {
      if (node.allocated === false) {
        continue;
      }
      const id = readPositiveIntField(node, "id");
      const name = readStringOr(node, "name") || readStringOr(node, "dn");
      const rawStats = isUnknownArray(node.stats)
        ? node.stats.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : [];
      const line = readStringOr(node, "line").trim();
      const stats = line.length > 0 ? [...rawStats, line] : rawStats;
      if (name.length > 0 || stats.length > 0 || id > 0) {
        out.push({
          ...(id > 0 ? { id } : {}),
          ...(name.length > 0 ? { name } : {}),
          stats,
        });
      }
    }
  }
  if (probe !== undefined) {
    for (const node of readRecordArrayField(probe, "passives")) {
      const id = readPositiveIntField(node, "id");
      const name = readStringOr(node, "dn") || readStringOr(node, "name");
      const line = readStringOr(node, "line").trim();
      if (line.length > 0) {
        out.push({
          ...(id > 0 ? { id } : {}),
          ...(name.length > 0 ? { name } : {}),
          stats: [line],
        });
      }
    }
  }
  return out;
}

/**
 * Extract active player equipped items (with non-empty `raw` text) from a PoB2 `list_items` /
 * daemon `items` payload, skipping `inactive`, hidden (`shown === false`), and unchecked
 * Flask/Charm slots (`isToggleableActiveItemSlot(slotName) && active === false`) while
 * preserving non-flask/charm gear that `bridge.lua` always emits with `active: false`.
 */
export function extractActiveDarknessItemsFromListing(
  itemsRes: Readonly<Record<string, unknown>> | undefined,
): DarknessItemInput[] {
  if (itemsRes === undefined) {
    return [];
  }
  const slots = readRecordArrayField(itemsRes, "slots");
  const items = readRecordArrayField(itemsRes, "items");
  if (slots.length === 0 || items.length === 0) {
    return [];
  }
  const byId = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of items) {
    const id = readPositiveIntField(it, "id");
    if (id > 0) {
      byId.set(id, it);
    }
  }
  const out: DarknessItemInput[] = [];
  for (const sl of slots) {
    const slotName = readStringOr(sl, "name").trim();
    if (
      slotName.length === 0 ||
      sl.inactive === true ||
      sl.shown === false ||
      (isToggleableActiveItemSlot(slotName) && sl.active === false)
    ) {
      continue;
    }
    const selId =
      readPositiveIntField(sl, "selItemId") ||
      readPositiveIntField(sl, "selectedId") ||
      readPositiveIntField(sl, "itemId");
    const meta = selId > 0 ? byId.get(selId) : undefined;
    if (meta === undefined) {
      continue;
    }
    const rawText = readStringOr(meta, "raw");
    if (rawText.length === 0) {
      continue;
    }
    const itemName = readStringOr(meta, "name") || readStringOr(meta, "title") || slotName;
    const nameZh = readStringOr(meta, "nameZh").trim() || undefined;
    out.push({
      slotName,
      itemName,
      ...(nameZh !== undefined ? { nameZh } : {}),
      rawText,
    });
  }
  return out;
}
