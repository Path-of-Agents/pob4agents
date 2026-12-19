// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@pob4agents/core";
import {
  atomicWriteFile,
  createRuntimeDirPermissionError,
  isPermissionError,
} from "@pob4agents/platform";

/**
 * Keeps a copy of a skill file pob2 replaces or removes while it may hold the user's work, at
 * `<runtimeDir>/backups/skills/<UTC time>/<folder id>/<path>`: never inside a live skill folder,
 * where an agent would load the copy as part of the skill.
 */
export interface SkillBackupSink {
  /** `<runtimeDir>/backups/skills`, which a warning names when no copy can be made there. */
  readonly root: string;
  /** Makes this run's folder now, so that setup fails before its first write when it cannot. */
  prepare(): void;
  /** Saves `bytes`, the content of `relPath` in the folder `folderId`; returns the copy's path. */
  save(folderId: string, relPath: string, bytes: Uint8Array): string;
}

export function skillBackupRoot(runtimeDir: string): string {
  return path.join(runtimeDir, "backups", "skills");
}

/** `20261219T140502123Z`: sorts by time and is a valid folder name on every platform. */
export function formatBackupStamp(date: Date): string {
  return date.toISOString().replaceAll(/[-:.]/g, "");
}

const MAX_STAMP_ATTEMPTS = 100;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function makeRunDir(root: string, date: Date): string {
  fs.mkdirSync(root, { recursive: true });
  const stamp = formatBackupStamp(date);
  for (let attempt = 1; attempt <= MAX_STAMP_ATTEMPTS; attempt += 1) {
    const candidate = path.join(root, attempt === 1 ? stamp : `${stamp}-${attempt}`);
    try {
      // Not recursive: an existing folder belongs to another run in the same millisecond.
      fs.mkdirSync(candidate);
      return candidate;
    } catch (err) {
      if (!(isRecord(err) && err.code === "EEXIST")) {
        throw err;
      }
    }
  }
  throw new Error(`No free skill backup folder for ${stamp} in ${root}`);
}

/**
 * The run's folder is made on the first save, so a run that keeps nothing leaves nothing. A
 * runtime dir that refuses it gives `POE2-RUNTIME-DIR-PERMISSION`, naming the backups folder,
 * and the run does not try again.
 */
export function createSkillBackupSink(
  runtimeDir: string,
  now: () => Date = () => new Date(),
): SkillBackupSink {
  const root = skillBackupRoot(runtimeDir);
  const state: { dir: string | null; failure: Error | null } = { dir: null, failure: null };
  const claimRunDir = (): string => {
    if (state.dir !== null) {
      return state.dir;
    }
    if (state.failure !== null) {
      throw state.failure;
    }
    try {
      state.dir = makeRunDir(root, now());
      return state.dir;
    } catch (err) {
      state.failure = isPermissionError(err)
        ? createRuntimeDirPermissionError(root, err)
        : new Error(`Cannot create the skill backups folder '${root}': ${errorText(err)}`, {
            cause: err,
          });
      throw state.failure;
    }
  };
  return {
    root,
    prepare() {
      claimRunDir();
    },
    save(folderId, relPath, bytes) {
      const dest = path.join(claimRunDir(), folderId, ...relPath.split("/"));
      atomicWriteFile(dest, bytes);
      return dest;
    },
  };
}
