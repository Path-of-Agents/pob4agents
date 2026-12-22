// SPDX-License-Identifier: GPL-3.0-only
import { readProcessRssBytes, type WorkerRssReader } from "@pob4agents/platform";
import type { BridgeClient } from "./client.js";

export interface IdleRssPoolWorkerHandle {
  readonly workerId: string;
  readonly client: BridgeClient;
  busy: boolean;
}

export interface IdleWorkerRssGuardHost<TWorker extends IdleRssPoolWorkerHandle> {
  readonly maxIdleWorkerRssBytes: number;
  readonly readWorkerRssBytes?: WorkerRssReader | undefined;
  readonly isClosed: () => boolean;
  readonly isExclusiveActive: () => boolean;
  readonly isSlotBusyOrLocked: (slot: string) => boolean;
  readonly getSlotClient: (slot: string) => BridgeClient | undefined;
  readonly tryAcquireSlotForEvict: (slot: string) => (() => void) | null;
  readonly markSlotEvicting: (slot: string, evicting: boolean) => void;
  readonly hasPoolWaiters: () => boolean;
  readonly hasPoolWorker: (entry: TWorker) => boolean;
  readonly onPoolWorkerRecycled: (entry: TWorker) => void;
}

/**
 * Asynchronous best-effort idle worker RSS ceiling guard for `BridgePool`.
 * Only recycles workers that are completely idle (no active slot mutex, no queued waiters,
 * and no pool-wide exclusive barrier), and awaits clean shutdown in `closeAll()`.
 */
export class IdleWorkerRssGuard<TWorker extends IdleRssPoolWorkerHandle> {
  private readonly host: IdleWorkerRssGuardHost<TWorker>;
  private readonly maxBytes: number;
  private readonly readRss: WorkerRssReader;
  private readonly slotInFlight = new Set<string>();
  private readonly slotRescan = new Set<string>();
  private readonly deferredSlots = new Set<string>();
  private readonly workerInFlight = new Set<string>();
  private readonly workerRescan = new Set<string>();
  private readonly deferredWorkers = new Set<TWorker>();
  private readonly pendingChecks = new Set<Promise<void>>();

  constructor(host: IdleWorkerRssGuardHost<TWorker>) {
    this.host = host;
    this.maxBytes = Math.max(0, Math.trunc(host.maxIdleWorkerRssBytes));
    this.readRss = host.readWorkerRssBytes ?? readProcessRssBytes;
  }

  private track(task: Promise<void>): void {
    const tracked = task.finally(() => {
      this.pendingChecks.delete(tracked);
    });
    this.pendingChecks.add(tracked);
  }

  scheduleSlotCheck(slot: string): void {
    if (this.maxBytes <= 0 || this.host.isClosed()) {
      return;
    }
    if (this.host.isExclusiveActive()) {
      this.deferredSlots.add(slot);
      return;
    }
    if (this.host.isSlotBusyOrLocked(slot)) {
      return;
    }
    if (this.slotInFlight.has(slot)) {
      this.slotRescan.add(slot);
      return;
    }
    const client = this.host.getSlotClient(slot);
    if (client === undefined || !client.isAlive()) {
      return;
    }
    const pid = client.getWorkerPid();
    if (pid === null) {
      return;
    }

    this.slotInFlight.add(slot);
    this.slotRescan.delete(slot);
    const run = async (): Promise<void> => {
      try {
        const rssBytes = await this.readRss(pid);
        if (this.host.isClosed()) {
          return;
        }
        if (this.host.isExclusiveActive()) {
          this.deferredSlots.add(slot);
          return;
        }
        if (
          this.host.isSlotBusyOrLocked(slot) ||
          this.host.getSlotClient(slot) !== client ||
          !client.isAlive() ||
          client.getWorkerPid() !== pid
        ) {
          return;
        }
        if (rssBytes === null || !Number.isFinite(rssBytes) || rssBytes <= this.maxBytes) {
          return;
        }
        const release = this.host.tryAcquireSlotForEvict(slot);
        if (release === null) {
          return;
        }
        this.host.markSlotEvicting(slot, true);
        try {
          if (
            !this.host.isClosed() &&
            !this.host.isExclusiveActive() &&
            this.host.getSlotClient(slot) === client &&
            client.isAlive() &&
            client.getWorkerPid() === pid
          ) {
            await client.close();
          }
        } finally {
          this.host.markSlotEvicting(slot, false);
          release();
        }
      } catch {
        // Best-effort RSS guard: never emit unhandled rejections on probe/close failure.
      } finally {
        this.slotInFlight.delete(slot);
        if (
          this.slotRescan.delete(slot) &&
          !this.host.isClosed() &&
          !this.host.isExclusiveActive() &&
          !this.host.isSlotBusyOrLocked(slot)
        ) {
          this.scheduleSlotCheck(slot);
        }
      }
    };
    this.track(run());
  }

  schedulePoolWorkerCheck(entry: TWorker): void {
    if (this.maxBytes <= 0 || this.host.isClosed()) {
      return;
    }
    if (this.host.isExclusiveActive()) {
      this.deferredWorkers.add(entry);
      return;
    }
    if (entry.busy || this.host.hasPoolWaiters() || !this.host.hasPoolWorker(entry)) {
      return;
    }
    if (this.workerInFlight.has(entry.workerId)) {
      this.workerRescan.add(entry.workerId);
      return;
    }
    if (!entry.client.isAlive()) {
      return;
    }
    const pid = entry.client.getWorkerPid();
    if (pid === null) {
      return;
    }

    this.workerInFlight.add(entry.workerId);
    this.workerRescan.delete(entry.workerId);
    const run = async (): Promise<void> => {
      try {
        const rssBytes = await this.readRss(pid);
        if (this.host.isClosed()) {
          return;
        }
        if (this.host.isExclusiveActive()) {
          this.deferredWorkers.add(entry);
          return;
        }
        if (
          entry.busy ||
          this.host.hasPoolWaiters() ||
          !this.host.hasPoolWorker(entry) ||
          !entry.client.isAlive() ||
          entry.client.getWorkerPid() !== pid
        ) {
          return;
        }
        if (rssBytes === null || !Number.isFinite(rssBytes) || rssBytes <= this.maxBytes) {
          return;
        }
        entry.busy = true;
        try {
          await entry.client.close();
        } finally {
          entry.busy = false;
          this.host.onPoolWorkerRecycled(entry);
        }
      } catch {
        // Best-effort RSS guard: never emit unhandled rejections on probe/close failure.
      } finally {
        this.workerInFlight.delete(entry.workerId);
        if (
          this.workerRescan.delete(entry.workerId) &&
          !this.host.isClosed() &&
          !this.host.isExclusiveActive() &&
          !entry.busy
        ) {
          this.schedulePoolWorkerCheck(entry);
        }
      }
    };
    this.track(run());
  }

  rescanDeferred(): void {
    if (this.host.isClosed() || this.host.isExclusiveActive()) {
      return;
    }
    const slots = [...this.deferredSlots];
    this.deferredSlots.clear();
    for (const slot of slots) {
      this.scheduleSlotCheck(slot);
    }
    const workers = [...this.deferredWorkers];
    this.deferredWorkers.clear();
    for (const worker of workers) {
      this.schedulePoolWorkerCheck(worker);
    }
  }

  async awaitAllChecks(): Promise<void> {
    this.deferredSlots.clear();
    this.deferredWorkers.clear();
    if (this.pendingChecks.size > 0) {
      await Promise.allSettled([...this.pendingChecks]);
    }
  }
}
