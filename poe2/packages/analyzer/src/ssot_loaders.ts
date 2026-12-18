// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { AppError, EXIT_CODES, echoPath, isRecord, stripUtf8Bom } from "@pob4agents/core";
import {
  CraftDataStore,
  type JackpotWhitelistDoc,
  ModPoolEngine,
  type ParseJackpotWhitelistOptions,
  PriceBook,
  parseCraftingDataCatalog,
  parseJackpotWhitelistDoc,
} from "@pob4agents/craft";
import { type CxPriceBook, readTrade2RealmDocs } from "@pob4agents/importers";
import { findUpDir } from "@pob4agents/lua-bridge";
import {
  parseRelicPoolDoc,
  parseRuneInstillCatalog,
  parseWaystoneBricksDoc,
  type RawTrade2RealmDocs,
  type Realm,
  type RelicPoolDoc,
  type ResolvedRealmMetaPair,
  type RuneInstillCatalog,
  resolveRealmMetaBundle,
  type WaystoneBricksDoc,
} from "@pob4agents/solvers";

/** Workload and build fixtures a packaged pob2 ships under `assets/ssot/`, as POSIX paths. */
export type SsotFixtureFile = "builds/waystone_bricks.json" | "workloads/relic_pool_45.json";

export interface LoadJackpotWhitelistFileOptions extends ParseJackpotWhitelistOptions {
  readonly useCache?: boolean | undefined;
  readonly missingKind?: "asset" | "custom" | undefined;
}

const craftEngineCache = new Map<string, ModPoolEngine>();
const runeCatalogCache = new Map<string, RuneInstillCatalog>();
const jackpotWhitelistCache = new Map<string, JackpotWhitelistDoc>();

function readJsonFile(filePath: string): unknown {
  const raw = stripUtf8Bom(fs.readFileSync(filePath, "utf8"));
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

function readGzipJsonFile(filePath: string): unknown {
  const compressed = fs.readFileSync(filePath);
  const inflated = zlib.gunzipSync(compressed).toString("utf8");
  const parsed: unknown = JSON.parse(inflated);
  return parsed;
}

function readOptionalGzipJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  return readGzipJsonFile(filePath);
}

function readOptionalJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  return readJsonFile(filePath);
}

/** The checkout's copy of a fixture, under `tools/golden-parity/fixtures/`. */
export function findRepoSsotFile(
  rel: SsotFixtureFile,
  anchors: readonly string[],
): string | undefined {
  const marker = path.join("tools", "golden-parity", "fixtures", ...rel.split("/"));
  const root = findUpDir(marker, [...anchors]);
  return root === undefined ? undefined : path.join(root, marker);
}

/**
 * Load and cache the PoE2 crafting `ModPoolEngine` from an explicit SSOT `data/` directory.
 */
export function loadCraftEngineFromDir(dataDir: string): ModPoolEngine {
  const resolvedDir = path.resolve(dataDir);
  const cached = craftEngineCache.get(resolvedDir);
  if (cached !== undefined) {
    return cached;
  }

  const weightsPath = path.join(resolvedDir, "modsview_weights.json.gz");
  if (!fs.existsSync(weightsPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 crafting weights asset not found: ${echoPath(weightsPath)}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const modsView = readGzipJsonFile(weightsPath);
  const overrides = readOptionalJson(path.join(resolvedDir, "weights_overrides.json"));
  const enBases = readOptionalGzipJson(path.join(resolvedDir, "poe2_en_bases.json.gz"));
  const l10n = readOptionalGzipJson(path.join(resolvedDir, "poe2_craft_l10n.json.gz"));

  const catalog = parseCraftingDataCatalog({
    modsView,
    overrides,
    enBases,
    l10n,
  });
  const store = new CraftDataStore(catalog);
  const engine = new ModPoolEngine(store);
  craftEngineCache.set(resolvedDir, engine);
  return engine;
}

/**
 * Load and validate a PoE2 crafting jackpot whitelist JSON from an explicit file path.
 */
export function loadCraftJackpotWhitelistFromFile(
  filePath: string,
  options: LoadJackpotWhitelistFileOptions = {},
): JackpotWhitelistDoc {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    if (options.missingKind === "custom") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Jackpot whitelist file not found: ${echoPath(resolvedPath)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 jackpot whitelist asset not found: ${echoPath(resolvedPath)}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const useCache = options.useCache === true;
  const cacheKey = `${resolvedPath}|${options.expectedPatch ?? ""}|${options.knownFamiliesBySlug !== undefined ? "fam" : "nofam"}`;
  if (useCache) {
    const cached = jackpotWhitelistCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
  }

  let rawJson: unknown;
  try {
    rawJson = readJsonFile(resolvedPath);
  } catch (err) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse jackpot whitelist JSON (${echoPath(resolvedPath)}): ${err instanceof Error ? err.message : String(err)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const parsed = parseJackpotWhitelistDoc(rawJson, {
    expectedPatch: options.expectedPatch,
    knownBaseSlugs: options.knownBaseSlugs,
    knownFamiliesBySlug: options.knownFamiliesBySlug,
  });
  if (!parsed.ok) {
    throw parsed.error;
  }
  if (useCache) {
    jackpotWhitelistCache.set(cacheKey, parsed.value);
  }
  return parsed.value;
}

/**
 * Load and cache `rune_instill_catalog.json.gz` from an explicit SSOT `data/` directory.
 */
export function loadRuneInstillCatalogFromDir(dataDir: string): RuneInstillCatalog {
  const resolvedDir = path.resolve(dataDir);
  const cached = runeCatalogCache.get(resolvedDir);
  if (cached !== undefined) {
    return cached;
  }

  const catalogPath = path.join(resolvedDir, "rune_instill_catalog.json.gz");
  if (!fs.existsSync(catalogPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 rune/instill catalog not found: ${catalogPath}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const raw = readGzipJsonFile(catalogPath);
  const parsed = parseRuneInstillCatalog(raw);
  if (!parsed.ok) {
    throw parsed.error;
  }
  runeCatalogCache.set(resolvedDir, parsed.value);
  return parsed.value;
}

function readRealmDocsOrThrow(metaDir: string, realm: Realm): RawTrade2RealmDocs {
  const docs = readTrade2RealmDocs(metaDir, realm);
  if (docs === null) {
    const missing = ["leagues", "items", "stats"]
      .map((kind) => path.join(metaDir, `${realm}_${kind}.json`))
      .find((fp) => !fs.existsSync(fp));
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Missing Trade2 metadata fixture file: ${missing ?? metaDir}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return docs;
}

/**
 * Load and resolve a tri-realm Trade2 metadata bundle from an explicit `trade2_meta` directory.
 */
export function loadTrade2MetaBundleFromDir(metaDir: string, realm: Realm): ResolvedRealmMetaPair {
  const resolvedDir = path.resolve(metaDir);
  const intlDocs = readRealmDocsOrThrow(resolvedDir, "intl");
  const targetDocs = realm === "intl" ? intlDocs : readRealmDocsOrThrow(resolvedDir, realm);
  const resolved = resolveRealmMetaBundle(realm, targetDocs, intlDocs);
  if (!resolved.ok) {
    throw resolved.error;
  }
  return resolved.value;
}

/**
 * Resolve the default Trade2 league for a realm from an explicit `trade2_meta` directory,
 * honoring an explicit override and falling back to `"Standard"` when metadata is unavailable.
 */
export function resolveDefaultLeagueFromMetaDir(
  metaDir: string | undefined,
  realm: Realm,
  explicitLeague?: string | undefined,
): string {
  if (explicitLeague !== undefined && explicitLeague.trim().length > 0) {
    return explicitLeague.trim();
  }
  if (metaDir !== undefined && metaDir.trim().length > 0) {
    try {
      const bundle = loadTrade2MetaBundleFromDir(metaDir, realm);
      if (bundle.targetMeta.league.trim().length > 0) {
        return bundle.targetMeta.league.trim();
      }
    } catch {
      // Fallback when offline Trade2 metadata fixtures are unavailable.
    }
  }
  return "Standard";
}

/**
 * Load and validate `waystone_bricks.json` from an explicit file path.
 */
export function loadWaystoneBricksFromFile(filePath: string): WaystoneBricksDoc {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Could not locate waystone_bricks.json asset: ${echoPath(resolvedPath)}`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Pass --bricks-file <path>, set POB2_WAYSTONE_BRICKS_PATH, or ensure bundled 'assets/ssot/builds/waystone_bricks.json' is present alongside pob2.",
      },
    );
  }
  const parsed = parseWaystoneBricksDoc(readJsonFile(resolvedPath));
  if (!parsed.ok) {
    throw parsed.error;
  }
  return parsed.value;
}

const UNREADABLE_POOL_CODES: ReadonlySet<string> = new Set(["EISDIR", "EACCES", "EPERM", "EBUSY"]);

/**
 * Load and validate a Sekhema relic pool JSON document from an explicit file path.
 */
export function loadRelicPoolFromFile(filePath: string): RelicPoolDoc {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Relic pool file not found: ${echoPath(resolvedPath)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Pass --pool <path-to-relic-pool.json>, a file listing your own relics.",
      },
    );
  }
  let rawPool: unknown;
  try {
    rawPool = readJsonFile(resolvedPath);
  } catch (err) {
    // The pool is always a file the caller wrote, so one that is not JSON, or is a directory or
    // unreadable, is a bad request. Anything else stays the internal error it is.
    const errno = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (!(err instanceof SyntaxError) && !UNREADABLE_POOL_CODES.has(errno)) {
      throw err;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Relic pool file is not readable JSON${errno.length > 0 ? ` (${errno})` : ""}: ${echoPath(resolvedPath)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  const parsed = parseRelicPoolDoc(rawPool);
  if (!parsed.ok) {
    throw parsed.error;
  }
  return parsed.value;
}

/**
 * Convert an importers `CxPriceBook` into `@pob4agents/craft`'s anti-poisoning `PriceBook`.
 */
export function cxToCraftPriceBook(
  cxBook: CxPriceBook,
  excluded?: readonly string[] | undefined,
): PriceBook {
  const volumesDiv: Record<string, number> = {};
  for (const [key, quote] of Object.entries(cxBook.quotesByKey)) {
    volumesDiv[key] = quote.volumeDiv;
  }
  const hasLivePrices = cxBook.sourceSummary !== "offline_baseline";
  return PriceBook.build(hasLivePrices ? cxBook.pricesByKey : undefined, {
    volumesDiv,
    sourceSummary: cxBook.sourceSummary,
    extraWarnings: cxBook.warnings,
    ...(excluded !== undefined && excluded.length > 0 ? { excluded } : {}),
  });
}
