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

    // Direct single-view bound check on synthetic oversized summary string keeps valid bounded payload.
    const syntheticDrivePath = ["C", ":/a"].join("");
    const singleSummary = boundSingleInspectView(
      "summary",
      {
        ok: true,
        build_id: "bld_big_summary",
        view: "summary",
        primaryDps: 987_654,
        totalEhp: 42_000,
        hugeNarrative: `${syntheticDrivePath} `.repeat(16_000),
      },
      4_000,
    );
    assert.ok(Buffer.byteLength(JSON.stringify(singleSummary), "utf8") <= 4_000);
    assert.equal(singleSummary.fieldsTruncated, true);
    assert.equal(singleSummary.primaryDps, 987_654);
    const formattedSummary = formatToolSuccess(singleSummary, 8_000);
    assert.ok(measureDualTrackResultBytes(formattedSummary) <= 8_000);
    assert.ok(isRecord(formattedSummary.structuredContent));
    assert.equal(formattedSummary.structuredContent.truncated, undefined);
  });

  it("pre-sanitizes notes before budget projection so short-path redaction expansion never overflows default 24,000B", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-redact-expand-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    assert.equal(config.maxResponseBytes, DEFAULT_MCP_MAX_RESPONSE_BYTES);

    const syntheticDrivePath = ["C", ":/a"].join("");
    const pathHeavyNotesXml = buildTestXml({
      level: 92,
      className: "Witch",
      ascendClassName: "Infernalist",
      classId: 1,
      weaponText: DOOM_BOW_TEXT,
      notes: `${syntheticDrivePath} `.repeat(4_000),
    });

    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    try {
      const imp = await callDualTrackRpc(server, "token-alice", "poe2_import_build", {
        source: pathHeavyNotesXml,
      });
      assert.equal(imp.isError, false);
      const buildId = String(imp.structured.build_id ?? "");

      for (const lang of ["en", "zh-CN"] as const) {
        const single = await callDualTrackRpc(server, "token-alice", "poe2_inspect_build", {
          build_id: buildId,
          view: "notes",
          lang,
        });
        assert.equal(single.isError, false);
        assert.ok(single.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
        assert.equal(single.structured.truncated, undefined);
        assert.equal(single.structured.notesTruncated, true);
        assert.equal(typeof single.structured.text, "string");
        assert.ok(String(single.structured.text).includes("<redacted-path>"));
        assert.equal(String(single.structured.text).includes(syntheticDrivePath), false);

        const multi = await callDualTrackRpc(server, "token-alice", "poe2_inspect_build", {
          build_id: buildId,
          views: ["notes", "summary"],
          lang,
        });
        assert.equal(multi.isError, false);
        assert.ok(multi.combinedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
        assert.equal(multi.structured.truncated, undefined);
        assert.ok(isRecord(multi.structured.results));
        assert.ok(isRecord(multi.structured.results.summary));
        assert.ok(isRecord(multi.structured.results.notes));
        assert.equal(typeof multi.structured.results.notes.text, "string");
        assert.ok(String(multi.structured.results.notes.text).includes("<redacted-path>"));
        assert.equal(
          String(multi.structured.results.notes.text).includes(syntheticDrivePath),
          false,
        );
      }
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accumulates *Omitted counts accurately across multi-pass trims and pre-trimmed inspect_projection payloads", () => {
    // 1. Tree specs trimmed across minKeep=1 then minKeep=0 down to empty must report 6 omitted (not 1).
    const treeBound = boundSingleInspectView(
      "tree",
      {
        ok: true,
        allocatedCount: 90,
        specs: Array.from({ length: 6 }, (_, i) => ({
          index: i + 1,
          title: `Detailed Passive Tree Spec #${i + 1} ${"padding ".repeat(20)}`,
          points: 90,
        })),
        ascendancyNotables: Array.from({ length: 4 }, (_, i) => ({
          nodeId: 100 + i,
          name: `Notable #${i + 1}`,
          stats: ["+20% increased Damage with spells and attacks"],
        })),
      },
      200,
    );
    assert.ok(Array.isArray(treeBound.specs));
    assert.equal(treeBound.specs.length, 0);
    assert.equal(treeBound.specsOmitted, 6);

    // 2. Skills activeSkillDetails (5) + groups (12) trimmed to empty must preserve original totals.
    const skillsBound = boundSingleInspectView(
      "skills",
      {
        ok: true,
        mainSocketGroup: 1,
        activeSkillDetails: Array.from({ length: 5 }, (_, i) => ({
          groupIndex: i + 1,
          gemIndex: 1,
          isMainGroup: i === 0,
          name: `Active Skill Detail #${i + 1}`,
          description: "Long skill description payload ".repeat(10),
        })),
        groups: Array.from({ length: 12 }, (_, i) => ({
          index: i + 1,
          label: `Socket Group #${i + 1} ${"label-padding ".repeat(12)}`,
          enabled: true,
          gems: Array.from({ length: 4 }, (_, g) => ({
            name: `Gem ${i + 1}-${g + 1}`,
            level: 20,
            quality: 20,
            enabled: true,
          })),
        })),
      },
      220,
    );
    assert.ok(Array.isArray(skillsBound.activeSkillDetails));
    assert.ok(Array.isArray(skillsBound.groups));
    assert.equal(skillsBound.activeSkillDetails.length, 0);
    assert.equal(skillsBound.activeSkillDetailsOmitted, 5);
    assert.equal(skillsBound.groups.length, 0);
    assert.equal(skillsBound.groupsOmitted, 12);
    assert.equal(skillsBound.groupsTotal, 12);

    // 3. ItemSets trimmed across minKeep=1 then minKeep=0 must report all 4 omitted when emptied.
    const itemSetsBound = boundSingleInspectView(
      "items",
      {
        ok: true,
        activeItemSetId: 1,
        itemSets: Array.from({ length: 4 }, (_, i) => ({
          id: i + 1,
          title: `Item Set Configuration #${i + 1} ${"descriptor ".repeat(18)}`,
          active: i === 0,
        })),
        items: Array.from({ length: 5 }, (_, i) => ({
          id: i + 1,
          slot: `Weapon ${i + 1}`,
          name: `Bow #${i + 1}`,
          baseName: "Gemini Bow",
        })),
      },
      180,
    );
    assert.ok(Array.isArray(itemSetsBound.itemSets));
    assert.equal(itemSetsBound.itemSets.length, 0);
    assert.equal(itemSetsBound.itemSetsOmitted, 4);
    assert.ok(Array.isArray(itemSetsBound.items));
    assert.equal(itemSetsBound.items.length + Number(itemSetsBound.itemsOmitted ?? 0), 5);

    // 4. Pre-trimmed inspect_projection output entering boundSingleInspectView accumulates prior *Omitted.
    const preTrimmedSkills = boundSingleInspectView(
      "skills",
      {
        ok: true,
        mainSocketGroup: 1,
        groupsTotal: 12,
        groupsOmitted: 10,
        groups: [
          { index: 1, label: "Main Group One With Long Label", enabled: true },
          { index: 2, label: "Aux Group Two With Long Label", enabled: true },
        ],
        activeSkillDetailsOmitted: 4,
        activeSkillDetails: [
          { groupIndex: 1, name: "Main Skill With Very Long Name Padding", level: 20 },
        ],
      },
      180,
    );
    assert.ok(Array.isArray(preTrimmedSkills.groups));
    assert.ok(Array.isArray(preTrimmedSkills.activeSkillDetails));
    assert.equal(preTrimmedSkills.groups.length + Number(preTrimmedSkills.groupsOmitted ?? 0), 12);
    assert.equal(
      preTrimmedSkills.activeSkillDetails.length +
        Number(preTrimmedSkills.activeSkillDetailsOmitted ?? 0),
      5,
    );

    const preTrimmedItems = boundSingleInspectView(
      "items",
      {
        ok: true,
        itemsTotal: 27,
        itemsOmitted: 25,
        items: [
          { id: 1, slot: "Weapon 1", name: "Primary Bow Long Name", baseName: "Gemini Bow" },
          { id: 2, slot: "Body Armour", name: "Primary Chest Long Name", baseName: "Plate" },
        ],
        slotsOmitted: 15,
        slots: [
          { name: "Weapon 1", selItemId: 1, shown: true },
          { name: "Body Armour", selItemId: 2, shown: true },
        ],
      },
      180,
    );
    assert.ok(Array.isArray(preTrimmedItems.items));
    assert.ok(Array.isArray(preTrimmedItems.slots));
    assert.equal(preTrimmedItems.items.length + Number(preTrimmedItems.itemsOmitted ?? 0), 27);
    assert.equal(preTrimmedItems.slots.length + Number(preTrimmedItems.slotsOmitted ?? 0), 17);
  });

  it("preserves structured arrays and omitted counts on poe2_ground single & batch across 512/1024/2048/4000B", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-tiny-"));
    const batchTerms = ["armour", "spirit", "glacial bolt", "Open Weakness", "qzxv_missing_xyz"];

    // Capture full baseline counts under wide budget for exact conservation assertions.
    const baselineServer = await startMcpHttpServer({
      config: loadMcpServerConfig(
        {
          host: "127.0.0.1",
          port: 0,
          dataDir: path.join(tmpRoot, "data-base"),
          maxResponseBytes: 65_536,
        },
        {},
      ),
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) => createStatefulTestWorker(id),
    });

    let baseArmourCards = 0;
    let baseArmourCookbook = 0;
    let baseArmourRefs = 0;
    let baseBatchUniqueCards = 0;
    let baseBatchUniqueCookbook = 0;
    let baseBatchUniqueRefs = 0;
    try {
      const baseSingle = await callDualTrackRpc(baselineServer, "token-alice", "poe2_ground", {
        query: "armour",
        lang: "en",
      });
      assert.equal(baseSingle.isError, false);
      baseArmourCards = Array.isArray(baseSingle.structured.cards)
        ? baseSingle.structured.cards.length
        : 0;
      baseArmourCookbook = Array.isArray(baseSingle.structured.cookbookEntries)
        ? baseSingle.structured.cookbookEntries.length
        : 0;
      baseArmourRefs = Array.isArray(baseSingle.structured.referenceEntries)
        ? baseSingle.structured.referenceEntries.length
        : 0;
      assert.ok(baseArmourCards >= 1);

      const baseBatch = await callDualTrackRpc(baselineServer, "token-alice", "poe2_ground", {
        queries: batchTerms,
        limit: 5,
        lang: "en",
      });
      assert.equal(baseBatch.isError, false);
      baseBatchUniqueCards = Number(baseBatch.structured.totalUniqueCards ?? 0);
      baseBatchUniqueCookbook = Number(baseBatch.structured.totalUniqueCookbookEntries ?? 0);
      baseBatchUniqueRefs = Number(baseBatch.structured.totalUniqueReferenceEntries ?? 0);
      assert.ok(baseBatchUniqueCards >= 1);
    } finally {
      await baselineServer.close();
    }

    try {
      for (const budget of [512, 1_024, 2_048, 4_000] as const) {
        const server = await startMcpHttpServer({
          config: loadMcpServerConfig(
            {
              host: "127.0.0.1",
              port: 0,
              dataDir: path.join(tmpRoot, `data-${budget}`),
              maxResponseBytes: budget,
            },
            {},
          ),
          authenticateRequest: tenantAuthMiddleware,
          workerFactory: (id) => createStatefulTestWorker(id),
        });
        try {
          for (const langArgs of [{}, { lang: "en" }] as const) {
            // Single hitting query under tight/minimal budget.
            const single = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
              query: "armour",
              ...langArgs,
            });
            assert.equal(single.isError, false);
            assert.ok(
              single.combinedBytes <= budget,
              `single ${budget}B exceeded: ${single.combinedBytes}B`,
            );
            assert.equal(single.structured.ok, true);
            assert.equal(single.structured.original_bytes, undefined);
            assert.ok(Array.isArray(single.structured.cards));
            assert.ok(Array.isArray(single.structured.cookbookEntries));
            assert.ok(Array.isArray(single.structured.referenceEntries));
            assert.equal(single.structured.count, single.structured.cards.length);
            assert.equal(
              single.structured.cards.length + Number(single.structured.cardsOmitted ?? 0),
              baseArmourCards,
            );
            assert.equal(
              single.structured.cookbookEntries.length +
                Number(single.structured.cookbookEntriesOmitted ?? 0),
              baseArmourCookbook,
            );
            assert.equal(
              single.structured.referenceEntries.length +
                Number(single.structured.referenceEntriesOmitted ?? 0),
              baseArmourRefs,
            );

            // Batch query under tight/minimal budget.
            const batch = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
              queries: batchTerms,
              limit: 5,
              ...langArgs,
            });
            assert.equal(batch.isError, false);
            assert.ok(
              batch.combinedBytes <= budget,
              `batch ${budget}B exceeded: ${batch.combinedBytes}B`,
            );
            assert.equal(batch.structured.ok, true);
            assert.equal(batch.structured.batch, true);
            assert.equal(batch.structured.truncated, true);
            assert.equal(batch.structured.original_bytes, undefined);
            assert.ok(Array.isArray(batch.structured.cards));
            assert.ok(Array.isArray(batch.structured.cookbookEntries));
            assert.ok(Array.isArray(batch.structured.referenceEntries));
            assert.ok(Array.isArray(batch.structured.results));
            assert.equal(batch.structured.count, batch.structured.cards.length);
            if (batch.structured.results.length === 0) {
              assert.equal(batch.structured.resultsOmitted, batchTerms.length);
              assert.equal(batch.structured.totalQueries, batchTerms.length);
              assert.equal(
                batch.structured.cards.length + Number(batch.structured.cardsOmitted ?? 0),
                baseBatchUniqueCards,
              );
              assert.equal(
                batch.structured.cookbookEntries.length +
                  Number(batch.structured.cookbookEntriesOmitted ?? 0),
                baseBatchUniqueCookbook,
              );
              assert.equal(
                batch.structured.referenceEntries.length +
                  Number(batch.structured.referenceEntriesOmitted ?? 0),
                baseBatchUniqueRefs,
              );
              assert.ok(
                Array.isArray(batch.structured.missedQueries) &&
                  batch.structured.missedQueries.length >= 1,
                `Expected missedQueries retained at batch ${budget}B`,
              );
              const firstMissed = String(batch.structured.missedQueries[0] ?? "");
              assert.ok(
                "qzxv_missing_xyz".startsWith(firstMissed.replace(/\.\.\.$/, "")),
                `Unexpected missedQueries[0] prefix '${firstMissed}' at ${budget}B`,
              );
              if (batch.structured.missQueryCount !== undefined) {
                assert.equal(batch.structured.missQueryCount, 1);
              }
            }
          }
        } finally {
          await server.close();
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("prioritizes missedQueries across mixed, all-miss, and 10-query max batches under 512B and 1,024B", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ground-missed-"));
    try {
      for (const budget of [512, 1_024] as const) {
        const server = await startMcpHttpServer({
          config: loadMcpServerConfig(
            {
              host: "127.0.0.1",
              port: 0,
              dataDir: path.join(tmpRoot, `data-${budget}`),
              maxResponseBytes: budget,
            },
            {},
          ),
          authenticateRequest: tenantAuthMiddleware,
          workerFactory: (id) => createStatefulTestWorker(id),
        });
        try {
          // Mixed 2-query batch retains missedQueries prefix cleanly at 512B and 1,024B.
          const mixed = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
            queries: ["armour", "qzxv_none_1"],
            limit: 5,
          });
          assert.equal(mixed.isError, false);
          assert.ok(mixed.combinedBytes <= budget);
          assert.equal(mixed.structured.original_bytes, undefined);
          assert.ok(
            Array.isArray(mixed.structured.missedQueries) &&
              mixed.structured.missedQueries.length >= 1,
          );
          const mixedPrefix = String(mixed.structured.missedQueries[0] ?? "").replace(
            /\.\.\.$/,
            "",
          );
          assert.ok(mixedPrefix.length >= 1 && "qzxv_none_1".startsWith(mixedPrefix));
          if (mixed.structured.missQueryCount !== undefined) {
            assert.equal(mixed.structured.missQueryCount, 1);
          }

          // At 512B, verify 0-hit single, 5-item all-miss batch, and 10-query max mixed batch.
          if (budget === 512) {
            const miss = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
              query: "qzxv_no_hit_token_999",
            });
            assert.equal(miss.isError, false);
            assert.ok(miss.combinedBytes <= 512);
            assert.ok(Array.isArray(miss.structured.cards));
            assert.equal(miss.structured.cards.length, 0);
            assert.equal(miss.structured.cardsOmitted, undefined);

            const allMissTerms = [
              "qzxv_miss_a",
              "qzxv_miss_b",
              "qzxv_miss_c",
              "qzxv_miss_d",
              "qzxv_miss_e",
            ];
            const allMissBatch = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
              queries: allMissTerms,
              limit: 3,
            });
            assert.equal(allMissBatch.isError, false);
            assert.ok(allMissBatch.combinedBytes <= 512);
            assert.equal(allMissBatch.structured.original_bytes, undefined);
            assert.equal(allMissBatch.structured.cardsOmitted, undefined);
            assert.equal(allMissBatch.structured.cookbookEntriesOmitted, undefined);
            assert.equal(allMissBatch.structured.referenceEntriesOmitted, undefined);
            assert.equal(allMissBatch.structured.totalQueries, 5);
            assert.equal(allMissBatch.structured.resultsOmitted, 5);
            assert.ok(
              Array.isArray(allMissBatch.structured.missedQueries) &&
                allMissBatch.structured.missedQueries.length >= 1,
            );
            if (allMissBatch.structured.missQueryCount !== undefined) {
              assert.equal(allMissBatch.structured.missQueryCount, 5);
            }

            const maxMixedTerms = [
              "armour",
              "spirit",
              "block",
              "deflection",
              "glacial bolt",
              "Open Weakness",
              "Mageblood",
              "qzxv_max_miss_1",
              "qzxv_max_miss_2",
              "qzxv_max_miss_3",
            ];
            const maxMixed = await callDualTrackRpc(server, "token-alice", "poe2_ground", {
              queries: maxMixedTerms,
              limit: 5,
            });
            assert.equal(maxMixed.isError, false);
            assert.ok(maxMixed.combinedBytes <= 512);
            assert.equal(maxMixed.structured.original_bytes, undefined);
            assert.equal(maxMixed.structured.totalQueries, 10);
            assert.equal(maxMixed.structured.resultsOmitted, 10);
            assert.ok(
              Array.isArray(maxMixed.structured.missedQueries) &&
                maxMixed.structured.missedQueries.length >= 1,
            );
            const maxPrefix = String(maxMixed.structured.missedQueries[0] ?? "").replace(
              /\.\.\.$/,
              "",
            );
            assert.ok(maxPrefix.length >= 1 && "qzxv_max_miss_1".startsWith(maxPrefix));
            if (maxMixed.structured.missQueryCount !== undefined) {
              assert.equal(maxMixed.structured.missQueryCount, 3);
            }
          }
        } finally {
          await server.close();
        }
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
