// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ExtremeOutputSchema } from "@pob4agents/schema";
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
import { evaluateCandidateTrueDps, evaluateTriggerModel } from "../src/extreme/trigger_model.js";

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

  it("protects Totem/Minion/Banner/Offering/Charge and mixed duration passives across red-text and zero-delta paths while keeping pure Charm/Flask duration prunable", () => {
    const mkNode = (id: number, name: string, stats: readonly string[]): TreeNode => ({
      id,
      name,
      kind: id === 1 ? "start" : "notable",
      isAscendancy: false,
      isClassStart: id === 1,
      isAscendancyStart: false,
      isJewelSocket: false,
      groupId: id,
      stats,
      neighbors: id === 1 ? [20, 21, 22, 23, 24, 25, 26, 27] : [1],
    });
    const nodes = new Map<number, TreeNode>([
      [1, mkNode(1, "Start", [])],
      [20, mkNode(20, "Ancestral Persistence", ["25% increased Totem Duration"])],
      [21, mkNode(21, "Undying Cohort", ["20% increased Minion Duration"])],
      [22, mkNode(22, "War Banner", ["15% increased Banner Duration"])],
      [23, mkNode(23, "Ritual Focus", ["15% increased Offering Duration"])],
      [24, mkNode(24, "Charged Core", ["15% increased Charge Duration"])],
      [25, mkNode(25, "Pure Charm Node", ["20% increased Charm Effect Duration"])],
      [26, mkNode(26, "Pure Flask Node", ["15% increased Flask Duration"])],
      [
        27,
        mkNode(27, "Hybrid Utility", [
          "15% increased Charm Effect Duration",
          "12% increased Skill Effect Duration",
        ]),
      ],
    ]);
    const graph: TreeGraph = {
      nodes,
      classStartIds: new Set([1]),
      ascendancyStartIds: new Set(),
      goldRespecPrices: [100],
    };
    const baseStats = { CombinedDPS: 100_000, TotalEHP: 40_000 };
    const branchIds = [20, 21, 22, 23, 24, 25, 26, 27];
    const branches = branchIds.map((id) => ({
      key: `leaf:${id}`,
      anchorNodeId: id,
      nodeIds: [id],
      pointsFreed: 1,
      kind: "leaf" as const,
      label: nodes.get(id)?.name ?? `#${id}`,
      notableNames: [nodes.get(id)?.name ?? `#${id}`],
      includesEmptySocketIds: [],
      includesOccupiedSocketIds: [],
      goldRespecCost: 100,
    }));
    const evalResultsByKey = new Map(branches.map((b) => [b.key, { outputStats: baseStats }]));

    for (const ctxMode of [
      { activeRedTextTags: new Set(["duration"]) },
      { zeroDeltaProtectedMechanicTags: new Set(["duration"]) },
    ]) {
      const ranked = rankEvaluatedPruneBranches({
        branches,
        baseStats,
        evalResultsByKey,
        graph,
        ...ctxMode,
      });
      assert.deepEqual(
        ranked.safe.map((b) => b.anchorNodeId).sort((a, b) => a - b),
        [25, 26],
      );
      const protectedIds = new Set(ranked.protected.map((b) => b.anchorNodeId));
      for (const id of [20, 21, 22, 23, 24, 27]) {
        assert.ok(protectedIds.has(id), `Expected duration passive #${id} to be protected`);
      }
    }
  });
});

describe("triggerModel computed CDR/duration propagation and Emerald non-crit trigger proxy jewel", () => {
  it("propagates real computed cdrPct and durationSec without scaling fixed internal attack intervals by CDR", () => {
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
    assert.equal(intervalModel.spawnIntervalSec, 0.2);
    assert.ok(intervalModel.notes.some((n) => n.includes("CDR=40%")));

    const cdrModels = [0, 40, 80].map((cdrPct) =>
      evaluateTriggerModel({
        skillName: "Storm Caster",
        avgHit: 10_000,
        rawPanelDps: 50_000,
        durationSec: 1.0,
        spawnIntervalSec: 0.2,
        activeLimit: 2,
        cdrPct,
      }),
    );
    for (const m of cdrModels) {
      assert.equal(m.spawnIntervalSec, 0.2);
      assert.equal(m.modeledRealDps, cdrModels[0]?.modeledRealDps);
      const g7 = evaluateCandidateTrueDps(m, {
        label: "Support: Wildsurge",
        gemName: "Wildsurge",
        deltaDpsPct: 30,
      });
      const g7Ref = evaluateCandidateTrueDps(cdrModels[0] ?? m, {
        label: "Support: Wildsurge",
        gemName: "Wildsurge",
        deltaDpsPct: 30,
      });
      assert.equal(g7.blocked, g7Ref.blocked);
      assert.equal(g7.trueDpsDeltaPct, g7Ref.trueDpsDeltaPct);
    }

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

    // Reverse priority: when tree_remove outranks jewel fill (including removesTreeNodeIds),
    // the socket jewel fill must be rejected so both are never co-selected.
    const highScorePrune: ExtremeCandidateInput = {
      id: "tree_prune:rm:36130_high",
      label: "Safe Prune (1 pts): Empty Jewel Socket (#36130)",
      kind: "tree",
      tierHint: "budget",
      deltaDpsPct: 5,
      deltaEhpPct: 0,
      removesTreeNodeIds: [36130],
    };
    const lowScoreFill: ExtremeCandidateInput = {
      id: "jewel:socket_36130_low",
      label: "Fill Empty Jewel Socket #36130",
      kind: "jewel",
      tierHint: "balanced",
      slot: "Jewel 36130",
      deltaDpsPct: 1,
      deltaEhpPct: 0,
    };
    const reverseSel = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [highScorePrune, lowScoreFill],
      baseContext: ctx,
    });
    assert.deepEqual(
      reverseSel.selected.map((s) => s.raw.id),
      ["tree_prune:rm:36130_high"],
    );
  });

  it("enforces per-element negative resist matching and allows multi-mod spell notables with secondary attack riders", () => {
    const lightningOnlyCtx = makeVetoContext({
      isSpellBuild: true,
      hasNegativeEnemyResist: true,
      negativeEnemyEleResists: { fire: false, cold: false, lightning: true },
    });
    const firePen: ExtremeCandidateInput = {
      id: "instill:fire_pen",
      label: "Instill Amulet: Fire Penetration",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 8,
      deltaEhpPct: 0,
      modLines: ["Damage Penetrates 15% Fire Resistance"],
    };
    const lightningPen: ExtremeCandidateInput = {
      id: "instill:lightning_pen",
      label: "Instill Amulet: Lightning Penetration",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 8,
      deltaEhpPct: 0,
      modLines: ["Damage Penetrates 15% Lightning Resistance"],
    };
    const multiModSpellWithRider: ExtremeCandidateInput = {
      id: "instill:ele_plus_attack_aoe",
      label: "Instill Amulet: Elemental Mastery",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 9,
      deltaEhpPct: 0,
      modLines: ["24% increased Elemental Damage", "8% increased Area of Effect for Attacks"],
    };
    const nullifiedPenPlusAttackRider: ExtremeCandidateInput = {
      id: "instill:primal_sundering_full",
      label: "Instill Amulet: Primal Sundering",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 24,
      deltaEhpPct: 0,
      shadowSubzeroDpsPct: 0,
      modLines: [
        "Damage Penetrates 12% Elemental Resistances",
        "8% increased Area of Effect for Attacks",
      ],
    };

    assert.equal(evaluateCandidateSevenGates(firePen, lightningOnlyCtx).verdict, "SURVIVED");
    assert.equal(evaluateCandidateSevenGates(lightningPen, lightningOnlyCtx).verdict, "VETOED");
    assert.equal(
      evaluateCandidateSevenGates(multiModSpellWithRider, lightningOnlyCtx).verdict,
      "SURVIVED",
    );
    const primalEv = evaluateCandidateSevenGates(
      nullifiedPenPlusAttackRider,
      makeVetoContext({ isSpellBuild: true, hasNegativeEnemyResist: false }),
    );
    assert.equal(primalEv.verdict, "VETOED");
    assert.ok(primalEv.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));
    assert.ok(primalEv.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));
  });

  it("blocks Controlled Destruction when hasCritTriggerOrDependency is true even if hasExistingControlledDestruction is set", () => {
    const cdCand: ExtremeCandidateInput = {
      id: "support:controlled_destruction",
      label: "Support: Controlled Destruction",
      kind: "support",
      tierHint: "budget",
      slot: "SkillGroup#1",
      gemName: "Controlled Destruction",
      disablesCrit: true,
      deltaDpsPct: 20,
      deltaEhpPct: 0,
    };
    const ev = evaluateCandidateSevenGates(
      cdCand,
      makeVetoContext({
        isCritBuild: false,
        hasCritTriggerOrDependency: true,
        hasExistingControlledDestruction: true,
      }),
    );
    assert.equal(ev.verdict, "VETOED");
    assert.ok(ev.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));
  });

  it("sanitizes 0/NaN/Infinity inputs in evaluateTriggerModel and guards division by zero in evaluateCandidateTrueDps", () => {
    const triggerModelSchema = ExtremeOutputSchema.shape.triggerModel;
    const badInterval = evaluateTriggerModel({
      skillName: "Storm Caster",
      avgHit: Number.NaN,
      rawPanelDps: Number.POSITIVE_INFINITY,
      durationSec: Number.NaN,
      spawnIntervalSec: 0,
      activeLimit: Number.POSITIVE_INFINITY,
      cdrPct: 1e9,
    });
    const parsedInterval = triggerModelSchema.parse(badInterval);
    assert.equal(parsedInterval.kind, "interval_duration_cap");
    assert.ok((parsedInterval.spawnIntervalSec ?? 0) >= 1e-3);
    assert.ok(Number.isFinite(parsedInterval.modeledRealDps));

    const badTrigger = evaluateTriggerModel({
      skillName: "Thunderous Impact",
      triggerSkillName: "Leap Slam",
      avgHit: Number.POSITIVE_INFINITY,
      rawPanelDps: Number.NaN,
      triggerAps: Number.NaN,
      durationSec: Number.POSITIVE_INFINITY,
      cdrPct: 0,
    });
    const parsedTrigger = triggerModelSchema.parse(badTrigger);
    assert.equal(parsedTrigger.kind, "trigger");
    assert.equal(parsedTrigger.cdrPct, undefined);

    const stdZeroCdr = evaluateTriggerModel({
      skillName: "Arc",
      avgHit: 1000,
      rawPanelDps: 5000,
      cdrPct: 0,
    });
    const parsedStd = triggerModelSchema.parse(stdZeroCdr);
    assert.equal(parsedStd.cdrPct, undefined);

    const divZeroAudit = evaluateCandidateTrueDps(
      {
        kind: "interval_duration_cap",
        skillName: "Storm Caster",
        avgHit: 1000,
        rawPanelDps: 5000,
        modeledRealDps: 5000,
        durationSec: 6,
        spawnIntervalSec: 0,
        activeLimit: 2,
        avgActiveCount: 2,
        cappedByMinUseTime: false,
        notes: [],
      },
      {
        label: "Support: Wildsurge",
        gemName: "Wildsurge",
        deltaDpsPct: 35,
      },
    );
    assert.ok(Number.isFinite(divZeroAudit.trueDpsDeltaPct));
  });

  it("vetoes Attack Speed and Attack+CDR/Duration riders on pure spells while keeping hybrid Attack+Cast and Elemental+Attack-AoE", () => {
    const spellCtx = makeVetoContext({ isSpellBuild: true, hasNegativeEnemyResist: false });
    const attackSpeedOnly: ExtremeCandidateInput = {
      id: "instill:attack_speed_only",
      label: "Instill Amulet: Rapid Strikes",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 4,
      deltaEhpPct: 0,
      modLines: ["5% increased Attack Speed"],
    };
    const meleeAttackSpeed: ExtremeCandidateInput = {
      id: "instill:melee_attack_speed",
      label: "Instill Amulet: Swift Blade",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 4,
      deltaEhpPct: 0,
      modLines: ["8% increased Melee Attack Speed"],
    };
    const attackPlusCdr: ExtremeCandidateInput = {
      id: "instill:attack_plus_cdr",
      label: "Instill Amulet: Tactician",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 5,
      deltaEhpPct: 0,
      modLines: ["15% increased Attack Damage", "12% increased Cooldown Recovery Rate"],
    };
    const attackPlusDuration: ExtremeCandidateInput = {
      id: "instill:attack_plus_duration",
      label: "Instill Amulet: Lingering Strike",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 5,
      deltaEhpPct: 0,
      modLines: ["15% increased Attack Damage", "12% increased Skill Effect Duration"],
    };
    const hybridSpeed: ExtremeCandidateInput = {
      id: "instill:hybrid_speed",
      label: "Instill Amulet: Nimble Hands",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 5,
      deltaEhpPct: 0,
      modLines: ["5% increased Attack and Cast Speed"],
    };
    const elePlusAttackAoe: ExtremeCandidateInput = {
      id: "instill:ele_plus_attack_aoe_ctrl",
      label: "Instill Amulet: Elemental Surge",
      kind: "instill",
      tierHint: "budget",
      slot: "Amulet",
      deltaDpsPct: 8,
      deltaEhpPct: 0,
      modLines: ["24% increased Elemental Damage", "8% increased Area of Effect for Attacks"],
    };

    for (const bad of [attackSpeedOnly, meleeAttackSpeed, attackPlusCdr, attackPlusDuration]) {
      const res = evaluateCandidateSevenGates(bad, spellCtx);
      assert.equal(res.verdict, "VETOED", `Expected ${bad.id} to be vetoed on pure spell build`);
      assert.ok(res.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));
    }
    assert.equal(evaluateCandidateSevenGates(hybridSpeed, spellCtx).verdict, "SURVIVED");
    assert.equal(evaluateCandidateSevenGates(elePlusAttackAoe, spellCtx).verdict, "SURVIVED");
  });
});
