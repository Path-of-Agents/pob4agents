// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import {
  AppError,
  type BridgeHealth,
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  EXIT_CODES,
  err,
  ok,
  type Result,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";
import type { EvalNodePathsRequest, EvalNodePathsResponse } from "@pob4agents/schema";
import { buildEngineLaunchSpec, type EngineLaunchSpec } from "../engine_command.js";
import { maybeClassifyAddItemError } from "../item_base_guard.js";
import { BuildStateTracker } from "./build_state.js";
import type { EngineCaps } from "./caps.js";
import {
  buildCnOverrideCallIfNeeded,
  runStartupVersionAndLocaleProbe,
} from "./cn_override_loader.js";
import { callEvalNodePaths } from "./eval_node_paths.js";
import type { EngineCall, EngineMethod, EngineMethodParams } from "./methods.js";
import {
  type BatchCallItem,
  BEFORE_START_HOOK,
  type BridgeChildProcess,
  type BridgeChildSpawner,
  type BridgeClientOptions,
  createChildExitWaiter,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  defaultSpawnChild,
  EVAL_BATCH_RPC_TIMEOUT_MS,
  LONG_RPC_TIMEOUT_MS,
  makeBridgeUnavailableError,
  makePipeBridgeError,
  normalizeBridgeRequestParams,
  resolveBlockingBridgeGateFailures,
  resolveRpcTimeoutMs,
  toBridgeAppError,
  validateBatchCalls,
  wireChildStreamDecoders,
} from "./protocol.js";
import { RpcChannel } from "./rpc_channel.js";

export type {
  BatchCallItem,
  BridgeChildProcess,
  BridgeChildSpawner,
  BridgeClientOptions,
} from "./protocol.js";

export class BridgeClient implements BridgeTransport {
  readonly slotName: string;
  private readonly options: BridgeClientOptions;
  private readonly startupTimeoutMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly maxRecoveryTries: number;
  private readonly spawner: BridgeChildSpawner;

  private proc: BridgeChildProcess | null = null;
  private closing = false;
  private stdoutBuf = "";
  private stderrTail: string[] = [];
  private generation = 0;
  private readonly channel: RpcChannel;
  private readonly build = new BuildStateTracker();

  private gateSeen = false;
  private helloSeen = false;
  private startupResolve: (() => void) | null = null;
  private startupReject: ((error: AppError) => void) | null = null;
  private startingPromise: Promise<void> | null = null;
  private beforeStartHook: (() => Promise<void> | undefined) | null = null;

  private backendLabel = "unknown";
  private helloInfo: Record<string, unknown> = {};
  private caps: EngineCaps = {};
  private pobVersion: string | undefined;
  private bridgeVersion: string | undefined;
  private locale: string | undefined;
  private translateEnabled: boolean | undefined;
  private cnOverrideInjected = false;

  constructor(options: BridgeClientOptions) {
    this.slotName = (options.slotName ?? "main").trim() || "main";
    this.options = options;
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxRecoveryTries = options.maxRecoveryTries ?? 2;
    this.spawner = options.spawnChild ?? defaultSpawnChild;
    this.locale = options.lang;
    this.channel = new RpcChannel({
      onEvent: (name, data) => this.handleEvent(name, data),
      onResult: (method, result) => this.syncStateAfterResult(method, result),
      onTimeout: (error) => this.terminateChild(error),
      env: options.env,
    });
  }

  get lastGoodCode(): string | null {
    return this.build.lastGoodCode;
  }

  set lastGoodCode(code: string | null) {
    this.build.lastGoodCode = code;
  }

  get hasLoadedBuild(): boolean {
    return this.build.hasLoadedBuild;
  }

  set hasLoadedBuild(loaded: boolean) {
    this.build.hasLoadedBuild = loaded;
  }

  get buildInfo(): Record<string, unknown> | null {
    return this.build.buildInfo;
  }

  set buildInfo(info: Record<string, unknown> | null) {
    this.build.buildInfo = info;
  }

  isAlive(): boolean {
    return this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
  }

  getWorkerPid(): number | null {
    if (!this.isAlive()) {
      return null;
    }
    const pid = this.proc?.pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : null;
  }

  getGeneration(): number {
    return this.generation;
  }

  getRequestCount(): number {
    return this.channel.getRequestCount();
  }

  getCaps(): EngineCaps {
    return this.caps;
  }

  getHelloInfo(): Readonly<Record<string, unknown>> {
    return this.helloInfo;
  }

  getPobVersion(): string | undefined {
    return this.pobVersion;
  }

  getBridgeVersion(): string | undefined {
    return this.bridgeVersion;
  }

  getLocale(): string | undefined {
    return this.locale;
  }

  getTranslateEnabled(): boolean | undefined {
    return this.translateEnabled;
  }

  getStderrTail(): readonly string[] {
    return [...this.stderrTail];
  }

  recordLoadedBuild(shareCode: string, buildInfo?: Readonly<Record<string, unknown>>): void {
    this.build.recordLoaded(shareCode, buildInfo);
  }

  isCleanSinceRecord(): boolean {
    return this.build.isCleanSinceRecord();
  }

  async start(): Promise<Result<void>> {
    try {
      await this.ensureStarted();
      return ok(undefined);
    } catch (error) {
      return err(toBridgeAppError(error));
    }
  }

  async request(req: BridgeRequest): Promise<Result<BridgeResponse>> {
    const started = Date.now();
    try {
      const params = normalizeBridgeRequestParams(req.params);
      const result = await this.callRaw(req.method, params, req.timeoutMs);
      return ok({ id: req.id, result, durationMs: Math.max(0, Date.now() - started) });
    } catch (error) {
      return err(toBridgeAppError(error));
    }
  }

  async health(): Promise<Result<BridgeHealth>> {
    const ready = this.isAlive();
    const payload: BridgeHealth =
      this.pobVersion !== undefined
        ? { ready, backend: this.backendLabel, engineVersion: this.pobVersion }
        : { ready, backend: this.backendLabel };
    return ok(payload);
  }

  [BEFORE_START_HOOK](hook: (() => Promise<void> | undefined) | null): void {
    this.beforeStartHook = hook;
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.terminateChildAndWait(makeBridgeUnavailableError("PoB2 bridge closed."));
  }

  abort(): void {
    this.closing = true;
    this.terminateChild(makeBridgeUnavailableError("PoB2 bridge aborted."));
  }

  private resolveLaunchSpec(): EngineLaunchSpec {
    if (this.options.launchSpecOverride !== undefined) {
      return this.options.launchSpecOverride;
    }
    return buildEngineLaunchSpec({
      engineDir: this.options.engineDir,
      dataDir: this.options.dataDir,
      runtimeDir: this.options.runtimeDir,
      luaDir: this.options.luaDir,
      assetsDir: this.options.assetsDir,
      slotName: this.slotName,
      lang: this.locale,
      platform: this.options.platform,
      env: this.options.env,
      execPath: this.options.execPath,
      cliEntryArgs: this.options.cliEntryArgs,
    });
  }

  private async ensureStarted(): Promise<void> {
    if (this.startingPromise !== null) {
      return this.startingPromise;
    }
    if (this.isAlive()) {
      return;
    }
    const run = this.performStart();
    this.startingPromise = run;
    try {
      await run;
    } finally {
      if (this.startingPromise === run) {
        this.startingPromise = null;
      }
    }
  }

  private resetStartupState(): void {
    this.stdoutBuf = "";
    this.stderrTail = [];
    this.gateSeen = false;
    this.helloSeen = false;
    this.caps = {};
    this.helloInfo = {};
    this.cnOverrideInjected = false;
    this.build.noteProcessGone();
  }

  private async performStart(): Promise<void> {
    this.closing = false;
    const spec = this.resolveLaunchSpec();
    this.backendLabel = spec.backend;
    if (spec.env.POB2_USER_PATH && this.options.launchSpecOverride === undefined) {
      fs.mkdirSync(spec.env.POB2_USER_PATH, { recursive: true });
    }
    const beforeStart = this.beforeStartHook?.();
    if (beforeStart !== undefined) {
      await beforeStart;
      if (this.closing) throw toBridgeAppError(new Error("PoB2 Lua worker closed before startup."));
    }
    this.resetStartupState();
    const child = this.spawner(spec);
    this.proc = child;
    this.generation += 1;
    const startupPromise = this.createStartupPromise(child);
    this.attachChildListeners(child);
    await startupPromise;
    await this.probeVersionAndLocale();
    if (this.closing || !this.isAlive()) {
      throw toBridgeAppError(new Error("PoB2 Lua worker closed during startup."));
    }
  }

  private createStartupPromise(child: BridgeChildProcess): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.proc !== child) {
          return;
        }
        const tail = this.stderrTail.slice(-6).join(" | ");
        const timeoutErr = new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `Timed out after ${this.startupTimeoutMs}ms waiting for PoB2 Lua handshake${tail ? ` (stderr: ${tail})` : ""}`,
          {
            exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
            details: { timeoutMs: this.startupTimeoutMs },
          },
        );
        this.terminateChild(timeoutErr);
        reject(timeoutErr);
      }, this.startupTimeoutMs);

      this.startupResolve = () => {
        clearTimeout(timer);
        this.startupResolve = null;
        this.startupReject = null;
        resolve();
      };
      this.startupReject = (error: AppError) => {
        clearTimeout(timer);
        this.startupResolve = null;
        this.startupReject = null;
        reject(error);
      };
    });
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
      sendBatch: (calls, timeoutMs) => this.sendBatchDirect(calls, timeoutMs),
      terminateChild: (error) => this.terminateChild(error),
    });
    if (probed.caps !== undefined) this.caps = probed.caps;
    if (probed.pobVersion !== undefined) this.pobVersion = probed.pobVersion;
    if (probed.translateEnabled !== undefined) this.translateEnabled = probed.translateEnabled;
    if (probed.locale !== undefined) this.locale = probed.locale;
    this.cnOverrideInjected = probed.cnOverrideInjected;
  }

  private attachChildListeners(child: BridgeChildProcess): void {
    child.stdin.on("error", (errObj: Error) => {
      this.handleTransportCrash(
        child,
        makePipeBridgeError(`PoB2 Lua stdin pipe error: ${errObj.message}`, errObj),
      );
    });
    const { flushStderr } = wireChildStreamDecoders(child, {
      isCurrent: () => this.proc === child,
      getStdoutBuf: () => this.stdoutBuf,
      setStdoutBuf: (next) => {
        this.stdoutBuf = next;
      },
      onStdoutLine: (line) => this.channel.handleLine(line),
      stderrTail: this.stderrTail,
    });
    child.on("error", (errObj: Error) => {
      this.handleTransportCrash(child, toBridgeAppError(errObj));
    });
    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      flushStderr();
      const tail = this.stderrTail.slice(-6).join(" | ");
      this.handleTransportCrash(
        child,
        new AppError(
          "POE2-BRIDGE-ERROR",
          "BridgeError",
          `PoB2 Lua worker exited unexpectedly (code=${String(code)}, signal=${String(signal)})${tail ? ` (stderr: ${tail})` : ""}`,
          { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, details: { exitCode: code, signal } },
        ),
      );
    });
  }

  private handleEvent(eventName: string, data: Record<string, unknown>): void {
    if (eventName === "gate_result") {
      const blocking = resolveBlockingBridgeGateFailures(data);
      if (blocking !== null) {
        this.terminateChild(
          new AppError(
            "POE2-LUA-LOAD-ERROR",
            "LuaError",
            `PoB2 bridge gate_result failed: ${JSON.stringify(blocking)}`,
            { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, details: { gate: data } },
          ),
        );
        return;
      }
      this.gateSeen = true;
    } else if (eventName === "hello") {
      this.helloInfo = { ...data };
      const pobVer = readOptionalString(data, "pobVersion");
      if (pobVer) this.pobVersion = pobVer;
      const bridgeVer = readOptionalString(data, "bridge");
      if (bridgeVer) this.bridgeVersion = bridgeVer;
      this.helloSeen = true;
    }
    if (this.gateSeen && this.helloSeen && this.startupResolve !== null) {
      this.startupResolve();
    }
  }

  private syncStateAfterResult(method: string, result: Record<string, unknown>): void {
    if (method === "set_locale") {
      const lang = readOptionalString(result, "lang");
      if (lang) this.locale = lang;
      const tr = readOptionalBoolean(result, "translate");
      if (tr !== undefined) this.translateEnabled = tr;
    } else if (method === "set_translate") {
      const en = readOptionalBoolean(result, "enabled") ?? readOptionalBoolean(result, "translate");
      if (en !== undefined) this.translateEnabled = en;
    }
    this.build.noteResult(method);
  }

  private handleTransportCrash(child: BridgeChildProcess, error: AppError): void {
    if (this.proc !== child) {
      return;
    }
    this.proc = null;
    this.build.noteProcessGone();
    this.failAllPending(error);
  }

  private async terminateChildAndWait(error: AppError): Promise<void> {
    const waiter = createChildExitWaiter(this.proc);
    this.terminateChild(error);
    await waiter.waitIfNeeded();
  }

  private terminateChild(error: AppError): void {
    const child = this.proc;
    this.proc = null;
    this.build.noteProcessGone();
    this.failAllPending(error);
    if (!child) {
      return;
    }
    try {
      child.stdin.end();
    } catch {
      // Ignore broken pipe on shutdown.
    }
    try {
      child.kill();
    } catch {
      // Ignore already exited child.
    }
  }

  private failAllPending(error: AppError): void {
    if (this.startupReject !== null) {
      this.startupReject(error);
    }
    this.channel.failAll(error);
  }

  private async ensureReadyWithAutoRespawn(isReplacingBuild: boolean): Promise<void> {
    let lastError: unknown;
    const attempts = Math.max(1, this.maxRecoveryTries);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (this.isAlive() && this.startingPromise === null) {
        break;
      }
      try {
        await this.ensureStarted();
        break;
      } catch (error) {
        lastError = error;
        if (this.closing || attempt + 1 >= attempts) {
          throw error;
        }
      }
    }
    if (!this.isAlive()) {
      throw toBridgeAppError(lastError ?? new Error("PoB2 Lua worker failed to start."));
    }
    if (!isReplacingBuild && !this.hasLoadedBuild && this.lastGoodCode !== null) {
      await this.restoreLastGoodBuild();
    }
  }

  async restoreLastGoodBuild(timeoutMs = LONG_RPC_TIMEOUT_MS): Promise<boolean> {
    if (this.hasLoadedBuild && this.isAlive() && this.startingPromise === null) {
      return true;
    }
    if (this.lastGoodCode === null) {
      this.hasLoadedBuild = false;
      this.buildInfo = null;
      return false;
    }
    if (!this.isAlive() || this.startingPromise !== null) {
      await this.ensureStarted();
    }
    await this.sendBatchDirect(
      [{ method: "import_code", params: { code: this.lastGoodCode, mode: "replace" } }],
      timeoutMs,
    );
    this.hasLoadedBuild = true;
    return true;
  }

  /** Call an engine method from the method table, its params checked at compile time. */
  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    return this.callRaw(method, params, timeoutMs);
  }

  /** Call any engine method by name, for passthroughs; the engine checks the params. */
  async callRaw(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    const effTimeout = resolveRpcTimeoutMs(method, timeoutMs, this.defaultTimeoutMs);
    try {
      return (await this.callBatchRaw([{ method, params }], effTimeout))[0] ?? {};
    } catch (error) {
      throw maybeClassifyAddItemError(method, params, error, this.options.assetsDir) ?? error;
    }
  }

  private async resetWorkerForCleanReload(): Promise<void> {
    this.buildInfo = null;
    await this.terminateChildAndWait(
      makeBridgeUnavailableError("PoB2 bridge recycled for clean reload."),
    );
  }

  /** Run calls from the method table as one batch. */
  callBatch(
    calls: readonly EngineCall[],
    timeoutMs?: number | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    return this.callBatchRaw(calls, timeoutMs);
  }

  private async callBatchRaw(
    calls: readonly BatchCallItem[],
    timeoutMs?: number | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    if (calls.length === 0) {
      return [];
    }
    const isReplacing = validateBatchCalls(calls);
    if (isReplacing && this.isAlive() && this.build.needsRecycle()) {
      // #34-B7: Recycle the Lua worker before overwriting an already-loaded slot so zero
      // residual Build/config/calcs/passive/item state leaks across builds.
      await this.resetWorkerForCleanReload();
    }
    await this.ensureReadyWithAutoRespawn(isReplacing);
    if (isReplacing) {
      this.build.noteReplacing();
    }
    return this.sendBatchDirect(calls, timeoutMs ?? this.defaultTimeoutMs);
  }

  private sendBatchDirect(
    calls: readonly BatchCallItem[],
    timeoutMs: number,
  ): Promise<Array<Record<string, unknown>>> {
    const child = this.proc;
    if (!child || !this.isAlive() || child.stdin.destroyed || !child.stdin.writable) {
      const deadErr = makePipeBridgeError(
        "PoB2 Lua worker stdin is closed or process is not running.",
      );
      if (child) {
        this.handleTransportCrash(child, deadErr);
      }
      return Promise.reject(deadErr);
    }

    const { payload, results } = this.channel.enqueue(calls, timeoutMs);
    try {
      child.stdin.write(payload, (writeErr?: Error | null) => {
        if (writeErr) {
          this.handleTransportCrash(
            child,
            makePipeBridgeError(`PoB2 Lua stdin write failed: ${writeErr.message}`, writeErr),
          );
        }
      });
    } catch (writeThrown) {
      const msg = writeThrown instanceof Error ? writeThrown.message : String(writeThrown);
      this.handleTransportCrash(
        child,
        makePipeBridgeError(`PoB2 Lua stdin write threw: ${msg}`, writeThrown),
      );
    }
    return results;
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

  async getEngineDiagnostics(): Promise<Record<string, unknown>> {
    return this.call("get_engine_diagnostics", {});
  }

  async evalNodePaths(
    request: EvalNodePathsRequest,
    timeoutMs = EVAL_BATCH_RPC_TIMEOUT_MS,
  ): Promise<EvalNodePathsResponse> {
    return callEvalNodePaths(this, request, timeoutMs);
  }
}
