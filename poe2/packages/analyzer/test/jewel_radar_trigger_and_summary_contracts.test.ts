// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, isRecord, ok, POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE } from "@pob4agents/core";
import { ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS } from "@pob4agents/game-data";
import {
  computeWeaponSetSparePoints,
  evaluateTriggerModel,
  parseRuneInstillCatalog,
} from "@pob4agents/solvers";
import { diagnoseBuild } from "../src/audit/deep_audit.js";
import {
  appendTriggerSpeedCapFinding,
  sanitizeNodePowerRows,
} from "../src/audit/deep_audit_helpers.js";
import { buildCompactIntakePayload } from "../src/audit/intake_triage.js";
import { evaluateRunesLive } from "../src/eval/live_eval.js";
import { buildSummary } from "../src/inspect.js";
import {
  JEWEL_RADIUS_SIZES,
  type RuntimeTreeTopology,
  scanSpecialJewelRadar,
  type TopologyNode,
} from "../src/jewel/radar.js";
import { whatIfSkill, whatIfTree } from "../src/what_if/what_if.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function buildRadarOccupancyTopology(): RuntimeTreeTopology {
  const nodes = new Map<number, TopologyNode>();
  const addNode = (n: TopologyNode) => nodes.set(n.nodeId, n);

  addNode({
    nodeId: 100,
    name: "Class Start",
    x: 0,
    y: 0,
    isJewelSocket: false,
    isKeystone: false,
    isNotable: false,
    isSmall: false,
    isClassStart: true,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 1,
    stats: [],
    neighbors: [200, 300],
  });
  addNode({
    nodeId: 200,
    name: "Jewel Socket",
    x: 100,
    y: 0,
    isJewelSocket: true,
    isKeystone: false,
    isNotable: false,
    isSmall: false,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 2,
    stats: [],
    neighbors: [100, 201],
  });
  addNode({
    nodeId: 201,
    name: "Arcane Surge Notable",
    x: 150,
    y: 0,
    isJewelSocket: false,
    isKeystone: false,
    isNotable: true,
    isSmall: false,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 2,
    stats: ["20% increased Spell Damage"],
    neighbors: [200],
  });
  addNode({
    nodeId: 300,
    name: "Jewel Socket",
    x: -100,
    y: 0,
    isJewelSocket: true,
    isKeystone: false,
    isNotable: false,
    isSmall: false,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 3,
    stats: [],
    neighbors: [100, 301],
  });
  addNode({
    nodeId: 301,
    name: "Lightning Heart",
    x: -140,
    y: 0,
    isJewelSocket: false,
    isKeystone: false,
    isNotable: true,
    isSmall: false,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 3,
    stats: ["25% increased Lightning Damage"],
    neighbors: [300],
  });
  addNode({
    nodeId: 9001,
    name: "Sinister Jewel Socket",
    x: 110,
    y: 10,
    isJewelSocket: true,
    noRadius: true,
    isKeystone: false,
    isNotable: false,
    isSmall: false,
    isClassStart: false,
    isAscendancyStart: false,
    isAscendancy: false,
    groupId: 9,
    stats: [],
    neighbors: [],
  });

  const all = [...nodes.values()];
  return {
    source: "injected",
    treeVersion: "1_0",
    nodes,
    jewelSockets: all.filter((n) => n.isJewelSocket),
    keystones: [],
    classStartNodeIds: [100],
  };
}

describe("jewel-radar occupancy/noRadius, node-power strip, uncapped rune rank, trigger cap, WS2 spare points, and summary deficits", () => {
  it("excludes noRadius alias sockets, suppresses duplicate Split Personality, and emits overwrite warnings with equipped jewel names", async () => {
    const topology = buildRadarOccupancyTopology();
    const base = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes: [100, 200, 201, 300, 301],
    });
    const transport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "list_items") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              items: [
                {
                  id: 10,
                  name: "Split Personality",
                  baseName: "Crimson Jewel",
                  rarity: "UNIQUE",
                  raw: "Rarity: UNIQUE\nSplit Personality\nCrimson Jewel\n+5 to Strength",
                },
                {
                  id: 11,
                  name: "Viper Eye",
                  baseName: "Cobalt Jewel",
                  rarity: "RARE",
                  raw: "Rarity: RARE\nViper Eye\nCobalt Jewel\n+12% to Critical Damage Bonus",
                },
              ],
              slots: [
                { name: "Jewel 200", nodeId: 200, selItemId: 10, inactive: false },
                { name: "Jewel 300", nodeId: 300, selItemId: 11, inactive: false },
              ],
            },
          });
        }
        return base.transport.request(req);
      },
    };

    const report = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost", "Split Personality"],
    });

    assert.equal(report.discoveredSocketCount, 3);
    assert.equal(report.radiusEligibleSocketCount, 2);
    assert.ok(
      report.candidates.every((c) => c.socketNodeId !== 9001),
      "noRadius alias socket #9001 must never appear in radius/hop candidates",
    );
    assert.ok(
      !report.candidates.some(
        (c) => c.jewelFamily === "Split Personality" && c.socketNodeId === 200,
      ),
      "must not recommend Split Personality into socket #200 where Split Personality is already equipped",
    );
    const tl300 = report.candidates.find(
      (c) => c.jewelFamily === "Time-Lost" && c.socketNodeId === 300,
    );
    assert.ok(tl300 !== undefined);
    assert.equal(tl300.occupied, true);
    assert.equal(tl300.equippedJewelName, "Viper Eye");
    assert.ok(tl300.overwriteWarning?.includes("Viper Eye"));
    assert.ok(report.warnings.some((w) => w.includes("Skipped duplicate Split Personality")));
    assert.ok(report.warnings.some((w) => w.includes("Overwrite net-delta warning")));

    // Multiple jewel families targeting the same occupied socket must appear only once in [...].
    const multiFamilyReport = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost", "Against the Darkness", "Split Personality"],
    });
    const overwriteWarn = multiFamilyReport.warnings.find((w) =>
      w.startsWith("Overwrite net-delta warning:"),
    );
    assert.ok(overwriteWarn !== undefined, "expected Overwrite net-delta warning");
    const bracketMatch = /\[([^\]]+)\]/.exec(overwriteWarn);
    assert.ok(bracketMatch !== null, `expected bracketed socket list in: ${overwriteWarn}`);
    const entries = (bracketMatch[1] ?? "").split(",").map((s) => s.trim());
    const socketIds = entries.map((entry) => /^#(\d+)\(/.exec(entry)?.[1] ?? entry);
    assert.equal(
      new Set(socketIds).size,
      socketIds.length,
      `expected unique socket IDs inside overwrite warning brackets, got: ${overwriteWarn}`,
    );
    assert.ok(
      entries.includes("#300(Viper Eye)") && entries.includes("#200(Split Personality)"),
      `expected both occupied sockets represented once in deterministic order, got: ${overwriteWarn}`,
    );
  });

  it("emits [jewel-radar-degraded] warning when list_items RPC fails instead of silently assuming empty sockets", async () => {
    const topology = buildRadarOccupancyTopology();
    const base = createStatefulMockBridge({
      treeVersion: "1_0",
      allocatedNodes: [100, 200, 201, 300, 301],
    });
    const transport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "list_items") {
          throw new Error("bridge timeout while listing items\nline2");
        }
        return base.transport.request(req);
      },
    };

    const report = await scanSpecialJewelRadar(transport, {
      topologyOverride: topology,
      families: ["Time-Lost", "Split Personality"],
    });
    assert.equal(report.ok, true);
    const degraded = report.warnings.find((w) => w.includes("[jewel-radar-degraded]"));
    assert.ok(
      degraded !== undefined,
      `expected [jewel-radar-degraded] warning, got: ${JSON.stringify(report.warnings)}`,
    );
    assert.equal(degraded.includes("\n"), false, "degraded warning must fold line breaks");
    assert.equal(JEWEL_RADIUS_SIZES.very_large?.outer, POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE);
    assert.equal(
      ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
      POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE,
    );
  });

  it("strips PoB2 color escape codes from node_power rows", () => {
    const clean = sanitizeNodePowerRows([
      {
        id: 1234,
        name: "^x33FF77Storm Surge^7",
        powerStr: "^x77CCFF+4.8% DPS^7",
        pathPowerStr: "^x33FF77+1.6%/pt^7",
      },
    ]);
    assert.equal(clean[0]?.name, "Storm Surge");
    assert.equal(clean[0]?.powerStr, "+4.8% DPS");
    assert.equal(clean[0]?.pathPowerStr, "+1.6%/pt");
  });

  it("evaluates >28 eligible runes by default and surfaces targetSocketIndex/replacedRune", async () => {
    const rawRunes = Array.from({ length: 34 }, (_, idx) => ({
      name: `Test Rune ${idx + 1}`,
      zhCn: `测试符文 ${idx + 1}`,
      zhTw: `測試符文 ${idx + 1}`,
      kind: "rune",
      reqLevel: 1,
      isSocketBound: false,
      slots: {
        armour: {
          slotKey: "armour",
          kind: "rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: [`+${10 + idx} to maximum Life`],
          bonded: [],
        },
      },
    }));
    const catalogRes = parseRuneInstillCatalog({
      version: "1.0",
      runes: rawRunes,
      emotions: [],
      instillations: [],
      spiritSupports: [],
    });
    assert.equal(catalogRes.ok, true);
    const catalog = catalogRes.value;
    const base = createStatefulMockBridge();
    const chestRaw = [
      "Rarity: RARE",
      "Aegis Coat",
      "Vile Robe",
      "Sockets: S S",
      "Rune: Test Rune 1",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");
    const transport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "trade_eval_items" && isRecord(req.params)) {
          const items = Array.isArray(req.params.items) ? req.params.items : [];
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              results: items.map((it, i) => ({
                id: isRecord(it) ? String(it.id ?? i) : String(i),
                valid: true,
                dpsDelta: 0,
                dpsPct: 0,
                ehpDelta: (i + 1) * 10,
                ehpPct: 0.1 * (i + 1),
                lifeDelta: i + 1,
              })),
            },
          });
        }
        return base.transport.request(req);
      },
    };

    const report = await evaluateRunesLive(transport, {
      catalog,
      slot: "Body Armour",
      itemType: "Body Armour",
      rawItemText: chestRaw,
      metric: "TotalEHP",
    });
    assert.equal(
      report.evaluatedCount,
      34,
      "must evaluate all 34 eligible runes without fixed 28 cap",
    );
    assert.equal(report.targetSocketIndex, 1, "should target open socket index 1");
    assert.equal(report.filledOpenSocket, true);
    assert.equal(report.topCandidates[0]?.details?.targetSocketIndex, 1);
  });

  it("emits trigger_speed_cap warning for Mjölner / Leap Slam setups exceeding minUseTime floor", () => {
    const findings: Array<{
      readonly category: string;
      readonly severity: "critical" | "warning" | "advisory" | "info";
      readonly code?: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, unknown>>;
    }> = [];
    appendTriggerSpeedCapFinding(
      [
        {
          label: "Thundergod's Wrath",
          source: "Item:1:Mjölner, Torment Club",
          gems: [{ nameSpec: "Thundergod's Wrath", enabled: true }],
        },
        {
          label: "Leap Slam",
          gems: [{ nameSpec: "Leap Slam", enabled: true }],
        },
      ],
      [{ name: "Mjölner", rawText: "Rarity: UNIQUE\nMjölner\nTorment Club" }],
      { Speed: 2.15, AverageDamage: 12000, CombinedDPS: 25800 },
      findings,
      1,
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.category, "trigger_speed_cap");
    assert.equal(findings[0]?.severity, "warning");
    assert.equal(findings[0]?.code, "trigger_min_use_time_capped");
    assert.ok(findings[0]?.message.includes("0.65s"));
    assert.ok(findings[0]?.message.includes("not a fixed cooldown"));

    const leapModel = evaluateTriggerModel({
      skillName: "Thundergod's Wrath",
      triggerSkillName: "Leap Slam",
      avgHit: 12000,
      rawPanelDps: 25800,
      triggerAps: 2.15,
    });
    assert.equal(leapModel.minUseTimeSec, 0.65);
    assert.equal(leapModel.cappedByMinUseTime, true);
    assert.ok(
      leapModel.notes.some(
        (n) => n.includes("+0.65s added attack-time floor") && n.includes("not a fixed cooldown"),
      ),
      `expected Leap Slam note to distinguish fixed +0.65s attack-time floor from fixed cooldown: ${JSON.stringify(leapModel.notes)}`,
    );
  });

  it("computes accurate WS2 paired spare points when removing WS1 nodes in both WS1>WS2 and WS2>WS1 cases", async () => {
    // Pure helper contract: WS1=12, WS2=10 -> ws1Spare=0, ws2Spare=2; removing 1 WS1 -> ws2Spare=1
    const beforeGt = computeWeaponSetSparePoints({ weaponSet1Used: 12, weaponSet2Used: 10 });
    const afterGt = computeWeaponSetSparePoints({ weaponSet1Used: 11, weaponSet2Used: 10 });
    assert.deepEqual(beforeGt, { ws1Used: 12, ws2Used: 10, ws1Spare: 0, ws2Spare: 2 });
    assert.deepEqual(afterGt, { ws1Used: 11, ws2Used: 10, ws1Spare: 0, ws2Spare: 1 });

    // WS1=10, WS2=12 -> removing 1 WS1 -> ws1Spare grows 2->3 while ws2Spare stays 0
    const beforeLt = computeWeaponSetSparePoints({ weaponSet1Used: 10, weaponSet2Used: 12 });
    const afterLt = computeWeaponSetSparePoints({ weaponSet1Used: 9, weaponSet2Used: 12 });
    assert.equal(beforeLt?.ws2Spare, 0);
    assert.equal(afterLt?.ws2Spare, 0);
    assert.equal(afterLt?.ws1Spare, 3);

    // End-to-end whatIfTree removal warning check
    const base = createStatefulMockBridge({
      allocatedNodes: [54447, 1001],
    });
    let removed = false;
    const transport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "tree_click" && isRecord(req.params) && req.params.id === 1001) {
          removed = true;
        }
        if (req.method === "get_build_info") {
          const res = await base.transport.request(req);
          if (res.ok && isRecord(res.value.result)) {
            return ok({
              ...res.value,
              result: {
                ...res.value.result,
                points: {
                  used: removed ? 11 : 12,
                  usedMax: 122,
                  weaponSet1Used: removed ? 11 : 12,
                  weaponSet2Used: 10,
                },
              },
            });
          }
        }
        return base.transport.request(req);
      },
    };
    const res = await whatIfTree(transport, { treeNode: 1001, treeAction: "remove" });
    assert.ok(
      res.warnings?.some((w) => w.includes("WS2 paired spare points decreased 2->1")),
      `expected accurate WS2 spare point note, got: ${JSON.stringify(res.warnings)}`,
    );
  });

  it("aligns buildSummary attrDeficits and warnings with diagnose and rejects item-granted set_gem level edits", async () => {
    const base = createStatefulMockBridge({
      stats: {
        CombinedDPS: 10000,
        TotalEHP: 8000,
        Life: 1500,
        Spirit: 100,
        Str: 80,
        ReqStr: 112,
      },
    });
    const summary = await buildSummary(base.transport);
    assert.deepEqual(summary.attrDeficits?.Str, { current: 80, required: 112, deficit: -32 });
    assert.ok(
      summary.warnings.some((w) => w.includes("Strength requirement (80/112, -32)")),
      `expected Strength requirement warning in summary, got: ${JSON.stringify(summary.warnings)}`,
    );

    const itemSkillTransport = {
      ...base.transport,
      async request(req: Parameters<typeof base.transport.request>[0]) {
        if (req.method === "list_skills") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 0,
            result: {
              mainSocketGroup: 1,
              groups: [
                {
                  index: 1,
                  enabled: true,
                  source: "Item:2:Ember Pillar, Ashen Staff",
                  gems: [
                    { nameSpec: "Firebolt", level: 10, quality: 0, enabled: true, fromItem: true },
                  ],
                },
              ],
            },
          });
        }
        return base.transport.request(req);
      },
    };
    await assert.rejects(
      () => whatIfSkill(itemSkillTransport, { gemGroup: 1, gemIndex: 1, gemLevel: 20 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("item-granted skill"),
    );

    // CI build intake payload must emit maxHit.chaosImmune=true and omit numeric chaos:0
    const ciMock = createStatefulMockBridge({
      stats: {
        CombinedDPS: 90000,
        TotalEHP: 45000,
        Life: 1,
        EnergyShield: 8200,
        Mana: 1200,
        Spirit: 100,
        PhysicalMaximumHitTaken: 8500,
        FireMaximumHitTaken: 24000,
        ColdMaximumHitTaken: 24000,
        LightningMaximumHitTaken: 24000,
        ChaosResist: 100,
      },
    });
    const ciDiag = await diagnoseBuild(ciMock.transport);
    const intake = buildCompactIntakePayload({
      loadResult: { target: "main", sourceKind: "code" },
      diagnoseResult: ciDiag,
      redTextGate: ciDiag.redTextGate,
    });
    assert.ok(isRecord(intake.panel));
    assert.ok(isRecord(intake.panel.maxHit));
    assert.equal(intake.panel.maxHit.chaosImmune, true);
    assert.equal(Object.hasOwn(intake.panel.maxHit, "chaos"), false);
  });
});
