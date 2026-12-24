// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { MAX_GROUND_BATCH_QUERIES } from "@pob4agents/game-store";
import {
  formatToolSuccess,
  loadMcpServerConfig,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import {
  getMcpGuideContent,
  MCP_COMPACT_AGENT_RULES,
  MCP_SERVER_INSTRUCTIONS,
} from "../src/tools/guide_tool.js";
import {
  callModernTool,
  createStatefulTestWorker,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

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

function assertGeminiCompatibleNode(node: unknown, pathLabel: string): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      assertGeminiCompatibleNode(node[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  if (Array.isArray(node.type)) {
    assert.fail(`Multi-type array 'type' forbidden at ${pathLabel}`);
  }
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_GEMINI_SCHEMA_KEYS.has(key)) {
      assert.fail(`Forbidden Gemini schema keyword '${key}' found at ${pathLabel}`);
    }
    assertGeminiCompatibleNode(value, `${pathLabel}.${key}`);
  }
}

function assertBatchReferentialIntegrity(payload: Record<string, unknown>, label: string): void {
  assert.ok(Array.isArray(payload.cards), `${label}: expected cards array`);
  assert.ok(Array.isArray(payload.cookbookEntries), `${label}: expected cookbookEntries array`);
  assert.ok(Array.isArray(payload.results), `${label}: expected results array`);

  const deliveredCards = new Set(
    payload.cards
      .filter((c): c is Record<string, unknown> => isRecord(c))
      .map((c) => String(c.slug).toLowerCase()),
  );
  const deliveredCookbook = new Set(
    payload.cookbookEntries
      .filter((e): e is Record<string, unknown> => isRecord(e))
      .map((e) => String(e.slug).toLowerCase()),
  );
  assert.equal(payload.count, payload.cards.length, `${label}: count mismatch`);
  assert.equal(
    payload.cookbookCount,
    payload.cookbookEntries.length,
    `${label}: cookbookCount mismatch`,
  );

  for (const rawItem of payload.results) {
    assert.ok(isRecord(rawItem), `${label}: expected result item object`);
    const q = String(rawItem.query);
    const cardSlugs = Array.isArray(rawItem.cardSlugs)
      ? rawItem.cardSlugs.filter((s): s is string => typeof s === "string")
      : [];
    const cookbookSlugs = Array.isArray(rawItem.cookbookSlugs)
      ? rawItem.cookbookSlugs.filter((s): s is string => typeof s === "string")
      : [];
    assert.equal(rawItem.cardCount, cardSlugs.length, `${label} (${q}): cardCount mismatch`);
    assert.equal(
      rawItem.cookbookCount,
      cookbookSlugs.length,
      `${label} (${q}): cookbookCount mismatch`,
    );
    for (const slug of cardSlugs) {
      assert.ok(
        deliveredCards.has(slug.toLowerCase()),
        `${label} (${q}): unshipped card slug '${slug}' referenced in results`,
      );
    }
    for (const slug of cookbookSlugs) {
      assert.ok(
        deliveredCookbook.has(slug.toLowerCase()),
        `${label} (${q}): unshipped cookbook slug '${slug}' referenced in results`,
      );
    }
    if (rawItem.hit === true && cardSlugs.length === 0 && cookbookSlugs.length === 0) {
      const omittedTotal =
        (typeof rawItem.omittedCardCount === "number" ? rawItem.omittedCardCount : 0) +
        (typeof rawItem.omittedCookbookCount === "number" ? rawItem.omittedCookbookCount : 0);
      assert.ok(
        omittedTotal > 0,
        `${label} (${q}): hitting query trimmed to 0 delivered items must expose omitted count`,
      );
    }
  }
}

async function listModernTools(server: RunningMcpHttpServer): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: "Bearer token-alice",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(res.status, 200);
  const body: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(body) && isRecord(body.result) && Array.isArray(body.result.tools));
  return body.result.tools.filter((item): item is Record<string, unknown> => isRecord(item));
}

describe("@pob4agents/pob2-mcp poe2_ground batch queries, Gemini schema, and guide rules", () => {
  it("supports single query compat, batch queries dedupe/miss/enginePatch, strict validation, budget fit, and Gemini schema", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-batch-"));
    const dataDir = path.join(tmpRoot, "data");
    const mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );

    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir, engineDir: mockEngineDir },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      // 1. Advertised tools/list inputSchema for poe2_ground is flat and Gemini-compatible.
      const tools = await listModernTools(server);
      const groundTool = tools.find((t) => t.name === "poe2_ground");
      assert.ok(groundTool !== undefined);
      const desc = String(groundTool.description ?? "");
      assert.ok(desc.includes("queries"));
      assert.ok(desc.includes("activeEnginePatch"));
      assert.ok(desc.includes("[PoB2未模拟]"));

      const schema = groundTool.inputSchema;
      assert.ok(isRecord(schema));
      assert.equal(schema.type, "object");
      assertGeminiCompatibleNode(schema, "poe2_ground");
      assert.ok(isRecord(schema.properties));
      assert.ok(isRecord(schema.properties.query));
      assert.equal(schema.properties.query.type, "string");
      assert.ok(isRecord(schema.properties.queries));
      assert.equal(schema.properties.queries.type, "array");
      assert.ok(isRecord(schema.properties.queries.items));
      assert.equal(schema.properties.queries.items.type, "string");

      // 2. Single `query` preserves backward compatibility.
      const single = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "armour",
        limit: 3,
      });
      assert.equal(single.isError, false);
      assert.equal(single.payload.ok, true);
      assert.equal(single.payload.query, "armour");
      assert.equal(single.payload.activeEnginePatch, "0.5");
      assert.equal("batch" in single.payload, false);
      assert.ok(Number(single.payload.count) >= 1);

      // 3. Batch `queries` deduplicates repeated terms and overlapping cards/cookbook entries.
      const batch = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour", "Armour", "护甲", "glacial bolt", "qzxv_unmodeled_topic"],
        limit: 3,
      });
      assert.equal(batch.isError, false);
      assert.equal(batch.payload.ok, true);
      assert.equal(batch.payload.batch, true);
      assert.equal(batch.payload.activeEnginePatch, "0.5");
      assert.equal(batch.payload.inputQueryCount, 5);
      assert.equal(batch.payload.queryCount, 4);
      assert.equal(batch.payload.hitQueryCount, 3);
      assert.equal(batch.payload.missQueryCount, 1);
      assert.deepEqual(batch.payload.missedQueries, ["qzxv_unmodeled_topic"]);
      assert.ok(Array.isArray(batch.payload.cards));
      const cardSlugs = batch.payload.cards
        .filter((c): c is Record<string, unknown> => isRecord(c))
        .map((c) => String(c.slug));
      assert.equal(cardSlugs.length, new Set(cardSlugs).size);
      assert.ok(cardSlugs.includes("armour_formula_and_before_resistances"));
      assert.ok(Array.isArray(batch.payload.cookbookEntries));
      const cookbookSlugs = batch.payload.cookbookEntries
        .filter((e): e is Record<string, unknown> => isRecord(e))
        .map((e) => String(e.slug));
      assert.equal(cookbookSlugs.length, new Set(cookbookSlugs).size);
      assert.ok(cookbookSlugs.includes("glacial-bolt-crystal-overlap-500ms"));

      // 4. All-zero-hit batch surfaces activeEnginePatch + missedQueries.
      const allMiss = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["qzxv_missing_alpha", "qzxv_missing_beta"],
      });
      assert.equal(allMiss.isError, false);
      assert.equal(allMiss.payload.activeEnginePatch, "0.5");
      assert.equal(allMiss.payload.hitQueryCount, 0);
      assert.equal(allMiss.payload.missQueryCount, 2);
      assert.deepEqual(allMiss.payload.missedQueries, ["qzxv_missing_alpha", "qzxv_missing_beta"]);

      // 5. Validation errors: missing both, both provided, verify with queries, empty/blank/>10, cookie leak.
      const missingBoth = await callModernTool(server, "token-alice", "poe2_ground", {});
      assert.equal(missingBoth.isError, true);
      assert.ok(isRecord(missingBoth.payload.error));
      assert.equal(missingBoth.payload.error.code, "POE2-INVALID-ARGS");

      const bothProvided = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "armour",
        queries: ["spirit"],
      });
      assert.equal(bothProvided.isError, true);
      assert.ok(isRecord(bothProvided.payload.error));
      assert.equal(bothProvided.payload.error.code, "POE2-INVALID-ARGS");

      const verifyOnBatch = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour"],
        verify: true,
      });
      assert.equal(verifyOnBatch.isError, true);
      assert.ok(isRecord(verifyOnBatch.payload.error));
      assert.equal(verifyOnBatch.payload.error.code, "POE2-INVALID-ARGS");

      const blankQuery = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "   ",
      });
      assert.equal(blankQuery.isError, true);
      assert.ok(isRecord(blankQuery.payload.error));
      assert.equal(blankQuery.payload.error.code, "POE2-INVALID-ARGS");

      const blankInBatch = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour", "   "],
      });
      assert.equal(blankInBatch.isError, true);
      assert.ok(isRecord(blankInBatch.payload.error));
      assert.equal(blankInBatch.payload.error.code, "POE2-INVALID-ARGS");

      const emptyArray = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: [],
      });
      assert.equal(emptyArray.isError, true);

      const emptyStringInArray = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: [""],
      });
      assert.equal(emptyStringInArray.isError, true);

      const overMax = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: Array.from({ length: MAX_GROUND_BATCH_QUERIES + 1 }, (_, i) => `topic_${i}`),
      });
      assert.equal(overMax.isError, true);

      const secretInBatch = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour", "POESESSID=deadbeef1234"],
      });
      assert.equal(secretInBatch.isError, true);
      assert.ok(isRecord(secretInBatch.payload.error));
      assert.equal(secretInBatch.payload.error.code, "POE2-COOKIE-REJECTED");
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("retains every hitting query's primary match under moderate 12000B budget without starving later queries", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-fair-budget-"));
    const dataDir = path.join(tmpRoot, "data");
    const mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );

    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir, engineDir: mockEngineDir, maxResponseBytes: 24_000 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const res = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour", "spirit", "block", "deflection", "glacial bolt", "qzxv_missing_xyz"],
        limit: 5,
      });
      assert.equal(res.isError, false);
      assert.equal(res.payload.ok, true);
      assert.equal(res.payload.batch, true);
      assert.equal(res.payload.activeEnginePatch, "0.5");
      assert.equal(res.payload.truncated, true);
      assert.ok(Buffer.byteLength(JSON.stringify(res.payload), "utf8") <= 12_000);
      assertBatchReferentialIntegrity(res.payload, "24000B-dual");

      assert.ok(Array.isArray(res.payload.cards));
      assert.ok(Array.isArray(res.payload.cookbookEntries));
      assert.ok(Array.isArray(res.payload.results));

      const retainedCards = new Set(
        res.payload.cards
          .filter((c): c is Record<string, unknown> => isRecord(c))
          .map((c) => String(c.slug)),
      );
      const retainedCookbook = new Set(
        res.payload.cookbookEntries
          .filter((e): e is Record<string, unknown> => isRecord(e))
          .map((e) => String(e.slug)),
      );

      // Every hitting query — including later terms (block, deflection, glacial bolt) — retains its rank-0 match.
      for (const rawItem of res.payload.results) {
        if (!isRecord(rawItem) || rawItem.hit !== true) {
          continue;
        }
        const q = String(rawItem.query);
        const cardSlugs = Array.isArray(rawItem.cardSlugs)
          ? rawItem.cardSlugs.filter((s): s is string => typeof s === "string")
          : [];
        const cookbookSlugs = Array.isArray(rawItem.cookbookSlugs)
          ? rawItem.cookbookSlugs.filter((s): s is string => typeof s === "string")
          : [];
        const topCard = cardSlugs[0];
        const topCookbook = cookbookSlugs[0];
        const keptTopCard = topCard !== undefined && retainedCards.has(topCard);
        const keptTopCookbook = topCookbook !== undefined && retainedCookbook.has(topCookbook);
        assert.ok(
          keptTopCard || keptTopCookbook,
          `Expected query '${q}' to keep its primary card/cookbook match under 12000B budget`,
        );
      }
      assert.ok(retainedCookbook.has("glacial-bolt-crystal-overlap-500ms"));
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves activeEnginePatch and missedQueries under extreme 1024B budget and security fallback", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-extreme-budget-"));
    const dataDir = path.join(tmpRoot, "data");
    const mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );

    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir, engineDir: mockEngineDir, maxResponseBytes: 2_048 },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const tight = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["armour", "spirit", "block", "deflection", "glacial bolt", "qzxv_missing_xyz"],
        limit: 5,
      });
      assert.equal(tight.isError, false);
      assert.equal(tight.payload.ok, true);
      assert.equal(tight.payload.batch, true);
      assert.equal(tight.payload.activeEnginePatch, "0.5");
      assert.equal(tight.payload.truncated, true);
      assert.equal(tight.payload.hitQueryCount, 5);
      assert.equal(tight.payload.missQueryCount, 1);
      assert.deepEqual(tight.payload.missedQueries, ["qzxv_missing_xyz"]);
      assert.ok(Buffer.byteLength(JSON.stringify(tight.payload), "utf8") <= 1_024);
      assertBatchReferentialIntegrity(tight.payload, "2048B-dual");

      // Direct security.ts hard-truncation fallback also preserves activeEnginePatch and missedQueries.
      const fallbackRes = formatToolSuccess(
        {
          ok: true,
          game: "poe2",
          batch: true,
          activeEnginePatch: "0.5",
          hitQueryCount: 1,
          missQueryCount: 1,
          missedQueries: ["qzxv_missing_xyz"],
          giantBlob: "x".repeat(4_096),
        },
        512,
      );
      const firstBlock = fallbackRes.content[0];
      assert.ok(firstBlock !== undefined && firstBlock.type === "text");
      assert.ok(Buffer.byteLength(firstBlock.text, "utf8") <= 512);
      const parsedFallback: unknown = JSON.parse(firstBlock.text);
      assert.ok(isRecord(parsedFallback));
      assert.equal(parsedFallback.truncated, true);
      assert.equal(parsedFallback.activeEnginePatch, "0.5");
      assert.deepEqual(parsedFallback.missedQueries, ["qzxv_missing_xyz"]);
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("maintains 100% results-to-cards referential integrity across 4096B and 2048B Phase-2 cliff budgets", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-budget-"));
    const mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );

    try {
      for (const budget of [8_192, 4_096] as const) {
        const dataDir = path.join(tmpRoot, `data-${budget}`);
        const config = loadMcpServerConfig(
          {
            host: "127.0.0.1",
            port: 0,
            dataDir,
            engineDir: mockEngineDir,
            maxResponseBytes: budget,
          },
          {},
        );
        const server = await startMcpHttpServer({
          config,
          authenticateRequest: tenantAuthMiddleware,
          workerFactory: (id) => createStatefulTestWorker(id),
        });
        try {
          const res = await callModernTool(server, "token-alice", "poe2_ground", {
            queries: [
              "armour",
              "spirit",
              "block",
              "deflection",
              "glacial bolt",
              "qzxv_missing_xyz",
            ],
            limit: 5,
          });
          assert.equal(res.isError, false);
          assert.equal(res.payload.ok, true);
          assert.equal(res.payload.batch, true);
          assert.equal(res.payload.activeEnginePatch, "0.5");
          assert.equal(res.payload.truncated, true);
          assert.equal(res.payload.hitQueryCount, 5);
          assert.equal(res.payload.missQueryCount, 1);
          assert.deepEqual(res.payload.missedQueries, ["qzxv_missing_xyz"]);
          assert.ok(Array.isArray(res.payload.results) && res.payload.results.length === 6);
          assert.ok(Buffer.byteLength(JSON.stringify(res.payload), "utf8") <= budget / 2);
          assertBatchReferentialIntegrity(res.payload, `${budget}B-dual`);

          const omittedQueries = res.payload.results.filter(
            (r): r is Record<string, unknown> =>
              isRecord(r) &&
              r.hit === true &&
              ((typeof r.omittedCardCount === "number" && r.omittedCardCount > 0) ||
                (typeof r.omittedCookbookCount === "number" && r.omittedCookbookCount > 0)),
          );
          assert.ok(
            omittedQueries.length >= 1,
            `Expected at least one hitting query to report omitted count at ${budget}B`,
          );
        } finally {
          await server.close();
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps MCP instructions, compact rules, and guides synced on batch queries and enginePatch stop-loss", () => {
    assert.ok(MCP_SERVER_INSTRUCTIONS.includes("queries"));
    assert.ok(MCP_SERVER_INSTRUCTIONS.includes("enginePatch"));
    assert.ok(MCP_SERVER_INSTRUCTIONS.includes("[PoB2未模拟]"));
    assert.ok(MCP_COMPACT_AGENT_RULES.includes("poe2_ground(queries)"));
    assert.ok(MCP_COMPACT_AGENT_RULES.includes("enginePatch"));

    const coreGuide = getMcpGuideContent("core");
    assert.ok(coreGuide.includes("poe2_ground({ queries: [...] })"));
    assert.ok(coreGuide.includes("enginePatch"));

    const mechGuide = getMcpGuideContent("mechanics");
    assert.ok(mechGuide.includes("queries: [...]"));
    assert.ok(mechGuide.includes("enginePatch"));
  });
});
