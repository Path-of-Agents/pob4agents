// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import {
  atomicWriteFile,
  releaseFileLock,
  resolveCacheDir,
  tryAcquireFileLock,
} from "@pob4agents/platform";
import type { Trade2Realm } from "@pob4agents/schema";
import { isRecord } from "../shared/guards.js";

export interface RateLimitWindow {
  readonly maxHits: number;
  readonly periodSec: number;
  readonly penaltySec: number;
}

export interface RateLimitBucketState {
  readonly curHits: number;
  readonly periodSec: number;
  readonly activeTimeoutSec: number;
}

export interface ParsedRateLimitRule {
  readonly rule: string;
  readonly limits: readonly RateLimitWindow[];
  readonly states: readonly RateLimitBucketState[];
}

export interface ParsedRateLimitHeaders {
  readonly policy: string;
  readonly rules: readonly ParsedRateLimitRule[];
  readonly retryAfterSec: number | null;
}

export const DEFAULT_POE2_SEARCH_WINDOWS: readonly RateLimitWindow[] = [
  { maxHits: 5, periodSec: 10, penaltySec: 60 },
  { maxHits: 15, periodSec: 60, penaltySec: 300 },
  { maxHits: 30, periodSec: 300, penaltySec: 1800 },
  { maxHits: 600, periodSec: 21600, penaltySec: 3600 },
] as const;

export const DEFAULT_POE2_FETCH_WINDOWS: readonly RateLimitWindow[] = [
  { maxHits: 12, periodSec: 4, penaltySec: 10 },
  { maxHits: 16, periodSec: 12, penaltySec: 300 },
  { maxHits: 50, periodSec: 300, penaltySec: 300 },
  { maxHits: 1000, periodSec: 21600, penaltySec: 1800 },
] as const;

interface PersistedPolicyState {
  updatedAtSec: number;
  retryAfterEpochSec: number;
  rules: Array<{
    rule: string;
    limits: RateLimitWindow[];
    states: RateLimitBucketState[];
  }>;
  inFlight: Array<{ id: string; startedAtSec: number }>;
  recentHits: number[];
}

interface PersistedRealmState {
  version: 1;
  realm: Trade2Realm;
  policies: Record<string, PersistedPolicyState>;
}

export interface RateLimiterOptions {
  readonly cacheDir?: string | undefined;
  readonly maxWaitSec?: number | undefined;
  readonly limitMargin?: number | undefined;
  readonly lockTimeoutMs?: number | undefined;
  readonly staleLockMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly sleepMs?: ((ms: number) => Promise<void>) | undefined;
  readonly disableDiskPersistence?: boolean | undefined;
}

export function parseRateLimitSpec(spec: string | undefined): RateLimitWindow[] {
  if (spec === undefined || spec.trim().length === 0) {
    return [];
  }
  const out: RateLimitWindow[] = [];
  for (const part of spec.split(",")) {
    const bits = part.trim().split(":");
    const b0 = bits[0];
    const b1 = bits[1];
    const b2 = bits[2];
    if (b0 !== undefined && b1 !== undefined && /^\d+$/.test(b0) && /^\d+$/.test(b1)) {
      const penaltySec = b2 !== undefined && /^\d+$/.test(b2) ? Number.parseInt(b2, 10) : 60;
      out.push({
        maxHits: Number.parseInt(b0, 10),
        periodSec: Number.parseInt(b1, 10),
        penaltySec,
      });
    }
  }
  return out;
}

export function parseRateLimitStateSpec(spec: string | undefined): RateLimitBucketState[] {
  if (spec === undefined || spec.trim().length === 0) {
    return [];
  }
  const out: RateLimitBucketState[] = [];
  for (const part of spec.split(",")) {
    const bits = part.trim().split(":");
    const b0 = bits[0];
    const b1 = bits[1];
    const b2 = bits[2];
    if (b0 !== undefined && b1 !== undefined && /^\d+$/.test(b0) && /^\d+$/.test(b1)) {
      const activeTimeoutSec = b2 !== undefined && /^\d+$/.test(b2) ? Number.parseInt(b2, 10) : 0;
      out.push({
        curHits: Number.parseInt(b0, 10),
        periodSec: Number.parseInt(b1, 10),
        activeTimeoutSec,
      });
    }
  }
  return out;
}

function getHeaderCI(headers: Readonly<Record<string, string>>, key: string): string | undefined {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

const RATE_LIMIT_STATE_HEADER_RE = /^x-rate-limit-([a-z0-9_-]+)-state$/;
const RATE_LIMIT_RULE_HEADER_RE = /^x-rate-limit-([a-z0-9_-]+)$/;
const IGNORED_RATE_LIMIT_META_KEYS: ReadonlySet<string> = new Set(["policy", "rules"]);

export function parseRateLimitHeaders(
  headers: Readonly<Record<string, string>>,
  fallbackPolicy: string,
): ParsedRateLimitHeaders {
  const policy = (getHeaderCI(headers, "x-rate-limit-policy") ?? fallbackPolicy)
    .trim()
    .toLowerCase();
  const rawRules = (getHeaderCI(headers, "x-rate-limit-rules") ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r.length > 0);

  const ruleNames = new Set<string>(rawRules);
  for (const rawKey of Object.keys(headers)) {
    const lowKey = rawKey.trim().toLowerCase();
    const stateMatch = RATE_LIMIT_STATE_HEADER_RE.exec(lowKey);
    if (stateMatch?.[1] !== undefined) {
      ruleNames.add(stateMatch[1]);
      continue;
    }
    const ruleMatch = RATE_LIMIT_RULE_HEADER_RE.exec(lowKey);
    if (
      ruleMatch?.[1] !== undefined &&
      !IGNORED_RATE_LIMIT_META_KEYS.has(ruleMatch[1]) &&
      !ruleMatch[1].endsWith("-state")
    ) {
      ruleNames.add(ruleMatch[1]);
    }
  }

  const rules: ParsedRateLimitRule[] = [];
  for (const rule of ruleNames) {
    const limits = parseRateLimitSpec(getHeaderCI(headers, `x-rate-limit-${rule}`));
    const states = parseRateLimitStateSpec(getHeaderCI(headers, `x-rate-limit-${rule}-state`));
    if (limits.length > 0 || states.length > 0) {
      rules.push({ rule, limits, states });
    }
  }

  const rawRetry = getHeaderCI(headers, "retry-after")?.trim();
  let retryAfterSec: number | null = null;
  if (rawRetry !== undefined && /^\d+(?:\.\d+)?$/.test(rawRetry)) {
    retryAfterSec = Number(rawRetry);
  }
  return { policy, rules, retryAfterSec };
}

function defaultWindowsForPolicy(policy: string): RateLimitWindow[] {
  const low = policy.toLowerCase();
  if (low.includes("fetch")) {
    return [...DEFAULT_POE2_FETCH_WINDOWS];
  }
  return [...DEFAULT_POE2_SEARCH_WINDOWS];
}

function defaultPolicyState(policy: string): PersistedPolicyState {
  return {
    updatedAtSec: 0,
    retryAfterEpochSec: 0,
    rules: [{ rule: "ip", limits: defaultWindowsForPolicy(policy), states: [] }],
    inFlight: [],
    recentHits: [],
  };
}

function parsePersistedState(raw: unknown, realm: Trade2Realm): PersistedRealmState {
  const empty: PersistedRealmState = { version: 1, realm, policies: {} };
  if (!isRecord(raw) || !isRecord(raw.policies)) {
    return empty;
  }
  for (const [policyKey, val] of Object.entries(raw.policies)) {
    if (!isRecord(val)) {
      continue;
    }
    const rules: PersistedPolicyState["rules"] = [];
    if (Array.isArray(val.rules)) {
      for (const r of val.rules) {
        if (!isRecord(r)) {
          continue;
        }
        const ruleName = readOptionalString(r, "rule") ?? "ip";
        const limits: RateLimitWindow[] = [];
        if (Array.isArray(r.limits)) {
          for (const lim of r.limits) {
            if (!isRecord(lim)) {
              continue;
            }
            const maxHits = readOptionalNumber(lim, "maxHits");
            const periodSec = readOptionalNumber(lim, "periodSec");
            const penaltySec = readOptionalNumber(lim, "penaltySec") ?? 60;
            if (maxHits !== undefined && periodSec !== undefined) {
              limits.push({ maxHits, periodSec, penaltySec });
            }
          }
        }
        const states: RateLimitBucketState[] = [];
        if (Array.isArray(r.states)) {
          for (const st of r.states) {
            if (!isRecord(st)) {
              continue;
            }
            const curHits = readOptionalNumber(st, "curHits");
            const periodSec = readOptionalNumber(st, "periodSec");
            const activeTimeoutSec = readOptionalNumber(st, "activeTimeoutSec") ?? 0;
            if (curHits !== undefined && periodSec !== undefined) {
              states.push({ curHits, periodSec, activeTimeoutSec });
            }
          }
        }
        rules.push({ rule: ruleName, limits, states });
      }
    }
    const inFlight: Array<{ id: string; startedAtSec: number }> = [];
    if (Array.isArray(val.inFlight)) {
      for (const item of val.inFlight) {
        if (!isRecord(item)) {
          continue;
        }
        const id = readOptionalString(item, "id");
        const startedAtSec = readOptionalNumber(item, "startedAtSec");
        if (id !== undefined && startedAtSec !== undefined) {
          inFlight.push({ id, startedAtSec });
        }
      }
    }
    const recentHits: number[] = [];
    if (Array.isArray(val.recentHits)) {
      for (const hit of val.recentHits) {
        if (typeof hit === "number" && Number.isFinite(hit)) {
          recentHits.push(hit);
        }
      }
    }
    empty.policies[policyKey] = {
      updatedAtSec: readOptionalNumber(val, "updatedAtSec") ?? 0,
      retryAfterEpochSec: readOptionalNumber(val, "retryAfterEpochSec") ?? 0,
      rules: rules.length > 0 ? rules : defaultPolicyState(policyKey).rules,
      inFlight,
      recentHits,
    };
  }
  return empty;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

/**
 * Cross-process file-backed sliding-window GGG Trade2 rate limiter isolated per realm.
 */
export class GGGRateLimiter {
  readonly realm: Trade2Realm;
  private readonly statePath: string;
  private readonly lockPath: string;
  private readonly maxWaitSec: number;
  private readonly limitMargin: number;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private readonly nowMs: () => number;
  private readonly sleepMs: (ms: number) => Promise<void>;
  private diskEnabled: boolean;
  private memoryState: PersistedRealmState;
  private queueTail: Promise<void> = Promise.resolve();

  constructor(realm: Trade2Realm, options: RateLimiterOptions = {}) {
    this.realm = realm;
    const baseDir = options.cacheDir ?? resolveCacheDir();
    this.statePath = path.join(baseDir, `trade2_ratelimit_${realm}.json`);
    this.lockPath = `${this.statePath}.lock`;
    this.maxWaitSec = options.maxWaitSec ?? 30;
    this.limitMargin = Math.max(0, options.limitMargin ?? 1);
    this.lockTimeoutMs = options.lockTimeoutMs ?? 5_000;
    this.staleLockMs = options.staleLockMs ?? 15_000;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.sleepMs = options.sleepMs ?? defaultSleep;
    this.diskEnabled = options.disableDiskPersistence !== true;
    this.memoryState = { version: 1, realm, policies: {} };
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queueTail.then(fn, fn);
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async withFileLock<T>(fn: () => Promise<T> | T): Promise<T> {
    if (!this.diskEnabled) {
      return await fn();
    }
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    } catch {
      this.diskEnabled = false;
      return await fn();
    }

    const deadline = Date.now() + this.lockTimeoutMs;
    let token: string | null = null;
    while (token === null) {
      try {
        token = tryAcquireFileLock(this.lockPath, this.staleLockMs / 1000);
      } catch {
        this.diskEnabled = false;
        return await fn();
      }
      if (token === null) {
        if (Date.now() >= deadline) {
          this.diskEnabled = false;
          return await fn();
        }
        await defaultSleep(25);
      }
    }

    try {
      return await fn();
    } finally {
      releaseFileLock(this.lockPath, token);
    }
  }

  private loadStateUnlocked(): PersistedRealmState {
    if (!this.diskEnabled || !fs.existsSync(this.statePath)) {
      return this.memoryState;
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      this.memoryState = parsePersistedState(parsed, this.realm);
    } catch {
      // Keep memory state on corrupt disk cache.
    }
    return this.memoryState;
  }

  private async saveStateUnlocked(state: PersistedRealmState): Promise<void> {
    this.memoryState = state;
    if (!this.diskEnabled) {
      return;
    }
    try {
      atomicWriteFile(this.statePath, JSON.stringify(state), { guardRuntimePermission: false });
    } catch {
      this.diskEnabled = false;
    }
  }

  private prunePolicy(p: PersistedPolicyState, nowSec: number): void {
    const maxPeriod = Math.max(60, ...p.rules.flatMap((r) => r.limits.map((lim) => lim.periodSec)));
    p.inFlight = p.inFlight.filter((item) => nowSec - item.startedAtSec < 120);
    p.recentHits = p.recentHits.filter((ts) => nowSec - ts < maxPeriod);
  }

  private computeWaitSec(
    p: PersistedPolicyState,
    nowSec: number,
  ): {
    readonly penaltySec: number;
    readonly waitSec: number;
  } {
    if (p.retryAfterEpochSec > nowSec) {
      return { penaltySec: p.retryAfterEpochSec - nowSec, waitSec: 0 };
    }
    for (const r of p.rules) {
      for (const st of r.states) {
        if (st.activeTimeoutSec > 0) {
          const until = p.updatedAtSec + st.activeTimeoutSec;
          if (until > nowSec) {
            return { penaltySec: until - nowSec, waitSec: 0 };
          }
        }
      }
    }

    let requiredWait = 0;
    for (const r of p.rules) {
      for (let i = 0; i < r.limits.length; i += 1) {
        const lim = r.limits[i];
        if (lim === undefined) {
          continue;
        }
        const st = r.states[i];
        const effectiveLimit = Math.max(1, lim.maxHits - this.limitMargin);
        const activeInFlight = p.inFlight.filter(
          (f) => nowSec - f.startedAtSec < lim.periodSec,
        ).length;
        const localWindowHits = p.recentHits.filter((ts) => nowSec - ts < lim.periodSec);

        let effectiveHits = localWindowHits.length + activeInFlight;
        if (st !== undefined && p.updatedAtSec > 0 && nowSec - p.updatedAtSec < lim.periodSec) {
          const postUpdateInFlight = p.inFlight.filter(
            (f) => f.startedAtSec >= p.updatedAtSec && nowSec - f.startedAtSec < lim.periodSec,
          ).length;
          effectiveHits = Math.max(effectiveHits, st.curHits + postUpdateInFlight);
        }

        if (effectiveHits >= effectiveLimit) {
          const oldest =
            localWindowHits[0] ??
            p.inFlight[0]?.startedAtSec ??
            (p.updatedAtSec > 0 ? p.updatedAtSec : nowSec);
          const wait = oldest + lim.periodSec - nowSec + 0.15;
          if (wait > requiredWait) {
            requiredWait = wait;
          }
        }
      }
    }

    return { penaltySec: 0, waitSec: requiredWait };
  }

  /**
   * Reserve a request slot under `policy`. Returns an `inFlightId` to pass to `afterResponse`.
   * Immediately throws `POE2-RATE-LIMITED` on active penalty timeouts (never sleeps minutes).
   */
  async beforeRequest(policy: string): Promise<string> {
    const policyKey = policy.trim().toLowerCase() || "search";
    return this.enqueue(async () => {
      for (;;) {
        let sleepNeededSec = 0;
        let reservedId: string | null = null;

        await this.withFileLock(async () => {
          const nowSec = this.nowMs() / 1000;
          const state = this.loadStateUnlocked();
          const p = state.policies[policyKey] ?? defaultPolicyState(policyKey);
          state.policies[policyKey] = p;
          this.prunePolicy(p, nowSec);

          const check = this.computeWaitSec(p, nowSec);
          if (check.penaltySec > 0) {
            throw new AppError(
              "POE2-RATE-LIMITED",
              "RateLimited",
              `Trade2 active rate-limit penalty on '${this.realm}' (${policyKey}): retry after ${Math.ceil(check.penaltySec)}s (use L0 shortlink).`,
              {
                exitCode: EXIT_CODES.INVALID_ARGS,
                details: {
                  realm: this.realm,
                  policy: policyKey,
                  retryAfterSec: Math.ceil(check.penaltySec),
                },
              },
            );
          }

          if (check.waitSec > this.maxWaitSec) {
            throw new AppError(
              "POE2-RATE-LIMITED",
              "RateLimited",
              `Trade2 rate limit on '${this.realm}' (${policyKey}) requires ${Math.ceil(check.waitSec)}s wait (> max ${this.maxWaitSec}s).`,
              {
                exitCode: EXIT_CODES.INVALID_ARGS,
                details: {
                  realm: this.realm,
                  policy: policyKey,
                  retryAfterSec: Math.ceil(check.waitSec),
                },
              },
            );
          }

          if (check.waitSec > 0) {
            sleepNeededSec = check.waitSec;
            return;
          }

          const id = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
          p.inFlight.push({ id, startedAtSec: nowSec });
          p.recentHits.push(nowSec);
          await this.saveStateUnlocked(state);
          reservedId = id;
        });

        if (reservedId !== null) {
          return reservedId;
        }
        await this.sleepMs(Math.ceil(sleepNeededSec * 1000));
      }
    });
  }

  /**
   * Release `inFlightId` and merge response `X-Rate-Limit-*` / `Retry-After` headers into disk state.
   */
  async afterResponse(
    policy: string,
    inFlightId: string,
    headers?: Readonly<Record<string, string>> | undefined,
  ): Promise<void> {
    const fallbackKey = policy.trim().toLowerCase() || "search";
    await this.enqueue(async () => {
      await this.withFileLock(async () => {
        const nowSec = this.nowMs() / 1000;
        const state = this.loadStateUnlocked();
        const parsed = headers !== undefined ? parseRateLimitHeaders(headers, fallbackKey) : null;
        // Always merge into the caller's key, the one `beforeRequest` reads. GGG names the policy
        // `trade-search-request-limit` / `trade-fetch-request-limit` in `X-Rate-Limit-Policy`;
        // storing under that name would hide the server's rules, curHits, and Retry-After from
        // the next `beforeRequest("search" | "fetch")`.
        const target = state.policies[fallbackKey] ?? defaultPolicyState(fallbackKey);
        state.policies[fallbackKey] = target;
        target.inFlight = target.inFlight.filter((f) => f.id !== inFlightId);

        if (parsed !== null) {
          // Fail-open guard: GGG can send `X-Rate-Limit-<rule>-State` without the matching
          // `X-Rate-Limit-<rule>` header, so a parsed rule may carry states but no limits. Swapping
          // those in would erase the caller's default sliding windows (see `computeWaitSec`) and a
          // single malformed response would disable rate limiting, so only rules with real limits
          // replace the policy. Without limits, `updatedAtSec` stays put too: states are indexed
          // against limits, and a missing limit must not re-anchor stale buckets to `now`.
          if (parsed.rules.some((r) => r.limits.length > 0)) {
            target.rules = parsed.rules.map((r) => ({
              rule: r.rule,
              limits: [...r.limits],
              states: [...r.states],
            }));
            target.updatedAtSec = nowSec;
          }
          let maxActiveTimeoutSec = 0;
          for (const rule of parsed.rules) {
            for (const st of rule.states) {
              if (st.activeTimeoutSec > maxActiveTimeoutSec) {
                maxActiveTimeoutSec = st.activeTimeoutSec;
              }
            }
          }
          const effectivePenaltySec = Math.max(parsed.retryAfterSec ?? 0, maxActiveTimeoutSec);
          if (effectivePenaltySec > 0) {
            target.retryAfterEpochSec = Math.max(
              target.retryAfterEpochSec,
              nowSec + effectivePenaltySec,
            );
          }
        }
        this.prunePolicy(target, nowSec);
        await this.saveStateUnlocked(state);
      });
    });
  }
}

const LIMITER_SINGLETONS = new Map<string, GGGRateLimiter>();

export function getGGGRateLimiter(
  realm: Trade2Realm,
  options: RateLimiterOptions = {},
): GGGRateLimiter {
  const key = `${realm}::${options.cacheDir ?? "default"}`;
  const existing = LIMITER_SINGLETONS.get(key);
  if (existing !== undefined && options.nowMs === undefined && options.sleepMs === undefined) {
    return existing;
  }
  const created = new GGGRateLimiter(realm, options);
  if (options.nowMs === undefined && options.sleepMs === undefined) {
    LIMITER_SINGLETONS.set(key, created);
  }
  return created;
}
