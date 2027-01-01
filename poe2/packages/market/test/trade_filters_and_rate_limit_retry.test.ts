// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import { defaultCategoryForSlot } from "../src/trade/grad_tables.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import { GGGRateLimiter, parseRateLimitHeaders } from "../src/trade/live/rate_limiter.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import { buildBasicSecurableQuery } from "../src/trade/query_builders.js";
import { applyTradeFilters, lockSecurableQuery } from "../src/trade/securable.js";
import {
  makeListing,
  makeQuery,
  makeTempDir,
  withLoopbackServer,
} from "./support/trade_loopback_helpers.js";

describe("Trade2 optional currency filters, inner-query passthrough, and bounded 429 retries", () => {
  it("preserves omitted currency, clears price.option on any, and honors budget defaults without overwriting explicit query currency", () => {
    const baseUnique = buildBasicSecurableQuery({
      name: "Pale Sovereign's Demand",
      type: "Diamond",
    });
    const untouched = applyTradeFilters(baseUnique);
    assert.equal(untouched.query.filters?.trade_filters?.filters?.price, undefined);

    const divineQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        name: "Pale Sovereign's Demand",
        filters: {
          trade_filters: {
            filters: {
              price: { option: "divine", max: 12 },
              collapse: { option: "true" },
            },
          },
        },
      },
    });
    const preserved = applyTradeFilters(divineQuery, { maxLevel: 80 });
    assert.equal(preserved.query.filters?.trade_filters?.filters?.price?.option, "divine");
    assert.equal(preserved.query.filters?.trade_filters?.filters?.price?.max, 12);
    assert.deepEqual(preserved.query.filters?.trade_filters?.filters?.collapse, { option: "true" });

    // Budget without currency keeps existing query currency ("divine"), and defaults to "exalted" when unset.
    const budgetedDivine = applyTradeFilters(divineQuery, { budget: 8 });
    assert.equal(budgetedDivine.query.filters?.trade_filters?.filters?.price?.option, "divine");
    assert.equal(budgetedDivine.query.filters?.trade_filters?.filters?.price?.max, 8);

    const budgetedDefault = applyTradeFilters(baseUnique, { budget: 50 });
    assert.equal(budgetedDefault.query.filters?.trade_filters?.filters?.price?.option, "exalted");
    assert.equal(budgetedDefault.query.filters?.trade_filters?.filters?.price?.max, 50);

    const explicitDivine = applyTradeFilters(baseUnique, { currency: "divine" });
    assert.equal(explicitDivine.query.filters?.trade_filters?.filters?.price?.option, "divine");

    // currency="any" clears existing price.option without clobbering collapse.
    const cleared = applyTradeFilters(
      lockSecurableQuery({
        query: {
          status: { option: "securable" },
          name: "Pale Sovereign's Demand",
          filters: {
            trade_filters: {
              filters: {
                price: { option: "divine" },
                collapse: { option: "true" },
              },
            },
          },
        },
      }),
      { currency: "any" },
    );
    assert.equal(cleared.query.filters?.trade_filters?.filters?.price, undefined);
    assert.deepEqual(cleared.query.filters?.trade_filters?.filters?.collapse, { option: "true" });

    // Empty trade_filters/filters shell is cleaned up when currency="any" removes the only filter.
    const cleanedEmpty = applyTradeFilters(explicitDivine, { currency: "any" });
    assert.equal(cleanedEmpty.query.filters, undefined);

    // Budget + currency="any" fails closed.
    assert.throws(
      () => applyTradeFilters(baseUnique, { budget: 20, currency: "any" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("auto-wraps bare inner queries, preserves stat value.option & passthrough trade/type filters, hard-locks securable, and rejects garbage or nested prototype pollution", () => {
    const bareInner = {
      status: { option: "online" },
      name: "Pale Sovereign's Demand",
      type: "Diamond",
      stats: [
        {
          type: "and",
          filters: [
            { id: "explicit.stat_3418580811|24", value: { option: 24, min: 1 } },
            { id: "explicit.stat_1060572482", value: { option: "fire" } },
          ],
        },
      ],
      filters: {
        type_filters: {
          filters: {
            category: { option: "jewel" },
            ilvl: { min: 80 },
          },
        },
        trade_filters: {
          filters: {
            price: { option: "divine", max: 15 },
            collapse: { option: "true" },
            indexed: { option: "1week" },
          },
        },
        req_filters: {
          filters: { lvl: { max: 90 } },
        },
      },
      sort: { "equipment.dps": "desc" },
    };

    const locked = lockSecurableQuery(bareInner);
    assert.equal(locked.query.status.option, "securable");
    assert.equal(locked.query.name, "Pale Sovereign's Demand");
    assert.equal(locked.query.type, "Diamond");
    assert.equal(locked.query.stats?.[0]?.filters[0]?.value?.option, 24);
    assert.equal(locked.query.stats?.[0]?.filters[1]?.value?.option, "fire");
    assert.deepEqual(locked.query.filters?.type_filters?.filters?.ilvl, { min: 80 });
    assert.equal(locked.query.filters?.trade_filters?.filters?.price?.option, "divine");
    assert.deepEqual(locked.query.filters?.trade_filters?.filters?.collapse, { option: "true" });
    assert.deepEqual(locked.query.filters?.trade_filters?.filters?.indexed, { option: "1week" });
    assert.deepEqual(locked.query.filters?.req_filters, { filters: { lvl: { max: 90 } } });
    assert.deepEqual(locked.sort, { "equipment.dps": "desc" });

    // Garbage / empty / non-object query payloads fail closed rather than searching all listings.
    for (const bad of [
      {},
      { foo: "bar" },
      { sort: { price: "asc" } },
      { query: "not-an-object" },
      JSON.parse(
        '{"query":{"status":{"option":"securable"},"filters":{"trade_filters":{"filters":{"__proto__":{"polluted":true}}}}}}',
      ),
      JSON.parse('{"name":"Diamond","filters":{"req_filters":{"constructor":{"polluted":true}}}}'),
    ]) {
      assert.throws(
        () => lockSecurableQuery(bad),
        (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-INVARIANT",
      );
    }
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

    // Passive tree jewel sockets and equipment jewel sockets map to Trade2 category "jewel".
    assert.equal(defaultCategoryForSlot("Jewel 40415"), "jewel");
    assert.equal(defaultCategoryForSlot("jewel"), "jewel");
    assert.equal(defaultCategoryForSlot("Belt Jewel Socket 1"), "jewel");
    const jewelQuery = buildBasicSecurableQuery({ slot: "Jewel 40415" });
    assert.equal(jewelQuery.query.filters?.type_filters?.filters?.category?.option, "jewel");
  });

  it("parses X-Rate-Limit-Account-State without X-Rate-Limit-Rules and enforces both sliding windows and active penalties", async () => {
    const parsedBoth = parseRateLimitHeaders(
      {
        "X-Rate-Limit-Account": "5:10:60,15:60:300",
        "X-Rate-Limit-Account-State": "4:10:0,5:60:0",
      },
      "search",
    );
    assert.equal(parsedBoth.rules.length, 1);
    assert.equal(parsedBoth.rules[0]?.rule, "account");
    assert.equal(parsedBoth.rules[0]?.limits[0]?.maxHits, 5);
    assert.equal(parsedBoth.rules[0]?.states[0]?.curHits, 4);

    const parsedStateOnly = parseRateLimitHeaders(
      {
        "X-Rate-Limit-Account-State": "6:10:12",
      },
      "search",
    );
    assert.equal(parsedStateOnly.rules.length, 1);
    assert.equal(parsedStateOnly.rules[0]?.rule, "account");
    assert.equal(parsedStateOnly.rules[0]?.states[0]?.activeTimeoutSec, 12);

    const tmp = makeTempDir("pob2-rl-no-rules-");
    try {
      let fakeNow = 1_700_000_000_000;
      const slept: number[] = [];
      const limiter = new GGGRateLimiter("cn", {
        cacheDir: tmp,
        disableDiskPersistence: true,
        nowMs: () => fakeNow,
        sleepMs: async (ms) => {
          slept.push(ms);
          fakeNow += ms;
        },
      });
      const id1 = await limiter.beforeRequest("search");
      await limiter.afterResponse("search", id1, {
        "X-Rate-Limit-Account-State": "6:10:12",
      });
      await assert.rejects(
        () => limiter.beforeRequest("search"),
        (err: unknown) => err instanceof AppError && err.code === "POE2-RATE-LIMITED",
      );
      assert.deepEqual(slept, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("retries short HTTP 429 on both search and fetch using injected sleepMs and succeeds L1 without wall-clock delay", async () => {
    const tmp = makeTempDir("pob2-429-retry-ok-");
    try {
      let searchCalls = 0;
      let fetchCalls = 0;
      let postedBody: Record<string, unknown> | null = null;
      await withLoopbackServer(
        (req, res) => {
          const chunks: Buffer[] = [];
          req.on("data", (c: Buffer) => chunks.push(c));
          req.on("end", () => {
            const url = req.url ?? "";
            if (url.includes("/api/trade2/search/")) {
              searchCalls += 1;
              const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (isRecord(parsed)) {
                postedBody = parsed;
              }
              if (searchCalls === 1) {
                res.writeHead(429, {
                  "Content-Type": "application/json",
                  "Retry-After": "2",
                  "X-Rate-Limit-Account-State": "6:10:2",
                });
                res.end(JSON.stringify({ error: { code: 3, message: "Rate limit exceeded" } }));
                return;
              }
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ id: "cn_q_1", total: 1, result: ["item_1"] }));
              return;
            }
            if (url.includes("/api/trade2/fetch/")) {
              fetchCalls += 1;
              if (fetchCalls === 1) {
                res.writeHead(429, {
                  "Content-Type": "application/json",
                  "X-Rate-Limit-Account-State": "13:4:3",
                });
                res.end(JSON.stringify({ error: { code: 3, message: "Fetch rate limit" } }));
                return;
              }
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ result: [makeListing("item_1", "seller_cn", 10)] }));
              return;
            }
            res.writeHead(404);
            res.end();
          });
        },
        async (baseUrl) => {
          let fakeNow = 1_700_000_000_000;
          const slept: number[] = [];
          const fakeSleep = async (ms: number): Promise<void> => {
            slept.push(ms);
            fakeNow += ms;
          };
          const client = createTrade2Client({
            authProvider: createTrade2AuthProvider({
              env: {
                POB2_CN_POESESSID: "cn_cookie_secret_value",
                POB2_CN_TRADE_BASE_URL: baseUrl,
              },
              secretsPath: null,
            }),
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (r) =>
              new GGGRateLimiter(r, {
                cacheDir: tmp,
                disableDiskPersistence: true,
                nowMs: () => fakeNow,
                sleepMs: fakeSleep,
              }),
            sleepMs: fakeSleep,
          });

          const res = await client.search({
            realm: "cn",
            league: "Standard",
            queryBody: makeQuery(),
            fetchLimit: 5,
            maxSearchPosts: 3,
          });
          assert.equal(res.tier, "L1");
          assert.equal(res.total, 1);
          assert.equal(res.listings.length, 1);
          assert.equal(searchCalls, 2);
          assert.equal(fetchCalls, 2);
          assert.deepEqual(slept, [2150, 3150]);
          // Confirm server-side collapse survived Trade2QueryBodySchema validation in POST body!
          assert.ok(
            postedBody !== null &&
              isRecord(postedBody.query) &&
              isRecord(postedBody.query.filters) &&
              isRecord(postedBody.query.filters.trade_filters) &&
              isRecord(postedBody.query.filters.trade_filters.filters),
          );
          assert.deepEqual(postedBody.query.filters.trade_filters.filters.collapse, {
            option: "true",
          });
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("degrades immediately to L0 with retryAfterSec when Retry-After exceeds maxRetryWaitSec or retries are exhausted", async () => {
    const tmp = makeTempDir("pob2-429-degrade-");
    try {
      let mode: "long" | "persistent" = "long";
      let calls = 0;
      await withLoopbackServer(
        (req, res) => {
          req.resume();
          req.on("end", () => {
            calls += 1;
            const retrySec = mode === "long" ? "60" : "1";
            res.writeHead(429, {
              "Content-Type": "application/json",
              "Retry-After": retrySec,
            });
            res.end(JSON.stringify({ error: { code: 3, message: "Too many requests" } }));
          });
        },
        async (baseUrl) => {
          // Case 1: Retry-After (60s) > maxRetryWaitSec (15s) -> zero sleep, single attempt, L0 with retryAfterSec=60s
          let fakeNow = 1_700_000_000_000;
          const sleptLong: number[] = [];
          const fakeSleepLong = async (ms: number): Promise<void> => {
            sleptLong.push(ms);
            fakeNow += ms;
          };
          const clientLong = createTrade2Client({
            authProvider: createTrade2AuthProvider({
              env: { POB2_CN_POESESSID: "cn_tok_1", POB2_CN_TRADE_BASE_URL: baseUrl },
              secretsPath: null,
            }),
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (r) =>
              new GGGRateLimiter(r, {
                cacheDir: tmp,
                disableDiskPersistence: true,
                nowMs: () => fakeNow,
                sleepMs: fakeSleepLong,
              }),
            max429Retries: 2,
            maxRetryWaitSec: 15,
            sleepMs: fakeSleepLong,
          });
          const longRes = await clientLong.search({
            realm: "cn",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(longRes.tier, "L0");
          assert.equal(longRes.httpStatus, 429);
          assert.equal(longRes.degradedReason, "rate_limited");
          assert.equal(calls, 1);
          assert.deepEqual(sleptLong, []);
          assert.ok(longRes.warnings.some((w) => w.includes("retryAfterSec=60s")));

          // Case 2: Persistent short 429 exhausts 2 retries (3 attempts total), then degrades to L0 cleanly
          mode = "persistent";
          calls = 0;
          const sleptShort: number[] = [];
          const fakeSleepShort = async (ms: number): Promise<void> => {
            sleptShort.push(ms);
            fakeNow += ms;
          };
          const clientShort = createTrade2Client({
            authProvider: createTrade2AuthProvider({
              env: { POB2_CN_POESESSID: "cn_tok_2", POB2_CN_TRADE_BASE_URL: baseUrl },
              secretsPath: null,
            }),
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (r) =>
              new GGGRateLimiter(r, {
                cacheDir: tmp,
                disableDiskPersistence: true,
                nowMs: () => fakeNow,
                sleepMs: fakeSleepShort,
              }),
            max429Retries: 2,
            maxRetryWaitSec: 15,
            sleepMs: fakeSleepShort,
          });
          const exhaustedRes = await clientShort.search({
            realm: "cn",
            league: "Standard",
            queryBody: makeQuery(),
            maxSearchPosts: 3,
          });
          assert.equal(exhaustedRes.tier, "L0");
          assert.equal(exhaustedRes.httpStatus, 429);
          assert.equal(exhaustedRes.degradedReason, "rate_limited");
          assert.equal(calls, 3);
          assert.deepEqual(sleptShort, [1150, 1150]);
          assert.ok(exhaustedRes.warnings.some((w) => w.includes("retryAfterSec=1s")));
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
