// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import {
  hasExpiryWarning,
  hasRealmExpiryWarning,
  LINE_BREAK_RE,
  makeListing,
  makeQuery,
  makeTempDir,
  makeTradeClient,
  withLoopbackServer,
} from "./support/trade_loopback_helpers.js";

describe("@pob4agents/market Trade2 fetch session expiry, partial truncation, and cookie redaction", () => {
  it("expires auth session on fetch 401, 403, code=8, localized code=2, and >240-codepoint tail rejection", async () => {
    const intlSecret = "FETCH_EXPIRY_INTL_7788";
    const cnSecret = "FETCH_EXPIRY_CN_8899";
    const longPrefix = "Fetch detail ".repeat(22).trim();
    type FetchExpiryCase = {
      readonly label: string;
      readonly status: number;
      readonly errorCode?: number | undefined;
      readonly errorMessage: string;
    };
    const http401Case: FetchExpiryCase = {
      label: "http_401",
      status: 401,
      errorCode: 8,
      errorMessage: "Unauthorized",
    };
    const http403Case: FetchExpiryCase = {
      label: "http_403",
      status: 403,
      errorMessage: "Forbidden",
    };
    const code8Case: FetchExpiryCase = {
      label: "code_8",
      status: 400,
      errorCode: 8,
      errorMessage: "Unauthorized",
    };
    const code2LoginCase: FetchExpiryCase = {
      label: "code_2_login",
      status: 400,
      errorCode: 2,
      errorMessage: "Invalid query; requires logging in",
    };
    const code2RelogCase: FetchExpiryCase = {
      label: "code_2_relog",
      status: 400,
      errorCode: 2,
      errorMessage: "Authorization invalid. Please Re-Log",
    };
    const code2LongTailCase: FetchExpiryCase = {
      label: "code_2_long_tail",
      status: 400,
      errorCode: 2,
      errorMessage: `${longPrefix}\r\nnot authorized`,
    };
    const code2TwCase: FetchExpiryCase = {
      label: "code_2_tw_login",
      status: 400,
      errorCode: 2,
      errorMessage: "請先登入",
    };
    const code2CnCase: FetchExpiryCase = {
      label: "code_2_cn_login",
      status: 400,
      errorCode: 2,
      errorMessage: "请重新登录",
    };
    const intlCases: readonly FetchExpiryCase[] = [
      http401Case,
      http403Case,
      code8Case,
      code2LoginCase,
      code2RelogCase,
      code2LongTailCase,
    ];
    let activeCase: FetchExpiryCase = http401Case;

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_fetch_exp", total: 1, result: ["item_f1"] }));
          return;
        }
        if (url.includes("/api/trade2/fetch/") && cookie !== undefined) {
          const payload = {
            error: {
              ...(activeCase.errorCode !== undefined ? { code: activeCase.errorCode } : {}),
              message: `${activeCase.errorMessage} ${cookie}`,
            },
          };
          res.writeHead(activeCase.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_f1", "guest_seller")] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-fetch-expiry-");
        try {
          const queryBody = makeQuery();
          for (const testCase of intlCases) {
            activeCase = testCase;
            const intlClient = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret });
            const intlRes = await intlClient.search({
              realm: "intl",
              league: "Standard",
              queryBody,
              maxSearchPosts: 2,
            });
            assert.equal(intlRes.tier, "L1", testCase.label);
            assert.equal(intlRes.authTier, "guest", testCase.label);
            assert.equal(intlRes.authFallback, true, testCase.label);
            assert.equal(intlRes.degradedReason, "intl_session_expired", testCase.label);
            assert.equal(intlRes.listings[0]?.accountKey, "guest_seller", testCase.label);
            assert.equal(
              hasRealmExpiryWarning(intlRes.warnings, "POB2_POESESSID"),
              true,
              testCase.label,
            );
            assert.equal(JSON.stringify(intlRes).includes(intlSecret), false, testCase.label);
            assert.equal(intlClient.getAuthTier("intl"), "guest", testCase.label);
          }

          // TW fetch localized "請先登入" expires session and retries as Guest L1
          activeCase = code2TwCase;
          const twClient = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret }, "tw");
          const twRes = await twClient.search({
            realm: "tw",
            league: "Standard",
            queryBody,
            maxSearchPosts: 2,
          });
          assert.equal(twRes.tier, "L1");
          assert.equal(twRes.authTier, "guest");
          assert.equal(twRes.authFallback, true);
          assert.equal(twRes.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(twRes.warnings, "POB2_POESESSID"), true);
          assert.equal(twClient.getAuthTier("tw"), "guest");

          // CN fetch 403, code=8, and localized "请重新登录" degrade cleanly to L0 cn_session_expired
          for (const testCase of [http403Case, code8Case, code2CnCase]) {
            activeCase = testCase;
            const cnClient = makeTradeClient(
              tmp,
              baseUrl,
              { POB2_CN_POESESSID: cnSecret, POB2_CN_TRADE_BASE_URL: baseUrl },
              "cn",
            );
            const cnRes = await cnClient.search({ realm: "cn", league: "Standard", queryBody });
            assert.equal(cnRes.tier, "L0", `cn_${testCase.label}`);
            assert.equal(cnRes.authTier, "none", `cn_${testCase.label}`);
            assert.equal(cnRes.authFallback, true, `cn_${testCase.label}`);
            assert.equal(cnRes.degradedReason, "cn_session_expired", `cn_${testCase.label}`);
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

  it("preserves auth session on generic fetch code=2 including missing message, CN wording, and 'session' wording", async () => {
    const intlSecret = "FETCH_CODE2_KEEP_ALIVE_1122";
    const cnSecret = "CN_FETCH_CODE2_KEEP_ALIVE_2233";
    let fetchErrorPayload: Record<string, unknown> | null = { code: 2, message: "Invalid query" };
    const observedCookies: Array<string | undefined> = [];

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        observedCookies.push(cookie);
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_fetch_generic", total: 1, result: ["item_stale"] }));
          return;
        }
        if (
          url.includes("/api/trade2/fetch/") &&
          cookie !== undefined &&
          fetchErrorPayload !== null
        ) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: fetchErrorPayload }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              makeListing("item_stale", cookie !== undefined ? "auth_seller" : "guest_seller"),
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-fetch-code2-generic-");
        try {
          const queryBody = makeQuery();
          const client = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret });

          const nonExpiringPayloads: readonly Record<string, unknown>[] = [
            { code: 2, message: "Invalid query" },
            { code: 2 },
            { code: 2, message: "Invalid query for current session" },
            { code: 2, message: "Authority check failed for catalog in index" },
          ];
          for (const errPayload of nonExpiringPayloads) {
            fetchErrorPayload = errPayload;
            const degraded = await client.search({ realm: "intl", league: "Standard", queryBody });
            assert.equal(degraded.tier, "L0");
            assert.equal(degraded.authTier, "auth");
            assert.equal(degraded.authFallback, false);
            assert.equal(degraded.httpStatus, 400);
            assert.equal(degraded.degradedReason, "http_error");
            assert.equal(hasExpiryWarning(degraded.warnings), false);
            assert.equal(JSON.stringify(degraded).includes(intlSecret), false);
            assert.equal(client.getAuthTier("intl"), "auth");
          }

          // Direct fetchEntries on missing-message code=2 also leaves session intact
          fetchErrorPayload = { code: 2 };
          const directEntries = await client.fetchEntries(
            "intl",
            ["item_stale"],
            "q_fetch_generic",
          );
          assert.equal(directEntries.length, 0);
          assert.equal(client.getAuthTier("intl"), "auth");

          observedCookies.length = 0;
          fetchErrorPayload = null;
          const recovered = await client.search({ realm: "intl", league: "Standard", queryBody });
          assert.equal(recovered.tier, "L1");
          assert.equal(recovered.authTier, "auth");
          assert.equal(recovered.authFallback, false);
          assert.equal(recovered.degradedReason, undefined);
          assert.equal(recovered.listings[0]?.accountKey, "auth_seller");
          assert.equal(observedCookies.length, 2);
          assert.equal(
            observedCookies.every((c) => c === `POESESSID=${intlSecret}`),
            true,
          );

          // CN generic fetch code=2 ("未知属性") keeps POB2_CN_POESESSID alive for subsequent Auth L1
          const cnClient = makeTradeClient(
            tmp,
            baseUrl,
            { POB2_CN_POESESSID: cnSecret, POB2_CN_TRADE_BASE_URL: baseUrl },
            "cn",
          );
          fetchErrorPayload = { code: 2, message: "未知属性" };
          const cnDegraded = await cnClient.search({ realm: "cn", league: "Standard", queryBody });
          assert.equal(cnDegraded.tier, "L0");
          assert.equal(cnDegraded.authTier, "auth");
          assert.equal(cnDegraded.authFallback, false);
          assert.equal(cnDegraded.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(cnDegraded.warnings), false);
          assert.equal(cnClient.getAuthTier("cn"), "auth");

          observedCookies.length = 0;
          fetchErrorPayload = null;
          const cnRecovered = await cnClient.search({ realm: "cn", league: "Standard", queryBody });
          assert.equal(cnRecovered.tier, "L1");
          assert.equal(cnRecovered.authTier, "auth");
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

  it("warns honestly on partial multi-batch fetch failure while retaining batch-1 listings and keeping auth alive", async () => {
    const batchSecret = "MULTI_BATCH_AUTH_SECRET_9933";
    const twelveIds = Array.from({ length: 12 }, (_, idx) => `item_${idx + 1}`);
    let failSecondBatch = true;
    const followUpCookies: Array<string | undefined> = [];
    let recordingFollowUp = false;

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (recordingFollowUp) {
          followUpCookies.push(cookie);
        }
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "q_multi_batch",
              total: recordingFollowUp ? 1 : twelveIds.length,
              result: recordingFollowUp ? ["item_1"] : twelveIds,
            }),
          );
          return;
        }
        if (url.includes("/api/trade2/fetch/item_11,item_12") && failSecondBatch) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: 2,
                message: `Invalid query\r\nPOESESSID=${batchSecret}\u2028batch 2 rejected`,
              },
            }),
          );
          return;
        }
        const match = /\/api\/trade2\/fetch\/([^?]+)/.exec(url);
        const requestedIds = match?.[1]?.split(",") ?? [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: requestedIds.map((id, idx) => makeListing(id, `seller_${id}`, 10 + idx)),
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-fetch-multibatch-");
        try {
          const queryBody = makeQuery();
          const client = makeTradeClient(tmp, baseUrl, { POB2_POESESSID: batchSecret });

          const partial = await client.search({
            realm: "intl",
            league: "Standard",
            queryBody,
            fetchLimit: 15,
          });
          assert.equal(partial.tier, "L1");
          assert.equal(partial.authTier, "auth");
          assert.equal(partial.authFallback, false);
          assert.equal(partial.rawFetchedCount, 10);
          assert.equal(partial.listings.length, 10);
          assert.equal(hasExpiryWarning(partial.warnings), false);
          assert.equal(JSON.stringify(partial).includes(batchSecret), false);
          assert.ok(
            partial.warnings.some(
              (w) =>
                w.includes("partially failed on HTTP 400") &&
                w.includes("kept 10 listing(s) from earlier batch(es) out of 12 requested id(s)") &&
                w.includes("Invalid query") &&
                !LINE_BREAK_RE.test(w),
            ),
            `Expected partial-failure warning, got: ${JSON.stringify(partial.warnings)}`,
          );
          assert.equal(client.getAuthTier("intl"), "auth");

          const directPartial = await client.fetchEntries("intl", twelveIds, "q_multi_batch", 2);
          assert.equal(directPartial.length, 10);
          assert.equal(client.getAuthTier("intl"), "auth");

          failSecondBatch = false;
          recordingFollowUp = true;
          const followUp = await client.search({ realm: "intl", league: "Standard", queryBody });
          assert.equal(followUp.tier, "L1");
          assert.equal(followUp.authTier, "auth");
          assert.equal(followUp.authFallback, false);
          assert.equal(followUp.listings.length, 1);
          assert.equal(followUpCookies.length, 2);
          assert.equal(
            followUpCookies.every((c) => c === `POESESSID=${batchSecret}`),
            true,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("redacts multi-pair cookie values and folds/bounds multiline control characters in warnings", async () => {
    const multiCookieHeader = "a=val1; other_cookie=SECRET_ABC; skey=SECRET_CN; POESESSID=TOK";
    const longSuffix = "x".repeat(320);

    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              code: 99,
              message: `Line1 SECRET_ABC\r\nLine2 SECRET_CN\u2028val1\u2029TOK ${longSuffix}`,
            },
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-cookie-multiline-");
        try {
          const client = makeTradeClient(tmp, baseUrl, { POB2_POE_COOKIE: multiCookieHeader });
          const res = await client.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(res.tier, "L0");
          const serialized = JSON.stringify(res);
          for (const secret of ["SECRET_ABC", "SECRET_CN", "val1", "TOK"]) {
            assert.equal(
              serialized.includes(secret),
              false,
              `Expected cookie token '${secret}' to be 100% redacted from output`,
            );
          }
          assert.ok(res.warnings.length > 0);
          for (const w of res.warnings) {
            assert.equal(LINE_BREAK_RE.test(w), false, `Expected folded single-line warning: ${w}`);
            assert.ok(w.length <= 320, `Expected bounded warning length, got ${w.length}`);
            assert.ok(w.includes("..."), `Expected truncated ellipsis in warning: ${w}`);
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
