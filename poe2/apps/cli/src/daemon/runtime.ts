// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppError,
  CrossGameError,
  DAEMON_LOCK_FILENAME,
  DAEMON_STATE_FILENAME,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_IDLE_SEC,
  EXIT_CODES,
  GAME_ID,
  isRecord,
} from "@pob4agents/core";
import {
  isRunningAsSea,
  resolveRealExecPath,
  spawnHiddenWinProcess,
  stripSessionSecretsFromEnv,
} from "@pob4agents/lua-bridge";
import {
  atomicWriteJson,
  ensureWritableDir,
  isPidAlive,
  readJsonRecord,
  releaseFileLock,
  tryAcquireFileLock,
} from "@pob4agents/platform";
import { type DaemonStateFile, DaemonStateFileSchema } from "@pob4agents/schema";
import { resolvePackagedSsotRoot } from "../assets/ssot_assets.js";
import {
  resolveDaemonBootErrorPath,
  resolveDaemonLogPath,
  writeDaemonBootError,
} from "./process_logging.js";

export { resolveDaemonBootErrorPath, resolveDaemonLogPath, writeDaemonBootError };

export function resolveDaemonStatePath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), DAEMON_STATE_FILENAME);
}

export function resolveDaemonLockPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), DAEMON_LOCK_FILENAME);
}

export function resolveDaemonHost(
  hostOverride?: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string {
  const raw = (hostOverride ?? env.POB2_DAEMON_HOST ?? DEFAULT_DAEMON_HOST).trim();
  return raw.length > 0 ? raw : DEFAULT_DAEMON_HOST;
}

export function resolveDaemonPort(
  portOverride?: number | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): number {
  if (portOverride !== undefined) {
    if (!Number.isInteger(portOverride) || portOverride < 0 || portOverride > 65535) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid daemon port '${portOverride}' (expected integer 0..65535).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return portOverride;
  }
  const envPort = env.POB2_DAEMON_PORT?.trim();
  if (envPort !== undefined && /^\d+$/.test(envPort)) {
    const parsed = Number.parseInt(envPort, 10);
    if (parsed >= 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return 0;
}

export function resolveDaemonIdleSec(
  override?: number | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return override;
  }
  const raw = env.POB2_DAEMON_IDLE_SEC?.trim();
  if (raw !== undefined && raw.length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_DAEMON_IDLE_SEC;
}

export function guardForeignDaemonState(
  rawState: Readonly<Record<string, unknown>>,
  stateFile: string,
  runtimeDir: string,
): void {
  const recordedGame = rawState.game;
  if (typeof recordedGame === "string" && recordedGame.trim().toLowerCase() === "poe1") {
    throw new CrossGameError({
      game: GAME_ID,
      detectedGame: "poe1",
      trigger: `${stateFile} (game='${recordedGame}')`,
      error: `Runtime directory '${runtimeDir}' belongs to a PoE1 daemon, not PoE2.`,
      remediation: "Point `POB2_RUNTIME_DIR` at a directory of its own for `pob2`.",
      ruleId: "DAEMON_STATE_GAME_MISMATCH",
    });
  }
}

export function readDaemonState(runtimeDir: string): DaemonStateFile | null {
  const stateFile = resolveDaemonStatePath(runtimeDir);
  const raw = readJsonRecord(stateFile);
  if (raw === null) {
    return null;
  }
  guardForeignDaemonState(raw, stateFile, runtimeDir);
  const parsed = DaemonStateFileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function writeDaemonState(runtimeDir: string, state: DaemonStateFile): string {
  const rtDir = ensureWritableDir(runtimeDir, { checkWrite: true });
  const stateFile = resolveDaemonStatePath(rtDir);
  const validated = DaemonStateFileSchema.parse(state);
  atomicWriteJson(stateFile, validated, { mode: 0o600 });
  return stateFile;
}

export function removeDaemonStateIfOwned(
  runtimeDir: string,
  ownerPid?: number,
  ownerToken?: string,
): void {
  const stateFile = resolveDaemonStatePath(runtimeDir);
  if (!fs.existsSync(stateFile)) {
    return;
  }
  try {
    if (ownerPid !== undefined || ownerToken !== undefined) {
      const current = readJsonRecord(stateFile);
      if (current === null) {
        return;
      }
      if (ownerPid !== undefined && current.pid !== ownerPid) {
        return;
      }
      if (ownerToken !== undefined && current.token !== ownerToken) {
        return;
      }
    }
    fs.unlinkSync(stateFile);
  } catch {
    // Ignore cleanup race when already removed.
  }
}

const DAEMON_BOOT_CLAIM_FILENAME = "daemon_boot_claim.json" as const;
export const DAEMON_BOOT_CLAIM_MAX_AGE_MS = 70_000;

export interface DaemonBootClaim {
  readonly pid: number;
  readonly ts: number;
}

export function resolveDaemonBootClaimPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), DAEMON_BOOT_CLAIM_FILENAME);
}

export function readDaemonBootClaim(runtimeDir: string): DaemonBootClaim | null {
  const raw = readJsonRecord(resolveDaemonBootClaimPath(runtimeDir));
  if (raw === null) {
    return null;
  }
  const pid = raw.pid;
  const ts = raw.ts;
  if (
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof ts !== "number" ||
    !Number.isFinite(ts)
  ) {
    return null;
  }
  return { pid, ts };
}

export function writeDaemonBootClaim(runtimeDir: string, claim: DaemonBootClaim): void {
  try {
    const rtDir = ensureWritableDir(runtimeDir, { checkWrite: false });
    atomicWriteJson(resolveDaemonBootClaimPath(rtDir), claim, { mode: 0o600 });
  } catch {
    // Best-effort boot claim; start lock still serializes concurrent callers.
  }
}

export function clearDaemonBootClaim(runtimeDir: string, expectedPid?: number): void {
  const claimPath = resolveDaemonBootClaimPath(runtimeDir);
  if (!fs.existsSync(claimPath)) {
    return;
  }
  try {
    if (expectedPid !== undefined) {
      const current = readDaemonBootClaim(runtimeDir);
      if (current !== null && current.pid !== expectedPid) {
        return;
      }
    }
    fs.unlinkSync(claimPath);
  } catch {
    // Ignore cleanup race when already removed.
  }
}

export interface DaemonBootErrorSnapshot {
  readonly data: Record<string, unknown>;
  readonly ts: number | null;
  readonly mtimeMs: number;
}

export function readDaemonBootError(runtimeDir: string): Record<string, unknown> | null {
  return readJsonRecord(resolveDaemonBootErrorPath(runtimeDir));
}

export function readDaemonBootErrorSnapshot(runtimeDir: string): DaemonBootErrorSnapshot | null {
  const errPath = resolveDaemonBootErrorPath(runtimeDir);
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(errPath).mtimeMs;
  } catch {
    return null;
  }
  const data = readJsonRecord(errPath);
  if (data === null) {
    return null;
  }
  const rawTs = data.ts;
  const ts = typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : null;
  return { data, ts, mtimeMs };
}

export function clearDaemonBootError(runtimeDir: string): void {
  const p = resolveDaemonBootErrorPath(runtimeDir);
  try {
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
    }
  } catch {
    // Ignore missing/locked boot error file.
  }
}

const DAEMON_START_LOCK_STALE_SEC = 70;

export interface AcquireDaemonStartLockOptions {
  readonly tryAcquire?: ((lockPath: string, staleSec: number) => string | null) | undefined;
}

/**
 * The start lock's release token, or `null` while another CLI holds the lock (`EEXIST`).
 * Real filesystem errors (`EACCES`, `EROFS`, `ENOSPC`, etc.) propagate instead of being
 * misreported as lock contention.
 */
export function acquireDaemonStartLock(
  runtimeDir: string,
  options: AcquireDaemonStartLockOptions = {},
): string | null {
  const rtDir = ensureWritableDir(runtimeDir, { checkWrite: true });
  const acquireFn = options.tryAcquire ?? tryAcquireFileLock;
  try {
    return acquireFn(resolveDaemonLockPath(rtDir), DAEMON_START_LOCK_STALE_SEC);
  } catch (err) {
    if (isRecord(err) && err.code === "EEXIST") {
      return null;
    }
    throw err;
  }
}

export function releaseDaemonStartLock(runtimeDir: string, token: string): void {
  releaseFileLock(resolveDaemonLockPath(runtimeDir), token);
}

export interface DaemonSpawnCommandSpec {
  readonly exePath: string;
  readonly args: readonly string[];
}

function resolveDefaultCliEntryScript(): string | undefined {
  if (isRunningAsSea()) {
    return undefined;
  }
  try {
    const candidate = fileURLToPath(new URL("../cli/index.js", import.meta.url));
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // Fallback to process.argv[1].
  }
  const arg1 = process.argv[1];
  if (arg1 !== undefined && arg1.length > 0 && fs.existsSync(arg1)) {
    return path.resolve(arg1);
  }
  return undefined;
}

export function buildDaemonSpawnCommand(options: {
  readonly runtimeDir: string;
  readonly engineDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly port?: number | undefined;
  readonly execPath?: string | undefined;
  readonly cliScriptPath?: string | undefined;
}): DaemonSpawnCommandSpec {
  const exePath = resolveRealExecPath(options.execPath);
  const scriptPath = options.cliScriptPath ?? resolveDefaultCliEntryScript();
  const args: string[] = [];
  if (scriptPath !== undefined) {
    args.push(scriptPath);
  }
  args.push("_daemon", "--runtime-dir", path.resolve(options.runtimeDir));
  if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    args.push("--engine-dir", path.resolve(options.engineDir));
  }
  if (options.luaDir !== undefined && options.luaDir.trim().length > 0) {
    args.push("--lua-dir", path.resolve(options.luaDir));
  }
  if (options.dataDir !== undefined && options.dataDir.trim().length > 0) {
    args.push("--data-dir", path.resolve(options.dataDir));
  }
  if (options.port !== undefined && options.port > 0) {
    args.push("--port", String(options.port));
  }
  return { exePath, args };
}

/**
 * Spawn background hidden daemon:
 * - Scrubs Trade2 session cookies (`POB2_POESESSID`, `POB2_POE_COOKIE`, `POB2_CN_POESESSID`) before spawn.
 * - Windows (`win32`): uses `@pob4agents/lua-bridge` `spawnHiddenWinProcess`
 *   (`CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB`, fallback without breakaway on Win32 error 5, NEVER `DETACHED_PROCESS`).
 * - POSIX: detached `spawn` redirected to `daemon_poe2.log` + `unref()`.
 */
export function spawnHiddenDaemon(options: {
  readonly runtimeDir: string;
  readonly engineDir?: string | undefined;
  readonly luaDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly port?: number | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly execPath?: string | undefined;
  readonly cliScriptPath?: string | undefined;
}): number {
  const rtDir = ensureWritableDir(options.runtimeDir, { checkWrite: true });
  const platform = options.platform ?? process.platform;
  const spec = buildDaemonSpawnCommand(options);
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...options.env };
  const cleanEnv = stripSessionSecretsFromEnv(mergedEnv);

  // Inject the packaged assets/ssot root into the background _daemon env when not explicitly
  // overridden, so daemon & worker threads find every SSOT asset from any working directory.
  if (!cleanEnv.POB2_ASSETS_DIR?.trim()) {
    const packagedSsot = resolvePackagedSsotRoot(spec.exePath);
    if (packagedSsot !== undefined) {
      cleanEnv.POB2_ASSETS_DIR = packagedSsot;
    }
  }

  if (platform === "win32") {
    return spawnHiddenWinProcess(spec.exePath, spec.args, {
      cwd: rtDir,
      env: cleanEnv,
    });
  }

  const logPath = resolveDaemonLogPath(rtDir);
  const logFd = fs.openSync(logPath, "a", 0o600);
  try {
    const child = spawn(spec.exePath, [...spec.args], {
      cwd: rtDir,
      env: cleanEnv,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    child.unref();
    if (child.pid === undefined || child.pid <= 0) {
      throw new AppError(
        "POE2-DAEMON-ERROR",
        "DaemonError",
        "Failed to spawn background PoB2 daemon process.",
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    return child.pid;
  } finally {
    fs.closeSync(logFd);
  }
}

export { isPidAlive };
