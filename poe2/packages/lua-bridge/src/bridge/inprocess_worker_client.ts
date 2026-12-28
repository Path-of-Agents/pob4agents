// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import { getAsset } from "node:sea";
import { Worker } from "node:worker_threads";
import {
  AppError,
  EXIT_CODES,
  isRecord,
  POB2_ENV_KEYS,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";
import { buildEngineLaunchSpec } from "../engine_command.js";
import { isRunningAsSea } from "../paths.js";
import type {
  LuaWorkerIncomingMessage,
  LuaWorkerInitData,
  LuaWorkerOutgoingMessage,
} from "../win/lua_worker_entry.js";
import { acquireProcessGameDir, type ProcessGameDirLease } from "../win/process_dir_guard.js";
import type { EngineCaps } from "./caps.js";
import {
  buildCnOverrideCallIfNeeded,
  runStartupVersionAndLocaleProbe,
} from "./cn_override_loader.js";
import type { EngineMethod, EngineMethodParams } from "./methods.js";
import {
  type BatchCallItem,
  type BridgeClientOptions,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  formatRpcErrorMessage,
  makeBridgeUnavailableError,
  resolveBlockingBridgeGateFailures,
  resolveRpcTimeoutMs,
  toBridgeAppError,
} from "./protocol.js";

export const SEA_LUA_WORKER_ASSET_KEY = "__pob2_lua_worker.cjs" as const;
const WORKER_SHUTDOWN_WAIT_MS = 2_500;

export interface ReadonlyReplicaClient {
  readonly replicaId: string;
  isAlive(): boolean;
  start(): Promise<void>;
  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
  callRaw(
    method: string,
    params?: Readonly<Record<string, unknown>>,
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
  setLocale(lang: string): Promise<Record<string, unknown>>;
  getCaps(): EngineCaps;
  getLocale(): string | undefined;
  close(): Promise<void>;
}

interface PendingWorkerRpc {
  readonly method: string;
  readonly resolve: (val: Record<string, unknown>) => void;
  readonly reject: (err: AppError) => void;
  readonly timer: NodeJS.Timeout;
}

function isWorkerOutgoingMessage(raw: unknown): raw is LuaWorkerOutgoingMessage {
  return isRecord(raw) && typeof raw.kind === "string";
}

function extractWorkerEnv(env: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string" && (k.startsWith("POB2_") || k.startsWith("POB_"))) {
      out[k] = v;
    }
  }
  return out;
}

export interface WorkerThreadLike {
  on(event: "message", listener: (raw: unknown) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  once(event: "exit", listener: (code: number) => void): unknown;
  postMessage(value: unknown): void;
  terminate(): Promise<number>;
}

export interface InProcessLuaWorkerClientOptions extends BridgeClientOptions {
  readonly workerFactory?: ((initData: LuaWorkerInitData) => WorkerThreadLike) | undefined;
  readonly shutdownWaitMs?: number | undefined;
}

function spawnLuaWorkerThread(initData: LuaWorkerInitData): WorkerThreadLike {
  if (isRunningAsSea()) {
    const rawCode = getAsset(SEA_LUA_WORKER_ASSET_KEY, "utf8");
    if (typeof rawCode !== "string" || rawCode.length === 0) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `Missing embedded SEA worker bootstrap asset '${SEA_LUA_WORKER_ASSET_KEY}'.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    return new Worker(rawCode, {
      eval: true,
      execArgv: [],
      workerData: initData,
    });
  }
  const entryUrl = new URL("../win/lua_worker_entry.js", import.meta.url);
  return new Worker(entryUrl, {
    execArgv: [],
    workerData: initData,
  });
}

/**
 * In-process Windows `worker_threads` LuaJIT replica client.
 * Loads an independent `luaL_newstate()` inside a dedicated Worker thread via `koffi` +
 * `lua51.dll`, coordinated by `acquireProcessGameDir()` so concurrent boots never race
 * `SetCurrentDirectoryW` or `SetDllDirectoryW`. In SEA mode, self-bootstraps from the
 * embedded `__pob2_lua_worker.cjs` asset with zero external files on disk.
 */
export class InProcessLuaWorkerClient implements ReadonlyReplicaClient {
  readonly replicaId: string;
  private readonly options: InProcessLuaWorkerClientOptions;
  private readonly startupTimeoutMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly shutdownWaitMs: number;
  private readonly workerFactory: (initData: LuaWorkerInitData) => WorkerThreadLike;
  private worker: WorkerThreadLike | null = null;
  private dirLease: ProcessGameDirLease | null = null;
  private closing = false;
  private ready = false;
  private nextReqId = 0;
  private readonly pending = new Map<number, PendingWorkerRpc>();
  private caps: EngineCaps = {};
  private locale: string | undefined;
  private cnOverrideInjected = false;
  private stderrTail: string[] = [];
  private startupPromise: Promise<void> | null = null;
  private closingPromise: Promise<void> | null = null;
  private closedResolve: (() => void) | null = null;

  constructor(replicaId: string, options: InProcessLuaWorkerClientOptions) {
    this.replicaId = replicaId;
    this.options = options;
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.shutdownWaitMs = options.shutdownWaitMs ?? WORKER_SHUTDOWN_WAIT_MS;
    this.workerFactory = options.workerFactory ?? spawnLuaWorkerThread;
    this.locale = options.lang;
  }

  isAlive(): boolean {
    return this.worker !== null && this.ready && !this.closing;
  }

  getCaps(): EngineCaps {
    return this.caps;
  }

  getLocale(): string | undefined {
    return this.locale;
  }

  getStderrTail(): readonly string[] {
    return [...this.stderrTail];
  }

  async start(): Promise<void> {
    if (this.isAlive()) {
      return;
    }
    if (this.startupPromise !== null) {
      return this.startupPromise;
    }
    const run = this.performStart();
    this.startupPromise = run;
    try {
      await run;
    } finally {
      if (this.startupPromise === run) {
        this.startupPromise = null;
      }
    }
  }

  private async performStart(): Promise<void> {
    this.closing = false;
    this.ready = false;
    this.caps = {};
    this.cnOverrideInjected = false;
    this.stderrTail = [];

    const spec = buildEngineLaunchSpec({
      engineDir: this.options.engineDir,
      dataDir: this.options.dataDir,
      runtimeDir: this.options.runtimeDir,
      luaDir: this.options.luaDir,
      assetsDir: this.options.assetsDir,
      slotName: this.replicaId,
      lang: this.locale,
      platform: this.options.platform,
      env: this.options.env,
      execPath: this.options.execPath,
      cliEntryArgs: this.options.cliEntryArgs,
    });
    if (spec.env.POB2_USER_PATH) {
      fs.mkdirSync(spec.env.POB2_USER_PATH, { recursive: true });
    }

    const dllPath = spec.env[POB2_ENV_KEYS.LUA51_DLL]?.trim() || undefined;
    const lease = acquireProcessGameDir(spec.gameDir, dllPath);
    this.dirLease = lease;

    let worker: WorkerThreadLike;
    try {
      worker = this.workerFactory({
        runnerLua: spec.runnerLua,
        gameDir: spec.gameDir,
        bridgeLua: spec.bridgeLua,
        ...(dllPath !== undefined ? { dllPath } : {}),
        skipSetDllDir: lease.dllDirPrepared,
        workerEnv: extractWorkerEnv(spec.env),
      });
    } catch (err) {
      this.releaseDirLease();
      throw toBridgeAppError(err);
    }

    this.worker = worker;
    await this.awaitWorkerBoot(worker);
    if (this.closing || !this.isAlive()) {
      throw makeBridgeUnavailableError("In-process Lua replica closed during startup.");
    }
    await this.probeVersionAndLocale();
  }

  private awaitWorkerBoot(worker: WorkerThreadLike): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: AppError): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (err !== undefined) {
          void this.close().catch(() => {});
          reject(err);
        } else {
          this.ready = true;
          resolve();
        }
      };

      const timer = setTimeout(() => {
        finish(
          new AppError(
            "POE2-BRIDGE-ERROR",
            "BridgeError",
            `Timed out after ${this.startupTimeoutMs}ms waiting for in-process Lua replica '${this.replicaId}' boot.`,
            { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
          ),
        );
      }, this.startupTimeoutMs);
      timer.unref();

      worker.on("message", (raw: unknown) => {
        if (this.worker !== worker || !isWorkerOutgoingMessage(raw)) {
          return;
        }
        if (raw.kind === "ready") {
          this.stderrTail = [...raw.stderrTail];
          const gateErr = this.validateBootEvents(raw.bootEvents);
          if (gateErr !== null) {
            finish(gateErr);
          } else {
            finish();
          }
          return;
        }
        if (raw.kind === "boot_error") {
          this.stderrTail = [...raw.stderrTail];
          finish(
            new AppError(
              "POE2-LUA-LOAD-ERROR",
              "LuaError",
              `In-process Lua replica '${this.replicaId}' boot failed: ${raw.message}`,
              { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
            ),
          );
          return;
        }
        if (raw.kind === "closed") {
          this.closedResolve?.();
          this.closedResolve = null;
          return;
        }
        if (raw.kind === "rpc_result") {
          this.handleRpcResult(raw.reqId, raw.rawJson);
          return;
        }
        if (raw.kind === "rpc_error") {
          this.failSinglePending(
            raw.reqId,
            new AppError("POE2-BRIDGE-ERROR", "LuaError", raw.message, {
              exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
            }),
          );
        }
      });

      worker.on("error", (err: Error) => {
        const appErr = toBridgeAppError(err);
        if (!settled) {
          finish(appErr);
        } else {
          this.failAllPending(appErr);
          void this.close().catch(() => {});
        }
      });

      worker.on("exit", (code: number) => {
        const appErr = new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `In-process Lua replica '${this.replicaId}' exited (code=${String(code)}).`,
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
        );
        if (!settled) {
          finish(appErr);
        } else {
          this.handleWorkerGone(worker, appErr);
        }
      });
    });
  }

  private validateBootEvents(bootEvents: readonly string[]): AppError | null {
    let gateSeen = false;
    let helloSeen = false;
    for (const line of bootEvents) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(parsed) || typeof parsed.event !== "string") {
        continue;
      }
      if (parsed.event === "gate_result" && isRecord(parsed.data)) {
        const blocking = resolveBlockingBridgeGateFailures(parsed.data);
        if (blocking !== null) {
          return new AppError(
            "POE2-LUA-LOAD-ERROR",
            "LuaError",
            `In-process Lua replica gate_result failed: ${JSON.stringify(blocking)}`,
            { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
          );
        }
        gateSeen = true;
      } else if (parsed.event === "hello") {
        helloSeen = true;
      }
    }
    if (!gateSeen || !helloSeen) {
      return new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `In-process Lua replica '${this.replicaId}' missing boot handshake events (gate=${String(gateSeen)}, hello=${String(helloSeen)}).`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    return null;
  }

  private async probeVersionAndLocale(): Promise<void> {
    const probed = await runStartupVersionAndLocaleProbe({
      skipVersionProbe: this.options.skipVersionProbe === true,
      initialCaps: this.caps,
      initialLocale: this.locale,
      assetsDir: this.options.assetsDir,
      execPath: this.options.execPath,
      env: this.options.env,
      isAlive: () => this.isAlive(),
      isClosing: () => this.closing,
      sendBatch: (calls, timeoutMs) => this.sendBatchSequential(calls, timeoutMs),
      terminateChild: () => {
        void this.close().catch(() => {});
      },
    });
    if (probed.caps !== undefined) this.caps = probed.caps;
    if (probed.locale !== undefined) this.locale = probed.locale;
    this.cnOverrideInjected = probed.cnOverrideInjected;
  }

  private async sendBatchSequential(
    calls: readonly BatchCallItem[],
    timeoutMs: number,
  ): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = [];
    for (const item of calls) {
      out.push(await this.sendSingleRpc(item.method, item.params ?? {}, timeoutMs));
    }
    return out;
  }

  private handleRpcResult(reqId: number, rawJson: string): void {
    const entry = this.pending.get(reqId);
    if (entry === undefined) {
      return;
    }
    this.pending.delete(reqId);
    clearTimeout(entry.timer);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      entry.reject(
        new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `Invalid JSON from in-process Lua replica for '${entry.method}': ${err instanceof Error ? err.message : String(err)}`,
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
        ),
      );
      return;
    }
    if (!isRecord(parsed)) {
      entry.reject(makeBridgeUnavailableError("Non-object RPC response from Lua replica."));
      return;
    }
    if (parsed.error !== undefined && parsed.error !== null) {
      entry.reject(
        new AppError("POE2-BRIDGE-ERROR", "LuaError", formatRpcErrorMessage(parsed.error), {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        }),
      );
      return;
    }
    const res = parsed.result;
    entry.resolve(isRecord(res) ? res : { value: res });
  }

  private failSinglePending(reqId: number, error: AppError): void {
    const entry = this.pending.get(reqId);
    if (entry === undefined) {
      return;
    }
    this.pending.delete(reqId);
    clearTimeout(entry.timer);
    entry.reject(error);
  }

  private failAllPending(error: AppError): void {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private handleWorkerGone(worker: WorkerThreadLike, error: AppError): void {
    if (this.worker !== worker) {
      return;
    }
    this.ready = false;
    this.closedResolve?.();
    this.closedResolve = null;
    this.failAllPending(error);
    if (this.closingPromise !== null) {
      // Let the in-flight close() release dirLease once terminate() completes.
      return;
    }
    this.worker = null;
    this.releaseDirLease();
  }

  private releaseDirLease(): void {
    const lease = this.dirLease;
    this.dirLease = null;
    lease?.release();
  }

  private sendSingleRpc(
    method: string,
    params: Readonly<Record<string, unknown>>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const worker = this.worker;
    if (worker === null || !this.isAlive()) {
      return Promise.reject(
        makeBridgeUnavailableError(`In-process Lua replica '${this.replicaId}' is not running.`),
      );
    }
    this.nextReqId += 1;
    const reqId = this.nextReqId;
    const line = JSON.stringify({ id: reqId, method, params });

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        const timeoutErr = new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `In-process Lua replica '${this.replicaId}' timed out after ${timeoutMs}ms on '${method}'.`,
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, details: { method, timeoutMs } },
        );
        void this.close().catch(() => {});
        reject(timeoutErr);
      }, timeoutMs);
      timer.unref();

      this.pending.set(reqId, { method, resolve, reject, timer });
      const msg: LuaWorkerIncomingMessage = { kind: "rpc", reqId, line };
      try {
        worker.postMessage(msg);
      } catch (err) {
        this.pending.delete(reqId);
        clearTimeout(timer);
        reject(toBridgeAppError(err));
      }
    });
  }

  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    return this.callRaw(method, params, timeoutMs);
  }

  async callRaw(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    const effTimeout = resolveRpcTimeoutMs(method, timeoutMs, this.defaultTimeoutMs);
    if (!this.isAlive()) {
      await this.start();
    }
    const res = await this.sendSingleRpc(method, params, effTimeout);
    if (method === "set_locale") {
      const lang = readOptionalString(res, "lang");
      if (lang) {
        this.locale = lang;
      }
    } else if (method === "set_translate") {
      const en = readOptionalBoolean(res, "enabled") ?? readOptionalBoolean(res, "translate");
      if (en === false) {
        this.locale = "en";
      }
    }
    return res;
  }

  async setLocale(lang: string): Promise<Record<string, unknown>> {
    if (!this.isAlive()) {
      this.locale = lang;
      return { ok: true, lang, translate: lang !== "en", started: false };
    }
    const cnCall = buildCnOverrideCallIfNeeded({
      cnOverrideCap: this.caps.cnOverride === true,
      alreadyInjected: this.cnOverrideInjected,
      requestedLang: lang,
      assetsDir: this.options.assetsDir,
      execPath: this.options.execPath,
      env: this.options.env,
    });
    if (cnCall !== null) {
      await this.call("set_cn_override", cnCall.params, 10_000);
      this.cnOverrideInjected = true;
    }
    const res = await this.call("set_locale", { lang }, 5_000);
    this.locale = readOptionalString(res, "lang") ?? lang;
    return res;
  }

  close(): Promise<void> {
    if (this.closingPromise !== null) {
      return this.closingPromise;
    }
    const run = this.performClose().finally(() => {
      if (this.closingPromise === run) {
        this.closingPromise = null;
      }
    });
    this.closingPromise = run;
    return run;
  }

  private async performClose(): Promise<void> {
    this.closing = true;
    this.ready = false;
    const worker = this.worker;
    this.failAllPending(makeBridgeUnavailableError("In-process Lua replica closed."));
    if (worker === null) {
      this.releaseDirLease();
      return;
    }
    try {
      const exitPromise = new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.closedResolve = null;
          resolve();
        };
        const timer = setTimeout(finish, this.shutdownWaitMs);
        timer.unref();
        this.closedResolve = finish;
        worker.once("exit", finish);
      });
      const shutdownMsg: LuaWorkerIncomingMessage = { kind: "shutdown" };
      try {
        worker.postMessage(shutdownMsg);
      } catch {
        // Worker may already be exiting.
      }
      await exitPromise;
      await worker.terminate().catch(() => {});
    } finally {
      if (this.worker === worker) {
        this.worker = null;
      }
      this.releaseDirLease();
    }
  }
}
