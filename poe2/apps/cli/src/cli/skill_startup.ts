// SPDX-License-Identifier: GPL-3.0-only
import { echoPath, isTruthyEnv, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  hasGlobalSkillSyncCandidate,
  type SkillSyncErrorEntry,
  type SkillSyncRefreshedEntry,
} from "../skill/skill_sync.js";
import { readSkillSyncedVersion, writeSkillSyncedVersion } from "../skill/skill_sync_stamp.js";
import {
  clearSkillReadinessStamps,
  formatBackupFailureWarning,
  refreshDeployedSkills,
  type SkillRefreshCommandPayload,
} from "./setup.js";
import type { GlobalCliFlags } from "./types.js";

export interface StartupSkillSyncOptions {
  readonly runtimeDir: string;
  /** The running CLI's version; the check runs once for each. */
  readonly version: string;
  readonly homeDir?: string | undefined;
  readonly sourceDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export function shouldRunStartupSkillSync(
  _parsedCommand: string | undefined,
  _effectiveCommand: string,
  _flags: GlobalCliFlags,
  _argv: readonly string[],
  _exitCode: number,
): boolean {
  // Read-only and general CLI commands never implicitly write/overwrite global
  // `~/.agents|~/.claude|~/.codex/skills`; only explicit `pob2 setup` / `pob2 update` sync skills.
  return false;
}

function formatStartupSkillSyncNotice(
  refreshed: readonly SkillSyncRefreshedEntry[],
  errors: readonly SkillSyncErrorEntry[],
): string | null {
  if (refreshed.length === 0 && errors.length === 0) {
    return null;
  }
  if (errors.length === 0) {
    const first = refreshed[0];
    if (refreshed.length === 1 && first !== undefined) {
      return `[pob2] Auto-refreshed global agent skill: ${echoPath(first.dir)}`;
    }
    return `[pob2] Auto-refreshed ${refreshed.length} global agent skills.`;
  }
  if (refreshed.length === 0) {
    const firstErr = errors[0];
    const target =
      errors.length === 1 && firstErr !== undefined
        ? echoPath(firstErr.dir)
        : `${errors.length} targets`;
    return `[pob2] Could not auto-refresh global agent skill (${target}); run \`pob2 setup --global\` to update.`;
  }
  return `[pob2] Auto-refreshed ${refreshed.length} global agent skill(s), ${errors.length} failed; run \`pob2 setup --global\` to update.`;
}

/**
 * The refresh line, then at most one warning for files a backup could not be made of. Like the
 * changelog notice, the warning needs the run's record saved (`recorded`): a runtime dir that
 * cannot keep the record would print it on every run.
 */
function formatStartupNotice(res: SkillRefreshCommandPayload, recorded: boolean): string | null {
  const changed = res.refreshed.filter(
    (entry) => entry.updatedFiles.length > 0 || entry.removedFiles.length > 0,
  );
  const lines = [formatStartupSkillSyncNotice(changed, res.errors)];
  if (res.backupFailure !== undefined && recorded) {
    lines.push(`[pob2] ${formatBackupFailureWarning(res)}`);
  }
  const said = lines.filter((line) => line !== null);
  return said.length > 0 ? said.join("\n") : null;
}

/**
 * Best-effort startup drift check and safe refresh for already-installed global agent skills.
 * Reuses the `skill/` sync guards: never creates missing dirs, never touches workspace
 * dirs, writes no skill file when up to date, and degrades gracefully on read-only/permission
 * errors. Runs once per CLI version: a check that ends without errors records the version.
 */
export function consumeStartupSkillSyncNotice(options: StartupSkillSyncOptions): string | null {
  const env = options.env ?? process.env;
  if (isTruthyEnv(env[POB2_ENV_KEYS.NO_SKILL_SYNC])) {
    return null;
  }
  // The bundle changes only with the CLI: once this version has brought the copies up to date,
  // later runs skip reading every file of every folder (#359). A hand edit waits for the next
  // version, `pob2 update` or `pob2 setup`, which do not look at the stamp.
  const normalizedVersion = options.version.trim();
  if (readSkillSyncedVersion(options.runtimeDir) === normalizedVersion) {
    return null;
  }
  try {
    if (
      !hasGlobalSkillSyncCandidate({
        homeDir: options.homeDir,
        env,
        platform: options.platform,
      })
    ) {
      writeSkillSyncedVersion(options.runtimeDir, normalizedVersion);
      return null;
    }
    const res = refreshDeployedSkills({
      runtimeDir: options.runtimeDir,
      homeDir: options.homeDir,
      sourceDir: options.sourceDir,
      cwd: options.cwd,
      env,
      platform: options.platform,
      onBeforeMutate: () => {
        clearSkillReadinessStamps(options.runtimeDir);
      },
    });
    const recorded = res.ok && writeSkillSyncedVersion(options.runtimeDir, normalizedVersion);
    return formatStartupNotice(res, recorded);
  } catch {
    return "[pob2] Could not auto-refresh global agent skill; run `pob2 setup --global` to update.";
  }
}
