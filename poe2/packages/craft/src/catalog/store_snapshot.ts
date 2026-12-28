// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure serializable snapshot types and strict structural guards for precompiled `CraftDataStore`
 * caches (zero `node:*` imports, zero `as <Type>` casts).
 */

import { isRecord } from "@pob4agents/core";
import type { LeverEntry } from "../types.js";

export interface CraftCnTermSnapshot {
  readonly baseEnToCn: ReadonlyMap<string, string>;
  readonly baseEnLowToCn: ReadonlyMap<string, string>;
  readonly staticEnToCn: ReadonlyMap<string, string>;
  readonly staticEnLowToCn: ReadonlyMap<string, string>;
  readonly staticCnToEn: ReadonlyMap<string, string>;
}

export interface CraftL10nStatTemplateSnapshot {
  readonly enTmpl: string;
  readonly mode: "indexed" | "hash" | "literal";
  readonly slotOrder: readonly number[];
  readonly hashCount: number;
}

export interface CraftL10nSnapshot {
  readonly baseToSlug: ReadonlyMap<string, string>;
  readonly baseLowToCanon: ReadonlyMap<string, string>;
  readonly legacyPrecursorToCanon: ReadonlyMap<string, string>;
  readonly zhToBase: ReadonlyMap<string, string>;
  readonly statPatToEn: ReadonlyMap<string, CraftL10nStatTemplateSnapshot>;
  readonly cnTerms: CraftCnTermSnapshot;
}

export interface CraftStorePrecompiledSnapshot {
  readonly l10n: CraftL10nSnapshot;
  readonly measuredSlugs: ReadonlySet<string>;
  readonly slugLowMap: ReadonlyMap<string, string>;
  readonly removedLevers: ReadonlySet<string>;
  readonly dormantPoe1Orbs: ReadonlySet<string>;
  readonly levers: readonly LeverEntry[];
  readonly leversByKey: ReadonlyMap<string, LeverEntry>;
}

const VALID_AFFIX_SIDES: ReadonlySet<string> = new Set(["prefix", "suffix", "implicit", "none"]);

function isStringMap(val: unknown): val is ReadonlyMap<string, string> {
  if (!(val instanceof Map)) return false;
  for (const [k, v] of val) {
    if (typeof k !== "string" || typeof v !== "string") return false;
  }
  return true;
}

function isStringSet(val: unknown): val is ReadonlySet<string> {
  if (!(val instanceof Set)) return false;
  for (const v of val) {
    if (typeof v !== "string") return false;
  }
  return true;
}

function isStringRecord(val: unknown): val is Readonly<Record<string, string>> {
  if (!isRecord(val)) return false;
  for (const v of Object.values(val)) {
    if (typeof v !== "string") return false;
  }
  return true;
}

function isValidStatTemplateEntry(raw: unknown): raw is CraftL10nStatTemplateSnapshot {
  if (!isRecord(raw)) return false;
  if (
    typeof raw.enTmpl !== "string" ||
    (raw.mode !== "indexed" && raw.mode !== "hash" && raw.mode !== "literal") ||
    !Array.isArray(raw.slotOrder) ||
    typeof raw.hashCount !== "number" ||
    !Number.isInteger(raw.hashCount) ||
    raw.hashCount < 0
  ) {
    return false;
  }
  for (let i = 0; i < raw.slotOrder.length; i += 1) {
    const n: unknown = raw.slotOrder[i];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return false;
  }
  return true;
}

function isValidStatPatMap(
  val: unknown,
): val is ReadonlyMap<string, CraftL10nStatTemplateSnapshot> {
  if (!(val instanceof Map)) return false;
  for (const [k, v] of val) {
    if (typeof k !== "string" || !isValidStatTemplateEntry(v)) return false;
  }
  return true;
}

function isValidCnTermSnapshot(raw: unknown): raw is CraftCnTermSnapshot {
  if (!isRecord(raw)) return false;
  return (
    isStringMap(raw.baseEnToCn) &&
    isStringMap(raw.baseEnLowToCn) &&
    isStringMap(raw.staticEnToCn) &&
    isStringMap(raw.staticEnLowToCn) &&
    isStringMap(raw.staticCnToEn)
  );
}

function isValidL10nSnapshot(raw: unknown): raw is CraftL10nSnapshot {
  if (!isRecord(raw)) return false;
  return (
    isStringMap(raw.baseToSlug) &&
    isStringMap(raw.baseLowToCanon) &&
    isStringMap(raw.legacyPrecursorToCanon) &&
    isStringMap(raw.zhToBase) &&
    isValidStatPatMap(raw.statPatToEn) &&
    isValidCnTermSnapshot(raw.cnTerms)
  );
}

function isValidLeverEntry(raw: unknown): raw is LeverEntry {
  if (!isRecord(raw)) return false;
  if (
    typeof raw.leverId !== "string" ||
    typeof raw.name !== "string" ||
    typeof raw.category !== "string" ||
    typeof raw.isActiveDropInPatch !== "boolean" ||
    typeof raw.appliesToRarities !== "string" ||
    !Array.isArray(raw.targetClasses) ||
    (raw.maxItemLevel !== null &&
      (typeof raw.maxItemLevel !== "number" || !Number.isFinite(raw.maxItemLevel))) ||
    (raw.minModLevelFloor !== null &&
      (typeof raw.minModLevelFloor !== "number" || !Number.isFinite(raw.minModLevelFloor))) ||
    (raw.omenSideConstraint !== null &&
      (typeof raw.omenSideConstraint !== "string" ||
        !VALID_AFFIX_SIDES.has(raw.omenSideConstraint))) ||
    (raw.omenBossConstraint !== null && typeof raw.omenBossConstraint !== "string") ||
    !isStringRecord(raw.forcedMods) ||
    typeof raw.description !== "string"
  ) {
    return false;
  }
  for (let i = 0; i < raw.targetClasses.length; i += 1) {
    if (typeof raw.targetClasses[i] !== "string") return false;
  }
  return true;
}

export function isValidCraftStorePrecompiledSnapshot(
  raw: unknown,
): raw is CraftStorePrecompiledSnapshot {
  if (!isRecord(raw)) return false;
  if (
    !isValidL10nSnapshot(raw.l10n) ||
    !isStringSet(raw.measuredSlugs) ||
    !isStringMap(raw.slugLowMap) ||
    !isStringSet(raw.removedLevers) ||
    !isStringSet(raw.dormantPoe1Orbs) ||
    !Array.isArray(raw.levers) ||
    raw.levers.length === 0 ||
    !(raw.leversByKey instanceof Map) ||
    raw.leversByKey.size === 0
  ) {
    return false;
  }
  const validatedLevers = new Set<unknown>();
  for (let i = 0; i < raw.levers.length; i += 1) {
    const item: unknown = raw.levers[i];
    if (!isValidLeverEntry(item)) return false;
    validatedLevers.add(item);
  }
  for (const [k, v] of raw.leversByKey) {
    if (typeof k !== "string") return false;
    if (!validatedLevers.has(v) && !isValidLeverEntry(v)) return false;
  }
  return true;
}
