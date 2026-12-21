// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  buildItemPricerQuery,
  buildShoppingList,
  isImpossibleNonUniqueVerisiumListing,
} from "../src/pure.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { recommendForSlot } from "../src/trade/live/single_pricer.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";

describe("@pob4agents/market Verisium unique-only base guardrails", () => {
  it("blocks non-unique pricer queries on Class-A bases while allowing Class-B rare bases", () => {
    for (const baseName of [
      "Runemastered Wooden Club",
      "Runeforged Wooden Club",
      "Runeforged Slim Mace",
    ]) {
      assert.throws(
        () =>
          buildItemPricerQuery({
            baseName,
            ilvl: 82,
            fracturedOnly: false,
            rarityOption: "normal",
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `normal base query must reject ${baseName}`,
      );
      assert.throws(
        () =>
          buildItemPricerQuery({
            baseName,
            ilvl: 82,
            fracturedOnly: false,
            rarityOption: "nonunique",
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `nonunique query must reject ${baseName}`,
      );
    }

    const okSteelmail = buildItemPricerQuery({
      baseName: "Runeforged Steelmail Gauntlets",
      ilvl: 82,
      fracturedOnly: false,
      rarityOption: "normal",
    });
    assert.equal(okSteelmail.query.status.option, "securable");
    assert.equal(okSteelmail.query.type, "Runeforged Steelmail Gauntlets");

    const okGrasping = buildItemPricerQuery({
      baseName: "Runemastered Grasping Mail",
      ilvl: 82,
      fracturedOnly: false,
      rarityOption: "nonunique",
    });
    assert.equal(okGrasping.query.status.option, "securable");
  });

  it("filters impossible non-unique Class-A listings in recommendForSlot while keeping legal Unique and Class-B Rare listings", async () => {
    assert.equal(
      isImpossibleNonUniqueVerisiumListing({
        baseType: "Runemastered Wooden Club",
        rarity: "Rare",
      }),
      true,
    );
    assert.equal(
      isImpossibleNonUniqueVerisiumListing({
        baseType: "Runemastered Wooden Club",
        rarity: "Unique",
      }),
      false,
    );
    assert.equal(
      isImpossibleNonUniqueVerisiumListing({
        baseType: "Runeforged Steelmail Gauntlets",
        rarity: "Rare",
      }),
      false,
    );

    const mockHttpClient = createNetHttpClient({
      transport: async (spec) => {
        if (spec.url.includes("/search/")) {
          return {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify({
                id: "q_verisium",
                result: ["id_bad_rare", "id_legal_unique", "id_legal_b_rare"],
                total: 3,
              }),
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
                  id: "id_bad_rare",
                  listing: {
                    account: { name: "acc1" },
                    price: { amount: 10, currency: "exalted" },
                  },
                  item: {
                    name: "Bogus Hammer",
                    baseType: "Runemastered Wooden Club",
                    rarity: "Rare",
                    explicitMods: ["100% increased Physical Damage"],
                  },
                },
                {
                  id: "id_legal_unique",
                  listing: {
                    account: { name: "acc2" },
                    price: { amount: 25, currency: "exalted" },
                  },
                  item: {
                    name: "Brynhand's Mark",
                    baseType: "Runemastered Wooden Club",
                    rarity: "Unique",
                    explicitMods: ["Causes 40% increased Stun Buildup"],
                  },
                },
                {
                  id: "id_legal_b_rare",
                  listing: {
                    account: { name: "acc3" },
                    price: { amount: 15, currency: "exalted" },
                  },
                  item: {
                    name: "Gale Grip",
                    baseType: "Runeforged Steelmail Gauntlets",
                    rarity: "Rare",
                    explicitMods: ["+70 to maximum Life"],
                  },
                },
              ],
            }),
            "utf8",
          ),
        };
      },
    });

    const client = createTrade2Client({
      httpClient: mockHttpClient,
      sleepMs: async () => {},
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
    });

    const res = await recommendForSlot({
      slot: "Weapon 1",
      realm: "intl",
      league: "Standard",
      queryBody: {
        query: { status: { option: "securable" }, stats: [] },
        sort: { price: "asc" },
      },
      client,
      evaluateItems: async (items) =>
        items.map((it) => ({
          id: it.id,
          valid: true,
          reason: "ok",
          scoreDelta: 0.25,
          dpsPct: 12,
          ehpPct: 0,
        })),
    });

    assert.equal(res.results.length, 2);
    assert.deepEqual(res.results.map((r) => r.id).sort(), ["id_legal_b_rare", "id_legal_unique"]);
    assert.ok(res.warnings.some((w) => w.includes("Runemastered Wooden Club")));
  });

  it("warns in buildShoppingList only for non-Unique items on Class-A bases", () => {
    const res = buildShoppingList({
      realm: "intl",
      league: "Standard",
      gradients: {},
      buildContext: { isAttack: true },
      items: [
        {
          slot: "Weapon 1",
          name: "Dread Crusher",
          baseType: "Runemastered Wooden Club",
          rarity: "Rare",
          rawText: "Rarity: RARE\nDread Crusher\nRunemastered Wooden Club",
        },
        {
          slot: "Weapon 2",
          name: "Brynhand's Mark",
          baseType: "Runemastered Wooden Club",
          rarity: "Unique",
          rawText: "Rarity: UNIQUE\nBrynhand's Mark\nRunemastered Wooden Club",
        },
        {
          slot: "Gloves",
          name: "Gale Grip",
          baseType: "Runeforged Steelmail Gauntlets",
          rarity: "Rare",
          rawText: "Rarity: RARE\nGale Grip\nRuneforged Steelmail Gauntlets",
        },
      ],
    });

    const uniqueOnlyWarnings = res.warnings.filter((w) => w.includes("暗金专属底材告警"));
    assert.equal(uniqueOnlyWarnings.length, 1);
    assert.ok(uniqueOnlyWarnings[0]?.includes("Weapon 1"));
  });
});
