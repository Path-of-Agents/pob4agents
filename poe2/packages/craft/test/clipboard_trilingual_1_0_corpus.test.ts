// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import {
  extractInlineRanges,
  parseItemDocument,
  parseItemDocuments,
} from "../src/item/clipboard_parser.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoE2 1.0 Trilingual Clipboard Golden Corpus (EN / zh-CN / zh-TW)", () => {
  const engine = loadRealEngine();

  // =========================================================================
  // 1. Trilingual Waystone headers (EN / zh-CN / zh-TW) + usage text stripping
  // =========================================================================
  it("parses EN / zh-CN / zh-TW Waystone headers cleanly without leaking metadata into rawModLines", () => {
    const enWaystone = [
      "Item Class: Waystones",
      "Rarity: Rare",
      "Blight Passage",
      "Waystone (Tier 15)",
      "--------",
      "Waystone Tier: 15",
      "Waystone Drop Chance: +180% (augmented)",
      "Monster Pack Size: +24% (augmented)",
      "Magic Monsters: +35% (augmented)",
      "Rare Monsters: +40% (augmented)",
      "Item Rarity: +68% (augmented)",
      "Item Quantity: +18% (augmented)",
      "Revives Available: 2",
      "--------",
      "Item Level: 81",
      "--------",
      "Area contains 2 additional Essences",
      "Monsters deal 35% extra Damage as Fire",
      "--------",
      "Can be used in a Map Device, allowing you to enter a Map. Waystones can only be used once.",
    ].join("\r\n");

    const enDoc = parseItemDocument(enWaystone, engine.store);
    assert.equal(enDoc.realmHint, "intl");
    assert.equal(enDoc.itemCategory, "waystone");
    assert.equal(enDoc.rarity, "RARE");
    assert.equal(enDoc.itemName, "Blight Passage");
    assert.equal(enDoc.baseRaw, "Waystone (Tier 15)");
    assert.equal(enDoc.waystoneTier, 15);
    assert.equal(enDoc.revivesAvailable, 2);
    assert.equal(enDoc.ilvl, 81);
    assert.deepEqual(
      enDoc.rawModLines.map((m) => m.cleanText),
      ["Area contains 2 additional Essences", "Monsters deal 35% extra Damage as Fire"],
    );
    assert.equal(enDoc.flavorText.length, 1);

    const cnWaystone = [
      "物 品 类 别: 换界石",
      "稀 有 度: 稀有",
      "腐化小径",
      "换界石（阶级 15）",
      "--------",
      "换界石阶级: 15",
      "换界石掉落几率: +160% (augmented)",
      "怪物群大小: +22% (augmented)",
      "魔法怪物: +30%",
      "稀有怪物: +45%",
      "物品稀有度: +60%",
      "剩余复活次数: 1",
      "--------",
      "物品等级: 80",
      "--------",
      "区域内额外包含 2 个精华",
      "怪物造成 32% 额外火焰伤害",
      "--------",
      "可在地图装置中使用，开启一张异界地图。换界石只能使用一次。",
    ].join("\n");

    const cnDoc = parseItemDocument(cnWaystone, engine.store);
    assert.equal(cnDoc.realmHint, "cn");
    assert.equal(cnDoc.itemCategory, "waystone");
    assert.equal(cnDoc.waystoneTier, 15);
    assert.equal(cnDoc.revivesAvailable, 1);
    assert.equal(cnDoc.ilvl, 80);
    assert.equal(cnDoc.baseRaw, "换界石（阶级 15）");
    assert.deepEqual(
      cnDoc.rawModLines.map((m) => m.cleanText),
      ["区域内额外包含 2 个精华", "怪物造成 32% 额外火焰伤害"],
    );

    const twWaystone = [
      "物品種類: 換界石",
      "稀有度: 稀有",
      "荒蕪通道",
      "換界石 (階級 16)",
      "--------",
      "換界石階級: 16",
      "換界石掉落機率: +210% (augmented)",
      "怪物群大小: +28% (augmented)",
      "物品稀有度: +82%",
      "可用的復活: 0",
      "--------",
      "物品等級: 82",
      "--------",
      "區域含有 2 個額外精髓",
      "怪物造成 40% 額外冰冷傷害",
      "--------",
      "可在地圖裝置中使用，讓你進入地圖。換界石只能使用一次。",
      "--------",
      "已汙染",
    ].join("\n");

    const twDoc = parseItemDocument(twWaystone, engine.store);
    assert.equal(twDoc.realmHint, "tw");
    assert.equal(twDoc.itemCategory, "waystone");
    assert.equal(twDoc.waystoneTier, 16);
    assert.equal(twDoc.revivesAvailable, 0);
    assert.equal(twDoc.corrupted, true);
    assert.deepEqual(
      twDoc.rawModLines.map((m) => m.cleanText),
      ["區域含有 2 個額外精髓", "怪物造成 40% 額外冰冷傷害"],
    );
  });

  // =========================================================================
  // 2. Grants Skill extraction (EN / zh-CN / zh-TW, full/half colon, Max Level N)
  // =========================================================================
  it("extracts EN / zh-CN / zh-TW Grants Skill lines with Max Level metadata without polluting explicit pool", () => {
    const enWand = [
      "Item Class: Wands",
      "Rarity: Rare",
      "Tempest Branch",
      "Attuned Wand",
      "--------",
      "Requirements:",
      "Level: 72",
      "--------",
      "Item Level: 82",
      "--------",
      "Grants Skill: Level 18 Lightning Bolt (Max Level 20)",
      "Grants Skill: Blink (Max Level 20) (implicit)",
      "--------",
      "18% increased Cast Speed",
      "+42% to Lightning Resistance",
    ].join("\n");

    const enDoc = parseItemDocument(enWand, engine.store);
    assert.equal(enDoc.grantedSkills.length, 2);
    assert.deepEqual(enDoc.grantedSkills[0], {
      rawLine: "Grants Skill: Level 18 Lightning Bolt (Max Level 20)",
      skillName: "Lightning Bolt",
      level: 18,
      maxLevel: 20,
    });
    assert.deepEqual(enDoc.grantedSkills[1], {
      rawLine: "Grants Skill: Blink (Max Level 20) (implicit)",
      skillName: "Blink",
      level: null,
      maxLevel: 20,
    });
    assert.equal(enDoc.rawModLines.length, 2);

    const enRep = inspectItemText(enWand, engine);
    assert.equal(enRep.unknownAffixes.length, 0);
    assert.equal(enRep.suffixes.length, 2);

    const cnWand = [
      "物品类别: 法杖",
      "稀有度: 稀有",
      "风暴魔杖",
      "调谐法杖",
      "--------",
      "物品等级: 82",
      "--------",
      "赋予技能：等级 18 闪电箭（最大等级 20）",
      "给予技能: 15 级火球 (最高等级 20)",
      "--------",
      "施法速度提高 22%",
    ].join("\n");

    const cnDoc = parseItemDocument(cnWand, engine.store);
    assert.equal(cnDoc.grantedSkills.length, 2);
    assert.deepEqual(cnDoc.grantedSkills[0], {
      rawLine: "赋予技能：等级 18 闪电箭（最大等级 20）",
      skillName: "闪电箭",
      level: 18,
      maxLevel: 20,
    });
    assert.deepEqual(cnDoc.grantedSkills[1], {
      rawLine: "给予技能: 15 级火球 (最高等级 20)",
      skillName: "火球",
      level: 15,
      maxLevel: 20,
    });
    assert.equal(cnDoc.rawModLines.length, 1);

    const cnRep = inspectItemText(cnWand, engine);
    assert.equal(cnRep.unknownAffixes.length, 0);
    assert.equal(cnRep.suffixes.length, 1);
    assert.equal(cnRep.suffixes[0]?.resolved, true);

    const twWand = [
      "物品種類: 法杖",
      "稀有度: 稀有",
      "雷鳴法杖",
      "調諧法杖",
      "--------",
      "物品等級: 82",
      "--------",
      "賦予技能：等級 18 閃電箭（最高等級 20）",
      "賦予技能: 閃爍",
      "--------",
      "施法速度提高 22%",
    ].join("\n");

    const twDoc = parseItemDocument(twWand, engine.store);
    assert.equal(twDoc.grantedSkills.length, 2);
    assert.deepEqual(twDoc.grantedSkills[0], {
      rawLine: "賦予技能：等級 18 閃電箭（最高等級 20）",
      skillName: "閃電箭",
      level: 18,
      maxLevel: 20,
    });
    assert.deepEqual(twDoc.grantedSkills[1], {
      rawLine: "賦予技能: 閃爍",
      skillName: "閃爍",
      level: null,
      maxLevel: null,
    });
    assert.equal(twDoc.rawModLines.length, 1);
  });

  // =========================================================================
  // 3. Multilingual `— Unscalable Value` stripping & unscalable tagging
  // =========================================================================
  it("strips EN / zh-CN / zh-TW Unscalable Value markers and flags unscalable=true", () => {
    const item = [
      "Item Class: Amulets",
      "Rarity: Rare",
      "Prism Torc",
      "Jade Amulet",
      "--------",
      "Item Level: 82",
      "--------",
      "+3 to Level of all Projectile Skills — Unscalable Value",
      "+105 to maximum Life",
      "+2 to Level of all Melee Skills (fractured) — 不可缩放数值",
      "+1 to Level of all Spell Skills — 無法縮放數值",
      "{unscalable}+15 to Spirit",
    ].join("\n");

    const doc = parseItemDocument(item, engine.store);
    assert.equal(doc.rawModLines.length, 5);
    assert.equal(doc.rawModLines[0]?.cleanText, "+3 to Level of all Projectile Skills");
    assert.equal(doc.rawModLines[0]?.unscalable, true);
    assert.equal(doc.rawModLines[1]?.cleanText, "+105 to maximum Life");
    assert.equal(doc.rawModLines[1]?.unscalable, false);
    assert.equal(doc.rawModLines[2]?.cleanText, "+2 to Level of all Melee Skills");
    assert.equal(doc.rawModLines[2]?.unscalable, true);
    assert.equal(doc.rawModLines[3]?.cleanText, "+1 to Level of all Spell Skills");
    assert.equal(doc.rawModLines[3]?.unscalable, true);
    assert.equal(doc.rawModLines[4]?.cleanText, "+15 to Spirit");
    assert.equal(doc.rawModLines[4]?.unscalable, true);

    // Also verify inspector resolves an unscalable line cleanly against base pool
    const singleItem = [
      "Item Class: Amulets",
      "Rarity: Rare",
      "Solo Torc",
      "Jade Amulet",
      "--------",
      "Item Level: 82",
      "--------",
      "+3 to Level of all Projectile Skills — Unscalable Value",
    ].join("\n");
    const rep = inspectItemText(singleItem, engine);
    assert.equal(rep.prefixes.length + rep.suffixes.length, 1);
    assert.equal(rep.unknownAffixes.length, 0);
  });

  // =========================================================================
  // 4. Multilingual Ctrl+Alt+C advanced modifier headers + inline (lo-hi) ranges
  // =========================================================================
  it("extracts inline (lo-hi) ranges cleanly with and without rolled current values", () => {
    assert.deepEqual(extractInlineRanges("+(30-45) to Maximum Life"), {
      cleanText: "+(30-45) to Maximum Life",
      inlineRanges: [{ min: 30, max: 45 }],
    });
    assert.deepEqual(extractInlineRanges("12(10-15)% increased Attack Speed"), {
      cleanText: "12% increased Attack Speed",
      inlineRanges: [{ min: 10, max: 15, current: 12 }],
    });
    assert.deepEqual(extractInlineRanges("+38(30-45) to Maximum Life"), {
      cleanText: "+38 to Maximum Life",
      inlineRanges: [{ min: 30, max: 45, current: 38 }],
    });
    assert.deepEqual(extractInlineRanges("Adds 14(10-15) to 28(25-30) Physical Damage"), {
      cleanText: "Adds 14 to 28 Physical Damage",
      inlineRanges: [
        { min: 10, max: 15, current: 14 },
        { min: 25, max: 30, current: 28 },
      ],
    });
    assert.deepEqual(extractInlineRanges("-8(-10--5)% to Fire Resistance"), {
      cleanText: "-8% to Fire Resistance",
      inlineRanges: [{ min: -10, max: -5, current: -8 }],
    });
    assert.deepEqual(extractInlineRanges("-3(-10-5)% to Fire Resistance"), {
      cleanText: "-3% to Fire Resistance",
      inlineRanges: [{ min: -10, max: 5, current: -3 }],
    });
    assert.deepEqual(extractInlineRanges("-(10-15)% to Fire Resistance"), {
      cleanText: "-(10-15)% to Fire Resistance",
      inlineRanges: [{ min: -15, max: -10 }],
    });
    // CN dash range separator between two numbers must NOT be misread as negative sign
    assert.deepEqual(extractInlineRanges("附加 14(10-15) - 28(25-30) 点物理伤害"), {
      cleanText: "附加 14 - 28 点物理伤害",
      inlineRanges: [
        { min: 10, max: 15, current: 14 },
        { min: 25, max: 30, current: 28 },
      ],
    });
    assert.deepEqual(extractInlineRanges("增加 145（135–154）% 物理傷害"), {
      cleanText: "增加 145% 物理傷害",
      inlineRanges: [{ min: 135, max: 154, current: 145 }],
    });
  });

  it("parses EN / zh-CN / zh-TW Ctrl+Alt+C advanced headers and resolves inline-ranged mods in inspector", () => {
    const enCtrlAlt = [
      "Item Class: Bows",
      "Rarity: Rare",
      "Storm Wing",
      "Warmonger Bow",
      "--------",
      "Item Level: 82",
      "--------",
      '{ Prefix Modifier "Merciless" (Tier: 1) — Damage, Physical, Attack }',
      "174(170-179)% increased Physical Damage",
      '{ Suffix Modifier "of Skill" (Tier: 2) — Attack, Speed }',
      "15(14-16)% increased Attack Speed",
    ].join("\n");

    const enDoc = parseItemDocument(enCtrlAlt, engine.store);
    assert.equal(enDoc.rawModLines.length, 2);
    assert.equal(enDoc.rawModLines[0]?.sideHint, "prefix");
    assert.equal(enDoc.rawModLines[0]?.nameHint, "Merciless");
    assert.equal(enDoc.rawModLines[0]?.tierHint, 1);
    assert.equal(enDoc.rawModLines[0]?.cleanText, "174% increased Physical Damage");
    assert.deepEqual(enDoc.rawModLines[0]?.inlineRanges, [{ min: 170, max: 179, current: 174 }]);
    assert.equal(enDoc.rawModLines[1]?.sideHint, "suffix");
    assert.equal(enDoc.rawModLines[1]?.tierHint, 2);

    const enRep = inspectItemText(enCtrlAlt, engine);
    assert.equal(enRep.prefixes.length, 1);
    assert.equal(enRep.prefixes[0]?.resolved, true);
    assert.equal(enRep.prefixes[0]?.displayTier, 1);
    assert.equal(enRep.suffixes.length, 1);
    assert.equal(enRep.suffixes[0]?.resolved, true);

    const cnCtrlAlt = [
      "物品类别: 弓",
      "稀有度: 稀有",
      "裂风战弓",
      "寻战之弓",
      "--------",
      "物品等级: 82",
      "--------",
      '{ 前缀词缀 "无情" (阶数: 1) — 伤害, 物理, 攻击 }',
      "物理伤害提高 174(170-179)%",
      "{ 后缀词缀 “技巧之” （等阶：2） — 攻击, 速度 }",
      "攻击速度提高 15(14-16)%",
    ].join("\n");

    const cnDoc = parseItemDocument(cnCtrlAlt, engine.store);
    assert.equal(cnDoc.rawModLines.length, 2);
    assert.equal(cnDoc.rawModLines[0]?.sideHint, "prefix");
    assert.equal(cnDoc.rawModLines[0]?.nameHint, "无情");
    assert.equal(cnDoc.rawModLines[0]?.tierHint, 1);
    assert.equal(cnDoc.rawModLines[0]?.cleanText, "物理伤害提高 174%");
    assert.equal(cnDoc.rawModLines[1]?.sideHint, "suffix");
    assert.equal(cnDoc.rawModLines[1]?.nameHint, "技巧之");
    assert.equal(cnDoc.rawModLines[1]?.tierHint, 2);

    const cnRep = inspectItemText(cnCtrlAlt, engine);
    assert.equal(cnRep.prefixes[0]?.resolved, true);
    assert.equal(cnRep.prefixes[0]?.displayTier, 1);
    assert.equal(cnRep.suffixes[0]?.resolved, true);

    const twCtrlAlt = [
      "物品種類: 弓",
      "稀有度: 稀有",
      "雷霆戰弓",
      "狂戰者之弓",
      "--------",
      "物品等級: 82",
      "--------",
      '{ 字首詞綴 "殘暴" (階級: 1) — 傷害, 物理, 攻擊 }',
      "增加 172(170-179)% 物理傷害",
      "{ 字尾詞綴 「迅捷之」 (階級: 2) — 攻擊, 速度 }",
      "增加 15(14-16)% 攻擊速度",
    ].join("\n");

    const twDoc = parseItemDocument(twCtrlAlt, engine.store);
    assert.equal(twDoc.rawModLines.length, 2);
    assert.equal(twDoc.rawModLines[0]?.sideHint, "prefix");
    assert.equal(twDoc.rawModLines[0]?.nameHint, "殘暴");
    assert.equal(twDoc.rawModLines[0]?.tierHint, 1);
    assert.equal(twDoc.rawModLines[1]?.sideHint, "suffix");
    assert.equal(twDoc.rawModLines[1]?.nameHint, "迅捷之");
    assert.equal(twDoc.rawModLines[1]?.tierHint, 2);

    const twRep = inspectItemText(twCtrlAlt, engine);
    assert.equal(twRep.prefixes[0]?.resolved, true);
    assert.equal(twRep.prefixes[0]?.displayTier, 1);
  });

  // =========================================================================
  // 5. Unique flavor text stripping WITHOUT dropping real non-numeric Unique mods
  // =========================================================================
  it("strips EN / zh-CN / zh-TW Unique flavor text while preserving non-numeric Unique modifiers", () => {
    const enUnique = [
      "Item Class: Amulets",
      "Rarity: Unique",
      "Choir of the Storm",
      "Jade Amulet",
      "--------",
      "Item Level: 82",
      "--------",
      "+15 to Dexterity (implicit)",
      "--------",
      "+30% to Lightning Resistance",
      "Critical Hits Ignore Enemy Monster Lightning Resistance",
      "Cannot be Frozen",
      "--------",
      "The tempest does not ask permission -",
      "it speaks, and the mountain kneels.",
      "--------",
      "Corrupted",
    ].join("\n");

    const enDoc = parseItemDocument(enUnique, engine.store);
    assert.equal(enDoc.corrupted, true);
    assert.deepEqual(
      enDoc.rawModLines.map((m) => m.cleanText),
      [
        "+15 to Dexterity",
        "+30% to Lightning Resistance",
        "Critical Hits Ignore Enemy Monster Lightning Resistance",
        "Cannot be Frozen",
      ],
    );
    assert.equal(enDoc.flavorText.length, 2);

    const cnUnique = [
      "物品类别: 护身符",
      "稀有度: 传奇",
      "风暴之声",
      "翠玉护身符",
      "--------",
      "物品等级: 82",
      "--------",
      "+30% 闪电抗性",
      "暴击无视敌方闪电抗性",
      "--------",
      "“雷霆低语之际，万物皆伏。”",
      "—— 古代风暴先知",
    ].join("\n");

    const cnDoc = parseItemDocument(cnUnique, engine.store);
    assert.deepEqual(
      cnDoc.rawModLines.map((m) => m.cleanText),
      ["+30% 闪电抗性", "暴击无视敌方闪电抗性"],
    );
    assert.equal(cnDoc.flavorText.length, 2);

    const explicitFlavorLabel = [
      "Item Class: Rings",
      "Rarity: Unique",
      "Lore Ring",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "+40 to maximum Life",
      "--------",
      "Flavour Text: Born from ash and oath.",
      "Carried beyond the pale horizon.",
    ].join("\n");
    const lblDoc = parseItemDocument(explicitFlavorLabel, engine.store);
    assert.deepEqual(
      lblDoc.rawModLines.map((m) => m.cleanText),
      ["+40 to maximum Life"],
    );
    assert.equal(lblDoc.flavorText.length, 2);

    // Negative stat line in a subsequent section must NEVER be mistaken for dash-attributed flavor text
    const negativeSecondSection = [
      "Item Class: Rings",
      "Rarity: Unique",
      "Cursed Loop",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "+40 to maximum Life",
      "--------",
      "-10% to Fire Resistance",
    ].join("\n");
    const negDoc = parseItemDocument(negativeSecondSection, engine.store);
    assert.deepEqual(
      negDoc.rawModLines.map((m) => m.cleanText),
      ["+40 to maximum Life", "-10% to Fire Resistance"],
    );
    assert.deepEqual(negDoc.flavorText, []);

    // Non-numeric combat mechanic sentences in a subsequent section must stay in rawModLines
    const combatSecondSection = [
      "Item Class: Shields",
      "Rarity: Unique",
      "Bastion of Fate",
      "Tower Shield",
      "--------",
      "Item Level: 82",
      "--------",
      "+60 to maximum Life",
      "--------",
      "Enemies are Unlucky when Damaging you.",
      "Your Hits are Unblockable.",
    ].join("\n");
    const combatDoc = parseItemDocument(combatSecondSection, engine.store);
    assert.deepEqual(
      combatDoc.rawModLines.map((m) => m.cleanText),
      [
        "+60 to maximum Life",
        "Enemies are Unlucky when Damaging you.",
        "Your Hits are Unblockable.",
      ],
    );
    assert.deepEqual(combatDoc.flavorText, []);
  });

  // =========================================================================
  // 6. Malformed, prototype-polluting & boundary inputs
  // =========================================================================
  it("handles prototype-polluting keys, empty payloads, malformed braces, and reversed bounds safely", () => {
    assert.deepEqual(parseItemDocuments("   \r\n  "), []);

    const adversarial = [
      "Item Class: Rings",
      "Rarity: constructor",
      "Proto Band",
      "Amethyst Ring",
      "--------",
      "constructor: 1",
      "__proto__: 2",
      "toString: 3",
      "Item Level: 82",
      "--------",
      "{ broken unclosed header",
      "{}",
      "+45(50-30) to maximum Life",
      "Note: ~b/o 15 divine",
    ].join("\r\n");

    const doc = parseItemDocument(adversarial, engine.store);
    assert.equal(doc.rarity, "RARE");
    assert.equal(doc.ilvl, 82);
    const lifeMod = doc.rawModLines.find((m) => m.cleanText.includes("maximum Life"));
    assert.ok(lifeMod);
    assert.equal(lifeMod.cleanText, "+45 to maximum Life");
    assert.deepEqual(lifeMod.inlineRanges, [{ min: 30, max: 50, current: 45 }]);
    assert.equal(
      doc.rawModLines.some((m) => m.rawLine.startsWith("Note:")),
      false,
    );

    // Linear-time safety on pathological repeated spaces, digits, and nested parens (zero ReDoS)
    const bigSpaces = " ".repeat(4000);
    const bigDigits = "0".repeat(20000);
    assert.deepEqual(extractInlineRanges(bigDigits), { cleanText: bigDigits, inlineRanges: [] });
    assert.deepEqual(extractInlineRanges(`${"(".repeat(4000)})`), {
      cleanText: `${"(".repeat(4000)})`,
      inlineRanges: [],
    });
    const redosDoc = parseItemDocument(
      [
        "Item Class: Wands",
        "Rarity: Rare",
        "Stress Wand",
        "Attuned Wand",
        "--------",
        "Item Level: 82",
        "--------",
        `赋予技能:${bigSpaces}闪电箭 (最大等级${bigSpaces}20)`,
        `赋予技能: 等级0 ${bigSpaces}火球`,
        `賦予技能: 0級${bigSpaces}冰霜脈衝`,
        `+10 to Life${bigSpaces}— Unscalable Value`,
      ].join("\n"),
      engine.store,
    );
    assert.equal(redosDoc.grantedSkills.length, 3);
    assert.equal(redosDoc.grantedSkills[0]?.maxLevel, 20);
    assert.equal(redosDoc.rawModLines.length, 1);
    assert.equal(redosDoc.rawModLines[0]?.unscalable, true);
  });
});
