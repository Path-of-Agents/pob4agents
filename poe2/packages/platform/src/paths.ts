// SPDX-License-Identifier: GPL-3.0-only
import os from "node:os";
import path from "node:path";
import { APP_DIR_NAME } from "@pob4agents/core";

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
  const plat = options.platform ?? process.platform;
  const home = options.homeDir ?? os.homedir();
  if (plat === "win32") {
    const localAppData = (env.LOCALAPPDATA ?? "").trim();
    if (localAppData.length > 0) {
      return path.join(localAppData, APP_DIR_NAME);
    }
    return path.join(home, `.${APP_DIR_NAME}`);
  }
  const xdgData = (env.XDG_DATA_HOME ?? "").trim();
  if (xdgData.length > 0) {
    return path.join(xdgData, APP_DIR_NAME);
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
