// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile } from "@pob4agents/platform";

/** In the runtime dir: the CLI version whose startup check last ran to the end without errors. */
export const SKILL_SYNCED_VERSION_FILENAME = "skill_synced_version.txt";

function stampPath(runtimeDir: string): string {
  return path.join(runtimeDir, SKILL_SYNCED_VERSION_FILENAME);
}

/** `null` when missing or unreadable: then the check runs. */
export function readSkillSyncedVersion(runtimeDir: string): string | null {
  try {
    return fs.readFileSync(stampPath(runtimeDir), "utf8").trim();
  } catch {
    return null;
  }
}

/** Whether it was saved: a runtime dir that cannot keep it costs a scan on every run, as before. */
export function writeSkillSyncedVersion(runtimeDir: string, version: string): boolean {
  try {
    atomicWriteFile(stampPath(runtimeDir), `${version}\n`, { guardRuntimePermission: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Called when `pob2 setup` or `pob2 update` wrote skill files: the next startup, of any version,
 * checks the copies again. Best effort, like the write.
 */
export function clearSkillSyncedVersion(runtimeDir: string): void {
  try {
    fs.rmSync(stampPath(runtimeDir), { force: true });
  } catch {
    // A stamp it cannot remove only delays the next check to the next version.
  }
}
