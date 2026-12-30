// SPDX-License-Identifier: GPL-3.0-only
import type { GroundCookbookMatch } from "@pob4agents/game-data";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";

const MAX_GROUND_REFERENCE_LIMIT = 20 as const;

export function clampReferenceLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return 5;
  }
  return Math.min(Math.max(1, Math.trunc(raw)), MAX_GROUND_REFERENCE_LIMIT);
}

export function mergeGroundWarnings(
  ...groups: readonly (readonly HallucinationWarning[])[]
): readonly HallucinationWarning[] {
  const seen = new Set<string>();
  const warnings: HallucinationWarning[] = [];
  for (const group of groups) {
    for (const warning of group) {
      const key = `${warning.ruleId}\u0000${warning.warning}`;
      if (!seen.has(key)) {
        seen.add(key);
        warnings.push(warning);
      }
    }
  }
  return warnings;
}

export function mergeGroundCookbookEntries(
  primary: readonly GroundCookbookMatch[],
  extra: readonly GroundCookbookMatch[],
  limit: number,
): readonly GroundCookbookMatch[] {
  if (extra.length === 0) {
    return primary;
  }
  const merged: GroundCookbookMatch[] = [];
  const seen = new Set<string>();
  for (const entry of [...primary, ...extra]) {
    const key = entry.slug.toLowerCase();
    if (!seen.has(key) && merged.length < limit) {
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

export function mergeGroundReferenceEntries(
  base: readonly Poe2ReferenceEntry[],
  affinity: readonly Poe2ReferenceEntry[],
  limit: number,
): readonly Poe2ReferenceEntry[] {
  const entries: Poe2ReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [...base, ...affinity]) {
    const key = entry.slug.toLowerCase();
    if (!seen.has(key) && entries.length < limit) {
      seen.add(key);
      entries.push(entry);
    }
  }
  return entries;
}
