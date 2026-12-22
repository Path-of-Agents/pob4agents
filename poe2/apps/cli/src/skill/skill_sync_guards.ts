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

const MAX_FRONTMATTER_KEY_CHARS = 64;

function isFrontmatterKeyStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isFrontmatterKeyBody(code: number): boolean {
  return (
    isFrontmatterKeyStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 46 // .
  );
}

function parseFrontmatterMappingLine(
  line: string,
): { readonly key: string; readonly value: string } | null {
  if (line.length === 0 || !isFrontmatterKeyStart(line.charCodeAt(0))) {
    return null;
  }
  let i = 1;
  while (i < line.length && isFrontmatterKeyBody(line.charCodeAt(i))) {
    i += 1;
  }
  const key = line.slice(0, i);
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    i += 1;
  }
  if (i >= line.length || line[i] !== ":") {
    return null;
  }
  return { key, value: line.slice(i + 1).trim() };
}

function isTrailingSpaceOrComment(value: string, startIdx: number): boolean {
  if (startIdx >= value.length) {
    return true;
  }
  let i = startIdx;
  while (i < value.length && (value[i] === " " || value[i] === "\t")) {
    i += 1;
  }
  if (i >= value.length) {
    return true;
  }
  return i > startIdx && value[i] === "#";
}

interface FrontmatterQuoteScan {
  readonly ok: boolean;
  readonly endIdx: number;
}

function scanFrontmatterDoubleQuoted(
  lines: readonly string[],
  startIdx: number,
  endExclusive: number,
  firstLineValue: string,
): FrontmatterQuoteScan {
  let lineIdx = startIdx;
  let text = firstLineValue;
  let pos = 1;
  while (lineIdx < endExclusive) {
    let escaped = false;
    for (let i = pos; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        return { ok: isTrailingSpaceOrComment(text, i + 1), endIdx: lineIdx };
      }
    }
    lineIdx += 1;
    if (lineIdx >= endExclusive) {
      break;
    }
    text = (lines[lineIdx] ?? "").trimEnd();
    pos = 0;
  }
  return { ok: false, endIdx: endExclusive - 1 };
}

function scanFrontmatterSingleQuoted(
  lines: readonly string[],
  startIdx: number,
  endExclusive: number,
  firstLineValue: string,
): FrontmatterQuoteScan {
  let lineIdx = startIdx;
  let text = firstLineValue;
  let pos = 1;
  while (lineIdx < endExclusive) {
    let i = pos;
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") {
          i += 2;
          continue;
        }
        return { ok: isTrailingSpaceOrComment(text, i + 1), endIdx: lineIdx };
      }
      i += 1;
    }
    lineIdx += 1;
    if (lineIdx >= endExclusive) {
      break;
    }
    text = (lines[lineIdx] ?? "").trimEnd();
    pos = 0;
  }
  return { ok: false, endIdx: endExclusive - 1 };
}

function stripPlainInlineComment(value: string): string {
  for (let i = 1; i < value.length; i += 1) {
    if (value[i] === "#" && (value[i - 1] === " " || value[i - 1] === "\t")) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function boundFrontmatterKey(key: string): string {
  return key.length <= MAX_FRONTMATTER_KEY_CHARS
    ? key
    : `${key.slice(0, MAX_FRONTMATTER_KEY_CHARS - 3)}...`;
}

/**
 * Describe why a SKILL.md YAML frontmatter cannot be parsed by host skill loaders, or null.
 *
 * Mirrored in `tools/arch-lint/src/rules_skill.ts`, which intentionally stays zero-workspace-dep
 * under `TOOL_DAG_ALLOWLIST`.
 */
function describeFrontmatterProblem(content: string): string | null {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const lines = normalized.replaceAll("\r\n", "\n").split("\n");
  if ((lines[0] ?? "").trim() !== "---") {
    return null;
  }
  const endIdx = lines.findIndex((ln, idx) => idx > 0 && ln.trim() === "---");
  if (endIdx <= 0) {
    return "Refused to deploy a skill whose YAML frontmatter is missing a closing '---' delimiter.";
  }

  for (let idx = 1; idx < endIdx; idx += 1) {
    const line = (lines[idx] ?? "").trimEnd();
    const trimmed = line.trimStart();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const parsed = parseFrontmatterMappingLine(line);
    if (parsed === null || parsed.value.length === 0) {
      continue;
    }
    const safeKey = boundFrontmatterKey(parsed.key);
    const value = parsed.value;
    const head = value[0] ?? "";
    if (head === '"' || head === "'") {
      const scan =
        head === '"'
          ? scanFrontmatterDoubleQuoted(lines, idx, endIdx, value)
          : scanFrontmatterSingleQuoted(lines, idx, endIdx, value);
      if (!scan.ok) {
        return `Refused to deploy a skill whose YAML frontmatter has an unbalanced ${head} quote on '${safeKey}'.`;
      }
      idx = scan.endIdx;
      continue;
    }
    if (
      head === "#" ||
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
    const plain = stripPlainInlineComment(value);
    if (plain.includes(": ") || plain.includes(":\t") || plain.endsWith(":")) {
      return `Refused to deploy a skill whose YAML frontmatter '${safeKey}' is an unquoted scalar containing ': ' or ending with ':'; the host would drop the skill file.`;
    }
  }
  return null;
}

/**
 * Find a bundled SKILL.md whose YAML frontmatter would fail host parsing, or null when deployable.
 */
export function findUnparseableSkillFrontmatter(
  bundleFiles: readonly SkillSyncFileEntry[],
): string | null {
  for (const entry of bundleFiles) {
    const segments = entry.relPath.replaceAll("\\", "/").split("/");
    const base = (segments[segments.length - 1] ?? "").toLowerCase();
    if (base !== "skill.md") {
      continue;
    }
    const reason = describeFrontmatterProblem(entry.content);
    if (reason !== null) {
      return reason;
    }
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
