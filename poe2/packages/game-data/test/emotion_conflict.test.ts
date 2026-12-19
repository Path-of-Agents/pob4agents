// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyActiveSkillEmotionConflict,
  classifyKnownRageUnique,
  classifySupportEmotionConflict,
  DARKNESS_FALSE_POSITIVE_NODE_IDS,
  DARKNESS_PASSIVE_NODE_IDS,
  detectDarknessBuildState,
  isRageGainTradeFilter,
  isRageGainTradeStatId,
  matchPlayerRageGainMod,
  normalizeWrappedModLines,
} from "../src/mechanics/emotion_conflict.js";
import {
  extractActiveDarknessItemsFromListing,
  isToggleableActiveItemSlot,
} from "../src/mechanics/emotion_conflict_extract.js";

describe("@pob4agents/game-data Darkness vs Rage emotion-conflict guardrails", () => {
  it("activates Darkness detection on 1.0 Shadow/Assassin nodes, skills, supports, and Darkness items", () => {
    const byNode = detectDarknessBuildState({ allocatedNodeIds: [63282, 47569] });
    assert.equal(byNode.active, true);
    assert.ok(byNode.signals.some((s) => s.source === "Dark Fortune"));
    assert.ok(byNode.signals.some((s) => s.source === "A Debt to Darkness"));

    const bySkill = detectDarknessBuildState({
      enabledSkills: [
        { name: "月蚀（辅）", skillId: "EclipsePlayer" },
        { name: "Conceal", skillId: "SupportConcealPlayer", isSupport: true },
      ],
    });
    assert.equal(bySkill.active, true);
    assert.equal(bySkill.signals.length, 2);

    const byItem = detectDarknessBuildState({
      equippedItems: [
        {
          slotName: "Weapon 1",
          itemName: "Dusk Dagger",
          rawText: "{desecrated}+6 to Maximum Darkness\nGain 3 Darkness on Hit with Chaos Skills",
        },
      ],
    });
    assert.equal(byItem.active, true);
    assert.equal(byItem.signals[0]?.kind, "item");

    const byStealthItem = detectDarknessBuildState({
      equippedItems: [
        {
          slotName: "Body Armour",
          itemName: "Shroud Coat",
          rawText: "Gain (10-15) Darkness when you enter Stealth",
        },
      ],
    });
    assert.equal(byStealthItem.active, true);
    assert.equal(byStealthItem.signals[0]?.kind, "item");
    assert.ok(DARKNESS_PASSIVE_NODE_IDS.has(63282));
    assert.ok(DARKNESS_FALSE_POSITIVE_NODE_IDS.has(14793));
  });

  it("strictly excludes Embrace the Night (#14793 Nightguard) and false-positive Darkness names", () => {
    const nightguard = detectDarknessBuildState({
      allocatedNodeIds: [14793, 8957, 19644, 61267],
      allocatedNodeTexts: [
        {
          id: 14793,
          name: "Embrace the Night",
          stats: [
            "You have no Spirit",
            "Base Maximum Nightguard is 100",
            "Nightguard Reservation lasts for 5 seconds",
          ],
        },
        {
          id: 8957,
          name: "Right Hand of Darkness",
          stats: ["Spells Gain 5% of Damage as extra Chaos Damage"],
        },
        {
          id: 19644,
          name: "Left Hand of Darkness",
          stats: ["Attacks Gain 5% of Damage as extra Chaos Damage"],
        },
        {
          id: 61267,
          name: "Mastered Darkness",
          stats: ["Demonflame has no maximum"],
        },
      ],
      equippedItems: [
        {
          slotName: "Belt",
          itemName: "Darkness Enthroned",
          rawText:
            "Darkness Enthroned\nFine Belt\n(50-100)% increased effect of Socketed Augment Items",
        },
        {
          slotName: "Jewel 1",
          itemName: "Against the Darkness",
          rawText:
            "Against the Darkness\nTime-Lost Diamond\nSmall Passive Skills in Radius also grant +4% to Cold Resistance",
        },
        {
          slotName: "Helmet",
          itemName: "Vestige of Darkness",
          rawText: "Vestige of Darkness\nTenebrous Crown\nEnemies in your Presence are Blinded",
        },
      ],
    });
    assert.equal(nightguard.active, false);
    assert.deepEqual(nightguard.signals, []);
  });

  it("distinguishes Inner Rage bridge from Rage-gaining supports and ignores Rage-spenders", () => {
    assert.equal(
      classifySupportEmotionConflict({ name: "Inner Rage", skillId: "SupportDeathsFuryPlayer" }),
      "darkness_to_rage_bridge",
    );
    assert.equal(
      classifySupportEmotionConflict({ gemId: "Metadata/Items/Gems/SkillGemDeathsFurySupport" }),
      "darkness_to_rage_bridge",
    );

    for (const conflictCand of [
      { name: "Rage I", skillId: "SupportRagePlayer" },
      { name: "Rage II", skillId: "SupportRagePlayerTwo" },
      { name: "Rage III", skillId: "SupportRagePlayerThree" },
      { name: "狂怒 III" },
      { name: "Bloodthirst", skillId: "SupportBloodRagePlayer" },
      { name: "Raging Cry", skillId: "SupportRagingCryPlayer" },
      { name: "愤怒战吼" },
      { name: "憤怒戰吼" },
      { name: "Relentless Rage", skillId: "SupportRelentlessRagePlayer" },
      { name: "无尽怒火" },
      { name: "Helbrym's Hide", skillId: "SupportHelbrymsHidePlayer" },
      { name: "赫尔布林的隐瞒" },
      { name: "海爾賓姆的躲藏" },
      { name: "Medved's Felling", skillId: "SupportMedvedsFelling" },
      { gemId: "Metadata/Items/Gems/SkillGemMedvedsFellingSupport" },
      { name: "梅德维德的砍伐" },
      { name: "梅德偉的殞落" },
      { name: "Fount of Rage" },
      { name: "怒火源泉" },
    ]) {
      assert.equal(
        classifySupportEmotionConflict(conflictCand),
        "darkness_rage_conflict",
        `Expected conflict for ${conflictCand.name ?? conflictCand.skillId ?? conflictCand.gemId}`,
      );
    }

    for (const nonConflict of [
      { name: "Rageforged I", skillId: "SupportRageforgedPlayer" },
      { name: "Rageforged II", skillId: "SupportRageforgedPlayerTwo" },
      { name: "Enraged Warcry I", skillId: "SupportEnragedWarcryPlayer" },
      { name: "Prototype Seventeen", skillId: "SupportPrototypeSeventeenPlayer" },
      { name: "Berserk", skillId: "BerserkPlayer" },
      { name: "Rapid Attacks II" },
    ]) {
      assert.equal(
        classifySupportEmotionConflict(nonConflict),
        null,
        `Expected null for ${nonConflict.name}`,
      );
    }

    for (const activeCand of [
      { name: "Eternal Rage", skillId: "EternalRagePlayer" },
      { name: "永恒狂怒" },
      { name: "無盡怒火", isSupport: false },
      { name: "Ferocious Roar", skillId: "FerociousRoarMetaPlayer" },
      { name: "凶蛮咆哮" },
      { name: "Maul", skillId: "BearMaulPlayer" },
      { name: "重殴" },
      { name: "Fury of the Mountain", skillId: "BearFuryOfTheMountainPlayer" },
      { name: "Walking Calamity", skillId: "WalkingCalamityPlayer" },
      { name: "Sanguine Revelry", skillId: "SanguineRevelryPlayer" },
    ]) {
      assert.ok(
        classifyActiveSkillEmotionConflict(activeCand) !== null,
        `Expected active Rage skill conflict for ${activeCand.name}`,
      );
    }

    for (const nonActive of [
      { name: "Berserk", skillId: "BerserkPlayer" },
      { name: "Blood Rage", skillId: "BloodRagePlayer" },
      { name: "Furious Slam", skillId: "FuriousSlamPlayer" },
      { name: "Molten Crash", skillId: "MoltenCrashPlayer" },
      { name: "Rampage", skillId: "BearRampagePlayer" },
      { name: "Flame Breath", skillId: "WyvernFlameBreathPlayer" },
      { name: "無盡怒火", isSupport: true },
    ]) {
      assert.equal(
        classifyActiveSkillEmotionConflict(nonActive),
        null,
        `Must not classify active Rage conflict for ${nonActive.name}`,
      );
    }
  });

  it("parses EN/CN Rage-gain lines, Strength gates, wrapped WeGame lines, and excludes ally/minion lines", () => {
    const wrapped = normalizeWrappedModLines(
      [
        "Rarity: UNIQUE",
        "Meginord's Girdle",
        "{desecrated}Gain 12 Rage when any Life Flask effect ends",
        "if you have at least 200 Strength",
        "Skills which require Glory generate 12 Glory every",
        "second if you have used a Life Flask Recently",
      ].join("\n"),
    );
    const rageLine = wrapped.find((l) => l.includes("Gain 12 Rage"));
    assert.ok(rageLine !== undefined);
    const gated = matchPlayerRageGainMod(rageLine);
    assert.deepEqual(gated, {
      line: "Gain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
      requiredStr: 200,
    });

    const heartMelee = matchPlayerRageGainMod("{desecrated}Gain 1 Rage on Melee Hit");
    assert.equal(heartMelee?.requiredStr, undefined);
    assert.equal(heartMelee?.line, "Gain 1 Rage on Melee Hit");

    const heartHit = matchPlayerRageGainMod("Gain (1-2) Rage when Hit by an Enemy");
    assert.ok(heartHit !== null);

    const cnRage = matchPlayerRageGainMod("近战击中时获得 1 怒火");
    assert.ok(cnRage !== null);
    const cnGated = matchPlayerRageGainMod("药剂结束时获得 12 点盛怒，如果你至少拥有 200 点力量");
    assert.equal(cnGated?.requiredStr, 200);

    // Percentage Rage regeneration (EN + CN/TW)
    assert.ok(matchPlayerRageGainMod("Regenerate 6% of your maximum Rage per second") !== null);
    assert.ok(matchPlayerRageGainMod("Regenerate 4.5% of maximum Rage per second") !== null);
    assert.ok(matchPlayerRageGainMod("每秒回复 6% 最大怒火") !== null);
    assert.ok(matchPlayerRageGainMod("每秒回复 6% 你的最大盛怒") !== null);

    // Exclusions: allies/companions/minions/cannot/spenders/caps
    for (const nonMatch of [
      "Companions in your Presence gain 1 Rage on hit",
      "Allies in your Presence Regenerate 5 Rage per second if you have gained Rage Recently",
      "你在场范围内伙伴击中时获得 1 点怒火",
      "You cannot gain Rage during Soul Gain Prevention",
      "+5 to Maximum Rage",
      "No Rage effect",
      "Spend 10 Rage to Empower Attacks",
    ]) {
      assert.equal(matchPlayerRageGainMod(nonMatch), null, `Must ignore: ${nonMatch}`);
    }
  });

  it("recognizes Trade2 Rage-gain stat IDs, known Rage uniques, and remains linear under 20k-char input", () => {
    for (const rageStat of [
      "desecrated.stat_2709367754",
      "explicit.stat_3292710273",
      "explicit.stat_2258007247",
      "explicit.stat_630587372",
      "explicit.stat_1466716929",
      "explicit.stat_555311715",
      "explicit.stat_3342433734",
      "explicit.stat_2934385135",
      "explicit.stat_2853314994",
      "rune.stat_3816212813",
      "skill.eternal_rage",
    ]) {
      assert.equal(isRageGainTradeStatId(rageStat), true, `Expected Rage stat: ${rageStat}`);
    }
    assert.equal(isRageGainTradeStatId("explicit.stat_1050105434"), false);
    assert.equal(isRageGainTradeFilter("explicit.stat_999", "Gain # Rage on Melee Hit"), true);
    assert.equal(isRageGainTradeFilter("explicit.stat_999", "+# to Maximum Life"), false);

    assert.equal(classifyKnownRageUnique("Meginord's Girdle")?.defaultRequiredStr, 200);
    assert.equal(classifyKnownRageUnique("梅吉诺德的力量泉源, 生皮腰带")?.defaultRequiredStr, 200);
    assert.equal(classifyKnownRageUnique("Hateforge")?.name, "Hateforge");
    assert.equal(classifyKnownRageUnique("Headhunter"), null);

    // Toggleable active slots: Flask & Charm honor active===false, all other gear/jewels ignore bridge.lua active:false
    assert.equal(isToggleableActiveItemSlot("Flask 1"), true);
    assert.equal(isToggleableActiveItemSlot("Charm 2"), true);
    assert.equal(isToggleableActiveItemSlot("Belt"), false);
    assert.equal(isToggleableActiveItemSlot("Weapon 1"), false);
    assert.equal(isToggleableActiveItemSlot("Jewel 22613"), false);
    const extractedItems = extractActiveDarknessItemsFromListing({
      slots: [
        { name: "Belt", selItemId: 1, active: false },
        { name: "Flask 1", selItemId: 2, active: false },
        { name: "Flask 2", selItemId: 3, active: true },
        { name: "Charm 1", selItemId: 4, active: false },
      ],
      items: [
        { id: 1, name: "Meginord's Girdle", raw: "Meginord's Girdle" },
        { id: 2, name: "Blood of the Warrior", raw: "Blood of the Warrior" },
        { id: 3, name: "Active Flask", raw: "Active Flask" },
        { id: 4, name: "Inactive Charm", raw: "Inactive Charm" },
      ],
    });
    assert.deepEqual(
      extractedItems.map((i) => i.slotName),
      ["Belt", "Flask 2"],
    );

    // 20,000-character adversarial input (including percentage regen backtracking probe) runs linearly
    const adversarial = `${"{tag}".repeat(2000)} ${"Regenerate 6% ".repeat(1000)}${"Gain ".repeat(1000)}Rage ${"a".repeat(4000)}`;
    const t0 = performance.now();
    const lines = normalizeWrappedModLines(adversarial);
    for (const ln of lines) {
      matchPlayerRageGainMod(ln);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 250, `Expected linear scan < 250ms, got ${elapsedMs.toFixed(1)}ms`);
  });
});
