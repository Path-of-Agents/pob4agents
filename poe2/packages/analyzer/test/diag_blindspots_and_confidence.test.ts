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
  evaluateManaSustainabilityCurve,
  evaluateResistancesCapOvercap,
  triageRedTextProbe,
} from "@pob4agents/analyzer";
import { ok } from "@pob4agents/core";
import { scanResOverrideLinesInItems } from "@pob4agents/importers/pure";
import type { DiagnoseFinding, UnsupportedModsAudit } from "@pob4agents/schema";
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
});
