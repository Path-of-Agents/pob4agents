// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import http from "node:http";
import {
  AppError,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  redactJsonValue,
  redactSecrets,
  TOKEN_HEADER,
  toAppError,
} from "@pob4agents/core";
import {
  DAEMON_MAX_RPC_BODY_BYTES,
  DAEMON_PROTOCOL_VERSION,
  type DaemonStateFile,
} from "@pob4agents/schema";
import { CLI_VERSION } from "../version.js";
import type { DaemonManager } from "./manager.js";
import {
  appendDaemonLogLine,
  installDaemonProcessLogging,
  isDaemonProcessLoggingActive,
} from "./process_logging.js";
import {
  clearDaemonBootClaim,
  clearDaemonBootError,
  readDaemonState,
  resolveDaemonHost,
  resolveDaemonPort,
  resolveDaemonStatePath,
  writeDaemonBootError,
  writeDaemonState,
} from "./runtime.js";
import type { DaemonServerOptions, RunningDaemonServer } from "./types.js";

const FOREIGN_TOKEN_HEADER = "x-pob-token";
const TOKEN_HEADER_LOWER = TOKEN_HEADER.toLowerCase();
const MAX_JSON_DEPTH = 32;
const DEFAULT_HTTP_HEADERS_TIMEOUT_MS = 10_000;
const DEFAULT_HTTP_BODY_READ_TIMEOUT_MS = 10_000;
const DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 5_000;

class RpcBodyReadTimeoutError extends AppError {
  constructor(timeoutMs: number) {
    super(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `RPC request body read timed out after ${timeoutMs}ms.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

class RpcBodyTooLargeError extends AppError {
  constructor(maxBytes: number) {
    super("POE2-INPUT-TOO-LARGE", "InvalidArgs", `RPC request body exceeded ${maxBytes} bytes.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
}

function timingSafeEquals(actual: string, expected: string): boolean {
  const aBuf = Buffer.from(actual, "utf8");
  const bBuf = Buffer.from(expected, "utf8");
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function readHeaderString(headers: http.IncomingHttpHeaders, name: string): string {
  const val = headers[name];
  if (typeof val === "string") {
    return val;
  }
  if (Array.isArray(val)) {
    return val[0] ?? "";
  }
  return "";
}

function assertMaxJsonDepth(value: unknown, depth = 0): void {
  if (depth > MAX_JSON_DEPTH) {
    throw new AppError(
      "POE2-PROTOCOL-MAX-DEPTH",
      "ProtocolError",
      `RPC payload exceeds maximum JSON nesting depth (${MAX_JSON_DEPTH}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertMaxJsonDepth(item, depth + 1);
    }
    return;
  }
  if (isRecord(value)) {
    for (const val of Object.values(value)) {
      assertMaxJsonDepth(val, depth + 1);
    }
  }
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: Readonly<Record<string, unknown>>,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  const safePayload = redactJsonValue(payload);
  const body = Buffer.from(JSON.stringify(safePayload), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function readRequestBody(
  req: http.IncomingMessage,
  bodyTimeoutMs: number,
  maxBodyBytes: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
    };

    const fail = (err: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.length;
      if (total > maxBodyBytes) {
        req.pause();
        fail(new RpcBodyTooLargeError(maxBodyBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onError = (err: Error): void => {
      fail(err);
    };

    const onClose = (): void => {
      if (!req.complete) {
        fail(
          new AppError(
            "POE2-DAEMON-ERROR",
            "DaemonError",
            "RPC request connection closed before the body finished.",
            { exitCode: EXIT_CODES.INVALID_ARGS },
          ),
        );
      }
    };

    const timer = setTimeout(() => {
      req.pause();
      fail(new RpcBodyReadTimeoutError(bodyTimeoutMs));
    }, bodyTimeoutMs);
    timer.unref();

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

async function handleRpcRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  manager: DaemonManager,
  bodyReadTimeoutMs: number,
  maxBodyBytes: number,
): Promise<void> {
  const foreignToken = readHeaderString(req.headers, FOREIGN_TOKEN_HEADER);
  if (foreignToken.length > 0) {
    sendJson(res, 403, {
      ok: false,
      game: GAME_ID,
      errorKind: "CrossGameBlock",
      code: "POE2-CROSS-GAME-HEADER",
      error: `Received PoE1 auth header 'X-PoB-Token' on a PoE2 daemon; use '${TOKEN_HEADER}'.`,
      ruleId: "DAEMON_CROSS_GAME_TOKEN_HEADER",
    });
    return;
  }

  const token = readHeaderString(req.headers, TOKEN_HEADER_LOWER);
  if (token.length === 0 || !timingSafeEquals(token, manager.token)) {
    sendJson(res, 401, {
      ok: false,
      game: GAME_ID,
      errorKind: "SecurityBlock",
      code: "POE2-UNAUTHORIZED",
      error: `Unauthorized: invalid or missing ${TOKEN_HEADER} header.`,
    });
    return;
  }

  if (req.url !== "/rpc") {
    sendJson(res, 404, {
      ok: false,
      game: GAME_ID,
      errorKind: "InvalidArgs",
      code: "POE2-INVALID-ARGS",
      error: "Not found (expected POST /rpc).",
    });
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, {
      ok: false,
      game: GAME_ID,
      errorKind: "InvalidArgs",
      code: "POE2-INVALID-ARGS",
      error: "Method not allowed (expected POST /rpc).",
    });
    return;
  }

  try {
    const rawBody = await readRequestBody(req, bodyReadTimeoutMs, maxBodyBytes);
    if (rawBody.includes("\u0000")) {
      throw new AppError(
        "POE2-PROTOCOL-NUL-BYTE",
        "ProtocolError",
        "RPC payload contains a forbidden NUL byte.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const parsed: unknown = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    assertMaxJsonDepth(parsed);
    if (!isRecord(parsed)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "RPC request body must be a JSON object.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const rawAction = parsed.action ?? parsed.method;
    const action = typeof rawAction === "string" ? rawAction.trim() : "";
    if (action.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "RPC request must provide non-empty 'action' or 'method'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const paramsVal = parsed.params ?? {};
    if (!isRecord(paramsVal)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "RPC 'params' must be a JSON object.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const result = await manager.dispatch(action, paramsVal);
    sendJson(
      res,
      200,
      { ok: true, game: GAME_ID, result },
      action === "stop" || manager.isStopping() ? { Connection: "close" } : undefined,
    );
  } catch (err) {
    if (err instanceof RpcBodyReadTimeoutError || err instanceof RpcBodyTooLargeError) {
      const statusCode = err instanceof RpcBodyTooLargeError ? 413 : 408;
      res.once("finish", () => {
        req.destroy();
      });
      sendJson(
        res,
        statusCode,
        {
          ...err.toCliErrorEnvelope(),
          error: redactSecrets(err.message),
        },
        { Connection: "close" },
      );
      return;
    }
    const appErr = toAppError(err);
    const statusCode = appErr.exitCode >= EXIT_CODES.ENGINE_UNAVAILABLE ? 500 : 400;
    sendJson(res, statusCode, {
      ...appErr.toCliErrorEnvelope(),
      error: redactSecrets(appErr.message),
    });
  }
}

function computeHttpServerTimeouts(
  headersTimeoutMs: number,
  bodyReadTimeoutMs: number,
): {
  readonly keepAliveTimeout: number;
  readonly headersTimeout: number;
  readonly requestTimeout: number;
  readonly connectionsCheckingInterval: number;
} {
  const headersTimeout = Math.max(50, Math.trunc(headersTimeoutMs));
  const bodyTimeout = Math.max(50, Math.trunc(bodyReadTimeoutMs));
  const keepAliveTimeout =
    headersTimeout > DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS
      ? DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS
      : Math.max(10, Math.floor(headersTimeout / 2));
  const requestTimeout = Math.max(headersTimeout + bodyTimeout, 30_000);
  // Node defaults connectionsCheckingInterval to 30s; cap it below headersTimeout so
  // stalled partial headers are rejected promptly instead of waiting for a 30s sweep.
  const connectionsCheckingInterval = Math.min(5_000, Math.max(50, Math.floor(headersTimeout / 2)));
  return { keepAliveTimeout, headersTimeout, requestTimeout, connectionsCheckingInterval };
}

export async function startDaemonServer(
  options: DaemonServerOptions,
): Promise<RunningDaemonServer> {
  const env = options.env ?? process.env;
  // Guard against hijacking a PoE1 runtime directory before starting
  readDaemonState(options.runtimeDir);
  clearDaemonBootError(options.runtimeDir);

  const token = options.token ?? crypto.randomBytes(32).toString("hex");
  const headersTimeoutMs = options.headersTimeoutMs ?? DEFAULT_HTTP_HEADERS_TIMEOUT_MS;
  const bodyReadTimeoutMs = options.bodyReadTimeoutMs ?? DEFAULT_HTTP_BODY_READ_TIMEOUT_MS;
  const maxBodyBytes = options.maxRpcBodyBytes ?? DAEMON_MAX_RPC_BODY_BYTES;

  // Startup covers manager construction, worker warm-up, HTTP bind/listen, and state-file
  // publication. Any failure records daemon_boot_error.json and releases started resources so
  // waiting clients fail fast instead of timing out for 20s and leaking LuaJIT workers.
  let manager: DaemonManager | undefined;
  let httpServer: http.Server | undefined;
  let serverListening = false;
  let host = "";
  let actualPort = 0;
  let state: DaemonStateFile;
  let stateFile = "";

  try {
    const { DaemonManager: DaemonManagerCtor } = await import("./manager.js");
    const createdManager = new DaemonManagerCtor({
      runtimeDir: options.runtimeDir,
      engineDir: options.engineDir,
      assetsDir: options.assetsDir,
      luaDir: options.luaDir,
      dataDir: options.dataDir,
      token,
      idleTimeoutSec: options.idleTimeoutSec,
      disableGlobalIdle: options.disableGlobalIdle,
      offline: options.offline,
      env,
      platform: options.platform,
      bridgeClientFactory: options.bridgeClientFactory,
      warmMainWorker: options.warmMainWorker,
      maxIdleWorkerRssBytes: options.maxIdleWorkerRssBytes,
      readWorkerRssBytes: options.readWorkerRssBytes,
    });
    manager = createdManager;
    await createdManager.start();

    host = resolveDaemonHost(options.host, env);
    const requestedPort = resolveDaemonPort(options.port, env);

    const timeouts = computeHttpServerTimeouts(headersTimeoutMs, bodyReadTimeoutMs);
    // Keep Node's timeout invariant: keepAliveTimeout < headersTimeout <= requestTimeout.
    const server = http.createServer(
      {
        keepAliveTimeout: timeouts.keepAliveTimeout,
        headersTimeout: timeouts.headersTimeout,
        requestTimeout: timeouts.requestTimeout,
        connectionsCheckingInterval: timeouts.connectionsCheckingInterval,
      },
      (req, res) => {
        void handleRpcRequest(req, res, createdManager, bodyReadTimeoutMs, maxBodyBytes);
      },
    );
    httpServer = server;

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, host, () => {
        server.off("error", reject);
        serverListening = true;
        resolve();
      });
    });

    const addr = server.address();
    actualPort = addr !== null && typeof addr === "object" ? addr.port : requestedPort;

    state = {
      game: GAME_ID,
      pid: process.pid,
      host,
      port: actualPort,
      token,
      started_at: createdManager.startedAt,
      pob_dir: createdManager.engineDir,
      protocol: DAEMON_PROTOCOL_VERSION,
      cli_version: CLI_VERSION,
    };
    stateFile = writeDaemonState(options.runtimeDir, state);
    clearDaemonBootClaim(options.runtimeDir, process.pid);
  } catch (err) {
    const appErr = toAppError(err);
    writeDaemonBootError(options.runtimeDir, {
      game: GAME_ID,
      code: appErr.code,
      error: redactSecrets(appErr.message),
      ts: Date.now(),
    });
    clearDaemonBootClaim(options.runtimeDir, process.pid);
    if (httpServer !== undefined && serverListening) {
      const listeningServer = httpServer;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(fallbackTimer);
          resolve();
        };
        const fallbackTimer = setTimeout(finish, 2_000);
        fallbackTimer.unref();
        listeningServer.close(finish);
        listeningServer.closeIdleConnections?.();
        listeningServer.closeAllConnections?.();
      }).catch(() => undefined);
    }
    if (manager !== undefined) {
      await manager.shutdownAll({ preserveSlotRecovery: true }).catch(() => undefined);
    }
    throw appErr;
  }

  const activeManager = manager;
  const activeServer = httpServer;
  if (options.prewarmMainWorker === true && options.warmMainWorker !== true) {
    activeManager.scheduleSlotPrewarm("main");
  }

  let idleTimer: ReturnType<typeof setInterval> | null = null;
  if (!activeManager.disableGlobalIdle) {
    idleTimer = setInterval(() => {
      if (activeManager.isIdle()) {
        void activeManager.shutdownAll();
      }
    }, 15_000);
    idleTimer.unref();
  }

  let closeHttpPromise: Promise<void> | null = null;
  const closeHttpServer = (): Promise<void> => {
    if (closeHttpPromise !== null) {
      return closeHttpPromise;
    }
    if (idleTimer !== null) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    closeHttpPromise = new Promise<void>((resolve) => {
      activeServer.close(() => {
        resolve();
      });
      activeServer.closeIdleConnections?.();
    });
    return closeHttpPromise;
  };

  // DaemonManager.shutdownAll closes HTTP (+ idle keep-alive connections) and bridgePool
  // BEFORE removing daemon_poe2.json, eliminating shutdown race windows.
  activeManager.setShutdownHook(closeHttpServer);

  const listeningNotice = `pob2 daemon listening on ${host}:${actualPort} (pid=${process.pid}, runtime=${activeManager.runtimeDir})\n`;
  if (options.announceStderr !== undefined) {
    options.announceStderr(listeningNotice);
  }
  if (isDaemonProcessLoggingActive()) {
    appendDaemonLogLine(options.runtimeDir, listeningNotice.trim());
  }

  return {
    host,
    port: actualPort,
    token,
    pid: process.pid,
    stateFile: resolveDaemonStatePath(options.runtimeDir) || stateFile,
    state,
    httpServer: activeServer,
    async stop(): Promise<void> {
      await activeManager.shutdownAll();
    },
  };
}

export async function runDaemonUntilStopped(options: DaemonServerOptions): Promise<void> {
  const isBackground = options.disableGlobalIdle !== true;
  const ownedLogging =
    isBackground && !isDaemonProcessLoggingActive()
      ? installDaemonProcessLogging(options.runtimeDir, { platform: options.platform })
      : null;

  try {
    let running: RunningDaemonServer;
    try {
      running = await startDaemonServer(options);
    } catch (err) {
      if (ownedLogging !== null) {
        ownedLogging.log(`startup failed: ${toAppError(err).message}`);
      } else if (isDaemonProcessLoggingActive()) {
        appendDaemonLogLine(options.runtimeDir, `startup failed: ${toAppError(err).message}`);
      }
      throw err;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        if (isBackground) {
          if (process.platform === "win32") {
            process.off("SIGBREAK", ignoreHangup);
          } else {
            process.off("SIGHUP", ignoreHangup);
          }
        }
        resolve();
      };
      const onSignal = (): void => {
        void running.stop().finally(finish);
      };
      const ignoreHangup = (): void => {
        // Ignore parent console hangup/break signals in background detached daemon mode.
      };
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      if (isBackground) {
        if (process.platform === "win32") {
          process.on("SIGBREAK", ignoreHangup);
        } else {
          process.on("SIGHUP", ignoreHangup);
        }
      }
      running.httpServer.once("close", () => {
        // Wait for full shutdown (bridgePool.closeAll + daemon_poe2.json removal) before exiting.
        void running.stop().finally(finish);
      });
    });
  } finally {
    ownedLogging?.cleanup();
  }
}
