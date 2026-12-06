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
import { isRecord, readStringOr } from "@pob4agents/core";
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

function recordArray(source: unknown, key: string): readonly Readonly<Record<string, unknown>>[] {
  if (!isRecord(source)) {
    return [];
  }
  const value = source[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
}

function numbers(source: unknown, key: string): number[] {
  if (!isRecord(source)) {
    return [];
  }
  const value = source[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is number => typeof item === "number" && Number.isFinite(item))
    .map((item) => Math.trunc(item));
}

/** Allocated passive nodes, each measured by deallocating it. */
export function nodeCandidates(treeState: unknown): readonly AblateCandidate[] {
  return numbers(treeState, "allocatedNodes").map((id) => ({
    id: `node:${id}`,
    kind: "node" as const,
    label: `node ${id}`,
    detail: `allocated passive ${id}`,
    spec: { treeNode: id, treeAction: "remove" },
  }));
}

/** Enabled gems, each measured by disabling it. */
export function gemCandidates(skills: unknown): readonly AblateCandidate[] {
  const out: AblateCandidate[] = [];
  for (const group of recordArray(skills, "groups")) {
    const groupIndex = typeof group.index === "number" ? group.index : null;
    if (groupIndex === null) {
      continue;
    }
    if (group.enabled === false) {
      continue;
    }
    const groupLabel = readStringOr(group, "label") || String(groupIndex);
    for (const gem of recordArray(group, "gemList")) {
      const gemIndex = typeof gem.index === "number" ? gem.index : null;
      if (gemIndex === null || gem.enabled === false) {
        continue;
      }
      const name = readStringOr(gem, "name") || readStringOr(gem, "nameSpec") || `gem ${gemIndex}`;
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
 * or a positive number (set to `0`). List-valued inputs are skipped: there is
 * no single value that "turns them off".
 */
export function configCandidates(config: unknown): readonly AblateCandidate[] {
  const out: AblateCandidate[] = [];
  for (const section of recordArray(config, "sections")) {
    for (const item of recordArray(section, "items")) {
      const varName = readStringOr(item, "var");
      if (varName.length === 0) {
        continue;
      }
      const value = item.value;
      if (Array.isArray(value)) {
        continue;
      }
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
  readonly skills?: unknown;
  readonly items?: unknown;
  readonly config?: unknown;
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
      out.push(...nodeCandidates(state.treeState));
    } else if (current === "gem") {
      out.push(...gemCandidates(state.skills));
    } else if (current === "item") {
      out.push(...itemCandidates(state.items));
    } else {
      out.push(...configCandidates(state.config));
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
