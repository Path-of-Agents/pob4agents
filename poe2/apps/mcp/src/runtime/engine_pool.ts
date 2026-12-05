// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  type BridgeLoadClient,
  type BridgeLoadWithFixupsResult,
  createBridgeClientWorkerAdapter,
  markSlotRedTextProbeDegraded,
  refreshSlotRedTextGate,
  runBridgeLoadWithFixups,
} from "@pob4agents/analyzer";
import { BridgeClient } from "@pob4agents/lua-bridge";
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
  return `${cached.userId}\0${cached.buildId}`;
}

/**
 * Bounded in-process LuaJIT bridge pool for multi-tenant MCP serving.
 * Caps concurrency (`poolSize`, default 1), enforces bounded queue depth (`POE2-POOL-BUSY`),
 * applies per-request timeout熔断 (`POE2-REQUEST-TIMEOUT`), and avoids redundant reloads when
 * consecutive requests target the same `(userId, buildId)`.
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

  private acquireSlot(): Promise<WorkerSlot> {
    if (this.closed) {
      return Promise.reject(
        new McpGuardError("POE2-ENGINE-UNAVAILABLE", "PoE2 engine pool is closed."),
      );
    }
    for (const slot of this.slots) {
      if (!slot.busy) {
        slot.busy = true;
        this.activeCount += 1;
        return Promise.resolve(slot);
      }
    }
    if (this.slots.length < this.poolSize) {
      this.workerSeq += 1;
      const workerId = `mcp-worker-${this.workerSeq}`;
      const slot: WorkerSlot = {
        workerId,
        worker: this.workerFactory(workerId),
        loadedBuildKey: null,
        busy: true,
      };
      this.slots.push(slot);
      this.activeCount += 1;
      return Promise.resolve(slot);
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
    const next = this.waiters.shift();
    if (next !== undefined && !this.closed) {
      next.resolve(slot);
      return;
    }
    slot.busy = false;
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  private async runWithTimeout<T>(slot: WorkerSlot, fn: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        slot.loadedBuildKey = null;
        void slot.worker.close().catch(() => {});
        reject(
          new McpGuardError(
            "POE2-REQUEST-TIMEOUT",
            `PoE2 engine operation timed out after ${this.requestTimeoutMs}ms.`,
          ),
        );
      }, this.requestTimeoutMs);
    });

    try {
      return await Promise.race([fn(), timeoutPromise]);
    } catch (err) {
      if (timedOut) {
        slot.loadedBuildKey = null;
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
   * Caller receives the post-fixup result and caches it; `loadedBuildKey` is bound via `bindLoadedBuild`
   * if desired or stays ready for the newly issued build ID.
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
      return await this.runWithTimeout(slot, async () => {
        slot.loadedBuildKey = null;
        const loadResult = await runBridgeLoadWithFixups(
          slot.worker.loadClient,
          resolvedCode,
          resolvedXml,
        );
        const cached = onLoaded !== undefined ? onLoaded(loadResult) : null;
        if (cached !== null) {
          slot.loadedBuildKey = buildTenantBuildKey(cached);
          await refreshSlotRedTextGate(cached.redTextState, slot.worker.analyzerWorker).catch(() =>
            markSlotRedTextProbeDegraded(cached.redTextState),
          );
        }
        return { loadResult, cached };
      });
    } catch (err) {
      slot.loadedBuildKey = null;
      throw err;
    } finally {
      this.releaseSlot(slot);
    }
  }

  /**
   * Run an analysis or CoW `what_if` operation with `cached` guaranteed loaded on the leased worker.
   * Skips redundant XML reload when the leased worker already holds the exact `(userId, buildId)`.
   */
  async withLoadedBuild<T>(
    cached: CachedBuildRecord,
    fn: (worker: AnalyzerWorker) => Promise<T>,
    options: { readonly verifyCleanResult?: ((res: T) => boolean) | undefined } = {},
  ): Promise<T> {
    const slot = await this.acquireSlot();
    const targetKey = buildTenantBuildKey(cached);
    try {
      return await this.runWithTimeout(slot, async () => {
        if (slot.loadedBuildKey !== targetKey || !slot.worker.isAlive()) {
          slot.loadedBuildKey = null;
          await runBridgeLoadWithFixups(slot.worker.loadClient, cached.code, cached.xml);
          slot.loadedBuildKey = targetKey;
          await refreshSlotRedTextGate(cached.redTextState, slot.worker.analyzerWorker).catch(() =>
            markSlotRedTextProbeDegraded(cached.redTextState),
          );
        }
        const result = await fn(slot.worker.analyzerWorker);
        if (options.verifyCleanResult !== undefined && !options.verifyCleanResult(result)) {
          // Non-destructive safeguard: force clean reload on the next request if restore was not verified.
          slot.loadedBuildKey = null;
        }
        return result;
      });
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
      slot.loadedBuildKey = null;
      return slot.worker.close().catch(() => {});
    });
    this.slots.length = 0;
    this.activeCount = 0;
    await Promise.all(closers);
  }
}
