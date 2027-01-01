// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { createNetHttpClient } from "@pob4agents/platform";
import { computeClosedHourTs, fetchOfficialCxPriceBook } from "../src/prices/cx_fetcher.js";
import { prepareDualModeQuery } from "../src/trade/complexity.js";
import { buildWeightedQueryFromGradients } from "../src/trade/grad_mapper.js";
import { TRARTHAN_CANNON_IMPLICIT_STAT_ID } from "../src/trade/grad_tables.js";
import { createTrade2ItemLocalizer } from "../src/trade/item_localize.js";
import {
  compactTradeListing,
  tradeListingToPob2ItemText,
} from "../src/trade/live/listings_valuation.js";
import { recommendForSlot } from "../src/trade/live/single_pricer.js";
import { validateTrade2QueryStatIds } from "../src/trade/meta_store.js";
import {
  buildBasicSecurableQuery,
  buildItemPricerQuery,
  isDegradedCorruptedConversionUnique,
  parseItemTextToSecurableQuery,
  stripQualityPrefix,
} from "../src/trade/query_builders.js";
import { buildStrictAndRelaxedLinks } from "../src/trade/relax_link.js";
import { decodeTrade2Shortlink, lockSecurableQuery } from "../src/trade/securable.js";
import { invertStatFilterRange } from "../src/trade/stat_filter_polarity.js";
import { mergeStatFiltersIntoQuery, parseStatFilterSpec } from "../src/trade/stat_filter_spec.js";
import { indexTrade2StatCatalog } from "../src/trade/stat_options.js";
import {
  resolveUnambiguousTrade2StatBySynonym,
  searchTrade2StatCatalog,
} from "../src/trade/stat_search_helpers.js";
import {
  makeHeavyWeightQuery,
  makeListing,
  makeQuery,
  makeTempDir,
  makeTradeClient,
  withLoopbackServer,
} from "./support/trade_loopback_helpers.js";

type HardeningServerMode = "cf_403_html" | "retry_502" | "guest_complex" | "null_total" | "ok";

function createHardeningLoopbackHandler(state: {
  mode: HardeningServerMode;
  hits: number;
}): http.RequestListener {
  return (req, res) => {
    const url = req.url ?? "";
    if (url.includes("/api/trade2/search/")) {
      state.hits += 1;
      if (state.mode === "cf_403_html") {
        res.writeHead(403, {
          "Content-Type": "text/html; charset=utf-8",
          "cf-mitigated": "challenge",
        });
        res.end("<!DOCTYPE html><html><title>Just a moment...</title></html>");
        return;
      }
      if (state.mode === "retry_502" && state.hits === 1) {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end("Bad Gateway");
        return;
      }
      if (state.mode === "retry_502") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "q_502_ok", total: 0, result: [] }));
        return;
      }
      if (state.mode === "guest_complex" && state.hits === 1) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: 2, message: "Query is too complex" } }));
        return;
      }
      if (state.mode === "guest_complex") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "q_guest_retry_ok", total: 1, result: ["id_1"] }));
        return;
      }
      if (state.mode === "null_total") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "q_null", total: null, result: [] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "q_ok",
          total: 3,
          result: ["id_good", "id_prospero", "id_blueflame"],
        }),
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        result: [
          {
            ...makeListing("id_good", "seller_a"),
            listing: {
              price: { amount: 5, currency: "exalted" },
              account: { name: "seller_a" },
              hideout_token: "eyJhbGciOiJIUzI1NiJ9.secret_jwt_payload.sig",
              whisper: "@seller_a Hi!",
            },
          },
          {
            id: "id_prospero",
            listing: {
              price: { amount: 1, currency: "exalted" },
              account: { name: "seller_b" },
            },
            item: {
              name: "",
              typeLine: "Prospero's Coin",
              baseType: "Prospero's Coin",
              rarity: "Normal",
              ilvl: 80,
            },
          },
          {
            id: "id_blueflame",
            listing: {
              price: { amount: 1, currency: "exalted" },
              account: { name: "seller_c" },
            },
            item: {
              name: "Blueflame Bracers",
              typeLine: "Goldcast Cuffs",
              baseType: "Goldcast Cuffs",
              rarity: "Unique",
              corrupted: true,
              ilvl: 80,
              explicitMods: ["83% of Fire Damage Converted to Cold Damage"],
            },
          },
        ],
      }),
    );
  };
}

describe("@pob4agents/market 1.0 usability, alignment, polarity, transport, and CX guardrails", () => {
  it("resolves all 6+ dual-Traditional-Chinese base collisions bidirectionally without swallowing aliases", () => {
    const zhToBase: Record<string, string> = {
      鉚釘長靴: "Studded Boots",
      鑲釘長靴: "Studded Boots",
      镶钉长靴: "Studded Boots",
      符鍛鉚釘長靴: "Runeforged Studded Boots",
      符鍛鑲釘長靴: "Runeforged Studded Boots",
      符文镶钉长靴: "Runeforged Studded Boots",
      猛夾陷阱: "Clamping Trap",
      鉗咬陷阱: "Clamping Trap",
      铁颚陷阱: "Clamping Trap",
      單手刀: "Messer",
      梅瑟劍: "Messer",
      大砍刀: "Messer",
      月盈細杖: "Waxing Quarterstaff",
      白蠟細杖: "Waxing Quarterstaff",
      蜡饰节杖: "Waxing Quarterstaff",
      符鍛伐倒巨棍棒: "Runeforged Felled Greatclub",
      符鍛墮落巨棍棒: "Runeforged Felled Greatclub",
      符文伐采巨棍: "Runeforged Felled Greatclub",
      符煉伐倒巨棍棒: "Runemastered Felled Greatclub",
      符煉墮落巨棍棒: "Runemastered Felled Greatclub",
      符文师匠伐采巨棍: "Runemastered Felled Greatclub",
      覆颜面具: "Face Mask",
      護臉之面: "Face Mask",
    };

    const twLiveItems = {
      result: [
        {
          id: "armour",
          entries: [
            { type: "鉚釘長靴" },
            { type: "鑲釘長靴" },
            { type: "符鍛鑲釘長靴" },
            { type: "符鍛鉚釘長靴" },
            { type: "護臉之面" },
          ],
        },
        {
          id: "weapon",
          entries: [
            { type: "鉗咬陷阱" },
            { type: "梅瑟劍" },
            { type: "月盈細杖" },
            { type: "符鍛伐倒巨棍棒" },
            { type: "符煉伐倒巨棍棒" },
          ],
        },
      ],
    };

    const twLoc = createTrade2ItemLocalizer({ realm: "tw", zhToBase, targetItemsDoc: twLiveItems });
    assert.equal(twLoc.localizeType("Studded Boots").value, "鑲釘長靴");
    assert.equal(twLoc.localizeType("Studded Boots").warning, undefined);
    // Both TW aliases remain valid on TW (neither swallowed!).
    assert.equal(twLoc.localizeType("鉚釘長靴").value, "鉚釘長靴");
    assert.equal(twLoc.localizeType("鉚釘長靴").warning, undefined);
    assert.equal(twLoc.localizeType("Runeforged Studded Boots").value, "符鍛鑲釘長靴");
    assert.equal(twLoc.localizeType("Clamping Trap").value, "鉗咬陷阱");
    assert.equal(twLoc.localizeType("Messer").value, "梅瑟劍");
    assert.equal(twLoc.localizeType("Waxing Quarterstaff").value, "月盈細杖");
    assert.equal(twLoc.localizeType("Runeforged Felled Greatclub").value, "符鍛伐倒巨棍棒");
    assert.equal(twLoc.localizeType("Runemastered Felled Greatclub").value, "符煉伐倒巨棍棒");
    assert.equal(twLoc.localizeType("Face Mask").value, "護臉之面");

    // CN resolves uniquely even when 2 TW + 1 CN candidates exist offline!
    const cnLoc = createTrade2ItemLocalizer({ realm: "cn", zhToBase });
    assert.equal(cnLoc.localizeType("Studded Boots").value, "镶钉长靴");
    assert.equal(cnLoc.localizeType("Clamping Trap").value, "铁颚陷阱");
    assert.equal(cnLoc.localizeType("Messer").value, "大砍刀");
    assert.equal(cnLoc.localizeType("Waxing Quarterstaff").value, "蜡饰节杖");
    assert.equal(cnLoc.localizeType("Face Mask").value, "覆颜面具");

    // Reverse TW -> EN works for BOTH TW aliases of Studded Boots!
    const intlLoc = createTrade2ItemLocalizer({ realm: "intl", zhToBase });
    assert.equal(intlLoc.localizeType("鉚釘長靴").value, "Studded Boots");
    assert.equal(intlLoc.localizeType("鑲釘長靴").value, "Studded Boots");
    assert.equal(intlLoc.localizeType("單手刀").value, "Messer");
    assert.equal(intlLoc.localizeType("梅瑟劍").value, "Messer");
  });

  it("strips Exceptional/Superior quality prefixes and supports unrevealed + twice_corrupted filters", () => {
    assert.equal(stripQualityPrefix("Superior Studded Boots"), "Studded Boots");
    assert.equal(stripQualityPrefix("Exceptional Goldcast Cuffs"), "Goldcast Cuffs");
    assert.equal(stripQualityPrefix("Exceptional Superior Vile Robe"), "Vile Robe");

    const parsedItem = parseItemTextToSecurableQuery(
      ["Rarity: Normal", "Superior Studded Boots", "--------", "Quality: +20%"].join("\n"),
    );
    assert.equal(parsedItem.query.type, "Studded Boots");
    assert.equal(parsedItem.query.status.option, "securable");

    const basic = buildBasicSecurableQuery({
      type: "Exceptional Gold Ring",
      unrevealed: { min: 1, max: 2 },
      twiceCorrupted: true,
    });
    assert.equal(basic.query.type, "Gold Ring");
    assert.deepEqual(basic.query.filters?.misc_filters?.filters?.unrevealed, { min: 1, max: 2 });
    assert.deepEqual(basic.query.filters?.misc_filters?.filters?.twice_corrupted, {
      option: "true",
    });

    const pricer = buildItemPricerQuery({
      baseName: "Superior Vile Robe",
      ilvl: 82,
      fracturedOnly: false,
      unrevealed: 2,
      twiceCorrupted: false,
    });
    assert.equal(pricer.query.type, "Vile Robe");
    assert.deepEqual(pricer.query.filters?.misc_filters?.filters?.unrevealed, { min: 2 });
    assert.deepEqual(pricer.query.filters?.misc_filters?.filters?.twice_corrupted, {
      option: "false",
    });
  });

  it("emits +level to traps (explicit.stat_239953100) and Trarthan Cannon not-isolation (implicit.stat_3663551379)", () => {
    const trapQuery = buildWeightedQueryFromGradients(
      { gem_level: { relDpsPerUnit: 0.12, relEhpPerUnit: 0 } },
      { slot: "Amulet", skillTags: ["trap"] },
    );
    assert.ok(trapQuery.weightsByStatId["explicit.stat_239953100"] !== undefined);

    const xbowQuery = buildWeightedQueryFromGradients(
      { flat_life: { relDpsPerUnit: 0, relEhpPerUnit: 0.01 } },
      { slot: "Weapon 1", category: "weapon.crossbow", isAttack: true, skillTags: ["crossbow"] },
    );
    const notGroup = xbowQuery.queryPayload.query.stats?.find((g) => g.type === "not");
    assert.ok(notGroup !== undefined);
    assert.deepEqual(notGroup.filters, [{ id: TRARTHAN_CANNON_IMPLICIT_STAT_ID }]);

    const bowQuery = buildWeightedQueryFromGradients(
      { flat_life: { relDpsPerUnit: 0, relEhpPerUnit: 0.01 } },
      { slot: "Weapon 1", category: "weapon.bow", isAttack: true, skillTags: ["bow"] },
    );
    assert.equal(
      bowQuery.queryPayload.query.stats?.some((g) => g.type === "not"),
      false,
    );
  });

  it("inverts reverse-direction reduced/less filters onto positive-only stats while NEVER inverting native reduced/less stats", () => {
    const statsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            { id: "explicit.stat_2017682521", text: "#% increased Pack Size in Map" },
            { id: "explicit.stat_474294393", text: "#% reduced Mana Cost of Skills" },
            { id: "explicit.stat_644456512", text: "#% reduced Flask Charges used" },
            { id: "explicit.stat_2146799605", text: "#% less Movement Speed" },
            { id: "explicit.stat_2886964002", text: "#% more Spell Damage" },
            { id: "explicit.stat_586295982", text: "#% more Spell Damage" },
            { id: "explicit.stat_3217704906", text: "#% more Spell Damage" },
            { id: "explicit.stat_3981240776", text: "# to Spirit" },
            { id: "explicit.stat_2704225257", text: "# to Spirit" },
            { id: "explicit.stat_4015621042", text: "#% increased Energy Shield" },
          ],
        },
        {
          id: "rune",
          entries: [
            {
              id: "rune.stat_280497929",
              text: "# to maximum Mana per 2 Item Energy Shield on Equipped Helmet",
            },
          ],
        },
      ],
    };
    const catalog = indexTrade2StatCatalog(statsDoc);

    // Reverse direction: official only has `increased Pack Size in Map`; user writes `reduced Pack Size in Map>=10`.
    const reducedPack = parseStatFilterSpec("reduced Pack Size in Map>=10", catalog);
    assert.deepEqual(reducedPack, { id: "explicit.stat_2017682521", value: { max: -10 } });

    const reducedPackUpper = parseStatFilterSpec("reduced Pack Size in Map<=25", catalog);
    assert.deepEqual(reducedPackUpper, { id: "explicit.stat_2017682521", value: { min: -25 } });

    const reducedPackBare = parseStatFilterSpec("reduced Pack Size in Map", catalog);
    assert.deepEqual(reducedPackBare, { id: "explicit.stat_2017682521", value: { max: -1 } });

    // Official native `reduced`/`less` stats MUST stay positive (NEVER inverted!).
    const manaCost = parseStatFilterSpec("reduced Mana Cost of Skills>=15", catalog);
    assert.deepEqual(manaCost, { id: "explicit.stat_474294393", value: { min: 15 } });

    const flaskCharges = parseStatFilterSpec("reduced Flask Charges used>=20", catalog);
    assert.deepEqual(flaskCharges, { id: "explicit.stat_644456512", value: { min: 20 } });

    const lessMs = parseStatFilterSpec("less Movement Speed>=10", catalog);
    assert.deepEqual(lessMs, { id: "explicit.stat_2146799605", value: { min: 10 } });

    // T-4 annotations & T-6 retired rune filter
    const spellHits = searchTrade2StatCatalog(catalog, "more Spell Damage");
    assert.equal(spellHits.length, 3);
    assert.deepEqual(spellHits.map((h) => h.annotation).sort(), [
      "[Focus]",
      "[Staff / 2H]",
      "[Wand / 1H]",
    ]);
    const spiritHits = searchTrade2StatCatalog(catalog, "to Spirit");
    assert.deepEqual(spiritHits.map((h) => h.annotation).sort(), [
      "[Body Armour / Amulet / Global]",
      "[Body Armour / Rune]",
    ]);
    const esHit = searchTrade2StatCatalog(catalog, "stat_4015621042")[0];
    assert.equal(esHit?.annotation, "[Local]");

    // T-6 retired 0.5.5 rune stat must be excluded from both searchTrade2StatCatalog and synonym lookup
    const retiredHits = searchTrade2StatCatalog(catalog, "280497929");
    assert.equal(retiredHits.length, 0);
    const retiredSyn = resolveUnambiguousTrade2StatBySynonym(
      catalog,
      "to maximum Mana per 2 Item Energy Shield on Equipped Helmet",
    );
    assert.equal(retiredSyn.kind, "none");

    // Zero-bound polarity inversion must normalize -0 to +0
    const invMinZero = invertStatFilterRange({ min: 0 });
    assert.equal(Object.is(invMinZero.max, 0), true);
    const invMaxZero = invertStatFilterRange({ max: 0 });
    assert.equal(Object.is(invMaxZero.min, 0), true);
  });

  it("generates zero-API strict + relaxed dual gzip_path shortlinks and validates I-4 strictly on live/cache only", () => {
    const strictQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        filters: {
          type_filters: { filters: { category: { option: "armour.chest" } } },
          equipment_filters: { filters: { es: { min: 400 } } },
        },
        stats: [
          {
            type: "and",
            filters: [{ id: "explicit.stat_3299347043", value: { min: 100 } }],
          },
          {
            type: "count",
            value: { min: 2 },
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { min: 40 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { min: 40 } },
            ],
          },
        ],
      },
    });
    const dual = buildStrictAndRelaxedLinks("intl", "Standard", strictQuery);
    assert.equal(dual.format, "gzip_path");
    assert.ok(!dual.strictUrl.includes("?q="));
    assert.ok(dual.relaxedUrl !== null && !dual.relaxedUrl.includes("?q="));
    const decStrict = decodeTrade2Shortlink(dual.strictUrl);
    const decRelax = decodeTrade2Shortlink(dual.relaxedUrl);
    assert.equal(decStrict.query.status.option, "securable");
    assert.equal(decRelax.query.status.option, "securable");
    // Hard `and` floor MUST remain untouched (100, never relaxed to 85); soft `count.min` relaxes 2->1.
    assert.equal(decRelax.query.stats?.[0]?.filters[0]?.value?.min, 100);
    assert.equal(decRelax.query.stats?.[1]?.value?.min, 1);

    // I-4: fixture source MUST NOT block unknown stat IDs; live/cache MUST fail or skip!
    const smallCatalog = indexTrade2StatCatalog({
      result: [
        {
          id: "explicit",
          entries: [{ id: "explicit.stat_3299347043", text: "+# to maximum Life" }],
        },
      ],
    });
    const unknownQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [{ type: "and", filters: [{ id: "explicit.stat_9999999999", value: { min: 1 } }] }],
      },
    });
    const fixtureRes = validateTrade2QueryStatIds(
      unknownQuery,
      {
        source: "fixture",
        statCatalog: smallCatalog,
        statTextById: new Map(),
        intlStatTextById: new Map(),
      },
      "fail",
    );
    assert.equal(fixtureRes.validated, false);
    assert.deepEqual(fixtureRes.unknownIds, []);

    assert.throws(
      () =>
        validateTrade2QueryStatIds(
          unknownQuery,
          {
            source: "live",
            statCatalog: smallCatalog,
            statTextById: new Map(),
            intlStatTextById: new Map(),
          },
          "fail",
        ),
      /Unknown Trade2 stat ID/,
    );
    const cacheSkip = validateTrade2QueryStatIds(
      unknownQuery,
      {
        source: "cache",
        statCatalog: smallCatalog,
        statTextById: new Map(),
        intlStatTextById: new Map(),
      },
      "skip",
    );
    assert.equal(cacheSkip.validated, true);
    assert.deepEqual(cacheSkip.unknownIds, ["explicit.stat_9999999999"]);
  });

  it("preserves cookie on Cloudflare 403 HTML challenge, auto-retries 502/504 and guest complexity, and retries total:null", async () => {
    const secret = "CF_PRESERVE_COOKIE_778899";
    const state: { mode: HardeningServerMode; hits: number } = { mode: "cf_403_html", hits: 0 };

    await withLoopbackServer(createHardeningLoopbackHandler(state), async (baseUrl) => {
      const tmp = makeTempDir("pob2-market-hardening-");
      try {
        const authClient = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: secret });

        state.mode = "cf_403_html";
        const cfRes = await authClient.search({
          realm: "intl",
          league: "Standard",
          queryBody: makeQuery(),
        });
        assert.equal(cfRes.tier, "L0");
        assert.equal(cfRes.authFallback, false);
        assert.equal(authClient.getAuthTier("intl"), "auth");
        assert.ok(cfRes.errorMessage?.includes("Cloudflare HTML challenge"));

        state.mode = "retry_502";
        state.hits = 0;
        const r502 = await authClient.search({
          realm: "intl",
          league: "Standard",
          queryBody: makeQuery(),
          maxSearchPosts: 3,
        });
        assert.equal(state.hits, 2);
        assert.equal(r502.tier, "L1");
        assert.equal(r502.total, 0);
        assert.ok(r502.warnings.some((w) => w.includes("0 Instant Buyout (securable)")));

        const smallCountQuery = lockSecurableQuery({
          query: {
            status: { option: "securable" },
            stats: [
              {
                type: "count",
                value: { min: 2 },
                filters: [
                  { id: "explicit.stat_3299347043", value: { min: 50 } },
                  { id: "explicit.stat_1050105434", value: { min: 30 } },
                ],
              },
            ],
          },
        });
        const consolidatedGuest = prepareDualModeQuery(smallCountQuery, {
          realm: "intl",
          league: "Standard",
          authTier: "guest",
        });
        assert.equal(consolidatedGuest.liveQuery?.query.stats?.[0]?.type, "and");

        state.mode = "guest_complex";
        state.hits = 0;
        const guestClient = makeTradeClient(tmp, baseUrl, {});
        const guestRetryRes = await guestClient.search({
          realm: "intl",
          league: "Standard",
          queryBody: makeHeavyWeightQuery(10),
          maxSearchPosts: 3,
        });
        assert.equal(state.hits, 2);
        assert.equal(guestRetryRes.tier, "L1");

        state.mode = "null_total";
        state.hits = 0;
        const nullRes = await guestClient.search({
          realm: "intl",
          league: "Standard",
          queryBody: makeQuery(),
          maxSearchPosts: 3,
        });
        assert.equal(state.hits, 3);
        assert.equal(nullRes.anomalousNullTotal, true);
        assert.equal(nullRes.total, null);

        state.mode = "ok";
        const cleanRes = await authClient.search({
          realm: "intl",
          league: "Standard",
          queryBody: makeQuery(),
        });
        assert.equal(cleanRes.tier, "L1");
        assert.equal(JSON.stringify(cleanRes.rawEntries).includes("hideout_token"), false);
        assert.equal(JSON.stringify(cleanRes.rawEntries).includes("secret_jwt_payload"), false);
        assert.equal(cleanRes.listings.length, 1);
        assert.equal(cleanRes.listings[0]?.id, "id_good");
        assert.ok(cleanRes.warnings.some((w) => w.includes("Prospero")));
        assert.ok(cleanRes.warnings.some((w) => w.includes("degraded (<100%) conversion")));

        const rec = await recommendForSlot({
          slot: "Ring 1",
          realm: "intl",
          league: "Standard",
          queryBody: makeQuery(),
          client: authClient,
        });
        assert.ok(rec.strictTradeUrl.includes("/trade2/search/poe2/"));
        assert.ok(rec.relaxedTradeUrl?.includes("/trade2/search/poe2/"));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });

  it("prevents fractured vs explicit double-counting in query count groups and listing valuation", () => {
    const q = mergeStatFiltersIntoQuery(
      makeQuery(),
      [
        { id: "explicit.stat_3299347043", value: { min: 80 } },
        { id: "fractured.stat_3299347043", value: { min: 80 } },
        { id: "explicit.stat_2250533757", value: { min: 25 } },
      ],
      { groupType: "count", minMatch: 2 },
    );
    assert.equal(q.query.stats?.[0]?.filters.length, 2);
    assert.deepEqual(
      q.query.stats?.[0]?.filters.map((f) => f.id),
      ["explicit.stat_3299347043", "explicit.stat_2250533757"],
    );

    const rawEntry = {
      id: "frac_1",
      listing: { price: { amount: 5, currency: "exalted" }, account: { name: "seller_f" } },
      item: {
        name: "Doom Band",
        typeLine: "Gold Ring",
        baseType: "Gold Ring",
        rarity: "Rare",
        ilvl: 82,
        fracturedMods: ["+90 to maximum Life"],
        explicitMods: ["+90 to maximum Life", "+30% to Fire Resistance"],
        extended: {
          hashes: {
            fractured: [["fractured.stat_3299347043", [0]]],
            explicit: [["explicit.stat_3299347043", [0]]],
          },
          mods: {
            fractured: [{ magnitudes: [{ min: 90, max: 90 }] }],
            explicit: [{ magnitudes: [{ min: 90, max: 90 }] }],
          },
        },
      },
    };
    const row = compactTradeListing(rawEntry);
    assert.ok(row !== null);
    assert.equal(row.mods.filter((m) => m.includes("+90 to maximum Life")).length, 1);
    assert.equal(row.statValuesById["fractured.stat_3299347043"], 90);
    assert.equal(row.statValuesById["explicit.stat_3299347043"], undefined);

    const itemText = tradeListingToPob2ItemText(rawEntry);
    assert.equal(itemText.split("+90 to maximum Life").length - 1, 1);
    assert.ok(itemText.includes("{fractured}+90 to maximum Life"));
  });

  it("enforces CX realm cache isolation, +6s top-of-hour seal buffer, and Cache-Control: no-cache", async () => {
    // Top-of-hour +6s buffer: 12:00:03 UTC -> 10:00; 12:00:06 UTC -> 11:00
    assert.equal(
      computeClosedHourTs(Date.UTC(2026, 11, 1, 12, 0, 3)),
      Date.UTC(2026, 11, 1, 10, 0, 0) / 1000,
    );
    assert.equal(
      computeClosedHourTs(Date.UTC(2026, 11, 1, 12, 0, 6)),
      Date.UTC(2026, 11, 1, 11, 0, 0) / 1000,
    );

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cx-realm-"));
    const observedCacheControl: string[] = [];
    const nowMs = Date.UTC(2026, 11, 1, 12, 5, 0);
    const server = http.createServer((req, res) => {
      observedCacheControl.push(String(req.headers["cache-control"] ?? ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          markets: [
            {
              league: "Standard",
              market_pair: [
                "Metadata/Items/Currency/CurrencyModValues",
                "Metadata/Items/Currency/CurrencyAddModToRare",
              ],
              volume_traded: {
                "Metadata/Items/Currency/CurrencyModValues": 100,
                "Metadata/Items/Currency/CurrencyAddModToRare": 25000,
              },
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}/api/currency-exchange/poe2`;
    try {
      const intlBook = await fetchOfficialCxPriceBook({
        realm: "intl",
        league: "Standard",
        cacheDir: tmp,
        baseUrl,
        windowHours: 1,
        nowMs,
      });
      assert.equal(intlBook.divineRateEx, 250);
      assert.ok(observedCacheControl.every((h) => h.toLowerCase().includes("no-cache")));

      // Offline TW lookup MUST NOT read INTL's cached file!
      const twOfflineBook = await fetchOfficialCxPriceBook({
        realm: "tw",
        league: "Standard",
        cacheDir: tmp,
        baseUrl,
        client: createNetHttpClient({ cacheDir: tmp, offline: true }),
        windowHours: 1,
        nowMs,
      });
      assert.equal(twOfflineBook.sourceSummary, "offline_baseline");
      assert.notEqual(twOfflineBook.divineRateEx, 250);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns the actual effective queryPayload and downgrade warnings after guest complexity retry", async () => {
    const postedBodies: unknown[] = [];
    const server = http.createServer((req, res) => {
      const url = req.url ?? "";
      if (url.includes("/api/trade2/search/")) {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          postedBodies.push(parsed);
          if (postedBodies.length === 1) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: "Query is too complex" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_guest_eff", total: 1, result: ["id_ok"] }));
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ result: [makeListing("id_ok", "seller_ok")] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const tmp = makeTempDir("pob2-guest-effective-");
    try {
      const guestClient = makeTradeClient(tmp, baseUrl, {});
      const threeCondQuery = lockSecurableQuery({
        query: {
          status: { option: "securable" },
          stats: [
            {
              type: "and",
              filters: [
                { id: "explicit.stat_3299347043", value: { min: 80 } },
                { id: "explicit.stat_3372524247", value: { min: 30 } },
                { id: "explicit.stat_4220027924", value: { min: 30 } },
              ],
            },
          ],
        },
      });
      const res = await guestClient.search({
        realm: "intl",
        league: "Standard",
        queryBody: threeCondQuery,
        maxSearchPosts: 4,
      });
      // Guest complexity degradation MUST NEVER drop the 3rd mandatory `and` constraint:
      // fires 1 POST and fails closed to L0 strict shortlink with all 3 constraints intact.
      assert.equal(postedBodies.length, 1);
      assert.equal(res.tier, "L0");
      assert.equal(res.degradedReason, "guest_complexity_cap");
      assert.equal(res.queryPayload.query.stats?.[0]?.filters.length, 3);
      assert.ok(
        res.warnings.some((w) => w.includes("[hard-floor-guard]") && w.includes("refused to drop")),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces CX 3h cutoff during rolling window aggregation (excludes 7:00 when firstClosed=11:00 and anchor=9:00)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cx-cutoff-"));
    try {
      const nowMs = Date.UTC(2026, 11, 1, 12, 5, 0); // firstClosed = 11:00, cutoff = 08:00
      const h09 = Date.UTC(2026, 11, 1, 9, 0, 0) / 1000;
      const h08 = Date.UTC(2026, 11, 1, 8, 0, 0) / 1000;
      const h07 = Date.UTC(2026, 11, 1, 7, 0, 0) / 1000;
      const cxDir = path.join(tmp, "cx");
      fs.mkdirSync(cxDir, { recursive: true });
      const writeGzSnap = (hourTs: number, exPerDiv: number): void => {
        const json = JSON.stringify({
          markets: [
            {
              league: "Standard",
              market_pair: [
                "Metadata/Items/Currency/CurrencyModValues",
                "Metadata/Items/Currency/CurrencyAddModToRare",
              ],
              volume_traded: {
                "Metadata/Items/Currency/CurrencyModValues": 100,
                "Metadata/Items/Currency/CurrencyAddModToRare": exPerDiv * 100,
              },
            },
          ],
        });
        fs.writeFileSync(
          path.join(cxDir, `cx_poe2_intl_${hourTs}.json.gz`),
          zlib.gzipSync(Buffer.from(json, "utf8")),
        );
      };
      writeGzSnap(h09, 200);
      writeGzSnap(h08, 200);
      writeGzSnap(h07, 900);

      const book = await fetchOfficialCxPriceBook({
        realm: "intl",
        league: "Standard",
        cacheDir: tmp,
        client: createNetHttpClient({ cacheDir: tmp, offline: true }),
        windowHours: 3,
        nowMs,
      });
      assert.deepEqual(book.hoursAggregated, [h09, h08]);
      assert.equal(book.divineRateEx, 200);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps distinct-threshold fractured/explicit count filters, relaxes fractional bounds safely, and parses conversion linearly", () => {
    const distinctThresholds = mergeStatFiltersIntoQuery(
      makeQuery(),
      [
        { id: "explicit.stat_3299347043", value: { min: 100 } },
        { id: "fractured.stat_3299347043", value: { min: 60 } },
      ],
      { groupType: "count", minMatch: 1 },
    );
    assert.deepEqual(
      distinctThresholds.query.stats?.[0]?.filters.map((f) => ({ id: f.id, min: f.value?.min })),
      [
        { id: "explicit.stat_3299347043", min: 100 },
        { id: "fractured.stat_3299347043", min: 60 },
      ],
    );

    const fractionalQuery = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "and",
            filters: [{ id: "explicit.stat_1", value: { min: 0.5, max: 0.5 } }],
          },
        ],
      },
    });
    const dualFrac = buildStrictAndRelaxedLinks("intl", "Standard", fractionalQuery);
    assert.ok(dualFrac.relaxedQuery !== null);
    const relaxedVal = dualFrac.relaxedQuery.query.stats?.[0]?.filters[0]?.value;
    assert.equal(relaxedVal?.min, 0.5);
    assert.equal(relaxedVal?.max, 0.5);

    assert.equal(
      isDegradedCorruptedConversionUnique({
        name: "Blueflame Bracers",
        rarity: "Unique",
        corrupted: true,
        mods: ["84% of Fire Damage Converted to Cold Damage"],
      }),
      true,
    );
    assert.equal(
      isDegradedCorruptedConversionUnique({
        name: "Blueflame Bracers",
        rarity: "Unique",
        corrupted: true,
        mods: ["10% increased Cast Speed, 100% of Fire Damage Converted to Cold Damage"],
      }),
      false,
    );
    // Linear O(n) scan must not backtrack on long adversarial strings
    const t0 = Date.now();
    const longMod = `99% ${"of ".repeat(15_000)}no conversion`;
    assert.equal(
      isDegradedCorruptedConversionUnique({
        name: "Blueflame Bracers",
        rarity: "Unique",
        corrupted: true,
        mods: [longMod],
      }),
      false,
    );
    assert.ok(Date.now() - t0 < 500, "linear conversion scan must complete without backtracking");
  });
});
