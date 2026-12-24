// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { classifyMcpParsedBodyRateLimitBucket } from "../src/http/rate_limit.js";
import {
  loadMcpServerConfig,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import {
  getMcpGuideContent,
  MCP_COMPACT_AGENT_RULES,
  MCP_GUIDE_TOPICS,
  MCP_SERVER_INSTRUCTIONS,
  POE2_MCP_GUIDE_RESOURCES,
} from "../src/tools/guide_tool.js";
import {
  BUILD_A_XML,
  callModernTool,
  createStatefulTestWorker,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

async function postModernRpc(
  server: RunningMcpHttpServer,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mcpName =
    typeof params.name === "string"
      ? params.name
      : typeof params.uri === "string"
        ? params.uri
        : undefined;
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(mcpName !== undefined ? { "mcp-name": mcpName } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { ...params, _meta: MODERN_META },
    }),
  });
  const parsed: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(parsed));
  return { status: res.status, body: parsed };
}

async function postLegacyRpc(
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
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  const parsed: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(parsed));
  return { status: res.status, body: parsed };
}

describe("MCP anti-hallucination injection, poe2_get_guide, and read-only guide resources", () => {
  it("delivers compact instructions, tool description guardrails, poe2_get_guide, and read-only guide resources in both eras", async () => {
    const instrBytes = Buffer.byteLength(MCP_SERVER_INSTRUCTIONS, "utf8");
    const agentRulesBytes = Buffer.byteLength(MCP_COMPACT_AGENT_RULES, "utf8");
    assert.ok(
      instrBytes >= 1000 && instrBytes <= 1900,
      `Unexpected instructions size: ${instrBytes}B`,
    );
    assert.ok(
      agentRulesBytes >= 400 && agentRulesBytes <= 650,
      `Unexpected agent_rules size: ${agentRulesBytes}B`,
    );
    assert.ok(MCP_COMPACT_AGENT_RULES.includes("termGlossary"));
    assert.ok(MCP_COMPACT_AGENT_RULES.includes("translate"));
    assert.ok(MCP_COMPACT_AGENT_RULES.includes("台服"));
    for (const cliNoise of ["--json", "--fields", "/tmp/", "pob2 load", "PowerShell"]) {
      assert.ok(!MCP_SERVER_INSTRUCTIONS.includes(cliNoise), `CLI noise leaked: ${cliNoise}`);
      assert.ok(!MCP_COMPACT_AGENT_RULES.includes(cliNoise), `CLI noise leaked: ${cliNoise}`);
    }
    for (const staleCopy of ["0.5.5", "until TreeData/1_0 unpack", "解包前"]) {
      assert.ok(!MCP_SERVER_INSTRUCTIONS.includes(staleCopy), `Stale copy leaked: ${staleCopy}`);
      assert.ok(!MCP_COMPACT_AGENT_RULES.includes(staleCopy), `Stale copy leaked: ${staleCopy}`);
    }

    assert.equal(
      classifyMcpParsedBodyRateLimitBucket(null, {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/list",
      }),
      "handshake",
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-guide-rules-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      // 1. Modern 2026-07-28 server/discover exposes instructions & resources capability.
      const discover = await postModernRpc(server, "token-alice", "server/discover");
      assert.equal(discover.status, 200);
      assert.ok(isRecord(discover.body.result));
      assert.equal(discover.body.result.instructions, MCP_SERVER_INSTRUCTIONS);
      assert.ok(isRecord(discover.body.result.capabilities));
      assert.ok(isRecord(discover.body.result.capabilities.resources));
      assert.equal(discover.body.result.capabilities.resources.listChanged, false);

      // 2. Legacy 2025-11-25 initialize exposes matching instructions & resources capability.
      const legacyInit = await postLegacyRpc(server, "token-alice", "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "guide-test-client", version: "1.0.0" },
      });
      assert.equal(legacyInit.status, 200);
      assert.ok(isRecord(legacyInit.body.result));
      assert.equal(legacyInit.body.result.instructions, MCP_SERVER_INSTRUCTIONS);
      assert.ok(isRecord(legacyInit.body.result.capabilities));
      assert.ok(isRecord(legacyInit.body.result.capabilities.resources));
      assert.equal(legacyInit.body.result.capabilities.resources.listChanged, false);

      // 3. All 5 core tool descriptions carry anti-hallucination guardrails and zero stale 0.5.5 unpack text.
      const toolsList = await postModernRpc(server, "token-alice", "tools/list");
      assert.ok(isRecord(toolsList.body.result) && Array.isArray(toolsList.body.result.tools));
      const descByName = new Map<string, string>();
      for (const rawTool of toolsList.body.result.tools) {
        if (isRecord(rawTool) && typeof rawTool.name === "string") {
          descByName.set(rawTool.name, String(rawTool.description ?? ""));
        }
      }
      assert.ok((descByName.get("poe2_import_build") ?? "").includes("never guess"));
      assert.ok(
        (descByName.get("poe2_diagnose_build") ?? "").includes("redTextGate.required=true"),
      );
      assert.ok((descByName.get("poe2_inspect_build") ?? "").includes("inherentQualityStats"));
      assert.ok((descByName.get("poe2_what_if") ?? "").includes("switch_set"));
      assert.ok((descByName.get("poe2_ground") ?? "").includes("[PoB2未模拟]"));
      for (const [toolName, description] of descByName.entries()) {
        assert.ok(!description.includes("0.5.5"), `Stale 0.5.5 text in ${toolName} description`);
        assert.ok(
          !description.includes("until TreeData/1_0 unpack"),
          `Stale unpack text in ${toolName} description`,
        );
      }

      // 4. poe2_get_guide defaults to 'core', serves all 5 topics, and rejects unknown topic.
      const defaultGuide = await callModernTool(server, "token-alice", "poe2_get_guide", {});
      assert.equal(defaultGuide.isError, false);
      assert.equal(defaultGuide.payload.topic, "core");
      assert.equal(defaultGuide.payload.guide, getMcpGuideContent("core"));

      for (const topic of MCP_GUIDE_TOPICS) {
        const res = await callModernTool(server, "token-alice", "poe2_get_guide", { topic });
        assert.equal(res.isError, false);
        assert.equal(res.payload.topic, topic);
        const guideText = getMcpGuideContent(topic);
        assert.equal(res.payload.guide, guideText);
        assert.ok(!guideText.includes("0.5.5"), `Stale 0.5.5 text in guide topic '${topic}'`);
        assert.ok(!guideText.includes("[待1.0解包]"), `Stale unpack tag in guide topic '${topic}'`);
      }

      // Guide copy accuracy assertions (Spirit overload, trade_link/tablet_regex args, diagnose projection notes, PoE2 1.0 rules).
      const mechGuide = getMcpGuideContent("mechanics");
      assert.ok(mechGuide.includes("SpiritUnreserved < 0"));
      assert.ok(!mechGuide.includes("Spirit - SpiritUnreserved < 0"));
      assert.ok(mechGuide.includes("10 职业 / 27 升华"));
      assert.ok(mechGuide.includes("`allocMode` 0/1/2/3"));
      assert.ok(!mechGuide.includes("8 职业"));
      assert.ok(mechGuide.includes("Poison 基础 **4s**"));
      assert.ok(mechGuide.includes("63 珠宝槽"));
      assert.ok(mechGuide.includes("偏转（Deflection）"));
      assert.ok(!mechGuide.includes("偏斜"));

      const craftGuide = getMcpGuideContent("craft");
      assert.ok(craftGuide.includes("50%"));
      assert.ok(craftGuide.includes("Fracturing Orb"));
      assert.ok(craftGuide.includes("Forgemaster's Bench"));
      assert.ok(craftGuide.includes("分裂词缀"));
      assert.ok(!craftGuide.includes("破裂"));

      const tradeGuide = getMcpGuideContent("trade");
      assert.ok(!tradeGuide.includes("`want`"));
      assert.ok(tradeGuide.includes("item_text"));
      assert.ok(tradeGuide.includes("tablet_plan"));
      assert.ok(tradeGuide.includes("tablet_regex"));
      assert.ok(tradeGuide.includes("不要传 `budget`"));
      assert.ok(tradeGuide.includes("Conquerors of Wraeclast"));
      assert.ok(tradeGuide.includes("75 点"));
      assert.ok(tradeGuide.includes("`.md`"));
      assert.ok(tradeGuide.includes("重新实时查询"));
      assert.ok(tradeGuide.includes("石板"));
      assert.ok(!tradeGuide.includes("碑牌"));

      const auditGuide = getMcpGuideContent("audit");
      assert.ok(auditGuide.includes("findingsOmitted"));
      assert.ok(auditGuide.includes("projection"));
      assert.ok(auditGuide.includes("versionStamp"));

      assert.ok((descByName.get("poe2_ground") ?? "").includes("1.0"));
      assert.ok((descByName.get("poe2_craft_and_item") ?? "").includes("50%"));
      assert.ok((descByName.get("poe2_trade_and_regex") ?? "").includes("Conquerors of Wraeclast"));

      const badGuide = await callModernTool(server, "token-alice", "poe2_get_guide", {
        topic: "nonexistent",
      });
      assert.equal(badGuide.isError, true);

      // 5. Read-only MCP resources (pob2://guide/*) work in both modern and legacy eras.
      for (const postRpc of [postModernRpc, postLegacyRpc] as const) {
        const resList = await postRpc(server, "token-alice", "resources/list");
        assert.equal(resList.status, 200);
        assert.ok(isRecord(resList.body.result) && Array.isArray(resList.body.result.resources));
        const uris = resList.body.result.resources
          .filter((r): r is Record<string, unknown> => isRecord(r))
          .map((r) => String(r.uri));
        assert.deepEqual(
          uris,
          POE2_MCP_GUIDE_RESOURCES.map((r) => r.uri),
        );

        const readCore = await postRpc(server, "token-alice", "resources/read", {
          uri: "pob2://guide/core",
        });
        assert.equal(readCore.status, 200);
        assert.ok(isRecord(readCore.body.result) && Array.isArray(readCore.body.result.contents));
        const first = readCore.body.result.contents[0];
        assert.ok(isRecord(first));
        assert.equal(first.uri, "pob2://guide/core");
        assert.equal(first.text, getMcpGuideContent("core"));
      }

      // 6. Both poe2_import_build and poe2_diagnose_build carry inline agent_rules.
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);
      assert.equal(imp.payload.agent_rules, MCP_COMPACT_AGENT_RULES);

      const diag = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: String(imp.payload.build_id),
      });
      assert.equal(diag.isError, false);
      assert.equal(diag.payload.agent_rules, MCP_COMPACT_AGENT_RULES);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
