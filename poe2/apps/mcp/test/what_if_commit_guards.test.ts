// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  BuildCacheStore,
  loadMcpServerConfig,
  MAX_BUILD_XML_BYTES,
  McpEnginePool,
  McpGuardError,
  startMcpHttpServer,
} from "../src/index.js";
import { verifyPostMutationRedTextGate } from "../src/tools/what_if_export_tools.js";
import {
  BUILD_A_XML,
  BUILD_B_XML,
  buildTestXml,
  callModernTool,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  TENANT_A_ID,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

describe("PoE2 MCP what_if commit gates, security guards, and pool coherency", () => {
  it("enforces red-text gate strictly on commit=true without auto-fill and keeps dry-run non-mutating", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-redtext-"));
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const coreRedTextItems = [
      {
        slot: "Weapon 1",
        itemName: "Death's Harp",
        rarity: "UNIQUE",
        inWeaponSetActive: true,
        line: "Gain 25% of Damage as Extra Chaos Damage",
      },
    ];
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id, { redTextItems: coreRedTextItems }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");
      assert.ok(isRecord(imp.payload.redTextGate));
      assert.equal(imp.payload.redTextGate.required, true);
      const realGateKey = String(imp.payload.redTextGate.gateKey ?? "");
      assert.match(realGateKey, /^[0-9a-f]{12}$/);

      // 1. commit=true WITHOUT red_text_ack -> blocked with POE2-RED-TEXT-GATE, cache untouched.
      const blockedNoAck = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(blockedNoAck.isError, true);
      assert.ok(isRecord(blockedNoAck.payload.error));
      assert.equal(blockedNoAck.payload.error.code, "POE2-RED-TEXT-GATE");
      assert.ok(String(blockedNoAck.payload.error.message).includes(realGateKey));
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Doom Bow"));

      // 2. commit=true with WRONG red_text_ack -> still blocked, cache untouched.
      const blockedWrongAck = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
        red_text_ack: "000000000000",
      });
      assert.equal(blockedWrongAck.isError, true);
      assert.ok(isRecord(blockedWrongAck.payload.error));
      assert.equal(blockedWrongAck.payload.error.code, "POE2-RED-TEXT-GATE");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);

      // 3. Dry-run (commit=false) without ack remains non-mutating and emits [RED-TEXT-GATE] warning.
      const dryRunWarn = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: false,
      });
      assert.equal(dryRunWarn.isError, false);
      assert.equal(dryRunWarn.payload.committed, false);
      assert.equal(dryRunWarn.payload.applied, false);
      assert.ok(
        Array.isArray(dryRunWarn.payload.warnings) &&
          dryRunWarn.payload.warnings.some(
            (w) => typeof w === "string" && w.includes("[RED-TEXT-GATE]"),
          ),
      );
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);

      // 4. commit=true WITH explicit matching red_text_ack succeeds and persists.
      const committedWithAck = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
        red_text_ack: realGateKey,
      });
      assert.equal(committedWithAck.isError, false);
      assert.equal(committedWithAck.payload.committed, true);
      assert.equal(committedWithAck.payload.revision, 2);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Storm Bow"));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on commit=true when red_text_probe is degraded and recovers once probe succeeds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-degraded-"));
    let probeBroken = true;
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id, { failRedTextProbe: () => probeBroken }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // Calling poe2_diagnose_build while probe is degraded MUST NOT clear probe-degraded state.
      const diagDegraded = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diagDegraded.isError, false);

      // Degraded probe -> commit=true still fails closed with POE2-RED-TEXT-GATE, cache untouched.
      const blockedDegraded = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(blockedDegraded.isError, true);
      assert.ok(isRecord(blockedDegraded.payload.error));
      assert.equal(blockedDegraded.payload.error.code, "POE2-RED-TEXT-GATE");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Doom Bow"));

      // Dry-run still succeeds while probe is degraded and emits degraded warning.
      const dryDegraded = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: false,
      });
      assert.equal(dryDegraded.isError, false);
      assert.equal(dryDegraded.payload.committed, false);

      // Once probe recovers, re-diagnosing clears degraded state and commit=true succeeds cleanly.
      probeBroken = false;
      const diagRecovered = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diagRecovered.isError, false);
      const recoveredCommit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(recoveredCommit.isError, false);
      assert.equal(recoveredCommit.payload.committed, true);
      assert.equal(recoveredCommit.payload.revision, 2);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("invalidates a previously healthy gate when poe2_diagnose_build degrades and recovers once diagnose succeeds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-diag-degrade-"));
    let probeBroken = false;
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id, { failRedTextProbe: () => probeBroken }),
    });

    try {
      // 1. Healthy import populates rev=1 gate.
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");
      assert.equal(
        server.services.cache.get(TENANT_A_ID, buildId).redTextState.redTextGate?.rev,
        1,
      );

      // 2. Probe degrades -> poe2_diagnose_build invalidates old gate and marks degraded.
      probeBroken = true;
      const diagDegraded = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diagDegraded.isError, false);
      const degradedState = server.services.cache.get(TENANT_A_ID, buildId).redTextState;
      assert.equal(degradedState.redTextGate, undefined);
      assert.equal(degradedState.redTextProbeDegradedRev, 1);

      // 3. commit=true is blocked by POE2-RED-TEXT-GATE instead of reusing stale healthy gate.
      const blocked = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(blocked.isError, true);
      assert.ok(isRecord(blocked.payload.error));
      assert.equal(blocked.payload.error.code, "POE2-RED-TEXT-GATE");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Doom Bow"));

      // 4. Probe recovers -> poe2_diagnose_build restores gate -> commit=true succeeds.
      probeBroken = false;
      const diagRecovered = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diagRecovered.isError, false);
      assert.equal(
        server.services.cache.get(TENANT_A_ID, buildId).redTextState.redTextGate?.rev,
        1,
      );

      const committed = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(committed.isError, false);
      assert.equal(committed.payload.committed, true);
      assert.equal(committed.payload.revision, 2);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Storm Bow"));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed before cache.put when post-mutation red_text_probe degrades or throws", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-post-degrade-"));
    let probeBroken = false;
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id, { failRedTextProbe: () => probeBroken }),
    });

    try {
      // Pre-mutation healthy import on rev=1.
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // Flip probe to degraded before commit so pre-mutation gate is cached-healthy while
      // post-mutation refreshSlotRedTextGate receives probeOk=false.
      probeBroken = true;
      const postDegradedCommit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      assert.equal(postDegradedCommit.isError, true);
      assert.ok(isRecord(postDegradedCommit.payload.error));
      assert.equal(postDegradedCommit.payload.error.code, "POE2-RED-TEXT-GATE");

      // Cache revision and content must remain untouched at rev=1.
      const unchanged = server.services.cache.get(TENANT_A_ID, buildId);
      assert.equal(unchanged.revision, 1);
      assert.ok(unchanged.xml.includes("Doom Bow"));
      assert.ok(!unchanged.xml.includes("Storm Bow"));

      // Subsequent export reloads clean baseline from cache (dirty worker slot was invalidated).
      probeBroken = false;
      const expAfterFail = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(expAfterFail.isError, false);
      assert.equal(expAfterFail.payload.revision, 1);
      assert.ok(String(expAfterFail.payload.xml).includes("Doom Bow"));
      assert.ok(!String(expAfterFail.payload.xml).includes("Storm Bow"));

      // Direct post-mutation throw path (non-McpGuardError from refreshSlotRedTextGate) also fails closed.
      const fakeWorker = createStatefulTestWorker("post-throw-worker");
      await assert.rejects(
        () =>
          verifyPostMutationRedTextGate(2, fakeWorker.analyzerWorker, async () => {
            throw new Error("unexpected post-mutation probe exception");
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-RED-TEXT-GATE",
      );
      await fakeWorker.close();
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("protects cache and worker coherency on commit serialization failures, >2MiB, PoE1, and save_xml/export_code divergence", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-guards-"));
    let forcedSaveXml: string | undefined;
    let forcedExportCode: string | undefined;
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          saveXmlOverride: () => forcedSaveXml,
          exportCodeOverride: () => forcedExportCode,
        }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // 1. Oversized (>2 MiB) serialized XML on commit=true is rejected without corrupting cache or worker.
      forcedSaveXml = `<PathOfBuilding2><Build level="94" className="Witch"/><Notes>${"X".repeat(MAX_BUILD_XML_BYTES + 64)}</Notes></PathOfBuilding2>`;
      const hugeCommit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      forcedSaveXml = undefined;
      assert.equal(hugeCommit.isError, true);
      assert.ok(isRecord(hugeCommit.payload.error));
      assert.equal(hugeCommit.payload.error.code, "POE2-INVALID-ARGS");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);

      // Next export MUST reload clean Doom Bow baseline from cache (worker was not left dirty).
      const afterHugeFail = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
      });
      assert.equal(afterHugeFail.isError, false);
      assert.ok(String(afterHugeFail.payload.xml).includes("Doom Bow"));
      assert.ok(!String(afterHugeFail.payload.xml).includes("Storm Bow"));

      // 2. PoE1 XML returned during commit=true is rejected with POE2-POE1-XML, cache untouched.
      forcedSaveXml = '<PathOfBuilding><Build level="94" className="Witch"/></PathOfBuilding>';
      const poe1Commit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      forcedSaveXml = undefined;
      assert.equal(poe1Commit.isError, true);
      assert.ok(isRecord(poe1Commit.payload.error));
      assert.equal(poe1Commit.payload.error.code, "POE2-POE1-XML");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);

      // 2b. PoE1 share code returned alongside valid PoE2 XML during commit=true is also rejected.
      forcedExportCode = xmlToShareCode(
        '<PathOfBuilding><Build level="94" className="Witch"/></PathOfBuilding>',
      );
      const poe1CodeCommit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      forcedExportCode = undefined;
      assert.equal(poe1CodeCommit.isError, true);
      assert.ok(isRecord(poe1CodeCommit.payload.error));
      assert.equal(poe1CodeCommit.payload.error.code, "POE2-POE1-XML");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);

      // 2b2. Divergent valid PoE2 save_xml vs export_code outputs fail closed with POE2-INTERNAL-ERROR.
      forcedExportCode = xmlToShareCode(BUILD_B_XML);
      const divergedCommit = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        commit: true,
      });
      forcedExportCode = undefined;
      assert.equal(divergedCommit.isError, true);
      assert.ok(isRecord(divergedCommit.payload.error));
      assert.equal(divergedCommit.payload.error.code, "POE2-INTERNAL-ERROR");
      assert.equal(server.services.cache.get(TENANT_A_ID, buildId).revision, 1);
      assert.ok(server.services.cache.get(TENANT_A_ID, buildId).xml.includes("Doom Bow"));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces skill, tree, config, cookie, prose-mention, path, and export schema guards", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-input-guards-"));
    let forcedExportCode: string | undefined;
    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: dir, poolSize: 1 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          exportCodeOverride: () => forcedExportCode,
        }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.payload.build_id ?? "");

      // 1. action='skill' rejects gem edits without both gem_group & gem_index; action='tree' allows alloc_mode-only.
      const partialSkillMissingBoth = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "skill",
        build_id: buildId,
        gem_level: 21,
        set1: true,
      });
      assert.equal(partialSkillMissingBoth.isError, true);
      assert.ok(isRecord(partialSkillMissingBoth.payload.error));
      assert.equal(partialSkillMissingBoth.payload.error.code, "POE2-INVALID-ARGS");

      const partialSkillMissingIndex = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "skill",
        build_id: buildId,
        gem_group: 1,
        gem_quality: 20,
      });
      assert.equal(partialSkillMissingIndex.isError, true);
      assert.ok(isRecord(partialSkillMissingIndex.payload.error));
      assert.equal(partialSkillMissingIndex.payload.error.code, "POE2-INVALID-ARGS");

      const allocModeOnlyTree = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "tree",
        build_id: buildId,
        alloc_mode: 1,
      });
      assert.equal(allocModeOnlyTree.isError, false);
      assert.equal(allocModeOnlyTree.payload.applied, false);

      // 2d. action='config' rejects config_key without config_value; import rejects cookies inside decoded share codes; export trims code.
      const configMissingVal = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        config_key: "enemyIsBoss",
      });
      assert.equal(configMissingVal.isError, true);
      assert.ok(isRecord(configMissingVal.payload.error));
      assert.equal(configMissingVal.payload.error.code, "POE2-INVALID-ARGS");

      const cookieXmlCode = xmlToShareCode(
        buildTestXml({
          level: 94,
          className: "Witch",
          ascendClassName: "Infernalist",
          classId: 1,
          weaponText: STORM_BOW_TEXT,
          notes: "leaked POESESSID=deadbeef1234567890",
        }),
      );
      const cookieShareImport = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: cookieXmlCode,
      });
      assert.equal(cookieShareImport.isError, true);
      assert.ok(isRecord(cookieShareImport.payload.error));
      assert.equal(cookieShareImport.payload.error.code, "POE2-COOKIE-REJECTED");

      // Prose mentioning POESESSID without credential assignment is permitted in both raw XML and share code imports.
      const proseMentionXml = buildTestXml({
        level: 94,
        className: "Witch",
        ascendClassName: "Infernalist",
        classId: 1,
        weaponText: STORM_BOW_TEXT,
        notes: "Never share your POESESSID",
      });
      const proseRawImport = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: proseMentionXml,
      });
      assert.equal(proseRawImport.isError, false);
      const proseCodeImport = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: xmlToShareCode(proseMentionXml),
      });
      assert.equal(proseCodeImport.isError, false);

      forcedExportCode = `  ${xmlToShareCode(BUILD_A_XML)}\n`;
      const trimmedExport = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "code",
      });
      forcedExportCode = undefined;
      assert.equal(trimmedExport.isError, false);
      const exportedTrimmedCode = String(trimmedExport.payload.code ?? "");
      assert.equal(exportedTrimmedCode, exportedTrimmedCode.trim());
      assert.equal(trimmedExport.payload.codeBytes, Buffer.byteLength(exportedTrimmedCode, "utf8"));

      // 3. Export rejects local paths, cookies, and unknown output_path keys.
      for (const badPath of [
        ["C:", "secret", "build.xml"].join("\\"),
        "@./build.xml",
        "\\\\fileserver\\share\\build.xml",
      ]) {
        const pathRes = await callModernTool(server, "token-alice", "poe2_export_build", {
          build_id: badPath,
          format: "xml",
        });
        assert.equal(pathRes.isError, true);
        assert.ok(isRecord(pathRes.payload.error));
        assert.equal(pathRes.payload.error.code, "POE2-PATH-REJECTED");
      }

      const cookieExport = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: "POESESSID=deadbeef1234",
      });
      assert.equal(cookieExport.isError, true);
      assert.ok(isRecord(cookieExport.payload.error));
      assert.equal(cookieExport.payload.error.code, "POE2-COOKIE-REJECTED");

      const cookieAck = await callModernTool(server, "token-alice", "poe2_what_if", {
        action: "config",
        build_id: buildId,
        custom_mods: "+10% more Damage",
        red_text_ack: "POESESSID=deadbeef1234",
      });
      assert.equal(cookieAck.isError, true);
      assert.ok(isRecord(cookieAck.payload.error));
      assert.equal(cookieAck.payload.error.code, "POE2-COOKIE-REJECTED");

      const strictReject = await callModernTool(server, "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "xml",
        output_path: "local.xml",
      });
      assert.equal(strictReject.isError, true);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces pool revision coherency and expectedRevision cache overwrite guards", async () => {
    const poolDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-v21-poolrev-"));
    let importCount = 0;
    const cache = new BuildCacheStore({
      dataDir: poolDir,
      maxEntries: 10,
      maxTotalBytes: 2 * 1024 * 1024,
      ttlMs: 60_000,
    });
    const pool = new McpEnginePool({
      poolSize: 1,
      maxQueueDepth: 2,
      requestTimeoutMs: 5_000,
      engineDir: "/fake/engine",
      runtimeDir: poolDir,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          onImport: () => {
            importCount += 1;
          },
        }),
    });
    try {
      const rev1 = cache.put({
        userId: TENANT_A_ID,
        buildId: "bld_rev_check",
        code: xmlToShareCode(BUILD_A_XML),
        xml: BUILD_A_XML,
        buildInfo: { level: 94 },
        sourceKind: "xml",
        sourceLabel: "r1",
      });
      await pool.withLoadedBuild(rev1, (w) => w.call("get_notes", {}));
      assert.equal(importCount, 1);
      await pool.withLoadedBuild(rev1, (w) => w.call("get_notes", {}));
      assert.equal(importCount, 1);

      const updatedXml = buildTestXml({
        level: 94,
        className: "Witch",
        ascendClassName: "Infernalist",
        classId: 1,
        weaponText: STORM_BOW_TEXT,
        notes: "Updated rev2 notes",
      });
      const rev2 = cache.put({
        userId: TENANT_A_ID,
        buildId: "bld_rev_check",
        code: xmlToShareCode(updatedXml),
        xml: updatedXml,
        buildInfo: { level: 94 },
        sourceKind: "xml",
        sourceLabel: "r2",
      });
      assert.equal(rev2.revision, 2);
      assert.equal(cache.stats().entries, 1);
      assert.equal(cache.stats().totalBytes, rev2.recordBytes);

      // Oversized overwrite fails cleanly without corrupting rev2 in memory or on disk.
      assert.throws(() =>
        cache.put({
          userId: TENANT_A_ID,
          buildId: "bld_rev_check",
          code: xmlToShareCode(updatedXml),
          xml: `<PathOfBuilding2><Notes>${"Z".repeat(MAX_BUILD_XML_BYTES + 16)}</Notes></PathOfBuilding2>`,
          buildInfo: { level: 94 },
          sourceKind: "xml",
          sourceLabel: "too-big",
        }),
      );
      assert.equal(cache.get(TENANT_A_ID, "bld_rev_check").revision, 2);
      assert.equal(cache.stats().totalBytes, rev2.recordBytes);

      // expectedRevision mismatch & missing entry guards prevent lost updates and TTL-expiry skew.
      assert.throws(() =>
        cache.put({
          userId: TENANT_A_ID,
          buildId: "bld_rev_check",
          expectedRevision: 1,
          code: xmlToShareCode(BUILD_A_XML),
          xml: BUILD_A_XML,
          buildInfo: { level: 94 },
          sourceKind: "xml",
          sourceLabel: "stale-overwrite",
        }),
      );
      assert.throws(() =>
        cache.put({
          userId: TENANT_A_ID,
          buildId: "bld_missing_expired",
          expectedRevision: 1,
          code: xmlToShareCode(BUILD_A_XML),
          xml: BUILD_A_XML,
          buildInfo: { level: 94 },
          sourceKind: "xml",
          sourceLabel: "expired-overwrite",
        }),
      );
      assert.equal(cache.get(TENANT_A_ID, "bld_rev_check").revision, 2);

      const notesAfterRev2 = await pool.withLoadedBuild(rev2, (w) => w.call("get_notes", {}));
      assert.equal(importCount, 2);
      assert.equal(notesAfterRev2.text, "Updated rev2 notes");
    } finally {
      await pool.close();
      fs.rmSync(poolDir, { recursive: true, force: true });
    }
  });
});
