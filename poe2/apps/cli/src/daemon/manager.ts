// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isTruthyEnv,
  POB2_ENV_KEYS,
} from "@pob4agents/core";
import {
  BridgePool,
  type EngineBackendKind,
  type EngineClient,
  isValidEngineDir,
  loadTsEngineRuntime,
  normalizeSlotName,
  resolveEngineBackend,
  resolveTsEngineConfig,
  TsEngineClient,
  type TsEngineRuntime,
} from "@pob4agents/lua-bridge";
import { DAEMON_RPC_PARAMS, type DaemonRpcAction, isDaemonRpcAction } from "@pob4agents/schema";
import { getActiveLang, resolveEngineRoot } from "@pob4agents/updater";
import { resolveEffectiveAssetsDir, resolveSchemaErrorCode } from "../assets/ssot_assets.js";
import { CpuWorkerPool } from "../workers/cpu_pool.js";
import { registerAnalysisRpcHandlers } from "./handlers/analysis.js";
import { handleBridgeRpc, registerEngineRpcHandlers } from "./handlers/engine.js";
import { registerRebalanceRuneRpcHandlers } from "./handlers/rebalance_rune.js";
import {
  removeDaemonStateIfOwned,
  resolveDaemonIdleSec,
  resolveDaemonStatePath,
} from "./runtime.js";
import { executeDaemonSlotLoad, executeDaemonSlotUndoRedo } from "./slot_ops.js";
import {
  buildSlotStatusSnapshot,
  persistSlotsToRecoveryFile,
  rehydrateSlotClientIfNeeded,
  removeSlotRecoveryFile,
  restoreSlotsFromRecoveryFile,
} from "./slot_recovery.js";
import type {
  DaemonManagerOptions,
  DaemonRpcHandler,
  DaemonRpcHost,
  DaemonSlotRecord,
} from "./types.js";

/** Actions `dispatch` answers itself; every other action has a registered handler. */
const BUILT_IN_ACTIONS: ReadonlySet<DaemonRpcAction> = new Set<DaemonRpcAction>([
  "ping",
  "status",
  "stop",
  "load",
  "slot_load",
  "undo",
  "slot_undo",
  "redo",
  "slot_redo",
]);

export class DaemonManager implements DaemonRpcHost {
  readonly runtimeDir: string;
  readonly engineDir: string;
  readonly assetsDir: string | undefined;
  readonly luaDir: string | undefined;
  readonly dataDir: string | undefined;
  readonly token: string;
  readonly startedAt: string;
  readonly startedMs: number;
  readonly idleTimeoutSec: number;
  readonly disableGlobalIdle: boolean;
  readonly offline: boolean;
  readonly engineBackend: EngineBackendKind;
  private readonly env: Readonly<NodeJS.ProcessEnv>;
  private readonly platform: NodeJS.Platform;
  private readonly slots = new Map<string, DaemonSlotRecord>();
  private readonly customHandlers = new Map<DaemonRpcAction, DaemonRpcHandler>();
  private readonly bridgePool: BridgePool | null;
  private sharedTsRuntimePromise: Promise<TsEngineRuntime> | null = null;
  private readonly prewarmTasks = new Map<string, Promise<void>>();
  private readonly cpuPool: CpuWorkerPool;
  private readonly warmMainWorker: boolean;
  private cpuPoolReady = false;
  private lastActiveMs: number;
  private stopping = false;
  private onShutdownCallback: (() => Promise<void> | void) | null = null;

  constructor(options: DaemonManagerOptions) {
    this.runtimeDir = path.resolve(options.runtimeDir);
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.engineDir = path.resolve(
      options.engineDir ??
        resolveEngineRoot(this.runtimeDir, { env: this.env, platform: this.platform }),
    );
    this.assetsDir = resolveEffectiveAssetsDir({ assetsDir: options.assetsDir, env: this.env });
    this.luaDir = options.luaDir !== undefined ? path.resolve(options.luaDir) : undefined;
    this.dataDir = options.dataDir !== undefined ? path.resolve(options.dataDir) : undefined;
    this.token = options.token;
    this.startedMs = Date.now();
    this.startedAt = new Date(this.startedMs).toISOString();
    this.lastActiveMs = this.startedMs;
    this.idleTimeoutSec = resolveDaemonIdleSec(options.idleTimeoutSec, this.env);
    this.disableGlobalIdle = options.disableGlobalIdle === true;
    this.offline = options.offline === true;
    this.warmMainWorker = options.warmMainWorker === true;

    this.ensureSlotRecord("main");
    this.ensureSlotRecord("compare");
    restoreSlotsFromRecoveryFile(this.runtimeDir, this.slots);

    this.engineBackend = resolveEngineBackend(this.env);
    const activeLang = getActiveLang(this.runtimeDir, this.env).lang;

    if (options.bridgeClientFactory !== undefined) {
      this.bridgePool = new BridgePool({
        clientFactory: options.bridgeClientFactory,
        initialSlots: ["main"],
      });
    } else if (this.engineBackend === "ts") {
      const tsConfig = resolveTsEngineConfig({ env: this.env });
      const getSharedTsRuntime = (): Promise<TsEngineRuntime> => {
        if (this.sharedTsRuntimePromise === null) {
          const pending = loadTsEngineRuntime(tsConfig).catch((error: unknown) => {
            if (this.sharedTsRuntimePromise === pending) {
              this.sharedTsRuntimePromise = null;
            }
            throw error;
          });
          this.sharedTsRuntimePromise = pending;
        }
        return this.sharedTsRuntimePromise;
      };
      this.bridgePool = new BridgePool({
        clientFactory: (slotName: string) =>
          new TsEngineClient({
            slotName,
            config: tsConfig,
            runtimeProvider: getSharedTsRuntime,
            env: this.env,
            lang: activeLang,
          }),
        initialSlots: ["main"],
      });
    } else if (isValidEngineDir(this.engineDir, { env: this.env, platform: this.platform })) {
      this.bridgePool = new BridgePool({
        clientOptions: {
          engineDir: this.engineDir,
          runtimeDir: this.runtimeDir,
          assetsDir: this.assetsDir,
          luaDir: this.luaDir,
          dataDir: this.dataDir,
          env: this.env,
          platform: this.platform,
          lang: activeLang,
        },
        initialSlots: ["main"],
      });
    } else {
      this.bridgePool = null;
    }

    this.cpuPool = new CpuWorkerPool(
      options.cpuWorkerCount ?? 1,
      options.cpuWorkerInit ?? {},
      options.cpuPoolOptions ?? {},
    );

    registerEngineRpcHandlers(this);
    registerAnalysisRpcHandlers(this);
    registerRebalanceRuneRpcHandlers(this);
    // The action table promises a handler for each action; fail at start, not on first use.
    const unhandled = Object.keys(DAEMON_RPC_PARAMS).filter(
      (action) => !isDaemonRpcAction(action) || !this.handles(action),
    );
    if (unhandled.length > 0) {
      throw new Error(`Daemon RPC actions without a handler: ${unhandled.join(", ")}.`);
    }
  }

  private handles(action: DaemonRpcAction): boolean {
    return BUILT_IN_ACTIONS.has(action) || this.customHandlers.has(action);
  }

  setShutdownHook(hook: () => Promise<void> | void): void {
    this.onShutdownCallback = hook;
  }

  /**
   * Extensibility hook for Stage 2B (`importers` / `analyzer` RPC handlers).
   */
  registerRpcHandler(action: DaemonRpcAction, handler: DaemonRpcHandler): void {
    this.customHandlers.set(action, handler);
  }

  getEnv(): Readonly<NodeJS.ProcessEnv> {
    return this.env;
  }

  getPlatform(): NodeJS.Platform {
    return this.platform;
  }

  getBridgePool(): BridgePool | null {
    return this.bridgePool;
  }

  getSlotRecord(rawSlot?: string | null): DaemonSlotRecord {
    return this.ensureSlotRecord(rawSlot);
  }
  async ensureSlotRehydrated(rawSlot: string, client: EngineClient): Promise<void> {
    await rehydrateSlotClientIfNeeded(this.slots.get(normalizeSlotName(rawSlot)), client);
  }
  persistSlotsRecovery(): void {
    persistSlotsToRecoveryFile(this.runtimeDir, this.slots);
  }

  hasLoadedSlot(rawSlot?: string | null): boolean {
    const slotName = normalizeSlotName(rawSlot);
    const rec = this.slots.get(slotName);
    if (rec !== undefined && rec.committedCode !== null) {
      return true;
    }
    return (
      this.bridgePool?.hasSlot(slotName) === true &&
      this.bridgePool.getSlot(slotName).hasLoadedBuild
    );
  }

  requireLoadedSlot(rawSlot?: string | null): DaemonSlotRecord {
    const slotName = normalizeSlotName(rawSlot);
    const rec = this.slots.get(slotName);
    const clientLoaded =
      this.bridgePool?.hasSlot(slotName) === true &&
      this.bridgePool.getSlot(slotName).hasLoadedBuild;
    if (!clientLoaded && (rec === undefined || rec.committedCode === null)) {
      throw new AppError(
        resolveSchemaErrorCode("POE2-NO-BUILD", "POE2-INVALID-ARGS"),
        "InvalidArgs",
        `Build slot '${slotName}' has no build loaded. Run 'pob2 load <source> --target ${slotName}' first.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: `Load a PoE2 build into slot '${slotName}' first: pob2 load <source> --target ${slotName}`,
          details: { slot: slotName, hasLoadedBuild: false },
        },
      );
    }
    return rec ?? this.ensureSlotRecord(slotName);
  }

  loadIntoSlot(params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    return this.handleLoad(params);
  }

  runBridgeRpc(params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    return handleBridgeRpc(this, params);
  }

  async start(): Promise<void> {
    if (
      this.warmMainWorker &&
      this.bridgePool !== null &&
      !isTruthyEnv(this.env[POB2_ENV_KEYS.NO_PREWARM])
    ) {
      const mainClient = this.bridgePool.getSlot("main");
      const res = await mainClient.start();
      if (!res.ok) {
        throw res.error;
      }
    }
  }

  /**
   * Non-blocking background pre-warm of an idle slot's LuaJIT worker so engine
   * boot overlaps with HTTP startup, client handshakes, or remote URL fetches.
   * Rejections are swallowed here; the next real RPC surfaces genuine failures.
   */
  scheduleSlotPrewarm(rawSlot = "main"): void {
    if (
      this.stopping ||
      this.bridgePool === null ||
      isTruthyEnv(this.env[POB2_ENV_KEYS.NO_PREWARM])
    ) {
      return;
    }
    const slot = normalizeSlotName(rawSlot);
    if (this.prewarmTasks.has(slot)) {
      return;
    }
    const pool = this.bridgePool;
    const existing = pool.hasSlot(slot) ? pool.getSlot(slot) : null;
    if (existing !== null && (existing.isAlive() || existing.hasLoadedBuild)) {
      return;
    }
    const task = pool
      .runOnSlot(slot, async (client) => {
        if (this.stopping || client.isAlive() || client.hasLoadedBuild) {
          return;
        }
        await client.start();
      })
      .catch(() => {
        // Non-fatal background prewarm; explicit RPC calls surface startup errors.
      })
      .finally(() => {
        this.prewarmTasks.delete(slot);
      });
    this.prewarmTasks.set(slot, task);
  }

  private ensureSlotRecord(rawSlot?: string | null): DaemonSlotRecord {
    const slotName = normalizeSlotName(rawSlot);
    let rec = this.slots.get(slotName);
    if (rec === undefined) {
      rec = {
        slotName,
        committedCode: null,
        sourceLabel: null,
        buildInfo: null,
        rev: 0,
        undoStack: [],
        redoStack: [],
      };
      this.slots.set(slotName, rec);
    }
    return rec;
  }

  async getCpuPool(): Promise<CpuWorkerPool> {
    if (!this.cpuPoolReady) {
      await this.cpuPool.init();
      this.cpuPoolReady = true;
    }
    return this.cpuPool;
  }

  isIdle(nowMs = Date.now()): boolean {
    if (this.disableGlobalIdle || this.stopping) {
      return false;
    }
    return (nowMs - this.lastActiveMs) / 1000 >= this.idleTimeoutSec;
  }

  isStopping(): boolean {
    return this.stopping;
  }

  touch(): void {
    this.lastActiveMs = Date.now();
  }

  private buildSlotStatus(slotName: string): Record<string, unknown> {
    const rec = this.ensureSlotRecord(slotName);
    const client = this.bridgePool?.hasSlot(slotName)
      ? this.bridgePool.getSlot(slotName)
      : undefined;
    return buildSlotStatusSnapshot(rec, client);
  }

  buildStatusPayload(): Record<string, unknown> {
    const langInfo = getActiveLang(this.runtimeDir, this.env);
    const slotsMap = new Map<string, Record<string, unknown>>();
    for (const name of [...this.slots.keys()].sort()) {
      slotsMap.set(name, this.buildSlotStatus(name));
    }
    const slotsStatus = Object.fromEntries(slotsMap);
    const nowMs = Date.now();
    return {
      ok: true,
      game: GAME_ID,
      pid: process.pid,
      alive: !this.stopping,
      winLuaHost: this.platform === "win32",
      stateFile: resolveDaemonStatePath(this.runtimeDir),
      engineDir: this.engineDir,
      runtimeDir: this.runtimeDir,
      lang: langInfo.lang,
      langSource: langInfo.source,
      uptimeSec: Number(((nowMs - this.startedMs) / 1000).toFixed(1)),
      idleSec: Number(((nowMs - this.lastActiveMs) / 1000).toFixed(1)),
      engineAvailable: this.bridgePool !== null,
      engineBackend: this.engineBackend,
      main: slotsMap.get("main") ?? this.buildSlotStatus("main"),
      compare: slotsMap.get("compare") ?? this.buildSlotStatus("compare"),
      slots: slotsStatus,
    };
  }

  private handleLoad(params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    return executeDaemonSlotLoad(this, params);
  }

  private handleUndoOrRedo(
    direction: "undo" | "redo",
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    return executeDaemonSlotUndoRedo(this, direction, params);
  }

  async dispatch(
    action: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    this.touch();
    if (!isDaemonRpcAction(action)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown daemon RPC action: '${echoArg(action)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const checked = DAEMON_RPC_PARAMS[action].safeParse(params);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      const where =
        issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid params for daemon RPC action '${action}': ${where}${issue?.message ?? "invalid"}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const custom = this.customHandlers.get(action);
    if (custom !== undefined) {
      return custom(params);
    }

    switch (action) {
      case "ping":
        return { ok: true, game: GAME_ID, pong: true, pid: process.pid };
      case "status":
        return this.buildStatusPayload();
      case "stop": {
        const pid = process.pid;
        setImmediate(() => {
          void this.shutdownAll();
        });
        return { ok: true, game: GAME_ID, stopped: true, pid };
      }
      case "load":
      case "slot_load":
        return this.handleLoad(params);
      case "undo":
      case "slot_undo":
        return this.handleUndoOrRedo("undo", params);
      case "redo":
      case "slot_redo":
        return this.handleUndoOrRedo("redo", params);
      default:
        // In the table but not registered: a wiring fault, not the caller's.
        throw new Error(`Daemon RPC action '${action}' has no handler.`);
    }
  }

  async shutdownAll(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    removeSlotRecoveryFile(this.runtimeDir);
    removeDaemonStateIfOwned(this.runtimeDir, process.pid);
    if (this.bridgePool !== null) {
      await this.bridgePool.closeAll();
    }
    if (this.sharedTsRuntimePromise !== null) {
      const rt = await this.sharedTsRuntimePromise.catch(() => null);
      this.sharedTsRuntimePromise = null;
      if (rt !== null) {
        await rt.close().catch(() => undefined);
      }
    }
    if (this.prewarmTasks.size > 0) {
      await Promise.allSettled([...this.prewarmTasks.values()]);
    }
    // Even a pool whose init failed may have respawned a live worker.
    await this.cpuPool.close();
    this.cpuPoolReady = false;
    if (this.onShutdownCallback !== null) {
      await this.onShutdownCallback();
    }
  }
}

export { CrossGameError };
