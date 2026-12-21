// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVersionStamp } from "@pob4agents/analyzer";
import { groundQuery } from "@pob4agents/game-store";
import type { DiagnoseCookbookNote } from "@pob4agents/schema";
import {
  type DiagnoseBuildOutput,
  projectDiagnoseForMcp,
} from "../src/tools/diagnose_projection.js";

function makeDiagnoseFixture(notes: readonly DiagnoseCookbookNote[]): DiagnoseBuildOutput {
  const versionStamp = buildVersionStamp({ pob2Version: "0.14.0", treeVersion: "0_5" });
  const stampMeta = {
    pob2Version: versionStamp.pob2Version,
    gamePatch: versionStamp.gamePatch,
    versionStamp,
  };
  const gateSuspect = {
    kind: "cookbook_gate" as const,
    tier: "core_suspect" as const,
    sourceKind: "skill_loop" as const,
    sourceName: "Glacial Bolt: Single-Crystal Baseline & 500ms Non-Self -80% Penalty",
    sourceNameZh: "冰川弩箭：单冰晶面板基线与 500ms 非自身击碎 -80% 惩罚",
    line: "PoB2 仅按单颗冰晶爆炸算 DPS。",
    parseFailure: "unsimulated" as const,
    affectedDimensions: ["dps", "mechanics"] as const,
    directionHint: "uncertain" as const,
    impactSummary: "PoB2 仅按单颗冰晶爆炸算 DPS。",
    cookbookSlug: "glacial-bolt-crystal-overlap-500ms",
    gateQuestion: "Self shatter or minion shatter within 500ms?",
    gateQuestionZh: "实战中冰晶由自身还是召唤物击碎？",
  };
  return {
    ok: true,
    game: "poe2",
    ...stampMeta,
    redTextGate: { required: true, coreCount: 1, gateKey: "deadbeef1234" },
    cookbookNotes: notes,
    summary: {
      ok: true,
      game: "poe2",
      ...stampMeta,
      build: {
        level: 94,
        classId: 9,
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        treeVersion: "0_5",
      },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 120_000,
      totalEhp: 35_000,
      life: 2600,
      spirit: 120,
      offence: { CombinedDPS: 120_000 },
      defence: { TotalEHP: 35_000, Life: 2600 },
      coreStats: { Life: 2600 },
      warnings: [],
    },
    audit: {
      ok: true,
      game: "poe2",
      ...stampMeta,
      redTextGate: { required: true, coreCount: 1, gateKey: "deadbeef1234" },
      dehydration: { flagged: false },
      conversion: {},
      tabulateAttribution: [],
      armour: {},
      deflection: {},
      block: {},
      esChaosCi: {},
      pinnacleBuildup: {},
      crossbow: null,
      spirit: {},
      charmBloat: {},
      bondedRunes: {},
      weaponSetSwapAudit: {},
      resistances: {
        policy: "cap_plus_overcap_buffer_no_equalization",
        overcapTargetPct: 15,
        allElementalCapped: true,
        elements: {
          Fire: {
            final: 75,
            total: 95,
            cap: 75,
            overcapBuffer: 20,
            capped: true,
            status: "capped_with_buffer",
          },
          Cold: {
            final: 75,
            total: 95,
            cap: 75,
            overcapBuffer: 20,
            capped: true,
            status: "capped_with_buffer",
          },
          Lightning: {
            final: 75,
            total: 95,
            cap: 75,
            overcapBuffer: 20,
            capped: true,
            status: "capped_with_buffer",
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
        issues: [],
      },
      resOverride: { matches: [], affectedElements: [], affectedSlots: [], warnings: [] },
      unsupportedMods: {
        totalRawCount: 1,
        filteredLowNoiseCount: 0,
        filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
        lowRelevanceCount: 0,
        coreSuspects: [gateSuspect],
        impactful: [],
        gate: { required: true, coreCount: 1, gateKey: "deadbeef1234" },
        confirmPrompts: ["实战中冰晶由自身还是召唤物击碎？"],
        guardrailNotice: "严禁凭空估算倍率。",
      },
      dirtyConfig: { dirtyEntries: [], hiddenActiveCount: 0, inflationToggleCount: 0 },
      paddingEhpSupports: [],
      questRewards: {
        source: "QuestRewards.lua",
        skipped: false,
        checkedCount: 0,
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
        skillName: "Glacial Bolt",
        baseLevel: 19,
        unreservedMana: 600,
        sustainedRecoveryPerSec: 60,
        probeMode: "analytical_curve",
        firstOomLevelDelta: null,
        maxSustainableLevelDelta: 5,
        curve: [],
      },
      qualityBreakpoints: {
        gemsInspected: 2,
        breakpoints: [],
        catalogRuleCount: 30,
        dynamicRuleCount: 0,
        catalogSource: "builtin_fallback",
      },
      incursionLimbs: {
        equippedLimbs: [],
        hasEquippedLimbs: false,
        dehydrated: false,
        baselineDps: 120_000,
        dpsWithoutLimbs: 120_000,
        dpsDependencyPct: 0,
        baselineEhp: 35_000,
        ehpWithoutLimbs: 35_000,
        ehpDependencyPct: 0,
        resistsDropOnDeath: {},
        attrBrickOnDeath: [],
        lostOnDeathWarning: null,
      },
      warnings: [],
    },
    notes: {
      text: "",
      preview: "",
      lineCount: 0,
      rawLength: 0,
      hasNotes: false,
    },
    findings: [],
  };
}

describe("MCP Cookbook projection & grounding integration", () => {
  it("projects cookbookNotes and cookbook_gate fields under 24KB and trims gracefully under tight caps", () => {
    const notes: DiagnoseCookbookNote[] = Array.from({ length: 5 }, (_, idx) => ({
      slug: `advisory-note-${idx + 1}`,
      title: `Advisory Note ${idx + 1}`,
      titleZh: `实测备注 ${idx + 1}`,
      summary: `PoB2 does not simulate mechanic #${idx + 1}; keep gem in setup.`,
      summaryZh: `PoB2 未模拟第 ${idx + 1} 条机制，切勿因面板 0% 变化误删。`,
      category: "support",
      patchVerified: "0.5.5",
      stale: false,
      evidenceTier: "empirical_verified",
      matchedBy: [`skill:note-${idx + 1}`],
    }));

    const diag = makeDiagnoseFixture(notes);
    const projected = projectDiagnoseForMcp(diag, {
      buildId: "bld_test_1",
      maxResponseBytes: 24_576,
    });

    const bytes24k = Buffer.byteLength(JSON.stringify(projected), "utf8");
    assert.ok(bytes24k <= 24_576, `Expected <= 24576 bytes, got ${bytes24k}`);
    assert.ok(Array.isArray(projected.cookbookNotes));
    assert.equal(projected.cookbookNotes.length, 5);

    // Verify coreSuspects keeps cookbookSlug and gateQuestionZh
    const serialized = JSON.stringify(projected);
    assert.ok(serialized.includes("glacial-bolt-crystal-overlap-500ms"));
    assert.ok(serialized.includes("实战中冰晶由自身还是召唤物击碎？"));

    // Tight cap triggers graceful trimming of cookbookNotes without dropping redTextGate
    const tight = projectDiagnoseForMcp(diag, {
      buildId: "bld_test_tight",
      maxResponseBytes: 4_096,
    });
    const tightBytes = Buffer.byteLength(JSON.stringify(tight), "utf8");
    assert.ok(tightBytes <= 4_096, `Expected <= 4096 bytes, got ${tightBytes}`);
    assert.ok(JSON.stringify(tight).includes("deadbeef1234"));
  });

  it("returns Cookbook matches cleanly through groundQuery (backing poe2_ground)", () => {
    const res = groundQuery("verisium manifestations", { limit: 5 });
    assert.equal(res.ok, true);
    assert.ok(res.cookbookCount >= 1);
    assert.ok(res.cookbookEntries.some((e) => e.slug === "verisium-manifestations-unsimulated"));
  });
});
