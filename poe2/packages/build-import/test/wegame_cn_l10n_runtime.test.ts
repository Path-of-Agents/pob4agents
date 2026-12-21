// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";

describe("WeGame 1.0 dual-source l10n runtime consumer", () => {
  it("resolves 1.0 Runic Ward, Chakra instills, Wombgift bases, new 1.0 runes/uniques, and 1.0 + legacy stats in WeGameTranslator", () => {
    const store = new GameDataStore();
    const patch = store.getWegameCnStatPatch();
    assert.ok(patch.cnLeagues.includes("瓦尔克拉斯征服者"));
    assert.equal(patch.staticEnToCn["Crimson Iron"], "赤红之铁");
    assert.equal(patch.staticEnToCn.Verisium, "维金");
    assert.equal(patch.staticEnToCn["Ornate Wombgift"], "华丽孕育赠礼");

    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    // 1.0 Runic Ward stats
    assert.equal(tr.translateStatLine("120 符文结界上限").translated, "+120 to maximum Runic Ward");
    assert.equal(tr.translateStatLine("符文结界提高 45%").translated, "45% increased Runic Ward");
    assert.equal(
      tr.translateStatLine("符文结界回复可溢出符文结界上限").translated,
      "Runic Ward recovery can can Overflow maximum Runic Ward",
    );

    // 1.0 Chakra instills
    assert.equal(tr.translateStatLine("配置 韵律脉轮").translated, "Allocates Chakra of Rhythm");
    assert.equal(tr.translateStatLine("配置 灵视脉轮").translated, "Allocates Chakra of Sight");

    // 1.0 CN equippable bases & 1.0 new runes/soul cores & 1.0 uniques
    assert.equal(tr.translateItemName("合金战弩", false).translated, "Alloy Crossbow");
    assert.equal(tr.translateItemName("利刃陷阱", false).translated, "Bladed Trap");
    assert.equal(tr.translateRune("利刃之远古符文").translated, "Ancient Rune of Blades");
    assert.equal(tr.translateRune("阿兹里的活力灵核").translated, "Atziri's Soul Core of Vitality");
    assert.equal(tr.translateItemName("净罪誓约", true).translated, "Pledge of Absolution");
    assert.equal(tr.translateItemName("刺骨狂风", true).translated, "The Biting Gale");

    // 1.0 revised stat templates AND preserved 0.5.5 legacy phrasing both resolve cleanly
    assert.equal(
      tr.translateStatLine("中毒持续时间延长 25%").translated,
      "25% increased Poison Duration",
    );
    assert.equal(
      tr.translateStatLine("中毒持续时间提高 25%").translated,
      "25% increased Poison Duration",
    );
    assert.equal(
      tr.translateStatLine("低血时全局闪避值提高 40%").translated,
      "40% increased Global Evasion Rating when on Low Life",
    );

    // Existing BUILTIN_PATTERNS & zh-rTW priority remain intact
    assert.equal(tr.translateStatLine("生命上限 +88").translated, "+88 to maximum Life");
    assert.equal(tr.translateItemName("阿茲里的蔑視", true).translated, "Atziri's Disdain");
    assert.equal(tr.translateItemName("阿兹里的蔑视", true).translated, "Atziri's Contempt");

    // Pale Sovereign's Demand tri-realm names, official CN affinity grants, and 4 attached 1.0 items
    assert.equal(tr.translateItemName("苍白王谕", true).translated, "Pale Sovereign's Demand");
    assert.equal(
      tr.translateItemName("蒼白君主的號令", true).translated,
      "Pale Sovereign's Demand",
    );
    assert.equal(
      tr.translateItemName("苍白君主的号令", true).translated,
      "Pale Sovereign's Demand",
    );
    assert.equal(
      tr.translateStatLine("获得 高阶雷鸣亲和").translated,
      "Grants Greater Fulmination Affinity",
    );
    assert.equal(
      tr.translateStatLine("获得 低阶熔火亲和").translated,
      "Grants Lesser Molten Affinity",
    );
    assert.equal(
      tr.translateStatLine("会跳跃的技能在落地时触发雷鸣冲击").translated,
      "Skills which leap into the air Trigger Thunderous Impact when you land",
    );
    assert.equal(tr.translateRune("沉默之雷之遗产").translated, "Legacy of Mjolner");
    assert.equal(tr.translateItemName("庇护之剑", false).translated, "Sanctuary Sword");
    assert.equal(tr.translateItemName("翠绿獠牙", true).translated, "Greentusk");
  });
});
