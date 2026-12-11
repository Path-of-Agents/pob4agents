// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import { DEFAULT_MCP_MAX_RESPONSE_BYTES } from "../src/config.js";
import {
  type DiagnoseBuildOutput,
  projectDiagnoseForMcp,
} from "../src/tools/diagnose_projection.js";
import { projectInspectForMcp } from "../src/tools/inspect_projection.js";

function makeRakiataAuditPayload(): DiagnoseBuildOutput["audit"] {
  const elem = {
    baseResist: 50,
    exposureMagnitude: 12,
    rawExposureMagnitude: 25,
    exposureSources: ["Oil Barrage"],
    curseReduction: 0,
    curseSources: [],
    preInversionResist: 38,
    penetration: 15,
    penetrationMin: 0,
    effectiveResist: -38,
  };
  const resElem = {
    final: 75,
    total: 95,
    cap: 75,
    overcapBuffer: 20,
    capped: true,
    status: "capped_with_buffer" as const,
  };
  const stamp = {
    pob2Version: "0.23.1",
    gamePatch: "0.5.5",
    targetGamePatch: "0.5.5",
    treeVersion: "0_5",
    patchMismatch: false,
    reviewStatus: "ok" as const,
  };
  return {
    ok: true,
    game: "poe2",
    pob2Version: "0.23.1",
    gamePatch: "0.5.5",
    versionStamp: stamp,
    redTextGate: { required: false, coreCount: 0, gateKey: "none" },
    dehydration: {
      dpsInflationRatio: 0.92,
      ehpInflationRatio: 1.0,
      scenarios: {
        Raw: { dps: 1_217_600, totalEhp: 42_000 },
        PinnacleSustained: { dps: 1_323_478, totalEhp: 42_000 },
      },
    },
    conversion: {},
    tabulateAttribution: [],
    armour: {},
    deflection: {},
    block: {},
    esChaosCi: {},
    pinnacleBuildup: {},
    crossbow: null,
    spirit: { total: 180, unreserved: 30, overloaded: false, reservations: [] },
    charmBloat: {},
    bondedRunes: {},
    weaponSetSwapAudit: {},
    enemyEleResists: {
      enemyIsBoss: "Pinnacle",
      exposureEffectOnSelf: 0.5,
      hitsInvertEleResChance: 1,
      hasInversion: true,
      elementalPenetration: 15,
      penetration: { elemental: 15, Fire: 15, Cold: 15, Lightning: 15 },
      hasElementalDamage: true,
      elementalDamageSharePct: 88,
      activeExposureSources: ["Oil Barrage"],
      activeCurseSources: [],
      elements: { Fire: elem, Cold: elem, Lightning: elem },
    },
    resistances: {
      policy: "cap_plus_overcap_buffer_no_equalization",
      overcapTargetPct: 15,
      elements: {
        Fire: resElem,
        Cold: resElem,
        Lightning: resElem,
        Chaos: { ...resElem, final: 100, total: 100, cap: 100, status: "healthy" },
      },
      allElementalCapped: true,
      issues: [],
    },
    resOverride: { matches: [], affectedElements: [], affectedSlots: [], warnings: [] },
    unsupportedMods: {
      totalRawCount: 0,
      filteredLowNoiseCount: 0,
      filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
      coreSuspects: [],
      impactful: [],
      lowRelevanceCount: 0,
      gate: { required: false, coreCount: 0, gateKey: "none" },
      confirmPrompts: [],
      guardrailNotice: "None",
    },
    dirtyConfig: { dirtyEntries: [], hiddenActiveCount: 0, inflationToggleCount: 0 },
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
      lineageGemsUsed: [],
      standardSupportsRepeatedAcrossGroupsAllowed: true,
      conflicts: [],
    },
    manaSustainability: {
      skillName: "Oil Barrage",
      baseLevel: 20,
      unreservedMana: 400,
      sustainedRecoveryPerSec: 120,
      probeMode: "analytical_curve",
      curve: [],
      firstOomLevelDelta: null,
      maxSustainableLevelDelta: 10,
    },
    qualityBreakpoints: {
      gemsInspected: 2,
      breakpoints: [],
      negativeSynergies: [
        {
          gemName: "Oil Barrage",
          groupIndex: 1,
          currentQuality: 20,
          statLabel: "+1 Oil Exposure (per 4% Q)",
          statId: "skill_base_oil_exposure_-_to_total_elemental_resistance",
          valuePerQuality: 0.25,
          isAltQuality: false,
          qualitySource: "skill_inherent_quality",
          currentFloorValue: 5,
          reason: "resistance_inversion_exposure_anti_synergy",
          recommendedDirection: "lower_quality_or_0q",
        },
      ],
      catalogRuleCount: 10,
      dynamicRuleCount: 10,
      catalogSource: "engine_lua",
    },
    incursionLimbs: {
      equippedLimbs: [],
      hasEquippedLimbs: false,
      dehydrated: false,
      baselineDps: 1_937_100,
      dpsWithoutLimbs: 1_937_100,
      dpsDependencyPct: 0,
      baselineEhp: 42_000,
      ehpWithoutLimbs: 42_000,
      ehpDependencyPct: 0,
      resistsDropOnDeath: {},
      attrBrickOnDeath: [],
      lostOnDeathWarning: null,
    },
    warnings: [],
  };
}

function makeRakiataDiagnoseOutput(): DiagnoseBuildOutput {
  const stamp = {
    pob2Version: "0.23.1",
    gamePatch: "0.5.5",
    targetGamePatch: "0.5.5",
    treeVersion: "0_5",
    patchMismatch: false,
    reviewStatus: "ok" as const,
  };
  const findings = [
    {
      category: "rakiata_exposure_anti_synergy",
      severity: "warning" as const,
      code: "rakiata_exposure_anti_synergy",
      message:
        "抗性反转 (100% HitsInvertEleResChance) 与 Exposure [Oil Barrage] 冲突 — 先曝晒/诅咒 → 再抗性反转 → 最后穿透。",
    },
    {
      category: "rakiata_wasted_penetration",
      severity: "warning" as const,
      code: "rakiata_wasted_penetration",
      message: "抗性反转导致主技能 15% Elemental Penetration 被 minPen=0% 下限截断而浪费。",
    },
    {
      category: "panel_inversion_warning",
      severity: "warning" as const,
      code: "panel_inversion_warning",
      message:
        "原档脱水后高于原面板 / 抗性反转导致目标抗性分档倒挂：Raw 1217600 < PinnacleSustained 1323478 (0.92x)。",
    },
    {
      category: "rakiata_negative_quality_synergy",
      severity: "warning" as const,
      code: "rakiata_negative_quality_synergy",
      message: "抗性反转下曝晒品质为负收益：`Oil Barrage` (Q20)，已抑制 Q20->Q30 正向断点推荐。",
    },
  ];
  return {
    ok: true,
    game: "poe2",
    pob2Version: "0.23.1",
    gamePatch: "0.5.5",
    versionStamp: stamp,
    redTextGate: { required: false, coreCount: 0, gateKey: "none" },
    summary: {
      ok: true,
      game: "poe2",
      pob2Version: "0.23.1",
      gamePatch: "0.5.5",
      versionStamp: stamp,
      build: {
        level: 97,
        classId: 10,
        className: "Monk",
        ascendClassName: "Martial Artist",
        treeVersion: "0_5",
      },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1_937_100,
      totalEhp: 42_000,
      life: 1,
      spirit: 180,
      offence: { CombinedDPS: 1_937_100 },
      defence: {
        EnergyShield: 6500,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 100,
      },
      coreStats: { CombinedDPS: 1_937_100 },
      warnings: [],
    },
    audit: makeRakiataAuditPayload(),
    cookbookNotes: [],
    notes: { text: "", preview: "", lineCount: 0, rawLength: 0, hasNotes: false },
    findings,
  };
}

describe("@pob4agents/pob2-mcp — enemyEleResists & statSet projection budgets", () => {
  it("preserves enemyEleResists and all 4 inversion findings under 24KB and respects 2.5KB ceiling", () => {
    const diag = makeRakiataDiagnoseOutput();

    const projected24k = projectDiagnoseForMcp(diag, {
      buildId: "bld_rakiata_oil",
      maxResponseBytes: DEFAULT_MCP_MAX_RESPONSE_BYTES,
    });
    const bytes24k = Buffer.byteLength(JSON.stringify(projected24k), "utf8");
    assert.ok(bytes24k <= DEFAULT_MCP_MAX_RESPONSE_BYTES, `24KB exceeded: ${bytes24k}`);
    assert.ok(isRecord(projected24k.audit));
    assert.ok(isRecord(projected24k.audit.enemyEleResists));
    assert.equal(projected24k.audit.enemyEleResists.hitsInvertEleResChance, 1);
    assert.equal(projected24k.audit.enemyEleResists.enemyIsBoss, "Pinnacle");
    assert.equal(projected24k.audit.qualityNegativeSynergyCount, 1);

    assert.ok(isUnknownArray(projected24k.findings));
    const cats = new Set(
      projected24k.findings
        .filter((f): f is Record<string, unknown> => isRecord(f))
        .map((f) => String(f.category ?? "")),
    );
    assert.equal(cats.has("rakiata_exposure_anti_synergy"), true);
    assert.equal(cats.has("rakiata_wasted_penetration"), true);
    assert.equal(cats.has("panel_inversion_warning"), true);
    assert.equal(cats.has("rakiata_negative_quality_synergy"), true);

    const projectedTight = projectDiagnoseForMcp(diag, {
      buildId: "bld_rakiata_oil",
      maxResponseBytes: 2560,
    });
    const bytesTight = Buffer.byteLength(JSON.stringify(projectedTight), "utf8");
    assert.ok(bytesTight <= 2560, `2.5KB budget exceeded: ${bytesTight}`);

    // Single-element penetration (elementalPenetration=0, Fire=12) without inversion/exposure/curse
    // must still keep audit.enemyEleResists and preserve per-element penetration.
    const baseAudit = makeRakiataAuditPayload();
    const zeroElem = {
      baseResist: 50,
      exposureMagnitude: 0,
      exposureSources: [],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 50,
      penetration: 0,
      penetrationMin: 0,
      effectiveResist: 50,
    };
    const singlePenDiag: DiagnoseBuildOutput = {
      ...diag,
      findings: [],
      audit: {
        ...baseAudit,
        enemyEleResists: {
          enemyIsBoss: "Pinnacle",
          exposureEffectOnSelf: 0.5,
          hitsInvertEleResChance: 0,
          hasInversion: false,
          elementalPenetration: 0,
          penetration: { elemental: 0, Fire: 12, Cold: 0, Lightning: 0 },
          hasElementalDamage: true,
          elementalDamageSharePct: 100,
          activeExposureSources: [],
          activeCurseSources: [],
          elements: {
            Fire: { ...zeroElem, penetration: 12, effectiveResist: 38 },
            Cold: { ...zeroElem },
            Lightning: { ...zeroElem },
          },
        },
      },
    };
    const singlePenProjected = projectDiagnoseForMcp(singlePenDiag, {
      buildId: "bld_single_pen",
      maxResponseBytes: DEFAULT_MCP_MAX_RESPONSE_BYTES,
    });
    assert.ok(isRecord(singlePenProjected.audit));
    assert.ok(isRecord(singlePenProjected.audit.enemyEleResists));
    assert.equal(singlePenProjected.audit.enemyEleResists.elementalPenetration, 0);
    assert.ok(isRecord(singlePenProjected.audit.enemyEleResists.penetration));
    assert.equal(singlePenProjected.audit.enemyEleResists.penetration.Fire, 12);
    assert.equal(singlePenProjected.audit.enemyEleResists.penetration.Cold, 0);
  });

  it("preserves multi-statSet metadata on inspect(view='skills') even under aggressive budget trimming", () => {
    const bloatedSkills: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      view: "skills",
      mainSocketGroup: 1,
      activeSkillDetails: [
        {
          groupIndex: 1,
          gemIndex: 1,
          isMainGroup: true,
          name: "Oil Barrage",
          level: 20,
          gemQuality: 20,
          statSetIndex: 1,
          statSetLabel: "Base",
          statSetCount: 3,
          availableStatSets: [
            { index: 1, label: "Base" },
            { index: 2, label: "Oil Ground" },
            { index: 3, label: "Empowered" },
          ],
          inherentQualityStats: [],
          gemlingAltQualityStats: [],
          qualitySourceNote: "note",
        },
      ],
      groups: [
        {
          index: 1,
          label: "Oil Barrage",
          enabled: true,
          statSetIndex: 1,
          statSetLabel: "Base",
          statSetCount: 3,
          gems: [
            {
              name: "Oil Barrage",
              level: 20,
              quality: 20,
              enabled: true,
              support: false,
              statSetIndex: 1,
              statSetLabel: "Base",
              statSetCount: 3,
              availableStatSets: [
                { index: 1, label: "Base" },
                { index: 2, label: "Oil Ground" },
                { index: 3, label: "Empowered" },
              ],
              verbosePad: "x".repeat(500),
            },
          ],
        },
        ...Array.from({ length: 20 }, (_, i) => ({
          index: i + 2,
          label: `Utility ${i + 2}`,
          enabled: true,
          gems: [{ name: `Utility Gem ${i + 2}`, level: 20, quality: 0, pad: "p".repeat(250) }],
        })),
      ],
    };

    const projected = projectInspectForMcp("skills", bloatedSkills, 4096);
    const bytes = Buffer.byteLength(JSON.stringify(projected), "utf8");
    assert.ok(bytes <= 4096, `4KB skills budget exceeded: ${bytes}`);
    assert.ok(isUnknownArray(projected.activeSkillDetails));
    const oilDetail = projected.activeSkillDetails[0];
    assert.ok(isRecord(oilDetail));
    assert.equal(oilDetail.statSetIndex, 1);
    assert.equal(oilDetail.statSetLabel, "Base");
    assert.equal(oilDetail.statSetCount, 3);
    assert.ok(isUnknownArray(projected.groups));
    const mainGrp = projected.groups[0];
    assert.ok(isRecord(mainGrp));
    assert.equal(mainGrp.statSetIndex, 1);
    assert.equal(mainGrp.statSetLabel, "Base");
  });
});
