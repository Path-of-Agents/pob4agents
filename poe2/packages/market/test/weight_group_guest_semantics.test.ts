// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  type Trade2QueryBody,
  type Trade2StatGroup,
  Trade2StatGroupSchema,
} from "@pob4agents/schema";
import { prepareDualModeQuery } from "../src/trade/complexity.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import {
  compactTradeListing,
  rerankListingsByWeightGroups,
  rerankListingsLocally,
} from "../src/trade/live/listings_valuation.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import {
  classifyWeightGroupForGuest,
  extractWeightGroupSpecs,
  matchesAllWeightGroupBounds,
  scoreWeightGroup,
} from "../src/trade/weight_group_bounds.js";

interface TestModInput {
  readonly hash: string;
  readonly domain?: string | undefined;
  readonly option?: string | number | undefined;
  readonly description: string;
}

function makeStructuredEntry(params: {
  readonly id: string;
  readonly account?: string | undefined;
  readonly priceAmount?: number | undefined;
  readonly explicitMods?: readonly TestModInput[];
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
    },
  };
}

function entryMatchesServerCountGroup(
  entry: Record<string, unknown>,
  group: Trade2StatGroup,
): boolean {
  if (group.type !== "count") {
    return true;
  }
  const row = compactTradeListing(entry);
  if (row === null) {
    return false;
  }
  const minHits = group.value?.min ?? 1;
  let hits = 0;
  for (const filter of group.filters) {
    const key =
      filter.value?.option !== undefined && !filter.id.includes("|")
        ? `${filter.id}|${String(filter.value.option)}`
        : filter.id;
    if (Object.hasOwn(row.statValuesById, key)) {
      hits += 1;
    }
  }
  return hits >= minHits;
}

function makeServerEvaluatingGuestClient(entries: readonly Record<string, unknown>[]) {
  return createTrade2Client({
    authProvider: createTrade2AuthProvider({ env: {}, secretsPath: null }),
    rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
    httpClient: createNetHttpClient({
      offline: false,
      transport: async (req) => {
        if (req.method === "POST") {
          const bodyText =
            typeof req.body === "string"
              ? req.body
              : req.body instanceof Uint8Array
                ? Buffer.from(req.body).toString("utf8")
                : "{}";
          const parsed: unknown = JSON.parse(bodyText);
          const rawStats =
            typeof parsed === "object" &&
            parsed !== null &&
            "query" in parsed &&
            typeof parsed.query === "object" &&
            parsed.query !== null &&
            "stats" in parsed.query &&
            Array.isArray(parsed.query.stats)
              ? parsed.query.stats
              : [];
          const stats: Trade2StatGroup[] = [];
          for (const candidate of rawStats) {
            const parsedGroup = Trade2StatGroupSchema.safeParse(candidate);
            if (parsedGroup.success) {
              stats.push(parsedGroup.data);
            }
          }
          const matched = entries.filter((entry) =>
            stats.every((grp) => entryMatchesServerCountGroup(entry, grp)),
          );
          return {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify({
                id: "q_guest_eval",
                total: matched.length,
                result: matched.map((e) => e.id),
              }),
            ),
          };
        }
        const url = new URL(req.url);
        const idsSegment = url.pathname.split("/").pop() ?? "";
        const requestedIds = new Set(idsSegment.split(",").filter((s) => s.length > 0));
        const fetched = entries.filter((e) => typeof e.id === "string" && requestedIds.has(e.id));
        return {
          status: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ result: fetched })),
        };
      },
    }),
  });
}

describe("Trade2 guest weight-group semantics", () => {
  it("keeps single-hit listings eligible server-side when a positive-min group pairs with a cap group", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 10 },
            filters: [
              { id: "explicit.stat_1", value: { weight: 1 } },
              { id: "explicit.stat_2", value: { weight: 1 } },
            ],
          },
          {
            type: "weight",
            value: { max: 10 },
            filters: [{ id: "explicit.stat_3", value: { weight: 1 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const plan = prepareDualModeQuery(queryBody, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    const guestCount = plan.liveQuery?.query.stats?.find((g) => g.type === "count");
    assert.ok(guestCount);
    assert.equal(guestCount.value?.min, 1);
    assert.deepEqual(
      guestCount.filters.map((f) => f.id),
      ["explicit.stat_1", "explicit.stat_2"],
    );

    const entries = [
      // Satisfies both groups via A=10 alone (no B) and C=1 <= 10 -> MUST NOT be dropped server-side
      makeStructuredEntry({
        id: "valid_single_hit",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+10 to Strength" },
          { hash: "stat.explicit.stat_3", description: "+1 to Dexterity" },
        ],
      }),
      // Matches server count via A=10, but violates local cap C=15 > 10 -> rejected locally
      makeStructuredEntry({
        id: "cap_exceeded",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+10 to Strength" },
          { hash: "stat.explicit.stat_3", description: "+15 to Dexterity" },
        ],
      }),
    ];

    const client = makeServerEvaluatingGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.equal(result.rawFetchedCount, 2);
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "valid_single_hit", score: 10 }],
    );
  });

  it("classifies negative-weight min<=0 groups separately from caps and preserves zero-positive-stat listings", async () => {
    const negLowerBoundGroup: Trade2StatGroup = {
      type: "weight",
      value: { min: -5, max: 10 },
      filters: [
        { id: "explicit.stat_1", value: { weight: 2 } },
        { id: "explicit.stat_2", value: { weight: -1 } },
      ],
    };
    const pureCapGroup: Trade2StatGroup = {
      type: "weight",
      value: { max: 10 },
      filters: [{ id: "explicit.stat_3", value: { weight: 1 } }],
    };
    const vacuousCapGroup: Trade2StatGroup = {
      type: "weight",
      value: { min: 0, max: 10 },
      filters: [{ id: "explicit.stat_3", value: { weight: 1 } }],
    };

    assert.equal(classifyWeightGroupForGuest(negLowerBoundGroup), "negative_weight_lower_bound");
    assert.equal(classifyWeightGroupForGuest(pureCapGroup), "upper_bound_only");
    assert.equal(classifyWeightGroupForGuest(vacuousCapGroup), "upper_bound_only");

    const queryBody: Trade2QueryBody = {
      query: { status: { option: "securable" }, stats: [negLowerBoundGroup] },
    };
    const plan = prepareDualModeQuery(queryBody, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    // Score 0 (and B=3 -> score -3) satisfies [-5, 10], so no positive-stat server count may be forced.
    assert.equal(
      (plan.liveQuery?.query.stats ?? []).some((g) => g.type === "count"),
      false,
    );

    const entries = [
      // No positive stat A, only B=3 -> score -3 in [-5, 10] -> PASS
      makeStructuredEntry({
        id: "valid_no_pos_stat",
        explicitMods: [{ hash: "stat.explicit.stat_2", description: "+3 to Penalty Stat" }],
      }),
      // A=5, B=2 -> score 8 in [-5, 10] -> PASS
      makeStructuredEntry({
        id: "valid_compensated",
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "+5 to Good Stat" },
          { hash: "stat.explicit.stat_2", description: "+2 to Penalty Stat" },
        ],
      }),
      // B=8 -> score -8 < -5 -> FAIL lower bound
      makeStructuredEntry({
        id: "fail_neg_min",
        explicitMods: [{ hash: "stat.explicit.stat_2", description: "+8 to Penalty Stat" }],
      }),
      // A=6 -> score 12 > 10 -> FAIL upper bound
      makeStructuredEntry({
        id: "fail_pos_max",
        explicitMods: [{ hash: "stat.explicit.stat_1", description: "+6 to Good Stat" }],
      }),
    ];

    const client = makeServerEvaluatingGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.equal(result.rawFetchedCount, 4);
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [
        { id: "valid_compensated", score: 8 },
        { id: "valid_no_pos_stat", score: -3 },
      ],
    );
  });

  it("prevents high-weight groups from starving smaller positive-min groups out of Guest L1 top-K", () => {
    const heavyPositiveMin: Trade2StatGroup = {
      type: "weight",
      value: { min: 100 },
      filters: Array.from({ length: 7 }, (_, i) => ({
        id: `explicit.stat_${100 + i}`,
        value: { weight: 100 - i },
      })),
    };
    const smallPositiveMin: Trade2StatGroup = {
      type: "weight",
      value: { min: 20 },
      filters: [
        { id: "explicit.stat_201", value: { weight: 1 } },
        { id: "explicit.stat_202", value: { weight: 0.5 } },
      ],
    };

    const twoPositivePlan = prepareDualModeQuery(
      {
        query: { status: { option: "securable" }, stats: [heavyPositiveMin, smallPositiveMin] },
      },
      { realm: "intl", league: "Standard", authTier: "guest" },
    );
    const twoPosCount = twoPositivePlan.liveQuery?.query.stats?.find((g) => g.type === "count");
    assert.ok(twoPosCount);
    assert.equal(twoPosCount.value?.min, 1);
    const twoPosIds = twoPosCount.filters.map((f) => f.id);
    assert.equal(twoPosIds.length, 6);
    assert.ok(twoPosIds.includes("explicit.stat_201"));
    assert.ok(twoPosIds.includes("explicit.stat_202"));

    // Unbounded high-weight group must also yield priority to a mandatory positive-min group.
    const heavyUnbounded: Trade2StatGroup = {
      type: "weight",
      filters: Array.from({ length: 7 }, (_, i) => ({
        id: `explicit.stat_${300 + i}`,
        value: { weight: 500 - i },
      })),
    };
    const mixedPlan = prepareDualModeQuery(
      {
        query: { status: { option: "securable" }, stats: [heavyUnbounded, smallPositiveMin] },
      },
      { realm: "intl", league: "Standard", authTier: "guest" },
    );
    const mixedCount = mixedPlan.liveQuery?.query.stats?.find((g) => g.type === "count");
    assert.ok(mixedCount);
    const mixedIds = mixedCount.filters.map((f) => f.id);
    assert.equal(mixedIds.length, 6);
    assert.deepEqual(mixedIds.slice(0, 2), ["explicit.stat_201", "explicit.stat_202"]);
  });

  it("preserves value.option identity without cross-crediting and warns on bare un-optioned rolls", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 10 },
            filters: [{ id: "explicit.stat_500", value: { weight: 2, option: 101 } }],
          },
          {
            type: "weight",
            value: { min: 10 },
            filters: [{ id: "explicit.stat_500", value: { weight: 2, option: 202 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    };

    const specs = extractWeightGroupSpecs(queryBody);
    const [g0, g1] = specs;
    assert.ok(g0);
    assert.ok(g1);
    assert.equal(specs.length, 2);
    assert.equal(g0.filters[0]?.option, 101);
    assert.equal(g1.filters[0]?.option, 202);

    // Listing matches ONLY option 101 -> group 0 scores 20, group 1 MUST score 0 (no cross-credit).
    const onlyOpt101 = compactTradeListing(
      makeStructuredEntry({
        id: "only_opt_101",
        explicitMods: [
          { hash: "stat.explicit.stat_500", option: 101, description: "+10 to Optioned Stat" },
        ],
      }),
    );
    assert.ok(onlyOpt101);
    assert.equal(scoreWeightGroup(onlyOpt101.statValuesById, g0), 20);
    assert.equal(scoreWeightGroup(onlyOpt101.statValuesById, g1), 0);
    assert.equal(matchesAllWeightGroupBounds(onlyOpt101.statValuesById, specs), false);

    // Listing with both options (one fractured with option field, one compound hash) passes both.
    const bothOptsEntry = makeStructuredEntry({
      id: "both_opts",
      explicitMods: [
        {
          hash: "stat.fractured.stat_500",
          domain: "fractured",
          option: 101,
          description: "+10 to Optioned Stat",
        },
        { hash: "stat.explicit.stat_500|202", description: "+8 to Optioned Stat" },
      ],
    });
    const bothOpts = compactTradeListing(bothOptsEntry);
    assert.ok(bothOpts);
    assert.equal(scoreWeightGroup(bothOpts.statValuesById, g0), 20);
    assert.equal(scoreWeightGroup(bothOpts.statValuesById, g1), 16);
    assert.equal(matchesAllWeightGroupBounds(bothOpts.statValuesById, specs), true);

    // Bare un-optioned roll must NEVER be credited to either optioned group and triggers warning.
    const bareEntry = makeStructuredEntry({
      id: "bare_unverified",
      explicitMods: [{ hash: "stat.explicit.stat_500", description: "+10 to Optioned Stat" }],
    });
    const bareRow = compactTradeListing(bareEntry);
    assert.ok(bareRow);
    assert.equal(scoreWeightGroup(bareRow.statValuesById, g0), 0);
    assert.equal(scoreWeightGroup(bareRow.statValuesById, g1), 0);

    const client = createTrade2Client({
      authProvider: createTrade2AuthProvider({ env: {}, secretsPath: null }),
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
      httpClient: createNetHttpClient({
        offline: false,
        transport: async (req) => {
          const allEntries = [
            makeStructuredEntry({
              id: "only_opt_101",
              explicitMods: [
                {
                  hash: "stat.explicit.stat_500",
                  option: 101,
                  description: "+10 to Optioned Stat",
                },
              ],
            }),
            bothOptsEntry,
            bareEntry,
          ];
          const body =
            req.method === "POST"
              ? { id: "q_opt", total: allEntries.length, result: allEntries.map((e) => e.id) }
              : { result: allEntries };
          return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) };
        },
      }),
    });

    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.equal(result.rawFetchedCount, 3);
    assert.deepEqual(
      result.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "both_opts", score: 20 }],
    );
    assert.ok(
      result.warnings.some((w) => w.includes("explicit.stat_500") && w.includes("value.option")),
    );
  });

  it("sorts and deduplicates same-account listings by unrounded scores before rounding localScore", async () => {
    const ascQuery: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 1 },
            filters: [{ id: "explicit.stat_1", value: { weight: 0.0001 } }],
          },
        ],
      },
      sort: { "statgroup.0": "asc" },
    };

    const highEntry = makeStructuredEntry({
      id: "score_1_0004",
      account: "same_seller",
      explicitMods: [{ hash: "stat.explicit.stat_1", description: "+10004 to Rating" }],
    });
    const lowEntry = makeStructuredEntry({
      id: "score_1_0001",
      account: "same_seller",
      explicitMods: [{ hash: "stat.explicit.stat_1", description: "+10001 to Rating" }],
    });
    // Unrounded score = 1.0004 (rounds to 1.000) arrives FIRST; 1.0001 arrives SECOND.
    const entriesAsc = [highEntry, lowEntry];

    const ascClient = makeServerEvaluatingGuestClient(entriesAsc);
    const ascRes = await ascClient.search({
      realm: "intl",
      league: "Standard",
      queryBody: ascQuery,
    });
    assert.deepEqual(
      ascRes.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "score_1_0001", score: 1 }],
    );

    const descQuery: Trade2QueryBody = { ...ascQuery, sort: { "statgroup.0": "desc" } };
    const entriesDesc = [lowEntry, highEntry];
    const descClient = makeServerEvaluatingGuestClient(entriesDesc);
    const descRes = await descClient.search({
      realm: "intl",
      league: "Standard",
      queryBody: descQuery,
    });
    assert.deepEqual(
      descRes.listings.map((r) => ({ id: r.id, score: r.localScore })),
      [{ id: "score_1_0004", score: 1 }],
    );

    // Direct helper check on rerankListingsByWeightGroups and rerankListingsLocally
    const rows = entriesAsc
      .map((e) => compactTradeListing(e))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const [highRow, lowRow] = rows;
    assert.ok(highRow);
    assert.ok(lowRow);
    const specs = extractWeightGroupSpecs(ascQuery);
    const rerankedAsc = rerankListingsByWeightGroups(rows, specs, {
      sortGroupIndex: 0,
      sortDirection: "asc",
    });
    assert.deepEqual(
      rerankedAsc.rows.map((r) => ({ id: r.id, score: r.localScore })),
      [
        { id: "score_1_0001", score: 1 },
        { id: "score_1_0004", score: 1 },
      ],
    );
    const rerankedLocal = rerankListingsLocally([lowRow, highRow], { "explicit.stat_1": 0.0001 });
    assert.deepEqual(
      rerankedLocal.map((r) => ({ id: r.id, score: r.localScore })),
      [
        { id: "score_1_0004", score: 1 },
        { id: "score_1_0001", score: 1 },
      ],
    );
  });

  it("preserves rawFetchedCount as pre-filter compact count even when all fetched listings fail weight bounds", async () => {
    const queryBody: Trade2QueryBody = {
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            value: { min: 500 },
            filters: [{ id: "explicit.stat_1", value: { weight: 1 } }],
          },
        ],
      },
    };

    const entries = [
      makeStructuredEntry({
        id: "too_low_1",
        explicitMods: [{ hash: "stat.explicit.stat_1", description: "+10 to Life" }],
      }),
      makeStructuredEntry({
        id: "too_low_2",
        explicitMods: [{ hash: "stat.explicit.stat_1", description: "+20 to Life" }],
      }),
      makeStructuredEntry({
        id: "too_low_3",
        explicitMods: [{ hash: "stat.explicit.stat_1", description: "+30 to Life" }],
      }),
    ];

    const client = makeServerEvaluatingGuestClient(entries);
    const result = await client.search({ realm: "intl", league: "Standard", queryBody });
    assert.equal(result.rawFetchedCount, 3);
    assert.equal(result.listings.length, 0);
    assert.equal(result.distinctAccounts, 0);
    assert.ok(
      result.warnings.some((w) =>
        w.includes("Filtered 3 guest listing(s) failing weighted stat-group min/max bounds."),
      ),
    );
  });
});
