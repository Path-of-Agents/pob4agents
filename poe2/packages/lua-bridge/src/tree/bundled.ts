// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { selectLatestTreeVersion } from "@pob4agents/game-data";
import { locatePoe2Assets } from "../asset_locator.js";
import { TREE_1_0_ASSET_FILENAME, TREE_1_0_VERSION } from "./overlay.js";
import { findTreeLua } from "./runtime.js";
import {
  type LoadParsedTreeResult,
  loadParsedTreeFromSource,
  registerTreeMemoryCacheClearListener,
  type TreeGraphCacheLocationOptions,
} from "./tree_graph_cache.js";

const MAX_TREE_LUA_BYTES = 32 * 1024 * 1024;
const MAX_CACHED_TREES = 4;

export interface LoadBundledTreeLuaOptions {
  /** Optional local PoB2 engine directory (used when `preferBundled` is false or explicitly requested). */
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  /**
   * When true (default for deterministic offline commands), prefer bundled `assets/data/tree_1_0.lua.gz`
   * unless `engineDir` was explicitly supplied by the caller.
   */
  readonly preferBundled?: boolean | undefined;
  /** Optional runtime/cache overrides for version-keyed `v8.serialize` parsed tree caching. */
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly cliVersion?: string | undefined;
  readonly v8Version?: string | undefined;
}

export interface LoadedTreeLuaSource {
  readonly text: string;
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
  readonly filePath: string;
}

interface CachedTreeLuaEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly value: LoadedTreeLuaSource;
}

const treeLuaTextCache = new Map<string, CachedTreeLuaEntry>();
registerTreeMemoryCacheClearListener(() => {
  treeLuaTextCache.clear();
});

function readCachedText(
  filePath: string,
  treeVersion: string,
  source: "engine_tree_lua" | "bundled_tree_1_0",
  gzipped: boolean,
): LoadedTreeLuaSource | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size <= 0 || st.size > MAX_TREE_LUA_BYTES) {
    return null;
  }
  const cached = treeLuaTextCache.get(filePath);
  if (cached !== undefined && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.value;
  }

  let text: string;
  try {
    if (gzipped) {
      const buf = fs.readFileSync(filePath);
      if (buf.byteLength < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
        return null;
      }
      text = zlib.gunzipSync(buf, { maxOutputLength: MAX_TREE_LUA_BYTES }).toString("utf8");
    } else {
      text = fs.readFileSync(filePath, "utf8");
    }
  } catch {
    return null;
  }
  if (text.length === 0) {
    return null;
  }

  const value: LoadedTreeLuaSource = { text, treeVersion, source, filePath };
  if (treeLuaTextCache.size >= MAX_CACHED_TREES) {
    const oldestKey = treeLuaTextCache.keys().next().value;
    if (oldestKey !== undefined) {
      treeLuaTextCache.delete(oldestKey);
    }
  }
  treeLuaTextCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

function resolveBundledTreeGzPath(options: LoadBundledTreeLuaOptions): string | null {
  const directDataDir = options.dataDir?.trim();
  if (directDataDir && directDataDir.length > 0) {
    const cand = path.join(path.resolve(directDataDir), TREE_1_0_ASSET_FILENAME);
    return fs.existsSync(cand) ? cand : null;
  }
  try {
    const assets = locatePoe2Assets({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env: options.env,
    });
    const cand = path.join(assets.dataDir, TREE_1_0_ASSET_FILENAME);
    if (fs.existsSync(cand)) {
      return cand;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Daemon-free passive tree Lua loader shared across offline data queries, tree routing,
 * and Steiner solvers. Caches decompressed text in-process keyed by `(path, mtimeMs, size)`.
 */
export function loadBundledOrEngineTreeLua(
  options: LoadBundledTreeLuaOptions = {},
): LoadedTreeLuaSource | null {
  const preferBundled = options.preferBundled === true;
  const nativeFound =
    options.engineDir !== undefined && options.engineDir.trim().length > 0
      ? findTreeLua(options.engineDir, undefined, { allowOverlay: false })
      : null;
  const nativeIsAtLeast10 =
    nativeFound !== null &&
    selectLatestTreeVersion([nativeFound.version, TREE_1_0_VERSION], "") === nativeFound.version;

  const tryBundled = (): LoadedTreeLuaSource | null => {
    const gzPath = resolveBundledTreeGzPath(options);
    if (gzPath === null) {
      return null;
    }
    return readCachedText(gzPath, TREE_1_0_VERSION, "bundled_tree_1_0", true);
  };

  const tryNative = (): LoadedTreeLuaSource | null => {
    if (nativeFound === null) {
      return null;
    }
    return readCachedText(nativeFound.filePath, nativeFound.version, "engine_tree_lua", false);
  };

  if (preferBundled) {
    return tryBundled() ?? tryNative();
  }
  if (nativeIsAtLeast10) {
    return tryNative() ?? tryBundled();
  }
  return tryBundled() ?? tryNative();
}

/**
 * Daemon-free parsed passive tree loader backed by a version-keyed `v8.serialize` disk cache
 * (`<runtimeDir>/cache/tree_1_0.<CLI_VERSION>.v8-<v8Version>.<sha256Prefix>.v8`).
 * Avoids decompressing and regex-parsing `tree_1_0.lua.gz` across short-lived CLI invocations.
 */
export function loadParsedBundledOrEngineTree(
  options: LoadBundledTreeLuaOptions = {},
): LoadParsedTreeResult | null {
  const preferBundled = options.preferBundled === true;
  const nativeFound =
    options.engineDir !== undefined && options.engineDir.trim().length > 0
      ? findTreeLua(options.engineDir, undefined, { allowOverlay: false })
      : null;
  const nativeIsAtLeast10 =
    nativeFound !== null &&
    selectLatestTreeVersion([nativeFound.version, TREE_1_0_VERSION], "") === nativeFound.version;

  const cacheOptions: TreeGraphCacheLocationOptions = {
    runtimeDir: options.runtimeDir,
    cacheDir: options.cacheDir,
    env: options.env,
    cliVersion: options.cliVersion,
    v8Version: options.v8Version,
  };

  const tryBundled = (): LoadParsedTreeResult | null => {
    const gzPath = resolveBundledTreeGzPath(options);
    if (gzPath === null) {
      return null;
    }
    return loadParsedTreeFromSource({
      filePath: gzPath,
      treeVersion: TREE_1_0_VERSION,
      source: "bundled_tree_1_0",
      gzipped: true,
      cacheOptions,
    });
  };

  const tryNative = (): LoadParsedTreeResult | null => {
    if (nativeFound === null) {
      return null;
    }
    return loadParsedTreeFromSource({
      filePath: nativeFound.filePath,
      treeVersion: nativeFound.version,
      source: "engine_tree_lua",
      gzipped: false,
      cacheOptions,
    });
  };

  if (preferBundled) {
    return tryBundled() ?? tryNative();
  }
  if (nativeIsAtLeast10) {
    return tryNative() ?? tryBundled();
  }
  return tryBundled() ?? tryNative();
}
