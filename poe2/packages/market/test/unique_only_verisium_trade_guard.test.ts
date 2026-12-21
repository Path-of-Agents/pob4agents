// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  buildItemPricerQuery,
  buildShoppingList,
  parseItemTextToSecurableQuery,
} from "../src/pure.js";
import { createCatalogMagicBaseResolver } from "../src/trade/item_localize_loader.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { priceSingleItem, recommendForSlot } from "../src/trade/live/single_pricer.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import { isImpossibleNonUniqueVerisiumListing } from "../src/trade/query_builders.js";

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

  it("blocks non-Unique Class-A clipboard text in parseItemTextToSecurableQuery and issues zero requests in priceSingleItem", async () => {
    const resolveMagicBase = createCatalogMagicBaseResolver();

    for (const raw of [
      "Item Class: One Hand Maces\nRarity: Rare\nGale Song\nRunemastered Wooden Club\n--------",
      "Rarity: Normal\nRuneforged Slim Mace\n--------",
      "Rarity: Magic\nRunemastered Wooden Club of the Fox\n--------",
      "Rarity: Magic\nFlaming Runemastered Wooden Club of the Fox\n--------",
      "Rarity: Magic\nFlaming Runeforged Wooden Club of the Fox\n--------",
      "Rarity: Magic\nFlaming Runeforged Fists of Stone\n--------",
      "稀有度: 稀有\n测试锤\n符文师匠木棒\n--------",
      "稀有度: 魔法\n烈焰的 符文师匠木棒\n--------",
      "稀有度: 魔法\n烈焰的 符文师匠饰装大衣\n--------",
      "Rarity: Magic\n烈焰的 符煉吸血長劍\n--------",
    ]) {
      assert.throws(
        () => parseItemTextToSecurableQuery(raw),
        (err: unknown) => err instanceof AppError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `pure parseItemTextToSecurableQuery must reject non-unique Class-A item: ${raw}`,
      );
      assert.throws(
        () => parseItemTextToSecurableQuery(raw, { resolveMagicBase }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `catalog-backed parseItemTextToSecurableQuery must reject non-unique Class-A item: ${raw}`,
      );
    }

    const qUnique = parseItemTextToSecurableQuery(
      "Rarity: Unique\nBrynhand's Mark\nRunemastered Wooden Club\n--------",
    );
    assert.equal(qUnique.query.name, "Brynhand's Mark");
    assert.equal(qUnique.query.type, "Runemastered Wooden Club");

    const qClassB = parseItemTextToSecurableQuery(
      "Rarity: Rare\nGale Grip\nRuneforged Steelmail Gauntlets\n--------",
    );
    assert.equal(qClassB.query.type, "Runeforged Steelmail Gauntlets");

    const qMagicGrasping = parseItemTextToSecurableQuery(
      "Rarity: Magic\nRunemastered Grasping Mail of the Fox\n--------",
    );
    assert.equal(qMagicGrasping.query.type, "Runemastered Grasping Mail");

    const qPrefixedMagicGraspingPure = parseItemTextToSecurableQuery(
      "Rarity: Magic\nFlaming Runemastered Grasping Mail of the Fox\n--------",
    );
    assert.equal(qPrefixedMagicGraspingPure.query.type, "Runemastered Grasping Mail");

    const qPrefixedMagicGraspingCatalog = parseItemTextToSecurableQuery(
      "Rarity: Magic\nFlaming Runemastered Grasping Mail of the Fox\n--------",
      { resolveMagicBase },
    );
    assert.equal(qPrefixedMagicGraspingCatalog.query.type, "Runemastered Grasping Mail");

    const qPrefixedClassBMagic = parseItemTextToSecurableQuery(
      "Rarity: Magic\nFlaming Runeforged Steelmail Gauntlets of the Fox\n--------",
      { resolveMagicBase },
    );
    assert.equal(qPrefixedClassBMagic.query.type, "Runeforged Steelmail Gauntlets");

    const qNonVerisiumMagic = parseItemTextToSecurableQuery(
      "Rarity: Magic\nFlaming Gemini Bow of Skill\n--------",
      { resolveMagicBase },
    );
    assert.equal(qNonVerisiumMagic.query.type, "Gemini Bow");

    // Suffix words that match unrelated bases (e.g. `Diamond`) must not hijack the base type.
    const qMagicRingSuffix = parseItemTextToSecurableQuery(
      "Rarity: Magic\nFlaming Ring of the Diamond\n--------",
      { resolveMagicBase },
    );
    assert.equal(qMagicRingSuffix.query.type, "Ring");

    // Plain non-Verisium CJK Magic item resolves normally, while Verisium-prefixed CJK tails
    // must never be stripped to a plain base by `createCatalogMagicBaseResolver`.
    const qPlainZhMagic = parseItemTextToSecurableQuery("稀有度: 魔法\n烈焰的 饰装大衣\n--------", {
      resolveMagicBase,
    });
    assert.equal(qPlainZhMagic.query.type, "Adorned Coat");
    assert.equal(resolveMagicBase("烈焰的 符文师匠饰装大衣"), null);
    assert.equal(resolveMagicBase("烈焰的 符煉吸血長劍"), null);
    assert.equal(resolveMagicBase("烈焰的 符文钢甲手甲"), "Runeforged Steelmail Gauntlets");

    let transportCalls = 0;
    const spyHttpClient = createNetHttpClient({
      transport: async () => {
        transportCalls += 1;
        return { status: 500, headers: {}, body: Buffer.from("", "utf8") };
      },
    });
    const spyClient = createTrade2Client({
      httpClient: spyHttpClient,
      sleepMs: async () => {},
      rateLimiterFactory: (realm) => new GGGRateLimiter(realm, { disableDiskPersistence: true }),
    });

    await assert.rejects(
      priceSingleItem({
        realm: "intl",
        league: "Standard",
        queryBody: {
          query: {
            status: { option: "securable" },
            type: "Runemastered Wooden Club",
            filters: { type_filters: { filters: { rarity: { option: "rare" } } } },
            stats: [],
          },
          sort: { price: "asc" },
        },
        client: spyClient,
      }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );
    assert.equal(transportCalls, 0);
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
