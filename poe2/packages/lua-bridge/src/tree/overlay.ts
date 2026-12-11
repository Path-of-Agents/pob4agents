// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  APP_DIR_NAME,
  isRecord,
  isTruthyEnv,
  POB2_ENV_KEYS,
  readOptionalString,
} from "@pob4agents/core";
import { locatePoe2Assets } from "../asset_locator.js";
import { isFileSafe, resolveGameDir } from "../paths.js";

export const TREE_1_0_VERSION = "1_0" as const;
export const TREE_1_0_ASSET_FILENAME = "tree_1_0.lua.gz" as const;

const WIN32_RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const MAX_RENAME_RETRIES = 4;

export interface MaterializeTree10OverlayOptions {
  readonly engineDir: string;
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface Tree10OverlayResult {
  readonly version: typeof TREE_1_0_VERSION;
  readonly filePath: string;
  readonly source: "env" | "asset-cache";
  readonly sha256: string | null;
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function isGzipMagicFile(filePath: string): boolean {
  let fd: number | undefined;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 2) {
      return false;
    }
    fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(2);
    const bytesRead = fs.readSync(fd, header, 0, 2, 0);
    return bytesRead === 2 && header[0] === 0x1f && header[1] === 0x8b;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort descriptor cleanup.
      }
    }
  }
}

function pauseSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // SharedArrayBuffer unavailable; fall through to immediate retry.
  }
}

/**
 * Returns true when upstream PoB2 already provides native `TreeData/1_0/tree.lua`.
 * When true, the 1.0 overlay retires completely and hands full control to upstream.
 */
export function hasNativeTree10(engineDir: string): boolean {
  if (engineDir.trim().length === 0) {
    return false;
  }
  const gameDir = resolveGameDir(engineDir);
  return isFileSafe(path.join(gameDir, "TreeData", TREE_1_0_VERSION, "tree.lua"));
}

function resolveOverlayCacheBase(options: MaterializeTree10OverlayOptions): string {
  const env = options.env ?? process.env;
  const optCache = options.cacheDir?.trim();
  if (optCache) {
    return path.resolve(optCache);
  }
  const envCache = env[POB2_ENV_KEYS.CACHE_DIR]?.trim();
  if (envCache) {
    return path.resolve(envCache);
  }
  const optRuntime = options.runtimeDir?.trim();
  if (optRuntime) {
    return path.join(path.resolve(optRuntime), "cache");
  }
  const envRuntime = env[POB2_ENV_KEYS.RUNTIME_DIR]?.trim();
  if (envRuntime) {
    return path.join(path.resolve(envRuntime), "cache");
  }
  return path.join(os.tmpdir(), `${APP_DIR_NAME}-cache`);
}

function atomicWriteFile(targetPath: string, data: Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(4).toString("hex");
  const tmpPath = `${targetPath}.tmp.${process.pid}.${suffix}`;
  try {
    fs.writeFileSync(tmpPath, data, { flag: "wx" });
    for (let attempt = 0; attempt <= MAX_RENAME_RETRIES; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        if (isNonEmptyFile(targetPath)) {
          // Another process materialized the identical content-addressed file concurrently.
          return;
        }
        const code = isRecord(err) ? readOptionalString(err, "code") : undefined;
        if (
          attempt < MAX_RENAME_RETRIES &&
          code !== undefined &&
          WIN32_RENAME_RETRY_CODES.has(code)
        ) {
          pauseSyncMs(15 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of staging file.
      }
    }
  }
}

function locateTree10OverlaySource(
  options: MaterializeTree10OverlayOptions,
): { readonly source: "env" | "asset-cache"; readonly filePath: string } | null {
  const env = options.env ?? process.env;
  if (isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_TREE_1_0_OVERLAY])) {
    return null;
  }
  if (hasNativeTree10(options.engineDir)) {
    return null;
  }

  const explicitEnvPath = env[POB2_ENV_KEYS.TREE_1_0_LUA_PATH]?.trim();
  if (explicitEnvPath) {
    const resolved = path.resolve(explicitEnvPath);
    if (isNonEmptyFile(resolved)) {
      return { source: "env", filePath: resolved };
    }
  }

  let dataDir: string;
  try {
    const assets = locatePoe2Assets({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env,
    });
    dataDir = assets.dataDir;
  } catch {
    return null;
  }

  const gzPath = path.join(dataDir, TREE_1_0_ASSET_FILENAME);
  if (!isGzipMagicFile(gzPath)) {
    return null;
  }
  return { source: "asset-cache", filePath: gzPath };
}

/**
 * Read-only probe checking whether the 1.0 tree overlay is active/available for `engineDir`
 * without decompressing `tree_1_0.lua.gz` or writing any cache files to disk.
 */
export function probeTree10OverlayAvailability(
  options: MaterializeTree10OverlayOptions,
): Tree10OverlayResult | null {
  const located = locateTree10OverlaySource(options);
  if (located === null) {
    return null;
  }
  return {
    version: TREE_1_0_VERSION,
    filePath: located.filePath,
    source: located.source,
    sha256: null,
  };
}

/**
 * Materialize the bundled `assets/data/tree_1_0.lua.gz` overlay into an isolated, content-addressed
 * cache file (`<cacheDir>/tree-overlay/1_0/tree.<sha256-12>.lua`), never writing into `engineDir`.
 *
 * Returns `null` when:
 * - upstream `TreeData/1_0/tree.lua` is already present (self-retiring),
 * - `POB2_DISABLE_TREE_1_0_OVERLAY` is truthy, or
 * - the bundled `tree_1_0.lua.gz` asset cannot be located.
 */
export function materializeTree10Overlay(
  options: MaterializeTree10OverlayOptions,
): Tree10OverlayResult | null {
  const located = locateTree10OverlaySource(options);
  if (located === null) {
    return null;
  }
  if (located.source === "env") {
    return {
      version: TREE_1_0_VERSION,
      filePath: located.filePath,
      source: "env",
      sha256: null,
    };
  }

  let gzBuf: Buffer;
  try {
    gzBuf = fs.readFileSync(located.filePath);
  } catch {
    return null;
  }
  const sha256 = createHash("sha256").update(gzBuf).digest("hex");
  const hash12 = sha256.slice(0, 12);
  const cacheBase = resolveOverlayCacheBase(options);
  const targetPath = path.join(cacheBase, "tree-overlay", TREE_1_0_VERSION, `tree.${hash12}.lua`);

  if (!isNonEmptyFile(targetPath)) {
    let luaBuf: Buffer;
    try {
      luaBuf = gunzipSync(gzBuf);
    } catch {
      return null;
    }
    if (luaBuf.byteLength === 0) {
      return null;
    }
    try {
      atomicWriteFile(targetPath, luaBuf);
    } catch {
      if (!isNonEmptyFile(targetPath)) {
        try {
          fs.rmSync(targetPath, { force: true });
        } catch {
          // Best-effort cleanup of partial target file.
        }
        return null;
      }
    }
  }

  return {
    version: TREE_1_0_VERSION,
    filePath: targetPath,
    source: "asset-cache",
    sha256,
  };
}
