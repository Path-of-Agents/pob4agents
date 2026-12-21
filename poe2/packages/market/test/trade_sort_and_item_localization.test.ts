// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord } from "@pob4agents/core";
import {
  createNetHttpClient,
  type HttpRequestSpec,
  type HttpResponsePayload,
} from "@pob4agents/platform";
import { prepareDualModeQuery } from "../src/trade/complexity.js";
import { alignTrade2MetaItems, createTrade2ItemLocalizer } from "../src/trade/item_localize.js";
import { localizeTrade2QueryForRealm } from "../src/trade/item_localize_loader.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import { GGGRateLimiter } from "../src/trade/live/rate_limiter.js";
import { createTrade2Client } from "../src/trade/live/trade2_client.js";
import { buildBasicSecurableQuery } from "../src/trade/query_builders.js";
import {
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  lockSecurableQuery,
} from "../src/trade/securable.js";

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

describe("@pob4agents/market Trade2 custom sort preservation & strict validation", () => {
  it("preserves valid custom sort across lockSecurableQuery, prepareDualModeQuery (guest/auth/l0), and shortlinks while defaulting omitted sort to price asc", () => {
    const crossbowDpsQuery = lockSecurableQuery({
      query: {
        status: { option: "online" },
        filters: {
          type_filters: { filters: { category: { option: "weapon.crossbow" } } },
          req_filters: { filters: { lvl: { min: 31, max: 45 } } },
          trade_filters: { filters: { price: { option: "exalted", max: 1 } } },
        },
      },
      sort: { "equipment.dps": "desc" },
    });

    assert.equal(crossbowDpsQuery.query.status.option, "securable");
    assert.deepEqual(crossbowDpsQuery.sort, { "equipment.dps": "desc" });

    for (const authTier of ["guest", "auth", "none"] as const) {
      const plan = prepareDualModeQuery(crossbowDpsQuery, {
        realm: "intl",
        league: "Standard",
        authTier,
      });
      assert.deepEqual(plan.l0Query.sort, { "equipment.dps": "desc" });
      assert.equal(plan.l0Query.query.status.option, "securable");
      if (plan.liveQuery !== null) {
        assert.deepEqual(plan.liveQuery.sort, { "equipment.dps": "desc" });
        assert.equal(plan.liveQuery.query.status.option, "securable");
      }
      const decoded = decodeTrade2Shortlink(plan.l0Shortlink);
      assert.deepEqual(decoded.sort, { "equipment.dps": "desc" });
      assert.equal(decoded.query.status.option, "securable");
    }

    const dpsQuery = lockSecurableQuery({
      query: { status: { option: "available" } },
      sort: { dps: "desc" },
    });
    const dpsGuestPlan = prepareDualModeQuery(dpsQuery, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.deepEqual(dpsGuestPlan.liveQuery?.sort, { dps: "desc" });
    assert.equal(dpsGuestPlan.liveQuery?.query.status.option, "securable");

    // Omitted sort defaults to {"price":"asc"} across all modes, and auto shortlink stays gzip_path
    const noSortQuery = lockSecurableQuery({
      query: { status: { option: "any" }, filters: {} },
    });
    assert.equal(noSortQuery.query.status.option, "securable");
    const defaultPlan = prepareDualModeQuery(noSortQuery, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.deepEqual(defaultPlan.liveQuery?.sort, { price: "asc" });
    assert.deepEqual(defaultPlan.l0Query.sort, { price: "asc" });
    const defaultLink = buildTrade2Shortlink("intl", "Standard", defaultPlan.l0Query);
    assert.equal(defaultLink.format, "gzip_path");

    // Weighted Guest L1 still strips weight group and resets statgroup.0 sort to price asc
    const weightedQuery = lockSecurableQuery({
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
    const weightedGuest = prepareDualModeQuery(weightedQuery, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.deepEqual(weightedGuest.liveQuery?.sort, { price: "asc" });
    assert.deepEqual(weightedGuest.l0Query.sort, { "statgroup.0": "desc" });
  });

  it("rejects malformed and prototype-polluting sort objects cleanly without mutating Object.prototype", () => {
    const invalidBodies: readonly unknown[] = [
      { query: { status: { option: "securable" } }, sort: {} },
      { query: { status: { option: "securable" } }, sort: ["asc"] },
      { query: { status: { option: "securable" } }, sort: "desc" },
      { query: { status: { option: "securable" } }, sort: null },
      { query: { status: { option: "securable" } }, sort: { price: "up" } },
      { query: { status: { option: "securable" } }, sort: { "": "asc" } },
      { query: { status: { option: "securable" } }, sort: { " price": "asc" } },
      { query: { status: { option: "securable" } }, sort: { "price\n": "desc" } },
      JSON.parse('{"query":{"status":{"option":"securable"}},"sort":{"__proto__":"desc"}}'),
      JSON.parse('{"query":{"status":{"option":"securable"}},"sort":{"constructor":"asc"}}'),
      JSON.parse('{"query":{"status":{"option":"securable"}},"sort":{"prototype":"desc"}}'),
      JSON.parse(
        '{"query":{"status":{"option":"securable"},"__proto__":{"polluted":true}},"sort":{"price":"asc"}}',
      ),
    ];

    for (const bad of invalidBodies) {
      assert.throws(
        () => lockSecurableQuery(bad),
        (err: unknown) => err instanceof AppError && err.code === "POE2-SCHEMA-INVARIANT",
      );
    }
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
  });

  it("sends custom sort verbatim in Guest L1 HTTP POST and preserves server rank order per seller", async () => {
    const postedBodies: Record<string, unknown>[] = [];
    await withLoopbackServer(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const url = req.url ?? "";
          if (url.includes("/api/trade2/search/")) {
            const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (isRecord(parsed)) {
              postedBodies.push(parsed);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id: "dps_qid_1", total: 2, result: ["high_dps", "low_dps"] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [
                {
                  id: "high_dps",
                  listing: {
                    account: { name: "same_seller" },
                    price: { amount: 2, currency: "exalted" },
                  },
                  item: { name: "Top Crossbow", typeLine: "Alloy Crossbow", ilvl: 42 },
                },
                {
                  id: "low_dps",
                  listing: {
                    account: { name: "same_seller" },
                    price: { amount: 1, currency: "exalted" },
                  },
                  item: { name: "Weak Crossbow", typeLine: "Alloy Crossbow", ilvl: 35 },
                },
              ],
            }),
          );
        });
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-sort-live-");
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
          const queryBody = lockSecurableQuery({
            query: {
              status: { option: "online" },
              filters: {
                type_filters: { filters: { category: { option: "weapon.crossbow" } } },
              },
            },
            sort: { "equipment.dps": "desc" },
          });
          const res = await client.search({ realm: "intl", league: "Standard", queryBody });
          assert.equal(res.tier, "L1");
          assert.equal(res.authTier, "guest");
          assert.deepEqual(res.queryPayload.sort, { "equipment.dps": "desc" });
          assert.equal(res.queryPayload.query.status.option, "securable");
          assert.equal(postedBodies.length, 1);
          assert.deepEqual(postedBodies[0]?.sort, { "equipment.dps": "desc" });
          assert.equal(res.listings.length, 1);
          assert.equal(res.listings[0]?.id, "high_dps");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});

describe("@pob4agents/market tri-realm Trade2 item name & base localization", () => {
  it("localizes Mist Whisper, crossbows, tablets, and waystones across intl/tw/cn using real bundled SSOT & trade2_meta fixtures", async () => {
    const enUniqueQuery = buildBasicSecurableQuery({ name: "Mist Whisper" });

    const twRes = await localizeTrade2QueryForRealm(enUniqueQuery, {
      realm: "tw",
      offline: true,
    });
    assert.equal(twRes.query.query.name, "迷霧低語者");
    assert.equal(twRes.changed, true);
    assert.deepEqual(twRes.warnings, []);
    assert.equal(twRes.query.query.status.option, "securable");

    const cnRes = await localizeTrade2QueryForRealm(enUniqueQuery, {
      realm: "cn",
      offline: true,
    });
    assert.equal(cnRes.query.query.name, "迷雾低语者");
    assert.equal(cnRes.changed, true);
    assert.deepEqual(cnRes.warnings, []);

    const intlRes = await localizeTrade2QueryForRealm(enUniqueQuery, {
      realm: "intl",
      offline: true,
    });
    assert.equal(intlRes.query.query.name, "Mist Whisper");
    assert.deepEqual(intlRes.warnings, []);

    // Target-realm native names pass through unchanged with zero warnings
    const twNative = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "迷霧低語者" }),
      { realm: "tw", offline: true },
    );
    assert.equal(twNative.query.query.name, "迷霧低語者");
    assert.equal(twNative.changed, false);
    assert.deepEqual(twNative.warnings, []);

    const cnNative = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "迷雾低语者" }),
      { realm: "cn", offline: true },
    );
    assert.equal(cnNative.query.query.name, "迷雾低语者");
    assert.equal(cnNative.changed, false);
    assert.deepEqual(cnNative.warnings, []);

    // Cross-realm CJK translation: CN -> TW, TW -> CN, CJK -> INTL
    const cnToTw = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "迷雾低语者" }),
      { realm: "tw", offline: true },
    );
    assert.equal(cnToTw.query.query.name, "迷霧低語者");
    assert.deepEqual(cnToTw.warnings, []);

    const twToCn = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "迷霧低語者" }),
      { realm: "cn", offline: true },
    );
    assert.equal(twToCn.query.query.name, "迷雾低语者");
    assert.deepEqual(twToCn.warnings, []);

    const cnToIntl = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "迷雾低语者" }),
      { realm: "intl", offline: true },
    );
    assert.equal(cnToIntl.query.query.name, "Mist Whisper");
    assert.deepEqual(cnToIntl.warnings, []);

    // Real trade2_meta fixture + tablet/crossbow base localization
    const comboQuery = buildBasicSecurableQuery({
      name: "Clear Skies",
      type: "Delirium Tablet",
    });
    const comboTw = await localizeTrade2QueryForRealm(comboQuery, { realm: "tw", offline: true });
    assert.equal(comboTw.query.query.name, "蒼空");
    assert.equal(comboTw.query.query.type, "譫妄碑牌");
    assert.deepEqual(comboTw.warnings, []);

    const comboCn = await localizeTrade2QueryForRealm(comboQuery, { realm: "cn", offline: true });
    assert.equal(comboCn.query.query.name, "万里晴空");
    assert.equal(comboCn.query.query.type, "惊悸迷雾石板");
    assert.deepEqual(comboCn.warnings, []);

    const waystoneTw = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ type: "Waystone (Tier 15)" }),
      { realm: "tw", offline: true },
    );
    assert.equal(waystoneTw.query.query.type, "換界石（階級 15）");
    assert.deepEqual(waystoneTw.warnings, []);

    const crossbowTw = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ type: "Dyad Crossbow" }),
      { realm: "tw", offline: true },
    );
    assert.equal(crossbowTw.query.query.type, "雙生十字弓");
    assert.deepEqual(crossbowTw.warnings, []);

    const crossbowCn = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ type: "Dyad Crossbow" }),
      { realm: "cn", offline: true },
    );
    assert.equal(crossbowCn.query.query.type, "双联战弩");
    assert.deepEqual(crossbowCn.warnings, []);

    // Script-neutral pair offline fails closed with diagnostic candidates warning (never guesses blindly)
    const ambiguousOffline = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ type: "Alloy Crossbow" }),
      { realm: "tw", offline: true, env: {} },
    );
    assert.equal(ambiguousOffline.query.query.type, "Alloy Crossbow");
    assert.equal(ambiguousOffline.needsLiveMeta, true);
    assert.ok(ambiguousOffline.warnings[0]?.includes("合金十字弓"));
    assert.ok(ambiguousOffline.warnings[0]?.includes("合金战弩"));
  });

  it("handles unknown names and prototype keys safely with clear diagnostic warnings", async () => {
    for (const dangerous of ["__proto__", "constructor", "toString", "Nonexistent Unique 999"]) {
      const res = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: dangerous, type: dangerous }),
        { realm: "tw", offline: true },
      );
      assert.equal(res.query.query.name, dangerous);
      assert.equal(res.query.query.type, dangerous);
      assert.equal(res.changed, false);
      assert.equal(res.warnings.length, 2);
      assert.ok(res.warnings[0]?.includes("Could not localize unique name"));
      assert.ok(res.warnings[1]?.includes("Could not localize base type"));
    }
  });

  it("aligns multi-group Trade2 items per group (skipping DNT) and resolves ambiguous or single-simplified entries via online trade2 items fallback", async () => {
    const intlItems = {
      result: [
        {
          id: "armour",
          entries: [
            { type: "Plated Buckler" },
            { type: "Legacy Inactive Focus" },
            { type: "[DNT] Playtest Armour" },
          ],
        },
        {
          id: "weapon",
          entries: [
            { type: "Dyad Crossbow" },
            { type: "Alloy Crossbow" },
            { type: "Dyad Crossbow", name: "Mist Whisper", flags: { unique: true } },
            { type: "Painted Buckler" },
            { type: "Painted Buckler", name: "Redemption", flags: { unique: true } },
          ],
        },
        {
          id: "jewel",
          entries: [
            { type: "Timeless Jewel" },
            { type: "Timeless Jewel", name: "Undying Hate", flags: { unique: true } },
          ],
        },
      ],
    };
    const twItems = {
      result: [
        {
          id: "armour",
          entries: [{ type: "鋼板輕盾" }],
        },
        {
          id: "weapon",
          entries: [
            { type: "雙生十字弓" },
            { type: "合金十字弓" },
            { type: "雙生十字弓", name: "迷霧低語者", flags: { unique: true } },
            { type: "彩繪輕盾" },
            { type: "彩繪輕盾", name: "救贖", flags: { unique: true } },
          ],
        },
        {
          id: "jewel",
          entries: [
            { type: "永恆珠寶" },
            { type: "永恆珠寶", name: "不朽恨意", flags: { unique: true } },
          ],
        },
      ],
    };
    const cnItems = {
      result: [
        {
          id: "weapon",
          entries: [
            { type: "双联战弩" },
            { type: "合金战弩" },
            { type: "双联战弩", name: "迷雾低语者", flags: { unique: true } },
            { type: "彩绘轻盾" },
            { type: "彩绘轻盾", name: "救赎", flags: { unique: true } },
          ],
        },
      ],
    };

    // Per-group alignment succeeds for weapon & jewel even though armour differs in length!
    const aligned = alignTrade2MetaItems(intlItems, twItems);
    assert.equal(aligned.uniqueEnToLocal.get("Mist Whisper"), "迷霧低語者");
    assert.equal(aligned.uniqueEnToLocal.get("Undying Hate"), "不朽恨意");
    assert.equal(aligned.baseEnToLocal.get("Dyad Crossbow"), "雙生十字弓");

    // Live targetValidUniques disambiguates script-neutral pair ['不朽之恨', '不朽恨意']
    const localizer = createTrade2ItemLocalizer({
      realm: "tw",
      targetItemsDoc: {
        result: [
          {
            id: "jewel",
            entries: [{ type: "永恆珠寶", name: "不朽恨意", flags: { unique: true } }],
          },
        ],
      },
      zhToUnique: { 不朽之恨: "Undying Hate", 不朽恨意: "Undying Hate" },
    });
    const disambiguated = localizer.localizeName("Undying Hate");
    assert.equal(disambiguated.value, "不朽恨意");
    assert.equal(disambiguated.warning, undefined);

    // Offline single-candidate Simplified entries fail closed on tw (needsLiveMeta=true, never emit Simplified)
    const offlineRedemptionTw = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "Redemption", type: "Painted Buckler" }),
      { realm: "tw", offline: true },
    );
    assert.equal(offlineRedemptionTw.query.query.name, "Redemption");
    assert.equal(offlineRedemptionTw.query.query.type, "Painted Buckler");
    assert.equal(offlineRedemptionTw.needsLiveMeta, true);
    assert.equal(offlineRedemptionTw.warnings.length, 2);

    // On cn, Simplified single-candidate entries still resolve offline with zero warnings
    const offlineRedemptionCn = await localizeTrade2QueryForRealm(
      buildBasicSecurableQuery({ name: "Redemption", type: "Painted Buckler" }),
      { realm: "cn", offline: true },
    );
    assert.equal(offlineRedemptionCn.query.query.name, "救赎");
    assert.equal(offlineRedemptionCn.query.query.type, "彩绘轻盾");
    assert.deepEqual(offlineRedemptionCn.warnings, []);

    // Online fallback fetches /api/trade2/data/items for ambiguous pairs, single-simplified TW entries, and cross-realm ambiguous CJK bases
    const tmp = makeTempDir("pob2-loc-online-");
    try {
      const jsonResp = (body: unknown): HttpResponsePayload => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify(body), "utf8"),
      });
      const transport = async (req: HttpRequestSpec): Promise<HttpResponsePayload> => {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/leagues")) {
          return jsonResp({ result: [{ id: "Standard", realm: "poe2" }] });
        }
        if (u.pathname.endsWith("/items")) {
          if (u.hostname.includes("pathofexile.tw")) {
            return jsonResp(twItems);
          }
          if (u.hostname.includes("poe.game.qq.com")) {
            return jsonResp(cnItems);
          }
          return jsonResp(intlItems);
        }
        return jsonResp({ result: [] });
      };
      const httpClient = createNetHttpClient({ transport, cacheDir: tmp, offline: false });

      const liveUndyingTw = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: "Undying Hate" }),
        { realm: "tw", cacheDir: tmp, offline: false, httpClient },
      );
      assert.equal(liveUndyingTw.query.query.name, "不朽恨意");
      assert.deepEqual(liveUndyingTw.warnings, []);

      const liveRedemptionTw = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: "Redemption", type: "Painted Buckler" }),
        { realm: "tw", cacheDir: tmp, offline: false, httpClient },
      );
      assert.equal(liveRedemptionTw.query.query.name, "救贖");
      assert.equal(liveRedemptionTw.query.query.type, "彩繪輕盾");
      assert.deepEqual(liveRedemptionTw.warnings, []);

      // Cross-realm ambiguous CJK input: TW base 合金十字弓 queried on CN triggers live items -> 合金战弩
      const liveCrossRealmCn = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ type: "合金十字弓" }),
        { realm: "cn", cacheDir: tmp, offline: false, httpClient },
      );
      assert.equal(liveCrossRealmCn.query.query.type, "合金战弩");
      assert.deepEqual(liveCrossRealmCn.warnings, []);

      // Cross-realm ambiguous CJK input: CN base 合金战弩 queried on TW triggers live items -> 合金十字弓
      const liveCrossRealmTw = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ type: "合金战弩" }),
        { realm: "tw", cacheDir: tmp, offline: false, httpClient },
      );
      assert.equal(liveCrossRealmTw.query.query.type, "合金十字弓");
      assert.deepEqual(liveCrossRealmTw.warnings, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("skips online meta fetch for unknown CJK on intl and degrades gracefully when online items fetch returns HTTP 500 or network error", async () => {
    const tmp = makeTempDir("pob2-loc-fail-");
    try {
      let intlCalls = 0;
      const countingClient = createNetHttpClient({
        transport: async (): Promise<HttpResponsePayload> => {
          intlCalls += 1;
          return { status: 500, headers: {}, body: Buffer.from("boom", "utf8") };
        },
        cacheDir: tmp,
        offline: false,
      });
      const intlUnknownCjk = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: "完全未知的暗金物品" }),
        { realm: "intl", cacheDir: tmp, offline: false, httpClient: countingClient },
      );
      assert.equal(intlCalls, 0);
      assert.equal(intlUnknownCjk.query.query.name, "完全未知的暗金物品");
      assert.ok(intlUnknownCjk.warnings[0]?.includes("Could not localize unique name"));

      // Online HTTP 500 degrades cleanly without rejecting and preserves offline warning
      const http500Client = createNetHttpClient({
        transport: async (): Promise<HttpResponsePayload> => ({
          status: 500,
          headers: {},
          body: Buffer.from("internal error", "utf8"),
        }),
        cacheDir: tmp,
        offline: false,
      });
      const http500Res = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: "Redemption" }),
        { realm: "tw", cacheDir: tmp, offline: false, httpClient: http500Client },
      );
      assert.equal(http500Res.query.query.name, "Redemption");
      assert.ok(http500Res.warnings[0]?.includes("Redemption"));

      // Online network error degrades cleanly without rejecting and preserves offline warning
      const netErrClient = createNetHttpClient({
        transport: async (): Promise<HttpResponsePayload> => {
          throw new Error("ECONNRESET");
        },
        cacheDir: tmp,
        offline: false,
      });
      const netErrRes = await localizeTrade2QueryForRealm(
        buildBasicSecurableQuery({ name: "Redemption" }),
        { realm: "tw", cacheDir: tmp, offline: false, httpClient: netErrClient },
      );
      assert.equal(netErrRes.query.query.name, "Redemption");
      assert.ok(netErrRes.warnings[0]?.includes("Redemption"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
