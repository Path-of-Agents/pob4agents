// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildVersionStamp } from "@pob4agents/analyzer";
import { isRecord } from "@pob4agents/core";
import type { DiagnoseFinding, RedTextModEntry } from "@pob4agents/schema";
import { DEFAULT_MCP_MAX_RESPONSE_BYTES } from "../src/config.js";
import { classifyMcpParsedBodyRateLimitBucket } from "../src/http/rate_limit.js";
import {
  loadMcpServerConfig,
  type McpEngineWorker,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "../src/index.js";
import {
  type DiagnoseBuildOutput,
  projectDiagnoseForMcp,
} from "../src/tools/diagnose_projection.js";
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

function buildMockCoreSuspects(): RedTextModEntry[] {
  return [
    {
      kind: "unparsed_red_text",
      tier: "core_suspect",
      sourceKind: "ascendancy",
      sourceName: "Demon Form",
      sourceNameZh: "恶魔形态",
      line: "Grants Skill: Demon Form; While in Demon Form, gain 18% increased Spell Damage per Demonflame",
      lines: [
        "Grants Skill: Demon Form",
        "While in Demon Form, gain 18% increased Spell Damage per Demonflame",
        "Lose 0.5% of Maximum Life per second per Demonflame stack",
      ],
      affectedDimensions: ["dps", "sustain", "mechanics"],
      directionHint: "likely_understated",
      impactSummary: "Ascendancy scaling stacks are not automatically toggled unless configured.",
      nativeConfigHints: [
        {
          var: "demonflameStacks",
          label: "Demonflame Stacks",
          type: "count",
          note: "PoB2 ConfigOptions.lua provides native stack count input.",
        },
      ],
    },
    {
      kind: "unparsed_red_text",
      tier: "core_suspect",
      sourceKind: "unique_item",
      slot: "Body Armour",
      sourceName: "Temporalis",
      sourceNameZh: "时空之衣",
      line: "Skills have -3.2 seconds to Cooldown; Unaffected by Slows while on Full Energy Shield",
      lines: [
        "Skills have -3.2 seconds to Cooldown",
        "Unaffected by Slows while on Full Energy Shield",
      ],
      affectedDimensions: ["dps", "mechanics"],
      directionHint: "likely_understated",
      impactSummary: "Cooldown reduction interaction with triggered meta skills.",
      nativeConfigHints: [
        {
          var: "conditionFullEnergyShield",
          label: "Are you on Full Energy Shield?",
          type: "check",
          note: "Enable in PoB2 Config if ES stays full during combat.",
        },
      ],
    },
    {
      kind: "unparsed_red_text",
      tier: "core_suspect",
      sourceKind: "keystone",
      sourceName: "Chaos Inoculation",
      sourceNameZh: "异灵之体",
      line: "Maximum Life becomes 1, Immune to Chaos Damage and Bleeding while Shielded",
      lines: ["Maximum Life becomes 1", "Immune to Chaos Damage and Bleeding while Shielded"],
      affectedDimensions: ["ehp", "mechanics"],
      directionHint: "uncertain",
      impactSummary: "Keystone defensive interaction requires confirmation.",
    },
  ];
}

function buildMockRedTextAndFindings(): {
  readonly impactful: RedTextModEntry[];
  readonly lowRelevance: RedTextModEntry[];
  readonly findings: DiagnoseFinding[];
  readonly hugeProbeTable: Record<string, unknown>;
} {
  const impactful: RedTextModEntry[] = Array.from({ length: 36 }, (_, idx) => ({
    kind: "unparsed_red_text",
    tier: "impactful",
    sourceKind: idx % 2 === 0 ? "rare_or_magic_item" : "passive_notable",
    ...(idx % 2 === 0 ? { slot: `Ring ${(idx % 2) + 1}` } : {}),
    sourceName: `Endgame Modifier Source #${idx + 1}`,
    line: `Conditional modifier line #${idx + 1}: Gain ${10 + idx}% increased Elemental Damage when you have Triggered a Spell or Consumed an Infusion in the past 4 seconds while inside Presence`,
    affectedDimensions: ["dps", "ehp"],
    directionHint: "likely_understated",
    impactSummary: `Detailed impact analysis explanation for conditional endgame modifier #${idx + 1} covering uptime assumptions, boss phasing, and conditional trigger overlap across weapon sets.`,
    parseFailure: "extra",
    extraFragment: `when you have Triggered a Spell #${idx + 1}`,
  }));

  const lowRelevance: RedTextModEntry[] = Array.from({ length: 40 }, (_, idx) => ({
    kind: "unparsed_red_text",
    tier: "low_relevance",
    sourceKind: "passive_small",
    sourceName: `Minor Travel Node #${idx + 1}`,
    line: `Minor utility effect #${idx + 1}: +${5 + idx}% increased Light Radius and Gold found from Chests in Maps`,
    affectedDimensions: ["mechanics"],
    directionHint: "uncertain",
    impactSummary: `Low relevance utility modifier #${idx + 1} with negligible combat DPS or EHP impact.`,
  }));

  const severities: readonly DiagnoseFinding["severity"][] = [
    "critical",
    "warning",
    "advisory",
    "info",
  ];
  const findings: DiagnoseFinding[] = Array.from({ length: 28 }, (_, idx) => ({
    category: idx % 3 === 0 ? "resistances" : idx % 3 === 1 ? "spirit" : "dehydration",
    severity: severities[idx % severities.length] ?? "info",
    code: `FINDING_CODE_${idx + 1}`,
    message: `Diagnostic finding #${idx + 1}: Detailed check of resistance overcap, spirit balance, or inflated config assumptions.`,
    details: {
      rawValues: Array.from({ length: 12 }, (_, j) => `slot_${j}_metric_${idx}_${j * 123}`),
      explanation: "Verbose per-slot telemetry breakdown ".repeat(6),
    },
  }));

  const hugeProbeTable = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [
      `probeMetric_${i}`,
      {
        baseline: 100_000 + i * 500,
        adjusted: 90_000 + i * 450,
        sources: Array.from({ length: 5 }, (_, j) => `Source_${i}_${j}_long_attribution_label`),
      },
    ]),
  );
  return { impactful, lowRelevance, findings, hugeProbeTable };
}

function buildMockResistancesAudit(): DiagnoseBuildOutput["audit"]["resistances"] {
  return {
    policy: "cap_plus_overcap_buffer_no_equalization",
    overcapTargetPct: 15,
    elements: {
      Fire: {
        final: 75,
        total: 98,
        cap: 75,
        overcapBuffer: 23,
        capped: true,
        status: "capped_with_buffer",
      },
      Cold: {
        final: 75,
        total: 91,
        cap: 75,
        overcapBuffer: 16,
        capped: true,
        status: "capped_with_buffer",
      },
      Lightning: {
        final: 75,
        total: 80,
        cap: 75,
        overcapBuffer: 5,
        capped: true,
        status: "capped_low_overcap",
      },
      Chaos: {
        final: 75,
        total: 75,
        cap: 75,
        overcapBuffer: 0,
        capped: true,
        status: "healthy",
      },
    },
    allElementalCapped: true,
    issues: [
      {
        code: "resistance_low_overcap_buffer",
        severity: "warning",
        element: "Lightning",
        final: 75,
        total: 80,
        cap: 75,
        overcapBuffer: 5,
        recommendedBuffer: 15,
        message: "Lightning resistance overcap is 5% (target 15%).",
      },
    ],
  };
}

function buildMockRealDehydrationAndSpirit(hugeProbeTable: Record<string, unknown>): {
  readonly dehydration: Record<string, unknown>;
  readonly spirit: Record<string, unknown>;
} {
  return {
    dehydration: {
      game: "poe2",
      preservedQuestRewards: true,
      preservedResistancePenalty: true,
      strippedCharmAndUtopiaBloat: true,
      scenarios: {
        Raw: {
          dps: 1_845_200,
          dpsKey: "CombinedDPS",
          totalEhp: 84_500,
          spirit: 220,
          spiritUnreserved: 15,
          physMaxHit: 18_200,
          eleMinMaxHit: 42_000,
          chaosMaxHit: 999_999,
        },
        PinnacleSustained: {
          dps: 1_337_100,
          dpsKey: "CombinedDPS",
          totalEhp: 75_446,
          spirit: 220,
          spiritUnreserved: 15,
          physMaxHit: 16_100,
          eleMinMaxHit: 38_000,
          chaosMaxHit: 999_999,
        },
        Burst: {
          dps: 1_620_000,
          dpsKey: "CombinedDPS",
          totalEhp: 75_446,
          spirit: 220,
          spiritUnreserved: 15,
          physMaxHit: 16_100,
          eleMinMaxHit: 38_000,
          chaosMaxHit: 999_999,
        },
        WorstHit: {
          dps: 1_337_100,
          dpsKey: "CombinedDPS",
          totalEhp: 68_900,
          spirit: 220,
          spiritUnreserved: 15,
          physMaxHit: 14_300,
          eleMinMaxHit: 33_500,
          chaosMaxHit: 999_999,
        },
      },
      dpsInflationRatio: 1.38,
      ehpInflationRatio: 1.12,
      elapsedMs: 14,
      rawSnapshotDump: hugeProbeTable,
    },
    spirit: {
      total: 220,
      unreserved: 15,
      demanded: 205,
      overloaded: false,
      reservations: [
        {
          groupIndex: 2,
          label: "Herald of Thunder",
          name: "Herald of Thunder",
          nameZh: "闪电之捷",
          skillId: "HeraldOfThunderPlayer",
          reservedFlat: 30,
          totalGroupReservedFlat: 30,
          reservedPercent: 0,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
      ],
    },
  };
}

function buildRealisticOversizedDiagnosePayload(): DiagnoseBuildOutput {
  const coreSuspects = buildMockCoreSuspects();
  const { impactful, lowRelevance, findings, hugeProbeTable } = buildMockRedTextAndFindings();
  const { dehydration, spirit } = buildMockRealDehydrationAndSpirit(hugeProbeTable);
  const longNotesText = Array.from(
    { length: 120 },
    (_, i) =>
      `Act ${Math.floor(i / 20) + 1} Step ${i + 1}: Leveling notes, gem swaps, and boss tips for endgame progression.`,
  ).join("\n");

  const versionStamp = buildVersionStamp({ pob2Version: "0.14.0", treeVersion: "0_5" });
  const stampMeta = {
    pob2Version: versionStamp.pob2Version,
    gamePatch: versionStamp.gamePatch,
    versionStamp,
  };

  return {
    ok: true,
    game: "poe2",
    ...stampMeta,
    redTextGate: { required: true, coreCount: coreSuspects.length, gateKey: "a1b2c3d4e5f6" },
    cookbookNotes: [],
    summary: {
      ok: true,
      game: "poe2",
      ...stampMeta,
      build: {
        level: 96,
        classId: 1,
        className: "Witch",
        classNameZh: "女巫",
        ascendClassName: "Infernalist",
        ascendClassNameZh: "炼狱师",
        treeVersion: "0_5",
        points: { used: 118, total: 123, ascendancyUsed: 8, ascendancyTotal: 8 },
      },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1_845_200,
      totalEhp: 84_500,
      life: 1850,
      spirit: 220,
      offence: { CombinedDPS: 1_845_200, CritChance: 68.5, CritMultiplier: 420 },
      defence: {
        TotalEHP: 84_500,
        Life: 1850,
        EnergyShield: 7400,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 75,
      },
      coreStats: { Str: 92, Dex: 114, Int: 388, Spirit: 220, SpiritUnreserved: 15 },
      warnings: [],
    },
    audit: {
      ok: true,
      game: "poe2",
      ...stampMeta,
      redTextGate: { required: true, coreCount: coreSuspects.length, gateKey: "a1b2c3d4e5f6" },
      dehydration,
      conversion: hugeProbeTable,
      tabulateAttribution: Array.from({ length: 40 }, (_, i) => ({
        stat: `Stat_${i}`,
        total: i * 100,
        breakdown: "attribution_entry ".repeat(8),
      })),
      armour: hugeProbeTable,
      deflection: { chance: 0 },
      block: { chance: 28 },
      esChaosCi: { ci: true },
      pinnacleBuildup: { freeze: 0.4, electrocute: 0.2 },
      crossbow: null,
      spirit,
      charmBloat: { activeCharms: 3 },
      bondedRunes: { count: 0 },
      weaponSetSwapAudit: { hasSwap: true },
      resistances: buildMockResistancesAudit(),
      resOverride: { matches: [], affectedElements: [], affectedSlots: [], warnings: [] },
      unsupportedMods: {
        totalRawCount: 79,
        filteredLowNoiseCount: 12,
        filteredByRule: { qol: 5, comment: 2, zero: 1, duplicate: 4, comboConsumed: 0 },
        lowRelevanceCount: lowRelevance.length,
        coreSuspects,
        impactful,
        lowRelevance,
        gate: { required: true, coreCount: coreSuspects.length, gateKey: "a1b2c3d4e5f6" },
        confirmPrompts: coreSuspects.map((c) => `Confirm ${c.sourceName}: ${c.line}`),
        guardrailNotice: "Confirm core red-text suspects before proceeding with optimization.",
      },
      dirtyConfig: { dirtyEntries: [], hiddenActiveCount: 0, inflationToggleCount: 2 },
      paddingEhpSupports: [],
      questRewards: {
        source: "QuestRewards.lua",
        skipped: false,
        checkedCount: 8,
        missedRewards: [],
        missingSpiritTotal: 0,
        missingSkillPointsTotal: 0,
        missingResists: {},
        catalystJewelGuard: "ok",
      },
      lineageSupports: {
        conflicts: [],
        lineageGemsUsed: [],
        standardSupportsRepeatedAcrossGroupsAllowed: true,
      },
      manaSustainability: {
        skillName: "Spark",
        baseLevel: 20,
        unreservedMana: 620,
        sustainedRecoveryPerSec: 185,
        probeMode: "analytical_curve",
        curve: [],
        firstOomLevelDelta: 4,
        maxSustainableLevelDelta: 3,
      },
      qualityBreakpoints: {
        gemsInspected: 12,
        breakpoints: [],
        catalogRuleCount: 30,
        dynamicRuleCount: 0,
        catalogSource: "builtin_fallback",
      },
      incursionLimbs: {
        equippedLimbs: [],
        hasEquippedLimbs: false,
        dehydrated: false,
        baselineDps: 1_845_200,
        dpsWithoutLimbs: 1_845_200,
        dpsDependencyPct: 0,
        baselineEhp: 84_500,
        ehpWithoutLimbs: 84_500,
        ehpDependencyPct: 0,
        resistsDropOnDeath: {},
        attrBrickOnDeath: [],
        lostOnDeathWarning: null,
      },
      warnings: [],
    },
    notes: {
      text: longNotesText,
      preview: longNotesText.slice(0, 600),
      lineCount: 120,
      rawLength: longNotesText.length,
      hasNotes: true,
    },
    findings,
    warnings: [
      "[RED-TEXT-GATE] 3 core red-text lines unconfirmed (gateKey=a1b2c3d4e5f6)",
      "Secondary advisory warning #1",
    ],
  };
}

describe("MCP anti-hallucination injection, poe2_get_guide, read-only resources, and diagnose budget projection", () => {
  it("delivers compact instructions, tool description guardrails, poe2_get_guide, and read-only guide resources in both eras", async () => {
    const instrBytes = Buffer.byteLength(MCP_SERVER_INSTRUCTIONS, "utf8");
    const agentRulesBytes = Buffer.byteLength(MCP_COMPACT_AGENT_RULES, "utf8");
    assert.ok(
      instrBytes >= 1000 && instrBytes <= 1800,
      `Unexpected instructions size: ${instrBytes}B`,
    );
    assert.ok(
      agentRulesBytes >= 300 && agentRulesBytes <= 500,
      `Unexpected agent_rules size: ${agentRulesBytes}B`,
    );
    for (const cliNoise of ["--json", "--fields", "/tmp/", "pob2 load", "PowerShell"]) {
      assert.ok(!MCP_SERVER_INSTRUCTIONS.includes(cliNoise), `CLI noise leaked: ${cliNoise}`);
      assert.ok(!MCP_COMPACT_AGENT_RULES.includes(cliNoise), `CLI noise leaked: ${cliNoise}`);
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

      // 3. All 5 core tool descriptions carry anti-hallucination guardrails.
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

      // 4. poe2_get_guide defaults to 'core', serves all 5 topics, and rejects unknown topic.
      const defaultGuide = await callModernTool(server, "token-alice", "poe2_get_guide", {});
      assert.equal(defaultGuide.isError, false);
      assert.equal(defaultGuide.payload.topic, "core");
      assert.equal(defaultGuide.payload.guide, getMcpGuideContent("core"));

      for (const topic of MCP_GUIDE_TOPICS) {
        const res = await callModernTool(server, "token-alice", "poe2_get_guide", { topic });
        assert.equal(res.isError, false);
        assert.equal(res.payload.topic, topic);
        assert.equal(res.payload.guide, getMcpGuideContent(topic));
      }

      // Guide copy accuracy assertions (Spirit overload, trade_link/tablet_regex args, diagnose projection notes, PoE2 1.0 rules).
      const mechGuide = getMcpGuideContent("mechanics");
      assert.ok(mechGuide.includes("SpiritUnreserved < 0"));
      assert.ok(!mechGuide.includes("Spirit - SpiritUnreserved < 0"));
      assert.ok(mechGuide.includes("10 职业 / 27 升华"));
      assert.ok(mechGuide.includes("Poison 基础 **4s**"));
      assert.ok(mechGuide.includes("63 珠宝槽"));

      const craftGuide = getMcpGuideContent("craft");
      assert.ok(craftGuide.includes("50%"));
      assert.ok(craftGuide.includes("Fracturing Orb"));
      assert.ok(craftGuide.includes("Forgemaster's Bench"));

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

  it("projects >=70 KB realistic diagnose payload comfortably under 24 KB with zero truncation and 100% core red-text fidelity", () => {
    const rawDiag = buildRealisticOversizedDiagnosePayload();
    const rawBytes = Buffer.byteLength(JSON.stringify(rawDiag), "utf8");
    assert.ok(
      rawBytes >= 70_000,
      `Expected realistic raw diagnose >= 70 KB, got ${rawBytes} bytes`,
    );

    const projected = projectDiagnoseForMcp(rawDiag, {
      buildId: "bld_real_75kb",
      maxResponseBytes: DEFAULT_MCP_MAX_RESPONSE_BYTES,
    });
    const projectedBytes = Buffer.byteLength(JSON.stringify(projected), "utf8");
    assert.ok(
      projectedBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES,
      `Projected payload (${projectedBytes}B) exceeded 24 KB limit (${DEFAULT_MCP_MAX_RESPONSE_BYTES}B)`,
    );
    assert.equal(projected.truncated, undefined);
    assert.equal(projected.agent_rules, MCP_COMPACT_AGENT_RULES);

    assert.ok(isRecord(projected.summary));
    assert.equal(projected.summary.primaryDps, 1_845_200);
    assert.equal(projected.summary.totalEhp, 84_500);

    assert.ok(isRecord(projected.audit) && isRecord(projected.audit.unsupportedMods));
    // Real Lua dehydration scenarios (Raw / PinnacleSustained) and spirit fields stay intact.
    assert.ok(isRecord(projected.audit.dehydration));
    assert.equal(projected.audit.dehydration.dpsInflationRatio, 1.38);
    assert.equal(projected.audit.dehydration.ehpInflationRatio, 1.12);
    assert.ok(isRecord(projected.audit.dehydration.scenarios));
    assert.ok(isRecord(projected.audit.dehydration.scenarios.Raw));
    assert.equal(projected.audit.dehydration.scenarios.Raw.dps, 1_845_200);
    assert.equal(projected.audit.dehydration.scenarios.Raw.totalEhp, 84_500);
    assert.ok(isRecord(projected.audit.dehydration.scenarios.PinnacleSustained));
    assert.equal(projected.audit.dehydration.scenarios.PinnacleSustained.dps, 1_337_100);
    assert.equal(projected.audit.dehydration.scenarios.PinnacleSustained.totalEhp, 75_446);
    assert.equal(projected.audit.dehydration.rawSnapshotDump, undefined);

    assert.ok(isRecord(projected.audit.spirit));
    assert.equal(projected.audit.spirit.total, 220);
    assert.equal(projected.audit.spirit.unreserved, 15);
    assert.equal(projected.audit.spirit.demanded, 205);
    assert.equal(projected.audit.spirit.overloaded, false);
    assert.ok(
      Array.isArray(projected.audit.spirit.reservations) &&
        projected.audit.spirit.reservations.length === 1 &&
        isRecord(projected.audit.spirit.reservations[0]) &&
        projected.audit.spirit.reservations[0].name === "Herald of Thunder",
    );

    const um = projected.audit.unsupportedMods;
    assert.equal(um.impactfulCount, 36);
    assert.equal(um.lowRelevanceCount, 40);
    assert.equal(um.lowRelevance, undefined);
    assert.ok(Array.isArray(um.coreSuspects));
    assert.equal(um.coreSuspects.length, 3);

    const firstCore = um.coreSuspects[0];
    assert.ok(isRecord(firstCore));
    assert.equal(firstCore.sourceName, "Demon Form");
    assert.deepEqual(firstCore.lines, [
      "Grants Skill: Demon Form",
      "While in Demon Form, gain 18% increased Spell Damage per Demonflame",
      "Lose 0.5% of Maximum Life per second per Demonflame stack",
    ]);
    assert.ok(
      Array.isArray(firstCore.nativeConfigHints) && firstCore.nativeConfigHints.length === 1,
    );
    const firstHint = firstCore.nativeConfigHints[0];
    assert.ok(isRecord(firstHint));
    assert.equal(firstHint.var, "demonflameStacks");

    // Findings are sorted critical-first and stripped of bloated details.
    assert.ok(Array.isArray(projected.findings) && projected.findings.length > 0);
    const firstFinding = projected.findings[0];
    assert.ok(isRecord(firstFinding));
    assert.equal(firstFinding.severity, "critical");
    assert.equal(firstFinding.details, undefined);

    // Progressive trimming under tight 5 KB budget still protects summary, gate, coreSuspects, and nativeConfigHints.
    const rawDiagWithCookbook: DiagnoseBuildOutput = {
      ...rawDiag,
      cookbookNotes: Array.from({ length: 5 }, (_, idx) => ({
        slug: `tight-advisory-${idx + 1}`,
        title: `Tight Advisory ${idx + 1}`,
        titleZh: `紧预算实测备注 ${idx + 1}`,
        summary: `Long advisory text #${idx + 1} `.repeat(6).trim(),
        summaryZh: `较长实测备注内容 ${idx + 1}`.repeat(4),
        category: "support",
        patchVerified: "0.5.5",
        stale: false,
        evidenceTier: "empirical_verified",
        matchedBy: [`skill:tight-${idx + 1}`],
      })),
      audit: {
        ...rawDiag.audit,
        unsupportedMods: {
          ...rawDiag.audit.unsupportedMods,
          coreSuspects: rawDiag.audit.unsupportedMods.coreSuspects.map((s, idx) =>
            idx === 0
              ? {
                  ...s,
                  kind: "cookbook_gate" as const,
                  cookbookSlug: "glacial-bolt-crystal-overlap-500ms",
                  gateQuestion: "Self shatter or minion shatter within 500ms?",
                  gateQuestionZh: "实战中冰晶由自身还是召唤物击碎？",
                }
              : s,
          ),
        },
      },
    };
    const tight = projectDiagnoseForMcp(rawDiagWithCookbook, {
      buildId: "bld_real_tight",
      maxResponseBytes: 5_000,
    });
    const tightBytes = Buffer.byteLength(JSON.stringify(tight), "utf8");
    assert.ok(tightBytes <= 5_000, `Tight projection exceeded 5000B: ${tightBytes}B`);
    assert.equal(tight.truncated, undefined);
    // Tight budget trims cookbookNotes down to 0 while keeping redTextGate and coreSuspects[].gateQuestion intact.
    assert.equal(
      tight.cookbookNotes === undefined ||
        (Array.isArray(tight.cookbookNotes) && tight.cookbookNotes.length === 0),
      true,
    );
    assert.ok(isRecord(tight.redTextGate) && tight.redTextGate.required === true);
    assert.ok(isRecord(tight.audit) && isRecord(tight.audit.unsupportedMods));
    assert.ok(
      isRecord(tight.audit.dehydration) &&
        isRecord(tight.audit.dehydration.scenarios) &&
        isRecord(tight.audit.dehydration.scenarios.PinnacleSustained) &&
        tight.audit.dehydration.scenarios.PinnacleSustained.dps === 1_337_100,
    );
    assert.ok(Array.isArray(tight.audit.unsupportedMods.coreSuspects));
    assert.equal(tight.audit.unsupportedMods.coreSuspects.length, 3);
    const tightFirstCore = tight.audit.unsupportedMods.coreSuspects[0];
    assert.ok(isRecord(tightFirstCore));
    assert.equal(tightFirstCore.gateQuestion, "Self shatter or minion shatter within 500ms?");
    assert.equal(tightFirstCore.gateQuestionZh, "实战中冰晶由自身还是召唤物击碎？");
    assert.ok(Array.isArray(tight.warnings));
    assert.ok(String(tight.warnings[0] ?? "").startsWith("[RED-TEXT-GATE]"));
  });

  it("serves heavy red-text poe2_diagnose_build over HTTP under 24 KB with aggregated coreSuspects and nativeConfigHints", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-heavy-diag-"));
    const engineDir = path.join(dir, "engine");
    const modulesDir = path.join(engineDir, "PoE2", "Modules");
    fs.mkdirSync(modulesDir, { recursive: true });
    fs.writeFileSync(
      path.join(modulesDir, "ConfigOptions.lua"),
      [
        "return {",
        '  { var = "conditionEnemyHasOpenWeakness", type = "check", label = "Is the enemy suffering from Open Weakness?", condition = "EnemyHasOpenWeakness" },',
        "}",
      ].join("\n"),
      "utf8",
    );

    const heavyRedItems = [
      {
        slot: "Body Armour",
        itemName: "Temporalis",
        rarity: "UNIQUE",
        inWeaponSetActive: true,
        line: "Gain 25% of Damage as Extra Chaos Damage",
      },
      {
        slot: "Body Armour",
        itemName: "Temporalis",
        rarity: "UNIQUE",
        inWeaponSetActive: true,
        line: "Gain 20% of Damage as Extra Lightning Damage against enemies with Open Weakness",
      },
      ...Array.from({ length: 32 }, (_, idx) => ({
        slot: `Jewel ${idx + 1}`,
        itemName: `Rare Jewel ${idx + 1}`,
        rarity: "RARE",
        inWeaponSetActive: true,
        line: `Conditional jewel line #${idx + 1}: Gain ${5 + idx}% increased Damage if you have Consumed a Corpse Recently`,
      })),
    ];

    const config = loadMcpServerConfig(
      { host: "127.0.0.1", port: 0, dataDir: path.join(dir, "data"), engineDir },
      {},
    );
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id): McpEngineWorker =>
        createStatefulTestWorker(id, { redTextItems: heavyRedItems }),
    });

    try {
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: BUILD_A_XML,
      });
      assert.equal(imp.isError, false);

      const diag = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: String(imp.payload.build_id),
      });
      assert.equal(diag.isError, false);
      assert.equal(diag.payload.truncated, undefined);

      const wireBytes = Buffer.byteLength(JSON.stringify(diag.payload), "utf8");
      assert.ok(wireBytes <= DEFAULT_MCP_MAX_RESPONSE_BYTES);
      assert.ok(isRecord(diag.payload.redTextGate));
      assert.equal(diag.payload.redTextGate.required, true);
      assert.ok(isRecord(diag.payload.audit) && isRecord(diag.payload.audit.unsupportedMods));
      const coreSuspects = diag.payload.audit.unsupportedMods.coreSuspects;
      assert.ok(Array.isArray(coreSuspects) && coreSuspects.length >= 1);
      const temporalis = coreSuspects.find(
        (c): c is Record<string, unknown> => isRecord(c) && c.sourceName === "Temporalis",
      );
      assert.ok(temporalis !== undefined);
      assert.ok(Array.isArray(temporalis.lines) && temporalis.lines.length === 2);
      assert.ok(
        Array.isArray(temporalis.nativeConfigHints) &&
          temporalis.nativeConfigHints.some(
            (h) => isRecord(h) && h.var === "conditionEnemyHasOpenWeakness",
          ),
      );
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("projects summary.engineDiagnostics for legacy and unknown Runic Ward without duplicating warnings, and omits it on healthy engines", () => {
    const baseDiag = buildRealisticOversizedDiagnosePayload();
    const { engineDiagnostics: _omitted, ...healthySummary } = baseDiag.summary;
    const legacyMsg = "This engine consumes Runic Ward before Life.";
    const unknownMsg = "Unable to verify PoE2 Runic Ward hit model (#2146).";

    // Healthy engine (no engineDiagnostics on slim summary) omits summary.engineDiagnostics.
    const healthyProjected = projectDiagnoseForMcp(
      { ...baseDiag, summary: healthySummary },
      {
        buildId: "bld_ward_healthy",
        maxResponseBytes: DEFAULT_MCP_MAX_RESPONSE_BYTES,
      },
    );
    assert.ok(isRecord(healthyProjected.summary));
    assert.equal(Object.hasOwn(healthyProjected.summary, "engineDiagnostics"), false);

    // Legacy and unknown Runic Ward diagnostics pass through intact without duplicating into warnings.
    for (const [status, code, method, message] of [
      ["legacy", "legacy_runic_ward", "probe", legacyMsg],
      ["unknown", "runic_ward_model_unknown", "inconclusive", unknownMsg],
    ] as const) {
      const diagWithWard: DiagnoseBuildOutput = {
        ...baseDiag,
        summary: {
          ...baseDiag.summary,
          warnings: [],
          engineDiagnostics: {
            ok: true,
            game: "poe2",
            runicWardModel: { active: true, status, method },
            engineWarnings: [{ issue: "#2146", code, severity: "warning", status, message }],
          },
        },
      };
      const projected = projectDiagnoseForMcp(diagWithWard, {
        buildId: `bld_ward_${status}`,
        maxResponseBytes: DEFAULT_MCP_MAX_RESPONSE_BYTES,
      });
      assert.ok(isRecord(projected.summary));
      const sumWarnings = Array.isArray(projected.summary.warnings)
        ? projected.summary.warnings
        : [];
      assert.equal(sumWarnings.includes(message), false);
      const topWarnings = Array.isArray(projected.warnings) ? projected.warnings : [];
      assert.equal(topWarnings.includes(message), false);
      assert.ok(isRecord(projected.summary.engineDiagnostics));
      assert.ok(isRecord(projected.summary.engineDiagnostics.runicWardModel));
      assert.equal(projected.summary.engineDiagnostics.runicWardModel.status, status);
      assert.equal(projected.summary.engineDiagnostics.runicWardModel.method, method);
      const engWarns = projected.summary.engineDiagnostics.engineWarnings;
      assert.ok(Array.isArray(engWarns) && engWarns.length === 1 && isRecord(engWarns[0]));
      assert.equal(engWarns[0].code, code);
      assert.equal(engWarns[0].message, message);
    }
  });
});
