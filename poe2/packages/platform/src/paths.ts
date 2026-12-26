// SPDX-License-Identifier: GPL-3.0-only
import os from "node:os";
import path from "node:path";
import { APP_DIR_NAME } from "@pob4agents/core";

/**
 * Resolve the platform default per-user data directory (`pob4agents2`) strictly
 * from the provided environment (ignoring `POB2_RUNTIME_DIR` / `POB2_HOME`).
 *
 * When `options.env` is explicitly supplied without `LOCALAPPDATA` / `XDG_DATA_HOME` /
 * `USERPROFILE` / `HOME` (and without `options.homeDir`), returns `null` rather than
 * calling `os.homedir()`, so sandboxed test envs never leak into the host user's home.
 */
export function resolveDefaultDataDir(
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly homeDir?: string | undefined;
  } = {},
): string | null {
  const hasExplicitEnv = options.env !== undefined;
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  if (plat === "win32") {
    const localAppData = (env.LOCALAPPDATA ?? "").trim();
    if (localAppData.length > 0) {
      return path.join(localAppData, APP_DIR_NAME);
    }
    const envHome = (env.USERPROFILE ?? "").trim() || (env.HOME ?? "").trim();
    const home =
      options.homeDir ?? (envHome.length > 0 ? envHome : hasExplicitEnv ? null : os.homedir());
    return home !== null ? path.join(home, `.${APP_DIR_NAME}`) : null;
  }
  const xdgData = (env.XDG_DATA_HOME ?? "").trim();
  if (xdgData.length > 0) {
    return path.join(xdgData, APP_DIR_NAME);
  }
  const envHome = (env.HOME ?? "").trim();
  const home =
    options.homeDir ?? (envHome.length > 0 ? envHome : hasExplicitEnv ? null : os.homedir());
  return home !== null ? path.join(home, ".local", "share", APP_DIR_NAME) : null;
}

export function resolveRuntimeDir(
  runtimeDir?: string | null | undefined,
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly homeDir?: string | undefined;
  } = {},
): string {
  if (runtimeDir !== undefined && runtimeDir !== null && runtimeDir.trim().length > 0) {
    return path.resolve(runtimeDir.trim());
  }
  const env = options.env ?? process.env;
  const envRt = (env.POB2_RUNTIME_DIR ?? "").trim();
  if (envRt.length > 0) {
    return path.resolve(envRt);
  }
  const envHome = (env.POB2_HOME ?? "").trim();
  if (envHome.length > 0) {
    return path.join(path.resolve(envHome), ".runtime");
  }
  const defaultDir = resolveDefaultDataDir(options);
  if (defaultDir !== null) {
    return defaultDir;
  }
  const plat = options.platform ?? process.platform;
  const home = options.homeDir ?? os.homedir();
  if (plat === "win32") {
    return path.join(home, `.${APP_DIR_NAME}`);
  }
  return path.join(home, ".local", "share", APP_DIR_NAME);
}

export function resolveCacheDir(
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string {
  const envCache = (env.POB2_CACHE_DIR ?? "").trim();
  if (envCache.length > 0) {
    return path.resolve(envCache);
  }
  return path.join(resolveRuntimeDir(runtimeDir, { env }), "cache");
}
