// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure isomorphic projection of `affinity_catalog.json.gz` into `Poe2ReferenceEntry[]`
 * so `pob2 ground` resolves all 97 Pale Sovereign's Demand Affinities offline (EN/CN/TW).
 */

import { foldHan, isAscii, normalizeLookupKey } from "@pob4agents/core";
import type { AffinityCatalogEntry, Poe2ReferenceEntry } from "@pob4agents/schema";
import { type AffinityCatalogIndex, normalizeAffinityLookupText } from "./affinity.js";

const TIER_RANK: Readonly<Record<AffinityCatalogEntry["tier"], number>> = {
  greater: 0,
  moderate: 1,
  lesser: 2,
};

function stripAffinityNoise(text: string): string {
  return text
    .replace(/\b(?:grants|lesser|moderate|greater|affinity)\b/g, " ")
    .replace(/(?:获得|赋予|低阶|中阶|高阶|亲和)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreAffinityCatalogEntry(
  entry: AffinityCatalogEntry,
  normQuery: string,
  strippedQuery: string,
  queryIsAscii: boolean,
): number {
  const enNorm = normalizeAffinityLookupText(entry.nameEn);
  const cnNorm = normalizeAffinityLookupText(entry.nameCn);
  const twNorm = normalizeAffinityLookupText(entry.nameTw);
  const grantEnNorm = normalizeLookupKey(foldHan(entry.grantTextEn));
  const grantCnNorm = normalizeLookupKey(foldHan(entry.grantTextCn));
  const slugKey = `aff_${entry.key}`;
  const statIdLow = entry.statId.toLowerCase();

  if (
    normQuery === enNorm ||
    normQuery === cnNorm ||
    normQuery === twNorm ||
    normQuery === grantEnNorm ||
    normQuery === grantCnNorm ||
    normQuery === slugKey ||
    normQuery === statIdLow
  ) {
    return 300;
  }

  if (queryIsAscii) {
    if (normQuery.length >= 4 && enNorm.includes(normQuery)) {
      return 240;
    }
    if (strippedQuery.length >= 4 && enNorm.includes(strippedQuery)) {
      // Only allow stripped phrase match when the query explicitly mentions affinity or matches an affinity stem.
      const mentionsAffinity = normQuery.includes("affinity");
      const stemMatch = stripAffinityNoise(enNorm) === strippedQuery;
      if (mentionsAffinity || stemMatch) {
        return stemMatch ? 230 : 200;
      }
    }
    return 0;
  }

  // Non-ASCII (Chinese) matching: exact or stem match against official CN affinity name.
  if (normQuery.length >= 2 && cnNorm.includes(normQuery)) {
    return 240;
  }
  if (
    strippedQuery.length >= 2 &&
    (normQuery.includes("亲和") || stripAffinityNoise(cnNorm) === strippedQuery) &&
    cnNorm.includes(strippedQuery)
  ) {
    return 210;
  }
  return 0;
}

function projectAffinityToReferenceEntry(entry: AffinityCatalogEntry): Poe2ReferenceEntry {
  const thresholdParts = entry.thresholds.map(
    (t) => `[${t.minItems}] ${t.effectCn} (${t.effectEn})`,
  );
  const aliases: string[] = [entry.statId, entry.grantTextEn];
  const cnGrantAlias = entry.nameCn !== entry.nameEn ? `获得 ${entry.nameCn}` : entry.grantTextCn;
  if (cnGrantAlias !== entry.grantTextEn) {
    aliases.push(cnGrantAlias);
  }
  if (entry.grantTextCn !== entry.grantTextEn && !aliases.includes(entry.grantTextCn)) {
    aliases.push(entry.grantTextCn);
  }
  if (entry.nameTw !== entry.nameEn && entry.nameTw !== entry.nameCn) {
    aliases.push(entry.nameTw);
  }
  const hasZhName = entry.nameCn !== entry.nameEn && entry.nameCn.trim().length > 0;
  return {
    kind: "keyword",
    slug: `aff_${entry.key}`,
    name: entry.nameEn,
    ...(hasZhName ? { nameZh: entry.nameCn } : {}),
    group: `Pale Sovereign Affinity (${entry.tier} · Tag: ${entry.requiredTags.join("/")})`,
    summary: `Pale Sovereign's Demand (苍白王谕) ${entry.tier} Affinity [statId=${entry.statId}, Tag: ${entry.requiredTags.join("/")}, max ${entry.thresholds.length} items]: ${thresholdParts.join(" | ")}`,
    aliases,
    source: "poe2db_1_0",
  };
}

/**
 * Search the bundled 97-entry `AffinityCatalogIndex` and project matching Affinities as
 * `Poe2ReferenceEntry` cards for offline `pob2 ground` queries (e.g. `"Fulmination Affinity"`,
 * `"高阶雷鸣亲和"`, `"Molten Affinity"`).
 */
export function queryAffinityReferenceEntries(
  index: AffinityCatalogIndex,
  query: string,
  options: {
    readonly category?: string | null | undefined;
    readonly limit?: number | undefined;
  } = {},
): readonly Poe2ReferenceEntry[] {
  const cat = options.category?.trim().toLowerCase() ?? "";
  if (cat.length > 0 && cat !== "keyword") {
    return [];
  }
  const normQuery = normalizeAffinityLookupText(query);
  if (normQuery.length === 0) {
    return [];
  }
  // Avoid hijacking generic single-word `"affinity"` or `"亲和"` (which already has dedicated `kw_affinity` / `kw_affinity_modifier` cards).
  if (normQuery === "affinity" || normQuery === "亲和" || normQuery === "亲和词缀") {
    return [];
  }
  const strippedQuery = stripAffinityNoise(normQuery);
  const queryIsAscii = isAscii(normQuery);
  const limit =
    options.limit !== undefined && Number.isFinite(options.limit)
      ? Math.min(Math.max(1, Math.trunc(options.limit)), 20)
      : 5;

  const scored: Array<{
    readonly score: number;
    readonly tierRank: number;
    readonly index: number;
    readonly entry: AffinityCatalogEntry;
  }> = [];

  for (let i = 0; i < index.catalog.entries.length; i += 1) {
    const entry = index.catalog.entries[i];
    if (entry === undefined) continue;
    const score = scoreAffinityCatalogEntry(entry, normQuery, strippedQuery, queryIsAscii);
    if (score > 0) {
      scored.push({ score, tierRank: TIER_RANK[entry.tier], index: i, entry });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.tierRank - b.tierRank || a.index - b.index);
  return scored.slice(0, limit).map((row) => projectAffinityToReferenceEntry(row.entry));
}
