// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AnalyzerWorker, BridgeLoadClient } from "@pob4agents/analyzer";
import { isRecord, readOptionalString, xmlToShareCode } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";
import {
  createOAuthRuntime,
  loadMcpServerConfig,
  loadOAuthServerConfig,
  type McpEngineWorker,
  POE2_MCP_TOOL_NAMES,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

const SAMPLE_POE2_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Witch" ascendClassName="Infernalist" />',
  "  <Notes>OAuth tenant build notes</Notes>",
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" nodes="10,20,30" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">Rarity: RARE\nDoom Bow\nGemini Bow\nImplicits: 0\n+80 to maximum Life</Item>',
  '    <ItemSet id="1"><Slot name="Weapon 1" itemId="1" /></ItemSet>',
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" /></Config>',
  "</PathOfBuilding2>",
].join("\n");

interface MockUpstreamServer {
  readonly url: string;
  lastGoogleCodeChallenge: string | null;
  lastGoogleCodeVerifier: string | null;
  close(): Promise<void>;
}

async function startMockUpstreamIdP(): Promise<MockUpstreamServer> {
  const state: {
    lastGoogleCodeChallenge: string | null;
    lastGoogleCodeVerifier: string | null;
  } = {
    lastGoogleCodeChallenge: null,
    lastGoogleCodeVerifier: null,
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && reqUrl.pathname === "/github/token") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: "gho_mock_upstream_token", token_type: "bearer" }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/github/user") {
      if (req.headers.authorization !== "Bearer gho_mock_upstream_token") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 4242, login: "exile-alice", email: "alice@example.com" }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/google/token") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        state.lastGoogleCodeVerifier = params.get("code_verifier");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: "goog_mock_upstream_token", token_type: "Bearer" }));
      });
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/google/userinfo") {
      if (req.headers.authorization !== "Bearer goog_mock_upstream_token") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          sub: "sub-9999",
          email: "bob@example.com",
          email_verified: true,
          name: "Bob Exile",
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    get lastGoogleCodeChallenge() {
      return state.lastGoogleCodeChallenge;
    },
    set lastGoogleCodeChallenge(v: string | null) {
      state.lastGoogleCodeChallenge = v;
    },
    get lastGoogleCodeVerifier() {
      return state.lastGoogleCodeVerifier;
    },
    set lastGoogleCodeVerifier(v: string | null) {
      state.lastGoogleCodeVerifier = v;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function createLightweightEngineWorker(workerId: string): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;

  const call: EngineCaller = async (method) => {
    reqCount += 1;
    const m: string = method;
    switch (m) {
      case "get_build_info":
        return {
          level: 94,
          classId: 1,
          className: "Witch",
          ascendClassName: "Infernalist",
          treeVersion: "0_5",
          pointsUsed: 3,
          pointsTotal: 120,
          ascUsed: 8,
        };
      case "get_stats":
        return {
          stats: {
            CombinedDPS: 100_000,
            TotalDPS: 100_000,
            TotalEHP: 20_000,
            Life: 2400,
            EnergyShield: 1000,
            FireResist: 75,
            ColdResist: 75,
            LightningResist: 75,
            ChaosResist: 30,
          },
        };
      case "get_notes":
        return { text: "OAuth tenant build notes" };
      case "save_xml":
        return { xml: SAMPLE_POE2_XML };
      case "export_code":
        return { code: xmlToShareCode(SAMPLE_POE2_XML) };
      case "list_items":
        return {
          slots: [{ name: "Weapon 1", selItemId: 1 }],
          items: [{ id: 1, name: "Doom Bow", baseName: "Gemini Bow", rarity: "RARE", raw: "" }],
        };
      case "list_skills":
        return { mainSocketGroup: 1, groups: [] };
      case "get_tree_state":
        return { allocatedNodes: [10, 20, 30], treeVersion: "0_5" };
      case "red_text_probe":
        return {
          items: [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        };
      case "eval_honest_dehydration":
        return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0 };
      case "get_engine_diagnostics":
        return { bridgeHealthy: true };
      default:
        return { ok: true };
    }
  };

  const analyzerWorker: AnalyzerWorker = {
    slotName: workerId,
    get lastGoodCode() {
      return lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      hasLoadedBuild = v;
    },
    pobVersion: "0.5.5-test",
    engineDir: "/fake/engine",
    isAlive: () => alive,
    getGeneration: () => 1,
    getRequestCount: () => reqCount,
    getCaps: () => ({ cowSnapshot: true }),
    call,
    async callBatch(calls) {
      const out: Record<string, unknown>[] = [];
      for (const c of calls) {
        out.push(await call(c.method, c.params ?? {}));
      }
      return out;
    },
    getEngineDiagnostics: () => call("get_engine_diagnostics", {}),
  };

  const loadClient: BridgeLoadClient = {
    call,
    getCaps: () => ({ cowSnapshot: true }),
    recordLoadedBuild(code) {
      lastGoodCode = code;
      hasLoadedBuild = true;
    },
  };

  return {
    workerId,
    analyzerWorker,
    loadClient,
    isAlive: () => alive,
    async close() {
      alive = false;
    },
  };
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${text.slice(0, 200)}`);
  return parsed;
}

function makePkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function extractCookiePair(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw.split(";")[0]?.trim() ?? "";
}

function extractHiddenInput(html: string, name: string): string {
  const re = new RegExp(`name="${name}"\\s+value="([^"]+)"`);
  const m = re.exec(html);
  assert.ok(m?.[1] !== undefined, `Missing hidden input ${name} in login selector HTML`);
  return m[1];
}

async function runCompleteOAuthLogin(params: {
  readonly serverUrl: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly provider: "github" | "google";
  readonly state: string;
  readonly resource: string;
  readonly idp: MockUpstreamServer;
}): Promise<{
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly callbackUrl: URL;
}> {
  const pkce = makePkce();
  const authUrl = new URL("/oauth/authorize", params.serverUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", params.clientId);
  authUrl.searchParams.set("redirect_uri", params.redirectUri);
  authUrl.searchParams.set("code_challenge", pkce.challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", params.state);
  authUrl.searchParams.set("resource", params.resource);
  authUrl.searchParams.set("scope", "mcp:tools");

  const authRes = await fetch(authUrl, { redirect: "manual" });
  assert.equal(authRes.status, 200);
  const csp = authRes.headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("default-src 'none'"));
  // P0-4: CSP form-action whitelists exact enabled upstream origin without wildcard '*'.
  assert.ok(csp.includes(`form-action 'self' ${new URL(params.idp.url).origin}`));
  assert.ok(!csp.includes("*"));
  const cookie = extractCookiePair(authRes);
  assert.ok(cookie.startsWith("pob2_mcp_oauth_bind="));

  const html = await authRes.text();
  // P1-1: Consent page displays escaped clientId and redirectUri origin.
  assert.ok(html.includes(params.clientId));
  assert.ok(html.includes(new URL(params.redirectUri).origin));
  const nonce = extractHiddenInput(html, "nonce");

  // P0-4: GET /oauth/login is rejected with 405 Method Not Allowed.
  const getLogin = await fetch(
    `${params.serverUrl}/oauth/login?nonce=${encodeURIComponent(nonce)}&provider=${params.provider}`,
    { redirect: "manual", headers: { cookie } },
  );
  assert.equal(getLogin.status, 405);

  const loginRes = await fetch(`${params.serverUrl}/oauth/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
    },
    body: new URLSearchParams({ nonce, provider: params.provider }).toString(),
  });
  assert.equal(loginRes.status, 302);
  const upstreamRedirect = new URL(loginRes.headers.get("location") ?? "");
  const upstreamState = upstreamRedirect.searchParams.get("state") ?? "";
  assert.equal(upstreamState, nonce);
  if (params.provider === "google") {
    params.idp.lastGoogleCodeChallenge = upstreamRedirect.searchParams.get("code_challenge");
    assert.equal(upstreamRedirect.searchParams.get("code_challenge_method"), "S256");
  }

  // Verify CSRF protection: callback WITHOUT binding cookie is rejected.
  const csrfProbe = await fetch(
    `${params.serverUrl}/oauth/callback/${params.provider}?code=upstream_ok&state=${encodeURIComponent(nonce)}`,
    { redirect: "manual" },
  );
  assert.equal(csrfProbe.status, 400);

  // Legitimate callback WITH binding cookie returns local single-use code + state + RFC 9207 iss.
  const cbRes = await fetch(
    `${params.serverUrl}/oauth/callback/${params.provider}?code=upstream_ok&state=${encodeURIComponent(nonce)}`,
    {
      redirect: "manual",
      headers: { cookie },
    },
  );
  assert.equal(cbRes.status, 302);
  const callbackUrl = new URL(cbRes.headers.get("location") ?? "");
  const localCode = callbackUrl.searchParams.get("code") ?? "";
  assert.ok(localCode.length >= 32);

  const tokenRes = await fetch(`${params.serverUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: localCode,
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      code_verifier: pkce.verifier,
      resource: params.resource,
    }).toString(),
  });
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.headers.get("cache-control"), "no-store");
  const tokenBody = parseJsonRecord(await tokenRes.text());
  const accessToken = readOptionalString(tokenBody, "access_token") ?? "";
  const refreshToken = readOptionalString(tokenBody, "refresh_token") ?? "";
  assert.ok(accessToken.length >= 32);
  assert.ok(refreshToken.length >= 32);
  return { accessToken, refreshToken, callbackUrl };
}

async function startOAuthWiredServer(params: {
  readonly dataDir: string;
  readonly idp: MockUpstreamServer;
  readonly trustProxy?: "none" | "cloudflare" | undefined;
  readonly rateLimitMcpPerMin?: number | undefined;
  readonly rateLimitDcrPerHour?: number | undefined;
  readonly enableGoogle?: boolean | undefined;
  readonly allowedUsers?: readonly string[] | undefined;
}): Promise<{ readonly server: RunningMcpHttpServer; closeAll(): Promise<void> }> {
  // Reserve a free loopback port so canonical publicUrl matches the listening port.
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const addr = probe.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const publicUrl = `http://127.0.0.1:${port}`;
  const config = loadMcpServerConfig(
    {
      host: "127.0.0.1",
      port,
      publicUrl,
      dataDir: params.dataDir,
      trustProxy: params.trustProxy ?? "none",
      rateLimitMcpPerMin: params.rateLimitMcpPerMin ?? 60,
      rateLimitDcrPerHour: params.rateLimitDcrPerHour ?? 10,
    },
    {},
  );
  const enableGoogle = params.enableGoogle !== false;
  const oauthConfig = loadOAuthServerConfig(
    {
      publicUrl,
      allowHttpLoopback: true,
      github: { clientId: "gh-test-id", clientSecret: "gh-test-secret" },
      ...(enableGoogle
        ? { google: { clientId: "goog-test-id", clientSecret: "goog-test-secret" } }
        : {}),
      ...(params.allowedUsers !== undefined ? { allowedUsers: params.allowedUsers } : {}),
      rateLimitDcrPerHour: params.rateLimitDcrPerHour ?? 10,
    },
    {},
  );
  assert.ok(oauthConfig !== null);

  const oauthRuntime = createOAuthRuntime({
    dataDir: params.dataDir,
    oauthConfig,
    githubOverrides: {
      authorizeUrl: `${params.idp.url}/github/authorize`,
      tokenUrl: `${params.idp.url}/github/token`,
      userInfoUrl: `${params.idp.url}/github/user`,
    },
    googleOverrides: {
      authorizeUrl: `${params.idp.url}/google/authorize`,
      tokenUrl: `${params.idp.url}/google/token`,
      userInfoUrl: `${params.idp.url}/google/userinfo`,
    },
  });

  const server = await startMcpHttpServer({
    config,
    authenticateRequest: oauthRuntime.authenticateRequest,
    extraRoutes: oauthRuntime.extraRoutes,
    workerFactory: createLightweightEngineWorker,
  });

  return {
    server,
    async closeAll() {
      await server.close();
      oauthRuntime.close();
    },
  };
}

describe("OAuth 2.1 end-to-end flow, cross-tenant isolation, and rate limiting", () => {
  it("serves RFC 9728/8414 discovery, DCR validation, and rejects invalid PKCE code_verifier", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-disc-"));
    const idp = await startMockUpstreamIdP();
    const wired = await startOAuthWiredServer({ dataDir: dir, idp });
    const baseUrl = wired.server.url;
    const resource = `${baseUrl}/mcp`;

    try {
      const unauth = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.headers.get("x-content-type-options"), "nosniff");
      assert.equal(unauth.headers.get("x-frame-options"), "DENY");
      const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
      assert.ok(
        wwwAuth.includes(`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`),
      );

      const prmRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
      assert.equal(prmRes.status, 200);
      const prm = parseJsonRecord(await prmRes.text());
      assert.equal(prm.resource, resource);
      assert.deepEqual(prm.authorization_servers, [baseUrl]);

      const asmRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
      assert.equal(asmRes.status, 200);
      const asm = parseJsonRecord(await asmRes.text());
      assert.equal(asm.issuer, baseUrl);
      assert.equal(asm.authorization_response_iss_parameter_supported, true);
      assert.equal(asm.client_id_metadata_document_supported, true);

      const badDcr = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["javascript:alert(1)"] }),
      });
      assert.equal(badDcr.status, 400);

      const redirectUri = "https://gemini-client.example.com/oauth/cb";
      const dcrRes = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Gemini Web Client",
          redirect_uris: [redirectUri],
          unknown_gemini_extension: { nested: true },
        }),
      });
      assert.equal(dcrRes.status, 201);
      const dcr = parseJsonRecord(await dcrRes.text());
      const clientId = readOptionalString(dcr, "client_id") ?? "";
      assert.ok(clientId.startsWith("dcr_"));

      const badPkce = makePkce();
      const badAuthRes = await fetch(
        `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(badPkce.challenge)}&code_challenge_method=S256&state=pkce_test&resource=${encodeURIComponent(resource)}`,
        { redirect: "manual" },
      );
      const badCookie = extractCookiePair(badAuthRes);
      const badNonce = extractHiddenInput(await badAuthRes.text(), "nonce");
      await fetch(`${baseUrl}/oauth/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: badCookie },
        body: new URLSearchParams({ nonce: badNonce, provider: "github" }).toString(),
      });
      const badCb = await fetch(
        `${baseUrl}/oauth/callback/github?code=ok&state=${encodeURIComponent(badNonce)}`,
        { redirect: "manual", headers: { cookie: badCookie } },
      );
      const badCode = new URL(badCb.headers.get("location") ?? "").searchParams.get("code") ?? "";
      const wrongVerifierRes = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: badCode,
          client_id: clientId,
          redirect_uri: redirectUri,
          code_verifier: "wrong_verifier_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }).toString(),
      });
      assert.equal(wrongVerifierRes.status, 400);
    } finally {
      await wired.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs 4096-char state GitHub+Google PKCE login, Dual-Era MCP isolation, rotation replay, and revocation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oauth-e2e-"));
    const idp = await startMockUpstreamIdP();
    const wired = await startOAuthWiredServer({ dataDir: dir, idp });
    const baseUrl = wired.server.url;
    const resource = `${baseUrl}/mcp`;

    try {
      const redirectUri = "https://gemini-client.example.com/oauth/cb";
      const dcrRes = await fetch(`${baseUrl}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Gemini Web Client", redirect_uris: [redirectUri] }),
      });
      const dcr = parseJsonRecord(await dcrRes.text());
      const clientId = readOptionalString(dcr, "client_id") ?? "";
      assert.ok(clientId.startsWith("dcr_"));

      const longState = "S".repeat(4_096);
      const alice = await runCompleteOAuthLogin({
        serverUrl: baseUrl,
        clientId,
        redirectUri,
        provider: "github",
        state: longState,
        resource,
        idp,
      });
      assert.equal(alice.callbackUrl.searchParams.get("state"), longState);
      assert.equal(alice.callbackUrl.searchParams.get("iss"), baseUrl);

      const importRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${alice.accessToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "poe2_import_build",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "poe2_import_build",
            arguments: { source: SAMPLE_POE2_XML },
            _meta: MODERN_META,
          },
        }),
      });
      assert.equal(importRes.status, 200);
      const importRpc = parseJsonRecord(await importRes.text());
      assert.ok(isRecord(importRpc.result) && Array.isArray(importRpc.result.content));
      const importFirst = importRpc.result.content[0];
      assert.ok(isRecord(importFirst) && typeof importFirst.text === "string");
      const aliceBuildId = readOptionalString(parseJsonRecord(importFirst.text), "build_id") ?? "";
      assert.ok(aliceBuildId.startsWith("bld_"));

      const legacyListRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${alice.accessToken}`,
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      assert.equal(legacyListRes.status, 200);
      const legacyRpc = parseJsonRecord(await legacyListRes.text());
      assert.ok(isRecord(legacyRpc.result) && Array.isArray(legacyRpc.result.tools));
      assert.equal(legacyRpc.result.tools.length, POE2_MCP_TOOL_NAMES.length);

      const bob = await runCompleteOAuthLogin({
        serverUrl: baseUrl,
        clientId,
        redirectUri,
        provider: "google",
        state: "google-bob-state",
        resource,
        idp,
      });
      assert.ok(idp.lastGoogleCodeChallenge !== null && idp.lastGoogleCodeVerifier !== null);
      // P2-6: Cryptographically verify SHA256(code_verifier) === code_challenge sent to Google.
      const expectedGoogleChallenge = crypto
        .createHash("sha256")
        .update(idp.lastGoogleCodeVerifier, "ascii")
        .digest("base64url");
      assert.equal(expectedGoogleChallenge, idp.lastGoogleCodeChallenge);

      const bobProbe = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${bob.accessToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "poe2_diagnose_build",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "poe2_diagnose_build",
            arguments: { build_id: aliceBuildId },
            _meta: MODERN_META,
          },
        }),
      });
      assert.equal(bobProbe.status, 200);
      const bobRpc = parseJsonRecord(await bobProbe.text());
      assert.ok(isRecord(bobRpc.result) && bobRpc.result.isError === true);
      assert.ok(Array.isArray(bobRpc.result.content) && isRecord(bobRpc.result.content[0]));
      const bobErrPayload = parseJsonRecord(String(bobRpc.result.content[0].text));
      assert.ok(isRecord(bobErrPayload.error));
      assert.equal(bobErrPayload.error.code, "POE2-BUILD-NOT-FOUND");

      const rotRes = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: alice.refreshToken,
          client_id: clientId,
        }).toString(),
      });
      assert.equal(rotRes.status, 200);
      const aliceRotatedAccess =
        readOptionalString(parseJsonRecord(await rotRes.text()), "access_token") ?? "";
      assert.ok(aliceRotatedAccess.length >= 32);

      const replayRes = await fetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: alice.refreshToken,
          client_id: clientId,
        }).toString(),
      });
      assert.equal(replayRes.status, 400);

      const revokedMcp = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceRotatedAccess}`,
        },
        body: "{}",
      });
      assert.equal(revokedMcp.status, 401);

      const revokeRes = await fetch(`${baseUrl}/oauth/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: bob.accessToken }).toString(),
      });
      assert.equal(revokeRes.status, 200);
      const bobAfterRevoke = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bob.accessToken}` },
        body: "{}",
      });
      assert.equal(bobAfterRevoke.status, 401);
    } finally {
      await wired.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces 429 rate limits and honors CF-Connecting-IP only when trustProxy is cloudflare", async () => {
    const dirNone = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-rl-none-"));
    const dirCf = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-rl-cf-"));
    const idp = await startMockUpstreamIdP();
    const serverNone = await startOAuthWiredServer({
      dataDir: dirNone,
      idp,
      trustProxy: "none",
      rateLimitMcpPerMin: 2,
      rateLimitDcrPerHour: 1,
    });
    const serverCf = await startOAuthWiredServer({
      dataDir: dirCf,
      idp,
      trustProxy: "cloudflare",
      rateLimitMcpPerMin: 2,
      rateLimitDcrPerHour: 1,
    });

    try {
      // With trustProxy="none", spoofed CF-Connecting-IP headers are ignored (same loopback bucket).
      const r1 = await fetch(`${serverNone.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
        body: "{}",
      });
      const r2 = await fetch(`${serverNone.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.11" },
        body: "{}",
      });
      const r3 = await fetch(`${serverNone.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.12" },
        body: "{}",
      });
      assert.equal(r1.status, 401);
      assert.equal(r2.status, 401);
      assert.equal(r3.status, 429);
      assert.ok(Number.parseInt(r3.headers.get("retry-after") ?? "0", 10) >= 1);

      // DCR rate limit (1/hour) returns 429 on second registration from same IP.
      const dcr1 = await fetch(`${serverNone.server.url}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://a.example.com/cb"] }),
      });
      const dcr2 = await fetch(`${serverNone.server.url}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://b.example.com/cb"] }),
      });
      assert.equal(dcr1.status, 201);
      assert.equal(dcr2.status, 429);

      // With trustProxy="cloudflare" from loopback peer, distinct CF-Connecting-IP values get separate buckets.
      const cfA1 = await fetch(`${serverCf.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" },
        body: "{}",
      });
      const cfA2 = await fetch(`${serverCf.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" },
        body: "{}",
      });
      const cfA3 = await fetch(`${serverCf.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" },
        body: "{}",
      });
      const cfB1 = await fetch(`${serverCf.server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.21" },
        body: "{}",
      });
      assert.equal(cfA1.status, 401);
      assert.equal(cfA2.status, 401);
      assert.equal(cfA3.status, 429);
      assert.equal(cfB1.status, 401);
    } finally {
      await serverNone.closeAll();
      await serverCf.closeAll();
      await idp.close();
      fs.rmSync(dirNone, { recursive: true, force: true });
      fs.rmSync(dirCf, { recursive: true, force: true });
    }
  });

  it("renders mandatory consent page for single-IdP GitHub and enforces allowedUsers allowlist with 403", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-single-idp-"));
    const idp = await startMockUpstreamIdP();
    const wiredAllow = await startOAuthWiredServer({
      dataDir: dir,
      idp,
      enableGoogle: false,
      allowedUsers: ["github:4242"],
    });
    const dirDeny = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-allow-deny-"));
    const wiredDeny = await startOAuthWiredServer({
      dataDir: dirDeny,
      idp,
      enableGoogle: false,
      allowedUsers: ["github:999999"],
    });

    try {
      const redirectUri = "https://client.example.com/cb";
      const dcrAllow = parseJsonRecord(
        await (
          await fetch(`${wiredAllow.server.url}/oauth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client_name: "Solo Client", redirect_uris: [redirectUri] }),
          })
        ).text(),
      );
      const allowClientId = readOptionalString(dcrAllow, "client_id") ?? "";
      // P1-1: Single-IdP still renders 200 HTML consent page (verified inside runCompleteOAuthLogin) and allows github:4242.
      const loginOk = await runCompleteOAuthLogin({
        serverUrl: wiredAllow.server.url,
        clientId: allowClientId,
        redirectUri,
        provider: "github",
        state: "single-idp-state",
        resource: `${wiredAllow.server.url}/mcp`,
        idp,
      });
      assert.ok(loginOk.accessToken.length >= 32);

      // P1-2: Unlisted user receives HTTP 403 at callback.
      const dcrDeny = parseJsonRecord(
        await (
          await fetch(`${wiredDeny.server.url}/oauth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client_name: "Deny Client", redirect_uris: [redirectUri] }),
          })
        ).text(),
      );
      const denyClientId = readOptionalString(dcrDeny, "client_id") ?? "";
      const pkce = makePkce();
      const authRes = await fetch(
        `${wiredDeny.server.url}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(denyClientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(pkce.challenge)}&code_challenge_method=S256&state=deny-test`,
        { redirect: "manual" },
      );
      assert.equal(authRes.status, 200);
      const cookie = extractCookiePair(authRes);
      const nonce = extractHiddenInput(await authRes.text(), "nonce");
      const loginRes = await fetch(`${wiredDeny.server.url}/oauth/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie },
        body: new URLSearchParams({ nonce, provider: "github" }).toString(),
      });
      assert.equal(loginRes.status, 302);
      const cbDenied = await fetch(
        `${wiredDeny.server.url}/oauth/callback/github?code=ok&state=${encodeURIComponent(nonce)}`,
        { redirect: "manual", headers: { cookie } },
      );
      assert.equal(cbDenied.status, 403);
    } finally {
      await wiredAllow.closeAll();
      await wiredDeny.closeAll();
      await idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dirDeny, { recursive: true, force: true });
    }
  });
});
