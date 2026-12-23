// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, CrossGameError } from "@pob4agents/core";
import { classifyItemCategory } from "../src/catalog/base_catalog.js";
import {
  getLocalizedBaseName,
  inspectBasePool,
  inspectItemText,
  parseItemDocument,
  parseItemDocuments,
  RELIC_BASE_ENTRIES,
  splitClipboardItems,
  TABLET_BASE_ENTRIES,
  UNIQUE_TABLET_REGISTRY,
  UnknownBaseError,
} from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("Trilingual ItemDocument & Inspector (#12, #34-B1..B6)", () => {
  const engine = loadRealEngine();

  // =========================================================================
  // #34-B1 (P1): CN & TW numeric roll extraction & real tier differentiation
  // =========================================================================
  it("#34-B1 differentiates CN physical damage tiers 44% vs 97% vs 174% on Warmonger Bow ilvl 82", () => {
    const makeBow = (pct: number): string =>
      [
        "物品类别: 弓",
        "稀有度: 稀有",
        "测试战弓",
        "寻战之弓",
        "--------",
        "物品等级: 82",
        "--------",
        `物理伤害提高 ${pct}%`,
      ].join("\n");

    const r44 = inspectItemText(makeBow(44), engine);
    const r97 = inspectItemText(makeBow(97), engine);
    const r174 = inspectItemText(makeBow(174), engine);

    assert.equal(r44.baseType, "Warmonger Bow");
    assert.equal(r44.prefixes.length, 1);
    assert.equal(r97.prefixes.length, 1);
    assert.equal(r174.prefixes.length, 1);

    const m44 = r44.prefixes[0];
    const m97 = r97.prefixes[0];
    const m174 = r174.prefixes[0];
    assert.ok(m44 && m97 && m174);
    assert.equal(m44.resolved, true);
    assert.equal(m97.resolved, true);
    assert.equal(m174.resolved, true);

    // Must map to distinct real tiers — NEVER collapsing onto displayTier=1!
    assert.notEqual(m44.modId, m97.modId);
    assert.notEqual(m97.modId, m174.modId);
    assert.notEqual(m44.displayTier, 1);
    assert.notEqual(m97.displayTier, 1);
    assert.equal(m174.displayTier, 1);
    assert.ok(
      m44.displayTier > m97.displayTier && m97.displayTier > m174.displayTier,
      `Expected descending tier numbers: 44%=T${m44.displayTier}, 97%=T${m97.displayTier}, 174%=T${m174.displayTier}`,
    );
  });

  it("#34-B1 differentiates TW & CN hash-placeholder templates (spell dmg, attack speed, flat phys)", () => {
    const twBowHigh = [
      "物品種類: 弓",
      "稀有度: 稀有",
      "測試弓",
      "狂戰者之弓",
      "--------",
      "物品等級: 82",
      "--------",
      "增加 172% 物理傷害",
    ].join("\n");
    const twBowLow = twBowHigh.replace("172%", "44%");

    const rHigh = inspectItemText(twBowHigh, engine);
    const rLow = inspectItemText(twBowLow, engine);
    assert.equal(rHigh.baseType, "Warmonger Bow");
    assert.equal(rHigh.prefixes[0]?.resolved, true);
    assert.equal(rLow.prefixes[0]?.resolved, true);
    assert.equal(rHigh.prefixes[0]?.displayTier, 1);
    assert.ok((rLow.prefixes[0]?.displayTier ?? 0) >= 6);

    const cnAmulet = [
      "物品类别: 护身符",
      "稀有度: 稀有",
      "测试项链",
      "翠玉护身符",
      "--------",
      "物品等级: 82",
      "--------",
      "法术伤害提高 28%",
      "施法速度提高 18%",
    ].join("\n");
    const rw = inspectItemText(cnAmulet, engine);
    assert.equal(rw.baseType, "Jade Amulet");
    assert.equal(rw.prefixes[0]?.resolved, true);
    assert.equal(rw.suffixes[0]?.resolved, true);
    assert.ok((rw.prefixes[0]?.displayTier ?? 99) > 1);
  });

  // =========================================================================
  // #34-B2 (P1): Tencent CN & TW local item prefixes pre-normalization
  // =========================================================================
  it("#34-B2 resolves Tencent CN & TW local item prefixes (该装备的 / 此物品的 / 該裝備的 / 此裝備的)", () => {
    const variants = [
      "该装备的物理伤害提高 145%",
      "此物品的物理伤害提高 145%",
      "該裝備的物理傷害提高 145%",
      "此裝備的物理傷害提高 145%",
    ];
    for (const modLine of variants) {
      const txt = [
        "物品类别: 弓",
        "稀有度: 稀有",
        "测试弓",
        "Warmonger Bow",
        "--------",
        "物品等级: 82",
        "--------",
        modLine,
      ].join("\n");
      const rep = inspectItemText(txt, engine);
      assert.equal(rep.prefixes.length, 1, `Expected 1 prefix for ${modLine}`);
      const m = rep.prefixes[0];
      assert.ok(m);
      assert.equal(m.resolved, true, `Failed to resolve ${modLine}`);
      assert.ok(
        !m.modId.startsWith("Unresolved"),
        `Must not fall back to Unresolved for ${modLine}`,
      );
      assert.equal(
        m.displayTier,
        3,
        `145% phys should be T3 on Warmonger Bow, got T${m.displayTier}`,
      );
    }
  });

  it("#34-B2 preserves exact local ES template priority (该装备的能量护盾提高 112%)", () => {
    const robe = [
      "物品类别: 胸甲",
      "稀有度: 稀有",
      "测试长袍",
      "Vile Robe",
      "--------",
      "物品等级: 82",
      "--------",
      "该装备的能量护盾提高 112%",
    ].join("\n");
    const rep = inspectItemText(robe, engine);
    assert.equal(rep.prefixes.length, 1);
    const m = rep.prefixes[0];
    assert.ok(m);
    assert.equal(m.resolved, true);
    assert.match(m.translatedText.toLowerCase(), /energy shield/);
  });

  // =========================================================================
  // #34-B6 (P1): Native tri-realm Map Device Tablet (8) & Sekhema Relic (7)
  // =========================================================================
  it("#34-B6 resolves all 8 Map Device Tablets across INTL, legacy Precursor, TW 碑牌, and CN 石板", () => {
    assert.equal(TABLET_BASE_ENTRIES.length, 8);
    assert.equal(UNIQUE_TABLET_REGISTRY.length, 10);
    const oneUseUniques = UNIQUE_TABLET_REGISTRY.filter((u) => u.usesMax === 1);
    assert.equal(oneUseUniques.length, 4);

    for (const entry of TABLET_BASE_ENTRIES) {
      const enRes = engine.resolveBaseDetailed(entry.canonicalEn);
      const twRes = engine.resolveBaseDetailed(entry.tw);
      const cnRes = engine.resolveBaseDetailed(entry.cn);
      assert.equal(enRes.base.poe2dbSlug, entry.slug);
      assert.equal(twRes.base.poe2dbSlug, entry.slug);
      assert.equal(cnRes.base.poe2dbSlug, entry.slug);
      assert.equal(enRes.base.itemCategory, "tablet");
      assert.equal(getLocalizedBaseName(entry.canonicalEn, "tw"), entry.tw);
      assert.equal(getLocalizedBaseName(entry.canonicalEn, "cn"), entry.cn);
      for (const alias of entry.enAliases) {
        const aliasRes = engine.resolveBaseDetailed(alias);
        assert.equal(aliasRes.base.poe2dbSlug, entry.slug);
      }
    }

    // Specific #34-B6 regression: CN `驱灵仪式石板` -> Ritual Tablet without POE2-UNKNOWN-BASE
    const cnRitualClipboard = [
      "物品类别: 石板",
      "稀有度: 魔法",
      "驱灵仪式石板",
      "--------",
      "剩余使用次数: 10",
      "--------",
      "物品等级: 81",
    ].join("\n");
    const rep = inspectItemText(cnRitualClipboard, engine);
    assert.equal(rep.baseType, "Ritual Tablet");
    assert.equal(rep.baseSlug, "Ritual_Tablet");
    assert.equal(rep.itemCategory, "tablet");
    assert.equal(rep.realmHint, "cn");
    assert.equal(rep.usesRemaining, 10);

    // CN tablet clipboard with WeGame `物 品 类 别: 碑牌` header + Simplified base/mods -> realmHint "cn"
    const cnWeGameRitualTablet = [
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
    const cnTabletRep = inspectItemText(cnWeGameRitualTablet, engine);
    assert.equal(cnTabletRep.baseType, "Ritual Tablet");
    assert.equal(cnTabletRep.itemCategory, "tablet");
    assert.equal(cnTabletRep.realmHint, "cn");

    // CN tablet clipboard with EN base name + Simplified headers/mods -> realmHint "cn"
    const cnEnBaseTablet = cnWeGameRitualTablet.replace("驱灵仪式石板", "Ritual Tablet");
    assert.equal(inspectItemText(cnEnBaseTablet, engine).realmHint, "cn");

    // TW tablet clipboard with Traditional headers + `祭祀碑牌` -> realmHint "tw"
    const twRitualTablet = [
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
    const twTabletRep = inspectItemText(twRitualTablet, engine);
    assert.equal(twTabletRep.baseType, "Ritual Tablet");
    assert.equal(twTabletRep.itemCategory, "tablet");
    assert.equal(twTabletRep.realmHint, "tw");

    // Minimal TW tablet without Traditional-only chars (`祭祀碑牌`) still resolves "tw"
    const minimalTwTablet = ["Item Class: Tablet", "Rarity: Normal", "祭祀碑牌"].join("\n");
    assert.equal(inspectItemText(minimalTwTablet, engine).realmHint, "tw");

    // English tablet resolves "intl"
    const enRitualTablet = [
      "Item Class: Tablet",
      "Rarity: Rare",
      "Ritual Tablet",
      "--------",
      "Item Level: 82",
    ].join("\n");
    assert.equal(inspectItemText(enRitualTablet, engine).realmHint, "intl");
  });

  it("#34-B6 resolves all 7 Sekhema Relics across INTL, TW, and CN + Waystone tiers", () => {
    assert.equal(RELIC_BASE_ENTRIES.length, 7);
    for (const entry of RELIC_BASE_ENTRIES) {
      assert.equal(engine.resolveBase(entry.canonicalEn).poe2dbSlug, entry.slug);
      assert.equal(engine.resolveBase(entry.tw).poe2dbSlug, entry.slug);
      assert.equal(engine.resolveBase(entry.cn).poe2dbSlug, entry.slug);
      assert.equal(engine.resolveBase(entry.canonicalEn).itemCategory, "relic");
    }

    assert.equal(engine.resolveBase("Waystone (Tier 15)").poe2dbSlug, "Waystones_top_tier");
    assert.equal(engine.resolveBase("換界石（階級 15）").poe2dbSlug, "Waystones_top_tier");
    assert.equal(engine.resolveBase("引路石（15 阶）").poe2dbSlug, "Waystones_top_tier");
    assert.equal(engine.resolveBase("Waystone (Tier 8)").poe2dbSlug, "Waystones_mid_tier");
    assert.equal(engine.resolveBase("Waystone (Tier 3)").poe2dbSlug, "Waystones_low_tier");
  });

  // =========================================================================
  // #34-B3 (P2): Deprecated 0.1 Expert / Advanced stale-base structured warning
  // =========================================================================
  it("#34-B3 emits structured STALE_BASE_PREFIX warning on Expert Hexer's Robe (item & base pool)", () => {
    const expertItem = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Brimstone Mantle",
      "Expert Hexer's Robe",
      "--------",
      "Item Level: 80",
      "--------",
      "+92 to maximum Life",
    ].join("\n");

    const rep = inspectItemText(expertItem, engine);
    assert.equal(rep.baseType, "Hexer's Robe");
    assert.ok(rep.staleBaseWarning !== null);
    assert.equal(rep.staleBaseWarning.code, "STALE_BASE_PREFIX");
    assert.equal(rep.staleBaseWarning.deprecatedPrefix, "Expert");
    assert.equal(rep.staleBaseWarning.resolvedBase, "Hexer's Robe");
    assert.ok(rep.warnings.some((w) => w.includes("[stale-base]")));
    assert.ok(rep.structuredWarnings.some((w) => w.code === "STALE_BASE_PREFIX"));

    const poolRep = inspectBasePool("Advanced Warmonger Bow", engine, { ilvl: 82 });
    assert.ok(poolRep.staleBaseWarning !== null);
    assert.equal(poolRep.staleBaseWarning.code, "STALE_BASE_PREFIX");
    assert.equal(poolRep.staleBaseWarning.deprecatedPrefix, "Advanced");
  });

  // =========================================================================
  // #34-B5 (P2): Explicit Tablet & Relic boundary disclosure & R-10 no fabrication
  // =========================================================================
  it("#34-B5 emits explicit boundary disclosure on Tablet & Relic inspect and never fabricates uses", () => {
    const noUsesTablet = [
      "Item Class: Tablet",
      "Rarity: Magic",
      "Breach Tablet",
      "--------",
      "Item Level: 80",
    ].join("\n");

    const rep = inspectItemText(noUsesTablet, engine);
    assert.equal(rep.usesRemaining, null);
    assert.ok(rep.boundaryDisclosure !== null);
    assert.equal(rep.boundaryDisclosure.itemCategory, "tablet");
    assert.equal(rep.boundaryDisclosure.affixPoolSupported, true);
    assert.equal(rep.boundaryDisclosure.chargesModeled, false);
    assert.equal(rep.boundaryDisclosure.reforgeSynthesisModeled, false);
    assert.equal(rep.boundaryDisclosure.undisclosedWeightsR10, true);
    assert.ok(rep.structuredWarnings.some((w) => w.code === "UNMODELED_CHARGES_AND_SYNTHESIS"));

    const relicPool = inspectBasePool("Urn Relic", engine, { ilvl: 80 });
    assert.ok(relicPool.boundaryDisclosure !== null);
    assert.equal(relicPool.boundaryDisclosure.itemCategory, "relic");
    assert.equal(relicPool.boundaryDisclosure.undisclosedWeightsR10, true);
    assert.equal(relicPool.hasMeasuredWeights, false);
  });

  // =========================================================================
  // Multi-item splitting, WeGame spaced headers, PoE1 blocks & 0.5.5 legality
  // =========================================================================
  it("parses WeGame spaced CN headers and splits multi-item clipboard payloads", () => {
    const multi = [
      "物 品 类 别: 法杖",
      "稀 有 度: 稀 有",
      "测试权杖",
      "Attuned Wand",
      "--------",
      "物 品 等 级: 82",
      "--------",
      "+3 to Level of all Spell Skills",
      "--------",
      "Item Class: Rings",
      "Rarity: Rare",
      "Doom Band",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life",
    ].join("\n");

    const chunks = splitClipboardItems(multi);
    assert.equal(chunks.length, 2);
    const docs = parseItemDocuments(multi, engine.store);
    assert.equal(docs.length, 2);
    assert.equal(docs[0]?.rarity, "RARE");
    assert.equal(docs[0]?.ilvl, 82);
    assert.equal(docs[1]?.baseRaw, "Amethyst Ring");

    const r1 = inspectItemText(chunks[0] ?? "", engine);
    assert.equal(r1.baseType, "Attuned Wand");
    // PoE2 1.0 moved +Level of all Spell Skills on Wands from Suffix to Prefix
    assert.equal(r1.prefixes.length, 1);
    assert.equal(r1.prefixes[0]?.resolved, true);
    assert.equal(r1.suffixes.length, 0);
  });

  it("hard-blocks PoE1 bases, unblocks 1.0 Mageblood, flags PoE1 metacrafts & illegal double Crafted mods, and suggests valid bases", () => {
    for (const poe1 of ["Viridian Jewel", "Vaal Regalia", "Progenesis"]) {
      assert.throws(() => engine.resolveBase(poe1), CrossGameError);
    }
    // PoE2 1.0 ships a reworked Mageblood unique belt: never misclassify it as a PoE1 hallucination.
    for (const mb of ["Mageblood", "魔血"]) {
      assert.throws(() => engine.resolveBase(mb), UnknownBaseError, mb);
    }
    // Multi-layer active prefixes (EN Superior/Exceptional, TW 頭部/卓越, CN 精良的/卓越的) resolve cleanly.
    assert.equal(engine.resolveBase("Superior Exceptional Vile Robe").name, "Vile Robe");
    assert.equal(engine.resolveBase("Exceptional Superior Vile Robe").name, "Vile Robe");
    assert.equal(engine.resolveBase("卓越 惡毒長袍").name, "Vile Robe");
    assert.equal(engine.resolveBase("精良的卓越的邪恶束衣").name, "Vile Robe");
    assert.equal(engine.resolveBase("頭部 先祖頭冠").name, "Ancestral Tiara");
    assert.equal(engine.resolveBase("頭部 卓越 先祖頭冠").name, "Ancestral Tiara");
    assert.equal(engine.resolveBase("頭部").poe2dbSlug, "Helmets_int");
    const stackedStale = engine.resolveBaseDetailed("Superior Expert Hexer's Robe");
    assert.equal(stackedStale.base.name, "Hexer's Robe");
    assert.ok(stackedStale.staleBaseWarning !== null);
    const stackedStaleSlug = engine.resolveBaseDetailed("Superior Expert Wands");
    assert.equal(stackedStaleSlug.base.poe2dbSlug, "Wands");
    assert.equal(stackedStaleSlug.staleBaseWarning?.deprecatedPrefix, "Expert");
    // Craft PoE1 base checks delegate to @pob4agents/game-data's CrossGameError (PoE2 1.0+ wording).
    assert.throws(
      () => engine.resolveBase("Vaal Regalia"),
      (err: unknown) =>
        err instanceof CrossGameError &&
        err instanceof AppError &&
        err.code === "POE2-CROSS-GAME-BLOCK" &&
        err.exitCode === 1 &&
        err.ruleId === "CRAFT_POE1_BASE" &&
        err.message.includes("PoE2 1.0+") &&
        err.remediation?.includes("PoE2 1.0+") &&
        err.details?.detectedGame === "poe1",
    );
    // An Object.prototype name is an unknown base, not a PoE1 or special one.
    for (const name of ["constructor", "__proto__", "toString"]) {
      assert.throws(() => engine.resolveBase(name), UnknownBaseError, name);
    }

    assert.throws(
      () => engine.resolveBase("NotARealPoe2Base9999"),
      (err: unknown) => {
        assert.ok(err instanceof UnknownBaseError);
        assert.equal(err.code, "POE2-UNKNOWN-BASE");
        assert.ok(err.suggestions.length > 0);
        return true;
      },
    );

    const poe1Meta = [
      "Item Class: Rings",
      "Rarity: Rare",
      "Old Band",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "Prefixes Cannot Be Changed (crafted)",
      "+105 to maximum Life",
    ].join("\n");
    const repMeta = inspectItemText(poe1Meta, engine);
    assert.equal(repMeta.isLegal055, false);
    assert.ok(repMeta.legalityIssues.some((s) => s.includes("PoE1")));

    const doubleCrafted = [
      "Item Class: Rings",
      "Rarity: Rare",
      "Legacy Double Craft",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life (crafted)",
      "+42% to Fire Resistance (crafted)",
    ].join("\n");
    const repDbl = inspectItemText(doubleCrafted, engine);
    assert.equal(repDbl.craftedModCount, 2);
    assert.deepEqual(repDbl.craftedSlot, { count: 2, max: 1, occupied: true });
    assert.equal(repDbl.isLegal055, false);
    assert.ok(repDbl.legalityIssues.some((s) => s.includes("0.5.0+")));

    const repClean = inspectItemText(
      "Item Class: Rings\nRarity: Rare\nClean Band\nAmethyst Ring\n--------\nItem Level: 82\n--------\n+105 to maximum Life\n",
      engine,
    );
    assert.equal(repClean.craftedModCount, 0);
    assert.deepEqual(repClean.craftedSlot, { count: 0, max: 1, occupied: false });
  });

  it("parses rich markup and catalyst quality headers cleanly", () => {
    const doc = parseItemDocument(
      [
        "Item Class: Rings",
        "Rarity: Rare",
        "Gale Loop",
        "Amethyst Ring",
        "--------",
        "Quality (Fire Modifiers): +20% (augmented)",
        "--------",
        "Item Level: 84",
        "--------",
        "[Maximum|maximum] +112 to maximum Life (fractured)",
      ].join("\n"),
      engine.store,
    );
    assert.equal(doc.quality, 20);
    assert.equal(doc.catalystTag, "fire");
    assert.equal(doc.ilvl, 84);
    assert.equal(doc.rawModLines.length, 1);
  });

  it("parses PoE2 1.0 subdivided shields, swords, daggers, traps, and CN fracture/desecrated tags", () => {
    const classes = [
      "Item Class: Tower Shields",
      "Item Class: Crest Shields",
      "Item Class: Targes",
      "Item Class: Bucklers",
      "Item Class: One Hand Swords",
      "Item Class: Two Hand Swords",
      "Item Class: Daggers",
      "Item Class: Traps",
      "物品类别: 塔盾",
      "物品类别: 纹章盾",
      "物品类别: 圆盾",
      "物品类别: 轻盾",
      "物品類別: 紋章盾",
      "物品類別: 單手劍",
      "物品类别: 匕首",
      "物品类别: 陷阱",
    ];
    for (const clsLine of classes) {
      const clsVal = clsLine.split(/[:：]/)[1]?.trim();
      assert.equal(
        classifyItemCategory("", clsVal),
        "equipment",
        `classifyItemCategory ${clsLine}`,
      );
      const doc = parseItemDocument(
        [clsLine, "Rarity: Rare", "Sample Name", "Sample Base", "--------", "Item Level: 82"].join(
          "\n",
        ),
      );
      assert.equal(doc.itemCategory, "equipment", `Expected equipment for ${clsLine}`);
    }

    // Mirrored 4-mod Rare Ring cannot be fractured even with 4 fracturable mods
    const mirroredRing = [
      "Item Class: Rings",
      "Rarity: Rare",
      "Mirrored Band",
      "Amethyst Ring",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life",
      "+42% to Fire Resistance",
      "+40% to Cold Resistance",
      "+38% to Lightning Resistance",
      "--------",
      "Mirrored",
    ].join("\n");
    const repMirrored = inspectItemText(mirroredRing, engine);
    assert.equal(repMirrored.document.mirrored, true);
    assert.equal(repMirrored.fracturableModCount, 4);
    assert.equal(repMirrored.canFracture, false);

    // 3 normal + 1 Desecrated (CN 1.0 渎灵 tag) -> fracturableModCount=3, canFracture=false + warning
    const ring3PlusDes = [
      "物品类别: 戒指",
      "稀有度: 稀有",
      "测试指环",
      "Amethyst Ring",
      "--------",
      "物品等级: 82",
      "--------",
      "+105 to maximum Life",
      "+42% to Fire Resistance",
      "+40% to Cold Resistance",
      "+38% to Lightning Resistance (渎灵)",
    ].join("\n");
    const repBlocked = inspectItemText(ring3PlusDes, engine);
    assert.equal(repBlocked.desecratedModCount, 1);
    assert.equal(repBlocked.fracturableModCount, 3);
    assert.equal(repBlocked.canFracture, false);
    assert.ok(repBlocked.warnings.some((w) => w.includes("[1.0 破溃宝珠规则]")));

    // 4 normal + 1 Desecrated -> fracturableModCount=4, canFracture=true
    const ring4PlusDes = `${ring3PlusDes}\n+95 to maximum Mana`;
    const repReady = inspectItemText(ring4PlusDes, engine);
    assert.equal(repReady.desecratedModCount, 1);
    assert.equal(repReady.fracturableModCount, 4);
    assert.equal(repReady.canFracture, true);

    // Martial weapon legacy flat local crit triggers 1.0 local crit advisory
    const bowFlatCrit = [
      "Item Class: Bows",
      "Rarity: Rare",
      "Old Bow",
      "Warmonger Bow",
      "--------",
      "Item Level: 82",
      "--------",
      "+3% to Critical Hit Chance",
    ].join("\n");
    const repBow = inspectItemText(bowFlatCrit, engine);
    assert.ok(repBow.warnings.some((w) => w.includes("[1.0 词缀变更]")));

    // Base pool inspection surfaces 1.0 alloy advisories for Celestial Alloy on weapons and Swift Alloy on belts
    const celPool = inspectBasePool("Warmonger Bow", engine, {
      ilvl: 82,
      leverName: "Celestial Alloy",
    });
    assert.ok(celPool.warnings.some((w) => w.includes("天界合金")));

    const swiftPool = inspectBasePool("Heavy Belt", engine, {
      ilvl: 82,
      leverName: "Swift Alloy",
    });
    assert.ok(swiftPool.warnings.some((w) => w.includes("迅捷合金")));

    const breachPool = inspectBasePool("Amethyst Ring", engine, {
      ilvl: 82,
      leverName: "Essence of the Breach",
    });
    assert.ok(breachPool.warnings.some((w) => w.includes("Essence of the Breach")));
  });

  it("emits non-blocking PoE2 1.0 advisories for quality cap > 50%, spell gear prefixes, and Gloves crit swap", () => {
    // On-item quality 50% is within the 1.0 hard cap; 55% emits non-blocking advisory
    const ringAt50 = [
      "Item Class: Rings",
      "Rarity: Rare",
      "Quality Ring",
      "Amethyst Ring",
      "--------",
      "Quality: +50%",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life",
    ].join("\n");
    const rep50 = inspectItemText(ringAt50, engine);
    assert.equal(rep50.quality, 50);
    assert.equal(rep50.isLegal055, true);
    assert.equal(
      rep50.warnings.some((w) => w.includes("[1.0 品质规则]")),
      false,
    );

    const ringAt55 = ringAt50.replace("Quality: +50%", "Quality: +55%");
    const rep55 = inspectItemText(ringAt55, engine);
    assert.equal(rep55.quality, 55);
    assert.equal(rep55.isLegal055, true);
    assert.ok(rep55.warnings.some((w) => w.includes("[1.0 品质规则]") && w.includes("50%")));

    // Wand with +Level of Spell Skills and increased Spell Damage emits both 1.0 spell gear advisories
    const wandText = [
      "Item Class: Wands",
      "Rarity: Rare",
      "Storm Spire",
      "Attuned Wand",
      "--------",
      "Item Level: 82",
      "--------",
      "110% increased Spell Damage",
      "+4 to Level of all Spell Skills",
    ].join("\n");
    const repWand = inspectItemText(wandText, engine);
    assert.ok(
      repWand.warnings.some((w) => w.includes("[1.0 法系词缀变更]") && w.includes("后缀改为前缀")),
    );
    assert.ok(repWand.warnings.some((w) => w.includes("[1.0 法系词缀变更]") && w.includes("more")));

    // Gloves with Critical Damage Bonus emit 1.0 gloves crit swap advisory
    const glovesText = [
      "Item Class: Gloves",
      "Rarity: Rare",
      "Legacy Grip",
      "Sirenscale Gloves",
      "--------",
      "Item Level: 82",
      "--------",
      "+25% to Critical Damage Bonus",
    ].join("\n");
    const repGloves = inspectItemText(glovesText, engine);
    assert.ok(repGloves.warnings.some((w) => w.includes("[1.0 词缀变更]") && w.includes("手套")));

    // 1.0 base rename compatibility: Sword Spear <-> Bladed Spear both resolve to Spears
    assert.equal(engine.resolveBase("Sword Spear").poe2dbSlug, "Spears");
    assert.equal(engine.resolveBase("Bladed Spear").poe2dbSlug, "Spears");
    const bladedSpearText = [
      "Item Class: Spears",
      "Rarity: Rare",
      "Viper Pike",
      "Bladed Spear",
      "--------",
      "Item Level: 82",
      "--------",
      "120% increased Physical Damage",
    ].join("\n");
    const repSpear = inspectItemText(bladedSpearText, engine);
    assert.equal(repSpear.baseType, "Bladed Spear");
    assert.equal(repSpear.baseSlug, "Spears");
    assert.equal(repSpear.itemCategory, "equipment");

    // PoE2 1.0 Twice Corrupted (EN/CN/TW) marks corrupted=true without leaking into rawModLines
    for (const footer of ["Twice Corrupted", "双重腐化", "双重污染", "雙重汙染", "雙重腐化"]) {
      const amuletText = [
        "Rarity: UNIQUE",
        "Choir of the Storm",
        "Jade Amulet",
        "--------",
        "Item Level: 82",
        "--------",
        "+30% to Lightning Resistance",
        "--------",
        footer,
      ].join("\n");
      const doc = parseItemDocument(amuletText);
      assert.equal(doc.corrupted, true, `Expected corrupted=true for '${footer}'`);
      assert.equal(
        doc.rawModLines.some((m) => m.rawLine === footer),
        false,
        `Expected '${footer}' not to leak into rawModLines`,
      );
      assert.deepEqual(
        doc.rawModLines.map((m) => m.rawLine),
        ["+30% to Lightning Resistance"],
      );
    }
  });
});
