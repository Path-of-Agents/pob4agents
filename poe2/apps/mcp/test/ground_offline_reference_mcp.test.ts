// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { isRecord } from "@pob4agents/core";
import { loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import {
  callModernTool,
  createStatefulTestWorker,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function assertFullBatchIntegrity(payload: Record<string, unknown>, label: string): void {
  assert.ok(Array.isArray(payload.cards), `${label}: expected cards array`);
  assert.ok(Array.isArray(payload.cookbookEntries), `${label}: expected cookbookEntries array`);
  assert.ok(Array.isArray(payload.referenceEntries), `${label}: expected referenceEntries array`);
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
  const deliveredRefs = new Set(
    payload.referenceEntries
      .filter((e): e is Record<string, unknown> => isRecord(e))
      .map((e) => String(e.slug).toLowerCase()),
  );

  assert.equal(payload.count, payload.cards.length, `${label}: count mismatch`);
  assert.equal(
    payload.cookbookCount,
    payload.cookbookEntries.length,
    `${label}: cookbookCount mismatch`,
  );
  assert.equal(
    payload.referenceCount,
    payload.referenceEntries.length,
    `${label}: referenceCount mismatch`,
  );

  for (const rawItem of payload.results) {
    assert.ok(isRecord(rawItem), `${label}: expected result object`);
    const q = String(rawItem.query);
    const cardSlugs = Array.isArray(rawItem.cardSlugs)
      ? rawItem.cardSlugs.filter((s): s is string => typeof s === "string")
      : [];
    const cookbookSlugs = Array.isArray(rawItem.cookbookSlugs)
      ? rawItem.cookbookSlugs.filter((s): s is string => typeof s === "string")
      : [];
    const referenceSlugs = Array.isArray(rawItem.referenceSlugs)
      ? rawItem.referenceSlugs.filter((s): s is string => typeof s === "string")
      : [];
    assert.equal(rawItem.cardCount, cardSlugs.length, `${label} (${q}): cardCount mismatch`);
    assert.equal(
      rawItem.cookbookCount,
      cookbookSlugs.length,
      `${label} (${q}): cookbookCount mismatch`,
    );
    assert.equal(
      rawItem.referenceCount,
      referenceSlugs.length,
      `${label} (${q}): referenceCount mismatch`,
    );
    for (const slug of cardSlugs) {
      assert.ok(deliveredCards.has(slug.toLowerCase()), `${label} (${q}): missing card '${slug}'`);
    }
    for (const slug of cookbookSlugs) {
      assert.ok(
        deliveredCookbook.has(slug.toLowerCase()),
        `${label} (${q}): missing cookbook '${slug}'`,
      );
    }
    for (const slug of referenceSlugs) {
      assert.ok(deliveredRefs.has(slug.toLowerCase()), `${label} (${q}): missing ref '${slug}'`);
    }
    if (
      rawItem.hit === true &&
      cardSlugs.length === 0 &&
      cookbookSlugs.length === 0 &&
      referenceSlugs.length === 0
    ) {
      const omittedTotal =
        (typeof rawItem.omittedCardCount === "number" ? rawItem.omittedCardCount : 0) +
        (typeof rawItem.omittedCookbookCount === "number" ? rawItem.omittedCookbookCount : 0) +
        (typeof rawItem.omittedReferenceCount === "number" ? rawItem.omittedReferenceCount : 0);
      assert.ok(
        omittedTotal > 0,
        `${label} (${q}): trimmed hit with 0 delivered items must expose omitted count`,
      );
    }
  }
}

describe("@pob4agents/pob2-mcp poe2_ground offline 1.0 reference cards & budget priority", () => {
  it("returns full 1.0 reference cards under explicit 48 KiB dual-track budget, sheds references when tight, and keeps armour cards under production 24,000B default", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-ref-"));
    const mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "1_0"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "1_0", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );

    const wideBudgetServer = await startMcpHttpServer({
      config: loadMcpServerConfig(
        {
          host: "127.0.0.1",
          port: 0,
          dataDir: path.join(tmpRoot, "data-wide"),
          engineDir: mockEngineDir,
          // Explicit wide dual-track budget (48 KiB total -> 24 KiB per track) for full-batch assertion.
          maxResponseBytes: 49_152,
        },
        {},
      ),
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      // 1. Single query surfaces 1.0 reference entries cleanly within explicit 24 KiB single-track budget.
      const single = await callModernTool(wideBudgetServer, "token-alice", "poe2_ground", {
        query: "Open Weakness",
      });
      assert.equal(single.isError, false);
      assert.equal(single.payload.ok, true);
      assert.ok(Array.isArray(single.payload.referenceEntries));
      const singleRefSlugs = single.payload.referenceEntries
        .filter((e): e is Record<string, unknown> => isRecord(e))
        .map((e) => String(e.slug));
      assert.equal(singleRefSlugs[0], "kw_weaknesses");
      assert.ok(singleRefSlugs.includes("asc_predatory_instinct"));

      // 2. Batch query under explicit 48 KiB dual-track (24 KiB/track) returns cards, cookbookEntries, and referenceEntries together.
      const batch = await callModernTool(wideBudgetServer, "token-alice", "poe2_ground", {
        queries: [
          "armour",
          "glacial bolt",
          "Open Weakness",
          "Mageblood",
          "Reverie",
          "Decay",
          "Embrace the Night",
          "qzxv_missing_ref",
        ],
        limit: 1,
      });
      assert.equal(batch.isError, false);
      assert.equal(batch.payload.ok, true);
      assert.equal(batch.payload.hitQueryCount, 7);
      assert.equal(batch.payload.missQueryCount, 1);
      const batchBytes = Buffer.byteLength(JSON.stringify(batch.payload), "utf8");
      assert.ok(batchBytes <= 24_576, `Expected <= 24576B, got ${batchBytes}B`);
      assertFullBatchIntegrity(batch.payload, "24KB");
      assert.ok(Number(batch.payload.count) >= 1);
      assert.ok(Number(batch.payload.cookbookCount) >= 1);
      assert.ok(
        Number(batch.payload.referenceCount) >= 5,
        `Expected >= 5 reference entries under 24KB budget, got ref=${String(batch.payload.referenceCount)} cards=${String(batch.payload.count)} cb=${String(batch.payload.cookbookCount)} bytes=${batchBytes}`,
      );
      const batchRefSlugs = Array.isArray(batch.payload.referenceEntries)
        ? batch.payload.referenceEntries
            .filter((e): e is Record<string, unknown> => isRecord(e))
            .map((e) => String(e.slug))
        : [];
      for (const expectedSlug of [
        "kw_weaknesses",
        "unq_mageblood",
        "unq_reverie",
        "kw_decay",
        "kw_embrace_the_night",
      ]) {
        assert.ok(
          batchRefSlugs.includes(expectedSlug),
          `Expected 24KB batch to retain primary reference '${expectedSlug}'`,
        );
      }
    } finally {
      await wideBudgetServer.close();
    }

    // 3. Tight 16,000B dual-track budget (8,000B per track) sheds referenceEntries before touching verified cards/cookbookEntries.
    const tightServer = await startMcpHttpServer({
      config: loadMcpServerConfig(
        {
          host: "127.0.0.1",
          port: 0,
          dataDir: path.join(tmpRoot, "data-tight"),
          engineDir: mockEngineDir,
          maxResponseBytes: 16_000,
        },
        {},
      ),
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const tightBatch = await callModernTool(tightServer, "token-alice", "poe2_ground", {
        queries: [
          "armour",
          "spirit",
          "glacial bolt",
          "Open Weakness",
          "Mageblood",
          "Reverie",
          "Master at Arms",
          "qzxv_missing_ref",
        ],
        limit: 5,
      });
      assert.equal(tightBatch.isError, false);
      assert.equal(tightBatch.payload.ok, true);
      assert.equal(tightBatch.payload.truncated, true);
      assert.ok(Buffer.byteLength(JSON.stringify(tightBatch.payload), "utf8") <= 8_000);
      assertFullBatchIntegrity(tightBatch.payload, "8000B");
      assert.ok(Number(tightBatch.payload.count) >= 1, "cards must survive ahead of references");
      assert.ok(
        Number(tightBatch.payload.cookbookCount) >= 1,
        "cookbookEntries must survive ahead of references",
      );

      // Single-query budget trimming sheds referenceEntries first while preserving verified cards.
      const tightSingle = await callModernTool(tightServer, "token-alice", "poe2_ground", {
        query: "Mageblood",
        limit: 5,
      });
      assert.equal(tightSingle.isError, false);
      assert.ok(Buffer.byteLength(JSON.stringify(tightSingle.payload), "utf8") <= 8_000);
      assert.ok(Number(tightSingle.payload.count) >= 1);

      // Default 24,000B config (no maxResponseBytes override) keeps cards on poe2_ground({query:'armour'}).
      const prodDefaultServer = await startMcpHttpServer({
        config: loadMcpServerConfig(
          {
            host: "127.0.0.1",
            port: 0,
            dataDir: path.join(tmpRoot, "data-prod-default"),
            engineDir: mockEngineDir,
          },
          {},
        ),
        authenticateRequest: tenantAuthMiddleware,
        workerFactory: (id) => createStatefulTestWorker(id),
      });
      try {
        const armourRes = await callModernTool(prodDefaultServer, "token-alice", "poe2_ground", {
          query: "armour",
        });
        assert.equal(armourRes.isError, false);
        assert.ok(Array.isArray(armourRes.payload.cards) && armourRes.payload.cards.length >= 1);
        assert.equal(armourRes.payload.count, armourRes.payload.cards.length);
        assert.ok(Buffer.byteLength(JSON.stringify(armourRes.payload), "utf8") <= 12_000);
      } finally {
        await prodDefaultServer.close();
      }
    } finally {
      await tightServer.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
  it("reads the operator-installed exact-name pack in single and batch MCP calls", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-pack-"));
    const runtimeDir = path.join(root, "runtime");
    fs.mkdirSync(runtimeDir);
    fs.writeFileSync(
      path.join(runtimeDir, "ground-reference-pack.json.gz"),
      gzipSync(
        JSON.stringify({
          schemaVersion: 1,
          patch: "1.0.0",
          engineRef: "a".repeat(40),
          entries: [
            {
              kind: "skill",
              slug: "pack_fixture",
              name: "Kalguuran Standard",
              nameZh: "卡爾葛之律",
              entityId: "CulturalBannerKalguurPlayer",
              coverage: "reference",
              source: "poe2db_1_0",
              sourcePatch: "1.0",
              sourceUrl: "https://poe2db.tw/tw/Kalguuran_Standard",
              summary: "Reference fixture; no simulation claim.",
            },
          ],
        }),
      ),
    );
    const server = await startMcpHttpServer({
      config: loadMcpServerConfig(
        {
          host: "127.0.0.1",
          port: 0,
          runtimeDir,
          dataDir: path.join(root, "mcp"),
          engineDir: path.join(root, "engine"),
        },
        {},
      ),
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });
    try {
      const single = await callModernTool(server, "token-alice", "poe2_ground", {
        query: "卡爾葛之律",
      });
      assert.equal(single.isError, false);
      assert.ok(Array.isArray(single.payload.referenceEntries));
      const row = single.payload.referenceEntries.find(
        (e) => isRecord(e) && e.entityId === "CulturalBannerKalguurPlayer",
      );
      assert.ok(isRecord(row));
      assert.equal(row.coverage, "reference");
      const batch = await callModernTool(server, "token-alice", "poe2_ground", {
        queries: ["卡爾葛之律", "Kalguuran Standard"],
      });
      assert.equal(batch.isError, false);
      assert.equal(batch.payload.hitQueryCount, 2);
      assertFullBatchIntegrity(batch.payload, "optional pack");
    } finally {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
