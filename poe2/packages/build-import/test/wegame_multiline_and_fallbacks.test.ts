// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import {
  extractWeGameItemMods,
  renderWeGameItemText,
} from "../src/build_import/wegame/item_render.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

describe("WeGame multiline sliding window, compound prefixes, magic base fallback, and CN stat patch", () => {
  it("matches 3-line and 2-line multiline mods via forward sliding window while keeping single-line fallback and Bonded safety", () => {
    const tr = new WeGameTranslator({
      zhStatTemplateLayers: [
        {
          priority: 25,
          entries: [
            [
              "含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 #%",
              "#% increased Effect of Jewel Socket Passive Skills\ncontaining Corrupted Magic Jewels",
            ],
            [
              "每隔5秒替换：\n承受 {0}% 更多击中伤害\n承受 {1}% 更多持续伤害",
              "Alternating every 5 seconds:\nTake {0}% more Damage from Hits\nTake {1}% more Damage over time",
            ],
          ],
        },
      ],
    });

    assert.equal(tr.maxMultilineLines, 3);

    // 2-line The Adorned surrounded by normal single-line mod
    const w2 = new Set<string>();
    const mods2 = extractWeGameItemMods(
      {
        explicitMods: [
          "生命上限 +40\n含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 85%\n火焰抗性 +18%",
        ],
      },
      "explicitMods",
      tr,
      w2,
      false,
    );
    assert.equal(w2.size, 0);
    assert.deepEqual(mods2[0]?.lines, [
      "+40 to maximum Life",
      "85% increased Effect of Jewel Socket Passive Skills",
      "containing Corrupted Magic Jewels",
      "+18% to Fire Resistance",
    ]);

    // 3-line sliding window match
    const w3 = new Set<string>();
    const mods3 = extractWeGameItemMods(
      {
        explicitMods: ["每隔5秒替换：\n承受 15% 更多击中伤害\n承受 25% 更多持续伤害"],
      },
      "explicitMods",
      tr,
      w3,
      false,
    );
    assert.equal(w3.size, 0);
    assert.deepEqual(mods3[0]?.lines, [
      "Alternating every 5 seconds:",
      "Take 15% more Damage from Hits",
      "Take 25% more Damage over time",
    ]);

    // Non-Shaman Bonded lines are never merged into multiline windows and remain stripped
    const wBonded = new Set<string>();
    const modsBonded = extractWeGameItemMods(
      {
        runeMods: ["羁绊：生命上限 +20\n火焰抗性 +12%"],
      },
      "runeMods",
      tr,
      wBonded,
      false,
    );
    assert.deepEqual(modsBonded[0]?.lines, ["+12% to Fire Resistance"]);
    assert.ok([...wBonded].some((w) => w.includes("Shaman-only Bonded")));
  });

  it("recursively translates compound prefixes and rejects inner matches that drop or alter numbers", () => {
    const tr = new WeGameTranslator({
      zhStatTemplates: {
        "增加 {0}% 火焰伤害": "{0}% increased Fire Damage",
        "生命上限 +{0}": "+{0} to maximum Life",
        // Deliberately buggy template that drops {0} -> must be rejected by number-survival guard!
        "损坏测试词缀 {0}": "Broken Stat Without Number",
      },
    });

    assert.equal(
      tr.translateStatLine("左戒指栏位：生命上限 +50").translated,
      "Left ring slot: +50 to maximum Life",
    );
    assert.equal(
      tr.translateStatLine("右边的戒指栏位：增加 24% 火焰伤害").translated,
      "Right ring slot: 24% increased Fire Damage",
    );
    assert.equal(
      tr.translateStatLine("增加的小天赋还获得：生命上限 +12").translated,
      "Added Small Passive Skills also grant: +12 to maximum Life",
    );
    assert.equal(
      tr.translateStatLine("范围内的小天赋还获得：增加 8% 火焰伤害").translated,
      "Small Passive Skills in Radius also grant 8% increased Fire Damage",
    );

    // Number-survival guard: inner template lost `42`, so compound recursion refuses it
    const bad = tr.translateStatLine("左戒指栏位：损坏测试词缀 42");
    assert.equal(bad.matched, false);
  });

  it("resolves magic items missing baseType via longest-substring base fallback while blocking <=2 CJK noise and preferring suffix hits", () => {
    const tr = new WeGameTranslator({
      validBases: ["Broadhead Quiver", "Hardwood Targe", "Spiked Shield", "Iron Ring", "Ruby"],
      zhToBase: {
        宽矢箭袋: "Broadhead Quiver",
        硬木圆盾: "Hardwood Targe",
        铁戒: "Iron Ring",
        红玉: "Ruby",
        盾: "Spiked Shield", // 1-CJK noise key must be ignored!
      },
    });

    // Magic item without baseType resolves via longest-substring fallback
    const wMagic = new Set<string>();
    const magicText = renderWeGameItemText(
      {
        frameType: 1,
        typeLine: "炽热的 宽矢箭袋 之 迅捷",
        explicitMods: ["火焰抗性 +22%"],
      },
      tr,
      wMagic,
      false,
    );
    assert.equal(wMagic.size, 0);
    assert.ok(magicText.includes("Rarity: MAGIC\nBroadhead Quiver"));

    // 1-CJK and 2-CJK noise keys (`盾`, `红玉`, `铁戒`) must NEVER cause false substring matches
    assert.equal(tr.translateItemName("未知巨盾", false, true).matched, false);
    assert.equal(tr.translateItemName("红玉之未知前缀", false, true).matched, false);
    assert.equal(tr.translateItemName("炽热的铁戒护符", false, true).matched, false);

    // Suffix match (`endsWith`) strictly beats interior match of equal or shorter length
    assert.equal(
      tr.translateItemName("宽矢箭袋的硬木圆盾", false, true).translated,
      "Hardwood Targe",
    );

    // Non-magic item (e.g. RARE) with unknown baseType does NOT use substring fallback
    const wRare = new Set<string>();
    renderWeGameItemText(
      {
        frameType: 2,
        name: "测试稀有",
        typeLine: "炽热的 宽矢箭袋",
      },
      tr,
      wRare,
      false,
    );
    assert.ok([...wRare].some((w) => w.includes("Untranslated item base preserved")));
  });

  it("preserves plural templates over higher-priority singular overrides, disambiguates CN/TW exact keys, and protects multiline tags/Bonded/Implicits", () => {
    // 1. P1-1: Higher-priority Trade2 singular `# second` must NOT overwrite plural `{0} seconds`
    const pluralTr = new WeGameTranslator({
      zhStatTemplateLayers: [
        {
          priority: 20,
          entries: [
            [
              "你的基础能量护盾充能延迟为 {0} 秒",
              "Your base Energy Shield Recharge Delay is {0} seconds",
            ],
            ["测试上限 +{0}", "Skills have +{0} to Limit"],
          ],
        },
        {
          priority: 25,
          entries: [
            [
              "你的基础能量护盾充能延迟为 # 秒",
              "Your base Energy Shield Recharge Delay is # second",
            ],
            [
              "范围内的小型天赋同时提供 # 生命上限",
              "Small Passive Skills in Radius also grant # to maximum Life",
            ],
            [
              "羁绊： 收集元素灌注时有 #% 的几率\n额外获得一个同类型的元素灌注",
              "Bonded: #% chance when collecting an Elemental Infusion to gain an\nadditional Elemental Infusion of the same type",
            ],
            [
              "含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 #%",
              "#% increased Effect of Jewel Socket Passive Skills\ncontaining Corrupted Magic Jewels",
            ],
          ],
        },
      ],
      zhToBase: {
        圣洁法器: "Sacred Focus",
        聖潔法器: "Hallowed Focus",
        神圣法器: "Hallowed Focus",
        神聖法器: "Sacred Focus",
      },
      zhToUnique: {
        阿兹里的蔑视: "Atziri's Contempt",
        阿茲里的蔑視: "Atziri's Disdain",
      },
    });

    assert.equal(
      pluralTr.translateStatLine("你的基础能量护盾充能延迟为 15 秒").translated,
      "Your base Energy Shield Recharge Delay is 15 seconds",
    );
    // P0 & P2-1 runtime guard adds `+` after `also grant `, `have `, `bonded: `, and `\n` line starts
    assert.equal(
      pluralTr.translateStatLine("范围内的小型天赋同时提供 15 生命上限").translated,
      "Small Passive Skills in Radius also grant +15 to maximum Life",
    );
    const plusTr = new WeGameTranslator({
      zhStatTemplateLayers: [
        {
          priority: 25,
          entries: [
            [
              "你和在场的友军混沌抗性 #%",
              "You and Allies in your Presence have #% to Chaos Resistance",
            ],
            ["羁绊： # 能量护盾上限", "Bonded: # to maximum Energy Shield"],
            ["羁绊： 狂怒球数量上限 #", "Bonded: # to Maximum Frenzy Charges"],
            ["多行加号第一行\n多行加号第二行 # 力量", "First line\n# to Strength"],
          ],
        },
      ],
    });
    assert.equal(
      plusTr.translateStatLine("你和在场的友军混沌抗性 19%").translated,
      "You and Allies in your Presence have +19% to Chaos Resistance",
    );
    assert.equal(
      plusTr.translateStatLine("你和在场的友军混沌抗性 -10%").translated,
      "You and Allies in your Presence have -10% to Chaos Resistance",
    );
    assert.equal(
      plusTr.translateStatLine("羁绊： 45 能量护盾上限").translated,
      "Bonded: +45 to maximum Energy Shield",
    );
    assert.equal(
      plusTr.translateStatLine("羁绊： 狂怒球数量上限 1").translated,
      "Bonded: +1 to Maximum Frenzy Charges",
    );
    assert.equal(
      plusTr.translateMultilineStat("多行加号第一行\n多行加号第二行 12 力量").translated,
      "First line\n+12 to Strength",
    );

    // 2. P1-2: Exact CN/TW keys never collide regardless of UTF-16 insertion order
    assert.equal(pluralTr.translateItemName("阿兹里的蔑视", true).translated, "Atziri's Contempt");
    assert.equal(pluralTr.translateItemName("阿茲里的蔑視", true).translated, "Atziri's Disdain");
    assert.equal(pluralTr.translateItemName("圣洁法器", false).translated, "Sacred Focus");
    assert.equal(pluralTr.translateItemName("聖潔法器", false).translated, "Hallowed Focus");
    assert.equal(pluralTr.translateItemName("神圣法器", false).translated, "Hallowed Focus");
    assert.equal(pluralTr.translateItemName("神聖法器", false).translated, "Sacred Focus");

    // 3. P1-4: Inline `{fractured}` preserved across multiline window; non-CJK not swallowed
    const fracRes = pluralTr.translateMultilineStat(
      "{fractured}含有被腐化的魔法珠宝的\n{fractured}珠宝插槽天赋效果提高 88%",
    );
    assert.equal(fracRes.matched, true);
    assert.equal(
      fracRes.translated,
      "{fractured}88% increased Effect of Jewel Socket Passive Skills\n{fractured}containing Corrupted Magic Jewels",
    );
    assert.equal(pluralTr.translateMultilineStat("English line 1\nEnglish line 2").matched, false);

    // 4. P1-4: 2-line Bonded rune -> collapsed 1-line implicit for Shaman, cleanly stripped for non-Shaman
    const wNonShaman = new Set<string>();
    const nonShamanText = renderWeGameItemText(
      {
        baseType: "Twig Focus",
        name: "Bonded Test",
        frameType: 2,
        runeMods: ["羁绊： 收集元素灌注时有 20% 的几率\n额外获得一个同类型的元素灌注"],
        explicitMods: ["+40 生命上限"],
      },
      pluralTr,
      wNonShaman,
      false,
    );
    assert.ok(nonShamanText.includes("Implicits: 0\n+40 to maximum Life"));
    assert.equal(
      [...wNonShaman].some((w) => w.includes("Untranslated mod preserved")),
      false,
      "Non-Shaman 2-line Bonded strip must leave zero orphan line 2",
    );

    const wShaman = new Set<string>();
    const shamanText = renderWeGameItemText(
      {
        baseType: "Twig Focus",
        name: "Bonded Test",
        frameType: 2,
        runeMods: ["羁绊： 收集元素灌注时有 20% 的几率\n额外获得一个同类型的元素灌注"],
        explicitMods: ["+40 生命上限"],
      },
      pluralTr,
      wShaman,
      true,
    );
    assert.equal(wShaman.size, 0);
    assert.ok(
      shamanText.includes(
        "Implicits: 1\n{enchant}{rune}Bonded: 20% chance when collecting an Elemental Infusion to gain an additional Elemental Infusion of the same type\n+40 to maximum Life",
      ),
    );
  });

  it("loads offline SSOT Trade2 CN stat patch (The Adorned, Against the Darkness, uniques, and shield/focus bases) without local Data/poe2", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    // Offline unique names (from wegame_cn_stat_patch.json.gz zh_to_unique)
    assert.equal(tr.translateItemName("无生之辱", true).translated, "Morior Invictus");
    assert.equal(tr.translateItemName("艾佐的诗篇", true).translated, "Rondel de Ezo");
    assert.equal(tr.translateItemName("无尽之钻", true).translated, "From Nothing");
    assert.equal(tr.translateItemName("无根之源", true).translated, "From Nothing");
    assert.equal(tr.translateItemName("泉井之心", true).translated, "Heart of the Well");
    assert.equal(tr.translateItemName("阿兹里的蔑视", true).translated, "Atziri's Contempt");
    assert.equal(tr.translateItemName("阿茲里的蔑視", true).translated, "Atziri's Disdain");

    // Offline CN shield/focus/quiver bases (from poe2_craft_l10n.json.gz Trade2 CN alignment)
    assert.equal(tr.translateItemName("宽矢箭袋", false).translated, "Broadhead Quiver");
    assert.equal(tr.translateItemName("枝条法器", false).translated, "Twig Focus");
    assert.equal(tr.translateItemName("圣洁法器", false).translated, "Sacred Focus");
    assert.equal(tr.translateItemName("聖潔法器", false).translated, "Hallowed Focus");
    assert.equal(tr.translateItemName("神圣法器", false).translated, "Hallowed Focus");
    assert.equal(tr.translateItemName("神聖法器", false).translated, "Sacred Focus");
    assert.equal(
      tr.translateItemName("符文师匠枝条法器", false).translated,
      "Runemastered Twig Focus",
    );
    assert.equal(tr.translateItemName("嵌板轻盾", false).translated, "Plated Buckler");

    // Offline Trade2 CN official runes (from rune_instill_catalog.json.gz)
    assert.equal(
      tr.translateRune("海幽夏的耐热灵核").translated,
      "Hayoxi's Soul Core of Heatproofing",
    );
    assert.equal(tr.translateRune("艾丁的獠牙之遗产").translated, "Legacy of Edyrn's Tusks");

    // Offline The Adorned 2-line CN mod via sliding window
    const wAdorned = new Set<string>();
    const adornedMods = extractWeGameItemMods(
      { explicitMods: ["含有被腐化的魔法珠宝的\n珠宝插槽天赋效果提高 85%"] },
      "explicitMods",
      tr,
      wAdorned,
      false,
    );
    assert.equal(wAdorned.size, 0);
    assert.deepEqual(adornedMods[0]?.lines, [
      "85% increased Effect of Jewel Socket Passive Skills",
      "containing Corrupted Magic Jewels",
    ]);

    // Offline Against the Darkness real Tencent CN mods (must include leading `+` for PoB2 ModParser)
    const atdSmall = tr.translateStatLine("范围内的小型天赋同时提供 15 生命上限");
    assert.equal(atdSmall.matched, true);
    assert.equal(
      atdSmall.translated,
      "Small Passive Skills in Radius also grant +15 to maximum Life",
    );
    const atdNotable = tr.translateStatLine("范围内的核心天赋同时提供 12 精魂");
    assert.equal(atdNotable.matched, true);
    assert.equal(
      atdNotable.translated,
      "Notable Passive Skills in Radius also grant +12 to Spirit",
    );
  });

  it("skips leading/trailing-space dirty fragments in runtime l10n uniques.json and items.json", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-dirty-uniques-"));
    try {
      const twDir = path.join(tmpRoot, "zh-rTW");
      const cnDir = path.join(tmpRoot, "zh-rCN");
      fs.mkdirSync(twDir, { recursive: true });
      fs.mkdirSync(cnDir, { recursive: true });

      fs.writeFileSync(
        path.join(twDir, "uniques.json"),
        JSON.stringify({
          entries: {
            "Veil of the Night": "夜幕",
            " Curtain": " 夜幕",
            Deerstalker: "獵蹤",
            " Quarry": " 獵蹤",
            " Sentry": " 哨兵",
            " Vision": " 遠見",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(cnDir, "uniques.json"),
        JSON.stringify({
          entries: {
            "Veil of the Night": "夜幕",
          },
        }),
        "utf8",
      );

      const store = new GameDataStore();
      const tr = createWeGameTranslatorFromStore(store, undefined, { POB2_L10N_DIR: tmpRoot });

      assert.equal(tr.translateItemName("夜幕", true).translated, "Veil of the Night");
      assert.equal(tr.translateItemName("獵蹤", true).translated, "Deerstalker");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves independent non-CJK multiline English mods while still merging wrapped CJK single mods", () => {
    const tr = new WeGameTranslator({
      zhStatTemplates: {
        "你可以额外配备一个药剂栏位并提高 # 生命上限":
          "You can equip an additional Flask and gain +# to maximum Life",
      },
    });
    const warnings = new Set<string>();
    const fidelity = { totalMods: 0, untranslatedMods: 0 };
    const enMods = extractWeGameItemMods(
      {
        explicitMods: ["20% increased Damage\n10% increased Attack Speed"],
      },
      "explicitMods",
      tr,
      warnings,
      false,
      fidelity,
    );
    assert.equal(warnings.size, 0);
    assert.deepEqual(enMods[0]?.lines, ["20% increased Damage", "10% increased Attack Speed"]);
    assert.equal(fidelity.totalMods, 2);
    assert.equal(fidelity.untranslatedMods, 0);

    // Wrapped single-mod CJK string still merges cleanly via tryTranslateWrappedSingleMod.
    const zhMods = extractWeGameItemMods(
      {
        explicitMods: ["你可以额外配备一个药剂栏位\n并提高 40 生命上限"],
      },
      "explicitMods",
      tr,
      warnings,
      false,
    );
    assert.deepEqual(zhMods[0]?.lines, [
      "You can equip an additional Flask and gain +40 to maximum Life",
    ]);
  });
});
