// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  CimdError,
  createGoogleUpstreamProvider,
  createOAuthRuntime,
  type DnsLookupAllFn,
  isAllowedUpstreamUser,
  isPrivateOrBlockedIp,
  loadMcpServerConfig,
  loadOAuthServerConfig,
  OAuthStore,
  resolveCimdClient,
  sha256Hex,
  startMcpHttpServer,
  validateOAuthPublicUrl,
} from "../src/index.js";

describe("OAuth 2.1 configuration and SQLite store invariants", () => {
  it("enforces https publicUrl in production and requires paired upstream credentials", () => {
    assert.equal(
      validateOAuthPublicUrl("https://mcp.example.com/", false),
      "https://mcp.example.com",
    );
    assert.throws(() => validateOAuthPublicUrl("http://mcp.example.com", false));
    assert.throws(() => validateOAuthPublicUrl("http://127.0.0.1:38420", false));
    assert.equal(validateOAuthPublicUrl("http://127.0.0.1:38420/", true), "http://127.0.0.1:38420");

    assert.equal(loadOAuthServerConfig({}, {}), null);
    assert.throws(() =>
      loadOAuthServerConfig(
        {},
        {
          POB2_MCP_GITHUB_CLIENT_ID: "gh-only-id",
          POB2_MCP_PUBLIC_URL: "https://mcp.example.com",
        },
      ),
    );
    assert.throws(() =>
      loadOAuthServerConfig(
        {},
        {
          POB2_MCP_GITHUB_CLIENT_ID: "gh-id",
          POB2_MCP_GITHUB_CLIENT_SECRET: "gh-secret",
        },
      ),
    );
    // P1-2: Non-empty POB2_MCP_ALLOWED_USERS with only commas/whitespace refuses startup instead of falling open.
    assert.throws(() =>
      loadOAuthServerConfig(
        {},
        {
          POB2_MCP_PUBLIC_URL: "https://mcp.example.com",
          POB2_MCP_GITHUB_CLIENT_ID: "gh-id",
          POB2_MCP_GITHUB_CLIENT_SECRET: "gh-secret",
          POB2_MCP_ALLOWED_USERS: " , , ",
        },
      ),
    );
    // Programmatic non-empty blank allowedUsers array also throws instead of falling open.
    assert.throws(() =>
      loadOAuthServerConfig(
        {
          publicUrl: "https://mcp.example.com",
          github: { clientId: "gh-id", clientSecret: "gh-secret" },
          allowedUsers: ["  ", ""],
        },
        {},
      ),
    );
    const openExplicit = loadOAuthServerConfig(
      {
        publicUrl: "https://mcp.example.com",
        github: { clientId: "gh-id", clientSecret: "gh-secret" },
        allowedUsers: [],
      },
      {},
    );
    assert.deepEqual(openExplicit?.allowedUsers, []);
  });

  it("ignores unverified Google emails when matching POB2_MCP_ALLOWED_USERS", async () => {
    const makeFetch = (emailVerified: boolean): typeof fetch => {
      return async (url) => {
        if (String(url).includes("token")) {
          return new Response(JSON.stringify({ access_token: "g_tok" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            sub: "sub-77",
            email: "alice@example.com",
            email_verified: emailVerified,
          }),
          { status: 200 },
        );
      };
    };

    const unverifiedProvider = createGoogleUpstreamProvider(
      { clientId: "cid", clientSecret: "csec" },
      { fetchImpl: makeFetch(false) },
    );
    const unverifiedId = await unverifiedProvider.exchangeCodeForIdentity({
      code: "c",
      redirectUri: "https://mcp.example.com/oauth/callback/google",
    });
    assert.equal(unverifiedId.email, undefined);
    assert.equal(isAllowedUpstreamUser(unverifiedId, ["alice@example.com"]), false);
    assert.equal(isAllowedUpstreamUser(unverifiedId, ["google:sub-77"]), true);

    const verifiedProvider = createGoogleUpstreamProvider(
      { clientId: "cid", clientSecret: "csec" },
      { fetchImpl: makeFetch(true) },
    );
    const verifiedId = await verifiedProvider.exchangeCodeForIdentity({
      code: "c",
      redirectUri: "https://mcp.example.com/oauth/callback/google",
    });
    assert.equal(verifiedId.email, "alice@example.com");
    assert.equal(isAllowedUpstreamUser(verifiedId, ["alice@example.com"]), true);
  });

  it("persists only SHA-256 hashes in SQLite, enforces single-use codes, and revokes token families on replay", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-store-"));
    const store = new OAuthStore({ dataDir: dir, maxDcrClients: 2 });
    const resource = "https://mcp.example.com/mcp";

    try {
      const c1 = store.registerDcrClient({
        clientName: "Client 1",
        redirectUris: ["https://client1.example.com/cb"],
        nowMs: 1_000,
      });
      const c2 = store.registerDcrClient({
        clientName: "Client 2",
        redirectUris: ["https://client2.example.com/cb"],
        nowMs: 1_100,
      });
      // Touch c1 so c2 becomes LRU and gets evicted when c3 is registered.
      assert.ok(store.getClient(c1.clientId, 1_200) !== null);
      const c3 = store.registerDcrClient({
        clientName: "Client 3",
        redirectUris: ["https://client3.example.com/cb"],
        nowMs: 1_300,
      });
      assert.equal(store.countDcrClients(), 2);
      assert.ok(store.getClient(c1.clientId, 1_400) !== null);
      assert.ok(store.getClient(c3.clientId, 1_400) !== null);
      assert.equal(store.getClient(c2.clientId, 1_400), null);

      const authCode = store.createAuthorizationCode({
        userId: "github:1001",
        clientId: c1.clientId,
        redirectUri: "https://client1.example.com/cb",
        codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        codeChallengeMethod: "S256",
        resource,
        scope: "mcp:tools",
        nowMs: 2_000,
      });

      const firstConsume = store.consumeAuthorizationCode(authCode, 2_100);
      assert.ok(firstConsume !== null);
      assert.equal(firstConsume.userId, "github:1001");
      // Single-use: second consumption must fail.
      assert.equal(store.consumeAuthorizationCode(authCode, 2_200), null);

      const pair1 = store.issueTokenPair({
        userId: "github:1001",
        clientId: c1.clientId,
        resource,
        scope: "mcp:tools",
        nowMs: 3_000,
      });

      // Verify zero plaintext tokens or auth codes exist in the SQLite database.
      const inspectDb = new DatabaseSync(store.dbPath, { readOnly: true });
      try {
        const tokenRows = inspectDb.prepare("SELECT token_hash FROM oauth_tokens").all();
        const hashes = tokenRows.map((row) => String(row.token_hash ?? ""));
        assert.ok(hashes.includes(sha256Hex(pair1.accessToken)));
        assert.ok(hashes.includes(sha256Hex(pair1.refreshToken)));
        assert.ok(!hashes.includes(pair1.accessToken));
        assert.ok(!hashes.includes(pair1.refreshToken));
      } finally {
        inspectDb.close();
      }

      // Access token verifies only for matching audience resource.
      assert.equal(
        store.verifyAccessToken(pair1.accessToken, resource, 3_100)?.userId,
        "github:1001",
      );
      assert.equal(
        store.verifyAccessToken(pair1.accessToken, "https://other.example.com/mcp", 3_100),
        null,
      );

      // Rotate refresh token once -> succeeds and issues pair2.
      const rot1 = store.rotateRefreshToken(pair1.refreshToken, c1.clientId, resource, 4_000);
      assert.equal(rot1.ok, true);
      if (!rot1.ok) {
        return;
      }
      assert.equal(
        store.verifyAccessToken(rot1.tokens.accessToken, resource, 4_100)?.userId,
        "github:1001",
      );

      // Replay already-rotated refresh token -> revokes the ENTIRE token family.
      const replay = store.rotateRefreshToken(pair1.refreshToken, c1.clientId, resource, 4_200);
      assert.equal(replay.ok, false);
      if (!replay.ok) {
        assert.equal(replay.reason, "reused_revoked_family");
      }
      assert.equal(store.verifyAccessToken(rot1.tokens.accessToken, resource, 4_300), null);
      const afterFamilyRevoke = store.rotateRefreshToken(
        rot1.tokens.refreshToken,
        c1.clientId,
        resource,
        4_400,
      );
      assert.equal(afterFamilyRevoke.ok, false);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CIMD metadata discovery and SSRF defenses", () => {
  it("classifies private, loopback, metadata, CGNAT, and mapped IPv6 addresses as blocked", () => {
    for (const blocked of [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "169.254.169.254",
      "198.18.0.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "::127.0.0.1",
      "::7f00:1",
      "::ffff:0:127.0.0.1",
      "0000:0000:0000:0000:0000:ffff:7f00:1",
      "2002:7f00:0001::",
      "2001:0000:4136:e378::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "not-an-ip",
    ]) {
      assert.equal(isPrivateOrBlockedIp(blocked), true, `Expected blocked IP: ${blocked}`);
    }
    for (const allowed of ["93.184.216.34", "1.1.1.1", "2606:2800:220:1:248:1893:25c8:1946"]) {
      assert.equal(isPrivateOrBlockedIp(allowed), false, `Expected public IP: ${allowed}`);
    }
  });

  it("resolves valid CIMD documents with LRU caching and blocks SSRF, HTTP, redirects, stream errors, and mismatches", async () => {
    const store = new OAuthStore({ dataDir: os.tmpdir(), dbPath: ":memory:", maxCimdClients: 2 });
    try {
      const publicDns: DnsLookupAllFn = async () => [{ address: "93.184.216.34", family: 4 }];
      let fetchCalls = 0;
      const clientId = "https://client.example.com/oauth/client.json";
      const okFetch: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            client_id: clientId,
            client_name: "Example MCP Client",
            redirect_uris: ["https://client.example.com/callback"],
            token_endpoint_auth_method: "none",
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "cache-control": "max-age=300",
            },
          },
        );
      };

      const resolved = await resolveCimdClient(clientId, {
        store,
        dnsLookup: publicDns,
        fetchImpl: okFetch,
        nowMs: 10_000,
      });
      assert.equal(resolved.kind, "cimd");
      assert.equal(resolved.clientId, clientId);
      assert.deepEqual(resolved.redirectUris, ["https://client.example.com/callback"]);
      assert.equal(fetchCalls, 1);

      // Cached hit within TTL must not re-fetch.
      const cached = await resolveCimdClient(clientId, {
        store,
        dnsLookup: publicDns,
        fetchImpl: okFetch,
        nowMs: 20_000,
      });
      assert.equal(cached.clientName, "Example MCP Client");
      assert.equal(fetchCalls, 1);

      // Non-HTTPS client_id rejected.
      await assert.rejects(
        () =>
          resolveCimdClient("http://client.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: okFetch,
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "invalid_client_id",
      );

      // SSRF blocked for private/loopback/metadata DNS responses.
      for (const badIp of ["127.0.0.1", "169.254.169.254", "10.0.0.1", "::1"]) {
        const badDns: DnsLookupAllFn = async () => [
          { address: badIp, family: badIp.includes(":") ? 6 : 4 },
        ];
        await assert.rejects(
          () =>
            resolveCimdClient("https://ssrf.example.com/client.json", {
              dnsLookup: badDns,
              fetchImpl: okFetch,
            }),
          (err: unknown) => err instanceof CimdError && err.reason === "ssrf_blocked",
          `Expected ssrf_blocked for ${badIp}`,
        );
      }

      // 302 redirect rejected.
      await assert.rejects(
        () =>
          resolveCimdClient("https://redirect.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: async () =>
              new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }),
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "redirect_blocked",
      );

      // Oversized > 32 KiB rejected.
      await assert.rejects(
        () =>
          resolveCimdClient("https://big.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: async () => new Response("a".repeat(40 * 1024), { status: 200 }),
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "too_large",
      );

      // Mismatched client_id rejected.
      await assert.rejects(
        () =>
          resolveCimdClient("https://mismatch.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  client_id: "https://evil.example.com/other.json",
                  redirect_uris: ["https://mismatch.example.com/cb"],
                }),
                { status: 200 },
              ),
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "invalid_metadata",
      );

      // P1-3: Mid-stream read error maps to CimdError('fetch_failed') and non-200 bodies are cancelled.
      let cancelledNon200 = false;
      await assert.rejects(
        () =>
          resolveCimdClient("https://err500.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: async () =>
              new Response(
                new ReadableStream({
                  cancel() {
                    cancelledNon200 = true;
                  },
                }),
                { status: 500 },
              ),
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "fetch_failed",
      );
      assert.equal(cancelledNon200, true);

      await assert.rejects(
        () =>
          resolveCimdClient("https://broken-stream.example.com/client.json", {
            dnsLookup: publicDns,
            fetchImpl: async () =>
              new Response(
                new ReadableStream({
                  pull(controller) {
                    controller.error(new Error("socket reset"));
                  },
                }),
                { status: 200 },
              ),
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "fetch_failed",
      );

      // P2-1: CIMD cache enforces maxCimdClients=2 via LRU eviction.
      store.upsertCimdClient({
        clientId: "https://cimd-2.example.com/client.json",
        clientName: "C2",
        redirectUris: ["https://cimd-2.example.com/cb"],
        ttlMs: 300_000,
        nowMs: 25_000,
      });
      store.upsertCimdClient({
        clientId: "https://cimd-3.example.com/client.json",
        clientName: "C3",
        redirectUris: ["https://cimd-3.example.com/cb"],
        ttlMs: 300_000,
        nowMs: 30_000,
      });
      assert.equal(store.countCimdClients(), 2);
      assert.equal(store.getClient(clientId, 31_000), null);
      assert.ok(store.getClient("https://cimd-3.example.com/client.json", 31_000) !== null);

      // End-to-end CIMD timeout starts BEFORE DNS lookup; hanging or slow DNS never connects.
      let fetchCalledAfterDnsTimeout = false;
      await assert.rejects(
        () =>
          resolveCimdClient("https://slow-dns.example.com/client.json", {
            timeoutMs: 80,
            dnsLookup: () => new Promise(() => {}),
            fetchImpl: async () => {
              fetchCalledAfterDnsTimeout = true;
              return new Response("{}", { status: 200 });
            },
          }),
        (err: unknown) => err instanceof CimdError && err.reason === "fetch_failed",
      );
      assert.equal(fetchCalledAfterDnsTimeout, false);
    } finally {
      store.close();
    }
  });

  it("re-enforces allowedUsers on Bearer & refresh after restart and measures /oauth/token nowMs after body read", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-live-allow-"));
    const dbPath = path.join(dir, "oauth.sqlite");
    let nowMs = 1_000_000;
    const baseCfg = loadOAuthServerConfig(
      {
        publicUrl: "http://127.0.0.1:38420",
        github: { clientId: "gh-id", clientSecret: "gh-secret" },
        allowedUsers: ["alice_gh"],
        allowHttpLoopback: true,
      },
      {},
    );
    assert.ok(baseCfg !== null);

    // Phase 1: Issue tokens for alice while allowed via login alias.
    const rt1 = createOAuthRuntime({
      dataDir: dir,
      dbPath,
      oauthConfig: baseCfg,
      nowProvider: () => nowMs,
    });
    const dcr = rt1.store.registerDcrClient({
      clientName: "Live Allowlist Client",
      redirectUris: ["http://127.0.0.1:9999/cb"],
      nowMs,
    });
    const pair = rt1.store.issueTokenPair({
      userId: "github:501",
      identityKeys: ["github:501", "alice_gh"],
      clientId: dcr.clientId,
      resource: baseCfg.resource,
      scope: "mcp:tools",
      nowMs,
    });
    const allowedCheck = await rt1.authenticateRequest(
      new Request("http://127.0.0.1:38420/mcp", {
        headers: { authorization: `Bearer ${pair.accessToken}` },
      }),
    );
    assert.equal(allowedCheck.ok, true);
    rt1.close();

    // Phase 2: Restart with alice removed from allowedUsers; existing Bearer and refresh both fail immediately.
    const restrictedCfg = loadOAuthServerConfig(
      {
        publicUrl: "http://127.0.0.1:38420",
        github: { clientId: "gh-id", clientSecret: "gh-secret" },
        allowedUsers: ["bob_gh"],
        allowHttpLoopback: true,
      },
      {},
    );
    assert.ok(restrictedCfg !== null);
    const rt2 = createOAuthRuntime({
      dataDir: dir,
      dbPath,
      oauthConfig: restrictedCfg,
      nowProvider: () => nowMs,
    });
    const server = await startMcpHttpServer({
      config: loadMcpServerConfig(
        {
          host: "127.0.0.1",
          port: 0,
          dataDir: dir,
          runtimeDir: dir,
          engineDir: dir,
          publicUrl: restrictedCfg.publicUrl,
        },
        {},
      ),
      authenticateRequest: rt2.authenticateRequest,
      extraRoutes: rt2.extraRoutes,
    });

    try {
      const deniedBearer = await rt2.authenticateRequest(
        new Request("http://127.0.0.1:38420/mcp", {
          headers: { authorization: `Bearer ${pair.accessToken}` },
        }),
      );
      assert.equal(deniedBearer.ok, false);
      if (!deniedBearer.ok) {
        assert.equal(deniedBearer.status, 401);
      }

      const refreshRes = await fetch(`${server.url}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: pair.refreshToken,
          client_id: dcr.clientId,
        }).toString(),
      });
      assert.equal(refreshRes.status, 403);
      const refreshBody: unknown = await refreshRes.json();
      assert.ok(isRecord(refreshBody) && refreshBody.error === "access_denied");

      // Phase 3: Slow body streaming past auth code expiry is evaluated AFTER body completes.
      const verifier = "slow-body-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
      const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
      const code = rt2.store.createAuthorizationCode({
        userId: "github:502",
        identityKeys: ["github:502", "bob_gh"],
        clientId: dcr.clientId,
        redirectUri: "http://127.0.0.1:9999/cb",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        resource: restrictedCfg.resource,
        scope: "mcp:tools",
        nowMs,
      });

      const payload = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: dcr.clientId,
        redirect_uri: "http://127.0.0.1:9999/cb",
        code_verifier: verifier,
      }).toString();

      const slowResult = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: server.host,
            port: server.port,
            path: "/oauth/token",
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "Transfer-Encoding": "chunked",
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        req.write(payload.slice(0, 16));
        setTimeout(() => {
          // Advance clock past the 5-minute auth code TTL before finishing the request body.
          nowMs += 6 * 60 * 1_000;
          req.end(payload.slice(16));
        }, 40);
      });
      assert.equal(slowResult.status, 400);
      const slowParsed: unknown = JSON.parse(slowResult.body);
      assert.ok(isRecord(slowParsed) && slowParsed.error === "invalid_grant");
    } finally {
      await server.close();
      rt2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
