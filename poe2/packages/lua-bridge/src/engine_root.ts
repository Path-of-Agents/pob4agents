// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { resolveDefaultDataDir, resolveRuntimeDir } from "@pob4agents/platform";
import { isValidEngineDir } from "./engine_command.js";

export function resolveEngineRoot(
  runtimeDir?: string | null | undefined,
  options: {
    readonly legacyDir?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly fallbackToDefaultDataDir?: boolean | undefined;
  } = {},
): string {
  const env = options.env ?? process.env;
  const envOverride = (env.POB2_ENGINE_DIR ?? "").trim() || (env.POB2_ROOT ?? "").trim();
  if (envOverride.length > 0) {
    return path.resolve(envOverride);
  }
  const managed = path.join(
    resolveRuntimeDir(runtimeDir, { env, platform: options.platform }),
    "engine",
  );
  if (isValidEngineDir(managed, { env, platform: options.platform })) {
    return managed;
  }
  // When an isolated POB2_RUNTIME_DIR (or explicit runtimeDir) has no local engine/,
  // read/runtime discovery callers probe the env-derived platform default data dir
  // (<defaultDataDir>/engine) without piercing test-home.mjs / sea-e2e sandbox isolation.
  // Install/update mutators disable this fallback so they never short-circuit or write
  // into the host default engine dir.
  if (options.fallbackToDefaultDataDir !== false) {
    const defaultDataDir = resolveDefaultDataDir({
      env: options.env,
      platform: options.platform,
    });
    if (defaultDataDir !== null) {
      const defaultEngine = path.join(defaultDataDir, "engine");
      if (
        path.resolve(defaultEngine) !== path.resolve(managed) &&
        isValidEngineDir(defaultEngine, { env, platform: options.platform })
      ) {
        return defaultEngine;
      }
    }
  }
  const legacyRaw = options.legacyDir?.trim() || (env.POB2_LEGACY_DIR ?? "").trim();
  if (legacyRaw.length > 0) {
    const legacy = path.resolve(legacyRaw);
    if (isValidEngineDir(legacy, { env, platform: options.platform })) {
      return legacy;
    }
  }
  return managed;
}
