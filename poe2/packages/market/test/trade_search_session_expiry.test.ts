// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import {
  hasExpiryWarning,
  hasRealmExpiryWarning,
  LINE_BREAK_RE,
  makeHeavyWeightQuery,
  makeListing,
  makeQuery,
  makeTempDir,
  makeTradeClient,
  withLoopbackServer,
} from "./support/trade_loopback_helpers.js";

describe("@pob4agents/market Trade2 search session expiry and code 2 alignment", () => {
  it("expires configured session on search 401/403/code=8 by realm and emits zero expiry warning for guest", async () => {
    const secretIntl = "SUPER_SECRET_INTL_SESS_998877";
    const secretCn = "SUPER_SECRET_CN_SESS_445566";
    let mode: "always_403" | "auth_401" | "auth_code8" = "always_403";

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (url.includes("/api/trade2/search/")) {
          if (mode === "always_403") {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: { code: 8, message: `Forbidden ${cookie ?? "anonymous"}` },
              }),
            );
            return;
          }
          if (cookie !== undefined && mode === "auth_401") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 8, message: `Denied ${cookie}` } }));
            return;
          }
          if (cookie !== undefined && mode === "auth_code8") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 8, message: `Unauthorized ${cookie}` } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_guest_ok", total: 1, result: ["item_ok"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_ok", "guest_seller")] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-search-auth-");
        try {
          const queryBody = makeQuery();

          mode = "always_403";
          const intl403 = await makeTradeClient(tmp, baseUrl, {
            POB2_POESESSID: secretIntl,
          }).search({ realm: "intl", league: "Standard", queryBody });
          assert.equal(intl403.authFallback, true);
          assert.equal(intl403.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(intl403.warnings, "POB2_POESESSID"), true);
          assert.equal(JSON.stringify(intl403).includes(secretIntl), false);

          const cn403 = await makeTradeClient(
            tmp,
            baseUrl,
            { POB2_CN_POESESSID: secretCn, POB2_CN_TRADE_BASE_URL: baseUrl },
            "cn",
          ).search({ realm: "cn", league: "Standard", queryBody });
          assert.equal(cn403.tier, "L0");
          assert.equal(cn403.authFallback, true);
          assert.equal(cn403.degradedReason, "cn_session_expired");
          assert.equal(hasRealmExpiryWarning(cn403.warnings, "POB2_CN_POESESSID"), true);
          assert.equal(JSON.stringify(cn403).includes(secretCn), false);

          const guest403 = await makeTradeClient(tmp, baseUrl, {}).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(guest403.tier, "L0");
          assert.equal(guest403.authFallback, false);
          assert.equal(guest403.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(guest403.warnings), false);

          for (const nextMode of ["auth_401", "auth_code8"] as const) {
            mode = nextMode;
            const intlRes = await makeTradeClient(tmp, baseUrl, {
              POB2_POESESSID: secretIntl,
            }).search({ realm: "intl", league: "Standard", queryBody, maxSearchPosts: 2 });
            assert.equal(intlRes.tier, "L1");
            assert.equal(intlRes.authTier, "guest");
            assert.equal(intlRes.authFallback, true);
            assert.equal(intlRes.degradedReason, "intl_session_expired");
            assert.equal(hasRealmExpiryWarning(intlRes.warnings, "POB2_POESESSID"), true);
            assert.equal(JSON.stringify(intlRes).includes(secretIntl), false);

            const cnRes = await makeTradeClient(
              tmp,
              baseUrl,
              { POB2_CN_POESESSID: secretCn, POB2_CN_TRADE_BASE_URL: baseUrl },
              "cn",
            ).search({ realm: "cn", league: "Standard", queryBody });
            assert.equal(cnRes.tier, "L0");
            assert.equal(cnRes.authTier, "none");
            assert.equal(cnRes.authFallback, true);
            assert.equal(cnRes.degradedReason, "cn_session_expired");
            assert.equal(hasRealmExpiryWarning(cnRes.warnings, "POB2_CN_POESESSID"), true);
            assert.equal(JSON.stringify(cnRes).includes(secretCn), false);
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("preserves auth session on generic search code=2 across INTL and CN (unknown stat, exhausted complexity, non-login wording)", async () => {
    const intlSecret = "SEARCH_CODE2_KEEP_ALIVE_3344";
    const cnSecret = "CN_SEARCH_CODE2_KEEP_ALIVE_5511";
    let failMessage: string | null = "Unknown stat filter";
    let searchHits = 0;
    const observedCookies: Array<string | undefined> = [];

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        observedCookies.push(cookie);
        if (url.includes("/api/trade2/search/")) {
          searchHits += 1;
          if (failMessage !== null) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: failMessage } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_auth_ok", total: 1, result: ["item_auth"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              makeListing("item_auth", cookie !== undefined ? "auth_seller" : "guest_seller"),
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-search-code2-generic-");
        try {
          const intlClient = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret });
          for (const msg of [
            "Unknown stat filter",
            "Invalid auth session",
            "Author not found in catalog in index",
            "Authenticated rate bucket mismatch",
          ]) {
            failMessage = msg;
            const degraded = await intlClient.search({
              realm: "intl",
              league: "Standard",
              queryBody: makeQuery(),
            });
            assert.equal(degraded.tier, "L0", `Expected L0 for '${msg}'`);
            assert.equal(degraded.authTier, "auth");
            assert.equal(degraded.authFallback, false);
            assert.equal(degraded.httpStatus, 400);
            assert.equal(degraded.degradedReason, "http_error");
            assert.equal(hasExpiryWarning(degraded.warnings), false);
            assert.equal(intlClient.getAuthTier("intl"), "auth");
          }

          // Pure complexity error exhausting retry caps (15 -> 12 -> 6) keeps auth alive
          searchHits = 0;
          failMessage = "Query is too complex. Please reduce the number of filters.";
          const complexRes = await intlClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
            maxSearchPosts: 3,
          });
          assert.equal(searchHits, 3);
          assert.equal(complexRes.tier, "L0");
          assert.equal(complexRes.authTier, "auth");
          assert.equal(complexRes.authFallback, false);
          assert.equal(complexRes.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(complexRes.warnings), false);
          assert.equal(intlClient.getAuthTier("intl"), "auth");

          // Follow-up INTL search still sends Cookie and completes Auth L1
          observedCookies.length = 0;
          failMessage = null;
          const intlRecovered = await intlClient.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(intlRecovered.tier, "L1");
          assert.equal(intlRecovered.authTier, "auth");
          assert.equal(intlRecovered.authFallback, false);
          assert.equal(intlRecovered.listings[0]?.accountKey, "auth_seller");
          assert.equal(observedCookies.length, 2);
          assert.equal(
            observedCookies.every((c) => c === `POESESSID=${intlSecret}`),
            true,
          );

          // CN generic code=2 ("未知属性" / "Invalid query") keeps POB2_CN_POESESSID alive
          const cnClient = makeTradeClient(
            tmp,
            baseUrl,
            { POB2_CN_POESESSID: cnSecret, POB2_CN_TRADE_BASE_URL: baseUrl },
            "cn",
          );
          for (const msg of ["未知属性", "Invalid query"]) {
            failMessage = msg;
            const cnDegraded = await cnClient.search({
              realm: "cn",
              league: "Standard",
              queryBody: makeQuery(),
            });
            assert.equal(cnDegraded.tier, "L0");
            assert.equal(cnDegraded.authTier, "auth");
            assert.equal(cnDegraded.authFallback, false);
            assert.equal(cnDegraded.degradedReason, "http_error");
            assert.equal(hasExpiryWarning(cnDegraded.warnings), false);
            assert.equal(cnClient.getAuthTier("cn"), "auth");
          }
          observedCookies.length = 0;
          failMessage = null;
          const cnRecovered = await cnClient.search({
            realm: "cn",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(cnRecovered.tier, "L1");
          assert.equal(cnRecovered.authTier, "auth");
          assert.equal(cnRecovered.authFallback, false);
          assert.equal(observedCookies.length, 2);
          assert.equal(
            observedCookies.every((c) => c === `POESESSID=${cnSecret}`),
            true,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("expires auth session on search code=2 with EN, CN, or TW login/auth wording without wasting complexity retries", async () => {
    const intlSecret = "SEARCH_CODE2_EXPIRED_5566";
    const cnSecret = "CN_SEARCH_CODE2_EXPIRED_6677";
    let authErrorMessage = "";
    let authSearchHits = 0;

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (url.includes("/api/trade2/search/")) {
          if (cookie !== undefined) {
            authSearchHits += 1;
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: authErrorMessage } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_guest_fallback", total: 1, result: ["item_guest"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_guest", "guest_seller")] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-search-code2-auth-");
        try {
          for (const msg of [
            "Query is too complex. Try logging in to increase your limit.",
            "You are not authorized to access this search.",
            "Query is too complex; you are not authorized for this tier.",
            "Query is too complex; you must be logged in.",
            "Authorization is invalid. Please Re-Log",
            "Query is too complex. Please Re-Log.",
          ]) {
            authSearchHits = 0;
            authErrorMessage = msg;
            const client = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret });
            const res = await client.search({
              realm: "intl",
              league: "Standard",
              queryBody: makeHeavyWeightQuery(15),
              maxSearchPosts: 2,
            });
            assert.equal(authSearchHits, 1, `Expected single auth attempt for '${msg}'`);
            assert.equal(res.tier, "L1");
            assert.equal(res.authTier, "guest");
            assert.equal(res.authFallback, true);
            assert.equal(res.degradedReason, "intl_session_expired");
            assert.equal(res.listings[0]?.accountKey, "guest_seller");
            assert.equal(hasRealmExpiryWarning(res.warnings, "POB2_POESESSID"), true);
            assert.equal(JSON.stringify(res).includes(intlSecret), false);
            assert.equal(client.getAuthTier("intl"), "guest");
          }

          // TW localized wording (including Traditional Chinese "登入" and "登錄")
          for (const msg of ["請先登入", "請先登錄", "登入已過期", "未登入", "未授權"]) {
            authSearchHits = 0;
            authErrorMessage = msg;
            const twClient = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret }, "tw");
            const twRes = await twClient.search({
              realm: "tw",
              league: "Standard",
              queryBody: makeHeavyWeightQuery(15),
              maxSearchPosts: 2,
            });
            assert.equal(authSearchHits, 1, `Expected single TW auth attempt for '${msg}'`);
            assert.equal(twRes.tier, "L1");
            assert.equal(twRes.authTier, "guest");
            assert.equal(twRes.authFallback, true);
            assert.equal(twRes.degradedReason, "intl_session_expired");
            assert.equal(hasRealmExpiryWarning(twRes.warnings, "POB2_POESESSID"), true);
            assert.equal(twClient.getAuthTier("tw"), "guest");
          }

          // CN localized & Re-Log wording degrade cleanly to L0 cn_session_expired
          for (const msg of ["请先登录", "登录已过期", "未授权", "Please Re-Log"]) {
            authSearchHits = 0;
            authErrorMessage = msg;
            const cnClient = makeTradeClient(
              tmp,
              baseUrl,
              { POB2_CN_POESESSID: cnSecret, POB2_CN_TRADE_BASE_URL: baseUrl },
              "cn",
            );
            const cnRes = await cnClient.search({
              realm: "cn",
              league: "Standard",
              queryBody: makeHeavyWeightQuery(15),
            });
            assert.equal(authSearchHits, 1, `Expected single CN auth attempt for '${msg}'`);
            assert.equal(cnRes.tier, "L0");
            assert.equal(cnRes.authTier, "none");
            assert.equal(cnRes.authFallback, true);
            assert.equal(cnRes.degradedReason, "cn_session_expired");
            assert.equal(hasRealmExpiryWarning(cnRes.warnings, "POB2_CN_POESESSID"), true);
            assert.equal(JSON.stringify(cnRes).includes(cnSecret), false);
            assert.equal(cnClient.getAuthTier("cn"), "none");
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("classifies search code=2 beyond 240 codepoints before truncating warnings for expiry and complexity retries", async () => {
    const secret = "LONG_MSG_CLASSIFY_SECRET_4242";
    const longPrefix = "Query detail ".repeat(22).trim();
    let serverMode:
      | "long_not_authorized_all"
      | "long_complex_and_not_authorized"
      | "long_tail_complex" = "long_not_authorized_all";
    let searchHits = 0;

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (url.includes("/api/trade2/search/")) {
          searchHits += 1;
          if (serverMode === "long_not_authorized_all") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  code: 2,
                  message: `${longPrefix}\r\nPOESESSID=${secret}\u2028not authorized`,
                },
              }),
            );
            return;
          }
          if (serverMode === "long_complex_and_not_authorized" && cookie !== undefined) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  code: 2,
                  message: `Query is too complex: ${longPrefix}\r\nnot authorized`,
                },
              }),
            );
            return;
          }
          if (serverMode === "long_tail_complex") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  code: 2,
                  message: `${longPrefix}\r\nPOESESSID=${secret}\u2029query is too complex`,
                },
              }),
            );
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_long_ok", total: 1, result: ["item_long"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_long", "guest_seller")] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-long-search-code2-");
        try {
          serverMode = "long_not_authorized_all";
          searchHits = 0;
          const client1 = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res1 = await client1.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
            maxSearchPosts: 2,
          });
          assert.equal(res1.tier, "L0");
          assert.equal(res1.authTier, "guest");
          assert.equal(res1.authFallback, true);
          assert.equal(res1.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(res1.warnings, "POB2_POESESSID"), true);
          assert.equal(JSON.stringify(res1).includes(secret), false);
          assert.equal(client1.getAuthTier("intl"), "guest");
          const httpWarning1 = res1.warnings.find((w) => w.includes("Trade2 search HTTP 400:"));
          assert.ok(httpWarning1 !== undefined);
          assert.equal(LINE_BREAK_RE.test(httpWarning1), false);
          assert.ok(httpWarning1.includes("..."));
          assert.ok(httpWarning1.length <= 320);

          serverMode = "long_complex_and_not_authorized";
          searchHits = 0;
          const client2 = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res2 = await client2.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
            maxSearchPosts: 2,
          });
          assert.equal(searchHits, 2);
          assert.equal(res2.tier, "L1");
          assert.equal(res2.authTier, "guest");
          assert.equal(res2.authFallback, true);
          assert.equal(res2.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(res2.warnings, "POB2_POESESSID"), true);

          serverMode = "long_tail_complex";
          searchHits = 0;
          const client3 = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res3 = await client3.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
            maxSearchPosts: 3,
          });
          assert.equal(searchHits, 3);
          assert.equal(res3.tier, "L0");
          assert.equal(res3.authTier, "auth");
          assert.equal(res3.authFallback, false);
          assert.equal(res3.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(res3.warnings), false);
          assert.equal(client3.getAuthTier("intl"), "auth");
          assert.equal(JSON.stringify(res3).includes(secret), false);
          const httpWarning3 = res3.warnings.find((w) => w.includes("Trade2 search HTTP 400:"));
          assert.ok(httpWarning3 !== undefined);
          assert.equal(LINE_BREAK_RE.test(httpWarning3), false);
          assert.ok(httpWarning3.includes("..."));
          assert.ok(httpWarning3.length <= 320);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
