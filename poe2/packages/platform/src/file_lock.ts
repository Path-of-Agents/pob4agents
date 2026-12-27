// SPDX-License-Identifier: GPL-3.0-only

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import { isPidAlive } from "./pid.js";

export interface FileLockOptions {
  /**
   * Stale age threshold (in seconds) when the lock file records a PID that is still alive.
   * Defaults to `staleSec`. Setting this to `Number.POSITIVE_INFINITY` never preempts a
   * confirmed live-PID holder while still reclaiming dead-PID locks immediately and
   * empty/corrupt lock files after `staleSec`.
   */
  readonly livePidStaleSec?: number | undefined;
}

/**
 * Cross-process lock files (`{pid, ts, token}`, `ts` in seconds), created with
 * `O_EXCL`. Only the holder's token releases one, so a holder that outlived
 * its stale age never deletes the lock that replaced it.
 */
export function isFileLockStale(
  lockPath: string,
  staleSec: number,
  options?: FileLockOptions,
): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(lockPath);
  } catch {
    return false;
  }
  const nowSec = Date.now() / 1000;
  const mtimeAgeSec = nowSec - stat.mtimeMs / 1000;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (!isRecord(raw)) {
      return mtimeAgeSec > staleSec;
    }
    const pid = typeof raw.pid === "number" ? raw.pid : undefined;
    let livePidHolder = false;
    if (pid !== undefined && pid > 0) {
      if (pid === process.pid) {
        livePidHolder = true;
      } else {
        // Call isPidAlive once to avoid double-check drift between dead/live branches.
        if (!isPidAlive(pid)) {
          return true;
        }
        livePidHolder = true;
      }
    }
    const liveLimit = options?.livePidStaleSec;
    if (livePidHolder && liveLimit === Number.POSITIVE_INFINITY) {
      return false;
    }
    const ageLimitSec =
      livePidHolder && liveLimit !== undefined && !Number.isNaN(liveLimit)
        ? Math.max(staleSec, liveLimit)
        : staleSec;
    if (mtimeAgeSec > ageLimitSec) {
      return true;
    }
    const ts = typeof raw.ts === "number" ? raw.ts : undefined;
    return ts !== undefined && nowSec - ts > ageLimitSec;
  } catch {
    // A holder may be mid-write or the file may be corrupt; only its mtime age decides then.
    return mtimeAgeSec > staleSec;
  }
}

function breakStaleLock(lockPath: string, staleSec: number, options?: FileLockOptions): boolean {
  const nonce = crypto.randomBytes(4).toString("hex");
  const trash = path.join(
    path.dirname(lockPath),
    `.${path.basename(lockPath)}.stale.${process.pid}.${nonce}`,
  );
  try {
    fs.renameSync(lockPath, trash);
  } catch {
    return false;
  }
  // Another process may have replaced the stale lock between our check and
  // the rename: put a fresh one back unless a newer lock already exists.
  const stale = isFileLockStale(trash, staleSec, options);
  if (!stale) {
    try {
      fs.linkSync(trash, lockPath);
    } catch {
      // A newer lock took its place.
    }
  }
  try {
    fs.rmSync(trash, { force: true });
  } catch {
    // A scanner may hold it on Windows; a leftover trash file blocks nothing.
  }
  return stale;
}

function lockPayload(token: string): string {
  return JSON.stringify({ pid: process.pid, ts: Date.now() / 1000, token });
}

/**
 * Create `lockPath` exclusively, breaking it first if stale. Returns the
 * release token, or `null` while another live holder has it. Errors other
 * than `EEXIST` propagate.
 */
export function tryAcquireFileLock(
  lockPath: string,
  staleSec: number,
  options?: FileLockOptions,
): string | null {
  const token = crypto.randomBytes(8).toString("hex");
  const payload = lockPayload(token);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, payload, "utf8");
      } catch (writeErr) {
        // An empty lock would block everyone until it went stale; never let
        // the cleanup hide the write error.
        try {
          fs.closeSync(fd);
        } catch {
          // Removing the file below is what matters.
        }
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          // The stale check frees it later.
        }
        throw writeErr;
      }
      fs.closeSync(fd);
      return token;
    } catch (err) {
      if (!isRecord(err) || err.code !== "EEXIST") {
        throw err;
      }
      if (attempt > 0 || !isFileLockStale(lockPath, staleSec, options)) {
        return null;
      }
      breakStaleLock(lockPath, staleSec, options);
    }
  }
  return null;
}

/**
 * What renewing a held lock found: `"renewed"`; `"lost"` when the lock file is
 * gone or holds another token, so someone else holds the lock now; `"failed"`
 * when it could not be opened, read as a lock (a new holder's file is empty
 * between its exclusive create and its write) or written, which says nothing
 * about who holds it.
 */
export type FileLockRenewal = "renewed" | "lost" | "failed";

/**
 * Verify that an open file descriptor `fd` still refers to the exact file currently at `lockPath`
 * (same device + inode, with path-token fallback only if the filesystem reports `ino === 0n`).
 * Returns `"lost"` if `lockPath` was unlinked or replaced by a different inode (e.g. a concurrent
 * `breakStaleLock` renamed the old lock away), preventing writes to a stale renamed trash file.
 */
export function isFdMatchingPath(
  fd: number,
  lockPath: string,
  expectedToken?: string,
): "same" | "lost" | "failed" {
  let fdStat: fs.BigIntStats;
  try {
    fdStat = fs.fstatSync(fd, { bigint: true });
  } catch {
    return "failed";
  }
  let pathStat: fs.BigIntStats;
  try {
    pathStat = fs.statSync(lockPath, { bigint: true });
  } catch (err) {
    return isRecord(err) && err.code === "ENOENT" ? "lost" : "failed";
  }
  if (fdStat.ino !== 0n && pathStat.ino !== 0n) {
    return fdStat.dev === pathStat.dev && fdStat.ino === pathStat.ino ? "same" : "lost";
  }
  if (expectedToken === undefined) {
    return "same";
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (!isRecord(raw) || typeof raw.token !== "string") {
      return "failed";
    }
    return raw.token === expectedToken ? "same" : "lost";
  } catch (err) {
    return isRecord(err) && err.code === "ENOENT" ? "lost" : "failed";
  }
}

/**
 * Renew `ts` (and the mtime) of `lockPath` while it still holds `token`, so a
 * holder that is alive but waiting longer than the stale age never looks
 * stale. Verifies before and after writing that `fd` still refers to the live
 * `lockPath` inode so a concurrent `breakStaleLock` rename fails closed as
 * `"lost"` instead of writing a fresh timestamp into a renamed trash file.
 */
export function refreshFileLock(lockPath: string, token: string): FileLockRenewal {
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "r+");
  } catch (err) {
    // Anything but a missing file (a sharing violation, a permission) cannot tell.
    return isRecord(err) && err.code === "ENOENT" ? "lost" : "failed";
  }
  try {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(fd, "utf8"));
    } catch {
      return "failed";
    }
    if (!isRecord(raw) || typeof raw.token !== "string") {
      return "failed";
    }
    if (raw.token !== token) {
      return "lost";
    }
    const preCheck = isFdMatchingPath(fd, lockPath, token);
    if (preCheck !== "same") {
      return preCheck;
    }
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, lockPayload(token), 0, "utf8");
    const postCheck = isFdMatchingPath(fd, lockPath, token);
    return postCheck === "same" ? "renewed" : postCheck;
  } catch {
    // Unwritable: the stale check still judges it by age.
    return "failed";
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // The renewal's outcome stands.
    }
  }
}

/** Remove `lockPath` only if it still holds `token`. */
export function releaseFileLock(lockPath: string, token: string): void {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (isRecord(raw) && raw.token === token) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // Already gone, or not ours to judge.
  }
}
