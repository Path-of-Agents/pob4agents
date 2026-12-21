// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AblateCandidate,
  type AblateRow,
  auditCampaignQuestRewards,
  auditDirtyConfigAttribution,
  createTransportWorkerAdapter,
  detectQualityBreakpoints,
  diagnoseBuild,
  evaluateManaSustainabilityCurve,
  evaluateResistancesCapOvercap,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { scanResOverrideLinesInItems } from "@pob4agents/build-import/pure";
import { ok } from "@pob4agents/core";
import {
  type DiagnoseFinding,
  DiagnoseOutputSchema,
  type SquireSummary,
  type UnsupportedModsAudit,
} from "@pob4agents/schema";
import { computeTreeHealthHints } from "@pob4agents/solvers";
import { annotateAblateBlindspots } from "../src/ablate/blindspots.js";
import { computeCalcConfidence } from "../src/audit/calc_confidence.js";
import { evaluateCampaignResistCaveat } from "../src/audit/campaign_resist_caveat.js";
import { appendExtensionFindings } from "../src/audit/deep_audit_findings.js";
import { assembleDeepAuditBasePayload } from "../src/audit/deep_audit_payload.js";

function makeEmptyUnsupportedMods(
  overrides: Partial<UnsupportedModsAudit> = {},
): UnsupportedModsAudit {
  return {
    totalRawCount: 0,
    filteredLowNoiseCount: 0,
    filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
    lowRelevanceCount: 0,
    coreSuspects: [],
    impactful: [],
    gate: { required: false, coreCount: 0, gateKey: null },
    confirmPrompts: [],
    guardrailNotice: "notice",
    ...overrides,
  };
}

describe("diagnose calcConfidence, red_text nodeId passthrough, ablate blindspotNote, campaign resist & current OOM", () => {
  it("passes nodeId through red_text triage for passive nodes and indexes 0-delta ablate blindspots", () => {
    const audit = triageRedTextProbe({
      activeWeaponSet: 1,
      passives: [
        {
          nodeId: 54321,
          dn: "Mystic Harvest",
          nodeType: "Keystone",
          allocMode: 0,
          line: "Gain 20% of Damage as Extra Chaos Damage when triggered",
        },
      ],
      items: [
        {
          slot: "Helmet",
          itemName: "Crown of Eyes",
          rarity: "UNIQUE",
          line: "Trigger level 20 Eye of Winter on Hit",
        },
      ],
      unsimulatedSkills: [
        {
          skillName: "Cast on Minion Death",
          reason: "PoB2 does not simulate minion death trigger energy loop",
        },
      ],
    });

    const passiveEntry = [...audit.coreSuspects, ...audit.impactful].find(
      (e) => e.sourceKind === "keystone",
    );
    assert.ok(passiveEntry !== undefined);
    assert.equal(passiveEntry.nodeId, 54321);

    const candidates: AblateCandidate[] = [
      {
        id: "node:54321",
        kind: "node",
        label: "Mystic Harvest",
        spec: { treeNode: 54321, treeAction: "remove" },
      },
      {
        id: "item:helmet",
        kind: "item",
        label: "Helmet: Crown of Eyes",
        detail: "Helmet",
        spec: { unequipSlot: "Helmet" },
      },
      {
        id: "gem:1:1",
        kind: "gem",
        label: "Meta / Cast on Minion Death",
        spec: { gemGroup: 1, gemIndex: 1, gemEnabled: false },
      },
      {
        id: "node:99999",
        kind: "node",
        label: "Heart of Oak",
        spec: { treeNode: 99999, treeAction: "remove" },
      },
      {
        id: "node:11111",
        kind: "node",
        label: "Strong DPS Node",
        spec: { treeNode: 11111, treeAction: "remove" },
      },
    ];
    const rows: AblateRow[] = [
      {
        id: "node:11111",
        kind: "node",
        label: "Strong DPS Node",
        loss: 5000,
        lossPct: 5,
        dps: -5000,
        ehp: 0,
        dpsPct: 5,
        ehpPct: 0,
        verified: true,
        rank: 1,
      },
      {
        id: "node:54321",
        kind: "node",
        label: "Mystic Harvest",
        loss: 0,
        lossPct: 0,
        dps: 0,
        ehp: 0,
        dpsPct: 0,
        ehpPct: 0,
        verified: true,
        rank: 2,
      },
      {
        id: "item:helmet",
        kind: "item",
        label: "Helmet: Crown of Eyes",
        detail: "Helmet",
        loss: 0,
        lossPct: 0,
        dps: 0,
        ehp: 0,
        dpsPct: 0,
        ehpPct: 0,
        verified: true,
        rank: 3,
      },
      {
        id: "gem:1:1",
        kind: "gem",
        label: "Meta / Cast on Minion Death",
        loss: 0,
        lossPct: 0,
        dps: 0,
        ehp: 0,
        dpsPct: 0,
        ehpPct: 0,
        verified: true,
        rank: 4,
      },
      {
        id: "node:99999",
        kind: "node",
        label: "Heart of Oak",
        loss: 0,
        lossPct: 0,
        dps: 0,
        ehp: -1500,
        dpsPct: 0,
        ehpPct: 8.5,
        verified: true,
        rank: 5,
      },
    ];

    const annotated = annotateAblateBlindspots(rows, candidates, "dps", audit);
    assert.equal(annotated[0]?.blindspotNote, undefined); // non-zero loss stays clean
    assert.ok(annotated[1]?.blindspotNote?.includes("未解析红字"));
    assert.ok(annotated[2]?.blindspotNote?.includes("盲区提醒"));
    assert.ok(annotated[3]?.blindspotNote?.includes("未模拟机制"));
    assert.ok(annotated[4]?.blindspotNote?.includes("跨维贡献"));
    assert.ok(annotated[4]?.blindspotNote?.includes("EHP"));
  });

  it("computes high / medium / low calcConfidence and partialCalc summary and wires into deep_audit_payload", () => {
    const clean = computeCalcConfidence({ unsupportedMods: makeEmptyUnsupportedMods() });
    assert.equal(clean.calcConfidence, "high");
    assert.equal(clean.partialCalc.isPartial, false);

    const mediumAudit = triageRedTextProbe({
      activeWeaponSet: 1,
      items: [
        {
          slot: "Gloves",
          itemName: "Rare Gloves",
          rarity: "RARE",
          line: "Gain 10% increased Attack Speed after dodging recently",
        },
      ],
    });
    const med = computeCalcConfidence({ unsupportedMods: mediumAudit });
    assert.equal(med.calcConfidence, "medium");
    assert.equal(med.partialCalc.isPartial, true);
    assert.ok(med.partialCalc.impactfulBlindspotCount >= 1);

    const low = computeCalcConfidence({
      unsupportedMods: makeEmptyUnsupportedMods(),
      warnings: ["[red-text-probe-degraded] failed"],
    });
    assert.equal(low.calcConfidence, "low");
    assert.deepEqual(low.partialCalc.degradedProbes, ["red_text_probe"]);

    const resAuditUncapped = evaluateResistancesCapOvercap({
      Fire: { final: 40, total: 40, cap: 75 },
      Cold: { final: 75, total: 95, cap: 75 },
      Lightning: { final: 75, total: 95, cap: 75 },
      Chaos: { final: 0, total: 0, cap: 75 },
    });

    const payload = assembleDeepAuditBasePayload({
      probe: {},
      dehydration: {},
      enemyEleResists: null,
      resAudit: resAuditUncapped,
      resOverride: scanResOverrideLinesInItems([]),
      unsupportedMods: mediumAudit,
      cookbookNotes: [],
      dirtyConfig: auditDirtyConfigAttribution({}),
      paddingEhpSupports: [],
      questRewards: auditCampaignQuestRewards({}, { configUnavailable: true }),
      lineageSupports: {
        conflicts: [],
        lineageGemsUsed: [],
        standardSupportsRepeatedAcrossGroupsAllowed: true,
      },
      manaSustainability: {
        skillName: "Spark",
        baseLevel: 10,
        unreservedMana: 200,
        sustainedRecoveryPerSec: 30,
        probeMode: "analytical_curve",
        curve: [],
        firstOomLevelDelta: null,
        maxSustainableLevelDelta: 10,
      },
      qualityBreakpoints: detectQualityBreakpoints([]),
      incursionLimbs: {
        hasEquippedLimbs: false,
        equippedLimbs: [],
        dehydrated: false,
        baselineDps: 0,
        dpsWithoutLimbs: 0,
        baselineEhp: 0,
        ehpWithoutLimbs: 0,
        dpsDependencyPct: 0,
        ehpDependencyPct: 0,
        resistsDropOnDeath: {},
        attrBrickOnDeath: [],
        lostOnDeathWarning: null,
      },
      diag: {},
      findings: [],
      warnings: [],
      affinityAudit: null,
      darknessRageAudit: null,
      treeHealthHints: computeTreeHealthHints({ allocatedNodes: [] }),
      squire: undefined,
      charLevel: 42,
      configPayload: { sections: [{ items: [{ var: "resistancePenalty", value: -60 }] }] },
    });

    assert.equal(payload.calcConfidence, "medium");
    assert.equal(payload.partialCalc?.isPartial, true);
    assert.ok(payload.campaignResistCaveat !== undefined);
    assert.equal(payload.campaignResistCaveat?.charLevel, 42);
    assert.ok(payload.findings.some((f) => f.category === "campaign_resist_penalty_caveat"));
  });

  it("ISS #2836 campaign_resist_caveat triggers only for charLevel < 65 with default/-60 penalty and uncapped res", () => {
    const uncapped = evaluateResistancesCapOvercap({
      Fire: { final: 35, total: 35, cap: 75 },
      Cold: { final: 75, total: 95, cap: 75 },
      Lightning: { final: 50, total: 50, cap: 75 },
      Chaos: { final: 0, total: 0, cap: 75 },
    });
    const capped = evaluateResistancesCapOvercap({
      Fire: { final: 75, total: 95, cap: 75 },
      Cold: { final: 75, total: 95, cap: 75 },
      Lightning: { final: 75, total: 95, cap: 75 },
      Chaos: { final: 0, total: 0, cap: 75 },
    });

    const hitUnset = evaluateCampaignResistCaveat({ charLevel: 38, resAudit: uncapped });
    assert.ok(hitUnset !== null);
    assert.deepEqual(hitUnset.uncappedElements, ["Fire", "Lightning"]);
    assert.equal(hitUnset.configuredResistancePenalty, null);

    const hitNeg60 = evaluateCampaignResistCaveat({
      charLevel: 64,
      configPayload: { sections: [{ items: [{ var: "resistancePenalty", value: -60 }] }] },
      resAudit: uncapped,
    });
    assert.ok(hitNeg60 !== null);
    assert.equal(hitNeg60.configuredResistancePenalty, -60);

    // Must NOT trigger for non-positive level (<1), endgame (>= 65), capped res, or custom campaign penalty (-30)
    assert.equal(evaluateCampaignResistCaveat({ charLevel: 0, resAudit: uncapped }), null);
    assert.equal(evaluateCampaignResistCaveat({ charLevel: -5, resAudit: uncapped }), null);
    assert.equal(evaluateCampaignResistCaveat({ charLevel: 65, resAudit: uncapped }), null);
    assert.equal(evaluateCampaignResistCaveat({ charLevel: 40, resAudit: capped }), null);
    assert.equal(
      evaluateCampaignResistCaveat({
        charLevel: 40,
        configPayload: { sections: [{ items: [{ var: "resistancePenalty", value: -30 }] }] },
        resAudit: uncapped,
      }),
      null,
    );
  });

  it("mana_limbs respects warnSec (no false alarm at tOom=500s) and alerts accurately at tOom=8s and tOom=2s (d===0)", async () => {
    const mockWorker = createTransportWorkerAdapter({
      start: async () => ok(undefined),
      request: async (req) => ok({ id: req.id, result: {}, durationMs: 0 }),
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => {},
    });

    // Case 1: tiny net drain -> tOom = 500s >> warnSec (15s) => sustainable, NO currentOomFinding
    const longSustain = await evaluateManaSustainabilityCurve(
      mockWorker,
      { ManaCost: 21, Speed: 1.0, ManaUnreserved: 500, ManaRegenRecovery: 20 },
      [{ label: "Spark", enabled: true, gems: [{ nameSpec: "Spark", level: 20, enabled: true }] }],
    );
    assert.equal(longSustain.curve[0]?.timeToOomSec, 500);
    assert.equal(longSustain.curve[0]?.status, "sustainable");
    assert.equal(longSustain.curve[0]?.sustainable, true);
    assert.equal(longSustain.currentOomFinding, undefined);
    assert.ok(longSustain.maxSustainableLevelDelta >= 0);

    // Case 2: warning range -> tOom = 8s (5 <= tOom < 15) => warning_oom at d === 0
    const warnNow = await evaluateManaSustainabilityCurve(
      mockWorker,
      { ManaCost: 50, Speed: 2.0, ManaUnreserved: 400, ManaRegenRecovery: 50 },
      [{ label: "Spark", enabled: true, gems: [{ nameSpec: "Spark", level: 20, enabled: true }] }],
    );
    assert.equal(warnNow.firstOomLevelDelta, 0);
    assert.equal(warnNow.maxSustainableLevelDelta, -1);
    assert.equal(warnNow.currentOomFinding?.status, "warning_oom");
    assert.equal(warnNow.currentOomFinding?.timeToOomSec, 8);

    const warnFindings: DiagnoseFinding[] = [];
    appendExtensionFindings(
      evaluateResistancesCapOvercap({
        Fire: { final: 75, total: 95, cap: 75 },
        Cold: { final: 75, total: 95, cap: 75 },
        Lightning: { final: 75, total: 95, cap: 75 },
        Chaos: { final: 0, total: 0, cap: 75 },
      }),
      scanResOverrideLinesInItems([]),
      auditDirtyConfigAttribution({}),
      [],
      makeEmptyUnsupportedMods(),
      auditCampaignQuestRewards({}, { configUnavailable: true }),
      { conflicts: [], lineageGemsUsed: [], standardSupportsRepeatedAcrossGroupsAllowed: true },
      warnNow,
      {
        hasEquippedLimbs: false,
        equippedLimbs: [],
        dehydrated: false,
        baselineDps: 0,
        dpsWithoutLimbs: 0,
        baselineEhp: 0,
        ehpWithoutLimbs: 0,
        dpsDependencyPct: 0,
        ehpDependencyPct: 0,
        resistsDropOnDeath: {},
        attrBrickOnDeath: [],
        lostOnDeathWarning: null,
      },
      warnFindings,
    );
    const warnFinding = warnFindings.find((f) => f.category === "mana_oom_level_redline");
    assert.ok(warnFinding !== undefined);
    assert.equal(warnFinding.severity, "warning");
    assert.ok(warnFinding.message.includes("timeToOomSec=8s"));

    // Case 3: critical range -> tOom = 2s (< 5s) => critical_oom at d === 0
    const oomNow = await evaluateManaSustainabilityCurve(
      mockWorker,
      { ManaCost: 60, Speed: 5.0, ManaUnreserved: 500, ManaRegenRecovery: 50 },
      [{ label: "Spark", enabled: true, gems: [{ nameSpec: "Spark", level: 20, enabled: true }] }],
    );
    assert.equal(oomNow.firstOomLevelDelta, 0);
    assert.equal(oomNow.maxSustainableLevelDelta, -1);
    assert.ok(oomNow.currentOomFinding !== undefined);
    assert.equal(oomNow.currentOomFinding?.status, "critical_oom");
    assert.equal(oomNow.currentOomFinding?.timeToOomSec, 2);

    const findings: DiagnoseFinding[] = [];
    appendExtensionFindings(
      evaluateResistancesCapOvercap({
        Fire: { final: 75, total: 95, cap: 75 },
        Cold: { final: 75, total: 95, cap: 75 },
        Lightning: { final: 75, total: 95, cap: 75 },
        Chaos: { final: 0, total: 0, cap: 75 },
      }),
      scanResOverrideLinesInItems([]),
      auditDirtyConfigAttribution({}),
      [],
      makeEmptyUnsupportedMods(),
      auditCampaignQuestRewards({}, { configUnavailable: true }),
      { conflicts: [], lineageGemsUsed: [], standardSupportsRepeatedAcrossGroupsAllowed: true },
      oomNow,
      {
        hasEquippedLimbs: false,
        equippedLimbs: [],
        dehydrated: false,
        baselineDps: 0,
        dpsWithoutLimbs: 0,
        baselineEhp: 0,
        ehpWithoutLimbs: 0,
        dpsDependencyPct: 0,
        ehpDependencyPct: 0,
        resistsDropOnDeath: {},
        attrBrickOnDeath: [],
        lostOnDeathWarning: null,
      },
      findings,
    );
    const manaFinding = findings.find((f) => f.category === "mana_oom_level_redline");
    assert.ok(manaFinding !== undefined);
    assert.equal(manaFinding.severity, "critical");
    assert.ok(manaFinding.message.includes("timeToOomSec=2s"));
  });

  it("drops calcConfidence to low on real EngineDiagnostics issues and refines squire_unsimulated summary", () => {
    const emptyAudit = makeEmptyUnsupportedMods();

    const shieldLow = computeCalcConfidence({
      unsupportedMods: emptyAudit,
      diag: {
        mainOutputShield: { installed: true, triggered: true, status: "degraded" },
      },
    });
    assert.equal(shieldLow.calcConfidence, "low");
    assert.equal(shieldLow.partialCalc.isPartial, true);
    assert.ok(shieldLow.partialCalc.degradedProbes.includes("main_output_shield"));

    const missingBaseLow = computeCalcConfidence({
      unsupportedMods: emptyAudit,
      diag: {
        missingBaseDetector: { installed: true, droppedCount: 2 },
      },
    });
    assert.equal(missingBaseLow.calcConfidence, "low");
    assert.ok(missingBaseLow.partialCalc.degradedProbes.includes("missing_base_detector"));

    const warnLow = computeCalcConfidence({
      unsupportedMods: emptyAudit,
      diag: {
        engineWarnings: [{ code: "POE2_WARN", severity: "warning", message: "engine warning" }],
      },
    });
    assert.equal(warnLow.calcConfidence, "low");
    assert.ok(warnLow.partialCalc.degradedProbes.includes("engine_warnings"));

    const squireMissing: SquireSummary = {
      present: true,
      simulationPhase: "phase1_import_only",
      equipmentStatus: "unavailable_from_source",
      equippedSlotCount: 0,
      missingSlots: ["Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots"],
      slots: [],
      skillGroups: [],
    };
    const sqMissingRes = computeCalcConfidence({
      unsupportedMods: emptyAudit,
      squire: squireMissing,
    });
    assert.equal(sqMissingRes.calcConfidence, "low");
    assert.ok(
      sqMissingRes.partialCalc.items.some(
        (i) => i.kind === "squire_unsimulated" && i.summary.includes("未随当前导入源带入"),
      ),
    );

    const squireEquipped: SquireSummary = {
      ...squireMissing,
      equipmentStatus: "equipped",
      equippedSlotCount: 1,
      missingSlots: ["Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots"],
    };
    const sqEquippedRes = computeCalcConfidence({
      unsupportedMods: emptyAudit,
      squire: squireEquipped,
    });
    assert.equal(sqEquippedRes.calcConfidence, "low");
    assert.ok(
      sqEquippedRes.partialCalc.items.some(
        (i) => i.kind === "squire_unsimulated" && i.summary.includes("当前仅做静态体检"),
      ),
    );
  });

  it("reads resistancePenalty from vars-only config payload without prototype lookup", () => {
    const resAuditUncapped = evaluateResistancesCapOvercap({
      Fire: { final: 30, total: 30, cap: 75 },
      Cold: { final: 75, total: 80, cap: 75 },
      Lightning: { final: 75, total: 80, cap: 75 },
      Chaos: { final: 0, total: 0, cap: 75 },
    });
    // Calibrated -20 in vars suppresses caveat
    assert.equal(
      evaluateCampaignResistCaveat({
        charLevel: 35,
        configPayload: { vars: { resistancePenalty: -20 } },
        resAudit: resAuditUncapped,
      }),
      null,
    );
    // Endgame -60 in vars triggers caveat (case-insensitive key)
    const triggered = evaluateCampaignResistCaveat({
      charLevel: 35,
      configPayload: { vars: { RESISTANCEPENALTY: -60 } },
      resAudit: resAuditUncapped,
    });
    assert.ok(triggered !== null);
    assert.equal(triggered.configuredResistancePenalty, -60);
  });

  it("reflects post-audit [diagnose-degraded] in calcConfidence and survives DiagnoseOutputSchema.parse round-trip", async () => {
    const worker = createTransportWorkerAdapter({
      start: async () => ok(undefined),
      request: async (req) => {
        if (req.method === "node_power") {
          throw new Error("simulated node_power timeout");
        }
        const handlers: Readonly<Record<string, Record<string, unknown>>> = {
          get_build_info: {
            level: 40,
            className: "Witch",
            ascendClassName: "Infernalist",
            treeVersion: "1_0",
          },
          get_build_header: { className: "Witch", ascendClassName: "Infernalist" },
          get_sidebar: { warnings: [] },
          get_stats: {
            stats: {
              CombinedDPS: 12_000,
              TotalEHP: 6_000,
              Life: 900,
              FireResist: 35,
              FireResistOverCap: 0,
              FireResistMax: 75,
              ColdResist: 75,
              ColdResistOverCap: 5,
              ColdResistMax: 75,
              LightningResist: 75,
              LightningResistOverCap: 5,
              LightningResistMax: 75,
              ChaosResist: 0,
              ChaosResistOverCap: 0,
              ChaosResistMax: 75,
            },
          },
          get_engine_diagnostics: {},
          get_weapon_set_state: { activeWeaponSet: 1 },
          get_notes: { text: "" },
          deep_audit_probe: {
            pob2Version: "0.26.0",
            treeVersion: "1_0",
            resistances: {
              Fire: { final: 35, total: 35, cap: 75 },
              Cold: { final: 75, total: 80, cap: 75 },
              Lightning: { final: 75, total: 80, cap: 75 },
              Chaos: { final: 0, total: 0, cap: 75 },
            },
          },
          red_text_probe: { activeWeaponSet: 1 },
          list_items: { slots: [], items: [] },
          list_skills: { groups: [] },
          list_config: { vars: { resistancePenalty: -60 } },
          get_tree_state: { allocatedNodes: [] },
        };
        const result = Object.hasOwn(handlers, req.method) ? handlers[req.method] : {};
        return ok({ id: req.id, result: result ?? {}, durationMs: 0 });
      },
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => {},
    });

    const diag = await diagnoseBuild(worker, { includeNodePower: true });
    assert.equal(diag.audit.calcConfidence, "low");
    assert.ok(diag.audit.partialCalc?.degradedProbes.includes("diagnose_probe"));
    assert.ok(diag.audit.campaignResistCaveat !== undefined);
    assert.equal(diag.audit.campaignResistCaveat?.charLevel, 40);

    const parsed = DiagnoseOutputSchema.parse(diag);
    assert.equal(parsed.audit.calcConfidence, "low");
    assert.equal(parsed.audit.partialCalc?.isPartial, true);
    assert.ok(parsed.audit.partialCalc?.degradedProbes.includes("diagnose_probe"));
    assert.equal(parsed.audit.campaignResistCaveat?.triggered, true);
    assert.equal(parsed.audit.campaignResistCaveat?.charLevel, 40);
  });
});
