// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile } from "@pob4agents/platform";
import type { SkillBackupSink } from "./skill_backup.js";
import {
  applySkillCleanup,
  mayHoldUserWork,
  planSkillCleanup,
  readPlainFileInside,
  recordedSha256,
  type SkillCleanupPlan,
} from "./skill_cleanup.js";
import {
  readSkillManifest,
  type SkillManifest,
  sha256Hex,
  writeManagedSkillManifest,
} from "./skill_manifest.js";
import type { SkillSyncFileEntry } from "./skill_sync_guards.js";

/** One skill folder pob2 writes, already vetted by its caller. */
export interface SkillFolder {
  readonly dir: string;
  /** Names the folder's copies in the backups folder: `<scope>-<id>`. */
  readonly folderId: string;
}

export interface SkillFolderPlan {
  readonly folder: SkillFolder;
  /** The whole bundle, which the manifest records. */
  readonly files: readonly SkillSyncFileEntry[];
  readonly previous: SkillManifest | null;
  /** Every file for setup; the missing or differing ones for a refresh. */
  readonly writes: readonly SkillSyncFileEntry[];
  readonly cleanup: SkillCleanupPlan;
  /** Some file it replaces or removes may hold the user's work, so it needs the backups folder. */
  readonly needsBackup: boolean;
}

export interface SkillFolderUpdate {
  readonly written: readonly string[];
  /** Paths, relative to the folder, that are gone from it. */
  readonly removed: readonly string[];
  /** The copies in the backups folder. */
  readonly backedUp: readonly string[];
  /** Files left as they were: they may hold the user's work and no copy could be made. */
  readonly kept: readonly string[];
  /** Why no copy could be made; `null` when every needed copy was. */
  readonly backupFailure: { readonly error: unknown } | null;
}

/** Reads the folder once to find what an update would write, remove and copy. */
export function planSkillFolderUpdate(
  folder: SkillFolder,
  files: readonly SkillSyncFileEntry[],
  platform: NodeJS.Platform,
  writeAll: boolean,
): SkillFolderPlan {
  const previous = readSkillManifest(folder.dir, platform);
  const cleanup = planSkillCleanup(
    folder.dir,
    previous,
    files.map((file) => file.relPath),
    platform,
  );
  const writes: SkillSyncFileEntry[] = [];
  let needsBackup = cleanup.leftoverBackups.length > 0;
  for (const file of files) {
    const existing = readPlainFileInside(folder.dir, file.relPath);
    if (writeAll || existing === null || !Buffer.from(file.content, "utf8").equals(existing)) {
      writes.push(file);
    }
    const recorded = recordedSha256(previous, file.relPath, platform);
    if (existing !== null && mayHoldUserWork(existing, file.content, recorded)) {
      needsBackup = true;
    }
  }
  for (const relPath of cleanup.retired) {
    const existing = readPlainFileInside(folder.dir, relPath);
    const recorded = recordedSha256(previous, relPath, platform);
    if (existing !== null && mayHoldUserWork(existing, null, recorded)) {
      needsBackup = true;
    }
  }
  return { folder, files, previous, writes, cleanup, needsBackup };
}

/**
 * Writes and cleans one folder by the rule of `mayHoldUserWork`, used alike by setup (home or
 * workspace) and every refresh: a file that may hold the user's work is copied to the backups
 * folder before it is replaced or removed, and stays as it is when no copy can be made.
 */
export function applySkillFolderUpdate(
  plan: SkillFolderPlan,
  platform: NodeJS.Platform,
  sink: SkillBackupSink,
): SkillFolderUpdate {
  const { folder, previous } = plan;
  const backedUp: string[] = [];
  const kept: string[] = [];
  const failures: unknown[] = [];
  const keepCopy = (relPath: string, bytes: Uint8Array): boolean => {
    try {
      backedUp.push(sink.save(folder.folderId, relPath, bytes));
      return true;
    } catch (error) {
      failures.push(error);
      kept.push(relPath);
      return false;
    }
  };

  const written: string[] = [];
  for (const file of plan.writes) {
    // Read again: the folder may have changed since the plan was made.
    const existing = readPlainFileInside(folder.dir, file.relPath);
    const recorded = recordedSha256(previous, file.relPath, platform);
    if (
      existing !== null &&
      mayHoldUserWork(existing, file.content, recorded) &&
      !keepCopy(file.relPath, existing)
    ) {
      continue;
    }
    const destPath = path.join(folder.dir, ...file.relPath.split("/"));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    atomicWriteFile(destPath, file.content, { guardRuntimePermission: false });
    written.push(file.relPath);
  }
  const removed = applySkillCleanup(folder.dir, plan.cleanup, previous, platform, keepCopy);

  if (written.length > 0 || removed.length > 0) {
    // A retired file it had to leave stays listed, so a later run takes it out.
    const retained = plan.cleanup.retired
      .filter((relPath) => kept.includes(relPath))
      .map((relPath) => ({ relPath, sha256: recordedSha256(previous, relPath, platform) }));
    writeManagedSkillManifest(folder.dir, plan.files, retained);
  }
  const [firstFailure] = failures;
  return {
    written,
    removed,
    backedUp,
    kept,
    backupFailure: failures.length > 0 ? { error: firstFailure } : null,
  };
}

/**
 * A folder already up to date whose manifest records no hashes (written before #359) gets
 * them, so a later setup can tell its files from the user's. Best effort: a folder it cannot
 * write stays as it is.
 */
export function recordMissingHashes(plan: SkillFolderPlan, platform: NodeJS.Platform): void {
  const { previous } = plan;
  if (
    previous === null ||
    plan.files.every(
      (file) => recordedSha256(previous, file.relPath, platform) === sha256Hex(file.content),
    )
  ) {
    return;
  }
  try {
    writeManagedSkillManifest(plan.folder.dir, plan.files);
  } catch {
    // Only an optimisation: the next setup backs up a little more.
  }
}
