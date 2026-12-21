// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import { type FactCard, parseAffinityCatalog, parseFactCards } from "@pob4agents/game-data";
import { locatePoe2Assets, type Poe2AssetLocations } from "@pob4agents/lua-bridge";
import {
  type AffinityCatalog,
  type CookbookRuntimeBundle,
  CookbookRuntimeBundleSchema,
  type Poe2ReferenceBundle,
  Poe2ReferenceBundleSchema,
} from "@pob4agents/schema";

const VALID_FACT_CATEGORIES: ReadonlySet<string> = new Set([
  "defence",
  "damage",
  "offence",
  "ailments",
  "skills",
  "spirit",
  "crafting",
  "endgame",
  "tree",
  "items",
  "trade",
]);

let canonicalBundledDataDirCache: string | null | undefined;

function normalizeDirPath(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function getCanonicalBundledDataDir(): string | null {
  if (canonicalBundledDataDirCache !== undefined) {
    return canonicalBundledDataDirCache;
  }
  try {
    // Empty env bypasses POB2_ASSETS_DIR so only the shipped SEA/repo SSOT root matches.
    const located = locatePoe2Assets({ env: {} });
    canonicalBundledDataDirCache =
      located.source === "packaged-ssot" || located.source === "repo-ssot"
        ? normalizeDirPath(located.dataDir)
        : null;
  } catch {
    canonicalBundledDataDirCache = null;
  }
  return canonicalBundledDataDirCache;
}

/**
 * Returns `true` only when `dataDir` resolves to the built-in shipped SSOT assets directory
 * (already Zod-validated and manifest-hashed at build time & by CI). External or
 * user-supplied directories return `false` and always keep full runtime Zod validation.
 */
export function isBundledSsotDataDir(dataDir: string, assets: Poe2AssetLocations | null): boolean {
  if (assets !== null && (assets.source === "packaged-ssot" || assets.source === "repo-ssot")) {
    return true;
  }
  const canonical = getCanonicalBundledDataDir();
  return canonical !== null && normalizeDirPath(dataDir) === canonical;
}

function isTrustedPoe2ReferenceBundleShape(raw: unknown): raw is Poe2ReferenceBundle {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    typeof raw.patch !== "string" ||
    raw.patch.trim().length === 0 ||
    !Array.isArray(raw.entries)
  ) {
    return false;
  }
  if (raw.entries.length === 0) {
    return true;
  }
  const first: unknown = raw.entries[0];
  return (
    isRecord(first) &&
    typeof first.kind === "string" &&
    typeof first.slug === "string" &&
    typeof first.name === "string" &&
    typeof first.summary === "string" &&
    typeof first.source === "string"
  );
}

export function parsePoe2ReferenceBundleFast(
  raw: unknown,
  trustedSsot: boolean,
): Poe2ReferenceBundle {
  if (trustedSsot && isTrustedPoe2ReferenceBundleShape(raw)) {
    // Preserve exact Poe2ReferenceEntrySchema key order (kind, slug, name, nameZh?, group?, summary, aliases?, source)
    // without running per-entry Zod validation.
    const entries = raw.entries.map((entry) => ({
      kind: entry.kind,
      slug: entry.slug,
      name: entry.name,
      ...(entry.nameZh !== undefined ? { nameZh: entry.nameZh } : {}),
      ...(entry.group !== undefined ? { group: entry.group } : {}),
      summary: entry.summary,
      ...(entry.aliases !== undefined ? { aliases: entry.aliases } : {}),
      source: entry.source,
    }));
    return {
      schemaVersion: raw.schemaVersion,
      patch: raw.patch,
      entries,
    };
  }
  return Poe2ReferenceBundleSchema.parse(raw);
}

function isTrustedCookbookRuntimeBundleShape(raw: unknown): raw is CookbookRuntimeBundle {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    typeof raw.generatedFrom !== "string" ||
    raw.generatedFrom.length === 0 ||
    !isRecord(raw.counts) ||
    typeof raw.counts.total !== "number" ||
    !Array.isArray(raw.entries) ||
    !Array.isArray(raw.archived)
  ) {
    return false;
  }
  if (raw.entries.length === 0) {
    return true;
  }
  const first: unknown = raw.entries[0];
  return (
    isRecord(first) &&
    typeof first.slug === "string" &&
    typeof first.title === "string" &&
    typeof first.summary === "string" &&
    typeof first.status === "string" &&
    isRecord(first.triggers)
  );
}

export function parseCookbookRuntimeBundleFast(
  raw: unknown,
  trustedSsot: boolean,
): CookbookRuntimeBundle {
  if (trustedSsot && isTrustedCookbookRuntimeBundleShape(raw)) {
    return raw;
  }
  return CookbookRuntimeBundleSchema.parse(raw);
}

function isTrustedAffinityCatalogShape(raw: unknown): raw is AffinityCatalog {
  if (
    !isRecord(raw) ||
    typeof raw.version !== "string" ||
    raw.version.length === 0 ||
    typeof raw.source !== "string" ||
    typeof raw.equippedRuleEn !== "string" ||
    typeof raw.equippedRuleCn !== "string" ||
    !Array.isArray(raw.entries) ||
    raw.entries.length === 0
  ) {
    return false;
  }
  const first: unknown = raw.entries[0];
  return (
    isRecord(first) &&
    typeof first.statId === "string" &&
    typeof first.key === "string" &&
    typeof first.tier === "string" &&
    Array.isArray(first.requiredTags) &&
    Array.isArray(first.thresholds) &&
    Array.isArray(first.conflictFlags)
  );
}

export function parseAffinityCatalogFast(raw: unknown, trustedSsot: boolean): AffinityCatalog {
  if (trustedSsot && isTrustedAffinityCatalogShape(raw)) {
    return raw;
  }
  return parseAffinityCatalog(raw);
}

function isFactCategory(value: unknown): value is FactCard["category"] {
  return typeof value === "string" && VALID_FACT_CATEGORIES.has(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }
  for (const item of value) {
    if (typeof item !== "string") {
      return false;
    }
  }
  return true;
}

/**
 * Fast-path parser for built-in SSOT `mechanics_facts.json` that avoids per-card Zod overhead
 * while preserving exact `FactCard` construction and falling back to full Zod on any shape anomaly
 * or external/custom file.
 */
export function parseFactCardsFast(rawText: string, trustedSsot: boolean): FactCard[] {
  if (!trustedSsot) {
    return parseFactCards(rawText);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return parseFactCards(rawText);
  }
  if (!Array.isArray(parsed)) {
    return parseFactCards(parsed);
  }
  const cards: FactCard[] = [];
  for (const item of parsed) {
    if (
      !isRecord(item) ||
      typeof item.slug !== "string" ||
      typeof item.title !== "string" ||
      !isFactCategory(item.category) ||
      !isStringArray(item.tags) ||
      typeof item.poe1_or_stale_trap !== "string" ||
      typeof item.poe2_live_rule !== "string" ||
      typeof item.formula_expr !== "string" ||
      typeof item.source_ref !== "string" ||
      typeof item.patch_verified !== "string" ||
      (item.review_date !== undefined && typeof item.review_date !== "string")
    ) {
      return parseFactCards(parsed);
    }
    cards.push({
      slug: item.slug,
      title: item.title,
      category: item.category,
      tags: item.tags,
      poe1OrStaleTrap: item.poe1_or_stale_trap,
      poe2LiveRule: item.poe2_live_rule,
      formulaExpr: item.formula_expr,
      sourceRef: item.source_ref,
      patchVerified: item.patch_verified,
      ...(item.review_date !== undefined ? { reviewDate: item.review_date } : {}),
    });
  }
  return cards;
}
