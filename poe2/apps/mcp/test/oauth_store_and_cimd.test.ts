// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  CimdError,
  type DnsLookupAllFn,
  isPrivateOrBlockedIp,
  loadOAuthServerConfig,
  OAuthStore,
  resolveCimdClient,
  sha256Hex,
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
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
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

  it("resolves valid CIMD documents with caching and blocks SSRF, HTTP, redirects, and mismatches", async () => {
    const store = new OAuthStore({ dataDir: os.tmpdir(), dbPath: ":memory:" });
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
    } finally {
      store.close();
    }
  });
});
