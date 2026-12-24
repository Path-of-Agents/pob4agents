// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, hasStrictTraditionalHan, normalizeLookupKey } from "@pob4agents/core";
import type { FilteredUnobtainableGemSummary } from "@pob4agents/game-data";
import { classifyGemObtainability } from "@pob4agents/game-data";
import type { Trade2Realm } from "@pob4agents/schema";
import { matchesNeedle } from "./data_query_gems.js";
import {
  buildTranslateExport,
  getTranslateCatalog,
  type TranslateCatalogEntry,
  type TranslateDomain,
  type TranslateExportOptions,
  type TranslateExportResult,
} from "./data_query_translate_catalog.js";
import { enrichCatalogGemsFromEngineLua } from "./engine_triggered_skills.js";
import type { GameDataStore, MissingTranslationEntry } from "./store.js";

export {
  ALL_TRANSLATE_DOMAINS,
  buildTranslateExport,
  parseTranslateDomains,
  TRANSLATE_ENTITY_DOMAINS,
  type TranslateDomain,
  type TranslateEntityDomain,
  type TranslateExportEntry,
  type TranslateExportOptions,
  type TranslateExportResult,
} from "./data_query_translate_catalog.js";

export interface QueryTranslateOptions {
  readonly domains?: readonly TranslateDomain[] | undefined;
  readonly includeUnobtainable?: boolean | undefined;
}

export interface QueryTranslateSingleResult {
  readonly items: Record<string, unknown>[];
  readonly totalMatched: number;
  readonly cnStatus: "OK" | "NO_CN";
  readonly missingTranslations: MissingTranslationEntry[];
  readonly filteredUnobtainableCount: number;
  readonly filteredUnobtainable: readonly FilteredUnobtainableGemSummary[];
}

export interface TranslateBatchQueryEntry {
  readonly query: string;
  readonly count: number;
  readonly totalMatched: number;
  readonly cnStatus: "OK" | "NO_CN";
  readonly items: readonly Record<string, unknown>[];
  readonly filteredUnobtainableCount?: number | undefined;
  readonly filteredUnobtainable?: readonly FilteredUnobtainableGemSummary[] | undefined;
  readonly missingTranslations: readonly MissingTranslationEntry[];
}

export interface QueryTranslateBatchResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: "translate";
  readonly mode: "batch";
  readonly realm: Trade2Realm;
  readonly domains?: readonly TranslateDomain[] | undefined;
  readonly queries: readonly string[];
  readonly totalCount: number;
  readonly results: readonly TranslateBatchQueryEntry[];
}

type MatchTier = 0 | 1 | 2 | 3;

type TranslateMatchedVia = "tw_cross_realm" | "cn_cross_realm" | "search_alias" | "search_field";

interface ScoredTranslateMatch {
  readonly entry: TranslateCatalogEntry;
  readonly tier: MatchTier;
  readonly isStat: boolean;
  readonly matchedVia?: TranslateMatchedVia | undefined;
}

const AFFINITY_GRANT_PREFIX_RE = /^(?:grants\s+|获得\s*|赋予\s*|赋有\s*)/i;

function stripAffinityGrantPrefix(needleLow: string): string | null {
  const stripped = needleLow.replace(AFFINITY_GRANT_PREFIX_RE, "").trim();
  return stripped.length > 0 && stripped !== needleLow ? stripped : null;
}

function normalizeExact(value: string): string {
  return normalizeLookupKey(value);
}

function isExactMatch(candidate: string | null, needleLow: string, needleFolded: string): boolean {
  if (candidate === null || candidate.length === 0) return false;
  const low = normalizeExact(candidate);
  return low === needleLow || foldHan(low) === needleFolded;
}

function scoreEntryMatch(
  entry: TranslateCatalogEntry,
  needleLow: string,
  needleFolded: string,
  needleHasStrictTrad: boolean,
  realm: Trade2Realm,
): ScoredTranslateMatch | null {
  if (needleLow.length === 0) {
    return { entry, tier: 2, isStat: entry.domain === "stat" };
  }
  const enExact = normalizeExact(entry.en) === needleLow;
  const aliasExact = entry.officialAliases.some((a) => isExactMatch(a, needleLow, needleFolded));
  const cnExact = isExactMatch(entry.cn, needleLow, needleFolded);
  const twExact = isExactMatch(entry.tw, needleLow, needleFolded);
  const fieldExact =
    entry.searchFields?.some((f) => isExactMatch(f, needleLow, needleFolded)) === true;
  const searchAliasExact =
    entry.searchAliases?.some((a) => isExactMatch(a, needleLow, needleFolded)) === true;

  // Tier 0: exact in-realm / canonical EN / official alias / structured search field match
  if (enExact || aliasExact) {
    return { entry, tier: 0, isStat: entry.domain === "stat" };
  }
  if (fieldExact) {
    return { entry, tier: 0, isStat: entry.domain === "stat", matchedVia: "search_field" };
  }
  if (realm === "cn") {
    if (cnExact) return { entry, tier: 0, isStat: entry.domain === "stat" };
    if (searchAliasExact) {
      return { entry, tier: 1, isStat: entry.domain === "stat", matchedVia: "search_alias" };
    }
    if (twExact) {
      return {
        entry,
        tier: 1,
        isStat: entry.domain === "stat",
        matchedVia: "tw_cross_realm",
      };
    }
  } else if (realm === "tw") {
    if (twExact) return { entry, tier: 0, isStat: entry.domain === "stat" };
    if (searchAliasExact) {
      return { entry, tier: 1, isStat: entry.domain === "stat", matchedVia: "search_alias" };
    }
    if (cnExact) {
      return {
        entry,
        tier: 1,
        isStat: entry.domain === "stat",
        matchedVia: "cn_cross_realm",
      };
    }
  } else {
    // realm === "intl": allow canonical EN/CN/TW exact hits first, then search aliases
    if (cnExact || twExact) {
      return { entry, tier: 0, isStat: entry.domain === "stat" };
    }
    if (searchAliasExact) {
      return { entry, tier: 1, isStat: entry.domain === "stat", matchedVia: "search_alias" };
    }
  }

  // Affinity grant-prefix normalization (e.g. "赋有低阶熔火亲和" / "赋予低阶熔火亲和" / "获得 ...")
  if (entry.domain === "affinity") {
    const strippedLow = stripAffinityGrantPrefix(needleLow);
    if (strippedLow !== null) {
      const strippedFolded = foldHan(strippedLow);
      if (
        isExactMatch(entry.en, strippedLow, strippedFolded) ||
        isExactMatch(entry.cn, strippedLow, strippedFolded) ||
        isExactMatch(entry.tw, strippedLow, strippedFolded)
      ) {
        return { entry, tier: 1, isStat: false, matchedVia: "search_field" };
      }
      if (
        matchesNeedle(entry.en, strippedLow, strippedFolded) ||
        (entry.cn !== null && matchesNeedle(entry.cn, strippedLow, strippedFolded)) ||
        (entry.tw !== null && matchesNeedle(entry.tw, strippedLow, strippedFolded))
      ) {
        return { entry, tier: 2, isStat: false, matchedVia: "search_field" };
      }
    }
  }

  // Substring matching (Tier 2 in-realm / searchAliases / searchFields; Tier 3 cross-realm Trad)
  const enSub = matchesNeedle(entry.en, needleLow, needleFolded);
  const aliasSub = entry.officialAliases.some((a) => matchesNeedle(a, needleLow, needleFolded));
  const fieldSub =
    entry.searchFields?.some((f) => matchesNeedle(f, needleLow, needleFolded)) === true;
  const searchAliasSub =
    entry.searchAliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true;
  const cnSub = entry.cn !== null && matchesNeedle(entry.cn, needleLow, needleFolded);
  const twSub = entry.tw !== null && matchesNeedle(entry.tw, needleLow, needleFolded);

  if (enSub || aliasSub) {
    return { entry, tier: 2, isStat: entry.domain === "stat" };
  }
  if (fieldSub) {
    return { entry, tier: 2, isStat: entry.domain === "stat", matchedVia: "search_field" };
  }
  if (realm === "cn") {
    if (cnSub) return { entry, tier: 2, isStat: entry.domain === "stat" };
    if (searchAliasSub) {
      return { entry, tier: 2, isStat: entry.domain === "stat", matchedVia: "search_alias" };
    }
    if (twSub && needleHasStrictTrad) {
      return {
        entry,
        tier: 3,
        isStat: entry.domain === "stat",
        matchedVia: "tw_cross_realm",
      };
    }
    return null;
  }
  if (realm === "tw") {
    if (twSub) return { entry, tier: 2, isStat: entry.domain === "stat" };
    if (searchAliasSub) {
      return { entry, tier: 2, isStat: entry.domain === "stat", matchedVia: "search_alias" };
    }
    return null;
  }
  if (cnSub || twSub) {
    return { entry, tier: 2, isStat: entry.domain === "stat" };
  }
  if (searchAliasSub) {
    return { entry, tier: 2, isStat: entry.domain === "stat", matchedVia: "search_alias" };
  }
  return null;
}

function formatTranslateItem(
  entry: TranslateCatalogEntry,
  realm: Trade2Realm,
  matchedVia?: TranslateMatchedVia | undefined,
): Record<string, unknown> {
  const cnStatus = entry.cn !== null ? "OK" : "NO_CN";
  const targetVal =
    realm === "cn" ? (entry.cn ?? "NO_CN") : realm === "tw" ? (entry.tw ?? entry.en) : entry.en;
  return {
    domain: entry.domain,
    id: entry.id,
    disambiguation: entry.disambiguation,
    ...(entry.kind !== undefined ? { kind: entry.kind } : {}),
    en: entry.en,
    ...(entry.cn !== null ? { cn: entry.cn } : {}),
    ...(entry.tw !== null ? { tw: entry.tw } : {}),
    cnStatus,
    targetRealmValue: targetVal,
    localized: targetVal,
    obtainable: entry.obtainable,
    ...(entry.obtainable === false && entry.obtainabilityLabel !== undefined
      ? { obtainabilityLabel: entry.obtainabilityLabel }
      : {}),
    ...(entry.obtainable === false && entry.unobtainableNote !== undefined
      ? { unobtainableNote: entry.unobtainableNote }
      : {}),
    ...(entry.officialAliases.length > 0 ? { officialAliases: entry.officialAliases } : {}),
    ...(matchedVia !== undefined ? { matchedVia } : {}),
    ...(entry.extra ?? {}),
  };
}

function tryLazyEngineLuaGemFallback(
  store: GameDataStore,
  rawQuery: string,
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  limit: number,
  includeUnobtainable: boolean,
): Record<string, unknown>[] {
  const hasEngineLuaTarget =
    (store.engineDir !== undefined && store.engineDir.trim().length > 0) ||
    store.gemsLuaPath !== undefined ||
    store.skillsDir !== undefined;
  if (!hasEngineLuaTarget || rawQuery.trim().length === 0) {
    return [];
  }
  const luaSrc = store.getGemLuaSource();
  if (luaSrc.gems.length === 0 && luaSrc.skills.length === 0) {
    return [];
  }
  const enriched = enrichCatalogGemsFromEngineLua(store.getGems(), luaSrc.gems, luaSrc.skills, {
    engineDir: store.engineDir,
  });
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const pushGemRow = (
    en: string,
    rawCn: string | undefined,
    rawTw: string | undefined,
    id: string,
    kind: string,
    disamb: string,
    skillId: string,
    obt: ReturnType<typeof classifyGemObtainability>,
  ): void => {
    if (out.length >= limit || en.length === 0) return;
    const key = `${en.toLowerCase()}|${id.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const cn =
      rawCn !== undefined && rawCn.trim().length > 0 && !hasStrictTraditionalHan(rawCn)
        ? rawCn.trim()
        : null;
    const tw = rawTw !== undefined && rawTw.trim().length > 0 ? rawTw.trim() : null;
    out.push(
      formatTranslateItem(
        {
          domain: "gem",
          id,
          disambiguation: disamb,
          kind,
          en,
          cn,
          tw,
          obtainable: obt.obtainable,
          ...(obt.label !== undefined ? { obtainabilityLabel: obt.label } : {}),
          ...(obt.note !== undefined ? { unobtainableNote: obt.note } : {}),
          officialAliases: [],
          extra: { ...(skillId.length > 0 ? { skillId } : {}) },
        },
        realm,
      ),
    );
  };

  for (const gem of enriched) {
    if (out.length >= limit) break;
    const obt = classifyGemObtainability({
      name: gem.name,
      isSupport: gem.isSupport,
      hasLoadedEngineGems: false,
    });
    if (!includeUnobtainable && !obt.obtainable) continue;
    const id = gem.skillId || gem.gemId || gem.name;
    if (
      gem.baseTypeName !== undefined &&
      gem.baseTypeName.length > 0 &&
      gem.baseTypeName.toLowerCase() !== gem.name.toLowerCase()
    ) {
      const btCn = gem.baseTypeNameZhCn ?? "";
      const btTw = gem.baseTypeNameZhTw ?? "";
      if (
        matchesNeedle(gem.baseTypeName, needleLow, needleFolded) ||
        (btCn.length > 0 && matchesNeedle(btCn, needleLow, needleFolded)) ||
        (btTw.length > 0 && matchesNeedle(btTw, needleLow, needleFolded))
      ) {
        pushGemRow(
          gem.baseTypeName,
          btCn,
          btTw,
          `${id}:base`,
          "gem_base",
          `gem:base (${id})`,
          gem.skillId,
          obt,
        );
      }
    }
    const matched =
      matchesNeedle(gem.name, needleLow, needleFolded) ||
      (gem.zhCn.length > 0 && matchesNeedle(gem.zhCn, needleLow, needleFolded)) ||
      (gem.zhTw.length > 0 && matchesNeedle(gem.zhTw, needleLow, needleFolded));
    if (matched) {
      pushGemRow(
        gem.name,
        gem.zhCn,
        gem.zhTw,
        id,
        gem.isSupport ? "support_gem" : "active_gem",
        gem.isSupport ? `gem:support (${id})` : `gem:active (${id})`,
        gem.skillId,
        obt,
      );
    }
  }
  return out;
}

/**
 * SSOT-first offline term translator (`pob2 data translate`) across all 9 entity domains
 * (`gem|unique|base|passive|currency|omen|rune|keyword|affinity`) + optional `stat`,
 * with full-hit multi-meaning disambiguation, explicit `NO_CN` sentinel, obtainability
 * filtering, strict CN/TW realm isolation, and lazy engine-Lua fallback only on miss.
 */
export function queryTranslateData(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
  options: QueryTranslateOptions = {},
): QueryTranslateSingleResult {
  const includeUnobtainable = options.includeUnobtainable === true;
  const domainSet =
    options.domains !== undefined && options.domains.length > 0 ? new Set(options.domains) : null;
  const needleLow = normalizeLookupKey(rawQuery);
  const needleFolded = foldHan(needleLow);
  const needleHasStrictTrad = hasStrictTraditionalHan(rawQuery);

  const catalog = getTranslateCatalog(store);
  const pool: TranslateCatalogEntry[] = [];
  for (const e of catalog.entities) {
    if (domainSet === null || domainSet.has(e.domain)) {
      pool.push(e);
    }
  }
  if (domainSet === null || domainSet.has("stat")) {
    for (const s of catalog.stats) {
      pool.push(s);
    }
  }

  const matched: ScoredTranslateMatch[] = [];
  const filteredUnobtainable: FilteredUnobtainableGemSummary[] = [];
  const seenFiltered = new Set<string>();

  for (const entry of pool) {
    const scored = scoreEntryMatch(entry, needleLow, needleFolded, needleHasStrictTrad, realm);
    if (scored === null) continue;
    if (!includeUnobtainable && !entry.obtainable) {
      const fKey = entry.en.toLowerCase();
      if (!seenFiltered.has(fKey)) {
        seenFiltered.add(fKey);
        filteredUnobtainable.push({
          name: entry.en,
          zhCn: entry.cn ?? "",
          zhTw: entry.tw ?? "",
          label: entry.obtainabilityLabel ?? "[1.0已移除/不可获取]",
          reasons: ["patch_1_0_removed"],
          ...(entry.unobtainableNote !== undefined ? { note: entry.unobtainableNote } : {}),
        });
      }
      continue;
    }
    matched.push(scored);
  }

  matched.sort(
    (a, b) =>
      a.tier - b.tier ||
      Number(a.isStat) - Number(b.isStat) ||
      a.entry.en.length - b.entry.en.length ||
      a.entry.domain.localeCompare(b.entry.domain) ||
      a.entry.en.localeCompare(b.entry.en) ||
      a.entry.id.localeCompare(b.entry.id),
  );

  // Never silently truncate exact Tier-0 homonyms: return all Tier-0 matches even if > limit.
  const exactCount = matched.filter((m) => m.tier === 0).length;
  const effectiveCap = Math.max(limit, exactCount);
  let items = matched
    .slice(0, effectiveCap)
    .map((m) => formatTranslateItem(m.entry, realm, m.matchedVia));

  if (
    items.length === 0 &&
    rawQuery.trim().length > 0 &&
    (domainSet === null || domainSet.has("gem"))
  ) {
    items = tryLazyEngineLuaGemFallback(
      store,
      rawQuery,
      needleLow,
      needleFolded,
      realm,
      limit,
      includeUnobtainable,
    );
  }

  const missingTranslations: MissingTranslationEntry[] = [];
  const hasAnyCn = items.some((it) => it.cnStatus === "OK");
  const cnStatus: "OK" | "NO_CN" = items.length > 0 && hasAnyCn ? "OK" : "NO_CN";

  if (items.length === 0 && realm !== "intl" && rawQuery.trim().length > 0) {
    missingTranslations.push({
      kind: "base",
      idOrKey: rawQuery.trim(),
      realm,
      fallbackEn: rawQuery.trim(),
    });
  }

  return {
    items,
    totalMatched: Math.max(matched.length, items.length),
    cnStatus,
    missingTranslations,
    filteredUnobtainableCount: filteredUnobtainable.length,
    filteredUnobtainable,
  };
}

export function queryTranslateBatch(
  store: GameDataStore,
  queries: readonly string[],
  realm: Trade2Realm,
  limit: number,
  options: QueryTranslateOptions = {},
): QueryTranslateBatchResult {
  const cleaned = queries.map((q) => q.trim()).filter((q) => q.length > 0);
  const results: TranslateBatchQueryEntry[] = [];
  let totalCount = 0;
  for (const q of cleaned) {
    const single = queryTranslateData(store, q, realm, limit, options);
    totalCount += single.items.length;
    results.push({
      query: q,
      count: single.items.length,
      totalMatched: single.totalMatched,
      cnStatus: single.cnStatus,
      items: single.items,
      ...(single.filteredUnobtainableCount > 0
        ? {
            filteredUnobtainableCount: single.filteredUnobtainableCount,
            filteredUnobtainable: single.filteredUnobtainable,
          }
        : {}),
      missingTranslations: single.missingTranslations,
    });
  }
  return {
    ok: true,
    game: "poe2",
    kind: "translate",
    mode: "batch",
    realm,
    ...(options.domains !== undefined && options.domains.length > 0
      ? { domains: options.domains }
      : {}),
    queries: cleaned,
    totalCount,
    results,
  };
}

export function exportTranslateCatalog(
  store: GameDataStore,
  options: TranslateExportOptions = {},
): TranslateExportResult {
  return buildTranslateExport(store, options);
}
