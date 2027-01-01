// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  buildComplexityRetrySteps,
  verifyQueryPreservesHardAndFloors,
} from "../src/trade/live/complexity_retry.js";
import { recommendForSlot } from "../src/trade/live/single_pricer.js";
import { DEFAULT_MAX_SEARCH_POSTS } from "../src/trade/live/trade2_client.js";
import { lockSecurableQuery } from "../src/trade/securable.js";
import {
  makeHeavyWeightQuery,
  makeListing,
  makeQuery,
  makeTempDir,
  makeTradeClient,
  withLoopbackServer,
} from "./support/trade_loopback_helpers.js";

const FIRE_RES_ID = "explicit.stat_3372524247";
const COLD_RES_ID = "explicit.stat_4220027924";
const LIGHT_RES_ID = "explicit.stat_1671376347";

describe("Single-Search POST cap, hard-floor Guest guard, and un-simulated candidate labeling", () => {
  it("caps single-search intent at 1 Search POST on complexity/auth/502 errors while counting Fetch separately", async () => {
    assert.equal(DEFAULT_MAX_SEARCH_POSTS, 1);
    let searchPosts = 0;
    let fetchGets = 0;
    let mode: "ok_with_fetch" | "complex_400" | "auth_401" | "gateway_502" = "ok_with_fetch";

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        if (url.includes("/api/trade2/search/")) {
          searchPosts += 1;
          if (mode === "complex_400") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: "Query is too complex" } }));
            return;
          }
          if (mode === "auth_401") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 8, message: "Unauthorized" } }));
            return;
          }
          if (mode === "gateway_502") {
            res.writeHead(502, { "Content-Type": "text/plain" });
            res.end("Bad Gateway");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_one_post", total: 2, result: ["id_1", "id_2"] }));
          return;
        }
        if (url.includes("/api/trade2/fetch/")) {
          fetchGets += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [makeListing("id_1", "seller_a", 12), makeListing("id_2", "seller_b", 15)],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-single-post-cap-");
        try {
          // 1. Normal search: 1 Search POST + Fetch GET (counted separately) succeeds L1.
          mode = "ok_with_fetch";
          searchPosts = 0;
          fetchGets = 0;
          const guestClient = makeTradeClient(tmp, baseUrl, {});
          const okRes = await guestClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
            fetchLimit: 10,
          });
          assert.equal(okRes.tier, "L1");
          assert.equal(searchPosts, 1);
          assert.equal(fetchGets, 1);
          assert.equal(okRes.listings.length, 2);

          // 2. Complexity error: stops at 1 Search POST and returns strict securable shortlink.
          mode = "complex_400";
          searchPosts = 0;
          const complexRes = await guestClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(10),
          });
          assert.equal(searchPosts, 1);
          assert.equal(complexRes.tier, "L0");
          assert.equal(complexRes.degradedReason, "guest_complexity_cap");
          assert.equal(complexRes.queryPayload.query.status.option, "securable");
          assert.ok(complexRes.warnings.some((w) => w.includes("[search-post-cap]")));

          // 3. Auth 401: stops at 1 Search POST (no 2nd Guest POST) and returns strict L0 shortlink.
          mode = "auth_401";
          searchPosts = 0;
          const authClient = makeTradeClient(tmp, baseUrl, {
            POB2_POESESSID: "SINGLE_POST_SECRET_9911",
          });
          const auth401Res = await authClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(searchPosts, 1);
          assert.equal(auth401Res.tier, "L0");
          assert.equal(auth401Res.degradedReason, "intl_session_expired");
          assert.ok(auth401Res.warnings.some((w) => w.includes("[search-post-cap]")));

          // 4. Transient 502: capped at 1 Search POST under default single-search budget.
          mode = "gateway_502";
          searchPosts = 0;
          const r502 = await guestClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(searchPosts, 1);
          assert.equal(r502.tier, "L0");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("never drops a 3rd resistance or collapses split-bound min to max-only in complexity retry steps", () => {
    const threeResistQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "count",
            value: { min: 1 },
            filters: [
              { id: "explicit.stat_3299347043" },
              { id: "explicit.stat_1509134228" },
              { id: "explicit.stat_681332047" },
            ],
          },
          {
            type: "and",
            filters: [
              { id: FIRE_RES_ID, value: { max: 60 } },
              { id: COLD_RES_ID, value: { min: 25 } },
              { id: LIGHT_RES_ID, value: { min: 30 } },
              { id: FIRE_RES_ID, value: { min: 30 } },
            ],
          },
        ],
      },
    });

    const steps = buildComplexityRetrySteps(threeResistQuery, false);
    assert.ok(steps.length > 0, "expected soft count group trimming steps");
    for (const step of steps) {
      const check = verifyQueryPreservesHardAndFloors(threeResistQuery, step.query);
      assert.equal(check.ok, true, `step violated hard floor: ${check.violations.join("; ")}`);
      const andGroup = step.query.query.stats?.find((g) => g.type === "and");
      assert.equal(andGroup?.filters.length, 4, "all 4 hard and filters must survive every step");
    }

    // Verify audit catches both 3rd-resist drop and max-only collapse directly.
    const droppedThird = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [
              { id: FIRE_RES_ID, value: { max: 60 } },
              { id: COLD_RES_ID, value: { min: 25 } },
            ],
          },
        ],
      },
    });
    const audit = verifyQueryPreservesHardAndFloors(threeResistQuery, droppedThird);
    assert.equal(audit.ok, false);
    assert.ok(audit.violations.some((v) => v.includes(LIGHT_RES_ID)));
    assert.ok(audit.violations.some((v) => v.includes("max-only")));
  });

  it("explicitly labels un-simulated recommendForSlot candidates as simulated:false and 搜索命中（未试穿）", async () => {
    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_unsim", total: 1, result: ["item_unsim"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_unsim", "seller_u", 20)] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-unsim-rec-");
        try {
          const client = makeTradeClient(tmp, baseUrl, {});
          const rec = await recommendForSlot({
            slot: "Ring 1",
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
            client,
            // No evaluateItems -> Lua simulation skipped!
          });
          assert.equal(rec.tier, "L1");
          assert.equal(rec.luaEvaluated, false);
          assert.equal(rec.upgrades, 0);
          assert.equal(rec.results.length, 1);
          const row = rec.results[0];
          assert.ok(row !== undefined && isRecord(row));
          assert.equal(row.simulated, false);
          assert.equal(row.valid, false);
          assert.equal(row.statusLabel, "搜索命中（未试穿）");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("marks omitted rows as un-simulated 搜索命中（未试穿） when evaluateItems returns partial results", async () => {
    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({ id: "q_partial", total: 2, result: ["item_sim", "item_missing"] }),
          );
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              makeListing("item_sim", "seller_s", 15),
              makeListing("item_missing", "seller_m", 18),
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-partial-rec-");
        try {
          const client = makeTradeClient(tmp, baseUrl, {});
          const rec = await recommendForSlot({
            slot: "Ring 1",
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
            client,
            evaluateItems: async () => [
              {
                id: "item_sim",
                valid: true,
                reason: "",
                scoreDelta: 0.12,
                dpsPct: 6.5,
                ehpPct: 2.0,
              },
            ],
          });
          assert.equal(rec.luaEvaluated, true);
          assert.equal(rec.evaluated, 1);
          assert.equal(rec.upgrades, 1);
          assert.equal(rec.results.length, 2);
          assert.equal(rec.results[0]?.id, "item_sim");
          assert.equal(rec.results[0]?.simulated, true);
          assert.equal(rec.results[0]?.valid, true);
          assert.equal(rec.results[1]?.id, "item_missing");
          assert.equal(rec.results[1]?.simulated, false);
          assert.equal(rec.results[1]?.valid, false);
          assert.equal(rec.results[1]?.statusLabel, "搜索命中（未试穿）");
          assert.ok(rec.warnings.some((w) => w.includes("partial results (1/2)")));
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
