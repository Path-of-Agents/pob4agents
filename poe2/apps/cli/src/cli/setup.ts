// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { getAsset, getAssetKeys, isSea } from "node:sea";
import { AppError, EXIT_CODES, GAME_ID } from "@pob4agents/core";
import { findUpDir, isRunningAsSea, resolveRealExecPath } from "@pob4agents/lua-bridge";
import { resolveRuntimeDir } from "@pob4agents/platform";
import {
  assertPackagedAssetsHealth,
  type PackagedAssetsHealthReport,
} from "../assets/ssot_assets.js";
import { createSkillBackupSink } from "../skill/skill_backup.js";
import { SETUP_SKILL_DIRS, skillBackupFolderId } from "../skill/skill_dirs.js";
import { applySkillFolderUpdate, planSkillFolderUpdate } from "../skill/skill_folder_update.js";
import {
  resolveSkillHomeDir,
  type SkillBackupFailure,
  type SkillSyncErrorEntry,
  type SkillSyncRefreshedEntry,
  type SkillSyncSkippedEntry,
  type SkillSyncUpToDateEntry,
  syncDeployedSkills,
} from "../skill/skill_sync.js";
import { assertSafeSkillDeployTarget } from "../skill/skill_sync_guards.js";
import { clearSkillSyncedVersion } from "../skill/skill_sync_stamp.js";
import { parseSubFlags } from "./args.js";
import { emitCommandOutput } from "./output.js";
import { clearReadyStamp } from "./ready_stamp.js";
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
  /** Copies under `<runtimeDir>/backups/skills/`, never beside the skill files. */
  readonly backedUpFiles: readonly string[];
  readonly status: "deployed";
  /** Present when setup took out files pob2 no longer ships or `.bak` copies it once left. */
  readonly removedFiles?: readonly string[];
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
  /** Holds `backups/skills/`; resolved as `runCli` resolves it when absent. */
  readonly runtimeDir?: string | undefined;
}

export interface RefreshSkillsOptions {
  readonly workspaceDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly sourceDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** Holds `backups/skills/`; resolved as `runCli` resolves it when absent. */
  readonly runtimeDir?: string | undefined;
  /** Invoked once right before the first skill file write or cleanup mutation. */
  readonly onBeforeMutate?: (() => void) | undefined;
}

function resolveSkillRuntimeDir(options: {
  readonly runtimeDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): string {
  return resolveRuntimeDir(options.runtimeDir, {
    env: options.env,
    platform: options.platform,
    homeDir: options.homeDir,
  });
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
  readonly backupFailure?: SkillBackupFailure;
}

interface SetupTargetSpec {
  readonly scope: "workspace" | "global";
  readonly rootDir: string;
  readonly relSegments: readonly string[];
  readonly dir: string;
  readonly folderId: string;
}

/**
 * Drop both startup readiness stamps before the first skill write/cleanup so even a partial
 * mutation or a run with changelog notices disabled forces the next startup to re-check (#359).
 */
export function clearSkillReadinessStamps(runtimeDir: string): void {
  clearSkillSyncedVersion(runtimeDir);
  clearReadyStamp(runtimeDir);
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

  const targetSpecs: SetupTargetSpec[] = [];
  const roots = [
    { scope: "workspace", rootDir: resolvedWorkspace },
    { scope: "global", rootDir: resolvedHome },
  ] as const;
  for (const { scope, rootDir } of roots) {
    if (rootDir === null) {
      continue;
    }
    for (const skillDir of SETUP_SKILL_DIRS) {
      targetSpecs.push({
        scope,
        rootDir,
        relSegments: skillDir.relSegments,
        dir: path.join(rootDir, ...skillDir.relSegments),
        folderId: skillBackupFolderId(scope, skillDir),
      });
    }
  }

  // Every target is vetted before the first write: a refusal part-way through would leave the
  // earlier targets deployed by a command that reports failure.
  for (const spec of targetSpecs) {
    assertSafeSkillDeployTarget(spec.rootDir, spec.relSegments, bundle.files, options.platform);
  }

  const platform = options.platform ?? process.platform;
  const planned = targetSpecs.map((spec) => ({
    spec,
    plan: planSkillFolderUpdate(spec, bundle.files, platform, true),
  }));
  const runtimeDir = resolveSkillRuntimeDir(options);
  const sink = createSkillBackupSink(runtimeDir);
  if (planned.some(({ plan }) => plan.needsBackup)) {
    // Checked before the first write too: a runtime dir that cannot keep the copies stops setup
    // with POE2-RUNTIME-DIR-PERMISSION, naming the backups folder, and nothing is replaced.
    sink.prepare();
  }
  // Dropped before the first write, so even a setup that stops part way makes the next start
  // check the copies again (#359).
  clearSkillReadinessStamps(runtimeDir);
  const targets: SetupTargetReport[] = [];
  const allBackedUp: string[] = [];
  for (const { spec, plan } of planned) {
    const update = applySkillFolderUpdate(plan, platform, sink);
    if (update.backupFailure !== null) {
      // The file it was for is untouched; setup reports the failure, not a partial success.
      throw update.backupFailure.error;
    }
    allBackedUp.push(...update.backedUp);
    targets.push({
      scope: spec.scope,
      dir: spec.dir,
      filesWritten: update.written,
      backedUpFiles: update.backedUp,
      status: "deployed",
      ...(update.removed.length > 0 ? { removedFiles: update.removed } : {}),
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
      `- Backed up files (${payload.backedUpFiles.length}): ${payload.backedUpFiles.join(", ")}`,
    );
  }
  const removed = payload.targets.flatMap((target) =>
    (target.removedFiles ?? []).map((relPath) => path.join(target.dir, ...relPath.split("/"))),
  );
  if (removed.length > 0) {
    lines.push(`- Removed retired or leftover files (${removed.length}): ${removed.join(", ")}`);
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
    runtimeDir: resolveSkillRuntimeDir(options),
    homeDir: options.homeDir,
    workspaceDir: options.workspaceDir,
    sourceDir: bundle.sourceDir,
    env: options.env,
    platform: options.platform,
    ...(options.onBeforeMutate !== undefined ? { onBeforeMutate: options.onBeforeMutate } : {}),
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
    ...(sync.backupFailure !== undefined ? { backupFailure: sync.backupFailure } : {}),
  };
}

/** Whether a refresh wrote or removed a skill file anywhere. */
export function refreshChangedSkills(payload: {
  readonly refreshed: readonly SkillSyncRefreshedEntry[];
}): boolean {
  return payload.refreshed.some(
    (entry) => entry.updatedFiles.length > 0 || entry.removedFiles.length > 0,
  );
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
      ...(entry.backedUpFiles !== undefined ? [`${entry.backedUpFiles.length} backed up`] : []),
      ...(entry.keptFiles !== undefined ? [`${entry.keptFiles.length} kept as they were`] : []),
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
  if (payload.backupFailure !== undefined) {
    lines.push(`- ${formatBackupFailureWarning(payload)}`);
  }
  return lines.join("\n");
}

/** One line: how many files stayed as they were, and the backups folder that refused copies. */
export function formatBackupFailureWarning(payload: {
  readonly refreshed: readonly SkillSyncRefreshedEntry[];
  readonly backupFailure?: SkillBackupFailure;
}): string {
  const kept = payload.refreshed.reduce((sum, entry) => sum + (entry.keptFiles?.length ?? 0), 0);
  const dir = payload.backupFailure?.dir ?? "";
  return `Left ${kept} agent skill file(s) as they were, since they may hold your edits and no backup could be written to ${dir}.`;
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
    const invalidateStamps = (): void => {
      clearSkillReadinessStamps(ctx.runtimeDir);
    };
    const refreshPayload = refreshDeployedSkills({
      runtimeDir: ctx.runtimeDir,
      workspaceDir: parsed.strings.get("--workspace"),
      homeDir: ctx.options.homeDir,
      sourceDir: ctx.options.skillsSourceDir,
      cwd: ctx.cwd,
      env: ctx.env,
      platform: ctx.options.platform,
      onBeforeMutate: invalidateStamps,
    });
    if (refreshChangedSkills(refreshPayload)) {
      invalidateStamps();
    }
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
        ...(refreshPayload.backupFailure !== undefined
          ? { backupFailure: refreshPayload.backupFailure }
          : {}),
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
    runtimeDir: ctx.runtimeDir,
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
