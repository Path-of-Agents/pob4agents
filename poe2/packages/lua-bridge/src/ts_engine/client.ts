// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeHealth,
  type BridgeRequest,
  type BridgeResponse,
  EXIT_CODES,
  err,
  isRecord,
  isUnknownArray,
  ok,
  ownValue,
  type Result,
  readOptionalBoolean,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import { BuildStateTracker } from "../bridge/build_state.js";
import type { EngineCaps } from "../bridge/caps.js";
import type { EngineClient } from "../bridge/engine_client.js";
import type { EngineCall, EngineMethod, EngineMethodParams } from "../bridge/methods.js";
import { AsyncMutex } from "../bridge/pool.js";
import { type BatchCallItem, toBridgeAppError, validateBatchCalls } from "../bridge/protocol.js";
import { decodeShareCodeXml } from "../guards.js";
import { extractNotesTextFromXml, extractRawItemsBySlotFromXml } from "../xml_extract.js";
import { resolveTsEngineConfig, type TsEngineConfig } from "./config.js";
import { dispatchTsReadMethod, type TsReadDispatchHost } from "./dispatch.js";
import { isEditIgnoredWarning, mapBuildWarningsToStrings } from "./mappers.js";
import { dispatchTsMutationMethod, type TsMutationHost } from "./mutations.js";
import {
  invokeUpstreamEnvelope,
  loadTsEngineRuntime,
  makeTsUnsupportedError,
  type TsEngineRuntime,
  UNSUPPORTED_METHOD_REASONS,
} from "./protocol.js";

export interface TsEngineClientOptions {
  readonly slotName?: string | undefined;
  readonly config?: TsEngineConfig | undefined;
  readonly sharedRuntime?: TsEngineRuntime | undefined;
  readonly runtimeProvider?: (() => Promise<TsEngineRuntime>) | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly lang?: string | undefined;
}

interface TsBuildRecord {
  readonly handle: string;
  readonly gameVersion: string;
  readonly unparsedLines: readonly unknown[];
  readonly beyondUpstream: readonly unknown[];
  readonly rawItemsBySlot: Map<string, string>;
  readonly notesText: string;
  cachedView?: Record<string, unknown> | undefined;
  cachedEval?: Record<string, unknown> | undefined;
}

/**
 * In-process TypeScript engine adapter implementing `EngineClient` over
 * `PythonShe/pob2`'s `@pob2/engine` (`createEngine().handle(...)`).
 * Never spawns `pob2-server` and never falls back silently to Lua.
 */
export class TsEngineClient implements EngineClient {
  readonly slotName: string;
  private readonly config: TsEngineConfig;
  private readonly ownsRuntime: boolean;
  private readonly runtimeProvider: (() => Promise<TsEngineRuntime>) | undefined;
  private readonly build = new BuildStateTracker();
  private readonly opMutex = new AsyncMutex();

  private runtime: TsEngineRuntime | null;
  private startPromise: Promise<void> | null = null;
  private alive = false;
  private closed = false;
  private closeSeq = 0;
  private generation = 0;
  private requestCount = 0;
  private snapSeq = 0;

  private active: TsBuildRecord | null = null;
  private readonly snapshots = new Map<string, TsBuildRecord>();
  private readonly treeCache = new Map<string, Record<string, unknown>>();
  private helloInfo: Record<string, unknown> = {};
  private pobVersion: string | undefined;
  private bridgeVersion: string | undefined;
  private caps: EngineCaps = {
    cowSnapshot: true,
    directCalc: false,
    clearDerivedCache: false,
    treeTopology: true,
    deepAuditProbe: false,
    localeSwitch: false,
  };

  constructor(options: TsEngineClientOptions = {}) {
    this.slotName = (options.slotName ?? "main").trim() || "main";
    this.config = options.config ?? resolveTsEngineConfig({ env: options.env });
    this.runtime = options.sharedRuntime ?? null;
    this.runtimeProvider = options.runtimeProvider;
    this.ownsRuntime = options.sharedRuntime === undefined && options.runtimeProvider === undefined;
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
    return this.alive && !this.closed && this.runtime !== null;
  }
  getWorkerPid(): number | null {
    return this.isAlive() ? process.pid : null;
  }
  getGeneration(): number {
    return this.generation;
  }
  getRequestCount(): number {
    return this.requestCount;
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
  getTranslateEnabled(): boolean | undefined {
    return false;
  }
  getStderrTail(): readonly string[] {
    return [];
  }
  recordLoadedBuild(shareCode: string, buildInfo?: Readonly<Record<string, unknown>>): void {
    this.build.recordLoaded(shareCode, buildInfo);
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
      const result = await this.callRaw(req.method, req.params ?? {}, req.timeoutMs);
      return ok({ id: req.id, result, durationMs: Math.max(0, Date.now() - started) });
    } catch (error) {
      return err(toBridgeAppError(error));
    }
  }

  async health(): Promise<Result<BridgeHealth>> {
    const ready = this.isAlive();
    const backend = `ts-inproc(${this.config.dataSource})`;
    return ok(
      this.pobVersion !== undefined
        ? { ready, backend, engineVersion: this.pobVersion }
        : { ready, backend },
    );
  }

  async close(): Promise<void> {
    this.closed = true;
    this.closeSeq += 1;
    this.alive = false;
    const pendingStart = this.startPromise;
    if (pendingStart !== null) {
      await pendingStart.catch(() => undefined);
    }
    await this.opMutex.runExclusive(async () => {
      await this.closeAllTrackedHandles();
      this.build.noteProcessGone();
      if (this.runtime !== null) {
        const rt = this.runtime;
        this.runtime = null;
        if (this.ownsRuntime) {
          await rt.close().catch(() => undefined);
        }
      }
    });
  }

  abort(): void {
    void this.close();
  }

  async restoreLastGoodBuild(_timeoutMs?: number): Promise<boolean> {
    return this.opMutex.runExclusive(() => this.restoreLastGoodBuildUnlocked());
  }

  private async restoreLastGoodBuildUnlocked(): Promise<boolean> {
    if (this.hasLoadedBuild && this.isAlive() && this.active !== null) {
      return true;
    }
    if (this.lastGoodCode === null) {
      this.hasLoadedBuild = false;
      this.buildInfo = null;
      return false;
    }
    await this.ensureStarted();
    await this.handleImport(this.lastGoodCode, false);
    this.hasLoadedBuild = true;
    return true;
  }

  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    return this.callRaw(method, params, timeoutMs);
  }

  callBatch(
    calls: readonly EngineCall[],
    timeoutMs?: number | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    return this.callBatchRaw(calls, timeoutMs);
  }

  async callRaw(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    const out = await this.callBatchRaw([{ method, params }], timeoutMs);
    return out[0] ?? {};
  }

  async setLocale(lang: string): Promise<Record<string, unknown>> {
    return { ok: true, lang, translate: false, started: this.isAlive(), engine: "ts" };
  }

  getEngineDiagnostics(): Promise<Record<string, unknown>> {
    return this.call("get_engine_diagnostics", {});
  }

  private async ensureStarted(): Promise<void> {
    if (this.startPromise !== null) return this.startPromise;
    if (this.isAlive()) return;
    const run = this.performStart();
    this.startPromise = run;
    try {
      await run;
    } finally {
      if (this.startPromise === run) this.startPromise = null;
    }
  }

  private async performStart(): Promise<void> {
    const startCloseSeq = this.closeSeq;
    this.closed = false;
    let loadedRuntime: TsEngineRuntime | null = null;
    if (this.runtime === null) {
      loadedRuntime =
        this.runtimeProvider !== undefined
          ? await this.runtimeProvider()
          : await loadTsEngineRuntime(this.config);
      if (this.closed || this.closeSeq !== startCloseSeq) {
        if (this.ownsRuntime) {
          await loadedRuntime.close().catch(() => undefined);
        }
        this.alive = false;
        throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "TS engine closed during startup.", {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        });
      }
      this.runtime = loadedRuntime;
    }
    const hello = await this.invokeUpstream("hello", {});
    if (this.closed || this.closeSeq !== startCloseSeq || this.runtime === null) {
      if (this.ownsRuntime && this.runtime !== null) {
        const rt = this.runtime;
        this.runtime = null;
        await rt.close().catch(() => undefined);
      } else if (this.closed || this.closeSeq !== startCloseSeq) {
        this.runtime = null;
      }
      this.alive = false;
      throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "TS engine closed during startup.", {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      });
    }
    const info = this.runtime.moduleInfo;
    const engineVersion = readOptionalString(hello, "engineVersion") ?? info.engineVersion;
    const upstreamObj = isRecord(hello.upstream) ? hello.upstream : info.engineUpstream;
    const upstreamTag = readOptionalString(upstreamObj, "tag") ?? info.engineUpstream.tag;
    const upstreamCommit = readOptionalString(upstreamObj, "commit") ?? info.engineUpstream.commit;

    this.pobVersion = `ts-${engineVersion} (${upstreamTag})`;
    this.bridgeVersion = `ts-engine/${engineVersion}`;
    this.caps = {
      cowSnapshot: true,
      directCalc: false,
      clearDerivedCache: false,
      treeTopology: true,
      deepAuditProbe: false,
      localeSwitch: false,
      pobVersion: this.pobVersion,
    };
    this.helloInfo = {
      engine: "ts",
      backend: `ts-inproc(${this.config.dataSource})`,
      engineVersion,
      upstream: { tag: upstreamTag, commit: upstreamCommit },
      beyondUpstream: this.config.beyondUpstream,
      dataSource: this.config.dataSource,
      gameVersions: isUnknownArray(hello.gameVersions) ? hello.gameVersions : [],
      methods: info.engineMethods,
      pobVersion: this.pobVersion,
      bridge: this.bridgeVersion,
    };
    this.alive = true;
    this.generation += 1;
  }

  private async invokeUpstream(
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    if (this.runtime === null) {
      throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "TS engine runtime is not started.", {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      });
    }
    this.requestCount += 1;
    return invokeUpstreamEnvelope(this.runtime.engine, `ts_${this.requestCount}`, method, params);
  }

  private async callBatchRaw(
    calls: readonly BatchCallItem[],
    _timeoutMs?: number | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    if (calls.length === 0) return [];
    const isReplacing = validateBatchCalls(calls);
    return this.opMutex.runExclusive(async () => {
      await this.ensureStarted();
      if (!isReplacing && !this.hasLoadedBuild && this.lastGoodCode !== null) {
        await this.restoreLastGoodBuildUnlocked();
      }
      if (isReplacing) this.build.noteReplacing();
      const results: Array<Record<string, unknown>> = [];
      for (const item of calls) {
        if (this.closed) {
          throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "TS engine client is closed.", {
            exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          });
        }
        const res = await this.dispatchMethod(item.method, item.params ?? {});
        this.build.noteResult(item.method);
        results.push(res);
      }
      return results;
    });
  }

  private requireActive(): TsBuildRecord {
    if (this.active === null) {
      throw new AppError(
        "POE2-NO-BUILD",
        "InvalidArgs",
        `TS engine slot '${this.slotName}' has no build loaded.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return this.active;
  }

  private isHandleReferenced(handle: string): boolean {
    if (this.active?.handle === handle) return true;
    for (const snap of this.snapshots.values()) {
      if (snap.handle === handle) return true;
    }
    return false;
  }

  private async closeHandleIfUnreferenced(handle: string): Promise<void> {
    if (this.runtime === null || this.isHandleReferenced(handle)) return;
    await this.invokeUpstream("closeBuild", { build: handle }).catch(() => ({}));
  }

  private async closeAllTrackedHandles(): Promise<void> {
    const handles = new Set<string>();
    if (this.active !== null) {
      handles.add(this.active.handle);
      this.active = null;
    }
    for (const snap of this.snapshots.values()) handles.add(snap.handle);
    this.snapshots.clear();
    if (this.runtime !== null) {
      for (const h of handles) {
        await this.invokeUpstream("closeBuild", { build: h }).catch(() => ({}));
      }
    }
  }

  private async getActiveView(): Promise<Record<string, unknown>> {
    const cur = this.requireActive();
    if (cur.cachedView !== undefined) return cur.cachedView;
    const view = await this.invokeUpstream("getBuildView", { build: cur.handle, locale: "en" });
    cur.cachedView = view;
    return view;
  }

  private async getActiveEvaluate(
    options: Readonly<Record<string, unknown>> = { mode: "MAIN", stage: "final", partial: true },
  ): Promise<Record<string, unknown>> {
    const cur = this.requireActive();
    const isDefault =
      options.mode === "MAIN" &&
      options.stage === "final" &&
      options.partial === true &&
      options.breakdowns === undefined &&
      options.modQueries === undefined &&
      options.mainSkill === undefined;
    if (isDefault && cur.cachedEval !== undefined) return cur.cachedEval;
    const res = await this.invokeUpstream("evaluate", { build: cur.handle, options });
    if (isDefault) cur.cachedEval = res;
    return res;
  }

  private async getTreeForVersion(
    gameVersion: string,
    treeVersion?: string,
  ): Promise<Record<string, unknown>> {
    const key = `${gameVersion}:${treeVersion ?? "default"}`;
    const hit = this.treeCache.get(key);
    if (hit !== undefined) return hit;
    const res = await this.invokeUpstream("getTree", {
      gameVersion,
      ...(treeVersion !== undefined && treeVersion.length > 0 ? { treeVersion } : {}),
      locale: "en",
    });
    this.treeCache.set(key, res);
    return res;
  }

  private createMutationHost(): TsMutationHost {
    return {
      requireBuildHandle: () => this.requireActive().handle,
      getBuildView: () => this.getActiveView(),
      getRawItemsBySlot: () => this.requireActive().rawItemsBySlot,
      applyUpstreamEdits: async (edits, rawSlotUpdates) => {
        const prev = this.requireActive();
        const res = await this.invokeUpstream("applyEdits", { build: prev.handle, edits });
        const nextHandle = readStringOr(res, "build");
        const nextRawBySlot = new Map<string, string>(prev.rawItemsBySlot);
        const unparsedLines = isUnknownArray(res.unparsedLines) ? res.unparsedLines : [];
        const beyondUpstream = isUnknownArray(res.beyondUpstream) ? res.beyondUpstream : [];
        const warnings = isUnknownArray(res.warnings) ? res.warnings : [];
        if (isEditIgnoredWarning(warnings) === null) {
          if (rawSlotUpdates?.set !== undefined) {
            nextRawBySlot.set(rawSlotUpdates.set[0], rawSlotUpdates.set[1]);
          }
          if (rawSlotUpdates?.remove !== undefined) {
            nextRawBySlot.delete(rawSlotUpdates.remove);
          }
        }
        this.active = {
          handle: nextHandle,
          gameVersion: prev.gameVersion,
          unparsedLines,
          beyondUpstream,
          rawItemsBySlot: nextRawBySlot,
          notesText: prev.notesText,
        };
        await this.closeHandleIfUnreferenced(prev.handle);
        return { handle: nextHandle, warnings, unparsedLines, beyondUpstream };
      },
    };
  }

  private createReadHost(): TsReadDispatchHost {
    return {
      requireActive: () => this.requireActive(),
      getActiveView: () => this.getActiveView(),
      getActiveEvaluate: (opts) => this.getActiveEvaluate(opts),
      getTreeForVersion: (gv, tv) => this.getTreeForVersion(gv, tv),
      invokeUpstream: (m, p) => this.invokeUpstream(m, p),
    };
  }

  private async handleImport(rawInput: string, isXml: boolean): Promise<Record<string, unknown>> {
    const trimmed = rawInput.trim();
    const useXml = isXml || trimmed.startsWith("<");
    const source = useXml ? { format: "xml", xml: trimmed } : { format: "code", code: trimmed };
    const prev = this.active;
    const res = await this.invokeUpstream("importBuild", { source });
    const handle = readStringOr(res, "build");
    const gameVersion = readStringOr(res, "gameVersion");
    const unparsedLines = isUnknownArray(res.unparsedLines) ? res.unparsedLines : [];
    const beyondUpstream = isUnknownArray(res.beyondUpstream) ? res.beyondUpstream : [];
    const warnings = mapBuildWarningsToStrings(res.warnings);
    const decodedXml = useXml ? trimmed : (decodeShareCodeXml(trimmed) ?? "");
    this.active = {
      handle,
      gameVersion,
      unparsedLines,
      beyondUpstream,
      rawItemsBySlot:
        decodedXml.length > 0
          ? extractRawItemsBySlotFromXml(decodedXml)
          : new Map<string, string>(),
      notesText: decodedXml.length > 0 ? extractNotesTextFromXml(decodedXml) : "",
    };
    if (prev !== null) await this.closeHandleIfUnreferenced(prev.handle);
    return {
      ok: true,
      build: handle,
      gameVersion,
      warnings,
      engineWarnings: warnings,
      unparsedLines,
      beyondUpstream,
    };
  }

  private async handleExport(format: "code" | "xml"): Promise<Record<string, unknown>> {
    const cur = this.requireActive();
    const res = await this.invokeUpstream("exportBuild", { build: cur.handle, format });
    const src = isRecord(res.source) ? res.source : {};
    return format === "code"
      ? { ok: true, code: readStringOr(src, "code") }
      : { ok: true, xml: readStringOr(src, "xml") };
  }

  private async dispatchMethod(
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    if (ownValue(UNSUPPORTED_METHOD_REASONS, method) !== undefined) {
      throw makeTsUnsupportedError(method);
    }
    const mutated = await dispatchTsMutationMethod(this.createMutationHost(), method, params);
    if (mutated !== null) return mutated;
    const readRes = await dispatchTsReadMethod(this.createReadHost(), method, params);
    if (readRes !== null) return readRes;

    switch (method) {
      case "version":
        return {
          ok: true,
          engine: "ts",
          pobVersion: this.pobVersion,
          bridge: this.bridgeVersion,
          translate: false,
          caps: this.caps,
          ...this.helloInfo,
        };
      case "set_locale":
        return this.setLocale(readStringOr(params, "lang") || "en");
      case "pump":
        return { ok: true };
      case "get_engine_diagnostics":
        return {
          ok: true,
          engine: "ts",
          pobVersion: this.pobVersion,
          beyondUpstream: this.config.beyondUpstream,
          dataSource: this.config.dataSource,
          unparsedLineCount: this.active?.unparsedLines.length ?? 0,
          beyondUpstreamLineCount: this.active?.beyondUpstream.length ?? 0,
        };
      case "import_code":
        return this.handleImport(readStringOr(params, "code"), false);
      case "load_xml":
        return this.handleImport(readStringOr(params, "xml"), true);
      case "export_code":
        return this.handleExport("code");
      case "save_xml":
        return this.handleExport("xml");
      case "close_build": {
        const cur = this.active;
        this.active = null;
        this.hasLoadedBuild = false;
        if (cur !== null) await this.closeHandleIfUnreferenced(cur.handle);
        return { ok: true, closed: cur !== null };
      }
      case "cow_snapshot": {
        const cur = this.requireActive();
        this.snapSeq += 1;
        const snapId = `ts_snap_${this.snapSeq}`;
        this.snapshots.set(snapId, cur);
        return { ok: true, snapId };
      }
      case "cow_restore": {
        const snapId = readStringOr(params, "snapId");
        const saved = this.snapshots.get(snapId);
        if (saved === undefined) {
          throw new AppError(
            "POE2-BRIDGE-ERROR",
            "BridgeError",
            `Unknown TS CoW snapshot '${snapId}'.`,
            {
              exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
            },
          );
        }
        const prev = this.active;
        this.active = saved;
        if (readOptionalBoolean(params, "drop") === true) this.snapshots.delete(snapId);
        if (prev !== null) await this.closeHandleIfUnreferenced(prev.handle);
        return { ok: true, snapId, restored: true };
      }
      case "cow_drop": {
        const snapId = readStringOr(params, "snapId");
        const saved = this.snapshots.get(snapId);
        this.snapshots.delete(snapId);
        if (saved !== undefined) await this.closeHandleIfUnreferenced(saved.handle);
        return { ok: true, snapId, dropped: saved !== undefined };
      }
      default:
        throw makeTsUnsupportedError(method);
    }
  }
}
