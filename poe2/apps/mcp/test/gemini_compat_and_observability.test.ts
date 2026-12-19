// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { authContextToSdkAuthInfo, DEV_LOCAL_AUTH_CONTEXT } from "../src/auth.js";
import { type AccessLogEntry, formatAccessLogLine } from "../src/http/access_log.js";
import { createDualEraMcpHandler } from "../src/http/mcp_handler.js";
import {
  BuildCacheStore,
  createOAuthRuntime,
  formatToolSuccess,
  loadMcpServerConfig,
  loadOAuthServerConfig,
  McpEnginePool,
  type McpEngineWorker,
  POE2_MCP_TOOL_NAMES,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import { ReadOnlyResultCache } from "../src/runtime/result_cache.js";
import { formatToolError, McpGuardError } from "../src/security.js";
import { parseWhatIfCommand } from "../src/tools/what_if_schema.js";
import { postOversizedBody } from "./helpers/oversized_body.js";
import {
  BUILD_A_XML,
  callModernTool,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function createLatch(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolveFn!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

async function postModernMcp(
  server: RunningMcpHttpServer,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { ...params, _meta: MODERN_META },
    }),
  });
  const parsed: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(parsed), "Expected JSON-RPC response object");
  return { status: res.status, body: parsed };
}

const FORBIDDEN_GEMINI_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  "oneOf",
  "anyOf",
  "allOf",
  "const",
  "propertyNames",
  "additionalProperties",
  "$schema",
  "exclusiveMinimum",
  "exclusiveMaximum",
]);

function assertGeminiCompatibleSchemaTree(node: unknown, pathLabel: string): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      assertGeminiCompatibleSchemaTree(node[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  if (Array.isArray(node.type)) {
    assert.fail(`Multi-type array 'type' forbidden at ${pathLabel}: ${JSON.stringify(node.type)}`);
  }
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_GEMINI_SCHEMA_KEYS.has(key)) {
      assert.fail(`Forbidden Gemini schema keyword '${key}' found at ${pathLabel}`);
    }
    assertGeminiCompatibleSchemaTree(value, `${pathLabel}.${key}`);
  }
}

function assertToolListGeminiCompatible(toolsRaw: unknown): void {
  assert.ok(Array.isArray(toolsRaw), "Expected tools array");
  const tools = toolsRaw.filter((item): item is Record<string, unknown> => isRecord(item));
  assert.deepEqual(
    tools.map((t) => String(t.name)),
    [...POE2_MCP_TOOL_NAMES],
  );
  for (const tool of tools) {
    const toolName = String(tool.name);
    const schema = tool.inputSchema;
    assert.ok(isRecord(schema), `Tool '${toolName}' missing object inputSchema`);
    assert.equal(schema.type, "object", `Tool '${toolName}' root type must be 'object'`);
    assert.ok(isRecord(schema.properties), `Tool '${toolName}' root must define properties map`);
    assert.ok(
      Object.keys(schema.properties).length > 0,
      `Tool '${toolName}' root properties must be non-empty`,
    );
    assertGeminiCompatibleSchemaTree(schema, toolName);
  }
}

describe("Gemini tool schema compatibility, flat tool validation, transport hardening, and access logs", () => {
  it("emits Gemini-compatible flat JSON Schemas across all 9 tools and disables tools.listChanged in both eras", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-gemini-schema-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    assert.equal(config.requestTimeoutMs, 60_000);
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const discover = await postModernMcp(server, "token-alice", "server/discover");
      assert.equal(discover.status, 200);
      assert.ok(isRecord(discover.body.result) && isRecord(discover.body.result.capabilities));
      const modernToolsCap = discover.body.result.capabilities.tools;
      assert.ok(isRecord(modernToolsCap));
      assert.equal(modernToolsCap.listChanged, false);

      const modernList = await postModernMcp(server, "token-alice", "tools/list");
      assert.equal(modernList.status, 200);
      assert.ok(isRecord(modernList.body.result));
      assertToolListGeminiCompatible(modernList.body.result.tools);

      const legacyInitRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "gemini-legacy-sse-accept", version: "1.0.0" },
          },
        }),
      });
      assert.equal(legacyInitRes.status, 200);
      assert.ok((legacyInitRes.headers.get("content-type") ?? "").includes("application/json"));
      const legacyInit: unknown = JSON.parse(await legacyInitRes.text());
      assert.ok(isRecord(legacyInit) && isRecord(legacyInit.result));
      assert.ok(isRecord(legacyInit.result.capabilities));
      assert.ok(isRecord(legacyInit.result.capabilities.tools));
      assert.equal(legacyInit.result.capabilities.tools.listChanged, false);

      const legacyListRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      });
      assert.equal(legacyListRes.status, 200);
      const legacyList: unknown = JSON.parse(await legacyListRes.text());
      assert.ok(isRecord(legacyList) && isRecord(legacyList.result));
      assertToolListGeminiCompatible(legacyList.result.tools);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces strict per-branch validation and string coercion on flattened what_if, craft_and_item, and trade_and_regex", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-flat-tools-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // what_if config accepts case-insensitive boolean coercion and [{ key, value }] config_vars.
      const cfgOk = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        config_key: "enemyIsBoss",
        config_value: "TRUE",
        config_vars: [
          { key: "enemyLevel", value: "84" },
          { key: "conditionFullLife", value: "False" },
        ],
      });
      assert.equal(cfgOk.isError, false);
      assert.equal(cfgOk.payload.verified, true);

      // what_if config rejects prototype-pollution and blank config_key / record config_vars keys.
      for (const badKey of ["__proto__", "constructor", "prototype", "   "]) {
        const badCfg = await callModernTool(server, "token-alice", "poe2_what_if", {
          action: "config",
          build_id: buildId,
          config_key: badKey,
          config_value: "true",
        });
        assert.equal(badCfg.isError, true);
        assert.ok(isRecord(badCfg.payload.error));
        assert.equal(badCfg.payload.error.code, "POE2-INVALID-ARGS");
      }

      const rawProtoVarsRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "poe2_what_if",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 77,
          method: "tools/call",
          params: {
            name: "poe2_what_if",
            arguments: JSON.parse(
              `{"action":"config","build_id":${JSON.stringify(buildId)},"config_vars":{"__proto__":"1"}}`,
            ),
            _meta: MODERN_META,
          },
        }),
      });
      assert.equal(rawProtoVarsRes.status, 200);
      const rawProtoBody: unknown = JSON.parse(await rawProtoVarsRes.text());
      assert.ok(isRecord(rawProtoBody) && isRecord(rawProtoBody.result));
      assert.equal(rawProtoBody.result.isError, true);
      const protoContent = rawProtoBody.result.content;
      assert.ok(Array.isArray(protoContent) && isRecord(protoContent[0]));
      const protoPayload: unknown = JSON.parse(String(protoContent[0].text ?? ""));
      assert.ok(isRecord(protoPayload) && isRecord(protoPayload.error));
      assert.equal(protoPayload.error.code, "POE2-INVALID-ARGS");

      // what_if config still blocks cookie secrets inside array config_vars.
      const cfgCookie = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        config_vars: [{ key: "leaked", value: "Cookie: POESESSID=deadbeef1234" }],
      });
      assert.equal(cfgCookie.isError, true);
      assert.ok(isRecord(cfgCookie.payload.error));
      assert.equal(cfgCookie.payload.error.code, "POE2-COOKIE-REJECTED");

      // Cross-branch fields are rejected with POE2-INVALID-ARGS.
      const crossWhatIf = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "tree",
        build_id: buildId,
        add_nodes: [10],
        slot: "Weapon 1",
      });
      assert.equal(crossWhatIf.isError, true);
      assert.ok(isRecord(crossWhatIf.payload.error));
      assert.equal(crossWhatIf.payload.error.code, "POE2-INVALID-ARGS");

      const equipMissingItem = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
      });
      assert.equal(equipMissingItem.isError, true);
      assert.ok(isRecord(equipMissingItem.payload.error));
      assert.equal(equipMissingItem.payload.error.code, "POE2-INVALID-ARGS");

      // craft_and_item rejects missing branch-required field and cross-branch field.
      const craftMissingBase = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
        mode: "craft_inspect",
      });
      assert.equal(craftMissingBase.isError, true);
      assert.ok(isRecord(craftMissingBase.payload.error));
      assert.equal(craftMissingBase.payload.error.code, "POE2-INVALID-ARGS");

      const craftCrossBranch = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
        mode: "craft_inspect",
        base: "Gemini Bow",
        build_id: buildId,
      });
      assert.equal(craftCrossBranch.isError, true);
      assert.ok(isRecord(craftCrossBranch.payload.error));
      assert.equal(craftCrossBranch.payload.error.code, "POE2-INVALID-ARGS");

      // trade_and_regex supports string/numeric budget for trade_link and tier budget for tablet_plan.
      const tradeStrBudget = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "trade_link",
        base: "Gemini Bow",
        budget: "50",
        currency: "exalted",
        realm: "intl",
      });
      assert.equal(tradeStrBudget.isError, false);
      assert.equal(tradeStrBudget.payload.securableLocked, true);

      const tradeZeroBudget = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "trade_link",
        base: "Gemini Bow",
        budget: "0",
      });
      assert.equal(tradeZeroBudget.isError, true);
      assert.ok(isRecord(tradeZeroBudget.payload.error));
      assert.equal(tradeZeroBudget.payload.error.code, "POE2-INVALID-ARGS");

      const tabletBadBudget = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "tablet_plan",
        strategy: "breach",
        budget: "50",
      });
      assert.equal(tabletBadBudget.isError, true);
      assert.ok(isRecord(tabletBadBudget.payload.error));
      assert.equal(tabletBadBudget.payload.error.code, "POE2-INVALID-ARGS");

      const tabletCrossBranch = await callModernTool(
        server,
        "token-alice",
        "poe2_trade_and_regex",
        {
          mode: "tablet_regex",
          strategy: "breach",
          slot: "Weapon 1",
        },
      );
      assert.equal(tabletCrossBranch.isError, true);
      assert.ok(isRecord(tabletCrossBranch.payload.error));
      assert.equal(tabletCrossBranch.payload.error.code, "POE2-INVALID-ARGS");
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits structured secret-free access logs, wires legacy transport.onerror, returns Allow on 405, and aborts cleanly", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-access-log-"));
    const logs: AccessLogEntry[] = [];
    const errors: string[] = [];

    const oauthConfig = loadOAuthServerConfig(
      {
        publicUrl: "http://127.0.0.1:38420",
        allowHttpLoopback: true,
        github: { clientId: "gh-id", clientSecret: "gh-secret-do-not-log" },
      },
      {},
    );
    assert.ok(oauthConfig !== null);
    const oauth = createOAuthRuntime({ dataDir: dir, oauthConfig });
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      extraRoutes: oauth.extraRoutes,
      workerFactory: (id) => createStatefulTestWorker(id),
      onAccessLog: (entry) => logs.push(entry),
      onError: (err) => errors.push(err.message),
    });

    try {
      // GET /health 200 is suppressed from access logs; POST /health 405 is logged.
      const healthOk = await fetch(`${server.url}/health`);
      assert.equal(healthOk.status, 200);
      assert.equal(logs.length, 0);

      const healthBad = await fetch(`${server.url}/health`, { method: "POST" });
      assert.equal(healthBad.status, 405);
      assert.equal(logs.length, 1);
      assert.equal(logs[0]?.path, "/health");
      assert.equal(logs[0]?.status, 405);
      assert.equal(logs[0]?.isError, true);

      // GET /mcp and DELETE /mcp return 405 with Allow: POST, OPTIONS.
      for (const method of ["GET", "DELETE"] as const) {
        const res = await fetch(`${server.url}/mcp`, {
          method,
          headers: { authorization: "Bearer token-alice" },
        });
        assert.equal(res.status, 405);
        assert.equal(res.headers.get("allow"), "POST, OPTIONS");
      }

      // Legacy POST with unsupported Accept triggers 406 and forwards to transport.onerror.
      const badAccept = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "image/png",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }),
      });
      assert.equal(badAccept.status, 406);
      assert.ok(errors.some((msg) => msg.includes("Not Acceptable")));

      // Successful MCP tool call + failing MCP tool call record rpcMethod, toolName, isError, errorCode without secrets.
      const okTool = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "Spirit",
        limit: 2,
      });
      assert.equal(okTool.isError, false);
      const okLog = logs.at(-1);
      assert.ok(okLog !== undefined);
      assert.equal(okLog.path, "/mcp");
      assert.equal(okLog.status, 200);
      assert.equal(okLog.rpcMethod, "tools/call");
      assert.equal(okLog.toolName, "poe2_ground");
      assert.equal(okLog.isError, false);
      assert.equal(okLog.errorCode, null);
      assert.ok(okLog.respBytes > 0);

      const secretCookie = "POESESSID=topsecretcookie987654";
      const errTool = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: secretCookie,
      });
      assert.equal(errTool.isError, true);
      const errLog = logs.at(-1);
      assert.ok(errLog !== undefined);
      assert.equal(errLog.toolName, "poe2_import_build");
      assert.equal(errLog.isError, true);
      assert.equal(errLog.errorCode, "POE2-COOKIE-REJECTED");

      // OAuth route logs pathname without query parameters (never leaks code/state/secret).
      const oauthRes = await fetch(
        `${server.url}/oauth/authorize?client_id=unknown&state=secret_state_xyz&code=secret_code_123`,
      );
      assert.equal(oauthRes.status, 400);
      const oauthLog = logs.at(-1);
      assert.ok(oauthLog !== undefined);
      assert.equal(oauthLog.path, "/oauth/authorize");
      assert.equal(oauthLog.status, 400);
      assert.ok(oauthLog.respBytes > 0);

      // Verify serialized log lines never leak bearer tokens, cookies, or query secrets.
      const serializedAll = logs.map((e) => formatAccessLogLine(e)).join("\n");
      for (const secret of [
        "token-alice",
        "topsecretcookie987654",
        "secret_state_xyz",
        "secret_code_123",
        "gh-secret-do-not-log",
      ]) {
        assert.ok(!serializedAll.includes(secret), `Access log leaked secret '${secret}'`);
      }

      // Legacy request abort closes cleanly without hanging.
      const ac = new AbortController();
      const abortReq = fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
        signal: ac.signal,
      });
      ac.abort();
      await assert.rejects(() => abortReq);
    } finally {
      await server.close();
      oauth.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs uncaught 500s (including /health), chunked 413 respBytes, and aborts in-flight legacy calls with 499", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-err-log-"));
    const logs: AccessLogEntry[] = [];
    const errors: string[] = [];
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      extraRoutes: (_req, _res, { pathname }) => {
        if (pathname === "/health" || pathname === "/boom") {
          throw new Error("simulated route crash");
        }
        return false;
      },
      workerFactory: (id) => createStatefulTestWorker(id),
      onAccessLog: (entry) => logs.push(entry),
      onError: (err) => errors.push(err.message),
    });

    try {
      // Uncaught exception on /health must log status=500, isError=true, errorCode='http:500', respBytes>0.
      const healthCrash = await fetch(`${server.url}/health#frag`);
      assert.equal(healthCrash.status, 500);
      const healthLog = logs.at(-1);
      assert.ok(healthLog !== undefined);
      assert.equal(healthLog.path, "/health");
      assert.equal(healthLog.status, 500);
      assert.equal(healthLog.isError, true);
      assert.equal(healthLog.errorCode, "http:500");
      assert.ok(healthLog.respBytes > 0);
      assert.ok(errors.some((m) => m.includes("simulated route crash")));

      // Chunked POST /mcp > 2 MiB logs real non-zero respBytes.
      const chunked = await postOversizedBody(server, {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "Bearer token-alice",
        "MCP-Protocol-Version": "2026-07-28",
      });
      assert.equal(chunked.status, 413);
      assert.ok(chunked.body.length > 0);
      const chunkedLog = logs.at(-1);
      assert.ok(chunkedLog !== undefined);
      assert.equal(chunkedLog.status, 413);
      assert.equal(chunkedLog.isError, true);
      assert.ok(
        chunkedLog.respBytes > 0,
        `Expected respBytes > 0 for chunked 413, got ${chunkedLog.respBytes}`,
      );

      // Direct handleLegacy in-flight abort resolves immediately with 499 instead of hanging.
      const toolStarted = createLatch();
      const releaseTool = createLatch();
      const pool = new McpEnginePool({
        poolSize: 1,
        maxQueueDepth: 2,
        requestTimeoutMs: 5_000,
        engineDir: dir,
        runtimeDir: dir,
        workerFactory: (id): McpEngineWorker => {
          const base = createStatefulTestWorker(id);
          return {
            ...base,
            loadClient: {
              ...base.loadClient,
              async call(method, params) {
                if (method === "import_code") {
                  toolStarted.resolve();
                  await releaseTool.promise;
                }
                return base.loadClient.call(method, params);
              },
            },
          };
        },
      });
      const cache = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const handler = createDualEraMcpHandler({
        config,
        cache,
        enginePool: pool,
        resultCache: new ReadOnlyResultCache(),
      });
      try {
        const ac = new AbortController();
        const legacyReq = new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 42,
            method: "tools/call",
            params: { name: "poe2_import_build", arguments: { source: BUILD_A_XML } },
          }),
          signal: ac.signal,
        });
        const pendingRes = handler.fetch(legacyReq, {
          authInfo: authContextToSdkAuthInfo(DEV_LOCAL_AUTH_CONTEXT),
        });
        await toolStarted.promise;
        ac.abort();
        const abortedRes = await pendingRes;
        assert.equal(abortedRes.status, 499);
        releaseTool.resolve();
      } finally {
        await handler.close();
        await pool.close();
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pre-warms one idle worker deterministically under concurrent first request and tolerates pre-warm failure", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-prewarm-"));
    let created = 0;
    const warmupStarted = createLatch();
    const releaseWarmup = createLatch();
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      prewarmEngine: true,
      workerFactory: (id): McpEngineWorker => {
        created += 1;
        const base = createStatefulTestWorker(id);
        return {
          ...base,
          analyzerWorker: {
            ...base.analyzerWorker,
            async getEngineDiagnostics() {
              warmupStarted.resolve();
              await releaseWarmup.promise;
              return { bridgeHealthy: true };
            },
          },
        };
      },
    });

    try {
      await warmupStarted.promise;
      assert.equal(created, 1);

      // Fire first build import concurrently while warmup holds the single pool slot.
      const importPending = callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      releaseWarmup.resolve();
      const imp = await importPending;
      assert.equal(imp.isError, false);
      assert.equal(created, 1);
      assert.equal(server.services.enginePool.stats().active, 0);
    } finally {
      await server.close();
    }

    const warnLatch = createLatch();
    const warnings: string[] = [];
    const fakeHostPath = ["", "home", "secret", "bin"].join("/");
    const degradedServer = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      prewarmEngine: true,
      workerFactory: () => {
        throw new Error(`engine binary unavailable at ${fakeHostPath}`);
      },
      onError: (err) => {
        warnings.push(err.message);
        warnLatch.resolve();
      },
    });
    try {
      await warnLatch.promise;
      const health = await fetch(`${degradedServer.url}/health`);
      assert.equal(health.status, 200);
      assert.ok(warnings.some((w) => w.includes("engine prewarm warning")));
      assert.ok(warnings.every((w) => !w.includes(fakeHostPath)));
    } finally {
      await degradedServer.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles BigInt, circular refs, deep nesting, undefined, NaN limits, __proto__, and tight commit budgets safely", async () => {
    const hugePayload = {
      ok: true,
      game: "poe2",
      build_id: "bld_abcdef0123456789",
      summary_zh: "Lv.95 炼狱师 (女巫) 高额火焰持续伤害构筑摘要",
      notes: "流放之路2构筑详情与天赋路径说明：".repeat(2_000),
      warnings: Array.from({ length: 40 }, (_, i) => `告警 #${i}: 核心词缀提示与检查`),
    };

    for (const limit of [32, 128, 256, 512, 2048]) {
      const res = formatToolSuccess(hugePayload, limit);
      const block = res.content[0];
      assert.ok(block !== undefined && block.type === "text");
      assert.ok(
        Buffer.byteLength(block.text, "utf8") <= limit,
        `Output exceeded limit ${limit}: ${Buffer.byteLength(block.text, "utf8")} bytes`,
      );
      assert.ok(!block.text.includes("\uFFFD"), "Output must not split UTF-8 code points");
      const parsed: unknown = JSON.parse(block.text);
      assert.ok(isRecord(parsed), `Truncated payload at limit=${limit} must parse as JSON object`);
      assert.equal(parsed.truncated, true);
      if (limit >= 128) {
        assert.equal(parsed.max_bytes, limit);
        assert.ok(typeof parsed.original_bytes === "number" && parsed.original_bytes > limit);
      }
      if (limit >= 512) {
        assert.equal(parsed.ok, true);
        assert.equal(parsed.build_id, "bld_abcdef0123456789");
        assert.equal(typeof parsed.hint, "string");
      }
    }

    // Adversarial JS values: BigInt, circular reference, depth > 16, undefined, throwing toJSON, NaN limit, __proto__.
    const circular: Record<string, unknown> = { ok: true, big: 9007199254740993n };
    circular.self = circular;
    const circRes = formatToolSuccess(circular, Number.NaN);
    const circBlock = circRes.content[0];
    assert.ok(circBlock !== undefined && circBlock.type === "text");
    const circParsed: unknown = JSON.parse(circBlock.text);
    assert.ok(isRecord(circParsed));
    assert.equal(circParsed.big, "9007199254740993");
    assert.equal(circParsed.self, "[Circular]");

    let deep: Record<string, unknown> = { leaf: "ok" };
    for (let i = 0; i < 20; i += 1) {
      deep = { child: deep };
    }
    const deepRes = formatToolSuccess(deep, 4096);
    const deepBlock = deepRes.content[0];
    assert.ok(deepBlock !== undefined && deepBlock.type === "text");
    assert.ok(deepBlock.text.includes("[MaxDepth]"));

    const undefRes = formatToolSuccess(undefined, -1);
    const undefBlock = undefRes.content[0];
    assert.ok(undefBlock !== undefined && undefBlock.type === "text");
    assert.deepEqual(JSON.parse(undefBlock.text), { ok: true });

    const protoObj: unknown = JSON.parse('{"ok":true,"__proto__":{"polluted":true}}');
    const protoRes = formatToolSuccess(protoObj, 4096);
    const protoBlock = protoRes.content[0];
    assert.ok(protoBlock !== undefined && protoBlock.type === "text");
    assert.ok(!protoBlock.text.includes("polluted"));

    const hugeErrRes = formatToolError(new Error(`中文错误详情："${"甲乙丙丁".repeat(120)}"`), 128);
    assert.equal(hugeErrRes.isError, true);
    const errBlock = hugeErrRes.content[0];
    assert.ok(errBlock !== undefined && errBlock.type === "text");
    assert.ok(Buffer.byteLength(errBlock.text, "utf8") <= 128);
    assert.ok(!errBlock.text.includes("\uFFFD"));
    const parsedErr: unknown = JSON.parse(errBlock.text);
    assert.ok(isRecord(parsedErr) && parsedErr.ok === false && isRecord(parsedErr.error));
    assert.equal(parsedErr.error.code, "POE2-INTERNAL-ERROR");

    // Tight maxResponseBytes on poe2_what_if(commit=true) falls back to valid JSON <= limit.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-tight-commit-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1, maxResponseBytes: 512 },
      {},
    );
    const server = await startMcpHttpServer({
      config: { ...config, maxResponseBytes: 128 },
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });
    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const cacheFiles = fs.readdirSync(path.join(dir, "builds"));
      const rawCache: unknown = JSON.parse(
        fs.readFileSync(path.join(dir, "builds", cacheFiles[0] ?? ""), "utf8"),
      );
      assert.ok(isRecord(rawCache));
      const buildId = String(rawCache.buildId ?? "");
      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.truncated, true);
      const rpcResult = committed.rawRpc.result;
      assert.ok(isRecord(rpcResult) && Array.isArray(rpcResult.content));
      const firstBlock = rpcResult.content[0];
      assert.ok(isRecord(firstBlock) && typeof firstBlock.text === "string");
      assert.ok(
        Buffer.byteLength(firstBlock.text, "utf8") <= 128,
        `Commit receipt exceeded 128B: ${Buffer.byteLength(firstBlock.text, "utf8")}`,
      );
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects __proto__, constructor, and prototype in what_if config keys while preserving normal keys", () => {
    for (const badKey of ["__proto__", "constructor", "prototype", "  prototype  "]) {
      assert.throws(
        () =>
          parseWhatIfCommand({
            action: "config",
            build_id: "bld_1",
            config_key: badKey,
            config_value: "true",
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-INVALID-ARGS",
      );

      assert.throws(
        () =>
          parseWhatIfCommand({
            action: "config",
            build_id: "bld_1",
            config_vars: [{ key: badKey, value: "1" }],
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-INVALID-ARGS",
      );

      const rawVars: Record<string, string> = {};
      Object.defineProperty(rawVars, badKey, {
        value: "1",
        enumerable: true,
        configurable: true,
      });
      assert.throws(
        () =>
          parseWhatIfCommand({
            action: "config",
            build_id: "bld_1",
            config_vars: rawVars,
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-INVALID-ARGS",
      );
    }

    const ok = parseWhatIfCommand({
      action: "config",
      build_id: "bld_1",
      config_key: "enemyIsBoss",
      config_value: "true",
      config_vars: { enemyLevel: "84", conditionFullLife: "false" },
    });
    assert.deepEqual(ok, {
      kind: "mutation",
      spec: {
        configKey: "enemyIsBoss",
        configValue: true,
        configVars: { enemyLevel: 84, conditionFullLife: false },
      },
    });
  });
});
