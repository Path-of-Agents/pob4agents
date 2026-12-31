// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import os from "node:os";
import { isTruthyEnv, POB2_ENV_KEYS } from "@pob4agents/core";
import { BridgeClient, type BridgeClientOptions } from "./client.js";
import {
  computeElasticLaneCount,
  DEFAULT_MIN_FREE_MEM_BYTES,
  DEFAULT_MIN_PARALLEL_CANDIDATES,
  estimateBatchCandidateCount,
  HARD_MAX_TOTAL_LANES,
  isElasticBatchMethod,
  planBatchShards,
} from "./elastic_batch_sharding.js";
import { InProcessLuaWorkerClient, type ReadonlyReplicaClient } from "./inprocess_worker_client.js";
import { DEFAULT_STARTUP_TIMEOUT_MS, EVAL_BATCH_RPC_TIMEOUT_MS } from "./protocol.js";

export const DEFAULT_ELASTIC_IDLE_TTL_MS = 60_000;

export interface ElasticBuildSnapshot {
  readonly slotName: string;
  readonly buildRevision: number;
  readonly code: string;
  readonly locale?: string | undefined;
}

export type ElasticBuildSnapshotProvider = () => Promise<ElasticBuildSnapshot | null>;
export type ElasticReplicaFactory = (replicaId: string) => ReadonlyReplicaClient;

export interface ElasticReadonlyPoolOptions {
  readonly clientOptions?: Omit<BridgeClientOptions, "slotName"> | undefined;
  readonly replicaFactory?: ElasticReplicaFactory | undefined;
  readonly minParallelCandidates?: number | undefined;
  readonly minFreeMemBytes?: number | undefined;
  readonly maxTotalLanes?: number | undefined;
  readonly idleTtlMs?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly getFreeMemoryBytes?: (() => number) | undefined;
  readonly getAvailableParallelism?: (() => number) | undefined;
}

export interface ElasticPrimaryCaller {
  callRaw(
    method: string,
    params?: Readonly<Record<string, unknown>>,
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
}

export interface ElasticReadonlyPoolStats {
  readonly liveReplicas: number;
  readonly busyReplicas: number;
  readonly idleReplicas: number;
  readonly maxReplicas: number;
  readonly idleTtlMs: number;
  readonly spawnedTotal: number;
  readonly retiredByIdleTotal: number;
  readonly recycledForRevisionTotal: number;
  readonly fallbackShardTotal: number;
  readonly parallelDispatchCount: number;
  readonly serialDispatchCount: number;
}

interface ReplicaEntry {
  readonly replicaId: string;
  readonly client: ReadonlyReplicaClient;
  busy: boolean;
  retired: boolean;
  loadedSnapshotKey: string | null;
  idleTimer: NodeJS.Timeout | null;
}

function wrapBridgeClientAsReplica(replicaId: string, client: BridgeClient): ReadonlyReplicaClient {
  return {
    replicaId,
    isAlive: () => client.isAlive(),
    start: async () => {
      const res = await client.start();
      if (!res.ok) {
        throw res.error;
      }
    },
    call: (method, params, timeoutMs) => client.call(method, params, timeoutMs),
    callRaw: (method, params, timeoutMs) => client.callRaw(method, params, timeoutMs),
    setLocale: (lang) => client.setLocale(lang),
    getCaps: () => client.getCaps(),
    getLocale: () => client.getLocale(),
    close: () => client.close(),
  };
}

function computeSnapshotKey(snapshot: ElasticBuildSnapshot): string {
  const hash = crypto.createHash("sha256").update(snapshot.code).digest("hex").slice(0, 24);
  return `${snapshot.slotName}:${snapshot.buildRevision}:${hash}:${snapshot.locale ?? ""}`;
}

/**
 * On-demand elastic read-only LuaJIT compute pool for heavy batch RPCs.
 * - Zero workers spawned at rest or for batches with `< 24` candidates or `< 2.5 GiB` free RAM.
 * - Scales up to `1..2` read-only replicas (`<= 3` total lanes including primary).
 * - Syncs exact active build snapshot + revision and recycles `lua_State` on build/rev changes
 *   so `_G.GlobalCache` never contaminates across builds.
 * - Retires idle replicas after `idleTtlMs` (`60s`), calling `lua_close()` to return RSS to OS.
 * - Gracefully degrades any failed/timed-out replica shard back to serial execution on primary.
 */
export class ElasticReadonlyPool {
  private readonly replicaFactory: ElasticReplicaFactory;
  private readonly minParallelCandidates: number;
  private readonly minFreeMemBytes: number;
  private readonly maxTotalLanes: number;
  private readonly maxReplicas: number;
  private readonly idleTtlMs: number;
  private readonly disabled: boolean;
  private readonly getFreeMemoryBytes: () => number;
  private readonly getAvailableParallelism: () => number;
  private readonly replicas: ReplicaEntry[] = [];
  private readonly closingTasks = new Set<Promise<void>>();
  private replicaSeq = 0;
  private closed = false;

  private spawnedTotal = 0;
  private retiredByIdleTotal = 0;
  private recycledForRevisionTotal = 0;
  private fallbackShardTotal = 0;
  private parallelDispatchCount = 0;
  private serialDispatchCount = 0;

  constructor(options: ElasticReadonlyPoolOptions) {
    const env = options.env ?? options.clientOptions?.env ?? process.env;
    const platform = options.platform ?? options.clientOptions?.platform ?? process.platform;
    this.disabled =
      options.disabled === true || isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ELASTIC_POOL]);
    this.minParallelCandidates = Math.max(
      1,
      Math.trunc(options.minParallelCandidates ?? DEFAULT_MIN_PARALLEL_CANDIDATES),
    );
    this.minFreeMemBytes = Math.max(0, options.minFreeMemBytes ?? DEFAULT_MIN_FREE_MEM_BYTES);
    this.maxTotalLanes = Math.max(
      1,
      Math.min(HARD_MAX_TOTAL_LANES, Math.trunc(options.maxTotalLanes ?? HARD_MAX_TOTAL_LANES)),
    );
    this.maxReplicas = Math.max(0, this.maxTotalLanes - 1);
    this.idleTtlMs = Math.max(10, Math.trunc(options.idleTtlMs ?? DEFAULT_ELASTIC_IDLE_TTL_MS));
    this.getFreeMemoryBytes = options.getFreeMemoryBytes ?? (() => os.freemem());
    this.getAvailableParallelism =
      options.getAvailableParallelism ?? (() => os.availableParallelism());

    if (options.replicaFactory !== undefined) {
      this.replicaFactory = options.replicaFactory;
    } else if (options.clientOptions !== undefined) {
      const baseOpts = options.clientOptions;
      const customCmd = (env[POB2_ENV_KEYS.ENGINE_CMD] ?? "").trim().length > 0;
      const useWinWorkerThread = platform === "win32" && !customCmd;
      this.replicaFactory = (replicaId) => {
        if (useWinWorkerThread) {
          return new InProcessLuaWorkerClient(replicaId, {
            ...baseOpts,
            slotName: replicaId,
            env,
            platform,
          });
        }
        return wrapBridgeClientAsReplica(
          replicaId,
          new BridgeClient({ ...baseOpts, slotName: replicaId, env, platform }),
        );
      };
    } else {
      this.disabled = true;
      this.replicaFactory = () => {
        throw new Error("ElasticReadonlyPool has no replicaFactory or clientOptions.");
      };
    }
  }

  getStats(): ElasticReadonlyPoolStats {
    let busy = 0;
    let idle = 0;
    for (const r of this.replicas) {
      if (r.retired) continue;
      if (r.busy) busy += 1;
      else idle += 1;
    }
    return {
      liveReplicas: busy + idle,
      busyReplicas: busy,
      idleReplicas: idle,
      maxReplicas: this.maxReplicas,
      idleTtlMs: this.idleTtlMs,
      spawnedTotal: this.spawnedTotal,
      retiredByIdleTotal: this.retiredByIdleTotal,
      recycledForRevisionTotal: this.recycledForRevisionTotal,
      fallbackShardTotal: this.fallbackShardTotal,
      parallelDispatchCount: this.parallelDispatchCount,
      serialDispatchCount: this.serialDispatchCount,
    };
  }

  private clearIdleTimer(entry: ReplicaEntry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private armIdleTimer(entry: ReplicaEntry): void {
    this.clearIdleTimer(entry);
    if (this.closed || entry.retired || entry.busy) {
      return;
    }
    const timer = setTimeout(() => {
      entry.idleTimer = null;
      if (!this.closed && !entry.retired && !entry.busy) {
        this.retiredByIdleTotal += 1;
        this.retireEntry(entry);
      }
    }, this.idleTtlMs);
    timer.unref();
    entry.idleTimer = timer;
  }

  private trackClose(promise: Promise<void>): void {
    const tracked = promise
      .catch(() => {})
      .finally(() => {
        this.closingTasks.delete(tracked);
      });
    this.closingTasks.add(tracked);
  }

  private retireEntry(entry: ReplicaEntry): void {
    if (entry.retired) {
      return;
    }
    entry.retired = true;
    entry.busy = false;
    entry.loadedSnapshotKey = null;
    this.clearIdleTimer(entry);
    const idx = this.replicas.indexOf(entry);
    if (idx >= 0) {
      this.replicas.splice(idx, 1);
    }
    this.trackClose(entry.client.close());
  }

  private createFreshEntry(): ReplicaEntry {
    this.replicaSeq += 1;
    this.spawnedTotal += 1;
    const replicaId = `elastic-ro-${this.replicaSeq}`;
    const entry: ReplicaEntry = {
      replicaId,
      client: this.replicaFactory(replicaId),
      busy: true,
      retired: false,
      loadedSnapshotKey: null,
      idleTimer: null,
    };
    this.replicas.push(entry);
    return entry;
  }

  private leaseReplicas(desiredCount: number, preferredSnapshotKey: string): ReplicaEntry[] {
    if (this.closed || desiredCount <= 0 || this.maxReplicas <= 0) {
      return [];
    }
    const leased: ReplicaEntry[] = [];

    // 1. Prefer idle replicas already holding the exact build snapshot (zero reload).
    for (const entry of [...this.replicas]) {
      if (leased.length >= desiredCount) break;
      if (!entry.retired && !entry.busy && entry.loadedSnapshotKey === preferredSnapshotKey) {
        if (!entry.client.isAlive()) {
          this.retireEntry(entry);
          continue;
        }
        this.clearIdleTimer(entry);
        entry.busy = true;
        leased.push(entry);
      }
    }

    // 2. Recycle idle replicas holding a stale build/revision so _G.GlobalCache never leaks.
    for (const entry of [...this.replicas]) {
      if (leased.length >= desiredCount) break;
      if (!entry.retired && !entry.busy) {
        this.recycledForRevisionTotal += 1;
        this.retireEntry(entry);
        leased.push(this.createFreshEntry());
      }
    }

    // 3. Spawn new replicas up to maxReplicas cap.
    while (leased.length < desiredCount && this.replicas.length < this.maxReplicas) {
      try {
        leased.push(this.createFreshEntry());
      } catch {
        break;
      }
    }

    return leased;
  }

  private releaseReplica(entry: ReplicaEntry, healthy: boolean): void {
    if (this.closed || !healthy || entry.retired || !entry.client.isAlive()) {
      this.retireEntry(entry);
      return;
    }
    entry.busy = false;
    this.armIdleTimer(entry);
  }

  private async syncReplicaToSnapshot(
    entry: ReplicaEntry,
    snapshot: ElasticBuildSnapshot,
    snapshotKey: string,
    timeoutMs: number,
  ): Promise<void> {
    if (entry.loadedSnapshotKey === snapshotKey && entry.client.isAlive()) {
      return;
    }
    if (!entry.client.isAlive()) {
      await entry.client.start();
    }
    const importTimeout = Math.max(DEFAULT_STARTUP_TIMEOUT_MS, timeoutMs);
    await entry.client.call("import_code", { code: snapshot.code, mode: "replace" }, importTimeout);
    if (snapshot.locale !== undefined && snapshot.locale.length > 0) {
      const currentLocale = entry.client.getLocale();
      if (currentLocale !== snapshot.locale) {
        await entry.client.setLocale(snapshot.locale);
      }
    }
    entry.loadedSnapshotKey = snapshotKey;
  }

  /**
   * Invalidate any idle replicas associated with `slotName` (e.g. after slot unload or mutation).
   * Note: snapshot key comparison also enforces strict invalidation on every dispatch.
   */
  invalidateSlot(slotName: string): void {
    const prefix = `${slotName}:`;
    for (const entry of [...this.replicas]) {
      if (!entry.busy && !entry.retired && entry.loadedSnapshotKey?.startsWith(prefix)) {
        this.retireEntry(entry);
      }
    }
  }

  /**
   * Execute a read-only RPC, transparently fanning out across `1 + (1..2)` lanes ONLY when:
   *  - `method` is an eligible read-only batch RPC
   *  - `candidateCount >= minParallelCandidates (24)`
   *  - `freeMem >= minFreeMemBytes (2.5 GiB)`
   *  - pool is open & enabled, and a valid build snapshot is available.
   * Otherwise executes strictly single-core on `primary` with zero workers spawned.
   */
  async executeBatchCall(
    primary: ElasticPrimaryCaller,
    snapshotProvider: ElasticBuildSnapshotProvider,
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>> {
    if (this.closed || this.disabled || !isElasticBatchMethod(method)) {
      this.serialDispatchCount += 1;
      return primary.callRaw(method, params, timeoutMs);
    }

    const candidateCount = estimateBatchCandidateCount(method, params);
    const desiredLanes = computeElasticLaneCount(candidateCount, this.getFreeMemoryBytes(), {
      disabled: this.disabled,
      minParallelCandidates: this.minParallelCandidates,
      minFreeMemBytes: this.minFreeMemBytes,
      maxTotalLanes: this.maxTotalLanes,
      availableParallelism: this.getAvailableParallelism(),
    });
    if (desiredLanes <= 1) {
      this.serialDispatchCount += 1;
      return primary.callRaw(method, params, timeoutMs);
    }

    const snapshot = await snapshotProvider().catch(() => null);
    if (snapshot === null || snapshot.code.trim().length === 0) {
      this.serialDispatchCount += 1;
      return primary.callRaw(method, params, timeoutMs);
    }

    const snapshotKey = computeSnapshotKey(snapshot);
    const leased = this.leaseReplicas(desiredLanes - 1, snapshotKey);
    const effectiveLanes = 1 + leased.length;
    const plan = planBatchShards(method, params, effectiveLanes);
    if (plan === null || plan.shards.length <= 1) {
      for (const entry of leased) {
        this.releaseReplica(entry, true);
      }
      this.serialDispatchCount += 1;
      return primary.callRaw(method, params, timeoutMs);
    }

    this.parallelDispatchCount += 1;
    const shardTimeout = timeoutMs ?? EVAL_BATCH_RPC_TIMEOUT_MS;
    const shardResults: Array<Record<string, unknown> | null> = new Array(plan.shards.length).fill(
      null,
    );
    const failedShardIndices: number[] = [];

    const primaryShard = plan.shards[0];
    const primaryTask =
      primaryShard !== undefined
        ? primary.callRaw(method, primaryShard, timeoutMs).then((res) => {
            shardResults[0] = res;
          })
        : Promise.resolve();

    const heldHealthy = new Set<ReplicaEntry>();
    const releaseHeldHealthy = (retire: boolean): void => {
      for (const entry of heldHealthy) {
        if (retire) {
          this.retireEntry(entry);
        } else {
          this.releaseReplica(entry, true);
        }
      }
      heldHealthy.clear();
    };

    const replicaTasks = leased.map(async (entry, idx) => {
      const shardIdx = idx + 1;
      const shardParams = plan.shards[shardIdx];
      if (shardParams === undefined) {
        this.releaseReplica(entry, true);
        return;
      }
      try {
        await this.syncReplicaToSnapshot(entry, snapshot, snapshotKey, shardTimeout);
        const res = await entry.client.callRaw(method, shardParams, timeoutMs);
        shardResults[shardIdx] = res;
        // Keep healthy replicas owned by this batch until plan.merge() succeeds so a merge
        // fallback never retires a replica already returned to and re-leased by another batch.
        heldHealthy.add(entry);
      } catch {
        failedShardIndices.push(shardIdx);
        this.retireEntry(entry);
      }
    });

    // Wait for primary AND all replica attempts before touching primary for fallback shards.
    const [primaryOutcome] = await Promise.allSettled([primaryTask, ...replicaTasks]);
    try {
      if (primaryOutcome.status === "rejected") {
        throw primaryOutcome.reason;
      }

      // Graceful degradation: re-run any failed replica shard serially on primary.
      failedShardIndices.sort((a, b) => a - b);
      for (const shardIdx of failedShardIndices) {
        const shardParams = plan.shards[shardIdx];
        if (shardParams === undefined) continue;
        this.fallbackShardTotal += 1;
        shardResults[shardIdx] = await primary.callRaw(method, shardParams, timeoutMs);
      }

      const completed: Record<string, unknown>[] = [];
      for (let i = 0; i < shardResults.length; i += 1) {
        const row = shardResults[i];
        if (row !== null && row !== undefined) {
          completed.push(row);
        }
      }
      let merged: Record<string, unknown>;
      try {
        merged = plan.merge(completed);
      } catch {
        this.fallbackShardTotal += 1;
        releaseHeldHealthy(true);
        return await primary.callRaw(method, params, timeoutMs);
      }
      releaseHeldHealthy(false);
      return merged;
    } finally {
      releaseHeldHealthy(false);
    }
  }

  /**
   * Close all live and idle replicas immediately (invoking `lua_close()` and terminating
   * worker threads), clear all idle timers, and await complete teardown.
   */
  async closeAll(): Promise<void> {
    this.closed = true;
    for (const entry of [...this.replicas]) {
      this.retireEntry(entry);
    }
    if (this.closingTasks.size > 0) {
      await Promise.allSettled([...this.closingTasks]);
    }
  }

  /**
   * Retire all currently open replicas without permanently closing the pool (used by
   * `BridgePool.runExclusive()` before engine updates).
   */
  async drainReplicas(): Promise<void> {
    for (const entry of [...this.replicas]) {
      this.retireEntry(entry);
    }
    if (this.closingTasks.size > 0) {
      await Promise.allSettled([...this.closingTasks]);
    }
  }
}
