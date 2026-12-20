// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import {
  buildHanScriptSets,
  type HanScriptSets,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
} from "../common/han_script.js";
import {
  buildGemOccupancy,
  collidesWithOtherSkill,
  foldHanForGemKey,
  loadDefaultHanFoldMap,
  POE1_GEM_SUPPORT_SUFFIX_RE,
  registerGemOccupancy,
} from "../common/pobtools_zh.js";
import { type WegameRunesGemsDoc, WegameRunesGemsDocSchema } from "../common/schemas.js";
import { findInjectionHits } from "../cookbook/security.js";
import {
  isValidPoe2dbZhName,
  normalizePoe2dbSlugKey,
  sanitizeDiagnosticText,
} from "./html_parser.js";

export const Poe2ReferenceKindDocSchema = z.enum(["keyword", "ascendancy", "keystone", "unique"]);
export type Poe2ReferenceKindDoc = z.infer<typeof Poe2ReferenceKindDocSchema>;

export const Poe2ReferenceSourceDocSchema = z.enum([
  "poe2db_1_0",
  "pob2_tree_1_0",
  "pob2_uniques_1_0",
]);

export const Poe2ReferenceEntryDocSchema = z
  .object({
    kind: Poe2ReferenceKindDocSchema,
    slug: z.string().trim().min(1),
    name: z.string().trim().min(1),
    nameZh: z.string().trim().min(1).exactOptional(),
    group: z.string().trim().min(1).exactOptional(),
    summary: z.string().trim().min(1),
    aliases: z.array(z.string().trim().min(1)).min(1).readonly().exactOptional(),
    source: Poe2ReferenceSourceDocSchema,
  })
  .strict();
export type Poe2ReferenceEntryDoc = z.infer<typeof Poe2ReferenceEntryDocSchema>;

export const Poe2ReferenceBundleDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().trim().min(1),
    entries: z.array(Poe2ReferenceEntryDocSchema).readonly(),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    const seenSlugs = new Set<string>();
    for (let i = 0; i < bundle.entries.length; i += 1) {
      const entry = bundle.entries[i];
      if (entry === undefined) {
        continue;
      }
      const key = entry.slug.toLowerCase();
      if (seenSlugs.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "slug"],
          message: `Duplicate PoE2 reference slug '${entry.slug}'`,
        });
      } else {
        seenSlugs.add(key);
      }
    }
  });
export type Poe2ReferenceBundleDoc = z.infer<typeof Poe2ReferenceBundleDocSchema>;

export interface Poe2dbWegameOverlay {
  readonly gemsCn: ReadonlyMap<string, string>;
  readonly gemsTw: ReadonlyMap<string, string>;
  readonly runesCn?: ReadonlyMap<string, string> | undefined;
  readonly runesTw?: ReadonlyMap<string, string> | undefined;
  readonly hanFoldMap?: ReadonlyMap<string, string> | undefined;
}

export interface WegameOverlayStats {
  readonly gemsTotal: number;
  readonly gemsBeforeEmptyCn: number;
  readonly gemsAfterEmptyCn: number;
  readonly gemsFilledCn: number;
  readonly gemsCollisionSkippedCn: number;
  readonly gemsBeforeEmptyTw: number;
  readonly gemsAfterEmptyTw: number;
  readonly gemsFilledTw: number;
  readonly gemsCollisionSkippedTw: number;
  readonly runesTotal: number;
  readonly runesBeforeEmptyCn: number;
  readonly runesAfterEmptyCn: number;
  readonly runesFilledCn: number;
  readonly runesBeforeEmptyTw: number;
  readonly runesAfterEmptyTw: number;
  readonly runesFilledTw: number;
  readonly preservedExistingGemCn: number;
  readonly preservedExistingGemTw: number;
  readonly preservedExistingRuneCn: number;
  readonly preservedExistingRuneTw: number;
}

export interface ApplyWegameOverlayResult {
  readonly doc: WegameRunesGemsDoc;
  readonly stats: WegameOverlayStats;
}

function assertSafeOverlayZh(label: string, value: string): string {
  const clean = value.trim();
  const injectionHits = findInjectionHits(clean);
  if (injectionHits.length > 0) {
    throw new Error(
      `Refusing unsafe PoE2DB translation for '${sanitizeDiagnosticText(label, 64)}': tripped security guardrail (${injectionHits.join(", ")}).`,
    );
  }
  return clean;
}

function overlayWegameRunes(
  runes: WegameRunesGemsDoc["runes"],
  overlay: Poe2dbWegameOverlay,
  scriptSets: HanScriptSets,
): {
  readonly updatedRunes: Array<[string, string, string]>;
  readonly runesBeforeEmptyCn: number;
  readonly runesAfterEmptyCn: number;
  readonly runesFilledCn: number;
  readonly runesBeforeEmptyTw: number;
  readonly runesAfterEmptyTw: number;
  readonly runesFilledTw: number;
  readonly preservedExistingRuneCn: number;
  readonly preservedExistingRuneTw: number;
} {
  let runesBeforeEmptyCn = 0;
  let runesAfterEmptyCn = 0;
  let runesFilledCn = 0;
  let runesBeforeEmptyTw = 0;
  let runesAfterEmptyTw = 0;
  let runesFilledTw = 0;
  let preservedExistingRuneCn = 0;
  let preservedExistingRuneTw = 0;

  const updatedRunes: Array<[string, string, string]> = runes.map((row) => {
    const [name, rawCn, rawTw] = row;
    const slugKey = normalizePoe2dbSlugKey(name);

    let nextCn = rawCn;
    const trimmedRuneCn = rawCn.trim();
    const runeCnNeedsRepair =
      trimmedRuneCn.length === 0 || hasStrictTraditionalHan(trimmedRuneCn, scriptSets);
    if (!runeCnNeedsRepair) {
      preservedExistingRuneCn += 1;
    } else {
      if (trimmedRuneCn.length === 0) {
        runesBeforeEmptyCn += 1;
      }
      const candidate = overlay.runesCn?.get(slugKey);
      if (candidate !== undefined && isValidPoe2dbZhName(candidate)) {
        const safeCn = assertSafeOverlayZh(`rune:${name}:zh_cn`, candidate);
        if (!hasStrictTraditionalHan(safeCn, scriptSets)) {
          nextCn = safeCn;
          runesFilledCn += 1;
        } else if (trimmedRuneCn.length === 0) {
          runesAfterEmptyCn += 1;
        } else {
          preservedExistingRuneCn += 1;
        }
      } else if (trimmedRuneCn.length === 0) {
        runesAfterEmptyCn += 1;
      } else {
        preservedExistingRuneCn += 1;
      }
    }

    let nextTw = rawTw;
    const trimmedRuneTw = rawTw.trim();
    const runeTwNeedsRepair =
      trimmedRuneTw.length === 0 || hasStrictSimplifiedHan(trimmedRuneTw, scriptSets);
    if (!runeTwNeedsRepair) {
      preservedExistingRuneTw += 1;
    } else {
      if (trimmedRuneTw.length === 0) {
        runesBeforeEmptyTw += 1;
      }
      const candidate = overlay.runesTw?.get(slugKey);
      if (candidate !== undefined && isValidPoe2dbZhName(candidate)) {
        const safeTw = assertSafeOverlayZh(`rune:${name}:zh_tw`, candidate);
        if (!hasStrictSimplifiedHan(safeTw, scriptSets)) {
          nextTw = safeTw;
          runesFilledTw += 1;
        } else if (trimmedRuneTw.length === 0) {
          runesAfterEmptyTw += 1;
        } else {
          preservedExistingRuneTw += 1;
        }
      } else if (trimmedRuneTw.length === 0) {
        runesAfterEmptyTw += 1;
      } else {
        preservedExistingRuneTw += 1;
      }
    }

    return [name, nextCn, nextTw];
  });

  return {
    updatedRunes,
    runesBeforeEmptyCn,
    runesAfterEmptyCn,
    runesFilledCn,
    runesBeforeEmptyTw,
    runesAfterEmptyTw,
    runesFilledTw,
    preservedExistingRuneCn,
    preservedExistingRuneTw,
  };
}

/**
 * Fills empty `zh_cn` / `zh_tw` slots in `wegame_runes_gems.json.gz`, repairs PoE1-inherited
 * support suffix labels (`（辅）` / `(辅)` / `辅助` / `輔助`), and repairs cross-script
 * contamination (`zh_cn` with strictly-Traditional chars or `zh_tw` with strictly-Simplified
 * chars) when `poe2db.tw` supplies an authoritative same-realm name. Authentic `zh_tw` names
 * are preserved verbatim (never simplified via `foldHanLite`), and candidate gem labels that
 * would collide under Han-folded same-`isSupport` lookup with another distinct `skillId` are
 * skipped.
 */
export function applyPoe2dbOverlayToWegameRunesGems(
  rawDoc: WegameRunesGemsDoc,
  overlay: Poe2dbWegameOverlay,
): ApplyWegameOverlayResult {
  const input = WegameRunesGemsDocSchema.parse(rawDoc);
  const hanFoldMap = overlay.hanFoldMap ?? loadDefaultHanFoldMap();
  const scriptSets = buildHanScriptSets(hanFoldMap);

  const occupancy = buildGemOccupancy(input.gems, hanFoldMap);

  let gemsBeforeEmptyCn = 0;
  let gemsAfterEmptyCn = 0;
  let gemsFilledCn = 0;
  let gemsCollisionSkippedCn = 0;
  let gemsBeforeEmptyTw = 0;
  let gemsAfterEmptyTw = 0;
  let gemsFilledTw = 0;
  let gemsCollisionSkippedTw = 0;
  let preservedExistingGemCn = 0;
  let preservedExistingGemTw = 0;

  const updatedGems: Array<[string, number, string, string, string, number, string, string]> =
    input.gems.map((row) => {
      const [name, isSupport, gameId, grantedEffectId, variantId, isItemGranted, rawCn, rawTw] =
        row;
      const slugKey = normalizePoe2dbSlugKey(name);

      let nextCn = rawCn;
      const trimmedCn = rawCn.trim();
      const cnNeedsRepair =
        trimmedCn.length === 0 ||
        POE1_GEM_SUPPORT_SUFFIX_RE.test(trimmedCn) ||
        hasStrictTraditionalHan(trimmedCn, scriptSets);
      if (!cnNeedsRepair) {
        preservedExistingGemCn += 1;
      } else {
        if (trimmedCn.length === 0) {
          gemsBeforeEmptyCn += 1;
        }
        const candidate = overlay.gemsCn.get(slugKey);
        if (candidate !== undefined && isValidPoe2dbZhName(candidate)) {
          const safeCn = assertSafeOverlayZh(`gem:${name}:zh_cn`, candidate);
          const sameFoldedCn =
            trimmedCn.length > 0 &&
            foldHanForGemKey(safeCn, hanFoldMap) === foldHanForGemKey(trimmedCn, hanFoldMap);
          if (
            hasStrictTraditionalHan(safeCn, scriptSets) ||
            (!sameFoldedCn &&
              collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, safeCn, hanFoldMap))
          ) {
            gemsCollisionSkippedCn += 1;
            if (trimmedCn.length === 0) {
              gemsAfterEmptyCn += 1;
            } else {
              preservedExistingGemCn += 1;
            }
          } else {
            nextCn = safeCn;
            registerGemOccupancy(occupancy, isSupport, grantedEffectId, nextCn, hanFoldMap);
            gemsFilledCn += 1;
          }
        } else if (trimmedCn.length === 0) {
          gemsAfterEmptyCn += 1;
        } else {
          preservedExistingGemCn += 1;
        }
      }

      let nextTw = rawTw;
      const trimmedTw = rawTw.trim();
      const twNeedsRepair =
        trimmedTw.length === 0 ||
        POE1_GEM_SUPPORT_SUFFIX_RE.test(trimmedTw) ||
        hasStrictSimplifiedHan(trimmedTw, scriptSets);
      if (!twNeedsRepair) {
        preservedExistingGemTw += 1;
      } else {
        if (trimmedTw.length === 0) {
          gemsBeforeEmptyTw += 1;
        }
        const candidate = overlay.gemsTw.get(slugKey);
        if (candidate !== undefined && isValidPoe2dbZhName(candidate)) {
          const safeTw = assertSafeOverlayZh(`gem:${name}:zh_tw`, candidate);
          const sameFoldedTw =
            trimmedTw.length > 0 &&
            foldHanForGemKey(safeTw, hanFoldMap) === foldHanForGemKey(trimmedTw, hanFoldMap);
          if (
            hasStrictSimplifiedHan(safeTw, scriptSets) ||
            (!sameFoldedTw &&
              collidesWithOtherSkill(occupancy, isSupport, grantedEffectId, safeTw, hanFoldMap))
          ) {
            gemsCollisionSkippedTw += 1;
            if (trimmedTw.length === 0) {
              gemsAfterEmptyTw += 1;
            } else {
              // If collision forced retaining a legacy TW support label corrupted by foldHanLite
              // (`腐化辅助` -> `腐化輔助`), restore the Traditional suffix char without altering
              // the folded lookup key.
              if (trimmedTw.includes("辅")) {
                nextTw = trimmedTw.replaceAll("辅", "輔");
                registerGemOccupancy(occupancy, isSupport, grantedEffectId, nextTw, hanFoldMap);
              }
              preservedExistingGemTw += 1;
            }
          } else {
            nextTw = safeTw;
            registerGemOccupancy(occupancy, isSupport, grantedEffectId, nextTw, hanFoldMap);
            gemsFilledTw += 1;
          }
        } else if (trimmedTw.length === 0) {
          gemsAfterEmptyTw += 1;
        } else {
          preservedExistingGemTw += 1;
        }
      }

      return [name, isSupport, gameId, grantedEffectId, variantId, isItemGranted, nextCn, nextTw];
    });

  const runeRes = overlayWegameRunes(input.runes, overlay, scriptSets);

  const nextSource = input.source.includes("poe2db.tw")
    ? input.source
    : `${input.source}; poe2db.tw`;

  const doc = WegameRunesGemsDocSchema.parse({
    version: input.version,
    source: nextSource,
    bases: [...input.bases],
    runes: runeRes.updatedRunes,
    gems: updatedGems,
  });

  return {
    doc,
    stats: {
      gemsTotal: doc.gems.length,
      gemsBeforeEmptyCn,
      gemsAfterEmptyCn,
      gemsFilledCn,
      gemsCollisionSkippedCn,
      gemsBeforeEmptyTw,
      gemsAfterEmptyTw,
      gemsFilledTw,
      gemsCollisionSkippedTw,
      runesTotal: doc.runes.length,
      runesBeforeEmptyCn: runeRes.runesBeforeEmptyCn,
      runesAfterEmptyCn: runeRes.runesAfterEmptyCn,
      runesFilledCn: runeRes.runesFilledCn,
      runesBeforeEmptyTw: runeRes.runesBeforeEmptyTw,
      runesAfterEmptyTw: runeRes.runesAfterEmptyTw,
      runesFilledTw: runeRes.runesFilledTw,
      preservedExistingGemCn,
      preservedExistingGemTw,
      preservedExistingRuneCn: runeRes.preservedExistingRuneCn,
      preservedExistingRuneTw: runeRes.preservedExistingRuneTw,
    },
  };
}

export interface Poe2dbReferenceOverlay {
  readonly keywordCn?: ReadonlyMap<string, string> | undefined;
  readonly ascendancyCn: ReadonlyMap<string, string>;
  readonly keystoneCn: ReadonlyMap<string, string>;
  readonly uniqueCn: ReadonlyMap<string, string>;
  readonly fallbackCn?: ReadonlyMap<string, string> | undefined;
  readonly hanFoldMap?: ReadonlyMap<string, string> | undefined;
  readonly preserveSlugs?: ReadonlySet<string> | undefined;
}

export interface ReferenceKindCounts {
  readonly total: number;
  readonly beforeMissingZh: number;
  readonly filledZh: number;
  readonly repairedTradZh: number;
  readonly afterMissingZh: number;
}

export interface ReferenceOverlayStats {
  readonly total: number;
  readonly beforeMissingZh: number;
  readonly filledZh: number;
  readonly repairedTradZh: number;
  readonly afterMissingZh: number;
  readonly byKind: Readonly<Record<Poe2ReferenceKindDoc, ReferenceKindCounts>>;
  readonly missingSlugs: readonly string[];
}

export interface ApplyReferenceOverlayResult {
  readonly bundle: Poe2ReferenceBundleDoc;
  readonly stats: ReferenceOverlayStats;
}

export function stripUniqueSlugPrefix(slug: string): string {
  return slug.replace(/^unq_/i, "");
}

function stripKeywordSlugPrefix(slug: string): string {
  return slug.replace(/^kw_/i, "");
}

/**
 * Derives a `poe2db.tw/cn/<Slug>` page segment for a unique reference card whose
 * `name` includes a trailing base type (e.g. `unq_from_nothing` + `"From Nothing Diamond"`
 * -> `"From_Nothing"`).
 */
export function resolvePoe2dbSinglePageSlug(entry: Poe2ReferenceEntryDoc): string {
  const bareSlug = stripUniqueSlugPrefix(entry.slug);
  const slugWords = bareSlug.split("_").filter((w) => w.length > 0);
  const nameWords = entry.name
    .replace(/[’']/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 0);
  if (slugWords.length > 0 && nameWords.length >= slugWords.length) {
    const prefix = nameWords.slice(0, slugWords.length);
    const matches = prefix.every(
      (w, idx) => w.toLowerCase() === (slugWords[idx] ?? "").toLowerCase(),
    );
    if (matches) {
      return prefix.join("_");
    }
  }
  return slugWords.map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`).join("_");
}

function lookupReferenceZh(
  entry: Poe2ReferenceEntryDoc,
  overlay: Poe2dbReferenceOverlay,
): string | undefined {
  const nameKey = normalizePoe2dbSlugKey(entry.name);
  if (entry.kind === "keyword") {
    const slugKey = normalizePoe2dbSlugKey(stripKeywordSlugPrefix(entry.slug));
    return overlay.keywordCn?.get(nameKey) ?? overlay.keywordCn?.get(slugKey);
  }
  if (entry.kind === "ascendancy") {
    return overlay.ascendancyCn.get(nameKey);
  }
  if (entry.kind === "keystone") {
    return overlay.keystoneCn.get(nameKey);
  }
  if (entry.kind === "unique") {
    const slugKey = normalizePoe2dbSlugKey(stripUniqueSlugPrefix(entry.slug));
    return (
      overlay.uniqueCn.get(nameKey) ??
      overlay.uniqueCn.get(slugKey) ??
      overlay.fallbackCn?.get(nameKey) ??
      overlay.fallbackCn?.get(slugKey)
    );
  }
  return undefined;
}

/**
 * Fills missing `nameZh` and replaces Traditional-Han-contaminated `nameZh` across `keyword`,
 * `ascendancy`, `keystone`, and `unique` reference cards using official `poe2db.tw/cn` labels
 * without altering clean existing Simplified `nameZh` or any English metadata fields.
 */
export function applyPoe2dbOverlayToReferenceBundle(
  rawBundle: Poe2ReferenceBundleDoc,
  overlay: Poe2dbReferenceOverlay,
): ApplyReferenceOverlayResult {
  const input = Poe2ReferenceBundleDocSchema.parse(rawBundle);
  const hanFoldMap = overlay.hanFoldMap ?? loadDefaultHanFoldMap();
  const scriptSets = buildHanScriptSets(hanFoldMap);

  const counters: Record<
    Poe2ReferenceKindDoc,
    {
      total: number;
      beforeMissingZh: number;
      filledZh: number;
      repairedTradZh: number;
      afterMissingZh: number;
    }
  > = {
    keyword: { total: 0, beforeMissingZh: 0, filledZh: 0, repairedTradZh: 0, afterMissingZh: 0 },
    ascendancy: { total: 0, beforeMissingZh: 0, filledZh: 0, repairedTradZh: 0, afterMissingZh: 0 },
    keystone: { total: 0, beforeMissingZh: 0, filledZh: 0, repairedTradZh: 0, afterMissingZh: 0 },
    unique: { total: 0, beforeMissingZh: 0, filledZh: 0, repairedTradZh: 0, afterMissingZh: 0 },
  };
  const missingSlugs: string[] = [];

  const updatedEntries: Poe2ReferenceEntryDoc[] = input.entries.map((entry) => {
    const bucket = counters[entry.kind];
    bucket.total += 1;
    if (overlay.preserveSlugs?.has(entry.slug) === true) {
      return entry;
    }
    const existingZh = entry.nameZh?.trim() ?? "";
    const isMissing = existingZh.length === 0;
    const hasTrad = !isMissing && hasStrictTraditionalHan(existingZh, scriptSets);
    if (!isMissing && !hasTrad) {
      return entry;
    }
    if (isMissing) {
      bucket.beforeMissingZh += 1;
    }

    const candidate = lookupReferenceZh(entry, overlay);
    if (candidate === undefined || !isValidPoe2dbZhName(candidate)) {
      if (isMissing) {
        bucket.afterMissingZh += 1;
        missingSlugs.push(entry.slug);
      }
      return entry;
    }

    const cleanZh = candidate.trim();
    const injectionHits = findInjectionHits(cleanZh);
    if (injectionHits.length > 0) {
      throw new Error(
        `Refusing unsafe PoE2DB nameZh for '${sanitizeDiagnosticText(entry.slug, 64)}': tripped security guardrail (${injectionHits.join(", ")}).`,
      );
    }
    if (hasStrictTraditionalHan(cleanZh, scriptSets)) {
      if (isMissing) {
        bucket.afterMissingZh += 1;
        missingSlugs.push(entry.slug);
      }
      return entry;
    }

    if (isMissing) {
      bucket.filledZh += 1;
      return {
        ...entry,
        nameZh: cleanZh,
      };
    }

    bucket.repairedTradZh += 1;
    const oldFolded = foldHanForGemKey(existingZh, hanFoldMap);
    const newFolded = foldHanForGemKey(cleanZh, hanFoldMap);
    if (oldFolded !== newFolded && existingZh.length > 0) {
      const nextAliases = [...(entry.aliases ?? [])];
      if (!nextAliases.includes(existingZh)) {
        nextAliases.push(existingZh);
      }
      return {
        ...entry,
        nameZh: cleanZh,
        aliases: nextAliases,
      };
    }
    return {
      ...entry,
      nameZh: cleanZh,
    };
  });

  const bundle = Poe2ReferenceBundleDocSchema.parse({
    schemaVersion: input.schemaVersion,
    patch: input.patch,
    entries: updatedEntries,
  });

  const kinds: readonly Poe2ReferenceKindDoc[] = ["keyword", "ascendancy", "keystone", "unique"];
  let beforeMissingZh = 0;
  let filledZh = 0;
  let repairedTradZh = 0;
  let afterMissingZh = 0;
  for (const k of kinds) {
    beforeMissingZh += counters[k].beforeMissingZh;
    filledZh += counters[k].filledZh;
    repairedTradZh += counters[k].repairedTradZh;
    afterMissingZh += counters[k].afterMissingZh;
  }

  return {
    bundle,
    stats: {
      total: bundle.entries.length,
      beforeMissingZh,
      filledZh,
      repairedTradZh,
      afterMissingZh,
      byKind: counters,
      missingSlugs,
    },
  };
}
