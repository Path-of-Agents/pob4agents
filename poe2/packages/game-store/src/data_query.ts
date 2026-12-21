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
  searchPoe2ClassOrAscendancyI18n,
  TABLET_BASES,
} from "@pob4agents/game-data";
import type { StaleBaseWarning, Trade2Realm } from "@pob4agents/schema";
import { matchesNeedle, queryGemsData } from "./data_query_gems.js";
import { queryTreeData } from "./data_query_tree.js";
import { queryTreeDataByIds } from "./data_query_tree_by_id.js";
import { queryUniquesData } from "./data_query_uniques.js";
import { enrichCatalogGemsFromEngineLua } from "./engine_triggered_skills.js";
import {
  type GameDataStore,
  type GameDataStoreOptions,
  getGameDataStore,
  type MissingTranslationEntry,
  resolveBaseNameInCatalog,
} from "./store.js";

export type DataQueryKind =
  | "gem"
  | "unique"
  | "mod"
  | "base"
  | "rune"
  | "companion"
  | "translate"
  | "tree";

export interface DataQueryOptions extends GameDataStoreOptions {
  readonly realm?: Trade2Realm | undefined;
  readonly limit?: number | undefined;
  readonly tameableOnly?: boolean | undefined;
  readonly maxSpirit?: number | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly treeNodeIds?: readonly number[] | undefined;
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
    items.push({
      name: resolvedDirect.canonicalEn,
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
      items.push({
        name: enName,
        slug,
        ...(tri !== null
          ? { localizedName: tri.realmNames[realm], realmNames: tri.realmNames, kind: tri.kind }
          : {}),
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
          localizedName: zhName,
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
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const rune of store.getRuneInstillData().runes) {
    const aliases = RUNE_RENAME_ALIASES_BY_LOWER.get(rune.name.toLowerCase());
    if (
      matchesNeedle(rune.name, needleLow, needleFolded) ||
      matchesNeedle(rune.zhCn, needleLow, needleFolded) ||
      matchesNeedle(rune.zhTw, needleLow, needleFolded) ||
      matchesNeedle(rune.kind, needleLow, needleFolded) ||
      aliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true
    ) {
      out.push({
        ...rune,
        ...(aliases !== undefined ? { aliases } : {}),
      });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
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
      matchesNeedle(m.modId, needleLow, needleFolded) ||
      matchesNeedle(m.group, needleLow, needleFolded) ||
      matchesNeedle(m.text, needleLow, needleFolded)
    ) {
      out.push({ ...m });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
}

function queryTranslate(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): {
  readonly items: Record<string, unknown>[];
  readonly missingTranslations: MissingTranslationEntry[];
} {
  const items: Record<string, unknown>[] = [];
  const missingTranslations: MissingTranslationEntry[] = [];
  const needleLow = normalizeLookupKey(rawQuery);
  const needleFolded = foldHan(needleLow);

  for (const cls of searchPoe2ClassOrAscendancyI18n(rawQuery)) {
    if (items.length >= limit) {
      break;
    }
    const targetVal = realm === "cn" ? cls.cn : realm === "tw" ? cls.tw : cls.en;
    items.push({
      domain: cls.kind,
      kind: cls.kind,
      en: cls.en,
      cn: cls.cn,
      tw: cls.tw,
      className: cls.className,
      targetRealmValue: targetVal,
      localized: targetVal,
    });
  }

  const tri = resolveTabletOrRelicBase(rawQuery);
  if (tri !== null) {
    items.push({
      domain: tri.kind,
      en: tri.canonicalEn,
      tw: tri.realmNames.tw,
      cn: tri.realmNames.cn,
      targetRealmValue: tri.realmNames[realm],
    });
  }

  for (const t of TABLET_BASES) {
    if (items.length >= limit) {
      break;
    }
    if (
      tri?.canonicalEn !== t.canonicalEn &&
      (matchesNeedle(t.canonicalEn, needleLow, needleFolded) ||
        matchesNeedle(t.realmNames.tw, needleLow, needleFolded) ||
        matchesNeedle(t.realmNames.cn, needleLow, needleFolded))
    ) {
      items.push({
        domain: "tablet",
        en: t.canonicalEn,
        tw: t.realmNames.tw,
        cn: t.realmNames.cn,
        targetRealmValue: t.realmNames[realm],
      });
    }
  }

  const l10n = store.getCraftL10n();
  for (const [zh, en] of Object.entries(l10n.zhToBase)) {
    if (items.length >= limit) {
      break;
    }
    if (matchesNeedle(zh, needleLow, needleFolded) || matchesNeedle(en, needleLow, needleFolded)) {
      items.push({ domain: "base", en, localized: zh });
    }
  }
  if (items.length < limit) {
    const luaSrc = store.getGemLuaSource();
    const enrichedGems = enrichCatalogGemsFromEngineLua(
      store.getGems(),
      luaSrc.gems,
      luaSrc.skills,
      { engineDir: store.engineDir },
    );
    const seenGemKeys = new Set<string>();
    const pushGemTranslate = (en: string, cn: string, tw: string, skillId: string): void => {
      if (items.length >= limit || en.length === 0) {
        return;
      }
      const key = `${en.toLowerCase()}|${cn}|${tw}`;
      if (seenGemKeys.has(key)) {
        return;
      }
      seenGemKeys.add(key);
      const targetVal = realm === "cn" ? cn || tw || en : realm === "tw" ? tw || cn || en : en;
      items.push({
        domain: "gem",
        en,
        ...(cn.length > 0 ? { cn } : {}),
        ...(tw.length > 0 ? { tw } : {}),
        targetRealmValue: targetVal,
        localized: targetVal,
        ...(skillId.length > 0 ? { skillId } : {}),
      });
    };
    for (const gem of enrichedGems) {
      if (items.length >= limit) {
        break;
      }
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
          pushGemTranslate(gem.baseTypeName, btCn, btTw, gem.skillId);
        }
      }
      if (
        (gem.zhCn.length > 0 || gem.zhTw.length > 0) &&
        (matchesNeedle(gem.name, needleLow, needleFolded) ||
          matchesNeedle(gem.zhCn, needleLow, needleFolded) ||
          matchesNeedle(gem.zhTw, needleLow, needleFolded))
      ) {
        pushGemTranslate(gem.name, gem.zhCn, gem.zhTw, gem.skillId);
      }
    }
  }
  for (const [zhStat, enStat] of Object.entries(l10n.zhStatTemplates)) {
    if (items.length >= limit) {
      break;
    }
    if (
      matchesNeedle(zhStat, needleLow, needleFolded) ||
      matchesNeedle(enStat, needleLow, needleFolded)
    ) {
      items.push({ domain: "stat", en: enStat, localized: zhStat });
    }
  }

  if (items.length === 0 && realm !== "intl" && rawQuery.trim().length > 0) {
    missingTranslations.push({
      kind: "base",
      idOrKey: rawQuery.trim(),
      realm,
      fallbackEn: rawQuery.trim(),
    });
  }
  return { items, missingTranslations };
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

/**
 * `#40` Unified offline encyclopedia query (`pob2 data <gem|unique|mod|base|rune|companion|translate|tree>`).
 */
export function queryGameData(
  kind: DataQueryKind,
  query: string,
  options: DataQueryOptions = {},
): DataQueryResult {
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
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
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
      };
    }
    case "base": {
      const res = queryBases(store, query, realm, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        warnings: res.warnings,
        ...(res.staleBaseWarning !== undefined ? { staleBaseWarning: res.staleBaseWarning } : {}),
      };
    }
    case "rune": {
      const items = queryRunes(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "unique": {
      const res = queryUniquesData(store, query, realm, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        ...(res.totalMatched > res.items.length ? { totalMatched: res.totalMatched } : {}),
        items: res.items,
        warnings: res.warnings,
      };
    }
    case "companion": {
      const res = queryCompanions(store, needleLow, needleFolded, options, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        warnings: res.warnings,
        r05Disclosure:
          "R-05: Factual spirit cost, skills, and spawn areas only; random rare beast aura scoring is intentionally not fabricated.",
      };
    }
    case "mod": {
      const items = queryMods(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "translate": {
      const res = queryTranslate(store, query, realm, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        missingTranslations: res.missingTranslations,
      };
    }
    case "tree": {
      if (options.treeNodeIds !== undefined && options.treeNodeIds.length > 0) {
        const byId = queryTreeDataByIds(store, options.treeNodeIds, {
          includeNeighbors: options.includeNeighbors,
          preferBundled: options.preferBundledTree,
        });
        return {
          ...baseEnvelope,
          count: byId.items.length,
          ...(byId.missingNodeIds.length > 0 ? { missingNodeIds: byId.missingNodeIds } : {}),
          items: byId.items,
          warnings: byId.warnings,
        };
      }
      const res = queryTreeData(store, query, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        ...(res.totalMatched !== undefined && res.totalMatched > res.items.length
          ? { totalMatched: res.totalMatched }
          : {}),
        items: res.items,
        warnings: res.warnings,
      };
    }
  }
}
