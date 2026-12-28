// SPDX-License-Identifier: GPL-3.0-only
export type ArchRuleId =
  | "dag"
  | "isomorphic"
  | "koffi-owner"
  | "type-safety"
  | "code-budget"
  | "asset-ssot"
  | "no-local-paths"
  | "skill-budget"
  | "env-injection"
  | "folder-cycles"
  | "env-namespace"
  | "test-preload"
  | "release-keys";

export interface ArchViolation {
  readonly rule: ArchRuleId;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fix: string;
}

export type WorkspaceGroup = "packages" | "apps" | "tools";

export interface WorkspacePackage {
  readonly name: string;
  readonly group: WorkspaceGroup;
  readonly dirName: string;
  readonly relDir: string;
  readonly absDir: string;
  readonly manifestPath: string;
  readonly manifestRelPath: string;
  readonly manifestText: string;
  readonly depsBySection: Readonly<Record<string, readonly string[]>>;
  /**
   * Each dependency's version spec by section, to follow an alias to its workspace; one name may
   * be an alias in one section and a plain range in another.
   */
  readonly depSpecs: Readonly<Record<string, ReadonlyMap<string, string>>>;
}

export interface ArchLintReport {
  readonly root: string;
  readonly ok: boolean;
  readonly filesScanned: number;
  readonly workspacesScanned: number;
  readonly violations: readonly ArchViolation[];
}

export const PACKAGE_DAG_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  "@pob4agents/schema": [],
  "@pob4agents/core": ["@pob4agents/schema"],
  "@pob4agents/game-data": ["@pob4agents/schema", "@pob4agents/core"],
  "@pob4agents/craft": ["@pob4agents/schema", "@pob4agents/core", "@pob4agents/game-data"],
  "@pob4agents/solvers": ["@pob4agents/schema", "@pob4agents/core", "@pob4agents/game-data"],
  "@pob4agents/platform": ["@pob4agents/schema", "@pob4agents/core"],
  "@pob4agents/lua-bridge": [
    "@pob4agents/schema",
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/platform",
  ],
  "@pob4agents/game-store": [
    "@pob4agents/schema",
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/lua-bridge",
  ],
  "@pob4agents/updater": [
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/platform",
    "@pob4agents/lua-bridge",
  ],
  "@pob4agents/build-import": [
    "@pob4agents/schema",
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/game-store",
    "@pob4agents/platform",
    "@pob4agents/lua-bridge",
  ],
  "@pob4agents/market": [
    "@pob4agents/schema",
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/game-store",
    "@pob4agents/platform",
    "@pob4agents/lua-bridge",
  ],
  "@pob4agents/atlas": [
    "@pob4agents/core",
    "@pob4agents/platform",
    "@pob4agents/lua-bridge",
    "@pob4agents/market",
  ],
  "@pob4agents/analyzer": [
    "@pob4agents/schema",
    "@pob4agents/core",
    "@pob4agents/game-data",
    "@pob4agents/game-store",
    "@pob4agents/craft",
    "@pob4agents/solvers",
    "@pob4agents/platform",
    "@pob4agents/lua-bridge",
    "@pob4agents/build-import",
    "@pob4agents/market",
  ],
} as const;

/**
 * The workspace packages each `tools/*` workspace may depend on. A tool that is missing here
 * fails, so a new tool states what it reaches into before it can land.
 */
export const TOOL_DAG_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  "@pob4agents/arch-lint": [],
  "@pob4agents/data-pipeline": ["@pob4agents/core"],
  "@pob4agents/golden-parity": [],
  "@pob4agents/sea-e2e": [],
} as const;

export const ISOMORPHIC_PACKAGE_DIRS: ReadonlySet<string> = new Set([
  "packages/schema",
  "packages/core",
  "packages/game-data",
  "packages/craft",
  "packages/solvers",
]);

export const ISOMORPHIC_PACKAGE_NAMES: ReadonlySet<string> = new Set([
  "@pob4agents/schema",
  "@pob4agents/core",
  "@pob4agents/game-data",
  "@pob4agents/craft",
  "@pob4agents/solvers",
]);

export const KOFFI_OWNER_REL_DIR = "packages/lua-bridge";
export const KOFFI_OWNER_PKG_NAME = "@pob4agents/lua-bridge";

export const CODE_BUDGET_LIMITS = {
  sourceMaxLines: 650,
  sourceMaxBytes: 24_000,
  testMaxLines: 1_000,
  testMaxBytes: 38_000,
  functionMaxLines: 200,
} as const;

export const SKIP_DIR_NAMES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  ".git",
  ".turbo",
  "coverage",
]);

export function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTestFilePath(relPosixPath: string): boolean {
  const lower = relPosixPath.toLowerCase();
  if (/\.(?:test|spec)\.(?:ts|mts|cts|tsx|mjs|cjs|js)$/.test(lower)) {
    return true;
  }
  const parts = lower.split("/");
  return parts.some((part) => part === "test" || part === "tests" || part === "__tests__");
}

export function formatViolation(v: ArchViolation): string {
  return `FAIL [${v.rule}] ${v.file}:${v.line} -- ${v.message} | Fix: ${v.fix}`;
}
