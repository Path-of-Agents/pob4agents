// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DiagnoseFinding, EnemyEleResistsContext } from "@pob4agents/schema";
import { appendCoreProbeFindings } from "../src/audit/deep_audit_findings.js";
import { parseEnemyEleResists } from "../src/audit/enemy_resist_audit.js";
import {
  detectQualityBreakpoints,
  isExposureQualityStat,
  type QualityBreakpointRule,
} from "../src/audit/quality_breakpoints.js";

function makeEnemyEleResists(
  overrides: Partial<EnemyEleResistsContext> = {},
): EnemyEleResistsContext {
  const baseElem = {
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
  return {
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
    elements: {
      Fire: { ...baseElem },
      Cold: { ...baseElem },
      Lightning: { ...baseElem },
    },
    ...overrides,
  };
}

const OIL_BARRAGE_QUALITY_RULES: readonly QualityBreakpointRule[] = [
  {
    gemPattern: "oil barrage",
    exactGemName: "Oil Barrage",
    grantedEffectId: "OilBarragePlayer",
    statId: "skill_base_oil_exposure_-_to_total_elemental_resistance",
    statLabel: "+1 Oil Exposure -% to Total Elemental Resistance (per 4% Q)",
    valuePerQuality: 0.25,
    isAltQuality: false,
    source: "engine_lua",
  },
  {
    gemPattern: "frost bomb",
    exactGemName: "Frost Bomb",
    grantedEffectId: "FrostBombPlayer",
    statId: "active_skill_all_elemental_exposure_compounding_magnitude_cap",
    statLabel: "+1% Max Compounding Exposure (per 2% Q)",
    valuePerQuality: 0.5,
    isAltQuality: false,
    source: "engine_lua",
  },
];

describe("@pob4agents/analyzer — resistance inversion anti-synergy & negative quality audit", () => {
  it("emits rakiata_exposure_anti_synergy and rakiata_wasted_penetration on Pinnacle Oil Barrage + Rakiata + Forces of Nature", () => {
    const findings: DiagnoseFinding[] = [];
    const enemyEleResists = makeEnemyEleResists();
    assert.ok(parseEnemyEleResists(enemyEleResists) !== null);

    appendCoreProbeFindings(
      { enemyEleResists },
      {
        dpsInflationRatio: 0.92,
        scenarios: {
          Raw: { dps: 1_217_600 },
          PinnacleSustained: { dps: 1_323_478 },
          Burst: { dps: 1_937_100 },
        },
      },
      findings,
    );

    const expFinding = findings.find((f) => f.category === "rakiata_exposure_anti_synergy");
    assert.ok(expFinding !== undefined, "expected rakiata_exposure_anti_synergy");
    assert.equal(expFinding.severity, "warning");
    assert.match(expFinding.message, /先曝晒\/诅咒 → 再抗性反转 → 最后穿透/);
    assert.match(expFinding.message, /Oil Barrage/);
    assert.match(expFinding.message, /ExposureEffectOnSelf=×0\.5/);
    assert.match(expFinding.message, /Pinnacle.*Map Boss.*Mapping/s);

    const penFinding = findings.find((f) => f.category === "rakiata_wasted_penetration");
    assert.ok(penFinding !== undefined, "expected rakiata_wasted_penetration");
    assert.equal(penFinding.severity, "warning");
    assert.match(penFinding.message, /15% Elemental Penetration/);
    assert.match(penFinding.message, /minPen=0%/);

    const invFinding = findings.find((f) => f.category === "panel_inversion_warning");
    assert.ok(invFinding !== undefined, "expected panel_inversion_warning");
    assert.equal(invFinding.severity, "warning");
    assert.match(invFinding.message, /原档脱水后高于原面板 \/ 抗性反转导致目标抗性分档倒挂/);
    assert.match(invFinding.message, /0\.92x/);
    assert.equal(invFinding.details?.causedByResistanceInversion, true);
  });

  it("escalates rakiata_exposure_anti_synergy to critical on Mapping (None) negative pre-inversion resist and detects active curses", () => {
    const findings: DiagnoseFinding[] = [];
    const negElem = {
      baseResist: 0,
      exposureMagnitude: 25,
      rawExposureMagnitude: 25,
      exposureSources: ["Oil Barrage"],
      curseReduction: 20,
      curseSources: ["Elemental Weakness"],
      preInversionResist: -45,
      penetration: 0,
      penetrationMin: 0,
      effectiveResist: 45,
    };
    const enemyEleResists = makeEnemyEleResists({
      enemyIsBoss: "None",
      exposureEffectOnSelf: 1,
      elementalPenetration: 0,
      penetration: { elemental: 0, Fire: 0, Cold: 0, Lightning: 0 },
      activeExposureSources: ["Oil Barrage"],
      activeCurseSources: ["Elemental Weakness"],
      elements: { Fire: negElem, Cold: negElem, Lightning: negElem },
    });

    appendCoreProbeFindings({ enemyEleResists }, { dpsInflationRatio: 1.2 }, findings);

    const expFinding = findings.find((f) => f.category === "rakiata_exposure_anti_synergy");
    assert.ok(expFinding !== undefined);
    assert.equal(expFinding.severity, "critical");
    assert.match(expFinding.message, /Elemental Weakness/);
    assert.match(expFinding.message, /ExposureEffectOnSelf=×1/);
    assert.equal(
      findings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
      "zero penetration must not emit rakiata_wasted_penetration",
    );
    assert.equal(
      findings.some((f) => f.category === "panel_inversion_warning"),
      false,
      "ratio >= 1.0 must not emit panel_inversion_warning",
    );
  });

  it("emits rakiata_wasted_penetration for per-element penetration and stays silent on non-Rakiata or pure physical controls", () => {
    const perElemFindings: DiagnoseFinding[] = [];
    const zeroElem = {
      baseResist: 50,
      exposureMagnitude: 0,
      exposureSources: [],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 50,
      penetration: 0,
      penetrationMin: 0,
      effectiveResist: -50,
    };
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          elementalPenetration: 0,
          penetration: { elemental: 0, Fire: 12, Cold: 0, Lightning: 0 },
          activeExposureSources: [],
          activeCurseSources: [],
          elements: {
            Fire: { ...zeroElem, penetration: 12 },
            Cold: { ...zeroElem },
            Lightning: { ...zeroElem },
          },
        }),
      },
      {},
      perElemFindings,
    );
    const penFinding = perElemFindings.find((f) => f.category === "rakiata_wasted_penetration");
    assert.ok(penFinding !== undefined);
    assert.match(penFinding.message, /12% Fire Penetration/);
    assert.equal(
      perElemFindings.some((f) => f.category === "rakiata_exposure_anti_synergy"),
      false,
    );

    // Non-Rakiata control (hitsInvertEleResChance === 0) with exposure + penetration + panel inversion.
    const noRakFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          hitsInvertEleResChance: 0,
          hasInversion: false,
        }),
      },
      {
        dpsInflationRatio: 0.88,
        scenarios: { Raw: { dps: 88_000 }, PinnacleSustained: { dps: 100_000 } },
      },
      noRakFindings,
    );
    assert.equal(
      noRakFindings.some((f) => f.category === "rakiata_exposure_anti_synergy"),
      false,
    );
    assert.equal(
      noRakFindings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
    );
    const nonRakInv = noRakFindings.find((f) => f.category === "panel_inversion_warning");
    assert.ok(nonRakInv !== undefined);
    assert.equal(nonRakInv.details?.causedByResistanceInversion, false);

    // Pure non-elemental control (0% elemental damage share).
    const purePhysFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          hasElementalDamage: false,
          elementalDamageSharePct: 0,
        }),
      },
      {},
      purePhysFindings,
    );
    assert.equal(
      purePhysFindings.some((f) => f.category === "rakiata_exposure_anti_synergy"),
      false,
    );
    assert.equal(
      purePhysFindings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
    );
  });

  it("suppresses Oil Barrage Q20->Q30 upgrade and emits rakiata_negative_quality_synergy on non-Gemling Rakiata, while keeping non-Rakiata and Gemling untouched", () => {
    const groups = [
      {
        label: "Oil Barrage Main",
        enabled: true,
        gems: [
          {
            nameSpec: "Oil Barrage",
            skillId: "OilBarragePlayer",
            quality: 20,
            enabled: true,
          },
        ],
      },
    ];

    // 1. Non-Gemling + Rakiata's Flow -> suppress positive Q20->Q30 upgrade & record negativeSynergy.
    const rakAudit = detectQualityBreakpoints(groups, {
      qualityRules: OIL_BARRAGE_QUALITY_RULES,
      useAltGemQualityStats: false,
      hitsInvertEleResChance: 1,
    });
    assert.equal(rakAudit.breakpoints.length, 0);
    assert.equal(rakAudit.negativeSynergies?.length, 1);
    assert.equal(rakAudit.negativeSynergies?.[0]?.gemName, "Oil Barrage");
    assert.equal(rakAudit.negativeSynergies?.[0]?.currentFloorValue, 5);
    assert.equal(rakAudit.negativeSynergies?.[0]?.recommendedDirection, "lower_quality_or_0q");

    const rakFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      { enemyEleResists: makeEnemyEleResists() },
      {},
      rakFindings,
      0,
      0,
      false,
      false,
      rakAudit,
    );
    const negQFinding = rakFindings.find((f) => f.category === "rakiata_negative_quality_synergy");
    assert.ok(negQFinding !== undefined, "expected rakiata_negative_quality_synergy");
    assert.equal(negQFinding.severity, "warning");
    assert.match(negQFinding.message, /Oil Barrage/);
    assert.match(negQFinding.message, /0Q/);

    // 2. Non-Rakiata control -> positive Q20->Q30 breakpoint remains intact.
    const noRakAudit = detectQualityBreakpoints(groups, {
      qualityRules: OIL_BARRAGE_QUALITY_RULES,
      useAltGemQualityStats: false,
      hitsInvertEleResChance: 0,
    });
    assert.equal(noRakAudit.breakpoints.length, 1);
    assert.equal(noRakAudit.breakpoints[0]?.gemName, "Oil Barrage");
    assert.equal(noRakAudit.breakpoints[0]?.nextExactBreakpointQuality, 24);
    assert.equal(noRakAudit.negativeSynergies, undefined);

    // 3. Gemling Advanced Thaumaturgy (useAltGemQualityStats=true) -> must NOT falsely suppress or emit.
    const gemlingAudit = detectQualityBreakpoints(groups, {
      qualityRules: OIL_BARRAGE_QUALITY_RULES,
      useAltGemQualityStats: true,
      hitsInvertEleResChance: 1,
    });
    assert.equal(gemlingAudit.breakpoints.length, 1);
    assert.equal(gemlingAudit.negativeSynergies, undefined);
    const gemlingFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      { enemyEleResists: makeEnemyEleResists() },
      {},
      gemlingFindings,
      0,
      0,
      false,
      false,
      gemlingAudit,
    );
    assert.equal(
      gemlingFindings.some((f) => f.category === "rakiata_negative_quality_synergy"),
      false,
    );

    // 4. Principled exposure quality stat classifier checks.
    assert.equal(
      isExposureQualityStat("skill_base_oil_exposure_-_to_total_elemental_resistance"),
      true,
    );
    assert.equal(
      isExposureQualityStat("active_skill_all_elemental_exposure_compounding_magnitude_cap"),
      true,
    );
    assert.equal(isExposureQualityStat("inflict_exposure_on_hit_%_chance"), true);
    assert.equal(isExposureQualityStat("base_skill_buff_fire_damage_resistance_%_to_apply"), false);
    assert.equal(isExposureQualityStat("base_reduce_enemy_cold_resistance_%"), false);
    assert.equal(isExposureQualityStat("exposure_duration_+%"), false);
  });
});
