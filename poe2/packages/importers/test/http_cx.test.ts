// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import {
  buildGggCxHourUrl,
  computeClosedHourTs,
  createNetHttpClient,
  fetchOfficialCxPriceBook,
  GGGRateLimiter,
  parseRateLimitHeaders,
} from "@pob4agents/importers";
import {
  buildCxPriceBook,
  parsePoe2ScoutPayload,
  parsePoeNinjaExchangePayload,
  resolveCxCanonicalKey,
} from "@pob4agents/importers/pure";
import { DEFAULT_POE2_SEARCH_WINDOWS } from "../src/trade/live/rate_limiter.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withLoopbackServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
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

  it("enforces POB2_OFFLINE, redacts POB2_PROXY secrets, and falls back to stale cache on HTTP 503", async () => {
    const tmp = makeTempDir("pob2-http-");
    try {
      // Malformed proxy port must reject and never leak password
      assert.throws(
        () =>
          createNetHttpClient({
            cacheDir: tmp,
            proxy: "http://alice:TOPSECRET999@127.0.0.1:notaport",
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          return !msg.includes("TOPSECRET999");
        },
      );

      // POB2_OFFLINE blocks external requests
      const offlineClient = createNetHttpClient({ cacheDir: tmp, offline: true });
      await assert.rejects(
        () => offlineClient.request({ method: "GET", url: "https://web.poecdn.com/test" }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
      );

      // Real loopback server: 200 populates disk cache; subsequent 503 after TTL returns stale cache!
      let mode: "ok" | "503" = "ok";
      await withLoopbackServer(
        (_req, res) => {
          if (mode === "ok") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ value: 42 }));
          } else {
            res.writeHead(503, { "Content-Type": "text/plain" });
            res.end("Service Unavailable");
          }
        },
        async (baseUrl) => {
          const client = createNetHttpClient({ cacheDir: tmp, offline: false });
          const fresh = await client.getCachedJson({
            url: `${baseUrl}/data.json`,
            cacheKey: "unit_stale_test",
            ttlMs: 1_000,
            nowMs: 10_000,
          });
          assert.equal(fresh.fromCache, false);
          assert.equal(fresh.stale, false);
          assert.deepEqual(fresh.data, { value: 42 });

          mode = "503";
          const stale = await client.getCachedJson({
            url: `${baseUrl}/data.json`,
            cacheKey: "unit_stale_test",
            ttlMs: 1_000,
            nowMs: 20_000,
          });
          assert.equal(stale.fromCache, true);
          assert.equal(stale.stale, true);
          assert.equal(stale.staleReason, "http_503");
          assert.deepEqual(stale.data, { value: 42 });
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("computes GGG CDN CX valuation with MixedCase Metadata, anti-spike gating, thin floors, and 3-tier monotonicity", () => {
    assert.equal(
      resolveCxCanonicalKey("Metadata/Items/Currency/CurrencyRerollRare3"),
      "perfect_chaos_orb",
    );

    const snapshot = {
      markets: [
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyModValues",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyModValues": 1000,
            "Metadata/Items/Currency/CurrencyAddModToRare": 400000,
          },
        },
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare": 5000,
            "Metadata/Items/Currency/CurrencyAddModToRare": 50000,
          },
        },
        // 1-trade thin spike for Perfect Chaos against Exalted (1 unit @ 1650 Ex -> rejected!)
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare3",
            "Metadata/Items/Currency/CurrencyAddModToRare",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare3": 1,
            "Metadata/Items/Currency/CurrencyAddModToRare": 1650,
          },
        },
        // Deep Divine book for Perfect Chaos (2536 units for 1268 Div -> 0.5 Div = 200 Ex)
        {
          league: "Fate of the Vaal",
          market_pair: [
            "Metadata/Items/Currency/CurrencyRerollRare3",
            "Metadata/Items/Currency/CurrencyModValues",
          ],
          volume_traded: {
            "Metadata/Items/Currency/CurrencyRerollRare3": 2536,
            "Metadata/Items/Currency/CurrencyModValues": 1268,
          },
        },
      ],
    };

    const scout = parsePoe2ScoutPayload(
      {
        items: [
          { text: "Omen of Whittling", currentPrice: 12, volume: 0.1 },
          { text: "Fracturing Orb", currentPrice: 8, volume: 0.05 },
        ],
      },
      400,
    );
    const ninja = parsePoeNinjaExchangePayload({
      core: { rates: { exalted: 400 } },
      items: [{ id: "vaal", name: "Vaal Orb" }],
      lines: [{ id: "vaal", primaryValue: 0.002, volumePrimaryValue: 5 }],
    });

    const book = buildCxPriceBook([snapshot], {
      league: "Fate of the Vaal",
      secondaryFeeds: [scout, ninja],
    });

    assert.equal(book.divineRateEx, 400);
    assert.equal(book.chaosRateEx, 10);
    assert.ok(
      Math.abs((book.pricesByKey.perfect_chaos_orb ?? 0) - 200) < 1,
      `Expected Perfect Chaos anchored to ~200 Ex, got ${book.pricesByKey.perfect_chaos_orb}`,
    );
    assert.ok((book.pricesByKey.omen_of_whittling ?? 0) >= 50);
    assert.ok((book.pricesByKey.fracturing_orb ?? 0) >= 50);
    assert.ok(
      (book.pricesByKey.exalted_orb ?? 0) <= (book.pricesByKey.chaos_orb ?? 0) &&
        (book.pricesByKey.chaos_orb ?? 0) <= (book.pricesByKey.divine_orb ?? 0),
    );
    assert.ok((book.pricesByKey.vaal_orb ?? 0) > 0);
  });

  it("aligns GGG CDN CX to sealed hours, rolls back on 404, caches hourly .json.gz, and falls back with [cx-stale]", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 1, 0);
    const closed = computeClosedHourTs(nowMs);
    assert.equal(closed, Date.UTC(2026, 11, 1, 11, 0, 0) / 1000);
    assert.ok(buildGggCxHourUrl(closed).endsWith(`/${closed}`));

    const tmp = makeTempDir("pob2-cx-");
    const requestedPaths: string[] = [];
    try {
      await withLoopbackServer(
        (req, res) => {
          const p = req.url ?? "";
          requestedPaths.push(p);
          if (p.endsWith(`/${closed}`)) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              markets: [
                {
                  league: "Standard",
                  market_pair: [
                    "Metadata/Items/Currency/CurrencyModValues",
                    "Metadata/Items/Currency/CurrencyAddModToRare",
                  ],
                  volume_traded: {
                    "Metadata/Items/Currency/CurrencyModValues": 100,
                    "Metadata/Items/Currency/CurrencyAddModToRare": 30000,
                  },
                },
              ],
            }),
          );
        },
        async (baseUrl) => {
          const book = await fetchOfficialCxPriceBook({
            league: "Standard",
            cacheDir: tmp,
            baseUrl: `${baseUrl}/api/currency-exchange/poe2`,
            windowHours: 2,
            nowMs,
          });
          assert.ok(requestedPaths.every((p) => /\/\d+$/.test(p)));
          assert.equal(book.divineRateEx, 300);
          assert.equal(book.stale, false);
          assert.equal(book.hoursAggregated.length, 2);

          const laterMs = nowMs + 10 * 3600 * 1000;
          const staleBook = await fetchOfficialCxPriceBook({
            league: "Standard",
            cacheDir: tmp,
            baseUrl: `${baseUrl}/api/currency-exchange/poe2`,
            client: createNetHttpClient({ cacheDir: tmp, offline: true }),
            windowHours: 2,
            nowMs: laterMs,
          });
          assert.equal(staleBook.stale, true);
          assert.equal(staleBook.divineRateEx, 300);
          assert.ok(staleBook.warnings.some((w) => w.includes("[cx-stale]")));
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("builds an offline client whatever proxy is configured", () => {
    for (const env of [
      { POB2_OFFLINE: "1", POB2_PROXY: "socks5://127.0.0.1:1080" },
      { POB2_OFFLINE: "1", ALL_PROXY: "socks5://127.0.0.1:1080" },
    ]) {
      const client = createNetHttpClient({ env, cacheDir: makeTempDir("pob2-offline-proxy-") });
      assert.equal(client.offline, true);
      assert.equal(client.proxy, null);
    }
    const online = createNetHttpClient({
      env: { ALL_PROXY: "socks5://127.0.0.1:1080" },
      cacheDir: makeTempDir("pob2-socks-skip-"),
    });
    assert.equal(online.proxy, null);
    assert.throws(
      () =>
        createNetHttpClient({
          env: { POB2_PROXY: "socks5://127.0.0.1:1080" },
          cacheDir: makeTempDir("pob2-socks-own-"),
        }),
      AppError,
    );
  });

  it("refetches in getCachedJson when cachedAtMs > nowMs (clock rollback)", async () => {
    const tmp = makeTempDir("pob2-http-clock-rollback-");
    let fetchCount = 0;
    try {
      const client = createNetHttpClient({
        cacheDir: tmp,
        offline: false,
        transport: async () => {
          fetchCount += 1;
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(JSON.stringify({ rev: fetchCount }), "utf8"),
          };
        },
      });
      const first = await client.getCachedJson({
        url: "https://example.test/clock",
        cacheKey: "clock_rollback",
        ttlMs: 60_000,
        nowMs: 20_000,
      });
      assert.equal(first.fromCache, false);
      assert.equal(fetchCount, 1);

      const rolledBack = await client.getCachedJson({
        url: "https://example.test/clock",
        cacheKey: "clock_rollback",
        ttlMs: 60_000,
        nowMs: 10_000,
      });
      assert.equal(rolledBack.fromCache, false);
      assert.equal(fetchCount, 2);
      assert.deepEqual(rolledBack.data, { rev: 2 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
