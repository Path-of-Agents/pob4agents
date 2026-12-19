// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { getAsset, getAssetKeys, isSea } from "node:sea";
import { AppError, EXIT_CODES, GAME_ID } from "@pob4agents/core";
import { findUpDir, isRunningAsSea, resolveRealExecPath } from "@pob4agents/lua-bridge";
import { atomicWriteFile } from "@pob4agents/platform";
import {
  assertPackagedAssetsHealth,
  type PackagedAssetsHealthReport,
} from "../assets/ssot_assets.js";
import { SETUP_SKILL_DIRS } from "../skill/skill_dirs.js";
import {
  resolveSkillHomeDir,
  type SkillSyncErrorEntry,
  type SkillSyncRefreshedEntry,
  type SkillSyncSkippedEntry,
  type SkillSyncUpToDateEntry,
  syncDeployedSkills,
  writeManagedSkillManifest,
} from "../skill/skill_sync.js";
import { assertSafeSkillDeployTarget } from "../skill/skill_sync_guards.js";
import { parseSubFlags } from "./args.js";
import { emitCommandOutput } from "./output.js";
import type { CliCommandContext } from "./types.js";

export const SKILL_ASSET_PREFIX = "skill/";

export interface SkillAssetEntry {
  readonly relPath: string;
  readonly content: string;
}

export interface LoadedSkillBundle {
  readonly source: "sea-embedded" | "sea-staged" | "repo-ssot" | "override";
  readonly files: readonly SkillAssetEntry[];
  readonly sourceDir?: string | undefined;
}

export interface SetupTargetReport {
  readonly scope: "workspace" | "global";
  readonly dir: string;
  readonly filesWritten: readonly string[];
  readonly backedUpFiles: readonly string[];
  readonly status: "deployed";
}

export interface SetupCommandPayload {
  readonly ok: true;
  readonly game: "poe2";
  readonly source: LoadedSkillBundle["source"];
  readonly workspaceDir: string | null;
  readonly homeDir: string | null;
  readonly files: readonly string[];
  readonly targets: readonly SetupTargetReport[];
  readonly backedUpFiles: readonly string[];
  readonly ssotAssetsReady?: boolean | undefined;
  readonly assetsHealth?: PackagedAssetsHealthReport | undefined;
}

function walkSkillDir(rootDir: string): SkillAssetEntry[] {
  const entries: SkillAssetEntry[] = [];

  function walk(dir: string, relBase: string): void {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      const rel = relBase.length > 0 ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(full, rel);
      } else if (item.isFile() && item.name.toLowerCase().endsWith(".md")) {
        entries.push({
          relPath: rel,
          content: fs.readFileSync(full, "utf8"),
        });
      }
    }
  }

  walk(rootDir, "");
  return entries;
}

function tryLoadFromSeaAssets(): LoadedSkillBundle | null {
  try {
    if (!isSea()) {
      return null;
    }
    const keys = getAssetKeys()
      .filter((k) => k.startsWith(SKILL_ASSET_PREFIX) && k.endsWith(".md"))
      .sort();
    if (keys.length === 0) {
      return null;
    }
    const files: SkillAssetEntry[] = keys.map((key) => ({
      relPath: key.slice(SKILL_ASSET_PREFIX.length),
      content: getAsset(key, "utf8"),
    }));
    return { source: "sea-embedded", files };
  } catch {
    return null;
  }
}

export function loadBundledSkillAssets(options?: {
  readonly sourceDir?: string | undefined;
  readonly cwd?: string | undefined;
}): LoadedSkillBundle {
  if (options?.sourceDir !== undefined) {
    const abs = path.resolve(options.sourceDir);
    if (!fs.existsSync(path.join(abs, "SKILL.md"))) {
      throw new AppError(
        "POE2-ASSET-NOT-FOUND",
        "AssetMissing",
        `Skill source directory does not contain SKILL.md: ${abs}`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    return { source: "override", files: walkSkillDir(abs), sourceDir: abs };
  }

  const fromSea = tryLoadFromSeaAssets();
  if (fromSea !== null) {
    return fromSea;
  }

  if (isRunningAsSea()) {
    const stagedDir = path.join(path.dirname(resolveRealExecPath()), "assets", "skill");
    if (fs.existsSync(path.join(stagedDir, "SKILL.md"))) {
      return { source: "sea-staged", files: walkSkillDir(stagedDir), sourceDir: stagedDir };
    }
  }

  const extraAnchors: string[] = [];
  if (options?.cwd !== undefined) {
    extraAnchors.push(path.resolve(options.cwd));
  }
  const repoRoot = findUpDir(path.join("skill", "SKILL.md"), extraAnchors);
  if (repoRoot !== undefined) {
    const ssotDir = path.join(repoRoot, "skill");
    return { source: "repo-ssot", files: walkSkillDir(ssotDir), sourceDir: ssotDir };
  }

  throw new AppError(
    "POE2-ASSET-NOT-FOUND",
    "AssetMissing",
    "Could not locate bundled PoE2 skill/SKILL.md assets.",
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Ensure the packaged pob2 binary with bundled skill assets is intact.",
    },
  );
}

export interface DeploySkillsOptions {
  readonly workspaceDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly globalOnly?: boolean | undefined;
  readonly global?: boolean | undefined;
  readonly all?: boolean | undefined;
  readonly workspaceOnly?: boolean | undefined;
  readonly sourceDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly assetsHealth?: PackagedAssetsHealthReport | undefined;
}

export interface RefreshSkillsOptions {
  readonly workspaceDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly sourceDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface SkillRefreshCommandPayload {
  readonly ok: boolean;
  readonly game: "poe2";
  readonly mode: "refresh-existing";
  readonly source: LoadedSkillBundle["source"];
  readonly homeDir: string;
  readonly workspaceDir: string | null;
  readonly files: readonly string[];
  readonly refreshed: readonly SkillSyncRefreshedEntry[];
  readonly upToDate: readonly SkillSyncUpToDateEntry[];
  readonly skippedSymlinks: readonly SkillSyncSkippedEntry[];
  readonly errors: readonly SkillSyncErrorEntry[];
}

export function deployBundledSkills(options: DeploySkillsOptions = {}): SetupCommandPayload {
  const globalOnly = options.globalOnly === true;
  const includeGlobalFlag = options.global === true;
  const allFlag = options.all === true;
  const workspaceOnly = options.workspaceOnly === true;

  if (workspaceOnly && (globalOnly || includeGlobalFlag || allFlag)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine '--workspace-only' with '--global', '--global-only', or '--all'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (globalOnly && allFlag) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine '--global-only' and '--all'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const hasExplicitWorkspace =
    options.workspaceDir !== undefined && options.workspaceDir.trim().length > 0;
  // Safe default: workspace-only unless --global, --global-only, or --all is explicitly passed.
  const includeGlobal = globalOnly || includeGlobalFlag || allFlag;
  const includeWorkspace = allFlag
    ? true
    : globalOnly
      ? false
      : includeGlobalFlag
        ? hasExplicitWorkspace
        : true;

  const bundle = loadBundledSkillAssets({
    sourceDir: options.sourceDir,
    cwd: options.cwd ?? options.workspaceDir,
  });

  const resolvedWorkspace = includeWorkspace
    ? path.resolve(options.workspaceDir ?? options.cwd ?? process.cwd())
    : null;
  const resolvedHome = includeGlobal
    ? resolveSkillHomeDir({
        homeDir: options.homeDir,
        env: options.env,
        platform: options.platform,
      })
    : null;

  const targetSpecs: Array<{
    readonly scope: "workspace" | "global";
    readonly rootDir: string;
    readonly relSegments: readonly string[];
    readonly dir: string;
  }> = [];
  if (resolvedWorkspace !== null) {
    for (const { relSegments } of SETUP_SKILL_DIRS) {
      targetSpecs.push({
        scope: "workspace",
        rootDir: resolvedWorkspace,
        relSegments,
        dir: path.join(resolvedWorkspace, ...relSegments),
      });
    }
  }
  if (resolvedHome !== null) {
    for (const { relSegments } of SETUP_SKILL_DIRS) {
      targetSpecs.push({
        scope: "global",
        rootDir: resolvedHome,
        relSegments,
        dir: path.join(resolvedHome, ...relSegments),
      });
    }
  }

  // Every target is vetted before the first write: a refusal part-way through would leave the
  // earlier targets deployed by a command that reports failure.
  for (const spec of targetSpecs) {
    assertSafeSkillDeployTarget(spec.rootDir, spec.relSegments, bundle.files, options.platform);
  }

  const targets: SetupTargetReport[] = [];
  const allBackedUp: string[] = [];
  for (const spec of targetSpecs) {
    const written: string[] = [];
    const targetBackups: string[] = [];
    for (const file of bundle.files) {
      const destPath = path.join(spec.dir, ...file.relPath.split("/"));
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      if (spec.scope === "global" && fs.existsSync(destPath)) {
        const existingContent = fs.readFileSync(destPath, "utf8");
        if (existingContent !== file.content) {
          const backupPath = `${destPath}.bak`;
          fs.copyFileSync(destPath, backupPath);
          targetBackups.push(backupPath);
          allBackedUp.push(backupPath);
        }
      }
      atomicWriteFile(destPath, file.content, { guardRuntimePermission: false });
      written.push(file.relPath);
    }
    writeManagedSkillManifest(spec.dir, written);
    targets.push({
      scope: spec.scope,
      dir: spec.dir,
      filesWritten: written,
      backedUpFiles: targetBackups,
      status: "deployed",
    });
  }

  return {
    ok: true,
    game: GAME_ID,
    source: bundle.source,
    workspaceDir: resolvedWorkspace,
    homeDir: resolvedHome,
    files: bundle.files.map((f) => f.relPath),
    targets,
    backedUpFiles: allBackedUp,
    ...(options.assetsHealth !== undefined
      ? {
          ssotAssetsReady: options.assetsHealth.ssotAssetsReady,
          assetsHealth: options.assetsHealth,
        }
      : {}),
  };
}

export function formatSetupMarkdown(payload: SetupCommandPayload): string {
  const lines: string[] = [
    `### PoE2 Skill Setup Complete (source: ${payload.source}, ssotAssetsReady=${String(payload.ssotAssetsReady ?? true)})`,
    `- Files deployed (${payload.files.length}): ${payload.files.join(", ")}`,
  ];
  for (const target of payload.targets) {
    lines.push(`- [${target.scope}] ${target.dir}`);
  }
  if (payload.backedUpFiles.length > 0) {
    lines.push(
      `- Backed up differing global files (${payload.backedUpFiles.length}): ${payload.backedUpFiles.join(", ")}`,
    );
  }
  lines.push("- Next step: run `pob2 bootstrap` if the PoB2 LuaJIT engine is not installed yet.");
  return lines.join("\n");
}

export function refreshDeployedSkills(
  options: RefreshSkillsOptions = {},
): SkillRefreshCommandPayload {
  const bundle = loadBundledSkillAssets({
    sourceDir: options.sourceDir,
    cwd: options.cwd ?? options.workspaceDir,
  });
  const sync = syncDeployedSkills(bundle.files, {
    homeDir: options.homeDir,
    workspaceDir: options.workspaceDir,
    sourceDir: bundle.sourceDir,
    env: options.env,
    platform: options.platform,
  });
  return {
    ok: sync.ok,
    game: GAME_ID,
    mode: "refresh-existing",
    source: bundle.source,
    homeDir: sync.homeDir,
    workspaceDir: sync.workspaceDir,
    files: bundle.files.map((f) => f.relPath),
    refreshed: sync.refreshed,
    upToDate: sync.upToDate,
    skippedSymlinks: sync.skippedSymlinks,
    errors: sync.errors,
  };
}

export function formatSkillRefreshMarkdown(payload: SkillRefreshCommandPayload): string {
  const totalTouched =
    payload.refreshed.length +
    payload.upToDate.length +
    payload.skippedSymlinks.length +
    payload.errors.length;
  if (totalTouched === 0) {
    return "No existing pob2 skill deployments found. Run `pob2 setup --global` to deploy.";
  }

  const lines: string[] = [`### PoE2 Skill Sync (source: ${payload.source})`];
  for (const entry of payload.refreshed) {
    const details = [
      `${entry.updatedFiles.length} updated`,
      ...(entry.removedFiles.length > 0 ? [`${entry.removedFiles.length} removed`] : []),
    ].join(", ");
    lines.push(`- Refreshed: ${entry.dir} (${details})`);
  }
  for (const entry of payload.upToDate) {
    lines.push(`- Up to date: ${entry.dir}`);
  }
  for (const entry of payload.skippedSymlinks) {
    lines.push(`- Skipped (${entry.reason}): ${entry.dir}`);
  }
  for (const entry of payload.errors) {
    lines.push(`- Warning (${entry.dir}): ${entry.reason}`);
  }
  return lines.join("\n");
}

export function handleSetupCommand(ctx: CliCommandContext): number {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--global-only", "--workspace-only", "--global", "--all", "--refresh-existing"],
      strings: ["--workspace"],
    },
    "setup",
  );

  const refreshExisting = parsed.booleans.get("--refresh-existing") === true;
  if (refreshExisting) {
    const conflicting =
      parsed.booleans.get("--global-only") === true ||
      parsed.booleans.get("--workspace-only") === true ||
      parsed.booleans.get("--global") === true ||
      parsed.booleans.get("--all") === true;
    if (conflicting) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine '--refresh-existing' with '--workspace-only', '--global', '--global-only', or '--all'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const refreshPayload = refreshDeployedSkills({
      workspaceDir: parsed.strings.get("--workspace"),
      homeDir: ctx.options.homeDir,
      sourceDir: ctx.options.skillsSourceDir,
      cwd: ctx.cwd,
      env: ctx.env,
      platform: ctx.options.platform,
    });
    return emitCommandOutput(
      ctx,
      {
        ok: refreshPayload.ok,
        mode: refreshPayload.mode,
        source: refreshPayload.source,
        homeDir: refreshPayload.homeDir,
        workspaceDir: refreshPayload.workspaceDir,
        files: refreshPayload.files,
        refreshed: refreshPayload.refreshed,
        upToDate: refreshPayload.upToDate,
        skippedSymlinks: refreshPayload.skippedSymlinks,
        errors: refreshPayload.errors,
      },
      formatSkillRefreshMarkdown(refreshPayload),
    );
  }

  const assetsHealth = assertPackagedAssetsHealth({
    assetsDir: ctx.options.assetsDir,
    metaDir: ctx.options.metaDir,
    bricksPath: ctx.options.bricksPath,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const payload = deployBundledSkills({
    workspaceDir: parsed.strings.get("--workspace"),
    homeDir: ctx.options.homeDir,
    globalOnly: parsed.booleans.get("--global-only") === true,
    global: parsed.booleans.get("--global") === true,
    all: parsed.booleans.get("--all") === true,
    workspaceOnly: parsed.booleans.get("--workspace-only") === true,
    sourceDir: ctx.options.skillsSourceDir,
    cwd: ctx.cwd,
    env: ctx.env,
    platform: ctx.options.platform,
    assetsHealth,
  });

  return emitCommandOutput(
    ctx,
    {
      source: payload.source,
      workspaceDir: payload.workspaceDir,
      homeDir: payload.homeDir,
      files: payload.files,
      targets: payload.targets,
      backedUpFiles: payload.backedUpFiles,
      ssotAssetsReady: assetsHealth.ssotAssetsReady,
      assetsHealth,
    },
    formatSetupMarkdown(payload),
  );
}
