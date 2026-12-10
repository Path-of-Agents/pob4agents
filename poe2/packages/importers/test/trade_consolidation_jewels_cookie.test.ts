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
  searchSpecialJewelsLive,
} from "@pob4agents/importers";
import {
  buildQueryFromSpecialJewelDescriptor,
  COMPLEXITY_BUDGET_AUTH,
  COMPLEXITY_BUDGET_GUEST,
  consolidatePseudoStats,
  decodeTrade2Shortlink,
  estimateQueryComplexity,
  lockSecurableQuery,
  PSEUDO_TOTAL_ATTRIBUTES_ID,
  PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
  prepareDualModeQuery,
} from "@pob4agents/importers/pure";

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

describe("@pob4agents/importers Stage 1 consolidation, Special Jewels live + 1.0 drift, & cookie expiry UX", () => {
  it("runs Stage 1 pseudo-stat consolidation (>=2 ele res & >=2 attributes) while preserving load-bearing hard bounds", () => {
    const rawBody = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [
              { id: "pseudo.pseudo_total_life", value: { weight: 3.0 } },
              { id: "pseudo.pseudo_total_fire_resistance", value: { weight: 1.4 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { weight: 1.2 } },
              { id: "pseudo.pseudo_total_lightning_resistance", value: { weight: 1.0 } },
              { id: "pseudo.pseudo_total_strength", value: { weight: 0.8 } },
              { id: "pseudo.pseudo_total_dexterity", value: { weight: 0.6 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });

    const stage1 = consolidatePseudoStats(rawBody);
    assert.equal(stage1.queryPayload.query.status.option, "securable");
    assert.equal(stage1.filtersRemoved, 3);
    assert.ok(stage1.consolidatedStats.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.ok(stage1.consolidatedStats.includes(PSEUDO_TOTAL_ATTRIBUTES_ID));
    const weightIds = (stage1.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id);
    assert.deepEqual(weightIds, [
      "pseudo.pseudo_total_life",
      PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
      PSEUDO_TOTAL_ATTRIBUTES_ID,
    ]);
    assert.ok(
      estimateQueryComplexity(stage1.queryPayload).estimated <
        estimateQueryComplexity(rawBody).estimated,
    );

    // Wired ahead of both Auth L1 (<=160) and Guest L1 (<=45) while keeping local 24-dim weights intact!
    const authPlan = prepareDualModeQuery(rawBody, {
      realm: "intl",
      league: "Standard",
      authTier: "auth",
    });
    assert.ok(authPlan.consolidatedStats.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.ok(authPlan.complexity.estimated <= COMPLEXITY_BUDGET_AUTH);

    const guestPlan = prepareDualModeQuery(rawBody, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.ok(guestPlan.complexity.estimated <= COMPLEXITY_BUDGET_GUEST);
    assert.equal(guestPlan.localWeights["pseudo.pseudo_total_fire_resistance"], 1.4);
    assert.equal(guestPlan.localWeights[PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID], 1.2);

    // Load-bearing `and` hard minimum on Fire Resistance blocks Fire from being merged out,
    // while Cold + Lightning (still >=2 unbounded) consolidate cleanly!
    const withHardFire = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [
              { id: "pseudo.pseudo_total_fire_resistance", value: { weight: 1.5 } },
              { id: "pseudo.pseudo_total_cold_resistance", value: { weight: 1.0 } },
              { id: "pseudo.pseudo_total_lightning_resistance", value: { weight: 1.0 } },
            ],
          },
          {
            type: "and",
            filters: [{ id: "pseudo.pseudo_total_fire_resistance", value: { min: 35 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });
    const protectedRes = consolidatePseudoStats(withHardFire);
    const wIds = (protectedRes.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id);
    assert.ok(wIds.includes("pseudo.pseudo_total_fire_resistance"));
    assert.ok(wIds.includes(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID));
    assert.equal(protectedRes.queryPayload.query.stats?.[1]?.filters[0]?.value?.min, 35);
  });

  it("handles special jewels live search, Megalomaniac explicit domain fix, and 1.0 stat-ID fallback", async () => {
    // 1. Megalomaniac accidental enchant prefix is auto-fixed to explicit.stat_2954116742|<hash>
    const megaBuilt = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Megalomaniac",
        uniqueName: "Megalomaniac",
        baseType: "Diamond",
        statFilters: [
          { id: "enchant.stat_2954116742|11111" },
          { id: "explicit.stat_2954116742|22222" },
        ],
      },
      { realm: "intl", league: "Standard" },
    );
    assert.equal(megaBuilt.queryPayload.query.status.option, "securable");
    assert.deepEqual(
      (megaBuilt.queryPayload.query.stats?.[0]?.filters ?? []).map((f) => f.id),
      ["explicit.stat_2954116742|11111", "explicit.stat_2954116742|22222"],
    );

    // 2. 1.0 stat-ID drift via knownStatIds falls back to unique-name-only securable shortlink!
    const drifted = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "From Nothing",
        uniqueName: "From Nothing",
        baseType: "Diamond",
        statFilters: [{ id: "explicit.stat_2422708892|32349" }],
      },
      {
        realm: "intl",
        league: "Standard",
        knownStatIds: new Set(["explicit.stat_9999999999"]),
      },
    );
    assert.equal(drifted.fellBackToUniqueNameOnly, true);
    assert.equal(drifted.queryPayload.query.name, "From Nothing");
    assert.equal(drifted.queryPayload.query.status.option, "securable");
    assert.equal((drifted.queryPayload.query.stats ?? []).length, 0);
    assert.ok((drifted.warnings ?? []).some((w) => w.includes("[1.0-stat-drift]")));
    assert.equal(decodeTrade2Shortlink(drifted.tradeUrl).query.status.option, "securable");

    // 3. Synthetic *_dynamic placeholder IDs cleanly become unique-name-only securable query
    const prism = buildQueryFromSpecialJewelDescriptor(
      {
        jewelFamily: "Prism of Belief",
        uniqueName: "Prism of Belief",
        baseType: "Diamond",
        statFilters: [{ id: "explicit.stat_prism_of_belief_dynamic" }],
      },
      { realm: "intl", league: "Standard" },
    );
    assert.equal(prism.fellBackToUniqueNameOnly, true);
    assert.equal((prism.queryPayload.query.stats ?? []).length, 0);

    // 4. Live search: 1st jewel succeeds (L1), 2nd jewel triggers HTTP 400 unknown stat -> unique-name-only fallback!
    let searchCount = 0;
    await withLoopbackServer(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          if ((req.url ?? "").includes("/api/trade2/search/")) {
            searchCount += 1;
            if (body.includes("2422708892|99999")) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { code: 2, message: "Unknown stat filter" } }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id: `q_jewel_${searchCount}`, total: 1, result: ["j1"] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              result: [
                {
                  id: "j1",
                  listing: {
                    account: { name: "jewel_seller" },
                    price: { amount: 5, currency: "divine" },
                  },
                  item: { name: "Megalomaniac", typeLine: "Diamond", ilvl: 82 },
                },
              ],
            }),
          );
        });
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-jewel-live-");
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

          const liveRes = await searchSpecialJewelsLive(
            [
              {
                jewelFamily: "Megalomaniac",
                uniqueName: "Megalomaniac",
                baseType: "Diamond",
                statFilters: [{ id: "explicit.stat_2954116742|50562" }],
                minMatch: 1,
              },
              {
                jewelFamily: "From Nothing",
                uniqueName: "From Nothing",
                baseType: "Diamond",
                statFilters: [{ id: "explicit.stat_2422708892|99999" }],
              },
            ],
            { realm: "intl", league: "Standard", client },
          );

          assert.equal(liveRes.ok, true);
          assert.equal(liveRes.results.length, 2);
          assert.equal(liveRes.results[0]?.tier, "L1");
          assert.equal(liveRes.results[0]?.listings.length, 1);

          assert.equal(liveRes.results[1]?.tier, "L0");
          assert.equal(liveRes.results[1]?.fellBackToUniqueNameOnly, true);
          assert.ok(
            (liveRes.results[1]?.warnings ?? []).some((w) => w.includes("[1.0-stat-drift]")),
          );
          const decodedFallback = decodeTrade2Shortlink(liveRes.results[1]?.tradeUrl ?? "");
          assert.equal(decodedFallback.query.name, "From Nothing");
          assert.equal(decodedFallback.query.status.option, "securable");
          assert.equal((decodedFallback.query.stats ?? []).length, 0);

          // Offline mode executes 0 searches
          const offlineRes = await searchSpecialJewelsLive(
            {
              jewelFamily: "Megalomaniac",
              uniqueName: "Megalomaniac",
              baseType: "Diamond",
              statFilters: [{ id: "explicit.stat_2954116742|50562" }],
            },
            { realm: "intl", league: "Standard", offline: true, client },
          );
          assert.equal(offlineRes.totalSearchesExecuted, 0);
          assert.equal(offlineRes.results[0]?.tier, "L0");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("emits explicit one-line cookie expiry reminder ONLY when a cookie was configured (zero cookie echo)", async () => {
    const secretIntl = "SUPER_SECRET_INTL_SESS_998877";
    const secretCn = "SUPER_SECRET_CN_SESS_445566";

    await withLoopbackServer(
      (req, res) => {
        // Always return 403 for any search
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              code: 8,
              message: `Forbidden ${req.headers.cookie ?? "anonymous"}`,
            },
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-cookie-ux-");
        try {
          const queryBody = lockSecurableQuery({
            query: { status: { option: "securable" }, stats: [] },
          });
          const makeLimiter = (realm: "intl" | "tw" | "cn") =>
            new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true });

          // Case A: Configured INTL cookie rejected (HTTP 403) -> explicit reminder, ZERO echo!
          const intlAuth = createTrade2AuthProvider({
            env: { POB2_POESESSID: secretIntl },
            secretsPath: null,
            testLoopbackBaseUrls: { intl: baseUrl },
          });
          assert.equal(intlAuth.hasConfiguredSession("intl"), true);
          const intlClient = createTrade2Client({
            authProvider: intlAuth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: makeLimiter,
          });
          const intlRes = await intlClient.search({ realm: "intl", league: "Standard", queryBody });
          assert.equal(intlRes.authFallback, true);
          assert.equal(intlRes.degradedReason, "intl_session_expired");
          assert.ok(
            intlRes.warnings.some(
              (w) => w.includes("POB2_POESESSID") && w.toLowerCase().includes("expired"),
            ),
          );
          assert.equal(JSON.stringify(intlRes).includes(secretIntl), false);

          // Case B: Configured CN cookie rejected (HTTP 403) -> explicit reminder, ZERO echo!
          const cnAuth = createTrade2AuthProvider({
            env: { POB2_CN_POESESSID: secretCn, POB2_CN_TRADE_BASE_URL: baseUrl },
            secretsPath: null,
          });
          assert.equal(cnAuth.hasConfiguredSession("cn"), true);
          const cnClient = createTrade2Client({
            authProvider: cnAuth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: makeLimiter,
          });
          const cnRes = await cnClient.search({ realm: "cn", league: "Standard", queryBody });
          assert.equal(cnRes.authFallback, true);
          assert.equal(cnRes.degradedReason, "cn_session_expired");
          assert.ok(
            cnRes.warnings.some(
              (w) => w.includes("POB2_CN_POESESSID") && w.toLowerCase().includes("expired"),
            ),
          );
          assert.equal(JSON.stringify(cnRes).includes(secretCn), false);

          // Case C: NO cookie configured (Guest L1) receives HTTP 403 -> ZERO cookie expiry warning!
          const unconfiguredAuth = createTrade2AuthProvider({
            env: {},
            secretsPath: null,
            testLoopbackBaseUrls: { intl: baseUrl },
          });
          assert.equal(unconfiguredAuth.hasConfiguredSession("intl"), false);
          const guestClient = createTrade2Client({
            authProvider: unconfiguredAuth,
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: makeLimiter,
          });
          const guestRes = await guestClient.search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(guestRes.tier, "L0");
          assert.equal(guestRes.authFallback, false);
          assert.equal(guestRes.degradedReason, "http_error");
          assert.equal(
            guestRes.warnings.some(
              (w) => w.includes("POB2_POESESSID") || w.toLowerCase().includes("expired"),
            ),
            false,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("handles intl code=8/code=2 (without 'logging in'), fetchEntries HTTP 401, and multi-cookie substring redaction", async () => {
    const multiCookieHeader = "a=val1; other_cookie=SECRET_ABC; skey=SECRET_CN; POESESSID=TOK";
    type ServerScenario = "intl_code8" | "intl_code2_generic" | "fetch_401" | "multi_cookie_echo";
    let scenario: ServerScenario = "intl_code8";

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const hasCookie = req.headers.cookie !== undefined;

        if (scenario === "intl_code8" && url.includes("/api/trade2/search/") && hasCookie) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 8, message: "Unauthorized" } }));
          return;
        }
        if (scenario === "intl_code2_generic" && url.includes("/api/trade2/search/") && hasCookie) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 2, message: "Invalid auth session" } }));
          return;
        }
        if (scenario === "fetch_401" && url.includes("/api/trade2/fetch/") && hasCookie) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: { code: 8, message: `Fetch rejected ${req.headers.cookie ?? ""}` },
            }),
          );
          return;
        }
        if (scenario === "multi_cookie_echo") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: 99,
                message: "Rejected fragments: SECRET_ABC | SECRET_CN | val1 | TOK",
              },
            }),
          );
          return;
        }
        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_ok", total: 1, result: ["item_ok"] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              {
                id: "item_ok",
                listing: {
                  account: { name: "seller_guest" },
                  price: { amount: 12, currency: "exalted" },
                },
                item: { name: "Fallback Ring", typeLine: "Ruby Ring", ilvl: 82 },
              },
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-cookie-edge-");
        try {
          const queryBody = lockSecurableQuery({
            query: { status: { option: "securable" }, stats: [] },
          });
          const makeClient = (env: NodeJS.ProcessEnv) =>
            createTrade2Client({
              authProvider: createTrade2AuthProvider({
                env,
                secretsPath: null,
                testLoopbackBaseUrls: { intl: baseUrl },
              }),
              httpClient: createNetHttpClient({ cacheDir: tmp }),
              rateLimiterFactory: (realm) =>
                new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true }),
            });

          // 1) INTL errorCode === 8 -> degrades to Guest L1 + explicit cookie expiry warning
          scenario = "intl_code8";
          const res8 = await makeClient({ POB2_POESESSID: "INTL_CODE8_SECRET" }).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(res8.tier, "L1");
          assert.equal(res8.authTier, "guest");
          assert.equal(res8.authFallback, true);
          assert.equal(res8.degradedReason, "intl_session_expired");
          assert.ok(res8.warnings.some((w) => w.includes("POB2_POESESSID")));
          assert.equal(JSON.stringify(res8).includes("INTL_CODE8_SECRET"), false);

          // 2) INTL errorCode === 2 WITHOUT "logging in" wording -> degrades to Guest L1 + expiry warning
          scenario = "intl_code2_generic";
          const res2 = await makeClient({ POB2_POESESSID: "INTL_CODE2_SECRET" }).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(res2.tier, "L1");
          assert.equal(res2.authTier, "guest");
          assert.equal(res2.authFallback, true);
          assert.equal(res2.degradedReason, "intl_session_expired");
          assert.ok(res2.warnings.some((w) => w.includes("POB2_POESESSID")));

          // 3) fetchEntries HTTP 401 on authTier="auth" -> triggers expiry warning + Guest L1 retry (NOT silent empty L1)
          scenario = "fetch_401";
          const resFetch401 = await makeClient({ POB2_POESESSID: "FETCH_401_SECRET" }).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(resFetch401.tier, "L1");
          assert.equal(resFetch401.authTier, "guest");
          assert.equal(resFetch401.authFallback, true);
          assert.equal(resFetch401.degradedReason, "intl_session_expired");
          assert.equal(resFetch401.listings.length, 1);
          assert.ok(resFetch401.warnings.some((w) => w.includes("POB2_POESESSID")));
          assert.equal(JSON.stringify(resFetch401).includes("FETCH_401_SECRET"), false);

          // 4) Multi-pair cookie header -> EVERY cookie value substring (incl. 3-char TOK) is scrubbed!
          scenario = "multi_cookie_echo";
          const resMulti = await makeClient({ POB2_POE_COOKIE: multiCookieHeader }).search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          const serialized = JSON.stringify(resMulti);
          for (const secret of ["SECRET_ABC", "SECRET_CN", "val1", "TOK"]) {
            assert.equal(
              serialized.includes(secret),
              false,
              `Expected cookie token '${secret}' to be 100% redacted from output`,
            );
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("preserves auth session on generic Trade2 fetch error code 2 while expiring on explicit login rejection", async () => {
    const genericSecret = "VALID_INTL_SESSION_KEEP_ALIVE_7711";
    const expiredSecret = "EXPIRED_INTL_SESSION_LOGIN_REQ_8822";
    type FetchMode = "generic_code2" | "auth_ok" | "login_required_code2";
    let fetchMode: FetchMode = "generic_code2";
    const observedCookies: Array<{ path: string; cookie: string | undefined }> = [];

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        observedCookies.push({ path: url, cookie });

        if (url.includes("/api/trade2/search/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "q_fetch_code2", total: 1, result: ["item_stale"] }));
          return;
        }
        if (url.includes("/api/trade2/fetch/") && cookie !== undefined) {
          if (fetchMode === "generic_code2") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: 2, message: "Invalid query" } }));
            return;
          }
          if (fetchMode === "login_required_code2") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: { code: 2, message: "Invalid query; requires logging in" },
              }),
            );
            return;
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: [
              {
                id: "item_stale",
                listing: {
                  account: { name: cookie !== undefined ? "auth_seller" : "guest_seller" },
                  price: { amount: 15, currency: "exalted" },
                },
                item: { name: "Valid Ring", typeLine: "Amethyst Ring", ilvl: 82 },
              },
            ],
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-fetch-code2-");
        try {
          const queryBody = lockSecurableQuery({
            query: { status: { option: "securable" }, stats: [] },
          });
          const makeClient = (secret: string) =>
            createTrade2Client({
              authProvider: createTrade2AuthProvider({
                env: { POB2_POESESSID: secret },
                secretsPath: null,
                testLoopbackBaseUrls: { intl: baseUrl },
              }),
              httpClient: createNetHttpClient({ cacheDir: tmp }),
              rateLimiterFactory: (realm) =>
                new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true }),
            });

          // Scenario 1: Generic code 2 on fetch degrades to L0 without poisoning the configured session
          const keepAliveClient = makeClient(genericSecret);
          fetchMode = "generic_code2";
          const degraded = await keepAliveClient.search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(degraded.tier, "L0");
          assert.equal(degraded.authTier, "auth");
          assert.equal(degraded.authFallback, false);
          assert.equal(degraded.httpStatus, 400);
          assert.equal(degraded.degradedReason, "http_error");
          assert.equal(
            degraded.warnings.some(
              (w) => w.includes("POB2_POESESSID") || w.toLowerCase().includes("expired"),
            ),
            false,
          );
          assert.equal(JSON.stringify(degraded).includes(genericSecret), false);
          assert.equal(keepAliveClient.getAuthTier("intl"), "auth");

          // Direct fetchEntries on generic code 2 also leaves session intact
          const directEntries = await keepAliveClient.fetchEntries(
            "intl",
            ["item_stale"],
            "q_fetch_code2",
          );
          assert.equal(directEntries.length, 0);
          assert.equal(keepAliveClient.getAuthTier("intl"), "auth");

          // Subsequent search on the SAME client still authenticates with Cookie and completes Auth L1
          observedCookies.length = 0;
          fetchMode = "auth_ok";
          const recovered = await keepAliveClient.search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(recovered.tier, "L1");
          assert.equal(recovered.authTier, "auth");
          assert.equal(recovered.authFallback, false);
          assert.equal(recovered.degradedReason, undefined);
          assert.equal(recovered.listings.length, 1);
          assert.equal(recovered.listings[0]?.accountKey, "auth_seller");
          assert.equal(observedCookies.length, 2);
          assert.equal(
            observedCookies.every((r) => r.cookie === `POESESSID=${genericSecret}`),
            true,
          );

          // Scenario 2: Fetch code 2 with explicit login rejection expires session and retries as Guest L1
          const expiringClient = makeClient(expiredSecret);
          fetchMode = "login_required_code2";
          const fallback = await expiringClient.search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(fallback.tier, "L1");
          assert.equal(fallback.authTier, "guest");
          assert.equal(fallback.authFallback, true);
          assert.equal(fallback.degradedReason, "intl_session_expired");
          assert.equal(fallback.listings.length, 1);
          assert.equal(fallback.listings[0]?.accountKey, "guest_seller");
          assert.ok(
            fallback.warnings.some(
              (w) => w.includes("POB2_POESESSID") && w.toLowerCase().includes("expired"),
            ),
          );
          assert.equal(JSON.stringify(fallback).includes(expiredSecret), false);
          assert.equal(expiringClient.getAuthTier("intl"), "guest");
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });

  it("retains first-batch listings and keeps auth session alive when a later fetch batch returns generic code 2", async () => {
    const batchSecret = "MULTI_BATCH_AUTH_SECRET_9933";
    const twelveIds = Array.from({ length: 12 }, (_, idx) => `item_${idx + 1}`);
    let failSecondBatch = true;
    const secondSearchCookies: Array<string | undefined> = [];
    let recordingFollowUp = false;

    await withLoopbackServer(
      (req, res) => {
        const url = req.url ?? "";
        const cookie = req.headers.cookie;
        if (recordingFollowUp) {
          secondSearchCookies.push(cookie);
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
          res.end(JSON.stringify({ error: { code: 2, message: "Invalid query" } }));
          return;
        }
        const match = /\/api\/trade2\/fetch\/([^?]+)/.exec(url);
        const requestedIds = match?.[1]?.split(",") ?? [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            result: requestedIds.map((id, idx) => ({
              id,
              listing: {
                account: { name: `seller_${id}` },
                price: { amount: 10 + idx, currency: "exalted" },
              },
              item: { name: `Ring ${id}`, typeLine: "Ruby Ring", ilvl: 82 },
            })),
          }),
        );
      },
      async (baseUrl) => {
        const tmp = makeTempDir("pob2-fetch-multibatch-");
        try {
          const queryBody = lockSecurableQuery({
            query: { status: { option: "securable" }, stats: [] },
          });
          const client = createTrade2Client({
            authProvider: createTrade2AuthProvider({
              env: { POB2_POESESSID: batchSecret },
              secretsPath: null,
              testLoopbackBaseUrls: { intl: baseUrl },
            }),
            httpClient: createNetHttpClient({ cacheDir: tmp }),
            rateLimiterFactory: (realm) =>
              new GGGRateLimiter(realm, { cacheDir: tmp, disableDiskPersistence: true }),
          });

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
          assert.equal(
            partial.warnings.some(
              (w) => w.includes("POB2_POESESSID") || w.toLowerCase().includes("expired"),
            ),
            false,
          );
          assert.equal(client.getAuthTier("intl"), "auth");

          // Direct fetchEntries preserves batch 1 entries without expiring session
          const directPartial = await client.fetchEntries("intl", twelveIds, "q_multi_batch", 2);
          assert.equal(directPartial.length, 10);
          assert.equal(client.getAuthTier("intl"), "auth");

          // Follow-up search continues using Auth L1 with Cookie intact
          failSecondBatch = false;
          recordingFollowUp = true;
          const followUp = await client.search({
            realm: "intl",
            league: "Standard",
            queryBody,
          });
          assert.equal(followUp.tier, "L1");
          assert.equal(followUp.authTier, "auth");
          assert.equal(followUp.authFallback, false);
          assert.equal(followUp.listings.length, 1);
          assert.equal(secondSearchCookies.length, 2);
          assert.equal(
            secondSearchCookies.every((c) => c === `POESESSID=${batchSecret}`),
            true,
          );
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    );
  });
});
