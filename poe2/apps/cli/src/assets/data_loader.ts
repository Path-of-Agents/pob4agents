// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  loadCraftEngineFromDir,
  loadCraftJackpotWhitelistFromFile,
  loadRelicPoolFromFile,
  loadRuneInstillCatalogFromDir,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
  WAYSTONE_BRICKS_FILE_HINT,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  isRecord,
  POB2_ENV_KEYS,
  stripUtf8Bom,
} from "@pob4agents/core";
import type {
  JackpotWhitelistDoc,
  ModPoolEngine,
  ParseJackpotWhitelistOptions,
} from "@pob4agents/craft";
import type { AffinityCatalogIndex } from "@pob4agents/game-data";
import { loadAffinityCatalogFromDir } from "@pob4agents/game-store";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { findBundledTrade2MetaDir } from "@pob4agents/market";
import type {
  Realm,
  RelicPoolDoc,
  ResolvedRealmMetaPair,
  RuneInstillCatalog,
  WaystoneBricksDoc,
} from "@pob4agents/solvers";

import { resolveEffectiveAssetsDir } from "./ssot_assets.js";
import { SSOT_TRADE2_META_SUBDIR, SSOT_WAYSTONE_BRICKS_FILE } from "./ssot_required.js";

export interface DataLoadOptions {
  readonly assetsDir?: string | undefined;
  readonly metaDir?: string | undefined;
  readonly bricksPath?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly execPath?: string | undefined;
}

function readJsonFile(filePath: string): unknown {
  const raw = stripUtf8Bom(fs.readFileSync(filePath, "utf8"));
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

export function loadCraftEngine(options: DataLoadOptions = {}): ModPoolEngine {
  const assets = locatePoe2Assets({
    assetsDir: resolveEffectiveAssetsDir(options),
    startDir: options.cwd,
    env: options.env,
  });
  return loadCraftEngineFromDir(
    assets.dataDir,
    options.env !== undefined ? { env: options.env } : undefined,
  );
}

export function loadCraftJackpotWhitelist(
  customPath?: string | undefined,
  options: DataLoadOptions & ParseJackpotWhitelistOptions = {},
): JackpotWhitelistDoc {
  const isCustom = customPath !== undefined && customPath.trim().length > 0;
  let filePath: string;
  if (isCustom) {
    filePath = path.resolve(options.cwd ?? process.cwd(), customPath.trim());
  } else {
    const assets = locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir(options),
      startDir: options.cwd,
      env: options.env,
    });
    filePath = path.join(assets.dataDir, "craft_jackpot_whitelist.json");
  }
  return loadCraftJackpotWhitelistFromFile(filePath, {
    expectedPatch: options.expectedPatch,
    knownBaseSlugs: options.knownBaseSlugs,
    knownFamiliesBySlug: options.knownFamiliesBySlug,
    useCache: !isCustom,
    missingKind: isCustom ? "custom" : "asset",
  });
}

export function loadRuneInstillCatalog(options: DataLoadOptions = {}): RuneInstillCatalog {
  const assets = locatePoe2Assets({
    assetsDir: resolveEffectiveAssetsDir(options),
    startDir: options.cwd,
    env: options.env,
  });
  return loadRuneInstillCatalogFromDir(assets.dataDir);
}

export function loadAffinityCatalogAsset(options: DataLoadOptions = {}): AffinityCatalogIndex {
  const assets = locatePoe2Assets({
    assetsDir: resolveEffectiveAssetsDir(options),
    startDir: options.cwd,
    env: options.env,
  });
  return loadAffinityCatalogFromDir(assets.dataDir);
}

/** The located asset data directory; undefined when no asset root is found. */
function locateAssetDataDir(options: DataLoadOptions): string | undefined {
  try {
    return locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir(options),
      startDir: options.cwd,
      env: options.env,
    }).dataDir;
  } catch {
    return undefined;
  }
}

/** A file in the located asset data directory; undefined when it or the assets are missing. */
function findBundledDataFile(name: string, options: DataLoadOptions): string | undefined {
  const dataDir = locateAssetDataDir(options);
  if (dataDir === undefined) {
    return undefined;
  }
  const filePath = path.join(dataDir, name);
  return fs.existsSync(filePath) ? filePath : undefined;
}

/**
 * Where the bundled copy of a data entry is read from, quoted for a hint. A custom assets
 * directory moves it away from the executable, so the hint names the place that was searched
 * instead of the default layout.
 */
function describeBundledDataPath(name: string, options: DataLoadOptions): string {
  const dataDir = locateAssetDataDir(options);
  if (dataDir !== undefined) {
    return `'${echoPath(path.join(dataDir, name))}'`;
  }
  const assetsDir = resolveEffectiveAssetsDir(options);
  return assetsDir === undefined
    ? `'assets/ssot/data/${name}' alongside pob2`
    : `'${echoPath(path.join(assetsDir, "data", name))}'`;
}

export function resolveTrade2MetaDir(options: DataLoadOptions = {}): string {
  const env = options.env ?? process.env;
  const explicit = options.metaDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(options.cwd ?? process.cwd(), explicit);
    if (!fs.existsSync(path.join(resolved, "intl_stats.json"))) {
      throw new AppError(
        "POE2-ASSET-NOT-FOUND",
        "AssetMissing",
        `Trade2 metadata directory missing intl_stats.json: ${resolved}`,
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          hint: `--meta-dir or POB2_META_FIXTURE_DIR names that directory: point it at a complete snapshot, or drop the override to read ${describeBundledDataPath(SSOT_TRADE2_META_SUBDIR, options)}.`,
        },
      );
    }
    return resolved;
  }

  const bundledMeta = findBundledTrade2MetaDir({
    assetsDir: resolveEffectiveAssetsDir(options),
    execPath: options.execPath,
    env,
    cwd: options.cwd,
  });
  if (bundledMeta !== undefined) {
    return bundledMeta;
  }

  throw new AppError(
    "POE2-ASSET-NOT-FOUND",
    "AssetMissing",
    "Could not locate Trade2 offline metadata fixtures ({intl,tw,cn}_{leagues,items,stats}.json).",
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: `Ensure ${describeBundledDataPath(SSOT_TRADE2_META_SUBDIR, options)} holds them, or set POB2_META_FIXTURE_DIR.`,
    },
  );
}

export function loadTrade2MetaBundle(
  realm: Realm,
  options: DataLoadOptions = {},
): ResolvedRealmMetaPair {
  return loadTrade2MetaBundleFromDir(resolveTrade2MetaDir(options), realm);
}

const UNREADABLE_BRICKS_CODES: ReadonlySet<string> = new Set([
  "EISDIR",
  "EACCES",
  "EPERM",
  "EBUSY",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
]);

/**
 * Read the brick table `--bricks-file` or `POB2_WAYSTONE_BRICKS_PATH` names. The caller wrote
 * that file, so one that is missing, not JSON, a directory or unreadable is a bad request. The
 * bundled copy is not read through here: a missing one stays an asset error and a broken one
 * the internal error it is.
 */
function loadCallerWaystoneBricks(filePath: string): WaystoneBricksDoc {
  if (!fs.existsSync(filePath)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Waystone bricks file not found: ${echoPath(filePath)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: WAYSTONE_BRICKS_FILE_HINT,
      },
    );
  }
  try {
    return loadWaystoneBricksFromFile(filePath);
  } catch (err) {
    const errno = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (!(err instanceof SyntaxError) && !UNREADABLE_BRICKS_CODES.has(errno)) {
      throw err;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Waystone bricks file is not readable JSON${errno.length > 0 ? ` (${errno})` : ""}: ${echoPath(filePath)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
}

export function loadWaystoneBricks(options: DataLoadOptions = {}): WaystoneBricksDoc {
  const env = options.env ?? process.env;
  const explicit = options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return loadCallerWaystoneBricks(path.resolve(options.cwd ?? process.cwd(), explicit));
  }

  const filePath = findBundledDataFile(SSOT_WAYSTONE_BRICKS_FILE, options);
  if (filePath === undefined) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      "Could not locate waystone_bricks.json asset.",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: `Pass --bricks-file <path>, set POB2_WAYSTONE_BRICKS_PATH, or ensure ${describeBundledDataPath(SSOT_WAYSTONE_BRICKS_FILE, options)} is present.`,
      },
    );
  }

  return loadWaystoneBricksFromFile(filePath);
}

/** Load the caller's relic pool. There is no bundled default: a plan needs real relics. */
export function loadRelicPoolDoc(
  poolPath: string,
  options: Pick<DataLoadOptions, "cwd"> = {},
): RelicPoolDoc {
  return loadRelicPoolFromFile(path.resolve(options.cwd ?? process.cwd(), poolPath.trim()));
}

export function parseJsonOrFile(rawOrPath: string, cwd: string): unknown {
  const trimmed = stripUtf8Bom(rawOrPath).trim();
  if (trimmed.length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Expected JSON string or file path.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Invalid inline JSON: ${msg}`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
  }
  const relPath = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const resolved = path.resolve(cwd, relPath);
  if (!fs.existsSync(resolved)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file not found: ${echoPath(resolved)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  try {
    return readJsonFile(resolved);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse JSON file '${echoPath(resolved)}': ${msg}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}
