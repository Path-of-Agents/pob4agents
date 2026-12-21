// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  buildKnownRageUniqueTradeWarning,
  classifyTradeListingEmotionConflict,
  filterDarknessConflictingTradeQuery,
} from "../src/trade/emotion_conflict.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { recommendForSlot } from "../src/trade/live/single_pricer.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";

describe("@pob4agents/market Darkness/Rage Trade2 guardrails", () => {
  it("strips Rage-gaining Trade2 stats while preserving securable lock and demotes conflicting recommend listings", async () => {
    const query = {
      query: {
        status: { option: "securable" as const },
        stats: [
          {
            type: "weight" as const,
            filters: [
              { id: "desecrated.stat_2709367754", value: { weight: 10 } },
              { id: "explicit.stat_3292710273", value: { weight: 8 } },
              { id: "explicit.stat_3299347043", value: { weight: 20 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" as const },
    };
    const weights = [
      { id: "desecrated.stat_2709367754", label: "Gain # Rage on Melee Hit", weight: 10 },
      { id: "explicit.stat_3292710273", label: "Gain # Rage when Hit by an Enemy", weight: 8 },
      { id: "explicit.stat_3299347043", label: "+# to maximum Life", weight: 20 },
    ];

    const filtered = filterDarknessConflictingTradeQuery(query, weights);
    assert.equal(filtered.query.query.status.option, "securable");
    assert.equal(filtered.strippedStatIds.length, 2);
    assert.equal(filtered.filters.length, 1);
    assert.ok(filtered.warnings.length === 1);

    const optIn = filterDarknessConflictingTradeQuery(query, weights, { includeRage: true });
    assert.equal(optIn.strippedStatIds.length, 0);
    assert.equal(optIn.filters.length, 3);

    // Stripping ALL filters from a weight group drops the empty group and removes dangling statgroup.0 sort.
    const allRageQuery = {
      query: {
        status: { option: "securable" as const },
        stats: [
          {
            type: "weight" as const,
            filters: [{ id: "desecrated.stat_2709367754", value: { weight: 10 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" as const },
    };
    const emptied = filterDarknessConflictingTradeQuery(allRageQuery, []);
    assert.equal(emptied.query.query.status.option, "securable");
    assert.deepEqual(emptied.query.query.stats, []);
    assert.equal("statgroup.0" in (emptied.query.sort ?? {}), false);

    const meginordText =
      "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength";
    assert.equal(
      classifyTradeListingEmotionConflict(meginordText, 92)?.kind,
      "darkness_rage_dormant_str_gate",
    );
    assert.equal(
      classifyTradeListingEmotionConflict(meginordText, 210)?.kind,
      "darkness_rage_conflict",
    );
    assert.ok(
      buildKnownRageUniqueTradeWarning("Meginord's Girdle", 92)?.includes("currently dormant"),
    );

    const mockHttpClient = createNetHttpClient({
      transport: async (spec) => {
        if (spec.url.includes("/search/")) {
          return {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify({ id: "q1", result: ["id_rage", "id_clean"], total: 2 }),
              "utf8",
            ),
          };
        }
        return {
          status: 200,
          headers: {},
          body: Buffer.from(
            JSON.stringify({
              result: [
                {
                  id: "id_rage",
                  listing: { account: { name: "a1" }, price: { amount: 10, currency: "exalted" } },
                  item: {
                    rarity: "Unique",
                    name: "Heart of the Well",
                    baseType: "Diamond",
                    desecratedMods: ["Gain 1 Rage on Melee Hit"],
                  },
                },
                {
                  id: "id_clean",
                  listing: { account: { name: "a2" }, price: { amount: 12, currency: "exalted" } },
                  item: {
                    rarity: "Rare",
                    name: "Clean Diamond",
                    baseType: "Diamond",
                    explicitMods: ["+15% to Critical Damage Bonus"],
                  },
                },
              ],
            }),
            "utf8",
          ),
        };
      },
    });
    const mockClient = createTrade2Client({
      httpClient: mockHttpClient,
      sleepMs: async () => {},
      // The default limiter persists to the user's real cache dir, which the real
      // `pob2 trade` commands share; keep the fake hits in memory.
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
    });

    const evalFn = async () => [
      { id: "id_rage", valid: true, reason: "", scoreDelta: 0.25, dpsPct: 25, ehpPct: 0 },
      { id: "id_clean", valid: true, reason: "", scoreDelta: 0.1, dpsPct: 10, ehpPct: 0 },
    ];

    const demoted = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, currentStr: 92 },
      evaluateItems: evalFn,
    });
    assert.equal(demoted.results[0]?.id, "id_clean");
    assert.equal(demoted.results[1]?.id, "id_rage");
    assert.equal(demoted.results[1]?.emotionConflict?.kind, "darkness_rage_conflict");
    assert.ok(demoted.warnings.some((w) => w.includes("Darkness build guardrail")));

    const keptOrder = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, includeRage: true, currentStr: 92 },
      evaluateItems: evalFn,
    });
    assert.equal(keptOrder.results[0]?.id, "id_rage");
    assert.equal(keptOrder.results[0]?.emotionConflict?.kind, "darkness_rage_conflict");

    // L1 without Lua evaluation (evaluateItems omitted) still demotes conflicting listings & warns unless includeRage.
    const l1Unverified = await recommendForSlot({
      slot: "Belt",
      realm: "intl",
      league: "Standard",
      queryBody: filtered.query,
      client: mockClient,
      darknessGuardrail: { active: true, currentStr: 92 },
    });
    assert.equal(l1Unverified.luaEvaluated, false);
    assert.equal(l1Unverified.results[0]?.id, "id_clean");
    assert.equal(l1Unverified.results[1]?.id, "id_rage");
    assert.equal(l1Unverified.results[1]?.emotionConflict?.kind, "darkness_rage_conflict");
    assert.ok(l1Unverified.warnings.some((w) => w.includes("Darkness build guardrail")));
  });
});
