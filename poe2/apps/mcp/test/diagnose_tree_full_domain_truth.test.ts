// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCompactIntakePayload,
  diagnoseBuild,
  inspectAllocatedTree,
} from "@pob4agents/analyzer";
import { type BridgeTransport, isRecord, ok } from "@pob4agents/core";
import type { DiagnoseFinding, RedTextModEntry } from "@pob4agents/schema";
import {
  type DiagnoseBuildOutput,
  projectDiagnoseForMcp,
} from "../src/tools/diagnose_projection.js";
import { projectInspectForMcp } from "../src/tools/inspect_projection.js";

function createRichDiagnoseTransport(): BridgeTransport {
  const redItems = Array.from({ length: 15 }, (_, idx) => ({
    slot: `Ring ${(idx % 2) + 1}`,
    name: `Rare Ring #${idx + 1}`,
    rarity: "RARE",
    line: `Gain +${idx + 1}% increased Spell Damage after spending Mana recently (#${idx + 1})`,
  }));
  const overrides: Record<string, unknown> = {};
  for (let i = 1; i <= 20; i += 1) {
    overrides[String(1000 + i)] = {
      name: i % 3 === 0 ? "Strength" : i % 3 === 1 ? "Dexterity" : "Intelligence",
      icon: "Art/2DArt/SkillIcons/passives/attr.dds",
      stats: ["+5 Attribute"],
    };
  }
  return {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      if (req.method === "get_stats") {
        return ok({
          id: req.id,
          result: {
            stats: {
              CombinedDPS: 120000,
              TotalEHP: 42000,
              Life: 3200,
              EnergyShield: 1200,
              Mana: 900,
              Spirit: 100,
              FireResist: 50,
              ColdResist: 50,
              LightningResist: 50,
              ChaosResist: -20,
              PhysicalMaximumHitTaken: 12000,
              FireMaximumHitTaken: 18000,
              ColdMaximumHitTaken: 18000,
              LightningMaximumHitTaken: 18000,
              ChaosMaximumHitTaken: 6000,
            },
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_build_info") {
        return ok({
          id: req.id,
          result: {
            level: 92,
            classId: 1,
            className: "Witch",
            ascendClassName: "Blood Mage",
            treeVersion: "1_0",
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_weapon_set_state") {
        return ok({
          id: req.id,
          result: {
            activeWeaponSet: 1,
            weaponSet1Used: 2,
            weaponSet2Used: 2,
            nodeModes: {
              "1001": 0,
              "1002": 1,
              "1003": 1,
              "1004": 2,
              "1005": 2,
            },
            hashOverrides: { "1001": { name: "Strength", sd: ["+5 to Strength"] } },
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_tree_state") {
        return ok({
          id: req.id,
          result: {
            allocatedNodes: [1001, 1002, 1003, 1004, 1005],
            overrides,
          },
          durationMs: 1,
        });
      }
      if (req.method === "red_text_probe") {
        return ok({ id: req.id, result: { items: redItems }, durationMs: 1 });
      }
      if (req.method === "deep_audit_probe") {
        const eleDetail = {
          baseResist: 50,
          exposureMagnitude: 10,
          exposureSources: ["Fire Exposure (-20%)"],
          curseReduction: 15,
          curseSources: ["Flammability"],
          preInversionResist: 25,
          penetration: 15,
          penetrationMin: 0,
          effectiveResist: -25,
          ignoresResistance: false,
        };
        return ok({
          id: req.id,
          result: {
            enemyEleResists: {
              enemyIsBoss: "Pinnacle",
              exposureEffectOnSelf: 0.5,
              hitsInvertEleResChance: 0.75,
              hasHitDamage: true,
              hasElementalDamage: true,
              hasInversion: true,
              elementalPenetration: 15,
              penetration: { elemental: 15, Fire: 15, Cold: 15, Lightning: 15 },
              activeExposureSources: ["Fire Exposure (-20%)"],
              activeCurseSources: ["Flammability"],
              elements: {
                Fire: eleDetail,
                Cold: eleDetail,
                Lightning: eleDetail,
              },
            },
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_sidebar")
        return ok({ id: req.id, result: { warnings: [] }, durationMs: 1 });
      if (req.method === "get_build_header") return ok({ id: req.id, result: {}, durationMs: 1 });
      if (req.method === "get_engine_diagnostics")
        return ok({ id: req.id, result: { ok: true, game: "poe2" }, durationMs: 1 });
      if (req.method === "list_specs")
        return ok({ id: req.id, result: { activeSpec: 1, specs: [] }, durationMs: 1 });
      return ok({ id: req.id, result: {}, durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
    },
    async close() {},
  };
}

function build21MixedFindings(): DiagnoseFinding[] {
  const out: DiagnoseFinding[] = [];
  for (let i = 0; i < 14; i += 1) {
    out.push({
      severity: "info",
      category: "info_note",
      message: `Informational advisory #${i + 1}: low-priority note with extra text for budget testing.`,
    });
  }
  for (let i = 0; i < 5; i += 1) {
    out.push({
      severity: "warning",
      category: "resistance",
      message: `Warning past top-12 #${i + 1}: actionable warning that must survive severity filtering.`,
    });
  }
  for (let i = 0; i < 2; i += 1) {
    out.push({
      severity: "critical",
      category: "critical_gap",
      message: `Critical finding at tail #${i + 1}: placed after index 12 to test un-truncated severity selection.`,
    });
  }
  return out;
}

describe("full domain truth for MCP, intake, and tree inspection vs explicit CLI slimming", () => {
  it("preserves full counts, tail severities, weaponSetState, and enemyEleResists for MCP and intake while CLI full=false slims", async () => {
    const transport = createRichDiagnoseTransport();
    const baseFull = await diagnoseBuild(transport);
    assert.equal(baseFull.audit.ok, true);
    assert.ok(baseFull.summary.weaponSetState !== undefined);
    assert.ok(baseFull.audit.enemyEleResists !== undefined);

    const impactful15: RedTextModEntry[] = Array.from({ length: 15 }, (_, idx) => ({
      kind: "unparsed_red_text",
      tier: "impactful",
      sourceKind: "unique_item",
      slot: "Ring 1",
      sourceName: `Unique Ring #${idx + 1}`,
      line: `Unmodeled unique mod line #${idx + 1}`,
      affectedDimensions: ["dps"],
      directionHint: "uncertain",
      impactSummary: "Impactful unmodeled mod",
    }));
    const missed6 = Array.from({ length: 6 }, (_, idx) => ({
      key: `quest_reward_${idx + 1}`,
      act: `Act ${(idx % 3) + 1}`,
      label: `Quest Reward #${idx + 1}`,
      kind: "boolean" as const,
      category: idx === 0 ? ("spirit" as const) : ("resistance" as const),
    }));
    const findings21 = build21MixedFindings();

    const richDiag: DiagnoseBuildOutput = {
      ...baseFull,
      findings: findings21,
      audit: {
        ...baseFull.audit,
        unsupportedMods: {
          ...baseFull.audit.unsupportedMods,
          totalRawCount: 15,
          impactful: impactful15,
        },
        questRewards: {
          ...baseFull.audit.questRewards,
          missedRewards: missed6,
          missingSpiritTotal: 30,
          missingSkillPointsTotal: 4,
        },
      },
    };

    // MCP full projection reports exact un-truncated counts & preserves weaponSetState and enemyEleResists.
    const projected = projectDiagnoseForMcp(richDiag, {
      buildId: "b_full",
      maxResponseBytes: 24_000,
    });
    assert.equal(projected.findingsTotal, 21);
    const projectedFindings = Array.isArray(projected.findings) ? projected.findings : [];
    assert.equal(projected.findingsOmitted, 21 - projectedFindings.length);
    assert.ok(isRecord(projected.summary));
    assert.ok(isRecord(projected.summary.weaponSetState));
    assert.ok(isRecord(projected.audit));
    assert.ok(isRecord(projected.audit.unsupportedMods));
    assert.equal(projected.audit.unsupportedMods.impactfulCount, 15);
    assert.ok(isRecord(projected.audit.questRewards));
    assert.equal(projected.audit.questRewards.missedCount, 6);
    assert.ok(isRecord(projected.audit.enemyEleResists));

    // Under tight MCP budget, allowedSeverities finds critical/warning items originally past index 12.
    const tightProjected = projectDiagnoseForMcp(richDiag, {
      buildId: "b_tight",
      maxResponseBytes: 4_000,
    });
    assert.equal(tightProjected.findingsTotal, 21);
    const tightFindings = Array.isArray(tightProjected.findings)
      ? tightProjected.findings.filter((f): f is Record<string, unknown> => isRecord(f))
      : [];
    assert.ok(
      tightFindings.some((f) => f.severity === "critical"),
      "tight MCP projection must still surface critical findings located past index 12",
    );

    // Intake triage also consumes un-truncated diagnoseBuild without losing counts or tail critical findings.
    const intake = buildCompactIntakePayload({
      loadResult: { ok: true, game: "poe2", loaded: true, target: "main" },
      diagnoseResult: richDiag,
      redTextGate: richDiag.redTextGate,
    });
    assert.equal(intake.ok, true);
    assert.equal(intake.findingsTotal, 21);
    assert.ok(isRecord(intake.redText));
    assert.equal(intake.redText.impactfulCount, 15);
    assert.ok(Array.isArray(intake.findings) && intake.findings.length > 0);
    const intakeFindingMsgs = intake.findings
      .filter((f): f is Record<string, unknown> => isRecord(f))
      .map((f) => String(f.message ?? ""));
    assert.ok(
      intakeFindingMsgs.some((m) => m.includes("Critical finding at tail")),
      `intake findings must surface critical tail findings, got: ${JSON.stringify(intakeFindingMsgs)}`,
    );

    // Explicit CLI slimming (full: false) stays compact (<= 16 KB compact / < 24 KB pretty) and caps arrays.
    const cliSlim = await diagnoseBuild(transport, { full: false });
    const fullBytes = Buffer.byteLength(JSON.stringify(baseFull, null, 2), "utf8");
    const cliSlimPrettyBytes = Buffer.byteLength(JSON.stringify(cliSlim, null, 2), "utf8");
    const cliSlimCompactBytes = Buffer.byteLength(JSON.stringify(cliSlim), "utf8");
    assert.ok(
      cliSlimPrettyBytes < fullBytes,
      `expected slim (${cliSlimPrettyBytes}B) < full (${fullBytes}B)`,
    );
    assert.ok(
      cliSlimCompactBytes <= 16_000,
      `expected CLI slim compact diagnose <= 16KB, got ${cliSlimCompactBytes}B`,
    );
    assert.ok(
      cliSlimPrettyBytes < 24_000,
      `expected CLI slim pretty diagnose < 24KB spill threshold, got ${cliSlimPrettyBytes}B`,
    );
    assert.equal(cliSlim.audit.unsupportedMods.impactful.length, 8);
    assert.ok((cliSlim.truncatedCount ?? 0) >= 7);
  });

  it("preserves full nodeModes and >15 overrides for MCP tree view while CLI full=false stays slim", async () => {
    const transport = createRichDiagnoseTransport();
    const fullTree = await inspectAllocatedTree(transport, {
      full: true,
      includeHealthHints: false,
    });
    assert.equal(Object.keys(fullTree.overrides).length, 20);
    assert.deepEqual(fullTree.weaponSetState.nodeModes, {
      "1001": 0,
      "1002": 1,
      "1003": 1,
      "1004": 2,
      "1005": 2,
    });

    const mcpProjected = projectInspectForMcp("tree", { ...fullTree }, 24_000);
    assert.ok(isRecord(mcpProjected.overrides));
    assert.equal(Object.keys(mcpProjected.overrides).length, 20);
    assert.ok(isRecord(mcpProjected.weaponSetState));
    assert.deepEqual(mcpProjected.weaponSetState.nodeModes, {
      "1001": 0,
      "1002": 1,
      "1003": 1,
      "1004": 2,
      "1005": 2,
    });

    const cliSlimTree = await inspectAllocatedTree(transport, {
      full: false,
      includeHealthHints: false,
    });
    const slimBytes = Buffer.byteLength(JSON.stringify(cliSlimTree, null, 2), "utf8");
    assert.ok(slimBytes <= 16_000, `expected CLI slim tree <= 16KB, got ${slimBytes}B`);
    assert.equal(Object.keys(cliSlimTree.overrides).length, 5);
    assert.equal(cliSlimTree.truncatedCount, 15);
    assert.deepEqual(cliSlimTree.weaponSetState.nodeModes, {
      "1002": 1,
      "1003": 1,
      "1004": 2,
      "1005": 2,
    });
  });
});
