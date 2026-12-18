// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { BuildCacheStore, loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import {
  BUILD_A_XML,
  BUILD_B_XML,
  buildTestXml,
  callModernTool,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  TENANT_A_ID,
  TENANT_B_ID,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function listAllFileNamesRecursive(rootDir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return out;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    out.push(entry.name);
    if (entry.isDirectory()) {
      out.push(...listAllFileNamesRecursive(path.join(rootDir, entry.name)));
    }
  }
  return out;
}

describe("PoE2 MCP what_if commit write-back, export_build, tenant isolation, and disk privacy", () => {
  it("isolates committed what_if state across tenants on poolSize=1 (distinct and identical build_id) and hides userId in disk filenames", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-iso-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const impA = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(impA.isError, false);
      const buildIdA = String(impA.payload.build_id ?? "");
      assert.ok(buildIdA.startsWith("bld_"));

      const impB = await callModernTool(server, "token-bob", "poe2_import_build", {
        source: BUILD_B_XML,
      });
      assert.equal(impB.isError, false);
      const buildIdB = String(impB.payload.build_id ?? "");
      assert.ok(buildIdB.startsWith("bld_"));

      const commitA = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildIdA,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(commitA.isError, false);
      assert.equal(commitA.payload.committed, true);
      assert.equal(commitA.payload.applied, true);
      assert.equal(commitA.payload.verified, true);
      assert.equal(commitA.payload.revision, 2);
      assert.equal(commitA.payload.build_id, buildIdA);

      // Tenant B exports its own build on the single shared worker -> zero bleed.
      const exportB = await callModernTool(server, "token-bob", "poe2_export_build", {
        build_id: buildIdB,
        format: "xml",
      });
      assert.equal(exportB.isError, false);
      assert.equal(exportB.payload.revision, 1);
      assert.ok(String(exportB.payload.xml).includes("Ivory Staff"));
      assert.ok(!String(exportB.payload.xml).includes("Storm Bow"));

      // Cross-tenant export and commit are rejected with POE2-BUILD-NOT-FOUND.
      const bobExportA = await callModernTool(server, "token-bob", "poe2_export_build", {
        build_id: buildIdA,
        format: "xml",
      });
      assert.equal(bobExportA.isError, true);
      assert.ok(isRecord(bobExportA.payload.error));
      assert.equal(bobExportA.payload.error.code, "POE2-BUILD-NOT-FOUND");

      const bobCommitA = await callModernTool(server, "token-bob", "poe2_what_if", {
        action: "config",
        build_id: buildIdA,
        custom_mods: "+10% more Damage",
        commit: true,
      });
      assert.equal(bobCommitA.isError, true);
      assert.ok(isRecord(bobCommitA.payload.error));
      assert.equal(bobCommitA.payload.error.code, "POE2-BUILD-NOT-FOUND");

      // Identical build_id across Tenant A and Tenant B on poolSize=1 shared worker.
      const sharedId = "bld_same_id_across_tenants";
      server.services.cache.put({
        userId: TENANT_A_ID,
        buildId: sharedId,
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: { level: 94, className: "Witch", ascendClassName: "Infernalist" },
        sourceKind: "xml",
        sourceLabel: "shared-a",
      });
      server.services.cache.put({
        userId: TENANT_B_ID,
        buildId: sharedId,
        code: xmlToShareCode(BUILD_B_XML),
        xml: BUILD_B_XML,
        buildInfo: { level: 95, className: "Monk", ascendClassName: "Invoker" },
        sourceKind: "xml",
        sourceLabel: "shared-b",
      });

      const sharedCommitA = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: sharedId,
        custom_mods: "+20% more Damage",
        commit: true,
      });
      assert.equal(sharedCommitA.isError, false);
      assert.equal(sharedCommitA.payload.committed, true);
      assert.equal(sharedCommitA.payload.revision, 2);

      const sharedExportB = await callModernTool(server, "token-bob", "poe2_export_build", {
        build_id: sharedId,
        format: "xml",
      });
      assert.equal(sharedExportB.isError, false);
      assert.equal(sharedExportB.payload.revision, 1);
      assert.ok(String(sharedExportB.payload.xml).includes("Ivory Staff"));
      assert.ok(!String(sharedExportB.payload.xml).includes("+20% more Damage"));

      const sharedExportA = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: sharedId,
        format: "xml",
      });
      assert.equal(sharedExportA.isError, false);
      assert.equal(sharedExportA.payload.revision, 2);
      assert.ok(String(sharedExportA.payload.xml).includes("+20% more Damage"));

      // Disk filename privacy: SHA-256 hex only, zero plaintext userId fragments.
      const buildsDir = path.join(dir, "builds");
      const cacheFiles = fs.readdirSync(buildsDir);
      assert.ok(cacheFiles.length >= 4);
      for (const fileName of cacheFiles) {
        assert.match(fileName, /^[0-9a-f]{64}\.json$/);
      }
      const allNames = listAllFileNamesRecursive(dir);
      // A SHA-256 name can hold "9981" or "7742" by chance (about 1 name in 500), so a name that
      // is nothing but a digest is not searched for tenant fragments; every other name is.
      const searchedNames = allNames
        .map((name) => name.toLowerCase())
        .filter((name) => !/^[0-9a-f]{64}\.json$/.test(name));
      for (const leakedToken of ["alice", "bob", "github", "google", "9981", "7742"]) {
        assert.ok(
          searchedNames.every((name) => !name.includes(leakedToken)),
          `Disk filename leaked tenant fragment '${leakedToken}': ${allNames.join(", ")}`,
        );
      }

      // Restart persistence preserves committed revision & XML under the same engine/tree version.
      const reopened = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 50,
        maxTotalBytes: 8 * 1024 * 1024,
        ttlMs: 60_000,
        ...server.services.cache.cacheVersion,
      });
      const persistedA = reopened.get(TENANT_A_ID, buildIdA);
      assert.equal(persistedA.revision, 2);
      assert.ok(persistedA.xml.includes("Storm Bow"));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("round-trips commit -> export (xml & code) -> re-import with verified check and preserves >24KB XML", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-roundtrip-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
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

      const dryRun = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
      });
      assert.equal(dryRun.isError, false);
      assert.equal(dryRun.payload.committed, false);
      assert.equal(dryRun.payload.applied, false);
      assert.equal(dryRun.payload.verified, true);
      assert.equal(dryRun.payload.revision, 1);

      const exportBeforeCommit = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(exportBeforeCommit.isError, false);
      assert.ok(String(exportBeforeCommit.payload.xml).includes("Doom Bow"));
      assert.ok(!String(exportBeforeCommit.payload.xml).includes("Storm Bow"));

      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.committed, true);
      assert.equal(committed.payload.applied, true);
      assert.equal(committed.payload.verified, true);
      assert.equal(committed.payload.revision, 2);

      const exportedXmlRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(exportedXmlRes.isError, false);
      assert.equal(exportedXmlRes.payload.format, "xml");
      assert.equal(exportedXmlRes.payload.revision, 2);
      const exportedXml = String(exportedXmlRes.payload.xml ?? "");
      assert.ok(exportedXml.includes("<PathOfBuilding2>"));
      assert.ok(exportedXml.includes("Storm Bow"));

      // Default format omitted -> returns PoB2 share code.
      const exportedCodeRes = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
      });
      assert.equal(exportedCodeRes.isError, false);
      assert.equal(exportedCodeRes.payload.format, "code");
      const exportedCode = String(exportedCodeRes.payload.code ?? "");
      assert.ok(exportedCode.length > 20);
      assert.ok(shareCodeToXml(exportedCode).includes("Storm Bow"));

      // Re-import exported XML and verify committed change + dry-run verified check.
      const reimportedXml = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: exportedXml,
      });
      assert.equal(reimportedXml.isError, false);
      const reimportedId = String(reimportedXml.payload.build_id ?? "");
      assert.ok(reimportedId.startsWith("bld_") && reimportedId !== buildId);

      const reimportedItems = await callModernTool(server, "token-alice", "poe2_inspect_build", {
        build_id: reimportedId,
        view: "items",
      });
      assert.equal(reimportedItems.isError, false);
      assert.ok(JSON.stringify(reimportedItems.payload).includes("Storm Bow"));

      const verifyRoundTrip = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: reimportedId,
        custom_mods: "+10% more Damage",
        commit: false,
      });
      assert.equal(verifyRoundTrip.isError, false);
      assert.equal(verifyRoundTrip.payload.verified, true);
      assert.equal(verifyRoundTrip.payload.committed, false);

      // Re-import exported share code as well.
      const reimportedCode = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: exportedCode,
      });
      assert.equal(reimportedCode.isError, false);
      const codeExportBack = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: String(reimportedCode.payload.build_id ?? ""),
        format: "xml",
      });
      assert.equal(codeExportBack.isError, false);
      assert.ok(String(codeExportBack.payload.xml).includes("Storm Bow"));

      // Realistic >24KB build XML exports intact without truncation and re-imports cleanly.
      const extraItems = Array.from(
        { length: 220 },
        (_, idx) =>
          `    <Item id="${idx + 2}">Rarity: RARE\nTest Item ${idx + 2}\nGemini Bow\nImplicits: 0\n+80 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance</Item>`,
      ).join("\n");
      const largeXml = buildTestXml({
        level: 94,
        className: "Witch",
        ascendClassName: "Infernalist",
        classId: 1,
        weaponText: STORM_BOW_TEXT,
        extraItemsXml: extraItems,
        notes: "Large realistic build notes",
      });
      assert.ok(Buffer.byteLength(largeXml, "utf8") > 30_000);
      const largeImp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: largeXml,
      });
      assert.equal(largeImp.isError, false);
      const largeExport = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: String(largeImp.payload.build_id ?? ""),
        format: "xml",
      });
      assert.equal(largeExport.isError, false);
      const largeExportedXml = String(largeExport.payload.xml ?? "");
      assert.ok(Buffer.byteLength(largeExportedXml, "utf8") > 30_000);
      assert.ok(largeExportedXml.endsWith("</PathOfBuilding2>"));
      assert.ok(!largeExportedXml.includes("[truncated"));
      const largeReimp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: largeExportedXml,
      });
      assert.equal(largeReimp.isError, false);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves http(s) URLs verbatim in exported XML with exact xmlBytes and serializes concurrent commits without lost updates", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-url-conc-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id, { mutateDelayMs: 25 }),
    });

    try {
      const notesWithUrls =
        "Guide: https://pobb.in/example123\nVideo: http://youtu.be/xyz\nDocs: https://example.com/home/guide";
      const xmlWithUrls = buildTestXml({
        level: 94,
        className: "Witch",
        ascendClassName: "Infernalist",
        classId: 1,
        weaponText: "Rarity: RARE\nDoom Bow\nGemini Bow\nImplicits: 0\n+80 to maximum Life",
        notes: notesWithUrls,
      });
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: xmlWithUrls,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // Fire 2 concurrent commits (equip + custom_mods) and a concurrent export on the same (userId, buildId).
      const [c1, c2, concExport] = await Promise.all([
        callModernTool(server, "token-alice", "poe2_what_if", {
          action: "equip",
          build_id: buildId,
          slot: "Weapon 1",
          item_text: STORM_BOW_TEXT,
          commit: true,
        }),
        callModernTool(server, "token-alice", "poe2_what_if", {
          action: "config",
          build_id: buildId,
          custom_mods: "+20% more Damage",
          commit: true,
        }),
        callModernTool(server, "token-alice", "poe2_export_build", {
          build_id: buildId,
          format: "xml",
        }),
      ]);
      assert.equal(c1.isError, false);
      assert.equal(c2.isError, false);
      assert.equal(concExport.isError, false);
      assert.deepEqual(
        [Number(c1.payload.revision), Number(c2.payload.revision)].sort((a, b) => a - b),
        [2, 3],
      );

      // Final export MUST contain BOTH committed mutations AND preserve all URLs verbatim with exact xmlBytes.
      const finalExport = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(finalExport.isError, false);
      assert.equal(finalExport.payload.revision, 3);
      const finalXml = String(finalExport.payload.xml ?? "");
      assert.equal(finalExport.payload.xmlBytes, Buffer.byteLength(finalXml, "utf8"));
      assert.ok(finalXml.includes("Storm Bow"));
      assert.ok(finalXml.includes("+20% more Damage"));
      const notesMatch = /<Notes>([\s\S]*?)<\/Notes>/.exec(finalXml);
      assert.ok(notesMatch !== null);
      assert.equal(notesMatch[1], notesWithUrls);
      assert.ok(!finalXml.includes("<redacted-path>"));

      // Re-import exported XML and confirm verified round-trip with URLs & both edits preserved.
      const reimp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: finalXml,
      });
      assert.equal(reimp.isError, false);
      const reimpId = String(reimp.payload.build_id ?? "");
      const verifyDry = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: reimpId,
        custom_mods: "+5% more Damage",
        commit: false,
      });
      assert.equal(verifyDry.isError, false);
      assert.equal(verifyDry.payload.verified, true);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("redacts Bearer tokens in exported XML and share codes with XML-safe [REDACTED] and allows clean re-import", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-xml-redact-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const xmlWithBearer = buildTestXml({
        level: 94,
        className: "Witch",
        ascendClassName: "Infernalist",
        classId: 1,
        weaponText: STORM_BOW_TEXT,
        notes: "Auth note: Bearer sample-token-123456",
      });
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: xmlWithBearer,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      const expXml = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(expXml.isError, false);
      const safeXml = String(expXml.payload.xml ?? "");
      assert.ok(!safeXml.includes("<REDACTED>"));
      assert.ok(!safeXml.includes("sample-token-123456"));
      const notesMatch = /<Notes>([\s\S]*?)<\/Notes>/.exec(safeXml);
      assert.ok(notesMatch !== null);
      assert.equal(notesMatch[1], "Auth note: Bearer [REDACTED]");

      // Re-importing the redacted XML succeeds cleanly.
      const reimpXml = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: safeXml,
      });
      assert.equal(reimpXml.isError, false);

      // Code export applies the same XML-safe redaction before encoding.
      const expCode = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "code",
      });
      assert.equal(expCode.isError, false);
      const decodedFromCode = shareCodeToXml(String(expCode.payload.code ?? ""));
      assert.ok(!decodedFromCode.includes("<REDACTED>"));
      assert.ok(!decodedFromCode.includes("sample-token-123456"));
      const codeNotesMatch = /<Notes>([\s\S]*?)<\/Notes>/.exec(decodedFromCode);
      assert.ok(codeNotesMatch !== null);
      assert.equal(codeNotesMatch[1], "Auth note: Bearer [REDACTED]");

      const reimpCode = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: String(expCode.payload.code ?? ""),
      });
      assert.equal(reimpCode.isError, false);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns a compact valid JSON commit receipt when full commit payload exceeds maxResponseBytes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-compact-receipt-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1, maxResponseBytes: 512 },
      {},
    );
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
      // With maxResponseBytes=512, import response may be truncated; read build_id from cache.
      const cacheFiles = fs.readdirSync(path.join(dir, "builds"));
      assert.equal(cacheFiles.length, 1);
      const rawCache: unknown = JSON.parse(
        fs.readFileSync(path.join(dir, "builds", cacheFiles[0] ?? ""), "utf8"),
      );
      assert.ok(isRecord(rawCache));
      const buildId = String(rawCache.buildId ?? "");
      assert.ok(buildId.startsWith("bld_"));

      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.rawText, undefined);
      assert.equal(committed.payload.ok, true);
      assert.equal(committed.payload.build_id, buildId);
      assert.equal(committed.payload.action, "equip");
      assert.equal(committed.payload.committed, true);
      assert.equal(committed.payload.revision, 2);
      assert.equal(committed.payload.verified, true);
      assert.equal(committed.payload.truncated, true);
      assert.ok(typeof committed.payload.xmlBytes === "number" && committed.payload.xmlBytes > 0);
      assert.ok(isRecord(committed.payload.redTextGate));
      assert.ok(Array.isArray(committed.payload.warnings));

      // Verify raw JSON text stays within the configured maxResponseBytes budget.
      const rpcResult = committed.rawRpc.result;
      assert.ok(isRecord(rpcResult) && Array.isArray(rpcResult.content));
      const firstBlock = rpcResult.content[0];
      assert.ok(isRecord(firstBlock) && typeof firstBlock.text === "string");
      assert.ok(Buffer.byteLength(firstBlock.text, "utf8") <= 512);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
