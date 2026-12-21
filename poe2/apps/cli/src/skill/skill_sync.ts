// SPDX-License-Identifier: GPL-3.0-only

import os from "node:os";
import path from "node:path";
import { echoPath } from "@pob4agents/core";
import { createSkillBackupSink, type SkillBackupSink } from "./skill_backup.js";
import { hasCleanupWork } from "./skill_cleanup.js";
import {
  AGENT_SKILL_DIRS,
  type AgentSkillDir,
  SETUP_SKILL_DIRS,
  skillBackupFolderId,
} from "./skill_dirs.js";
import {
  applySkillFolderUpdate,
  planSkillFolderUpdate,
  recordMissingHashes,
} from "./skill_folder_update.js";
import {
  auditTargetInternalPaths,
  findUnparseableSkillFrontmatter,
  formatSkillSyncError,
  inspectCandidateTarget,
  lstatSafe,
  normalizeBundleFiles,
  normalizePathKey,
  type SkillSyncFileEntry,
  type SkillSyncSkipReason,
  tryRealpath,
} from "./skill_sync_guards.js";

export interface SkillSyncRefreshedEntry {
  readonly scope: "global" | "workspace";
  readonly dir: string;
  readonly updatedFiles: readonly string[];
  readonly removedFiles: readonly string[];
  /** Present when a replaced or removed file was copied to the backup folder first. */
  readonly backedUpFiles?: readonly string[];
  /** Present when a file that may hold the user's work stayed: no copy of it could be made. */
  readonly keptFiles?: readonly string[];
}

/** The backups folder a refresh could not write, so files were kept as they were. */
export interface SkillBackupFailure {
  readonly dir: string;
  readonly reason: string;
}

export interface SkillSyncUpToDateEntry {
  readonly scope: "global" | "workspace";
  readonly dir: string;
}

export interface SkillSyncSkippedEntry {
  readonly scope: "global" | "workspace";
  readonly dir: string;
  readonly reason: SkillSyncSkipReason;
}

export interface SkillSyncErrorEntry {
  readonly scope: "global" | "workspace";
  readonly dir: string;
  readonly reason: string;
}

export interface SkillSyncResult {
  readonly ok: boolean;
  readonly homeDir: string;
  readonly workspaceDir: string | null;
  readonly refreshed: readonly SkillSyncRefreshedEntry[];
  readonly upToDate: readonly SkillSyncUpToDateEntry[];
  readonly skippedSymlinks: readonly SkillSyncSkippedEntry[];
  readonly errors: readonly SkillSyncErrorEntry[];
  /** Present when some copy could not be made; the files it was for are each entry's `keptFiles`. */
  readonly backupFailure?: SkillBackupFailure;
}

export interface ResolveSkillHomeOptions {
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface SkillSyncOptions extends ResolveSkillHomeOptions {
  /** Holds `backups/skills/`, where a file that may hold the user's work is copied first. */
  readonly runtimeDir: string;
  readonly workspaceDir?: string | undefined;
  /** Real source directory when loaded from disk (prevents self-writing source tree). */
  readonly sourceDir?: string | undefined;
  /** Invoked once right before the first skill file write or cleanup mutation. */
  readonly onBeforeMutate?: (() => void) | undefined;
}

interface CandidateTarget {
  readonly scope: "global" | "workspace";
  readonly rootDir: string;
  readonly relSegments: readonly string[];
  readonly dir: string;
  readonly folderId: string;
}

export function resolveSkillHomeDir(options: ResolveSkillHomeOptions = {}): string {
  if (options.homeDir !== undefined && options.homeDir.trim().length > 0) {
    return path.resolve(options.homeDir.trim());
  }
  const env = options.env ?? process.env;
  const plat = options.platform ?? process.platform;
  const envHome =
    plat === "win32"
      ? (env.USERPROFILE ?? "").trim() || (env.HOME ?? "").trim()
      : (env.HOME ?? "").trim() || (env.USERPROFILE ?? "").trim();
  if (envHome.length > 0) {
    return path.resolve(envHome);
  }
  return path.resolve(os.homedir());
}

/**
 * Fast read-only probe checking whether any global Agent Skill directory candidate
 * exists or cannot be inspected (avoids loading bundled assets when no global skills exist).
 */
export function hasGlobalSkillSyncCandidate(options: ResolveSkillHomeOptions = {}): boolean {
  const homeDir = resolveSkillHomeDir(options);
  for (const { relSegments } of AGENT_SKILL_DIRS) {
    if (lstatSafe(path.join(homeDir, ...relSegments)).kind !== "missing") {
      return true;
    }
  }
  return false;
}

function syncOneTargetDir(
  candidate: CandidateTarget,
  bundleFiles: readonly SkillSyncFileEntry[],
  platform: NodeJS.Platform,
  sink: SkillBackupSink,
  onBeforeMutate?: () => void,
):
  | { readonly kind: "upToDate" }
  | {
      readonly kind: "refreshed";
      readonly entry: SkillSyncRefreshedEntry;
      readonly backupError: unknown;
    }
  | { readonly kind: "error"; readonly reason: string } {
  const frontmatterError = findUnparseableSkillFrontmatter(bundleFiles);
  if (frontmatterError !== null) {
    return { kind: "error", reason: frontmatterError };
  }
  const auditError = auditTargetInternalPaths(candidate.dir, bundleFiles);
  if (auditError !== null) {
    return { kind: "error", reason: auditError };
  }
  for (const entry of bundleFiles) {
    const check = lstatSafe(path.join(candidate.dir, ...entry.relPath.split("/")));
    if (check.kind === "error") {
      return { kind: "error", reason: check.reason };
    }
    if (check.kind === "ok" && (check.stat.isSymbolicLink() || !check.stat.isFile())) {
      return {
        kind: "error",
        reason: `Refused to overwrite non-regular file inside skill directory: ${echoPath(entry.relPath)}`,
      };
    }
  }

  const plan = planSkillFolderUpdate(candidate, bundleFiles, platform, false);
  if (plan.writes.length === 0 && !hasCleanupWork(plan.cleanup)) {
    recordMissingHashes(plan, platform);
    return { kind: "upToDate" };
  }
  onBeforeMutate?.();
  const update = applySkillFolderUpdate(plan, platform, sink);
  return {
    kind: "refreshed",
    entry: {
      scope: candidate.scope,
      dir: candidate.dir,
      updatedFiles: update.written,
      removedFiles: update.removed,
      ...(update.backedUp.length > 0 ? { backedUpFiles: update.backedUp } : {}),
      ...(update.kept.length > 0 ? { keptFiles: update.kept } : {}),
    },
    backupError: update.backupFailure?.error,
  };
}

function buildCandidates(
  homeDir: string,
  workspaceDir: string | null,
  platform: NodeJS.Platform,
): readonly CandidateTarget[] {
  const candidates: CandidateTarget[] = [];
  const seen = new Set<string>();

  const pushCandidate = (
    scope: "global" | "workspace",
    rootDir: string,
    skillDir: AgentSkillDir,
  ): void => {
    const dir = path.join(rootDir, ...skillDir.relSegments);
    const key = normalizePathKey(dir, platform);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    candidates.push({
      scope,
      rootDir,
      relSegments: skillDir.relSegments,
      dir,
      folderId: skillBackupFolderId(scope, skillDir),
    });
  };

  for (const skillDir of AGENT_SKILL_DIRS) {
    pushCandidate("global", homeDir, skillDir);
  }
  if (workspaceDir !== null) {
    for (const skillDir of SETUP_SKILL_DIRS) {
      pushCandidate("workspace", workspaceDir, skillDir);
    }
  }
  return candidates;
}

/**
 * Refresh ONLY already-existing deployed `pob2` skill directories using the provided bundle.
 * Never creates missing agent directories; strictly skips symlinks, Windows Junctions,
 * ancestor symlinks, and source-repository skill trees. In a folder with a pob2 manifest it
 * also takes out what pob2 left there itself: files the skill no longer ships and the `.bak`
 * copies older releases kept beside managed files. A file that may hold the user's work is
 * copied to the backups folder first; when that cannot be done, it stays and is listed, and the
 * rest of the refresh goes on.
 */
export function syncDeployedSkills(
  files: readonly SkillSyncFileEntry[],
  options: SkillSyncOptions,
): SkillSyncResult {
  const platform = options.platform ?? process.platform;
  const homeDir = resolveSkillHomeDir(options);
  const workspaceDir =
    options.workspaceDir !== undefined && options.workspaceDir.trim().length > 0
      ? path.resolve(options.workspaceDir.trim())
      : null;
  const sourceRealPath =
    options.sourceDir !== undefined && options.sourceDir.trim().length > 0
      ? tryRealpath(path.resolve(options.sourceDir.trim()))
      : null;

  const bundleFiles = normalizeBundleFiles(files, platform);
  const candidates = buildCandidates(homeDir, workspaceDir, platform);
  const sink = createSkillBackupSink(options.runtimeDir);

  const refreshed: SkillSyncRefreshedEntry[] = [];
  const upToDate: SkillSyncUpToDateEntry[] = [];
  const skippedSymlinks: SkillSyncSkippedEntry[] = [];
  const errors: SkillSyncErrorEntry[] = [];
  const backupErrors: unknown[] = [];
  let notifiedMutation = false;
  const notifyBeforeMutate = (): void => {
    if (notifiedMutation) {
      return;
    }
    notifiedMutation = true;
    options.onBeforeMutate?.();
  };

  for (const candidate of candidates) {
    try {
      const inspection = inspectCandidateTarget(
        candidate.rootDir,
        candidate.relSegments,
        candidate.dir,
        sourceRealPath,
        platform,
      );
      if (inspection.kind === "missing") {
        continue;
      }
      if (inspection.kind === "skipped") {
        skippedSymlinks.push({
          scope: candidate.scope,
          dir: candidate.dir,
          reason: inspection.reason,
        });
        continue;
      }
      if (inspection.kind === "error") {
        errors.push({
          scope: candidate.scope,
          dir: candidate.dir,
          reason: inspection.reason,
        });
        continue;
      }

      const outcome = syncOneTargetDir(candidate, bundleFiles, platform, sink, notifyBeforeMutate);
      if (outcome.kind === "upToDate") {
        upToDate.push({ scope: candidate.scope, dir: candidate.dir });
      } else if (outcome.kind === "refreshed") {
        refreshed.push(outcome.entry);
        if (outcome.entry.keptFiles !== undefined) {
          backupErrors.push(outcome.backupError);
        }
      } else {
        errors.push({ scope: candidate.scope, dir: candidate.dir, reason: outcome.reason });
      }
    } catch (err) {
      errors.push({
        scope: candidate.scope,
        dir: candidate.dir,
        reason: formatSkillSyncError(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    homeDir,
    workspaceDir,
    refreshed,
    upToDate,
    skippedSymlinks,
    errors,
    ...(backupErrors.length > 0
      ? { backupFailure: { dir: sink.root, reason: formatSkillSyncError(backupErrors[0]) } }
      : {}),
  };
}
