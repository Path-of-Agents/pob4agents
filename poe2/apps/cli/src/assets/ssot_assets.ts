// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findRepoSsotFile, type SsotFixtureFile } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, POB2_ENV_KEYS } from "@pob4agents/core";
import { findPackagedTrade2MetaDir, findRepoTrade2MetaDir } from "@pob4agents/importers";
import { isRunningAsSea, locatePoe2Assets, resolveRealExecPath } from "@pob4agents/lua-bridge";
import { ERROR_CODES, type ErrorCode } from "@pob4agents/schema";

import {
  REQUIRED_SSOT_DATA_FILES,
  REQUIRED_SSOT_LUA_FILES,
  REQUIRED_SSOT_TRADE2_META_FILES,
} from "./ssot_required.js";

export interface SsotDiscoveryOptions {
  readonly assetsDir?: string | undefined;
  readonly metaDir?: string | undefined;
  readonly bricksPath?: string | undefined;
  readonly poolPath?: string | undefined;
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
    readonly workloadsAndBuilds: SsotGroupHealth;
  };
  readonly missing: readonly string[];
}

/**
 * Resolve a schema ErrorCode dynamically from `ERROR_CODES` without unsafe `as` casts.
 * Compiles cleanly before new error codes land in `@pob4agents/schema` and emits them
 * automatically as soon as they are present in `ERROR_CODES`.
 */
export function resolveSchemaErrorCode(preferred: string, fallback: ErrorCode): ErrorCode {
  for (const code of ERROR_CODES) {
    const candidate: string = code;
    if (candidate === preferred) {
      return code;
    }
  }
  return fallback;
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

export function getModuleAnchorDir(): string | undefined {
  if (isRunningAsSea()) {
    return path.dirname(resolveRealExecPath());
  }
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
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

export function resolvePackagedTrade2MetaDir(
  options: SsotDiscoveryOptions = {},
): string | undefined {
  return findPackagedTrade2MetaDir({
    assetsDir: options.assetsDir,
    env: options.env,
    execPath: options.execPath,
  });
}

/** A packaged fixture: `<assetsDir or POB2_ASSETS_DIR>/<rel>`, then the executable's bundle. */
function findPackagedSsotFile(
  rel: SsotFixtureFile,
  options: SsotDiscoveryOptions,
): string | undefined {
  const env = options.env ?? process.env;
  const explicitAssets = options.assetsDir?.trim() || env.POB2_ASSETS_DIR?.trim();
  const roots: string[] = [];
  if (explicitAssets !== undefined && explicitAssets.length > 0) {
    roots.push(path.resolve(explicitAssets));
  }
  roots.push(...getPackagedSsotCandidateDirs(options.execPath));
  return roots.map((root) => path.join(root, ...rel.split("/"))).find(isFile);
}

export function resolvePackagedWaystoneBricksPath(
  options: SsotDiscoveryOptions = {},
): string | undefined {
  return findPackagedSsotFile("builds/waystone_bricks.json", options);
}

export function resolvePackagedRelicPoolPath(
  options: SsotDiscoveryOptions = {},
): string | undefined {
  return findPackagedSsotFile("workloads/relic_pool_45.json", options);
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

/** Where to walk up from for checkout assets: the given cwd, then this module (or the SEA). */
export function findRepoAnchorDirs(cwd?: string | undefined): string[] {
  const anchors: string[] = [];
  if (cwd !== undefined && cwd.trim().length > 0) {
    anchors.push(path.resolve(cwd));
  }
  const modAnchor = getModuleAnchorDir();
  if (modAnchor !== undefined) {
    anchors.push(modAnchor);
  }
  return anchors;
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
  const explicitMeta = options.metaDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  const metaDir =
    explicitMeta !== undefined && explicitMeta.length > 0
      ? path.resolve(options.cwd ?? process.cwd(), explicitMeta)
      : path.join(effRoot, "trade2_meta");

  const luaMissing = checkMissingInDir(luaDir, REQUIRED_SSOT_LUA_FILES, "lua");
  const dataMissing = checkMissingInDir(dataDir, REQUIRED_SSOT_DATA_FILES, "data");
  const metaMissing = checkMissingInDir(metaDir, REQUIRED_SSOT_TRADE2_META_FILES, "trade2_meta");

  const wbMissing: string[] = [];
  const relicPath =
    options.poolPath !== undefined && options.poolPath.trim().length > 0
      ? path.resolve(options.cwd ?? process.cwd(), options.poolPath)
      : path.join(effRoot, "workloads", "relic_pool_45.json");
  if (!isFile(relicPath)) {
    wbMissing.push("workloads/relic_pool_45.json");
  }
  const explicitBricks =
    options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  const bricksPath =
    explicitBricks !== undefined && explicitBricks.length > 0
      ? path.resolve(options.cwd ?? process.cwd(), explicitBricks)
      : path.join(effRoot, "builds", "waystone_bricks.json");
  if (!isFile(bricksPath)) {
    wbMissing.push("builds/waystone_bricks.json");
  }

  const missing = [...luaMissing, ...dataMissing, ...metaMissing, ...wbMissing];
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
        path: isDir(metaDir) ? metaDir : null,
        missing: metaMissing,
      },
      workloadsAndBuilds: {
        ready: wbMissing.length === 0,
        path: isDir(effRoot) ? effRoot : null,
        missing: wbMissing,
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

  // Non-SEA dev/test environment: verify all 4 SSOT asset groups via standard resolution.
  const env = options.env ?? process.env;
  const anchors = findRepoAnchorDirs(options.cwd);

  let luaDir: string | null = null;
  let dataDir: string | null = null;
  let assetsRoot: string | null = null;
  try {
    const located = locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir(options),
      startDir: options.cwd,
      env,
    });
    luaDir = located.luaDir;
    dataDir = located.dataDir;
    assetsRoot = located.assetsRoot;
  } catch {
    luaDir = null;
    dataDir = null;
  }

  const explicitMeta = options.metaDir?.trim() || env.POB2_META_FIXTURE_DIR?.trim();
  let metaDir: string | null = null;
  if (explicitMeta !== undefined && explicitMeta.length > 0) {
    metaDir = path.resolve(options.cwd ?? process.cwd(), explicitMeta);
  } else {
    metaDir = findRepoTrade2MetaDir(anchors) ?? null;
  }

  const explicitBricks =
    options.bricksPath?.trim() || env[POB2_ENV_KEYS.WAYSTONE_BRICKS_PATH]?.trim();
  let bricksFile: string | null = null;
  if (explicitBricks !== undefined && explicitBricks.length > 0) {
    bricksFile = path.resolve(options.cwd ?? process.cwd(), explicitBricks);
  } else {
    bricksFile = findRepoSsotFile("builds/waystone_bricks.json", anchors) ?? null;
  }

  let relicFile: string | null = null;
  if (options.poolPath !== undefined && options.poolPath.trim().length > 0) {
    relicFile = path.resolve(options.cwd ?? process.cwd(), options.poolPath);
  } else {
    relicFile = findRepoSsotFile("workloads/relic_pool_45.json", anchors) ?? null;
  }

  const luaMissing = checkMissingInDir(luaDir, REQUIRED_SSOT_LUA_FILES, "lua");
  const dataMissing = checkMissingInDir(dataDir, REQUIRED_SSOT_DATA_FILES, "data");
  const metaMissing = checkMissingInDir(metaDir, REQUIRED_SSOT_TRADE2_META_FILES, "trade2_meta");
  const wbMissing: string[] = [];
  if (relicFile === null || !isFile(relicFile)) {
    wbMissing.push("workloads/relic_pool_45.json");
  }
  if (bricksFile === null || !isFile(bricksFile)) {
    wbMissing.push("builds/waystone_bricks.json");
  }

  const missing = [...luaMissing, ...dataMissing, ...metaMissing, ...wbMissing];
  return {
    ssotAssetsReady: missing.length === 0,
    packagedMode: false,
    ssotRoot: assetsRoot,
    groups: {
      lua: { ready: luaMissing.length === 0, path: luaDir, missing: luaMissing },
      data: { ready: dataMissing.length === 0, path: dataDir, missing: dataMissing },
      trade2Meta: { ready: metaMissing.length === 0, path: metaDir, missing: metaMissing },
      workloadsAndBuilds: {
        ready: wbMissing.length === 0,
        path: bricksFile !== null ? path.dirname(bricksFile) : null,
        missing: wbMissing,
      },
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
