// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey, ownValue, roundDecimals, trimOuterChars } from "@pob4agents/core";
import {
  type CxPriceBook,
  MIN_TRUSTED_VOLUME_DIV,
  resolveCxPriceBook,
  type Trade2AuthProvider,
  type Trade2Client,
} from "@pob4agents/market";
import { isOfflineEnv, type NetHttpClient } from "@pob4agents/platform";
import { buildCxMetadataKeyMap } from "../store.js";
import type { AtlasStore } from "../types.js";
import { fillCnMissingPricesViaTrade2 } from "./cn_trade_gap.js";
import { fetchCnPoeCurrencyBook } from "./poecurrency_cn.js";
import type {
  AtlasPriceBook,
  AtlasPriceOverrideInput,
  AtlasPriceQuote,
  AtlasPricingRealm,
} from "./types.js";

export interface ResolveAtlasPriceBookOptions {
  readonly store: AtlasStore;
  readonly realm?: AtlasPricingRealm | undefined;
  readonly league?: string | undefined;
  readonly requestedKeys?: readonly string[] | undefined;
  readonly overrides?: AtlasPriceOverrideInput | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly cacheDir?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly proxy?: string | undefined;
  readonly timeoutMs?: number | undefined;
  /** Optional pre-resolved global CxPriceBook (useful for deterministic offline evaluation). */
  readonly globalPriceBook?: CxPriceBook | undefined;
  /** Optional CN poecurrency.top URL/token overrides. */
  readonly cnSummaryUrl?: string | undefined;
  readonly cnValidateBaseUrl?: string | undefined;
  readonly cnToken?: string | undefined;
  /** Optional CN Trade2 gap-fill dependencies (never caches live listings). */
  readonly cnAuthProvider?: Trade2AuthProvider | undefined;
  readonly cnTradeClient?: Trade2Client | undefined;
  readonly enableCnTradeGapFill?: boolean | undefined;
}

function resolveOverrideKey(rawKey: string, store: AtlasStore): string | null {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0 || isPrototypePollutionKey(trimmed)) {
    return null;
  }
  const low = trimmed.toLowerCase();
  if (store.cxByKey.has(low)) return low;
  const byEn = store.cxByEnLower.get(low);
  if (byEn !== undefined) return byEn.key;
  const byCn = store.cxByCn.get(trimmed);
  if (byCn !== undefined) return byCn.key;
  const slug = trimOuterChars(
    low
      .replaceAll("'", "")
      .replaceAll("’", "")
      .replace(/[^a-z0-9]+/g, "_"),
    "_",
  );
  return slug.length > 0 && !isPrototypePollutionKey(slug) ? slug : null;
}

function isStringNumberMap(
  raw: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): raw is ReadonlyMap<string, number> {
  return raw instanceof Map;
}

function applyOverrides(
  quotes: Map<string, AtlasPriceQuote>,
  store: AtlasStore,
  initialDivRateEx: number | null,
  overrides?: AtlasPriceOverrideInput,
): { readonly divineRateEx: number | null; readonly chaosRateEx: number | null } {
  let divineRateEx = initialDivRateEx;
  if (
    overrides?.divineRateEx !== undefined &&
    Number.isFinite(overrides.divineRateEx) &&
    overrides.divineRateEx > 0
  ) {
    divineRateEx = roundDecimals(overrides.divineRateEx, 4);
    quotes.set("divine_orb", {
      key: "divine_orb",
      en: "Divine Orb",
      cn: "神圣石",
      exalted: divineRateEx,
      divine: 1,
      source: "override",
      thinBookWarning: false,
      lowConfidence: false,
    });
  }

  const rawMap = overrides?.pricesEx;
  if (rawMap !== undefined) {
    const entries: Array<readonly [string, number]> = [];
    if (isStringNumberMap(rawMap)) {
      for (const [k, v] of rawMap.entries()) {
        entries.push([k, v]);
      }
    } else {
      for (const k of Object.keys(rawMap)) {
        if (isPrototypePollutionKey(k)) continue;
        const v = ownValue(rawMap, k);
        if (typeof v === "number") {
          entries.push([k, v]);
        }
      }
    }

    for (const [rawKey, rawVal] of entries) {
      if (!Number.isFinite(rawVal) || rawVal <= 0) continue;
      const key = resolveOverrideKey(rawKey, store);
      if (key === null) continue;
      const meta = store.cxByKey.get(key);
      const ex = roundDecimals(rawVal, 4);
      if (key === "divine_orb") {
        divineRateEx = ex;
      }
      quotes.set(key, {
        key,
        ...(meta !== undefined ? { en: meta.en } : {}),
        ...(meta !== undefined && meta.cn.length > 0 ? { cn: meta.cn } : {}),
        exalted: ex,
        divine: divineRateEx !== null && divineRateEx > 0 ? roundDecimals(ex / divineRateEx, 6) : 0,
        source: "override",
        thinBookWarning: false,
        lowConfidence: false,
      });
    }
  }

  if (divineRateEx !== null && divineRateEx > 0) {
    for (const [k, q] of quotes.entries()) {
      quotes.set(k, {
        ...q,
        divine: roundDecimals(q.exalted / divineRateEx, 6),
      });
    }
  }

  const chaosRateEx = quotes.get("chaos_orb")?.exalted ?? null;
  return { divineRateEx, chaosRateEx };
}

function collectMissingKeys(
  quotes: ReadonlyMap<string, AtlasPriceQuote>,
  requestedKeys: readonly string[] | undefined,
): string[] {
  if (requestedKeys === undefined || requestedKeys.length === 0) {
    return [];
  }
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const key of requestedKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (!quotes.has(key)) {
      missing.push(key);
    }
  }
  return missing;
}

/**
 * Unified dual-realm (`global` | `cn`) price book resolver with hard realm isolation:
 * - `global`: GGG official zero-auth CDN CX via `@pob4agents/market` (all 671+ catalog items),
 *   preserving `volumeDiv` and `thinBookWarning`.
 * - `cn`: `poecurrency.top` (1h atomic cache + OCR guardrails) + optional `POB2_CN_POESESSID`
 *   targeted gap fill (zero disk cache). Missing CN items NEVER silently fall back to global!
 */
export async function resolveAtlasPriceBook(
  options: ResolveAtlasPriceBookOptions,
): Promise<AtlasPriceBook> {
  const realm: AtlasPricingRealm = options.realm ?? "global";
  const league = options.league ?? "Conquerors of Wraeclast";
  const env = options.env ?? process.env;
  const offline = options.offline === true || isOfflineEnv(env);

  if (realm === "global") {
    const cxBook =
      options.globalPriceBook ??
      (await resolveCxPriceBook({
        realm: "intl",
        league,
        client: options.client,
        cacheDir: options.cacheDir,
        nowMs: options.nowMs,
        offline,
        env,
        proxy: options.proxy,
        timeoutMs: options.timeoutMs,
        extraMetaMap: buildCxMetadataKeyMap(options.store.cxCatalog),
      }));

    const quotes = new Map<string, AtlasPriceQuote>();
    const baseDiv = cxBook.divineRateEx > 0 ? cxBook.divineRateEx : null;
    for (const [key, q] of Object.entries(cxBook.quotesByKey)) {
      const meta = options.store.cxByKey.get(key);
      quotes.set(key, {
        key,
        ...(meta !== undefined ? { en: meta.en } : {}),
        ...(meta !== undefined && meta.cn.length > 0 ? { cn: meta.cn } : {}),
        exalted: q.exalted,
        divine: baseDiv !== null ? roundDecimals(q.exalted / baseDiv, 6) : 0,
        source: q.source,
        volumeDiv: q.volumeDiv,
        thinBookWarning: q.thinBookWarning || q.volumeDiv < MIN_TRUSTED_VOLUME_DIV,
        lowConfidence: q.thinBookWarning,
        ...(q.tierInversionNotice !== undefined ? { warning: q.tierInversionNotice } : {}),
      });
    }

    const rates = applyOverrides(quotes, options.store, baseDiv, options.overrides);
    const missingKeys = collectMissingKeys(quotes, options.requestedKeys);
    return {
      realm: "global",
      league: cxBook.league,
      divineRateEx: rates.divineRateEx,
      chaosRateEx: rates.chaosRateEx,
      quotesByKey: quotes,
      missingKeys,
      sourceSummary: cxBook.sourceSummary,
      stale: cxBook.stale,
      cacheHit: false,
      warnings: [...cxBook.warnings],
    };
  }

  // CN realm — strictly isolated from global prices!
  const cnBook = await fetchCnPoeCurrencyBook({
    store: options.store,
    client: options.client,
    cacheDir: options.cacheDir,
    summaryUrl: options.cnSummaryUrl,
    validateBaseUrl: options.cnValidateBaseUrl,
    token: options.cnToken,
    nowMs: options.nowMs,
    offline,
    env,
    proxy: options.proxy,
    timeoutMs: options.timeoutMs,
  });

  const quotes = new Map<string, AtlasPriceQuote>(cnBook.quotesByKey);
  const warnings = [...cnBook.warnings];
  const sources: string[] = [];
  if (cnBook.quotesByKey.size > 1) {
    sources.push(cnBook.usedValidatedEndpoint ? "poecurrency_cn_validated" : "poecurrency_cn");
  }

  // Apply overrides first so overridden items don't trigger unnecessary Trade2 gap queries.
  let rates = applyOverrides(quotes, options.store, cnBook.divineRateEx, options.overrides);
  let missingKeys = collectMissingKeys(quotes, options.requestedKeys);

  if (options.enableCnTradeGapFill !== false && !offline && missingKeys.length > 0) {
    const gapRes = await fillCnMissingPricesViaTrade2({
      store: options.store,
      missingKeys,
      league,
      divineRateEx: rates.divineRateEx,
      chaosRateEx: rates.chaosRateEx,
      authProvider: options.cnAuthProvider,
      tradeClient: options.cnTradeClient,
      httpClient: options.client,
      cacheDir: options.cacheDir,
      proxy: options.proxy,
      timeoutMs: options.timeoutMs,
      env,
      offline,
    });
    if (gapRes.filledQuotes.size > 0) {
      for (const [k, q] of gapRes.filledQuotes.entries()) {
        quotes.set(k, q);
      }
      sources.push("cn_trade2_live");
      rates = applyOverrides(quotes, options.store, rates.divineRateEx, options.overrides);
      missingKeys = collectMissingKeys(quotes, options.requestedKeys);
    }
    warnings.push(...gapRes.warnings);
  }

  if (missingKeys.length > 0) {
    warnings.push(
      `国服缺失 ${missingKeys.length} 项报价（绝不混入国际服原价）：${missingKeys.join(", ")}。可通过 --price item=ex 或配置 POB2_CN_POESESSID 补全。`,
    );
  }

  return {
    realm: "cn",
    league,
    divineRateEx: rates.divineRateEx,
    chaosRateEx: rates.chaosRateEx,
    quotesByKey: quotes,
    missingKeys,
    sourceSummary: sources.length > 0 ? sources.join("+") : "cn_unavailable",
    stale: false,
    cacheHit: cnBook.cacheHit,
    warnings,
  };
}
