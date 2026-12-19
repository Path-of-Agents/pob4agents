// SPDX-License-Identifier: GPL-3.0-only

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import { isPidAlive } from "./pid.js";

/**
 * Cross-process lock files (`{pid, ts, token}`, `ts` in seconds), created with
 * `O_EXCL`. Only the holder's token releases one, so a holder that outlived
 * its stale age never deletes the lock that replaced it.
 */
export function isFileLockStale(lockPath: string, staleSec: number): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(lockPath);
  } catch {
    return false;
  }
  const nowSec = Date.now() / 1000;
  if (nowSec - stat.mtimeMs / 1000 > staleSec) {
    return true;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (!isRecord(raw)) {
      return false;
    }
    const ts = typeof raw.ts === "number" ? raw.ts : undefined;
    if (ts !== undefined && nowSec - ts > staleSec) {
      return true;
    }
    const pid = typeof raw.pid === "number" ? raw.pid : undefined;
    return pid !== undefined && pid > 0 && pid !== process.pid && !isPidAlive(pid);
  } catch {
    // A holder may be mid-write; only its age above decides then.
    return false;
  }
}

function breakStaleLock(lockPath: string, staleSec: number): boolean {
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
  const stale = isFileLockStale(trash, staleSec);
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
export function tryAcquireFileLock(lockPath: string, staleSec: number): string | null {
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
      if (attempt > 0 || !isFileLockStale(lockPath, staleSec)) {
        return null;
      }
      breakStaleLock(lockPath, staleSec);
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
 * Renew `ts` (and the mtime) of `lockPath` while it still holds `token`, so a
 * holder that is alive but waiting longer than the stale age never looks
 * stale. One open file is read and written, so if a breaker renamed the lock
 * away meanwhile, the renewal lands on the renamed file, whose second look
 * puts it back.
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
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, lockPayload(token), 0, "utf8");
    return "renewed";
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
