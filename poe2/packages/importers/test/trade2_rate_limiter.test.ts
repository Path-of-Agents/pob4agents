// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import { GGGRateLimiter, parseRateLimitHeaders } from "@pob4agents/importers";
import { DEFAULT_POE2_SEARCH_WINDOWS } from "../src/trade/live/rate_limiter.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("@pob4agents/importers HTTP client, GGGRateLimiter, and Official CDN CX Valuation", () => {
  it("parses GGG rate-limit headers, shares cross-process state, and circuit-breaks active penalties without sleeping", async () => {
    const parsed = parseRateLimitHeaders(
      {
        "x-rate-limit-policy": "trade-search-request-limit",
        "x-rate-limit-rules": "Ip",
        "x-rate-limit-ip": "5:10:60,15:60:300",
        "x-rate-limit-ip-state": "2:10:0,4:60:0",
      },
      "search",
    );
    assert.equal(parsed.rules.length, 1);
    assert.equal(parsed.rules[0]?.limits[0]?.maxHits, 5);
    assert.equal(parsed.rules[0]?.states[0]?.curHits, 2);
    assert.equal(parsed.rules[0]?.states[0]?.activeTimeoutSec, 0);

    const tmp = makeTempDir("pob2-rl-");
    try {
      const limA = new GGGRateLimiter("intl", {
        cacheDir: tmp,
        nowMs: () => 1_700_000_000_000,
      });
      // Records any wait instead of taking it: process B must fail at once, never sleep.
      const slept: number[] = [];
      const limB = new GGGRateLimiter("intl", {
        cacheDir: tmp,
        nowMs: () => 1_700_000_000_000,
        sleepMs: async (ms) => {
          slept.push(ms);
        },
      });

      const slotId = await limA.beforeRequest("search");
      // An active 300 s penalty recorded by process A makes process B fail at once.
      // GGG's real policy name, not the caller's "search" key.
      await limA.afterResponse("search", slotId, {
        "x-rate-limit-policy": "trade-search-request-limit",
        "x-rate-limit-rules": "Ip",
        "x-rate-limit-ip": "5:10:60",
        "x-rate-limit-ip-state": "6:10:300",
        "retry-after": "300",
      });

      await assert.rejects(
        () => limB.beforeRequest("search"),
        (err: unknown) => err instanceof AppError && err.code === "POE2-RATE-LIMITED",
      );
      // A wall-clock bound flaked on loaded CI runners; the promise is that it never waits.
      assert.deepEqual(slept, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("applies Retry-After from GGG's named fetch policy to the next beforeRequest('fetch')", async () => {
    const tmp = makeTempDir("pob2-rl-fetch-");
    try {
      const lim = new GGGRateLimiter("intl", {
        cacheDir: tmp,
        nowMs: () => 1_700_000_000_000,
        sleepMs: async () => {},
      });
      const slotId = await lim.beforeRequest("fetch");
      await lim.afterResponse("fetch", slotId, {
        "x-rate-limit-policy": "trade-fetch-request-limit",
        "x-rate-limit-rules": "Ip",
        "x-rate-limit-ip": "12:4:10",
        "x-rate-limit-ip-state": "13:4:60",
        "retry-after": "60",
      });
      await assert.rejects(
        () => lim.beforeRequest("fetch"),
        (err: unknown) => err instanceof AppError && err.code === "POE2-RATE-LIMITED",
      );
      // The search policy is separate and stays usable.
      await lim.beforeRequest("search");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("honors a bare Retry-After with no -state header", async () => {
    const tmp = makeTempDir("pob2-rl-retry-");
    try {
      const lim = new GGGRateLimiter("intl", {
        cacheDir: tmp,
        nowMs: () => 1_700_000_000_000,
        sleepMs: async () => {},
      });
      const slotId = await lim.beforeRequest("fetch");
      // No `x-rate-limit-ip-state`: the 60 s block can only come from Retry-After itself.
      await lim.afterResponse("fetch", slotId, {
        "x-rate-limit-policy": "trade-fetch-request-limit",
        "x-rate-limit-rules": "Ip",
        "x-rate-limit-ip": "12:4:10",
        "retry-after": "60",
      });
      await assert.rejects(
        () => lim.beforeRequest("fetch"),
        (err: unknown) => err instanceof AppError && err.code === "POE2-RATE-LIMITED",
      );
      await lim.beforeRequest("search");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps the default windows when a response carries -state without -limit (fail-open guard)", async () => {
    const tmp = makeTempDir("pob2-rl-state-only-");
    try {
      const lim = new GGGRateLimiter("intl", {
        cacheDir: tmp,
        nowMs: () => 1_700_000_000_000,
        sleepMs: async () => {},
      });
      const slotId = await lim.beforeRequest("search");
      // Deliberately no `x-rate-limit-ip`: a state-only response must never clear the windows.
      await lim.afterResponse("search", slotId, {
        "x-rate-limit-policy": "trade-search-request-limit",
        "x-rate-limit-rules": "Ip",
        "x-rate-limit-ip-state": "0:10:0",
      });
      const persisted: unknown = JSON.parse(
        fs.readFileSync(path.join(tmp, "trade2_ratelimit_intl.json"), "utf8"),
      );
      assert.ok(isRecord(persisted) && isRecord(persisted.policies));
      const search = persisted.policies.search;
      assert.ok(isRecord(search) && Array.isArray(search.rules));
      const firstRule: unknown = search.rules[0];
      assert.ok(isRecord(firstRule) && Array.isArray(firstRule.limits));
      assert.equal(firstRule.limits.length, DEFAULT_POE2_SEARCH_WINDOWS.length);
      // State-only headers are dropped with the limits they would have been indexed against.
      assert.deepEqual(firstRule.states, []);
      assert.equal(search.updatedAtSec, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
