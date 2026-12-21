// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  fetchPoeNinjaUniquePrices,
  parsePoeNinjaUniqueOverviewPayload,
} from "../src/prices/unique_prices.js";
import { decodeTrade2Shortlink } from "../src/trade/securable.js";
import {
  buildAppraiseReport,
  buildShoppingList,
  extractCleanUniqueName,
} from "../src/trade/shopping_list.js";
import { stripConsumablesFromItemRaw } from "../src/trade/strip_consumables.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("PoE2 7-Fix Suite (P1-2 Trade)", () => {
  it("P1-2: extracts clean unique title, strips consumables with quality/anoint/runes, and parses poe.ninja L0 unique prices", async () => {
    assert.equal(
      extractCleanUniqueName({
        name: "Hoghunt, Runemastered Felled Greatclub",
        baseType: "Runemastered Felled Greatclub",
        rarity: "Unique",
      }),
      "Hoghunt",
    );
    assert.equal(
      extractCleanUniqueName({
        name: "Hoghunt, Runemastered Felled Greatclub",
        title: "Hoghunt",
        baseType: "Runemastered Felled Greatclub",
        rarity: "Unique",
      }),
      "Hoghunt",
    );

    const shopping = buildShoppingList({
      realm: "intl",
      league: "Runes of Aldur",
      gradients: {},
      buildContext: {},
      priceBook: {
        league: "Runes of Aldur",
        divineRateEx: 500,
        chaosRateEx: 10,
        pricesByKey: {
          exalted_orb: 1,
          artificers_orb: 0.5,
          blacksmiths_whetstone: 0.5,
          distilled_ire: 2,
          distilled_greed: 4,
          fox_idol: 35,
        },
        quotesByKey: {},
        sourceSummary: "ggg_cx_api",
        stale: false,
        hoursAggregated: [1_700_000_000],
        warnings: [],
      },
      instillRecipes: new Map([["pure power", ["Distilled Ire", "Ire", "Greed"]]]),
      items: [
        {
          slot: "Weapon 1",
          name: "Hoghunt, Runemastered Felled Greatclub",
          baseType: "Runemastered Felled Greatclub",
          rarity: "Unique",
          rawText: [
            "Rarity: UNIQUE",
            "Hoghunt",
            "Runemastered Felled Greatclub",
            "Quality: +20%",
            "Sockets: S S",
            "Rune: Fox Idol",
            "{rune}Bonded: +5% to Quality of all Skills",
            "Physical Damage: 120-220",
          ].join("\n"),
        },
        {
          slot: "Amulet",
          name: "Fury of the King, Gold Amulet",
          baseType: "Gold Amulet",
          rarity: "Unique",
          rawText: [
            "Rarity: UNIQUE",
            "Fury of the King",
            "Gold Amulet",
            "{enchant}Allocates Pure Power",
          ].join("\n"),
        },
      ],
    });

    assert.equal(shopping.searchApiCalls, 0);
    const w1 = shopping.items.find((i) => i.slot === "Weapon 1");
    assert.ok(w1 !== undefined);
    assert.equal(w1.name, "Hoghunt");
    assert.equal(w1.queryPayload.query.name, "Hoghunt");
    assert.equal(w1.queryPayload.query.type, "Runemastered Felled Greatclub");
    const decoded = decodeTrade2Shortlink(w1.tradeUrl);
    assert.equal(decoded.query.name, "Hoghunt");
    assert.equal(decoded.query.type, "Runemastered Felled Greatclub");
    assert.equal(decoded.query.status.option, "securable");
    assert.deepEqual(w1.strippedRunes, ["Fox Idol"]);
    assert.ok(shopping.consumables.some((c) => c.name === "Distilled Ire" && c.quantity === 2));
    assert.ok(!shopping.consumables.some((c) => c.name.includes("Distilled Distilled")));
  });

  it("P1-2b: parses poe.ninja L0 unique prices, populates appraise totals/notes, and extracts quality currency", async () => {
    // Verify poe.ninja unique overview parser + loopback disk cache (0 searchApiCalls)
    const parsedMap = parsePoeNinjaUniqueOverviewPayload({
      core: { primary: "divine", rates: { exalted: 500, chaos: 8 } },
      lines: [
        {
          name: "Hoghunt",
          baseType: "Runemastered Felled Greatclub",
          primaryValue: 0.04,
          listingCount: 40,
          corrupted: false,
        },
        {
          name: "Hoghunt",
          baseType: "Felled Greatclub",
          primaryValue: 0.002,
          listingCount: 5000,
          corrupted: false,
        },
      ],
    });
    assert.equal(parsedMap.get("hoghunt|runemastered felled greatclub"), 20);
    assert.equal(parsedMap.get("hoghunt|felled greatclub"), 1);

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          core: { primary: "divine", rates: { exalted: 500 } },
          lines: [
            {
              name: "Hoghunt",
              baseType: "Runemastered Felled Greatclub",
              primaryValue: 0.04,
              listingCount: 40,
              corrupted: false,
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    const tmp = makeTempDir("pob2-ninja-uniq-");
    try {
      const prices = await fetchPoeNinjaUniquePrices({
        league: "Runes of Aldur",
        categories: ["UniqueWeapons"],
        baseUrl: `http://127.0.0.1:${addr.port}/overview`,
        client: createNetHttpClient({ cacheDir: tmp }),
      });
      assert.equal(prices.get("hoghunt|runemastered felled greatclub"), 20);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const appraise = buildAppraiseReport({
      realm: "intl",
      league: "Runes of Aldur",
      gradients: {},
      buildContext: {},
      priceBook: {
        league: "Runes of Aldur",
        divineRateEx: 500,
        chaosRateEx: 10,
        pricesByKey: {
          exalted_orb: 1,
          artificers_orb: 0.5,
          blacksmiths_whetstone: 0.5,
          fox_idol: 35,
        },
        quotesByKey: {},
        sourceSummary: "ggg_cx_api",
        stale: false,
        hoursAggregated: [1_700_000_000],
        warnings: [],
      },
      items: [
        {
          slot: "Weapon 1",
          name: "Hoghunt, Runemastered Felled Greatclub",
          baseType: "Runemastered Felled Greatclub",
          rarity: "Unique",
          cachedPriceEx: 20,
          cachedPriceSource: "poe_ninja_l0",
          rawText:
            "Rarity: UNIQUE\nHoghunt\nRunemastered Felled Greatclub\nQuality: +20%\nSockets: S S\nRune: Fox Idol\nPhysical Damage: 120-220",
        },
        {
          slot: "Amulet",
          name: "Fury of the King",
          baseType: "Gold Amulet",
          rarity: "Unique",
          rawText: "Rarity: UNIQUE\nFury of the King\nGold Amulet",
        },
      ],
    });
    assert.equal(appraise.searchApiCalls, 0);
    assert.ok(appraise.consumablesTotalEx > 0);
    assert.equal(appraise.uniquesKnownTotalEx, 20);
    assert.equal(appraise.pricedUniqueSlots.length, 1);
    assert.equal(appraise.unpricedUniqueSlots.length, 1);
    assert.ok(appraise.uniquePricingNote.includes("GGG CDN CX"));

    const strippedCheck = stripConsumablesFromItemRaw(
      "Rarity: RARE\nTest\nExpert Plate\nQuality: +20%\nSockets: S-S\nArmour: 400",
      { slot: "Body Armour" },
    );
    assert.equal(strippedCheck.artificerSocketCount, 2);
    assert.equal(strippedCheck.qualityCurrencyKind, "armourers_scrap");
    assert.equal(strippedCheck.qualityCurrencyCount, 20);
  });
});
