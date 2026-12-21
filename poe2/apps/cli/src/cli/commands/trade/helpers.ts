// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  resolveDefaultLeagueFromMetaDir,
  type SecurableMarketPricer,
  type SecurablePriceQuote,
  type SecurableQuoteRequest,
} from "@pob4agents/analyzer";
import { AppError, boundLongTokens, EXIT_CODES, echoArg, redactSecrets } from "@pob4agents/core";
import {
  assertNoCookieCliArgs,
  createTrade2AuthProvider,
  createTrade2Client,
  getGGGRateLimiter,
  loadTrade2MetaBundle as loadLiveTrade2MetaBundle,
  localizeTrade2QueryForRealm,
  priceSingleItem,
  resolveCxPriceBook,
  type Trade2AuthProvider,
  type Trade2Client,
} from "@pob4agents/market";
import {
  buildItemPricerQuery,
  buildTrade2Shortlink,
  type CxPriceBook,
  type LocalizedTrade2QueryResult,
  lockSecurableQuery,
} from "@pob4agents/market/pure";
import { createNetHttpClient, isOfflineEnv, type NetHttpClient } from "@pob4agents/platform";
import {
  TRADE2_LOCKED_STATUS,
  type Trade2Currency,
  type Trade2DegradedReason,
  type Trade2QueryBody,
  type Trade2Realm,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { resolveTrade2MetaDir } from "../../../assets/data_loader.js";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import type { CliCommandContext } from "../../types.js";
import {
  buildCraftTargetStatGroups,
  buildExplicitStatIndex,
  type Trade2ExplicitStatIndex,
} from "./craft_pricer_stats.js";

export interface CliTrade2Session {
  readonly authProvider: Trade2AuthProvider;
  readonly client: Trade2Client;
  readonly httpClient: NetHttpClient;
  readonly cacheDir: string;
  readonly offline: boolean;
}

export function isEffectiveOffline(ctx: CliCommandContext): boolean {
  return ctx.flags.offline || isOfflineEnv(ctx.env);
}

function isLoopbackCnTestEnv(env: Readonly<NodeJS.ProcessEnv>): boolean {
  const raw = env.POB2_CN_TRADE_BASE_URL?.trim();
  return raw !== undefined && /^http:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/i.test(raw);
}

/**
 * Shared live CDN CX resolver (`#21/#22/#23`):
 * 1st GGG official CDN CX -> 2nd `poe.ninja/poe2` -> 3rd `poe2scout` -> 4th `offline_baseline`.
 * Honors `--offline` / `POB2_OFFLINE`, uses `<runtime>/cache` (or `POB2_CACHE_DIR`), never throws.
 */
export async function resolveCliCxPriceBook(
  ctx: CliCommandContext,
  league: string,
  realm: Trade2Realm = "intl",
): Promise<CxPriceBook> {
  const offline = isEffectiveOffline(ctx) || isLoopbackCnTestEnv(ctx.env);
  const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  return resolveCxPriceBook({
    realm,
    league,
    offline,
    env: ctx.env,
    cacheDir,
    timeoutMs: 5_000,
  });
}

/**
 * Normalize & redact Trade2 warnings, guaranteeing an explicit one-line reminder whenever a
 * user-configured session cookie (`POB2_POESESSID` / `POB2_CN_POESESSID`) was rejected by the
 * server (zero cookie echo; zero expiry warning when no cookie was configured).
 */
export function collectRedactedTradeWarnings(
  session: CliTrade2Session,
  rawWarnings: readonly string[],
  options: {
    readonly authFallback?: boolean | undefined;
    readonly degradedReason?: Trade2DegradedReason | undefined;
    readonly note?: string | undefined;
  } = {},
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (text: string): void => {
    const safe = session.authProvider.redact(text).trim();
    if (safe.length > 0 && !seen.has(safe)) {
      seen.add(safe);
      out.push(safe);
    }
  };
  for (const w of rawWarnings) {
    push(w);
  }
  const isExpiredSession =
    options.authFallback === true &&
    (options.degradedReason === "intl_session_expired" ||
      options.degradedReason === "cn_session_expired");
  if (isExpiredSession) {
    const alreadyNotified = out.some((w) => /POB2_(?:CN_)?POESESSID|POB2_POE_COOKIE/.test(w));
    if (!alreadyNotified) {
      if (
        options.note !== undefined &&
        /POB2_(?:CN_)?POESESSID|POB2_POE_COOKIE/.test(options.note)
      ) {
        push(options.note);
      } else if (options.degradedReason === "cn_session_expired") {
        push(
          "Configured POB2_CN_POESESSID expired or was rejected; downgraded to L0 securable shortlink. Update POB2_CN_POESESSID to restore CN L1 search.",
        );
      } else {
        push(
          "Configured POB2_POESESSID expired or was rejected; downgraded to Guest L1 / L0 securable mode. Update POB2_POESESSID to restore Auth L1 search.",
        );
      }
    }
  }
  return out;
}

export function sanitizeTradeErrorDetail(errOrMessage: unknown): string {
  const raw = errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage);
  const clean = boundLongTokens(
    redactSecrets(raw)
      .replace(/[\r\n\u2028\u2029]+/g, " ")
      .trim(),
  );
  return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean;
}

export function isDaemonUnreachableError(err: unknown): boolean {
  if (!(err instanceof AppError) || err.code !== "POE2-DAEMON-ERROR") {
    return false;
  }
  return (
    err.message === "PoB2 daemon is not running." || err.message.includes("refused the connection")
  );
}

export function mergeDeduplicatedWarnings(
  ...lists: readonly (readonly string[] | undefined)[]
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (list === undefined) continue;
    for (const entry of list) {
      const trimmed = entry.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

export function parseTrade2RealmFlag(raw: string | undefined): Trade2Realm {
  const low = (raw ?? "intl").trim().toLowerCase();
  if (low === "intl" || low === "tw" || low === "cn") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --realm '${echoArg(raw ?? "")}' (expected intl|tw|cn).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function parseTrade2CurrencyFlag(raw: string | undefined): Trade2Currency {
  const low = (raw ?? "exalted").trim().toLowerCase();
  if (low === "exalted" || low === "chaos" || low === "divine") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --currency '${echoArg(raw ?? "")}' (expected exalted|chaos|divine).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function parseOptionalTrade2CurrencyFlag(
  raw: string | undefined,
): Trade2Currency | "any" | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "any" || low === "exalted" || low === "chaos" || low === "divine") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --currency '${echoArg(raw)}' (expected any|exalted|chaos|divine).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

/**
 * Single CLI gateway into `@pob4agents/market` `auth_guard.ts`.
 * `apps/cli` NEVER reads `POB2_POESESSID` / `POB2_POE_COOKIE` / `POB2_CN_POESESSID` directly
 * and only observes `authTier` through `Trade2AuthProvider`.
 */
export function createCliTrade2Session(ctx: CliCommandContext): CliTrade2Session {
  assertNoCookieCliArgs(ctx.rawArgv);
  const offline = isEffectiveOffline(ctx);
  const targetEnv: NodeJS.ProcessEnv = ctx.env === process.env ? process.env : { ...ctx.env };
  const authProvider = createTrade2AuthProvider({
    env: targetEnv,
    purgeEnv: true,
  });
  const envCacheDir = targetEnv.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  const httpClient = createNetHttpClient({
    env: targetEnv,
    offline,
    cacheDir,
    ...(ctx.options.httpTransport !== undefined ? { transport: ctx.options.httpTransport } : {}),
  });
  const client = createTrade2Client({
    authProvider,
    httpClient,
    rateLimiterFactory: (realm) => getGGGRateLimiter(realm, { cacheDir }),
  });
  return { authProvider, client, httpClient, cacheDir, offline };
}

/**
 * Localize `query.name` / `query.type` in a CLI Trade2 query to `realm` before L1 search or L0 link.
 * Reuses the active session's `httpClient`/`cacheDir` and honors explicit `--meta-dir` / `--offline`.
 */
export async function localizeCliTrade2Query(
  ctx: CliCommandContext,
  session: CliTrade2Session,
  realm: Trade2Realm,
  queryBody: Trade2QueryBody,
  explicitMetaDir?: string | undefined,
): Promise<LocalizedTrade2QueryResult> {
  const fixtureDir = explicitMetaDir?.trim() || ctx.options.metaDir?.trim() || undefined;
  return localizeTrade2QueryForRealm(queryBody, {
    realm,
    assetsDir: resolveEffectiveAssetsDir({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    }),
    fixtureDir,
    cacheDir: session.cacheDir,
    offline: session.offline,
    httpClient: session.httpClient,
    env: ctx.env,
    cwd: ctx.cwd,
  });
}

export function resolveDefaultLeagueForRealm(
  ctx: CliCommandContext,
  realm: Trade2Realm,
  explicitLeague?: string | undefined,
  metaDir?: string | undefined,
): string {
  if (explicitLeague !== undefined && explicitLeague.trim().length > 0) {
    return explicitLeague.trim();
  }
  let resolvedMetaDir: string | undefined;
  try {
    resolvedMetaDir = resolveTrade2MetaDir({
      assetsDir: ctx.options.assetsDir,
      metaDir: metaDir ?? ctx.options.metaDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
  } catch {
    resolvedMetaDir = undefined;
  }
  return resolveDefaultLeagueFromMetaDir(resolvedMetaDir, realm, explicitLeague);
}

/** Normal (white) listings of one base: the base's own market price. */
export function buildNormalBaseQuery(baseName: string): Trade2QueryBody {
  return lockSecurableQuery({
    query: {
      status: { option: TRADE2_LOCKED_STATUS },
      type: baseName,
      filters: {
        type_filters: {
          filters: { rarity: { option: "normal" } },
        },
      },
      stats: [],
    },
    sort: { price: "asc" },
  });
}

export interface CliSecurableMarketPricer extends SecurableMarketPricer {
  getTradeWarnings(): readonly string[];
}

/**
 * Adapter wiring `@pob4agents/market` `priceSingleItem` into `@pob4agents/analyzer`'s
 * `SecurableMarketPricer` for `#23` Buy-vs-Craft, `craft plan-v2`, and `#18` `craft for-slot`.
 */
export function createCliSecurableMarketPricer(
  ctx: CliCommandContext,
  realm: Trade2Realm,
  league: string,
  preResolvedPriceBook?: CxPriceBook | undefined,
): CliSecurableMarketPricer {
  const session = createCliTrade2Session(ctx);
  const collectedWarnings: string[] = [];
  const seenWarnings = new Set<string>();
  const pushWarning = (w: string): void => {
    const trimmed = w.trim();
    if (trimmed.length > 0 && !seenWarnings.has(trimmed)) {
      seenWarnings.add(trimmed);
      collectedWarnings.push(trimmed);
    }
  };
  let priceBookPromise: Promise<CxPriceBook> | undefined =
    preResolvedPriceBook !== undefined ? Promise.resolve(preResolvedPriceBook) : undefined;
  let statIndexPromise: Promise<Trade2ExplicitStatIndex | null> | undefined;

  const getPriceBook = (): Promise<CxPriceBook> => {
    if (priceBookPromise === undefined) {
      priceBookPromise = resolveCliCxPriceBook(ctx, league, realm);
    }
    return priceBookPromise;
  };

  const getStatIndex = (): Promise<Trade2ExplicitStatIndex | null> => {
    if (statIndexPromise === undefined) {
      const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
      const cacheDir =
        envCacheDir !== undefined && envCacheDir.length > 0
          ? envCacheDir
          : path.join(ctx.runtimeDir, "cache");
      statIndexPromise = loadLiveTrade2MetaBundle(realm, {
        assetsDir: resolveEffectiveAssetsDir({
          assetsDir: ctx.options.assetsDir,
          cwd: ctx.cwd,
          env: ctx.env,
        }),
        offline: session.offline,
        env: ctx.env,
        cacheDir,
      })
        .then((bundle) => buildExplicitStatIndex(bundle.intlStatTextById))
        .catch(() => null);
    }
    return statIndexPromise;
  };

  const runQuote = async (params: {
    readonly baseName: string;
    readonly ilvl: number;
    readonly fracturedOnly: boolean;
    readonly rarityOption?: "normal" | "magic" | "nonunique" | undefined;
    readonly excludeCorruptedAndMirrored?: boolean | undefined;
    readonly stats?: readonly Trade2StatGroup[] | undefined;
    readonly statsFilterApplied?: boolean | undefined;
  }): Promise<SecurablePriceQuote> => {
    const priceBook = await getPriceBook();
    const res = await priceSingleItem({
      realm,
      league,
      queryBody: buildItemPricerQuery(params),
      currency: "exalted",
      offline: session.offline,
      priceBook,
      client: session.client,
    });
    const safeWarnings = collectRedactedTradeWarnings(session, [], {
      authFallback: res.authFallback,
      degradedReason: res.degradedReason,
      note: res.note,
    });
    for (const w of safeWarnings) {
      pushWarning(w);
    }
    return {
      statusOption: TRADE2_LOCKED_STATUS,
      authTier: res.authTier ?? session.client.getAuthTier(realm),
      medianEx: res.medianPrice ?? null,
      lowEx: res.minPrice ?? null,
      sampleCount: res.sampleCount ?? 0,
      totalListings: res.totalListings ?? null,
      ...(params.statsFilterApplied !== undefined
        ? { statsFilterApplied: params.statsFilterApplied }
        : {}),
      tradeUrl: res.tradeUrl,
      ...(res.degradedReason !== undefined ? { degradedReason: res.degradedReason } : {}),
    };
  };

  const quoteFinishedItem = async (req: SecurableQuoteRequest): Promise<SecurablePriceQuote> => {
    // Preserve legacy v1 callers verbatim without loading Trade2 stat metadata or altering query shape
    if (req.requireStatFilters !== true) {
      return runQuote({
        baseName: req.baseName,
        ilvl: req.ilvl,
        fracturedOnly: false,
      });
    }
    const statIndex = await getStatIndex();
    const compiled =
      statIndex !== null
        ? buildCraftTargetStatGroups(
            statIndex,
            req.targets,
            req.flexibleGroups,
            req.targetMinThresholds,
          )
        : { statGroups: [], allTargetsMapped: false, unmappedTargets: req.targets };
    if (!compiled.allTargetsMapped || compiled.statGroups.length === 0) {
      const fallbackQuery = buildItemPricerQuery({
        baseName: req.baseName,
        ilvl: req.ilvl,
        fracturedOnly: false,
        rarityOption: "nonunique",
        excludeCorruptedAndMirrored: true,
        stats: compiled.statGroups,
      });
      const unmappedText =
        compiled.unmappedTargets.length > 0 ? compiled.unmappedTargets.join("; ") : "无目标词缀";
      pushWarning(
        `[finished-quote-skipped] 目标词缀未能全部映射至 Trade2 stat ID（${unmappedText}），已跳过自动成品估价以避免把裸底材价误当成品价；请手动传入 --buy-price。`,
      );
      return {
        statusOption: TRADE2_LOCKED_STATUS,
        authTier: session.client.getAuthTier(realm),
        medianEx: null,
        lowEx: null,
        sampleCount: 0,
        totalListings: null,
        statsFilterApplied: false,
        tradeUrl: buildTrade2Shortlink(realm, league, fallbackQuery).url,
      };
    }
    return runQuote({
      baseName: req.baseName,
      ilvl: req.ilvl,
      fracturedOnly: false,
      rarityOption: "nonunique",
      excludeCorruptedAndMirrored: true,
      stats: compiled.statGroups,
      statsFilterApplied: true,
    });
  };

  return {
    quoteFinishedItem,
    quoteFracturedBase: (req) =>
      runQuote({
        baseName: req.baseName,
        ilvl: req.ilvl,
        fracturedOnly: true,
        ...(req.requireStatFilters === true
          ? { rarityOption: "nonunique", excludeCorruptedAndMirrored: true }
          : {}),
      }),
    quoteNormalBase: (req) =>
      runQuote({
        baseName: req.baseName,
        ilvl: req.ilvl,
        fracturedOnly: false,
        ...(req.requireStatFilters === true
          ? {
              rarityOption: req.baseRarity === "any" ? "nonunique" : (req.baseRarity ?? "normal"),
              excludeCorruptedAndMirrored: true,
            }
          : {}),
      }),
    getTradeWarnings: () => [...collectedWarnings],
  };
}
