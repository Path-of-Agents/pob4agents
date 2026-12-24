// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import {
  formatToolSuccess,
  loadMcpServerConfig,
  POE2_MCP_TOOL_NAMES,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import { formatToolError, measureDualTrackResultBytes } from "../src/security.js";
import {
  extractMcpTermGlossary,
  MAX_MCP_TERM_GLOSSARY_ENTRIES,
  MCP_LANG_VALUES,
} from "../src/term_glossary.js";
import { projectMultiViewInspectForMcp } from "../src/tools/inspect_build_tool.js";
import {
  BUILD_A_XML,
  createStatefulTestWorker,
  STORM_BOW_TEXT,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

interface RawToolCallReceipt {
  readonly status: number;
  readonly isError: boolean;
  readonly text: string;
  readonly parsedText: Record<string, unknown>;
  readonly structuredContent: Record<string, unknown>;
  readonly combinedBytes: number;
}

async function postToolCall(
  server: RunningMcpHttpServer,
  era: "modern" | "legacy",
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<RawToolCallReceipt> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${token}`,
    ...(era === "modern"
      ? {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": name,
        }
      : {}),
  };
  const params =
    era === "modern" ? { name, arguments: args, _meta: MODERN_META } : { name, arguments: args };
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
  });
  const rpc: unknown = JSON.parse(await res.text());
  assert.ok(
    isRecord(rpc) && isRecord(rpc.result),
    `Unexpected RPC response: ${JSON.stringify(rpc)}`,
  );
  const result = rpc.result;
  assert.ok(
    Array.isArray(result.content) && result.content.length > 0 && isRecord(result.content[0]),
  );
  assert.equal(result.content[0].type, "text");
  const text = String(result.content[0].text);
  const isError = result.isError === true;

  const parsedText: unknown = JSON.parse(text);
  assert.ok(isRecord(parsedText), `Expected JSON object in content[0].text for ${name}`);

  const structuredContent = result.structuredContent;
  assert.ok(
    isRecord(structuredContent) && !Array.isArray(structuredContent),
    `Expected plain JSON object structuredContent for ${name}`,
  );
  assert.deepEqual(structuredContent, parsedText);
  const combinedBytes =
    Buffer.byteLength(text, "utf8") + Buffer.byteLength(JSON.stringify(structuredContent), "utf8");
  return {
    status: res.status,
    isError,
    text,
    parsedText,
    structuredContent,
    combinedBytes,
  };
}

function requireStructured(receipt: RawToolCallReceipt, _label: string): Record<string, unknown> {
  return receipt.structuredContent;
}

async function listTools(
  server: RunningMcpHttpServer,
  era: "modern" | "legacy",
): Promise<Record<string, unknown>[]> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: "Bearer token-alice",
    ...(era === "modern"
      ? {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        }
      : {}),
  };
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: era === "modern" ? { _meta: MODERN_META } : {},
    }),
  });
  assert.equal(res.status, 200);
  const body: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(body) && isRecord(body.result) && Array.isArray(body.result.tools));
  return body.result.tools.filter((t): t is Record<string, unknown> => isRecord(t));
}

async function assertAllToolsAdvertiseLangAndNoOutputSchema(
  server: RunningMcpHttpServer,
): Promise<void> {
  for (const era of ["modern", "legacy"] as const) {
    const tools = await listTools(server, era);
    assert.deepEqual(
      tools.map((t) => String(t.name)),
      [...POE2_MCP_TOOL_NAMES],
    );
    for (const tool of tools) {
      const toolName = String(tool.name);
      assert.equal(
        Object.hasOwn(tool, "outputSchema"),
        false,
        `${toolName} (${era}) must not advertise strict outputSchema`,
      );
      assert.ok(isRecord(tool.inputSchema) && isRecord(tool.inputSchema.properties));
      const langProp = tool.inputSchema.properties.lang;
      assert.ok(isRecord(langProp), `${toolName} (${era}) must expose optional lang param`);
      assert.equal(langProp.type, "string");
      assert.deepEqual(langProp.enum, [...MCP_LANG_VALUES]);
    }
  }
}

function collectTsFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(abs);
    }
  }
}

describe("MCP dual-track structuredContent, response budget, prototype safety, and CN termGlossary", () => {
  it("normalizes non-object payloads, strips prototype keys, enforces dual-track budget, and preserves valid structuredContent on truncation", () => {
    for (const nonObject of [[1, 2, 3], "hello", 42, true, null, undefined] as const) {
      const res = formatToolSuccess(nonObject, 2048);
      assert.ok(isRecord(res.structuredContent) && !Array.isArray(res.structuredContent));
      assert.equal(res.structuredContent.ok, true);
      const first = res.content[0];
      assert.ok(first !== undefined && first.type === "text");
      assert.deepEqual(JSON.parse(first.text), res.structuredContent);
      assert.ok(measureDualTrackResultBytes(res) <= 2048);
    }

    // Prototype pollution keys stripped recursively from both content and structuredContent.
    const hostile: unknown = JSON.parse(
      '{"ok":true,"__proto__":{"polluted":1},"constructor":{"bad":2},"prototype":{"x":3},"nested":{"constructor":"evil","safe":"keep"}}',
    );
    const sanitized = formatToolSuccess(hostile, 4096);
    assert.ok(isRecord(sanitized.structuredContent));
    assert.equal(Object.hasOwn(sanitized.structuredContent, "__proto__"), false);
    assert.equal(Object.hasOwn(sanitized.structuredContent, "constructor"), false);
    assert.equal(Object.hasOwn(sanitized.structuredContent, "prototype"), false);
    assert.ok(isRecord(sanitized.structuredContent.nested));
    assert.equal(Object.hasOwn(sanitized.structuredContent.nested, "constructor"), false);
    assert.equal(sanitized.structuredContent.nested.safe, "keep");

    // Dual-track budget enforcement never lets content + structuredContent exceed maxResponseBytes.
    const huge = {
      ok: true,
      game: "poe2",
      build_id: "bld_budget_dual",
      line: "Use Omen of Whittling and Fracturing Orb on Pale Sovereign's Demand.",
      blob: "流放之路2".repeat(3_000),
    };
    for (const budget of [256, 512, 1_024, 4_096] as const) {
      const res = formatToolSuccess(huge, budget, { lang: "zh-CN" });
      assert.ok(
        measureDualTrackResultBytes(res) <= budget,
        `Dual-track bytes ${measureDualTrackResultBytes(res)} exceeded ${budget}`,
      );
      assert.ok(isRecord(res.structuredContent));
      assert.equal(res.structuredContent.truncated, true);
      assert.equal(res.structuredContent.max_bytes, budget);
      const block = res.content[0];
      assert.ok(block !== undefined && block.type === "text");
      assert.deepEqual(JSON.parse(block.text), res.structuredContent);
    }

    // Error results also carry dual-track content + structuredContent with isError: true within budget.
    const errRes = formatToolError(new Error("Invalid input detail ".repeat(80)), 256);
    assert.equal(errRes.isError, true);
    assert.ok(isRecord(errRes.structuredContent));
    assert.equal(errRes.structuredContent.ok, false);
    assert.ok(measureDualTrackResultBytes(errRes) <= 256);
    const errBlock = errRes.content[0];
    assert.ok(errBlock !== undefined && errBlock.type === "text");
    assert.deepEqual(JSON.parse(errBlock.text), errRes.structuredContent);
  });

  it("extracts deduplicated official CN termGlossary (<=12) in default/zh-CN mode, skips en/zh-TW, and never forces truncation", () => {
    const samplePayload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      lines: [
        "Apply Omen of Whittling before Fracturing Orb and Omen of Whittling again.",
        "Equipped Pale Sovereign's Demand with Chaos Inoculation and Demon Form.",
        "Generic Armour and Spirit and Life should not be emitted.",
        "Also contains Omen of Light, Omen of Putrefaction, Divine Orb, Exalted Orb, Chaos Orb, Orb of Annulment, Headhunter, Mageblood, Temporalis, Foxshade, Astramentis, Ingenuity.",
      ],
    };

    const defaultHits = extractMcpTermGlossary(samplePayload);
    const zhCnHits = extractMcpTermGlossary(samplePayload, { lang: "zh-CN" });
    const enHits = extractMcpTermGlossary(samplePayload, { lang: "en" });
    const zhTwHits = extractMcpTermGlossary(samplePayload, { lang: "zh-TW" });

    assert.deepEqual(zhCnHits, defaultHits);
    assert.ok(zhCnHits.length >= 4 && zhCnHits.length <= MAX_MCP_TERM_GLOSSARY_ENTRIES);
    assert.deepEqual(enHits, []);
    assert.deepEqual(zhTwHits, []);

    const byEn = new Map(zhCnHits.map((h) => [h.en, h.cn]));
    assert.equal(byEn.size, zhCnHits.length, "termGlossary entries must be deduplicated");
    assert.equal(byEn.get("Omen of Whittling"), "消减预兆");
    assert.equal(byEn.get("Fracturing Orb"), "破溃宝珠");
    assert.equal(byEn.get("Pale Sovereign's Demand"), "苍白王谕");
    assert.equal(byEn.has("Armour"), false);
    assert.equal(byEn.has("Spirit"), false);
    assert.equal(byEn.has("Life"), false);

    // Already-translated CN term in payload is not duplicated into termGlossary.
    const alreadyTranslated = extractMcpTermGlossary({
      ok: true,
      line: "Apply Omen of Whittling (消减预兆) and Fracturing Orb",
    });
    assert.equal(
      alreadyTranslated.some((h) => h.en === "Omen of Whittling"),
      false,
    );
    assert.equal(
      alreadyTranslated.some((h) => h.en === "Fracturing Orb" && h.cn === "破溃宝珠"),
      true,
    );

    // Tight budget where base payload fits without glossary must trim/omit glossary instead of truncating payload.
    const basePayload = {
      ok: true,
      line: "Omen of Whittling and Fracturing Orb and Pale Sovereign's Demand",
    };
    const baseBytes = Buffer.byteLength(JSON.stringify(basePayload), "utf8");
    const tightNoTrunc = formatToolSuccess(basePayload, baseBytes * 2 + 4, { lang: "zh-CN" });
    assert.ok(isRecord(tightNoTrunc.structuredContent));
    assert.equal(tightNoTrunc.structuredContent.truncated, undefined);
    assert.equal(tightNoTrunc.structuredContent.line, basePayload.line);
    assert.ok(measureDualTrackResultBytes(tightNoTrunc) <= baseBytes * 2 + 4);
  });

  it("keeps zero legacy Taiwanese terms (破裂/碑牌/偏斜) across apps/mcp/src", () => {
    const mcpSrcDir = path.resolve(import.meta.dirname, "..", "..", "src");
    const files: string[] = [];
    collectTsFiles(mcpSrcDir, files);
    assert.ok(files.length >= 20);
    const forbidden = ["破裂", "碑牌", "偏斜"] as const;
    const hits: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const word of forbidden) {
        if (content.includes(word)) {
          hits.push(`${path.basename(file)}:${word}`);
        }
      }
    }
    assert.deepEqual(hits, [], `Legacy Taiwanese terms found in apps/mcp/src: ${hits.join(", ")}`);
  });
});

describe("MCP protocol contract over real @modelcontextprotocol/server (dual-track, lang, and inspect views[])", () => {
  it("exposes 0 new tools, 0 outputSchema, optional lang on all 10 tools, and dual-track responses in both 2026 & 2025 eras", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-proto-contract-"));
    let importCalls = 0;
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          onImport: () => {
            importCalls += 1;
          },
          redTextItems: [
            {
              slot: "Body Armour",
              itemName: "Pale Sovereign's Demand",
              rarity: "UNIQUE",
              inWeaponSetActive: true,
              line: "Applies Omen of Whittling with Fracturing Orb interaction",
            },
          ],
        }),
    });

    try {
      // 1. Verify tools/list in BOTH modern (2026-07-28) and legacy (2025-11-25) eras.
      await assertAllToolsAdvertiseLangAndNoOutputSchema(server);

      // 2. Import build across lang variants (zh-CN default, zh-TW never folded to CN, en).
      const impCn = await postToolCall(server, "modern", "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
        lang: "zh-CN",
      });
      assert.equal(impCn.isError, false);
      assert.ok(impCn.combinedBytes <= config.maxResponseBytes);
      const impCnSc = requireStructured(impCn, "import zh-CN");
      const buildId = String(impCnSc.build_id ?? "");
      assert.ok(buildId.startsWith("bld_"));
      const expectedAscCn = translatePoe2ClassOrAscendancy("Infernalist", "cn") ?? "Infernalist";
      assert.ok(String(impCnSc.summary_zh).includes(expectedAscCn));

      const impTw = await postToolCall(server, "modern", "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
        lang: "zh-TW",
      });
      assert.equal(impTw.isError, false);
      const impTwSc = requireStructured(impTw, "import zh-TW");
      const expectedAscTw = translatePoe2ClassOrAscendancy("Infernalist", "tw") ?? "Infernalist";
      assert.ok(String(impTwSc.summary_zh).includes(expectedAscTw));
      assert.equal(impTwSc.termGlossary, undefined);

      const impEn = await postToolCall(server, "legacy", "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
        lang: "en",
      });
      assert.equal(impEn.isError, false);
      const impEnSc = requireStructured(impEn, "import en");
      assert.equal(impEnSc.summary_zh, "Lv.94 Infernalist (Witch)");
      assert.equal(impEnSc.termGlossary, undefined);

      // 3. Diagnose build: zh-CN attaches structuredContent.termGlossary; en/zh-TW omit it.
      const diagCn = await postToolCall(server, "modern", "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
        lang: "zh-CN",
      });
      assert.equal(diagCn.isError, false);
      assert.ok(diagCn.combinedBytes <= config.maxResponseBytes);
      const diagCnSc = requireStructured(diagCn, "diagnose zh-CN");
      assert.ok(Array.isArray(diagCnSc.termGlossary));
      const diagGlossary = diagCnSc.termGlossary.filter((x): x is Record<string, unknown> =>
        isRecord(x),
      );
      assert.ok(diagGlossary.length >= 1 && diagGlossary.length <= MAX_MCP_TERM_GLOSSARY_ENTRIES);
      assert.ok(
        diagGlossary.some((g) => g.en === "Omen of Whittling" && g.cn === "消减预兆"),
        `Expected Omen of Whittling in termGlossary: ${JSON.stringify(diagGlossary)}`,
      );

      const diagEn = await postToolCall(server, "modern", "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
        lang: "en",
      });
      assert.equal(diagEn.isError, false);
      assert.equal(requireStructured(diagEn, "diagnose en").termGlossary, undefined);

      const diagTw = await postToolCall(server, "legacy", "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
        lang: "zh-TW",
      });
      assert.equal(diagTw.isError, false);
      assert.equal(requireStructured(diagTw, "diagnose zh-TW").termGlossary, undefined);

      // 4. poe2_inspect_build: single view compat + multi-view views[] <= 3 sharing ONE loaded build context.
      const singleInspect = await postToolCall(
        server,
        "modern",
        "token-alice",
        "poe2_inspect_build",
        {
          build_id: buildId,
          view: "summary",
          lang: "zh-CN",
        },
      );
      assert.equal(singleInspect.isError, false);
      const singleInspectSc = requireStructured(singleInspect, "inspect single");
      assert.equal(singleInspectSc.view, "summary");
      assert.equal(singleInspectSc.views, undefined);

      const importsBeforeMulti = importCalls;
      const multiInspect = await postToolCall(
        server,
        "modern",
        "token-alice",
        "poe2_inspect_build",
        {
          build_id: buildId,
          views: ["summary", "notes", "config"],
          lang: "zh-CN",
        },
      );
      assert.equal(multiInspect.isError, false);
      assert.ok(multiInspect.combinedBytes <= config.maxResponseBytes);
      const multiSc = requireStructured(multiInspect, "inspect multi");
      assert.deepEqual(multiSc.views, ["summary", "notes", "config"]);
      assert.ok(isRecord(multiSc.results));
      assert.ok(isRecord(multiSc.results.summary));
      assert.ok(isRecord(multiSc.results.notes));
      assert.ok(isRecord(multiSc.results.config));
      // Shared loaded build context -> zero redundant build reloads!
      assert.equal(importCalls, importsBeforeMulti);

      // Duplicate view names deduplicate cleanly.
      const dedupInspect = await postToolCall(
        server,
        "legacy",
        "token-alice",
        "poe2_inspect_build",
        {
          build_id: buildId,
          views: ["notes", "notes"],
          lang: "en",
        },
      );
      assert.equal(dedupInspect.isError, false);
      assert.deepEqual(requireStructured(dedupInspect, "inspect dedup").views, ["notes"]);

      // Handler-level validation errors return dual-track structuredContent + isError: true.
      for (const badHandlerArgs of [
        { build_id: buildId },
        { build_id: buildId, view: "summary", views: ["notes"] },
        { build_id: buildId, views: ["summary", "uniques"] },
        { build_id: buildId, views: ["summary", "item_ablate"] },
      ]) {
        const res = await postToolCall(
          server,
          "modern",
          "token-alice",
          "poe2_inspect_build",
          badHandlerArgs,
        );
        assert.equal(res.isError, true);
        const errSc = requireStructured(res, "inspect handler error");
        assert.equal(errSc.ok, false);
        assert.ok(isRecord(errSc.error) && errSc.error.code === "POE2-INVALID-ARGS");
      }

      // Schema-level validation errors return unified dual-track structuredContent + isError: true in BOTH eras.
      for (const era of ["modern", "legacy"] as const) {
        for (const badSchemaArgs of [
          { build_id: buildId, views: [] },
          { build_id: buildId, views: ["summary", "items", "skills", "tree"] },
          { build_id: buildId, views: ["not_a_real_view"] },
        ]) {
          const res = await postToolCall(
            server,
            era,
            "token-alice",
            "poe2_inspect_build",
            badSchemaArgs,
          );
          assert.equal(res.isError, true);
          assert.ok(res.combinedBytes <= config.maxResponseBytes);
          assert.equal(res.structuredContent.ok, false);
          assert.ok(
            isRecord(res.structuredContent.error) &&
              res.structuredContent.error.code === "POE2-INVALID-ARGS",
          );
        }
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("propagates optional lang and dual-track responses across what_if, export, ground, craft, trade, guide, and submit_cookbook", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-proto-all-tools-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const imp = await postToolCall(server, "modern", "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
        lang: "zh-CN",
      });
      assert.equal(imp.isError, false);
      const buildId = String(requireStructured(imp, "import").build_id ?? "");

      const whatIfRes = await postToolCall(server, "modern", "token-alice", "poe2_what_if", {
        action: "equip",
        build_id: buildId,
        slot: "Weapon 1",
        item_text: STORM_BOW_TEXT,
        lang: "zh-CN",
      });
      assert.equal(whatIfRes.isError, false);
      assert.equal(requireStructured(whatIfRes, "what_if").committed, false);

      const exportRes = await postToolCall(server, "modern", "token-alice", "poe2_export_build", {
        build_id: buildId,
        format: "code",
        lang: "zh-TW",
      });
      assert.equal(exportRes.isError, false);
      assert.equal(requireStructured(exportRes, "export").format, "code");

      const groundRes = await postToolCall(server, "modern", "token-alice", "poe2_ground", {
        query: "armour",
        limit: 1,
        lang: "zh-CN",
      });
      assert.equal(groundRes.isError, false);
      assert.ok(groundRes.combinedBytes <= config.maxResponseBytes);

      const craftRes = await postToolCall(server, "modern", "token-alice", "poe2_craft_and_item", {
        mode: "craft_odds",
        base: "Gemini Bow",
        want: ["phys"],
        lever: "Chaos Orb",
        omens: ["Omen of Whittling"],
        item_text: STORM_BOW_TEXT,
        lang: "zh-CN",
      });
      assert.equal(craftRes.isError, false, `craftRes error: ${craftRes.text}`);
      const craftSc = requireStructured(craftRes, "craft zh-CN");
      assert.ok(Array.isArray(craftSc.termGlossary));
      assert.ok(
        craftSc.termGlossary.some(
          (g) => isRecord(g) && g.en === "Omen of Whittling" && g.cn === "消减预兆",
        ),
      );

      const craftEnRes = await postToolCall(
        server,
        "modern",
        "token-alice",
        "poe2_craft_and_item",
        {
          mode: "craft_odds",
          base: "Gemini Bow",
          want: ["phys"],
          lever: "Chaos Orb",
          omens: ["Omen of Whittling"],
          item_text: STORM_BOW_TEXT,
          lang: "en",
        },
      );
      assert.equal(craftEnRes.isError, false, `craftEnRes error: ${craftEnRes.text}`);
      assert.equal(requireStructured(craftEnRes, "craft en").termGlossary, undefined);

      const tradeRes = await postToolCall(server, "modern", "token-alice", "poe2_trade_and_regex", {
        mode: "trade_link",
        base: "Gemini Bow",
        lang: "zh-CN",
      });
      assert.equal(tradeRes.isError, false);
      assert.equal(requireStructured(tradeRes, "trade").securableLocked, true);

      const guideRes = await postToolCall(server, "modern", "token-alice", "poe2_get_guide", {
        topic: "core",
        lang: "zh-CN",
      });
      assert.equal(guideRes.isError, false);
      assert.equal(requireStructured(guideRes, "guide").topic, "core");

      // poe2_submit_cookbook accepts lang without failing strict Cookbook v2 schema validation.
      const submitRes = await postToolCall(
        server,
        "modern",
        "token-alice",
        "poe2_submit_cookbook",
        {
          user_confirmed: false,
          category: "skill",
          entity_kind: "active_skill",
          entity_name_en: "Glacial Bolt",
          triggers: { skills: ["Glacial Bolt"] },
          trigger_condition: "When minions shatter crystals within 500ms in patch 1.0",
          game_patch: "1.0.0",
          severity: "advisory",
          pob_behavior: "PoB2 uses single crystal baseline without overlap scaling.",
          actual_behavior: "In-game non-self crystal shatter applies 500ms penalty.",
          summary_zh: "1.0 冰川弩箭非自身击碎冰晶存在衰减差异。",
          evidence_type: "ingame_test",
          repro_steps: "1. Test 30 self shatters.\n2. Compare against 30 minion shatters.",
          lang: "zh-CN",
        },
      );
      assert.equal(submitRes.isError, true);
      assert.equal(
        requireStructured(submitRes, "submit_cookbook").code,
        "USER_CONFIRMATION_REQUIRED",
      );

      // Invalid lang value returns unified dual-track structuredContent + isError: true in BOTH eras.
      for (const era of ["modern", "legacy"] as const) {
        const badLangGround = await postToolCall(server, era, "token-alice", "poe2_ground", {
          query: "armour",
          lang: "fr",
        });
        assert.equal(badLangGround.isError, true);
        assert.ok(badLangGround.combinedBytes <= config.maxResponseBytes);
        assert.equal(badLangGround.structuredContent.ok, false);
        assert.ok(
          isRecord(badLangGround.structuredContent.error) &&
            badLangGround.structuredContent.error.code === "POE2-INVALID-ARGS",
        );
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bounds combined multi-view inspect payloads cleanly under tight budgets", () => {
    const rawByView = new Map<"items" | "skills" | "tree", Readonly<Record<string, unknown>>>([
      [
        "items",
        {
          ok: true,
          activeItemSetId: 1,
          itemSets: [{ id: 1, title: "Main", active: true }],
          slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
          items: Array.from({ length: 12 }, (_, i) => ({
            id: i + 1,
            slot: i === 0 ? "Weapon 1" : `Jewel ${i}`,
            name: `Item ${i + 1}`,
            baseName: "Gemini Bow",
            rarity: "RARE",
            raw: "Rarity: RARE\n".concat("+50 to Maximum Life\n".repeat(40)),
          })),
        },
      ],
      [
        "skills",
        {
          ok: true,
          mainSocketGroup: 1,
          activeSkillSetId: 1,
          skillSets: [{ id: 1, title: "Main", active: true }],
          activeSkillDetails: [],
          groups: Array.from({ length: 15 }, (_, i) => ({
            index: i + 1,
            label: `Group ${i + 1}`,
            enabled: true,
            gems: [{ name: `Gem ${i + 1}`, level: 20, quality: 20, pad: "x".repeat(200) }],
          })),
        },
      ],
      [
        "tree",
        {
          ok: true,
          allocatedCount: 110,
          allocatedNodes: Array.from({ length: 110 }, (_, i) => 1000 + i),
          ascendancyNotables: [{ nodeId: 1, name: "Altered Flesh", stats: ["20% taken as Fire"] }],
          keystones: [{ nodeId: 2, name: "Chaos Inoculation", stats: ["Maximum Life becomes 1"] }],
          overrides: { extra: "o".repeat(800) },
          weaponSetState: { extra: "w".repeat(800) },
        },
      ],
    ]);

    const combined = projectMultiViewInspectForMcp(
      "bld_multi_tight",
      ["items", "skills", "tree"],
      rawByView,
      4_000,
    );
    const formatted = formatToolSuccess(combined, 8_000, { lang: "zh-CN" });
    assert.ok(measureDualTrackResultBytes(formatted) <= 8_000);
    assert.ok(isRecord(formatted.structuredContent));
    assert.equal(formatted.structuredContent.truncated, undefined);
    assert.deepEqual(formatted.structuredContent.views, ["items", "skills", "tree"]);
    assert.ok(isRecord(formatted.structuredContent.results));
    assert.ok(isRecord(formatted.structuredContent.results.items));
    assert.ok(isRecord(formatted.structuredContent.results.skills));
    assert.ok(isRecord(formatted.structuredContent.results.tree));
  });
});
