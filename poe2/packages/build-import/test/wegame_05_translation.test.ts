// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import {
  HAS_CJK_RE,
  splitLeadingModTags,
  WeGameStatTemplateIndex,
  WeGameTranslator,
} from "../src/build_import/wegame/translate.js";

describe("WeGame 0.5 CN->EN translation & Python parity", () => {
  it("preserves leading modifier tags before normalizing and translating", () => {
    assert.deepEqual(splitLeadingModTags("{enchant}{rune}附加 2 - 60 闪电伤害"), {
      tags: "{enchant}{rune}",
      body: "附加 2 - 60 闪电伤害",
    });
    assert.deepEqual(splitLeadingModTags("{ corrupt }额外装填一支弩箭"), {
      tags: "{ corrupt }",
      body: "额外装填一支弩箭",
    });
    assert.deepEqual(splitLeadingModTags("+85 生命上限"), {
      tags: "",
      body: "+85 生命上限",
    });
  });

  it("closes all 12 TS-vs-Python parity regressions (5 uniques + 7 fixed/implicit mods)", () => {
    const tr = new WeGameTranslator();

    const expectedUniques: ReadonlyArray<readonly [string, string]> = [
      ["信念的棱镜", "Prism of Belief"],
      ["拉维安加之灵", "Lavianga's Spirits"],
      ["收缩指令", "Constricting Command"],
      ["贝拉的苦楚", "Beira's Anguish"],
      ["阿维尔之轮", "Arvil's Wheel"],
      ["遍洒晨辉", "Enfolding Dawn"],
      ["双生视界", "Double Vision"],
    ];
    for (const [zh, en] of expectedUniques) {
      const res = tr.translateItemName(zh, true);
      assert.equal(res.matched, true, `unique ${zh} should match`);
      assert.equal(res.translated, en);
    }

    const expectedFixedMods: ReadonlyArray<readonly [string, string]> = [
      ["额外装填一支弩箭", "Loads an additional bolt"],
      ["无法获得智慧的固有加成", "Gain no inherent bonus from Intelligence"],
      [
        "此药剂无法使用，但效果持续生效",
        "This Flask cannot be Used but applies its Effect constantly",
      ],
      ["当你装填时，触发双灵涌动", "When you reload, triggers Gemini Surge to alternately"],
      ["当你被晕眩时使用", "Used when you become Stunned"],
      ["被点燃时自动使用", "Used when you become Ignited"],
      ["陷入冻结时自动使用", "Used when you become Frozen"],
    ];
    for (const [zh, en] of expectedFixedMods) {
      const res = tr.translateStatLine(zh);
      assert.equal(res.matched, true, `fixed mod ${zh} should match`);
      assert.equal(res.translated, en);
    }
  });

  it("translates 0.5 CN stat templates, tag-prefixed lines, dynamic gem levels, runes, and quest rewards", () => {
    const store = new GameDataStore();
    const craftL10n = store.getCraftL10n();
    const tr = new WeGameTranslator({
      zhStatTemplates: craftL10n.zhStatTemplates,
      gems: [
        {
          name: "Glacial Bolt",
          isSupport: false,
          gemId: "Metadata/Items/Gems/SkillGemGlacialBolt",
          skillId: "GlacialBoltPlayer",
          variantId: "GlacialBoltPlayer",
          isItemGranted: false,
          zhCn: "冰川弩箭",
        },
      ],
    });

    const cases: ReadonlyArray<readonly [string, string]> = [
      ["{enchant}{rune}附加 2 - 60 闪电伤害", "{enchant}{rune}Adds 2 to 60 Lightning Damage"],
      ["{crafted}+85 生命上限", "{crafted}+85 to maximum Life"],
      ["生命上限提高 5%", "5% increased maximum Life"],
      ["+120 魔力上限", "+120 to maximum Mana"],
      ["魔力再生率提高 42%", "42% increased Mana Regeneration Rate"],
      ["生命每秒再生 18.5", "18.5 Life Regeneration per second"],
      ["+15 全属性", "+15 to all Attributes"],
      ["+24 智慧", "+24 to Intelligence"],
      ["+90 晕眩阈值", "+90 to Stun Threshold"],
      ["该装备的护甲与能量护盾提高 82%", "82% increased Armour and Energy Shield"],
      [
        "全局护甲，闪避与能量护盾提高 30%",
        "30% increased Global Armour, Evasion and Energy Shield",
      ],
      ["攻击附加 4 - 48 基础闪电伤害", "Adds 4 to 48 Lightning Damage to Attacks"],
      ["暴击几率 +2.5%", "+2.5% to Critical Hit Chance"],
      ["暴击伤害加成提高 34%", "34% increased Critical Damage Bonus"],
      ["暴击伤害加成 +34%", "+34% to Critical Damage Bonus"],
      ["装填速度提高 28%", "28% increased Reload Speed"],
      ["战弩的攻击速度提高 14%", "14% increased Attack Speed with Crossbows"],
      ["战弩的伤害提高 22%", "22% increased Damage with Crossbows"],
      ["获得相当于伤害 12% 的额外火焰伤害", "Gain 12% of Damage as Extra Fire Damage"],
      ["伤害穿透 15% 的闪电抗性", "Damage Penetrates 15% Lightning Resistance"],
      ["物理攻击伤害的 5% 转化为魔力偷取", "Leech 5% of Physical Attack Damage as Mana"],
      ["12 - 24 物理荆棘伤害", "12 to 24 Physical Thorns damage"],
      ["所有冰川弩箭技能等级 +2", "+2 to Level of all Glacial Bolt Skills"],
      ["所有冰霜法术技能等级 +2", "+2 to Level of all Cold Spell Skills"],
      ["所有投射物技能等级 +3", "+3 to Level of all Projectile Skills"],
      ["具有 3 个咒符位", "Has 3 Charm Slots"],
      ["被包围需要的敌人减少 5 名", "Require 5 fewer enemies to be Surrounded"],
      ["交替获得 3 次冰霜涌动或 3 次火焰涌动", "gain 3 Cold Surges or 3 Fire Surges"],
      ["回复量提高 35%", "35% increased Amount Recovered"],
      ["同时获得 150 防卫", "Also grants 150 Guard"],
      [
        "使用时造成持续 4 秒的燃烧地面，地面点燃敌人时造成等同你生命上限 500% 的火焰伤害",
        "Creates Ignited Ground for 4 seconds when used, Igniting enemies as though dealing Fire damage equal to 500% of your maximum Life",
      ],
    ];

    for (const [zh, expected] of cases) {
      const res = tr.translateStatLine(zh);
      assert.equal(res.matched, true, `stat ${zh} should match`);
      assert.equal(res.translated, expected, `mismatch for ${zh}`);
      assert.equal(HAS_CJK_RE.test(res.translated), false, `residual CJK in ${res.translated}`);
    }

    // CN Rune names -> PoB2 ModRunes.lua English names
    const runeCases: ReadonlyArray<readonly [string, string]> = [
      ["高级风暴符文", "Greater Storm Rune"],
      ["高级坚毅符文", "Greater Resolve Rune"],
      ["高级钢铁符文", "Greater Iron Rune"],
      ["提卡巴的灵核", "Soul Core of Ticaba"],
      ["巨狼之意志符文", "The Greatwolf's Rune of Willpower"],
    ];
    for (const [zh, expected] of runeCases) {
      const res = tr.translateRune(zh);
      assert.equal(res.matched, true, `rune ${zh} should match`);
      assert.equal(res.translated, expected);
    }
  });

  it("guards against duplicate leading signs and range sign inversion in WeGameStatTemplateIndex", () => {
    const idx = new WeGameStatTemplateIndex();
    idx.register("+{0} 全属性", "+{0} to all Attributes");
    idx.register("附加 {0} - {1} 闪电伤害", "Adds {0} to {1} Lightning Damage");

    assert.equal(idx.translate("+15 全属性"), "+15 to all Attributes");
    assert.equal(idx.translate("附加 66 - 129 闪电伤害"), "Adds 66 to 129 Lightning Damage");
  });

  it("renders frameType=14 Runemastered Uniques as UNIQUE with LevelReq only (no Str/Dex/Int header leak)", () => {
    const tr = new WeGameTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: {
          level: 90,
          class_name: "猎巫人",
        },
        talent_tree: {
          quest_stats: ["+20 生命上限", "生命上限提高 5%", "全局护甲，闪避与能量护盾提高 30%"],
        },
        equipments: [
          {
            inventoryId: "BodyArmour",
            frameType: 14,
            name: "遍洒晨辉",
            baseType: "符文师匠朝圣者法衣",
            ilvl: 82,
            requirements: [
              { name: "等级", values: [["72", 0]] },
              { name: "力量", values: [["35", 0]] },
              { name: "智慧", values: [["35", 0]] },
            ],
            sockets: [
              { group: 0, attr: "S" },
              { group: 0, attr: "S" },
            ],
            socketedItems: [
              { socket: 0, baseType: "高级坚毅符文" },
              { socket: 1, baseType: "高级风暴符文" },
            ],
            runeMods: ["+12 智慧", "+18% 闪电抗性"],
            explicitMods: ["无法获得智慧的固有加成", "+100 精魂"],
          },
        ],
      },
      { translator: tr },
    );

    const untranslatedWarnings = res.warnings.filter((w) => /untranslated/i.test(w));
    assert.deepEqual(untranslatedWarnings, []);
    const itemBlock = /<Item\b[^>]*>([\s\S]*?)<\/Item>/.exec(res.xml)?.[1] ?? "";
    assert.ok(itemBlock.length > 0, "expected <Item> block in rendered XML");
    assert.equal(HAS_CJK_RE.test(itemBlock), false, `residual CJK in <Item>: ${itemBlock}`);
    const customMods = /name="customMods"\s+string="([^"]*)"/.exec(res.xml)?.[1] ?? "";
    assert.ok(customMods.length > 0, "expected customMods quest rewards in rendered XML");
    assert.equal(HAS_CJK_RE.test(customMods), false, `residual CJK in customMods: ${customMods}`);
    assert.ok(res.xml.includes("Rarity: UNIQUE"));
    assert.ok(res.xml.includes("Enfolding Dawn"));
    assert.ok(res.xml.includes("Runemastered Pilgrim Vestments"));
    assert.ok(res.xml.includes("LevelReq: 72"));
    assert.ok(!res.xml.includes("\nStr: 35"));
    assert.ok(!res.xml.includes("\nInt: 35"));
    assert.ok(res.xml.includes("Rune: Greater Resolve Rune"));
    assert.ok(res.xml.includes("Rune: Greater Storm Rune"));
    assert.ok(res.xml.includes("+20 to maximum Life"));
    assert.ok(res.xml.includes("5% increased maximum Life"));
    assert.ok(res.xml.includes("30% increased Global Armour, Evasion and Energy Shield"));
  });
});
