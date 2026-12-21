// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { renderWeGameItemText } from "../src/build_import/wegame/item_render.js";
import { BUNDLED_COMMON_UNIQUES, CATALYST_ZH_TO_EN } from "../src/build_import/wegame/tables.js";
import {
  cleanWeGameText,
  HAS_CJK_RE,
  WeGameStatTemplateIndex,
  WeGameTranslator,
} from "../src/build_import/wegame/translate.js";

describe("WeGame stat template index collision, polarity, slot separation, and dynamic entities", () => {
  it("prevents literal templates from overwriting parameterized templates and supports coexisting literal constraints", () => {
    const idx = new WeGameStatTemplateIndex();
    idx.register("增加 {0}% 擊退距離", "{0}% increased Knockback Distance", { priority: 20 });
    idx.register("增加200%擊退距離", "200% increased Knockback Distance", {
      priority: 30,
      overwrite: true,
    });
    assert.equal(idx.translate("增加 50% 击退距离"), "50% increased Knockback Distance");
    assert.equal(idx.translate("增加 200% 击退距离"), "200% increased Knockback Distance");

    // Singular literal `1` coexists cleanly with plural `{0}` template
    idx.register("裝填額外 {0} 發弩箭", "Loads {0} additional bolts", { priority: 20 });
    idx.register("裝填額外 1 發弩箭", "Loads an additional bolt", { priority: 20 });
    assert.equal(idx.translate("装填额外 1 发弩箭"), "Loads an additional bolt");
    assert.equal(idx.translate("装填额外 2 发弩箭"), "Loads 2 additional bolts");

    // Mixed literal + slot coexists with dual-slot template
    idx.register(
      "每 {1} 最大魔力增加 {0}% 法術傷害",
      "{0}% increased Spell Damage per {1} maximum Mana",
      {
        priority: 20,
      },
    );
    idx.register(
      "每500最大魔力增加{0}%法術傷害",
      "{0}% increased Spell Damage per 500 Maximum Mana",
      {
        priority: 20,
      },
    );
    assert.equal(
      idx.translate("每 500 最大魔力增加 12% 法术伤害"),
      "12% increased Spell Damage per 500 Maximum Mana",
    );
    assert.equal(
      idx.translate("每 100 最大魔力增加 12% 法术伤害"),
      "12% increased Spell Damage per 100 maximum Mana",
    );
  });

  it("separates literal numbers from {N} slots and handles reversed {1}/{0} indices accurately", () => {
    const idx = new WeGameStatTemplateIndex();
    idx.register("每嘲讽 1 个敌人回复 {0} 生命", "Gain {0} Life when you Taunt an Enemy");
    idx.register(
      "周围每 100 个敌人会给予玩家 {0} 个耐力球",
      "{0} Endurance Charges granted per one hundred nearby Enemies",
    );
    idx.register("每 {1} 点智慧，{0} 命中值", "{0} Accuracy Rating per {1} Intelligence");
    idx.register(
      "消耗总计 {2} 魔力后有 {0}% 的几率触发 {1} 级的【秘术苏醒】",
      "{0}% chance to Trigger Level {1} Arcane Wake after Spending a total of {2} Mana",
    );

    assert.equal(
      idx.translate("每嘲讽 1 个敌人回复 50 生命"),
      "Gain 50 Life when you Taunt an Enemy",
    );
    // Literal `1` must not match `2`
    assert.equal(idx.translate("每嘲讽 2 个敌人回复 50 生命"), null);
    assert.equal(
      idx.translate("周围每 100 个敌人会给予玩家 3 个耐力球"),
      "3 Endurance Charges granted per one hundred nearby Enemies",
    );
    assert.equal(
      idx.translate("每 10 点智慧，+25 命中值"),
      "+25 Accuracy Rating per 10 Intelligence",
    );
    assert.equal(
      idx.translate("消耗总计 400 魔力后有 25% 的几率触发 18 级的【秘术苏醒】"),
      "25% chance to Trigger Level 18 Arcane Wake after Spending a total of 400 Mana",
    );
  });

  it("preserves +/- polarity, handles neutral {0} templates with +9%/-9%, and guards same-level semantic ambiguity", () => {
    const idx = new WeGameStatTemplateIndex();
    // Explicit signed polarity pair + ambiguous unsigned form
    idx.register("圖騰 {0}% 混沌抗性", "Totems gain {0}% to Chaos Resistance", { priority: 10 });
    idx.register("圖騰 {0}% 混沌抗性", "Totems lose {0}% to Chaos Resistance", { priority: 10 });
    idx.register("圖騰+{0}%混沌抗性", "Totems gain +{0}% to Chaos Resistance", { priority: 10 });
    idx.register("圖騰-{0}%混沌抗性", "Totems lose -{0}% to Chaos Resistance", { priority: 10 });

    assert.equal(idx.translate("图腾 +15% 混沌抗性"), "Totems gain +15% to Chaos Resistance");
    assert.equal(idx.translate("图腾 -15% 混沌抗性"), "Totems lose -15% to Chaos Resistance");

    // Neutral {0} Morior Invictus template handles +9%, -9%, and 9% without degrading
    idx.register(
      "每个镶嵌的插槽使所有元素抗性 {0}%",
      "{0}% to all Elemental Resistances per Socket filled",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("每个镶嵌的插槽使所有元素抗性 +9%"),
      "+9% to all Elemental Resistances per Socket filled",
    );
    assert.equal(
      idx.translate("每个镶嵌的插槽使所有元素抗性 -9%"),
      "-9% to all Elemental Resistances per Socket filled",
    );

    // Alpha-renamed {0}/{1} pairs are equivalent (NOT ambiguous)
    idx.register(
      "每 {0}% 格挡几率获得相当于伤害 {1}% 的火焰伤害",
      "Gain {1}% of damage as Fire damage per {0}% Chance to Block",
      { priority: 20 },
    );
    idx.register(
      "每 {1}% 格挡几率获得相当于伤害 {0}% 的火焰伤害",
      "Gain {0}% of damage as Fire damage per {1}% Chance to Block",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("每 2% 格挡几率获得相当于伤害 3% 的火焰伤害"),
      "Gain 3% of damage as Fire damage per 2% Chance to Block",
    );

    // True swapped-slot conflict on identical zh is marked ambiguous (returns null, never silent mistranslation)
    idx.register(
      "范围内每配置 {1} 点智慧，混沌伤害提高 {0}%",
      "{0}% increased Chaos Damage per {1} Intelligence in Radius",
      { priority: 10 },
    );
    idx.register(
      "范围内每配置 {1} 点智慧，混沌伤害提高 {0}%",
      "{1}% increased Chaos Damage per {0} Intelligence in Radius",
      { priority: 10 },
    );
    assert.equal(idx.translate("范围内每配置 10 点智慧，混沌伤害提高 4%"), null);

    // PoE2 Critical Hit beats PoE1 Critical Strike at equal priority; prototype keys stay safe
    idx.register("暴击率提高 {0}%", "{0}% increased Critical Strike Chance", { priority: 20 });
    idx.register("暴击率提高 {0}%", "{0}% increased Critical Hit Chance", { priority: 20 });
    assert.equal(idx.translate("暴击率提高 28%"), "28% increased Critical Hit Chance");
    assert.equal(idx.translate("constructor"), null);
    assert.equal(idx.translate("__proto__"), null);
  });

  it("handles cross-priority explicit +/- over ambiguous neutral, taken/no-non/starting-point conflicts, negative range bounds, and ambiguity persistence", () => {
    const idx = new WeGameStatTemplateIndex();

    // P1-2: TW unambiguous explicit S:+/S:- (priority 10) must NOT be shadowed by CN ambiguous neutral S: (priority 20)
    idx.register("圖騰+{0}%混沌抗性", "Totems gain +{0}% to Chaos Resistance", { priority: 10 });
    idx.register("圖騰-{0}%混沌抗性", "Totems lose -{0}% to Chaos Resistance", { priority: 10 });
    idx.register("图腾 {0}% 混沌抗性", "Totems gain {0}% to Chaos Resistance", { priority: 20 });
    idx.register("图腾 {0}% 混沌抗性", "Totems lose {0}% to Chaos Resistance", { priority: 20 });
    assert.equal(idx.translate("图腾 +15% 混沌抗性"), "Totems gain +15% to Chaos Resistance");
    assert.equal(idx.translate("图腾 -15% 混沌抗性"), "Totems lose -15% to Chaos Resistance");
    // Unsigned input must still be blocked by higher-priority CN ambiguity
    assert.equal(idx.translate("图腾 15% 混沌抗性"), null);

    // Unambiguous higher-priority CN neutral still beats lower-priority TW explicit S:+
    idx.register("每個測試插槽抗性+{0}%", "+{0}% TW Resistance per Test Socket", { priority: 10 });
    idx.register("每个测试插槽抗性 {0}%", "{0}% CN Resistance per Test Socket", { priority: 20 });
    assert.equal(idx.translate("每个测试插槽抗性 +9%"), "+9% CN Resistance per Test Socket");

    // P1-3: `\btaken\b` asymmetry must be marked ambiguous instead of silently emitting player damage increase
    idx.register(
      "药剂持续期间，元素伤害提高 {0}%",
      "{0}% increased Elemental Damage taken during any Flask Effect",
      { priority: 20 },
    );
    idx.register(
      "药剂持续期间，元素伤害提高 {0}%",
      "{0}% increased Elemental Damage during any Flask Effect",
      { priority: 20 },
    );
    assert.equal(idx.translate("药剂持续期间，元素伤害提高 15%"), null);

    // P1-3: `from Allocated Passives in Radius` beats shorter `Allocated in Radius`
    idx.register(
      "范围内每配置 {1} 点智慧，混沌伤害提高 {0}%",
      "{0}% increased Chaos Damage per {1} Intelligence Allocated in Radius",
      { priority: 20 },
    );
    idx.register(
      "范围内每配置 {1} 点智慧，混沌伤害提高 {0}%",
      "{0}% increased Chaos Damage per {1} Intelligence from Allocated Passives in Radius",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("范围内每配置 25 点智慧，混沌伤害提高 15%"),
      "15% increased Chaos Damage per 25 Intelligence from Allocated Passives in Radius",
    );

    // Non-element guard rejects corrupted `Deal no Non-Cold damage` on `不造成冰霜伤害`,
    // preserving `Deal no Cold Damage`; genuine `no X` vs `no non-X` ambiguity still returns null.
    idx.register("不造成冰霜伤害", "Deal no Cold Damage", { priority: 20 });
    idx.register("不造成冰霜伤害", "Deal no Non-Cold damage", { priority: 20 });
    assert.equal(idx.translate("不造成冰霜伤害"), "Deal no Cold Damage");
    idx.register("不造成非某类测试伤害", "Deal no Test Damage", { priority: 20 });
    idx.register("不造成非某类测试伤害", "Deal no Non-Test Damage", { priority: 20 });
    assert.equal(idx.translate("不造成非某类测试伤害"), null);

    // P1-1: starting-point class contradiction rejected & conflicting classes flagged ambiguous
    idx.register(
      "可以从游侠的起点配置天赋",
      "Can Allocate Passive Skills from the Ranger's starting point",
      { priority: 10 },
    );
    idx.register(
      "可以从游侠的起点配置天赋",
      "Can Allocate Passives from the Warrior's starting point",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("可以从游侠的起点配置天赋"),
      "Can Allocate Passive Skills from the Ranger's starting point",
    );
    // TW `遊` is not folded by HAN_FOLD_MAP (`foldHan("遊俠") === "遊侠"`): corrupted Warrior entry
    // must be rejected so the valid TW Ranger entry survives cleanly.
    idx.register(
      "可以從遊俠的起點配置天賦",
      "Can Allocate Passives from the Warrior's starting point",
      { priority: 10 },
    );
    idx.register(
      "可以從遊俠的起點配置天賦",
      "Can Allocate Passive Skills from the Ranger's starting point",
      { priority: 10 },
    );
    assert.equal(
      idx.translate("可以從遊俠的起點配置天賦"),
      "Can Allocate Passive Skills from the Ranger's starting point",
    );
    // Short Shadow alias `暗影` rejects mismatched class entries too
    idx.register(
      "可以从暗影的起点配置天赋",
      "Can Allocate Passives from the Warrior's starting point",
      { priority: 20 },
    );
    idx.register(
      "可以从暗影的起点配置天赋",
      "Can Allocate Passive Skills from the Shadow's starting point",
      { priority: 10 },
    );
    assert.equal(
      idx.translate("可以从暗影的起点配置天赋"),
      "Can Allocate Passive Skills from the Shadow's starting point",
    );
    idx.register(
      "可以从某职业起点配置天赋",
      "Can Allocate Passives from the Warrior's starting point",
      {
        priority: 20,
      },
    );
    idx.register(
      "可以从某职业起点配置天赋",
      "Can Allocate Passives from the Ranger's starting point",
      {
        priority: 20,
      },
    );
    assert.equal(idx.translate("可以从某职业起点配置天赋"), null);

    // P2-2: negative right-hand bound across range separators (`至`/`到`/`~`)
    idx.register("在 {0} 至 {1} 秒内", "Between {0} and {1} seconds", { priority: 20 });
    assert.equal(idx.translate("在 -10 至 -5 秒内"), "Between -10 and -5 seconds");

    // P2-3: ambiguity persists at equal priority even if a 3rd same-priority entry has higher qualityScore
    idx.register("测试歧义持久化 {0}%", "{0}% increased Damage", { priority: 20 });
    idx.register("测试歧义持久化 {0}%", "{0}% reduced Damage", { priority: 20 });
    idx.register("测试歧义持久化 {0}%", "{0}% increased Critical Hit Chance", { priority: 20 });
    assert.equal(idx.translate("测试歧义持久化 10%"), null);

    // Total-preorder transitivity: 3 distinct constraintKeys forming a pairwise cycle (A > B > C > A)
    // must select the exact same winner across every registration permutation.
    const runOrder = (order: readonly ("A" | "B" | "C")[]): string | null => {
      const t = new WeGameStatTemplateIndex();
      for (const k of order) {
        if (k === "A") {
          t.register("测试传递性 +{0}% 与 {1}%", "+{0}% A-ExplicitLow {1}%", { priority: 10 });
        } else if (k === "B") {
          t.register("测试传递性 {0}% 与 {1}%", "{0}% increased B-Ambig {1}%", { priority: 30 });
          t.register("测试传递性 {0}% 与 {1}%", "{0}% reduced B-Ambig {1}%", { priority: 30 });
        } else {
          t.register("测试传递性 {0}% 与 +{1}%", "{0}% C-CleanMid +{1}%", { priority: 20 });
        }
      }
      return t.translate("测试传递性 +10% 与 20%");
    };
    for (const perm of [
      ["A", "B", "C"],
      ["C", "A", "B"],
      ["B", "C", "A"],
      ["B", "A", "C"],
    ] as const) {
      assert.equal(runOrder(perm), "+10% C-CleanMid +20%", `order ${perm.join(",")}`);
    }

    // Neutral `#` hash template preserves explicit negative sign while keeping `+` for unsigned
    idx.register("测试混沌抗性 #%", "+#% to Chaos Resistance", { priority: 20 });
    assert.equal(idx.translate("测试混沌抗性 -9%"), "-9% to Chaos Resistance");
    assert.equal(idx.translate("测试混沌抗性 9%"), "+9% to Chaos Resistance");

    // Literal number polarity must not match opposite sign
    idx.register("测试 10%", "10% increased Test Damage", { priority: 20 });
    assert.equal(idx.translate("测试 10%"), "10% increased Test Damage");
    assert.equal(idx.translate("测试 -10%"), null);

    // 1-slot higher-priority hash beats lower-priority indexed; 2-slot indexed beats hash
    idx.register("单槽测试 {0}%", "{0}% IndexedLow", { priority: 20 });
    idx.register("单槽测试 #%", "#% HashHigh", { priority: 30 });
    assert.equal(idx.translate("单槽测试 12%"), "12% HashHigh");
    idx.register("双槽测试 # 与 #", "Hash # and #", { priority: 30 });
    idx.register("双槽测试 {1} 与 {0}", "Indexed {0} and {1}", { priority: 20 });
    assert.equal(idx.translate("双槽测试 5 与 9"), "Indexed 9 and 5");

    // Legitimate English hyphenated modifiers & arbitrary hyphenated parens are NOT stripped
    idx.register("测试双手武器提高 {0}%", "{0}% increased Damage (Two-Handed Weapons)", {
      priority: 20,
    });
    assert.equal(
      idx.translate("测试双手武器提高 25%"),
      "25% increased Damage (Two-Handed Weapons)",
    );
    assert.equal(cleanWeGameText("测试物品（普通-保留）"), "测试物品（普通-保留）");
    assert.equal(
      cleanWeGameText("10% increased Damage (Two-Handed Weapons)"),
      "10% increased Damage (Two-Handed Weapons)",
    );

    // Linear O(N) guard against adversarial ReDoS payloads (`{{0:`, spaces, `（`)
    const evilSlots = "{{0:".repeat(15_000);
    idx.register(`{0} ${evilSlots}`, `{0} ${evilSlots}`, { priority: 10 });
    assert.equal(idx.translate(`5 ${evilSlots}`), `5 ${evilSlots}`);
    const evilSpaces = `${" ".repeat(15_000)}(1-5)`;
    assert.equal(cleanWeGameText(evilSpaces), "");
    const evilFullParens = `${"（".repeat(10_000)}${"（'-".repeat(5_000)}`;
    assert.equal(cleanWeGameText(evilFullParens).length, evilFullParens.length);
  });

  it("loads full parameterized stats.json + passives.json + instills from runtime l10n dir with CN > TW priority and clean range stripping", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-l10n-"));
    try {
      const twDir = path.join(tmpRoot, "zh-rTW");
      const cnDir = path.join(tmpRoot, "zh-rCN");
      fs.mkdirSync(twDir, { recursive: true });
      fs.mkdirSync(cnDir, { recursive: true });

      fs.writeFileSync(
        path.join(twDir, "stats.json"),
        JSON.stringify({
          entries: {
            "{0} to all [Attributes] per Socket filled":
              "每個鑲嵌的插槽使所有[Attributes|能力值] {0}",
            "{0}% to [Resistances|Chaos Resistance] per Socket filled":
              "每個鑲嵌的插槽使[Resistances|混沌抗性] {0}%",
            "TW Override Test {0}%": "繁简优先测试 {0}%",
            "Runtime Zero Placeholder TW": "运行期零占位符台服",
            "Passives in Radius of {} can be Allocated\\nwithout being connected to your tree":
              "範圍{0}內的天賦可以在沒有連結你的天賦樹下被配置",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(cnDir, "stats.json"),
        JSON.stringify({
          entries: {
            "{0}% to all Elemental Resistances per Socket filled":
              "每个镶嵌的插槽使所有元素抗性 {0}%",
            "{0} to all Attributes per Socket filled": "每个镶嵌的插槽使所有属性 {0}",
            "{0} to maximum Life per Socket filled": "每个镶嵌的插槽使生命上限 {0}",
            "CN Override Test {0}%": "繁简优先测试 {0}%",
            "Runtime Zero Placeholder CN": "运行期零占位符国服",
            "Glorifying the defilement of {0} souls in tribute to Amanamu(Amanamu-Ulaman)":
              "赞颂以阿曼娜姆之名（阿曼娜姆-乌拉曼）亵渎的 {0} 个灵魂",
            "Remembrancing {0} songworthy deeds by the line of Vorana(Vorana-Olroth)":
              "纪念 {0} 件沃拉娜（沃拉娜-欧罗什）世系值得传唱的事迹",
            "Passives in Radius of {0} can be Allocated": "{0}范围内的天赋可以在",
            "Passives in Radius of Ghost Reaver can be Allocated": "范围内的天赋可以在",
            "Deal no Cold Damage": "不造成冰霜伤害",
            "Deal no Non-Cold damage": "不造成冰霜伤害",
            "Knocks Back Enemies on Hit": "击中时击退敌人",
            "#% increased Synthetic Hash Spell Damage": "合成井号法术伤害提高 #%",
            "Adds # to # Synthetic Multi Hash Damage": "合成双井号附加 # - # 伤害",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(twDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Zealot's Oath": "狂熱者的誓言",
            "Chaos Inoculation": "異靈之體",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(cnDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Zealot's Oath": "狂热者誓言",
            "Chaos Inoculation": "异灵之体",
            Huntress: "猎 手",
          },
        }),
        "utf8",
      );

      const store = new GameDataStore();
      const tr = createWeGameTranslatorFromStore(store, undefined, { POB2_L10N_DIR: tmpRoot });

      // Morior Invictus 3 trigger mods + TW rich-link fallback
      assert.equal(
        tr.translateStatLine("每个镶嵌的插槽使所有元素抗性 +9%").translated,
        "+9% to all Elemental Resistances per Socket filled",
      );
      assert.equal(
        tr.translateStatLine("每个镶嵌的插槽使所有属性 +7").translated,
        "+7 to all Attributes per Socket filled",
      );
      assert.equal(
        tr.translateStatLine("每个镶嵌的插槽使生命上限 +52").translated,
        "+52 to maximum Life per Socket filled",
      );
      assert.equal(
        tr.translateStatLine("每個鑲嵌的插槽使混沌抗性 +12%").translated,
        "+12% to Chaos Resistance per Socket filled",
      );

      // Timeless jewel seed lines with full-width range annotations cleaned on both sides
      assert.equal(
        tr.translateStatLine("赞颂以阿曼娜姆之名（阿曼娜姆-乌拉曼）亵渎的 3124 个灵魂").translated,
        "Glorifying the defilement of 3124 souls in tribute to Amanamu",
      );
      assert.equal(
        tr.translateStatLine("赞颂以阿曼娜姆之名亵渎的 3124 个灵魂").translated,
        "Glorifying the defilement of 3124 souls in tribute to Amanamu",
      );
      assert.equal(
        tr.translateStatLine("纪念 4512 件沃拉娜世系值得传唱的事迹").translated,
        "Remembrancing 4512 songworthy deeds by the line of Vorana",
      );
      // Meaningful non-range full-width parentheses remain untouched
      assert.equal(cleanWeGameText("品质（召唤生物词缀）"), "品质（召唤生物词缀）");
      assert.equal(cleanWeGameText("攻击速度提高 8% (local)"), "攻击速度提高 8% (local)");

      // Anoint / Megalomaniac dynamic passive interpolation (including SSOT instill priority over class name Huntress)
      assert.equal(tr.translateStatLine("配置 屈辱").translated, "Allocates Abasement");
      assert.equal(tr.translateStatLine("配置屈辱").translated, "Allocates Abasement");
      assert.equal(
        tr.translateStatLine("{enchant}配置 灵活突袭").translated,
        "{enchant}Allocates Adaptable Assault",
      );
      assert.equal(tr.translateStatLine("配置 猎手").translated, "Allocates Hunter");
      assert.equal(tr.translateStatLine("配置 猎 手").translated, "Allocates Hunter");
      // CN overrides TW with distinct English output, and runtime-only zero-placeholder lines load
      assert.equal(tr.translateStatLine("繁简优先测试 18%").translated, "CN Override Test 18%");
      assert.equal(
        tr.translateStatLine("运行期零占位符国服").translated,
        "Runtime Zero Placeholder CN",
      );
      assert.equal(
        tr.translateStatLine("运行期零占位符台服").translated,
        "Runtime Zero Placeholder TW",
      );

      // Explicit zhStatsExact takes precedence over translateAllocatedPassive ASCII passthrough
      const explicitTr = new WeGameTranslator({
        zhStatsExact: { "配置 CustomExact": "Explicit Override Result" },
      });
      assert.equal(
        explicitTr.translateStatLine("配置 CustomExact").translated,
        "Explicit Override Result",
      );

      // Independent CN/TW root discovery: DATA_DIR has only zh-rTW, L10N_DIR has only zh-rCN
      const splitTwRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-split-tw-"));
      const splitCnRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-split-cn-"));
      try {
        fs.mkdirSync(path.join(splitTwRoot, "zh-rTW"), { recursive: true });
        fs.mkdirSync(path.join(splitCnRoot, "zh-rCN"), { recursive: true });
        fs.writeFileSync(
          path.join(splitTwRoot, "zh-rTW", "stats.json"),
          JSON.stringify({ entries: { "Split TW Only {0}%": "独立台服测试 {0}%" } }),
          "utf8",
        );
        fs.writeFileSync(
          path.join(splitCnRoot, "zh-rCN", "stats.json"),
          JSON.stringify({ entries: { "Split CN Only {0}%": "独立国服测试 {0}%" } }),
          "utf8",
        );
        const splitTr = createWeGameTranslatorFromStore(store, undefined, {
          POB2_DATA_DIR: splitTwRoot,
          POB2_L10N_DIR: splitCnRoot,
        });
        assert.equal(splitTr.translateStatLine("独立台服测试 7%").translated, "Split TW Only 7%");
        assert.equal(splitTr.translateStatLine("独立国服测试 8%").translated, "Split CN Only 8%");
      } finally {
        fs.rmSync(splitTwRoot, { recursive: true, force: true });
        fs.rmSync(splitCnRoot, { recursive: true, force: true });
      }

      // From Nothing (CN full, CN truncated, TW full)
      assert.equal(
        tr.translateStatLine("狂热者誓言范围内的天赋可以在未连结至天赋树的情况下配置").translated,
        "Passives in Radius of Zealot's Oath can be Allocated without being connected to your tree",
      );
      assert.equal(
        tr.translateStatLine("异灵之体范围内的天赋可以在").translated,
        "Passives in Radius of Chaos Inoculation can be Allocated without being connected to your tree",
      );
      assert.equal(
        tr.translateStatLine("範圍狂熱者的誓言內的天賦可以在沒有連結你的天賦樹下被配置").translated,
        "Passives in Radius of Zealot's Oath can be Allocated without being connected to your tree",
      );

      // Zero-placeholder stats.json lines reject corrupted Non-Cold entries cleanly,
      // single-# templates load safely, and >=2-# positional templates are rejected
      assert.equal(tr.translateStatLine("不造成冰霜伤害").translated, "Deal no Cold Damage");
      assert.equal(tr.translateStatLine("击中时击退敌人").translated, "Knocks Enemies Back on Hit");
      assert.equal(
        tr.translateStatLine("合成井号法术伤害提高 32%").translated,
        "32% increased Synthetic Hash Spell Damage",
      );
      assert.equal(tr.translateStatLine("合成双井号附加 5 - 12 伤害").matched, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("WeGame catalysts, unique aliases, Meta Gem active fallback, Spirit/Charm headers, and GetJewels metadata", () => {
  it("supports PoE2 13th catalyst Minion, strips PoE1 invalid catalysts, and maps 无生之辱 -> Morior Invictus", () => {
    const tr = new WeGameTranslator();

    assert.equal(
      tr.formatQualityLine("品质（召唤生物词缀）", "+20%"),
      "Quality (Minion Modifiers): +20%",
    );
    assert.equal(
      tr.formatQualityLine("品質（召喚物詞綴）", "+20%"),
      "Quality (Minion Modifiers): +20%",
    );
    assert.equal(
      tr.formatQualityLine("品质(能力值词缀)", "+20%"),
      "Quality (Attribute Modifiers): +20%",
    );

    // PoE1-only invalid catalysts must NOT emit invalid PoB2 Quality (... Modifiers) headers
    for (const poe1Key of ["暴击", "抗性", "元素", "能量护盾", "闪避", "护甲"]) {
      assert.equal(Object.hasOwn(CATALYST_ZH_TO_EN, poe1Key), false);
      assert.ok(tr.formatQualityLine(`品质（${poe1Key}词缀）`, "+20%")?.startsWith("Note:"));
    }

    assert.equal(BUNDLED_COMMON_UNIQUES.无生之辱, "Morior Invictus");
    const morior = tr.translateItemName("无生之辱", true);
    assert.deepEqual(morior, { translated: "Morior Invictus", matched: true });
  });

  it("falls back to active gems when Meta Gem socketedItems omit support boolean, and passes through Spirit & Charm Slots headers", () => {
    const tr = new WeGameTranslator({
      gems: [
        {
          name: "Cast on Critical",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemCastOnCrit",
          skillId: "MetaCastOnCritPlayer",
          variantId: "CastOnCrit",
          isItemGranted: false,
          zhCn: "暴击施放",
        },
        {
          name: "Comet",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemComet",
          skillId: "CometPlayer",
          variantId: "Comet",
          isItemGranted: false,
          zhCn: "彗星",
        },
        {
          name: "Inspiration",
          isSupport: true,
          gemId: "Metadata/Items/Gems/SupportGemInspiration",
          skillId: "SupportInspirationPlayer",
          variantId: "InspirationSupport",
          isItemGranted: false,
          zhCn: "启迪",
        },
      ],
    });

    const warnings = new Set<string>();
    const sceptreText = renderWeGameItemText(
      {
        baseType: "Rattling Sceptre",
        name: "Spirit Test Sceptre",
        frameType: 2,
        ilvl: 82,
        properties: [
          { type: 6, name: "品质", values: [["+20%", 1]] },
          { name: "[Spirit|精魂]", values: [["164", 1]] },
        ],
        explicitMods: ["+20 智慧"],
      },
      tr,
      warnings,
      false,
    );
    assert.ok(sceptreText.includes("Quality: 20"));
    assert.ok(sceptreText.includes("Spirit: 164"));

    const beltText = renderWeGameItemText(
      {
        baseType: "Utility Belt",
        name: "Charm Slot Belt",
        frameType: 2,
        ilvl: 80,
        properties: [{ name: "咒符栏", values: [["3", 0]] }],
        requirements: [
          { name: "等级", values: [["60", 0]] },
          { name: "Charm Slots:", values: [["3", 0]] },
        ],
        sockets: [{ type: "jewel" }],
        explicitMods: ["+80 生命上限"],
      },
      tr,
      warnings,
      false,
    );
    assert.ok(beltText.includes("Charm Slots: 3"));
    assert.equal(beltText.match(/Charm Slots:/g)?.length, 1, "Charm Slots must not duplicate");
    assert.ok(beltText.includes("Sockets: J"));
    assert.equal(warnings.has("Equipment-socketed jewels require manual review."), false);

    const converted = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 92, class_name: "风暴编织者" },
        talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
        equipments: [],
        jewel_data: "[]",
        skills: [
          {
            baseType: "暴击施放",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [
              // Meta Gem embedded active skill with omitted `support` boolean
              { baseType: "彗星", properties: [{ type: 5, values: [["20", 0]] }] },
              { baseType: "启迪", support: true },
            ],
          },
        ],
      },
      { translator: tr },
    );

    assert.ok(converted.xml.includes('nameSpec="Cast on Critical"'));
    assert.ok(converted.xml.includes('nameSpec="Comet"'));
    assert.ok(converted.xml.includes('nameSpec="Inspiration"'));
    assert.equal(
      converted.warnings.some((w) => w.includes("Unknown gem")),
      false,
    );
  });

  it("preserves GetJewels implicit/corrupted/desecrated/fractured/mutated tags, state footers, and required Radius fallbacks", () => {
    const tr = new WeGameTranslator({
      zhToPassive: { 狂热者誓言: "Zealot's Oath" },
      zhToUnique: { 深井之心: "Heart of the Well" },
    });

    const converted = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 95, class_name: "风暴编织者" },
        talent_tree: {
          hashes: [26725, 36634, 33989, 41263],
          specialisations: {},
          skill_overrides: {},
          quest_stats: [],
          jewel_data: {
            // Non-standard numeric radius snaps to nearest PoB2 tier (1200 -> Medium)
            "1": { type: "JewelDiamond", radius: 1200 },
            // Socket 3 provides numeric radius 1300 (Large) to verify Controlled Metamorphosis forces Variable
            "3": { type: "JewelDiamond", radius: 1300 },
            // Socket 0 intentionally omits jewel_radius_meta to test From Nothing default Radius: Small
          },
        },
        equipments: [],
        jewel_data: JSON.stringify([
          {
            socket_id: "PassiveJewel_0",
            jewel: {
              id: "Metadata/Items/Jewels/JewelDiamond",
              name: "宝钻",
              display_name: "无尽之钻",
              rarity: 3,
              level: 82,
              corrupted: true,
              mod_descriptions: [
                {
                  type: 0,
                  values: ["狂热者誓言范围内的天赋可以在未连结至天赋树的情况下配置"],
                },
              ],
            },
          },
          {
            socket_id: "PassiveJewel_1",
            jewel: {
              id: "Metadata/Items/Jewels/JewelDiamond",
              name: "宝钻",
              display_name: "深井之心",
              rarity: 3,
              level: 81,
              doubleCorrupted: true,
              sanctified: true,
              mirrored: true,
              mod_descriptions: [
                { type: "corrupted", values: ["+5% 火焰抗性"] },
                {
                  type: "desecrated",
                  values: ["+15 智慧", { description: "+10 敏捷", corrupted: true }],
                },
                { type: "fractured", values: ["+20 生命上限"] },
                { type: "mutated", values: ["移动速度提高 3%"] },
              ],
            },
          },
          {
            socket_id: "PassiveJewel_2",
            jewel: {
              id: "Metadata/Items/Jewels/JewelTimeless",
              name: "Timeless Jewel",
              display_name: "永生之恨",
              rarity: 3,
              level: 82,
              implicitMods: ["+10 力量"],
              explicitMods: ["Passives in radius are Conquered by the Abyssals"],
            },
          },
          {
            socket_id: "PassiveJewel_3",
            jewel: {
              id: "Metadata/Items/Jewels/JewelDiamond",
              name: "宝钻",
              display_name: "掌控蜕变",
              rarity: 3,
              level: 80,
              properties: [{ name: "Radius", values: [["Large", 0]] }],
              mod_descriptions: [{ type: 0, values: ["-10% 所有元素抗性"] }],
            },
          },
        ]),
        skills: [],
      },
      { translator: tr },
    );

    const untranslated = converted.warnings.filter((w) => /untranslated/i.test(w));
    assert.deepEqual(untranslated, []);
    assert.equal(HAS_CJK_RE.test(converted.xml.replace(/<Notes>[\s\S]*?<\/Notes>/, "")), false);

    // From Nothing gets automatic Radius: Small + exact ModParser.lua keystone sentence
    assert.ok(
      converted.xml.includes("From Nothing\nDiamond\nItem Level: 82\nRadius: Small\nImplicits: 0"),
    );
    assert.ok(
      converted.xml.includes(
        "Passives in Radius of Zealot&apos;s Oath can be Allocated without being connected to your tree",
      ) ||
        converted.xml.includes(
          "Passives in Radius of Zealot's Oath can be Allocated without being connected to your tree",
        ),
    );

    // Heart of the Well preserves non-standard radius snap (Medium), corrupted implicit, desecrated/fractured/mutated tags, and Mirrored/Sanctified/Twice Corrupted footers
    assert.ok(
      converted.xml.includes(
        "Heart of the Well\nDiamond\nItem Level: 81\nRadius: Medium\nImplicits: 1\n{corrupted}+5% to Fire Resistance",
      ),
    );
    assert.ok(converted.xml.includes("{fractured}+20 to maximum Life"));
    assert.ok(converted.xml.includes("{desecrated}+15 to Intelligence"));
    assert.ok(converted.xml.includes("{corrupted}{desecrated}+10 to Dexterity"));
    assert.ok(converted.xml.includes("{mutated}3% increased Movement Speed"));
    assert.ok(converted.xml.includes("\nMirrored\nSanctified\nTwice Corrupted"));

    // Undying Hate gets automatic Radius: Very Large and preserves direct implicitMods
    assert.ok(
      converted.xml.includes(
        "Undying Hate\nTimeless Jewel\nItem Level: 82\nRadius: Very Large\nImplicits: 1\n+10 to Strength",
      ),
    );
    // P2-1: Controlled Metamorphosis always forces Radius: Variable even when slotMeta/properties say Large
    assert.ok(
      converted.xml.includes(
        "Controlled Metamorphosis\nDiamond\nItem Level: 80\nRadius: Variable\nImplicits: 0",
      ),
    );
  });
});
