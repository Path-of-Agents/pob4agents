// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage } from "node:http";
import net from "node:net";
import { isRecord, readOptionalString } from "@pob4agents/core";
import type { TrustProxyMode } from "../config.js";

export type McpUserRateLimitBucket = "handshake" | "tool_call";

export const HANDSHAKE_MCP_RPC_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "notifications/initialized",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "ping",
  "server/discover",
]);

export const MIN_USER_HANDSHAKE_RATE_LIMIT_PER_MIN = 300 as const;
export const USER_HANDSHAKE_RATE_LIMIT_MULTIPLIER = 6 as const;

export function computeUserHandshakeRateLimit(toolCallLimitPerMin: number): number {
  const safeLimit = Math.max(1, Math.trunc(toolCallLimitPerMin));
  return Math.max(
    safeLimit * USER_HANDSHAKE_RATE_LIMIT_MULTIPLIER,
    MIN_USER_HANDSHAKE_RATE_LIMIT_PER_MIN,
  );
}

/**
 * Header-only fast-path classification before reading/parsing a POST body:
 * - `GET` / `DELETE` probes (stateless 405s) belong to the `handshake` bucket.
 * - Non-`POST` unexpected HTTP methods fail closed to `tool_call`.
 * - A `POST` declaring a non-handshake `Mcp-Method` header (e.g. `tools/call`) fails closed
 *   to `tool_call` immediately with zero body parsing.
 * - Returns `null` when the parsed JSON-RPC body must be inspected (legacy requests without
 *   `Mcp-Method`, or `Mcp-Method` claiming a handshake method so header spoofing cannot bypass
 *   the tight `tool_call` bucket).
 */
export function classifyMcpHeaderOnlyRateLimitBucket(
  httpMethod: string,
  mcpMethodHeader: string | null,
): McpUserRateLimitBucket | null {
  const method = httpMethod.toUpperCase();
  if (method === "GET" || method === "DELETE") {
    return "handshake";
  }
  if (method !== "POST") {
    return "tool_call";
  }
  const headerMethod = mcpMethodHeader?.trim() ?? "";
  if (headerMethod.length > 0 && !HANDSHAKE_MCP_RPC_METHODS.has(headerMethod)) {
    return "tool_call";
  }
  return null;
}

/**
 * Classify a parsed POST JSON-RPC payload into `handshake` vs `tool_call`.
 * Unparseable/non-JSON bodies, batches containing any non-handshake/tools/call entry,
 * header/body method mismatches, and unknown methods all fail closed to `tool_call`.
 */
export function classifyMcpParsedBodyRateLimitBucket(
  mcpMethodHeader: string | null,
  parsedBody: unknown,
): McpUserRateLimitBucket {
  if (parsedBody === undefined) {
    return "tool_call";
  }
  const headerMethod = mcpMethodHeader?.trim() ?? "";
  if (Array.isArray(parsedBody)) {
    if (parsedBody.length === 0) {
      return "tool_call";
    }
    for (const entry of parsedBody) {
      if (!isRecord(entry)) {
        return "tool_call";
      }
      const entryMethod = readOptionalString(entry, "method")?.trim() ?? "";
      if (entryMethod.length === 0 || !HANDSHAKE_MCP_RPC_METHODS.has(entryMethod)) {
        return "tool_call";
      }
    }
    return "handshake";
  }
  if (!isRecord(parsedBody)) {
    return "tool_call";
  }
  const bodyMethod = readOptionalString(parsedBody, "method")?.trim() ?? "";
  if (bodyMethod.length === 0 || !HANDSHAKE_MCP_RPC_METHODS.has(bodyMethod)) {
    return "tool_call";
  }
  if (headerMethod.length > 0 && headerMethod !== bodyMethod) {
    return "tool_call";
  }
  return "handshake";
}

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

export interface UserMcpRateLimiterOptions {
  readonly toolCallLimit: number;
  readonly windowMs: number;
  readonly handshakeLimit?: number | undefined;
  readonly maxKeys?: number | undefined;
}

/**
 * Dual-bucket per-authenticated-user `/mcp` rate limiter:
 * - `tool_call`: tight budget for engine-backed `tools/call` (and fail-closed fallback).
 * - `handshake`: separate higher-capacity flood guard for zero-engine protocol probes/handshakes.
 */
export class UserMcpRateLimiter {
  readonly toolCallLimiter: SlidingWindowRateLimiter;
  readonly handshakeLimiter: SlidingWindowRateLimiter;

  constructor(options: UserMcpRateLimiterOptions) {
    this.toolCallLimiter = new SlidingWindowRateLimiter({
      limit: options.toolCallLimit,
      windowMs: options.windowMs,
      maxKeys: options.maxKeys,
    });
    const handshakeLimit =
      options.handshakeLimit ?? computeUserHandshakeRateLimit(options.toolCallLimit);
    this.handshakeLimiter = new SlidingWindowRateLimiter({
      limit: handshakeLimit,
      windowMs: options.windowMs,
      maxKeys: options.maxKeys,
    });
  }

  consume(
    userId: string,
    bucket: McpUserRateLimitBucket,
    nowMs: number = Date.now(),
  ): RateLimitDecision {
    return bucket === "handshake"
      ? this.handshakeLimiter.consume(userId, nowMs)
      : this.toolCallLimiter.consume(userId, nowMs);
  }
}
