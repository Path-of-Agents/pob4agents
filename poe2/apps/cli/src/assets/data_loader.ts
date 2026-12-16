// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  findRepoSsotFile,
  loadCraftEngineFromDir,
  loadCraftJackpotWhitelistFromFile,
  loadRelicPoolFromFile,
  loadRuneInstillCatalogFromDir,
  loadTrade2MetaBundleFromDir,
  loadWaystoneBricksFromFile,
} from "@pob4agents/analyzer";
import {
  type AffinityCatalogIndex,
  AppError,
  EXIT_CODES,
  echoPath,
  POB2_ENV_KEYS,
  stripUtf8Bom,
} from "@pob4agents/core";
import type {
  JackpotWhitelistDoc,
  ModPoolEngine,
  ParseJackpotWhitelistOptions,
} from "@pob4agents/craft";
import { findRepoTrade2MetaDir, loadAffinityCatalogFromDir } from "@pob4agents/importers";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type {
  Realm,
  RelicPoolDoc,
  ResolvedRealmMetaPair,
  RuneInstillCatalog,
  WaystoneBricksDoc,
} from "@pob4agents/solvers";

import {
  findRepoAnchorDirs,
  resolveEffectiveAssetsDir,
  resolvePackagedRelicPoolPath,
  resolvePackagedTrade2MetaDir,
  resolvePackagedWaystoneBricksPath,
} from "./ssot_assets.js";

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
  return loadCraftEngineFromDir(assets.dataDir);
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
          hint: "Ensure the bundled 'assets/ssot/trade2_meta/' directory is intact alongside pob2, or set POB2_META_FIXTURE_DIR.",
        },
      );
    }
    return resolved;
  }

  const packagedMeta = resolvePackagedTrade2MetaDir(options);
  if (packagedMeta !== undefined) {
    return packagedMeta;
  }

  const repoMeta = findRepoTrade2MetaDir(findRepoAnchorDirs(options.cwd));
  if (repoMeta !== undefined) {
    return repoMeta;
  }

  throw new AppError(
    "POE2-ASSET-NOT-FOUND",
    "AssetMissing",
    "Could not locate Trade2 offline metadata fixtures ({intl,tw,cn}_{leagues,items,stats}.json).",
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Ensure the bundled 'assets/ssot/trade2_meta/' directory is present alongside pob2, or set POB2_META_FIXTURE_DIR.",
    },
  );
}

export function loadTrade2MetaBundle(
  realm: Realm,
  options: DataLoadOptions = {},
): ResolvedRealmMetaPair {
  return loadTrade2MetaBundleFromDir(resolveTrade2MetaDir(options), realm);
}

export function loadWaystoneBricks(options: DataLoadOptions = {}): WaystoneBricksDoc {
  const env = options.env ?? process.env;
  const explicit = options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  let filePath: string | undefined;
  if (explicit !== undefined && explicit.length > 0) {
    filePath = path.resolve(options.cwd ?? process.cwd(), explicit);
  } else {
    filePath = resolvePackagedWaystoneBricksPath(options);
    filePath ??= findRepoSsotFile("builds/waystone_bricks.json", findRepoAnchorDirs(options.cwd));
  }

  if (filePath === undefined) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      "Could not locate waystone_bricks.json asset.",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Pass --bricks-file <path>, set POB2_WAYSTONE_BRICKS_PATH, or ensure bundled 'assets/ssot/builds/waystone_bricks.json' is present alongside pob2.",
      },
    );
  }

  return loadWaystoneBricksFromFile(filePath);
}

export function loadRelicPoolDoc(
  poolPath?: string | undefined,
  options: DataLoadOptions = {},
): RelicPoolDoc {
  let filePath: string | undefined;
  if (poolPath !== undefined && poolPath.trim().length > 0) {
    filePath = path.resolve(options.cwd ?? process.cwd(), poolPath.trim());
  } else {
    filePath = resolvePackagedRelicPoolPath(options);
    filePath ??= findRepoSsotFile("workloads/relic_pool_45.json", findRepoAnchorDirs(options.cwd));
  }

  if (filePath === undefined) {
    throw new AppError("POE2-ASSET-NOT-FOUND", "AssetMissing", "Relic pool file not found.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Pass --pool <path-to-relic-pool.json> or ensure bundled 'assets/ssot/workloads/relic_pool_45.json' is present alongside pob2.",
    });
  }

  return loadRelicPoolFromFile(filePath);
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
