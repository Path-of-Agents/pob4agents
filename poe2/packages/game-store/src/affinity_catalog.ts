// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { AppError, EXIT_CODES, echoPath } from "@pob4agents/core";
import { type AffinityCatalogIndex, createAffinityCatalogIndex } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { isBundledSsotDataDir, parseAffinityCatalogFast } from "./ssot_fast_load.js";

const AFFINITY_CATALOG_FILENAME = "affinity_catalog.json.gz";
const MAX_AFFINITY_CATALOG_BYTES = 2 * 1024 * 1024;

const catalogIndexCache = new Map<string, AffinityCatalogIndex>();

interface LoadAffinityCatalogOptions {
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
    const inflated = zlib
      .gunzipSync(gz, { maxOutputLength: MAX_AFFINITY_CATALOG_BYTES })
      .toString("utf8");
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
  const catalog = parseAffinityCatalogFast(parsedJson, isBundledSsotDataDir(resolvedDir, null));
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

/** Clear the in-process affinity catalog cache (intended for isolated test fixtures). */
export function clearAffinityCatalogCache(): void {
  catalogIndexCache.clear();
}
