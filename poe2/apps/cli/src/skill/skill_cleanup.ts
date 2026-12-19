// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { type SkillManifest, sha256Hex } from "./skill_manifest.js";
import { lstatSafe, normalizeRelPathKey } from "./skill_sync_guards.js";

/** What pob2 releases before #359 named the copy of a changed file they kept beside it. */
const LEGACY_BACKUP_SUFFIX = ".bak";

/** What pob2 takes out of one skill folder; only files it wrote there itself. */
export interface SkillCleanupPlan {
  /** Files the folder's manifest lists that the skill no longer ships. */
  readonly retired: readonly string[];
  /** `<name>.bak` files an older pob2 left beside a managed `<name>`. */
  readonly leftoverBackups: readonly string[];
}

/**
 * Copies a file that may hold the user's work to the backups folder; `false` when no copy could
 * be made, and the file must then stay as it is.
 */
export type KeepCopy = (relPath: string, bytes: Uint8Array) => boolean;

/** A regular file reached through real directories only, never through a link or junction. */
function isPlainFileInside(targetDir: string, relPath: string): boolean {
  const segments = relPath.split("/");
  for (let i = 0; i < segments.length - 1; i += 1) {
    const sub = lstatSafe(path.join(targetDir, ...segments.slice(0, i + 1)));
    if (sub.kind !== "ok" || sub.stat.isSymbolicLink() || !sub.stat.isDirectory()) {
      return false;
    }
  }
  const file = lstatSafe(path.join(targetDir, ...segments));
  return file.kind === "ok" && !file.stat.isSymbolicLink() && file.stat.isFile();
}

/** The file's bytes when it is a plain file inside the folder, else `null`. */
export function readPlainFileInside(targetDir: string, relPath: string): Buffer | null {
  return isPlainFileInside(targetDir, relPath)
    ? fs.readFileSync(path.join(targetDir, ...relPath.split("/")))
    : null;
}

/** The SHA-256 the folder's manifest recorded for `relPath`, if any. */
export function recordedSha256(
  manifest: SkillManifest | null,
  relPath: string,
  platform: NodeJS.Platform,
): string | undefined {
  return manifest?.sha256.get(normalizeRelPathKey(relPath, platform));
}

/**
 * The one rule for a managed file pob2 is about to replace with `next`, or remove (`null`): it
 * may hold the user's work, and is copied to the backups folder first, when its bytes are not
 * `next` and not what pob2 recorded writing, or pob2 recorded nothing (a manifest from before
 * #359, or none) and cannot tell.
 */
export function mayHoldUserWork(
  bytes: Uint8Array,
  next: string | null,
  recorded: string | undefined,
): boolean {
  if (next !== null && Buffer.from(next, "utf8").equals(bytes)) {
    return false;
  }
  return recorded === undefined || sha256Hex(bytes) !== recorded;
}

/**
 * Plans the cleanup of a folder that holds a pob2 manifest; a folder without one is left alone.
 * `shipped` is what pob2 is about to write there.
 */
export function planSkillCleanup(
  targetDir: string,
  previous: SkillManifest | null,
  shipped: readonly string[],
  platform: NodeJS.Platform,
): SkillCleanupPlan {
  if (previous === null) {
    return { retired: [], leftoverBackups: [] };
  }
  const shippedKeys = new Set(shipped.map((relPath) => normalizeRelPathKey(relPath, platform)));
  const managed = new Map<string, string>();
  for (const relPath of [...shipped, ...previous.files]) {
    const key = normalizeRelPathKey(relPath, platform);
    if (!managed.has(key)) {
      managed.set(key, relPath);
    }
  }
  const byPath = (a: string, b: string): number => a.localeCompare(b);
  const retired = [...managed]
    .filter(([key, relPath]) => !shippedKeys.has(key) && isPlainFileInside(targetDir, relPath))
    .map(([, relPath]) => relPath)
    .sort(byPath);
  const leftoverBackups = [...managed.values()]
    .map((relPath) => `${relPath}${LEGACY_BACKUP_SUFFIX}`)
    .filter((relPath) => isPlainFileInside(targetDir, relPath))
    .sort(byPath);
  return { retired, leftoverBackups };
}

export function hasCleanupWork(plan: SkillCleanupPlan): boolean {
  return plan.retired.length > 0 || plan.leftoverBackups.length > 0;
}

/**
 * Deletes a retired file that still holds what pob2 wrote, and moves one that may hold the
 * user's work, and every leftover `.bak`, into the backup folder. A file no copy could be made
 * of stays. Returns the paths, relative to the folder, that are gone from it.
 */
export function applySkillCleanup(
  targetDir: string,
  plan: SkillCleanupPlan,
  previous: SkillManifest | null,
  platform: NodeJS.Platform,
  keepCopy: KeepCopy,
): string[] {
  const removedFiles: string[] = [];
  const remove = (relPath: string, needsCopy: (bytes: Uint8Array) => boolean): void => {
    // Read again: the folder may have changed since the plan was made.
    const bytes = readPlainFileInside(targetDir, relPath);
    if (bytes === null || (needsCopy(bytes) && !keepCopy(relPath, bytes))) {
      return;
    }
    fs.unlinkSync(path.join(targetDir, ...relPath.split("/")));
    removedFiles.push(relPath);
  };
  for (const relPath of plan.retired) {
    const recorded = recordedSha256(previous, relPath, platform);
    remove(relPath, (bytes) => mayHoldUserWork(bytes, null, recorded));
  }
  for (const relPath of plan.leftoverBackups) {
    remove(relPath, () => true);
  }
  return removedFiles;
}
