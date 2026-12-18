// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { echoPath } from "@pob4agents/core";
import { atomicWriteFile, readJsonRecord } from "@pob4agents/platform";
import {
  auditTargetInternalPaths,
  formatSkillSyncError,
  inspectCandidateTarget,
  isSafeManagedRelPath,
  lstatSafe,
  normalizeBundleFiles,
  normalizePathKey,
  normalizeRelPathKey,
  SKILL_MANAGED_MANIFEST_FILENAME,
  type SkillSyncFileEntry,
  type SkillSyncSkipReason,
  tryRealpath,
} from "./skill_sync_guards.js";

/**
 * Default relative skill directories deployed by `pob2 setup` (workspace and global).
 * Kept as a single source of truth shared with `cli/setup.ts`.
 */
export const SKILL_SETUP_REL_DIRS: readonly (readonly string[])[] = [
  [".claude", "skills", "pob2"],
  [".dsh", "skills", "pob2"],
  [".agents", "skills", "pob2"],
] as const;

/**
 * Single source of truth for global Agent Skill directories checked when refreshing
 * already-deployed `pob2` skill copies.
 */
export const GLOBAL_SKILL_SYNC_REL_DIRS: readonly (readonly string[])[] = [
  [".agents", "skills", "pob2"],
  [".claude", "skills", "pob2"],
  [".dsh", "skills", "pob2"],
  [".pi", "agent", "skills", "pob2"],
  [".codex", "skills", "pob2"],
  [".gemini", "antigravity", "skills", "pob2"],
] as const;

const SKILL_MANAGED_MANIFEST_SCHEMA_VERSION = 1;

export interface SkillSyncRefreshedEntry {
  readonly scope: "global" | "workspace";
  readonly dir: string;
  readonly updatedFiles: readonly string[];
  readonly removedFiles: readonly string[];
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
}

export interface ResolveSkillHomeOptions {
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface SkillSyncOptions extends ResolveSkillHomeOptions {
  readonly workspaceDir?: string | undefined;
  /** Real source directory when loaded from disk (prevents self-writing source tree). */
  readonly sourceDir?: string | undefined;
}

interface CandidateTarget {
  readonly scope: "global" | "workspace";
  readonly rootDir: string;
  readonly relSegments: readonly string[];
  readonly dir: string;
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
  for (const relSegments of GLOBAL_SKILL_SYNC_REL_DIRS) {
    if (lstatSafe(path.join(homeDir, ...relSegments)).kind !== "missing") {
      return true;
    }
  }
  return false;
}

export function writeManagedSkillManifest(targetDir: string, relPaths: readonly string[]): void {
  const safeFiles = relPaths
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => isSafeManagedRelPath(p) && p.toLowerCase().endsWith(".md"))
    .sort((a, b) => a.localeCompare(b));
  const payload = {
    schemaVersion: SKILL_MANAGED_MANIFEST_SCHEMA_VERSION,
    files: [...new Set(safeFiles)],
  };
  const manifestPath = path.join(targetDir, SKILL_MANAGED_MANIFEST_FILENAME);
  atomicWriteFile(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, {
    guardRuntimePermission: false,
  });
}

function readManagedSkillManifestFiles(targetDir: string): readonly string[] {
  const manifestPath = path.join(targetDir, SKILL_MANAGED_MANIFEST_FILENAME);
  const record = readJsonRecord(manifestPath);
  if (record === null || record.schemaVersion !== SKILL_MANAGED_MANIFEST_SCHEMA_VERSION) {
    return [];
  }
  if (!Array.isArray(record.files)) {
    return [];
  }
  const out: string[] = [];
  for (const item of record.files) {
    if (
      typeof item === "string" &&
      isSafeManagedRelPath(item) &&
      item.toLowerCase().endsWith(".md")
    ) {
      out.push(item);
    }
  }
  return out;
}

function collectSafeStaleManagedFiles(
  targetDir: string,
  previousManaged: readonly string[],
  expectedRelKeySet: ReadonlySet<string>,
  platform: NodeJS.Platform,
): readonly string[] {
  const stale: string[] = [];
  const seenStaleKeys = new Set<string>();
  for (const relPath of previousManaged) {
    const key = normalizeRelPathKey(relPath, platform);
    if (expectedRelKeySet.has(key) || seenStaleKeys.has(key)) {
      continue;
    }
    seenStaleKeys.add(key);
    const segments = relPath.split("/");
    let blockedBySymlink = false;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const subStat = lstatSafe(path.join(targetDir, ...segments.slice(0, i + 1)));
      if (subStat.kind !== "ok" || subStat.stat.isSymbolicLink() || !subStat.stat.isDirectory()) {
        blockedBySymlink = true;
        break;
      }
    }
    if (blockedBySymlink) {
      continue;
    }
    const fileStat = lstatSafe(path.join(targetDir, ...segments));
    if (fileStat.kind === "ok" && !fileStat.stat.isSymbolicLink() && fileStat.stat.isFile()) {
      stale.push(relPath);
    }
  }
  stale.sort((a, b) => a.localeCompare(b));
  return stale;
}

function syncOneTargetDir(
  candidate: CandidateTarget,
  bundleFiles: readonly SkillSyncFileEntry[],
  expectedRelKeySet: ReadonlySet<string>,
  platform: NodeJS.Platform,
):
  | { readonly kind: "upToDate" }
  | { readonly kind: "refreshed"; readonly entry: SkillSyncRefreshedEntry }
  | { readonly kind: "error"; readonly reason: string } {
  const auditError = auditTargetInternalPaths(candidate.dir, bundleFiles);
  if (auditError !== null) {
    return { kind: "error", reason: auditError };
  }

  const previousManaged = readManagedSkillManifestFiles(candidate.dir);
  const staleToRemove = collectSafeStaleManagedFiles(
    candidate.dir,
    previousManaged,
    expectedRelKeySet,
    platform,
  );
  const filesToWrite: SkillSyncFileEntry[] = [];

  for (const entry of bundleFiles) {
    const destPath = path.join(candidate.dir, ...entry.relPath.split("/"));
    const check = lstatSafe(destPath);
    if (check.kind === "missing") {
      filesToWrite.push(entry);
      continue;
    }
    if (check.kind === "error") {
      return { kind: "error", reason: check.reason };
    }
    if (check.stat.isSymbolicLink() || !check.stat.isFile()) {
      return {
        kind: "error",
        reason: `Refused to overwrite non-regular file inside skill directory: ${echoPath(entry.relPath)}`,
      };
    }
    const existing = fs.readFileSync(destPath, "utf8");
    if (existing !== entry.content) {
      filesToWrite.push(entry);
    }
  }

  if (filesToWrite.length === 0 && staleToRemove.length === 0) {
    return { kind: "upToDate" };
  }

  const updatedFiles: string[] = [];
  for (const entry of filesToWrite) {
    const destPath = path.join(candidate.dir, ...entry.relPath.split("/"));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    atomicWriteFile(destPath, entry.content, { guardRuntimePermission: false });
    updatedFiles.push(entry.relPath);
  }

  const removedFiles: string[] = [];
  for (const staleRel of staleToRemove) {
    const stalePath = path.join(candidate.dir, ...staleRel.split("/"));
    const recheck = lstatSafe(stalePath);
    if (recheck.kind === "ok" && !recheck.stat.isSymbolicLink() && recheck.stat.isFile()) {
      fs.unlinkSync(stalePath);
      removedFiles.push(staleRel);
    }
  }

  writeManagedSkillManifest(
    candidate.dir,
    bundleFiles.map((f) => f.relPath),
  );

  return {
    kind: "refreshed",
    entry: {
      scope: candidate.scope,
      dir: candidate.dir,
      updatedFiles,
      removedFiles,
    },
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
    relSegments: readonly string[],
  ): void => {
    const dir = path.join(rootDir, ...relSegments);
    const key = normalizePathKey(dir, platform);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    candidates.push({ scope, rootDir, relSegments, dir });
  };

  for (const relSegments of GLOBAL_SKILL_SYNC_REL_DIRS) {
    pushCandidate("global", homeDir, relSegments);
  }
  if (workspaceDir !== null) {
    for (const relSegments of SKILL_SETUP_REL_DIRS) {
      pushCandidate("workspace", workspaceDir, relSegments);
    }
  }
  return candidates;
}

/**
 * Refresh ONLY already-existing deployed `pob2` skill directories using the provided bundle.
 * Never creates missing agent directories; strictly skips symlinks, Windows Junctions,
 * ancestor symlinks, and source-repository skill trees.
 */
export function syncDeployedSkills(
  files: readonly SkillSyncFileEntry[],
  options: SkillSyncOptions = {},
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
  const expectedRelKeySet = new Set(
    bundleFiles.map((f) => normalizeRelPathKey(f.relPath, platform)),
  );
  const candidates = buildCandidates(homeDir, workspaceDir, platform);

  const refreshed: SkillSyncRefreshedEntry[] = [];
  const upToDate: SkillSyncUpToDateEntry[] = [];
  const skippedSymlinks: SkillSyncSkippedEntry[] = [];
  const errors: SkillSyncErrorEntry[] = [];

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

      const outcome = syncOneTargetDir(candidate, bundleFiles, expectedRelKeySet, platform);
      if (outcome.kind === "upToDate") {
        upToDate.push({ scope: candidate.scope, dir: candidate.dir });
      } else if (outcome.kind === "refreshed") {
        refreshed.push(outcome.entry);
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
  };
}
