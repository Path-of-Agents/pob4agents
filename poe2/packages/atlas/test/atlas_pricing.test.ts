// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildCxPriceBook, createTrade2AuthProvider, createTrade2Client } from "@pob4agents/market";
import {
  createNetHttpClient,
  type HttpRequestSpec,
  type HttpResponsePayload,
} from "@pob4agents/platform";
import {
  CN_OCR_LOW_CONFIDENCE_TAG,
  cleanPoeCurrencyRow,
  computeCnHourBucketTs,
  fetchCnPoeCurrencyBook,
  loadAtlasStore,
  parsePoeCurrencySummary,
  resolveAtlasPriceBook,
} from "../src/index.js";

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-atlas-pricing-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

function makeSamplePoeCurrencyPayload(): Record<string, unknown> {
  return {
    "0": {
      category_label: "通货仓库",
      items: [
        {
          item_name: "神圣石",
          engname: "Divine Orb",
          latest_buy1: 420,
          latest_sell1: 400,
          buy_avg_12h: 410,
          sell_avg_12h: 405,
          buy_avg_24h: 408,
          sell_avg_24h: 402,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2026-12-24 23:00:00",
        },
        {
          item_name: "混沌石",
          engname: "Chaos Orb",
          latest_buy1: 25,
          latest_sell1: 23,
          buy_avg_12h: 24,
          sell_avg_12h: 23.5,
          buy_avg_24h: 24,
          sell_avg_24h: 23,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2026-12-24 23:00:00",
        },
        {
          // error === true -> fallback to 12h avg + [国服OCR低置信]
          item_name: "剥离石",
          engname: "Orb of Annulment",
          latest_buy1: 99,
          latest_sell1: 1,
          buy_avg_12h: 0.72,
          sell_avg_12h: 0.68,
          buy_avg_24h: 0.7,
          sell_avg_24h: 0.66,
          error: true,
          error_info: "OCR anomaly",
          currency_unit: "d",
          latest_datetime: "2026-12-24 23:00:00",
        },
        {
          // Single-side 0 -> fallback to 12h avg + [国服OCR低置信]
          item_name: "裂隙石",
          engname: "Breachstone",
          latest_buy1: 260,
          latest_sell1: 0,
          buy_avg_12h: 320,
          sell_avg_12h: 300,
          buy_avg_24h: 315,
          sell_avg_24h: 295,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2026-12-24 23:00:00",
        },
        {
          // Wide spread buy1/sell1 = 600/200 = 3.0 > 2.5 -> fallback to 12h avg + [国服OCR低置信]
          item_name: "裂隙精华",
          engname: "Essence of the Breach",
          latest_buy1: 600,
          latest_sell1: 200,
          buy_avg_12h: 62,
          sell_avg_12h: 58,
          buy_avg_24h: 60,
          sell_avg_24h: 56,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2026-12-24 23:00:00",
        },
      ],
    },
  };
}

describe("@pob4agents/atlas poecurrency.top OCR cleaning, caching, and realm isolation", () => {
  const store = loadAtlasStore();

  it("cleans healthy mid(b1,s1) and triggers 12h fallback + [国服OCR低置信] on error/single-side-0/wide-spread", () => {
    // Healthy book
    const healthy = cleanPoeCurrencyRow({
      itemName: "混沌石",
      engName: "Chaos Orb",
      latestBuy1: 25,
      latestSell1: 23,
      buyAvg12h: 20,
      sellAvg12h: 20,
      buyAvg24h: 20,
      sellAvg24h: 20,
      error: false,
      errorInfo: "",
      currencyUnit: "e",
      latestDatetime: "",
    });
    assert.equal(healthy?.valueInUnit, 24);
    assert.equal(healthy?.lowConfidence, false);

    const parsed = parsePoeCurrencySummary(makeSamplePoeCurrencyPayload(), store);
    assert.equal(parsed.divineRateEx, 410);
    assert.equal(parsed.chaosRateEx, 24);

    const chaos = parsed.quotesByKey.get("chaos_orb");
    assert.equal(chaos?.exalted, 24);
    assert.equal(chaos?.lowConfidence, false);

    // error:true + currency_unit="d": 12h mid = 0.70 D * 410 E = 287 E
    const annul = parsed.quotesByKey.get("orb_of_annulment");
    assert.equal(annul?.exalted, 287);
    assert.equal(annul?.lowConfidence, true);
    assert.equal(annul?.lowConfidenceTag, CN_OCR_LOW_CONFIDENCE_TAG);

    // Single-side 0: 12h mid = 310 E
    const breachstone = parsed.quotesByKey.get("breachstone");
    assert.equal(breachstone?.exalted, 310);
    assert.equal(breachstone?.lowConfidence, true);
    assert.ok(breachstone?.warning?.includes(CN_OCR_LOW_CONFIDENCE_TAG));

    // Wide spread 3.0 > 2.5: 12h mid = 60 E
    const breachEss = parsed.quotesByKey.get("essence_of_the_breach");
    assert.equal(breachEss?.exalted, 60);
    assert.equal(breachEss?.lowConfidence, true);
    assert.ok(breachEss?.warning?.includes(CN_OCR_LOW_CONFIDENCE_TAG));
  });

  it("enforces 1-hour top-of-hour atomic cache hit and supports optional POB2_CN_POECURRENCY_TOKEN", async () => {
    await withTempDir(async (cacheDir) => {
      const requestedUrls: string[] = [];
      const payloadBuf = Buffer.from(JSON.stringify(makeSamplePoeCurrencyPayload()), "utf8");
      const mockClient = createNetHttpClient({
        cacheDir,
        transport: async (spec: HttpRequestSpec): Promise<HttpResponsePayload> => {
          requestedUrls.push(spec.url);
          return { status: 200, headers: {}, body: payloadBuf };
        },
      });

      const t1 = Date.UTC(2026, 11, 24, 15, 10, 0);
      const t2SameHour = Date.UTC(2026, 11, 24, 15, 55, 0);
      assert.equal(computeCnHourBucketTs(t1), computeCnHourBucketTs(t2SameHour));

      const first = await fetchCnPoeCurrencyBook({
        store,
        client: mockClient,
        cacheDir,
        nowMs: t1,
        env: { POB2_CN_POECURRENCY_TOKEN: "secret_tok_123" },
      });
      assert.equal(first.cacheHit, false);
      assert.equal(first.usedValidatedEndpoint, true);
      assert.equal(requestedUrls.length, 1);
      assert.ok(requestedUrls[0]?.includes("/api/summary_validate?token=secret_tok_123&version=2"));

      // Second call in the same UTC hour MUST hit local cache with ZERO HTTP requests!
      const second = await fetchCnPoeCurrencyBook({
        store,
        client: mockClient,
        cacheDir,
        nowMs: t2SameHour,
        env: { POB2_CN_POECURRENCY_TOKEN: "secret_tok_123" },
      });
      assert.equal(second.cacheHit, true);
      assert.equal(requestedUrls.length, 1);
      assert.equal(second.divineRateEx, 410);
    });
  });

  it("enforces hard CN/global isolation, supports priceOverrides, and NEVER caches POB2_CN_POESESSID live listings", async () => {
    await withTempDir(async (cacheDir) => {
      const payloadBuf = Buffer.from(JSON.stringify(makeSamplePoeCurrencyPayload()), "utf8");
      const mockClient = createNetHttpClient({
        cacheDir,
        transport: async (spec: HttpRequestSpec): Promise<HttpResponsePayload> => {
          if (spec.url.includes("poecurrency.top")) {
            return { status: 200, headers: {}, body: payloadBuf };
          }
          if (spec.url.includes("/api/trade2/search/poe2/")) {
            return {
              status: 200,
              headers: {},
              body: Buffer.from(JSON.stringify({ id: "q123", total: 2, result: ["id1", "id2"] })),
            };
          }
          if (spec.url.includes("/api/trade2/fetch/")) {
            return {
              status: 200,
              headers: {},
              body: Buffer.from(
                JSON.stringify({
                  result: [
                    {
                      id: "id1",
                      listing: {
                        account: { name: "acc1" },
                        price: { amount: 5, currency: "divine" },
                      },
                      item: { typeLine: "裂隙领主圣器", name: "", ilvl: 80 },
                    },
                    {
                      id: "id2",
                      listing: {
                        account: { name: "acc2" },
                        price: { amount: 6, currency: "divine" },
                      },
                      item: { typeLine: "裂隙领主圣器", name: "", ilvl: 80 },
                    },
                  ],
                }),
              ),
            };
          }
          return { status: 404, headers: {}, body: Buffer.from("{}") };
        },
      });

      // 1. Without POB2_CN_POESESSID: missing item MUST NOT silently pull global baseline/CX prices!
      const cnNoAuth = await resolveAtlasPriceBook({
        store,
        realm: "cn",
        requestedKeys: ["chaos_orb", "breachlord_sac", "fracturing_orb"],
        client: mockClient,
        cacheDir,
        nowMs: Date.UTC(2026, 11, 24, 16, 0, 0),
        env: {},
      });
      assert.equal(cnNoAuth.quotesByKey.has("breachlord_sac"), false);
      assert.equal(cnNoAuth.quotesByKey.has("fracturing_orb"), false);
      assert.deepEqual(cnNoAuth.missingKeys, ["breachlord_sac", "fracturing_orb"]);

      // 2. Manual priceOverrides (--price item=ex / --div-rate) fill missing items cleanly by key or CN name
      const cnWithOverrides = await resolveAtlasPriceBook({
        store,
        realm: "cn",
        requestedKeys: ["chaos_orb", "breachlord_sac", "fracturing_orb"],
        overrides: {
          divineRateEx: 400,
          pricesEx: { breachlord_sac: 2000, 破溃宝珠: 550 },
        },
        client: mockClient,
        cacheDir,
        nowMs: Date.UTC(2026, 11, 24, 16, 5, 0),
        env: {},
      });
      assert.equal(cnWithOverrides.divineRateEx, 400);
      assert.equal(cnWithOverrides.quotesByKey.get("breachlord_sac")?.exalted, 2000);
      assert.equal(cnWithOverrides.quotesByKey.get("breachlord_sac")?.divine, 5);
      assert.equal(cnWithOverrides.quotesByKey.get("fracturing_orb")?.exalted, 550);
      assert.deepEqual(cnWithOverrides.missingKeys, []);

      // 3. With POB2_CN_POESESSID: fills missing item via Trade2 L1 AND writes ZERO Trade2 cache files!
      const filesBefore = fs.readdirSync(path.join(cacheDir, "atlas"));
      const authProvider = createTrade2AuthProvider({
        env: {
          POB2_CN_POESESSID: "fake_cn_session_token_for_unit_test",
          POB2_CN_TRADE_BASE_URL: "http://127.0.0.1:19999",
        },
        secretsPath: null,
      });
      const tradeClient = createTrade2Client({ authProvider, httpClient: mockClient });
      const cnWithAuth = await resolveAtlasPriceBook({
        store,
        realm: "cn",
        requestedKeys: ["breachlord_sac"],
        client: mockClient,
        cacheDir,
        nowMs: Date.UTC(2026, 11, 24, 16, 10, 0),
        cnAuthProvider: authProvider,
        cnTradeClient: tradeClient,
        env: {},
      });
      // Median of 5D and 6D at 410 E/D = 5.5 * 410 = 2255 E
      assert.equal(cnWithAuth.quotesByKey.get("breachlord_sac")?.exalted, 2255);
      assert.equal(cnWithAuth.quotesByKey.get("breachlord_sac")?.source, "cn_trade2_live");
      assert.deepEqual(cnWithAuth.missingKeys, []);
      // Verify ZERO new files created in cacheDir (live Trade2 listings are NEVER cached!)
      const filesAfter = fs.readdirSync(path.join(cacheDir, "atlas"));
      assert.deepEqual(filesAfter, filesBefore);
    });
  });

  it("preserves global GGG CX volumeDiv and thinBookWarning", async () => {
    const cxBook = buildCxPriceBook([], {
      league: "Conquerors of Wraeclast",
      secondaryFeeds: [
        {
          source: "poe.ninja",
          pricesEx: { divine_orb: 338.84, chaos_orb: 14.37, breachstone: 177.58 },
          volumesDiv: { divine_orb: 5000, chaos_orb: 2000, breachstone: 0.02 },
        },
      ],
    });
    const book = await resolveAtlasPriceBook({
      store,
      realm: "global",
      globalPriceBook: cxBook,
    });
    assert.equal(book.realm, "global");
    assert.equal(book.divineRateEx, 338.84);
    assert.equal(book.quotesByKey.get("chaos_orb")?.thinBookWarning, false);
    assert.equal(book.quotesByKey.get("breachstone")?.thinBookWarning, true);
  });
});
