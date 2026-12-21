// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { BridgeClient, type BridgeClientOptions } from "./client.js";
import { BEFORE_START_HOOK } from "./protocol.js";

const SLOT_NAME_RE = /^[a-zA-Z0-9._-]{1,48}$/;
/**
 * Default cap on simultaneously live named-slot LuaJIT workers.
 * Each PoB2 1.0+0.5 worker commits ~370–425 MB; capping live idle workers at 4
 * keeps daemon RSS ~1.5 GB even when loading 19+ distinct `--target` slots on 4–8 GB hosts,
 * while evicted slots transparently rehydrate on next access.
 */
const DEFAULT_MAX_LIVE_SLOTS = 4;

export function normalizeSlotName(slot?: string | null): string {
  if (slot === undefined || slot === null) {
    return "main";
  }
  const cleaned = slot.trim();
  if (cleaned.length === 0) {
    return "main";
  }
  if (cleaned === "." || cleaned === ".." || !SLOT_NAME_RE.test(cleaned)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid slot name '${echoArg(slot)}': must match ^[a-zA-Z0-9._-]{1,48}$ and not be '.' or '..'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { slot: echoArg(slot) } },
    );
  }
  return cleaned.toLowerCase();
}

export class AsyncMutex {
  private locked = false;
  private readonly waiters: Array<() => void> = [];

  isLocked(): boolean {
    return this.locked;
  }

  pendingCount(): number {
    return this.waiters.length;
  }

  tryAcquire(): (() => void) | null {
    if (this.locked) {
      return null;
    }
    this.locked = true;
    return () => this.release();
  }

  async acquire(): Promise<() => void> {
    if (!this.locked) {
      this.locked = true;
      return () => this.release();
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    return () => this.release();
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next !== undefined) {
      next();
    } else {
      this.locked = false;
    }
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export type BridgeClientFactory = (slotName: string) => BridgeClient;

export interface BridgePoolOptions {
  readonly clientFactory?: BridgeClientFactory | undefined;
  readonly clientOptions?: Omit<BridgeClientOptions, "slotName"> | undefined;
  readonly maxWorkers?: number | undefined;
  readonly maxLiveSlots?: number | undefined;
  readonly initialSlots?: readonly string[] | undefined;
}

export interface PooledWorkerLease {
  readonly workerId: string;
  readonly client: BridgeClient;
  release(): void;
}

interface PoolWorkerEntry {
  readonly workerId: string;
  readonly client: BridgeClient;
  busy: boolean;
}

interface PoolWorkerWaiter {
  readonly resolve: (entry: PoolWorkerEntry) => void;
  readonly reject: (err: unknown) => void;
}

interface ExclusiveBarrierWaiter {
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

export class BridgePool {
  private readonly factory: BridgeClientFactory;
  private readonly maxWorkers: number;
  private readonly maxLiveSlots: number;
  private readonly namedSlots = new Map<string, BridgeClient>();
  private readonly slotMutexes = new Map<string, AsyncMutex>();
  private readonly slotLastUsed = new Map<string, number>();
  private readonly activeSlots = new Set<string>();
  private readonly startingSlots = new Set<string>();
  private readonly evictingSlots = new Set<string>();
  private readonly poolWorkers: PoolWorkerEntry[] = [];
  private readonly poolWaiters: PoolWorkerWaiter[] = [];
  private readonly poolDrainWaiters: Array<() => void> = [];
  private readonly exclusiveWaiters: ExclusiveBarrierWaiter[] = [];
  private slotUseSeq = 0;
  private workerSeq = 0;
  private closed = false;
  private exclusiveActive = false;

  constructor(options: BridgePoolOptions) {
    if (options.clientFactory !== undefined) {
      this.factory = options.clientFactory;
    } else if (options.clientOptions !== undefined) {
      const base = options.clientOptions;
      this.factory = (slotName: string) => new BridgeClient({ ...base, slotName });
    } else {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "BridgePool requires either clientFactory or clientOptions.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const maxW = options.maxWorkers ?? 2;
    if (!Number.isInteger(maxW) || maxW < 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "maxWorkers must be an integer >= 1.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      );
    }
    this.maxWorkers = maxW;

    const maxLive = options.maxLiveSlots ?? DEFAULT_MAX_LIVE_SLOTS;
    if (!Number.isInteger(maxLive) || maxLive < 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "maxLiveSlots must be an integer >= 1.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    this.maxLiveSlots = maxLive;

    const initial = options.initialSlots ?? ["main"];
    for (const rawSlot of initial) {
      const slot = normalizeSlotName(rawSlot);
      this.getSlot(slot);
    }
  }

  private createClosedError(): AppError {
    return new AppError("POE2-BRIDGE-ERROR", "BridgeError", "BridgePool has already been closed.", {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
    });
  }

  private assertOpen(): void {
    if (this.closed) {
      throw this.createClosedError();
    }
  }

  private hasBusyPoolWorker(): boolean {
    return this.poolWorkers.some((entry) => entry.busy);
  }

  private notifyPoolDrainedIfIdle(): void {
    if (!this.hasBusyPoolWorker()) {
      while (this.poolDrainWaiters.length > 0) {
        const wake = this.poolDrainWaiters.shift();
        wake?.();
      }
    }
  }

  private rejectAllPoolWaiters(err: AppError): void {
    while (this.poolWaiters.length > 0) {
      const waiter = this.poolWaiters.shift();
      waiter?.reject(err);
    }
  }

  private waitNextExclusiveRelease(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.exclusiveWaiters.push({ resolve, reject });
    });
  }

  private releaseExclusiveBarrier(): void {
    this.exclusiveActive = false;
    while (this.exclusiveWaiters.length > 0) {
      const waiter = this.exclusiveWaiters.shift();
      waiter?.resolve();
    }
  }

  private rejectAllExclusiveWaiters(err: AppError): void {
    while (this.exclusiveWaiters.length > 0) {
      const waiter = this.exclusiveWaiters.shift();
      waiter?.reject(err);
    }
  }

  private dispatchIdleWorkersToWaiters(): void {
    if (this.closed || this.exclusiveActive) {
      return;
    }
    for (const entry of this.poolWorkers) {
      if (this.poolWaiters.length === 0) {
        break;
      }
      if (!entry.busy) {
        const waiter = this.poolWaiters.shift();
        if (waiter !== undefined) {
          entry.busy = true;
          waiter.resolve(entry);
        }
      }
    }
  }

  getSlotMutex(slot = "main"): AsyncMutex {
    const norm = normalizeSlotName(slot);
    let mutex = this.slotMutexes.get(norm);
    if (mutex === undefined) {
      mutex = new AsyncMutex();
      this.slotMutexes.set(norm, mutex);
    }
    return mutex;
  }

  getSlot(slot = "main"): BridgeClient {
    this.assertOpen();
    const norm = normalizeSlotName(slot);
    let client = this.namedSlots.get(norm);
    if (client === undefined) {
      client = this.factory(norm);
      if (typeof client[BEFORE_START_HOOK] === "function") {
        client[BEFORE_START_HOOK](() => this.prepareSlotStart(norm));
      }
      this.namedSlots.set(norm, client);
      if (!this.slotLastUsed.has(norm)) {
        this.slotLastUsed.set(norm, 0);
      }
    }
    this.getSlotMutex(norm);
    return client;
  }

  private touchSlot(slot: string): void {
    this.slotUseSeq += 1;
    this.slotLastUsed.set(slot, this.slotUseSeq);
  }

  private countLiveSlots(): number {
    let count = 0;
    for (const [name, client] of this.namedSlots.entries()) {
      if (!this.evictingSlots.has(name) && client.isAlive()) {
        count += 1;
      }
    }
    return count;
  }

  private countOccupiedSlots(): number {
    let count = 0;
    for (const [name, client] of this.namedSlots.entries()) {
      if (this.evictingSlots.has(name)) {
        continue;
      }
      if (client.isAlive() || this.startingSlots.has(name)) {
        count += 1;
      }
    }
    return count;
  }

  private prepareSlotStart(slot: string): Promise<void> | undefined {
    if (this.closed) {
      return undefined;
    }
    this.touchSlot(slot);
    this.startingSlots.add(slot);
    if (this.countOccupiedSlots() <= this.maxLiveSlots) {
      this.startingSlots.delete(slot);
      return undefined;
    }
    return this.evictIdleSlots(new Set([slot])).finally(() => {
      this.startingSlots.delete(slot);
    });
  }

  private async evictIdleSlots(protectedSlots: ReadonlySet<string>): Promise<void> {
    while (!this.closed && this.countOccupiedSlots() > this.maxLiveSlots) {
      const candidates: Array<{
        readonly name: string;
        readonly client: BridgeClient;
        readonly hasLoadedBuild: boolean;
        readonly lastUsed: number;
      }> = [];
      for (const [name, client] of this.namedSlots.entries()) {
        if (
          protectedSlots.has(name) ||
          this.activeSlots.has(name) ||
          this.startingSlots.has(name) ||
          this.evictingSlots.has(name) ||
          !client.isAlive()
        ) {
          continue;
        }
        const mutex = this.slotMutexes.get(name);
        if (mutex !== undefined && (mutex.isLocked() || mutex.pendingCount() > 0)) {
          continue;
        }
        candidates.push({
          name,
          client,
          hasLoadedBuild: client.hasLoadedBuild,
          lastUsed: this.slotLastUsed.get(name) ?? 0,
        });
      }
      if (candidates.length === 0) {
        return;
      }
      candidates.sort((a, b) => {
        if (a.hasLoadedBuild !== b.hasLoadedBuild) {
          return a.hasLoadedBuild ? 1 : -1;
        }
        if (a.lastUsed !== b.lastUsed) {
          return a.lastUsed - b.lastUsed;
        }
        return a.name.localeCompare(b.name);
      });
      let evictedOne = false;
      for (const cand of candidates) {
        const release = this.getSlotMutex(cand.name).tryAcquire();
        if (release === null) {
          continue;
        }
        this.evictingSlots.add(cand.name);
        try {
          if (cand.client.isAlive()) {
            await cand.client.close();
            evictedOne = true;
          }
        } finally {
          this.evictingSlots.delete(cand.name);
          release();
        }
        break;
      }
      if (!evictedOne) {
        return;
      }
    }
  }

  hasSlot(slot: string): boolean {
    return this.namedSlots.has(normalizeSlotName(slot));
  }

  listSlots(): string[] {
    return [...this.namedSlots.keys()].sort();
  }

  /**
   * Run `fn` with every slot locked, including slots first used while it
   * runs: they wait for it instead of starting an engine. For work that
   * must not overlap any engine, such as swapping the engine files.
   */
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    this.assertOpen();
    while (this.exclusiveActive) {
      await this.waitNextExclusiveRelease();
      this.assertOpen();
    }
    this.exclusiveActive = true;
    const releases: Array<() => void> = [];
    try {
      // Every slot an action has started on already has a mutex, even
      // before its client exists, so this waits for all of them.
      for (const name of [...this.slotMutexes.keys()].sort()) {
        releases.push(await this.getSlotMutex(name).acquire());
      }
      // Wait for all currently leased pooled workers to finish; while `this.exclusiveActive`
      // is true, neither new acquireWorker() calls nor queued poolWaiters can claim one.
      while (this.hasBusyPoolWorker()) {
        await new Promise<void>((resolve) => {
          this.poolDrainWaiters.push(resolve);
        });
      }
      this.assertOpen();
      return await fn();
    } finally {
      for (const release of releases.reverse()) {
        release();
      }
      this.releaseExclusiveBarrier();
      this.dispatchIdleWorkersToWaiters();
    }
  }

  async runOnSlot<T>(slot: string, fn: (client: BridgeClient) => Promise<T>): Promise<T> {
    this.assertOpen();
    // No await between this check and taking the slot mutex below.
    while (this.exclusiveActive) {
      await this.waitNextExclusiveRelease();
      this.assertOpen();
    }
    const norm = normalizeSlotName(slot);
    const mutex = this.getSlotMutex(norm);
    return mutex.runExclusive(async () => {
      const client = this.getSlot(norm);
      this.touchSlot(norm);
      this.activeSlots.add(norm);
      try {
        return await fn(client);
      } finally {
        this.activeSlots.delete(norm);
        this.touchSlot(norm);
        if (!this.closed && this.countLiveSlots() > this.maxLiveSlots) {
          await this.evictIdleSlots(new Set([norm]));
        }
      }
    });
  }

  async runOnDualSlots<T>(
    slotA: string,
    slotB: string,
    fn: (clientA: BridgeClient, clientB: BridgeClient) => Promise<T>,
  ): Promise<T> {
    this.assertOpen();
    while (this.exclusiveActive) {
      await this.waitNextExclusiveRelease();
      this.assertOpen();
    }
    const normA = normalizeSlotName(slotA);
    const normB = normalizeSlotName(slotB);
    if (normA === normB) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Cannot lock build slot '${normA}' against itself; specify two distinct slots (e.g. 'main' and 'compare').`,
        { exitCode: EXIT_CODES.INVALID_ARGS, details: { slot: normA } },
      );
    }
    const ordered = [normA, normB].sort();
    const first = ordered[0] ?? normA;
    const second = ordered[1] ?? normB;
    return this.getSlotMutex(first).runExclusive(async () =>
      this.getSlotMutex(second).runExclusive(async () => {
        const clientA = this.getSlot(normA);
        const clientB = this.getSlot(normB);
        this.touchSlot(normA);
        this.touchSlot(normB);
        this.activeSlots.add(normA);
        this.activeSlots.add(normB);
        try {
          return await fn(clientA, clientB);
        } finally {
          this.activeSlots.delete(normA);
          this.activeSlots.delete(normB);
          this.touchSlot(normA);
          this.touchSlot(normB);
          if (!this.closed && this.countLiveSlots() > this.maxLiveSlots) {
            await this.evictIdleSlots(new Set([normA, normB]));
          }
        }
      }),
    );
  }

  async acquireWorker(): Promise<PooledWorkerLease> {
    this.assertOpen();
    while (this.exclusiveActive) {
      await this.waitNextExclusiveRelease();
      this.assertOpen();
    }
    for (const entry of this.poolWorkers) {
      if (!entry.busy) {
        entry.busy = true;
        return this.makeLease(entry);
      }
    }
    if (this.poolWorkers.length < this.maxWorkers) {
      this.workerSeq += 1;
      const workerId = `worker-${this.workerSeq}`;
      const entry: PoolWorkerEntry = {
        workerId,
        client: this.factory(workerId),
        busy: true,
      };
      this.poolWorkers.push(entry);
      return this.makeLease(entry);
    }
    const entry = await new Promise<PoolWorkerEntry>((resolve, reject) => {
      this.poolWaiters.push({ resolve, reject });
    });
    if (this.closed) {
      entry.busy = false;
      throw this.createClosedError();
    }
    return this.makeLease(entry);
  }

  private makeLease(entry: PoolWorkerEntry): PooledWorkerLease {
    let released = false;
    return {
      workerId: entry.workerId,
      client: entry.client,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        if (this.closed) {
          entry.busy = false;
          this.rejectAllPoolWaiters(this.createClosedError());
          this.notifyPoolDrainedIfIdle();
          return;
        }
        if (this.exclusiveActive) {
          entry.busy = false;
          this.notifyPoolDrainedIfIdle();
          return;
        }
        const waiter = this.poolWaiters.shift();
        if (waiter !== undefined) {
          waiter.resolve(entry);
        } else {
          entry.busy = false;
          this.notifyPoolDrainedIfIdle();
        }
      },
    };
  }

  async withPoolWorker<T>(fn: (client: BridgeClient) => Promise<T>): Promise<T> {
    const lease = await this.acquireWorker();
    try {
      return await fn(lease.client);
    } finally {
      lease.release();
    }
  }

  async closeSlot(slot: string): Promise<void> {
    const norm = normalizeSlotName(slot);
    const client = this.namedSlots.get(norm);
    this.namedSlots.delete(norm);
    this.slotMutexes.delete(norm);
    this.slotLastUsed.delete(norm);
    this.activeSlots.delete(norm);
    this.startingSlots.delete(norm);
    this.evictingSlots.delete(norm);
    if (client !== undefined) {
      await client.close();
    }
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const closedErr = this.createClosedError();
    this.rejectAllExclusiveWaiters(closedErr);
    this.rejectAllPoolWaiters(closedErr);
    const closers: Array<Promise<void>> = [];
    for (const client of this.namedSlots.values()) {
      closers.push(client.close());
    }
    this.namedSlots.clear();
    this.slotMutexes.clear();
    this.slotLastUsed.clear();
    this.activeSlots.clear();
    this.startingSlots.clear();
    this.evictingSlots.clear();
    for (const entry of this.poolWorkers) {
      entry.busy = false;
      closers.push(entry.client.close());
    }
    this.poolWorkers.length = 0;
    this.notifyPoolDrainedIfIdle();
    await Promise.all(closers);
  }
}
