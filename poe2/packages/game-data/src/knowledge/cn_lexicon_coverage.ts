// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "@pob4agents/core";

/**
 * Coverage of the CN lexicon against the official CN Trade2 snapshot.
 *
 * The pipeline refreshes `wegame_cn_stat_patch.json.gz` on every CN update, but
 * nothing reports how much of the official CN list the shipped lexicon actually
 * covers. A drop in coverage is invisible until a build fails to import.
 *
 * This module computes the report from the shipped SSOT bundles, so it answers
 * "how complete is the CN lexicon right now" from the runtime itself.
 */

/** One measured dimension of the CN lexicon. */
export interface CnLexiconCoverageDimension {
  readonly id: string;
  /** What the dimension counts. */
  readonly label: string;
  /** Whether the official snapshot was available, so the dimension could be measured. */
  readonly measurable: boolean;
  /** How many entries the official CN snapshot lists. */
  readonly official: number;
  /** How many of those the shipped lexicon covers. */
  readonly covered: number;
  /**
   * The covered share, 0..1, or null when the dimension could not be measured.
   *
   * An unmeasurable dimension must never read as a healthy one: a missing
   * snapshot is not 100% coverage.
   */
  readonly ratio: number | null;
  /** How many official entries are missing in total. */
  readonly missing: number;
  /** Official entries the lexicon does not cover (capped sample). */
  readonly missingSample: readonly string[];
}

export interface CnLexiconCoverageReport {
  readonly game: "poe2";
  readonly source: string;
  /** What the numbers measure, so a reader does not over-read them. */
  readonly dimensions: readonly CnLexiconCoverageDimension[];
  /** The weakest measurable dimension, or null when none could be measured. */
  readonly weakest: CnLexiconCoverageDimension | null;
  /**
   * The smallest covered share across the measurable dimensions, or null when
   * no dimension could be measured.
   */
  readonly weakestRatio: number | null;
  readonly warnings: readonly string[];
}

const MAX_MISSING_SAMPLE = 20;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * The official CN stat texts, from `trade2_meta/cn_stats.json`.
 *
 * The document is `{ result: [{ id, label, entries: [{ id, text, type }] }] }`,
 * so the texts live one level below the category.
 */
function readOfficialStatTexts(raw: unknown): readonly string[] {
  if (!isRecord(raw)) return [];
  const result = raw.result;
  if (!Array.isArray(result)) return [];
  const texts: string[] = [];
  for (const category of result) {
    if (!isRecord(category)) continue;
    const entries = category.entries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      if (isNonEmptyString(entry.text)) {
        texts.push(entry.text);
      }
    }
  }
  return texts;
}

/**
 * The official CN item names, from `trade2_meta/cn_items.json`.
 *
 * The document is `{ result: [{ id, label, entries: [{ type }] }] }`; the `type`
 * is the CN name of the base.
 */
function readOfficialItemNames(raw: unknown): readonly string[] {
  if (!isRecord(raw)) return [];
  const result = raw.result;
  if (!Array.isArray(result)) return [];
  const names: string[] = [];
  for (const category of result) {
    if (!isRecord(category)) continue;
    const entries = category.entries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      if (isNonEmptyString(entry.type)) {
        names.push(entry.type);
      }
    }
  }
  return names;
}

function dimension(
  id: string,
  label: string,
  official: readonly string[],
  isCovered: (entry: string) => boolean,
): CnLexiconCoverageDimension {
  const missing: string[] = [];
  let covered = 0;
  for (const entry of official) {
    if (isCovered(entry)) {
      covered += 1;
    } else {
      missing.push(entry);
    }
  }
  const measurable = official.length > 0;
  return {
    id,
    label,
    measurable,
    official: official.length,
    covered,
    ratio: measurable ? covered / official.length : null,
    missing: missing.length,
    missingSample: missing.slice(0, MAX_MISSING_SAMPLE),
  };
}

export interface CnLexiconCoverageInput {
  /** The official CN stats (`trade2_meta/cn_stats.json`). */
  readonly cnStats: unknown;
  /** The official CN items (`trade2_meta/cn_items.json`). */
  readonly cnItems: unknown;
  /** The shipped CN stat patch (`wegame_cn_stat_patch.json.gz`). */
  readonly cnStatPatch: unknown;
  /** The shipped base localisation (`poe2_craft_l10n.json.gz`). */
  readonly craftL10n: unknown;
  /** The shipped base catalog (`poe2_en_bases.json.gz`). */
  readonly enBases: unknown;
}

/**
 * Compute the CN lexicon coverage report.
 *
 * @param input - the SSOT documents to measure.
 * @returns the per-dimension report.
 */
export function computeCnLexiconCoverage(input: CnLexiconCoverageInput): CnLexiconCoverageReport {
  const warnings: string[] = [];

  const officialStatTexts = readOfficialStatTexts(input.cnStats);
  const officialItemNames = readOfficialItemNames(input.cnItems);

  const patch = isRecord(input.cnStatPatch) ? input.cnStatPatch : {};
  const templates = isRecord(patch.templates) ? patch.templates : {};
  const craftL10n = isRecord(input.craftL10n) ? input.craftL10n : {};
  const zhToBase = isRecord(craftL10n.zh_to_base) ? craftL10n.zh_to_base : {};
  const enBases = isRecord(input.enBases) ? input.enBases : {};

  const dimensions: CnLexiconCoverageDimension[] = [
    dimension(
      "stat-texts",
      "official CN stat texts the patch can translate (exact key match)",
      officialStatTexts,
      (text) => Object.hasOwn(templates, text),
    ),
    dimension(
      "item-names",
      "official CN item names with a shipped base name (share of the official snapshot, not of all CN item names)",
      officialItemNames,
      (name) => {
        const en = zhToBase[name];
        return isNonEmptyString(en) && Object.hasOwn(enBases, en);
      },
    ),
  ];

  for (const entry of dimensions) {
    if (!entry.measurable) {
      warnings.push(
        `The CN '${entry.id}' dimension could not be measured: the official list was missing or empty.`,
      );
    }
  }

  // Only measurable dimensions can be compared. A missing snapshot must not
  // contribute a ratio, and must not make the report look healthy.
  const measurable = dimensions.filter((entry) => entry.measurable);
  let weakest: CnLexiconCoverageDimension | null = null;
  for (const entry of measurable) {
    if (weakest === null || (entry.ratio ?? 0) < (weakest.ratio ?? 0)) {
      weakest = entry;
    }
  }
  const weakestRatio = weakest === null || weakest.ratio === null ? null : weakest.ratio;

  return {
    game: "poe2",
    source: "assets/data (wegame_cn_stat_patch.json.gz, poe2_craft_l10n.json.gz, trade2_meta/cn_*)",
    dimensions,
    weakest,
    weakestRatio,
    warnings,
  };
}
