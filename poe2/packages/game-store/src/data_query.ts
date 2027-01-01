// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, foldHan, normalizeLookupKey } from "@pob4agents/core";
import type { FilteredUnobtainableGemSummary } from "@pob4agents/game-data";
import {
  checkPoe1BaseHallucination,
  detectStaleBase,
  detectUniqueOnlyVerisiumBase,
  expandActiveBasePrefixCandidates,
  formatUniqueOnlyBaseMessage,
  POE2_RUNE_RENAME_PAIRS,
  resolveTabletOrRelicBase,
} from "@pob4agents/game-data";
import type { StaleBaseWarning, Trade2Realm } from "@pob4agents/schema";
import { matchesNeedle, queryGemsData } from "./data_query_gems.js";
import { queryTranslateData, type TranslateDomain } from "./data_query_translate.js";
import { queryTreeData } from "./data_query_tree.js";
import { queryTreeDataByIds } from "./data_query_tree_by_id.js";
import { resolveTreeClassFilter } from "./data_query_tree_class.js";
import { queryUniquesData } from "./data_query_uniques.js";
import {
  type GameDataStore,
  type GameDataStoreOptions,
  getGameDataStore,
  type MissingTranslationEntry,
  resolveBaseNameInCatalog,
} from "./store.js";

export type DataQueryKind =
  "gem" | "unique" | "mod" | "base" | "rune" | "companion" | "translate" | "tree";

export interface DataQueryOptions extends GameDataStoreOptions {
  readonly realm?: Trade2Realm | undefined;
  readonly limit?: number | undefined;
  readonly tameableOnly?: boolean | undefined;
  readonly maxSpirit?: number | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly translateDomains?: readonly TranslateDomain[] | undefined;
  readonly treeNodeIds?: readonly number[] | undefined;
  readonly treeClass?: string | undefined;
  readonly includeNeighbors?: boolean | undefined;
  readonly preferBundledTree?: boolean | undefined;
  readonly store?: GameDataStore | undefined;
}

export interface DataQueryResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: DataQueryKind;
  readonly query: string;
  readonly realm: Trade2Realm;
  readonly count: number;
  readonly totalMatched?: number | undefined;
  readonly cnStatus?: "OK" | "NO_CN" | undefined;
  readonly resolvedClass?: string | undefined;
  readonly missingNodeIds?: readonly number[] | undefined;
  readonly items: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly filteredUnobtainableCount?: number | undefined;
  readonly filteredUnobtainable?: readonly FilteredUnobtainableGemSummary[] | undefined;
  readonly staleBaseWarning?: StaleBaseWarning | undefined;
  readonly missingTranslations: readonly MissingTranslationEntry[];
  readonly r05Disclosure?: string | undefined;
}

function queryBases(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): {
  readonly items: Record<string, unknown>[];
  readonly staleBaseWarning?: StaleBaseWarning | undefined;
  readonly warnings: string[];
} {
  checkPoe1BaseHallucination(rawQuery);
  const warnings: string[] = [];
  let stale = detectStaleBase(rawQuery);
  if (stale === null) {
    for (const cand of expandActiveBasePrefixCandidates(rawQuery).slice(1)) {
      const innerStale = detectStaleBase(cand);
      if (innerStale !== null) {
        stale = innerStale;
        break;
      }
    }
  }
  if (stale !== null) {
    warnings.push(stale.message);
  }
  const effectiveQuery = stale?.canonicalBase ?? rawQuery;
  const l10n = store.getCraftL10n();
  const patchBaseEnToCn = store.getWegameCnStatPatch().baseEnToCn;
  const resolveRealmBaseLabel = (enName: string, fallbackZh?: string): string | undefined => {
    if (realm === "cn" && Object.hasOwn(patchBaseEnToCn, enName)) {
      const cn = patchBaseEnToCn[enName]?.trim();
      if (cn !== undefined && cn.length > 0) {
        return cn;
      }
    }
    return fallbackZh;
  };
  const candidates = expandActiveBasePrefixCandidates(effectiveQuery);
  let resolvedDirect: { readonly canonicalEn: string; readonly slug: string } | null = null;
  let matchedCandidate: string | null = null;
  for (const cand of candidates) {
    const hit = resolveBaseNameInCatalog(cand, l10n);
    if (hit !== null) {
      resolvedDirect = hit;
      matchedCandidate = cand;
      break;
    }
  }
  const directTri = resolveTabletOrRelicBase(effectiveQuery);
  const fuzzySource =
    matchedCandidate ??
    (directTri !== null ? effectiveQuery : (candidates[candidates.length - 1] ?? effectiveQuery));
  const needleLow = normalizeLookupKey(fuzzySource);
  const needleFolded = foldHan(needleLow);

  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  if (directTri !== null) {
    seen.add(directTri.canonicalEn);
    items.push({
      name: directTri.canonicalEn,
      localizedName: directTri.realmNames[realm],
      slug: directTri.slug,
      kind: directTri.kind,
      itemClassId: directTri.itemClassId,
      realmNames: directTri.realmNames,
    });
  }

  const uniqueOnlyFields = (enName: string): Record<string, unknown> => {
    const uo = detectUniqueOnlyVerisiumBase(enName);
    if (uo === null) {
      return {};
    }
    return {
      uniqueOnlyUpgradeBase: true,
      ...(uo.uniqueCarriers.length > 0 ? { uniqueCarriers: [...uo.uniqueCarriers] } : {}),
      note: uo.reasonZh,
    };
  };

  if (resolvedDirect !== null && !seen.has(resolvedDirect.canonicalEn)) {
    seen.add(resolvedDirect.canonicalEn);
    const uo = detectUniqueOnlyVerisiumBase(rawQuery, resolvedDirect.canonicalEn);
    if (uo !== null) {
      warnings.push(formatUniqueOnlyBaseMessage(uo));
    }
    const localizedName = resolveRealmBaseLabel(resolvedDirect.canonicalEn);
    items.push({
      name: resolvedDirect.canonicalEn,
      ...(localizedName !== undefined ? { localizedName } : {}),
      slug: resolvedDirect.slug,
      ...(resolvedDirect.canonicalEn !== rawQuery.trim() ? { matchedFrom: rawQuery.trim() } : {}),
      ...uniqueOnlyFields(resolvedDirect.canonicalEn),
    });
  }

  for (const [enName, slug] of Object.entries(l10n.baseToSlug)) {
    if (items.length >= limit) {
      break;
    }
    if (seen.has(enName)) {
      continue;
    }
    if (
      matchesNeedle(enName, needleLow, needleFolded) ||
      matchesNeedle(slug, needleLow, needleFolded)
    ) {
      seen.add(enName);
      const tri = resolveTabletOrRelicBase(enName);
      const localizedName = tri !== null ? tri.realmNames[realm] : resolveRealmBaseLabel(enName);
      items.push({
        name: enName,
        ...(localizedName !== undefined ? { localizedName } : {}),
        slug,
        ...(tri !== null ? { realmNames: tri.realmNames, kind: tri.kind } : {}),
        ...uniqueOnlyFields(enName),
      });
    }
  }

  if (items.length < limit) {
    for (const [zhName, enName] of Object.entries(l10n.zhToBase)) {
      if (items.length >= limit) {
        break;
      }
      if (seen.has(enName)) {
        continue;
      }
      if (matchesNeedle(zhName, needleLow, needleFolded)) {
        seen.add(enName);
        items.push({
          name: enName,
          localizedName: resolveRealmBaseLabel(enName, zhName) ?? zhName,
          slug: l10n.baseToSlug[enName] ?? "",
          ...uniqueOnlyFields(enName),
        });
      }
    }
  }

  // Also scan `wegame_cn_stat_patch.baseEnToCn` directly so CN-name collisions (where two distinct
  // English bases share the same simplified CN label, e.g. `华饰手套` -> `Adorned Gloves` &
  // `Embellished Gloves`, `隐士束衣` -> `Anchorite Garb` & `Hermit Garb`) never shadow each other.
  if (items.length < limit) {
    for (const [enName, cnName] of Object.entries(patchBaseEnToCn)) {
      if (items.length >= limit) {
        break;
      }
      if (seen.has(enName) || !Object.hasOwn(l10n.baseToSlug, enName)) {
        continue;
      }
      if (matchesNeedle(cnName, needleLow, needleFolded)) {
        seen.add(enName);
        items.push({
          name: enName,
          localizedName: resolveRealmBaseLabel(enName, cnName) ?? cnName,
          slug: l10n.baseToSlug[enName] ?? "",
          ...uniqueOnlyFields(enName),
        });
      }
    }
  }

  return { items, ...(stale !== null ? { staleBaseWarning: stale } : {}), warnings };
}

const RUNE_RENAME_ALIASES_BY_LOWER: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  const add = (from: string, to: string): void => {
    const key = from.toLowerCase();
    const list = map.get(key);
    if (list === undefined) {
      map.set(key, [to]);
    } else if (!list.includes(to)) {
      list.push(to);
    }
  };
  for (const [legacy, current] of POE2_RUNE_RENAME_PAIRS) {
    add(legacy, current);
    add(current, legacy);
  }
  return map;
})();

function queryRunes(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): { readonly items: Record<string, unknown>[]; readonly totalMatched: number } {
  const out: Record<string, unknown>[] = [];
  let totalMatched = 0;
  for (const rune of store.getRuneInstillData().runes) {
    const aliases = RUNE_RENAME_ALIASES_BY_LOWER.get(rune.name.toLowerCase());
    if (
      matchesNeedle(rune.name, needleLow, needleFolded) ||
      matchesNeedle(rune.zhCn, needleLow, needleFolded) ||
      matchesNeedle(rune.zhTw, needleLow, needleFolded) ||
      matchesNeedle(rune.kind, needleLow, needleFolded) ||
      aliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true
    ) {
      totalMatched += 1;
      if (out.length < limit) {
        out.push({
          ...rune,
          ...(aliases !== undefined ? { aliases } : {}),
        });
      }
    }
  }
  return { items: out, totalMatched };
}

function queryCompanions(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  options: DataQueryOptions,
  limit: number,
): { readonly items: Record<string, unknown>[]; readonly warnings: string[] } {
  const all = store.getCompanions();
  const warnings: string[] = [];
  if (all.length === 0) {
    warnings.push(
      "Spectres.lua not found in configured PoB2 engine directory; run 'pob2 bootstrap', pass '--engine-dir <dir>' (or set POB2_ENGINE_DIR), or pass '--spectres-lua <file>' for full 619 companion lookup.",
    );
  }
  const out: Record<string, unknown>[] = [];
  for (const comp of all) {
    if (options.tameableOnly === true && !comp.tameable) {
      continue;
    }
    if (options.maxSpirit !== undefined && comp.spiritCost > options.maxSpirit) {
      continue;
    }
    const matched =
      matchesNeedle(comp.name, needleLow, needleFolded) ||
      matchesNeedle(comp.id, needleLow, needleFolded) ||
      comp.areas.some((a) => matchesNeedle(a, needleLow, needleFolded)) ||
      comp.skills.some((s) => matchesNeedle(s, needleLow, needleFolded));
    if (matched) {
      out.push({ ...comp });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return { items: out, warnings };
}

function queryMods(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of store.getModSummaries()) {
    if (
      matchesNeedle(m.name, needleLow, needleFolded) ||
      (m.nameCn !== undefined && matchesNeedle(m.nameCn, needleLow, needleFolded)) ||
      (m.nameTw !== undefined && matchesNeedle(m.nameTw, needleLow, needleFolded)) ||
      matchesNeedle(m.modId, needleLow, needleFolded) ||
      matchesNeedle(m.group, needleLow, needleFolded) ||
      matchesNeedle(m.text, needleLow, needleFolded) ||
      (m.textCn !== undefined && matchesNeedle(m.textCn, needleLow, needleFolded)) ||
      matchesNeedle(m.itemClassSlug, needleLow, needleFolded) ||
      (m.statId !== undefined && matchesNeedle(m.statId, needleLow, needleFolded))
    ) {
      out.push({ ...m });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
}

function parsePureNumericTreeNodeId(rawQuery: string): number | null {
  const trimmed = rawQuery.trim();
  const digits = trimmed.startsWith("#") ? trimmed.slice(1).trim() : trimmed;
  if (!/^\d+$/.test(digits)) {
    return null;
  }
  const parsed = Number.parseInt(digits, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

const VALID_DATA_KINDS: ReadonlySet<string> = new Set([
  "gem",
  "unique",
  "mod",
  "base",
  "rune",
  "companion",
  "translate",
  "tree",
]);

const DEFAULT_DATA_QUERY_LIMIT = 20;
const DEFAULT_DATA_QUERY_MAX_LIMIT = 100;
const MIN_DATA_RUNE_MAX_LIMIT = 500;

export function getDataQueryMaxLimit(
  kind: DataQueryKind | "supports",
  store: GameDataStore,
): number {
  if (kind === "rune") {
    return Math.max(MIN_DATA_RUNE_MAX_LIMIT, store.getRuneInstillData().runes.length);
  }
  return DEFAULT_DATA_QUERY_MAX_LIMIT;
}

function normalizeDataQueryLimit(rawLimit: number | undefined, maxLimit: number): number {
  if (rawLimit === undefined || Number.isNaN(rawLimit)) {
    return Math.min(DEFAULT_DATA_QUERY_LIMIT, maxLimit);
  }
  if (!Number.isFinite(rawLimit)) {
    return rawLimit > 0 ? maxLimit : 1;
  }
  return Math.max(1, Math.min(maxLimit, Math.trunc(rawLimit)));
}

export interface DataQueryWithTotalResult {
  readonly result: DataQueryResult;
  readonly realTotalMatched: number;
}

/**
 * Same as `queryGameData`, also returning the exact total match count before `limit`
 * (including for domains like `gem` and `rune` whose public JSON shape omits `totalMatched`).
 */
export function queryGameDataWithTotal(
  kind: DataQueryKind,
  query: string,
  options: DataQueryOptions = {},
): DataQueryWithTotalResult {
  if (!VALID_DATA_KINDS.has(kind)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported data query kind '${String(kind)}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const store = options.store ?? getGameDataStore(options);
  const realm = options.realm ?? "intl";
  const maxLimit = getDataQueryMaxLimit(kind, store);
  const limit = normalizeDataQueryLimit(options.limit, maxLimit);
  const needleLow = normalizeLookupKey(query);
  const needleFolded = foldHan(needleLow);

  const emptyWarnings: readonly string[] = [];
  const emptyMissing: readonly MissingTranslationEntry[] = [];
  const baseEnvelope = {
    ok: true as const,
    game: "poe2" as const,
    kind,
    query,
    realm,
    warnings: emptyWarnings,
    missingTranslations: emptyMissing,
  };

  switch (kind) {
    case "gem": {
      const res = queryGemsData(store, needleLow, needleFolded, limit, {
        includeUnobtainable: options.includeUnobtainable,
      });
      return {
        realTotalMatched: res.totalMatched,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          items: res.items,
          warnings: res.warnings,
          ...(res.filteredUnobtainableCount > 0
            ? {
                filteredUnobtainableCount: res.filteredUnobtainableCount,
                filteredUnobtainable: res.filteredUnobtainable,
              }
            : {}),
        },
      };
    }
    case "base": {
      const res = queryBases(store, query, realm, limit);
      return {
        realTotalMatched: res.items.length,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          items: res.items,
          warnings: res.warnings,
          ...(res.staleBaseWarning !== undefined ? { staleBaseWarning: res.staleBaseWarning } : {}),
        },
      };
    }
    case "rune": {
      const res = queryRunes(store, needleLow, needleFolded, limit);
      return {
        realTotalMatched: res.totalMatched,
        result: { ...baseEnvelope, count: res.items.length, items: res.items },
      };
    }
    case "unique": {
      const res = queryUniquesData(store, query, realm, limit);
      return {
        realTotalMatched: res.totalMatched,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          ...(res.totalMatched > res.items.length ? { totalMatched: res.totalMatched } : {}),
          items: res.items,
          warnings: res.warnings,
        },
      };
    }
    case "companion": {
      const res = queryCompanions(store, needleLow, needleFolded, options, limit);
      return {
        realTotalMatched: res.items.length,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          items: res.items,
          warnings: res.warnings,
          r05Disclosure:
            "R-05: Factual spirit cost, skills, and spawn areas only; random rare beast aura scoring is intentionally not fabricated.",
        },
      };
    }
    case "mod": {
      const items = queryMods(store, needleLow, needleFolded, limit);
      return {
        realTotalMatched: items.length,
        result: { ...baseEnvelope, count: items.length, items },
      };
    }
    case "translate": {
      const res = queryTranslateData(store, query, realm, limit, {
        domains: options.translateDomains,
        includeUnobtainable: options.includeUnobtainable,
      });
      return {
        realTotalMatched: res.totalMatched,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          ...(res.totalMatched > res.items.length ? { totalMatched: res.totalMatched } : {}),
          cnStatus: res.cnStatus,
          items: res.items,
          ...(res.filteredUnobtainableCount > 0
            ? {
                filteredUnobtainableCount: res.filteredUnobtainableCount,
                filteredUnobtainable: res.filteredUnobtainable,
              }
            : {}),
          missingTranslations: res.missingTranslations,
        },
      };
    }
    case "tree": {
      const classFilter = resolveTreeClassFilter(options.treeClass);
      const positionalNodeId =
        options.treeNodeIds !== undefined && options.treeNodeIds.length > 0
          ? null
          : parsePureNumericTreeNodeId(query);
      const effectiveNodeIds =
        options.treeNodeIds !== undefined && options.treeNodeIds.length > 0
          ? options.treeNodeIds
          : positionalNodeId !== null
            ? [positionalNodeId]
            : null;
      if (effectiveNodeIds !== null) {
        const byId = queryTreeDataByIds(store, effectiveNodeIds, {
          includeNeighbors: options.includeNeighbors,
          preferBundled: options.preferBundledTree,
          classFilter,
        });
        return {
          realTotalMatched: byId.items.length,
          result: {
            ...baseEnvelope,
            count: byId.items.length,
            ...(classFilter !== undefined ? { resolvedClass: classFilter.resolvedClass } : {}),
            ...(byId.missingNodeIds.length > 0 ? { missingNodeIds: byId.missingNodeIds } : {}),
            items: byId.items,
            warnings: byId.warnings,
          },
        };
      }
      const res = queryTreeData(store, query, limit, { classFilter });
      return {
        realTotalMatched: res.totalMatched ?? res.items.length,
        result: {
          ...baseEnvelope,
          count: res.items.length,
          ...(classFilter !== undefined ? { resolvedClass: classFilter.resolvedClass } : {}),
          ...(res.totalMatched !== undefined && res.totalMatched > res.items.length
            ? { totalMatched: res.totalMatched }
            : {}),
          items: res.items,
          warnings: res.warnings,
        },
      };
    }
  }
}

/**
 * `#40` Unified offline encyclopedia query (`pob2 data <gem|unique|mod|base|rune|companion|translate|tree>`).
 */
export function queryGameData(
  kind: DataQueryKind,
  query: string,
  options: DataQueryOptions = {},
): DataQueryResult {
  return queryGameDataWithTotal(kind, query, options).result;
}
