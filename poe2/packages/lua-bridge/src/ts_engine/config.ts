// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, echoArg, isTruthyEnv, POB2_ENV_KEYS } from "@pob4agents/core";
import type { EngineBackendKind } from "../bridge/engine_client.js";

export type TsDataSourceKind = "snapshots" | "sqlite";

export interface TsEngineConfig {
  readonly engineEntry: string;
  readonly dataSource: TsDataSourceKind;
  readonly snapshotsDir?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly dbEntry?: string | undefined;
  readonly beyondUpstream: boolean;
}

export interface ResolveTsEngineConfigOptions {
  readonly engineEntry?: string | undefined;
  readonly snapshotsDir?: string | undefined;
  readonly dbPath?: string | undefined;
  readonly dbEntry?: string | undefined;
  readonly beyondUpstream?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

function readTrimmed(val: string | undefined): string | undefined {
  if (val === undefined) {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertExistingPath(
  rawPath: string,
  envKey: string,
  expectedKind: "file" | "directory",
): string {
  const resolved = path.resolve(rawPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `TS engine configuration error: ${envKey} path does not exist ('${echoArg(rawPath)}').`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: `Set ${envKey} to a valid ${expectedKind} path before running with ${POB2_ENV_KEYS.ENGINE}=ts.`,
        details: { engine: "ts", envKey, expectedKind },
      },
    );
  }
  if (expectedKind === "file" && !stat.isFile()) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `TS engine configuration error: ${envKey} must point to a file ('${echoArg(rawPath)}').`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        details: { engine: "ts", envKey, expectedKind },
      },
    );
  }
  if (expectedKind === "directory" && !stat.isDirectory()) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `TS engine configuration error: ${envKey} must point to a directory ('${echoArg(rawPath)}').`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        details: { engine: "ts", envKey, expectedKind },
      },
    );
  }
  return resolved;
}

/**
 * Resolve the requested engine backend from `POB2_ENGINE`.
 * Defaults to `"lua"` when unset; rejects unknown values rather than falling back silently.
 */
export function resolveEngineBackend(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): EngineBackendKind {
  const raw = readTrimmed(env[POB2_ENV_KEYS.ENGINE]);
  if (raw === undefined) {
    return "lua";
  }
  const lower = raw.toLowerCase();
  if (lower === "lua" || lower === "ts") {
    return lower;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Invalid ${POB2_ENV_KEYS.ENGINE} value '${echoArg(raw)}'; expected 'lua' or 'ts'.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: `Use ${POB2_ENV_KEYS.ENGINE}=lua (default) or ${POB2_ENV_KEYS.ENGINE}=ts.`,
      details: { envKey: POB2_ENV_KEYS.ENGINE, value: echoArg(raw) },
    },
  );
}

/**
 * Resolve and validate all external module and data paths required by `POB2_ENGINE=ts`.
 * Fails fast with structured `POE2-ENGINE-NOT-FOUND` errors and never falls back to Lua.
 */
export function resolveTsEngineConfig(options: ResolveTsEngineConfigOptions = {}): TsEngineConfig {
  const env = options.env ?? process.env;
  const rawEntry = readTrimmed(options.engineEntry ?? env[POB2_ENV_KEYS.TS_ENGINE_ENTRY]);
  if (rawEntry === undefined) {
    throw new AppError(
      "POE2-ENGINE-NOT-FOUND",
      "EngineUnavailable",
      `TS engine is enabled (${POB2_ENV_KEYS.ENGINE}=ts) but ${POB2_ENV_KEYS.TS_ENGINE_ENTRY} is not set.`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: `Set ${POB2_ENV_KEYS.TS_ENGINE_ENTRY} to a compiled or bundled @pob2/engine ESM entry file.`,
        details: { engine: "ts", missingEnv: POB2_ENV_KEYS.TS_ENGINE_ENTRY },
      },
    );
  }
  const engineEntry = assertExistingPath(rawEntry, POB2_ENV_KEYS.TS_ENGINE_ENTRY, "file");

  const rawSnapshotsDir = readTrimmed(options.snapshotsDir ?? env[POB2_ENV_KEYS.TS_SNAPSHOTS_DIR]);
  const rawDbPath = readTrimmed(options.dbPath ?? env[POB2_ENV_KEYS.TS_DB_PATH]);
  const rawDbEntry = readTrimmed(options.dbEntry ?? env[POB2_ENV_KEYS.TS_DB_ENTRY]);
  const beyondUpstream =
    options.beyondUpstream ?? isTruthyEnv(env[POB2_ENV_KEYS.TS_BEYOND_UPSTREAM]);

  if (rawSnapshotsDir !== undefined) {
    const snapshotsDir = assertExistingPath(
      rawSnapshotsDir,
      POB2_ENV_KEYS.TS_SNAPSHOTS_DIR,
      "directory",
    );
    return {
      engineEntry,
      dataSource: "snapshots",
      snapshotsDir,
      ...(rawDbPath !== undefined ? { dbPath: path.resolve(rawDbPath) } : {}),
      ...(rawDbEntry !== undefined ? { dbEntry: path.resolve(rawDbEntry) } : {}),
      beyondUpstream,
    };
  }

  if (rawDbPath !== undefined) {
    const dbPath = assertExistingPath(rawDbPath, POB2_ENV_KEYS.TS_DB_PATH, "file");
    if (rawDbEntry === undefined) {
      throw new AppError(
        "POE2-ENGINE-NOT-FOUND",
        "EngineUnavailable",
        `${POB2_ENV_KEYS.TS_DB_PATH} requires ${POB2_ENV_KEYS.TS_DB_ENTRY} pointing to the @pob2/db ESM module.`,
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          hint: `Set ${POB2_ENV_KEYS.TS_DB_ENTRY} or provide ${POB2_ENV_KEYS.TS_SNAPSHOTS_DIR}.`,
          details: { engine: "ts", missingEnv: POB2_ENV_KEYS.TS_DB_ENTRY },
        },
      );
    }
    const dbEntry = assertExistingPath(rawDbEntry, POB2_ENV_KEYS.TS_DB_ENTRY, "file");
    return {
      engineEntry,
      dataSource: "sqlite",
      dbPath,
      dbEntry,
      beyondUpstream,
    };
  }

  throw new AppError(
    "POE2-ENGINE-NOT-FOUND",
    "EngineUnavailable",
    `TS engine is enabled (${POB2_ENV_KEYS.ENGINE}=ts) but neither ${POB2_ENV_KEYS.TS_SNAPSHOTS_DIR} nor ${POB2_ENV_KEYS.TS_DB_PATH} is set.`,
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: `Set ${POB2_ENV_KEYS.TS_SNAPSHOTS_DIR} to an upstream data/snapshots directory, or set ${POB2_ENV_KEYS.TS_DB_PATH} and ${POB2_ENV_KEYS.TS_DB_ENTRY}.`,
      details: {
        engine: "ts",
        missingEnv: [POB2_ENV_KEYS.TS_SNAPSHOTS_DIR, POB2_ENV_KEYS.TS_DB_PATH],
      },
    },
  );
}
