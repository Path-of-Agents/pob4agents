// SPDX-License-Identifier: GPL-3.0-only
import { lookupRune, type RuneEntry, type RuneInstillCatalog } from "./catalog.js";
import type { SocketParityResult } from "./socket_rules.js";

export interface SocketableLimitInfo {
  readonly canonicalName: string;
  readonly limit: number;
  readonly limitId?: string | undefined;
  readonly groupKey: string;
}

export interface SocketableLimitConflict {
  readonly candidateName: string;
  readonly limit: number;
  readonly limitId?: string | undefined;
  readonly existingCount: number;
  readonly existingMatches: readonly string[];
  readonly reason: string;
}

function resolveCatalogRune(
  catalog: RuneInstillCatalog,
  runeOrName: RuneEntry | string,
): RuneEntry | null {
  if (typeof runeOrName === "string") {
    return lookupRune(catalog, runeOrName);
  }
  return runeOrName;
}

/**
 * Single source of truth for PoE2 socketable `limit` / `limitId` constraints derived strictly
 * from upstream PoB2 `Data/ModRunes.lua` metadata via `RuneInstillCatalog` (zero name hardcoding).
 */
export function getSocketableLimitInfo(
  catalog: RuneInstillCatalog,
  runeOrName: RuneEntry | string,
): SocketableLimitInfo | null {
  const entry = resolveCatalogRune(catalog, runeOrName);
  if (
    entry === null ||
    entry.limit === undefined ||
    !Number.isInteger(entry.limit) ||
    entry.limit <= 0
  ) {
    return null;
  }
  const limitId = entry.limitId?.trim();
  const hasLimitId = limitId !== undefined && limitId.length > 0;
  return {
    canonicalName: entry.name,
    limit: entry.limit,
    ...(hasLimitId ? { limitId } : {}),
    groupKey: hasLimitId ? `limitId:${limitId}` : `name:${entry.name.trim().toLowerCase()}`,
  };
}

/**
 * True iff the rune/soul core/idol carries `limit = 1` in `Data/ModRunes.lua` metadata.
 */
export function isLimitOneSocketable(
  catalog: RuneInstillCatalog,
  runeOrName: RuneEntry | string,
): boolean {
  return getSocketableLimitInfo(catalog, runeOrName)?.limit === 1;
}

/**
 * Check whether socketing `candidate` would exceed its `ModRunes.lua` `limit` (or shared
 * `limitId` group cap) given all other socketables remaining equipped across the character.
 */
export function checkSocketableLimitConflict(
  catalog: RuneInstillCatalog,
  candidate: RuneEntry | string,
  existingEquippedRunes: readonly string[],
): SocketableLimitConflict | null {
  const info = getSocketableLimitInfo(catalog, candidate);
  if (info === null) {
    return null;
  }
  const matches: string[] = [];
  for (const rawName of existingEquippedRunes) {
    const existingInfo = getSocketableLimitInfo(catalog, rawName);
    if (existingInfo !== null && existingInfo.groupKey === info.groupKey) {
      matches.push(existingInfo.canonicalName);
    }
  }
  if (matches.length < info.limit) {
    return null;
  }
  const scopeDesc =
    info.limitId !== undefined
      ? `shared limitId='${info.limitId}' (limit=${info.limit})`
      : `limit=${info.limit}`;
  return {
    candidateName: info.canonicalName,
    limit: info.limit,
    ...(info.limitId !== undefined ? { limitId: info.limitId } : {}),
    existingCount: matches.length,
    existingMatches: matches,
    reason: `Socketable '${info.canonicalName}' violates ${scopeDesc}: already equipped ${matches.length} matching augment(s) (${[...new Set(matches)].join(", ")}).`,
  };
}

/**
 * Return the existing runes that will remain on a target item after applying a single-socket
 * edit (either filling an open socket or replacing `targetSocketIndex`).
 */
export function remainingRunesOnTargetItem(
  parity: Pick<SocketParityResult, "existingRunes" | "runeSocketCount">,
  targetSocketIndex: number | null,
): readonly string[] {
  if (targetSocketIndex === null || targetSocketIndex >= parity.existingRunes.length) {
    return parity.existingRunes;
  }
  return parity.existingRunes.filter((_, idx) => idx !== targetSocketIndex);
}
