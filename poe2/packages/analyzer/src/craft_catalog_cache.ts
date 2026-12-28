// SPDX-License-Identifier: GPL-3.0-only
/**
 * Version-keyed `v8.serialize` precompiled `craft_catalog` disk & memory cache.
 * Mirrors `tree_1_0` (`tree_graph_cache.ts`) conventions: keyed by schema version,
 * CLI version, V8 version, and SHA-256 of underlying raw asset bytes; written via
 * `@pob4agents/platform` `atomicWriteFile`; silently falls back on corrupt/stale
 * entries or unwritable cache directories without throwing or polluting repo trees.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import zlib from "node:zlib";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  isRecord,
  PACKAGE_VERSION,
  stripUtf8Bom,
} from "@pob4agents/core";
import {
  CraftDataStore,
  type CraftingDataCatalog,
  type CraftStorePrecompiledSnapshot,
  isValidCraftStorePrecompiledSnapshot,
  ModPoolEngine,
  parseCraftingDataCatalog,
} from "@pob4agents/craft";
import { atomicWriteFile, resolveCacheDir } from "@pob4agents/platform";

export const CRAFT_CATALOG_CACHE_SCHEMA_VERSION = 1 as const;
const MAX_MEMORY_ENTRIES = 8;

const OPTIONAL_ASSET_SPECS = [
  { key: "overrides", file: "weights_overrides.json", gzipped: false },
  { key: "enBases", file: "poe2_en_bases.json.gz", gzipped: true },
  { key: "l10n", file: "poe2_craft_l10n.json.gz", gzipped: true },
  { key: "cnPatch", file: "wegame_cn_stat_patch.json.gz", gzipped: true },
] as const;

export interface CraftCatalogCacheOptions {
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly cliVersion?: string | undefined;
  readonly v8Version?: string | undefined;
  readonly disableDiskCache?: boolean | undefined;
}

export interface LoadedCraftCatalogResult {
  readonly engine: ModPoolEngine;
  readonly store: CraftDataStore;
  readonly catalog: CraftingDataCatalog;
  readonly cacheStatus:
    | "memory"
    | "disk_hit"
    | "disk_written"
    | "disk_unwritable"
    | "disk_disabled";
  readonly cachePath: string;
  readonly assetsSha256: string;
}

interface SerializedCraftCatalogPayload {
  readonly schemaVersion: typeof CRAFT_CATALOG_CACHE_SCHEMA_VERSION;
  readonly cliVersion: string;
  readonly v8Version: string;
  readonly assetsSha256: string;
  readonly catalog: CraftingDataCatalog;
  readonly precompiled: CraftStorePrecompiledSnapshot;
}

interface MemoryCacheEntry {
  readonly assetsSha256: string;
  readonly cachePath: string;
  readonly engine: ModPoolEngine;
  readonly store: CraftDataStore;
  readonly catalog: CraftingDataCatalog;
}

const craftCatalogMemoryCache = new Map<string, MemoryCacheEntry>();
const memoryCacheClearListeners: Array<() => void> = [];

/** Registers a module-local cache clear hook invoked by `clearCraftCatalogMemoryCache()`. */
export function registerCraftCatalogClearListener(listener: () => void): void {
  memoryCacheClearListeners.push(listener);
}

function sanitizeKeySegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_");
  return cleaned.length > 0 ? cleaned : "unknown";
}

function resolveEffectiveCacheDir(options: CraftCatalogCacheOptions): string {
  const explicitCache = options.cacheDir?.trim();
  if (explicitCache !== undefined && explicitCache.length > 0) {
    return path.resolve(explicitCache);
  }
  const explicitEnvCache = (options.env?.POB2_CACHE_DIR ?? "").trim();
  if (explicitEnvCache.length > 0) {
    return path.resolve(explicitEnvCache);
  }
  const explicitRuntime = options.runtimeDir?.trim();
  if (explicitRuntime !== undefined && explicitRuntime.length > 0) {
    return path.join(path.resolve(explicitRuntime), "cache");
  }
  const env = options.env ?? process.env;
  return resolveCacheDir(undefined, env);
}

/**
 * Deterministic version-keyed cache file path:
 * `<cacheDir>/craft_catalog.s<SCHEMA>.<CLI_VERSION>.v8-<v8Version>.<sha256Prefix>.v8`
 */
export function resolveCraftCatalogCachePath(
  assetsSha256: string,
  options: CraftCatalogCacheOptions = {},
): string {
  const cacheDir = resolveEffectiveCacheDir(options);
  const safeCliVer = sanitizeKeySegment(options.cliVersion ?? PACKAGE_VERSION);
  const safeV8Ver = sanitizeKeySegment(options.v8Version ?? process.versions.v8);
  const safeHash = sanitizeKeySegment(assetsSha256.slice(0, 16));
  return path.join(
    cacheDir,
    `craft_catalog.s${CRAFT_CATALOG_CACHE_SCHEMA_VERSION}.${safeCliVer}.v8-${safeV8Ver}.${safeHash}.v8`,
  );
}

export function clearCraftCatalogMemoryCache(): void {
  craftCatalogMemoryCache.clear();
  for (const listener of memoryCacheClearListeners) {
    listener();
  }
}

function isStringArray(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  for (let i = 0; i < raw.length; i += 1) {
    if (typeof raw[i] !== "string") return false;
  }
  return true;
}

function isValidClassEntry(raw: unknown): boolean {
  if (!isRecord(raw) || typeof raw.has_measured_normal_weights !== "boolean") return false;
  if (!isRecord(raw.pools)) return false;
  const p = raw.pools;
  return (
    Array.isArray(p.normal) &&
    Array.isArray(p.desecrated) &&
    Array.isArray(p.essence) &&
    Array.isArray(p.perfect_essence) &&
    Array.isArray(p.liquid)
  );
}

function isValidCatalogPayload(raw: unknown): raw is CraftingDataCatalog {
  if (!isRecord(raw)) return false;
  if (!isRecord(raw.modsView) || !isRecord(raw.overrides)) return false;
  if (typeof raw.modsView.patch !== "string" || !isRecord(raw.modsView.classes)) return false;
  const classEntries = Object.values(raw.modsView.classes);
  if (classEntries.length === 0) return false;
  for (let i = 0; i < classEntries.length; i += 1) {
    if (!isValidClassEntry(classEntries[i])) return false;
  }
  const ov = raw.overrides;
  if (
    typeof ov.patch !== "string" ||
    !isRecord(ov.defaults) ||
    typeof ov.defaults.desecrated_unomen_weight !== "number" ||
    !Number.isFinite(ov.defaults.desecrated_unomen_weight) ||
    typeof ov.defaults.unmeasured_normal_pool_weight !== "number" ||
    !Number.isFinite(ov.defaults.unmeasured_normal_pool_weight) ||
    !isStringArray(ov.removed_levers_in_patch) ||
    !isStringArray(ov.dormant_poe1_currencies_blacklist) ||
    !isRecord(ov.mod_weight_overrides)
  ) {
    return false;
  }
  for (const v of Object.values(ov.mod_weight_overrides)) {
    if (!isRecord(v) || typeof v.weight !== "number" || !Number.isFinite(v.weight)) {
      return false;
    }
  }
  if (raw.enBases !== undefined && !isRecord(raw.enBases)) return false;
  if (raw.l10n !== undefined && !isRecord(raw.l10n)) return false;
  if (raw.cnPatch !== undefined && !isRecord(raw.cnPatch)) return false;
  return true;
}

function isValidSerializedCraftCatalogPayload(
  raw: unknown,
  expectedCliVersion: string,
  expectedV8Version: string,
  expectedAssetsSha256: string,
): raw is SerializedCraftCatalogPayload {
  if (!isRecord(raw)) return false;
  return (
    raw.schemaVersion === CRAFT_CATALOG_CACHE_SCHEMA_VERSION &&
    raw.cliVersion === expectedCliVersion &&
    raw.v8Version === expectedV8Version &&
    raw.assetsSha256 === expectedAssetsSha256 &&
    isValidCatalogPayload(raw.catalog) &&
    isValidCraftStorePrecompiledSnapshot(raw.precompiled)
  );
}

interface RawAssetBuffers {
  readonly weightsBuf: Buffer;
  readonly overridesBuf: Buffer | null;
  readonly enBasesBuf: Buffer | null;
  readonly l10nBuf: Buffer | null;
  readonly cnPatchBuf: Buffer | null;
  readonly assetsSha256: string;
}

function readOptionalFileBuf(filePath: string): Buffer | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return fs.readFileSync(filePath);
}

function readRawAssetBuffersAndHash(resolvedDir: string): RawAssetBuffers {
  const weightsPath = path.join(resolvedDir, "modsview_weights.json.gz");
  if (!fs.existsSync(weightsPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 crafting weights asset not found: ${echoPath(weightsPath)}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const weightsBuf = fs.readFileSync(weightsPath);
  const overridesBuf = readOptionalFileBuf(path.join(resolvedDir, OPTIONAL_ASSET_SPECS[0].file));
  const enBasesBuf = readOptionalFileBuf(path.join(resolvedDir, OPTIONAL_ASSET_SPECS[1].file));
  const l10nBuf = readOptionalFileBuf(path.join(resolvedDir, OPTIONAL_ASSET_SPECS[2].file));
  const cnPatchBuf = readOptionalFileBuf(path.join(resolvedDir, OPTIONAL_ASSET_SPECS[3].file));

  const hash = createHash("sha256");
  const feed = (name: string, buf: Buffer | null): void => {
    hash.update(name);
    hash.update("\0");
    if (buf === null) {
      hash.update("0\0");
    } else {
      hash.update(`1:${buf.byteLength}\0`);
      hash.update(buf);
      hash.update("\0");
    }
  };
  feed("modsview_weights.json.gz", weightsBuf);
  feed(OPTIONAL_ASSET_SPECS[0].file, overridesBuf);
  feed(OPTIONAL_ASSET_SPECS[1].file, enBasesBuf);
  feed(OPTIONAL_ASSET_SPECS[2].file, l10nBuf);
  feed(OPTIONAL_ASSET_SPECS[3].file, cnPatchBuf);

  return {
    weightsBuf,
    overridesBuf,
    enBasesBuf,
    l10nBuf,
    cnPatchBuf,
    assetsSha256: hash.digest("hex"),
  };
}

function parseJsonBuffer(buf: Buffer, gzipped: boolean): unknown {
  const text = gzipped ? zlib.gunzipSync(buf).toString("utf8") : stripUtf8Bom(buf.toString("utf8"));
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function readDiskCachePayload(
  cachePath: string,
  cliVersion: string,
  v8Version: string,
  assetsSha256: string,
): SerializedCraftCatalogPayload | null {
  try {
    const rawBuf = fs.readFileSync(cachePath);
    if (rawBuf.byteLength === 0) return null;
    const decoded: unknown = v8.deserialize(rawBuf);
    return isValidSerializedCraftCatalogPayload(decoded, cliVersion, v8Version, assetsSha256)
      ? decoded
      : null;
  } catch {
    return null;
  }
}

function writeDiskCacheAtomicSafe(
  cachePath: string,
  payload: SerializedCraftCatalogPayload,
): boolean {
  try {
    const encoded = v8.serialize(payload);
    atomicWriteFile(cachePath, encoded, { guardRuntimePermission: false });
    return true;
  } catch {
    return false;
  }
}

function storeInMemoryCache(memKey: string, entry: MemoryCacheEntry): void {
  if (!craftCatalogMemoryCache.has(memKey) && craftCatalogMemoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldest = craftCatalogMemoryCache.keys().next().value;
    if (oldest !== undefined) {
      craftCatalogMemoryCache.delete(oldest);
    }
  }
  craftCatalogMemoryCache.set(memKey, entry);
}

/**
 * Load a `ModPoolEngine` + `CraftDataStore` + `CraftingDataCatalog` from `dataDir`,
 * backed by a content-addressed, version-keyed `v8.serialize` disk cache under the
 * runtime cache directory. Degrades silently on corrupt/stale cache files or read-only dirs.
 */
export function loadCraftCatalogFromDirWithCache(
  dataDir: string,
  options: CraftCatalogCacheOptions = {},
): LoadedCraftCatalogResult {
  const resolvedDir = path.resolve(dataDir);
  const raw = readRawAssetBuffersAndHash(resolvedDir);
  const cliVersion = options.cliVersion ?? PACKAGE_VERSION;
  const v8Version = options.v8Version ?? process.versions.v8;
  const cachePath = resolveCraftCatalogCachePath(raw.assetsSha256, options);
  const memKey = `${resolvedDir}::${cachePath}`;

  const memHit = craftCatalogMemoryCache.get(memKey);
  if (memHit !== undefined && memHit.assetsSha256 === raw.assetsSha256) {
    return {
      engine: memHit.engine,
      store: memHit.store,
      catalog: memHit.catalog,
      cacheStatus: "memory",
      cachePath,
      assetsSha256: raw.assetsSha256,
    };
  }

  if (options.disableDiskCache !== true) {
    const diskHit = readDiskCachePayload(cachePath, cliVersion, v8Version, raw.assetsSha256);
    if (diskHit !== null) {
      const store = new CraftDataStore(diskHit.catalog, diskHit.precompiled);
      const engine = new ModPoolEngine(store);
      storeInMemoryCache(memKey, {
        assetsSha256: raw.assetsSha256,
        cachePath,
        engine,
        store,
        catalog: diskHit.catalog,
      });
      return {
        engine,
        store,
        catalog: diskHit.catalog,
        cacheStatus: "disk_hit",
        cachePath,
        assetsSha256: raw.assetsSha256,
      };
    }
  }

  const modsView = parseJsonBuffer(raw.weightsBuf, true);
  const overrides =
    raw.overridesBuf !== null ? parseJsonBuffer(raw.overridesBuf, false) : undefined;
  const enBases = raw.enBasesBuf !== null ? parseJsonBuffer(raw.enBasesBuf, true) : undefined;
  const l10n = raw.l10nBuf !== null ? parseJsonBuffer(raw.l10nBuf, true) : undefined;
  const cnPatch = raw.cnPatchBuf !== null ? parseJsonBuffer(raw.cnPatchBuf, true) : undefined;

  const catalog = parseCraftingDataCatalog({
    modsView,
    overrides,
    enBases,
    l10n,
    cnPatch,
  });
  const store = new CraftDataStore(catalog);
  const engine = new ModPoolEngine(store);

  let cacheStatus: LoadedCraftCatalogResult["cacheStatus"] = "disk_disabled";
  if (options.disableDiskCache !== true) {
    const precompiled = store.toPrecompiledSnapshot();
    const payload: SerializedCraftCatalogPayload = {
      schemaVersion: CRAFT_CATALOG_CACHE_SCHEMA_VERSION,
      cliVersion,
      v8Version,
      assetsSha256: raw.assetsSha256,
      catalog,
      precompiled,
    };
    cacheStatus = writeDiskCacheAtomicSafe(cachePath, payload) ? "disk_written" : "disk_unwritable";
  }

  storeInMemoryCache(memKey, {
    assetsSha256: raw.assetsSha256,
    cachePath,
    engine,
    store,
    catalog,
  });
  return {
    engine,
    store,
    catalog,
    cacheStatus,
    cachePath,
    assetsSha256: raw.assetsSha256,
  };
}
