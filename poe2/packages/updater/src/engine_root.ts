// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { resolveRuntimeDir } from "@pob4agents/platform";

export function resolveEngineRoot(
  runtimeDir?: string | null | undefined,
  options: {
    readonly legacyDir?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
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
  const legacyRaw = options.legacyDir?.trim() || (env.POB2_LEGACY_DIR ?? "").trim();
  if (legacyRaw.length > 0) {
    const legacy = path.resolve(legacyRaw);
    if (isValidEngineDir(legacy, { env, platform: options.platform })) {
      return legacy;
    }
  }
  return managed;
}
