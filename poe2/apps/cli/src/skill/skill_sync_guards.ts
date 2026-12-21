// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  boundLongTokens,
  countCodepoints,
  EXIT_CODES,
  echoPath,
  isRecord,
  sliceCodepoints,
} from "@pob4agents/core";

export const SKILL_MANAGED_MANIFEST_FILENAME = ".pob2-skill-manifest.json";
const MAX_SYNC_ERROR_CODEPOINTS = 260;

export interface SkillSyncFileEntry {
  readonly relPath: string;
  readonly content: string;
}

export type SkillSyncSkipReason = "target_symlink" | "ancestor_symlink" | "source_repo";

export type LstatOutcome =
  | { readonly kind: "ok"; readonly stat: fs.Stats }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly reason: string };

export type TargetInspection =
  | { readonly kind: "missing" }
  | { readonly kind: "skipped"; readonly reason: SkillSyncSkipReason }
  | { readonly kind: "error"; readonly reason: string }
  | { readonly kind: "ready" };

/**
 * Format an error for skill-sync warnings/errors: fold line breaks to spaces, bound any
 * pathological unbroken tokens, and cap total length without collapsing normal >120-char errors.
 */
export function formatSkillSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const singleLine = boundLongTokens(raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim());
  if (singleLine.length === 0) {
    return "Unknown filesystem error";
  }
  if (countCodepoints(singleLine) <= MAX_SYNC_ERROR_CODEPOINTS) {
    return singleLine;
  }
  return `${sliceCodepoints(singleLine, MAX_SYNC_ERROR_CODEPOINTS - 3)}...`;
}

export function lstatSafe(targetPath: string): LstatOutcome {
  try {
    return { kind: "ok", stat: fs.lstatSync(targetPath) };
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "missing" };
    }
    return { kind: "error", reason: formatSkillSyncError(err) };
  }
}

export function isCaseInsensitivePlatform(platform: NodeJS.Platform): boolean {
  return platform === "win32" || platform === "darwin";
}

export function normalizeRelPathKey(relPath: string, platform: NodeJS.Platform): string {
  return isCaseInsensitivePlatform(platform) ? relPath.toLowerCase() : relPath;
}

export function normalizePathKey(filePath: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(filePath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathsEqual(a: string, b: string, platform: NodeJS.Platform): boolean {
  return normalizePathKey(a, platform) === normalizePathKey(b, platform);
}

export function tryRealpath(dirPath: string): string | null {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return null;
  }
}

function hasGitAncestor(dirPath: string): boolean {
  let cur = path.resolve(dirPath);
  for (;;) {
    if (lstatSafe(path.join(cur, ".git")).kind === "ok") {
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

export function isSafeManagedRelPath(relPath: string): boolean {
  if (
    relPath.length === 0 ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0")
  ) {
    return false;
  }
  for (const seg of relPath.split("/")) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      return false;
    }
  }
  return true;
}

export function normalizeBundleFiles(
  files: readonly SkillSyncFileEntry[],
  platform: NodeJS.Platform,
): readonly SkillSyncFileEntry[] {
  const out: SkillSyncFileEntry[] = [];
  const seen = new Set<string>();
  for (const entry of files) {
    const normalized = entry.relPath.replaceAll("\\", "/");
    const key = normalizeRelPathKey(normalized, platform);
    if (!isSafeManagedRelPath(normalized) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push({ relPath: normalized, content: entry.content });
  }
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

const FRONTMATTER_KEY_VALUE_RE = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*(.*)$/;

/**
 * Describe why a SKILL.md frontmatter cannot be parsed as YAML, or null.
 *
 * A plain (unquoted) block-mapping scalar must not contain `": "`. YAML reads
 * that colon as a nested mapping key and rejects the document. Hosts parse the
 * frontmatter before registering the skill and drop the file on a parse error,
 * so deploying such a skill removes it from the host with no host-side error.
 */
function describeFrontmatterProblem(content: string): string | null {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const first = (lines[0] ?? "").trim();
  if (first !== "---") return null;
  const endIdx = lines.findIndex((ln, idx) => idx > 0 && ln.trim() === "---");
  if (endIdx <= 0) return null;

  for (let idx = 1; idx < endIdx; idx += 1) {
    const line = (lines[idx] ?? "").replace(/\s+$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const match = FRONTMATTER_KEY_VALUE_RE.exec(line);
    if (match === null) continue;
    const key = match[1] ?? "";
    const value = (match[2] ?? "").trim();
    if (value === "") continue;
    const head = value[0] ?? "";
    if (head === '"' || head === "'") {
      if (value.length < 2 || !value.endsWith(head)) {
        return `Refused to deploy a skill whose YAML frontmatter has an unbalanced quote on '${key}'.`;
      }
      continue;
    }
    if (
      head === "[" ||
      head === "{" ||
      head === "|" ||
      head === ">" ||
      head === "&" ||
      head === "*" ||
      head === "!"
    ) {
      continue;
    }
    const plain = value.split(" #")[0] ?? "";
    if (plain.includes(": ") || plain.endsWith(":")) {
      return `Refused to deploy a skill whose YAML frontmatter '${key}' is an unquoted scalar containing ': '; the host would drop the skill file.`;
    }
  }
  return null;
}

/**
 * Find a bundled SKILL.md whose frontmatter the host could not parse.
 *
 * @returns a refusal reason, or null when every bundled SKILL.md is deployable.
 */
export function findUnparseableSkillFrontmatter(
  bundleFiles: readonly SkillSyncFileEntry[],
): string | null {
  for (const entry of bundleFiles) {
    const segments = entry.relPath.split("/");
    const base = (segments[segments.length - 1] ?? "").toLowerCase();
    if (base !== "skill.md") continue;
    const reason = describeFrontmatterProblem(entry.content);
    if (reason !== null) return reason;
  }
  return null;
}

export function inspectCandidateTarget(
  rootDir: string,
  relSegments: readonly string[],
  dir: string,
  sourceRealPath: string | null,
  platform: NodeJS.Platform,
): TargetInspection {
  for (let i = 0; i < relSegments.length; i += 1) {
    const partial = path.join(rootDir, ...relSegments.slice(0, i + 1));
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
        reason: i === relSegments.length - 1 ? "target_symlink" : "ancestor_symlink",
      };
    }
    if (!check.stat.isDirectory()) {
      return {
        kind: "error",
        reason:
          i === relSegments.length - 1
            ? "Target path is not a directory"
            : "Ancestor path is not a directory",
      };
    }
  }

  const realTarget = tryRealpath(dir);
  if (realTarget === null) {
    return { kind: "error", reason: "Could not resolve canonical target directory path" };
  }
  if (isSourceRepoSkillDir(realTarget, sourceRealPath, platform)) {
    return { kind: "skipped", reason: "source_repo" };
  }
  return { kind: "ready" };
}

export function auditTargetInternalPaths(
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
      const dirCheck = lstatSafe(path.join(targetDir, ...segments.slice(0, i + 1)));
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

    const fileCheck = lstatSafe(path.join(targetDir, ...segments));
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

function lstatIfExists(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw err;
  }
}

/**
 * Guard explicit `pob2 setup` deployment targets against symlinked target/ancestor directories
 * or symlinked files/manifest inside an existing skill folder.
 */
export function assertSafeSkillDeployTarget(
  rootDir: string,
  relSegments: readonly string[],
  files: readonly SkillSyncFileEntry[],
  platform: NodeJS.Platform = process.platform,
): void {
  const targetDir = path.join(rootDir, ...relSegments);
  for (let i = 0; i < relSegments.length; i += 1) {
    const partial = path.join(rootDir, ...relSegments.slice(0, i + 1));
    const stat = lstatIfExists(partial);
    if (stat === null) {
      return;
    }
    if (stat.isSymbolicLink()) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Refused to deploy skills through symbolic link: ${echoPath(partial)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (!stat.isDirectory()) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Refused to deploy skills into non-directory path: ${echoPath(partial)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  const bundleFiles = normalizeBundleFiles(files, platform);
  const internalErr = auditTargetInternalPaths(targetDir, bundleFiles);
  if (internalErr !== null) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", internalErr, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
}
