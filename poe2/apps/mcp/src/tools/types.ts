// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { findRepoSsotFile } from "@pob4agents/analyzer";
import {
  findRepoTrade2MetaDir,
  type HttpTransport,
  resolveTrade2MetaFixtureDir,
} from "@pob4agents/importers";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { AuthContext } from "../auth.js";
import type { McpServerConfig } from "../config.js";
import type { BuildCacheStore } from "../runtime/build_cache.js";
import type { RuntimeCacheVersion } from "../runtime/cache_version.js";
import type { McpEnginePool } from "../runtime/engine_pool.js";
import type { ReadOnlyResultCache } from "../runtime/result_cache.js";
import { McpGuardError } from "../security.js";

export interface McpRuntimeServices {
  readonly config: McpServerConfig;
  readonly cache: BuildCacheStore;
  readonly enginePool: McpEnginePool;
  readonly resultCache: ReadOnlyResultCache;
  readonly cacheVersion?: RuntimeCacheVersion | undefined;
  readonly httpTransport?: HttpTransport | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface McpToolContext {
  readonly services: McpRuntimeServices;
  readonly auth: AuthContext;
}

export function resolveMcpAssetsDataDir(config: McpServerConfig): string {
  const located = locatePoe2Assets({
    assetsDir: config.assetsDir,
    env: {},
  });
  return located.dataDir;
}

export function resolveMcpTrade2MetaDir(config: McpServerConfig): string {
  const explicit = config.metaDir?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }
  const located = resolveTrade2MetaFixtureDir({
    assetsDir: config.assetsDir,
    env: {},
  });
  if (located !== null) {
    return located;
  }
  const fromRepo = findRepoTrade2MetaDir([]);
  if (fromRepo !== undefined) {
    return fromRepo;
  }
  throw new McpGuardError(
    "POE2-ENGINE-UNAVAILABLE",
    "Trade2 offline metadata directory is not available on this server.",
  );
}

export function resolveMcpWaystoneBricksPath(config: McpServerConfig): string {
  const explicit = config.bricksPath?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }
  if (config.assetsDir !== undefined && config.assetsDir.trim().length > 0) {
    return path.join(path.resolve(config.assetsDir), "builds", "waystone_bricks.json");
  }
  const repoPath = findRepoSsotFile("builds/waystone_bricks.json", []);
  if (repoPath !== undefined) {
    return repoPath;
  }
  throw new McpGuardError(
    "POE2-ENGINE-UNAVAILABLE",
    "Waystone bricks SSOT asset is not available on this server.",
  );
}
