// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { createNodeHttpTransport, type HttpTransport } from "@pob4agents/platform";
import { loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import {
  BUILD_A_XML,
  callModernTool,
  createStatefulTestWorker,
  TENANT_A_ID,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const SECRET_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="94" className="Witch" ascendClassName="Infernalist"/>',
  "  <Notes>Cookie: POESESSID=mcpsecret9911\nAuthorization: Bearer mcp-token-abc</Notes>",
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101"/></Tree>',
  "</PathOfBuilding2>",
].join("\n");

interface LoopbackPoe2Db {
  readonly bodies: string[];
  readonly transport: HttpTransport;
  close(): Promise<void>;
}

async function startLoopbackPoe2Db(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<LoopbackPoe2Db> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      bodies.push(body);
      handler(req, res, body);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const rawTransport = createNodeHttpTransport(null, {});

  const transport: HttpTransport = async (spec) => {
    assert.equal(spec.url, "https://poe2db.tw/pob/api/gen");
    const parsed = new URL(spec.url);
    return rawTransport({
      ...spec,
      url: `${baseUrl}${parsed.pathname}${parsed.search}`,
    });
  };

  return {
    bodies,
    transport,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("PoE2 MCP poe2_export_build with share='poe2db'", () => {
  it("shares redacted builds to PoE2DB across lang variants and returns compact payloads without raw code", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-poe2db-share-"));
    const poe2db = await startLoopbackPoe2Db((req, res) => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/pob/api/gen");
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("https://poe2db.tw/pob/McpShare_77");
    });

    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      httpTransport: poe2db.transport,
      env: {},
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // Default lang -> en, compact payload without code blob.
      const enRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
      });
      assert.equal(enRes.isError, false);
      assert.equal(enRes.payload.ok, true);
      assert.equal(enRes.payload.build_id, buildId);
      assert.equal(enRes.payload.format, "code");
      assert.equal(enRes.payload.code, undefined);
      assert.equal(typeof enRes.payload.codeBytes, "number");
      assert.deepEqual(enRes.payload.share, {
        provider: "poe2db",
        id: "McpShare_77",
        lang: "en",
        url: "https://poe2db.tw/pob/McpShare_77",
        canonicalUrl: "https://poe2db.tw/pob/McpShare_77",
        rawUrl: "https://poe2db.tw/pob/McpShare_77/raw",
      });

      const cnRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
        lang: "zh-CN",
      });
      assert.equal(cnRes.isError, false);
      assert.ok(isRecord(cnRes.payload.share));
      assert.equal(cnRes.payload.share.url, "https://poe2db.tw/cn/pob/McpShare_77");
      assert.equal(cnRes.payload.share.canonicalUrl, "https://poe2db.tw/pob/McpShare_77");

      const twRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
        lang: "zh-TW",
      });
      assert.equal(twRes.isError, false);
      assert.ok(isRecord(twRes.payload.share));
      assert.equal(twRes.payload.share.url, "https://poe2db.tw/tw/pob/McpShare_77");

      // Secret redaction before upload: seed cached build containing cookies + bearer token.
      const secretId = "bld_mcp_secret_share";
      server.services.cache.put({
        userId: TENANT_A_ID,
        buildId: secretId,
        code: xmlToShareCode(SECRET_XML),
        xml: SECRET_XML,
        buildInfo: { level: 94, className: "Witch", ascendClassName: "Infernalist" },
        sourceKind: "xml",
        sourceLabel: "secret-test",
      });
      const secretShare = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: secretId,
        share: "poe2db",
        lang: "zh-CN",
      });
      assert.equal(secretShare.isError, false);
      const uploadedCode = poe2db.bodies[poe2db.bodies.length - 1] ?? "";
      const uploadedXml = shareCodeToXml(uploadedCode);
      assert.ok(!uploadedXml.includes("mcpsecret9911"));
      assert.ok(!uploadedXml.includes("mcp-token-abc"));
      assert.ok(uploadedXml.includes("POESESSID=[REDACTED]"));

      // Reject share='poe2db' combined with format='xml' while allowing general lang without share='poe2db' (0 upstream calls).
      const beforeXmlErr = poe2db.bodies.length;
      const badCombo = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
        share: "poe2db",
      });
      assert.equal(badCombo.isError, true);
      assert.ok(isRecord(badCombo.payload.error));
      assert.equal(badCombo.payload.error.code, "POE2-INVALID-ARGS");

      const langWithoutShare = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        lang: "zh-CN",
      });
      assert.equal(langWithoutShare.isError, false);
      assert.equal(langWithoutShare.payload.ok, true);
      assert.equal(langWithoutShare.payload.format, "code");
      assert.equal(typeof langWithoutShare.payload.code, "string");

      const langWithXmlOnly = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
        lang: "en",
      });
      assert.equal(langWithXmlOnly.isError, false);
      assert.equal(langWithXmlOnly.payload.ok, true);
      assert.equal(langWithXmlOnly.payload.format, "xml");
      assert.equal(typeof langWithXmlOnly.payload.xml, "string");
      assert.equal(poe2db.bodies.length, beforeXmlErr);

      // Reject invalid share provider and invalid lang via strict input schema.
      const badShare = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "pobb.in",
      });
      assert.equal(badShare.isError, true);

      const badLang = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
        lang: "fr",
      });
      assert.equal(badLang.isError, true);

      // Core guide concisely mentions share='poe2db'.
      const guide = await callModernTool(server, "token-alice", "poe2_get_guide", {
        topic: "core",
      });
      assert.equal(guide.isError, false);
      assert.ok(String(guide.payload.guide ?? "").includes("share='poe2db'"));
    } finally {
      await server.close();
      await poe2db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces offline blocking and maps upstream rate-limit and WAF errors cleanly", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-poe2db-errors-"));
    let scenario: "rate_limit" | "waf_html" = "rate_limit";
    const poe2db = await startLoopbackPoe2Db((_req, res) => {
      if (scenario === "rate_limit") {
        res.writeHead(429, { "Retry-After": "30", "Content-Type": "text/plain" });
        res.end("Rate limit exceeded");
        return;
      }
      res.writeHead(403, { "cf-mitigated": "challenge", "Content-Type": "text/html" });
      res.end("<!DOCTYPE html><html><title>Blocked</title><body>Cloudflare WAF</body></html>");
    });

    const onlineConfig = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const onlineServer = await startMcpHttpServer({
      config: onlineConfig,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      httpTransport: poe2db.transport,
      env: {},
    });

    const offlineDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-poe2db-offline-"));
    const offlineConfig = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: offlineDir, offline: true },
      {},
    );
    const offlineServer = await startMcpHttpServer({
      config: offlineConfig,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      httpTransport: poe2db.transport,
      env: { POB2_OFFLINE: "1" },
    });

    try {
      const imp = await callModernTool(onlineServer, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      const buildId = String(imp.payload.build_id ?? "");

      scenario = "rate_limit";
      const rateLimited = await callModernTool(onlineServer, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
      });
      assert.equal(rateLimited.isError, true);
      assert.ok(isRecord(rateLimited.payload.error));
      assert.equal(rateLimited.payload.error.code, "POE2-RATE-LIMITED");
      assert.ok(String(rateLimited.payload.error.message).includes("30s"));

      scenario = "waf_html";
      const wafBlocked = await callModernTool(onlineServer, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
      });
      assert.equal(wafBlocked.isError, true);
      assert.ok(isRecord(wafBlocked.payload.error));
      assert.equal(wafBlocked.payload.error.code, "POE2-INVALID-ARGS");
      assert.ok(!String(wafBlocked.payload.error.message).includes("<!DOCTYPE"));
      assert.ok(!String(wafBlocked.payload.error.message).includes("<body>"));

      // Offline server blocks before contacting PoE2DB.
      const beforeOffline = poe2db.bodies.length;
      const offlineImp = await callModernTool(offlineServer, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      const offlineBuildId = String(offlineImp.payload.build_id ?? "");
      const offlineShare = await callModernTool(offlineServer, "token-alice", "poe2_export_build", {
        build_id: offlineBuildId,
        share: "poe2db",
      });
      assert.equal(offlineShare.isError, true);
      assert.ok(isRecord(offlineShare.payload.error));
      assert.equal(offlineShare.payload.error.code, "POE2-OFFLINE-BLOCKED");
      assert.equal(poe2db.bodies.length, beforeOffline);
    } finally {
      await onlineServer.close();
      await offlineServer.close();
      await poe2db.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(offlineDir, { recursive: true, force: true });
    }
  });

  it("releases the build lock before awaiting external PoE2DB upload so concurrent calls on the same build do not stall", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-poe2db-unlock-"));
    let markUploadStarted: (() => void) | undefined;
    const uploadStarted = new Promise<void>((resolve) => {
      markUploadStarted = resolve;
    });
    let releaseUpload: (() => void) | undefined;
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadReleased = false;

    const poe2db = await startLoopbackPoe2Db((_req, res) => {
      markUploadStarted?.();
      void uploadGate.then(() => {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("https://poe2db.tw/pob/UnlockCheck_99");
      });
    });

    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
      httpTransport: poe2db.transport,
      env: {},
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      const sharePromise = callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
      });
      await uploadStarted;

      // While PoE2DB HTTP upload is still blocked on uploadGate, a concurrent export on the SAME
      // build_id must acquire the build lock and complete without waiting for the network call.
      const concurrentExport = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "code",
      });
      assert.equal(uploadReleased, false);
      assert.equal(concurrentExport.isError, false);
      assert.equal(concurrentExport.payload.ok, true);
      assert.equal(typeof concurrentExport.payload.code, "string");

      uploadReleased = true;
      releaseUpload?.();
      const shareRes = await sharePromise;
      assert.equal(shareRes.isError, false);
      assert.equal(shareRes.payload.ok, true);
      assert.ok(isRecord(shareRes.payload.share));
      assert.equal(shareRes.payload.share.url, "https://poe2db.tw/pob/UnlockCheck_99");
    } finally {
      uploadReleased = true;
      releaseUpload?.();
      await server.close();
      await poe2db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns on <WeaponSet3> when sharing to PoE2DB and supports side-effect-free drop_weapon_set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-poe2db-ws3-"));
    const ws3Xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="93" className="Duelist" ascendClassName="Master at Arms"/>',
      '  <Tree activeSpec="1">',
      '    <Spec treeVersion="1_0" nodes="10,101,201,301,302,999">',
      '      <WeaponSet1 nodes="101,999"/>',
      '      <WeaponSet2 nodes="201,999"/>',
      '      <WeaponSet3 nodes="301,302,999"/>',
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    const poe2db = await startLoopbackPoe2Db((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("https://poe2db.tw/pob/McpWs3_88");
    });

    const ws3Code = xmlToShareCode(ws3Xml);
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          exportCodeOverride: () => ws3Code,
        }),
      httpTransport: poe2db.transport,
      env: {},
    });

    try {
      const buildId = "bld_mcp_ws3_share";
      server.services.cache.put({
        userId: TENANT_A_ID,
        buildId,
        code: ws3Code,
        xml: ws3Xml,
        buildInfo: { level: 93, className: "Duelist", ascendClassName: "Master at Arms" },
        sourceKind: "xml",
        sourceLabel: "ws3-test",
      });

      const warnRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
      });
      assert.equal(warnRes.isError, false);
      assert.ok(Array.isArray(warnRes.payload.warnings));
      assert.equal(warnRes.payload.warnings.length, 1);
      assert.ok(String(warnRes.payload.warnings[0]).includes("poe2db.tw"));

      const droppedRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        share: "poe2db",
        drop_weapon_set: 3,
      });
      assert.equal(droppedRes.isError, false);
      assert.equal(droppedRes.payload.warnings, undefined);
      assert.deepEqual(droppedRes.payload.droppedWeaponSet, {
        weaponSet: 3,
        changed: true,
        removedNodeCount: 2,
      });
      const uploadedXml = shareCodeToXml(poe2db.bodies[poe2db.bodies.length - 1] ?? "");
      assert.ok(!uploadedXml.includes("<WeaponSet3"));
      assert.ok(uploadedXml.includes('nodes="10,101,201,999"'));

      // Cached build stays intact (side-effect-free export).
      const cached = server.services.cache.get(TENANT_A_ID, buildId);
      assert.ok(cached.xml.includes("<WeaponSet3"));
    } finally {
      await server.close();
      await poe2db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
