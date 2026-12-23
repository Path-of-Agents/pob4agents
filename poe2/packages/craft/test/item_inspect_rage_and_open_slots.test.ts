// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripNumbersToPattern as coreStripNumbersToPattern } from "@pob4agents/core";
import {
  CraftMdpSolver,
  CraftSspV2Solver,
  stripNumbersToPattern as craftStripNumbersToPattern,
  createCraftingState,
  hasUnmeasuredTargetNote,
  inspectItemText,
  PriceBook,
} from "../src/index.js";
import { stateToMdpKey } from "../src/mdp/cache.js";
import {
  effectiveAffixCounts,
  hasOnlyUnmeasuredTargets,
  hasOpenPrefix,
  hasOpenSuffix,
} from "../src/rules/state_helpers.js";
import { craftingStateToV2State, resolveGoalSet } from "../src/ssp_v2/state_codec.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("item inspect PoE2 1.0 Maximum Rage, unknown-side open slots, and Unique modifiers", () => {
  const engine = loadRealEngine();

  it("matches +7 to Maximum Rage as T2 Suffix on Crown Mace (3P/3S, 0P/0S open, zero not-in-base-pool warning)", () => {
    const crownMace = [
      "Rarity: RARE",
      "Apocalypse Bash",
      "Crown Mace",
      "Quality: +20%",
      "Item Level: 82",
      "Sockets: S",
      "Implicits: 1",
      "20% Surpassing chance for Empowered Slams to cause an Aftershock",
      "{fractured}Adds 13 to 24 Physical Damage",
      "+7 to Maximum Rage",
      "{desecrated}Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");

    const rep = inspectItemText(crownMace, engine);
    assert.equal(rep.baseSlug, "One_Hand_Maces");
    assert.equal(rep.prefixes.length, 3);
    assert.equal(rep.suffixes.length, 3);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 0);
    assert.equal(rep.openTotal, 0);
    assert.equal(hasOpenPrefix(rep.state), false);
    assert.equal(hasOpenSuffix(rep.state), false);

    const rageMod = rep.suffixes.find((m) => m.rawText.includes("Maximum Rage"));
    assert.ok(rageMod !== undefined, "expected +7 to Maximum Rage in suffixes");
    assert.equal(rageMod.modId, "MaximumRage1");
    assert.equal(rageMod.affixSide, "suffix");
    assert.equal(rageMod.sourcePool, "normal");
    assert.equal(rageMod.displayTier, 2);
    assert.equal(rageMod.requiredLevel, 55);
    assert.equal(rageMod.resolved, true);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "NOT_IN_BASE_POOL"),
      false,
    );
  });

  it("resolves Maximum Rage suffixes across sibling PoE2 1.0 weapon bases and CN text", () => {
    const cases: ReadonlyArray<{
      readonly base: string;
      readonly slug: string;
      readonly line: string;
      readonly expectedModId: string;
      readonly expectedTier: number;
    }> = [
      {
        base: "Massive Greathammer",
        slug: "Two_Hand_Maces",
        line: "+15 to Maximum Rage",
        expectedModId: "MaximumRageTwoHand2",
        expectedTier: 1,
      },
      {
        base: "Crown Mace",
        slug: "One_Hand_Maces",
        line: "+7 怒火上限",
        expectedModId: "MaximumRage1",
        expectedTier: 2,
      },
      {
        base: "Shortsword",
        slug: "One_Hand_Swords",
        line: "+10 to Maximum Rage",
        expectedModId: "MaximumRage2",
        expectedTier: 1,
      },
      {
        base: "Changeling Talisman",
        slug: "Talismans",
        line: "+10 to Maximum Rage",
        expectedModId: "MaximumRageTwoHand1",
        expectedTier: 2,
      },
    ];

    for (const tc of cases) {
      const text = [
        "Rarity: RARE",
        "Rage Sample",
        tc.base,
        "Item Level: 82",
        "Implicits: 0",
        tc.line,
      ].join("\n");
      const rep = inspectItemText(text, engine);
      assert.equal(rep.baseSlug, tc.slug);
      assert.equal(rep.suffixes.length, 1, `expected suffix on ${tc.base}`);
      assert.equal(rep.prefixes.length, 0);
      assert.equal(rep.unknownAffixes.length, 0);
      assert.equal(rep.suffixes[0]?.modId, tc.expectedModId);
      assert.equal(rep.suffixes[0]?.displayTier, tc.expectedTier);
      assert.equal(rep.suffixes[0]?.resolved, true);
    }
  });

  it("never inflates prefixes or reports phantom open slots for unknown-side mods across Rare/Magic/Jewel", () => {
    const unknownLine = "Grants +7 Phantom Mystery Power on Tuesday";

    // Rare 3P + 2S + 1 truly unknown -> 0P / 0S, prefixes <= 3 (never 4P / 2S + 0P / 1S)
    const rare3P2S1U = [
      "Rarity: RARE",
      "Full Six",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
      "Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const r1 = inspectItemText(rare3P2S1U, engine);
    assert.equal(r1.prefixes.length, 3);
    assert.equal(r1.suffixes.length, 2);
    assert.equal(r1.unknownAffixes.length, 1);
    assert.equal(r1.openPrefixes, 0);
    assert.equal(r1.openSuffixes, 0);
    assert.equal(r1.openTotal, 0);
    assert.equal(hasOpenPrefix(r1.state), false);
    assert.equal(hasOpenSuffix(r1.state), false);

    // Rare 2P + 3S + 1 truly unknown -> 0P / 0S
    const rare2P3S1U = [
      "Rarity: RARE",
      "Full Suffixes",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
      "+7 to Maximum Rage",
    ].join("\n");
    const r2 = inspectItemText(rare2P3S1U, engine);
    assert.equal(r2.prefixes.length, 2);
    assert.equal(r2.suffixes.length, 3);
    assert.equal(r2.unknownAffixes.length, 1);
    assert.equal(r2.openPrefixes, 0);
    assert.equal(r2.openSuffixes, 0);
    assert.equal(r2.openTotal, 0);
    assert.equal(hasOpenPrefix(r2.state), false);
    assert.equal(hasOpenSuffix(r2.state), false);

    // Rare 2P + 2S + 1 truly unknown -> openTotal === 1, openP + openS <= openTotal
    const rare2P2S1U = [
      "Rarity: RARE",
      "Five Mod",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const r3 = inspectItemText(rare2P2S1U, engine);
    assert.equal(r3.prefixes.length, 2);
    assert.equal(r3.suffixes.length, 2);
    assert.equal(r3.unknownAffixes.length, 1);
    assert.equal(r3.openTotal, 1);
    assert.equal(r3.openPrefixes, 0);
    assert.equal(r3.openSuffixes, 0);
    assert.ok(r3.openPrefixes + r3.openSuffixes <= r3.openTotal);

    // Magic 1P + 1 unknown -> 0P / 0S
    const magic1P1U = [
      "Rarity: MAGIC",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
    ].join("\n");
    const r4 = inspectItemText(magic1P1U, engine);
    assert.equal(r4.maxPrefixes, 1);
    assert.equal(r4.maxSuffixes, 1);
    assert.equal(r4.openPrefixes, 0);
    assert.equal(r4.openSuffixes, 0);
    assert.equal(r4.openTotal, 0);

    // Rare Jewel 2P + 1S + 1 unknown -> 0P / 0S (2P/2S jewel limits)
    const jewel2P1S1U = [
      "Item Class: Jewels",
      "Rarity: RARE",
      "Blood Shard",
      "Ruby",
      "Item Level: 82",
      "Implicits: 0",
      "12% increased Armour",
      "+2 to Maximum Rage",
      "+10% to Fire Resistance",
      unknownLine,
    ].join("\n");
    const r5 = inspectItemText(jewel2P1S1U, engine);
    assert.equal(r5.maxPrefixes, 2);
    assert.equal(r5.maxSuffixes, 2);
    assert.equal(r5.prefixes.length, 2);
    assert.equal(r5.suffixes.length, 1);
    assert.equal(r5.unknownAffixes.length, 1);
    assert.equal(r5.openPrefixes, 0);
    assert.equal(r5.openSuffixes, 0);
    assert.equal(r5.openTotal, 0);
  });

  it("preserves unambiguous cross-pool suffix side while retaining the not-in-base-pool warning", () => {
    const maceWithCrossPoolSuffix = [
      "Rarity: RARE",
      "Cross Pool Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      "+30% to Fire Resistance",
    ].join("\n");

    const rep = inspectItemText(maceWithCrossPoolSuffix, engine);
    assert.equal(rep.prefixes.length, 1);
    assert.equal(rep.suffixes.length, 1);
    assert.equal(rep.unknownAffixes.length, 0);
    assert.equal(rep.suffixes[0]?.rawText, "+30% to Fire Resistance");
    assert.equal(rep.suffixes[0]?.affixSide, "suffix");
    assert.equal(rep.suffixes[0]?.resolved, false);
    assert.equal(rep.openPrefixes, 2);
    assert.equal(rep.openSuffixes, 2);
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "NOT_IN_BASE_POOL" && w.severity === "warning"),
      true,
    );
  });

  it("reports Belly of the Beast (6-mod Unique) with 0P/0S open slots and zero bogus 4P/2S split or warning spam", () => {
    const belly = [
      "Rarity: UNIQUE",
      "Belly of the Beast",
      "Runemastered Explorer Armour",
      "Quality: +20%",
      "Sockets: S S S",
      "Rune: Greater Storm Rune",
      "Rune: Greater Storm Rune",
      "Rune: Greater Glacial Rune",
      "Item Level: 78",
      "Implicits: 0",
      "107% increased Armour and Evasion",
      "+125 to maximum Life",
      "Life Recovery from Flasks can Overflow Maximum Life",
      "26 to 38 Physical Thorns damage",
      "+149 to Stun Threshold",
      "Life Recovery from Flasks is instant",
      "Corrupted",
    ].join("\n");

    const rep = inspectItemText(belly, engine);
    assert.equal(rep.rarity, "UNIQUE");
    assert.equal(rep.maxPrefixes, 0);
    assert.equal(rep.maxSuffixes, 0);
    assert.equal(rep.openPrefixes, 0);
    assert.equal(rep.openSuffixes, 0);
    assert.equal(rep.openTotal, 0);
    assert.equal(rep.prefixes.length, 0);
    assert.equal(rep.suffixes.length, 0);
    assert.equal(rep.unknownAffixes.length, 6);
    assert.equal(
      rep.unknownAffixes.every((m) => m.affixSide === "none" && m.sourcePool === "unique"),
      true,
    );
    assert.equal(
      rep.warnings.some((w) => w.includes("[not-in-base-pool]")),
      false,
    );
    const infoNotInPool = rep.structuredWarnings.filter(
      (w) => w.code === "NOT_IN_BASE_POOL" && w.severity === "info",
    );
    assert.equal(infoNotInPool.length, 2);
  });

  it("caps Greater Exaltation to 1 draw on 2P+2S+1U Rare and blocks Exalt/Augment on full unknown-side items", () => {
    const unknownLine = "Grants +7 Phantom Mystery Power on Tuesday";
    const fiveModRare = [
      "Rarity: RARE",
      "Five Mod Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const rep5 = inspectItemText(fiveModRare, engine);
    assert.equal(rep5.openTotal, 1);

    const physTarget = engine.resolveTarget("One_Hand_Maces", "T1 increased Physical Damage", 82);
    const singleExalt = engine.evaluateAction(rep5.state, physTarget.matchingModIds, "Exalted Orb");
    const greaterExalt = engine.evaluateAction(
      rep5.state,
      physTarget.matchingModIds,
      "Exalted Orb",
      ["Omen of Greater Exaltation"],
    );
    assert.ok(singleExalt.hitProbability > 0, "expected non-zero single Exalt hit probability");
    assert.equal(greaterExalt.hitProbability, singleExalt.hitProbability);
    assert.equal(greaterExalt.notes.includes(", capped_by_open_slots=1"), true);

    // Full 6-mod Rare (3P + 2S + 1U): Exalted Orb & Greater Exaltation must be impossible (0)
    const fullSixRare = [
      "Rarity: RARE",
      "Full Six Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const rep6 = inspectItemText(fullSixRare, engine);
    const fullExalt = engine.evaluateAction(rep6.state, physTarget.matchingModIds, "Exalted Orb");
    const fullGreater = engine.evaluateAction(
      rep6.state,
      physTarget.matchingModIds,
      "Exalted Orb",
      ["Omen of Greater Exaltation"],
    );
    assert.equal(fullExalt.hitProbability, 0);
    assert.equal(fullExalt.eligiblePoolWeight, 0);
    assert.equal(fullGreater.hitProbability, 0);
    assert.equal(fullGreater.eligiblePoolWeight, 0);

    // Full 2-mod Magic (1P + 0S + 1U): Orb of Augmentation must be impossible (0)
    const fullMagic = [
      "Rarity: MAGIC",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
    ].join("\n");
    const repMagic = inspectItemText(fullMagic, engine);
    const augRes = engine.evaluateAction(
      repMagic.state,
      physTarget.matchingModIds,
      "Orb of Augmentation",
    );
    assert.equal(augRes.hitProbability, 0);
    assert.equal(augRes.eligiblePoolWeight, 0);
  });

  it("encodes unknown-side explicit mods into MDP and SSPv2 state codecs and blocks impossible add steps on full items", () => {
    const unknownLine = "Grants +7 Phantom Mystery Power on Tuesday";
    const fullSixRare = [
      "Rarity: RARE",
      "Full Six Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "Gain 15% of Damage as Extra Physical Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const rep6 = inspectItemText(fullSixRare, engine);
    const counts6 = effectiveAffixCounts(rep6.state);
    assert.deepEqual(counts6, { nPref: 3, nSuff: 3 });

    const targets = [
      engine.resolveTarget("One_Hand_Maces", "T1 increased Physical Damage", 82),
      engine.resolveTarget("One_Hand_Maces", "T1 Attack Speed", 82),
    ];
    const mdpKey6 = stateToMdpKey(rep6.state, targets);
    assert.equal(mdpKey6.nPref, 3);
    assert.equal(mdpKey6.nSuff, 3);

    const { resolved: goalSet } = resolveGoalSet(engine, "One_Hand_Maces", 82, {
      mustHave: ["T1 increased Physical Damage", "T1 Attack Speed"],
    });
    const v2Key6 = craftingStateToV2State(rep6.state, goalSet);
    assert.equal(v2Key6.nPref, 3);
    assert.equal(v2Key6.nSuff, 3);

    // Full 2-mod Magic (1P + 0S + 1U) encodes as full 1P/1S in both MDP and SSPv2
    const fullMagic = [
      "Rarity: MAGIC",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      unknownLine,
    ].join("\n");
    const repMagic = inspectItemText(fullMagic, engine);
    const mdpMagic = stateToMdpKey(repMagic.state, targets);
    const v2Magic = craftingStateToV2State(repMagic.state, goalSet);
    assert.equal(mdpMagic.nPref, 1);
    assert.equal(mdpMagic.nSuff, 1);
    assert.equal(v2Magic.nPref, 1);
    assert.equal(v2Magic.nSuff, 1);

    // 5-mod Rare (2P + 2S + 1U) encodes with exactly 5 occupied slots (1 open total, never 2)
    const fiveModRare = [
      "Rarity: RARE",
      "Five Mod Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      unknownLine,
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
    ].join("\n");
    const rep5 = inspectItemText(fiveModRare, engine);
    assert.deepEqual(effectiveAffixCounts(rep5.state), { nPref: 3, nSuff: 2 });
    const mdp5 = stateToMdpKey(rep5.state, targets);
    const v2_5 = craftingStateToV2State(rep5.state, goalSet);
    assert.equal(mdp5.nPref + mdp5.nSuff, 5);
    assert.ok(mdp5.nPref <= 3 && mdp5.nSuff <= 3);
    assert.equal(v2_5.nPref + v2_5.nSuff, 5);
    assert.ok(v2_5.nPref <= 3 && v2_5.nSuff <= 3);

    // Neither CraftMdpSolver nor CraftSspV2Solver recommends an impossible non-overwrite add on full 3P+2S+1U
    const priceBook = PriceBook.build();
    const mdpSolver = new CraftMdpSolver(engine);
    const mdpPlan = mdpSolver.planCraft("Crown Mace", 82, ["T1 increased Physical Damage"], {
      startingState: rep6.state,
      priceBook,
      nSims: 40,
      seed: 42,
    });
    const mdpStep1 = mdpPlan.policySteps[0];
    if (mdpStep1 !== undefined) {
      assert.equal(
        mdpStep1.stage.includes("3P/2S"),
        false,
        `MDP must not encode full 3P+2S+1U as 3P/2S (got stage: ${mdpStep1.stage})`,
      );
      assert.equal(
        /Exalted Orb/i.test(mdpStep1.action),
        false,
        `MDP step 1 must not recommend Exalted Orb on full 3P+2S+1U item (got: ${mdpStep1.action})`,
      );
    }

    const v2Solver = new CraftSspV2Solver(engine);
    const v2Plan = v2Solver.planCraftV2(
      "Crown Mace",
      82,
      { mustHave: ["T1 increased Physical Damage"] },
      { startingState: rep6.state, priceBook, nSims: 40, seed: 42 },
    );
    for (const route of v2Plan.routes) {
      const step1 = route.policySteps[0];
      if (step1 === undefined) continue;
      assert.equal(
        step1.stage.includes("3P/2S"),
        false,
        `SSPv2 route ${route.profileId} must not encode full 3P+2S+1U as 3P/2S (got: ${step1.stage})`,
      );
      assert.equal(
        /Exalted Orb/i.test(step1.action),
        false,
        `SSPv2 route ${route.profileId} step 1 must not recommend Exalted Orb on full 3P+2S+1U (got: ${step1.action})`,
      );
      if (/Jawbone/i.test(step1.action)) {
        assert.equal(
          /overwrite|replace|6-mod|annul|替换|满词缀|3P\/3S/i.test(
            `${step1.stage} ${step1.action} ${step1.goal}`,
          ),
          true,
          `SSPv2 Jawbone on full 3P+2S+1U must be an overwrite on 3P/3S, not a free add (got: ${step1.stage} / ${step1.action} / ${step1.goal})`,
        );
      }
    }
  });

  it("shares a single stripNumbersToPattern implementation from @pob4agents/core", () => {
    assert.equal(craftStripNumbersToPattern, coreStripNumbersToPattern);
    assert.equal(coreStripNumbersToPattern("+(5-8) to Maximum Rage"), "# to maximum rage");
    assert.equal(
      coreStripNumbersToPattern("Adds (10-16) to (18-26) Physical Damage"),
      "adds # to # physical damage",
    );
  });

  it("reports unmeasured confidence and honest warnings for weight=0 ModItem.lua backfill targets across actions, MDP, and SSPv2", () => {
    const base = engine.resolveBase("Crown Mace");
    const rageTarget = engine.resolveTarget(base.poe2dbSlug, "Maximum Rage", 82);
    assert.ok(rageTarget.matchingModIds.size > 0);
    assert.equal(
      rageTarget.matchingEntries.every(
        (m) => m.weight === 0 && m.weightConfidence === "unmeasured",
      ),
      true,
    );

    // 1. Exalted Orb on open-slot Rare Crown Mace must NEVER report verified_community
    const openRare = createCraftingState(base, 82, { rarity: "RARE" });
    const exaltRes = engine.evaluateAction(openRare, rageTarget.matchingModIds, "Exalted Orb");
    assert.equal(exaltRes.hitProbability, 0);
    assert.ok(exaltRes.eligiblePoolWeight > 0);
    assert.equal(exaltRes.weightConfidence, "unmeasured");
    assert.equal(exaltRes.notes.includes("target_weight_unmeasured"), true);
    assert.equal(exaltRes.notes.includes("ModItem.lua"), true);

    // 2. Prefix-only Omen of Sinistral Exaltation genuinely cannot hit Suffix Maximum Rage -> stays verified_community
    const sinistralExalt = engine.evaluateAction(
      openRare,
      rageTarget.matchingModIds,
      "Exalted Orb",
      ["Omen of Sinistral Exaltation"],
    );
    assert.equal(sinistralExalt.hitProbability, 0);
    assert.equal(sinistralExalt.weightConfidence, "verified_community");
    assert.equal(sinistralExalt.notes.includes("target_weight_unmeasured"), false);

    // 3. Transmutation, Alchemy, Chaos, and Bone also downgrade to unmeasured with explicit note
    const normalState = createCraftingState(base, 82, { rarity: "NORMAL" });
    const transmuteRes = engine.evaluateAction(
      normalState,
      rageTarget.matchingModIds,
      "Orb of Transmutation",
    );
    assert.equal(transmuteRes.weightConfidence, "unmeasured");
    assert.equal(transmuteRes.notes.includes("target_weight_unmeasured"), true);

    const alchRes = engine.evaluateAction(normalState, rageTarget.matchingModIds, "Orb of Alchemy");
    assert.equal(alchRes.weightConfidence, "unmeasured");
    assert.equal(alchRes.notes.includes("target_weight_unmeasured"), true);

    const oneModRare = inspectItemText(
      [
        "Rarity: RARE",
        "One Mod Mace",
        "Crown Mace",
        "Item Level: 82",
        "Implicits: 0",
        "Adds 13 to 24 Physical Damage",
      ].join("\n"),
      engine,
    ).state;
    const chaosRes = engine.evaluateAction(oneModRare, rageTarget.matchingModIds, "Chaos Orb");
    assert.equal(chaosRes.weightConfidence, "unmeasured");
    assert.equal(chaosRes.notes.includes("target_weight_unmeasured"), true);

    const boneRes = engine.evaluateAction(openRare, rageTarget.matchingModIds, "Ancient Jawbone");
    assert.equal(boneRes.weightConfidence, "unmeasured");
    assert.equal(boneRes.notes.includes("target_weight_unmeasured"), true);

    // 4. CraftMdpSolver.planCraft must report recommendation=unmeasured, null costs, and explicit warning
    const priceBook = PriceBook.build();
    const mdpSolver = new CraftMdpSolver(engine);
    const mdpPlan = mdpSolver.planCraft("Crown Mace", 82, ["Maximum Rage"], {
      priceBook,
      nSims: 25,
      seed: 42,
    });
    assert.equal(mdpPlan.recommendation, "unmeasured");
    assert.equal(mdpPlan.weightConfidence, "unmeasured");
    assert.equal(mdpPlan.expectedCostEx, null);
    assert.equal(mdpPlan.p50CostEx, null);
    assert.equal(mdpPlan.policySteps.length, 0);
    assert.equal(mdpPlan.candidateActions.length, 0);
    assert.equal(
      mdpPlan.warnings.some(
        (w) => w.includes("[UNMEASURED_TARGET_WEIGHT]") && w.includes("weight=0"),
      ),
      true,
    );

    // 5. CraftSspV2Solver.planCraftV2 must surface unmeasured-weight reason + warning (not bare impossibility)
    const v2Solver = new CraftSspV2Solver(engine);
    const v2Plan = v2Solver.planCraftV2(
      "Crown Mace",
      82,
      { mustHave: ["Maximum Rage"] },
      { priceBook, nSims: 25, seed: 42 },
    );
    assert.equal(v2Plan.feasible, false);
    assert.ok(v2Plan.infeasibleReason !== null);
    assert.equal(v2Plan.infeasibleReason.includes("weight=0"), true);
    assert.equal(v2Plan.infeasibleReason.includes("ModItem.lua"), true);
    assert.equal(
      v2Plan.warnings.some((w) => w.includes("[UNMEASURED_TARGET_WEIGHT]")),
      true,
    );
  });

  it("does not falsely downgrade structurally impossible Chaos/Bone branches, floor-pruned tiers, or element-locked spells", () => {
    const base = engine.resolveBase("Crown Mace");
    const rageTarget = engine.resolveTarget(base.poe2dbSlug, "Maximum Rage", 82);

    // 1. Chaos + Omen of Whittling on 3P/3S Crown Mace where lowest req_lvl is a Prefix -> sub is 2P/3S (0 open suffixes)
    const whittlePrefixItem = inspectItemText(
      [
        "Rarity: RARE",
        "Whittle Prefix Mace",
        "Crown Mace",
        "Item Level: 82",
        "Implicits: 0",
        "Adds 1 to 2 Physical Damage",
        "Adds 3 to 143 Lightning Damage",
        "Gain 15% of Damage as Extra Physical Damage",
        "24% increased Attack Speed",
        "+4 to Level of all Melee Skills",
        "+35 to Strength",
      ].join("\n"),
      engine,
    ).state;
    const whittleChaos = engine.evaluateAction(
      whittlePrefixItem,
      rageTarget.matchingModIds,
      "Chaos Orb",
      ["Omen of Whittling"],
    );
    assert.equal(whittleChaos.hitProbability, 0);
    assert.equal(whittleChaos.weightConfidence, "verified_community");
    assert.equal(hasUnmeasuredTargetNote(whittleChaos.notes), false);

    // 2. Chaos Orb on Crown Mace with {fractured} +10 to Maximum Rage -> family blocked in every post-removal substate
    const fracturedRageItem = inspectItemText(
      [
        "Rarity: RARE",
        "Fractured Rage Mace",
        "Crown Mace",
        "Item Level: 82",
        "Implicits: 0",
        "Adds 13 to 24 Physical Damage",
        "{fractured}+10 to Maximum Rage",
      ].join("\n"),
      engine,
    ).state;
    const fracChaos = engine.evaluateAction(
      fracturedRageItem,
      rageTarget.matchingModIds,
      "Chaos Orb",
    );
    assert.equal(fracChaos.hitProbability, 0);
    assert.equal(fracChaos.weightConfidence, "verified_community");
    assert.equal(hasUnmeasuredTargetNote(fracChaos.notes), false);

    // 3. Ancient Jawbone on 3P/3S Crown Mace with 3 fractured Suffixes -> every removable mod is a Prefix (sub is 2P/3S)
    const threeFracturedSuffixes = inspectItemText(
      [
        "Rarity: RARE",
        "Locked Suffixes Mace",
        "Crown Mace",
        "Item Level: 82",
        "Implicits: 0",
        "Adds 13 to 24 Physical Damage",
        "Adds 3 to 143 Lightning Damage",
        "Gain 15% of Damage as Extra Physical Damage",
        "{fractured}24% increased Attack Speed",
        "{fractured}+4 to Level of all Melee Skills",
        "{fractured}+35 to Strength",
      ].join("\n"),
      engine,
    ).state;
    const boneLocked = engine.evaluateAction(
      threeFracturedSuffixes,
      rageTarget.matchingModIds,
      "Ancient Jawbone",
    );
    assert.equal(boneLocked.hitProbability, 0);
    assert.equal(boneLocked.weightConfidence, "empirical_estimate");
    assert.equal(hasUnmeasuredTargetNote(boneLocked.notes), false);

    // 4. minModLevel floor pruning & no_<el>_spell_mods tag lock inside hasOnlyUnmeasuredTargets
    const maceNormal = engine.getModTiers(base.poe2dbSlug, "normal");
    // MaximumRage1 is req=55 while sibling MaximumRage2 is req=75; minModLevel=60 prunes MaximumRage1
    assert.equal(
      hasOnlyUnmeasuredTargets(maceNormal, new Set(["MaximumRage1"]), 82, { minModLevel: 60 }),
      false,
    );
    assert.equal(
      hasOnlyUnmeasuredTargets(maceNormal, new Set(["MaximumRage1"]), 82, { minModLevel: 50 }),
      true,
    );
    const templateMod = maceNormal[0];
    assert.ok(templateMod !== undefined);
    const fakeFireSpellUnmeasured = {
      ...templateMod,
      modId: "SyntheticUnmeasuredFireSpell",
      affixSide: "prefix" as const,
      weight: 0,
      weightConfidence: "unmeasured" as const,
      modTags: ["caster", "fire"],
      statText: "20% increased Fire Spell Damage",
      requiredLevel: 1,
    };
    assert.equal(
      hasOnlyUnmeasuredTargets(
        [fakeFireSpellUnmeasured],
        new Set(["SyntheticUnmeasuredFireSpell"]),
        82,
        { effectiveTags: new Set(["no_fire_spell_mods"]) },
      ),
      false,
    );
    assert.equal(
      hasOnlyUnmeasuredTargets(
        [fakeFireSpellUnmeasured],
        new Set(["SyntheticUnmeasuredFireSpell"]),
        82,
        { effectiveTags: new Set(["default"]) },
      ),
      true,
    );
  });
});
