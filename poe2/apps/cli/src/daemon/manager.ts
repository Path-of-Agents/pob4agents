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
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import {
  type BridgeClient,
  BridgePool,
  isValidEngineDir,
  normalizeSlotName,
  resolveEngineRoot,
} from "@pob4agents/lua-bridge";
import { DEFAULT_MAX_IDLE_WORKER_RSS_BYTES, readProcessRssBytes } from "@pob4agents/platform";
import {
  DAEMON_RPC_PARAMS,
  type DaemonRpcAction,
  type DaemonRpcParsedParams,
  isDaemonRpcAction,
  safeParseDaemonRpcParams,
} from "@pob4agents/schema";
import type { HttpFetcher } from "@pob4agents/updater";
import { resolveEffectiveAssetsDir } from "../assets/ssot_assets.js";
import { getActiveLang } from "../locale/locale_cfg.js";
import { registerAnalysisRpcHandlers } from "./handlers/analysis.js";
import { handleBridgeRpc, registerEngineRpcHandlers } from "./handlers/engine.js";
import { registerExtremeRpcHandler } from "./handlers/extreme.js";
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
  removeSlotRecoveryFileIfOwned,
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

function parseValidatedRpcParams<A extends DaemonRpcAction>(
  action: A,
  params: Readonly<Record<string, unknown>>,
): DaemonRpcParsedParams<A> {
  const checked = safeParseDaemonRpcParams(action, params);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid params for daemon RPC action '${action}': ${where}${issue?.message ?? "invalid"}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return checked.data;
}

type ValidatedRpcDispatcher = (
  params: Readonly<Record<string, unknown>>,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

function resolveMaxLiveSlots(
  override: number | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): number | undefined {
  if (override !== undefined) {
    return override;
  }
  const raw = env[POB2_ENV_KEYS.MAX_LIVE_SLOTS]?.trim();
  if (raw === undefined || raw.length === 0 || !/^\d+$/.test(raw)) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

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
  readonly fetcher: HttpFetcher | undefined;
  readonly publicKeys: readonly string[] | undefined;
  private readonly env: Readonly<NodeJS.ProcessEnv>;
  private readonly platform: NodeJS.Platform;
  private readonly updateEngineDir: string;
  private readonly slots = new Map<string, DaemonSlotRecord>();
  private readonly customHandlers = new Map<DaemonRpcAction, ValidatedRpcDispatcher>();
  private readonly bridgePool: BridgePool | null;
  private readonly prewarmTasks = new Map<string, Promise<void>>();
  private readonly warmMainWorker: boolean;
  private lastActiveMs: number;
  private stopping = false;
  private shutdownPromise: Promise<void> | null = null;
  private onShutdownCallback: (() => Promise<void> | void) | null = null;

  constructor(options: DaemonManagerOptions) {
    this.runtimeDir = path.resolve(options.runtimeDir);
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.engineDir = path.resolve(
      options.engineDir ??
        resolveEngineRoot(this.runtimeDir, { env: this.env, platform: this.platform }),
    );
    this.updateEngineDir = path.resolve(
      options.engineDir ??
        resolveEngineRoot(this.runtimeDir, {
          env: this.env,
          platform: this.platform,
          fallbackToDefaultDataDir: false,
        }),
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
    this.fetcher = options.fetcher;
    this.publicKeys = options.publicKeys;
    this.warmMainWorker = options.warmMainWorker === true;

    this.ensureSlotRecord("main");
    this.ensureSlotRecord("compare");
    const restoredSlots = restoreSlotsFromRecoveryFile(this.runtimeDir, this.slots);
    if (restoredSlots > 0) {
      this.persistSlotsRecovery();
    }

    const engineReady =
      options.bridgeClientFactory !== undefined ||
      isValidEngineDir(this.engineDir, { env: this.env, platform: this.platform });
    const maxLiveSlots = resolveMaxLiveSlots(options.maxLiveSlots, this.env);
    const maxIdleWorkerRssBytes =
      options.maxIdleWorkerRssBytes ?? DEFAULT_MAX_IDLE_WORKER_RSS_BYTES;
    const readWorkerRssBytes = options.readWorkerRssBytes ?? readProcessRssBytes;

    if (options.bridgeClientFactory !== undefined) {
      this.bridgePool = new BridgePool({
        clientFactory: options.bridgeClientFactory,
        initialSlots: ["main"],
        ...(maxLiveSlots !== undefined ? { maxLiveSlots } : {}),
        maxIdleWorkerRssBytes,
        readWorkerRssBytes,
      });
    } else if (engineReady) {
      this.bridgePool = new BridgePool({
        clientOptions: {
          engineDir: this.engineDir,
          runtimeDir: this.runtimeDir,
          assetsDir: this.assetsDir,
          luaDir: this.luaDir,
          dataDir: this.dataDir,
          env: this.env,
          platform: this.platform,
          lang: getActiveLang(this.runtimeDir, this.env).lang,
        },
        initialSlots: ["main"],
        ...(maxLiveSlots !== undefined ? { maxLiveSlots } : {}),
        maxIdleWorkerRssBytes,
        readWorkerRssBytes,
      });
    } else {
      this.bridgePool = null;
    }

    registerEngineRpcHandlers(this);
    registerAnalysisRpcHandlers(this);
    registerExtremeRpcHandler(this);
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
   * Extensibility hook for Stage 2B (`market` / `analyzer` RPC handlers).
   */
  registerRpcHandler<A extends DaemonRpcAction>(action: A, handler: DaemonRpcHandler<A>): void {
    this.customHandlers.set(action, (rawParams) =>
      handler(parseValidatedRpcParams(action, rawParams)),
    );
  }

  getUpdateEngineDir(): string {
    return this.updateEngineDir;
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
  async ensureSlotRehydrated(rawSlot: string, client: BridgeClient): Promise<void> {
    await rehydrateSlotClientIfNeeded(this.slots.get(normalizeSlotName(rawSlot)), client);
  }
  persistSlotsRecovery(): void {
    persistSlotsToRecoveryFile(this.runtimeDir, this.slots, {
      pid: process.pid,
      token: this.token,
    });
  }

  async dropSlot(rawSlot: string): Promise<void> {
    const slotName = normalizeSlotName(rawSlot);
    if (slotName === "main" || slotName === "compare") {
      return;
    }
    const rec = this.slots.get(slotName);
    if (this.bridgePool !== null) {
      await this.bridgePool.closeSlot(slotName);
    }
    this.slots.delete(slotName);
    if (rec?.ephemeral !== true) {
      this.persistSlotsRecovery();
    }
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

  loadIntoSlot(params: Readonly<DaemonRpcParsedParams<"load">>): Promise<Record<string, unknown>> {
    return this.handleLoad(params);
  }

  runBridgeRpc(
    params: Readonly<DaemonRpcParsedParams<"bridge_rpc">>,
  ): Promise<Record<string, unknown>> {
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
      const isEphemeral = slotName.startsWith("extreme-tmp-");
      rec = {
        slotName,
        committedCode: null,
        sourceLabel: null,
        buildInfo: null,
        rev: 0,
        undoStack: [],
        redoStack: [],
        ...(isEphemeral ? { ephemeral: true } : {}),
      };
      this.slots.set(slotName, rec);
    }
    return rec;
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
    const slotsStatus: Record<string, unknown> = {};
    for (const name of [...this.slots.keys()].sort()) {
      slotsStatus[name] = this.buildSlotStatus(name);
    }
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
      main: slotsStatus.main ?? this.buildSlotStatus("main"),
      compare: slotsStatus.compare ?? this.buildSlotStatus("compare"),
      slots: slotsStatus,
    };
  }

  private handleLoad(
    params: Readonly<DaemonRpcParsedParams<"load">>,
  ): Promise<Record<string, unknown>> {
    return executeDaemonSlotLoad(this, params);
  }

  private handleUndoOrRedo(
    direction: "undo" | "redo",
    params: Readonly<DaemonRpcParsedParams<"undo">>,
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
    const custom = this.customHandlers.get(action);
    if (custom !== undefined) {
      return custom(params);
    }

    switch (action) {
      case "ping":
        parseValidatedRpcParams("ping", params);
        return { ok: true, game: GAME_ID, pong: true, pid: process.pid };
      case "status":
        parseValidatedRpcParams("status", params);
        return this.buildStatusPayload();
      case "stop": {
        parseValidatedRpcParams("stop", params);
        const pid = process.pid;
        setImmediate(() => {
          void this.shutdownAll();
        });
        return { ok: true, game: GAME_ID, stopped: true, pid };
      }
      case "load":
      case "slot_load":
        return this.handleLoad(parseValidatedRpcParams(action, params));
      case "undo":
      case "slot_undo":
        return this.handleUndoOrRedo("undo", parseValidatedRpcParams(action, params));
      case "redo":
      case "slot_redo":
        return this.handleUndoOrRedo("redo", parseValidatedRpcParams(action, params));
      default:
        // In the table but not registered: a wiring fault, not the caller's.
        throw new Error(`Daemon RPC action '${action}' has no handler.`);
    }
  }

  shutdownAll(options?: { readonly preserveSlotRecovery?: boolean | undefined }): Promise<void> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }
    this.stopping = true;
    const preserveSlotRecovery = options?.preserveSlotRecovery === true;
    this.shutdownPromise = (async () => {
      try {
        if (this.onShutdownCallback !== null) {
          await this.onShutdownCallback();
        }
        if (this.bridgePool !== null) {
          await this.bridgePool.closeAll();
        }
        if (this.prewarmTasks.size > 0) {
          await Promise.allSettled([...this.prewarmTasks.values()]);
        }
      } finally {
        if (!preserveSlotRecovery) {
          removeSlotRecoveryFileIfOwned(this.runtimeDir, {
            pid: process.pid,
            token: this.token,
          });
        }
        removeDaemonStateIfOwned(this.runtimeDir, process.pid, this.token);
      }
    })();
    return this.shutdownPromise;
  }
}

export { CrossGameError };
