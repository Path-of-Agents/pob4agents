// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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
import { fillCnMissingPricesViaTrade2 } from "../src/pricing/cn_trade_gap.js";

function getLoopbackPort(server: http.Server): number {
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Expected TCP loopback server address");
  }
  return addr.port;
}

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

function makeArrayRootPoeCurrencyPayload(): readonly unknown[] {
  return [
    {
      category_label: "通货仓库",
      items: [
        {
          item_name: "神圣石",
          engname: "Divine Orb",
          latest_buy1: 1000,
          latest_sell1: 950,
          buy_avg_12h: 1040,
          sell_avg_12h: 930,
          buy_avg_24h: 991.625,
          sell_avg_24h: 925.08375,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2027-01-02 11:00:00",
        },
        {
          item_name: "混沌石",
          engname: "Chaos Orb",
          latest_buy1: 87,
          latest_sell1: 82,
          buy_avg_12h: 88,
          sell_avg_12h: 83.5,
          buy_avg_24h: 82.5,
          sell_avg_24h: 79.625,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2027-01-02 11:00:00",
        },
        {
          item_name: "剥离石",
          engname: "Orb of Annulment",
          latest_buy1: 0.8,
          latest_sell1: 0.76,
          buy_avg_12h: 0.81,
          sell_avg_12h: 0.79,
          buy_avg_24h: 0.83,
          sell_avg_24h: 0.81,
          error: false,
          error_info: "",
          currency_unit: "d",
          latest_datetime: "2027-01-02 12:00:00",
        },
        {
          // All-zero prices must be dropped cleanly
          item_name: "无报价测试项",
          engname: "Dead Zero Entry",
          latest_buy1: 0,
          latest_sell1: 0,
          buy_avg_12h: 0,
          sell_avg_12h: 0,
          buy_avg_24h: 0,
          sell_avg_24h: 0,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2027-01-02 12:00:00",
        },
        {
          // Unknown currency_unit must be skipped rather than silently treated as exalted
          item_name: "未知单位项",
          engname: "Unknown Unit Entry",
          latest_buy1: 50,
          latest_sell1: 50,
          buy_avg_12h: 50,
          sell_avg_12h: 50,
          buy_avg_24h: 50,
          sell_avg_24h: 50,
          error: false,
          error_info: "",
          currency_unit: "mirror",
          latest_datetime: "2027-01-02 12:00:00",
        },
      ],
    },
    {
      category_label: "征服者通货",
      items: [
        {
          item_name: "纯黄之金",
          engname: "Auric Gold",
          latest_buy1: 26,
          latest_sell1: 24,
          buy_avg_12h: 25,
          sell_avg_12h: 23.5,
          buy_avg_24h: 24,
          sell_avg_24h: 22,
          error: false,
          error_info: "",
          currency_unit: "c",
          latest_datetime: "2027-01-02 11:00:00",
        },
      ],
    },
    {
      category_label: "地图碎片",
      items: [
        {
          // Single-side 0 -> 12h fallback + [国服OCR低置信]
          item_name: "裂隙石",
          engname: "Breachstone",
          latest_buy1: 300,
          latest_sell1: 0,
          buy_avg_12h: 350,
          sell_avg_12h: 330,
          buy_avg_24h: 340,
          sell_avg_24h: 320,
          error: false,
          error_info: "",
          currency_unit: "e",
          latest_datetime: "2027-01-02 11:00:00",
        },
      ],
    },
    {
      category_label: "精华",
      items: [
        {
          // error=true -> 24h fallback when 12h is missing + [国服OCR低置信]
          item_name: "裂隙精华",
          engname: "Essence of the Breach",
          latest_buy1: 999,
          latest_sell1: 1,
          buy_avg_12h: 0,
          sell_avg_12h: 0,
          buy_avg_24h: 64,
          sell_avg_24h: 60,
          error: true,
          error_info: "OCR spike",
          currency_unit: "e",
          latest_datetime: "2027-01-02 11:00:00",
        },
      ],
    },
    // Malformed category entries must be ignored without throwing
    null,
    { category_label: "空分类", items: "not-an-array" },
  ];
}

describe("@pob4agents/atlas poecurrency.top OCR cleaning, caching, and realm isolation", () => {
  const store = loadAtlasStore();

  it("parses real upstream JSON array-root payloads across categories, units (e/d/c), OCR guardrails, and malformed-entry hygiene", async () => {
    const parsed = parsePoeCurrencySummary(makeArrayRootPoeCurrencyPayload(), store);
    // Divine mid(1000, 950) = 975 E; Chaos mid(87, 82) = 84.5 E
    assert.equal(parsed.divineRateEx, 975);
    assert.equal(parsed.chaosRateEx, 84.5);

    // Annulment in 'd': mid(0.80, 0.76) = 0.78 D * 975 E = 760.5 E
    const annul = parsed.quotesByKey.get("orb_of_annulment");
    assert.equal(annul?.exalted, 760.5);
    assert.equal(annul?.lowConfidence, false);

    // Auric Gold in 'c': mid(26, 24) = 25 C * 84.5 E = 2112.5 E
    const auric = parsed.quotesByKey.get("auric_gold");
    assert.equal(auric?.exalted, 2112.5);
    assert.equal(auric?.lowConfidence, false);

    // Breachstone (single-side 0 -> 12h mid 340 E + [国服OCR低置信])
    const breachstone = parsed.quotesByKey.get("breachstone");
    assert.equal(breachstone?.exalted, 340);
    assert.equal(breachstone?.lowConfidence, true);
    assert.equal(breachstone?.lowConfidenceTag, CN_OCR_LOW_CONFIDENCE_TAG);

    // Essence of the Breach (error=true, 12h missing -> 24h mid 62 E + [国服OCR低置信])
    const essence = parsed.quotesByKey.get("essence_of_the_breach");
    assert.equal(essence?.exalted, 62);
    assert.equal(essence?.lowConfidence, true);
    assert.ok(essence?.warning?.includes("24h"));

    // Invalid/zero/unknown-unit rows are excluded
    assert.equal(parsed.quotesByKey.has("dead_zero_entry"), false);
    assert.equal(parsed.quotesByKey.has("unknown_unit_entry"), false);

    // Missing Chaos anchor skips 'c'-denominated entries with explicit warning
    const noChaos = parsePoeCurrencySummary(
      [
        {
          category_label: "征服者通货",
          items: [
            {
              item_name: "纯黄之金",
              engname: "Auric Gold",
              latest_buy1: 26,
              latest_sell1: 24,
              buy_avg_12h: 25,
              sell_avg_12h: 24,
              buy_avg_24h: 25,
              sell_avg_24h: 24,
              error: false,
              error_info: "",
              currency_unit: "c",
            },
          ],
        },
      ],
      store,
    );
    assert.equal(noChaos.quotesByKey.has("auric_gold"), false);
    assert.ok(noChaos.warnings.some((w) => w.includes("混沌石(c)")));

    // Uppercase/whitespace currency_unit (" C " / " D ") and chaos_orb quoted in "d"
    const chaosInDivine = parsePoeCurrencySummary(
      [
        {
          category_label: "通货仓库",
          items: [
            {
              item_name: "神圣石",
              engname: "Divine Orb",
              latest_buy1: 1020,
              latest_sell1: 980,
              buy_avg_12h: 1000,
              sell_avg_12h: 1000,
              buy_avg_24h: 1000,
              sell_avg_24h: 1000,
              error: false,
              error_info: "",
              currency_unit: " E ",
            },
            {
              item_name: "混沌石",
              engname: "Chaos Orb",
              latest_buy1: 0.11,
              latest_sell1: 0.09,
              buy_avg_12h: 0.1,
              sell_avg_12h: 0.1,
              buy_avg_24h: 0.1,
              sell_avg_24h: 0.1,
              error: false,
              error_info: "",
              currency_unit: " D ",
            },
          ],
        },
        {
          category_label: "征服者通货",
          items: [
            {
              item_name: "纯黄之金",
              engname: "Auric Gold",
              latest_buy1: 26,
              latest_sell1: 24,
              buy_avg_12h: 25,
              sell_avg_12h: 25,
              buy_avg_24h: 25,
              sell_avg_24h: 25,
              error: false,
              error_info: "",
              currency_unit: " C ",
            },
          ],
        },
      ],
      store,
    );
    assert.equal(chaosInDivine.divineRateEx, 1000);
    assert.equal(chaosInDivine.chaosRateEx, 100);
    const auricFromDChaos = chaosInDivine.quotesByKey.get("auric_gold");
    assert.equal(auricFromDChaos?.exalted, 2500);
    assert.equal(auricFromDChaos?.divine, 2.5);
    assert.equal(Number.isFinite(auricFromDChaos?.exalted), true);

    // Array-root payload caches and replays cleanly via fetchCnPoeCurrencyBook
    await withTempDir(async (cacheDir) => {
      let hits = 0;
      const body = Buffer.from(JSON.stringify(makeArrayRootPoeCurrencyPayload()), "utf8");
      const mockClient = createNetHttpClient({
        cacheDir,
        transport: async (): Promise<HttpResponsePayload> => {
          hits += 1;
          return { status: 200, headers: {}, body };
        },
      });
      const ts = Date.UTC(2027, 0, 2, 11, 5, 0);
      const live = await fetchCnPoeCurrencyBook({ store, client: mockClient, cacheDir, nowMs: ts });
      assert.equal(live.cacheHit, false);
      assert.equal(live.divineRateEx, 975);
      assert.equal(live.quotesByKey.get("auric_gold")?.exalted, 2112.5);
      const cached = await fetchCnPoeCurrencyBook({
        store,
        client: mockClient,
        cacheDir,
        nowMs: ts + 60_000,
      });
      assert.equal(cached.cacheHit, true);
      assert.equal(hits, 1);
      assert.equal(cached.divineRateEx, 975);
    });
  });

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

  it("blocks CN Trade2 gap-fill with 0 HTTP requests when custom env sets POB2_OFFLINE=1 without mutating caller env", async () => {
    await withTempDir(async (cacheDir) => {
      let tradeHits = 0;
      const server = http.createServer((_req, res) => {
        tradeHits += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "should-never-run", total: 0, result: [] }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = getLoopbackPort(server);
      try {
        const callerEnv: NodeJS.ProcessEnv = {
          POB2_OFFLINE: "1",
          POB2_CN_POESESSID: "unit_test_cn_cookie_offline_guard",
          POB2_CN_TRADE_BASE_URL: `http://127.0.0.1:${port}`,
        };

        const book = await resolveAtlasPriceBook({
          store,
          realm: "cn",
          requestedKeys: ["breachlord_sac"],
          cacheDir,
          nowMs: Date.UTC(2026, 11, 24, 17, 0, 0),
          env: callerEnv,
        });

        assert.equal(tradeHits, 0);
        assert.deepEqual(book.missingKeys, ["breachlord_sac"]);
        assert.equal(callerEnv.POB2_CN_POESESSID, "unit_test_cn_cookie_offline_guard");
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it("forwards custom env, proxy, and timeoutMs into CN Trade2 gap-fill client when httpClient is omitted", async () => {
    await withTempDir(async (cacheDir) => {
      let receivedCookie = "";
      let searchHits = 0;
      const server = http.createServer((req, res) => {
        if (req.url?.includes("/api/trade2/search/poe2/")) {
          searchHits += 1;
          receivedCookie = req.headers.cookie ?? "";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_loop", total: 1, result: ["l1"] }));
          return;
        }
        if (req.url?.includes("/api/trade2/fetch/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [
                {
                  id: "l1",
                  listing: {
                    account: { name: "a1" },
                    price: { amount: 1500, currency: "exalted" },
                  },
                  item: { typeLine: "裂隙领主圣器", name: "", ilvl: 80 },
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(makeSamplePoeCurrencyPayload()));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = getLoopbackPort(server);
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        // 1. Custom env (without explicit httpClient) reaches loopback Trade2 server and uses custom timeoutMs
        const book = await resolveAtlasPriceBook({
          store,
          realm: "cn",
          requestedKeys: ["breachlord_sac"],
          cacheDir,
          cnSummaryUrl: `${baseUrl}/api/summary?version=2`,
          nowMs: Date.UTC(2026, 11, 24, 18, 0, 0),
          timeoutMs: 5_000,
          proxy: "http://127.0.0.1:1", // loopback bypasses proxy while validating proxy option forwarding
          env: {
            POB2_CN_POESESSID: "unit_test_cn_cookie_live",
            POB2_CN_TRADE_BASE_URL: baseUrl,
          },
        });
        assert.equal(searchHits, 1);
        assert.equal(receivedCookie, "POESESSID=unit_test_cn_cookie_live");
        assert.equal(book.quotesByKey.get("breachlord_sac")?.exalted, 1500);
        assert.deepEqual(book.missingKeys, []);

        // 2. Unsupported socks5 proxy passed to resolveAtlasPriceBook is rejected by Trade2 gap-fill NetHttpClient
        await assert.rejects(
          () =>
            resolveAtlasPriceBook({
              store,
              realm: "cn",
              requestedKeys: ["breachlord_sac"],
              cacheDir,
              cnSummaryUrl: `${baseUrl}/api/summary?version=2`,
              nowMs: Date.UTC(2026, 11, 24, 18, 5, 0),
              proxy: "socks5://127.0.0.1:1080",
              env: {
                POB2_CN_POESESSID: "unit_test_cn_cookie_socks",
                POB2_CN_TRADE_BASE_URL: baseUrl,
              },
            }),
          /proxy|socks/i,
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it("redacts both raw and URL-encoded POB2_CN_POECURRENCY_TOKEN containing + / = % from transport warnings", async () => {
    await withTempDir(async (cacheDir) => {
      const specialToken = "tok+slash/eq=pct%2Fsecret";
      const encodedToken = encodeURIComponent(specialToken);
      const failingClient = createNetHttpClient({
        cacheDir,
        transport: async (spec: HttpRequestSpec): Promise<HttpResponsePayload> => {
          throw new Error(`connect ECONNREFUSED for ${spec.url} (raw=${specialToken})`);
        },
      });

      const res = await fetchCnPoeCurrencyBook({
        store,
        client: failingClient,
        cacheDir,
        nowMs: Date.UTC(2026, 11, 24, 19, 0, 0),
        env: { POB2_CN_POECURRENCY_TOKEN: specialToken },
      });

      assert.ok(res.warnings.length > 0);
      const joined = res.warnings.join("\n");
      assert.equal(joined.includes(specialToken), false);
      assert.equal(joined.includes(encodedToken), false);
      assert.ok(joined.includes("token=[REDACTED]") || joined.includes("[REDACTED]"));
    });
  });

  it("tests fillCnMissingPricesViaTrade2 directly for socks5/http proxy rejection, timeoutMs, and cacheDir zero-write", async () => {
    await withTempDir(async (cacheDir) => {
      // 1. Unsupported socks5 proxy is rejected directly by fillCnMissingPricesViaTrade2
      await assert.rejects(
        () =>
          fillCnMissingPricesViaTrade2({
            store,
            missingKeys: ["breachlord_sac"],
            league: "Conquerors of Wraeclast",
            divineRateEx: 410,
            chaosRateEx: 24,
            cacheDir,
            proxy: "socks5://127.0.0.1:1080",
            env: {
              POB2_CN_POESESSID: "direct_gap_socks_test",
              POB2_CN_TRADE_BASE_URL: "http://127.0.0.1:19998",
            },
          }),
        /proxy|socks/i,
      );

      // 2. Stalled loopback server triggers custom timeoutMs and degrades cleanly with zero disk cache files
      const stalledServer = http.createServer((_req, _res) => {
        // Intentionally never respond so timeoutMs triggers
      });
      await new Promise<void>((resolve) => stalledServer.listen(0, "127.0.0.1", resolve));
      const stalledPort = getLoopbackPort(stalledServer);
      try {
        const res = await fillCnMissingPricesViaTrade2({
          store,
          missingKeys: ["breachlord_sac"],
          league: "Conquerors of Wraeclast",
          divineRateEx: 410,
          chaosRateEx: 24,
          cacheDir,
          proxy: "http://127.0.0.1:1",
          timeoutMs: 120,
          env: {
            POB2_CN_POESESSID: "direct_gap_timeout_test",
            POB2_CN_TRADE_BASE_URL: `http://127.0.0.1:${stalledPort}`,
          },
        });
        assert.equal(res.attemptedCount, 1);
        assert.equal(res.filledQuotes.size, 0);
        assert.ok(res.warnings.length > 0);
        assert.deepEqual(fs.readdirSync(cacheDir), []);
      } finally {
        stalledServer.closeAllConnections();
        await new Promise<void>((resolve) => stalledServer.close(() => resolve()));
      }
    });
  });
});
