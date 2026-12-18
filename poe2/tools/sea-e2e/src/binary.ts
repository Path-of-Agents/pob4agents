// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Names the `pob2` executable to test; it must sit in its own bundle directory. */
export const BINARY_ENV = "POB2_E2E_BINARY";
/** Set by `e2e:update`: rewrite the goldens instead of comparing against them. */
export const UPDATE_ENV = "POB2_E2E_UPDATE";

export class MissingBinaryError extends Error {
  override readonly name = "MissingBinaryError";
}

/** The `poe2/` workspace root, found from this file so the suite runs from any directory. */
export function findWorkspaceRoot(
  startDir: string = path.dirname(fileURLToPath(import.meta.url)),
): string {
  let cursor = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(cursor, "pnpm-workspace.yaml"))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new Error(`No pnpm-workspace.yaml above ${startDir}`);
    }
    cursor = parent;
  }
}

export function toolRoot(workspaceRoot: string = findWorkspaceRoot()): string {
  return path.join(workspaceRoot, "tools", "sea-e2e");
}

export function goldenDir(workspaceRoot: string = findWorkspaceRoot()): string {
  return path.join(toolRoot(workspaceRoot), "goldens");
}

export function defaultBinaryPath(
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const exeName = platform === "win32" ? "pob2.exe" : "pob2";
  return path.join(workspaceRoot, "apps", "cli", "dist", "sea", exeName);
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export interface ResolvedBinary {
  readonly path: string;
  readonly source: "env" | "default";
}

/** Throws `MissingBinaryError` rather than letting a run without a binary pass as a skip. */
export function resolveBinary(
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv>;
    readonly workspaceRoot?: string;
    readonly platform?: NodeJS.Platform;
  } = {},
): ResolvedBinary {
  const env = options.env ?? process.env;
  const explicit = (env[BINARY_ENV] ?? "").trim();
  if (explicit.length > 0) {
    const resolved = path.resolve(explicit);
    if (!isFile(resolved)) {
      throw new MissingBinaryError(`${BINARY_ENV} names '${resolved}', which is not a file.`);
    }
    return { path: resolved, source: "env" };
  }
  const workspaceRoot = options.workspaceRoot ?? findWorkspaceRoot();
  const fallback = defaultBinaryPath(workspaceRoot, options.platform);
  if (!isFile(fallback)) {
    throw new MissingBinaryError(
      `No SEA binary at '${fallback}'. Build it with ` +
        "'pnpm --filter @pob4agents/pob2-cli run build:sea', " +
        `or set ${BINARY_ENV} to a pob2 executable inside its bundle directory.`,
    );
  }
  return { path: fallback, source: "default" };
}

/**
 * The version the checkout says its binary has: the one literal in core that the release
 * workflow checks a tag against, read with the same pattern.
 */
export function readProductVersion(workspaceRoot: string = findWorkspaceRoot()): string {
  const sourcePath = path.join(workspaceRoot, "packages", "core", "src", "game_profile.ts");
  const match = /^export const PACKAGE_VERSION = "([^"]+)";/m.exec(
    fs.readFileSync(sourcePath, "utf8"),
  );
  const version = match?.[1];
  if (version === undefined) {
    throw new Error(`No PACKAGE_VERSION literal in ${sourcePath}`);
  }
  return version;
}

/** The skill files the SEA bundles, relative to the installed skill directory. */
export function readBundledSkillFiles(workspaceRoot: string = findWorkspaceRoot()): string[] {
  const manifestPath = path.join(workspaceRoot, "apps", "cli", "sea-assets.json");
  const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("skills" in parsed) ||
    !Array.isArray(parsed.skills)
  ) {
    throw new Error(`No skills array in ${manifestPath}`);
  }
  const entries: readonly unknown[] = parsed.skills;
  const files: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string" || !entry.startsWith("skill/")) {
      throw new Error(`Unexpected skills entry in ${manifestPath}: ${String(entry)}`);
    }
    files.push(entry.slice("skill/".length));
  }
  return files.sort();
}
