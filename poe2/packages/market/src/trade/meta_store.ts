// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, isRecord, readOptionalString, stripUtf8Bom } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import {
  createNetHttpClient,
  isOfflineEnv,
  type NetHttpClient,
  resolveCacheDir,
} from "@pob4agents/platform";
import {
  type RawTrade2RealmDocs,
  TRADE2_META_DATA_SUBDIR,
  type Trade2QueryBody,
  type Trade2Realm,
  type Trade2StatFilter,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { alignTrade2MetaItems, safeRecordFromMap } from "./item_localize_align.js";
import { lockSecurableQuery, TRADE2_REALM_HOSTS } from "./securable.js";
import { indexTrade2StatCatalog, type Trade2StatCatalog } from "./stat_options.js";

export const TRADE2_META_TTL_MS = 24 * 60 * 60 * 1000;
const EXCLUDED_DEFAULT_LEAGUE_RE =
  /(?:\b(?:standard|hardcore|hc|ssf|ruthless)\b|solo\s+self[- ]found|標準模式|标准模式|專家|专家|永久|孤狼|独狼|自力|無情|无情)/iu;

export type { RawTrade2RealmDocs };

export interface LoadedTrade2MetaBundle {
  readonly realm: Trade2Realm;
  readonly targetDocs: RawTrade2RealmDocs;
  readonly intlDocs: RawTrade2RealmDocs;
  readonly league: string;
  readonly source: "fixture" | "cache" | "live" | "stale_cache";
  readonly statTextById: ReadonlyMap<string, string>;
  readonly intlStatTextById: ReadonlyMap<string, string>;
  readonly statCatalog: Trade2StatCatalog;
  readonly uniqueEnToLocal: Readonly<Record<string, string>>;
  readonly baseEnToLocal: Readonly<Record<string, string>>;
}

export interface LoadTrade2MetaOptions {
  readonly fixtureDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly refresh?: boolean | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly nowMs?: number | undefined;
}

const TRADE2_META_MARKER = "intl_stats.json";

export interface Trade2MetaDirOptions {
  readonly fixtureDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly cwd?: string | undefined;
}

/**
 * The bundled snapshot: `trade2_meta` in the data directory `locatePoe2Assets()` finds, so it
 * follows `assetsDir`, `POB2_ASSETS_DIR`, the SEA's `assets/ssot` and the checkout like every
 * other asset. Undefined when the assets cannot be located or hold no snapshot.
 */
export function findBundledTrade2MetaDir(options: Trade2MetaDirOptions = {}): string | undefined {
  let dataDir: string;
  try {
    dataDir = locatePoe2Assets({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env: options.env,
      startDir: options.cwd,
    }).dataDir;
  } catch {
    return undefined;
  }
  const metaDir = path.join(dataDir, TRADE2_META_DATA_SUBDIR);
  return fs.existsSync(path.join(metaDir, TRADE2_META_MARKER)) ? metaDir : undefined;
}

/**
 * The Trade2 metadata directory: an explicit `fixtureDir` or `POB2_META_FIXTURE_DIR` (null when
 * it does not exist), else the bundled snapshot.
 */
export function resolveTrade2MetaFixtureDir(options: Trade2MetaDirOptions = {}): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const explicit = options.fixtureDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(cwd, explicit);
    return fs.existsSync(resolved) ? resolved : null;
  }
  return findBundledTrade2MetaDir(options) ?? null;
}

export function pickCurrentSoftcoreLeague(leaguesDoc: unknown): string {
  if (!isRecord(leaguesDoc) || !Array.isArray(leaguesDoc.result)) {
    return "Standard";
  }
  const candidates: Array<{ readonly id: string; readonly text?: string | undefined }> = [];
  for (const row of leaguesDoc.result) {
    if (!isRecord(row)) {
      continue;
    }
    const id = readOptionalString(row, "id")?.trim();
    const text = readOptionalString(row, "text")?.trim();
    const realm = readOptionalString(row, "realm");
    if (id !== undefined && id.length > 0 && (realm === undefined || realm === "poe2")) {
      candidates.push({ id, ...(text !== undefined ? { text } : {}) });
    }
  }
  for (const entry of candidates) {
    const combined =
      entry.text !== undefined && entry.text.length > 0 ? `${entry.id} ${entry.text}` : entry.id;
    if (!EXCLUDED_DEFAULT_LEAGUE_RE.test(combined)) {
      return entry.id;
    }
  }
  return candidates[0]?.id ?? "Standard";
}

function indexStatsById(statsDoc: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!isRecord(statsDoc) || !Array.isArray(statsDoc.result)) {
    return out;
  }
  for (const grp of statsDoc.result) {
    if (!isRecord(grp) || !Array.isArray(grp.entries)) {
      continue;
    }
    for (const entry of grp.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const id = readOptionalString(entry, "id");
      const text = readOptionalString(entry, "text");
      if (id !== undefined && id.length > 0 && text !== undefined && !out.has(id)) {
        out.set(id, text);
      }
    }
  }
  return out;
}

/** A realm's `{realm}_{leagues,items,stats}.json` from a metadata directory; null if one is missing. */
export function readTrade2RealmDocs(
  fixtureDir: string,
  realm: Trade2Realm,
): RawTrade2RealmDocs | null {
  const leaguesPath = path.join(fixtureDir, `${realm}_leagues.json`);
  const itemsPath = path.join(fixtureDir, `${realm}_items.json`);
  const statsPath = path.join(fixtureDir, `${realm}_stats.json`);
  if (!fs.existsSync(leaguesPath) || !fs.existsSync(itemsPath) || !fs.existsSync(statsPath)) {
    return null;
  }
  return {
    leagues: JSON.parse(stripUtf8Bom(fs.readFileSync(leaguesPath, "utf8"))),
    items: JSON.parse(stripUtf8Bom(fs.readFileSync(itemsPath, "utf8"))),
    stats: JSON.parse(stripUtf8Bom(fs.readFileSync(statsPath, "utf8"))),
  };
}

async function fetchLiveJson(client: NetHttpClient, url: string): Promise<unknown> {
  const resp = await client.request({ method: "GET", url });
  if (resp.status >= 200 && resp.status < 300) {
    const payload: unknown = JSON.parse(resp.body.toString("utf8"));
    return payload;
  }
  throw new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `HTTP ${resp.status} fetching ${client.redact(url)}`,
    { exitCode: EXIT_CODES.INVALID_ARGS, details: { status: resp.status } },
  );
}

function wrapMetaLoadError(realm: Trade2Realm, err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Failed to load Trade2 metadata for realm '${realm}': ${err instanceof Error ? err.message : String(err)}`,
    { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
  );
}

async function fetchOrLoadRealmDocs(
  realm: Trade2Realm,
  options: LoadTrade2MetaOptions,
): Promise<{
  readonly docs: RawTrade2RealmDocs;
  readonly source: "fixture" | "cache" | "live" | "stale_cache";
}> {
  const env = options.env ?? process.env;
  const offline = options.offline ?? options.client?.offline ?? isOfflineEnv(env);
  const explicitFixture =
    options.fixtureDir !== undefined || (env.POB2_META_FIXTURE_DIR ?? "").trim().length > 0;
  const fixtureDir = resolveTrade2MetaFixtureDir({
    fixtureDir: options.fixtureDir,
    assetsDir: options.assetsDir,
    cwd: options.cwd,
    env,
  });

  if ((explicitFixture || offline) && fixtureDir !== null) {
    const docs = readTrade2RealmDocs(fixtureDir, realm);
    if (docs !== null) {
      return { docs, source: "fixture" };
    }
  }

  const client =
    options.client ??
    createNetHttpClient({
      offline,
      cacheDir: options.cacheDir ?? resolveCacheDir(undefined, env),
      env,
    });
  const base = TRADE2_REALM_HOSTS[realm];

  const [leaguesRes, itemsRes, statsRes] = await Promise.allSettled([
    fetchLiveJson(client, `${base}/api/trade2/data/leagues`),
    client.getCachedJson({
      url: `${base}/api/trade2/data/items`,
      cacheKey: `trade2_meta_${realm}_items`,
      ttlMs: TRADE2_META_TTL_MS,
      forceRefresh: options.refresh,
      nowMs: options.nowMs,
    }),
    client.getCachedJson({
      url: `${base}/api/trade2/data/stats`,
      cacheKey: `trade2_meta_${realm}_stats`,
      ttlMs: TRADE2_META_TTL_MS,
      forceRefresh: options.refresh,
      nowMs: options.nowMs,
    }),
  ]);

  if (
    leaguesRes.status === "fulfilled" &&
    itemsRes.status === "fulfilled" &&
    statsRes.status === "fulfilled"
  ) {
    const anyStale = itemsRes.value.stale || statsRes.value.stale;
    const allCache = itemsRes.value.fromCache && statsRes.value.fromCache;
    return {
      docs: {
        leagues: leaguesRes.value,
        items: itemsRes.value.data,
        stats: statsRes.value.data,
      },
      source: anyStale ? "stale_cache" : allCache ? "cache" : "live",
    };
  }

  const firstErr: unknown =
    leaguesRes.status === "rejected"
      ? leaguesRes.reason
      : itemsRes.status === "rejected"
        ? itemsRes.reason
        : statsRes.status === "rejected"
          ? statsRes.reason
          : new Error("Unknown Trade2 metadata error");

  // The network failed: fall back to the bundled snapshot for whatever it could not fetch.
  const fixtureDocs = fixtureDir !== null ? readTrade2RealmDocs(fixtureDir, realm) : null;
  if (fixtureDocs !== null) {
    return {
      docs: {
        leagues: leaguesRes.status === "fulfilled" ? leaguesRes.value : fixtureDocs.leagues,
        items: itemsRes.status === "fulfilled" ? itemsRes.value.data : fixtureDocs.items,
        stats: statsRes.status === "fulfilled" ? statsRes.value.data : fixtureDocs.stats,
      },
      source: "fixture",
    };
  }

  throw wrapMetaLoadError(realm, firstErr);
}

/**
 * 3-realm Trade2 metadata store (`leagues` always live without disk cache + 24h TTL atomic cache
 * for `items`/`stats` + bundled fixture fallback + English fallback).
 * Returns `RawTrade2RealmDocs` directly consumable by `@pob4agents/solvers`'s `resolveRealmMetaBundle`.
 */
export async function loadTrade2MetaBundle(
  realm: Trade2Realm,
  options: LoadTrade2MetaOptions = {},
): Promise<LoadedTrade2MetaBundle> {
  const intlLoaded = await fetchOrLoadRealmDocs("intl", options);
  const targetLoaded = realm === "intl" ? intlLoaded : await fetchOrLoadRealmDocs(realm, options);

  const intlStatTextById = indexStatsById(intlLoaded.docs.stats);
  const statTextById =
    realm === "intl" ? intlStatTextById : indexStatsById(targetLoaded.docs.stats);
  const statCatalog = indexTrade2StatCatalog(targetLoaded.docs.stats, intlLoaded.docs.stats);

  const aligned = alignTrade2MetaItems(
    intlLoaded.docs.items,
    realm === "intl" ? intlLoaded.docs.items : targetLoaded.docs.items,
  );
  const baseEnToLocal = safeRecordFromMap(aligned.baseEnToLocal);
  const uniqueEnToLocal = safeRecordFromMap(aligned.uniqueEnToLocal);

  return {
    realm,
    targetDocs: targetLoaded.docs,
    intlDocs: intlLoaded.docs,
    league: pickCurrentSoftcoreLeague(targetLoaded.docs.leagues),
    source: targetLoaded.source,
    statTextById,
    intlStatTextById,
    statCatalog,
    uniqueEnToLocal,
    baseEnToLocal,
  };
}

export interface Trade2StatIdValidationResult {
  readonly validated: boolean;
  readonly unknownIds: readonly string[];
  readonly sanitizedQuery: Trade2QueryBody;
  readonly warnings: readonly string[];
}

function isStatFilterKnownInBundle(
  filter: Trade2StatFilter,
  bundle: Pick<LoadedTrade2MetaBundle, "statCatalog" | "statTextById" | "intlStatTextById">,
): boolean {
  const id = filter.id.trim();
  if (id.length === 0) {
    return false;
  }
  const optVal = filter.value?.option;
  if (optVal !== undefined && bundle.statCatalog.byId.has(`${id}@${String(optVal)}`)) {
    return true;
  }
  if (
    bundle.statCatalog.byId.has(id) ||
    bundle.statTextById.has(id) ||
    bundle.intlStatTextById.has(id)
  ) {
    return true;
  }
  const pipeIdx = id.indexOf("|");
  if (pipeIdx > 0) {
    const baseId = id.slice(0, pipeIdx);
    if (
      bundle.statCatalog.byId.has(baseId) ||
      bundle.statTextById.has(baseId) ||
      bundle.intlStatTextById.has(baseId)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Incremental I-4: strict pre-validation of raw Trade2 stat IDs against `/api/trade2/data/stats`.
 *
 * STRICT OFFLINE INVARIANT:
 * - Active ONLY when `bundle.source === "live" || bundle.source === "cache"`.
 * - NEVER blocks or strips stats when `bundle.source === "fixture"` (offline 1,192-entry bundled
 *   snapshot or `drifted_1_0` test fixture) or `"stale_cache"`.
 * - In `"fail"` mode (user-supplied `--stat-filter` / `--query`), throws `AppError("POE2-INVALID-ARGS")`
 *   on any unknown stat ID so Trade2 never silently drops/relaxes a filter.
 * - In `"skip"` mode (auto-generated queries), strips unknown IDs with explicit warnings.
 */
export function validateTrade2QueryStatIds(
  queryBody: Trade2QueryBody,
  bundle: Pick<
    LoadedTrade2MetaBundle,
    "source" | "statCatalog" | "statTextById" | "intlStatTextById"
  >,
  mode: "fail" | "skip" = "fail",
): Trade2StatIdValidationResult {
  const locked = lockSecurableQuery(queryBody);
  if (bundle.source !== "live" && bundle.source !== "cache") {
    return { validated: false, unknownIds: [], sanitizedQuery: locked, warnings: [] };
  }
  const groups = locked.query.stats ?? [];
  if (groups.length === 0) {
    return { validated: true, unknownIds: [], sanitizedQuery: locked, warnings: [] };
  }
  const unknownIds: string[] = [];
  const unknownSet = new Set<string>();
  const nextGroups: Trade2StatGroup[] = [];

  for (const grp of groups) {
    if (grp.disabled === true) {
      nextGroups.push(grp);
      continue;
    }
    const kept: Trade2StatFilter[] = [];
    for (const f of grp.filters) {
      if (f.disabled === true || isStatFilterKnownInBundle(f, bundle)) {
        kept.push(f);
      } else {
        if (!unknownSet.has(f.id)) {
          unknownSet.add(f.id);
          unknownIds.push(f.id);
        }
      }
    }
    if (kept.length > 0) {
      if (grp.type === "count" && grp.value?.min !== undefined && grp.value.min > kept.length) {
        nextGroups.push({
          ...grp,
          value: { ...grp.value, min: kept.length },
          filters: kept,
        });
      } else {
        nextGroups.push({ ...grp, filters: kept });
      }
    }
  }

  if (unknownIds.length === 0) {
    return { validated: true, unknownIds: [], sanitizedQuery: locked, warnings: [] };
  }
  if (mode === "fail") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown Trade2 stat ID(s) not present in active /api/trade2/data/stats (${bundle.source}): ${unknownIds.slice(0, 5).join(", ")}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 trade stats <query>' to look up valid PoE2 1.0 Trade2 stat IDs.",
        details: { unknownIds },
      },
    );
  }
  const sanitizedQuery = lockSecurableQuery({
    ...locked,
    query: { ...locked.query, stats: nextGroups },
  });
  return {
    validated: true,
    unknownIds,
    sanitizedQuery,
    warnings: [
      `[stat-id-guard] Skipped ${unknownIds.length} unknown Trade2 stat ID(s) absent from ${bundle.source} metadata: ${unknownIds.slice(0, 5).join(", ")}.`,
    ],
  };
}
