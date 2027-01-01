// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import type { Trade2QueryBody } from "@pob4agents/schema";
import { prepareDualModeQuery } from "../src/trade/complexity.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import {
  compactTradeListing,
  rerankListingsByWeightGroups,
} from "../src/trade/live/listings_valuation.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import {
  extractWeightGroupSpecs,
  matchesAllWeightGroupBounds,
  matchesWeightGroupBounds,
  scoreWeightGroup,
} from "../src/trade/weight_group_bounds.js";

function makeStructuredEntry(params: {
  readonly id: string;
  readonly account?: string | undefined;
  readonly priceAmount?: number | undefined;
  readonly explicitMods?: ReadonlyArray<{
    readonly hash: string;
    readonly domain?: string | undefined;
    readonly description: string;
  }>;
  readonly implicitMods?: ReadonlyArray<{
    readonly hash: string;
    readonly description: string;
  }>;
}): Record<string, unknown> {
  return {
    id: params.id,
    listing: {
      account: { name: params.account ?? `anon_seller_${params.id}` },
      price: { amount: params.priceAmount ?? 10, currency: "exalted" },
    },
    item: {
      rarity: "Rare",
      name: `Anon Item ${params.id}`,
      typeLine: "Gold Ring",
      baseType: "Gold Ring",
      ilvl: 82,
      explicitMods: params.explicitMods ?? [],
      ...(params.implicitMods !== undefined ? { implicitMods: params.implicitMods } : {}),
    },
  };
}

function makeMockGuestClient(entries: readonly Record<string, unknown>[]) {
  return createTrade2Client({
    authProvider: createTrade2AuthProvider({ env: {}, secretsPath: null }),
    rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
    httpClient: createNetHttpClient({
      offline: false,
      transport: async (req) => {
        const body =
          req.method === "POST"
            ? { id: "q_multi_w", total: entries.length, result: entries.map((e) => e.id) }
            : { result: entries };
        return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) };
      },
    }),
  });
}

describe("Trade2 per-group min/max validation for multi-weight guest queries", () => {
  it("enforces independent min and max bounds across multiple weight groups in Guest L1", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 100 },
            filters: [
              { id: "explicit.stat_101", value: { weight: 1 } },
              { id: "explicit.stat_102", value: { weight: 1 } },
            ],
          },
          {
            type: "weight",
            value: { min: 40, max: 100 },
            filters: [
              { id: "explicit.stat_201", value: { weight: 1 } },
              { id: "explicit.stat_202", value: { weight: 1 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const entries = [
      // Fails group 1 min (20 < 40) despite huge group 0 score (220)
      makeStructuredEntry({
        id: "fail_g1_low",
        explicitMods: [
          { hash: "stat.explicit.stat_101", description: "+220 to maximum Life" },
          { hash: "stat.explicit.stat_201", description: "+20% to Fire Resistance" },
        ],
      }),
      // Fails group 1 max (120 > 100) despite passing group 0 (160)
      makeStructuredEntry({
        id: "fail_g1_high",
        explicitMods: [
          { hash: "stat.explicit.stat_101", description: "+160 to maximum Life" },
          { hash: "stat.explicit.stat_201", description: "+60% to Fire Resistance" },
          { hash: "stat.explicit.stat_202", description: "+60% to Cold Resistance" },
        ],
      }),
      // Fails group 0 min (85 < 100) despite passing group 1 (65)
      makeStructuredEntry({
        id: "fail_g0_low",
        explicitMods: [
          { hash: "stat.explicit.stat_101", description: "+85 to maximum Life" },
          { hash: "stat.explicit.stat_201", description: "+65% to Fire Resistance" },
        ],
      }),
      // Exact inclusive boundaries: group 0 = 100, group 1 = 40 -> PASS
      makeStructuredEntry({
        id: "pass_edge_low",
        explicitMods: [
          { hash: "stat.explicit.stat_101", description: "+60 to maximum Life" },
          { hash: "stat.explicit.stat_102", description: "+40 to maximum Energy Shield" },
          { hash: "stat.explicit.stat_201", description: "+40% to Fire Resistance" },
        ],
      }),
      // Exact inclusive upper boundary on group 1: group 0 = 140, group 1 = 100 -> PASS
      makeStructuredEntry({
        id: "pass_edge_high",
        explicitMods: [
          { hash: "stat.explicit.stat_101", description: "+140 to maximum Life" },
          { hash: "stat.explicit.stat_201", description: "+50% to Fire Resistance" },
          { hash: "stat.explicit.stat_202", description: "+50% to Cold Resistance" },
        ],
      }),
    ];

    const client = makeMockGuestClient(entries);
    const result = await client.search({
      realm: "intl",
      league: "Standard",
      queryBody,
    });

    assert.equal(result.authTier, "guest");
    assert.equal(
      (result.queryPayload.query.stats ?? []).some((g) => g.type === "weight"),
      false,
    );
    assert.deepEqual(
      result.listings.map((row) => ({ id: row.id, score: row.localScore })),
      [
        { id: "pass_edge_high", score: 140 },
        { id: "pass_edge_low", score: 100 },
      ],
    );
    assert.equal(result.rawFetchedCount, 5);
    assert.equal(result.distinctAccounts, 2);
    assert.ok(
      result.warnings.some((w) =>
        w.includes("Filtered 3 guest listing(s) failing weighted stat-group min/max bounds."),
      ),
    );
  });

  it("keeps per-group weights independent when the same stat appears in multiple weight groups", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 100 },
            filters: [
              { id: "explicit.stat_1", value: { weight: 2 } },
              { id: "explicit.stat_2", value: { weight: 1 } },
            ],
          },
          {
            type: "weight",
            value: { max: 50 },
            filters: [
              { id: "explicit.stat_1", value: { weight: 0.5 } },
              { id: "explicit.stat_3", value: { weight: 1 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const entries = [
      // g0 = 60*2 = 120 (>=100), g1 = 60*0.5 + 15*1 = 45 (<=50) -> PASS
      makeStructuredEntry({
        id: "pass_overlap",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+60 to Strength" },
          { hash: "stat.explicit.stat_3", description: "+15 to Dexterity" },
        ],
      }),
      // g0 = 60*2 = 120 (>=100), g1 = 60*0.5 + 25*1 = 55 (>50) -> FAIL
      makeStructuredEntry({
        id: "fail_overlap_g1",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+60 to Strength" },
          { hash: "stat.explicit.stat_3", description: "+25 to Dexterity" },
        ],
      }),
      // g0 = 40*2 + 10*1 = 90 (<100), g1 = 40*0.5 = 20 (<=50) -> FAIL
      makeStructuredEntry({
        id: "fail_overlap_g0",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+40 to Strength" },
          { hash: "stat.explicit.stat_2", description: "+10 to Intelligence" },
        ],
      }),
    ];

    const plan = prepareDualModeQuery(queryBody, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.equal(plan.weightGroups.length, 2);
    // Upper-bound-only cap group (group 1) must not pollute positive guest count filters
    const guestCount = plan.liveQuery?.query.stats?.find((g) => g.type === "count");
    assert.deepEqual(
      guestCount?.filters.map((f) => f.id),
      ["explicit.stat_1", "explicit.stat_2"],
    );

    const client = makeMockGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "pass_overlap", score: 120 }],
    );
  });

  it("ranks by explicit non-zero statgroup.<N> index and supports ascending sort while checking all groups", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [{ id: "explicit.stat_999", value: { min: 1 } }],
          },
          {
            type: "weight",
            value: { min: 50 },
            filters: [{ id: "explicit.stat_10", value: { weight: 2 } }],
          },
          {
            type: "weight",
            value: { min: 10, max: 100 },
            filters: [{ id: "explicit.stat_20", value: { weight: 5 } }],
          },
        ],
      },
      sort: { "statgroup.2": "asc" },
    };

    const entries = [
      // g1 = 60 (>=50), g2 = 75 (in [10,100]) -> PASS
      makeStructuredEntry({
        id: "high_g2",
        account: "seller_same",
        explicitMods: [
          { hash: "stat.explicit.stat_10", description: "+30 to maximum Life" },
          { hash: "stat.explicit.stat_20", description: "+15% increased Attack Speed" },
        ],
      }),
      // Same seller, lower g2 = 25 (in [10,100]) -> preferred under asc sort
      makeStructuredEntry({
        id: "low_g2",
        account: "seller_same",
        explicitMods: [
          { hash: "stat.explicit.stat_10", description: "+25 to maximum Life" },
          { hash: "stat.explicit.stat_20", description: "+5% increased Attack Speed" },
        ],
      }),
      // Separate seller, g1 = 80 (>=50), g2 = 50 (in [10,100]) -> PASS
      makeStructuredEntry({
        id: "mid_g2",
        account: "seller_other",
        explicitMods: [
          { hash: "stat.explicit.stat_10", description: "+40 to maximum Life" },
          { hash: "stat.explicit.stat_20", description: "+10% increased Attack Speed" },
        ],
      }),
      // Fails g1 (40 < 50)
      makeStructuredEntry({
        id: "fail_g1",
        account: "seller_bad",
        explicitMods: [
          { hash: "stat.explicit.stat_10", description: "+20 to maximum Life" },
          { hash: "stat.explicit.stat_20", description: "+4% increased Attack Speed" },
        ],
      }),
    ];

    const client = makeMockGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [
        { id: "low_g2", score: 25 },
        { id: "mid_g2", score: 50 },
      ],
    );
  });

  it("handles negative weights, zero bounds, negative rolls, and negative-weight-only groups", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 50 },
            filters: [
              { id: "explicit.stat_301", value: { weight: 2 } },
              { id: "explicit.stat_302", value: { weight: -1.5 } },
            ],
          },
          {
            type: "weight",
            value: { min: -10, max: 0 },
            filters: [{ id: "explicit.stat_303", value: { weight: -1 } }],
          },
        ],
      },
    };

    const entries = [
      // g0 = 30*2 + 10*(-1.5) = 45 (<50) -> FAIL
      makeStructuredEntry({
        id: "fail_neg_weight",
        explicitMods: [
          { hash: "stat.explicit.stat_301", description: "+30 to maximum Life" },
          { hash: "stat.explicit.stat_302", description: "+10 to Light Radius" },
        ],
      }),
      // g0 = 30*2 = 60 (>=50), g1 = 15*(-1) = -15 (<-10) -> FAIL
      makeStructuredEntry({
        id: "fail_g1_min",
        explicitMods: [
          { hash: "stat.explicit.stat_301", description: "+30 to maximum Life" },
          { hash: "stat.explicit.stat_303", description: "+15% reduced Stun Threshold" },
        ],
      }),
      // g0 = 30*2 = 60 (>=50), g1 = (-5)*(-1) = +5 (>0) -> FAIL max: 0
      makeStructuredEntry({
        id: "fail_g1_max_zero",
        explicitMods: [
          { hash: "stat.explicit.stat_301", description: "+30 to maximum Life" },
          { hash: "stat.explicit.stat_303", description: "-5% to Fire Resistance" },
        ],
      }),
      // g0 = 30*2 = 60 (>=50), g1 = 10*(-1) = -10 (in [-10,0]) -> PASS
      makeStructuredEntry({
        id: "pass_exact_neg",
        explicitMods: [
          { hash: "stat.explicit.stat_301", description: "+30 to maximum Life" },
          { hash: "stat.explicit.stat_303", description: "+10% reduced Stun Threshold" },
        ],
      }),
      // g0 = 25*2 = 50 (>=50), g1 = 0 (missing stat, in [-10,0]) -> PASS
      makeStructuredEntry({
        id: "pass_zero_sum",
        explicitMods: [{ hash: "stat.explicit.stat_301", description: "+25 to maximum Life" }],
      }),
    ];

    const client = makeMockGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [
        { id: "pass_exact_neg", score: 50 },
        { id: "pass_zero_sum", score: 50 },
      ],
    );

    // Negative-weight-only query must still trigger Guest L1 validation even when localWeights is empty
    const penaltyOnlyQuery: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: -5 },
            filters: [{ id: "explicit.stat_303", value: { weight: -1 } }],
          },
        ],
      },
    };
    const penaltyClient = makeMockGuestClient([
      makeStructuredEntry({
        id: "too_high_penalty",
        explicitMods: [{ hash: "stat.explicit.stat_303", description: "+8 to Bad Stat" }],
      }),
      makeStructuredEntry({
        id: "ok_penalty",
        explicitMods: [{ hash: "stat.explicit.stat_303", description: "+4 to Bad Stat" }],
      }),
    ]);
    const penaltyRes = await penaltyClient.search({
      realm: "intl",
      league: "Standard",
      queryBody: penaltyOnlyQuery,
    });
    assert.deepEqual(
      penaltyRes.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "ok_penalty", score: -4 }],
    );
  });

  it("handles floating-point boundary equality, contradictory bounds, disabled groups/filters, and prototype keys", () => {
    const query: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 0.9, max: 0.9 },
            filters: [
              { id: "explicit.stat_fp", value: { weight: 0.3 } },
              { id: "explicit.stat_disabled", value: { weight: 99 }, disabled: true },
              { id: "__proto__", value: { weight: 100 } },
              { id: "constructor", value: { weight: 100 } },
            ],
          },
          {
            type: "weight",
            disabled: true,
            value: { min: 9999 },
            filters: [{ id: "explicit.stat_fp", value: { weight: 1 } }],
          },
        ],
      },
    };

    const groups = extractWeightGroupSpecs(query);
    assert.equal(groups.length, 1);
    assert.deepEqual(
      groups[0]?.filters.map((f) => f.id),
      ["explicit.stat_fp"],
    );

    // 3 * 0.3 === 0.8999999999999999 in IEEE-754; must still pass min: 0.9, max: 0.9
    assert.equal(
      matchesAllWeightGroupBounds({ "explicit.stat_fp": 3, "explicit.stat_disabled": 10 }, groups),
      true,
    );
    assert.equal(matchesAllWeightGroupBounds({ "explicit.stat_fp": 2.99 }, groups), false);

    // 1 * 0.1 + 1 * 0.2 === 0.30000000000000004; must still pass max: 0.3
    const [sumGroup] = extractWeightGroupSpecs({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { max: 0.3 },
            filters: [
              { id: "explicit.stat_a", value: { weight: 0.1 } },
              { id: "explicit.stat_b", value: { weight: 0.2 } },
            ],
          },
        ],
      },
    });
    assert.ok(sumGroup);
    assert.equal(
      matchesWeightGroupBounds({ "explicit.stat_a": 1, "explicit.stat_b": 1 }, sumGroup),
      true,
    );

    // Contradictory min > max rejects every listing
    const [impossible] = extractWeightGroupSpecs({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 100, max: 50 },
            filters: [{ id: "explicit.stat_a", value: { weight: 1 } }],
          },
        ],
      },
    });
    assert.ok(impossible);
    assert.equal(matchesWeightGroupBounds({ "explicit.stat_a": 75 }, impossible), false);
    assert.equal(matchesWeightGroupBounds({ "explicit.stat_a": 100 }, impossible), false);
    assert.equal(matchesWeightGroupBounds({ "explicit.stat_a": 50 }, impossible), false);
  });

  it("matches explicit variants once, keeps domain-specific filters distinct, and honors per-filter min/max", () => {
    const [group] = extractWeightGroupSpecs({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 30 },
            filters: [
              { id: "explicit.stat_1", value: { weight: 2, min: 15 } },
              { id: "fractured.stat_2", value: { weight: 3, max: 10 } },
            ],
          },
        ],
      },
    });
    assert.ok(group);

    // fractured.stat_1 (10) + crafted.stat_1 (6) = 16 >= 15 -> 16*2 = 32; implicit.stat_1 ignored
    assert.equal(
      scoreWeightGroup(
        { "fractured.stat_1": 10, "crafted.stat_1": 6, "implicit.stat_1": 50 },
        group,
      ),
      32,
    );
    assert.equal(
      matchesWeightGroupBounds({ "fractured.stat_1": 10, "crafted.stat_1": 6 }, group),
      true,
    );
    // explicit.stat_1 (14) < filter.min (15) -> contributes 0 -> fails group min 30
    assert.equal(matchesWeightGroupBounds({ "explicit.stat_1": 14 }, group), false);
    // fractured.stat_2 (10) <= filter.max (10) -> 30 >= 30; fractured.stat_2 (11) > 10 -> 0
    assert.equal(matchesWeightGroupBounds({ "fractured.stat_2": 10 }, group), true);
    assert.equal(matchesWeightGroupBounds({ "fractured.stat_2": 11 }, group), false);
  });

  it("filters out-of-bounds listings before same-account deduplication so a seller's valid listing survives", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 80 },
            filters: [{ id: "explicit.stat_1", value: { weight: 1 } }],
          },
          {
            type: "weight",
            value: { min: 30 },
            filters: [{ id: "explicit.stat_2", value: { weight: 1 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const entries = [
      // Same seller: higher group-0 score (200) but FAILS group 1 (10 < 30)
      makeStructuredEntry({
        id: "seller_invalid_high",
        account: "shared_seller",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+200 to maximum Life" },
          { hash: "stat.explicit.stat_2", description: "+10% to Cold Resistance" },
        ],
      }),
      // Same seller: lower group-0 score (110) but PASSES both groups
      makeStructuredEntry({
        id: "seller_valid_lower",
        account: "shared_seller",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+110 to maximum Life" },
          { hash: "stat.explicit.stat_2", description: "+35% to Cold Resistance" },
        ],
      }),
    ];

    const client = makeMockGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "seller_valid_lower", score: 110 }],
    );
  });

  it("enforces per-group bounds after Auth L1 -> Guest L1 fallback while leaving Auth L1 server results untouched", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 100 },
            filters: [{ id: "explicit.stat_1", value: { weight: 1 } }],
          },
          {
            type: "weight",
            value: { min: 50 },
            filters: [{ id: "explicit.stat_2", value: { weight: 1 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const entries = [
      makeStructuredEntry({
        id: "bad_g2",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+180 to maximum Life" },
          { hash: "stat.explicit.stat_2", description: "+15% to Fire Resistance" },
        ],
      }),
      makeStructuredEntry({
        id: "good_both",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+120 to maximum Life" },
          { hash: "stat.explicit.stat_2", description: "+60% to Fire Resistance" },
        ],
      }),
    ];

    // 1. Auth L1 -> 401 -> Guest L1 fallback MUST enforce per-group bounds locally
    let postHits = 0;
    const fallbackClient = createTrade2Client({
      authProvider: createTrade2AuthProvider({
        env: { POB2_POESESSID: "fake_session_cookie_1234567890" },
        secretsPath: null,
        purgeEnv: false,
      }),
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
      httpClient: createNetHttpClient({
        offline: false,
        transport: async (req) => {
          if (req.method === "POST") {
            postHits += 1;
            if (postHits === 1) {
              return {
                status: 401,
                headers: {},
                body: Buffer.from(JSON.stringify({ error: { code: 8, message: "Unauthorized" } })),
              };
            }
            return {
              status: 200,
              headers: {},
              body: Buffer.from(
                JSON.stringify({
                  id: "q_fb",
                  total: entries.length,
                  result: entries.map((e) => e.id),
                }),
              ),
            };
          }
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ result: entries })),
          };
        },
      }),
    });

    const fallbackRes = await fallbackClient.search({
      realm: "intl",
      league: "Standard",
      queryBody,
      maxSearchPosts: 2,
    });
    assert.equal(fallbackRes.authTier, "guest");
    assert.equal(fallbackRes.authFallback, true);
    assert.deepEqual(
      fallbackRes.listings.map((r) => r.id),
      ["good_both"],
    );

    // 2. Successful Auth L1 trusts server-side weight group enforcement
    const authClient = createTrade2Client({
      authProvider: createTrade2AuthProvider({
        env: { POB2_POESESSID: "fake_session_cookie_1234567890" },
        secretsPath: null,
        purgeEnv: false,
      }),
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
      httpClient: createNetHttpClient({
        offline: false,
        transport: async (req) => {
          const body =
            req.method === "POST"
              ? { id: "q_auth", total: entries.length, result: entries.map((e) => e.id) }
              : { result: entries };
          return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) };
        },
      }),
    });
    const authRes = await authClient.search({ realm: "intl", league: "Standard", queryBody });
    assert.equal(authRes.authTier, "auth");
    assert.equal(authRes.listings.length, 2);

    // Direct helper check on compact rows
    const compactRows = entries
      .map((e) => compactTradeListing(e))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const groups = extractWeightGroupSpecs(queryBody);
    const direct = rerankListingsByWeightGroups(compactRows, groups, {
      sortGroupIndex: 0,
      sortDirection: "desc",
    });
    assert.equal(direct.filteredCount, 1);
    assert.deepEqual(
      direct.rows.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "good_both", score: 120 }],
    );
  });
});
