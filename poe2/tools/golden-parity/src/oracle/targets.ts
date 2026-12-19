// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  type CommandRunResult,
  type CommandSpec,
  isRecord,
  type ParityPaths,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "../types.js";
import { loadOracleSnapshots, missingOracleSnapshotKeys } from "./snapshots.js";

function fileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function discoverRepoRoot(startDir?: string): string {
  let cursor = path.resolve(startDir ?? path.dirname(fileURLToPath(import.meta.url)));
  for (let i = 0; i < 8; i += 1) {
    if (
      fs.existsSync(path.join(cursor, "tools", "golden-parity", "fixtures")) ||
      fs.existsSync(path.join(cursor, "pnpm-workspace.yaml"))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
}

export function resolveParityPaths(
  repoRoot = discoverRepoRoot(),
  explicitOracleDir?: string | undefined,
): ParityPaths {
  const root = path.resolve(repoRoot);
  const envOracleDir = (process.env.POB2_EXTERNAL_ORACLE_DIR ?? "").trim();
  const rawOracleDir = explicitOracleDir?.trim() || envOracleDir;
  const pythonOracleDir = rawOracleDir.length > 0 ? path.resolve(rawOracleDir) : "";
  const tsCandidateDir = path.join(root, "apps", "cli");
  const poe2AssetsDir = path.join(root, "assets");
  const poe2LuaDir = path.join(poe2AssetsDir, "lua");
  const poe2DataDir = path.join(poe2AssetsDir, "data");
  // The baseline snapshot and the brick table are runtime assets; only the drifted snapshot,
  // which exists to exercise drift handling, is a tool fixture.
  const metaFixtureDir = path.join(poe2DataDir, "trade2_meta");
  const driftedMetaDir = path.join(
    root,
    "tools",
    "data-pipeline",
    "fixtures",
    "trade2_meta",
    "drifted_1_0",
  );
  const fixturesDir = path.join(root, "tools", "golden-parity", "fixtures");
  const oracleSnapshotsPath = path.join(fixturesDir, "oracle_snapshots.json");
  const buildsDir = path.join(fixturesDir, "builds");
  const tabletsDir = path.join(fixturesDir, "tablets");
  const workloadsDir = path.join(fixturesDir, "workloads");

  return {
    repoRoot: root,
    pythonOracleDir,
    oracleSnapshotsPath,
    tsCandidateDir,
    poe2AssetsDir,
    poe2LuaDir,
    poe2DataDir,
    weightsGzPath: path.join(poe2DataDir, "modsview_weights.json.gz"),
    metaFixtureDir,
    driftedMetaDir,
    fixturesDir,
    buildsDir,
    tabletsDir,
    tabletsManifestPath: path.join(tabletsDir, "manifest.json"),
    riskySummaryPath: path.join(buildsDir, "sample_summary_risky.json"),
    waystoneBricksPath: path.join(poe2DataDir, "waystone_bricks.json"),
    workloadsDir,
    craftCasesPath: path.join(workloadsDir, "craft_cases.json"),
    relicPoolPath: path.join(workloadsDir, "relic_pool_45.json"),
    chaosPayloadsPath: path.join(workloadsDir, "chaos_payloads.json"),
  };
}

/**
 * Dynamically discover a runnable PoB2 engine directory (`PoE2/lua51.dll`) using
 * `POB2_ENGINE_DIR` or `%LOCALAPPDATA%/pob4agents2/engine` (zero hardcoded local paths).
 */
export function discoverEngineDir(
  explicitDir?: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string | null {
  const candidates: string[] = [];
  if (explicitDir !== undefined && explicitDir.trim().length > 0) {
    candidates.push(path.resolve(explicitDir.trim()));
  }
  const envEngine = env.POB2_ENGINE_DIR?.trim();
  if (envEngine !== undefined && envEngine.length > 0) {
    candidates.push(path.resolve(envEngine));
  }
  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData !== undefined && localAppData.length > 0) {
    candidates.push(path.join(localAppData, "pob4agents2", "engine"));
  }
  for (const dir of candidates) {
    if (fileExists(path.join(dir, "PoE2", "lua51.dll"))) {
      return dir;
    }
  }
  return null;
}

/**
 * Resolve optional external GT fixtures directory from CLI flag or `POB2_GT_FIXTURES_DIR`.
 */
export function resolveGtFixturesDir(
  explicitDir?: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string | null {
  const raw = explicitDir?.trim() || env.POB2_GT_FIXTURES_DIR?.trim() || "";
  if (raw.length === 0) {
    return null;
  }
  return path.resolve(raw);
}

// The only POB2_* variables a parity run inherits: where the engine lives, as the live checks
// need it. Every other one (state dirs, language, proxy, sessions, tokens) would make the run
// depend on the developer's shell; a check that needs one, such as the CN 401 check's fake
// session, sets it through extraEnv.
const POB2_ENV_PASSED_THROUGH: ReadonlySet<string> = new Set([
  "POB2_ENGINE_DIR",
  "POB2_ROOT",
  "POB2_LUAJIT",
  "POB2_LUA51_DLL",
  "POB2_ENGINE_CMD",
]);

// Bare session cookies the engine launcher also strips.
const SESSION_ENV_DROPPED: ReadonlySet<string> = new Set(["POESESSID", "POE_COOKIE"]);

function isInheritedByTarget(key: string): boolean {
  const name = key.toUpperCase();
  if (name.startsWith("POB_") || SESSION_ENV_DROPPED.has(name)) {
    return false;
  }
  return !name.startsWith("POB2_") || POB2_ENV_PASSED_THROUGH.has(name);
}

export function buildTargetEnv(
  paths: ParityPaths,
  runtimeDir: string,
  extraEnv: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && isInheritedByTarget(key)) {
      env[key] = value;
    }
  }
  env.POB2_ASSETS_DIR = paths.poe2AssetsDir;
  env.POB2_RUNTIME_DIR = runtimeDir;
  env.POB2_META_FIXTURE_DIR = paths.metaFixtureDir;
  env.POB2_OFFLINE = "1";
  // The CLI finds secrets.json and the global agent-skill folders through the home directory;
  // one inside the throwaway runtime dir keeps a parity run off the developer's own.
  const home = path.join(runtimeDir, "home");
  env.HOME = home;
  env.USERPROFILE = home;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function isCommandAvailable(bin: string, args: readonly string[]): boolean {
  try {
    execFileSync(bin, [...args], {
      stdio: "ignore",
      timeout: 3_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

export function resolveLiveExternalOracleTarget(
  paths: ParityPaths,
  explicitOracleDir?: string | undefined,
): ParityTarget {
  const runtimeDir = path.join(os.tmpdir(), "pob4agents-parity-oracle");
  const env = buildTargetEnv(paths, runtimeDir);
  const oracleDir = (explicitOracleDir?.trim() || paths.pythonOracleDir).trim();

  if (oracleDir.length === 0) {
    return {
      id: "oracle",
      label: "External Python Oracle (not configured)",
      ready: false,
      runtimeDir,
      env,
      buildCommand: (cliArgs) => ({ bin: "uv", args: [...cliArgs] }),
    };
  }

  const winVenvExe = path.join(oracleDir, ".venv", "Scripts", "pob2.exe");
  const posixVenvExe = path.join(oracleDir, ".venv", "bin", "pob2");
  const pyprojectExists = fileExists(path.join(oracleDir, "pyproject.toml"));

  if (fileExists(winVenvExe)) {
    return {
      id: "oracle",
      label: "External Python Oracle (.venv)",
      ready: true,
      runtimeDir,
      env,
      buildCommand: (cliArgs) => ({ bin: winVenvExe, args: [...cliArgs] }),
    };
  }

  if (fileExists(posixVenvExe)) {
    return {
      id: "oracle",
      label: "External Python Oracle (.venv)",
      ready: true,
      runtimeDir,
      env,
      buildCommand: (cliArgs) => ({ bin: posixVenvExe, args: [...cliArgs] }),
    };
  }

  const uvAvailable = pyprojectExists && isCommandAvailable("uv", ["--version"]);
  return {
    id: "oracle",
    label: "External Python Oracle (via uv)",
    ready: uvAvailable,
    runtimeDir,
    env,
    buildCommand: (cliArgs) => ({
      bin: "uv",
      args: ["run", "--project", oracleDir, "pob2", ...cliArgs],
    }),
  };
}

export function resolveOracleTarget(
  paths: ParityPaths = resolveParityPaths(),
  options: {
    readonly recordOracle?: boolean | undefined;
    readonly oracleDir?: string | undefined;
  } = {},
): ParityTarget {
  if (options.recordOracle === true) {
    return resolveLiveExternalOracleTarget(paths, options.oracleDir);
  }
  const runtimeDir = path.join(os.tmpdir(), "pob4agents-parity-oracle");
  const env = buildTargetEnv(paths, runtimeDir);
  const snapshots = loadOracleSnapshots(paths.oracleSnapshotsPath);
  const complete = snapshots !== null && missingOracleSnapshotKeys(snapshots).length === 0;
  return {
    id: "oracle",
    label: complete
      ? "Golden Oracle Snapshots (fixtures/oracle_snapshots.json)"
      : "Golden Oracle Snapshots (missing or incomplete)",
    ready: complete,
    runtimeDir,
    env,
    buildCommand: (cliArgs) => ({ bin: "snapshot", args: [...cliArgs] }),
  };
}

export function resolveCandidateTarget(paths: ParityPaths = resolveParityPaths()): ParityTarget {
  const runtimeDir = path.join(os.tmpdir(), "pob4agents-parity-candidate");
  const env = buildTargetEnv(paths, runtimeDir);

  // The one place `tsc -b` writes the CLI entry (`rootDir: "."`, `outDir: "./dist"`).
  const distSrcCliEntry = path.join(paths.tsCandidateDir, "dist", "src", "cli", "index.js");

  if (fileExists(distSrcCliEntry)) {
    return {
      id: "candidate",
      label: "TypeScript CLI (apps/cli dist/src/cli/index.js)",
      ready: true,
      runtimeDir,
      env,
      buildCommand: (cliArgs) => ({
        bin: process.execPath,
        args: [distSrcCliEntry, ...cliArgs],
      }),
    };
  }

  return {
    id: "candidate",
    label: "TypeScript CLI (apps/cli not built)",
    ready: false,
    runtimeDir,
    env,
    buildCommand: (cliArgs) => ({
      bin: process.execPath,
      args: [distSrcCliEntry, ...cliArgs],
    }),
  };
}

export function parseJsonStdout(stdout: string): {
  ok: boolean;
  value: unknown;
  error: string | null;
} {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return { ok: false, value: null, error: "Empty stdout" };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed), error: null };
  } catch (err) {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return { ok: true, value: JSON.parse(trimmed.slice(start, end + 1)), error: null };
      } catch {
        // Fall through to report the initial parse error.
      }
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, value: null, error: `JSON parse failed: ${msg}` };
  }
}

function readExecErrorField(err: unknown, key: "stdout" | "stderr"): string {
  if (typeof err !== "object" || err === null || !(key in err)) {
    return "";
  }
  const value = Reflect.get(err, key);
  if (typeof value === "string") {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }
  return "";
}

function readExecExitCode(err: unknown): number {
  if (typeof err !== "object" || err === null || !("status" in err)) {
    return -1;
  }
  const status = Reflect.get(err, "status");
  return typeof status === "number" ? status : -1;
}

export function runCommandSync(
  cmd: CommandSpec,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly timeoutMs?: number;
  } = {},
): CommandRunResult {
  const t0 = performance.now();
  try {
    const stdout = execFileSync(cmd.bin, [...cmd.args], {
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      encoding: "utf8",
      timeout: options.timeoutMs ?? 60_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const parsed = parseJsonStdout(stdout);
    return {
      exitCode: 0,
      stdout,
      stderr: "",
      elapsedMs: performance.now() - t0,
      json: parsed.ok ? parsed.value : null,
      jsonError: parsed.error,
      spawnError: null,
    };
  } catch (err) {
    const stdout = readExecErrorField(err, "stdout");
    const stderr = readExecErrorField(err, "stderr");
    const exitCode = readExecExitCode(err);
    const parsed = parseJsonStdout(stdout);
    const spawnError = err instanceof Error ? err.message : String(err);
    return {
      exitCode,
      stdout,
      stderr,
      elapsedMs: performance.now() - t0,
      json: parsed.ok ? parsed.value : null,
      jsonError: parsed.error,
      spawnError,
    };
  }
}

export function runCommandAsync(
  cmd: CommandSpec,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<CommandRunResult> {
  return new Promise((resolvePromise) => {
    const t0 = performance.now();
    const child = spawn(cmd.bin, [...cmd.args], {
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill();
        } catch {
          // Ignore kill races on already exited child.
        }
      }
    }, options.timeoutMs ?? 60_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode: -1,
        stdout,
        stderr,
        elapsedMs: performance.now() - t0,
        json: null,
        jsonError: err.message,
        spawnError: err.message,
      });
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const parsed = parseJsonStdout(stdout);
      resolvePromise({
        exitCode: typeof code === "number" ? code : -1,
        stdout,
        stderr,
        elapsedMs: performance.now() - t0,
        json: parsed.ok ? parsed.value : null,
        jsonError: parsed.error,
        spawnError: null,
      });
    });
  });
}

/**
 * Inspect Candidate CLI's registered top-level commands & subcommands via `help --json`.
 */
export function probeCandidateCommands(
  candidate: ParityTarget,
  cwd: string,
): RegisteredCommandsMap {
  const map = new Map<string, Set<string>>();
  if (!candidate.ready) {
    return map;
  }
  const res = runCommandSync(candidate.buildCommand(["help", "--json"]), {
    cwd,
    env: candidate.env,
    timeoutMs: 20_000,
  });
  if (res.exitCode !== 0 || !isRecord(res.json) || !Array.isArray(res.json.commands)) {
    return map;
  }
  for (const entry of res.json.commands) {
    if (!isRecord(entry) || typeof entry.name !== "string") {
      continue;
    }
    const subs = new Set<string>();
    if (Array.isArray(entry.subcommands)) {
      for (const sub of entry.subcommands) {
        if (isRecord(sub) && typeof sub.name === "string") {
          subs.add(sub.name);
        }
      }
    }
    map.set(entry.name, subs);
  }
  return map;
}

export function hasRegisteredCommand(
  registered: RegisteredCommandsMap,
  topCommand: string,
  subCommand?: string,
): boolean {
  const subs = registered.get(topCommand);
  if (subs === undefined) {
    return false;
  }
  if (subCommand === undefined) {
    return true;
  }
  return subs.size === 0 || subs.has(subCommand);
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results: Array<R | undefined> = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item, idx);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  const out: R[] = [];
  for (const r of results) {
    if (r !== undefined) {
      out.push(r);
    }
  }
  return out;
}

export function createTempWorkDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDirSafe(dirPath: string): void {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore best-effort cleanup errors on locked Windows temp paths.
  }
}
