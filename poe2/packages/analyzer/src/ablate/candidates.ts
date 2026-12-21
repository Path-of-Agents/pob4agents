// SPDX-License-Identifier: GPL-3.0-only
/**
 * Candidate enumeration for `pob2 ablate`.
 *
 * Each candidate is one thing a build could lose: an allocated passive node, an
 * enabled gem, an equipped item, or a config switch that is currently on. The
 * returned `spec` is the matching `what-if` mutation, so measuring a candidate
 * reuses the CoW transaction and digest proof that `what-if` already provides.
 *
 * Readers take the raw daemon payloads (`get_tree_state`, `list_skills`,
 * `list_items`, `list_config`) and tolerate missing fields: an unreadable
 * payload yields fewer candidates rather than a crash.
 */
import { isRecord, ownValue, readStringOr } from "@pob4agents/core";
import type { WhatIfMutationSpec } from "../what_if/spec.js";

export type AblateKind = "node" | "gem" | "item" | "config";
export type AblateMetric = "dps" | "ehp";

export const ABLATE_KINDS: readonly AblateKind[] = ["node", "gem", "item", "config"];

export function isAblateKind(value: string): value is AblateKind {
  return ABLATE_KINDS.some((kind) => kind === value);
}

export function isAblateMetric(value: string): value is AblateMetric {
  return value === "dps" || value === "ehp";
}

export interface AblateCandidate {
  /** Stable id, unique within a report (kind-prefixed). */
  readonly id: string;
  readonly kind: AblateKind;
  readonly label: string;
  /** A human hint, such as the gem name or the config variable. */
  readonly detail?: string | undefined;
  /** The mutation that removes this contribution. */
  readonly spec: WhatIfMutationSpec;
}

export interface AblateNodeMeta {
  readonly name: string;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isJewelSocket: boolean;
  readonly isSmall: boolean;
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isAscendancy: boolean;
}

function recordArray(source: unknown, key: string): readonly Readonly<Record<string, unknown>>[] {
  if (!isRecord(source)) {
    return [];
  }
  const value = ownValue(source, key);
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
}

function positiveIntIds(source: unknown, key: string): number[] {
  if (!isRecord(source)) {
    return [];
  }
  const value = ownValue(source, key);
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) {
      continue;
    }
    const id = Math.trunc(item);
    if (id <= 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function nodePriorityTier(meta: AblateNodeMeta | undefined): number {
  if (meta === undefined) {
    return 6;
  }
  if (meta.isKeystone) {
    return 0;
  }
  if (meta.isAscendancy && meta.isNotable) {
    return 1;
  }
  if (meta.isNotable) {
    return 2;
  }
  if (meta.isJewelSocket) {
    return 3;
  }
  if (meta.isAscendancy) {
    return 4;
  }
  if (meta.isSmall) {
    return 5;
  }
  // Mastery or other non-small special node.
  return 3;
}

function nodeKindTag(meta: AblateNodeMeta): string {
  if (meta.isKeystone) {
    return "keystone";
  }
  if (meta.isAscendancy && meta.isNotable) {
    return "ascendancy notable";
  }
  if (meta.isAscendancy) {
    return "ascendancy passive";
  }
  if (meta.isNotable) {
    return "notable";
  }
  if (meta.isJewelSocket) {
    return "jewel socket";
  }
  return meta.isSmall ? "passive" : "mastery";
}

/**
 * Allocated passive nodes, each measured by deallocating it.
 * When `nodeMeta` is provided, un-removable class/ascendancy start roots are
 * omitted and high-value nodes (Keystone / Ascendancy / Notable / Socket) are
 * prioritized ahead of small travel nodes.
 */
export function nodeCandidates(
  treeState: unknown,
  nodeMeta?: ReadonlyMap<number, AblateNodeMeta>,
): readonly AblateCandidate[] {
  const ids = positiveIntIds(treeState, "allocatedNodes");
  const items: Array<{
    readonly tier: number;
    readonly order: number;
    readonly candidate: AblateCandidate;
  }> = [];
  for (let order = 0; order < ids.length; order += 1) {
    const id = ids[order];
    if (id === undefined) {
      continue;
    }
    const meta = nodeMeta?.get(id);
    if (meta !== undefined && (meta.isClassStart || meta.isAscendancyStart)) {
      continue;
    }
    const name = meta?.name.trim() ?? "";
    const label = name.length > 0 ? name : `node ${id}`;
    const detail = meta !== undefined ? `${nodeKindTag(meta)} #${id}` : `allocated passive ${id}`;
    items.push({
      tier: nodePriorityTier(meta),
      order,
      candidate: {
        id: `node:${id}`,
        kind: "node" as const,
        label,
        detail,
        spec: { treeNode: id, treeAction: "remove" },
      },
    });
  }
  if (nodeMeta !== undefined && nodeMeta.size > 0) {
    items.sort((a, b) => a.tier - b.tier || a.order - b.order);
  }
  return items.map((entry) => entry.candidate);
}

/**
 * Enabled gems from `list_skills` (`group.gems`), each measured by disabling it.
 * Skips disabled groups, slot-disabled groups, disabled gems, empty gem slots,
 * and non-disableable item/node-generated source skills (while keeping support
 * gems socketed into those source groups). Prioritizes the main skill group and
 * `includeInFullDPS` groups first.
 */
export function gemCandidates(skills: unknown): readonly AblateCandidate[] {
  const rawMainGroup = isRecord(skills) ? ownValue(skills, "mainSocketGroup") : undefined;
  const mainGroupIndex =
    typeof rawMainGroup === "number" && Number.isFinite(rawMainGroup)
      ? Math.trunc(rawMainGroup)
      : null;

  const prioritizedGroups: Array<{
    readonly tier: number;
    readonly groupIndex: number;
    readonly group: Readonly<Record<string, unknown>>;
  }> = [];

  for (const group of recordArray(skills, "groups")) {
    const rawGroupIndex = ownValue(group, "index");
    if (typeof rawGroupIndex !== "number" || !Number.isFinite(rawGroupIndex)) {
      continue;
    }
    const groupIndex = Math.trunc(rawGroupIndex);
    if (groupIndex < 1) {
      continue;
    }
    if (ownValue(group, "enabled") === false || ownValue(group, "slotEnabled") === false) {
      continue;
    }
    const isMain = ownValue(group, "isMain") === true || groupIndex === mainGroupIndex;
    const inFullDps = ownValue(group, "includeInFullDPS") === true;
    const tier = isMain ? 0 : inFullDps ? 1 : 2;
    prioritizedGroups.push({ tier, groupIndex, group });
  }

  prioritizedGroups.sort((a, b) => a.tier - b.tier || a.groupIndex - b.groupIndex);

  const out: AblateCandidate[] = [];
  for (const { groupIndex, group } of prioritizedGroups) {
    const groupLabel =
      readStringOr(group, "label").trim() ||
      readStringOr(group, "displayLabel").trim() ||
      String(groupIndex);
    const rawSource = ownValue(group, "source");
    const isSourceGroup =
      rawSource === true || (typeof rawSource === "string" && rawSource.trim().length > 0);
    for (const gem of recordArray(group, "gems")) {
      const rawGemIndex = ownValue(gem, "index");
      if (typeof rawGemIndex !== "number" || !Number.isFinite(rawGemIndex)) {
        continue;
      }
      const gemIndex = Math.trunc(rawGemIndex);
      if (gemIndex < 1 || ownValue(gem, "enabled") === false) {
        continue;
      }
      if (
        ownValue(gem, "fromItem") === true ||
        ownValue(gem, "fromNode") === true ||
        ownValue(gem, "fromTree") === true
      ) {
        continue;
      }
      if (isSourceGroup && gemIndex === 1 && ownValue(gem, "support") !== true) {
        continue;
      }
      const name = readStringOr(gem, "name").trim() || readStringOr(gem, "nameSpec").trim();
      if (name.length === 0) {
        continue;
      }
      out.push({
        id: `gem:${groupIndex}:${gemIndex}`,
        kind: "gem",
        label: `${groupLabel} / ${name}`,
        detail: `group ${groupIndex} gem ${gemIndex}`,
        spec: { gemGroup: groupIndex, gemIndex, gemEnabled: false },
      });
    }
  }
  return out;
}

/** Equipped items, each measured by unequipping the slot. */
export function itemCandidates(items: unknown): readonly AblateCandidate[] {
  const out: AblateCandidate[] = [];
  const byId = new Map<number, string>();
  for (const item of recordArray(items, "items")) {
    if (typeof item.id === "number") {
      byId.set(
        item.id,
        readStringOr(item, "name") || readStringOr(item, "baseType") || readStringOr(item, "base"),
      );
    }
  }
  for (const slot of recordArray(items, "slots")) {
    const name = readStringOr(slot, "name");
    if (name.length === 0) {
      continue;
    }
    const selected =
      (typeof slot.selItemId === "number" && slot.selItemId > 0 ? slot.selItemId : 0) ||
      (typeof slot.selectedId === "number" && slot.selectedId > 0 ? slot.selectedId : 0) ||
      (typeof slot.itemId === "number" && slot.itemId > 0 ? slot.itemId : 0);
    if (selected <= 0) {
      continue;
    }
    const itemName = byId.get(selected) ?? "";
    out.push({
      id: `item:${name.toLowerCase()}`,
      kind: "item",
      label: itemName.length > 0 ? `${name}: ${itemName}` : name,
      detail: name,
      spec: { unequipSlot: name },
    });
  }
  return out;
}

/**
 * Config switches that are currently on: a `true` boolean (flipped to `false`)
 * or a positive number (set to `0`).
 *
 * Skips dropdown enum controls (`item.type === "list"` or `Array.isArray(item.list)`,
 * such as `elementalConfluxElement`), text inputs, inactive/hidden dead controls
 * (`visible === false` / `shown === false` / `active === false`), and keys pinned
 * via shadow `--config` overrides.
 */
export function configCandidates(
  config: unknown,
  excludedKeys?: ReadonlySet<string>,
): readonly AblateCandidate[] {
  const out: AblateCandidate[] = [];
  const seen = new Set<string>();
  for (const section of recordArray(config, "sections")) {
    for (const item of recordArray(section, "items")) {
      const varName = readStringOr(item, "var").trim();
      if (varName.length === 0 || seen.has(varName)) {
        continue;
      }
      if (excludedKeys?.has(varName)) {
        continue;
      }
      if (
        ownValue(item, "visible") === false ||
        ownValue(item, "shown") === false ||
        ownValue(item, "active") === false
      ) {
        continue;
      }
      const itemType = readStringOr(item, "type").trim().toLowerCase();
      if (itemType === "list" || itemType === "text" || Array.isArray(ownValue(item, "list"))) {
        continue;
      }
      const value = ownValue(item, "value");
      if (Array.isArray(value)) {
        continue;
      }
      seen.add(varName);
      if (typeof value === "boolean" && value) {
        out.push({
          id: `config:${varName}`,
          kind: "config",
          label: varName,
          detail: `${varName} = true`,
          spec: { configKey: varName, configValue: false },
        });
      } else if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        out.push({
          id: `config:${varName}`,
          kind: "config",
          label: varName,
          detail: `${varName} = ${value}`,
          spec: { configKey: varName, configValue: 0 },
        });
      }
    }
  }
  return out;
}

export interface AblateState {
  readonly treeState?: unknown;
  readonly nodeMeta?: ReadonlyMap<number, AblateNodeMeta> | undefined;
  readonly skills?: unknown;
  readonly items?: unknown;
  readonly config?: unknown;
  readonly excludedConfigKeys?: ReadonlySet<string> | undefined;
}

/** Candidates for one kind, or for every kind when `kind` is `all`. */
export function collectCandidates(
  kind: AblateKind | "all",
  state: AblateState,
): readonly AblateCandidate[] {
  const wanted: readonly AblateKind[] = kind === "all" ? ABLATE_KINDS : [kind];
  const out: AblateCandidate[] = [];
  for (const current of wanted) {
    if (current === "node") {
      out.push(...nodeCandidates(state.treeState, state.nodeMeta));
    } else if (current === "gem") {
      out.push(...gemCandidates(state.skills));
    } else if (current === "item") {
      out.push(...itemCandidates(state.items));
    } else {
      out.push(...configCandidates(state.config, state.excludedConfigKeys));
    }
  }
  return out;
}

/**
 * Cap measured singles while keeping every kind represented: a plain slice
 * would let a large kind starve the others.
 */
export function capCandidates(
  candidates: readonly AblateCandidate[],
  maxSingles: number | undefined,
): readonly AblateCandidate[] {
  if (maxSingles === undefined || maxSingles <= 0 || candidates.length <= maxSingles) {
    return candidates;
  }
  const byKind = new Map<AblateKind, AblateCandidate[]>();
  for (const candidate of candidates) {
    const bucket = byKind.get(candidate.kind) ?? [];
    bucket.push(candidate);
    byKind.set(candidate.kind, bucket);
  }
  const out: AblateCandidate[] = [];
  let index = 0;
  while (out.length < maxSingles) {
    let added = false;
    for (const bucket of byKind.values()) {
      const next = bucket[index];
      if (next !== undefined && out.length < maxSingles) {
        out.push(next);
        added = true;
      }
    }
    if (!added) {
      break;
    }
    index += 1;
  }
  return out;
}
