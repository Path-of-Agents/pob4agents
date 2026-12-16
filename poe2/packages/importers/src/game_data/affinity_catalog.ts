// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  type AffinityCatalogIndex,
  AppError,
  createAffinityCatalogIndex,
  EXIT_CODES,
  echoPath,
  parseAffinityCatalog,
} from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { AffinityCatalogEntry } from "@pob4agents/schema";

export const AFFINITY_CATALOG_FILENAME = "affinity_catalog.json.gz";

const catalogIndexCache = new Map<string, AffinityCatalogIndex>();

export interface LoadAffinityCatalogOptions {
  readonly assetsDir?: string | undefined;
  readonly startDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

/** Load and cache `affinity_catalog.json.gz` from an explicit SSOT `data/` directory. */
export function loadAffinityCatalogFromDir(dataDir: string): AffinityCatalogIndex {
  const resolvedDir = path.resolve(dataDir);
  const cached = catalogIndexCache.get(resolvedDir);
  if (cached !== undefined) {
    return cached;
  }
  const catalogPath = path.join(resolvedDir, AFFINITY_CATALOG_FILENAME);
  if (!fs.existsSync(catalogPath)) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Required PoE2 affinity catalog not found: ${echoPath(catalogPath)}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  let parsedJson: unknown;
  try {
    const gz = fs.readFileSync(catalogPath);
    const inflated = zlib.gunzipSync(gz).toString("utf8");
    parsedJson = JSON.parse(inflated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      `Failed to read affinity catalog '${echoPath(catalogPath)}': ${msg}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, cause: err },
    );
  }
  const catalog = parseAffinityCatalog(parsedJson);
  const index = createAffinityCatalogIndex(catalog);
  catalogIndexCache.set(resolvedDir, index);
  return index;
}

/** Resolve SSOT assets dir via `locatePoe2Assets()` and return the cached Affinity catalog index. */
export function loadAffinityCatalog(
  options: LoadAffinityCatalogOptions = {},
): AffinityCatalogIndex {
  const assets = locatePoe2Assets({
    assetsDir: options.assetsDir,
    startDir: options.startDir,
    env: options.env,
  });
  return loadAffinityCatalogFromDir(assets.dataDir);
}

/** Lookup an Affinity entry by EN/CN/TW grant line or affinity name from the cached SSOT catalog. */
export function lookupAffinityByText(
  rawText: string,
  options: LoadAffinityCatalogOptions = {},
): AffinityCatalogEntry | null {
  return loadAffinityCatalog(options).lookupByText(rawText);
}

/** Lookup an Affinity entry by official `stat|option` compound ID from the cached SSOT catalog. */
export function lookupAffinityByStatId(
  statId: string,
  options: LoadAffinityCatalogOptions = {},
): AffinityCatalogEntry | null {
  return loadAffinityCatalog(options).lookupByStatId(statId);
}

/** Clear the in-process affinity catalog cache (intended for isolated test fixtures). */
export function clearAffinityCatalogCache(): void {
  catalogIndexCache.clear();
}
