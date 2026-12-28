// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, hasCjk, ownValue } from "@pob4agents/core";
import {
  checkPoe1BaseHallucination,
  expandActiveBasePrefixCandidates,
  stripActiveBasePrefixes,
} from "@pob4agents/game-data";

/**
 * Pure isomorphic CraftDataStore: lazy per-slug ModsView compilation, lever registry,
 * inspector slug index, and tri-realm base resolution (#34-B3, #34-B6).
 * Zero `node:*` imports.
 */

import { assertRareCraftableBase, UnknownBaseError } from "../rules/errors.js";
import { CRAFT_VERSION_RULES } from "../rules/version_rules.js";
import type {
  AffixSide,
  BaseItemEntry,
  BaseResolutionResult,
  LeverEntry,
  ModEntry,
} from "../types.js";
import {
  buildStaticLevers,
  classifyItemCategory,
  detectStaleBasePrefix,
  makeStaleBaseWarning,
  SPECIAL_BASE_SPECS,
  ZH_BASE_ALIASES,
} from "./base_catalog.js";
import { type CompiledModPoolIndex, compileModPoolIndex } from "./bitmask_index.js";
import { CraftL10nIndex } from "./l10n_index.js";
import type { CraftingDataCatalog } from "./schemas.js";
import {
  collectForcedLevers,
  compileSlugMods,
  normKey,
  slotLimitsForSlug,
  stripNumbersToPattern,
} from "./slug_compiler.js";
import type { CraftStorePrecompiledSnapshot } from "./store_snapshot.js";

export const EXPECTED_GAME_PATCH = CRAFT_VERSION_RULES.patch;

export interface InspectorSlugIndex {
  readonly patMap: ReadonlyMap<string, readonly ModEntry[]>;
  readonly hybridSublinePats: ReadonlySet<string>;
}

export class CraftDataStore {
  readonly patch: string;
  readonly patchMismatchWarning: string | null;
  readonly catalog: CraftingDataCatalog;
  readonly l10n: CraftL10nIndex;
  readonly measuredSlugs: ReadonlySet<string>;
  readonly removedLevers: ReadonlySet<string>;
  readonly dormantPoe1Orbs: ReadonlySet<string>;
  private readonly slugLowMap = new Map<string, string>();
  private readonly compiledBySlug = new Map<string, readonly ModEntry[]>();
  private readonly poolIndexByKey = new Map<string, CompiledModPoolIndex>();
  private readonly inspectorCache = new Map<string, InspectorSlugIndex>();
  private leversCache: readonly LeverEntry[] | null = null;
  private leversByKeyCache: ReadonlyMap<string, LeverEntry> | null = null;
  private globalPatCache: ReadonlySet<string> | null = null;
  private globalPatSideCache: ReadonlyMap<string, AffixSide | "ambiguous"> | null = null;

  constructor(catalog: CraftingDataCatalog, precompiled?: CraftStorePrecompiledSnapshot) {
    this.catalog = catalog;
    this.patch = catalog.modsView.patch || catalog.overrides.patch || "unknown";
    this.patchMismatchWarning =
      this.patch !== EXPECTED_GAME_PATCH
        ? `[待复核] 词缀权重包补丁版本 (${this.patch}) 与预期 ${EXPECTED_GAME_PATCH} 不一致，需复核。`
        : null;
    if (precompiled !== undefined) {
      this.l10n = new CraftL10nIndex(undefined, undefined, undefined, precompiled.l10n);
      for (const [k, v] of precompiled.slugLowMap) {
        this.slugLowMap.set(k, v);
      }
      this.measuredSlugs = new Set(precompiled.measuredSlugs);
      this.removedLevers = new Set(precompiled.removedLevers);
      this.dormantPoe1Orbs = new Set(precompiled.dormantPoe1Orbs);
      this.leversCache = Object.freeze([...precompiled.levers]);
      this.leversByKeyCache = new Map(precompiled.leversByKey);
      return;
    }
    this.l10n = new CraftL10nIndex(catalog.enBases, catalog.l10n, catalog.cnPatch);

    const measured = new Set<string>();
    for (const [slug, info] of Object.entries(catalog.modsView.classes)) {
      this.slugLowMap.set(slug.toLowerCase(), slug);
      if (info.has_measured_normal_weights) {
        measured.add(slug);
      }
    }
    this.measuredSlugs = measured;
    this.removedLevers = new Set(catalog.overrides.removed_levers_in_patch.map((x) => normKey(x)));
    this.dormantPoe1Orbs = new Set(
      catalog.overrides.dormant_poe1_currencies_blacklist.map((x) => normKey(x)),
    );
  }

  toPrecompiledSnapshot(): CraftStorePrecompiledSnapshot {
    this.ensureLevers();
    return {
      l10n: this.l10n.toSnapshot(),
      measuredSlugs: new Set(this.measuredSlugs),
      slugLowMap: new Map(this.slugLowMap),
      removedLevers: new Set(this.removedLevers),
      dormantPoe1Orbs: new Set(this.dormantPoe1Orbs),
      levers: Object.freeze([...(this.leversCache ?? [])]),
      leversByKey: new Map(this.leversByKeyCache ?? []),
    };
  }

  getCompiledPoolIndex(slug: string, sourcePool?: string): CompiledModPoolIndex {
    const key = sourcePool !== undefined ? `${slug}\0${sourcePool}` : `${slug}\0*`;
    const cached = this.poolIndexByKey.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const allMods = this.getModsForSlug(slug);
    const filtered =
      sourcePool === undefined
        ? allMods
        : Object.freeze(allMods.filter((m) => m.sourcePool === sourcePool));
    const index = compileModPoolIndex(filtered);
    this.poolIndexByKey.set(key, index);
    return index;
  }

  getModsForSlug(slug: string): readonly ModEntry[] {
    const cached = this.compiledBySlug.get(slug);
    if (cached !== undefined) {
      return cached;
    }
    const raw = this.catalog.modsView.classes[slug];
    if (raw === undefined) {
      return [];
    }
    const compiled = Object.freeze(compileSlugMods(slug, raw, this.catalog.overrides));
    this.compiledBySlug.set(slug, compiled);
    return compiled;
  }

  private ensureLevers(): void {
    if (this.leversCache !== null && this.leversByKeyCache !== null) {
      return;
    }
    const forcedByLever = collectForcedLevers(this.catalog.modsView.classes);
    const levers = buildStaticLevers();
    const seenIds = new Set(levers.map((lv) => lv.leverId));
    const sortedNames = [...forcedByLever.keys()].sort();
    for (const lname of sortedNames) {
      const rec = forcedByLever.get(lname);
      if (rec === undefined) {
        continue;
      }
      const lid = normKey(lname);
      if (seenIds.has(lid)) {
        continue;
      }
      seenIds.add(lid);
      const applies =
        rec.category === "essence"
          ? "magic->rare"
          : rec.category === "liquid_emotion"
            ? "rare_jewel->remove_1_add_1_forced"
            : "rare->remove_1_add_1_forced";
      levers.push({
        leverId: lid,
        name: lname,
        category: rec.category,
        isActiveDropInPatch: true,
        appliesToRarities: applies,
        targetClasses: [],
        maxItemLevel: null,
        minModLevelFloor: null,
        omenSideConstraint: null,
        omenBossConstraint: null,
        forcedMods: rec.forcedMods,
        description: "",
      });
    }
    const byKey = new Map<string, LeverEntry>();
    for (const lv of levers) {
      byKey.set(lv.leverId, lv);
      byKey.set(normKey(lv.name), lv);
    }
    this.leversCache = Object.freeze(levers);
    this.leversByKeyCache = byKey;
  }

  get levers(): readonly LeverEntry[] {
    this.ensureLevers();
    return this.leversCache ?? [];
  }

  get leversByKey(): ReadonlyMap<string, LeverEntry> {
    this.ensureLevers();
    return this.leversByKeyCache ?? new Map();
  }

  getInspectorSlugIndex(slug: string): InspectorSlugIndex {
    const cached = this.inspectorCache.get(slug);
    if (cached !== undefined) {
      return cached;
    }
    const buckets = new Map<string, ModEntry[]>();
    const hybridLines = new Set<string>();
    for (const m of this.getModsForSlug(slug)) {
      if (m.affixSide !== "prefix" && m.affixSide !== "suffix") {
        continue;
      }
      const pat = stripNumbersToPattern(m.statText);
      let list = buckets.get(pat);
      if (list === undefined) {
        list = [];
        buckets.set(pat, list);
      }
      list.push(m);
      if (m.statText.includes("\n")) {
        for (const rawLn of m.statText.split(/\r?\n/)) {
          const ln = rawLn.trim();
          if (ln.length > 0) {
            hybridLines.add(stripNumbersToPattern(ln));
          }
        }
      }
    }
    const res: InspectorSlugIndex = { patMap: buckets, hybridSublinePats: hybridLines };
    this.inspectorCache.set(slug, res);
    return res;
  }

  getGlobalModSideMap(): ReadonlyMap<string, AffixSide | "ambiguous"> {
    if (this.globalPatSideCache !== null) {
      return this.globalPatSideCache;
    }
    const sides = new Map<string, AffixSide | "ambiguous">();
    const recordSide = (pat: string, side: AffixSide): void => {
      const existing = sides.get(pat);
      if (existing === undefined) {
        sides.set(pat, side);
      } else if (existing !== side) {
        sides.set(pat, "ambiguous");
      }
    };
    for (const info of Object.values(this.catalog.modsView.classes)) {
      const lists = [
        info.pools.normal,
        info.pools.desecrated,
        info.pools.essence,
        info.pools.perfect_essence,
        info.pools.liquid,
      ];
      for (const list of lists) {
        for (const item of list) {
          if (item.gen_type_id !== 1 && item.gen_type_id !== 2) {
            continue;
          }
          if (item.stat_text.length === 0) {
            continue;
          }
          const side: AffixSide = item.gen_type_id === 1 ? "prefix" : "suffix";
          recordSide(stripNumbersToPattern(item.stat_text), side);
          if (item.stat_text.includes("\n")) {
            for (const rawLn of item.stat_text.split(/\r?\n/)) {
              const ln = rawLn.trim();
              if (ln.length > 0) {
                recordSide(stripNumbersToPattern(ln), side);
              }
            }
          }
        }
      }
    }
    this.globalPatSideCache = sides;
    return sides;
  }

  getGlobalModPatterns(): ReadonlySet<string> {
    if (this.globalPatCache !== null) {
      return this.globalPatCache;
    }
    this.globalPatCache = new Set(this.getGlobalModSideMap().keys());
    return this.globalPatCache;
  }

  private makeBaseEntry(
    name: string,
    slug: string,
    opts?: { readonly id?: string; readonly dropLevel?: number; readonly tags?: readonly string[] },
  ): BaseItemEntry {
    const [maxP, maxS] = slotLimitsForSlug(slug);
    return {
      id: opts?.id ?? `Base/${slug}/${normKey(name)}`,
      name,
      itemClass: slug,
      itemCategory: classifyItemCategory(slug),
      poe2dbSlug: slug,
      dropLevel: opts?.dropLevel ?? 1,
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      tags: opts?.tags ?? ["default"],
      implicits: [],
      hasMeasuredWeights: this.measuredSlugs.has(slug),
    };
  }

  private resolveCanonicalOrSpecial(canon: string, slug: string): BaseItemEntry {
    const spec = ownValue(SPECIAL_BASE_SPECS, canon.toLowerCase());
    if (spec !== undefined) {
      return this.makeBaseEntry(spec.name, spec.slug, {
        dropLevel: spec.dropLevel,
        tags: spec.tags,
      });
    }
    return this.makeBaseEntry(canon, slug);
  }

  private resolveAsciiFallback(rawEn: string): BaseResolutionResult | null {
    let stale: ReturnType<typeof detectStaleBasePrefix> = null;
    for (const candidate of expandActiveBasePrefixCandidates(rawEn)) {
      const hit = detectStaleBasePrefix(candidate);
      if (hit !== null) {
        stale = hit;
        break;
      }
    }
    const stripped = stripActiveBasePrefixes(stale !== null ? stale.strippedBase : rawEn.trim());
    const low = stripped.toLowerCase();
    const spec = ownValue(SPECIAL_BASE_SPECS, low);
    if (spec !== undefined) {
      return {
        base: this.makeBaseEntry(spec.name, spec.slug, {
          dropLevel: spec.dropLevel,
          tags: spec.tags,
        }),
        staleBaseWarning:
          stale !== null ? makeStaleBaseWarning(rawEn, stale.deprecatedPrefix, spec.name) : null,
        isLegacyPrecursorTablet: false,
      };
    }
    const slugProbe = stripped.replaceAll(" ", "_").toLowerCase();
    const matchedSlug = this.slugLowMap.get(slugProbe);
    if (matchedSlug !== undefined) {
      return {
        base: this.makeBaseEntry(stripped, matchedSlug, { id: `Slug/${matchedSlug}` }),
        staleBaseWarning:
          stale !== null ? makeStaleBaseWarning(rawEn, stale.deprecatedPrefix, stripped) : null,
        isLegacyPrecursorTablet: false,
      };
    }
    return null;
  }

  resolveBaseDetailed(
    baseNameOrSlug: string,
    opts?: { readonly allowUniqueOnlyBase?: boolean | undefined },
  ): BaseResolutionResult {
    const orig = baseNameOrSlug.trim();
    if (orig.length === 0) {
      throw new UnknownBaseError(orig, this.l10n.suggestBases("", 5));
    }

    // 1. Hard-block PoE1-only bases/uniques first
    checkPoe1BaseHallucination(orig);

    const finalize = (res: BaseResolutionResult): BaseResolutionResult => {
      if (opts?.allowUniqueOnlyBase !== true) {
        assertRareCraftableBase(orig, res.base.name);
      }
      return res;
    };

    // 2. Non-CJK path
    if (!hasCjk(orig)) {
      const exactEn = this.l10n.lookupExactBase(orig);
      if (exactEn !== null) {
        return finalize({
          base: this.resolveCanonicalOrSpecial(exactEn.canonicalName, exactEn.slug),
          staleBaseWarning: exactEn.staleBaseWarning,
          isLegacyPrecursorTablet: exactEn.isLegacyPrecursorTablet,
        });
      }
      const fb = this.resolveAsciiFallback(orig);
      if (fb !== null) {
        return finalize(fb);
      }
      const magicEn = this.l10n.extractMagicBase(orig);
      if (magicEn !== null) {
        return finalize({
          base: this.resolveCanonicalOrSpecial(magicEn.canonicalName, magicEn.slug),
          staleBaseWarning: magicEn.staleBaseWarning,
          isLegacyPrecursorTablet: magicEn.isLegacyPrecursorTablet,
        });
      }
      if (opts?.allowUniqueOnlyBase !== true) {
        assertRareCraftableBase(orig);
      }
      throw new UnknownBaseError(baseNameOrSlug, this.l10n.suggestBases(orig, 5));
    }

    // 3. CJK path: exact tri-realm base table & l10n first, then static ZH aliases
    const exactDirect = this.l10n.lookupExactBase(orig);
    if (exactDirect !== null) {
      return finalize({
        base: this.resolveCanonicalOrSpecial(exactDirect.canonicalName, exactDirect.slug),
        staleBaseWarning: exactDirect.staleBaseWarning,
        isLegacyPrecursorTablet: exactDirect.isLegacyPrecursorTablet,
      });
    }

    const folded = foldHan(orig);
    const alias = ownValue(ZH_BASE_ALIASES, orig) ?? ownValue(ZH_BASE_ALIASES, folded);
    if (alias !== undefined) {
      const exactAlias = this.l10n.lookupExactBase(alias);
      if (exactAlias !== null) {
        return finalize({
          base: this.resolveCanonicalOrSpecial(exactAlias.canonicalName, exactAlias.slug),
          staleBaseWarning: exactAlias.staleBaseWarning,
          isLegacyPrecursorTablet: exactAlias.isLegacyPrecursorTablet,
        });
      }
      const fbAlias = this.resolveAsciiFallback(alias);
      if (fbAlias !== null) {
        return finalize(fbAlias);
      }
    }

    const magicZh = this.l10n.extractMagicBase(orig);
    if (magicZh !== null) {
      return finalize({
        base: this.resolveCanonicalOrSpecial(magicZh.canonicalName, magicZh.slug),
        staleBaseWarning: magicZh.staleBaseWarning,
        isLegacyPrecursorTablet: magicZh.isLegacyPrecursorTablet,
      });
    }

    if (opts?.allowUniqueOnlyBase !== true) {
      assertRareCraftableBase(orig);
    }

    throw new UnknownBaseError(baseNameOrSlug, this.l10n.suggestBases(orig, 5));
  }

  resolveBase(baseNameOrSlug: string): BaseItemEntry {
    return this.resolveBaseDetailed(baseNameOrSlug).base;
  }
}
