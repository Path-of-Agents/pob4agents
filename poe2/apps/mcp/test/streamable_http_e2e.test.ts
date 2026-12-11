// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AnalyzerWorker, BridgeLoadClient } from "@pob4agents/analyzer";
import { AppError, isRecord, readOptionalString, xmlToShareCode } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";
import {
  type AuthMiddleware,
  loadMcpServerConfig,
  type McpEngineWorker,
  POE2_MCP_TOOL_NAMES,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import { postOversizedBody } from "./helpers/oversized_body.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

const SAMPLE_POE2_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Witch" ascendClassName="Infernalist" />',
  "  <Notes>Infernalist demo build notes</Notes>",
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" nodes="10,20,30" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">Rarity: RARE\nDoom Bow\nGemini Bow\nImplicits: 0\n+80 to maximum Life</Item>',
  '    <ItemSet id="1"><Slot name="Weapon 1" itemId="1" /></ItemSet>',
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" /></Config>',
  "</PathOfBuilding2>",
].join("\n");

function createMockEngineWorker(workerId: string): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;
  let customMods = "";
  let weaponText = "Rarity: RARE\nDoom Bow\nGemini Bow\nImplicits: 0\n+80 to maximum Life";
  let snapSeq = 0;
  const snaps = new Map<string, { customMods: string; weaponText: string }>();

  const call: EngineCaller = async (method, params) => {
    reqCount += 1;
    const m: string = method;
    const p: Record<string, unknown> = isRecord(params) ? params : {};
    switch (m) {
      case "import_code":
        return { ok: true };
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
      case "get_stats": {
        const bonus = customMods.length > 0 ? 25_000 : 0;
        const equipBonus = weaponText.includes("Storm Bow") ? 15_000 : 0;
        return {
          stats: {
            CombinedDPS: 120_000 + bonus + equipBonus,
            TotalDPS: 120_000 + bonus + equipBonus,
            TotalEHP: 22_000,
            Life: 2400,
            EnergyShield: 1100,
            Mana: 800,
            Spirit: 140,
            SpiritUnreserved: 30,
            FireResist: 75,
            ColdResist: 75,
            LightningResist: 75,
            ChaosResist: 35,
            Armour: 1200,
            Evasion: 1800,
          },
        };
      }
      case "get_notes":
        return { text: "Infernalist demo build notes" };
      case "save_xml":
        return { xml: SAMPLE_POE2_XML };
      case "export_code":
        return { code: xmlToShareCode(SAMPLE_POE2_XML) };
      case "get_tree_state":
        return { allocatedNodes: [10, 20, 30], treeVersion: "0_5" };
      case "list_items":
        return {
          slots: [{ name: "Weapon 1", selItemId: 1 }],
          items: [
            { id: 1, name: "Doom Bow", baseName: "Gemini Bow", rarity: "RARE", raw: weaponText },
          ],
        };
      case "list_skills":
        return { mainSocketGroup: 1, groups: [] };
      case "set_config": {
        const key = readOptionalString(p, "key");
        const val = readOptionalString(p, "value");
        if (key === "customMods" && val !== undefined) {
          customMods = val;
        }
        return { ok: true };
      }
      case "set_custom_mods": {
        const text = readOptionalString(p, "text");
        if (text !== undefined) {
          customMods = text;
        }
        return { ok: true };
      }
      case "add_item": {
        const raw = readOptionalString(p, "raw");
        if (raw !== undefined) {
          weaponText = raw;
        }
        return { ok: true, id: 2 };
      }
      case "cow_snapshot": {
        snapSeq += 1;
        const snapId = `snap-${snapSeq}`;
        snaps.set(snapId, { customMods, weaponText });
        return { snapId };
      }
      case "cow_restore": {
        const snap = snaps.get(readOptionalString(p, "snapId") ?? "");
        if (snap !== undefined) {
          customMods = snap.customMods;
          weaponText = snap.weaponText;
        }
        return { ok: true };
      }
      case "cow_drop":
        snaps.delete(readOptionalString(p, "snapId") ?? "");
        return { ok: true };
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

function parseToolTextPayload(rpcBody: Record<string, unknown>): {
  readonly isError: boolean;
  readonly payload: Record<string, unknown>;
} {
  const result = rpcBody.result;
  assert.ok(isRecord(result), `Missing result in RPC response: ${JSON.stringify(rpcBody)}`);
  const content = result.content;
  assert.ok(Array.isArray(content) && content.length > 0 && isRecord(content[0]));
  const text = content[0].text;
  assert.equal(typeof text, "string");
  return {
    isError: result.isError === true,
    payload: parseJsonRecord(String(text)),
  };
}

async function postModernMcp(
  server: RunningMcpHttpServer,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  toolName?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    ...(toolName !== undefined ? { "mcp-name": toolName } : {}),
  };
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { ...params, _meta: MODERN_META },
    }),
  });
  return { status: res.status, body: parseJsonRecord(await res.text()) };
}

async function callModernTool(
  server: RunningMcpHttpServer,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const res = await postModernMcp(server, token, "tools/call", { name, arguments: args }, name);
  assert.equal(res.status, 200);
  return parseToolTextPayload(res.body);
}

const tokenAuthMiddleware: AuthMiddleware = (request) => {
  const authHeader = request.headers.get("authorization") ?? "";
  if (authHeader === "Bearer token-alice") {
    return { ok: true, auth: { userId: "user-alice", scopes: ["mcp:tools"] } };
  }
  if (authHeader === "Bearer token-bob") {
    return { ok: true, auth: { userId: "user-bob", scopes: ["mcp:tools"] } };
  }
  return {
    ok: false,
    status: 401,
    error: "invalid_token",
    errorDescription: "Missing or invalid bearer token.",
    wwwAuthenticate: 'Bearer realm="pob2-mcp", error="invalid_token"',
  };
};

describe("PoE2 MCP Streamable HTTP end-to-end server", () => {
  it("refuses unauthenticated startup by default when no authenticator is supplied", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-noauth-"));
    try {
      const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
      await assert.rejects(
        () => startMcpHttpServer({ config }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves Dual-Era (2026-07-28 & 2025-11-25), lists all 9 tools with annotations, and runs engine-free SSOT tools", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-e2e-ssot-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tokenAuthMiddleware,
      workerFactory: createMockEngineWorker,
    });

    try {
      const healthRes = await fetch(`${server.url}/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = parseJsonRecord(await healthRes.text());
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.service, "pob2-mcp");

      const unauthRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assert.equal(unauthRes.status, 401);
      assert.ok((unauthRes.headers.get("www-authenticate") ?? "").includes("Bearer"));

      const discover = await postModernMcp(server, "token-alice", "server/discover");
      assert.equal(discover.status, 200);
      assert.ok(isRecord(discover.body.result));
      assert.deepEqual(discover.body.result.supportedVersions, ["2026-07-28"]);
      assert.ok(isRecord(discover.body.result._meta));
      const discoverServerInfo = discover.body.result._meta["io.modelcontextprotocol/serverInfo"];
      assert.ok(isRecord(discoverServerInfo));
      assert.equal(discoverServerInfo.name, "p4a2");
      assert.equal(discoverServerInfo.title, "p4a2");

      const listed = await postModernMcp(server, "token-alice", "tools/list");
      assert.equal(listed.status, 200);
      assert.ok(isRecord(listed.body.result) && Array.isArray(listed.body.result.tools));
      const toolList = listed.body.result.tools.filter((t): t is Record<string, unknown> =>
        isRecord(t),
      );
      const toolNames = toolList.map((t) => String(t.name));
      assert.deepEqual(toolNames, [...POE2_MCP_TOOL_NAMES]);
      const annotationsByName = new Map<string, Record<string, unknown>>();
      for (const tool of toolList) {
        if (typeof tool.name === "string" && isRecord(tool.annotations)) {
          annotationsByName.set(tool.name, tool.annotations);
        }
      }
      assert.equal(annotationsByName.get("poe2_export_build")?.readOnlyHint, false);
      assert.equal(annotationsByName.get("poe2_export_build")?.destructiveHint, false);
      assert.equal(annotationsByName.get("poe2_export_build")?.idempotentHint, false);
      assert.equal(annotationsByName.get("poe2_export_build")?.openWorldHint, true);
      assert.equal(annotationsByName.get("poe2_diagnose_build")?.readOnlyHint, true);
      assert.equal(annotationsByName.get("poe2_what_if")?.readOnlyHint, false);
      assert.equal(annotationsByName.get("poe2_import_build")?.openWorldHint, true);
      const importTool = toolList.find((t) => t.name === "poe2_import_build");
      assert.ok(importTool !== undefined && typeof importTool.description === "string");
      assert.ok(importTool.description.includes("poe2db.tw"));
      assert.ok(importTool.description.includes("Solved Exile"));
      assert.ok(isRecord(importTool.inputSchema) && isRecord(importTool.inputSchema.properties));
      const sourceProp = importTool.inputSchema.properties.source;
      assert.ok(isRecord(sourceProp) && typeof sourceProp.description === "string");
      assert.ok(sourceProp.description.includes("poe2db.tw"));
      assert.ok(sourceProp.description.includes("Solved Exile"));

      // Legacy 2025-11-25 with single Accept: application/json (no 406).
      const legacyInit = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "legacy-client", version: "1.0.0" },
          },
        }),
      });
      assert.equal(legacyInit.status, 200);
      const legacyBody = parseJsonRecord(await legacyInit.text());
      assert.ok(isRecord(legacyBody.result));
      assert.equal(legacyBody.result.protocolVersion, "2025-11-25");
      assert.ok(isRecord(legacyBody.result.serverInfo));
      assert.equal(legacyBody.result.serverInfo.name, "p4a2");
      assert.equal(legacyBody.result.serverInfo.title, "p4a2");

      const ground = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "Spirit",
        limit: 3,
      });
      assert.equal(ground.isError, false);
      assert.ok(Number(ground.payload.count) >= 1);

      const craftInspect = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
        mode: "craft_inspect",
        base: "Gemini Bow",
        ilvl: 82,
      });
      assert.equal(craftInspect.isError, false);
      assert.equal(craftInspect.payload.ok, true);

      const craftPlanV2 = await callModernTool(server, "token-alice", "poe2_craft_and_item", {
        mode: "craft_plan_v2",
        base: "Gemini Bow",
        ilvl: 82,
        want: ["increased Physical Damage"],
        sims: 40,
      });
      assert.equal(craftPlanV2.isError, false);
      assert.equal(craftPlanV2.payload.engine, "ssp_v2");

      const tradeLink = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "trade_link",
        base: "Gemini Bow",
        realm: "intl",
      });
      assert.equal(tradeLink.isError, false);
      assert.equal(tradeLink.payload.securableLocked, true);
      assert.ok(
        String(tradeLink.payload.tradeUrl).startsWith("https://www.pathofexile.com/trade2/"),
      );

      const tabletRegex = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "tablet_regex",
        strategy: "breach",
        realm: "intl",
      });
      assert.equal(tabletRegex.isError, false);
      assert.ok(String(tabletRegex.payload.regex).length > 0);

      const waystoneRegex = await callModernTool(server, "token-alice", "poe2_trade_and_regex", {
        mode: "waystone_regex",
        realm: "cn",
        avoid: ["最大抗性", "无法回复"],
      });
      assert.equal(waystoneRegex.isError, false);
      assert.ok(String(waystoneRegex.payload.regex).startsWith('"!'));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces security guardrails and tenant-isolated build lifecycle over Streamable HTTP", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-e2e-build-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tokenAuthMiddleware,
      workerFactory: createMockEngineWorker,
    });

    try {
      const winSecretPath = ["C:", "secret", "build.xml"].join("\\");
      const pathBlocked = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: winSecretPath,
      });
      assert.equal(pathBlocked.isError, true);
      assert.ok(isRecord(pathBlocked.payload.error));
      assert.equal(pathBlocked.payload.error.code, "POE2-PATH-REJECTED");

      const poe1Blocked = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: "<PathOfBuilding><Build level='90'/></PathOfBuilding>",
      });
      assert.equal(poe1Blocked.isError, true);
      assert.ok(isRecord(poe1Blocked.payload.error));
      assert.equal(poe1Blocked.payload.error.code, "POE2-POE1-XML");

      const cookieBlocked = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: "POESESSID=deadbeef1234567890",
      });
      assert.equal(cookieBlocked.isError, true);
      assert.ok(isRecord(cookieBlocked.payload.error));
      assert.equal(cookieBlocked.payload.error.code, "POE2-COOKIE-REJECTED");

      // Solved Exile profile & /api/ URLs fail fast via shared importer with zero network requests.
      const solvedExileProfileBlocked = await callModernTool(
        server,
        "token-alice",
        "poe2_import_build",
        {
          source: "https://solvedexile.com/u/zamo",
        },
      );
      assert.equal(solvedExileProfileBlocked.isError, true);
      assert.ok(isRecord(solvedExileProfileBlocked.payload.error));
      assert.equal(solvedExileProfileBlocked.payload.error.code, "POE2-INVALID-ARGS");
      assert.ok(
        String(solvedExileProfileBlocked.payload.error.message).includes("/u/<handle>/<slug>"),
      );
      assert.ok(String(solvedExileProfileBlocked.payload.error.message).includes("/b/<id>"));

      const solvedExileApiBlocked = await callModernTool(
        server,
        "token-alice",
        "poe2_import_build",
        {
          source: "https://app.solvedexile.com/api/builds/9p9gqfa",
        },
      );
      assert.equal(solvedExileApiBlocked.isError, true);
      assert.ok(isRecord(solvedExileApiBlocked.payload.error));
      assert.equal(solvedExileApiBlocked.payload.error.code, "POE2-INVALID-ARGS");

      // Valid PoB2 share code (as carried by Solved Exile SSR payload) imports end-to-end via MCP.
      const importedCode = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: xmlToShareCode(SAMPLE_POE2_XML),
      });
      assert.equal(importedCode.isError, false);
      assert.ok(String(importedCode.payload.build_id ?? "").startsWith("bld_"));

      const imported = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: SAMPLE_POE2_XML,
      });
      assert.equal(imported.isError, false);
      const buildId = String(imported.payload.build_id ?? "");
      assert.ok(buildId.startsWith("bld_"));
      assert.ok(Array.isArray(imported.payload.missingCoreSlots));

      const diag = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diag.isError, false);
      assert.equal(diag.payload.ok, true);

      const inspected = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "notes",
      });
      assert.equal(inspected.isError, false);
      assert.equal(inspected.payload.text, "Infernalist demo build notes");

      const whatIf = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        custom_mods: "+20% more Damage",
      });
      assert.equal(whatIf.isError, false);
      assert.equal(whatIf.payload.applied, false);
      assert.equal(whatIf.payload.verified, true);

      const bobRead = await callModernTool(server, "token-bob", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(bobRead.isError, true);
      assert.ok(isRecord(bobRead.payload.error));
      assert.equal(bobRead.payload.error.code, "POE2-BUILD-NOT-FOUND");

      // P1-4: what_if blocks cookies inside config_value and config_vars.
      const cookieVal = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        config_key: "note",
        config_value: "POESESSID=deadbeef1234",
      });
      assert.equal(cookieVal.isError, true);
      assert.ok(isRecord(cookieVal.payload.error));
      assert.equal(cookieVal.payload.error.code, "POE2-COOKIE-REJECTED");

      const cookieVars = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        config_vars: { leaked: "Cookie: POESESSID=abcd" },
      });
      assert.equal(cookieVars.isError, true);
      assert.ok(isRecord(cookieVars.payload.error));
      assert.equal(cookieVars.payload.error.code, "POE2-COOKIE-REJECTED");
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks local CWD/Builds reads, oversized >2MiB XML pre-engine, chunked >2MiB with 413, and strict schema violations", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-e2e-hardening-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    let workerCreatedCount = 0;
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tokenAuthMiddleware,
      workerFactory: (id) => {
        workerCreatedCount += 1;
        return createMockEngineWorker(id);
      },
    });

    try {
      // P0-1: Short name "a" or existing CWD filename "package.json" cannot read local files or Builds/*.xml.
      for (const localProbe of ["a", "package.json"]) {
        const res = await callModernTool(server, "token-alice", "poe2_import_build", {
          source: localProbe,
        });
        assert.equal(res.isError, true);
      }

      // P1-5: >2 MiB PoE2 XML compressed as a small share code is rejected BEFORE touching the engine pool.
      const hugeXml = `<PathOfBuilding2><Build level="90" className="Witch"/><Notes>${"A".repeat(2 * 1024 * 1024 + 512)}</Notes></PathOfBuilding2>`;
      const hugeCode = xmlToShareCode(hugeXml);
      assert.ok(Buffer.byteLength(hugeCode, "utf8") < 64 * 1024);
      const hugeImport = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: hugeCode,
      });
      assert.equal(hugeImport.isError, true);
      assert.ok(isRecord(hugeImport.payload.error));
      assert.equal(hugeImport.payload.error.code, "POE2-INVALID-ARGS");
      assert.equal(workerCreatedCount, 0);

      // P1-4 & P2-5: .strict() rejects unknown keys, sims > 1000, and invalid strategy/metric enums.
      const unknownKeyRpc = await postModernMcp(
        server,
        "token-alice",
        "tools/call",
        {
          name: "poe2_ground",
          arguments: { query: "Spirit", unexpected_extra_key: true },
        },
        "poe2_ground",
      );
      assert.ok(
        isRecord(unknownKeyRpc.body.error) ||
          (isRecord(unknownKeyRpc.body.result) && unknownKeyRpc.body.result.isError === true),
      );

      const highSimsRpc = await postModernMcp(
        server,
        "token-alice",
        "tools/call",
        {
          name: "poe2_craft_and_item",
          arguments: { mode: "craft_plan_v2", base: "Gemini Bow", want: ["+1"], sims: 1001 },
        },
        "poe2_craft_and_item",
      );
      assert.ok(
        isRecord(highSimsRpc.body.error) ||
          (isRecord(highSimsRpc.body.result) && highSimsRpc.body.result.isError === true),
      );

      const badStratRpc = await postModernMcp(
        server,
        "token-alice",
        "tools/call",
        {
          name: "poe2_trade_and_regex",
          arguments: { mode: "tablet_regex", strategy: "not_a_real_strategy" },
        },
        "poe2_trade_and_regex",
      );
      assert.ok(
        isRecord(badStratRpc.body.error) ||
          (isRecord(badStratRpc.body.result) && badStratRpc.body.result.isError === true),
      );

      // P0-5: Chunked POST /mcp > 2 MiB (no Content-Length) returns HTTP 413, never 500.
      const chunked = await postOversizedBody(server, {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "Bearer token-alice",
        "MCP-Protocol-Version": "2026-07-28",
      });
      assert.equal(chunked.status, 413);
      const chunkedPayload: unknown = JSON.parse(chunked.body);
      assert.ok(isRecord(chunkedPayload) && isRecord(chunkedPayload.error));
      const chunkedMessage = readOptionalString(chunkedPayload.error, "message");
      assert.ok(
        chunkedMessage !== undefined && /Payload Too Large/.test(chunkedMessage),
        `expected a Payload Too Large JSON-RPC error, got ${chunked.body}`,
      );
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits Access-Control-Allow-Origin on /mcp OPTIONS, success, and errors without credentials, and rejects non-loopback dev-unauth", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-cors-"));
    const customOrigin = "https://gemini.google.com";
    const config = loadMcpServerConfig(
      {
        host: "127.0.0.1",
        port: 0,
        dataDir: dir,
        runtimeDir: dir,
        engineDir: dir,
        corsOrigin: customOrigin,
        rateLimitMcpPerMin: 2,
      },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: (req) =>
        req.headers.get("authorization") === "Bearer ok-token"
          ? { ok: true, auth: { userId: "cors-user", scopes: ["mcp:tools"] } }
          : {
              ok: false,
              status: 401,
              error: "invalid_token",
              errorDescription: "Unauthorized",
              wwwAuthenticate:
                'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
            },
      workerFactory: createMockEngineWorker,
    });

    try {
      const optRes = await fetch(`${server.url}/mcp`, { method: "OPTIONS" });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get("access-control-allow-origin"), customOrigin);
      assert.equal(optRes.headers.get("access-control-allow-credentials"), null);
      assert.equal(optRes.headers.get("vary"), "Origin");

      const unauthRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: "{}",
      });
      assert.equal(unauthRes.status, 401);
      assert.equal(unauthRes.headers.get("access-control-allow-origin"), customOrigin);
      assert.equal(unauthRes.headers.get("access-control-allow-credentials"), null);

      const okRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer ok-token",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: MODERN_META },
        }),
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("access-control-allow-origin"), customOrigin);
      assert.equal(okRes.headers.get("access-control-allow-credentials"), null);

      const limitedRes = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer ok-token",
        },
        body: "{}",
      });
      assert.equal(limitedRes.status, 429);
      assert.equal(limitedRes.headers.get("access-control-allow-origin"), customOrigin);
      assert.equal(limitedRes.headers.get("access-control-allow-credentials"), null);

      // Defense-in-depth: startMcpHttpServer refuses manually-constructed non-loopback dev-unauth config.
      await assert.rejects(
        () =>
          startMcpHttpServer({
            config: { ...config, host: "0.0.0.0", allowDevUnauthenticated: true },
            workerFactory: createMockEngineWorker,
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
