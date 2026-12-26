// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import { AppError, EXIT_CODES, GAME_ID, isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveRuntimeDir } from "@pob4agents/platform";
import {
  DAEMON_MAX_RPC_BODY_BYTES,
  DAEMON_PROTOCOL_VERSION,
  type DaemonRpcAction,
  type DaemonRpcParams,
  type DaemonStateFile,
  ErrorCategorySchema,
  ErrorCodeSchema,
} from "@pob4agents/schema";
import { CLI_VERSION } from "../version.js";
import {
  acquireDaemonStartLock,
  clearDaemonBootError,
  type DaemonBootErrorSnapshot,
  isPidAlive,
  readDaemonBootErrorSnapshot,
  readDaemonState,
  releaseDaemonStartLock,
  removeDaemonStateIfOwned,
  resolveDaemonStatePath,
  spawnHiddenDaemon,
} from "./runtime.js";
import { removeSlotRecoveryFile } from "./slot_recovery.js";
import type { DaemonClientOptions } from "./types.js";

export interface HttpRpcReply {
  readonly statusCode: number;
  readonly body: Record<string, unknown>;
}

export function httpPostRpc(
  host: string,
  port: number,
  token: string,
  payload: Readonly<Record<string, unknown>>,
  timeoutMs = 30_000,
): Promise<HttpRpcReply> {
  return new Promise<HttpRpcReply>((resolve, reject) => {
    const encoded = Buffer.from(JSON.stringify(payload), "utf8");
    // The daemon drops a larger body unread; refusing it here keeps that from
    // looking like a lost connection mid-action.
    if (encoded.length > DAEMON_MAX_RPC_BODY_BYTES) {
      reject(
        new AppError(
          "POE2-INPUT-TOO-LARGE",
          "InvalidArgs",
          `The '${String(payload.action)}' request is ${encoded.length} bytes; the PoB2 daemon accepts at most ${DAEMON_MAX_RPC_BODY_BYTES}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
      return;
    }
    const req = http.request(
      {
        hostname: host,
        port,
        path: "/rpc",
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(encoded.length),
          [TOKEN_HEADER]: token,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
        });
        res.on("error", (err) => {
          reject(err);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const statusCode = res.statusCode ?? 0;
          try {
            const parsed: unknown = text.trim().length > 0 ? JSON.parse(text) : {};
            resolve({
              statusCode,
              body: isRecord(parsed) ? parsed : { ok: false, error: `HTTP ${statusCode}` },
            });
          } catch {
            resolve({
              statusCode,
              body: { ok: false, error: `Invalid JSON response (HTTP ${statusCode})` },
            });
          }
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(
        new AppError(
          "POE2-DAEMON-ERROR",
          "DaemonError",
          `Daemon RPC timed out after ${timeoutMs}ms`,
          {
            exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
            hint: "The daemon may still be running the action; check with 'pob2 status' before retrying.",
          },
        ),
      );
    });
    req.on("error", (err) => {
      reject(err);
    });
    req.write(encoded);
    req.end();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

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
  removeDaemonStateIfOwned(runtimeDir, state.pid);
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
    removeDaemonStateIfOwned(runtimeDir, state.pid);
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

function unwrapRpcReply(reply: HttpRpcReply): Record<string, unknown> {
  if (reply.statusCode === 200 && reply.body.ok === true && isRecord(reply.body.result)) {
    return reply.body.result;
  }
  const msg =
    typeof reply.body.error === "string" && reply.body.error.length > 0
      ? reply.body.error
      : `PoB2 daemon RPC failed (HTTP ${reply.statusCode}).`;
  const parsedCode = ErrorCodeSchema.safeParse(reply.body.code);
  const parsedKind = ErrorCategorySchema.safeParse(reply.body.errorKind);
  const isGateErr = parsedCode.success && parsedCode.data === "RED_TEXT_GATE_REQUIRED";
  const isRequestErr =
    reply.statusCode === 400 ||
    reply.statusCode === 403 ||
    (parsedCode.success && parsedCode.data === "POE2-CROSS-GAME-BLOCK");
  const code = parsedCode.success
    ? parsedCode.data
    : isRequestErr
      ? "POE2-INVALID-ARGS"
      : "POE2-DAEMON-ERROR";
  const category = parsedKind.success
    ? parsedKind.data
    : isGateErr
      ? "RedTextGateRequired"
      : isRequestErr
        ? "InvalidArgs"
        : "DaemonError";
  const hint = typeof reply.body.hint === "string" ? reply.body.hint : undefined;
  const remediation =
    typeof reply.body.remediation === "string" ? reply.body.remediation : undefined;
  const equivalentCommand =
    typeof reply.body.equivalentCommand === "string" ? reply.body.equivalentCommand : undefined;
  const ruleId = typeof reply.body.ruleId === "string" ? reply.body.ruleId : undefined;
  const details = isRecord(reply.body.details) ? reply.body.details : undefined;
  throw new AppError(code, category, msg, {
    exitCode: isGateErr
      ? EXIT_CODES.RED_TEXT_GATE_REQUIRED
      : isRequestErr
        ? EXIT_CODES.INVALID_ARGS
        : EXIT_CODES.ENGINE_UNAVAILABLE,
    ...(hint !== undefined ? { hint } : {}),
    ...(remediation !== undefined ? { remediation } : {}),
    ...(equivalentCommand !== undefined ? { equivalentCommand } : {}),
    ...(ruleId !== undefined ? { ruleId } : {}),
    ...(details !== undefined ? { details } : {}),
  });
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

async function ensureDaemonStarted(
  runtimeDir: string,
  options: DaemonClientOptions,
): Promise<{ readonly state: DaemonStateFile; readonly statusResult: Record<string, unknown> }> {
  const waitStartedAtMs = Date.now();
  let initialBootErr = readDaemonBootErrorSnapshot(runtimeDir);
  const lockToken = acquireDaemonStartLock(runtimeDir);
  const startupTimeoutMs = options.startupTimeoutMs ?? 20_000;
  try {
    if (lockToken !== null) {
      initialBootErr = null;
      // Another CLI may have started one between our look and the lock.
      const current = readDaemonState(runtimeDir);
      if (current !== null && isCompatibleDaemon(current)) {
        const probed = await probeDaemon(current, 3_000);
        if (probed !== null) {
          return { state: current, statusResult: probed };
        }
      }
      clearDaemonBootError(runtimeDir);
      spawnHiddenDaemon({
        runtimeDir,
        engineDir: options.engineDir,
        luaDir: options.luaDir,
        dataDir: options.dataDir,
        env: options.env,
        platform: options.platform,
        execPath: options.execPath,
        cliScriptPath: options.cliScriptPath,
      });
    }

    const deadline = Date.now() + startupTimeoutMs;
    let pollDelayMs = 25;
    while (Date.now() < deadline) {
      const bootErr = readDaemonBootErrorSnapshot(runtimeDir);
      if (bootErr === null) {
        initialBootErr = null;
      } else if (
        isFreshDaemonBootError(bootErr, waitStartedAtMs, initialBootErr, lockToken !== null)
      ) {
        const msg =
          typeof bootErr.data.error === "string"
            ? bootErr.data.error
            : "PoB2 daemon failed during startup.";
        throw new AppError("POE2-DAEMON-ERROR", "DaemonError", msg, {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        });
      }
      const state = readDaemonState(runtimeDir);
      if (state !== null && isCompatibleDaemon(state)) {
        const probed = await probeDaemon(state, 3_000);
        if (probed !== null) {
          return { state, statusResult: probed };
        }
      }
      await sleep(pollDelayMs);
      if (lockToken === null) {
        pollDelayMs = Math.min(100, pollDelayMs + 25);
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
        removeDaemonStateIfOwned(runtimeDir, existingState.pid);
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
      removeDaemonStateIfOwned(runtimeDir, existingState.pid);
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

function isConnectionRefused(err: unknown): boolean {
  return err instanceof Error && Reflect.get(err, "code") === "ECONNREFUSED";
}

function daemonTransportError(action: string, err: unknown): AppError {
  const detail = err instanceof Error ? err.message : String(err);
  if (isConnectionRefused(err)) {
    return new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `The PoB2 daemon refused the connection for '${action}' (${detail}); it did not run it and may have exited.`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Check daemon_poe2.log in the runtime dir, then retry.",
      },
    );
  }
  return new AppError(
    "POE2-DAEMON-ERROR",
    "DaemonError",
    `Lost the connection to the PoB2 daemon during '${action}' (${detail}). The daemon may still be running it.`,
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Run 'pob2 status' to check the daemon before retrying.",
    },
  );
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
      removeDaemonStateIfOwned(runtimeDir, state.pid);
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
  removeSlotRecoveryFile(runtimeDir);
  const state = readDaemonState(runtimeDir);
  if (state === null) {
    return { ok: true, game: GAME_ID, stopped: false, pid: null };
  }

  if (!isPidAlive(state.pid)) {
    removeDaemonStateIfOwned(runtimeDir, state.pid);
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
      return { ok: true, game: GAME_ID, stopped: true, pid: state.pid };
    }
    // Our daemon always answers with game "poe2", even with its token
    // rejected (401/403); anything else means another server took the port.
    if (reply.body.game !== GAME_ID || reply.statusCode === 401 || reply.statusCode === 403) {
      removeDaemonStateIfOwned(runtimeDir, state.pid);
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
    removeDaemonStateIfOwned(runtimeDir, state.pid);
    return { ok: true, game: GAME_ID, stopped: false, pid: null, staleCleaned: true };
  }
}
