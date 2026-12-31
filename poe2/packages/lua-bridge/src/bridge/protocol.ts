// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { AppError, EXIT_CODES, isRecord, readOptionalString } from "@pob4agents/core";
import type { EngineLaunchSpec } from "../engine_command.js";
import { validatePoe2XmlRoot, validateRpcMethod } from "../guards.js";

export const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
export const SNAPSHOT_BATCH_RPC_TIMEOUT_MS = 30_000;
export const LONG_RPC_TIMEOUT_MS = 35_000;
export const EVAL_BATCH_RPC_TIMEOUT_MS = 60_000;
export const CHILD_EXIT_WAIT_TIMEOUT_MS = 2_000;
export const MAX_STDERR_TAIL = 100;

/** Package-internal hook symbol used by BridgePool to evict idle workers before spawning a new one. */
export const BEFORE_START_HOOK = Symbol("pob2.bridgeClient.beforeStartHook");

export const LONG_RPC_METHODS: ReadonlySet<string> = new Set([
  "node_power",
  "eval_node_paths",
  "eval_unallocated_notables",
  "gem_search",
  "rank_supports",
  "import_code",
  "trade_generate_query",
  "trade_eval_items",
  "eval_compare_slots",
]);

export function normalizeBridgeRequestParams(raw: unknown): Readonly<Record<string, unknown>> {
  if (raw === undefined) {
    return {};
  }
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Bridge request 'params' must be a plain JSON object.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return raw;
}

export function resolveRpcTimeoutMs(
  method: string,
  timeoutMs: number | undefined,
  defaultTimeoutMs: number,
): number {
  if (timeoutMs !== undefined) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Bridge RPC timeoutMs must be a positive finite number (got ${String(timeoutMs)}).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return timeoutMs;
  }
  return LONG_RPC_METHODS.has(method) ? LONG_RPC_TIMEOUT_MS : defaultTimeoutMs;
}

const OPTIONAL_BRIDGE_GATE_PREFIX = "LaunchServer.lua present (OAuth loopback)";

export function isOptionalBridgeGateFailure(entry: unknown): boolean {
  return (
    typeof entry === "string" &&
    (entry === OPTIONAL_BRIDGE_GATE_PREFIX || entry.startsWith(`${OPTIONAL_BRIDGE_GATE_PREFIX}:`))
  );
}

export function resolveBlockingBridgeGateFailures(
  data: Readonly<Record<string, unknown>>,
): readonly unknown[] | null {
  if (data.ok === true) {
    return null;
  }
  if (!Array.isArray(data.failed) || data.failed.length === 0) {
    return [data.failed ?? "unknown"];
  }
  const blocking = data.failed.filter((entry) => !isOptionalBridgeGateFailure(entry));
  return blocking.length > 0 ? blocking : null;
}

export interface BridgeChildProcess extends EventEmitter {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly killed: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type BridgeChildSpawner = (spec: EngineLaunchSpec) => BridgeChildProcess;

export interface BridgeClientOptions {
  readonly slotName?: string | undefined;
  readonly engineDir: string;
  readonly dataDir?: string | undefined;
  readonly runtimeDir: string;
  readonly luaDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly execPath?: string | undefined;
  readonly cliEntryArgs?: readonly string[] | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  readonly maxRecoveryTries?: number | undefined;
  readonly skipVersionProbe?: boolean | undefined;
  readonly spawnChild?: BridgeChildSpawner | undefined;
  readonly launchSpecOverride?: EngineLaunchSpec | undefined;
}

export interface BatchCallItem {
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

export interface PendingRpc {
  readonly method: string;
  readonly resolve: (val: Record<string, unknown>) => void;
  readonly reject: (error: AppError) => void;
  readonly timer: NodeJS.Timeout;
}

export function defaultSpawnChild(spec: EngineLaunchSpec): BridgeChildProcess {
  // Windows: windowsHide: true with detached: false -> hidden CREATE_NO_WINDOW only.
  return spawn(spec.exe, [...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    detached: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

export function formatRpcErrorMessage(errorField: unknown): string {
  if (isRecord(errorField)) {
    const msg = readOptionalString(errorField, "message");
    if (msg) {
      return msg;
    }
    return JSON.stringify(errorField);
  }
  if (typeof errorField === "string" && errorField.length > 0) {
    return errorField;
  }
  return "Unknown PoB2 bridge error";
}

export function drainNdjsonLines(
  buffer: string,
  chunk: Buffer | string,
  onLine: (line: string) => void,
  decoder?: StringDecoder,
): string {
  const text =
    typeof chunk === "string"
      ? chunk
      : decoder !== undefined
        ? decoder.write(chunk)
        : new StringDecoder("utf8").end(chunk);
  let acc = buffer + text;
  let newlineIdx = acc.indexOf("\n");
  while (newlineIdx >= 0) {
    const line = acc.slice(0, newlineIdx).replace(/\r$/, "").trim();
    acc = acc.slice(newlineIdx + 1);
    if (line.length > 0) {
      onLine(line);
    }
    newlineIdx = acc.indexOf("\n");
  }
  return acc;
}

export function flushNdjsonLines(
  buffer: string,
  decoder: StringDecoder,
  onLine: (line: string) => void,
): string {
  const acc = (buffer + decoder.end()).replace(/\r$/, "").trim();
  if (acc.length > 0) {
    onLine(acc);
  }
  return "";
}

export function appendStderrLines(
  tail: string[],
  chunk: Buffer | string,
  maxLines = MAX_STDERR_TAIL,
  decoder?: StringDecoder,
): void {
  const text =
    typeof chunk === "string"
      ? chunk
      : decoder !== undefined
        ? decoder.write(chunk)
        : new StringDecoder("utf8").end(chunk);
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length > 0) {
      tail.push(trimmed);
      if (tail.length > maxLines) {
        tail.shift();
      }
    }
  }
}

export function flushStderrLines(
  tail: string[],
  decoder: StringDecoder,
  maxLines = MAX_STDERR_TAIL,
): void {
  const rem = decoder.end();
  if (rem.length > 0) {
    appendStderrLines(tail, rem, maxLines);
  }
}

export function wireChildStreamDecoders(
  child: BridgeChildProcess,
  options: {
    readonly isCurrent: () => boolean;
    readonly getStdoutBuf: () => string;
    readonly setStdoutBuf: (next: string) => void;
    readonly onStdoutLine: (line: string) => void;
    readonly stderrTail: string[];
  },
): { readonly flushStderr: () => void } {
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  const flushStdout = (): void => {
    if (!options.isCurrent()) {
      return;
    }
    options.setStdoutBuf(
      flushNdjsonLines(options.getStdoutBuf(), stdoutDecoder, options.onStdoutLine),
    );
  };
  const flushStderr = (): void => {
    flushStderrLines(options.stderrTail, stderrDecoder);
  };
  child.stdout.on("data", (chunk: Buffer | string) => {
    if (!options.isCurrent()) {
      return;
    }
    options.setStdoutBuf(
      drainNdjsonLines(options.getStdoutBuf(), chunk, options.onStdoutLine, stdoutDecoder),
    );
  });
  child.stdout.on("end", flushStdout);
  child.stdout.on("close", flushStdout);
  child.stderr.on("data", (chunk: Buffer | string) => {
    appendStderrLines(options.stderrTail, chunk, MAX_STDERR_TAIL, stderrDecoder);
  });
  child.stderr.on("end", flushStderr);
  child.stderr.on("close", flushStderr);
  return { flushStderr };
}

export function validateBatchCalls(calls: readonly BatchCallItem[]): boolean {
  let isReplacing = false;
  for (const item of calls) {
    validateRpcMethod(item.method);
    const params = item.params ?? {};
    if (item.method === "import_code") {
      const code = readOptionalString(params, "code");
      if (code) {
        validatePoe2XmlRoot(code);
      }
      isReplacing = true;
    } else if (item.method === "load_xml") {
      const xml = readOptionalString(params, "xml");
      if (xml) {
        validatePoe2XmlRoot(xml);
      }
      isReplacing = true;
    } else if (item.method === "new_build") {
      isReplacing = true;
    }
  }
  return isReplacing;
}

export function toBridgeAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return new AppError("POE2-BRIDGE-ERROR", "BridgeError", msg, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
    cause: error,
  });
}

export function makeBridgeUnavailableError(message: string): AppError {
  return new AppError("POE2-BRIDGE-ERROR", "BridgeError", message, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
  });
}

export function makePipeBridgeError(message: string, cause?: unknown): AppError {
  return new AppError("POE2-BRIDGE-ERROR", "BridgeError", message, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
    cause,
    details: { pipeError: true },
  });
}

export interface ChildExitWaiter {
  waitIfNeeded(): Promise<void>;
}

/**
 * Wait (bounded) for a terminated OS child process to exit and release its memory
 * before a replacement worker spawns. Returns immediately for mock children whose
 * `kill()` updates `exitCode` synchronously.
 */
export function createChildExitWaiter(
  child: BridgeChildProcess | null,
  timeoutMs = CHILD_EXIT_WAIT_TIMEOUT_MS,
): ChildExitWaiter {
  if (child === null || child.exitCode !== null) {
    return { waitIfNeeded: () => Promise.resolve() };
  }
  let settled = false;
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.off("exit", done);
      child.off("close", done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref();
    finish = done;
    child.once("exit", done);
    child.once("close", done);
  });
  return {
    waitIfNeeded: () => {
      if (child.exitCode !== null) {
        finish();
        return Promise.resolve();
      }
      return promise;
    },
  };
}
