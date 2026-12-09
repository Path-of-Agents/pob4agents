// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { BridgeClient, type BridgeClientOptions } from "./client.js";
import type { EngineClient } from "./engine_client.js";

const SLOT_NAME_RE = /^[a-zA-Z0-9._-]{1,48}$/;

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

export type BridgeClientFactory = (slotName: string) => EngineClient;

export interface BridgePoolOptions {
  readonly clientFactory?: BridgeClientFactory | undefined;
  readonly clientOptions?: Omit<BridgeClientOptions, "slotName"> | undefined;
  readonly maxWorkers?: number | undefined;
  readonly initialSlots?: readonly string[] | undefined;
}

export interface PooledWorkerLease {
  readonly workerId: string;
  readonly client: EngineClient;
  release(): void;
}

interface PoolWorkerEntry {
  readonly workerId: string;
  readonly client: EngineClient;
  busy: boolean;
}

export class BridgePool {
  private readonly factory: BridgeClientFactory;
  private readonly maxWorkers: number;
  private readonly namedSlots = new Map<string, EngineClient>();
  private readonly slotMutexes = new Map<string, AsyncMutex>();
  private readonly poolWorkers: PoolWorkerEntry[] = [];
  private readonly poolWaiters: Array<(entry: PoolWorkerEntry) => void> = [];
  private workerSeq = 0;
  private closed = false;
  private exclusive: Promise<void> | null = null;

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

    const initial = options.initialSlots ?? ["main"];
    for (const rawSlot of initial) {
      const slot = normalizeSlotName(rawSlot);
      this.getSlot(slot);
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        "BridgePool has already been closed.",
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        },
      );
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

  getSlot(slot = "main"): EngineClient {
    this.assertOpen();
    const norm = normalizeSlotName(slot);
    let client = this.namedSlots.get(norm);
    if (client === undefined) {
      client = this.factory(norm);
      this.namedSlots.set(norm, client);
    }
    this.getSlotMutex(norm);
    return client;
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
    while (this.exclusive !== null) {
      await this.exclusive;
    }
    let open = (): void => undefined;
    this.exclusive = new Promise<void>((resolve) => {
      open = resolve;
    });
    const releases: Array<() => void> = [];
    try {
      // Every slot an action has started on already has a mutex, even
      // before its client exists, so this waits for all of them.
      for (const name of [...this.slotMutexes.keys()].sort()) {
        releases.push(await this.getSlotMutex(name).acquire());
      }
      return await fn();
    } finally {
      for (const release of releases.reverse()) {
        release();
      }
      this.exclusive = null;
      open();
    }
  }

  async runOnSlot<T>(slot: string, fn: (client: EngineClient) => Promise<T>): Promise<T> {
    this.assertOpen();
    // No await between this check and taking the slot mutex below.
    while (this.exclusive !== null) {
      await this.exclusive;
    }
    const norm = normalizeSlotName(slot);
    const mutex = this.getSlotMutex(norm);
    return mutex.runExclusive(async () => {
      const client = this.getSlot(norm);
      return fn(client);
    });
  }

  async runOnDualSlots<T>(
    slotA: string,
    slotB: string,
    fn: (clientA: EngineClient, clientB: EngineClient) => Promise<T>,
  ): Promise<T> {
    this.assertOpen();
    while (this.exclusive !== null) {
      await this.exclusive;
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
        return fn(clientA, clientB);
      }),
    );
  }

  async acquireWorker(): Promise<PooledWorkerLease> {
    this.assertOpen();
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
    const entry = await new Promise<PoolWorkerEntry>((resolve) => {
      this.poolWaiters.push(resolve);
    });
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
        const waiter = this.poolWaiters.shift();
        if (waiter !== undefined && !this.closed) {
          waiter(entry);
        } else {
          entry.busy = false;
        }
      },
    };
  }

  async withPoolWorker<T>(fn: (client: EngineClient) => Promise<T>): Promise<T> {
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
    if (client !== undefined) {
      await client.close();
    }
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const closers: Array<Promise<void>> = [];
    for (const client of this.namedSlots.values()) {
      closers.push(client.close());
    }
    this.namedSlots.clear();
    this.slotMutexes.clear();
    for (const entry of this.poolWorkers) {
      closers.push(entry.client.close());
    }
    this.poolWorkers.length = 0;
    await Promise.all(closers);
  }
}
