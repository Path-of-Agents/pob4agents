// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  COMPLEXITY_BUDGET_AUTH,
  COMPLEXITY_BUDGET_GUEST,
  estimateQueryComplexity,
  MAX_SHARDS_PER_COMMAND,
  prepareDualModeQuery,
  shardCountCandidates,
} from "../src/trade/complexity.js";
import { buildWeightedQueryFromGradients } from "../src/trade/grad_mapper.js";
import { FORBIDDEN_WEIGHTED_STAT_IDS } from "../src/trade/grad_tables.js";
import {
  assertNoCookieCliArgs,
  createTrade2AuthProvider,
  isAllowedRealmCookieTarget,
} from "../src/trade/live/auth_guard.js";
import {
  computeRobustPriceBand,
  deduplicateListingsByAccount,
} from "../src/trade/live/listings_valuation.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { priceSingleItem, recommendForSlot } from "../src/trade/live/single_pricer.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import { loadTrade2MetaBundle, resolveTrade2MetaFixtureDir } from "../src/trade/meta_store.js";
import {
  assertSecurableStatusOnly,
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  lockSecurableQuery,
} from "../src/trade/securable.js";
import { buildAppraiseReport, buildShoppingList } from "../src/trade/shopping_list.js";
import {
  buildControlledMetamorphosisQuery,
  buildFromNothingQuery,
  buildMegalomaniacQuery,
  buildTimeLostJewelQuery,
  buildTimelessJewelQuery,
} from "../src/trade/special_jewels.js";
import { stripConsumablesFromItemRaw } from "../src/trade/strip_consumables.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withLoopbackServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe("@pob4agents/market Trade2 (#22 L0, #21 Live, auth_guard, securable, meta_store)", () => {
  it("permanently hard-locks securable status across queries and Format A/B shortlinks", () => {
    assert.throws(() => assertSecurableStatusOnly("online"));
    assert.throws(() => assertSecurableStatusOnly("available"));
    assert.throws(() => assertSecurableStatusOnly("onlineleague"));
    assert.throws(() => assertSecurableStatusOnly("any"));

    const locked = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          { type: "weight", filters: [{ id: "pseudo.pseudo_total_life", value: { weight: 10 } }] },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });
    assert.equal(locked.query.status.option, "securable");

    // Format A (gzip_path) & Format B (query_json) decode roundtrip with securable intact
    const linkA = buildTrade2Shortlink("intl", "Standard", locked, { format: "gzip_path" });
    assert.equal(linkA.format, "gzip_path");
    assert.equal(decodeTrade2Shortlink(linkA.url).query.status.option, "securable");

    const linkB = buildTrade2Shortlink("cn", "Standard", locked, { format: "query_json" });
    assert.equal(linkB.format, "query_json");
    assert.ok(linkB.url.startsWith("https://poe.game.qq.com/trade2/search/poe2/"));
    assert.equal(decodeTrade2Shortlink(linkB.url).query.status.option, "securable");

    // Format B > 1900 chars trims tail weights cleanly to <= 1800 chars
    const hugeFilters = Array.from({ length: 45 }, (_, i) => ({
      id: `explicit.stat_${1000000000 + i}`,
      value: { weight: 100 - i },
    }));
    const hugeQuery = lockSecurableQuery({
      query: { status: { option: "securable" }, stats: [{ type: "weight", filters: hugeFilters }] },
      sort: { "statgroup.0": "desc" },
    });
    const trimmed = buildTrade2Shortlink("intl", "Standard", hugeQuery, { format: "query_json" });
    assert.ok(trimmed.trimmedTailWeights > 0);
    assert.ok(trimmed.url.length <= 1800, `Expected <=1800 chars, got ${trimmed.url.length}`);
  });

  it("enforces auth_guard env purge, strict host whitelists, non-loopback CN override block, and zero CLI cookies", () => {
    assert.throws(
      () => assertNoCookieCliArgs(["trade", "search", "--poesessid=abc123"]),
      (err: unknown) => err instanceof AppError && err.code === "POE2-COOKIE-LEAK-BLOCK",
    );
    assert.throws(
      () => assertNoCookieCliArgs(["--cookie", "POESESSID=abc"]),
      (err: unknown) => err instanceof AppError && err.code === "POE2-COOKIE-LEAK-BLOCK",
    );

    const fakeEnv: NodeJS.ProcessEnv = {
      POB2_POESESSID: "INTL_SECRET_TOKEN_111",
      POB2_POE_COOKIE: "COMPAT_SECRET_222",
      POB2_CN_POESESSID: "CN_SECRET_TOKEN_333",
      POB2_CN_TRADE_BASE_URL: "https://evil.example.com",
    };
    const auth = createTrade2AuthProvider({ env: fakeEnv, secretsPath: null });

    // Immediate process.env purge!
    assert.equal(fakeEnv.POB2_POESESSID, undefined);
    assert.equal(fakeEnv.POB2_POE_COOKIE, undefined);
    assert.equal(fakeEnv.POB2_CN_POESESSID, undefined);

    // Non-loopback POB2_CN_TRADE_BASE_URL MUST be blocked when POB2_CN_POESESSID is set!
    const cnHeaders = auth.resolveRequestHeaders(
      "cn",
      "https://evil.example.com/api/trade2/search/poe2/S",
    );
    assert.equal(cnHeaders.ok, false);
    assert.equal(cnHeaders.degradedReason, "host_rejected");
    assert.equal(cnHeaders.headers.Cookie, undefined);

    // Cross-realm host whitelist strictly rejects wrong host!
    assert.equal(
      isAllowedRealmCookieTarget("intl", "https://www.pathofexile.com/api/trade2/search", null),
      true,
    );
    assert.equal(
      isAllowedRealmCookieTarget("intl", "https://poe.game.qq.com/api/trade2/search", null),
      false,
    );
    assert.equal(
      isAllowedRealmCookieTarget("cn", "https://www.pathofexile.com/api/trade2/search", null),
      false,
    );
    assert.equal(
      isAllowedRealmCookieTarget("cn", "https://poe.game.qq.com/api/trade2/search", null),
      true,
    );

    const crossRealm = auth.resolveRequestHeaders(
      "intl",
      "https://poe.game.qq.com/api/trade2/search/poe2/S",
    );
    assert.equal(crossRealm.ok, false);
    assert.equal(crossRealm.degradedReason, "host_rejected");
    assert.equal(crossRealm.headers.Cookie, undefined);
  });

  it("degrades cleanly on loopback HTTP 401 for BOTH CN and INTL with zero cookie leakage", async () => {
    const cnCookie = "CN_LOOPBACK_SECRET_XYZ789";
    const intlCookie = "INTL_LOOPBACK_SECRET_ABC456";
    const receivedRequests: Array<{ url: string; cookie: string | undefined; body: string }> = [];

    await withLoopbackServer(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const cookie = req.headers.cookie;
          receivedRequests.push({ url: req.url ?? "", cookie, body });

          // CN realm: always returns 401
          if ((req.url ?? "").includes("/cn-realm/")) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 8, message: "Unauthorized" } }));
            return;
          }
          // INTL realm: 401 with cookie, 200 on guest retry without cookie!
          if (cookie !== undefined) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: "Logging in required" } }));
            return;
          }
          if ((req.url ?? "").includes("/api/trade2/search/")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id: "guest_qid_1", total: 1, result: ["item_1"] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [
                {
                  id: "item_1",
                  listing: {
                    account: { name: "seller_a" },
                    price: { amount: 25, currency: "exalted" },
                  },
                  item: {
                    name: "Test Ring",
                    typeLine: "Amethyst Ring",
                    ilvl: 82,
                    explicitMods: ["+70 to maximum Life"],
                  },
                },
              ],
            }),
          );
        });
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-t2-401-");
        try {
          const makeLimiter = (realm: "intl" | "tw" | "cn") =>
            new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true });

          // 1) CN 401 test via POB2_CN_TRADE_BASE_URL loopback
          const cnEnv: NodeJS.ProcessEnv = {
            POB2_CN_POESESSID: cnCookie,
            POB2_CN_TRADE_BASE_URL: `${baseUrl}/cn-realm`,
          };
          const cnAuth = createTrade2AuthProvider({ env: cnEnv, secretsPath: null });
          assert.equal(cnEnv.POB2_CN_POESESSID, undefined);

          const cnClient = createTrade2Client({
            authProvider: cnAuth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: makeLimiter,
          });
          const queryBody = lockSecurableQuery({
            query: {
              status: { option: "securable" },
              stats: [
                {
                  type: "weight",
                  filters: [{ id: "pseudo.pseudo_total_life", value: { weight: 10 } }],
                },
              ],
            },
            sort: { "statgroup.0": "desc" },
          });
          const cnRes = await cnClient.search({ realm: "cn", league: "Standard", queryBody });
          assert.equal(cnRes.tier, "L0");
          assert.equal(cnRes.authFallback, true);
          assert.equal(cnRes.httpStatus, 401);
          assert.equal(cnRes.degradedReason, "cn_session_expired");
          assert.ok(!JSON.stringify(cnRes).includes(cnCookie));

          // 2) INTL 401 -> seamless Guest L1 fallback (zero weight group sent on Guest retry!)
          const intlEnv: NodeJS.ProcessEnv = { POB2_POESESSID: intlCookie };
          const intlAuth = createTrade2AuthProvider({
            env: intlEnv,
            secretsPath: null,
            testLoopbackBaseUrls: { intl: baseUrl },
          });
          assert.equal(intlEnv.POB2_POESESSID, undefined);

          const intlClient = createTrade2Client({
            authProvider: intlAuth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: makeLimiter,
          });
          const intlRes = await intlClient.search({
            realm: "intl",
            league: "Standard",
            queryBody,
            maxSearchPosts: 2,
          });
          assert.equal(intlRes.tier, "L1");
          assert.equal(intlRes.authTier, "guest");
          assert.equal(intlRes.authFallback, true);
          assert.equal(intlRes.degradedReason, "intl_session_expired");
          assert.equal(intlRes.listings.length, 1);
          assert.ok(!JSON.stringify(intlRes).includes(intlCookie));

          // Verify Guest retry payload contained ZERO weight groups & retained securable!
          const guestSearchReq = receivedRequests.find(
            (r) =>
              r.url.includes("/api/trade2/search/") &&
              !r.url.includes("/cn-realm/") &&
              r.cookie === undefined,
          );
          assert.ok(guestSearchReq !== undefined);
          assert.ok(!guestSearchReq.body.includes('"type":"weight"'));
          assert.ok(guestSearchReq.body.includes('"option":"securable"'));
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("enforces dual-mode complexity budgets, Stage 3 sharding cap, 24-dim grad pitfalls, and consumable stripping", () => {
    const grad = buildWeightedQueryFromGradients(
      {
        flat_life: { relDpsPerUnit: 0, relEhpPerUnit: 0.004 },
        flat_es: { relDpsPerUnit: 0, relEhpPerUnit: 0.005 },
        minus_enemy_res: { relDpsPerUnit: 0.02, relEhpPerUnit: 0 },
        inc_damage: { relDpsPerUnit: 0.015, relEhpPerUnit: 0 },
        gem_level: { relDpsPerUnit: 0.08, relEhpPerUnit: 0 },
      },
      {
        slot: "Body Armour",
        isMinion: true,
        currentEquipmentDefences: { es: 600 },
        loadBearing: {
          slot: "Body Armour",
          resistDeficits: { Fire: { beforeSlack: 10, afterSlack: -25, lost: 35 } },
          attributeDeficits: { Int: 22 },
        },
      },
      { overcapBufferPct: 10 },
    );
    assert.equal(grad.queryPayload.query.status.option, "securable");
    assert.ok(
      grad.skippedDimensions.some((s) => s.includes("flat_es:armour_uses_equipment_filters_es")),
    );
    assert.ok(grad.skippedDimensions.some((s) => s.includes("minus_enemy_res:minion_excluded")));
    for (const forbidden of FORBIDDEN_WEIGHTED_STAT_IDS) {
      assert.equal(grad.weightsByStatId[forbidden], undefined);
    }
    assert.ok(grad.loadBearingConstraints.includes("FireRes>=35"));
    assert.ok(grad.loadBearingConstraints.includes("Int>=22"));

    // Dual-mode complexity precheck
    const authPlan = prepareDualModeQuery(grad.queryPayload, {
      realm: "intl",
      league: "Standard",
      authTier: "auth",
    });
    assert.equal(authPlan.mode, "auth_l1");
    assert.ok(authPlan.complexity.estimated <= COMPLEXITY_BUDGET_AUTH);

    const guestPlan = prepareDualModeQuery(grad.queryPayload, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.equal(guestPlan.mode, "guest_l1");
    assert.ok(guestPlan.liveQuery !== null);
    assert.equal(
      (guestPlan.liveQuery?.query.stats ?? []).some((g) => g.type === "weight"),
      false,
    );
    assert.ok(guestPlan.complexity.estimated <= COMPLEXITY_BUDGET_GUEST);

    // Stage 3 sharding caps live shards at MAX_SHARDS_PER_COMMAND = 4
    const manyCandidates = Array.from({ length: 180 }, (_, i) => ({
      id: `explicit.stat_${2000000 + i}`,
    }));
    const sharded = shardCountCandidates({
      baseQuery: lockSecurableQuery({ query: { status: { option: "securable" }, stats: [] } }),
      candidates: manyCandidates,
      minMatch: 1,
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.ok(sharded.liveShards.length <= MAX_SHARDS_PER_COMMAND);
    assert.ok(sharded.overflowL0Shortlinks.length > 0);
    assert.ok(
      sharded.liveShards.every(
        (s) => estimateQueryComplexity(s).estimated <= COMPLEXITY_BUDGET_GUEST,
      ),
    );

    // Strip replaceable {rune} & unlocked anoint while protecting Corrupted & socket-bound runes!
    const rareAmulet = `Rarity: RARE
Tempest Torc
Solar Amulet
Rune: Iron Rune
{rune}+20% increased Armour
{enchant}Allocates Overwhelming Strike
+80 to maximum Life`;
    const strippedRare = stripConsumablesFromItemRaw(rareAmulet, {
      instillRecipes: new Map([
        ["Overwhelming Strike", ["Distilled Ire", "Distilled Greed", "Distilled Envy"]],
      ]),
    });
    assert.equal(strippedRare.strippedRunes.length, 1);
    assert.equal(strippedRare.strippedAnointNotable, "Overwhelming Strike");
    assert.equal(strippedRare.anointEmotions.length, 3);
    assert.ok(!strippedRare.cleanedRawText.includes("{rune}"));
    assert.ok(!strippedRare.cleanedRawText.includes("Allocates Overwhelming Strike"));

    const corruptedAmulet = `${rareAmulet}\nCorrupted`;
    const strippedCorrupted = stripConsumablesFromItemRaw(corruptedAmulet);
    assert.equal(strippedCorrupted.isAnointLocked, true);
    assert.equal(strippedCorrupted.strippedAnointNotable, null);
    assert.equal(strippedCorrupted.lockedAnointNotable, "Overwhelming Strike");

    const boundItem = `Rarity: RARE
Bound Staff
Voltaic Staff
Rune: Soul Core of Tacati
{rune}+7% to Chaos Resistance`;
    const strippedBound = stripConsumablesFromItemRaw(boundItem);
    assert.equal(strippedBound.strippedRunes.length, 0);
    assert.deepEqual(strippedBound.preservedBoundRunes, ["Soul Core of Tacati"]);
  });

  it("generates #22 L0 shopping-list & appraise, special jewels (literal |), and L1 price/recommend with dedupe + bait filter", async () => {
    const shopping = buildShoppingList({
      realm: "cn",
      league: "Standard",
      maxLevel: 85,
      currency: "divine",
      priceBook: {
        league: "Standard",
        divineRateEx: 400,
        chaosRateEx: 10,
        pricesByKey: { exalted_orb: 1, chaos_orb: 10, divine_orb: 400 },
        quotesByKey: {},
        sourceSummary: "ggg_cx_api",
        stale: false,
        hoursAggregated: [1_700_000_000],
        warnings: [],
      },
      gradients: { flat_life: { relDpsPerUnit: 0, relEhpPerUnit: 0.005 } },
      buildContext: { isSpell: true },
      instillRecipes: new Map([
        ["Pure Power", ["Distilled Ire", "Distilled Ire", "Distilled Greed"]],
      ]),
      items: [
        {
          slot: "Amulet",
          name: "Solar Amulet",
          baseType: "Solar Amulet",
          rarity: "Rare",
          rawText:
            "Rarity: RARE\nTest\nSolar Amulet\nRune: Iron Rune\n{rune}+20% Armour\n{enchant}Allocates Pure Power\n+70 to maximum Life",
        },
      ],
      gems: [{ name: "Spark", isSupport: false, level: 21, levelReq: 90, quality: 20 }],
    });
    assert.equal(shopping.tier, "L0");
    assert.equal(shopping.searchApiCalls, 0);
    assert.equal(shopping.economyBasis, "intl_cx_reference");
    assert.equal(shopping.items.length, 1);
    assert.ok(shopping.consumables.length >= 2);
    assert.equal(shopping.gemLevelAlerts.length, 1);

    const appraise = buildAppraiseReport({
      realm: "intl",
      league: "Standard",
      gradients: {},
      buildContext: {},
      items: [
        {
          slot: "Belt",
          name: "Ingenuity",
          baseType: "Utility Belt",
          rarity: "Unique",
          rawText:
            "Rarity: UNIQUE\nIngenuity\nUtility Belt\n30% increased bonuses gained from Equipped Rings",
        },
      ],
    });
    assert.equal(appraise.tier, "L0");
    assert.equal(appraise.searchApiCalls, 0);
    assert.equal(appraise.unpricedUniqueSlots.length, 1);
    assert.ok(appraise.unpricedUniqueSlots[0]?.tradeUrl.includes("www.pathofexile.com"));

    // Special jewels: Megalomaniac preserves literal `|` in explicit.stat_2954116742|<hash>
    const mega = buildMegalomaniacQuery(["12345", "67890"], { realm: "intl", league: "Standard" });
    assert.equal(mega.queryPayload.query.status.option, "securable");
    assert.equal(
      mega.queryPayload.query.stats?.[0]?.filters[0]?.id,
      "explicit.stat_2954116742|12345",
    );

    const fromNothing = buildFromNothingQuery(1001, { realm: "intl", league: "Standard" });
    assert.equal(fromNothing.queryPayload.query.status.option, "securable");
    const cm = buildControlledMetamorphosisQuery(2, { realm: "intl", league: "Standard" });
    assert.equal(cm.queryPayload.query.status.option, "securable");
    const tl = buildTimeLostJewelQuery(3, [], { realm: "intl", league: "Standard" });
    assert.equal(tl.queryPayload.query.status.option, "securable");
    const timeless = buildTimelessJewelQuery("Vorana", {
      realm: "intl",
      league: "Standard",
      seed: 1234,
    });
    assert.ok((timeless.r01Disclosure ?? "").includes("R-01"));

    // Same-account dedupe & 0.5x bait outlier filter
    const makeRow = (id: string, accountKey: string, priceEx: number) => ({
      id,
      accountKey,
      name: "X",
      baseType: "Ring",
      rarity: "Rare",
      ilvl: 80,
      corrupted: false,
      priceAmount: priceEx,
      priceCurrency: "exalted",
      priceEx,
      goldFee: 1000,
      indexed: "",
      mods: [],
      statValuesById: {},
    });
    const dedup = deduplicateListingsByAccount([
      makeRow("a1", "bait_bot", 10),
      makeRow("a2", "bait_bot", 12),
      makeRow("b1", "real_1", 100),
      makeRow("c1", "real_2", 110),
      makeRow("d1", "real_3", 120),
    ]);
    assert.equal(dedup.distinctAccounts, 4);
    assert.equal(dedup.rows.length, 4);
    const band = computeRobustPriceBand(dedup.rows);
    assert.equal(band.outlierSuspectedCount, 1);
    assert.equal(band.sampleCount, 3);
    assert.equal(band.floorEx, 105);
    assert.equal(band.medianEx, 110);

    // Live priceSingleItem & recommendForSlot over loopback
    await withLoopbackServer(
      (req, res) => {
        if ((req.url ?? "").includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_live", total: 2, result: ["l1", "l2"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              {
                id: "l1",
                listing: { account: { name: "acc1" }, price: { amount: 40, currency: "exalted" } },
                item: {
                  name: "R1",
                  typeLine: "Amethyst Ring",
                  ilvl: 82,
                  explicitMods: ["+80 to maximum Life"],
                },
              },
              {
                id: "l2",
                listing: { account: { name: "acc2" }, price: { amount: 60, currency: "exalted" } },
                item: {
                  name: "R2",
                  typeLine: "Ruby Ring",
                  ilvl: 83,
                  explicitMods: ["+90 to maximum Life"],
                },
              },
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-t2-live-");
        try {
          const auth = createTrade2AuthProvider({
            env: {},
            secretsPath: null,
            testLoopbackBaseUrls: { intl: baseUrl },
          });
          const client = createTrade2Client({
            authProvider: auth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (realm) =>
              new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true }),
          });
          const q = lockSecurableQuery({ query: { status: { option: "securable" }, stats: [] } });
          const priced = await priceSingleItem({
            realm: "intl",
            league: "Standard",
            queryBody: q,
            client,
          });
          assert.equal(priced.tier, "L1");
          assert.equal(priced.minPrice, 50);

          const rec = await recommendForSlot({
            slot: "Ring 1",
            realm: "intl",
            league: "Standard",
            queryBody: q,
            client,
            evaluateItems: async (items) =>
              items.map((it, idx) => ({
                id: it.id,
                valid: true,
                reason: "ok",
                scoreDelta: idx === 1 ? 0.12 : 0.05,
                dpsPct: 3.5,
                ehpPct: 2.0,
              })),
          });
          assert.equal(rec.tier, "L1");
          assert.equal(rec.results[0]?.id, "l2");
          assert.equal(rec.byBase.length, 2);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("loads 3-realm Trade2 metadata bundles via fixture dir (intl/tw/cn) with English fallback", async () => {
    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null, "Expected the checkout's assets/data/trade2_meta to exist");

    for (const realm of ["intl", "tw", "cn"] as const) {
      const bundle = await loadTrade2MetaBundle(realm, { fixtureDir });
      assert.equal(bundle.realm, realm);
      assert.equal(bundle.source, "fixture");
      assert.ok(bundle.statTextById.size > 0);
      assert.ok(bundle.intlStatTextById.size > 0);
      assert.ok(bundle.league.length > 0);
    }

    // The snapshot is found only inside the located asset root: the SEA's assets/ssot beside the
    // executable wins over the checkout this test runs in.
    const tmpPack = makeTempDir("pob2-trade2-packaged-");
    const stageAssetRoot = (root: string, withSnapshot: boolean): string => {
      for (const rel of [
        path.join("lua", "headless_runner.lua"),
        path.join("data", "mechanics_facts.json"),
        path.join("data", "modsview_weights.json.gz"),
      ]) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), "", "utf8");
      }
      const metaDir = path.join(root, "data", "trade2_meta");
      if (withSnapshot) {
        fs.mkdirSync(metaDir, { recursive: true });
        fs.writeFileSync(path.join(metaDir, "intl_stats.json"), '{"result":[]}', "utf8");
      }
      return metaDir;
    };
    try {
      const packedMeta = stageAssetRoot(path.join(tmpPack, "assets", "ssot"), true);
      const resolvedDirect = resolveTrade2MetaFixtureDir({
        execPath: path.join(tmpPack, "pob2.exe"),
        env: {},
      });
      assert.equal(resolvedDirect, packedMeta);

      const resolvedSibling = resolveTrade2MetaFixtureDir({
        execPath: path.join(tmpPack, "bin", "pob2.exe"),
        env: {},
      });
      assert.equal(resolvedSibling, packedMeta);

      // An explicit POB2_ASSETS_DIR wins over the executable's bundle.
      const explicitAssets = path.join(tmpPack, "explicit");
      const explicitMeta = stageAssetRoot(explicitAssets, true);
      assert.equal(
        resolveTrade2MetaFixtureDir({
          execPath: path.join(tmpPack, "pob2.exe"),
          env: { POB2_ASSETS_DIR: explicitAssets },
        }),
        explicitMeta,
      );
      // An asset root without a snapshot is not papered over by another root's, and the
      // pre-move location beside data/ is no longer read.
      const bareAssets = path.join(tmpPack, "bare");
      stageAssetRoot(bareAssets, false);
      fs.mkdirSync(path.join(bareAssets, "trade2_meta"), { recursive: true });
      fs.writeFileSync(path.join(bareAssets, "trade2_meta", "intl_stats.json"), "{}", "utf8");
      assert.equal(
        resolveTrade2MetaFixtureDir({
          execPath: path.join(tmpPack, "pob2.exe"),
          env: { POB2_ASSETS_DIR: bareAssets },
        }),
        null,
      );
      // POB2_META_FIXTURE_DIR resolves against cwd, and a missing one is not replaced by a fallback.
      assert.equal(
        resolveTrade2MetaFixtureDir({ env: { POB2_META_FIXTURE_DIR: "explicit" }, cwd: tmpPack }),
        explicitAssets,
      );
      assert.equal(
        resolveTrade2MetaFixtureDir({ env: { POB2_META_FIXTURE_DIR: "nope" }, cwd: tmpPack }),
        null,
      );
    } finally {
      fs.rmSync(tmpPack, { recursive: true, force: true });
    }
  });
});
