// SPDX-License-Identifier: GPL-3.0-only
import { buildVersionStamp } from "@pob4agents/analyzer";
import { findTreeLua } from "@pob4agents/lua-bridge";
import { detectLocalVersions } from "@pob4agents/updater";

/**
 * Bumped whenever MCP read-only response projection shapes (`poe2_diagnose_build`,
 * `poe2_inspect_build`) evolve so stale cached payloads invalidate automatically.
 */
export const MCP_RESULT_PAYLOAD_SCHEMA_VERSION = "2" as const;

export interface RuntimeCacheVersion {
  readonly engineVersion: string;
  readonly treeVersion: string;
}

export interface ResolveRuntimeCacheVersionOptions {
  readonly engineDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly engineVersion?: string | undefined;
  readonly treeVersion?: string | undefined;
}

function nonEmptyToken(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizePayloadSchemaVersion(
  value: string | null | undefined,
  fallback: string = MCP_RESULT_PAYLOAD_SCHEMA_VERSION,
): string {
  return nonEmptyToken(value) ?? nonEmptyToken(fallback) ?? MCP_RESULT_PAYLOAD_SCHEMA_VERSION;
}

/**
 * Normalize an explicit or partial engine/tree version pair using `@pob4agents/analyzer`'s
 * authoritative `buildVersionStamp` defaults (zero hardcoded version strings in `apps/mcp`).
 * When `fallback` is supplied, blank/omitted tokens inherit from `fallback` before falling
 * back to `buildVersionStamp`.
 */
export function normalizeRuntimeCacheVersion(
  input: {
    readonly engineVersion?: string | undefined;
    readonly treeVersion?: string | undefined;
  } = {},
  fallback?: RuntimeCacheVersion | undefined,
): RuntimeCacheVersion {
  const explicitEngine =
    nonEmptyToken(input.engineVersion) ?? nonEmptyToken(fallback?.engineVersion);
  const explicitTree = nonEmptyToken(input.treeVersion) ?? nonEmptyToken(fallback?.treeVersion);
  if (explicitEngine !== undefined && explicitTree !== undefined) {
    return { engineVersion: explicitEngine, treeVersion: explicitTree };
  }
  const stamp = buildVersionStamp({
    ...(explicitEngine !== undefined ? { pob2Version: explicitEngine } : {}),
    ...(explicitTree !== undefined ? { treeVersion: explicitTree } : {}),
  });
  return {
    engineVersion: explicitEngine ?? stamp.gamePatch,
    treeVersion: explicitTree ?? stamp.treeVersion,
  };
}

/**
 * Resolve the active PoE2 engine and passive tree version fingerprint for MCP caches from
 * installed engine truth sources (`manifest.xml` / `update_state.json` via `detectLocalVersions`,
 * `TreeData/<ver>/tree.lua` via `findTreeLua`, falling back to `buildVersionStamp`).
 */
export function resolveRuntimeCacheVersion(
  options: ResolveRuntimeCacheVersionOptions = {},
): RuntimeCacheVersion {
  const explicitEngine = nonEmptyToken(options.engineVersion);
  const explicitTree = nonEmptyToken(options.treeVersion);
  const engineDir = nonEmptyToken(options.engineDir);

  let detectedEngine: string | undefined;
  let detectedTree: string | undefined;
  if (engineDir !== undefined) {
    if (explicitTree === undefined) {
      try {
        detectedTree = nonEmptyToken(findTreeLua(engineDir)?.version);
      } catch {
        // Best-effort probe; fall back to version_stamp defaults without blocking startup.
      }
    }
    if (explicitEngine === undefined) {
      try {
        const local = detectLocalVersions(engineDir, options.runtimeDir, { env: {} });
        detectedEngine = nonEmptyToken(local.localPobVersion) ?? nonEmptyToken(local.dataVersion);
      } catch {
        // Best-effort probe; fall back to version_stamp defaults without blocking startup.
      }
    }
  }

  return normalizeRuntimeCacheVersion({
    engineVersion: explicitEngine ?? detectedEngine,
    treeVersion: explicitTree ?? detectedTree,
  });
}
