// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage } from "node:http";
import net from "node:net";
import type { TrustProxyMode } from "../config.js";

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSec: number;
}

export interface SlidingWindowRateLimiterOptions {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys?: number | undefined;
}

const DEFAULT_MAX_KEYS = 10_000;

export function isLoopbackSocketAddress(addr: string | undefined): boolean {
  if (addr === undefined) {
    return false;
  }
  const normalized = addr.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1" ||
    normalized.startsWith("127.") ||
    normalized.startsWith("::ffff:127.")
  );
}

/**
 * Resolve the client IP address for rate limiting.
 * Only trusts `CF-Connecting-IP` when `trustProxy === "cloudflare"` AND the direct
 * TCP peer is a loopback address (e.g., local cloudflared tunnel).
 */
export function resolveClientIp(req: IncomingMessage, trustProxy: TrustProxyMode): string {
  const socketIp = req.socket?.remoteAddress?.trim() ?? "unknown";
  if (trustProxy === "cloudflare" && isLoopbackSocketAddress(socketIp)) {
    const rawHeader = req.headers["cf-connecting-ip"];
    const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    const candidate = headerVal?.trim();
    if (candidate !== undefined && candidate.length > 0 && net.isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return socketIp;
}

/**
 * Bounded in-memory sliding-window rate limiter.
 * Caps total tracked keys (`maxKeys`) to prevent OOM under distributed IP-spray floods.
 */
export class SlidingWindowRateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.limit = Math.max(1, Math.trunc(options.limit));
    this.windowMs = Math.max(1_000, Math.trunc(options.windowMs));
    this.maxKeys = Math.max(64, Math.trunc(options.maxKeys ?? DEFAULT_MAX_KEYS));
  }

  consume(key: string, nowMs: number = Date.now()): RateLimitDecision {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active: number[] = [];
    if (existing !== undefined) {
      for (const ts of existing) {
        if (ts > cutoff) {
          active.push(ts);
        }
      }
      // Refresh LRU insertion order.
      this.buckets.delete(key);
    }

    if (active.length >= this.limit) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const retryMs = Math.max(1_000, oldest + this.windowMs - nowMs);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryMs / 1_000),
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);
    this.enforceMaxKeys(nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, this.limit - active.length),
      retryAfterSec: 0,
    };
  }

  size(): number {
    return this.buckets.size;
  }

  private enforceMaxKeys(nowMs: number): void {
    if (this.buckets.size <= this.maxKeys) {
      return;
    }
    const cutoff = nowMs - this.windowMs;
    for (const [key, timestamps] of this.buckets) {
      const latest = timestamps[timestamps.length - 1] ?? 0;
      if (latest <= cutoff) {
        this.buckets.delete(key);
      }
      if (this.buckets.size <= this.maxKeys) {
        return;
      }
    }
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}
