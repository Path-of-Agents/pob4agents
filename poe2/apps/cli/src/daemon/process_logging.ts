// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  DAEMON_BOOT_ERROR_FILENAME,
  DAEMON_LOG_FILENAME,
  GAME_ID,
  redactSecrets,
  toAppError,
} from "@pob4agents/core";
import { atomicWriteJson, ensureWritableDir } from "@pob4agents/platform";

const MAX_FATAL_STACK_CHARS = 4096;

export type DaemonFatalSource = "uncaughtException" | "unhandledRejection" | "startup";

export interface DaemonFatalEventTarget {
  on(event: "uncaughtException", listener: (err: Error) => void): unknown;
  on(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  off(event: "uncaughtException", listener: (err: Error) => void): unknown;
  off(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
}

export interface DaemonProcessLoggingOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly redirectStdio?: boolean | undefined;
  readonly exitOnFatal?: boolean | undefined;
  readonly onFatal?: ((reason: unknown, source: DaemonFatalSource) => void) | undefined;
  readonly targetProcess?: DaemonFatalEventTarget | undefined;
  readonly stdoutStream?: Pick<NodeJS.WriteStream, "write"> | undefined;
  readonly stderrStream?: Pick<NodeJS.WriteStream, "write"> | undefined;
}

export interface DaemonProcessLoggingHandle {
  readonly logPath: string;
  log(message: string): void;
  recordFatal(reason: unknown, source: DaemonFatalSource): void;
  cleanup(): void;
}

let activeProcessLoggingCount = 0;

export function isDaemonProcessLoggingActive(): boolean {
  return activeProcessLoggingCount > 0;
}

export function resolveDaemonLogPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), DAEMON_LOG_FILENAME);
}

export function resolveDaemonBootErrorPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), DAEMON_BOOT_ERROR_FILENAME);
}

export function writeDaemonBootError(
  runtimeDir: string,
  payload: Readonly<Record<string, unknown>>,
): void {
  try {
    const rtDir = ensureWritableDir(runtimeDir, { checkWrite: false });
    atomicWriteJson(resolveDaemonBootErrorPath(rtDir), payload, { mode: 0o600 });
  } catch {
    // Best-effort boot diagnostics.
  }
}

function appendRawToLogFile(logPath: string, text: string): void {
  if (text.length === 0) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, redactSecrets(text), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Best-effort logging; never throw from stdio or fatal handlers.
  }
}

export function appendDaemonLogLine(runtimeDir: string, message: string): void {
  const logPath = resolveDaemonLogPath(runtimeDir);
  const ts = new Date().toISOString();
  const clean = message.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  appendRawToLogFile(logPath, `[${ts}] [pob2-daemon] ${clean}\n`);
}

function createRedirectedWrite(logPath: string): NodeJS.WriteStream["write"] {
  function redirectedWrite(
    chunk: Uint8Array | string,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean {
    const encoding = typeof encodingOrCb === "string" ? encodingOrCb : "utf8";
    const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
    const text =
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString(encoding);
    appendRawToLogFile(logPath, text);
    if (callback !== undefined) {
      callback(null);
    }
    return true;
  }
  return redirectedWrite;
}

function formatBoundedStack(reason: unknown): string | null {
  if (!(reason instanceof Error) || typeof reason.stack !== "string" || reason.stack.length === 0) {
    return null;
  }
  const safe = redactSecrets(reason.stack);
  if (safe.length <= MAX_FATAL_STACK_CHARS) {
    return safe;
  }
  return `${safe.slice(0, MAX_FATAL_STACK_CHARS)}... [truncated]`;
}

/**
 * Initialize background `_daemon` log redirection and fatal error capture:
 * - On Windows (where `spawnHiddenWinProcess` keeps `CREATE_NO_WINDOW | SW_HIDE` with
 *   `bInheritHandles = 0` and null stdio handles), redirects `stdout`/`stderr` writes to
 *   `daemon_poe2.log` so daemon diagnostics are never lost in a zero-log black hole.
 * - Across Windows and POSIX, captures `uncaughtException` and `unhandledRejection` into both
 *   `daemon_poe2.log` and `daemon_boot_error.json` so waiting clients fail fast.
 */
export function installDaemonProcessLogging(
  runtimeDir: string,
  options: DaemonProcessLoggingOptions = {},
): DaemonProcessLoggingHandle {
  const resolvedRuntimeDir = path.resolve(runtimeDir);
  const logPath = resolveDaemonLogPath(resolvedRuntimeDir);
  const platform = options.platform ?? process.platform;
  const redirectStdio = options.redirectStdio ?? platform === "win32";
  const exitOnFatal = options.exitOnFatal === true;
  const targetProcess: DaemonFatalEventTarget = options.targetProcess ?? process;
  const stdoutStream: Pick<NodeJS.WriteStream, "write"> = options.stdoutStream ?? process.stdout;
  const stderrStream: Pick<NodeJS.WriteStream, "write"> = options.stderrStream ?? process.stderr;

  const origStdoutWrite = stdoutStream.write;
  const origStderrWrite = stderrStream.write;
  let cleanedUp = false;
  let handlingFatal = false;

  if (redirectStdio) {
    stdoutStream.write = createRedirectedWrite(logPath);
    stderrStream.write = createRedirectedWrite(logPath);
  }

  activeProcessLoggingCount += 1;

  const log = (message: string): void => {
    appendDaemonLogLine(resolvedRuntimeDir, message);
  };

  const recordFatal = (reason: unknown, source: DaemonFatalSource): void => {
    const appErr = toAppError(reason);
    const safeMsg = redactSecrets(appErr.message);
    const stack = formatBoundedStack(reason);
    log(`FATAL (${source}, pid=${process.pid}, code=${appErr.code}): ${safeMsg}`);
    if (stack !== null) {
      appendRawToLogFile(logPath, `${stack}\n`);
    }
    writeDaemonBootError(resolvedRuntimeDir, {
      game: GAME_ID,
      code: appErr.code,
      error: safeMsg,
      source,
      pid: process.pid,
      ts: Date.now(),
    });
  };

  const handleFatal = (
    reason: unknown,
    source: "uncaughtException" | "unhandledRejection",
  ): void => {
    if (handlingFatal) {
      return;
    }
    handlingFatal = true;
    try {
      recordFatal(reason, source);
      if (options.onFatal !== undefined) {
        options.onFatal(reason, source);
      } else if (exitOnFatal) {
        process.exit(1);
      }
    } finally {
      handlingFatal = false;
    }
  };

  const onUncaughtException = (err: Error): void => {
    handleFatal(err, "uncaughtException");
  };
  const onUnhandledRejection = (reason: unknown): void => {
    handleFatal(reason, "unhandledRejection");
  };

  targetProcess.on("uncaughtException", onUncaughtException);
  targetProcess.on("unhandledRejection", onUnhandledRejection);

  log(`daemon process initialized (pid=${process.pid}, platform=${platform})`);

  const cleanup = (): void => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    targetProcess.off("uncaughtException", onUncaughtException);
    targetProcess.off("unhandledRejection", onUnhandledRejection);
    if (redirectStdio) {
      stdoutStream.write = origStdoutWrite;
      stderrStream.write = origStderrWrite;
    }
    activeProcessLoggingCount = Math.max(0, activeProcessLoggingCount - 1);
  };

  return { logPath, log, recordFatal, cleanup };
}
