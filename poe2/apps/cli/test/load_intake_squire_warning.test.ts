// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCompactIntakePayload,
  diagnoseBuild,
  prioritizeIntakeWarnings,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok, xmlToShareCode } from "@pob4agents/core";
import { SQUIRE_ANTI_PRUNING_ADVISORY } from "@pob4agents/game-data";
import { DIAGNOSE_INCLUDE_SECTIONS } from "@pob4agents/schema";
import { mergePreResolvedLoadResult } from "../src/cli/commands/builds/build_io.js";
import {
  CLI_INTAKE_MAX_JSON_BYTES,
  enforceCliIntakeByteBudget,
  measureFinalIntakeStdoutBytes,
} from "../src/cli/commands/builds/intake_budget.js";

const WEGAME_SQUIRE_WARNING =
  "WeGame API 不导出骑士侍从 6 槽装备，仅还原「召唤侍从」技能组 (CN WeGame API does not export Knight Squire's 6-slot equipment; only the Summon Squire skill group was imported).";

const POE_NINJA_SQUIRE_WARNING =
  "poe.ninja PoB2 export does not include Knight Squire's 6-slot equipment (character JSON is internal/Cloudflare-gated); import via PoB2 XML/pobb.in with a [Squire] ItemSet or d2core with squireGear.";

const RED_TEXT_GATE_WARNING =
  "[RED-TEXT-GATE] 3 core red-text lines unconfirmed (gateKey=abcd12345678; see pob2 audit)";

const SAMPLE_XML =
  '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="96" className="Duelist" ascendClassName="Knight"/></PathOfBuilding2>';

function buildHeavyTransport(): BridgeTransport {
  const slotsMeta = [
    ["Weapon 1", "One Hand Mace", "Crucible Sceptre"],
    ["Weapon 2", "Tower Shield", "Crucible Tower Shield"],
    ["Helmet", "Helmet", "Kamasan Tiara"],
    ["Body Armour", "Body Armour", "Runemastered Hermit Garb"],
    ["Gloves", "Gloves", "Massive Mitts"],
    ["Boots", "Boots", "Sekhema Sandals"],
    ["Amulet", "Amulet", "Solar Amulet"],
    ["Ring 1", "Ring", "Breach Ring"],
    ["Ring 2", "Ring", "Prismatic Ring"],
    ["Belt", "Belt", "Ingenuity Utility Belt"],
  ] as const;

  const items = slotsMeta.map(([slot, type, baseName], i) => {
    const id = i + 1;
    const name = `${baseName} of Extended Intake Budget Pressure #${id}`;
    return {
      id,
      slot,
      name,
      nameZh: `斯瓦林超长测试装备名称编号${id}（${baseName}）`,
      baseName,
      rarity: "UNIQUE",
      type,
      raw: [
        "Rarity: UNIQUE",
        name,
        baseName,
        "{enchant}+15% to Fire Resistance",
        "{rune}+12% to Cold Resistance",
        "Trigger Unmodeled Red Text Mechanic when Blocking Hits",
      ].join("\n"),
    };
  });
  const slots = items.map((it) => ({ name: it.slot, selItemId: it.id, shown: true }));
  const groups = [
    {
      index: 1,
      enabled: true,
      label: "Summon Squire Main Skill Group",
      gems: [
        { nameSpec: "Summon Squire", level: 20, quality: 20, enabled: true, support: false },
        { nameSpec: "Minion Damage", level: 20, quality: 20, enabled: true, support: true },
        { nameSpec: "Brutality", level: 20, quality: 20, enabled: true, support: true },
        { nameSpec: "Martial Tempo", level: 20, quality: 20, enabled: true, support: true },
        { nameSpec: "Feeding Frenzy", level: 20, quality: 20, enabled: true, support: true },
        { nameSpec: "Elemental Army", level: 20, quality: 20, enabled: true, support: true },
      ],
    },
    ...Array.from({ length: 5 }, (_, idx) => ({
      index: idx + 2,
      enabled: true,
      label: `Persistent Spirit Aura Group ${idx + 1}`,
      gems: [
        {
          nameSpec: `Spirit Buff Skill ${idx + 1}`,
          level: 20,
          quality: 20,
          enabled: true,
          support: false,
        },
        { nameSpec: "Clarity", level: 20, quality: 20, enabled: true, support: true },
        { nameSpec: "Precision", level: 20, quality: 20, enabled: true, support: true },
      ],
    })),
  ];

  const redLines = items.slice(0, 4).map((it, idx) => ({
    slot: it.slot,
    sourceName: it.name,
    sourceNameZh: it.nameZh,
    line: `Unsupported red-text mechanic #${idx + 1} with long explanation text to push intake byte budget`,
    rawLine: `Unsupported red-text mechanic #${idx + 1}`,
    sourceType: "item",
  }));

  const callMethod = (method: string): Record<string, unknown> => {
    if (method === "get_build_info") {
      return {
        classId: 3,
        className: "Duelist",
        ascendClassName: "Knight",
        level: 96,
        treeVersion: "1_0",
      };
    }
    if (method === "get_stats") {
      return {
        stats: {
          CombinedDPS: 85_000,
          TotalEHP: 42_000,
          Life: 2_650,
          EnergyShield: 900,
          Mana: 950,
          Spirit: 180,
          SpiritUnreserved: 25,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 40,
          PhysicalMaximumHitTaken: 14_000,
          EleMaxHit: 32_000,
          ChaosMaximumHitTaken: 12_000,
        },
      };
    }
    if (method === "get_sidebar") {
      return {
        warnings: [
          "Non-pinned secondary warning 1 about unallocated sockets and resist buffer",
          "Non-pinned secondary warning 2 about attribute requirement margin",
        ],
      };
    }
    if (method === "get_notes") {
      return { text: Array.from({ length: 17 }, (_, i) => `Note line ${i + 1}`).join("\n") };
    }
    if (method === "get_engine_diagnostics") return { ok: true, game: "poe2" };
    if (method === "get_weapon_set_state") {
      return { activeWeaponSet: 1, skillWeaponSets: [{ index: 1, set1: true }] };
    }
    if (method === "list_items") return { slots, items, activeItemSetId: 1 };
    if (method === "list_skills") return { mainSocketGroup: 1, groups };
    if (method === "list_config") return { sections: [], inputs: {}, customMods: "" };
    if (method === "get_tree_state") {
      return {
        treeVersion: "1_0",
        classId: 3,
        className: "Duelist",
        ascendClassName: "Knight",
        allocatedNodes: [50986, 52006],
        overrides: {},
      };
    }
    if (method === "red_text_probe") {
      return { lines: redLines, totalRedLines: redLines.length };
    }
    if (method === "deep_audit_probe") {
      return {
        dehydration: {
          dpsInflationRatio: 1.45,
          ehpInflationRatio: 1.25,
          scenarios: {
            Raw: { dps: 85_000, totalEhp: 42_000 },
            PinnacleSustained: { dps: 58_620, totalEhp: 33_600 },
          },
        },
        conversion: {},
        tabulateAttribution: [],
        armour: {},
        deflection: {},
        block: {},
        esChaosCi: { isCI: false, chaosImmune: false },
        pinnacleBuildup: {},
        crossbow: null,
        spirit: {
          total: 180,
          reserved: 155,
          unreserved: 25,
          reservations: Array.from({ length: 8 }, (_, i) => ({
            name: `Persistent Spirit Buff ${i + 1}`,
            spiritCost: 20,
            enabled: true,
          })),
        },
        charmBloat: {},
        bondedRunes: {},
        weaponSetSwapAudit: {},
      };
    }
    return {};
  };

  return {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      return ok({ id: req.id, result: callMethod(req.method), durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "luajit", engineVersion: "0.28.0" });
    },
    async close() {},
  };
}

describe("load --intake Knight Squire 6-slot warning retention", () => {
  it("pins WeGame and poe.ninja Squire 6-slot equipment gap warnings ahead of RED-TEXT-GATE", () => {
    const { pinned, others } = prioritizeIntakeWarnings([
      "generic advisory warning",
      RED_TEXT_GATE_WARNING,
      WEGAME_SQUIRE_WARNING,
      POE_NINJA_SQUIRE_WARNING,
    ]);
    assert.deepEqual(pinned, [
      WEGAME_SQUIRE_WARNING,
      POE_NINJA_SQUIRE_WARNING,
      RED_TEXT_GATE_WARNING,
    ]);
    assert.deepEqual(others, ["generic advisory warning"]);
  });

  it("preserves WeGame Knight Squire 6-slot warning in top-level warnings[] across daemon intake and CLI pre-resolved merge under 5500B budget", async () => {
    const transport = buildHeavyTransport();
    const diag = await diagnoseBuild(transport, {
      include: DIAGNOSE_INCLUDE_SECTIONS,
      target: "main",
    });

    // 1. Warm-daemon path: daemon resolves WeGame URL and passes resolved.warnings via loadResult.warnings.
    const daemonIntake = buildCompactIntakePayload({
      loadResult: {
        ok: true,
        game: "poe2",
        loaded: true,
        target: "main",
        sourceKind: "wegame_url",
        sourceLabel: "https://www.wegame.com.cn/helper/poe2/share?id=6YH1nV",
        rev: 1,
        warnings: [WEGAME_SQUIRE_WARNING],
      },
      diagnoseResult: diag,
      redTextGate: diag.redTextGate,
      warnings: [RED_TEXT_GATE_WARNING],
    });
    const daemonBytes = Buffer.byteLength(JSON.stringify(daemonIntake, null, 2), "utf8");
    assert.ok(
      daemonBytes <= CLI_INTAKE_MAX_JSON_BYTES,
      `daemon intake exceeded ${CLI_INTAKE_MAX_JSON_BYTES}B: got ${daemonBytes}B`,
    );
    const daemonWarns = Array.isArray(daemonIntake.warnings)
      ? daemonIntake.warnings.filter((w): w is string => typeof w === "string")
      : [];
    assert.ok(
      daemonWarns.some((w) => w.includes("[RED-TEXT-GATE]")),
      `Expected [RED-TEXT-GATE] warning, got: ${JSON.stringify(daemonWarns)}`,
    );
    assert.ok(
      daemonWarns.some(
        (w) => w.includes("骑士侍从 6 槽装备") || w.includes("squire-6slot-missing"),
      ),
      `Expected WeGame Squire 6-slot warning to survive daemon intake budget trim, got: ${JSON.stringify(daemonWarns)}`,
    );
    const squireIdx = daemonWarns.findIndex((w) => w.startsWith("[squire-6slot-missing]"));
    const gateIdx = daemonWarns.findIndex((w) => w.startsWith("[RED-TEXT-GATE"));
    assert.ok(
      squireIdx >= 0 && gateIdx >= 0 && squireIdx < gateIdx,
      `Expected [squire-6slot-missing] ahead of [RED-TEXT-GATE], got: ${JSON.stringify(daemonWarns)}`,
    );
    assert.equal(
      daemonWarns[squireIdx],
      `[squire-6slot-missing] ${WEGAME_SQUIRE_WARNING}`,
      "daemon intake must retain full bilingual Squire warning without tail truncation when within budget",
    );
    assert.ok(
      daemonWarns.some(
        (w) => w.startsWith("[squire-guardrail]") && w.includes(SQUIRE_ANTI_PRUNING_ADVISORY),
      ),
      `Expected pinned [squire-guardrail] advisory in heavy daemon intake warnings, got: ${JSON.stringify(daemonWarns)}`,
    );

    // 2. Cold-start CLI path: CLI pre-resolves WeGame URL, daemon runs intake on share code only,
    //    then CLI runs mergePreResolvedLoadResult + enforceCliIntakeByteBudget.
    const rawFromDaemonWithoutWeGameWarn = buildCompactIntakePayload({
      loadResult: {
        ok: true,
        game: "poe2",
        loaded: true,
        target: "main",
        sourceKind: "share_code",
        sourceLabel: "https://www.wegame.com.cn/helper/poe2/share?id=6YH1nV",
        rev: 1,
      },
      diagnoseResult: diag,
      redTextGate: diag.redTextGate,
      warnings: [RED_TEXT_GATE_WARNING],
    });
    const merged = mergePreResolvedLoadResult(
      rawFromDaemonWithoutWeGameWarn,
      {
        sourceKind: "wegame_url",
        sourceLabel: "https://www.wegame.com.cn/helper/poe2/share?id=6YH1nV",
        code: xmlToShareCode(SAMPLE_XML),
        xml: SAMPLE_XML,
        warnings: [WEGAME_SQUIRE_WARNING],
        stats: {},
        summary: {},
      },
      true,
    );
    const bounded = enforceCliIntakeByteBudget(merged, CLI_INTAKE_MAX_JSON_BYTES);
    assert.ok(
      measureFinalIntakeStdoutBytes(bounded) <= CLI_INTAKE_MAX_JSON_BYTES,
      "CLI intake stdout must stay within 5500B budget",
    );
    const cliWarns = Array.isArray(bounded.warnings)
      ? bounded.warnings.filter((w): w is string => typeof w === "string")
      : [];
    assert.ok(
      cliWarns.some((w) => w.includes("[RED-TEXT-GATE]")),
      `Expected [RED-TEXT-GATE] in CLI intake warnings, got: ${JSON.stringify(cliWarns)}`,
    );
    const cliSquireIdx = cliWarns.findIndex((w) => w.startsWith("[squire-6slot-missing]"));
    const cliGateIdx = cliWarns.findIndex((w) => w.startsWith("[RED-TEXT-GATE"));
    assert.ok(
      cliSquireIdx >= 0 && cliGateIdx >= 0 && cliSquireIdx < cliGateIdx,
      `Expected [squire-6slot-missing] ahead of [RED-TEXT-GATE] in CLI intake warnings, got: ${JSON.stringify(cliWarns)}`,
    );
    assert.equal(
      cliWarns[cliSquireIdx],
      `[squire-6slot-missing] ${WEGAME_SQUIRE_WARNING}`,
      "CLI intake under 5500B/6000B budget must preserve full Squire warning without tail truncation",
    );
    assert.ok(
      cliWarns.some(
        (w) => w.startsWith("[squire-guardrail]") && w.includes(SQUIRE_ANTI_PRUNING_ADVISORY),
      ),
      `Expected pinned [squire-guardrail] advisory to survive CLI intake budget trim, got: ${JSON.stringify(cliWarns)}`,
    );

    // 3. Long d2core variantName before "squireGear 6-slot equipment" still stays pinned across truncation.
    const longD2CoreSquireWarn = `d2core variant '${"Endgame Bossing Knight Setup ".repeat(8)}' uses Knight Summon Squire (Esteemed Mentor), but no squireGear 6-slot equipment was provided in this variant.`;
    const d2Merged = mergePreResolvedLoadResult(
      rawFromDaemonWithoutWeGameWarn,
      {
        sourceKind: "d2core_url",
        sourceLabel: "https://www.d2core.com/poe2/planner?bd=test",
        code: xmlToShareCode(SAMPLE_XML),
        xml: SAMPLE_XML,
        warnings: [longD2CoreSquireWarn],
        stats: {},
        summary: {},
      },
      true,
    );
    const d2Bounded = enforceCliIntakeByteBudget(d2Merged, CLI_INTAKE_MAX_JSON_BYTES);
    const d2Warns = Array.isArray(d2Bounded.warnings)
      ? d2Bounded.warnings.filter((w): w is string => typeof w === "string")
      : [];
    assert.ok(
      d2Warns.some((w) => w.includes("squire-6slot-missing") || w.includes("squireGear")),
      `Expected long d2core Squire warning to survive truncation & budget trim, got: ${JSON.stringify(d2Warns)}`,
    );
  });

  it("retains Squire 6-slot warning when mid-body keyword crosses 160B and extreme daemon/CLI budgets force 80B/48B degradation", async () => {
    const transport = buildHeavyTransport();
    const diag = await diagnoseBuild(transport, {
      include: DIAGNOSE_INCLUDE_SECTIONS,
      target: "main",
    });

    // ~145B ASCII prefix places "squireGear 6-slot equipment" across the 160B UTF-8 truncation boundary.
    const prefix145 = "d2core variant '".padEnd(145, "X");
    const boundarySquireWarning = `${prefix145}' uses Knight Summon Squire (Esteemed Mentor), but no squireGear 6-slot equipment was provided in this variant.`;
    assert.ok(
      Buffer.byteLength(prefix145, "utf8") === 145,
      "prefix must be exactly 145 ASCII bytes",
    );

    // 1. Daemon extreme overflow path (forces Step 3 160B and Step 4 120B/80B/48B/compact degradation).
    const tightDaemonMax = 1_100;
    const daemonExtreme = buildCompactIntakePayload({
      loadResult: {
        ok: true,
        game: "poe2",
        loaded: true,
        target: "main",
        sourceKind: "d2core_url",
        sourceLabel: "https://www.d2core.com/poe2/planner?bd=extreme",
        rev: 1,
        warnings: [boundarySquireWarning],
      },
      diagnoseResult: diag,
      redTextGate: diag.redTextGate,
      warnings: [RED_TEXT_GATE_WARNING],
      maxBytes: tightDaemonMax,
    });
    const daemonExtremeBytes = Buffer.byteLength(JSON.stringify(daemonExtreme, null, 2), "utf8");
    assert.ok(
      daemonExtremeBytes <= tightDaemonMax,
      `daemon extreme intake exceeded ${tightDaemonMax}B: got ${daemonExtremeBytes}B`,
    );
    const daemonExtremeWarns = Array.isArray(daemonExtreme.warnings)
      ? daemonExtreme.warnings.filter((w): w is string => typeof w === "string")
      : [];
    assert.ok(
      daemonExtremeWarns.some((w) => w.startsWith("[squire-6slot-missing]")),
      `Expected [squire-6slot-missing] to survive daemon extreme degradation, got: ${JSON.stringify(daemonExtremeWarns)}`,
    );
    assert.ok(
      daemonExtremeWarns.some((w) => w.startsWith("[squire-guardrail]")),
      `Expected [squire-guardrail] to survive daemon extreme degradation, got: ${JSON.stringify(daemonExtremeWarns)}`,
    );

    // 2. CLI extreme budget path (raw un-prefixed boundary warning fed directly to enforceCliIntakeByteBudget
    //    forcing trimIntakeWarningsForBudget -> 160B -> 120B -> 80B -> 48B -> compact degradation).
    const cliBasePayload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      redTextGate: diag.redTextGate,
      loaded: true,
      intake: true,
      target: "main",
      sourceKind: "d2core_url",
      sourceLabel: "https://www.d2core.com/poe2/planner?bd=extreme-cli-test-long-url",
      panel: { dpsKey: "CombinedDPS", dps: 85000, totalEhp: 42000, life: 2650 },
      warnings: [RED_TEXT_GATE_WARNING, boundarySquireWarning, "non-pinned noise warning"],
    };
    // Measure compact floor and pick a budget right above compact-only size so 120B/80B/48B caps execute.
    const tightCliMax = 700;
    const cliExtreme = enforceCliIntakeByteBudget(cliBasePayload, tightCliMax);
    const cliExtremeBytes = measureFinalIntakeStdoutBytes(cliExtreme);
    assert.ok(
      cliExtremeBytes <= tightCliMax,
      `CLI extreme intake exceeded ${tightCliMax}B: got ${cliExtremeBytes}B`,
    );
    const cliExtremeWarns = Array.isArray(cliExtreme.warnings)
      ? cliExtreme.warnings.filter((w): w is string => typeof w === "string")
      : [];
    assert.ok(
      cliExtremeWarns.some((w) => w.startsWith("[squire-6slot-missing]")),
      `Expected [squire-6slot-missing] to survive CLI 80B/48B extreme degradation, got: ${JSON.stringify(cliExtremeWarns)}`,
    );
  });
});
