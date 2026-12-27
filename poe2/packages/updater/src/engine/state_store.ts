// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, echoPath, isRecord, readOptionalNumber } from "@pob4agents/core";
import {
  createRuntimeDirPermissionError,
  isPermissionError,
  refreshFileLock,
  releaseFileLock,
  tryAcquireFileLock,
  UpdateAppError,
} from "@pob4agents/platform";
import { EngineBusyError } from "../errors.js";

export const UPDATE_STATE_LOCK_FILENAME = ".update_state.lock" as const;
/** Stale age (s) for corrupt/empty state locks; dead PIDs are reclaimed immediately. */
export const UPDATE_STATE_LOCK_STALE_SEC = 30;
/**
 * Never preempt a lock whose recorded PID is confirmed alive: contenders wait up to
 * `UPDATE_STATE_LOCK_WAIT_MS` and fail with `EngineBusyError` instead of racing a live writer's
 * commit window. Dead-PID locks still reclaim immediately, and empty/corrupt lock files reclaim
 * after `UPDATE_STATE_LOCK_STALE_SEC` (30s).
 */
export const UPDATE_STATE_LOCK_LIVE_PID_STALE_SEC = Number.POSITIVE_INFINITY;
export const UPDATE_STATE_LOCK_WAIT_MS = 5_000;
const UPDATE_STATE_LOCK_POLL_MS = 10;
const WIN32_ABSENT_PERM_RETRY_LIMIT = 5;

/** Deterministic upper bound on per-engine entries retained inside `update_state.json`. */
export const MAX_PERSISTED_ENGINES = 32;

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Short cross-process mutex guarding read-modify-write of shared `runtimeDir/update_state.json`
 * so concurrent updaters on distinct `engineDir` paths never drop each other's `engines` entry.
 * Lock contract:
 * - Never preempts a confirmed live-PID holder (`livePidStaleSec: Infinity`; contenders throw
 *   `EngineBusyError` after `lockWaitMs`); dead PIDs reclaim immediately and corrupt/empty lock
 *   files reclaim after 30s.
 * - `assertStillHeld` requires strict `refreshFileLock(...) === "renewed"` before commit
 *   (fail-closed on both `"lost"` and `"failed"`), refusing to execute `atomicWriteJson` when
 *   lock ownership cannot be proven.
 */
export function withUpdateStateLock<T>(
  filePath: string,
  run: (assertStillHeld: () => void) => T,
  options: { readonly lockWaitMs?: number | undefined } = {},
): T {
  const parent = path.dirname(path.resolve(filePath));
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (err) {
    if (isPermissionError(err)) {
      throw createRuntimeDirPermissionError(filePath, err);
    }
    throw err;
  }
  const lockPath = path.join(parent, UPDATE_STATE_LOCK_FILENAME);
  const waitMs =
    options.lockWaitMs !== undefined && Number.isFinite(options.lockWaitMs)
      ? Math.max(0, options.lockWaitMs)
      : UPDATE_STATE_LOCK_WAIT_MS;
  const deadline = Date.now() + waitMs;
  let absentPermRetries = 0;
  let token: string | null = null;
  while (token === null) {
    try {
      token = tryAcquireFileLock(lockPath, UPDATE_STATE_LOCK_STALE_SEC, {
        livePidStaleSec: UPDATE_STATE_LOCK_LIVE_PID_STALE_SEC,
      });
    } catch (err) {
      const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
      const retryableWin32 =
        process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
      if (retryableWin32 && Date.now() < deadline) {
        if (!fs.existsSync(lockPath)) {
          absentPermRetries += 1;
          if (absentPermRetries > WIN32_ABSENT_PERM_RETRY_LIMIT) {
            throw createRuntimeDirPermissionError(lockPath, err);
          }
        } else {
          absentPermRetries = 0;
        }
        sleepSyncMs(UPDATE_STATE_LOCK_POLL_MS);
        continue;
      }
      if (isPermissionError(err)) {
        throw createRuntimeDirPermissionError(lockPath, err);
      }
      throw err;
    }
    if (token !== null) {
      break;
    }
    if (Date.now() >= deadline) {
      throw new EngineBusyError(
        `Timed out waiting for PoB2 update state lock at ${echoPath(lockPath)}.`,
        { details: { lockPath } },
      );
    }
    sleepSyncMs(UPDATE_STATE_LOCK_POLL_MS);
  }
  const heldToken = token;
  const assertStillHeld = (): void => {
    const status = refreshFileLock(lockPath, heldToken);
    if (status === "renewed") {
      return;
    }
    if (status === "lost") {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Lost PoB2 update state lock at ${echoPath(lockPath)} before commit; refusing to overwrite newer state.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Failed to verify PoB2 update state lock ownership at ${echoPath(lockPath)} before commit; refusing to overwrite state.`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  };
  try {
    return run(assertStillHeld);
  } finally {
    releaseFileLock(lockPath, heldToken);
  }
}

/**
 * Deterministically prune `enginesMap` to at most `maxEngines` entries (LRU + `checkedAt`),
 * always keeping `protectedKey` if present. Preserves oldest-to-newest insertion order with
 * `protectedKey` at the MRU tail.
 */
export function prunePersistedEngines(
  enginesMap: ReadonlyMap<string, Record<string, unknown>>,
  protectedKey: string | null,
  maxEngines: number = MAX_PERSISTED_ENGINES,
): Map<string, Record<string, unknown>> {
  const cap = Number.isFinite(maxEngines)
    ? Math.max(1, Math.trunc(maxEngines))
    : MAX_PERSISTED_ENGINES;
  if (enginesMap.size <= cap) {
    return new Map(enginesMap);
  }

  const ranked = [...enginesMap.entries()].map(([key, value], order) => {
    const checkedAt = readOptionalNumber(value, "checkedAt");
    return {
      key,
      value,
      order,
      checkedAt:
        checkedAt !== undefined && Number.isFinite(checkedAt)
          ? checkedAt
          : Number.NEGATIVE_INFINITY,
      isProtected: protectedKey !== null && key === protectedKey,
    };
  });

  ranked.sort((a, b) => {
    if (a.isProtected !== b.isProtected) {
      return a.isProtected ? -1 : 1;
    }
    if (a.checkedAt !== b.checkedAt) {
      return b.checkedAt - a.checkedAt;
    }
    if (a.order !== b.order) {
      return b.order - a.order;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const keepKeys = new Set(ranked.slice(0, cap).map((r) => r.key));
  const pruned = new Map<string, Record<string, unknown>>();
  for (const [key, value] of enginesMap.entries()) {
    if (keepKeys.has(key)) {
      pruned.set(key, value);
    }
  }
  return pruned;
}
