// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPoe2ProxyJewelTemplate,
  inferPoe2BuildProfile,
  rankEvaluatedPruneBranches,
  type TreeGraph,
  type TreeNode,
} from "@pob4agents/solvers";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "../src/extreme/p4_veto.js";
import { selectTierStackingCandidates } from "../src/extreme/p5_stacking.js";
import { evaluateTriggerModel } from "../src/extreme/trigger_model.js";

function makeVetoContext(overrides: Partial<ExtremeVetoContext> = {}): ExtremeVetoContext {
  return {
    ascendancyName: "Infernalist",
    triggerModel: evaluateTriggerModel({
      skillName: "Storm Caster",
      avgHit: 5000,
      rawPanelDps: 25_000,
      durationSec: 9.0,
      spawnIntervalSec: 0.2,
      activeLimit: 2,
      cdrPct: 35,
    }),
    overcapTarget: 15,
    chaosFloor: 75,
    hasRakiataInversion: false,
    hasNegativeEnemyResist: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    isSpellBuild: true,
    isCritBuild: false,
    hasCritTriggerOrDependency: false,
    hasExistingControlledDestruction: false,
    ...overrides,
  };
}

describe("negative enemy resistance structural vetoes and spell attack-rider locks", () => {
  it("vetoes invert, ignore, and penetrates-resistance anoints/mods under negative enemy resistance", () => {
    const ctx = makeVetoContext({ hasNegativeEnemyResist: true });
    const invertAnoint: ExtremeCandidateInput = {
      id: "instill:dimensional_weakspot",
      label: "Instill Amulet: Dimensional Weakspot",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 8.5,
      deltaEhpPct: 0,
      modLines: [
        "Hits have 15% chance to treat Enemy Monster Elemental Resistance values as inverted",
      ],
    };
    const ignoreAnoint: ExtremeCandidateInput = {
      id: "instill:heavy_frost",
      label: "Instill Amulet: Heavy Frost",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 7.2,
      deltaEhpPct: 0,
      modLines: ["Hits ignore non-negative Elemental Resistances of Frozen Enemies"],
    };
    const penAnoint: ExtremeCandidateInput = {
      id: "instill:electric_amplification",
      label: "Instill Amulet: Electric Amplification",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 11.4,
      deltaEhpPct: 0,
      modLines: [
        "Gain 6% of Elemental Damage as Extra Lightning Damage",
        "Damage Penetrates 18% Lightning Resistance",
      ],
    };
    const cleanAnoint: ExtremeCandidateInput = {
      id: "instill:pure_power",
      label: "Instill Amulet: Pure Power",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 6.4,
      deltaEhpPct: 0,
      modLines: ["2% increased Lightning Damage per 10 Intelligence"],
    };

    for (const bad of [invertAnoint, ignoreAnoint, penAnoint]) {
      const res = evaluateCandidateSevenGates(bad, ctx);
      assert.equal(res.verdict, "VETOED", `Expected ${bad.id} to be vetoed under negative res`);
      assert.ok(res.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));
    }

    const cleanRes = evaluateCandidateSevenGates(cleanAnoint, ctx);
    assert.equal(cleanRes.verdict, "SURVIVED");
  });

  it("vetoes attack-only modifier riders on pure spell builds while permitting hybrid Attack and Cast lines", () => {
    const ctx = makeVetoContext({ isSpellBuild: true, hasNegativeEnemyResist: false });
    const attackOnlyAnoint: ExtremeCandidateInput = {
      id: "instill:primal_sundering",
      label: "Instill Amulet: Primal Sundering",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 5.0,
      deltaEhpPct: 0,
      modLines: ["8% increased Area of Effect for Attacks"],
    };
    const hybridAnoint: ExtremeCandidateInput = {
      id: "instill:nimble_casting",
      label: "Instill Amulet: Nimble Casting",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 5.0,
      deltaEhpPct: 0,
      modLines: ["5% increased Attack and Cast Speed with Elemental Skills"],
    };

    const attackRes = evaluateCandidateSevenGates(attackOnlyAnoint, ctx);
    assert.equal(attackRes.verdict, "VETOED");
    assert.ok(attackRes.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));

    const hybridRes = evaluateCandidateSevenGates(hybridAnoint, ctx);
    assert.equal(hybridRes.verdict, "SURVIVED");
  });
});

describe("real crit investment tagging and existing Controlled Destruction compatibility", () => {
  it("does not tag Crit from bare base crit >0% and requires real crit investment", () => {
    const baseCritOnly = inferPoe2BuildProfile({
      baseStats: {
        Life: 2100,
        EnergyShield: 2400,
        Mana: 800,
        CritChance: 10,
        CritMultiplier: 2.0,
      },
      skillHints: { skillTypes: ["Spell", "Lightning"], isSpell: true, isAttack: false },
    });
    assert.equal(baseCritOnly.isCrit, false);

    const investedCrit = inferPoe2BuildProfile({
      baseStats: {
        Life: 2100,
        EnergyShield: 2400,
        Mana: 800,
        CritChance: 38,
        CritMultiplier: 2.9,
      },
      skillHints: { skillTypes: ["Spell", "Lightning"], isSpell: true, isAttack: false },
    });
    assert.equal(investedCrit.isCrit, true);

    const withControlledDestruction = inferPoe2BuildProfile({
      baseStats: {
        Life: 2100,
        EnergyShield: 2400,
        Mana: 800,
        CritChance: 38,
        CritMultiplier: 2.9,
      },
      hasControlledDestruction: true,
      skillHints: { skillTypes: ["Spell", "Lightning"], isSpell: true, isAttack: false },
    });
    assert.equal(withControlledDestruction.isCrit, false);
  });

  it("allows Controlled Destruction when the build already runs Controlled Destruction", () => {
    const cand: ExtremeCandidateInput = {
      id: "support:controlled_destruction",
      label: "Support: Controlled Destruction",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#1",
      gemName: "Controlled Destruction",
      disablesCrit: true,
      deltaDpsPct: 24,
      deltaEhpPct: 0,
    };
    const res = evaluateCandidateSevenGates(
      cand,
      makeVetoContext({
        isCritBuild: true,
        hasExistingControlledDestruction: true,
      }),
    );
    assert.equal(res.verdict, "SURVIVED");
  });
});

describe("structured AoE and projectile-speed feel tradeoff advisories on support swaps", () => {
  it("emits balanced vs boss feelTradeoff metadata on Concentrated Effect and Projectile Acceleration swaps", () => {
    const swapCand: ExtremeCandidateInput = {
      id: "support:concentrated_effect",
      label: "Support: Concentrated Effect (replaces Projectile Acceleration)",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#1",
      gemName: "Concentrated Effect",
      replaceSupportName: "Projectile Acceleration",
      deltaDpsPct: 28,
      deltaEhpPct: 0,
      modLines: ["Concentrated Effect", "Supported Skills have 30% less Area of Effect"],
    };
    const balancedSel = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [swapCand],
      baseContext: makeVetoContext(),
    });
    const bossSel = selectTierStackingCandidates({
      tier: "boss",
      candidates: [swapCand],
      baseContext: makeVetoContext(),
    });

    const balRes = balancedSel.selected[0]?.result;
    const bossRes = bossSel.selected[0]?.result;
    assert.ok(balRes?.feelTradeoff !== undefined);
    assert.equal(balRes.feelTradeoff.dimension, "aoe_and_projectile_speed");
    assert.equal(balRes.feelTradeoff.direction, "loss");
    assert.equal(balRes.feelTradeoff.recommendedProfile, "boss");
    assert.equal(balRes.feelTradeoff.incomingSupport, "Concentrated Effect");
    assert.equal(balRes.feelTradeoff.replacedSupport, "Projectile Acceleration");
    assert.match(balRes.feelTradeoff.summary, /balanced/i);
    assert.match(balRes.feelTradeoff.summary, /boss/i);
    assert.ok(balRes.notes?.some((n) => n.includes("[feel-tradeoff]")));

    assert.ok(bossRes?.feelTradeoff !== undefined);
    assert.match(bossRes.feelTradeoff.summary, /aligned with 'boss'/i);
  });
});

describe("zero-delta mechanic passive protection for projectile, trigger, CDR, duration, and ailment nodes", () => {
  it("protects 0%-delta projectile/trigger/CDR/duration/ailment passives while keeping unrelated Charm Duration prunable", () => {
    const mkNode = (
      id: number,
      name: string,
      kind: TreeNode["kind"],
      stats: readonly string[],
      neighbors: readonly number[],
    ): TreeNode => ({
      id,
      name,
      kind,
      isAscendancy: false,
      isClassStart: id === 1,
      isAscendancyStart: false,
      isJewelSocket: false,
      groupId: id,
      stats,
      neighbors,
    });
    const nodes = new Map<number, TreeNode>([
      [1, mkNode(1, "Start", "start", [], [10, 11, 12, 13, 14, 15])],
      [10, mkNode(10, "Swift Projectiles", "small", ["8% increased Projectile Speed"], [1])],
      [11, mkNode(11, "Quick Recovery", "notable", ["15% increased Cooldown Recovery Rate"], [1])],
      [12, mkNode(12, "Lingering Storm", "small", ["10% increased Skill Effect Duration"], [1])],
      [13, mkNode(13, "Meta Surge", "notable", ["20% increased Energy Gain for Meta Skills"], [1])],
      [14, mkNode(14, "High Voltage", "small", ["15% increased Shock Magnitude"], [1])],
      [15, mkNode(15, "Charm Twig", "small", ["10% increased Charm Effect Duration"], [1])],
    ]);
    const graph: TreeGraph = {
      nodes,
      classStartIds: new Set([1]),
      ascendancyStartIds: new Set(),
      goldRespecPrices: [100],
    };
    const baseStats = { CombinedDPS: 100_000, TotalEHP: 40_000 };
    const mkBranch = (id: number, label: string) => ({
      key: `leaf:${id}`,
      anchorNodeId: id,
      nodeIds: [id],
      pointsFreed: 1,
      kind: "leaf" as const,
      label,
      notableNames: [],
      includesEmptySocketIds: [],
      includesOccupiedSocketIds: [],
      goldRespecCost: 100,
    });
    const branches = [
      mkBranch(10, "Swift Projectiles"),
      mkBranch(11, "Quick Recovery"),
      mkBranch(12, "Lingering Storm"),
      mkBranch(13, "Meta Surge"),
      mkBranch(14, "High Voltage"),
      mkBranch(15, "Charm Twig"),
    ];
    const evalResultsByKey = new Map(branches.map((b) => [b.key, { outputStats: baseStats }]));

    const ranked = rankEvaluatedPruneBranches({
      branches,
      baseStats,
      evalResultsByKey,
      graph,
      zeroDeltaProtectedMechanicTags: new Set([
        "projectile",
        "trigger",
        "cdr",
        "duration",
        "ailment",
      ]),
    });

    assert.deepEqual(
      ranked.safe.map((b) => b.anchorNodeId),
      [15],
      "Only unrelated Charm Effect Duration twig should remain in Safe Prune",
    );
    const protectedIds = new Set(ranked.protected.map((b) => b.anchorNodeId));
    for (const id of [10, 11, 12, 13, 14]) {
      assert.ok(protectedIds.has(id), `Expected mechanic passive #${id} to be protected`);
    }
  });
});

describe("triggerModel computed CDR/duration propagation and Emerald non-crit trigger proxy jewel", () => {
  it("propagates real computed cdrPct and durationSec into interval_duration_cap and trigger models", () => {
    const intervalModel = evaluateTriggerModel({
      skillName: "Storm Caster",
      avgHit: 10_000,
      rawPanelDps: 50_000,
      durationSec: 9.6,
      spawnIntervalSec: 0.2,
      activeLimit: 2,
      cdrPct: 40,
    });
    assert.equal(intervalModel.kind, "interval_duration_cap");
    assert.equal(intervalModel.durationSec, 9.6);
    assert.equal(intervalModel.cdrPct, 40);
    assert.equal(intervalModel.spawnIntervalSec, 0.143);
    assert.ok(intervalModel.notes.some((n) => n.includes("CDR=40%")));

    const triggerModel = evaluateTriggerModel({
      skillName: "Thunderous Impact",
      triggerSkillName: "Leap Slam",
      avgHit: 50_000,
      rawPanelDps: 100_000,
      triggerAps: 1.5,
      durationSec: 4.8,
      cdrPct: 25,
    });
    assert.equal(triggerModel.kind, "trigger");
    assert.equal(triggerModel.durationSec, 4.8);
    assert.equal(triggerModel.cdrPct, 25);
  });

  it("selects Emerald CDR and projectile proxy jewel for non-crit trigger builds", () => {
    const profile = inferPoe2BuildProfile({
      baseStats: {
        Life: 1800,
        EnergyShield: 3200,
        Mana: 900,
        CritChance: 0,
        CritMultiplier: 2.0,
      },
      hasControlledDestruction: true,
      isTriggered: true,
      skillHints: {
        skillTypes: ["Spell", "Projectile", "Triggered", "Lightning"],
        isSpell: true,
        isAttack: false,
        isTriggered: true,
        isProjectile: true,
        primaryDamageType: "lightning",
      },
    });
    assert.equal(profile.isCrit, false);
    assert.equal(profile.isTriggered, true);
    assert.equal(profile.isProjectile, true);

    const template = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(template.jewelBase, "Emerald");
    assert.ok(template.modLines.some((m) => /Cooldown Recovery Rate/i.test(m)));
    assert.ok(template.modLines.some((m) => /Projectile Damage/i.test(m)));
    assert.ok(template.modLines.some((m) => /Projectile Speed/i.test(m)));
    assert.equal(
      template.modLines.some((m) => /Cast Speed|Critical|Skill Effect Duration/i.test(m)),
      false,
    );
  });

  it("vetoes negative SHADOW_SUBZERO_RES instill reversals and prevents pruning a jewel socket filled in the same tier", () => {
    const ctx = makeVetoContext({ hasNegativeEnemyResist: false });
    const inversionInstill: ExtremeCandidateInput = {
      id: "instill:inversion_trap",
      label: "Instill Amulet: Resistance Inversion Notable",
      kind: "instill",
      tierHint: "endgame",
      slot: "Amulet",
      deltaDpsPct: 30,
      deltaEhpPct: 0,
      shadowSubzeroDpsPct: -5,
      modLines: [
        "Hits have 15% chance to treat Enemy Monster Elemental Resistance values as inverted",
      ],
    };
    const ev = evaluateCandidateSevenGates(inversionInstill, ctx);
    assert.equal(ev.verdict, "VETOED");
    assert.ok(
      ev.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION" && /reverses/i.test(e.reason)),
    );

    const fillJewel: ExtremeCandidateInput = {
      id: "jewel:socket_36130",
      label: "Fill Empty Jewel Socket #36130",
      kind: "jewel",
      tierHint: "balanced",
      slot: "Jewel 36130",
      deltaDpsPct: 1.84,
      deltaEhpPct: 0,
    };
    const pruneSameSocket: ExtremeCandidateInput = {
      id: "tree_prune:rm:36130",
      label: "Safe Prune (1 pts): Empty Jewel Socket (#36130)",
      kind: "tree",
      tierHint: "budget",
      deltaDpsPct: 0,
      deltaEhpPct: 0,
      mutation: { kind: "tree_remove", nodeIds: [36130] },
    };
    const balancedSel = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [fillJewel, pruneSameSocket],
      baseContext: ctx,
    });
    assert.deepEqual(
      balancedSel.selected.map((s) => s.raw.id),
      ["jewel:socket_36130"],
    );
  });
});
