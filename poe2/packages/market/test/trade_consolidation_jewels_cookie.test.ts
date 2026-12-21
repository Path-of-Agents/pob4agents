// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  COMPLEXITY_BUDGET_AUTH,
  COMPLEXITY_BUDGET_GUEST,
  consolidatePseudoStats,
  estimateQueryComplexity,
  PSEUDO_TOTAL_ATTRIBUTES_ID,
  PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
  prepareDualModeQuery,
} from "../src/trade/complexity.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { searchSpecialJewelsLive } from "../src/trade/live/special_jewels_live.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import { decodeTrade2Shortlink, lockSecurableQuery } from "../src/trade/securable.js";
import { buildQueryFromSpecialJewelDescriptor } from "../src/trade/special_jewels.js";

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
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("@pob4agents/market Stage 1 consolidation & Special Jewels live + 1.0 drift", () => {
  it("runs Stage 1 pseudo-stat consolidation (>=2 ele res & >=2 attributes) while preserving load-bearing hard bounds", () => {
    const rawBody = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [
              { id: "pseudo.pseudo_total_life", value: { weight: 3.0 } },
              { id: "pseudo.pseudo_total_fire_resistance", value: { weight: 1.4 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { weight: 1.2 } },
              { id: "pseudo.pseudo_total_lightning_resistance", value: { weight: 1.0 } },
              { id: "pseudo.pseudo_total_strength", value: { weight: 0.8 } },
              { id: "pseudo.pseudo_total_dexterity", value: { weight: 0.6 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });

    const stage1 = consolidatePseudoStats(rawBody);
    assert.equal(stage1.queryPayload.query.status.option, "securable");
    assert.equal(stage1.filtersRemoved, 3);
    assert.ok(stage1.consolidatedStats.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.ok(stage1.consolidatedStats.includes(PSEUDO_TOTAL_ATTRIBUTES_ID));
    const weightIds = (stage1.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id);
    assert.deepEqual(weightIds, [
      "pseudo.pseudo_total_life",
      PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
      PSEUDO_TOTAL_ATTRIBUTES_ID,
    ]);
    assert.ok(
      estimateQueryComplexity(stage1.queryPayload).estimated <
        estimateQueryComplexity(rawBody).estimated,
    );

    // Wired ahead of both Auth L1 (<=160) and Guest L1 (<=45) while keeping local 24-dim weights intact!
    const authPlan = prepareDualModeQuery(rawBody, {
      realm: "intl",
      league: "Standard",
      authTier: "auth",
    });
    assert.ok(authPlan.consolidatedStats.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.ok(authPlan.complexity.estimated <= COMPLEXITY_BUDGET_AUTH);

    const guestPlan = prepareDualModeQuery(rawBody, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.ok(guestPlan.complexity.estimated <= COMPLEXITY_BUDGET_GUEST);
    assert.equal(guestPlan.localWeights["pseudo.pseudo_total_fire_resistance"], 1.4);
    assert.equal(guestPlan.localWeights[PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID], 1.2);

    // Load-bearing `and` hard minimum on Fire Resistance blocks Fire from being merged out,
    // while Cold + Lightning (still >=2 unbounded) consolidate cleanly!
    const withHardFire = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { weight: 1.5 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { weight: 1.0 } },
              { id: "pseudo.pseudo_total_lightning_resistance", value: { weight: 1.0 } },
            ],
          },
          {
            type: "and",
            filters: [{ id: "pseudo.pseudo_total_fire_resistance", value: { min: 35 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });
    const protectedRes = consolidatePseudoStats(withHardFire);
    const wIds = (protectedRes.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id);
    assert.ok(wIds.includes("pseudo.pseudo_total_fire_resistance"));
    assert.ok(wIds.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.equal(protectedRes.queryPayload.query.stats?.[1]?.filters[0]?.value?.min, 35);
  });

  it("handles special jewels live search, Megalomaniac explicit domain fix, and 1.0 stat-ID fallback", async () => {
    // 1. Megalomaniac accidental enchant prefix is auto-fixed to explicit.stat_2954116742|<hash>
    const megaBuilt = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Megalomaniac",
        uniqueName: "Megalomaniac",
        baseType: "Diamond",
        statFilters: [
          { id: "enchant.stat_2954116742|11111" },
          { id: "explicit.stat_2954116742|22222" },
        ],
      },
      { realm: "intl", league: "Standard" },
    );
    assert.equal(megaBuilt.queryPayload.query.status.option, "securable");
    assert.deepEqual(
      (megaBuilt.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id),
      ["explicit.stat_2954116742|11111", "explicit.stat_2954116742|22222"],
    );

    // 2. 1.0 stat-ID drift via knownStatIds falls back to unique-name-only securable shortlink!
    const drifted = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "From Nothing",
        uniqueName: "From Nothing",
        baseType: "Diamond",
        statFilters: [{ id: "explicit.stat_2422708892|32349" }],
      },
      {
        realm: "intl",
        league: "Standard",
        knownStatIds: new Set(["explicit.stat_9999999999"]),
      },
    );
    assert.equal(drifted.fellBackToUniqueNameOnly, true);
    assert.equal(drifted.queryPayload.query.name, "From Nothing");
    assert.equal(drifted.queryPayload.query.status.option, "securable");
    assert.equal((drifted.queryPayload.query.stats ?? []).length, 0);
    assert.ok((drifted.warnings ?? []).some((w) => w.includes("[1.0-stat-drift]")));
    assert.equal(decodeTrade2Shortlink(drifted.tradeUrl).query.status.option, "securable");

    // 3. Synthetic *_dynamic placeholder IDs cleanly become unique-name-only securable query
    const prism = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Prism of Belief",
        uniqueName: "Prism of Belief",
        baseType: "Diamond",
        statFilters: [{ id: "explicit.stat_prism_of_belief_dynamic" }],
      },
      { realm: "intl", league: "Standard" },
    );
    assert.equal(prism.fellBackToUniqueNameOnly, true);
    assert.equal((prism.queryPayload.query.stats ?? []).length, 0);

    // 4. Live search: 1st jewel succeeds (L1), 2nd jewel triggers HTTP 400 unknown stat -> unique-name-only fallback!
    let searchCount = 0;
    await withLoopbackServer(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          if ((req.url ?? "").includes("/api/trade2/search/")) {
            searchCount += 1;
            if (body.includes("2422708892|99999")) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { code: 2, message: "Unknown stat filter" } }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id: `q_jewel_${searchCount}`, total: 1, result: ["j1"] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [
                {
                  id: "j1",
                  listing: {
                    account: { name: "jewel_seller" },
                    price: { amount: 5, currency: "divine" },
                  },
                  item: { name: "Megalomaniac", typeLine: "Diamond", ilvl: 82 },
                },
              ],
            }),
          );
        });
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-jewel-live-");
        try {
          const auth = createTrade2AuthProvider({
            env: {},
            secretsPath: null,
            testLoopbackBaseUrls: { intl: baseUrl },
          });
          const client = createTrade2Client({
            authProvider: auth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (realm) =>
              new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true }),
          });

          const liveRes = await searchSpecialJewelsLive(
            [
              {
                jewelFamily: "Megalomaniac",
                uniqueName: "Megalomaniac",
                baseType: "Diamond",
                statFilters: [{ id: "explicit.stat_2954116742|50562" }],
                minMatch: 1,
              },
              {
                jewelFamily: "From Nothing",
                uniqueName: "From Nothing",
                baseType: "Diamond",
                statFilters: [{ id: "explicit.stat_2422708892|99999" }],
              },
            ],
            { realm: "intl", league: "Standard", client },
          );

          assert.equal(liveRes.ok, true);
          assert.equal(liveRes.results.length, 2);
          assert.equal(liveRes.results[0]?.tier, "L1");
          assert.equal(liveRes.results[0]?.listings.length, 1);

          assert.equal(liveRes.results[1]?.tier, "L0");
          assert.equal(liveRes.results[1]?.fellBackToUniqueNameOnly, true);
          assert.ok(
            (liveRes.results[1]?.warnings ?? []).some((w) => w.includes("[1.0-stat-drift]")),
          );
          const decodedFallback = decodeTrade2Shortlink(liveRes.results[1]?.tradeUrl ?? "");
          assert.equal(decodedFallback.query.name, "From Nothing");
          assert.equal(decodedFallback.query.status.option, "securable");
          assert.equal((decodedFallback.query.stats ?? []).length, 0);

          // Offline mode executes 0 searches
          const offlineRes = await searchSpecialJewelsLive(
            {
              jewelFamily: "Megalomaniac",
              uniqueName: "Megalomaniac",
              baseType: "Diamond",
              statFilters: [{ id: "explicit.stat_2954116742|50562" }],
            },
            { realm: "intl", league: "Standard", offline: true, client },
          );
          assert.equal(offlineRes.totalSearchesExecuted, 0);
          assert.equal(offlineRes.results[0]?.tier, "L0");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
