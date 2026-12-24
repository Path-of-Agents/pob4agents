// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { boundedErrorMessage, EXIT_CODES, echoPath } from "@pob4agents/core";
import {
  createRuntimeDirPermissionError,
  isPermissionError,
  refreshFileLock,
  releaseFileLock,
  tryAcquireFileLock,
  UpdateAppError,
} from "@pob4agents/platform";
import { EngineBusyError, EngineLockError } from "../errors.js";
import type { GitCodeWaiter } from "../net/gitcode_wait.js";
import { safeRealpath, verifyTargetWithinManagedRoot } from "./orphan_cleanup.js";
import { normalizeEngineDirKey } from "./state.js";

export const BACKUP_DIRNAME = ".bak" as const;
export const STAGING_DIRNAME = ".staging" as const;
export const LOCK_FILENAME = ".update_poe2.lock" as const;

const KEPT_MARKER = ".bak-kept";
const DISCARDED_DIRNAME = ".bak-done";
const PARTIAL_SUFFIX = ".pob2-partial";
const DEFAULT_STALE_LOCK_SEC = 600;
/** How often a held update lock is renewed: well inside the stale age above. */
const LOCK_RENEW_INTERVAL_MS = 60_000;

const heldInProcess = new Map<string, { readonly lockPath: string; readonly token: string }>();

function normalizeLockKey(engineDir: string): string {
  return normalizeEngineDirKey(engineDir) ?? path.resolve(engineDir);
}

function listFilesRecursive(rootDir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return out;
  }
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) {
      continue;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

export function backupFile(src: string, bak: string): void {
  const bakResolved = path.resolve(bak);
  const parent = path.dirname(bakResolved);
  fs.mkdirSync(parent, { recursive: true });
  const partial = path.join(parent, `${path.basename(bakResolved)}${PARTIAL_SUFFIX}`);
  fs.copyFileSync(src, partial);
  fs.renameSync(partial, bakResolved);
}

function finishDiscard(eng: string): void {
  fs.rmSync(path.join(eng, DISCARDED_DIRNAME), { recursive: true, force: true });
  const marker = path.join(eng, KEPT_MARKER);
  if (!fs.existsSync(marker)) {
    return;
  }
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  fs.rmSync(bakDir, { recursive: true, force: true });
  if (!fs.existsSync(bakDir)) {
    try {
      fs.rmSync(marker, { force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}

export function discardBackup(engineDir: string): void {
  const eng = path.resolve(engineDir);
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  if (!fs.existsSync(bakDir)) {
    return;
  }
  try {
    fs.writeFileSync(path.join(eng, KEPT_MARKER), `${Date.now()}\n`, "utf8");
  } catch {
    try {
      fs.renameSync(bakDir, path.join(eng, DISCARDED_DIRNAME));
    } catch {
      // Ignore rename failure; finishDiscard cleans what it can.
    }
  }
  finishDiscard(eng);
}

export function unrestoredSwap(engineDir: string): string | null {
  const eng = path.resolve(engineDir);
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  if (fs.existsSync(path.join(eng, KEPT_MARKER)) || !fs.existsSync(bakDir)) {
    return null;
  }
  return `An earlier PoB2 update was cut short and ${bakDir} could not be restored. Run \`pob2 stop\` and retry.`;
}

export function backupInTheWay(engineDir: string): string | null {
  const eng = path.resolve(engineDir);
  const marker = path.join(eng, KEPT_MARKER);
  if (!fs.existsSync(marker)) {
    return unrestoredSwap(eng);
  }
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  const left = fs.existsSync(bakDir) ? bakDir : marker;
  return `Previous PoB2 backup artifact ${left} is still held open; close readers and retry.`;
}

export function restoreInterruptedApply(engineDir: string): number {
  const eng = path.resolve(engineDir);
  finishDiscard(eng);
  if (fs.existsSync(path.join(eng, KEPT_MARKER))) {
    return 0;
  }
  const bakDir = path.join(eng, BACKUP_DIRNAME);
  if (!fs.existsSync(bakDir)) {
    return 0;
  }
  const toRestore = listFilesRecursive(bakDir)
    .filter((bak) => !bak.endsWith(PARTIAL_SUFFIX))
    .map((bak) => ({ bak, rel: path.relative(bakDir, bak) }));
  if (toRestore.length > 0) {
    const engReal = safeRealpath(eng);
    if (engReal === null) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        "Refused backup restore: cannot resolve managed engine directory realpath.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    for (const { rel } of toRestore) {
      const check = verifyTargetWithinManagedRoot(eng, engReal, rel, {
        forbidDirectoryTarget: true,
      });
      if (!check.safe) {
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `Refused backup restore outside managed boundary: ${check.reason ?? rel}`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
    }
  }
  let restored = 0;
  let complete = true;
  for (const { bak, rel } of toRestore) {
    const dst = path.join(eng, rel);
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(bak, dst);
      restored += 1;
    } catch {
      complete = false;
    }
  }
  if (complete) {
    fs.rmSync(bakDir, { recursive: true, force: true });
  }
  return restored;
}

function acquireEngineLock(lockPath: string, staleSec: number): string | null {
  try {
    return tryAcquireFileLock(lockPath, staleSec);
  } catch (err) {
    if (isPermissionError(err)) {
      throw createRuntimeDirPermissionError(lockPath, err);
    }
    throw new EngineLockError(`Cannot acquire PoB2 engine lock at ${lockPath}: ${String(err)}`, {
      cause: err,
    });
  }
}

export async function withEngineUpdateLock<T>(
  engineDir: string,
  fn: () => Promise<T> | T,
  options: { readonly staleSec?: number | undefined } = {},
): Promise<T> {
  const eng = path.resolve(engineDir);
  const key = normalizeLockKey(eng);
  if (heldInProcess.has(key)) {
    return await fn();
  }

  try {
    fs.mkdirSync(eng, { recursive: true });
  } catch (err) {
    if (isPermissionError(err)) {
      throw createRuntimeDirPermissionError(eng, err);
    }
    throw new EngineLockError(
      `Cannot write to PoB2 engine folder ${echoPath(eng)}: Error: ${boundedErrorMessage(err)}`,
      {
        cause: err,
      },
    );
  }

  const lockPath = path.join(eng, LOCK_FILENAME);
  const token = acquireEngineLock(lockPath, options.staleSec ?? DEFAULT_STALE_LOCK_SEC);
  if (token === null) {
    throw new EngineBusyError(
      `Another pob2 process is installing or updating ${eng}; let it finish first.`,
      { details: { engineDir: eng, lockPath } },
    );
  }

  heldInProcess.set(key, { lockPath, token });
  // One download (a 100+ MB bundle on a slow link) can outlast the stale age with no check or
  // wait inside it, so the lock is renewed on a timer: a live holder never looks stale. The
  // outcome is ignored: a lost lock stops the run at its next `assertEngineLockStillHeld`, and
  // a failed renewal is tried again on the next tick.
  const renewal = setInterval(() => refreshFileLock(lockPath, token), LOCK_RENEW_INTERVAL_MS);
  renewal.unref();
  try {
    restoreInterruptedApply(eng);
    return await fn();
  } finally {
    clearInterval(renewal);
    heldInProcess.delete(key);
    releaseFileLock(lockPath, token);
  }
}

/**
 * Renew this process's update lock on `engineDir` when it holds one, and stop the run with
 * `EngineBusyError` (`details.takenOver`, see `isEngineLockTakeover`) if the lock was found
 * lost: another updater took it over after a gap past the stale age (a system sleep, a stopped
 * process), so `.staging`, `.bak` and the update state are its own now, and may already hold
 * its finished update. This run must neither write to them nor clean them up. `when` ends the
 * message's "took over updating <engine> ..." clause. A renewal that fails for another reason
 * (a sharing violation, a new holder's still empty file) carries on, as does a run that does
 * not hold the lock in this process.
 */
export function assertEngineLockStillHeld(engineDir: string, when: string): void {
  const eng = path.resolve(engineDir);
  const held = heldInProcess.get(normalizeLockKey(eng));
  if (held !== undefined && refreshFileLock(held.lockPath, held.token) === "lost") {
    throw new EngineBusyError(
      `Another pob2 process took over updating ${eng} ${when}; run \`pob2 update\` again once it is done.`,
      { details: { engineDir: eng, lockPath: held.lockPath, takenOver: true } },
    );
  }
}

/**
 * `waiter`, checking this process's update lock on `engineDir` (when it holds one) before and
 * after each wait (`assertEngineLockStillHeld`), so a run whose lock another updater took over
 * stops at a wait instead of asking GitCode again. The lock stays fresh through a wait by the
 * renewal timer of `withEngineUpdateLock`; each check renews it as well.
 */
export function renewingEngineLockOnWait(
  waiter: GitCodeWaiter | undefined,
  engineDir: string,
): GitCodeWaiter | undefined {
  if (waiter === undefined) {
    return undefined;
  }
  const renewOrStop = (): void =>
    assertEngineLockStillHeld(engineDir, "while this one waited for GitCode");
  return {
    wait: async (file, signal) => {
      renewOrStop();
      const granted = await waiter.wait(file, signal);
      // A gap that loses the lock (a system sleep) may fall inside a wait, and GitCode often
      // serves the file right after it, so stopping here saves asking for and downloading it in
      // vain.
      renewOrStop();
      return granted;
    },
  };
}

export function recoverIdleEngine(
  engineDir: string,
  options: { readonly staleSec?: number | undefined } = {},
): number {
  const eng = path.resolve(engineDir);
  if (!fs.existsSync(path.join(eng, BACKUP_DIRNAME))) {
    return 0;
  }
  const key = normalizeLockKey(eng);
  if (heldInProcess.has(key)) {
    return 0;
  }
  const lockPath = path.join(eng, LOCK_FILENAME);
  let token: string | null = null;
  try {
    token = tryAcquireFileLock(lockPath, options.staleSec ?? DEFAULT_STALE_LOCK_SEC);
  } catch {
    return 0;
  }
  if (token === null) {
    return 0;
  }
  try {
    return restoreInterruptedApply(eng);
  } finally {
    releaseFileLock(lockPath, token);
  }
}
