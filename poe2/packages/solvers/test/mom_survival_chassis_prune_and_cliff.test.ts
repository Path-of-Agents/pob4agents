// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectEhpMonotonicityAnomaly,
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluatePoe2PruneGuardrails,
  selectTierStackingCandidates,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";
import { evaluateCandidateSevenGates } from "../src/extreme/p4_veto.js";
import { DEFENCE_CHASSIS_KEYS } from "../src/shared/ehp_monotonicity.js";

const STANDARD_TRIGGER_MODEL = {
  kind: "standard" as const,
  skillName: "Frostflame",
  avgHit: 12_000,
  rawPanelDps: 80_000,
  modeledRealDps: 80_000,
  cappedByMinUseTime: false,
  notes: [] as const,
};

function makeMomVetoContext(
  overrides: Partial<ExtremeVetoContext> = {},
): Omit<ExtremeVetoContext, "targetTier"> {
  return {
    ascendancyName: "Infernalist",
    triggerModel: STANDARD_TRIGGER_MODEL,
    overcapTarget: 15,
    chaosFloor: 70,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    isMomBuild: true,
    baselineMindOverMatterPct: 100,
    baselineManaUnreserved: 4_848,
    baselineManaRegenRecovery: 308.3,
    baselineManaRecoup: 24,
    ...overrides,
  };
}

describe("MoM survival chassis monotonicity (M-03)", () => {
  it("includes Mana and ManaUnreserved in DEFENCE_CHASSIS_KEYS and detects EB+MoM Mana drops", () => {
    assert.ok(DEFENCE_CHASSIS_KEYS.includes("Mana"));
    assert.ok(DEFENCE_CHASSIS_KEYS.includes("ManaUnreserved"));

    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 12_500,
        Life: 1_661,
        EnergyShield: 142,
        Mana: 4_848,
        ManaUnreserved: 4_848,
        sharedMindOverMatter: 100,
      },
      {
        TotalEHP: 12_900, // +3.2% bogus upward jump while Mana pool drops
        Life: 1_661,
        EnergyShield: 142,
        Mana: 4_390,
        ManaUnreserved: 4_390,
        sharedMindOverMatter: 100,
      },
    );
    assert.equal(report.chassisDirection, "degraded");
    assert.equal(report.isAnomalous, true);
    assert.equal(report.reason, "sign_inversion");
  });

  it("ignores minor Mana fluctuations on non-MoM Life builds so chassis direction stays clean", () => {
    const report = detectEhpMonotonicityAnomaly(
      {
        TotalEHP: 40_000,
        Life: 3_000,
        Mana: 420,
        ManaUnreserved: 380,
      },
      {
        TotalEHP: 42_000,
        Life: 3_150,
        Mana: 360,
        ManaUnreserved: 320,
      },
    );
    assert.equal(report.chassisDirection, "improved");
    assert.equal(report.isAnomalous, false);
  });
});

describe("MoM and Full-ES prune guardrails (M-04)", () => {
  it("blocks pruning when NetManaRegen flips negative", () => {
    const res = evaluatePoe2PruneGuardrails(
      {
        CombinedDPS: 50_000,
        TotalEHP: 20_000,
        Life: 2_000,
        NetManaRegen: 25,
      },
      {
        CombinedDPS: 50_000,
        TotalEHP: 20_000,
        Life: 2_000,
        NetManaRegen: -10,
      },
      1,
    );
    assert.equal(res.safe, false);
    assert.ok(res.protectionReasons.includes("defense"));
    assert.ok(res.violations.some((v) => v.includes("NetManaRegen")));
  });

  it("protects MoM Mana pool, ManaRegenRecovery, and ManaRecoup (e.g. Adverse Growth #4295)", () => {
    const base = {
      CombinedDPS: 3_200,
      TotalEHP: 12_468,
      Life: 1_661,
      EnergyShield: 142,
      Mana: 4_848,
      ManaUnreserved: 4_848,
      ManaRegenRecovery: 308.3,
      ManaRecoup: 24,
      sharedMindOverMatter: 100,
    };

    const dropRecoupAndRegen = evaluatePoe2PruneGuardrails(
      base,
      {
        ...base,
        ManaRegenRecovery: 279.2, // -9.4%
        ManaRecoup: 12, // -12%
      },
      4,
    );
    assert.equal(dropRecoupAndRegen.safe, false);
    assert.ok(dropRecoupAndRegen.violations.some((v) => v.includes("MoM ManaRegen drop")));
    assert.ok(dropRecoupAndRegen.violations.some((v) => v.includes("MoM ManaRecoup drop")));

    const dropManaPool = evaluatePoe2PruneGuardrails(
      base,
      {
        ...base,
        Mana: 4_550,
        ManaUnreserved: 4_550, // -6.1%
      },
      3,
    );
    assert.equal(dropManaPool.safe, false);
    assert.ok(dropManaPool.violations.some((v) => v.includes("MoM Mana pool drop")));
  });

  it("protects complete EnergyShield elimination (e.g. Enhanced Barrier #44299 for Mysticism II)", () => {
    const res = evaluatePoe2PruneGuardrails(
      {
        CombinedDPS: 3_200,
        TotalEHP: 12_468,
        Life: 1_661,
        EnergyShield: 142,
        Mana: 4_848,
        ManaUnreserved: 4_848,
        ManaRegenRecovery: 308.3,
        sharedMindOverMatter: 100,
      },
      {
        CombinedDPS: 3_200,
        TotalEHP: 12_386,
        Life: 1_749,
        EnergyShield: 0,
        Mana: 4_872,
        ManaUnreserved: 4_872,
        ManaRegenRecovery: 309.9,
        sharedMindOverMatter: 100,
      },
      5,
    );
    assert.equal(res.safe, false);
    assert.ok(res.protectionReasons.includes("defense"));
    assert.ok(res.violations.some((v) => v.includes("EnergyShield eliminated")));
  });
});

describe("Extreme G4_CLIFF and tier stacking MoM survival guards (M-06)", () => {
  it("vetoes MoM candidates dropping ManaUnreserved <= -10%, ManaRegen <= -12%, or ManaRecoup <= -8%", () => {
    const ctx = { ...makeMomVetoContext(), targetTier: "balanced" as const };

    const manaDropCand: ExtremeCandidateInput = {
      id: "strip_body_es",
      label: "Strip flat ES prefix for Spirit",
      kind: "item",
      tierHint: "balanced",
      slot: "Body Armour",
      deltaDpsPct: 5,
      deltaEhpPct: -8, // above -15% EHP floor, but destroys MoM Mana pool
      deltaManaUnreservedPct: -11.5,
    };
    const manaRes = evaluateCandidateSevenGates(manaDropCand, ctx);
    assert.equal(manaRes.verdict, "VETOED");
    assert.ok(
      manaRes.ledgerEntries.some(
        (e) => e.gateId === "G4_CLIFF" && e.reason.includes("MoM ManaUnreserved cliff"),
      ),
    );

    const regenDropSnap = statSnapshotFromPobStats({
      Str: 40,
      ReqStr: 25,
      Dex: 160,
      ReqDex: 157,
      Int: 145,
      ReqInt: 137,
      FireResist: 76,
      FireResistOverCap: 20,
      ColdResist: 76,
      ColdResistOverCap: 20,
      LightningResist: 75,
      LightningResistOverCap: 20,
      ChaosResist: 75,
      Spirit: 181,
      SpiritUnreserved: 1,
      CombinedDPS: 85_000,
      TotalEHP: 12_000,
      Mana: 4_800,
      ManaUnreserved: 4_800,
      ManaRegenRecovery: 260, // -15.7% drop vs 308.3
      ManaRecoup: 24,
      sharedMindOverMatter: 100,
    });
    const regenCand: ExtremeCandidateInput = {
      id: "drop_regen_anoint",
      label: "Swap ManaRegen anoint for DPS",
      kind: "instill",
      tierHint: "balanced",
      deltaDpsPct: 7,
      deltaEhpPct: 0,
      afterStatSnapshot: regenDropSnap,
    };
    const regenRes = evaluateCandidateSevenGates(regenCand, ctx);
    assert.equal(regenRes.verdict, "VETOED");
    assert.ok(
      regenRes.ledgerEntries.some(
        (e) => e.gateId === "G4_CLIFF" && e.reason.includes("MoM ManaRegen cliff"),
      ),
    );

    const recoupCand: ExtremeCandidateInput = {
      id: "drop_recoup_wheel",
      label: "Prune Mana Recoup wheel",
      kind: "tree",
      tierHint: "budget",
      deltaDpsPct: 3,
      deltaEhpPct: 0,
      deltaManaRecoup: -12,
    };
    const recoupRes = evaluateCandidateSevenGates(recoupCand, ctx);
    assert.equal(recoupRes.verdict, "VETOED");
    assert.ok(
      recoupRes.ledgerEntries.some(
        (e) => e.gateId === "G4_CLIFF" && e.reason.includes("MoM ManaRecoup cliff"),
      ),
    );
  });

  it("backtracks cumulative MoM ManaUnreserved drops and prefers Mana-preserving candidates in stacking", () => {
    const baseContext = makeMomVetoContext();
    const candidates: readonly ExtremeCandidateInput[] = [
      {
        id: "cand_bleed_a",
        label: "Ring swap A (-6% Mana)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 1",
        deltaDpsPct: 4,
        deltaEhpPct: -2,
        deltaManaUnreservedPct: -6,
        deltaManaRegenPct: -4,
      },
      {
        id: "cand_bleed_b",
        label: "Ring swap B (-6% Mana)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        deltaDpsPct: 3.5,
        deltaEhpPct: -2,
        deltaManaUnreservedPct: -6,
        deltaManaRegenPct: -4,
      },
      {
        id: "cand_mom_upgrade",
        label: "Amulet swap (+5% Mana, +6% ManaRegen)",
        kind: "item",
        tierHint: "balanced",
        slot: "Amulet",
        deltaDpsPct: 4,
        deltaEhpPct: -2,
        deltaManaUnreservedPct: 5,
        deltaManaRegenPct: 6,
      },
    ];

    const selection = selectTierStackingCandidates({
      tier: "boss",
      candidates,
      baseContext,
    });
    assert.equal(selection.selected[0]?.raw.id, "cand_mom_upgrade");

    const stackingOnlyBleeds = selectTierStackingCandidates({
      tier: "balanced",
      candidates: candidates.slice(0, 2),
      baseContext,
    });
    assert.equal(stackingOnlyBleeds.selected.length, 1);
    assert.ok(
      stackingOnlyBleeds.remediationNotes.some((n) => n.includes("cumulative MoM ManaUnreserved")),
    );
  });

  it("backtracks cumulative MoM ManaRecoup drops across multiple steps (-4 pts + -4 pts <= -8 pts)", () => {
    const baseContext = makeMomVetoContext({ baselineManaRecoup: 24 });
    const recoupBleeds: readonly ExtremeCandidateInput[] = [
      {
        id: "recoup_bleed_a",
        label: "Ring swap A (-4% ManaRecoup)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 1",
        deltaDpsPct: 4.5,
        deltaEhpPct: 0,
        deltaManaRecoup: -4,
      },
      {
        id: "recoup_bleed_b",
        label: "Ring swap B (-4% ManaRecoup)",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        deltaDpsPct: 4.0,
        deltaEhpPct: 0,
        deltaManaRecoup: -4,
      },
    ];
    const res = selectTierStackingCandidates({
      tier: "balanced",
      candidates: recoupBleeds,
      baseContext,
    });
    assert.equal(res.selected.length, 1);
    assert.equal(res.selected[0]?.raw.id, "recoup_bleed_a");
    assert.ok(res.remediationNotes.some((n) => n.includes("cumulative MoM ManaRecoup")));
  });
});
