// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { renderWeGameItemText } from "../src/build_import/wegame/item_render.js";
import { stripEnRangeParens } from "../src/build_import/wegame/template_tokens.js";
import {
  cleanWeGameText,
  WeGameStatTemplateIndex,
  WeGameTranslator,
} from "../src/build_import/wegame/translate.js";

function writeL10nJson(dir: string, name: string, entries: Record<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ entries }), "utf8");
}

describe("WeGame Allocates precedence, passives cleaning, conflict disambiguation, range parens, and cache", () => {
  it("preserves TW stats.json Allocates, supports CN spaced instills for homonyms, and cleans passives.json rich/stat dirty rows", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-alloc-"));
    try {
      const twDir = path.join(tmpRoot, "zh-rTW");
      const cnDir = path.join(tmpRoot, "zh-rCN");
      writeL10nJson(twDir, "stats.json", {
        "Allocates For the Jugular": "配置直擊要害",
        "Allocates Finality": "配置終結",
        "Allocates Reprisal": "配置反擊",
        "Allocates Unbreaking": "配置堅不可摧",
        "Allocates Thin Ice": "配置如履薄冰",
      });
      writeL10nJson(twDir, "passives.json", {
        "For the Jugular": "直擊要害",
        Finality: "終結",
      });
      writeL10nJson(cnDir, "passives.json", {
        "In for the Kill": "直击要害",
        "[CullingStrike|Culling Strike]": "终结",
        "[KeystoneLink|Chaos Inoculation]": "异灵之体",
        "+5 to any [Attributes|Attribute]": "+5 任意属性",
        "30% increased Fire Damage with Attack Skills": "攻击技能火焰伤害提高 30%",
        "Gain 10 Life per Enemy Killed": "击败敌人回复 10 生命",
      });
      writeL10nJson(cnDir, "stats.json", {});

      const store = new GameDataStore();
      const tr = createWeGameTranslatorFromStore(store, undefined, {
        POB2_L10N_DIR: tmpRoot,
      });

      // TW stats.json Allocates must never be hijacked by CN passives.json or CN instills
      assert.equal(tr.translateStatLine("配置直擊要害").translated, "Allocates For the Jugular");
      assert.equal(tr.translateStatLine("配置終結").translated, "Allocates Finality");
      assert.equal(tr.translateStatLine("配置反擊").translated, "Allocates Reprisal");
      assert.equal(tr.translateStatLine("配置堅不可摧").translated, "Allocates Unbreaking");
      assert.equal(tr.translateStatLine("配置如履薄冰").translated, "Allocates Thin Ice");

      // Spaced Tencent CN anoints resolve via SSOT instills (including CN/TW homonyms)
      assert.equal(tr.translateStatLine("配置 反击").translated, "Allocates Retaliation");
      assert.equal(tr.translateStatLine("配置 坚不可摧").translated, "Allocates Unbreakable");
      assert.equal(tr.translateStatLine("配置 如履薄冰").translated, "Allocates Thin Ice");
      assert.equal(tr.translateStatLine("配置 猎手").translated, "Allocates Hunter");
      assert.equal(tr.translateStatLine("配置猎手").translated, "Allocates Hunter");

      // Rich-link passive names in passives.json have `[Key|Display]` stripped cleanly
      assert.equal(tr.translateStatLine("配置 异灵之体").translated, "Allocates Chaos Inoculation");
      assert.equal(
        tr.translateStatLine("异灵之体范围内的天赋可以在未连结至天赋树的情况下配置").translated,
        "Passives in Radius of Chaos Inoculation can be Allocated without being connected to your tree",
      );

      // Stat dirty rows in passives.json must be filtered out and never emitted as Allocates targets
      assert.equal(tr.translateStatLine("配置 +5 任意属性").matched, false);
      assert.equal(tr.translateStatLine("配置 攻击技能火焰伤害提高 30%").matched, false);
      assert.equal(tr.translateStatLine("配置 击败敌人回复 10 生命").matched, false);

      // Real WeGame amulet payloads: spaced Tencent CN anoint vs unspaced TW anoint
      const cnAmuletWarnings = new Set<string>();
      const cnAmuletText = renderWeGameItemText(
        {
          frameType: 2,
          name: "测试护符",
          baseType: "日曜项链",
          ilvl: 82,
          enchantMods: ["配置 反击", "配置 闪电风暴"],
          explicitMods: ["生命上限 +68"],
        },
        tr,
        cnAmuletWarnings,
        false,
      );
      assert.ok(cnAmuletText.includes("{enchant}Allocates Retaliation"));
      assert.ok(cnAmuletText.includes("{enchant}Allocates Lightning Storm"));
      assert.equal(cnAmuletWarnings.size, 0);

      const twAmuletWarnings = new Set<string>();
      const twAmuletText = renderWeGameItemText(
        {
          frameType: 2,
          name: "測試護符",
          baseType: "日耀項鍊",
          ilvl: 82,
          enchantMods: ["配置反擊", "配置直擊要害"],
          explicitMods: ["+68 最大生命"],
        },
        tr,
        twAmuletWarnings,
        false,
      );
      assert.ok(twAmuletText.includes("{enchant}Allocates Reprisal"));
      assert.ok(twAmuletText.includes("{enchant}Allocates For the Jugular"));
      assert.equal(twAmuletWarnings.size, 0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("treats synonymous negations and generic-vs-specific wording as non-conflicts while guarding true contradictions", () => {
    const idx = new WeGameStatTemplateIndex();

    // `cannot` vs `never`, `cannot deal non-` vs `deal no non-`, and `no` vs `deal no` are synonymous
    idx.register("无法造成暴击", "Cannot deal Critical Hits", { priority: 20 });
    idx.register("无法造成暴击", "Never deal Critical Hits", { priority: 20 });
    assert.equal(idx.translate("无法造成暴击"), "Never deal Critical Hits");

    idx.register("無法造成非冰冷傷害", "Cannot deal Non-Cold damage", { priority: 10 });
    idx.register("無法造成非冰冷傷害", "Deal no Non-Cold damage", { priority: 10 });
    idx.register("無法造成非冰冷傷害", "Cannot deal Non-Cold damage", { priority: 10 });
    assert.equal(idx.translate("无法造成非冰冷伤害"), "Cannot deal Non-Cold damage");

    idx.register("没有物理伤害", "No Physical Damage", { priority: 20 });
    idx.register("没有物理伤害", "Deal no Physical Damage", { priority: 20 });
    assert.equal(idx.translate("没有物理伤害"), "Deal no Physical Damage");

    // Generic vs specific Exposure and Shock Nova vs Lightning Nova are NOT competing domain conflicts
    idx.register("施放闪电新星", "Casts Shock Nova", { priority: 20 });
    idx.register("施放闪电新星", "Casts Lightning Nova", { priority: 20 });
    assert.equal(idx.translate("施放闪电新星"), "Casts Lightning Nova");

    // Exposure family: when ZH names explicit element(s), preserve the specific element EN entry
    // over a generic `Inflict Exposure on Hit` regardless of registration order.
    idx.register(
      "击中时施加火焰、冰霜和闪电曝露",
      "Inflict Fire, Cold, and Lightning Exposure on Hit",
      { priority: 20 },
    );
    idx.register("击中时施加火焰、冰霜和闪电曝露", "Inflicts Exposure on Hit", { priority: 20 });
    assert.equal(
      idx.translate("击中时施加火焰、冰霜和闪电曝露"),
      "Inflict Fire, Cold, and Lightning Exposure on Hit",
    );

    idx.register("擊中時造成火焰曝曬", "Inflict Fire Exposure on Hit", { priority: 10 });
    idx.register("擊中時造成火焰曝曬", "Inflict Exposure on Hit", { priority: 10 });
    assert.equal(idx.translate("擊中時造成火焰曝曬"), "Inflict Fire Exposure on Hit");

    idx.register("擊中時造成閃電曝曬", "Inflict Exposure on Hit", { priority: 10 });
    idx.register("擊中時造成閃電曝曬", "Inflict Lightning Exposure on Hit", { priority: 10 });
    assert.equal(idx.translate("擊中時造成閃電曝曬"), "Inflict Lightning Exposure on Hit");

    // True competing domain conflicts MUST still return null (never silent cross-element/resource error)
    idx.register("测试元素冲突 {0}%", "{0}% increased Fire Damage", { priority: 20 });
    idx.register("测试元素冲突 {0}%", "{0}% increased Cold Damage", { priority: 20 });
    assert.equal(idx.translate("测试元素冲突 10%"), null);

    idx.register("测试资源冲突 +{0}", "+{0} to maximum Life", { priority: 20 });
    idx.register("测试资源冲突 +{0}", "+{0} to maximum Mana", { priority: 20 });
    assert.equal(idx.translate("测试资源冲突 +20"), null);

    // Non-element guard rejects corrupted `Deal no Non-Cold damage` on `不造成冰霜伤害`,
    // preserving valid `Deal no Cold Damage` and legitimate `除...外` / `非` Non-element lines
    idx.register("不造成冰霜伤害", "Deal no Cold Damage", { priority: 20 });
    idx.register("不造成冰霜伤害", "Deal no Non-Cold damage", { priority: 20 });
    assert.equal(idx.translate("不造成冰霜伤害"), "Deal no Cold Damage");

    idx.register("除火焰伤害外不造成其他伤害", "Deal no Non-Fire Damage", { priority: 20 });
    assert.equal(idx.translate("除火焰伤害外不造成其他伤害"), "Deal no Non-Fire Damage");

    // Explicit Chinese negation (`不能`) resolves upstream missing-negation typo in either order
    idx.register("被輔助的攻擊不能造成流血", "Supported Attacks cannot cause Bleeding", {
      priority: 10,
    });
    idx.register("被輔助的攻擊不能造成流血", "Supported Attacks cause Bleeding", { priority: 10 });
    assert.equal(
      idx.translate("被辅助的攻击不能造成流血"),
      "Supported Attacks cannot cause Bleeding",
    );

    idx.register("被輔助的法術不能造成點燃", "Supported Spells cause Ignite", { priority: 10 });
    idx.register("被輔助的法術不能造成點燃", "Supported Spells cannot cause Ignite", {
      priority: 10,
    });
    assert.equal(idx.translate("被辅助的法术不能造成点燃"), "Supported Spells cannot cause Ignite");
  });

  it("uses last-wins on equal-priority non-conflict literals, avoids ungrammatical singular-article plurals, and keeps literal \\n wraps", () => {
    const idx = new WeGameStatTemplateIndex();

    // Ungrammatical `an additional Targets` must never beat `an additional Target`
    idx.register(
      "被辅助技能的投射物可以穿透 1 个额外目标",
      "Projectiles from Supported Skills Pierce an additional Targets",
      { priority: 20 },
    );
    idx.register(
      "被辅助技能的投射物可以穿透 1 个额外目标",
      "Projectiles from Supported Skills Pierce an additional Target",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("被辅助技能的投射物可以穿透 1 个额外目标"),
      "Projectiles from Supported Skills Pierce an additional Target",
    );

    // Parameterized singular-article plural guard works even if ungrammatical plural arrives second
    idx.register(
      "测试技能增加 {0}% 范围并穿透额外目标",
      "Test Skill has {0}% increased Area and Pierces an additional Target",
      { priority: 20 },
    );
    idx.register(
      "测试技能增加 {0}% 范围并穿透额外目标",
      "Test Skill has {0}% increased Area and Pierces an additional Targets",
      { priority: 20 },
    );
    assert.equal(
      idx.translate("测试技能增加 15% 范围并穿透额外目标"),
      "Test Skill has 15% increased Area and Pierces an additional Target",
    );

    // Last-wins beats shorter-length bias on equal-priority non-conflict literals
    idx.register("抗性", "Resist", { priority: 20 });
    idx.register("抗性", "Resistance", { priority: 20 });
    assert.equal(idx.translate("抗性"), "Resistance");

    idx.register("召唤生物的投射物会返回", "Minion's Projectiles Return to you", { priority: 20 });
    idx.register("召唤生物的投射物会返回", "Minion's Projectiles Return to them", { priority: 20 });
    assert.equal(idx.translate("召唤生物的投射物会返回"), "Minion's Projectiles Return to them");

    idx.register("区域内包含一个惊悸迷雾之镜", "Areas contain a Mirror of Delirium", {
      priority: 20,
    });
    idx.register("区域内包含一个惊悸迷雾之镜", "Area contains a Mirror of Delirium", {
      priority: 20,
    });
    assert.equal(idx.translate("区域内包含一个惊悸迷雾之镜"), "Area contains a Mirror of Delirium");

    idx.register(
      "消耗冰凍、感電、點燃或完全破甲時，",
      "Instantly reloads your Crossbow upon Consuming",
      { priority: 10 },
    );
    idx.register(
      "消耗冰凍、感電、點燃或完全破甲時，",
      "Instantly reloads your Crossbow and restores one cooldown use for your Grenades upon Consuming",
      { priority: 10 },
    );
    assert.equal(
      idx.translate("消耗冰冻、感电、点燃或完全破甲时，"),
      "Instantly reloads your Crossbow and restores one cooldown use for your Grenades upon Consuming",
    );

    // Escaped two-char `\\n` stat wrap is kept while real 0x0A newline remains rejected
    idx.register(
      "當你持弓時施放法術，觸發1個插槽中的弓技能，有1秒冷卻時間",
      "Trigger a Socketed Bow Skill when you Cast a Spell while\\nwielding a Bow, with a 1 second Cooldown",
      { priority: 10 },
    );
    assert.equal(
      idx.translate("当你持弓时施放法术，触发1个插槽中的弓技能，有1秒冷却时间"),
      "Trigger a Socketed Bow Skill when you Cast a Spell while\\nwielding a Bow, with a 1 second Cooldown",
    );
    idx.register("真实换行测试", "Real\nNewline Rejected", { priority: 10 });
    assert.equal(idx.translate("真实换行测试"), null);
  });

  it("strips only numeric roll ranges and Timeless conqueror ranges while preserving semantic parentheticals", () => {
    // Stripped: numeric roll ranges and Timeless Jewel conquerors
    assert.equal(cleanWeGameText("生命上限 +40 (30-50)"), "生命上限 +40");
    assert.equal(cleanWeGameText("向阿曼娜姆（阿曼娜姆-乌拉曼）献祭"), "向阿曼娜姆献祭");
    assert.equal(
      cleanWeGameText("向阿曼娜姆（100-8000）名灵体献祭（沃拉娜-欧罗什）"),
      "向阿曼娜姆名灵体献祭",
    );
    assert.equal(
      stripEnRangeParens("Commissioned 1200 coins to commemorate Amanamu (Amanamu-Ulaman)"),
      "Commissioned 1200 coins to commemorate Amanamu",
    );

    // Preserved: Controlled Metamorphosis ring ranges, Animated Weapons variants, Shaper Memory, weapon qualifiers
    assert.equal(
      cleanWeGameText("只影响极大环形范围内的天赋（极小-巨大环形范围）"),
      "只影响极大环形范围内的天赋（极小-巨大环形范围）",
    );
    assert.equal(
      cleanWeGameText("幻化武器（幻化武器-幽狼）的最大数量翻倍"),
      "幻化武器（幻化武器-幽狼）的最大数量翻倍",
    );
    assert.equal(
      stripEnRangeParens("Only affects Passives in Very Large Ring(Very Small-Massive Ring)"),
      "Only affects Passives in Very Large Ring(Very Small-Massive Ring)",
    );
    assert.equal(
      stripEnRangeParens(
        "Maximum number of Animated Weapons (Animated Weapons-Summoned Spectral Wolves) is Doubled",
      ),
      "Maximum number of Animated Weapons (Animated Weapons-Summoned Spectral Wolves) is Doubled",
    );
    assert.equal(
      stripEnRangeParens("10% increased Attack Speed (Two-Handed Weapons)"),
      "10% increased Attack Speed (Two-Handed Weapons)",
    );
  });

  it("finds runtime zh-rCN templates from the engine root that pob2 import passes", () => {
    const engineRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-engine-root-"));
    try {
      fs.mkdirSync(path.join(engineRoot, "PoE2"), { recursive: true });
      writeL10nJson(path.join(engineRoot, "Data", "poe2", "zh-rCN"), "stats.json", {
        "{0}% to all Elemental Resistances per Socket filled": "每个镶嵌的插槽使所有元素抗性 {0}%",
      });
      const line = "每个镶嵌的插槽使所有元素抗性 +9%";
      const expected = "+9% to all Elemental Resistances per Socket filled";
      for (const dir of [engineRoot, path.join(engineRoot, "PoE2")]) {
        const tr = createWeGameTranslatorFromStore(new GameDataStore(), dir, {});
        assert.equal(tr.translateStatLine(line).translated, expected, dir);
      }
    } finally {
      fs.rmSync(engineRoot, { recursive: true, force: true });
    }
  });

  it("caches createWeGameTranslatorFromStore per store and invalidates automatically when l10n files change", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-cache-"));
    try {
      const cnDir = path.join(tmpRoot, "zh-rCN");
      writeL10nJson(cnDir, "stats.json", {
        "Original Test Stat": "原始缓存测试词缀",
      });

      const store = new GameDataStore();
      const env = { POB2_L10N_DIR: tmpRoot };

      const first = createWeGameTranslatorFromStore(store, undefined, env);
      const second = createWeGameTranslatorFromStore(store, undefined, env);
      assert.equal(first, second);
      assert.equal(first.translateStatLine("原始缓存测试词缀").translated, "Original Test Stat");

      // Mutating stats.json changes size/mtime -> cache invalidates automatically
      writeL10nJson(cnDir, "stats.json", {
        "Updated Test Stat Line": "原始缓存测试词缀",
      });
      const third = createWeGameTranslatorFromStore(store, undefined, env);
      assert.notEqual(third, first);
      assert.equal(
        third.translateStatLine("原始缓存测试词缀").translated,
        "Updated Test Stat Line",
      );

      // Direct WeGameTranslator constructor stays isolated without touching cache
      const isolated = new WeGameTranslator({
        zhToInstill: { 反击: "Retaliation" },
        zhStatTemplateLayers: [{ priority: 10, entries: [["配置反擊", "Allocates Reprisal"]] }],
      });
      assert.equal(isolated.translateStatLine("配置反擊").translated, "Allocates Reprisal");
      assert.equal(isolated.translateStatLine("配置 反击").translated, "Allocates Retaliation");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
