// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import {
  compactTradeListing,
  rerankListingsLocally,
} from "../src/trade/live/listings_valuation.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";

function values(item: Record<string, unknown>) {
  const row = compactTradeListing({ item });
  assert.ok(row);
  return row.statValuesById;
}

describe("structured Trade2 rolls", () => {
  it("reads rolled values and preserves the domain inside explicitMods", () => {
    const item = {
      explicitMods: [
        {
          hash: "stat.explicit.stat_1",
          domain: "explicit",
          description: "113% increased [Physical] Damage",
          mods: [{ magnitudes: [{ min: "110", max: "134" }] }],
        },
        { hash: "explicit.stat_2", description: "+3 to Level of all [Projectile] Skills" },
        {
          hash: "stat.desecrated.stat_3",
          domain: "desecrated",
          description: "-2.5% to [Cold|Cold Resistance]",
        },
        { hash: "stat_4", domain: "crafted", description: "+8 to maximum Life" },
      ],
      implicitMods: [{ hash: "stat.implicit.stat_1", description: "7% increased Damage" }],
    };
    assert.deepEqual(values(item), {
      "explicit.stat_1": 113,
      "explicit.stat_2": 3,
      "desecrated.stat_3": -2.5,
      "crafted.stat_4": 8,
      "implicit.stat_1": 7,
    });
  });

  it("prefers the observed roll per stat and keeps legacy extended-only values", () => {
    const extended = {
      hashes: {
        explicit: [
          ["explicit.stat_1", [0]],
          ["explicit.stat_2", [1]],
        ],
      },
      mods: {
        explicit: [
          { magnitudes: [{ min: 110, max: 134 }] },
          { magnitudes: [{ min: "6", max: "8" }] },
        ],
      },
    };
    assert.deepEqual(values({ extended }), { "explicit.stat_1": 122, "explicit.stat_2": 7 });
    assert.deepEqual(
      values({
        extended,
        explicitMods: [{ hash: "stat.explicit.stat_1", description: "113% increased Damage" }],
      }),
      { "explicit.stat_1": 113, "explicit.stat_2": 7 },
    );
    assert.deepEqual(
      values({
        extended,
        explicitMods: [{ hash: "explicit.stat_1", description: "Gain 2 Life every 3 seconds" }],
      }),
      { "explicit.stat_2": 7 },
    );
  });

  it("removes the fractured echo once and retains distinct and repeated rolls", () => {
    const life = { hash: "stat.explicit.stat_1", description: "+12 to maximum Life" };
    assert.deepEqual(
      values({
        explicitMods: [
          { ...life, hash: "stat.fractured.stat_1", domain: "fractured" },
          life,
          life,
          { ...life, description: "+5 to maximum Life" },
        ],
      }),
      { "fractured.stat_1": 12, "explicit.stat_1": 17 },
    );
    assert.deepEqual(
      values({
        fracturedMods: [{ ...life, hash: "stat.fractured.stat_1" }],
        explicitMods: [life, life],
      }),
      { "fractured.stat_1": 12, "explicit.stat_1": 12 },
    );
  });

  it("drops an extended echo even when its midpoint differs from the fractured roll", () => {
    const tier = [{ magnitudes: [{ min: 110, max: 134 }] }];
    assert.deepEqual(
      values({
        explicitMods: [{ hash: "stat.fractured.stat_1", description: "113% increased Damage" }],
        extended: {
          hashes: { fractured: [["fractured.stat_1", [0]]], explicit: [["explicit.stat_1", [0]]] },
          mods: { fractured: tier, explicit: tier },
        },
      }),
      { "fractured.stat_1": 113 },
    );
  });

  it("scores explicit variants once and keeps domain-specific weights distinct", () => {
    const row = compactTradeListing({
      item: {
        explicitMods: [
          { hash: "stat.fractured.stat_1", description: "+12 to maximum Life" },
          { hash: "stat.explicit.stat_1", description: "+12 to maximum Life" },
          { hash: "stat.crafted.stat_1", description: "+6 to maximum Life" },
          { hash: "stat.desecrated.stat_1", description: "+3 to maximum Life" },
        ],
        implicitMods: [{ hash: "stat.implicit.stat_1", description: "+7 to maximum Life" }],
      },
    });
    assert.ok(row);
    const weights = { "explicit.stat_1": 2 };
    assert.equal(rerankListingsLocally([row], weights)[0]?.localScore, 42);
    assert.equal(
      rerankListingsLocally([row], { ...weights, "fractured.stat_1": 3 })[0]?.localScore,
      54,
    );
  });

  it("accepts a fixed magnitude with no number in the text but never guesses a tier roll", () => {
    const fixed = {
      hash: "stat.implicit.stat_1",
      description: "Skills fire an additional Projectile",
      mods: [{ magnitudes: [{ min: "1", max: "1" }] }],
    };
    const ranged = { ...fixed, mods: [{ magnitudes: [{ min: "1", max: "3" }] }] };
    assert.deepEqual(values({ implicitMods: [fixed] }), { "implicit.stat_1": 1 });
    assert.deepEqual(values({ implicitMods: [ranged] }), {});
  });

  it("averages the two rolled damage endpoints and leaves ambiguous modifiers unscored", () => {
    assert.deepEqual(
      values({
        explicitMods: [
          { hash: "stat.explicit.stat_1", description: "Adds 5 to 12 [Fire|Fire] Damage" },
          { hash: "stat.explicit.stat_2", description: "10% chance to gain 3 Life" },
          { hash: "stat.explicit.stat_3", description: "Adds 12 to 5 Cold Damage" },
          { hash: "stat.explicit.stat_4", description: "Has no numeric roll" },
          { hash: "stat.explicit.stat_5", description: "Adds 2 to 6 Fire Damage for 4 seconds" },
          { hash: "stat.rune.stat_6", domain: "implicit", description: "+4 to Dexterity" },
          { hash: "statgroup.0", description: "Sum: 900" },
          { description: "+12 to maximum Life" },
          "+7 to Strength",
          null,
        ],
      }),
      { "explicit.stat_1": 8.5 },
    );
  });

  it("ranks guest count results by their rolls even when a stale single-group Sum is present", async () => {
    const rows = [2, 8].map((n) => ({
      id: String(n),
      item: {
        explicitMods: [{ hash: "stat.explicit.stat_1", description: `+${n} to maximum Life` }],
        pseudoMods: [{ hash: "statgroup.0", domain: "pseudo", description: `Sum: ${10 - n}` }],
      },
    }));
    const client = createTrade2Client({
      authProvider: createTrade2AuthProvider({ env: {}, secretsPath: null }),
      httpClient: createNetHttpClient({
        offline: false,
        transport: async (req) => {
          const body =
            req.method === "POST"
              ? { id: "abcd", total: rows.length, result: rows.map((row) => row.id) }
              : { result: rows };
          return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) };
        },
      }),
    });
    const result = await client.search({
      realm: "intl",
      league: "Standard",
      queryBody: {
        query: {
          status: { option: "securable" },
          stats: [{ type: "weight", filters: [{ id: "explicit.stat_1", value: { weight: 3 } }] }],
        },
      },
    });
    assert.equal(result.queryPayload.query.stats?.[0]?.type, "count");
    assert.deepEqual(
      result.listings.map((row) => row.localScore),
      [24, 6],
    );
  });
});
