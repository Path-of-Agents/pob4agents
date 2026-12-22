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
  clearDaemonBootError,
  readDaemonState,
  removeDaemonStateIfOwned,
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
): void {
  const safePayload = redactJsonValue(payload);
  const body = Buffer.from(JSON.stringify(safePayload), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
  });
  res.end(body);
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.length;
      if (total > DAEMON_MAX_RPC_BODY_BYTES) {
        reject(
          new AppError(
            "POE2-INVALID-ARGS",
            "InvalidArgs",
            `RPC request body exceeded ${DAEMON_MAX_RPC_BODY_BYTES} bytes.`,
            { exitCode: EXIT_CODES.INVALID_ARGS },
          ),
        );
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      reject(err);
    });
  });
}

async function handleRpcRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  manager: DaemonManager,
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
    const rawBody = await readRequestBody(req);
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
    sendJson(res, 200, { ok: true, game: GAME_ID, result });
  } catch (err) {
    const appErr = toAppError(err);
    const statusCode = appErr.exitCode >= EXIT_CODES.ENGINE_UNAVAILABLE ? 500 : 400;
    sendJson(res, statusCode, {
      ...appErr.toCliErrorEnvelope(),
      error: redactSecrets(appErr.message),
    });
  }
}

export async function startDaemonServer(
  options: DaemonServerOptions,
): Promise<RunningDaemonServer> {
  const env = options.env ?? process.env;
  // Guard against hijacking a PoE1 runtime directory before starting
  readDaemonState(options.runtimeDir);
  clearDaemonBootError(options.runtimeDir);

  const token = options.token ?? crypto.randomBytes(32).toString("hex");
  // Constructing the manager checks every RPC action has a handler; a failure there is a boot
  // error too, so the waiting client reads it instead of timing out.
  let manager: DaemonManager;
  try {
    const { DaemonManager: DaemonManagerCtor } = await import("./manager.js");
    manager = new DaemonManagerCtor({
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
    await manager.start();
  } catch (err) {
    const appErr = toAppError(err);
    writeDaemonBootError(options.runtimeDir, {
      game: GAME_ID,
      code: appErr.code,
      error: redactSecrets(appErr.message),
      ts: Date.now(),
    });
    throw appErr;
  }

  const host = resolveDaemonHost(options.host, env);
  const requestedPort = resolveDaemonPort(options.port, env);

  const httpServer = http.createServer((req, res) => {
    void handleRpcRequest(req, res, manager);
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = addr !== null && typeof addr === "object" ? addr.port : requestedPort;

  const state: DaemonStateFile = {
    game: GAME_ID,
    pid: process.pid,
    host,
    port: actualPort,
    token,
    started_at: manager.startedAt,
    pob_dir: manager.engineDir,
    protocol: DAEMON_PROTOCOL_VERSION,
    cli_version: CLI_VERSION,
  };
  const stateFile = writeDaemonState(options.runtimeDir, state);
  if (options.prewarmMainWorker === true && options.warmMainWorker !== true) {
    manager.scheduleSlotPrewarm("main");
  }

  let idleTimer: ReturnType<typeof setInterval> | null = null;
  if (!manager.disableGlobalIdle) {
    idleTimer = setInterval(() => {
      if (manager.isIdle()) {
        void manager.shutdownAll();
      }
    }, 15_000);
    idleTimer.unref();
  }

  let closed = false;
  const closeHttpServer = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    if (idleTimer !== null) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    removeDaemonStateIfOwned(options.runtimeDir, process.pid);
    await new Promise<void>((resolve) => {
      httpServer.close(() => {
        resolve();
      });
    });
  };

  manager.setShutdownHook(closeHttpServer);

  if (options.announceStderr !== undefined) {
    options.announceStderr(
      `pob2 daemon listening on ${host}:${actualPort} (pid=${process.pid}, runtime=${manager.runtimeDir})\n`,
    );
  }

  return {
    host,
    port: actualPort,
    token,
    pid: process.pid,
    stateFile: resolveDaemonStatePath(options.runtimeDir) || stateFile,
    state,
    httpServer,
    async stop(): Promise<void> {
      await manager.shutdownAll();
      await closeHttpServer();
    },
  };
}

export async function runDaemonUntilStopped(options: DaemonServerOptions): Promise<void> {
  const running = await startDaemonServer(options);
  const isBackground = options.disableGlobalIdle !== true;
  await new Promise<void>((resolve) => {
    const onSignal = (): void => {
      void running.stop().finally(resolve);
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
    });
  });
}
