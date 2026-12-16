// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { echoPath, echoText, isRecord } from "@pob4agents/core";
import { atomicWriteFile, readJsonRecord } from "./json_io.js";

/**
 * Default relative skill directories deployed by `pob2 setup` (workspace and global).
 * Kept as a single source of truth shared with `apps/cli`.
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

export const SKILL_MANAGED_MANIFEST_FILENAME = ".pob2-skill-manifest.json";
const SKILL_MANAGED_MANIFEST_SCHEMA_VERSION = 1;

export interface SkillSyncFileEntry {
  readonly relPath: string;
  readonly content: string;
}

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

export type SkillSyncSkipReason = "target_symlink" | "ancestor_symlink" | "source_repo";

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

type LstatOutcome =
  | { readonly kind: "ok"; readonly stat: fs.Stats }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly reason: string };

type TargetInspection =
  | { readonly kind: "missing" }
  | { readonly kind: "skipped"; readonly reason: SkillSyncSkipReason }
  | { readonly kind: "error"; readonly reason: string }
  | { readonly kind: "ready" };

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const singleLine = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  return echoText(singleLine.length > 0 ? singleLine : "Unknown filesystem error");
}

function lstatSafe(targetPath: string): LstatOutcome {
  try {
    return { kind: "ok", stat: fs.lstatSync(targetPath) };
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "missing" };
    }
    return { kind: "error", reason: sanitizeErrorMessage(err) };
  }
}

function normalizePathKey(filePath: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(filePath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathsEqual(a: string, b: string, platform: NodeJS.Platform): boolean {
  return normalizePathKey(a, platform) === normalizePathKey(b, platform);
}

function tryRealpath(dirPath: string): string | null {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return null;
  }
}

function hasGitAncestor(dirPath: string): boolean {
  let cur = path.resolve(dirPath);
  for (;;) {
    const gitMarker = lstatSafe(path.join(cur, ".git"));
    if (gitMarker.kind === "ok") {
      return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return false;
    }
    cur = parent;
  }
}

function isSourceRepoSkillDir(
  realTarget: string,
  sourceRealPath: string | null,
  platform: NodeJS.Platform,
): boolean {
  if (sourceRealPath !== null && pathsEqual(realTarget, sourceRealPath, platform)) {
    return true;
  }
  if (lstatSafe(path.join(realTarget, ".git")).kind === "ok") {
    return true;
  }
  const baseName = path.basename(realTarget);
  const isSkillFolder =
    platform === "win32" ? baseName.toLowerCase() === "skill" : baseName === "skill";
  if (!isSkillFolder) {
    return false;
  }
  const parentDir = path.dirname(realTarget);
  const parentBase = path.basename(parentDir);
  const looksLikePoe2Source =
    (platform === "win32" ? parentBase.toLowerCase() === "poe2" : parentBase === "poe2") ||
    lstatSafe(path.join(parentDir, "apps", "cli", "sea-assets.json")).kind === "ok" ||
    lstatSafe(path.join(parentDir, "pnpm-workspace.yaml")).kind === "ok";
  return looksLikePoe2Source && hasGitAncestor(realTarget);
}

function isSafeManagedRelPath(relPath: string): boolean {
  if (
    relPath.length === 0 ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0")
  ) {
    return false;
  }
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      return false;
    }
  }
  return true;
}

function normalizeBundleFiles(files: readonly SkillSyncFileEntry[]): readonly SkillSyncFileEntry[] {
  const out: SkillSyncFileEntry[] = [];
  const seen = new Set<string>();
  for (const entry of files) {
    const normalized = entry.relPath.replaceAll("\\", "/");
    if (!isSafeManagedRelPath(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push({ relPath: normalized, content: entry.content });
  }
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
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

function inspectCandidateTarget(
  candidate: CandidateTarget,
  sourceRealPath: string | null,
  platform: NodeJS.Platform,
): TargetInspection {
  for (let i = 0; i < candidate.relSegments.length; i += 1) {
    const partial = path.join(candidate.rootDir, ...candidate.relSegments.slice(0, i + 1));
    const check = lstatSafe(partial);
    if (check.kind === "missing") {
      return { kind: "missing" };
    }
    if (check.kind === "error") {
      return { kind: "error", reason: check.reason };
    }
    if (check.stat.isSymbolicLink()) {
      return {
        kind: "skipped",
        reason: i === candidate.relSegments.length - 1 ? "target_symlink" : "ancestor_symlink",
      };
    }
    if (!check.stat.isDirectory()) {
      return {
        kind: "error",
        reason:
          i === candidate.relSegments.length - 1
            ? "Target path is not a directory"
            : "Ancestor path is not a directory",
      };
    }
  }

  const realTarget = tryRealpath(candidate.dir);
  if (realTarget === null) {
    return { kind: "error", reason: "Could not resolve canonical target directory path" };
  }
  if (isSourceRepoSkillDir(realTarget, sourceRealPath, platform)) {
    return { kind: "skipped", reason: "source_repo" };
  }
  return { kind: "ready" };
}

function auditTargetInternalPaths(
  targetDir: string,
  bundleFiles: readonly SkillSyncFileEntry[],
): string | null {
  const manifestPath = path.join(targetDir, SKILL_MANAGED_MANIFEST_FILENAME);
  const manifestStat = lstatSafe(manifestPath);
  if (manifestStat.kind === "error") {
    return manifestStat.reason;
  }
  if (manifestStat.kind === "ok") {
    if (manifestStat.stat.isSymbolicLink()) {
      return `Refused to overwrite symbolic link inside skill directory: ${SKILL_MANAGED_MANIFEST_FILENAME}`;
    }
    if (!manifestStat.stat.isFile()) {
      return `Expected regular file inside skill directory: ${SKILL_MANAGED_MANIFEST_FILENAME}`;
    }
  }

  const checkedDirs = new Set<string>();
  for (const entry of bundleFiles) {
    const segments = entry.relPath.split("/");
    for (let i = 0; i < segments.length - 1; i += 1) {
      const relDir = segments.slice(0, i + 1).join("/");
      if (checkedDirs.has(relDir)) {
        continue;
      }
      checkedDirs.add(relDir);
      const absSubDir = path.join(targetDir, ...segments.slice(0, i + 1));
      const dirCheck = lstatSafe(absSubDir);
      if (dirCheck.kind === "error") {
        return dirCheck.reason;
      }
      if (dirCheck.kind === "ok") {
        if (dirCheck.stat.isSymbolicLink()) {
          return `Refused to follow symbolic link inside skill directory: ${echoPath(relDir)}`;
        }
        if (!dirCheck.stat.isDirectory()) {
          return `Expected directory inside skill directory: ${echoPath(relDir)}`;
        }
      }
    }

    const destPath = path.join(targetDir, ...segments);
    const fileCheck = lstatSafe(destPath);
    if (fileCheck.kind === "error") {
      return fileCheck.reason;
    }
    if (fileCheck.kind === "ok") {
      if (fileCheck.stat.isSymbolicLink()) {
        return `Refused to overwrite symbolic link inside skill directory: ${echoPath(entry.relPath)}`;
      }
      if (!fileCheck.stat.isFile()) {
        return `Expected regular file inside skill directory: ${echoPath(entry.relPath)}`;
      }
    }
  }
  return null;
}

function collectSafeStaleManagedFiles(
  targetDir: string,
  previousManaged: readonly string[],
  expectedRelSet: ReadonlySet<string>,
): readonly string[] {
  const stale: string[] = [];
  for (const relPath of previousManaged) {
    if (expectedRelSet.has(relPath)) {
      continue;
    }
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
  expectedRelSet: ReadonlySet<string>,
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
    expectedRelSet,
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

  const bundleFiles = normalizeBundleFiles(files);
  const expectedRelSet = new Set(bundleFiles.map((f) => f.relPath));
  const candidates = buildCandidates(homeDir, workspaceDir, platform);

  const refreshed: SkillSyncRefreshedEntry[] = [];
  const upToDate: SkillSyncUpToDateEntry[] = [];
  const skippedSymlinks: SkillSyncSkippedEntry[] = [];
  const errors: SkillSyncErrorEntry[] = [];

  for (const candidate of candidates) {
    try {
      const inspection = inspectCandidateTarget(candidate, sourceRealPath, platform);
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

      const outcome = syncOneTargetDir(candidate, bundleFiles, expectedRelSet);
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
        reason: sanitizeErrorMessage(err),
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
