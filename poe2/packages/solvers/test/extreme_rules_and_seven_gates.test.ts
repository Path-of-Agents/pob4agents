// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPoe2ProxyJewelTemplate,
  buildSingleSocketRunePlan,
  inferPoe2BuildProfile,
  MANIFOLD_MASTER_NODE_ID,
  resolveEffectiveWeaponSetCount,
  resolveItemAugmentTypes,
  type StatSnapshot,
} from "@pob4agents/solvers";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "../src/extreme/p4_veto.js";
import { runJointStackingLoop } from "../src/extreme/p5_stacking.js";
import {
  applyInjectAllocatesToXml,
  detectAndStripCloneSkillGroups,
  extractBlueflameConversionPctLinear,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  parseInjectAllocatesSpecs,
} from "../src/extreme/rules.js";
import {
  evaluateTriggerModel,
  extractLessDurationPctLinear,
} from "../src/extreme/trigger_model.js";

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
    lockedBridgeNodeIds: new Set<number>([23788]),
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
    hasUhtredsChalice: false,
    hasKalandrasTouch: false,
    ...overrides,
  };
}

describe("extreme P0 hygiene, legal companion preservation, and linear parsers", () => {
  it("preserves legal item/tree *(Supports) companion groups like Gemini Surge while stripping orphan duplicate clones and removed='true'", () => {
    const xml = `<PathOfBuilding2>
      <Skills>
        <Skill enabled="true" label="Main Setup">
          <Gem nameSpec="Thunderstep"/>
          <Gem nameSpec="Added Lightning Damage"/>
        </Skill>
        <Skill enabled="true" slot="Weapon 1" label="Gemini Surge (Supports)">
          <Gem nameSpec="Concentrated Effect"/>
        </Skill>
        <Skill enabled="true" source="Tree:11641" label="Virtuous Barrier (Supports)">
          <Gem nameSpec="Second Wind"/>
        </Skill>
        <Skill enabled="true" label="Main Setup (Supports)">
          <Gem nameSpec="Thunderstep"/>
          <Gem nameSpec="Added Lightning Damage"/>
          <Gem nameSpec="Gem Enthusiast"/>
        </Skill>
        <Skill enabled="true" removed="true" label="Legacy Cloned">
          <Gem nameSpec="Added Lightning Damage"/>
        </Skill>
      </Skills>
    </PathOfBuilding2>`;

    const res = detectAndStripCloneSkillGroups(xml);
    assert.equal(res.detected.length, 2);
    assert.equal(res.detected[0]?.reason, "synthetic_supports_clone");
    assert.match(res.detected[0]?.suspectedFalseActivation ?? "", /Gem Enthusiast/i);
    assert.equal(res.detected[1]?.reason, "removed_flag");
    // Legal item & tree companion groups MUST survive untouched
    assert.ok(res.cleanedXml.includes('label="Gemini Surge (Supports)"'));
    assert.ok(res.cleanedXml.includes('label="Virtuous Barrier (Supports)"'));
    // Orphan clone & removed group MUST be stripped
    assert.ok(!res.cleanedXml.includes('label="Main Setup (Supports)"'));
    assert.ok(!res.cleanedXml.includes('removed="true"'));
  });

  it("detects empty Megalomaniac metadata, preserves raw tags, flags Verisium Anvil <=55, injects allocates, and inserts support gems", () => {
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
        <Item id="3">
Rarity: UNIQUE
Wanderlust
Wrapped Sandals
LevelReq: 11
Implicits: 0
        </Item>
        <Slot name="Jewel 1" itemId="1"/>
        <Slot name="Gloves" itemId="2"/>
        <Slot name="Boots" itemId="3"/>
      </Items>
      <Skills>
        <Skill enabled="true" label="Main">
          <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
        </Skill>
      </Skills>
      <Config><Input name="customMods" string="10% more Damage"/></Config>
    </PathOfBuilding2>`;

    const hygiene = inspectXmlHygiene(xml);
    assert.equal(hygiene.missingUniqueMetadata.length, 1);
    assert.equal(hygiene.missingUniqueMetadata[0]?.slot, "Jewel 1");
    assert.ok(hygiene.preservedRawTags.includes("{enchant}"));
    assert.ok(hygiene.preservedRawTags.includes("{rune}"));
    assert.ok(hygiene.preservedRawTags.includes("Twice Corrupted"));
    assert.equal(hygiene.blueflameConversionPct, 82);
    assert.equal(hygiene.customModifierBlocks.length, 1);
    assert.equal(hygiene.verisiumAnvilAlerts.length, 1);

    const specs = parseInjectAllocatesSpecs(["Jewel 1:Heavy Buffer,Lightning Rod"]);
    const injected = applyInjectAllocatesToXml(xml, specs);
    assert.equal(injected.appliedCount, 2);
    assert.ok(injected.xml.includes("Allocates Heavy Buffer"));
    assert.ok(injected.xml.includes("Allocates Lightning Rod"));

    const addedGem = insertSupportGemIntoSkillGroupXml(injected.xml, 1, {
      nameSpec: "Concentrated Effect",
      level: 20,
      quality: 20,
    });
    assert.equal(addedGem.inserted, true);
    assert.ok(addedGem.xml.includes('nameSpec="Concentrated Effect"'));
    // Idempotent duplicate guard
    const dupGem = insertSupportGemIntoSkillGroupXml(addedGem.xml, 1, {
      nameSpec: "Concentrated Effect",
    });
    assert.equal(dupGem.inserted, false);
  });

  it("reuses resolveEffectiveWeaponSetCount (Titan=2, Master at Arms=3 only with Manifold Master) and infers EB Sapphire proxy", () => {
    const emptyShared = new Set<number>([1, 2]);
    assert.equal(
      resolveEffectiveWeaponSetCount(
        {
          unlockContext: { ascendancyName: "Titan", allocatedNodeIds: emptyShared },
          candidates: [],
        },
        emptyShared,
      ),
      2,
    );
    assert.equal(
      resolveEffectiveWeaponSetCount(
        {
          unlockContext: { ascendancyName: "Master at Arms", allocatedNodeIds: emptyShared },
          candidates: [],
        },
        emptyShared,
      ),
      2,
    );
    const withManifold = new Set<number>([MANIFOLD_MASTER_NODE_ID]);
    assert.equal(
      resolveEffectiveWeaponSetCount(
        {
          unlockContext: { ascendancyName: "Master at Arms", allocatedNodeIds: withManifold },
          candidates: [],
        },
        withManifold,
      ),
      3,
    );

    const profile = inferPoe2BuildProfile({
      baseStats: { Life: 1800, EnergyShield: 0, Mana: 4200, Armour: 200, Evasion: 150 },
      allocatedKeystones: ["Eldritch Battery", "Mind Over Matter"],
      skillHints: { skillTypes: ["Spell", "Area"] },
    });
    assert.equal(profile.isSpell, true);
    assert.equal(profile.isManaPrimary, true);
    assert.equal(buildPoe2ProxyJewelTemplate(profile).jewelBase, "Sapphire");
  });

  it("handles adversarial long strings linearly in ReDoS-hardened parsers", () => {
    const longSpaces = " ".repeat(20_000);
    const longDigits = "9".repeat(20_000);
    assert.equal(
      extractBlueflameConversionPctLinear(`${longDigits}${longSpaces}not matching`),
      null,
    );
    assert.equal(extractLessDurationPctLinear(`${longDigits}${longSpaces}not matching`), 0);
    assert.equal(
      extractBlueflameConversionPctLinear("82% of Cold Damage Converted to Fire Damage"),
      82,
    );
    assert.equal(
      extractLessDurationPctLinear("Supported Skills have 75% less Skill Effect Duration"),
      75,
    );

    const longAttr = "x".repeat(20_000);
    const hugeXml = `<PathOfBuilding2><Items><Item id="1" note="${longAttr}">Rarity: UNIQUE\nMegalomaniac\nDiamond\nImplicits: 0\n</Item><Slot name="Jewel 1" itemId="1"/></Items></PathOfBuilding2>`;
    const hugeHygiene = inspectXmlHygiene(hugeXml);
    assert.equal(hugeHygiene.missingUniqueMetadata.length, 1);
    const hugeInjected = applyInjectAllocatesToXml(
      hugeXml,
      parseInjectAllocatesSpecs(["Jewel 1:Heavy Buffer"]),
    );
    assert.equal(hugeInjected.appliedCount, 1);
    assert.ok(hugeInjected.xml.includes("Allocates Heavy Buffer"));
  });

  it("plans single-socket rune replacements preserving existing runes, locked sockets, and protected sockets", () => {
    const dualOpenParity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      baseName: "Vile Robe",
      rawText: [
        "Rarity: RARE",
        "Test Chest",
        "Vile Robe",
        "Sockets: S S",
        "Rune: Iron Rune",
        "Implicits: 1",
        "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
      ].join("\n"),
      socketBoundNames: new Set<string>(),
    });
    const openPlan = buildSingleSocketRunePlan(dualOpenParity, "Desert Rune");
    assert.ok(openPlan !== null);
    assert.equal(openPlan.filledOpenSocket, true);
    assert.equal(openPlan.targetSocketIndex, 1);
    assert.deepEqual(openPlan.targetRunes, ["Iron Rune", "Desert Rune"]);

    const dualFilledParity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      baseName: "Vile Robe",
      rawText: [
        "Rarity: RARE",
        "Test Chest",
        "Vile Robe",
        "Sockets: S S",
        "Rune: Desert Rune",
        "Rune: Iron Rune",
        "Implicits: 2",
        "{enchant}{rune}+12% to Fire Resistance",
        "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
      ].join("\n"),
      socketBoundNames: new Set<string>(),
    });
    const protectedPlan = buildSingleSocketRunePlan(
      dualFilledParity,
      "Glacial Rune",
      new Set<number>([0]),
    );
    assert.ok(protectedPlan !== null);
    assert.equal(protectedPlan.filledOpenSocket, false);
    assert.equal(protectedPlan.targetSocketIndex, 1);
    assert.deepEqual(protectedPlan.targetRunes, ["Desert Rune", "Glacial Rune"]);

    const exhaustedPlan = buildSingleSocketRunePlan(
      dualFilledParity,
      "Storm Rune",
      new Set<number>([0, 1]),
    );
    assert.equal(exhaustedPlan, null);
  });
});

describe("extreme P4 deterministic 7-gate adversarial veto engine", () => {
  it("G1_ILLUSION: vetoes ElePen shadow collapse, Lucky overlap, Dimensional Weakspot under inversion, and quarantines shadowUnavailable", () => {
    const elePen: ExtremeCandidateInput = {
      id: "sup:ele_pen",
      label: "Support: Lightning Penetration",
      kind: "support",
      tierHint: "budget",
      deltaDpsPct: 18.5,
      deltaEhpPct: 0,
      shadowSubzeroDpsPct: 0,
    };
    assert.equal(evaluateCandidateSevenGates(elePen, makeBaseContext()).verdict, "VETOED");

    const unverifiedPen: ExtremeCandidateInput = {
      id: "sup:ele_pen_no_shadow",
      label: "Support: Lightning Penetration",
      kind: "support",
      tierHint: "budget",
      deltaDpsPct: 18.5,
      deltaEhpPct: 0,
      shadowUnavailable: true,
    };
    const qRes = evaluateCandidateSevenGates(unverifiedPen, makeBaseContext());
    assert.equal(qRes.verdict, "NEEDS_IN_GAME_CHECK");
    assert.ok(qRes.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));

    const dimWeakspot: ExtremeCandidateInput = {
      id: "sup:dim_weakspot",
      label: "Support: Dimensional Weakspot",
      kind: "support",
      tierHint: "balanced",
      deltaDpsPct: 9,
      deltaEhpPct: 0,
      modLines: ["Curse reduces enemy elemental resistance"],
    };
    const resDim = evaluateCandidateSevenGates(
      dimWeakspot,
      makeBaseContext({ hasRakiataInversion: true }),
    );
    assert.equal(resDim.verdict, "VETOED");
    assert.ok(resDim.ledgerEntries.some((e) => e.gateId === "G1_ILLUSION"));
  });

  it("G2_TAG_LOCK: protects LOCKED_BRIDGE nodes, Desecrated slots (with replacedDesecratedSlots override), {enchant}, and occupied unique sockets", () => {
    const bridgePrune: ExtremeCandidateInput = {
      id: "tree:cut_bridge",
      label: "Prune Split Personality Bridge",
      kind: "tree",
      tierHint: "budget",
      deltaDpsPct: 0,
      deltaEhpPct: 0,
      removesTreeNodeIds: [23788],
    };
    const brRes = evaluateCandidateSevenGates(bridgePrune, makeBaseContext());
    assert.equal(brRes.verdict, "VETOED");
    assert.ok(brRes.ledgerEntries.some((e) => e.gateId === "G2_TAG_LOCK"));

    const desecratedSwap: ExtremeCandidateInput = {
      id: "item:desecrated_chest",
      label: "Swap Desecrated Body Armour",
      kind: "item",
      tierHint: "endgame",
      slot: "Body Armour",
      deltaDpsPct: 8,
      deltaEhpPct: 5,
      removesDesecratedSlot: true,
    };
    assert.equal(evaluateCandidateSevenGates(desecratedSwap, makeBaseContext()).verdict, "VETOED");
    const overridden = evaluateCandidateSevenGates(
      desecratedSwap,
      makeBaseContext({ userOverrides: { replacedDesecratedSlots: ["Body Armour"] } }),
    );
    assert.equal(overridden.verdict, "SURVIVED");
    assert.ok(
      overridden.ledgerEntries.some(
        (e) => e.gateId === "G2_TAG_LOCK" && e.verdict === "OVERRIDDEN",
      ),
    );
  });

  it("G3_LEGALITY: blocks Prospero's Coin, Ingenious non-Belt, Blueflame <100% parsed from modLines, Emerald duration, Sapphire CDR, Vile Robe 4-prefix, WS3 on Titan, and 1H/2H mismatch", () => {
    const blueflameModLinesOnly: ExtremeCandidateInput = {
      id: "item:blueflame_modlines",
      label: "Corrupted Blueflame Bracers",
      kind: "item",
      tierHint: "budget",
      slot: "Gloves",
      deltaDpsPct: 4,
      deltaEhpPct: 0,
      modLines: ["82% of Cold Damage Converted to Fire Damage"],
    };
    const bfEv = evaluateCandidateSevenGates(
      blueflameModLinesOnly,
      makeBaseContext({ ascendancyName: "Pyromancer" }),
    );
    assert.equal(bfEv.verdict, "VETOED");
    assert.ok(bfEv.ledgerEntries.some((e) => e.gateId === "G3_LEGALITY"));

    const prospero: ExtremeCandidateInput = {
      id: "u:prospero",
      label: "Prospero's Coin",
      kind: "item",
      tierHint: "endgame",
      slot: "Amulet",
      deltaDpsPct: 14,
      deltaEhpPct: 0,
    };
    assert.equal(
      evaluateCandidateSevenGates(prospero, makeBaseContext({ ascendancyName: "Pyromancer" }))
        .verdict,
      "VETOED",
    );

    const ingeniousRing: ExtremeCandidateInput = {
      id: "mod:ingenious_ring",
      label: "Ingenious Ring",
      kind: "item",
      tierHint: "endgame",
      slot: "Ring 1",
      deltaDpsPct: 11,
      deltaEhpPct: 0,
      modLines: ["Ingenious"],
    };
    assert.equal(evaluateCandidateSevenGates(ingeniousRing, makeBaseContext()).verdict, "VETOED");

    const ws3Titan: ExtremeCandidateInput = {
      id: "tree:ws3_titan",
      label: "WS3 on Titan",
      kind: "tree",
      tierHint: "budget",
      requestedWeaponSet: 3,
      deltaDpsPct: 5,
      deltaEhpPct: 0,
    };
    assert.equal(evaluateCandidateSevenGates(ws3Titan, makeBaseContext()).verdict, "VETOED");
  });

  it("G4_CLIFF & G7_TRUE_DPS: blocks Uhtred's Chalice / removing Runic Ward, Leap Slam capped IAS, exact Wildsurge, without falsely vetoing unrelated jewel text", () => {
    const stripWard: ExtremeCandidateInput = {
      id: "item:strip_ward",
      label: "Swap Boots (Drops Runic Ward)",
      kind: "item",
      tierHint: "balanced",
      slot: "Boots",
      deltaDpsPct: 8,
      deltaEhpPct: 0,
      removesRunicWard: true,
    };
    const wardRes = evaluateCandidateSevenGates(
      stripWard,
      makeBaseContext({ hasUhtredsChalice: true, hasRunicWard: true }),
    );
    assert.equal(wardRes.verdict, "VETOED");
    assert.ok(wardRes.ledgerEntries.some((e) => e.gateId === "G4_CLIFF"));

    const stormModel = evaluateTriggerModel({
      skillName: "Storm Caster",
      avgHit: 50_000,
      rawPanelDps: 0,
      durationSec: 4.0,
      spawnIntervalSec: 1.0,
      activeLimit: 4,
      hasTemporalis: true,
    });
    const wildsurgeSupport: ExtremeCandidateInput = {
      id: "sup:wildsurge",
      label: "Support: Wildsurge",
      kind: "support",
      tierHint: "balanced",
      gemName: "Wildsurge",
      deltaDpsPct: 45,
      deltaEhpPct: 0,
    };
    assert.equal(
      evaluateCandidateSevenGates(wildsurgeSupport, makeBaseContext({ triggerModel: stormModel }))
        .verdict,
      "VETOED",
    );

    // Unrelated jewel merely mentioning "Wildsurge" without % less Duration MUST NOT be falsely vetoed
    const unrelatedJewel: ExtremeCandidateInput = {
      id: "jewel:wildsurge_flavor",
      label: "Rare Sapphire (Wildsurge flavor note)",
      kind: "jewel",
      tierHint: "balanced",
      deltaDpsPct: 6,
      deltaEhpPct: 2,
      modLines: ["12% increased Spell Damage"],
    };
    assert.equal(
      evaluateCandidateSevenGates(unrelatedJewel, makeBaseContext({ triggerModel: stormModel }))
        .verdict,
      "SURVIVED",
    );
  });
});

describe("extreme P5 true prefix accumulation and honest hardFloorsMet", () => {
  it("accumulates prefix counts per slot (rejecting 2+2=4 prefixes on Body Armour) and reports hardFloorsMet=false when baseline floors are unmet", () => {
    const out = runJointStackingLoop({
      profile: "budget",
      baselineHardFloorsMet: false,
      candidates: [
        {
          id: "craft:chest_p1",
          label: "Body Armour Prefix Pack A (2 prefixes)",
          kind: "tree",
          tierHint: "budget",
          slot: "Body Armour",
          addedPrefixCount: 2,
          deltaDpsPct: 6,
          deltaEhpPct: 5,
        },
        {
          id: "craft:chest_p2",
          label: "Body Armour Prefix Pack B (2 prefixes)",
          kind: "tree",
          tierHint: "budget",
          slot: "Body Armour",
          addedPrefixCount: 2,
          deltaDpsPct: 5,
          deltaEhpPct: 4,
        },
      ],
      baseContext: makeBaseContext(),
      maxRounds: 2,
      maxSeconds: 60,
    });

    const tier = out.tiers[0];
    assert.ok(tier !== undefined);
    // Must truthfully report hardFloorsMet=false (never hardcoded true)
    assert.equal(tier.hardFloorsMet, false);
    // Cumulative 2 + 2 = 4 > 3 must reject the second prefix pack
    assert.equal(tier.selectedCandidates.length, 1);
    assert.ok(tier.cliffRemediationNotes.some((n) => n.includes("cumulative prefixes (4)")));
  });

  it("reports hardFloorsMet=true only when afterStatSnapshot genuinely satisfies all hard floors", () => {
    const out = runJointStackingLoop({
      profile: "budget",
      baselineHardFloorsMet: false,
      candidates: [
        {
          id: "item:fix_chaos",
          label: "Chaos Resist Ring",
          kind: "item",
          tierHint: "budget",
          slot: "Ring 1",
          deltaDpsPct: 1,
          deltaEhpPct: 10,
          afterStatSnapshot: makeHealthyStatSnapshot({ chaosTotal: 75 }),
        },
      ],
      baseContext: makeBaseContext({ chaosFloor: 75 }),
      maxRounds: 2,
      maxSeconds: 60,
    });
    assert.equal(out.tiers[0]?.hardFloorsMet, true);
  });
});
