// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";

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

interface MutexWaiter {
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

export class AsyncMutex {
  private locked = false;
  private readonly waiters: MutexWaiter[] = [];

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
    await new Promise<void>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
    return () => this.release();
  }

  rejectWaiters(err: unknown): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(err);
    }
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next !== undefined) {
      next.resolve();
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
