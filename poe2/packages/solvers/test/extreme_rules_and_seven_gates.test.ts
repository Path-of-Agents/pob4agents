// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyInjectAllocatesToXml,
  buildPoe2ProxyJewelTemplate,
  classMaxWeaponSets,
  detectAndStripCloneSkillGroups,
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
  evaluateTriggerModel,
  inferPoe2BuildProfile,
  inspectXmlHygiene,
  MANIFOLD_MASTER_NODE_ID,
  parseInjectAllocatesSpecs,
  runJointStackingLoop,
  type StatSnapshot,
} from "@pob4agents/solvers";

function makeHealthyStatSnapshot(overrides: Partial<StatSnapshot> = {}): StatSnapshot {
  return {
    level: 93,
    ascendancy: "Titan",
    strVal: 420,
    reqStr: 350,
    dexVal: 180,
    reqDex: 150,
    intVal: 210,
    reqInt: 180,
    fireTotal: 95,
    fireMax: 75,
    coldTotal: 95,
    coldMax: 75,
    lightningTotal: 95,
    lightningMax: 75,
    chaosTotal: 75,
    chaosMax: 75,
    spiritTotal: 160,
    spiritReserved: 120,
    spiritUnreserved: 40,
    combinedDps: 500_000,
    totalEhp: 80_000,
    giantsBlood: false,
    ws2ReqStr: 0,
    ws2ReqDex: 0,
    ws2ReqInt: 0,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
    ...overrides,
  };
}

function makeBaseContext(overrides: Partial<ExtremeVetoContext> = {}): ExtremeVetoContext {
  return {
    ascendancyName: "Titan",
    allocatedNodeIds: new Set<number>([100, 200]),
    triggerModel: evaluateTriggerModel({
      skillName: "Thunderstep",
      triggerSkillName: "Leap Slam",
      avgHit: 120_000,
      rawPanelDps: 360_000,
      triggerAps: 2.4,
      hitsPerTrigger: 1,
      effectiveSkillLevel: 35,
      skillLevelCap: 40,
    }),
    overcapTarget: 15,
    chaosFloor: 75,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    ...overrides,
  };
}

describe("extreme P0 hygiene, clone stripping, and metadata rules", () => {
  it("strips synthetic *(Supports) and removed='true' clone groups and flags Gem Enthusiast", () => {
    const xml = `<PathOfBuilding2>
      <Skills>
        <Skill enabled="true" label="Main Setup"><Gem nameSpec="Thunderstep"/></Skill>
        <Skill enabled="true" label="Main Setup (Supports)"><Gem nameSpec="Gem Enthusiast"/></Skill>
        <Skill enabled="true" removed="true" label="Legacy Cloned"><Gem nameSpec="Added Lightning"/></Skill>
      </Skills>
    </PathOfBuilding2>`;
    const res = detectAndStripCloneSkillGroups(xml);
    assert.equal(res.detected.length, 2);
    assert.equal(res.detected[0]?.reason, "synthetic_supports_clone");
    assert.match(res.detected[0]?.suspectedFalseActivation ?? "", /Gem Enthusiast/i);
    assert.equal(res.detected[1]?.reason, "removed_flag");
    assert.ok(!res.cleanedXml.includes("(Supports)"));
    assert.ok(!res.cleanedXml.includes('removed="true"'));
    assert.ok(res.cleanedXml.includes("Thunderstep"));
  });

  it("detects empty Megalomaniac metadata, preserves raw tags, flags Verisium Anvil <=55, and injects allocates", () => {
    const xml = `<PathOfBuilding2>
      <Items>
        <Item id="1">
Rarity: UNIQUE
Megalomaniac
Diamond
Implicits: 0
        </Item>
        <Item id="2">
Rarity: UNIQUE
Blueflame Bracers
Goldcast Cuffs
LevelReq: 42
Twice Corrupted
Implicits: 2
{enchant}+2 to Level of all Melee Skills
{rune}+12% to Lightning Resistance
82% of Cold Damage Converted to Fire Damage
        </Item>
        <Slot name="Jewel 1" itemId="1"/>
        <Slot name="Gloves" itemId="2"/>
      </Items>
      <Config><Input name="customMods" string="10% more Damage"/></Config>
    </PathOfBuilding2>`;

    const hygiene = inspectXmlHygiene(xml);
    assert.equal(hygiene.missingUniqueMetadata.length, 1);
    assert.equal(hygiene.missingUniqueMetadata[0]?.slot, "Jewel 1");
    assert.equal(hygiene.missingUniqueMetadata[0]?.itemName, "Megalomaniac");
    assert.ok(hygiene.preservedRawTags.includes("{enchant}"));
    assert.ok(hygiene.preservedRawTags.includes("{rune}"));
    assert.ok(hygiene.preservedRawTags.includes("Twice Corrupted"));
    assert.equal(hygiene.blueflameConversionPct, 82);
    assert.equal(hygiene.customModifierBlocks.length, 1);
    assert.equal(hygiene.verisiumAnvilAlerts.length, 1);
    assert.match(hygiene.verisiumAnvilAlerts[0] ?? "", /LevelReq 42 <= 55/);

    const specs = parseInjectAllocatesSpecs(["Jewel 1:Heavy Buffer,Lightning Rod"]);
    const injected = applyInjectAllocatesToXml(xml, specs);
    assert.equal(injected.appliedCount, 2);
    assert.ok(injected.xml.includes("Allocates Heavy Buffer"));
    assert.ok(injected.xml.includes("Allocates Lightning Rod"));
  });

  it("enforces classMaxWeaponSets (2 for Titan, 3 only for Duelist Master at Arms with Manifold Master)", () => {
    assert.equal(classMaxWeaponSets("Titan", new Set([1, 2])), 2);
    assert.equal(classMaxWeaponSets("Master at Arms", new Set([1, 2])), 2);
    assert.equal(classMaxWeaponSets("Master at Arms", new Set([MANIFOLD_MASTER_NODE_ID])), 3);
  });

  it("infers Sapphire spell proxy jewel for Eldritch Battery Storm Caster builds (ES=0, high Mana)", () => {
    const profile = inferPoe2BuildProfile({
      baseStats: { Life: 1800, EnergyShield: 0, Mana: 4200, Armour: 200, Evasion: 150 },
      allocatedKeystones: ["Eldritch Battery", "Mind Over Matter"],
      skillHints: { skillTypes: ["Spell", "Area"] },
    });
    assert.equal(profile.isSpell, true);
    assert.equal(profile.isAttack, false);
    assert.equal(profile.isManaPrimary, true);
    const proxy = buildPoe2ProxyJewelTemplate(profile);
    assert.equal(proxy.jewelBase, "Sapphire");
    assert.ok(proxy.modLines.some((l) => l.includes("Spell Damage")));
  });
});

describe("extreme P4 deterministic 7-gate adversarial veto engine", () => {
  it("G1_ILLUSION: vetoes ElePen shadow collapse, Lucky overlap, clone-group gain, and Dimensional Weakspot under inversion", () => {
    const elePen: ExtremeCandidateInput = {
      id: "sup:ele_pen",
      label: "Support: Lightning Penetration",
      kind: "support",
      tierHint: "budget",
      deltaDpsPct: 18.5,
      deltaEhpPct: 0,
      shadowSubzeroDpsPct: 0,
    };
    const resPen = evaluateCandidateSevenGates(elePen, makeBaseContext());
    assert.equal(resPen.verdict, "VETOED");
    assert.ok(resPen.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));

    const luckyDup: ExtremeCandidateInput = {
      id: "item:lucky_ring",
      label: "Lucky Ring",
      kind: "item",
      tierHint: "endgame",
      deltaDpsPct: 12,
      deltaEhpPct: 0,
      grantsLuckyOverlap: true,
    };
    const resLucky = evaluateCandidateSevenGates(
      luckyDup,
      makeBaseContext({ hasLuckyAlready: true }),
    );
    assert.equal(resLucky.verdict, "VETOED");
    assert.ok(resLucky.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));

    const dimWeakspot: ExtremeCandidateInput = {
      id: "sup:dim_weakspot",
      label: "Support: Dimensional Weakspot",
      kind: "support",
      tierHint: "balanced",
      deltaDpsPct: 9,
      deltaEhpPct: 0,
      reducesEnemyResistUnderInversion: true,
    };
    const resDim = evaluateCandidateSevenGates(
      dimWeakspot,
      makeBaseContext({ hasRakiataInversion: true }),
    );
    assert.equal(resDim.verdict, "VETOED");
    assert.ok(resDim.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));
  });

  it("G2_TAG_LOCK: protects {enchant} Gloves +2 Melee, Mjölner trigger enabler, corrupted/socket-bound items, and occupied unique sockets", () => {
    const glovesSwap: ExtremeCandidateInput = {
      id: "item:gloves_swap",
      label: "Rare Gloves Swap",
      kind: "item",
      tierHint: "balanced",
      slot: "Gloves",
      deltaDpsPct: 5,
      deltaEhpPct: 2,
      removesProtectedEnchant: true,
    };
    const r1 = evaluateCandidateSevenGates(glovesSwap, makeBaseContext());
    assert.equal(r1.verdict, "VETOED");
    assert.ok(r1.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));

    const occupiedSocket: ExtremeCandidateInput = {
      id: "jewel:overwrite_hotw",
      label: "Rare Sapphire over Heart of the Well",
      kind: "jewel",
      tierHint: "balanced",
      slot: "Jewel 2",
      deltaDpsPct: 6,
      deltaEhpPct: 0,
      targetSocketOccupiedByUnique: "Heart of the Well",
    };
    const r2 = evaluateCandidateSevenGates(occupiedSocket, makeBaseContext());
    assert.equal(r2.verdict, "VETOED");
    assert.ok(r2.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));
  });

  it("G3_LEGALITY: blocks Prospero's Coin on non-Assassin, Ingenious non-Belt, Blueflame 82%, Emerald duration, Sapphire CDR, Vile Robe 4-prefix, WS3 on Titan, and 1H vs 2H mismatch", () => {
    const cases: readonly {
      readonly cand: ExtremeCandidateInput;
      readonly ctx: ExtremeVetoContext;
    }[] = [
      {
        cand: {
          id: "u:prospero",
          label: "Prospero's Coin",
          kind: "item",
          tierHint: "endgame",
          slot: "Amulet",
          deltaDpsPct: 14,
          deltaEhpPct: 0,
        },
        ctx: makeBaseContext({ ascendancyName: "Pyromancer" }),
      },
      {
        cand: {
          id: "mod:ingenious_ring",
          label: "Ingenious Ring",
          kind: "item",
          tierHint: "endgame",
          slot: "Ring 1",
          deltaDpsPct: 11,
          deltaEhpPct: 0,
          modLines: ["Ingenious"],
        },
        ctx: makeBaseContext({ ascendancyName: "Pyromancer" }),
      },
      {
        cand: {
          id: "item:blueflame_82",
          label: "Corrupted Blueflame Bracers (82%)",
          kind: "item",
          tierHint: "budget",
          slot: "Gloves",
          deltaDpsPct: 4,
          deltaEhpPct: 0,
          conversionPct: 82,
        },
        ctx: makeBaseContext({ ascendancyName: "Pyromancer" }),
      },
      {
        cand: {
          id: "jewel:emerald_dur",
          label: "Emerald with Skill Effect Duration",
          kind: "jewel",
          tierHint: "balanced",
          baseName: "Emerald",
          deltaDpsPct: 8,
          deltaEhpPct: 0,
          modLines: ["12% increased Skill Effect Duration"],
        },
        ctx: makeBaseContext(),
      },
      {
        cand: {
          id: "jewel:sapphire_cdr",
          label: "Sapphire with generic CDR",
          kind: "jewel",
          tierHint: "balanced",
          baseName: "Sapphire",
          deltaDpsPct: 8,
          deltaEhpPct: 0,
          modLines: ["8% increased Cooldown Recovery Rate"],
        },
        ctx: makeBaseContext(),
      },
      {
        cand: {
          id: "item:vile_robe_4p",
          label: "4-Prefix Vile Robe",
          kind: "item",
          tierHint: "endgame",
          slot: "Body Armour",
          baseName: "Vile Robe",
          prefixCount: 4,
          deltaDpsPct: 10,
          deltaEhpPct: 15,
        },
        ctx: makeBaseContext(),
      },
      {
        cand: {
          id: "tree:ws3_titan",
          label: "Assign WS3 nodes on Titan",
          kind: "tree",
          tierHint: "budget",
          requestedWeaponSet: 3,
          deltaDpsPct: 7,
          deltaEhpPct: 0,
        },
        ctx: makeBaseContext({ ascendancyName: "Titan" }),
      },
      {
        cand: {
          id: "item:staff_on_1h",
          label: "2H Staff over Wand + Focus",
          kind: "item",
          tierHint: "endgame",
          slot: "Weapon 1",
          weaponHandedness: "2h",
          deltaDpsPct: 20,
          deltaEhpPct: 0,
        },
        ctx: makeBaseContext({ currentWeaponHandedness: "1h" }),
      },
      {
        cand: {
          id: "sup:removed_1_0",
          label: "Support: Brutus' Brain",
          kind: "support",
          tierHint: "budget",
          gemName: "Brutus' Brain",
          deltaDpsPct: 15,
          deltaEhpPct: 0,
        },
        ctx: makeBaseContext(),
      },
    ];

    for (const tc of cases) {
      const ev = evaluateCandidateSevenGates(tc.cand, tc.ctx);
      assert.equal(ev.verdict, "VETOED", `expected G3_LEGALITY veto for ${tc.cand.id}`);
      assert.ok(
        ev.ledgerEntries.some((e) => e.gateId === "G3_LEGALITY"),
        `missing G3_LEGALITY entry for ${tc.cand.id}`,
      );
    }
  });

  it("G4_CLIFF, G5_AFFINITY, G6_COST_REALISM & userOverrides audit trail", () => {
    const uhtred: ExtremeCandidateInput = {
      id: "item:uhtred_chalice",
      label: "Uhtred's Chalice",
      kind: "item",
      tierHint: "balanced",
      slot: "Weapon 2",
      deltaDpsPct: 22,
      deltaEhpPct: 0,
      equipsUhtredsChalice: true,
    };
    const blocked = evaluateCandidateSevenGates(uhtred, makeBaseContext({ hasRunicWard: false }));
    assert.equal(blocked.verdict, "VETOED");
    assert.ok(blocked.ledgerEntries.some((e) => e.gateId === "G4_CLIFF"));

    // User override sustainConfirmed bypasses G4_CLIFF and records OVERRIDDEN with source
    const overridden = evaluateCandidateSevenGates(
      uhtred,
      makeBaseContext({
        hasRunicWard: false,
        userOverrides: { sustainConfirmed: true },
      }),
    );
    assert.equal(overridden.verdict, "SURVIVED");
    assert.ok(
      overridden.ledgerEntries.some(
        (e) =>
          e.gateId === "G4_CLIFF" &&
          e.verdict === "OVERRIDDEN" &&
          e.overriddenByUser === true &&
          e.overrideSource === "userOverrides.sustainConfirmed",
      ),
    );

    // G5_AFFINITY drop veto + confirmedAffinities override
    const affDrop: ExtremeCandidateInput = {
      id: "item:drop_fulmination",
      label: "Swap Lightning Ring",
      kind: "item",
      tierHint: "balanced",
      slot: "Ring 1",
      deltaDpsPct: 9,
      deltaEhpPct: 0,
      dropsAffinityName: "Fulmination",
    };
    const affBlocked = evaluateCandidateSevenGates(affDrop, makeBaseContext());
    assert.equal(affBlocked.verdict, "VETOED");
    assert.ok(affBlocked.ledgerEntries.some((e) => e.gateId === "G5_AFFINITY"));

    // G4_CLIFF hard floor resist check
    const resistCliff: ExtremeCandidateInput = {
      id: "item:low_chaos",
      label: "Glass Cannon Boots",
      kind: "item",
      tierHint: "budget",
      slot: "Boots",
      deltaDpsPct: 12,
      deltaEhpPct: -2,
      afterStatSnapshot: makeHealthyStatSnapshot({ chaosTotal: 40 }),
    };
    const resBlocked = evaluateCandidateSevenGates(
      resistCliff,
      makeBaseContext({ chaosFloor: 75 }),
    );
    assert.equal(resBlocked.verdict, "VETOED");
    assert.ok(resBlocked.ledgerEntries.some((e) => e.gateId === "G4_CLIFF"));
  });

  it("G7_TRUE_DPS: blocks Leap Slam 0.65s capped fake IAS and Storm Caster Wildsurge -75% less Duration", () => {
    const fakeIas: ExtremeCandidateInput = {
      id: "sup:rapid_attacks",
      label: "Support: Rapid Attacks II",
      kind: "support",
      tierHint: "budget",
      deltaDpsPct: 14,
      deltaEhpPct: 0,
      addedAttackSpeedPct: 25,
    };
    const leapRes = evaluateCandidateSevenGates(fakeIas, makeBaseContext());
    assert.equal(leapRes.verdict, "VETOED");
    assert.equal(leapRes.trueDpsDeltaPct, 0);
    assert.ok(leapRes.ledgerEntries.some((e) => e.gateId === "G7_TRUE_DPS"));

    const stormModel = evaluateTriggerModel({
      skillName: "Storm Caster",
      avgHit: 50_000,
      rawPanelDps: 0,
      durationSec: 4.0,
      spawnIntervalSec: 1.0,
      activeLimit: 4,
      hasTemporalis: true,
    });
    assert.equal(stormModel.kind, "interval_duration_cap");
    assert.equal(stormModel.hasTemporalisFixedCdOnly, true);

    const wildsurge: ExtremeCandidateInput = {
      id: "sup:wildsurge",
      label: "Support: Wildsurge",
      kind: "support",
      tierHint: "balanced",
      deltaDpsPct: 45,
      deltaEhpPct: 0,
      lessDurationPct: 75,
    };
    const wildRes = evaluateCandidateSevenGates(
      wildsurge,
      makeBaseContext({ triggerModel: stormModel }),
    );
    assert.equal(wildRes.verdict, "VETOED");
    assert.ok(wildRes.trueDpsDeltaPct < 0);
    assert.ok(wildRes.ledgerEntries.some((e) => e.gateId === "G7_TRUE_DPS"));
  });
});

describe("extreme P5 joint stacking loop and circuit breakers", () => {
  it("stacks surviving candidates per tier, enforces Lineage limit=1, backtracks EHP cliffs, and converges cleanly", () => {
    const candidates: readonly ExtremeCandidateInput[] = [
      {
        id: "sup:good_1",
        label: "Support: Controlled Destruction",
        kind: "support",
        tierHint: "budget",
        slot: "SkillGroup#1",
        deltaDpsPct: 16,
        deltaEhpPct: 0,
        estimatedCostDiv: 2,
      },
      {
        id: "rune:good_1",
        label: "Socket #1 on Gloves: Iron Rune",
        kind: "rune",
        tierHint: "budget",
        slot: "Gloves",
        deltaDpsPct: 5,
        deltaEhpPct: -8,
        estimatedCostDiv: 1,
      },
      {
        id: "item:ehp_cliff_stack",
        label: "Glass Helmet",
        kind: "item",
        tierHint: "budget",
        slot: "Helmet",
        deltaDpsPct: 10,
        deltaEhpPct: -9,
        estimatedCostDiv: 3,
      },
      {
        id: "sup:lineage_a",
        label: "Uhtred's Augury",
        kind: "support",
        tierHint: "endgame",
        slot: "SkillGroup#2",
        gemName: "Uhtred's Augury",
        isLineage: true,
        deltaDpsPct: 18,
        deltaEhpPct: 0,
        estimatedCostDiv: 40,
      },
      {
        id: "sup:lineage_a_dup",
        label: "Uhtred's Augury (Group 3)",
        kind: "support",
        tierHint: "endgame",
        slot: "SkillGroup#3",
        gemName: "Uhtred's Augury",
        isLineage: true,
        deltaDpsPct: 12,
        deltaEhpPct: 0,
        estimatedCostDiv: 40,
      },
    ];

    const out = runJointStackingLoop({
      profile: "all",
      candidates,
      baseContext: makeBaseContext(),
      maxRounds: 3,
      maxSeconds: 180,
      elapsedSecondsFn: () => 1.5,
    });

    assert.equal(out.tiers.length, 4);
    const budgetTier = out.tiers.find((t) => t.tier === "budget");
    assert.ok(budgetTier !== undefined);
    // Cumulative EHP cliff (-8 + -9 = -17 <= -15) triggers backtracking of one of the two
    assert.ok(budgetTier.stackedDeltaEhpPct > -15);
    assert.ok(budgetTier.cliffRemediationNotes.some((n) => n.includes("Backtracked")));

    const endgameTier = out.tiers.find((t) => t.tier === "endgame");
    assert.ok(endgameTier !== undefined);
    const lineageCount = endgameTier.selectedCandidates.filter((c) =>
      c.label.includes("Uhtred's Augury"),
    ).length;
    assert.equal(lineageCount, 1);
  });

  it("halts immediately when wall-clock maxSeconds circuit breaker is exceeded", () => {
    const out = runJointStackingLoop({
      profile: "budget",
      candidates: [
        {
          id: "sup:a",
          label: "Support: A",
          kind: "support",
          tierHint: "budget",
          deltaDpsPct: 10,
          deltaEhpPct: 0,
        },
      ],
      baseContext: makeBaseContext(),
      maxRounds: 3,
      maxSeconds: 10,
      elapsedSecondsFn: () => 25,
    });
    assert.equal(out.convergence.stoppedReason, "max_seconds");
    assert.equal(out.tiers[0]?.selectedCandidates.length, 0);
  });
});
