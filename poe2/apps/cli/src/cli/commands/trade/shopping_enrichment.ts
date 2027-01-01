// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fetchCnPoeCurrencyBook } from "@pob4agents/atlas";
import { buildSupportMetaLookup, getGameDataStore } from "@pob4agents/game-store";
import {
  fetchPoeNinjaUniquePrices,
  inferUniqueOverviewCategoryForSlot,
  lookupUniquePriceEx,
} from "@pob4agents/market";
import {
  type CxPriceBook,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  extractCleanUniqueName,
  resolveCxCanonicalKey,
  type ShoppingItemInput,
  type ShoppingListInput,
} from "@pob4agents/market/pure";
import { createNetHttpClient } from "@pob4agents/platform";
import type { CliCommandContext } from "../../types.js";
import { isEffectiveOffline, resolveCliCxPriceBook } from "./helpers.js";

export function loadLineageAndGemLocalization(
  ctx: CliCommandContext,
  realm: ShoppingListInput["realm"],
): {
  readonly lineageGemNames: ReadonlySet<string>;
  readonly gemToLocal: Readonly<Record<string, string>>;
} {
  const lineageGemNames = new Set<string>();
  const gemToLocal: Record<string, string> = {};
  try {
    const store = getGameDataStore({
      assetsDir: ctx.options.assetsDir,
      env: ctx.env,
    });
    const lookup = buildSupportMetaLookup(store);
    for (const [key, entry] of lookup.entries()) {
      if (entry.isLineage) {
        lineageGemNames.add(key);
      }
    }
    if (realm !== "intl") {
      for (const gem of store.getGems()) {
        const local =
          realm === "cn"
            ? gem.zhCn.trim()
            : gem.zhTw.trim().length > 0
              ? gem.zhTw.trim()
              : gem.zhCn.trim();
        const enName = gem.name.trim();
        if (enName.length === 0 || local.length === 0) {
          continue;
        }
        gemToLocal[enName] = local;
        gemToLocal[enName.toLowerCase()] = local;
        if (enName.toLowerCase().endsWith(" support")) {
          const stripped = enName.slice(0, -" support".length).trim();
          if (stripped.length > 0) {
            gemToLocal[stripped] = local;
            gemToLocal[stripped.toLowerCase()] = local;
          }
        }
      }
    }
  } catch {
    // Optional lineage & gem localization catalog enrichment.
  }
  return { lineageGemNames, gemToLocal };
}

export async function resolveShoppingPriceBook(
  ctx: CliCommandContext,
  league: string,
  realm: ShoppingListInput["realm"],
): Promise<CxPriceBook> {
  if (realm !== "cn") {
    return resolveCliCxPriceBook(ctx, league, realm);
  }
  const offline = isEffectiveOffline(ctx);
  const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  const client =
    ctx.options.httpTransport !== undefined
      ? createNetHttpClient({
          env: ctx.env,
          offline,
          cacheDir,
          transport: ctx.options.httpTransport,
        })
      : undefined;
  const cnBook = await fetchCnPoeCurrencyBook({
    offline,
    env: ctx.env,
    cacheDir,
    timeoutMs: 5_000,
    ...(client !== undefined ? { client } : {}),
  });
  if (cnBook.quotesByKey.size <= 1) {
    const fallbackWarnings =
      cnBook.warnings.length > 0
        ? cnBook.warnings
        : [
            "[cn-poecurrency-fallback] CN poecurrency.top returned no usable live quotes; fell back to offline_baseline.",
          ];
    return {
      league,
      divineRateEx: cnBook.divineRateEx ?? DEFAULT_DIVINE_RATE_EX,
      chaosRateEx: cnBook.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX,
      pricesByKey: {},
      quotesByKey: {},
      sourceSummary: "offline_baseline",
      stale: false,
      hoursAggregated: [],
      warnings: fallbackWarnings,
    };
  }
  const pricesByKey: Record<string, number> = {};
  for (const [rawKey, q] of cnBook.quotesByKey.entries()) {
    if (!Number.isFinite(q.exalted) || q.exalted <= 0) continue;
    pricesByKey[rawKey] = q.exalted;
    pricesByKey[resolveCxCanonicalKey(rawKey)] = q.exalted;
    if (q.en !== undefined && q.en.trim().length > 0) {
      pricesByKey[resolveCxCanonicalKey(q.en)] = q.exalted;
    }
  }
  return {
    league,
    divineRateEx: cnBook.divineRateEx ?? DEFAULT_DIVINE_RATE_EX,
    chaosRateEx: cnBook.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX,
    pricesByKey,
    quotesByKey: {},
    sourceSummary: "poecurrency_cn",
    stale: false,
    hoursAggregated: [cnBook.hourBucketTs],
    warnings: cnBook.warnings,
  };
}

export async function enrichItemsWithL0UniquePrices(
  ctx: CliCommandContext,
  realm: ShoppingListInput["realm"],
  league: string,
  items: readonly ShoppingItemInput[],
  priceBook: ShoppingListInput["priceBook"],
): Promise<readonly ShoppingItemInput[]> {
  if (realm !== "intl" || isEffectiveOffline(ctx)) {
    return items;
  }
  const unpricedUniques = items.filter(
    (it) => it.rarity === "Unique" && (it.cachedPriceEx === undefined || it.cachedPriceEx <= 0),
  );
  if (unpricedUniques.length === 0) {
    return items;
  }
  const categories = unpricedUniques.map((it) => inferUniqueOverviewCategoryForSlot(it.slot));
  const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  const uniquePrices = await fetchPoeNinjaUniquePrices({
    league,
    categories,
    cacheDir,
    env: ctx.env,
    offline: false,
    timeoutMs: 5_000,
    divineRateEx: priceBook?.divineRateEx,
    chaosRateEx: priceBook?.chaosRateEx,
  });
  if (uniquePrices.size === 0) {
    return items;
  }
  return items.map((it) => {
    if (it.rarity !== "Unique" || (it.cachedPriceEx !== undefined && it.cachedPriceEx > 0)) {
      return it;
    }
    const cleanName = extractCleanUniqueName(it);
    const priceEx = lookupUniquePriceEx(uniquePrices, cleanName, it.baseType);
    if (priceEx === undefined) {
      return it;
    }
    return {
      ...it,
      name: cleanName,
      cachedPriceEx: priceEx,
      cachedPriceSource: "poe_ninja_l0" as const,
    };
  });
}
