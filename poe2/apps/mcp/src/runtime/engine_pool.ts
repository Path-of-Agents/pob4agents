// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  type BridgeLoadClient,
  type BridgeLoadWithFixupsResult,
  markSlotRedTextProbeDegraded,
  type RedTextGateSlotState,
  refreshSlotRedTextGate,
  runBridgeLoadWithFixups,
} from "@pob4agents/analyzer";
import {
  DEFAULT_MAX_IDLE_WORKER_RSS_BYTES,
  readProcessRssBytes,
  type WorkerRssReader,
} from "@pob4agents/platform";
import { McpGuardError } from "../security.js";
import type { CachedBuildRecord } from "./build_cache.js";
import {
  assertRemainingBudgetMs,
  buildTenantBuildKey,
  createLeaseAbortedError,
  createLeasedAnalyzerWorker,
  createLeasedLoadClient,
  createLiveBridgeEngineWorker,
  type McpEngineWorkerFactory,
  type PendingWaiter,
  selectIdleSlot,
  takeNextWaiter,
  type WorkerSlot,
} from "./pool_helpers.js";

export {
  createLiveBridgeEngineWorker,
  type LiveBridgeWorkerConfig,
  type McpEngineWorker,
  type McpEngineWorkerFactory,
} from "./pool_helpers.js";

export interface McpEnginePoolOptions {
  readonly poolSize: number;
  readonly maxQueueDepth: number;
  readonly requestTimeoutMs: number;
  readonly engineDir: string;
  readonly runtimeDir: string;
  readonly assetsDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly workerFactory?: McpEngineWorkerFactory | undefined;
  readonly maxIdleWorkerRssBytes?: number | undefined;
  readonly readWorkerRssBytes?: WorkerRssReader | undefined;
}

export interface McpEnginePoolStats {
  readonly poolSize: number;
  readonly active: number;
  readonly queued: number;
  readonly maxQueueDepth: number;
}

interface AcquireSlotOptions {
  readonly preferredBuildKey?: string | undefined;
  readonly deadlineMs: number;
  readonly totalTimeoutMs: number;
}

/**
 * Bounded in-process LuaJIT bridge pool for multi-tenant MCP serving.
 * Caps concurrency (`poolSize`, default 1), enforces bounded queue depth (`POE2-POOL-BUSY`)
 * and end-to-end queue+execution deadlines (`POE2-REQUEST-TIMEOUT`), schedules idle slots and
 * waiters with `loadedBuildKey` affinity, and retires idle workers exceeding the RSS ceiling.
 */
export class McpEnginePool {
  private readonly poolSize: number;
  private readonly maxQueueDepth: number;
  private readonly requestTimeoutMs: number;
  private readonly maxIdleWorkerRssBytes: number;
  private readonly readWorkerRssBytes: WorkerRssReader;
  private readonly workerFactory: McpEngineWorkerFactory;
  private readonly slots: WorkerSlot[] = [];
  private readonly waiters: PendingWaiter[] = [];
  private readonly pendingRssChecks = new Set<Promise<void>>();
  private workerSeq = 0;
  private useSeq = 0;
  private activeCount = 0;
  private closed = false;

  constructor(options: McpEnginePoolOptions) {
    this.poolSize = Math.max(1, Math.min(2, Math.trunc(options.poolSize)));
    this.maxQueueDepth = Math.max(0, Math.trunc(options.maxQueueDepth));
    this.requestTimeoutMs = Math.max(100, Math.trunc(options.requestTimeoutMs));
    this.maxIdleWorkerRssBytes =
      options.maxIdleWorkerRssBytes !== undefined
        ? Math.max(0, Math.trunc(options.maxIdleWorkerRssBytes))
        : DEFAULT_MAX_IDLE_WORKER_RSS_BYTES;
    this.readWorkerRssBytes = options.readWorkerRssBytes ?? readProcessRssBytes;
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

  private resolveCallTimeoutMs(overrideMs: number | undefined): number {
    if (overrideMs === undefined) {
      return this.requestTimeoutMs;
    }
    return Math.max(20, Math.trunc(overrideMs));
  }

  private createFreshSlot(): WorkerSlot {
    this.workerSeq += 1;
    this.useSeq += 1;
    const workerId = `mcp-worker-${this.workerSeq}`;
    const slot: WorkerSlot = {
      workerId,
      worker: this.workerFactory(workerId),
      loadedBuildKey: null,
      busy: true,
      retired: false,
      lastUsedAt: this.useSeq,
      rssCheckInFlight: false,
      rssRescanNeeded: false,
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

  private pruneDeadIdleSlots(): void {
    const deadIdle = this.slots.filter(
      (slot) => !slot.busy && !slot.retired && !slot.worker.isAlive(),
    );
    for (const slot of deadIdle) {
      this.retireSlot(slot);
    }
  }

  private settleWaiterResolve(waiter: PendingWaiter, slot: WorkerSlot): void {
    if (waiter.settled) {
      return;
    }
    waiter.settled = true;
    clearTimeout(waiter.timer);
    waiter.resolve(slot);
  }

  private settleWaiterReject(waiter: PendingWaiter, err: Error): void {
    if (waiter.settled) {
      return;
    }
    waiter.settled = true;
    clearTimeout(waiter.timer);
    waiter.reject(err);
  }

  private acquireSlot(options: AcquireSlotOptions): Promise<WorkerSlot> {
    if (this.closed) {
      return Promise.reject(
        new McpGuardError("POE2-ENGINE-UNAVAILABLE", "PoE2 engine pool is closed."),
      );
    }
    this.pruneDeadIdleSlots();

    const canSpawn = this.waiters.length === 0 && this.activeCount < this.poolSize;
    const selection = selectIdleSlot(
      this.slots,
      this.poolSize,
      options.preferredBuildKey,
      canSpawn,
    );
    if (selection.kind === "slot") {
      selection.slot.busy = true;
      this.activeCount += 1;
      return Promise.resolve(selection.slot);
    }
    if (selection.kind === "spawn") {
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

    const remainingWaitMs = options.deadlineMs - Date.now();
    if (remainingWaitMs <= 0) {
      return Promise.reject(
        new McpGuardError(
          "POE2-REQUEST-TIMEOUT",
          `PoE2 engine request timed out after ${options.totalTimeoutMs}ms while waiting in queue.`,
        ),
      );
    }

    return new Promise<WorkerSlot>((resolve, reject) => {
      const waiter: PendingWaiter = {
        preferredBuildKey: options.preferredBuildKey,
        resolve,
        reject,
        settled: false,
        skippedCount: 0,
        timer: setTimeout(() => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) {
            this.waiters.splice(idx, 1);
          }
          reject(
            new McpGuardError(
              "POE2-REQUEST-TIMEOUT",
              `PoE2 engine request timed out after ${options.totalTimeoutMs}ms while waiting in queue.`,
            ),
          );
        }, remainingWaitMs),
      };
      this.waiters.push(waiter);
    });
  }

  private scheduleIdleRssCheck(slot: WorkerSlot): void {
    if (this.closed || slot.retired || slot.busy || this.maxIdleWorkerRssBytes <= 0) {
      return;
    }
    if (slot.rssCheckInFlight) {
      slot.rssRescanNeeded = true;
      return;
    }
    const pid = slot.worker.getWorkerPid?.() ?? null;
    if (pid === null) {
      return;
    }
    slot.rssCheckInFlight = true;
    slot.rssRescanNeeded = false;
    const runCheck = async (): Promise<void> => {
      try {
        const rssBytes = await this.readWorkerRssBytes(pid);
        if (
          this.closed ||
          slot.retired ||
          slot.busy ||
          !slot.worker.isAlive() ||
          slot.worker.getWorkerPid?.() !== pid
        ) {
          return;
        }
        if (
          rssBytes !== null &&
          Number.isFinite(rssBytes) &&
          rssBytes > this.maxIdleWorkerRssBytes
        ) {
          this.retireSlot(slot);
        }
      } catch {
        // Best-effort RSS guard: never throw unhandled rejections on read failure.
      } finally {
        slot.rssCheckInFlight = false;
        if (!this.closed && !slot.retired && !slot.busy && slot.rssRescanNeeded) {
          slot.rssRescanNeeded = false;
          this.scheduleIdleRssCheck(slot);
        }
      }
    };
    const checkPromise = runCheck().finally(() => {
      this.pendingRssChecks.delete(checkPromise);
    });
    this.pendingRssChecks.add(checkPromise);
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
        if (next.settled) {
          continue;
        }
        try {
          const fresh = this.createFreshSlot();
          this.settleWaiterResolve(next, fresh);
          return;
        } catch (err) {
          this.settleWaiterReject(next, err instanceof Error ? err : new Error(String(err)));
        }
      }
      this.activeCount = Math.max(0, this.activeCount - 1);
      return;
    }

    while (this.waiters.length > 0) {
      const next = takeNextWaiter(this.waiters, slot.loadedBuildKey);
      if (next === undefined) {
        break;
      }
      if (!next.settled) {
        this.settleWaiterResolve(next, slot);
        return;
      }
    }

    slot.busy = false;
    this.useSeq += 1;
    slot.lastUsedAt = this.useSeq;
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.scheduleIdleRssCheck(slot);
  }

  private async runLeaseWithTimeout<T>(
    slot: WorkerSlot,
    remainingTimeoutMs: number,
    totalTimeoutMs: number,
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
      timer = setTimeout(
        () => {
          leaseAborted = true;
          this.retireSlot(slot);
          reject(
            new McpGuardError(
              "POE2-REQUEST-TIMEOUT",
              `PoE2 engine operation timed out after ${totalTimeoutMs}ms.`,
            ),
          );
        },
        Math.max(1, remainingTimeoutMs),
      );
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
    const totalTimeoutMs = this.requestTimeoutMs;
    const deadlineMs = Date.now() + totalTimeoutMs;
    const slot = await this.acquireSlot({ deadlineMs, totalTimeoutMs });
    try {
      const remainingMs = assertRemainingBudgetMs(deadlineMs, totalTimeoutMs);
      try {
        return await this.runLeaseWithTimeout(
          slot,
          remainingMs,
          totalTimeoutMs,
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
      }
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
      readonly timeoutMs?: number | undefined;
    } = {},
  ): Promise<T> {
    const totalTimeoutMs = this.resolveCallTimeoutMs(options.timeoutMs);
    const deadlineMs = Date.now() + totalTimeoutMs;
    const targetKey = buildTenantBuildKey(cached);
    const slot = await this.acquireSlot({
      preferredBuildKey: targetKey,
      deadlineMs,
      totalTimeoutMs,
    });
    try {
      const remainingMs = assertRemainingBudgetMs(deadlineMs, totalTimeoutMs);
      try {
        return await this.runLeaseWithTimeout(
          slot,
          remainingMs,
          totalTimeoutMs,
          async ({ analyzerWorker, loadClient, isAborted, getAbortError }) => {
            if (slot.loadedBuildKey !== targetKey || !slot.worker.isAlive()) {
              slot.loadedBuildKey = null;
              await runBridgeLoadWithFixups(loadClient, cached.code, cached.xml);
              if (isAborted()) {
                throw getAbortError();
              }
              const gateAlreadyFresh =
                cached.redTextState.redTextGate !== undefined &&
                cached.redTextState.redTextGate.rev === cached.redTextState.rev;
              if (!gateAlreadyFresh) {
                try {
                  await refreshSlotRedTextGate(cached.redTextState, analyzerWorker);
                } catch (probeErr) {
                  if (isAborted()) {
                    throw probeErr;
                  }
                  markSlotRedTextProbeDegraded(cached.redTextState);
                }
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
      }
    } finally {
      this.releaseSlot(slot);
    }
  }

  /**
   * Asynchronously pre-warm one idle LuaJIT engine worker using a read-only diagnostics probe
   * (`get_engine_diagnostics`) so the first build import avoids cold-start latency without marking
   * the worker dirty. Failures are reported via `onWarn` and never crash server startup.
   */
  async warmup(onWarn?: (err: Error) => void): Promise<void> {
    if (this.closed || this.slots.length > 0 || this.activeCount > 0) {
      return;
    }
    const totalTimeoutMs = this.requestTimeoutMs;
    const deadlineMs = Date.now() + totalTimeoutMs;
    let slot: WorkerSlot;
    try {
      slot = await this.acquireSlot({ deadlineMs, totalTimeoutMs });
    } catch (err) {
      if (!this.closed) {
        onWarn?.(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    }
    try {
      const remainingMs = assertRemainingBudgetMs(deadlineMs, totalTimeoutMs, "PoE2 engine warmup");
      await this.runLeaseWithTimeout(
        slot,
        remainingMs,
        totalTimeoutMs,
        async ({ analyzerWorker }) => {
          if (typeof analyzerWorker.getEngineDiagnostics === "function") {
            await analyzerWorker.getEngineDiagnostics();
          } else {
            await analyzerWorker.call("get_engine_diagnostics", {});
          }
        },
      );
    } catch (err) {
      this.retireSlot(slot);
      if (!this.closed) {
        onWarn?.(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      this.releaseSlot(slot);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter !== undefined) {
        this.settleWaiterReject(
          waiter,
          new McpGuardError("POE2-ENGINE-UNAVAILABLE", "PoE2 engine pool closed."),
        );
      }
    }
    const closers = this.slots.map((slot) => {
      slot.retired = true;
      slot.loadedBuildKey = null;
      return slot.worker.close().catch(() => {});
    });
    this.slots.length = 0;
    this.activeCount = 0;
    await Promise.allSettled([...closers, ...this.pendingRssChecks]);
  }
}
