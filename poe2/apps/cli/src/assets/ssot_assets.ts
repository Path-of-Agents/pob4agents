// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, POB2_ENV_KEYS } from "@pob4agents/core";
import { isRunningAsSea, locatePoe2Assets, resolveRealExecPath } from "@pob4agents/lua-bridge";

import {
  REQUIRED_SSOT_DATA_FILES,
  REQUIRED_SSOT_LUA_FILES,
  REQUIRED_SSOT_TRADE2_META_FILES,
  SSOT_TRADE2_META_SUBDIR,
  SSOT_WAYSTONE_BRICKS_FILE,
} from "./ssot_required.js";

export interface SsotDiscoveryOptions {
  readonly assetsDir?: string | undefined;
  readonly metaDir?: string | undefined;
  readonly bricksPath?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly execPath?: string | undefined;
  readonly forcePackagedCheck?: boolean | undefined;
}

export interface SsotGroupHealth {
  readonly ready: boolean;
  readonly path: string | null;
  readonly missing: readonly string[];
}

export interface PackagedAssetsHealthReport {
  readonly ssotAssetsReady: boolean;
  readonly packagedMode: boolean;
  readonly ssotRoot: string | null;
  readonly groups: {
    readonly lua: SsotGroupHealth;
    readonly data: SsotGroupHealth;
    readonly trade2Meta: SsotGroupHealth;
  };
  readonly missing: readonly string[];
}

function isDir(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function getPackagedSsotCandidateDirs(
  execPath: string = process.execPath,
): readonly string[] {
  const execDir = path.dirname(resolveRealExecPath(execPath));
  return [path.join(execDir, "assets", "ssot"), path.resolve(execDir, "..", "assets", "ssot")];
}

export function hasCoreSsotAssets(rootDir: string): boolean {
  return (
    isFile(path.join(rootDir, "lua", "headless_runner.lua")) &&
    isFile(path.join(rootDir, "data", "mechanics_facts.json")) &&
    isFile(path.join(rootDir, "data", "modsview_weights.json.gz"))
  );
}

export function resolvePackagedSsotRoot(execPath: string = process.execPath): string | undefined {
  for (const cand of getPackagedSsotCandidateDirs(execPath)) {
    if (hasCoreSsotAssets(cand)) {
      return cand;
    }
  }
  return undefined;
}

export function resolveExistingPackagedSsotDir(
  execPath: string = process.execPath,
): string | undefined {
  for (const cand of getPackagedSsotCandidateDirs(execPath)) {
    if (isDir(cand)) {
      return cand;
    }
  }
  return undefined;
}

/**
 * Resolve the effective `assetsDir` to pass into `@pob4agents/lua-bridge` & `@pob4agents/importers`.
 * Precedence: explicit option -> `POB2_ASSETS_DIR`
 * -> packaged `<execDir>/assets/ssot` & `../assets/ssot` -> `undefined` (monorepo fallback).
 */
export function resolveEffectiveAssetsDir(options: SsotDiscoveryOptions = {}): string | undefined {
  const explicitOpt = options.assetsDir?.trim();
  if (explicitOpt !== undefined && explicitOpt.length > 0) {
    return path.resolve(options.cwd ?? process.cwd(), explicitOpt);
  }
  const env = options.env ?? process.env;
  const envAssets = env.POB2_ASSETS_DIR?.trim();
  if (envAssets !== undefined && envAssets.length > 0) {
    return path.resolve(envAssets);
  }
  return resolvePackagedSsotRoot(options.execPath);
}

function checkMissingInDir(
  dir: string | null,
  relFiles: readonly string[],
  prefix: string,
): string[] {
  if (dir === null) {
    return relFiles.map((f) => `${prefix}/${f}`);
  }
  const missing: string[] = [];
  for (const rel of relFiles) {
    if (!isFile(path.join(dir, rel))) {
      missing.push(`${prefix}/${rel}`);
    }
  }
  return missing;
}

interface OverridableDataHealth {
  readonly metaDir: string | null;
  readonly metaDirIsExplicit: boolean;
  readonly metaMissing: string[];
  readonly bricksMissing: string[];
}

/**
 * The Trade2 snapshot and the waystone bricks ship in the data directory, but `--meta-dir`,
 * `--bricks-file` and their env vars each stand in for the bundled copy, so both are checked
 * where the commands will read them.
 */
function checkOverridableData(
  dataDir: string | null,
  options: SsotDiscoveryOptions,
): OverridableDataHealth {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  const explicitMeta = options.metaDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  const metaDirIsExplicit = explicitMeta !== undefined && explicitMeta.length > 0;
  let metaDir: string | null = null;
  if (metaDirIsExplicit) {
    metaDir = path.resolve(cwd, explicitMeta);
  } else if (dataDir !== null) {
    metaDir = path.join(dataDir, SSOT_TRADE2_META_SUBDIR);
  }
  const metaMissing = checkMissingInDir(
    metaDir,
    REQUIRED_SSOT_TRADE2_META_FILES,
    `data/${SSOT_TRADE2_META_SUBDIR}`,
  );

  const explicitBricks =
    options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  let bricksFile: string | null = null;
  if (explicitBricks !== undefined && explicitBricks.length > 0) {
    bricksFile = path.resolve(cwd, explicitBricks);
  } else if (dataDir !== null) {
    bricksFile = path.join(dataDir, SSOT_WAYSTONE_BRICKS_FILE);
  }
  const bricksMissing =
    bricksFile !== null && isFile(bricksFile) ? [] : [`data/${SSOT_WAYSTONE_BRICKS_FILE}`];

  return { metaDir, metaDirIsExplicit, metaMissing, bricksMissing };
}

function checkPackagedRootHealth(
  ssotRoot: string,
  options: SsotDiscoveryOptions,
): PackagedAssetsHealthReport {
  const env = options.env ?? process.env;
  const explicitAssets = options.assetsDir?.trim() || env.POB2_ASSETS_DIR?.trim();
  const effRoot =
    explicitAssets !== undefined && explicitAssets.length > 0
      ? path.resolve(options.cwd ?? process.cwd(), explicitAssets)
      : ssotRoot;

  const luaDir = path.join(effRoot, "lua");
  const dataDir = path.join(effRoot, "data");
  const overridable = checkOverridableData(dataDir, options);

  const luaMissing = checkMissingInDir(luaDir, REQUIRED_SSOT_LUA_FILES, "lua");
  const dataMissing = [
    ...checkMissingInDir(dataDir, REQUIRED_SSOT_DATA_FILES, "data"),
    ...overridable.bricksMissing,
  ];
  const metaMissing = overridable.metaMissing;
  const metaDir = overridable.metaDir;

  const missing = [...luaMissing, ...dataMissing, ...metaMissing];
  return {
    ssotAssetsReady: missing.length === 0,
    packagedMode: true,
    ssotRoot: effRoot,
    groups: {
      lua: {
        ready: luaMissing.length === 0,
        path: isDir(luaDir) ? luaDir : null,
        missing: luaMissing,
      },
      data: {
        ready: dataMissing.length === 0,
        path: isDir(dataDir) ? dataDir : null,
        missing: dataMissing,
      },
      trade2Meta: {
        ready: metaMissing.length === 0,
        path: metaDir !== null && isDir(metaDir) ? metaDir : null,
        missing: metaMissing,
      },
    },
    missing,
  };
}

export function checkPackagedAssetsHealth(
  options: SsotDiscoveryOptions = {},
): PackagedAssetsHealthReport {
  const existingPackagedDir = resolveExistingPackagedSsotDir(options.execPath);
  const packagedMode =
    options.forcePackagedCheck === true || isRunningAsSea() || existingPackagedDir !== undefined;

  if (packagedMode) {
    const defaultCandidate =
      existingPackagedDir ??
      getPackagedSsotCandidateDirs(options.execPath)[0] ??
      path.join(path.dirname(resolveRealExecPath(options.execPath)), "assets", "ssot");
    return checkPackagedRootHealth(defaultCandidate, options);
  }

  // Non-SEA dev/test environment: verify the same asset groups via standard resolution.
  let luaDir: string | null = null;
  let dataDir: string | null = null;
  let assetsRoot: string | null = null;
  try {
    const located = locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir(options),
      startDir: options.cwd,
      env: options.env ?? process.env,
    });
    luaDir = located.luaDir;
    dataDir = located.dataDir;
    assetsRoot = located.assetsRoot;
  } catch {
    luaDir = null;
    dataDir = null;
  }
  const overridable = checkOverridableData(dataDir, options);

  const luaMissing = checkMissingInDir(luaDir, REQUIRED_SSOT_LUA_FILES, "lua");
  const dataMissing = [
    ...checkMissingInDir(dataDir, REQUIRED_SSOT_DATA_FILES, "data"),
    ...overridable.bricksMissing,
  ];
  const metaMissing = overridable.metaMissing;
  // An explicit directory is echoed as given; the default one only when it is really there.
  const metaDir =
    overridable.metaDirIsExplicit || (overridable.metaDir !== null && isDir(overridable.metaDir))
      ? overridable.metaDir
      : null;

  const missing = [...luaMissing, ...dataMissing, ...metaMissing];
  return {
    ssotAssetsReady: missing.length === 0,
    packagedMode: false,
    ssotRoot: assetsRoot,
    groups: {
      lua: { ready: luaMissing.length === 0, path: luaDir, missing: luaMissing },
      data: { ready: dataMissing.length === 0, path: dataDir, missing: dataMissing },
      trade2Meta: { ready: metaMissing.length === 0, path: metaDir, missing: metaMissing },
    },
    missing,
  };
}

/**
 * Fail fast if packaged `assets/ssot` is incomplete/corrupted.
 * In non-packaged dev/test environments, returns the full health report without failing minimal sandboxes.
 */
export function assertPackagedAssetsHealth(
  options: SsotDiscoveryOptions = {},
): PackagedAssetsHealthReport {
  const report = checkPackagedAssetsHealth(options);
  if (report.packagedMode && !report.ssotAssetsReady) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      `Packaged PoE2 SSOT assets are incomplete or corrupted (missing ${report.missing.length} file(s): ${report.missing.slice(0, 6).join(", ")}).`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Re-extract the complete pob2 release archive (including the sibling 'assets/ssot/' directory), or set POB2_ASSETS_DIR and POB2_META_FIXTURE_DIR.",
        details: {
          ssotAssetsReady: false,
          packagedMode: report.packagedMode,
          ssotRoot: report.ssotRoot,
          missing: report.missing,
        },
      },
    );
  }
  return report;
}
