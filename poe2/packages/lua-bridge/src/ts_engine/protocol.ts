// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalString,
} from "@pob4agents/core";
import type { TsEngineConfig } from "./config.js";

export const TS_PROTOCOL_VERSION = "0.1" as const;

export interface TsSnapshotSource {
  versions(): Promise<readonly string[]>;
  read(version: string, file: string, maxBytes: number): Promise<Uint8Array>;
}

export interface TsRequestEnvelope {
  readonly protocolVersion: string;
  readonly id: string;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface TsResponseEnvelope {
  readonly protocolVersion: string;
  readonly id: string;
  readonly result?: Record<string, unknown> | undefined;
  readonly error?: { readonly code: string; readonly params?: Record<string, unknown> } | undefined;
}

export interface TsUpstreamEngine {
  handle(request: TsRequestEnvelope): Promise<TsResponseEnvelope>;
}

export interface TsUpstreamModule {
  readonly createEngine: (options: {
    readonly snapshots: TsSnapshotSource;
    readonly beyondUpstream?: boolean;
  }) => TsUpstreamEngine;
  readonly engineVersion: string;
  readonly engineUpstream: { readonly tag: string; readonly commit: string };
  readonly engineMethods: readonly string[];
}

interface TsDbStoreHandle {
  close(): Promise<void>;
}

interface TsDbModule {
  readonly openSqliteStore: (dbPath: string, mode?: "artifact" | "live") => TsDbStoreHandle;
  readonly storeSnapshotSource: (store: TsDbStoreHandle) => TsSnapshotSource;
}

export const UNSUPPORTED_METHOD_REASONS: Readonly<Record<string, string>> = {
  set_custom_mods: "Upstream @pob2/engine applyEdits does not support editing custom modifiers.",
  set_group:
    "Upstream @pob2/engine applyEdits does not support toggling socket group enabled state.",
  set_skill_weapon_set:
    "Upstream @pob2/engine does not expose per-skill weapon-set bindings (set1/set2).",
  set_weapon_swap: "Upstream @pob2/engine does not expose global weapon-set swap toggles.",
  get_weapon_set_state:
    "Upstream @pob2/engine does not expose dual weapon-set swap or skill weapon-set state.",
  set_item_set: "Upstream @pob2/engine does not expose multi-item-set switching.",
  set_skill_set: "Upstream @pob2/engine does not expose multi-skill-set switching.",
  set_config_set: "Upstream @pob2/engine does not expose multi-config-set switching.",
  set_active_spec: "Upstream @pob2/engine does not expose multi-tree-spec switching.",
  list_specs: "Upstream @pob2/engine does not expose multi-tree-spec enumeration.",
  equip_item:
    "Upstream @pob2/engine applyEdits equips items by raw text (setItem), not inventory item ID.",
  item_tooltip: "Upstream @pob2/engine does not expose item comparison tooltip evaluation.",
  set_slot_active: "Upstream @pob2/engine does not expose slot active toggling.",
  eval_isolated_node:
    "Upstream @pob2/engine does not expose isolated/anoint passive node evaluation.",
  toggle_isolated_node:
    "Upstream @pob2/engine does not expose isolated/anoint passive node toggling.",
  set_alloc_mode:
    "Upstream @pob2/engine does not expose persistent tree allocMode state outside per-edit weaponSet.",
  get_spirit_breakdown:
    "Upstream @pob2/engine does not expose per-skill Spirit reservation breakdowns.",
  eval_honest_dehydration:
    "Upstream @pob2/engine does not implement the 4-dimension honest dehydration probe.",
  deep_audit_probe:
    "Upstream @pob2/engine does not implement the PoB2 Lua deep_audit_probe kernel.",
  compute_grad_build:
    "Upstream @pob2/engine does not implement the finite-difference build gradient kernel.",
  rank_uniques_slot:
    "Upstream @pob2/engine does not implement batch unique ranking per equipment slot.",
  trade_eval_items: "Upstream @pob2/engine does not implement batch Trade2 item evaluation.",
  direct_calc: "Upstream @pob2/engine does not expose Lua direct_calc kernel.",
  clear_derived_cache: "Upstream @pob2/engine is immutable and does not expose Lua derived cache.",
} as const;

export function makeTsUnsupportedError(method: string, missingCapability?: string): AppError {
  const reason =
    missingCapability ??
    ownValue(UNSUPPORTED_METHOD_REASONS, method) ??
    `Method '${echoArg(method)}' is not supported by the experimental TS engine adapter.`;
  return new AppError(
    "POE2-TS-ENGINE-UNSUPPORTED",
    "NotImplemented",
    `TS engine does not support '${echoArg(method)}': ${reason}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Switch back to the default Lua engine (unset POB2_ENGINE or set POB2_ENGINE=lua) for this operation.",
      details: {
        reasonCode: "TS_ENGINE_UNSUPPORTED",
        engine: "ts",
        method: echoArg(method),
        missingUpstreamCapability: reason,
      },
    },
  );
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function assertSafePathSegment(segment: string, label: string): void {
  if (
    segment.length === 0 ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    !SAFE_SEGMENT_RE.test(segment)
  ) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Unsafe TS snapshot ${label} segment '${echoArg(segment)}'.`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
}

/**
 * Node filesystem `SnapshotSource` over an upstream `data/snapshots` directory
 * (or a single `<version>` directory containing `manifest.json`).
 */
export function createFilesystemSnapshotSource(snapshotsDir: string): TsSnapshotSource {
  const root = path.resolve(snapshotsDir);
  const directManifest = path.join(root, "manifest.json");
  const isSingleVersionDir = fs.existsSync(directManifest);
  const singleVersionName = path.basename(root);

  return {
    async versions(): Promise<readonly string[]> {
      if (isSingleVersionDir) {
        return [singleVersionName];
      }
      const entries = await fs.promises.readdir(root, { withFileTypes: true });
      const versions: string[] = [];
      for (const entry of entries) {
        if (entry.isDirectory() && SAFE_SEGMENT_RE.test(entry.name)) {
          const manifestPath = path.join(root, entry.name, "manifest.json");
          if (fs.existsSync(manifestPath)) {
            versions.push(entry.name);
          }
        }
      }
      return versions.sort();
    },

    async read(version: string, file: string, maxBytes: number): Promise<Uint8Array> {
      assertSafePathSegment(version, "version");
      assertSafePathSegment(file, "file");
      if (isSingleVersionDir && version !== singleVersionName) {
        throw new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `Unknown TS snapshot version '${echoArg(version)}' (expected '${echoArg(singleVersionName)}').`,
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
        );
      }
      const filePath = isSingleVersionDir ? path.join(root, file) : path.join(root, version, file);
      const stat = await fs.promises.stat(filePath);
      if (stat.size > maxBytes) {
        throw new Error(`${version}/${file} is larger than ${maxBytes} bytes`);
      }
      const buf = await fs.promises.readFile(filePath);
      if (buf.byteLength > maxBytes) {
        throw new Error(`${version}/${file} is larger than ${maxBytes} bytes`);
      }
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  };
}

function isCreateEngineFn(value: unknown): value is TsUpstreamModule["createEngine"] {
  return typeof value === "function";
}

function isUpstreamEngine(value: unknown): value is TsUpstreamEngine {
  return isRecord(value) && typeof value.handle === "function";
}

function narrowUpstreamModule(raw: unknown, entryPath: string): TsUpstreamModule {
  if (!isRecord(raw) || !isCreateEngineFn(raw.createEngine)) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `Module at '${echoArg(entryPath)}' does not export createEngine().`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const engineVersion = readOptionalString(raw, "ENGINE_VERSION") ?? "0.0.0";
  const upstreamRaw = isRecord(raw.ENGINE_UPSTREAM) ? raw.ENGINE_UPSTREAM : {};
  const tag = readOptionalString(upstreamRaw, "tag") ?? "unknown";
  const commit = readOptionalString(upstreamRaw, "commit") ?? "unknown";
  const methodsRaw = isUnknownArray(raw.ENGINE_METHODS) ? raw.ENGINE_METHODS : [];
  const engineMethods = methodsRaw.filter((m): m is string => typeof m === "string");
  return {
    createEngine: raw.createEngine,
    engineVersion,
    engineUpstream: { tag, commit },
    engineMethods,
  };
}

function isOpenSqliteFn(value: unknown): value is TsDbModule["openSqliteStore"] {
  return typeof value === "function";
}

function isStoreSourceFn(value: unknown): value is TsDbModule["storeSnapshotSource"] {
  return typeof value === "function";
}

function narrowDbModule(raw: unknown, entryPath: string): TsDbModule {
  if (
    !isRecord(raw) ||
    !isOpenSqliteFn(raw.openSqliteStore) ||
    !isStoreSourceFn(raw.storeSnapshotSource)
  ) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `Module at '${echoArg(entryPath)}' does not export openSqliteStore() and storeSnapshotSource().`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return {
    openSqliteStore: raw.openSqliteStore,
    storeSnapshotSource: raw.storeSnapshotSource,
  };
}

export function narrowTsResponse(raw: unknown): TsResponseEnvelope {
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      "TS engine returned a non-object response envelope.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const protocolVersion = readOptionalString(raw, "protocolVersion") ?? TS_PROTOCOL_VERSION;
  const id = readOptionalString(raw, "id") ?? "";
  const result = isRecord(raw.result) ? raw.result : undefined;
  let error: TsResponseEnvelope["error"];
  if (isRecord(raw.error)) {
    const code = readOptionalString(raw.error, "code") ?? "internal";
    const params = isRecord(raw.error.params) ? raw.error.params : undefined;
    error = params !== undefined ? { code, params } : { code };
  }
  return {
    protocolVersion,
    id,
    ...(result !== undefined ? { result } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

export interface TsEngineRuntime {
  readonly config: TsEngineConfig;
  readonly moduleInfo: {
    readonly engineVersion: string;
    readonly engineUpstream: { readonly tag: string; readonly commit: string };
    readonly engineMethods: readonly string[];
  };
  readonly engine: TsUpstreamEngine;
  close(): Promise<void>;
}

/**
 * Send one typed envelope to `@pob2/engine` and map any structured upstream error
 * into an `AppError` (never falling back to Lua).
 */
export async function invokeUpstreamEnvelope(
  engine: TsUpstreamEngine,
  requestId: string,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const raw = await engine.handle({
    protocolVersion: TS_PROTOCOL_VERSION,
    id: requestId,
    method,
    params,
  });
  const env = narrowTsResponse(raw);
  if (env.error !== undefined) {
    const errCode = env.error.code;
    const errParams = env.error.params ?? {};
    if (errCode === "not_implemented") {
      throw makeTsUnsupportedError(method);
    }
    const isBadInput =
      errCode === "bad_request" ||
      errCode === "build_unreadable" ||
      errCode === "item_unreadable" ||
      errCode === "too_large" ||
      errCode === "unknown_tree_version" ||
      errCode === "unknown_game_version";
    let paramsSummary = "{}";
    try {
      paramsSummary = echoArg(JSON.stringify(errParams));
    } catch {
      paramsSummary = "<unserializable>";
    }
    throw new AppError(
      isBadInput ? "POE2-INVALID-ARGS" : "POE2-BRIDGE-ERROR",
      isBadInput ? "InvalidArgs" : "BridgeError",
      `TS engine '${echoArg(method)}' failed (${echoArg(errCode)}): ${paramsSummary}`,
      {
        exitCode: isBadInput ? EXIT_CODES.INVALID_ARGS : EXIT_CODES.ENGINE_UNAVAILABLE,
        details: { engine: "ts", upstreamMethod: method, upstreamCode: errCode, ...errParams },
      },
    );
  }
  return env.result ?? {};
}

/**
 * Load `@pob2/engine` (and optionally `@pob2/db`) in-process via dynamic ESM `import()`.
 * Never spawns `pob2-server`.
 */
export async function loadTsEngineRuntime(config: TsEngineConfig): Promise<TsEngineRuntime> {
  const engineUrl = pathToFileURL(config.engineEntry).href;
  const rawEngineMod: unknown = await import(engineUrl);
  const mod = narrowUpstreamModule(rawEngineMod, config.engineEntry);

  let snapshots: TsSnapshotSource;
  let dbStore: TsDbStoreHandle | null = null;

  if (config.dataSource === "snapshots" && config.snapshotsDir !== undefined) {
    snapshots = createFilesystemSnapshotSource(config.snapshotsDir);
  } else if (
    config.dataSource === "sqlite" &&
    config.dbPath !== undefined &&
    config.dbEntry !== undefined
  ) {
    const dbUrl = pathToFileURL(config.dbEntry).href;
    const rawDbMod: unknown = await import(dbUrl);
    const dbMod = narrowDbModule(rawDbMod, config.dbEntry);
    dbStore = dbMod.openSqliteStore(config.dbPath, "artifact");
    snapshots = dbMod.storeSnapshotSource(dbStore);
  } else {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      "TS engine data source configuration is incomplete.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  let rawEngine: unknown;
  try {
    rawEngine = mod.createEngine({
      snapshots,
      beyondUpstream: config.beyondUpstream,
    });
  } catch (error) {
    if (dbStore !== null) {
      await dbStore.close().catch(() => undefined);
    }
    throw error;
  }

  if (!isUpstreamEngine(rawEngine)) {
    if (dbStore !== null) {
      await dbStore.close().catch(() => undefined);
    }
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `Module at '${echoArg(config.engineEntry)}' createEngine() did not return an engine with handle().`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const engine = rawEngine;

  let closed = false;
  return {
    config,
    moduleInfo: {
      engineVersion: mod.engineVersion,
      engineUpstream: mod.engineUpstream,
      engineMethods: mod.engineMethods,
    },
    engine,
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      if (dbStore !== null) {
        await dbStore.close();
        dbStore = null;
      }
    },
  };
}
