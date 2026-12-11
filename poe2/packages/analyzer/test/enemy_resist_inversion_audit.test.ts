// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DiagnoseFinding, EnemyEleResistsContext } from "@pob4agents/schema";
import { appendCoreProbeFindings } from "../src/audit/deep_audit_findings.js";
import {
  getEffectiveInversionChance,
  parseEnemyEleResists,
} from "../src/audit/enemy_resist_audit.js";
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

    // Pure non-elemental control (0% elemental damage share) — even with panel inversion < 1.0,
    // must NOT attribute panel_inversion_warning to resistance inversion.
    const purePhysFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          hasElementalDamage: false,
          elementalDamageSharePct: 0,
        }),
      },
      {
        dpsInflationRatio: 0.85,
        scenarios: { Raw: { dps: 85_000 }, PinnacleSustained: { dps: 100_000 } },
      },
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
    const purePhysInv = purePhysFindings.find((f) => f.category === "panel_inversion_warning");
    assert.ok(purePhysInv !== undefined);
    assert.equal(purePhysInv.details?.causedByResistanceInversion, false);
    assert.doesNotMatch(purePhysInv.message, /抗性反转导致目标抗性分档倒挂/);
  });

  it("handles negative penetrationMin (-50), partial inversion (0.15), and ignoresResistance elements accurately", () => {
    // 1. Negative minPen (-50): -pre (-38) > -50 -> penetration IS active on inverted branch; no wasted pen warning.
    const negMinPenElem = {
      baseResist: 50,
      exposureMagnitude: 12,
      rawExposureMagnitude: 25,
      exposureSources: ["Oil Barrage"],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 38,
      penetration: 15,
      penetrationMin: -50,
      effectiveResist: -50,
    };
    const negMinPenFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          elements: {
            Fire: { ...negMinPenElem },
            Cold: { ...negMinPenElem },
            Lightning: { ...negMinPenElem },
          },
        }),
      },
      {},
      negMinPenFindings,
    );
    assert.equal(
      negMinPenFindings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
      "penetration active down to minPen=-50 must not falsely report wasted penetration",
    );

    // 2. Partial inversion (hitsInvertEleResChance = 0.15): wording scopes waste to 15% inverted hit share.
    const partialFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          hitsInvertEleResChance: 0.15,
          activeExposureSources: [],
          elements: {
            Fire: {
              baseResist: 50,
              exposureMagnitude: 0,
              exposureSources: [],
              curseReduction: 0,
              curseSources: [],
              preInversionResist: 50,
              penetration: 15,
              penetrationMin: 0,
              effectiveResist: 22.25,
            },
            Cold: {
              baseResist: 50,
              exposureMagnitude: 0,
              exposureSources: [],
              curseReduction: 0,
              curseSources: [],
              preInversionResist: 50,
              penetration: 15,
              penetrationMin: 0,
              effectiveResist: 22.25,
            },
            Lightning: {
              baseResist: 50,
              exposureMagnitude: 0,
              exposureSources: [],
              curseReduction: 0,
              curseSources: [],
              preInversionResist: 50,
              penetration: 15,
              penetrationMin: 0,
              effectiveResist: 22.25,
            },
          },
        }),
      },
      {},
      partialFindings,
    );
    const partialPen = partialFindings.find((f) => f.category === "rakiata_wasted_penetration");
    assert.ok(partialPen !== undefined, "expected partial-inversion wasted penetration finding");
    assert.match(partialPen.message, /在反转命中占比（15%）上/);
    assert.match(partialPen.message, /其余非反转命中占比（85%）穿透仍生效/);
    assert.doesNotMatch(partialPen.message, /完全浪费/);

    // 3. All elements ignore resistance -> skip anti-synergy & wasted pen, and do not blame inversion on panel flip.
    const ignoredElem = {
      baseResist: 50,
      exposureMagnitude: 12,
      rawExposureMagnitude: 25,
      exposureSources: ["Oil Barrage"],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 38,
      penetration: 15,
      penetrationMin: 0,
      effectiveResist: 0,
      ignoresResistance: true,
    };
    const allIgnoreFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          elements: {
            Fire: { ...ignoredElem },
            Cold: { ...ignoredElem },
            Lightning: { ...ignoredElem },
          },
        }),
      },
      { dpsInflationRatio: 0.9 },
      allIgnoreFindings,
    );
    assert.equal(
      allIgnoreFindings.some((f) => f.category === "rakiata_exposure_anti_synergy"),
      false,
    );
    assert.equal(
      allIgnoreFindings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
    );
    const ignoreInv = allIgnoreFindings.find((f) => f.category === "panel_inversion_warning");
    assert.ok(ignoreInv !== undefined);
    assert.equal(ignoreInv.details?.causedByResistanceInversion, false);

    // 4. Partial element ignore: Fire ignores resistance, Cold does not -> only Cold is flagged.
    const partialIgnoreFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          elementalPenetration: 0,
          penetration: { elemental: 0, Fire: 15, Cold: 12, Lightning: 0 },
          activeExposureSources: ["Fire Exposure", "Frost Bomb"],
          elements: {
            Fire: { ...ignoredElem, exposureSources: ["Fire Exposure"] },
            Cold: {
              baseResist: 50,
              exposureMagnitude: 12,
              rawExposureMagnitude: 24,
              exposureSources: ["Frost Bomb"],
              curseReduction: 0,
              curseSources: [],
              preInversionResist: 38,
              penetration: 12,
              penetrationMin: 0,
              effectiveResist: -38,
            },
            Lightning: {
              baseResist: 50,
              exposureMagnitude: 0,
              exposureSources: [],
              curseReduction: 0,
              curseSources: [],
              preInversionResist: 50,
              penetration: 0,
              penetrationMin: 0,
              effectiveResist: -50,
            },
          },
        }),
      },
      {},
      partialIgnoreFindings,
    );
    const partialIgnoreExp = partialIgnoreFindings.find(
      (f) => f.category === "rakiata_exposure_anti_synergy",
    );
    assert.ok(partialIgnoreExp !== undefined);
    assert.deepEqual(partialIgnoreExp.details?.affectedElements, ["Cold"]);
    assert.deepEqual(partialIgnoreExp.details?.exposureSources, ["Frost Bomb"]);
    const partialIgnorePen = partialIgnoreFindings.find(
      (f) => f.category === "rakiata_wasted_penetration",
    );
    assert.ok(partialIgnorePen !== undefined);
    assert.deepEqual(partialIgnorePen.details?.wastedElements, ["Cold"]);
    assert.match(partialIgnorePen.message, /12% Cold Penetration/);
  });

  it("handles zero-resist inherent limit, both-branch blocked partial inversion, <=0.5 advisory exposure, and pure DoT zero-hit gate", () => {
    // 5. Zero-resist boundary (preInversionResist === 0, penetrationMin === 0):
    // must attribute to PoB2's inherent resist > minPen rule rather than solely inversion.
    const zeroPreElem = {
      baseResist: 0,
      exposureMagnitude: 0,
      exposureSources: [],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 0,
      penetration: 15,
      penetrationMin: 0,
      effectiveResist: 0,
    };
    const zeroPreFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          enemyIsBoss: "None",
          exposureEffectOnSelf: 1,
          activeExposureSources: [],
          elements: {
            Fire: { ...zeroPreElem },
            Cold: { ...zeroPreElem },
            Lightning: { ...zeroPreElem },
          },
        }),
      },
      {},
      zeroPreFindings,
    );
    const zeroPrePen = zeroPreFindings.find((f) => f.category === "rakiata_wasted_penetration");
    assert.ok(zeroPrePen !== undefined);
    assert.equal(zeroPrePen.details?.zeroResistInherentLimit, true);
    assert.match(zeroPrePen.message, /PoB2 固有穿透规则/);
    assert.match(zeroPrePen.message, /并非仅由抗性反转造成/);

    // 6. Partial inversion (0.15) where non-inverted branch ALSO fails resist > minPen (pre=5, minPen=10):
    // must report both branches blocked and must NOT claim non-inverted hits still use penetration.
    const bothBlockedElem = {
      baseResist: 5,
      exposureMagnitude: 0,
      exposureSources: [],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: 5,
      penetration: 15,
      penetrationMin: 10,
      effectiveResist: 3.5,
    };
    const bothBlockedFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          hitsInvertEleResChance: 0.15,
          activeExposureSources: [],
          elements: {
            Fire: { ...bothBlockedElem },
            Cold: { ...bothBlockedElem },
            Lightning: { ...bothBlockedElem },
          },
        }),
      },
      {},
      bothBlockedFindings,
    );
    const bothBlockedPen = bothBlockedFindings.find(
      (f) => f.category === "rakiata_wasted_penetration",
    );
    assert.ok(bothBlockedPen !== undefined);
    assert.deepEqual(bothBlockedPen.details?.nonInvertedPenActiveElements, []);
    assert.deepEqual(bothBlockedPen.details?.nonInvertedPenBlockedElements, [
      "Fire",
      "Cold",
      "Lightning",
    ]);
    assert.match(bothBlockedPen.message, /两端穿透均未生效/);
    assert.doesNotMatch(bothBlockedPen.message, /穿透仍生效/);

    // 7. Partial inversion (0.15 <= 0.5) with negative pre-inversion resist:
    // stays advisory (not critical) and does not assert net DPS loss.
    const partialExpElem = {
      baseResist: 0,
      exposureMagnitude: 25,
      rawExposureMagnitude: 25,
      exposureSources: ["Oil Barrage"],
      curseReduction: 0,
      curseSources: [],
      preInversionResist: -25,
      penetration: 0,
      penetrationMin: 0,
      effectiveResist: -17.5,
    };
    const partialExpFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      {
        enemyEleResists: makeEnemyEleResists({
          enemyIsBoss: "None",
          exposureEffectOnSelf: 1,
          hitsInvertEleResChance: 0.15,
          elementalPenetration: 0,
          penetration: { elemental: 0, Fire: 0, Cold: 0, Lightning: 0 },
          elements: {
            Fire: { ...partialExpElem },
            Cold: { ...partialExpElem },
            Lightning: { ...partialExpElem },
          },
        }),
      },
      {},
      partialExpFindings,
    );
    const partialExp = partialExpFindings.find(
      (f) => f.category === "rakiata_exposure_anti_synergy",
    );
    assert.ok(partialExp !== undefined);
    assert.equal(partialExp.severity, "advisory");
    assert.equal(partialExp.details?.isNetNegativeExposureDirection, false);
    assert.match(partialExp.message, /未导致总 DPS 倒扣/);

    // 8. Pure DoT / zero-hit main skill (hasHitDamage: false, elementalDamageSharePct omitted):
    // must suppress ALL inversion anti-synergy / wasted-pen / panel-inversion attribution.
    const dotCtx = makeEnemyEleResists({
      hasHitDamage: false,
      hasElementalDamage: false,
    });
    const dotCtxNoShare: EnemyEleResistsContext = {
      enemyIsBoss: dotCtx.enemyIsBoss,
      exposureEffectOnSelf: dotCtx.exposureEffectOnSelf,
      hitsInvertEleResChance: dotCtx.hitsInvertEleResChance,
      hasInversion: dotCtx.hasInversion,
      elementalPenetration: dotCtx.elementalPenetration,
      penetration: dotCtx.penetration,
      hasHitDamage: false,
      hasElementalDamage: false,
      activeExposureSources: dotCtx.activeExposureSources,
      activeCurseSources: dotCtx.activeCurseSources,
      elements: dotCtx.elements,
    };
    assert.equal(getEffectiveInversionChance(dotCtxNoShare), 0);
    const dotFindings: DiagnoseFinding[] = [];
    appendCoreProbeFindings(
      { enemyEleResists: dotCtxNoShare },
      { dpsInflationRatio: 0.85 },
      dotFindings,
    );
    assert.equal(
      dotFindings.some((f) => f.category === "rakiata_exposure_anti_synergy"),
      false,
    );
    assert.equal(
      dotFindings.some((f) => f.category === "rakiata_wasted_penetration"),
      false,
    );
    const dotInv = dotFindings.find((f) => f.category === "panel_inversion_warning");
    assert.ok(dotInv !== undefined);
    assert.equal(dotInv.details?.causedByResistanceInversion, false);
  });

  it("suppresses Oil Barrage Q20->Q30 exposure upgrade under Rakiata (including Gemling) while preserving non-exposure altQualityStats", () => {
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
    const gemlingRules: readonly QualityBreakpointRule[] = [
      ...OIL_BARRAGE_QUALITY_RULES,
      {
        gemPattern: "oil barrage",
        exactGemName: "Oil Barrage",
        grantedEffectId: "OilBarragePlayer",
        statId: "charge_skip_consume_chance_%",
        statLabel: "+1% Charge Skip Consume Chance (per 2% Q)",
        valuePerQuality: 0.5,
        isAltQuality: true,
        source: "engine_lua",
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

    // 3. Gemling Advanced Thaumaturgy (useAltGemQualityStats=true) adds altQualityStats ON TOP OF
    // inherent qualityStats (CalcTools.lua:138-153): inherent exposure is STILL suppressed into
    // negativeSynergies while non-exposure altQualityStats stay in breakpoints.
    const gemlingAudit = detectQualityBreakpoints(groups, {
      qualityRules: gemlingRules,
      useAltGemQualityStats: true,
      hitsInvertEleResChance: 1,
    });
    assert.equal(gemlingAudit.negativeSynergies?.length, 1);
    assert.equal(
      gemlingAudit.negativeSynergies?.[0]?.statId,
      "skill_base_oil_exposure_-_to_total_elemental_resistance",
    );
    assert.equal(gemlingAudit.negativeSynergies?.[0]?.isAltQuality, false);
    assert.equal(gemlingAudit.breakpoints.length, 1);
    assert.equal(gemlingAudit.breakpoints[0]?.statId, "charge_skip_consume_chance_%");
    assert.equal(gemlingAudit.breakpoints[0]?.isAltQuality, true);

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
      true,
    );

    // 4. Partial inversion <= 0.5 (0.15 and exact 0.5 boundary), pure DoT (hasHitDamage=false),
    // and all-ignored-resist contexts must NOT suppress exposure quality breakpoints.
    for (const invChance of [0.15, 0.5]) {
      const partialQAudit = detectQualityBreakpoints(groups, {
        qualityRules: OIL_BARRAGE_QUALITY_RULES,
        useAltGemQualityStats: false,
        hitsInvertEleResChance: invChance,
      });
      assert.equal(partialQAudit.breakpoints.length, 1);
      assert.equal(partialQAudit.negativeSynergies, undefined);
    }
    const overHalfAudit = detectQualityBreakpoints(groups, {
      qualityRules: OIL_BARRAGE_QUALITY_RULES,
      useAltGemQualityStats: false,
      hitsInvertEleResChance: 0.51,
    });
    assert.equal(overHalfAudit.breakpoints.length, 0);
    assert.equal(overHalfAudit.negativeSynergies?.length, 1);

    const allIgnoreCtx = makeEnemyEleResists({
      elements: {
        Fire: {
          ...makeEnemyEleResists().elements.Fire,
          effectiveResist: 0,
          ignoresResistance: true,
        },
        Cold: {
          ...makeEnemyEleResists().elements.Cold,
          effectiveResist: 0,
          ignoresResistance: true,
        },
        Lightning: {
          ...makeEnemyEleResists().elements.Lightning,
          effectiveResist: 0,
          ignoresResistance: true,
        },
      },
    });
    assert.equal(getEffectiveInversionChance(allIgnoreCtx), 0);
    const allIgnoreQAudit = detectQualityBreakpoints(groups, {
      qualityRules: OIL_BARRAGE_QUALITY_RULES,
      useAltGemQualityStats: false,
      hitsInvertEleResChance: getEffectiveInversionChance(allIgnoreCtx),
    });
    assert.equal(allIgnoreQAudit.breakpoints.length, 1);
    assert.equal(allIgnoreQAudit.negativeSynergies, undefined);

    // 5. Principled exposure quality stat classifier checks.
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
