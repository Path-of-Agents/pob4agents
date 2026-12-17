// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue, readStringOr } from "@pob4agents/core";
import { normalizeResponseLimit } from "../security.js";

const CORE_EQUIPMENT_SLOTS = new Set<string>([
  "weapon 1",
  "weapon 2",
  "helmet",
  "body armour",
  "gloves",
  "boots",
  "amulet",
  "ring 1",
  "ring 2",
  "belt",
]);

const COMPACT_GEM_KEYS = [
  "name",
  "nameSpec",
  "nameZh",
  "skillId",
  "level",
  "quality",
  "effectiveQuality",
  "statSetIndex",
  "statSetLabel",
  "statSetCount",
  "availableStatSets",
  "enabled",
  "support",
  "isSupport",
] as const;

const COMPACT_ITEM_META_KEYS = [
  "id",
  "slot",
  "name",
  "nameZh",
  "baseName",
  "baseNameZh",
  "rarity",
  "corrupted",
] as const;

const ITEM_MOD_ARRAY_KEYS = [
  "enchantMods",
  "implicitMods",
  "fracturedMods",
  "explicitMods",
  "craftedMods",
  "runeMods",
  "mods",
] as const;

function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function truncateUtf8Plain(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  let bytes = 0;
  let cut = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > budget) {
      break;
    }
    bytes += chBytes;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

function truncateJsonUtf8String(text: string, maxJsonBytes: number): string {
  if (utf8JsonBytes(text) <= maxJsonBytes) {
    return text;
  }
  const suffix = "...";
  if (maxJsonBytes < utf8JsonBytes(suffix)) {
    return "";
  }
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidateText = `${chars.slice(0, mid).join("")}${suffix}`;
    if (utf8JsonBytes(candidateText) <= maxJsonBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${chars.slice(0, lo).join("")}${suffix}`;
}

function attachGroupIndex(value: unknown, groupIndex: number): unknown {
  if (!isRecord(value)) {
    return value;
  }
  if (readPositiveInt(value, "index") === groupIndex) {
    return value;
  }
  return { index: groupIndex, ...value };
}

function readPositiveInt(obj: Readonly<Record<string, unknown>>, key: string): number {
  const val = ownValue(obj, key);
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return Math.trunc(val);
  }
  if (typeof val === "string" && /^[1-9]\d*$/.test(val.trim())) {
    return Number.parseInt(val.trim(), 10);
  }
  return 0;
}

function resolveGroupIndex(group: Readonly<Record<string, unknown>>, arrayPos: number): number {
  const explicit = readPositiveInt(group, "index");
  return explicit > 0 ? explicit : arrayPos + 1;
}

function isMainSkillGroup(group: unknown, arrayPos: number, mainSocketGroup: number): boolean {
  if (!isRecord(group)) {
    return arrayPos + 1 === mainSocketGroup;
  }
  return resolveGroupIndex(group, arrayPos) === mainSocketGroup;
}

function compactGemRecord(gem: unknown): unknown {
  if (!isRecord(gem)) {
    return gem;
  }
  const out: Record<string, unknown> = {};
  for (const key of COMPACT_GEM_KEYS) {
    const val = ownValue(gem, key);
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

function formatGemSummaryLabel(gem: unknown): string {
  if (!isRecord(gem)) {
    return String(gem);
  }
  const name = readStringOr(gem, "name") || readStringOr(gem, "nameSpec") || "Unknown Gem";
  const level = readPositiveInt(gem, "level");
  const qualityRaw = ownValue(gem, "quality");
  const quality =
    typeof qualityRaw === "number" && Number.isFinite(qualityRaw) && qualityRaw > 0
      ? Math.trunc(qualityRaw)
      : 0;
  const suffix = level > 0 ? ` (${level}/${quality})` : "";
  const disabled = ownValue(gem, "enabled") === false ? " [off]" : "";
  return `${name}${suffix}${disabled}`;
}

function compactGroupGems(group: unknown): unknown {
  if (!isRecord(group)) {
    return group;
  }
  const out: Record<string, unknown> = { ...group };
  if (Array.isArray(out.gems)) {
    out.gems = out.gems.map(compactGemRecord);
  }
  if (Array.isArray(out.gemList)) {
    out.gemList = out.gemList.map(compactGemRecord);
  }
  return out;
}

function summarizeSkillGroup(group: unknown, groupIndex: number): unknown {
  if (!isRecord(group)) {
    return group;
  }
  const rawGems = Array.isArray(group.gems)
    ? group.gems
    : Array.isArray(group.gemList)
      ? group.gemList
      : [];
  const label = readStringOr(group, "label").trim();
  const slot = readStringOr(group, "slot").trim();
  const statSetIndex = readPositiveInt(group, "statSetIndex");
  const statSetCount = readPositiveInt(group, "statSetCount");
  const statSetLabel = readStringOr(group, "statSetLabel").trim();
  return {
    index: groupIndex,
    ...(label.length > 0 ? { label } : {}),
    ...(slot.length > 0 ? { slot } : {}),
    ...(statSetIndex > 0 && statSetCount > 1
      ? {
          statSetIndex,
          ...(statSetLabel.length > 0 ? { statSetLabel } : {}),
          statSetCount,
        }
      : {}),
    ...(typeof group.enabled === "boolean" ? { enabled: group.enabled } : {}),
    gemCount: rawGems.length,
    gems: rawGems.map(formatGemSummaryLabel),
  };
}

function projectSkillsView(
  candidate: Record<string, unknown>,
  limit: number,
): Record<string, unknown> {
  if (Object.hasOwn(candidate, "skillWeaponSets")) {
    delete candidate.skillWeaponSets;
    candidate.skillWeaponSetsOmitted = true;
    if (utf8JsonBytes(candidate) <= limit) return candidate;
  }

  if (Array.isArray(candidate.activeSkillDetails)) {
    candidate.activeSkillDetails = candidate.activeSkillDetails.map((entry) => {
      if (!isRecord(entry)) return entry;
      const copy: Record<string, unknown> = { ...entry };
      delete copy.description;
      delete copy.skillTypes;
      return copy;
    });
    if (utf8JsonBytes(candidate) <= limit) return candidate;
  }

  const mainSocketGroup = readPositiveInt(candidate, "mainSocketGroup") || 1;
  if (Array.isArray(candidate.groups)) {
    const originalTotal = candidate.groups.length;
    let indexed = candidate.groups.map((grp, pos) => ({
      groupIndex: isRecord(grp) ? resolveGroupIndex(grp, pos) : pos + 1,
      isMain: isMainSkillGroup(grp, pos, mainSocketGroup),
      value: grp,
    }));

    // Step 1: compact verbose gem metadata on all groups while preserving full structure.
    indexed = indexed.map((item) => ({ ...item, value: compactGroupGems(item.value) }));
    candidate.groups = indexed.map((item) => item.value);
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    // Step 2: drop disabled non-main groups first, preserving each kept group's original 1-based index.
    let prunedGroups = false;
    const enabledOrMain = indexed.filter(
      (item) => item.isMain || !isRecord(item.value) || item.value.enabled !== false,
    );
    if (enabledOrMain.length < indexed.length) {
      prunedGroups = true;
      indexed = enabledOrMain.map((item) => ({
        ...item,
        value: attachGroupIndex(item.value, item.groupIndex),
      }));
      candidate.groups = indexed.map((item) => item.value);
      candidate.groupsTotal = originalTotal;
      candidate.groupsOmitted = originalTotal - indexed.length;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }

    // Step 3: summarize non-main groups while keeping the main socket group intact.
    indexed = indexed.map((item) =>
      item.isMain
        ? prunedGroups
          ? { ...item, value: attachGroupIndex(item.value, item.groupIndex) }
          : item
        : { ...item, value: summarizeSkillGroup(item.value, item.groupIndex) },
    );
    candidate.groups = indexed.map((item) => item.value);
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    // Step 4: progressively trim non-main groups while keeping main group pinned with its original 1-based index.
    const mainItems = indexed
      .filter((item) => item.isMain)
      .map((item) => ({ ...item, value: attachGroupIndex(item.value, item.groupIndex) }));
    const otherItems = indexed
      .filter((item) => !item.isMain)
      .map((item) => ({ ...item, value: attachGroupIndex(item.value, item.groupIndex) }));
    while (otherItems.length > 0) {
      otherItems.pop();
      const nextItems = [...mainItems, ...otherItems].sort((a, b) => a.groupIndex - b.groupIndex);
      candidate.groups = nextItems.map((item) => item.value);
      candidate.groupsTotal = originalTotal;
      candidate.groupsOmitted = originalTotal - nextItems.length;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }

    // Step 5: summarize the main group itself if still tight (keeping activeSkillDetails + skillSets intact).
    if (mainItems.length > 0) {
      candidate.groups = mainItems.map((item) => summarizeSkillGroup(item.value, item.groupIndex));
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
  }

  // Step 6: trim secondary activeSkillDetails notes / non-main entries only as last resort.
  // Never strip `active`, `source`, or `totalAtEffectiveQuality` markers from quality stat entries.
  if (Array.isArray(candidate.activeSkillDetails)) {
    let details: unknown[] = candidate.activeSkillDetails.map((entry) => {
      if (!isRecord(entry)) return entry;
      const copy: Record<string, unknown> = { ...entry };
      delete copy.qualitySourceNote;
      return copy;
    });
    candidate.activeSkillDetails = details;
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    const mainOnly = details.filter((entry) => isRecord(entry) && entry.isMainGroup === true);
    if (mainOnly.length > 0 && mainOnly.length < details.length) {
      candidate.activeSkillDetailsOmitted = details.length - mainOnly.length;
      details = mainOnly;
      candidate.activeSkillDetails = details;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
  }

  return candidate;
}

function buildEquippedSlotByItemId(slots: readonly unknown[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const s of slots) {
    if (!isRecord(s)) continue;
    const itemId =
      readPositiveInt(s, "selItemId") ||
      readPositiveInt(s, "selectedId") ||
      readPositiveInt(s, "itemId");
    const slotName = readStringOr(s, "name").trim();
    if (itemId > 0 && slotName.length > 0 && !out.has(itemId)) {
      out.set(itemId, slotName);
    }
  }
  return out;
}

function isCoreSlotName(slotName: string | undefined): boolean {
  if (slotName === undefined || slotName.length === 0) {
    return false;
  }
  return CORE_EQUIPMENT_SLOTS.has(slotName.trim().toLowerCase());
}

function compactItemRecord(
  item: unknown,
  slotName: string | undefined,
  options: {
    readonly maxModsPerBucket: number;
    readonly maxModBytes: number;
    readonly includeMods: boolean;
  },
): unknown {
  if (!isRecord(item)) {
    return item;
  }
  const out: Record<string, unknown> = {};
  for (const key of COMPACT_ITEM_META_KEYS) {
    const val = ownValue(item, key);
    if (val !== undefined) {
      out[key] = val;
    }
  }
  if (slotName !== undefined && out.slot === undefined) {
    out.slot = slotName;
  }
  if (!options.includeMods) {
    return out;
  }

  let trimmedAny = false;
  for (const key of ITEM_MOD_ARRAY_KEYS) {
    const rawMods = ownValue(item, key);
    if (!Array.isArray(rawMods) || rawMods.length === 0) {
      continue;
    }
    const cleanStrings = rawMods.filter((m): m is string => typeof m === "string" && m.length > 0);
    if (cleanStrings.length === 0) {
      continue;
    }
    const sliced = cleanStrings
      .slice(0, options.maxModsPerBucket)
      .map((line) => truncateUtf8Plain(line, options.maxModBytes));
    if (sliced.length < cleanStrings.length) {
      trimmedAny = true;
    }
    out[key] = sliced;
  }
  if (trimmedAny) {
    out.modsTruncated = true;
  }
  return out;
}

function stripSquireSlotRaw(candidate: Record<string, unknown>): boolean {
  if (!isRecord(candidate.squire) || !Array.isArray(candidate.squire.slots)) {
    return false;
  }
  let stripped = false;
  const nextSlots = candidate.squire.slots.map((entry) => {
    if (!isRecord(entry) || !Object.hasOwn(entry, "raw")) {
      return entry;
    }
    stripped = true;
    const copy: Record<string, unknown> = { ...entry };
    delete copy.raw;
    return copy;
  });
  if (!stripped) {
    return false;
  }
  candidate.squire = { ...candidate.squire, slots: nextSlots };
  candidate.squireRawOmitted = true;
  return true;
}

function trimNonCoreSlots(candidate: Record<string, unknown>): boolean {
  if (!Array.isArray(candidate.slots)) {
    return false;
  }
  const coreSlots = candidate.slots.filter(
    (s) => isRecord(s) && isCoreSlotName(readStringOr(s, "name")),
  );
  if (coreSlots.length < candidate.slots.length) {
    candidate.slotsOmitted = candidate.slots.length - coreSlots.length;
    candidate.slots = coreSlots;
    return true;
  }
  return false;
}

function projectItemsView(
  candidate: Record<string, unknown>,
  limit: number,
): Record<string, unknown> {
  const slots = Array.isArray(candidate.slots) ? candidate.slots : [];
  const equippedSlotById = buildEquippedSlotByItemId(slots);
  const hasSlotFilter = typeof candidate.slot === "string" && candidate.slot.trim().length > 0;

  if (Array.isArray(candidate.items)) {
    let items: unknown[] = [...candidate.items];
    const originalTotal = items.length;

    // Step 1: drop unequipped items (from inactive sets/stash) when inspecting full gear.
    if (!hasSlotFilter && equippedSlotById.size > 0) {
      const equippedOnly = items.filter((it) => {
        if (!isRecord(it)) return false;
        const id = readPositiveInt(it, "id");
        return id > 0 && equippedSlotById.has(id);
      });
      if (equippedOnly.length > 0 && equippedOnly.length < items.length) {
        candidate.itemsTotal = originalTotal;
        candidate.unequippedItemsOmitted = items.length - equippedOnly.length;
        items = equippedOnly;
        candidate.items = items;
        if (utf8JsonBytes(candidate) <= limit) return candidate;
      }
    }

    // Step 2: strip bulky `raw` text from item entries in multi-slot view.
    if (!hasSlotFilter) {
      let strippedRaw = false;
      items = items.map((it) => {
        if (!isRecord(it) || !Object.hasOwn(it, "raw")) return it;
        strippedRaw = true;
        const copy: Record<string, unknown> = { ...it };
        delete copy.raw;
        return copy;
      });
      if (strippedRaw) {
        candidate.items = items;
        candidate.itemRawOmitted = true;
        if (utf8JsonBytes(candidate) <= limit) return candidate;
      }
      if (stripSquireSlotRaw(candidate) && utf8JsonBytes(candidate) <= limit) {
        return candidate;
      }
    }

    // Step 3: compact non-core items (Charms/Flasks/Jewels/Swap) first, then core items.
    const resolveItemSlot = (it: unknown): string | undefined => {
      if (!isRecord(it)) return undefined;
      const id = readPositiveInt(it, "id");
      const fromSlots = id > 0 ? equippedSlotById.get(id) : undefined;
      const fromItem = readStringOr(it, "slot").trim();
      return fromSlots ?? (fromItem.length > 0 ? fromItem : undefined);
    };

    items = items.map((it) => {
      const slotName = resolveItemSlot(it);
      if (isCoreSlotName(slotName)) return it;
      return compactItemRecord(it, slotName, {
        maxModsPerBucket: 3,
        maxModBytes: 100,
        includeMods: true,
      });
    });
    candidate.items = items;
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    items = items.map((it) =>
      compactItemRecord(it, resolveItemSlot(it), {
        maxModsPerBucket: 6,
        maxModBytes: 120,
        includeMods: true,
      }),
    );
    candidate.items = items;
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    // Step 4: drop non-core items while preserving core equipped slots + itemSets.
    const coreOnly = items.filter((it) => isCoreSlotName(resolveItemSlot(it)));
    if (coreOnly.length > 0 && coreOnly.length < items.length) {
      candidate.itemsTotal = originalTotal;
      candidate.itemsOmitted = originalTotal - coreOnly.length;
      items = coreOnly;
      candidate.items = items;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }

    // Step 5: drop non-core slot records BEFORE summarizing/evicting core items.
    if (!hasSlotFilter && trimNonCoreSlots(candidate) && utf8JsonBytes(candidate) <= limit) {
      return candidate;
    }

    // Step 6: summarize remaining core items to metadata-only (no verbose mod arrays).
    items = items.map((it) =>
      compactItemRecord(it, resolveItemSlot(it), {
        maxModsPerBucket: 0,
        maxModBytes: 0,
        includeMods: false,
      }),
    );
    candidate.items = items;
    candidate.itemModsOmitted = true;
    if (utf8JsonBytes(candidate) <= limit) return candidate;

    // Step 7: drop trailing core items one-by-one only after non-core slots are already trimmed.
    const mutableItems = [...items];
    while (mutableItems.length > 0 && utf8JsonBytes(candidate) > limit) {
      mutableItems.pop();
      candidate.items = mutableItems;
      candidate.itemsTotal = originalTotal;
      candidate.itemsOmitted = originalTotal - mutableItems.length;
    }
    if (utf8JsonBytes(candidate) <= limit) return candidate;
  }

  // Step 8: if top-level single-slot `raw` exceeds budget, converge on exact JSON-serialized UTF-8 bytes.
  if (
    typeof candidate.raw === "string" &&
    candidate.raw.length > 0 &&
    utf8JsonBytes(candidate) > limit
  ) {
    const rawStr = candidate.raw;
    const baseOverhead = utf8JsonBytes({ ...candidate, raw: "", rawTruncated: true });
    const maxRawJsonBytes = Math.max(2, limit - baseOverhead + 2);
    candidate.raw = truncateJsonUtf8String(rawStr, maxRawJsonBytes);
    candidate.rawTruncated = true;
    if (utf8JsonBytes(candidate) <= limit) return candidate;
  }

  // Fallback for non-list views that still carry non-core slot records.
  trimNonCoreSlots(candidate);

  return candidate;
}

/**
 * Budget guard for `poe2_inspect_build` views (`tree`, `skills`, `items`) so high-value
 * verbatim slices (`ascendancyNotables`, `keystones`, `activeSkillDetails`, `specs`,
 * `skillSets`, `itemSets`) stay intact instead of being wiped by the fallback truncation envelope.
 */
export function projectInspectForMcp(
  view: string,
  payload: Record<string, unknown>,
  maxResponseBytes: number,
): Record<string, unknown> {
  const limit = normalizeResponseLimit(maxResponseBytes);
  if (utf8JsonBytes(payload) <= limit) {
    return payload;
  }

  const candidate: Record<string, unknown> = { ...payload };
  if (view === "tree") {
    if (Object.hasOwn(candidate, "weaponSetState")) {
      delete candidate.weaponSetState;
      candidate.weaponSetStateOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    if (Object.hasOwn(candidate, "overrides")) {
      delete candidate.overrides;
      candidate.overridesOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    if (Array.isArray(candidate.allocatedNodes)) {
      delete candidate.allocatedNodes;
      candidate.allocatedNodesOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    return candidate;
  }
  if (view === "skills") {
    return projectSkillsView(candidate, limit);
  }
  if (view === "items") {
    return projectItemsView(candidate, limit);
  }

  return candidate;
}
