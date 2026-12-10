// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createNetHttpClient,
  createTrade2AuthProvider,
  createTrade2Client,
  GGGRateLimiter,
  type Trade2Client,
} from "@pob4agents/importers";
import { lockSecurableQuery } from "@pob4agents/importers/pure";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";

const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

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

function makeQuery(): Trade2QueryBody {
  return lockSecurableQuery({ query: { status: { option: "securable" }, stats: [] } });
}

function makeHeavyWeightQuery(filterCount = 15): Trade2QueryBody {
  return lockSecurableQuery({
    query: {
      status: { option: "securable" },
      stats: [
        {
          type: "weight",
          filters: Array.from({ length: filterCount }, (_, idx) => ({
            id: `explicit.stat_${1000001 + idx}`,
            value: { weight: 20 - idx },
          })),
        },
      ],
    },
    sort: { "statgroup.0": "desc" },
  });
}

function makeListing(id: string, accountName: string, priceAmount = 15): Record<string, unknown> {
  return {
    id,
    listing: {
      account: { name: accountName },
      price: { amount: priceAmount, currency: "exalted" },
    },
    item: { name: `Ring ${id}`, typeLine: "Ruby Ring", ilvl: 82 },
  };
}

function makeClient(
  tmpDir: string,
  baseUrl: string,
  env: NodeJS.ProcessEnv,
  realm: Trade2Realm = "intl",
): Trade2Client {
  return createTrade2Client({
    authProvider: createTrade2AuthProvider({
      env,
      secretsPath: null,
      ...(realm !== "cn" ? { testLoopbackBaseUrls: { [realm]: baseUrl } } : {}),
    }),
    httpClient: createNetHttpClient({ cacheDir: tmpDir }),
    rateLimiterFactory: (r) =>
      new GGGRateLimiter(r, { cacheDir: tmpDir, disableDiskPersistence: true }),
  });
}

function hasExpiryWarning(warnings: readonly string[]): boolean {
  return warnings.some(
    (w) =>
      w.includes("POB2_POESESSID") ||
      w.includes("POB2_CN_POESESSID") ||
      w.toLowerCase().includes("expired"),
  );
}

function hasRealmExpiryWarning(
  warnings: readonly string[],
  envVar: "POB2_POESESSID" | "POB2_CN_POESESSID",
): boolean {
  return warnings.some((w) => w.includes(envVar) && w.toLowerCase().includes("expired"));
}

describe("@pob4agents/importers Trade2 session expiry, code 2 alignment, partial fetch, & cookie redaction", () => {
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

          // Always 403: configured INTL & CN emit realm-specific expiry warning; unconfigured guest does not
          mode = "always_403";
          const intl403 = await makeClient(tmp, baseUrl, { POB2_POESESSID: secretIntl }).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(intl403.authFallback, true);
          assert.equal(intl403.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(intl403.warnings, "POB2_POESESSID"), true);
          assert.equal(JSON.stringify(intl403).includes(secretIntl), false);

          const cn403 = await makeClient(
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

          const guest403 = await makeClient(tmp, baseUrl, {}).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(guest403.tier, "L0");
          assert.equal(guest403.authFallback, false);
          assert.equal(guest403.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(guest403.warnings), false);

          // Search 401 & code=8: INTL degrades to Guest L1 retry, CN degrades to L0
          for (const nextMode of ["auth_401", "auth_code8"] as const) {
            mode = nextMode;
            const intlRes = await makeClient(tmp, baseUrl, { POB2_POESESSID: secretIntl }).search({
              realm: "intl",
              league: "Standard",
              queryBody,
            });
            assert.equal(intlRes.tier, "L1");
            assert.equal(intlRes.authTier, "guest");
            assert.equal(intlRes.authFallback, true);
            assert.equal(intlRes.degradedReason, "intl_session_expired");
            assert.equal(hasRealmExpiryWarning(intlRes.warnings, "POB2_POESESSID"), true);
            assert.equal(JSON.stringify(intlRes).includes(secretIntl), false);

            const cnRes = await makeClient(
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

  it("preserves auth session on generic search code=2 errors (unknown stat, exhausted complexity, non-login wording)", async () => {
    const keepAliveSecret = "SEARCH_CODE2_KEEP_ALIVE_3344";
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
          const client = makeClient(tmp, baseUrl, { POB2_POESESSID: keepAliveSecret });

          // 1) Unknown stat filter + non-login wording (incl. "session", "author", "catalog in", "authenticated")
          const genericMessages = [
            "Unknown stat filter",
            "Invalid auth session",
            "Author not found in catalog in index",
            "Authenticated rate bucket mismatch",
          ];
          for (const msg of genericMessages) {
            failMessage = msg;
            const degraded = await client.search({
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
            assert.equal(client.getAuthTier("intl"), "auth");
          }

          // 2) Pure complexity error exhausting retry caps (15 -> 12 -> 6) keeps auth alive
          searchHits = 0;
          failMessage = "Query is too complex. Please reduce the number of filters.";
          const complexRes = await client.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
          });
          assert.equal(searchHits, 3);
          assert.equal(complexRes.tier, "L0");
          assert.equal(complexRes.authTier, "auth");
          assert.equal(complexRes.authFallback, false);
          assert.equal(complexRes.degradedReason, "http_error");
          assert.equal(hasExpiryWarning(complexRes.warnings), false);
          assert.equal(client.getAuthTier("intl"), "auth");

          // 3) Follow-up search on SAME client still sends Cookie and completes Auth L1
          observedCookies.length = 0;
          failMessage = null;
          const recovered = await client.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(recovered.tier, "L1");
          assert.equal(recovered.authTier, "auth");
          assert.equal(recovered.authFallback, false);
          assert.equal(recovered.degradedReason, undefined);
          assert.equal(recovered.listings[0]?.accountKey, "auth_seller");
          assert.equal(observedCookies.length, 2);
          assert.equal(
            observedCookies.every((c) => c === `POESESSID=${keepAliveSecret}`),
            true,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("expires auth session and retries as guest on search code=2 with login or not-authorized wording", async () => {
    const expiredSecret = "SEARCH_CODE2_EXPIRED_5566";
    let authErrorMessage = "Query is too complex. Try logging in to increase your limit.";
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
          ]) {
            authSearchHits = 0;
            authErrorMessage = msg;
            const client = makeClient(tmp, baseUrl, { POB2_POESESSID: expiredSecret });
            const res = await client.search({
              realm: "intl",
              league: "Standard",
              queryBody: makeHeavyWeightQuery(15),
            });
            // Must NOT waste complexity retries when message indicates login/authorization rejection
            assert.equal(authSearchHits, 1, `Expected single auth attempt for '${msg}'`);
            assert.equal(res.tier, "L1");
            assert.equal(res.authTier, "guest");
            assert.equal(res.authFallback, true);
            assert.equal(res.degradedReason, "intl_session_expired");
            assert.equal(res.listings[0]?.accountKey, "guest_seller");
            assert.equal(hasRealmExpiryWarning(res.warnings, "POB2_POESESSID"), true);
            assert.equal(JSON.stringify(res).includes(expiredSecret), false);
            assert.equal(client.getAuthTier("intl"), "guest");
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("expires auth session on fetch 401, 403, code=8, and login-rejection code=2", async () => {
    const intlSecret = "FETCH_EXPIRY_INTL_7788";
    const cnSecret = "FETCH_EXPIRY_CN_8899";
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
    const cases: readonly FetchExpiryCase[] = [http401Case, http403Case, code8Case, code2LoginCase];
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
          for (const testCase of cases) {
            activeCase = testCase;
            const intlClient = makeClient(tmp, baseUrl, { POB2_POESESSID: intlSecret });
            const intlRes = await intlClient.search({
              realm: "intl",
              league: "Standard",
              queryBody,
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

          // CN fetch 403 and code=8 degrade cleanly to L0 cn_session_expired
          for (const testCase of [http403Case, code8Case]) {
            activeCase = testCase;
            const cnClient = makeClient(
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

  it("preserves auth session on generic fetch code=2 including missing message and 'session' wording", async () => {
    const keepAliveSecret = "FETCH_CODE2_KEEP_ALIVE_1122";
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
          const client = makeClient(tmp, baseUrl, { POB2_POESESSID: keepAliveSecret });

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
            assert.equal(JSON.stringify(degraded).includes(keepAliveSecret), false);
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

          // Subsequent search on SAME client still authenticates with Cookie and completes Auth L1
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
            observedCookies.every((c) => c === `POESESSID=${keepAliveSecret}`),
            true,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("warns on partial multi-batch fetch truncation while retaining batch-1 listings and keeping auth alive", async () => {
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
          const client = makeClient(tmp, baseUrl, { POB2_POESESSID: batchSecret });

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
                w.includes("truncated") &&
                w.includes("10/12") &&
                w.includes("HTTP 400") &&
                w.includes("Invalid query") &&
                !LINE_BREAK_RE.test(w),
            ),
            `Expected partial truncation warning, got: ${JSON.stringify(partial.warnings)}`,
          );
          assert.equal(client.getAuthTier("intl"), "auth");

          // Direct fetchEntries preserves batch 1 entries without expiring session
          const directPartial = await client.fetchEntries("intl", twelveIds, "q_multi_batch", 2);
          assert.equal(directPartial.length, 10);
          assert.equal(client.getAuthTier("intl"), "auth");

          // Follow-up search continues using Auth L1 with Cookie intact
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
          const client = makeClient(tmp, baseUrl, { POB2_POE_COOKIE: multiCookieHeader });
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

  it("classifies code=2 beyond 240 codepoints before truncating warnings for expiry and complexity retries", async () => {
    const secret = "LONG_MSG_CLASSIFY_SECRET_4242";
    const longPrefix = "Query detail ".repeat(22).trim();
    let serverMode:
      | "long_not_authorized_all"
      | "long_complex_and_not_authorized"
      | "long_tail_complex"
      | "long_fetch_not_authorized" = "long_not_authorized_all";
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
        if (
          url.includes("/api/trade2/fetch/") &&
          cookie !== undefined &&
          serverMode === "long_fetch_not_authorized"
        ) {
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
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: [makeListing("item_long", "guest_seller")] }));
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-long-code2-");
        try {
          // 1) >240-codepoint prefix + tail "not authorized" expires session & keeps warning folded + truncated
          serverMode = "long_not_authorized_all";
          searchHits = 0;
          const client1 = makeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res1 = await client1.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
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

          // 2) "complex" prefix + >240 chars + tail "not authorized" -> 0 complexity retries, immediate expiry + Guest L1
          serverMode = "long_complex_and_not_authorized";
          searchHits = 0;
          const client2 = makeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res2 = await client2.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
          });
          assert.equal(searchHits, 2);
          assert.equal(res2.tier, "L1");
          assert.equal(res2.authTier, "guest");
          assert.equal(res2.authFallback, true);
          assert.equal(res2.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(res2.warnings, "POB2_POESESSID"), true);

          // 3) >240-codepoint prefix + tail "complex" triggers all 3 complexity retries, keeps auth alive, & truncates warning
          serverMode = "long_tail_complex";
          searchHits = 0;
          const client3 = makeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res3 = await client3.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeHeavyWeightQuery(15),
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

          // 4) Fetch side >240-codepoint prefix + tail "not authorized" also expires session cleanly
          serverMode = "long_fetch_not_authorized";
          const client4 = makeClient(tmp, baseUrl, { POB2_POESESSID: secret });
          const res4 = await client4.search({
            realm: "intl",
            league: "Standard",
            queryBody: makeQuery(),
          });
          assert.equal(res4.tier, "L1");
          assert.equal(res4.authTier, "guest");
          assert.equal(res4.authFallback, true);
          assert.equal(res4.degradedReason, "intl_session_expired");
          assert.equal(hasRealmExpiryWarning(res4.warnings, "POB2_POESESSID"), true);
          assert.equal(JSON.stringify(res4).includes(secret), false);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
