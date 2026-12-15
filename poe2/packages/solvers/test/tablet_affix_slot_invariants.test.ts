// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectTablet, type Realm } from "@pob4agents/solvers";
import type { RealmMeta } from "../src/tablet/types.js";

function makeRealmMeta(realm: Realm): RealmMeta {
  return {
    realm,
    league: "Conquerors of Wraeclast",
    normalBases: [
      "Ritual Tablet",
      "Breach Tablet",
      "Abyss Tablet",
      "Delirium Tablet",
      "Overseer Tablet",
    ],
    canonicalToLocal: new Map([
      [
        "Ritual Tablet",
        realm === "cn" ? "驱灵仪式石板" : realm === "tw" ? "祭祀碑牌" : "Ritual Tablet",
      ],
      [
        "Breach Tablet",
        realm === "cn" ? "裂隙石板" : realm === "tw" ? "裂痕碑牌" : "Breach Tablet",
      ],
      ["Abyss Tablet", realm === "cn" ? "深渊石板" : realm === "tw" ? "深淵碑牌" : "Abyss Tablet"],
      [
        "Delirium Tablet",
        realm === "cn" ? "惊悸迷雾石板" : realm === "tw" ? "譫妄碑牌" : "Delirium Tablet",
      ],
      [
        "Overseer Tablet",
        realm === "cn" ? "霸主石板" : realm === "tw" ? "總督碑牌" : "Overseer Tablet",
      ],
    ]),
    uniqueToLocal: new Map(),
    explicitById: new Map(),
    explicitEntries: [],
    hasPseudoUses: true,
  };
}

function assertSlotCapInvariants(res: ReturnType<typeof inspectTablet>, label: string): void {
  const { maxPrefix, maxSuffix, openPrefix, openSuffix } = res.openSlots;
  assert.ok(res.prefixCount >= 0, `${label}: prefixCount >= 0`);
  assert.ok(res.suffixCount >= 0, `${label}: suffixCount >= 0`);
  assert.ok(
    res.prefixCount <= maxPrefix,
    `${label}: prefixCount (${res.prefixCount}) <= maxPrefix (${maxPrefix})`,
  );
  assert.ok(
    res.suffixCount <= maxSuffix,
    `${label}: suffixCount (${res.suffixCount}) <= maxSuffix (${maxSuffix})`,
  );
  assert.equal(
    res.prefixCount + openPrefix,
    maxPrefix,
    `${label}: prefixCount (${res.prefixCount}) + openPrefix (${openPrefix}) === maxPrefix (${maxPrefix})`,
  );
  assert.equal(
    res.suffixCount + openSuffix,
    maxSuffix,
    `${label}: suffixCount (${res.suffixCount}) + openSuffix (${openSuffix}) === maxSuffix (${maxSuffix})`,
  );
  const countedP = res.mods.filter((m) => m.slot === "prefix").length;
  const countedS = res.mods.filter((m) => m.slot === "suffix").length;
  assert.equal(res.prefixCount, countedP, `${label}: prefixCount matches mods`);
  assert.equal(res.suffixCount, countedS, `${label}: suffixCount matches mods`);
}

describe("Tablet inspect affix classification & openSlots invariants", () => {
  it("classifies CN and TW Rare Ritual Tablets with Rare Chests as 1P+2S and detects realm accurately", () => {
    const cnRareRitual = [
      "物 品 类 别: 碑牌",
      "稀 有 度: 稀有",
      "Ritual Tablet",
      "驱灵仪式石板",
      "--------",
      "物品等级: 82",
      "--------",
      "地图包含 2 个额外的稀有宝箱",
      "地图包含精华的几率提高 85%",
      "地图拥有 2 个额外的随机词缀",
    ].join("\n");

    const cnRes = inspectTablet({ text: cnRareRitual, targetMeta: makeRealmMeta("cn") });
    assert.equal(cnRes.realm, "cn");
    assert.equal(cnRes.canonicalBase, "Ritual Tablet");
    assert.equal(cnRes.rarity, "Rare");
    assert.equal(cnRes.prefixCount, 1);
    assert.equal(cnRes.suffixCount, 2);
    assert.equal(cnRes.openSlots.openPrefix, 1);
    assert.equal(cnRes.openSlots.openSuffix, 0);
    assert.equal(cnRes.mods[0]?.slot, "prefix");
    assert.equal(cnRes.mods[1]?.slot, "suffix");
    assert.equal(cnRes.mods[2]?.slot, "suffix");
    assertSlotCapInvariants(cnRes, "cnRareRitual");

    const twRareRitual = [
      "物 品 類 別: 碑牌",
      "稀 有 度: 稀有",
      "Ritual Tablet",
      "祭祀碑牌",
      "--------",
      "物品等級: 82",
      "--------",
      "地圖內含有額外的2個稀有箱子",
      "增加 85% 地圖內含有精髓的機率",
      "地圖有2個額外詞綴",
    ].join("\n");

    const twRes = inspectTablet({ text: twRareRitual, targetMeta: makeRealmMeta("tw") });
    assert.equal(twRes.realm, "tw");
    assert.equal(twRes.canonicalBase, "Ritual Tablet");
    assert.equal(twRes.prefixCount, 1);
    assert.equal(twRes.suffixCount, 2);
    assert.equal(twRes.openSlots.openPrefix, 1);
    assert.equal(twRes.openSlots.openSuffix, 0);
    assertSlotCapInvariants(twRes, "twRareRitual");
  });

  it("distinguishes generic prefixes from league/boss suffix lookalikes across EN/TW/CN", () => {
    const enBreachRare = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Dread Slate",
      "Breach Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "Monsters have 14% increased Effectiveness",
      "Map has 18% increased Monster Rarity",
      "Breaches in Map have 12% increased Pack Size",
      "15% increased Effectiveness of Rare Breach Monsters in Map",
    ].join("\n");
    const enRes = inspectTablet({ text: enBreachRare, targetMeta: makeRealmMeta("intl") });
    assert.equal(enRes.prefixCount, 2);
    assert.equal(enRes.suffixCount, 2);
    assert.equal(enRes.mods[0]?.slot, "prefix");
    assert.equal(enRes.mods[1]?.slot, "prefix");
    assert.equal(enRes.mods[2]?.slot, "suffix");
    assert.equal(enRes.mods[3]?.slot, "suffix");
    assertSlotCapInvariants(enRes, "enBreachRare");

    const cnLookalikeRare = [
      "物品类别: 石板",
      "稀 有 度: 稀有",
      "驱灵仪式石板",
      "--------",
      "物品等级: 82",
      "--------",
      "怪物的强度提高 14%",
      "地图内魔法怪物数量提高 35%",
      "地图内驱灵祭坛再生怪物为魔法怪物的几率提高 50%",
      "地图首领掉落的物品稀有度提高 45%",
    ].join("\n");
    const cnRes = inspectTablet({ text: cnLookalikeRare, targetMeta: makeRealmMeta("cn") });
    assert.equal(cnRes.prefixCount, 2);
    assert.equal(cnRes.suffixCount, 2);
    assert.equal(cnRes.mods[0]?.slot, "prefix");
    assert.equal(cnRes.mods[0]?.tag, "effectiveness");
    assert.equal(cnRes.mods[1]?.slot, "prefix");
    assert.equal(cnRes.mods[2]?.slot, "suffix");
    assert.equal(cnRes.mods[3]?.slot, "suffix");
    assertSlotCapInvariants(cnRes, "cnLookalikeRare");
  });

  it("enforces slot-cap invariants for unrecognized future mods, Normal/Magic/Rare/Unique, and Ctrl+Alt headers", () => {
    // 2 definite suffixes + 1 unknown future mod on Rare fills open prefix (1P+2S) with unclassified warning.
    const rareWithUnknown = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Future Tablet",
      "Ritual Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "Unseen Future Patch Modifier Line",
      "Map has 85% increased chance to contain Essences",
      "Map has 2 additional random Modifiers",
    ].join("\n");
    const rareRes = inspectTablet({ text: rareWithUnknown, targetMeta: makeRealmMeta("intl") });
    assert.equal(rareRes.prefixCount, 1);
    assert.equal(rareRes.suffixCount, 2);
    assert.equal(rareRes.unclassifiedModCount, 1);
    assert.equal(rareRes.overflowModCount, 0);
    assert.equal(rareRes.mods[0]?.sideConfidence, "unclassified");
    assert.ok(rareRes.warnings.some((w) => w.includes("[tablet-unclassified]")));
    assertSlotCapInvariants(rareRes, "rareWithUnknown");

    // 1 unknown future mod on Rare uses prefix-first allocation (aligned with craft/inspector.ts).
    const rareSingleUnknown = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Ritual Tablet",
      "--------",
      "Unseen Future Single Modifier",
    ].join("\n");
    const rareSingleRes = inspectTablet({
      text: rareSingleUnknown,
      targetMeta: makeRealmMeta("intl"),
    });
    assert.equal(rareSingleRes.prefixCount, 1);
    assert.equal(rareSingleRes.suffixCount, 0);
    assert.equal(rareSingleRes.mods[0]?.slot, "prefix");
    assert.equal(rareSingleRes.mods[0]?.sideConfidence, "unclassified");
    assertSlotCapInvariants(rareSingleRes, "rareSingleUnknown");

    // 5 unknown lines on Rare NEVER overflow maxPrefix (2) / maxSuffix (2) and emit overflow warning.
    const rareFiveUnknown = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Overflow Slate",
      "Ritual Tablet",
      "--------",
      "Unknown Future Line 1",
      "Unknown Future Line 2",
      "Unknown Future Line 3",
      "Unknown Future Line 4",
      "Unknown Future Line 5",
    ].join("\n");
    const overflowRes = inspectTablet({
      text: rareFiveUnknown,
      targetMeta: makeRealmMeta("intl"),
    });
    assert.equal(overflowRes.prefixCount, 2);
    assert.equal(overflowRes.suffixCount, 2);
    assert.equal(overflowRes.openSlots.openPrefix, 0);
    assert.equal(overflowRes.openSlots.openSuffix, 0);
    assert.equal(overflowRes.unclassifiedModCount, 5);
    assert.equal(overflowRes.overflowModCount, 1);
    assert.equal(overflowRes.mods[4]?.slot, "unclassified");
    assert.ok(overflowRes.warnings.some((w) => w.includes("[tablet-slot-overflow]")));
    assertSlotCapInvariants(overflowRes, "rareFiveUnknown");

    // 3 definite suffixes on Rare NEVER push suffixCount to 3 (stays capped at 2 with overflow warning).
    const rareThreeSuffixes = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Suffix Overflow",
      "Ritual Tablet",
      "--------",
      "Map has 85% increased chance to contain Essences",
      "Map has 75% increased chance to contain Shrines",
      "Map has 2 additional random Modifiers",
    ].join("\n");
    const suffixOverflowRes = inspectTablet({
      text: rareThreeSuffixes,
      targetMeta: makeRealmMeta("intl"),
    });
    assert.equal(suffixOverflowRes.prefixCount, 0);
    assert.equal(suffixOverflowRes.suffixCount, 2);
    assert.equal(suffixOverflowRes.overflowModCount, 1);
    assert.equal(suffixOverflowRes.mods[2]?.slot, "unclassified");
    assert.ok(suffixOverflowRes.warnings.some((w) => w.includes("[tablet-slot-overflow]")));
    assertSlotCapInvariants(suffixOverflowRes, "rareThreeSuffixes");

    // 1 definite suffix + 1 unknown future mod on Magic fills open prefix (1P+1S), never 0P+2S.
    const magicWithUnknown = [
      "Item Class: Tablet",
      "Rarity: Magic",
      "Ritual Tablet",
      "--------",
      "Item Level: 80",
      "--------",
      "Unseen Future Magic Modifier",
      "Map has 75% increased chance to contain Shrines",
    ].join("\n");
    const magicRes = inspectTablet({ text: magicWithUnknown, targetMeta: makeRealmMeta("intl") });
    assert.equal(magicRes.prefixCount, 1);
    assert.equal(magicRes.suffixCount, 1);
    assert.equal(magicRes.unclassifiedModCount, 1);
    assertSlotCapInvariants(magicRes, "magicWithUnknown");

    // Normal tablet has 0P+0S and 0 open slots.
    const normalRes = inspectTablet({
      text: "Item Class: Tablet\nRarity: Normal\nRitual Tablet\n--------\n10 uses remaining (implicit)",
      targetMeta: makeRealmMeta("intl"),
    });
    assert.equal(normalRes.prefixCount, 0);
    assert.equal(normalRes.suffixCount, 0);
    assertSlotCapInvariants(normalRes, "normalTablet");

    // Unique tablet tags every explicit mod as "unique" and maintains 0/0 P/S counts.
    const uniqueRes = inspectTablet({
      text: [
        "Item Class: Tablet",
        "Rarity: Unique",
        "Visions of Paradise",
        "Irradiated Tablet",
        "--------",
        "1 use remaining (implicit)",
        "--------",
        "If Map was not previously Irradiated, completing Map adds Irradiation instead",
      ].join("\n"),
      targetMeta: makeRealmMeta("intl"),
    });
    assert.equal(uniqueRes.prefixCount, 0);
    assert.equal(uniqueRes.suffixCount, 0);
    assert.equal(uniqueRes.mods[0]?.slot, "unique");
    assertSlotCapInvariants(uniqueRes, "uniqueTablet");

    // Ctrl+Alt headers are stripped and persist across every line in their block until the next `{ ... }` header.
    const ctrlAltTablet = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Annotated Slate",
      "Ritual Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      '{ Prefix Modifier "Custom" (Tier: 1) }',
      "Custom Prefix Text Line 1",
      "Custom Prefix Text Line 2",
      '{ Suffix Modifier "Of Testing" (Tier: 1) }',
      "Custom Suffix Text From Future Patch",
    ].join("\n");
    const ctrlAltRes = inspectTablet({ text: ctrlAltTablet, targetMeta: makeRealmMeta("intl") });
    assert.equal(ctrlAltRes.mods.length, 3);
    assert.equal(ctrlAltRes.prefixCount, 2);
    assert.equal(ctrlAltRes.suffixCount, 1);
    assert.equal(ctrlAltRes.mods[0]?.slot, "prefix");
    assert.equal(ctrlAltRes.mods[1]?.slot, "prefix");
    assert.equal(ctrlAltRes.mods[1]?.sideConfidence, "authoritative");
    assert.equal(ctrlAltRes.mods[2]?.slot, "suffix");
    assertSlotCapInvariants(ctrlAltRes, "ctrlAltTablet");
  });

  it("merges 2-line prefix and 3-line suffix hybrid tablet mods into single slots across EN/CN/TW", () => {
    const enMagicAzmeri = [
      "Item Class: Tablet",
      "Rarity: Magic",
      "Breach Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "% increased Quantity of Waystones found in Map",
      "Map contains 1 additional Azmeri Spirits",
    ].join("\n");
    const azmeriRes = inspectTablet({ text: enMagicAzmeri, targetMeta: makeRealmMeta("intl") });
    assert.equal(azmeriRes.mods.length, 1);
    assert.equal(azmeriRes.prefixCount, 1);
    assert.equal(azmeriRes.suffixCount, 0);
    assert.equal(azmeriRes.mods[0]?.slot, "prefix");
    assert.equal(azmeriRes.warnings.length, 0);
    assertSlotCapInvariants(azmeriRes, "enMagicAzmeri");

    const enMagicShrine = [
      "Item Class: Tablet",
      "Rarity: Magic",
      "Ritual Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "10% reduced Pack Size in Map",
      "10% increased Quantity of Waystones found in Map",
      "Map contains 1 additional Shrines",
    ].join("\n");
    const shrineRes = inspectTablet({ text: enMagicShrine, targetMeta: makeRealmMeta("intl") });
    assert.equal(shrineRes.mods.length, 1);
    assert.equal(shrineRes.prefixCount, 0);
    assert.equal(shrineRes.suffixCount, 1);
    assert.equal(shrineRes.mods[0]?.slot, "suffix");
    assert.equal(shrineRes.warnings.length, 0);
    assertSlotCapInvariants(shrineRes, "enMagicShrine");

    const cnMagicStrongboxAndExile = [
      "物品类别: 石板",
      "稀有度: 魔法",
      "驱灵仪式石板",
      "--------",
      "物品等级: 82",
      "--------",
      "地图内找到的引路石数量提高 10%",
      "地图内会出现 1 个额外的盗贼流放者",
      "地图内怪物群规模降低 10%",
      "地图内找到的引路石数量提高 10%",
      "地图包含 1 个额外的神龛",
    ].join("\n");
    const cnHybridRes = inspectTablet({
      text: cnMagicStrongboxAndExile,
      targetMeta: makeRealmMeta("cn"),
    });
    assert.equal(cnHybridRes.mods.length, 2);
    assert.equal(cnHybridRes.prefixCount, 1);
    assert.equal(cnHybridRes.suffixCount, 1);
    assert.equal(cnHybridRes.mods[0]?.slot, "prefix");
    assert.equal(cnHybridRes.mods[1]?.slot, "suffix");
    assert.equal(cnHybridRes.warnings.length, 0);
    assertSlotCapInvariants(cnHybridRes, "cnMagicStrongboxAndExile");

    const twMagicEssenceAndStrongbox = [
      "物品種類: 碑牌",
      "稀有度: 魔法",
      "祭祀碑牌",
      "--------",
      "物品等級: 82",
      "--------",
      "地圖內含有額外的1個精髓",
      "增加 10% 地圖中找到的換界石數量",
      "減少 10% 地圖內的怪物群大小",
      "增加 10% 地圖中找到的換界石數量",
      "地圖內含有額外的1個保險箱",
    ].join("\n");
    const twHybridRes = inspectTablet({
      text: twMagicEssenceAndStrongbox,
      targetMeta: makeRealmMeta("tw"),
    });
    assert.equal(twHybridRes.mods.length, 2);
    assert.equal(twHybridRes.prefixCount, 1);
    assert.equal(twHybridRes.suffixCount, 1);
    assert.equal(twHybridRes.mods[0]?.slot, "prefix");
    assert.equal(twHybridRes.mods[1]?.slot, "suffix");
    assert.equal(twHybridRes.warnings.length, 0);
    assertSlotCapInvariants(twHybridRes, "twMagicEssenceAndStrongbox");
  });

  it("honors authoritative resolveAffixSide callback when supplied by the craft pool", () => {
    const overseer = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Boss Slate",
      "Overseer Tablet",
      "--------",
      "Item Level: 82",
      "--------",
      "Map contains 2 additional Essences",
      "Map contains 2 additional Rare Chests",
    ].join("\n");
    const res = inspectTablet({
      text: overseer,
      targetMeta: makeRealmMeta("intl"),
      resolveAffixSide: (line) =>
        line.includes("Essences") ? "suffix" : line.includes("Rare Chests") ? "prefix" : null,
    });
    assert.equal(res.prefixCount, 1);
    assert.equal(res.suffixCount, 1);
    assert.equal(res.mods[0]?.slot, "suffix");
    assert.equal(res.mods[1]?.slot, "prefix");
    assertSlotCapInvariants(res, "overseerCallback");
  });
});
