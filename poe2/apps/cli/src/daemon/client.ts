// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, GAME_ID, isRecord } from "@pob4agents/core";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveRuntimeDir } from "@pob4agents/platform";
import {
  DAEMON_PROTOCOL_VERSION,
  type DaemonRpcAction,
  type DaemonRpcParams,
  type DaemonStateFile,
} from "@pob4agents/schema";
import { CLI_VERSION } from "../version.js";
import {
  daemonTransportError,
  type HttpRpcReply,
  httpPostRpc,
  isConnectionRefused,
  sleep,
  unwrapRpcReply,
} from "./client_http.js";
import {
  acquireDaemonStartLock,
  clearDaemonBootClaim,
  clearDaemonBootError,
  DAEMON_BOOT_CLAIM_MAX_AGE_MS,
  type DaemonBootErrorSnapshot,
  isPidAlive,
  readDaemonBootClaim,
  readDaemonBootErrorSnapshot,
  readDaemonState,
  releaseDaemonStartLock,
  removeDaemonStateIfOwned,
  resolveDaemonStatePath,
  spawnHiddenDaemon,
  writeDaemonBootClaim,
} from "./runtime.js";
import { removeSlotRecoveryFile, removeSlotRecoveryFileIfOwned } from "./slot_recovery.js";
import type { DaemonClientOptions } from "./types.js";

export { type HttpRpcReply, httpPostRpc };

async function probeDaemon(
  state: DaemonStateFile,
  timeoutMs = 5_000,
): Promise<Record<string, unknown> | null> {
  if (!isPidAlive(state.pid)) {
    return null;
  }
  try {
    const reply = await httpPostRpc(
      state.host,
      state.port,
      state.token,
      { action: "status", params: {} },
      timeoutMs,
    );
    if (reply.statusCode === 200 && reply.body.ok === true && isRecord(reply.body.result)) {
      return reply.body.result;
    }
  } catch {
    return null;
  }
  return null;
}

/** Whether a daemon speaks this CLI's RPC: same protocol and CLI version. */
export function isCompatibleDaemon(state: DaemonStateFile): boolean {
  return state.protocol === DAEMON_PROTOCOL_VERSION && state.cli_version === CLI_VERSION;
}

/**
 * Ask a daemon from another CLI version (left running across an upgrade) to
 * stop, and forget it. It is never killed: its pid may already belong to
 * another process, and one still busy idles out on its own.
 */
async function retireDaemon(runtimeDir: string, state: DaemonStateFile): Promise<void> {
  try {
    await httpPostRpc(state.host, state.port, state.token, { action: "stop", params: {} }, 5_000);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && isPidAlive(state.pid)) {
      await sleep(50);
    }
  } catch {
    // Unreachable or refusing: nothing more to ask of it.
  }
  removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
}

/** Whether a live daemon of this CLI version is running (an older one is retired). */
export async function hasRunningDaemon(options: DaemonClientOptions = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runtimeDir = resolveRuntimeDir(options.runtimeDir, { env, platform });
  const state = await readUsableDaemonState(runtimeDir, true);
  if (state === null) {
    return false;
  }
  // A live pid may belong to another process now, so ask the port. Only a
  // refusal or a non-PoB2 answer proves no daemon holds the engine; one that
  // is busy must not have the engine swapped under it.
  try {
    const reply = await httpPostRpc(
      state.host,
      state.port,
      state.token,
      { action: "ping", params: {} },
      5_000,
    );
    // 401/403: a PoB2 daemon of another runtime dir now holds the port.
    return reply.body.game === GAME_ID && reply.statusCode !== 401 && reply.statusCode !== 403;
  } catch (err) {
    if (isConnectionRefused(err)) {
      return false;
    }
    throw new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `The PoB2 daemon (pid ${state.pid}) is not answering.`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Wait for it to finish, or run 'pob2 stop', then retry.",
      },
    );
  }
}

/**
 * The recorded daemon if it is alive and compatible, else null. A dead one is
 * forgotten; a live one of another version is retired only when `retire` is
 * set (a caller about to start its own), never by a look that starts nothing.
 */
async function readUsableDaemonState(
  runtimeDir: string,
  retire: boolean,
): Promise<DaemonStateFile | null> {
  const state = readDaemonState(runtimeDir);
  if (state === null) {
    return null;
  }
  if (!isPidAlive(state.pid)) {
    removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
    return null;
  }
  if (isCompatibleDaemon(state)) {
    return state;
  }
  if (retire) {
    await retireDaemon(runtimeDir, state);
  }
  return null;
}

function handshakeOf(state: DaemonStateFile): Record<string, unknown> {
  return {
    ...(state.protocol !== undefined ? { protocol: state.protocol } : {}),
    ...(state.cli_version !== undefined ? { cliVersion: state.cli_version } : {}),
  };
}

function isFreshDaemonBootError(
  bootErr: DaemonBootErrorSnapshot,
  waitStartedAtMs: number,
  initialBootErr: DaemonBootErrorSnapshot | null,
  ownsLock: boolean,
): boolean {
  if (ownsLock) {
    return true;
  }
  if (bootErr.ts !== null && bootErr.ts < waitStartedAtMs) {
    return false;
  }
  if (bootErr.ts === null && bootErr.mtimeMs < waitStartedAtMs) {
    return false;
  }
  if (
    initialBootErr !== null &&
    bootErr.mtimeMs <= initialBootErr.mtimeMs &&
    bootErr.ts === initialBootErr.ts &&
    bootErr.data.error === initialBootErr.data.error
  ) {
    return false;
  }
  return true;
}

function throwBootError(bootErr: DaemonBootErrorSnapshot): never {
  const msg =
    typeof bootErr.data.error === "string"
      ? bootErr.data.error
      : "PoB2 daemon failed during startup.";
  throw new AppError("POE2-DAEMON-ERROR", "DaemonError", msg, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
  });
}

async function probeCompatibleDaemon(runtimeDir: string): Promise<{
  readonly state: DaemonStateFile;
  readonly statusResult: Record<string, unknown>;
} | null> {
  const state = readDaemonState(runtimeDir);
  if (state === null || !isCompatibleDaemon(state)) {
    return null;
  }
  const probed = await probeDaemon(state, 3_000);
  return probed !== null ? { state, statusResult: probed } : null;
}

function isLiveBootClaim(
  claim: { readonly pid: number; readonly ts: number },
  nowMs = Date.now(),
): boolean {
  return claim.pid > 0 && nowMs - claim.ts < DAEMON_BOOT_CLAIM_MAX_AGE_MS && isPidAlive(claim.pid);
}

async function ensureDaemonStarted(
  runtimeDir: string,
  options: DaemonClientOptions,
): Promise<{ readonly state: DaemonStateFile; readonly statusResult: Record<string, unknown> }> {
  const waitStartedAtMs = Date.now();
  let bootWindowStartMs = waitStartedAtMs;
  let initialBootErr = readDaemonBootErrorSnapshot(runtimeDir);
  let lockToken = acquireDaemonStartLock(runtimeDir);
  const startupTimeoutMs = options.startupTimeoutMs ?? 20_000;
  let activeBootingPid: number | null = null;
  let spawnedByUs = false;

  const ensureBootingUnderHeldLock = async (): Promise<{
    readonly state: DaemonStateFile;
    readonly statusResult: Record<string, unknown>;
  } | null> => {
    // Always re-check an existing healthy daemon before spawning.
    const existing = await probeCompatibleDaemon(runtimeDir);
    if (existing !== null) {
      clearDaemonBootClaim(runtimeDir, existing.state.pid);
      return existing;
    }
    // If a previously spawned _daemon is still alive and booting (e.g. an earlier
    // starter timed out and released the lock), wait for it instead of spawning a duplicate.
    const existingClaim = readDaemonBootClaim(runtimeDir);
    if (existingClaim !== null) {
      if (isLiveBootClaim(existingClaim)) {
        activeBootingPid = existingClaim.pid;
        bootWindowStartMs = Math.min(bootWindowStartMs, existingClaim.ts);
        return null;
      }
      clearDaemonBootClaim(runtimeDir, existingClaim.pid);
    }
    initialBootErr = null;
    clearDaemonBootError(runtimeDir);
    const childPid = spawnHiddenDaemon({
      runtimeDir,
      engineDir: options.engineDir,
      luaDir: options.luaDir,
      dataDir: options.dataDir,
      env: options.env,
      platform: options.platform,
      execPath: options.execPath,
      cliScriptPath: options.cliScriptPath,
    });
    writeDaemonBootClaim(runtimeDir, { pid: childPid, ts: Date.now() });
    activeBootingPid = childPid;
    spawnedByUs = true;
    return null;
  };

  try {
    if (lockToken !== null) {
      const existing = await ensureBootingUnderHeldLock();
      if (existing !== null) {
        return existing;
      }
    }

    const deadline = Date.now() + startupTimeoutMs;
    let pollDelayMs = 25;
    while (Date.now() < deadline) {
      const bootErr = readDaemonBootErrorSnapshot(runtimeDir);
      if (bootErr === null) {
        initialBootErr = null;
      } else if (isFreshDaemonBootError(bootErr, bootWindowStartMs, initialBootErr, spawnedByUs)) {
        if (activeBootingPid !== null) {
          clearDaemonBootClaim(runtimeDir, activeBootingPid);
        }
        throwBootError(bootErr);
      }

      const ready = await probeCompatibleDaemon(runtimeDir);
      if (ready !== null) {
        clearDaemonBootClaim(runtimeDir, ready.state.pid);
        return ready;
      }

      if (lockToken !== null && activeBootingPid !== null && !isPidAlive(activeBootingPid)) {
        const exitedPid = activeBootingPid;
        activeBootingPid = null;
        clearDaemonBootClaim(runtimeDir, exitedPid);
        // Re-check once after exit in case daemon_boot_error.json or state arrived right before exit.
        const postExitBootErr = readDaemonBootErrorSnapshot(runtimeDir);
        if (
          postExitBootErr !== null &&
          isFreshDaemonBootError(postExitBootErr, bootWindowStartMs, initialBootErr, spawnedByUs)
        ) {
          throwBootError(postExitBootErr);
        }
        const postExitReady = await probeCompatibleDaemon(runtimeDir);
        if (postExitReady !== null) {
          return postExitReady;
        }
        if (spawnedByUs) {
          throw new AppError(
            "POE2-DAEMON-ERROR",
            "DaemonError",
            `PoB2 daemon (pid ${exitedPid}) exited during startup without becoming ready.`,
            {
              exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
              hint: "Check daemon_poe2.log in the runtime dir, then retry.",
            },
          );
        }
        const respawned = await ensureBootingUnderHeldLock();
        if (respawned !== null) {
          return respawned;
        }
        pollDelayMs = 25;
        continue;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        break;
      }
      await sleep(Math.min(pollDelayMs, remainingMs));

      if (lockToken === null && Date.now() < deadline) {
        pollDelayMs = Math.min(200, pollDelayMs * 2);
        const retryToken = acquireDaemonStartLock(runtimeDir);
        if (retryToken !== null) {
          lockToken = retryToken;
          // Double-check for a fresh boot error or healthy daemon written right before release.
          const postLockBootErr = readDaemonBootErrorSnapshot(runtimeDir);
          if (
            postLockBootErr !== null &&
            isFreshDaemonBootError(postLockBootErr, waitStartedAtMs, initialBootErr, false)
          ) {
            throwBootError(postLockBootErr);
          }
          const existing = await ensureBootingUnderHeldLock();
          if (existing !== null) {
            return existing;
          }
          pollDelayMs = 25;
        }
      }
    }

    throw new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `Timed out after ${startupTimeoutMs}ms waiting for PoB2 daemon to start.`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  } finally {
    if (lockToken !== null) {
      releaseDaemonStartLock(runtimeDir, lockToken);
    }
  }
}

/** Sends `action` with `params`, typed by the action table the daemon validates against. */
export async function callDaemon<A extends DaemonRpcAction>(
  action: A,
  params: DaemonRpcParams<A>,
  options: DaemonClientOptions = {},
): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runtimeDir = resolveRuntimeDir(options.runtimeDir, { env, platform });
  const timeoutMs = options.timeoutMs ?? 60_000;

  const existingState = await readUsableDaemonState(runtimeDir, options.autoStart !== false);
  if (existingState !== null) {
    try {
      const reply = await httpPostRpc(
        existingState.host,
        existingState.port,
        existingState.token,
        { action, params },
        timeoutMs,
      );
      if (reply.statusCode === 401 || reply.statusCode === 403 || reply.statusCode === 404) {
        removeDaemonStateIfOwned(runtimeDir, existingState.pid, existingState.token);
      } else {
        return unwrapRpcReply(reply);
      }
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      // Only a refused connection proves the request never reached a daemon.
      // A reset or hang-up can come after the daemon started the action, so
      // starting another daemon and resending could run it twice.
      if (!isConnectionRefused(err)) {
        throw daemonTransportError(action, err);
      }
      removeDaemonStateIfOwned(runtimeDir, existingState.pid, existingState.token);
    }
  }

  if (options.autoStart === false) {
    throw new AppError("POE2-DAEMON-ERROR", "DaemonError", "PoB2 daemon is not running.", {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Run 'pob2 status' (without --no-start) or 'pob2 serve' to start the daemon.",
    });
  }

  const started = await ensureDaemonStarted(runtimeDir, options);
  if (action === "status") {
    return started.statusResult;
  }
  let reply: HttpRpcReply;
  try {
    reply = await httpPostRpc(
      started.state.host,
      started.state.port,
      started.state.token,
      { action, params },
      timeoutMs,
    );
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw daemonTransportError(action, err);
  }
  return unwrapRpcReply(reply);
}

export async function getDaemonStatus(
  options: DaemonClientOptions = {},
): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runtimeDir = resolveRuntimeDir(options.runtimeDir, { env, platform });
  const stateFile = resolveDaemonStatePath(runtimeDir);
  const engineDir = options.engineDir ?? resolveEngineRoot(runtimeDir, { env, platform });

  const autoStart = options.autoStart !== false;
  if (!autoStart) {
    // Report a daemon of another version as it is; only a start replaces it.
    const recorded = readDaemonState(runtimeDir);
    if (recorded !== null && isPidAlive(recorded.pid) && !isCompatibleDaemon(recorded)) {
      return {
        ok: true,
        game: GAME_ID,
        pid: recorded.pid,
        alive: true,
        compatible: false,
        stateFile,
        engineDir: recorded.pob_dir,
        ...handshakeOf(recorded),
      };
    }
  }
  const state = await readUsableDaemonState(runtimeDir, autoStart);
  if (state !== null) {
    const probed = await probeDaemon(state, options.timeoutMs ?? 5_000);
    if (probed !== null) {
      return {
        ...probed,
        ok: true,
        game: GAME_ID,
        alive: true,
        compatible: true,
        stateFile,
        ...handshakeOf(state),
      };
    }
    if (!isPidAlive(state.pid)) {
      removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
    }
  }

  if (!autoStart) {
    return {
      ok: true,
      game: GAME_ID,
      pid: null,
      alive: false,
      winLuaHost: platform === "win32",
      stateFile,
      engineDir,
      runtimeDir,
      main: {
        alive: false,
        hasLoadedBuild: false,
        buildInfo: null,
        hello: null,
      },
    };
  }

  const started = await ensureDaemonStarted(runtimeDir, options);
  return {
    ...started.statusResult,
    ok: true,
    game: GAME_ID,
    alive: true,
    compatible: true,
    stateFile,
    ...handshakeOf(started.state),
  };
}

export async function stopDaemon(
  options: DaemonClientOptions = {},
): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runtimeDir = resolveRuntimeDir(options.runtimeDir, { env, platform });
  const state = readDaemonState(runtimeDir);
  if (state === null) {
    removeSlotRecoveryFile(runtimeDir);
    return { ok: true, game: GAME_ID, stopped: false, pid: null };
  }

  if (!isPidAlive(state.pid)) {
    removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
    removeSlotRecoveryFileIfOwned(runtimeDir, { pid: state.pid, token: state.token });
    return { ok: true, game: GAME_ID, stopped: false, pid: null, staleCleaned: true };
  }

  try {
    const reply = await httpPostRpc(
      state.host,
      state.port,
      state.token,
      { action: "stop", params: {} },
      options.timeoutMs ?? 10_000,
    );
    if (reply.statusCode === 200 && reply.body.ok === true) {
      if (state.pid !== process.pid) {
        const waitDeadline = Date.now() + 2_000;
        while (Date.now() < waitDeadline && isPidAlive(state.pid)) {
          await sleep(30);
        }
      }
      removeSlotRecoveryFileIfOwned(runtimeDir, { pid: state.pid, token: state.token });
      return { ok: true, game: GAME_ID, stopped: true, pid: state.pid };
    }
    // Our daemon always answers with game "poe2", even with its token
    // rejected (401/403); anything else means another server took the port.
    if (reply.body.game !== GAME_ID || reply.statusCode === 401 || reply.statusCode === 403) {
      removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
      removeSlotRecoveryFileIfOwned(runtimeDir, { pid: state.pid, token: state.token });
      return { ok: true, game: GAME_ID, stopped: false, pid: null, staleCleaned: true };
    }
    throw new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `The PoB2 daemon (pid ${state.pid}) did not accept 'stop' (HTTP ${reply.statusCode}).`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Run 'pob2 status' to check it, then retry.",
      },
    );
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    // Keep the record of a daemon that is alive but unreachable, or the next
    // command would start a second one beside it.
    if (!isConnectionRefused(err)) {
      throw daemonTransportError("stop", err);
    }
    removeDaemonStateIfOwned(runtimeDir, state.pid, state.token);
    removeSlotRecoveryFileIfOwned(runtimeDir, { pid: state.pid, token: state.token });
    return { ok: true, game: GAME_ID, stopped: false, pid: null, staleCleaned: true };
  }
}
