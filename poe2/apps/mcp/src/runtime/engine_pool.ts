// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  type BridgeLoadClient,
  type BridgeLoadWithFixupsResult,
  createBridgeClientWorkerAdapter,
  markSlotRedTextProbeDegraded,
  type RedTextGateSlotState,
  refreshSlotRedTextGate,
  runBridgeLoadWithFixups,
} from "@pob4agents/analyzer";
import { BridgeClient, type EngineCaller } from "@pob4agents/lua-bridge";
import { McpGuardError } from "../security.js";
import type { CachedBuildRecord } from "./build_cache.js";

export interface LiveBridgeWorkerConfig {
  readonly engineDir: string;
  readonly runtimeDir: string;
  readonly assetsDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

/**
 * Runtime engine worker abstraction consumed by `McpEnginePool`.
 * Production builds wrap a live `BridgeClient`; tests may inject a deterministic fake worker.
 */
export interface McpEngineWorker {
  readonly workerId: string;
  readonly analyzerWorker: AnalyzerWorker;
  readonly loadClient: BridgeLoadClient;
  isAlive(): boolean;
  close(): Promise<void>;
}

export type McpEngineWorkerFactory = (workerId: string) => McpEngineWorker;

export interface McpEnginePoolOptions {
  readonly poolSize: number;
  readonly maxQueueDepth: number;
  readonly requestTimeoutMs: number;
  readonly engineDir: string;
  readonly runtimeDir: string;
  readonly assetsDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly workerFactory?: McpEngineWorkerFactory | undefined;
}

export interface McpEnginePoolStats {
  readonly poolSize: number;
  readonly active: number;
  readonly queued: number;
  readonly maxQueueDepth: number;
}

interface WorkerSlot {
  readonly workerId: string;
  readonly worker: McpEngineWorker;
  loadedBuildKey: string | null;
  busy: boolean;
  retired: boolean;
}

interface PendingWaiter {
  readonly resolve: (slot: WorkerSlot) => void;
  readonly reject: (err: Error) => void;
}

export function createLiveBridgeEngineWorker(
  workerId: string,
  clientOptions: LiveBridgeWorkerConfig,
): McpEngineWorker {
  const client = new BridgeClient({
    slotName: workerId,
    engineDir: clientOptions.engineDir,
    runtimeDir: clientOptions.runtimeDir,
    assetsDir: clientOptions.assetsDir,
    env: clientOptions.env,
  });
  const analyzerWorker = createBridgeClientWorkerAdapter(client, {
    engineDir: clientOptions.engineDir,
  });
  return {
    workerId,
    analyzerWorker,
    loadClient: client,
    isAlive: () => client.isAlive(),
    close: () => client.close(),
  };
}

function buildTenantBuildKey(cached: CachedBuildRecord): string {
  return `${cached.userId}\0${cached.buildId}\0${cached.revision}\0${cached.contentHash}`;
}

function createLeaseAbortedError(poolClosed: boolean): McpGuardError {
  if (poolClosed) {
    return new McpGuardError(
      "POE2-ENGINE-UNAVAILABLE",
      "PoE2 engine pool is closed; subsequent RPCs on this lease are blocked.",
    );
  }
  return new McpGuardError(
    "POE2-REQUEST-TIMEOUT",
    "PoE2 engine lease was aborted after timeout; subsequent RPCs on this lease are blocked.",
  );
}

function createLeasedAnalyzerWorker(
  raw: AnalyzerWorker,
  isAborted: () => boolean,
  getAbortError: () => McpGuardError,
): AnalyzerWorker {
  const assertActive = (): void => {
    if (isAborted()) {
      throw getAbortError();
    }
  };

  return {
    slotName: raw.slotName,
    get lastGoodCode() {
      return raw.lastGoodCode;
    },
    set lastGoodCode(val: string | null) {
      if (!isAborted()) {
        raw.lastGoodCode = val;
      }
    },
    get hasLoadedBuild() {
      return raw.hasLoadedBuild;
    },
    set hasLoadedBuild(val: boolean) {
      if (!isAborted()) {
        raw.hasLoadedBuild = val;
      }
    },
    get pobVersion() {
      return raw.pobVersion;
    },
    ...(raw.engineDir !== undefined ? { engineDir: raw.engineDir } : {}),
    ...(raw.slotHistory !== undefined ? { slotHistory: raw.slotHistory } : {}),
    isAlive() {
      return !isAborted() && raw.isAlive();
    },
    getGeneration() {
      return raw.getGeneration();
    },
    getRequestCount() {
      return raw.getRequestCount();
    },
    getCaps() {
      return raw.getCaps();
    },
    async call(method, params, timeoutMs) {
      assertActive();
      const res = await raw.call(method, params, timeoutMs);
      assertActive();
      return res;
    },
    ...(raw.callBatch !== undefined
      ? {
          callBatch: (async (calls, timeoutMs) => {
            assertActive();
            const res = await raw.callBatch?.(calls, timeoutMs);
            assertActive();
            return res ?? [];
          }) satisfies NonNullable<AnalyzerWorker["callBatch"]>,
        }
      : {}),
    ...(raw.getEngineDiagnostics !== undefined
      ? {
          async getEngineDiagnostics() {
            assertActive();
            const res = await raw.getEngineDiagnostics?.();
            assertActive();
            return res ?? {};
          },
        }
      : {}),
  };
}

function createLeasedLoadClient(
  raw: BridgeLoadClient,
  isAborted: () => boolean,
  getAbortError: () => McpGuardError,
): BridgeLoadClient {
  const call: EngineCaller = async (method, params) => {
    if (isAborted()) {
      throw getAbortError();
    }
    const res = await raw.call(method, params);
    if (isAborted()) {
      throw getAbortError();
    }
    return res;
  };
  return {
    call,
    getCaps() {
      return raw.getCaps();
    },
    recordLoadedBuild(code) {
      if (!isAborted()) {
        raw.recordLoadedBuild(code);
      }
    },
  };
}

/**
 * Bounded in-process LuaJIT bridge pool for multi-tenant MCP serving.
 * Caps concurrency (`poolSize`, default 1), enforces bounded queue depth (`POE2-POOL-BUSY`),
 * aborts and permanently retires timed-out leases (`POE2-REQUEST-TIMEOUT`) so zombie coroutines
 * can never interleave RPCs with subsequent tenants, and skips redundant reloads on same-build calls.
 */
export class McpEnginePool {
  private readonly poolSize: number;
  private readonly maxQueueDepth: number;
  private readonly requestTimeoutMs: number;
  private readonly workerFactory: McpEngineWorkerFactory;
  private readonly slots: WorkerSlot[] = [];
  private readonly waiters: PendingWaiter[] = [];
  private workerSeq = 0;
  private activeCount = 0;
  private closed = false;

  constructor(options: McpEnginePoolOptions) {
    this.poolSize = Math.max(1, Math.min(2, Math.trunc(options.poolSize)));
    this.maxQueueDepth = Math.max(0, Math.trunc(options.maxQueueDepth));
    this.requestTimeoutMs = Math.max(100, Math.trunc(options.requestTimeoutMs));
    this.workerFactory =
      options.workerFactory ??
      ((workerId) =>
        createLiveBridgeEngineWorker(workerId, {
          engineDir: options.engineDir,
          runtimeDir: options.runtimeDir,
          assetsDir: options.assetsDir,
          env: options.env,
        }));
  }

  stats(): McpEnginePoolStats {
    return {
      poolSize: this.poolSize,
      active: this.activeCount,
      queued: this.waiters.length,
      maxQueueDepth: this.maxQueueDepth,
    };
  }

  private createFreshSlot(): WorkerSlot {
    this.workerSeq += 1;
    const workerId = `mcp-worker-${this.workerSeq}`;
    const slot: WorkerSlot = {
      workerId,
      worker: this.workerFactory(workerId),
      loadedBuildKey: null,
      busy: true,
      retired: false,
    };
    this.slots.push(slot);
    return slot;
  }

  private retireSlot(slot: WorkerSlot): void {
    if (slot.retired) {
      return;
    }
    slot.retired = true;
    slot.loadedBuildKey = null;
    const idx = this.slots.indexOf(slot);
    if (idx >= 0) {
      this.slots.splice(idx, 1);
    }
    void slot.worker.close().catch(() => {});
  }

  private acquireSlot(): Promise<WorkerSlot> {
    if (this.closed) {
      return Promise.reject(
        new McpGuardError("POE2-ENGINE-UNAVAILABLE", "PoE2 engine pool is closed."),
      );
    }
    for (const slot of this.slots) {
      if (!slot.busy && !slot.retired) {
        slot.busy = true;
        this.activeCount += 1;
        return Promise.resolve(slot);
      }
    }
    if (this.slots.length < this.poolSize) {
      try {
        const slot = this.createFreshSlot();
        this.activeCount += 1;
        return Promise.resolve(slot);
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
    if (this.waiters.length >= this.maxQueueDepth) {
      return Promise.reject(
        new McpGuardError(
          "POE2-POOL-BUSY",
          `PoE2 engine pool is busy (active=${this.activeCount}, queued=${this.waiters.length}/${this.maxQueueDepth}); retry shortly.`,
        ),
      );
    }
    return new Promise<WorkerSlot>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  private releaseSlot(slot: WorkerSlot): void {
    if (this.closed) {
      this.retireSlot(slot);
      this.activeCount = Math.max(0, this.activeCount - 1);
      return;
    }

    if (slot.retired || !slot.worker.isAlive()) {
      this.retireSlot(slot);
      while (!this.closed && this.slots.length < this.poolSize) {
        const next = this.waiters.shift();
        if (next === undefined) {
          break;
        }
        try {
          const fresh = this.createFreshSlot();
          next.resolve(fresh);
          return;
        } catch (err) {
          next.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
      this.activeCount = Math.max(0, this.activeCount - 1);
      return;
    }

    const next = this.waiters.shift();
    if (next !== undefined) {
      next.resolve(slot);
      return;
    }
    slot.busy = false;
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  private async runLeaseWithTimeout<T>(
    slot: WorkerSlot,
    fn: (lease: {
      readonly analyzerWorker: AnalyzerWorker;
      readonly loadClient: BridgeLoadClient;
      readonly isAborted: () => boolean;
      readonly getAbortError: () => McpGuardError;
    }) => Promise<T>,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let leaseAborted = false;
    const isAborted = (): boolean => leaseAborted || this.closed || slot.retired;
    const getAbortError = (): McpGuardError => createLeaseAbortedError(this.closed);
    const leasedAnalyzer = createLeasedAnalyzerWorker(
      slot.worker.analyzerWorker,
      isAborted,
      getAbortError,
    );
    const leasedLoader = createLeasedLoadClient(slot.worker.loadClient, isAborted, getAbortError);

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        leaseAborted = true;
        this.retireSlot(slot);
        reject(
          new McpGuardError(
            "POE2-REQUEST-TIMEOUT",
            `PoE2 engine operation timed out after ${this.requestTimeoutMs}ms.`,
          ),
        );
      }, this.requestTimeoutMs);
    });

    const workPromise = fn({
      analyzerWorker: leasedAnalyzer,
      loadClient: leasedLoader,
      isAborted,
      getAbortError,
    });
    // Suppress unhandled rejection if the aborted zombie coroutine rejects after timeout.
    workPromise.catch(() => {});

    try {
      return await Promise.race([workPromise, timeoutPromise]);
    } catch (err) {
      if (leaseAborted) {
        this.retireSlot(slot);
      }
      throw err;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Import and calibrate a fresh build on a pooled worker (used by `poe2_import_build`).
   * Runs the red-text probe against a temporary state before invoking `onLoaded` so a probe
   * timeout never commits or evicts entries in `BuildCacheStore`.
   */
  async importBuild(
    resolvedCode: string,
    resolvedXml: string,
    onLoaded?: (result: BridgeLoadWithFixupsResult) => CachedBuildRecord,
  ): Promise<{
    readonly loadResult: BridgeLoadWithFixupsResult;
    readonly cached: CachedBuildRecord | null;
  }> {
    const slot = await this.acquireSlot();
    try {
      return await this.runLeaseWithTimeout(
        slot,
        async ({ analyzerWorker, loadClient, isAborted, getAbortError }) => {
          slot.loadedBuildKey = null;
          const loadResult = await runBridgeLoadWithFixups(loadClient, resolvedCode, resolvedXml);
          if (isAborted()) {
            throw getAbortError();
          }
          const tempRedTextState: RedTextGateSlotState = { rev: 1 };
          if (onLoaded !== undefined) {
            try {
              await refreshSlotRedTextGate(tempRedTextState, analyzerWorker);
            } catch (probeErr) {
              if (isAborted()) {
                throw probeErr;
              }
              markSlotRedTextProbeDegraded(tempRedTextState);
            }
            if (isAborted()) {
              throw getAbortError();
            }
          }
          const cached = onLoaded !== undefined ? onLoaded(loadResult) : null;
          if (cached !== null) {
            Object.assign(cached.redTextState, tempRedTextState);
            slot.loadedBuildKey = buildTenantBuildKey(cached);
          }
          return { loadResult, cached };
        },
      );
    } catch (err) {
      slot.loadedBuildKey = null;
      throw err;
    } finally {
      this.releaseSlot(slot);
    }
  }

  /**
   * Run an analysis, export, or CoW `what_if` operation with `cached` guaranteed loaded on the
   * leased worker. Skips redundant XML reload only when the leased worker already holds the
   * exact `(userId, buildId, revision, contentHash)`. Pass `invalidateAfter: true` (or return
   * `false` from `verifyCleanResult`) whenever an operation mutates worker state so committed
   * state is never relied upon as dangling worker memory across requests or tenants.
   */
  async withLoadedBuild<T>(
    cached: CachedBuildRecord,
    fn: (worker: AnalyzerWorker) => Promise<T>,
    options: {
      readonly verifyCleanResult?: ((res: T) => boolean) | undefined;
      readonly invalidateAfter?: boolean | undefined;
    } = {},
  ): Promise<T> {
    const slot = await this.acquireSlot();
    const targetKey = buildTenantBuildKey(cached);
    try {
      return await this.runLeaseWithTimeout(
        slot,
        async ({ analyzerWorker, loadClient, isAborted, getAbortError }) => {
          if (slot.loadedBuildKey !== targetKey || !slot.worker.isAlive()) {
            slot.loadedBuildKey = null;
            await runBridgeLoadWithFixups(loadClient, cached.code, cached.xml);
            if (isAborted()) {
              throw getAbortError();
            }
            try {
              await refreshSlotRedTextGate(cached.redTextState, analyzerWorker);
            } catch (probeErr) {
              if (isAborted()) {
                throw probeErr;
              }
              markSlotRedTextProbeDegraded(cached.redTextState);
            }
            if (isAborted()) {
              throw getAbortError();
            }
            slot.loadedBuildKey = targetKey;
          }
          const result = await fn(analyzerWorker);
          if (isAborted()) {
            throw getAbortError();
          }
          if (
            options.invalidateAfter === true ||
            (options.verifyCleanResult !== undefined && !options.verifyCleanResult(result))
          ) {
            slot.loadedBuildKey = null;
          }
          return result;
        },
      );
    } catch (err) {
      slot.loadedBuildKey = null;
      throw err;
    } finally {
      this.releaseSlot(slot);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    while (this.waiters.length > 0) {
      const w = this.waiters.shift();
      w?.reject(new McpGuardError("POE2-ENGINE-UNAVAILABLE", "PoE2 engine pool closed."));
    }
    const closers = this.slots.map((slot) => {
      slot.retired = true;
      slot.loadedBuildKey = null;
      return slot.worker.close().catch(() => {});
    });
    this.slots.length = 0;
    this.activeCount = 0;
    await Promise.all(closers);
  }
}
