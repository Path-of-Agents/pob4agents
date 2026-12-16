// SPDX-License-Identifier: GPL-3.0-only

import { spawnSync } from "node:child_process";
import path from "node:path";
import { echoPath, echoText, isRecord } from "@pob4agents/core";
import { stripSessionSecretsFromEnv } from "@pob4agents/lua-bridge";
import {
  resolveSkillHomeDir,
  type SkillSyncErrorEntry,
  type SkillSyncRefreshedEntry,
  type SkillSyncResult,
  type SkillSyncSkippedEntry,
  type SkillSyncSkipReason,
  type SkillSyncUpToDateEntry,
} from "./skill_sync.js";

export const SKILL_SYNC_SUBPROCESS_TIMEOUT_MS = 15_000;

export interface BinarySkillSyncExecResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export type BinarySkillSyncRunner = (
  binaryPath: string,
  args: readonly string[],
  options: {
    readonly env: Readonly<NodeJS.ProcessEnv>;
    readonly timeoutMs: number;
    readonly windowsHide: boolean;
  },
) => BinarySkillSyncExecResult;

export interface InvokeBinarySkillSyncOptions {
  readonly homeDir?: string | undefined;
  readonly workspaceDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly timeoutMs?: number | undefined;
  readonly runner?: BinarySkillSyncRunner | undefined;
}

function defaultBinarySkillSyncRunner(
  binaryPath: string,
  args: readonly string[],
  options: {
    readonly env: Readonly<NodeJS.ProcessEnv>;
    readonly timeoutMs: number;
    readonly windowsHide: boolean;
  },
): BinarySkillSyncExecResult {
  const res = spawnSync(binaryPath, [...args], {
    encoding: "utf8",
    timeout: options.timeoutMs,
    windowsHide: options.windowsHide,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const errCode =
    res.error !== undefined && isRecord(res.error) && typeof res.error.code === "string"
      ? res.error.code
      : undefined;
  return {
    status: res.status,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
    stderr: typeof res.stderr === "string" ? res.stderr : "",
    errorCode: errCode,
    errorMessage: res.error?.message,
  };
}

function isSkillScope(value: unknown): value is "global" | "workspace" {
  return value === "global" || value === "workspace";
}

function isSkipReason(value: unknown): value is SkillSyncSkipReason {
  return value === "target_symlink" || value === "ancestor_symlink" || value === "source_repo";
}

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}

function parseRefreshedEntries(value: unknown): readonly SkillSyncRefreshedEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: SkillSyncRefreshedEntry[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isSkillScope(item.scope) || typeof item.dir !== "string") {
      continue;
    }
    out.push({
      scope: item.scope,
      dir: item.dir,
      updatedFiles: readStringArray(item.updatedFiles),
      removedFiles: readStringArray(item.removedFiles),
    });
  }
  return out;
}

function parseUpToDateEntries(value: unknown): readonly SkillSyncUpToDateEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: SkillSyncUpToDateEntry[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isSkillScope(item.scope) || typeof item.dir !== "string") {
      continue;
    }
    out.push({ scope: item.scope, dir: item.dir });
  }
  return out;
}

function parseSkippedEntries(value: unknown): readonly SkillSyncSkippedEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: SkillSyncSkippedEntry[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isSkillScope(item.scope) ||
      typeof item.dir !== "string" ||
      !isSkipReason(item.reason)
    ) {
      continue;
    }
    out.push({ scope: item.scope, dir: item.dir, reason: item.reason });
  }
  return out;
}

function parseErrorEntries(value: unknown): readonly SkillSyncErrorEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: SkillSyncErrorEntry[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isSkillScope(item.scope) ||
      typeof item.dir !== "string" ||
      typeof item.reason !== "string"
    ) {
      continue;
    }
    out.push({ scope: item.scope, dir: item.dir, reason: item.reason });
  }
  return out;
}

function makeFailureResult(
  homeDir: string,
  workspaceDir: string | null,
  binaryPath: string,
  reason: string,
): SkillSyncResult {
  const safeReason = echoText(reason.replace(/[\r\n\u2028\u2029]+/g, " ").trim());
  return {
    ok: false,
    homeDir,
    workspaceDir,
    refreshed: [],
    upToDate: [],
    skippedSymlinks: [],
    errors: [
      {
        scope: "global",
        dir: echoPath(binaryPath),
        reason: safeReason.length > 0 ? safeReason : "Post-upgrade skill sync failed",
      },
    ],
  };
}

/**
 * Invoke a newly-installed `pob2` binary in a hidden child process to refresh existing
 * deployed skills from THAT binary's bundled skill assets (never from an older caller process).
 * Failures are captured into `errors` and never thrown so updates stay non-fatal.
 */
export function invokeBinarySkillSync(
  binaryPath: string,
  options: InvokeBinarySkillSyncOptions = {},
): SkillSyncResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = resolveSkillHomeDir({ homeDir: options.homeDir, env, platform });
  const workspaceDir =
    options.workspaceDir !== undefined && options.workspaceDir.trim().length > 0
      ? path.resolve(options.workspaceDir.trim())
      : null;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : SKILL_SYNC_SUBPROCESS_TIMEOUT_MS;

  const cleanEnv = stripSessionSecretsFromEnv(env);
  const childEnv: NodeJS.ProcessEnv = {
    ...cleanEnv,
    POB2_NO_CHANGELOG_NOTICE: "1",
    ...(options.homeDir !== undefined && options.homeDir.trim().length > 0
      ? { HOME: homeDir, USERPROFILE: homeDir }
      : {}),
  };

  const args: string[] = ["setup", "--refresh-existing", "--json"];
  if (workspaceDir !== null) {
    args.push("--workspace", workspaceDir);
  }

  const runner = options.runner ?? defaultBinarySkillSyncRunner;
  let execRes: BinarySkillSyncExecResult;
  try {
    execRes = runner(binaryPath, args, {
      env: childEnv,
      timeoutMs,
      windowsHide: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeFailureResult(homeDir, workspaceDir, binaryPath, `Failed to spawn binary: ${msg}`);
  }

  if (execRes.errorCode !== undefined || execRes.errorMessage !== undefined) {
    const detail = execRes.errorCode ?? execRes.errorMessage ?? "spawn error";
    return makeFailureResult(
      homeDir,
      workspaceDir,
      binaryPath,
      `Skill sync subprocess failed (${detail})`,
    );
  }

  if (execRes.status !== 0) {
    const stderrHint = execRes.stderr.trim().slice(0, 120);
    const reason =
      stderrHint.length > 0
        ? `Skill sync exited with status ${String(execRes.status)}: ${stderrHint}`
        : `Skill sync exited with status ${String(execRes.status)}`;
    return makeFailureResult(homeDir, workspaceDir, binaryPath, reason);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(execRes.stdout);
  } catch {
    return makeFailureResult(
      homeDir,
      workspaceDir,
      binaryPath,
      "Skill sync subprocess returned non-JSON output",
    );
  }

  if (!isRecord(parsed) || parsed.mode !== "refresh-existing") {
    return makeFailureResult(
      homeDir,
      workspaceDir,
      binaryPath,
      "Skill sync subprocess returned an unexpected JSON payload",
    );
  }

  const refreshed = parseRefreshedEntries(parsed.refreshed);
  const upToDate = parseUpToDateEntries(parsed.upToDate);
  const skippedSymlinks = parseSkippedEntries(parsed.skippedSymlinks);
  const errors = parseErrorEntries(parsed.errors);
  return {
    ok: errors.length === 0 && parsed.ok !== false,
    homeDir: typeof parsed.homeDir === "string" ? parsed.homeDir : homeDir,
    workspaceDir: typeof parsed.workspaceDir === "string" ? parsed.workspaceDir : workspaceDir,
    refreshed,
    upToDate,
    skippedSymlinks,
    errors,
  };
}
