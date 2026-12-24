// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { DEFAULT_MCP_MAX_RESPONSE_BYTES } from "../src/config.js";
import {
  formatToolSuccess,
  loadMcpServerConfig,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import { computeDualTrackSingleBudget, measureDualTrackResultBytes } from "../src/security.js";
import {
  boundSingleInspectView,
  projectMultiViewInspectForMcp,
} from "../src/tools/inspect_multi_projection.js";
import {
  buildTestXml,
  createStatefulTestWorker,
  DOOM_BOW_TEXT,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

async function callDualTrackRpc(
  server: RunningMcpHttpServer,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  readonly isError: boolean;
  readonly structured: Record<string, unknown>;
  readonly combinedBytes: number;
}> {
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: MODERN_META },
    }),
  });
  assert.equal(res.status, 200);
  const rpc: unknown = JSON.parse(await res.text());
  assert.ok(isRecord(rpc) && isRecord(rpc.result));
  const result = rpc.result;
  assert.ok(
    Array.isArray(result.content) && result.content.length > 0 && isRecord(result.content[0]),
  );
  const text = String(result.content[0].text);
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed));
  assert.ok(isRecord(result.structuredContent) && !Array.isArray(result.structuredContent));
  assert.deepEqual(result.structuredContent, parsed);
  const combinedBytes =
    Buffer.byteLength(text, "utf8") +
    Buffer.byteLength(JSON.stringify(result.structuredContent), "utf8");
  return {
    isError: result.isError === true,
    structured: result.structuredContent,
    combinedBytes,
  };
}

function buildHeavyThreeViewRawMap(): Map<
  "items" | "skills" | "tree",
  Readonly<Record<string, unknown>>
> {
  return new Map([
    [
      "items",
      {
        ok: true,
        activeItemSetId: 1,
        itemSets: [{ id: 1, title: "Main Gear", active: true }],
        slots: Array.from({ length: 40 }, (_, i) => ({
          name: i < 9 ? `Weapon ${i + 1}` : `Jewel ${i}`,
          selItemId: i + 1,
          shown: true,
        })),
        items: Array.from({ length: 40 }, (_, i) => ({
          id: i + 1,
          slot: i < 9 ? `Weapon ${i + 1}` : `Jewel ${i}`,
          name: `Heavy Item #${i + 1}`,
          baseName: "Gemini Bow",
          rarity: "RARE",
          raw: `Rarity: RARE\nHeavy Item #${i + 1}\n${"+65 to Maximum Life\n".repeat(30)}`,
          explicitMods: Array.from({ length: 8 }, (_, m) => `+${10 + m}% increased Damage #${i}`),
        })),
      },
    ],
    [
      "skills",
      {
        ok: true,
        mainSocketGroup: 1,
        activeSkillSetId: 1,
        skillSets: [{ id: 1, title: "Clear", active: true }],
        activeSkillDetails: Array.from({ length: 20 }, (_, i) => ({
          groupIndex: i + 1,
          gemIndex: 1,
          isMainGroup: i === 0,
          name: `Active Skill #${i + 1}`,
          level: 20,
          gemQuality: 20,
          description: "Detailed skill description text ".repeat(12),
          inherentQualityStats: [
            {
              stat: `stat_${i}`,
              label: `+1% increased Effect per quality for skill #${i + 1}`,
              valuePerQuality: 1,
              totalAtGemQuality: 20,
              source: "skill_inherent_quality",
            },
          ],
          gemlingAltQualityStats: [],
        })),
        groups: Array.from({ length: 40 }, (_, i) => ({
          index: i + 1,
          label: `Socket Group #${i + 1}`,
          enabled: true,
          gems: Array.from({ length: 5 }, (_, g) => ({
            name: `Gem ${i + 1}-${g + 1}`,
            level: 20,
            quality: 20,
            enabled: true,
            support: g > 0,
            verbose: "v".repeat(120),
          })),
        })),
      },
    ],
    [
      "tree",
      {
        ok: true,
        allocatedCount: 110,
        allocatedNodes: Array.from({ length: 110 }, (_, i) => 10_000 + i),
        ascendancyNotables: Array.from({ length: 15 }, (_, i) => ({
          nodeId: 200 + i,
          name: `Ascendancy Notable #${i + 1}`,
          stats: Array.from(
            { length: 4 },
            (_, s) => `Ascendancy stat line #${i + 1}-${s + 1}: +15% increased Elemental Damage`,
          ),
        })),
        keystones: Array.from({ length: 10 }, (_, i) => ({
          nodeId: 400 + i,
          name: `Keystone #${i + 1}`,
          stats: Array.from(
            { length: 3 },
            (_, s) => `Keystone rule #${i + 1}-${s + 1}: Converts defensive pool mechanics`,
          ),
        })),
        specs: Array.from({ length: 6 }, (_, i) => ({
          index: i + 1,
          title: `Tree Spec #${i + 1}`,
          points: 110,
        })),
        overrides: { raw: "o".repeat(600) },
        weaponSetState: { raw: "w".repeat(600) },
      },
    ],
  ]);
}

describe("Default 24,000B budget resilience for poe2_ground, diagnose, and multi-view inspect", () => {
  it("preserves fact cards and consistent omission counts on poe2_ground under default 24,000B config (CN and zh-TW)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-default-24k-"));
    // Deliberately omit maxResponseBytes so server runs with production default 24,000B.
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    assert.equal(config.maxResponseBytes, DEFAULT_MCP_MAX_RESPONSE_BYTES);

    const hugeNotesXml = buildTestXml({
      level: 94,
      className: "Witch",
      ascendClassName: "Infernalist",
      classId: 1,
      weaponText: DOOM_BOW_TEXT,
      notes: "Act 1-6 detailed progression notes and boss mechanics guide. ".repeat(600),
    });

    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          redTextItems: [
            {
              slot: "Body Armour",
              itemName: "Temporalis",
              rarity: "UNIQUE",
              inWeaponSetActive: true,
              line: "Skills have -3.2 seconds to Cooldown",
            },
          ],
        }),
    });

    try {
      // 1. poe2_ground({ query: "armour" }) under default 24,000B must retain fact cards (never outer-fallback wiped).
      for (const langArgs of [{}, { lang: "zh-TW" }] as const) {
        const res = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
          query: "armour",
          ...langArgs,
        });
        assert.equal(res.isError, false);
        assert.ok(
          res.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES,
          `Combined bytes ${res.combinedBytes} exceeded default ${DEFAULT_MCP_MAX_RESPONSE_BYTES}`,
        );
        assert.ok(
          Array.isArray(res.structured.cards) && res.structured.cards.length >= 1,
          `Expected >= 1 card under default 24,000B (${JSON.stringify(langArgs)})`,
        );
        assert.equal(res.structured.count, res.structured.cards.length);
        assert.ok(Array.isArray(res.structured.cookbookEntries));
        assert.equal(res.structured.cookbookCount, res.structured.cookbookEntries.length);
        assert.ok(Array.isArray(res.structured.referenceEntries));
        assert.equal(res.structured.referenceCount, res.structured.referenceEntries.length);
        if (res.structured.truncated === true) {
          const omittedSum =
            (typeof res.structured.cardsOmitted === "number" ? res.structured.cardsOmitted : 0) +
            (typeof res.structured.cookbookEntriesOmitted === "number"
              ? res.structured.cookbookEntriesOmitted
              : 0) +
            (typeof res.structured.referenceEntriesOmitted === "number"
              ? res.structured.referenceEntriesOmitted
              : 0);
          assert.ok(omittedSum > 0, "Truncated single ground lookup must report omitted count");
        }
        if ("lang" in langArgs) {
          assert.equal(res.structured.termGlossary, undefined);
        }
      }

      // 2. Default 24,000B poe2_diagnose_build + poe2_inspect_build(views:['notes','summary']) with 35KB notes.
      const imp = await callDualTrackRpc(server, "token-alice", "poe2_import_build", {
        source: hugeNotesXml,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.structured.build_id ?? "");

      const diag = await callDualTrackRpc(server, "token-alice", "poe2_diagnose_build", {
        build_id: buildId,
      });
      assert.equal(diag.isError, false);
      assert.ok(diag.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
      assert.equal(diag.structured.truncated, undefined);
      assert.ok(isRecord(diag.structured.summary));
      assert.ok(isRecord(diag.structured.redTextGate));

      // Single-view huge notes stays bounded without triggering outer fallback wipe.
      const notesOnly = await callDualTrackRpc(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        view: "notes",
      });
      assert.equal(notesOnly.isError, false);
      assert.ok(notesOnly.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
      assert.equal(notesOnly.structured.truncated, undefined);
      assert.equal(notesOnly.structured.notesTruncated, true);
      assert.equal(typeof notesOnly.structured.text, "string");

      // Multi-view ['notes', 'summary'] with 35KB notes keeps BOTH summary and bounded notes cleanly!
      const notesAndSummary = await callDualTrackRpc(server, "token-alice", "poe2_inspect_build", {
        build_id: buildId,
        views: ["notes", "summary"],
      });
      assert.equal(notesAndSummary.isError, false);
      assert.ok(notesAndSummary.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
      assert.equal(notesAndSummary.structured.truncated, undefined);
      assert.ok(isRecord(notesAndSummary.structured.results));
      assert.ok(isRecord(notesAndSummary.structured.results.summary));
      assert.ok(isRecord(notesAndSummary.structured.results.notes));
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never drops multi-view results on heavy 3-view payloads across 24,000B, 4,000B, 1,024B, and 512B budgets", () => {
    const rawByView = buildHeavyThreeViewRawMap();

    for (const totalBudget of [DEFAULT_MCP_MAX_RESPONSE_BYTES, 4_000, 1_024, 512] as const) {
      const singleBudget = computeDualTrackSingleBudget(totalBudget);
      const projected = projectMultiViewInspectForMcp(
        "bld_heavy_three",
        ["items", "skills", "tree"],
        rawByView,
        singleBudget,
      );
      const singleBytes = Buffer.byteLength(JSON.stringify(projected), "utf8");
      assert.ok(
        singleBytes <= singleBudget,
        `Multi-view projection (${singleBytes}B) exceeded singleBudget ${singleBudget}B (total ${totalBudget}B)`,
      );

      const formatted = formatToolSuccess(projected, totalBudget, { lang: "zh-CN" });
      assert.ok(measureDualTrackResultBytes(formatted) <= totalBudget);
      assert.ok(isRecord(formatted.structuredContent));
      assert.equal(
        formatted.structuredContent.truncated,
        undefined,
        `Outer fallback must not wipe results at totalBudget=${totalBudget}`,
      );
      assert.ok(isRecord(formatted.structuredContent.results));
      assert.deepEqual(formatted.structuredContent.views, ["items", "skills", "tree"]);

      const retainedCount = Object.keys(formatted.structuredContent.results).length;
      const omitted = Array.isArray(formatted.structuredContent.viewsOmitted)
        ? formatted.structuredContent.viewsOmitted
        : [];
      assert.equal(
        retainedCount + omitted.length,
        3,
        `Retained (${retainedCount}) + omitted (${omitted.length}) must account for all 3 views`,
      );
      if (totalBudget >= 4_000) {
        assert.ok(
          retainedCount >= 1,
          `Expected >= 1 retained view in results at totalBudget=${totalBudget}`,
        );
      }
      for (const entry of omitted) {
        assert.ok(isRecord(entry));
        assert.equal(typeof entry.view, "string");
        assert.ok(
          entry.reason === "exceeded_shared_budget" || entry.reason === "budget",
          `Unexpected omission reason: ${String(entry.reason)}`,
        );
      }
    }

    // Large unprojected notes view paired with compact summary view under tight 1,200B dual-track budget.
    const notesAndSummaryMap = new Map<"notes" | "summary", Readonly<Record<string, unknown>>>([
      [
        "notes",
        {
          ok: true,
          hasNotes: true,
          lineCount: 500,
          rawLength: 32_000,
          preview: "Preview line ".repeat(60),
          text: "Oversized build note line ".repeat(1_200),
        },
      ],
      [
        "summary",
        {
          ok: true,
          primaryDps: 1_250_000,
          totalEhp: 54_000,
          life: 2_800,
        },
      ],
    ]);
    const tightProjected = projectMultiViewInspectForMcp(
      "bld_notes_summary",
      ["notes", "summary"],
      notesAndSummaryMap,
      600,
    );
    const tightFormatted = formatToolSuccess(tightProjected, 1_200);
    assert.ok(measureDualTrackResultBytes(tightFormatted) <= 1_200);
    assert.ok(isRecord(tightFormatted.structuredContent));
    assert.equal(tightFormatted.structuredContent.truncated, undefined);
    assert.ok(isRecord(tightFormatted.structuredContent.results));
    assert.ok(
      isRecord(tightFormatted.structuredContent.results.summary),
      "Compact summary view must survive alongside oversized notes",
    );

    // Direct single-view bound check on huge notes keeps valid bounded payload.
    const singleNotes = boundSingleInspectView(
      "notes",
      {
        ok: true,
        text: "Huge build guide ".repeat(2_000),
        preview: "Preview ".repeat(100),
      },
      1_000,
    );
    assert.ok(Buffer.byteLength(JSON.stringify(singleNotes), "utf8") <= 1_000);
    assert.equal(singleNotes.notesTruncated, true);
  });
});
