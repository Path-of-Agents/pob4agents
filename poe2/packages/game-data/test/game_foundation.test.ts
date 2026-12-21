// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AppError, EXIT_CODES, shareCodeToXml } from "@pob4agents/core";
import {
  buildFactCardIndex,
  buildPoe2ClassNameToIdMap,
  checkInput,
  checkPoe1BaseHallucination,
  detectStaleBase,
  detectStaleBaseInItemText,
  expandActiveBasePrefixCandidates,
  findPoe1OnlyBase,
  getValidPoe2ClassNames,
  POE2_BASE_RENAME_PAIRS,
  POE2_FALLBACK_CLASS_NAMES,
  POE2_FORGEMARK_RENAME_PAIRS,
  POE2_RUNE_RENAME_PAIRS,
  parseClassesFromTreeLua,
  parseFactCards,
  parseTreeVersionTuple,
  queryFactCards,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
  resolvePoe2ClassOrAscendancyEn,
  searchPoe2ClassOrAscendancyI18n,
  selectLatestTreeVersion,
  stripActiveBasePrefixes,
  translatePoe2ClassOrAscendancy,
  validateBuildXml,
  validateUrl,
} from "@pob4agents/game-data";
import { compareTreeVersions } from "../src/tree/tree_version.js";

describe("@pob4agents/game-data game foundation (class table, tree versions, class i18n, guardrails, fact cards)", () => {
  it("extracts PoE2 1.0 classes from tree.lua without hardcoded counts", () => {
    const mockTreeLua = `
return {
  classes = {
    [1] = { name = "Witch", integerId = 1, ascendancies = { { name = "Blood Mage" } } },
    [12] = { name = "Shadow", integerId = 12, ascendancies = { { name = "Assassin" } } },
  },
  groups = {
    [1] = { nodes = { 99999 } },
  },
  nodes = {
    [1001] = { skill = 1001, name = "Jewel Socket", isJewelSocket = true },
    [2002] = { skill = 2002, name = "Jewel Socket", isJewelSocket = true },
    [3003] = { skill = 3003, name = "Start", isJewelSocket = true, classStartIndex = 1 },
    [4004] = { skill = 4004, name = "Asc", isJewelSocket = true, isAscendancyStart = true },
    [5005] = { skill = 5005, name = "Notable", isNotable = true },
  },
}
`;
    const classes = parseClassesFromTreeLua(mockTreeLua);
    assert.deepEqual(classes, { 1: "Witch", 12: "Shadow" });
    assert.ok(getValidPoe2ClassNames(mockTreeLua).has("shadow"));
    const byName = buildPoe2ClassNameToIdMap(classes);
    assert.equal(byName.get("witch"), 1);
    assert.equal(byName.get("shadow"), 12);
    assert.equal(byName.get("constructor"), undefined);
    assert.deepEqual(parseTreeVersionTuple("1_0_beta"), [1, 0]);
    assert.deepEqual(parseTreeVersionTuple("0_5"), [0, 5]);
    assert.equal(parseTreeVersionTuple("1_0_bad_extra"), null);
    assert.equal(compareTreeVersions("1_0", "1_0_rc10"), 1);
    assert.equal(compareTreeVersions("1_0_rc10", "1_0_rc2"), 1);
    assert.equal(compareTreeVersions("1_0_rc2", "1_0_rc10"), -1);
    assert.equal(compareTreeVersions("1_0_rc2", "1_0_beta"), 1);
    assert.equal(compareTreeVersions("1_0_rc1", "1_0_beta"), 1);
    assert.equal(compareTreeVersions("1_0_beta", "0_5"), 1);
    assert.equal(compareTreeVersions("0_5", "0_5_pre"), 1);
    assert.equal(compareTreeVersions("1_0_beta", "1_0_beta"), 0);
    assert.equal(
      selectLatestTreeVersion(["0_4", "0_5", "1_0_beta", "1_0_rc2", "1_0_rc10", "invalid"]),
      "1_0_rc10",
    );
    assert.equal(
      selectLatestTreeVersion(["0_4", "0_5", "1_0_beta", "1_0", "1_0_rc10", "1_0_rc2"]),
      "1_0",
    );
    assert.equal(selectLatestTreeVersion(["0_5_pre", "0_5"]), "0_5");
    assert.equal(selectLatestTreeVersion([]), "1_0");
  });

  it("blocks the decoded C15 PoE1 share code at the cross-game gate", () => {
    // Real C15 PoE1 zlib share code from tools/golden-parity/fixtures/workloads/chaos_payloads.json
    const c15Code =
      "eNqzCUgsyfBPcyrNzEnJzEu3swGzFHJSy1JzbJUsTZUUknMSi4v9EnNTbZXCM0uSM5T07Wz00XQBAFgaF_s=";
    const c15Xml = shareCodeToXml(c15Code);
    assert.throws(
      () => validateBuildXml(c15Xml),
      (caught: unknown) => {
        assert.ok(caught instanceof AppError);
        assert.equal(caught.code, "POE2-CROSS-GAME-BLOCK");
        assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
        return true;
      },
    );
  });

  it("enforces cross-game gates, #34-B3 stale-base detection, and pure fact_cards", () => {
    assert.throws(
      () =>
        validateBuildXml(
          '<PathOfBuilding><Build level="90" className="Marauder"/></PathOfBuilding>',
        ),
      (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
    );
    assert.doesNotThrow(() =>
      validateBuildXml(
        '<PathOfBuilding2><Build level="92" className="Duelist"/><Tree><Spec treeVersion="1_0"/></Tree></PathOfBuilding2>',
      ),
    );
    assert.throws(
      () => validateUrl("https://poedb.tw/us/Vaal_Regalia"),
      (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
    );
    for (const poe1Ninja of [
      "https://poe.ninja/poe1/builds/settlers",
      "https://poe.ninja/builds/settlers",
      "https://poe.ninja/zh-tw/poe1/builds/settlers/character/acc/char",
      "https://poe.ninja/profile/acc/settlers/character/char",
      "https://poe.ninja/en/profile/acc",
    ]) {
      assert.throws(
        () => validateUrl(poe1Ninja),
        (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
        `Expected PoE1 ninja block for ${poe1Ninja}`,
      );
    }
    for (const poe2Ninja of [
      "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV",
      "https://poe.ninja/zh-tw/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
      "https://poe2.ninja/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
    ]) {
      assert.doesNotThrow(() => validateUrl(poe2Ninja), poe2Ninja);
      assert.throws(
        () => validateUrl(poe2Ninja, { expectedGame: "poe1" }),
        (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
        `Expected PoE2 ninja rule match under poe1 gate for ${poe2Ninja}`,
      );
    }
    for (const poe2dbUrl of [
      "https://poe2db.tw/pob/AbCd1234Ef",
      "https://poe2db.tw/cn/pob/AbCd1234Ef",
      "https://poe2db.tw/zh-cn/pob/AbCd1234Ef/raw",
    ]) {
      assert.doesNotThrow(() => validateUrl(poe2dbUrl), poe2dbUrl);
      assert.throws(
        () => validateUrl(poe2dbUrl, { expectedGame: "poe1" }),
        (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
        `Expected PoE2DB rule match under poe1 gate for ${poe2dbUrl}`,
      );
    }
    for (const poe1TreeUrl of [
      "https://www.pathofexile.com/passive-skill-tree/3.25.0/AAAABg==",
      "https://pathofexile.com/fullscreen-passive-skill-tree/2.6/AAAABg==",
      "https://www.pathofexile.com/en/passive-skill-tree/3.26/AAAABg==",
      "pathofexile.com/passive-skill-tree/3.25.0/AAAABg==",
    ]) {
      assert.throws(
        () => validateUrl(poe1TreeUrl),
        (caught: unknown) =>
          caught instanceof AppError &&
          caught.code === "POE2-CROSS-GAME-BLOCK" &&
          caught.ruleId === "URL_POE1_PASSIVE_TREE",
        `Expected URL_POE1_PASSIVE_TREE block for ${poe1TreeUrl}`,
      );
    }
    for (const poe2TreeUrl of [
      "https://www.pathofexile.com/passive-skill-tree/AAAABg==",
      "https://www.pathofexile.com/passive-skill-tree/1.0.0/AAAABg==",
      "https://www.pathofexile.com/passive-skill-tree/0.5.0/AAAABg==",
      "https://www.pathofexile2.com/passive-skill-tree/AAAABg==",
      "https://poe2db.tw/cn/passive-skill-tree/AAAABg==",
    ]) {
      assert.doesNotThrow(() => validateUrl(poe2TreeUrl), poe2TreeUrl);
    }
    assert.throws(
      () => checkPoe1BaseHallucination("Vaal Regalia"),
      (caught: unknown) =>
        caught instanceof AppError &&
        caught.code === "POE2-CROSS-GAME-BLOCK" &&
        caught.message.includes("PoE2 1.0+"),
    );
    // Object.prototype names are not table keys.
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      assert.equal(findPoe1OnlyBase(name), null, name);
    }
    assert.equal(findPoe1OnlyBase("瓦爾法衣 加强")?.detail.includes("Vaal Regalia"), true);
    // PoE2 1.0 ships reworked Mageblood; it must not be blocked as a PoE1 hallucination,
    // while genuine PoE1-only uniques/bases remain hard-blocked.
    for (const mb of ["Mageblood", "mageblood", "魔血", "Mageblood, Heavy Belt"]) {
      assert.equal(findPoe1OnlyBase(mb), null, mb);
      assert.doesNotThrow(() => checkPoe1BaseHallucination(mb), mb);
    }
    for (const poe1Only of ["Progenesis", "Stygian Vise", "冥河腰带", "Quicksilver Flask"]) {
      assert.throws(
        () => checkPoe1BaseHallucination(poe1Only),
        (caught: unknown) =>
          caught instanceof AppError &&
          caught.code === "POE2-CROSS-GAME-BLOCK" &&
          caught.ruleId === "CRAFT_POE1_BASE",
        poe1Only,
      );
    }
    // Active EN/TW/CN base prefix stripping (including stacked layers and non-empty guard).
    assert.deepEqual(expandActiveBasePrefixCandidates("Superior Exceptional Vile Robe"), [
      "Superior Exceptional Vile Robe",
      "Exceptional Vile Robe",
      "Vile Robe",
    ]);
    assert.equal(stripActiveBasePrefixes("Exceptional Superior Vile Robe"), "Vile Robe");
    assert.equal(stripActiveBasePrefixes("頭部 卓越 先祖頭冠"), "先祖頭冠");
    assert.equal(stripActiveBasePrefixes("卓越 惡毒長袍"), "惡毒長袍");
    assert.equal(stripActiveBasePrefixes("精良的卓越的邪恶束衣"), "邪恶束衣");
    assert.equal(stripActiveBasePrefixes("頭部"), "頭部");
    assert.deepEqual(expandActiveBasePrefixCandidates("精良的 卓越生命藥劑"), [
      "精良的 卓越生命藥劑",
      "卓越生命藥劑",
      "生命藥劑",
    ]);

    // #34-B3 stale-base detector
    const stale = detectStaleBase("Expert Hexer's Robe");
    assert.ok(stale !== null);
    assert.equal(stale.kind, "stale-base");
    assert.equal(stale.legacyPrefix, "Expert");
    assert.equal(stale.canonicalBase, "Hexer's Robe");
    assert.ok(stale.message.includes("PoE2 1.0+"));
    assert.ok(stale.remediation.includes("PoE2 1.0+"));
    assert.equal(detectStaleBase("Vile Robe"), null);

    const staleFromItem = detectStaleBaseInItemText(
      "Rarity: Rare\nDoom Shell\nAdvanced Attuned Wand\n--------\nItem Level: 82",
    );
    assert.ok(staleFromItem !== null);
    assert.equal(staleFromItem.legacyPrefix, "Advanced");

    // Traps and advisories
    assert.throws(
      () => checkInput("spell suppression", "stat_query"),
      (caught: unknown) => caught instanceof AppError && caught.code === "POE2-CROSS-GAME-BLOCK",
    );
    assert.throws(
      () => checkInput("recombinator", "data_query"),
      (caught: unknown) => caught instanceof AppError && caught.code === "POE2-LEGACY-PATCH-BLOCK",
    );
    const warnings = checkInput("armour", "calc_query");
    assert.ok(warnings.some((w) => w.ruleId === "FF_ARMOUR_BEFORE_RESISTANCE_AND_BLOCK_50"));

    // Pure fact_cards parser & matcher
    const cards = parseFactCards([
      {
        slug: "deflection_0_5_formula",
        title: "Deflection Layer & Reworked Patch 0.5 Formula",
        category: "defence",
        tags: ["deflect", "deflection", "evasion"],
        poe1_or_stale_trap: "Looking for PoE1 Spell Suppression.",
        poe2_live_rule:
          "PoE2 replaces Spell Suppression with Deflection Rating (40% mitigation, 95% cap).",
        formula_expr: "DeflectChancePct <= 95",
        source_ref: "PoB2 Modules/CalcDefence.lua:48",
        patch_verified: "0.5.5",
      },
    ]);
    const idx = buildFactCardIndex(cards);
    const res = queryFactCards(idx, "偏转");
    assert.equal(res.count, 1);
    assert.equal(res.cards[0]?.slug, "deflection_0_5_formula");
  });

  it("parses all SSOT mechanics_facts.json cards", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(here, "../../../..");
    const factsPath = path.join(repoRoot, "assets/data/mechanics_facts.json");
    const factsJson = fs.readFileSync(factsPath, "utf8");
    const allCards = parseFactCards(factsJson);
    assert.ok(allCards.length >= 50, `expected >= 50 SSOT fact cards, got ${allCards.length}`);

    const idx = buildFactCardIndex(allCards);
    const armourRes = queryFactCards(idx, "护甲");
    assert.ok(armourRes.cards.some((c) => c.slug === "armour_formula_and_before_resistances"));

    const runemasteredRes = queryFactCards(idx, "runemastered");
    assert.equal(runemasteredRes.cards[0]?.slug, "crafting_verisium_alloys_and_runeforging_0_5");
    assert.ok(runemasteredRes.cards[0]?.tags.includes("runeforged"));

    const charmCard = allCards.find((c) => c.slug === "charms_replace_utility_flasks");
    assert.ok(charmCard !== undefined);
    assert.ok(charmCard.poe2LiveRule.includes("Mageblood"));
    assert.ok(charmCard.formulaExpr.includes("CharmSlots <= 6"));

    const foxCard = allCards.find(
      (c) => c.slug === "crafting_augment_sockets_overwrite_and_bonded",
    );
    assert.ok(foxCard !== undefined);
    assert.ok(foxCard.formulaExpr.includes("Self != FoxIdol"));

    const classesCard = allCards.find((c) => c.slug === "classes_released_vs_1_0_upcoming");
    assert.ok(classesCard !== undefined);
    assert.ok(classesCard.poe2LiveRule.includes("The Duelist"));
    assert.ok(classesCard.poe2LiveRule.includes("classId=3"));
    assert.ok(classesCard.poe2LiveRule.includes("The Master at Arms"));
    assert.ok(classesCard.poe2LiveRule.includes("The Shadow"));
    assert.ok(classesCard.poe2LiveRule.includes("classId=4"));
    assert.ok(classesCard.poe2LiveRule.includes("The Infiltrator"));
    assert.equal(classesCard.poe2LiveRule.includes("pending TreeData/1_0"), false);
    assert.ok(classesCard.sourceRef.includes("TreeData/1_0/tree.lua"));

    const esCard = allCards.find(
      (c) => c.slug === "energy_shield_chaos_2x_and_bleed_poison_bypass",
    );
    assert.ok(esCard !== undefined);
    assert.ok(esCard.formulaExpr.includes("PoisonDur = 4s"));
    assert.ok(esCard.poe2LiveRule.includes("Necrotic Poison"));
    assert.ok(esCard.poe2LiveRule.includes("Decay"));
    assert.ok(esCard.poe2LiveRule.includes("Volatility"));

    const qualityCard = allCards.find((c) => c.slug === "quality_multiplicative_more");
    assert.ok(qualityCard !== undefined);
    assert.ok(qualityCard.formulaExpr.includes("ItemQualityHardCap = 50%"));

    const igniteCard = allCards.find((c) => c.slug === "ignite_flammability_system");
    assert.ok(igniteCard !== undefined);
    assert.ok(igniteCard.formulaExpr.includes("Duration = 5s"));

    const resCard = allCards.find((c) => c.slug === "resistances_cap_and_overcap_buffer");
    assert.ok(resCard !== undefined);
    assert.ok(resCard.formulaExpr.includes("Exposure = -30%"));

    const blockCard = allCards.find((c) => c.slug === "passive_block_cap_50_and_active_block");
    assert.ok(blockCard !== undefined);
    assert.ok(blockCard.poe2LiveRule.includes("Targes"));

    const fluxCard = allCards.find(
      (c) => c.slug === "crafting_verisium_alloys_and_runeforging_0_5",
    );
    assert.ok(fluxCard !== undefined);
    assert.ok(fluxCard.poe2LiveRule.includes("Chilling Flux"));

    const cullCard = allCards.find((c) => c.slug === "culling_strike_rarity_thresholds");
    assert.ok(cullCard !== undefined);
    assert.ok(cullCard.poe2LiveRule.includes("Opening Blows"));

    const tierCard = allCards.find((c) => c.slug === "crafting_tier_numbering_t1_is_best");
    assert.ok(tierCard !== undefined);
    assert.ok(tierCard.formulaExpr.includes("Focus +1 Spell"));
    assert.ok(tierCard.formulaExpr.includes("CasterDmgPrefix = MORE"));
    assert.ok(tierCard.poe2LiveRule.includes("Staves up to +4 all Spell"));
    assert.ok(tierCard.poe2LiveRule.includes("Sunsplinter"));

    const stunCard = allCards.find((c) => c.slug === "light_stun_vs_heavy_stun_mechanics");
    assert.ok(stunCard !== undefined);
    assert.ok(stunCard.poe2LiveRule.includes("Dance with Death keystone has been removed"));
    assert.ok(stunCard.poe2LiveRule.includes("Withering Disintegration"));
    assert.equal(stunCard.poe2LiveRule.includes("Danced with Death"), false);

    const jewelCard = allCards.find((c) => c.slug === "crafting_liquid_emotions_jewel_crafting");
    assert.ok(jewelCard !== undefined);
    assert.ok(jewelCard.formulaExpr.includes("JewelSockets_1_0 = 63"));
  });

  it("supports complete 10-class / 27-ascendancy tri-realm i18n with foldHan and zero 0.5.5 regression", () => {
    const all = searchPoe2ClassOrAscendancyI18n("");
    const classes = all.filter((e) => e.kind === "class");
    const ascendancies = all.filter((e) => e.kind === "ascendancy");
    assert.equal(classes.length, 10);
    assert.equal(ascendancies.length, 27);

    // 0.5.5 existing entries remain intact
    assert.equal(translatePoe2ClassOrAscendancy("Witch", "cn"), "女巫");
    assert.equal(translatePoe2ClassOrAscendancy("Sorceress", "tw"), "女術者");
    assert.equal(translatePoe2ClassOrAscendancy("Gemling Legionnaire", "cn"), "古灵使徒");
    assert.equal(translatePoe2ClassOrAscendancy("Smith of Kitava", "tw"), "奇塔弗工匠");

    // 1.0 new classes & ascendancies (EN, CN, TW, and official "The ..." aliases)
    assert.equal(translatePoe2ClassOrAscendancy("Duelist", "cn"), "决斗者");
    assert.equal(translatePoe2ClassOrAscendancy("Duelist", "tw"), "決鬥者");
    assert.equal(translatePoe2ClassOrAscendancy("The Duelist", "cn"), "决斗者");
    assert.equal(translatePoe2ClassOrAscendancy("Shadow", "cn"), "暗影");
    assert.equal(translatePoe2ClassOrAscendancy("The Shadow", "tw"), "暗影");
    assert.equal(translatePoe2ClassOrAscendancy("Knight", "cn"), "骑士");
    assert.equal(translatePoe2ClassOrAscendancy("The Knight", "tw"), "騎士");
    assert.equal(translatePoe2ClassOrAscendancy("Master at Arms", "cn"), "武器大师");
    assert.equal(translatePoe2ClassOrAscendancy("The Master at Arms", "tw"), "武器大師");
    assert.equal(translatePoe2ClassOrAscendancy("Assassin", "cn"), "刺客");
    assert.equal(translatePoe2ClassOrAscendancy("The Assassin", "tw"), "刺客");
    assert.equal(translatePoe2ClassOrAscendancy("Infiltrator", "cn"), "潜行者");
    assert.equal(translatePoe2ClassOrAscendancy("The Infiltrator", "tw"), "潛行者");

    // Bidirectional search with Traditional/Simplified foldHan and community aliases
    assert.ok(searchPoe2ClassOrAscendancyI18n("決鬥者").some((e) => e.en === "Duelist"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("决斗").some((e) => e.en === "Duelist"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("暗影刺客").some((e) => e.en === "Shadow"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("武器大師").some((e) => e.en === "Master at Arms"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("万兵之主").some((e) => e.en === "Master at Arms"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("潛行者").some((e) => e.en === "Infiltrator"));
    assert.ok(searchPoe2ClassOrAscendancyI18n("The Knight").some((e) => e.en === "Knight"));

    // Offline fallback class table aligns with GGG 1.0.0 (10 classes including Duelist=3, Shadow=4)
    assert.equal(Object.keys(POE2_FALLBACK_CLASS_NAMES).length, 10);
    assert.equal(POE2_FALLBACK_CLASS_NAMES[3], "Duelist");
    assert.equal(POE2_FALLBACK_CLASS_NAMES[4], "Shadow");
  });

  it("resolves localized PoE2 1.0 class names with untranslated engine fallback and TW safety", () => {
    // Unified locale resolution (null for unspecified/English, cn/tw for Chinese tags)
    for (const enTag of [undefined, null, "", "   ", "en", "en-US", "en_GB", "english"]) {
      assert.equal(resolvePoe2ClassLocale(enTag), null, String(enTag));
    }
    for (const cnTag of [
      "zh",
      "zh-CN",
      "zh_cn",
      "zh-rCN",
      "zh-Hans",
      "zh-Hans-CN",
      "cn",
      "chs",
      "simplified",
    ]) {
      assert.equal(resolvePoe2ClassLocale(cnTag), "cn", cnTag);
    }
    for (const twTag of [
      "zh-TW",
      "zh_tw",
      "zh-HK",
      "zh-rTW",
      "zh-Hant",
      "zh-Hant-TW",
      "zh_Hant",
      "tw",
      "cht",
      "traditional",
    ]) {
      assert.equal(resolvePoe2ClassLocale(twTag), "tw", twTag);
    }

    // Empty / None boundaries
    assert.equal(resolveLocalizedPoe2ClassName(undefined), undefined);
    assert.equal(resolveLocalizedPoe2ClassName(null, "女巫"), undefined);
    assert.equal(resolveLocalizedPoe2ClassName("   ", ""), undefined);
    assert.equal(resolveLocalizedPoe2ClassName("None", "None", "cn"), undefined);
    assert.equal(resolveLocalizedPoe2ClassName("none", "none", "tw"), undefined);

    // Engine echoes raw English OR official "The ..." EN alias
    assert.equal(
      resolveLocalizedPoe2ClassName("Master at Arms", "Master at Arms", "cn"),
      "武器大师",
    );
    assert.equal(
      resolveLocalizedPoe2ClassName("Master at Arms", "master at arms", "tw"),
      "武器大師",
    );
    assert.equal(
      resolveLocalizedPoe2ClassName("The Master at Arms", "Master at Arms", "cn"),
      "武器大师",
    );
    assert.equal(
      resolveLocalizedPoe2ClassName("Master at Arms", "The Master at Arms", "cn"),
      "武器大师",
    );
    assert.equal(resolveLocalizedPoe2ClassName("The Duelist", "Duelist", "tw"), "決鬥者");
    assert.equal(resolveLocalizedPoe2ClassName("Duelist", "The Duelist", "tw"), "決鬥者");
    assert.equal(resolveLocalizedPoe2ClassName("Knight", "Knight", "cn"), "骑士");
    assert.equal(resolveLocalizedPoe2ClassName("Knight", "Knight", "tw"), "騎士");
    assert.equal(resolveLocalizedPoe2ClassName("Assassin", "Assassin", "cn"), "刺客");
    assert.equal(resolveLocalizedPoe2ClassName("Assassin", "Assassin", "tw"), "刺客");
    assert.equal(resolveLocalizedPoe2ClassName("Infiltrator", "Infiltrator", "cn"), "潜行者");
    assert.equal(resolveLocalizedPoe2ClassName("Infiltrator", "Infiltrator", "tw"), "潛行者");

    // Blank engine string falls back to bundled dictionary
    assert.equal(resolveLocalizedPoe2ClassName("Duelist", "", "cn"), "决斗者");
    assert.equal(resolveLocalizedPoe2ClassName("Duelist", "  ", "tw"), "決鬥者");

    // Valid engine localization preserved in CN and TW (CN fills missing only, never rewrites TW literals)
    assert.equal(resolveLocalizedPoe2ClassName("Shadow", "暗影刺客", "cn"), "暗影刺客");
    assert.equal(resolveLocalizedPoe2ClassName("Infernalist", "引擎译名", "cn"), "引擎译名");
    assert.equal(resolveLocalizedPoe2ClassName("Infernalist", "獄火師", "cn"), "獄火師");
    assert.equal(resolveLocalizedPoe2ClassName("Infernalist", "獄火師", "tw"), "獄火師");
    assert.equal(
      resolveLocalizedPoe2ClassName("Infernalist", "引擎繁中譯名", "tw"),
      "引擎繁中譯名",
    );

    // TW locale never leaks Simplified Chinese OR CN aliases when TW form differs
    assert.equal(resolveLocalizedPoe2ClassName("Master at Arms", "武器大师", "tw"), "武器大師");
    assert.equal(resolveLocalizedPoe2ClassName("Master at Arms", "万兵之主", "tw"), "武器大師");
    assert.equal(resolveLocalizedPoe2ClassName("Master at Arms", "萬兵之主", "tw"), "武器大師");
    assert.equal(resolveLocalizedPoe2ClassName("Duelist", "决斗者", "tw"), "決鬥者");
    assert.equal(resolveLocalizedPoe2ClassName("Shadow", "暗影刺客", "tw"), "暗影");
    assert.equal(resolveLocalizedPoe2ClassName("Infernalist", "驱炎使", "tw"), "獄火師");
    assert.equal(resolveLocalizedPoe2ClassName("Infernalist", "狱火师", "tw"), "獄火師");
    assert.equal(
      resolveLocalizedPoe2ClassName("Smith of Kitava", "奇塔弗铁匠", "tw"),
      "奇塔弗工匠",
    );
    assert.equal(
      resolveLocalizedPoe2ClassName("Acolyte of Chayula", "夏乌拉侍僧", "tw"),
      "夏烏拉侍僧",
    );
    assert.equal(resolveLocalizedPoe2ClassName("Witch", "女巫", "tw"), "女巫");

    // Unknown class falls back to trimmed English and stays prototype-safe
    assert.equal(resolveLocalizedPoe2ClassName("FutureClass", "", "cn"), "FutureClass");
    assert.equal(resolveLocalizedPoe2ClassName("FutureClass", "FutureClass", "tw"), "FutureClass");
    assert.equal(resolveLocalizedPoe2ClassName("FutureClass", "未来职业", "cn"), "未来职业");
    assert.equal(resolveLocalizedPoe2ClassName("toString", "toString", "cn"), "toString");
  });

  it("reverse-resolves all 10 classes and 27 ascendancies across EN/CN/TW/aliases and resists prototype keys", () => {
    const all = searchPoe2ClassOrAscendancyI18n("");
    for (const entry of all) {
      assert.equal(resolvePoe2ClassOrAscendancyEn(entry.en), entry.en, entry.en);
      assert.equal(resolvePoe2ClassOrAscendancyEn(entry.en.toUpperCase()), entry.en, entry.en);
      assert.equal(resolvePoe2ClassOrAscendancyEn(entry.cn), entry.en, entry.cn);
      assert.equal(resolvePoe2ClassOrAscendancyEn(entry.tw), entry.en, entry.tw);
      for (const alias of entry.aliases) {
        assert.equal(resolvePoe2ClassOrAscendancyEn(alias), entry.en, alias);
      }
    }

    // Specific 1.0 community & cross-realm aliases (including Traditional foldHan)
    assert.equal(resolvePoe2ClassOrAscendancyEn("武器大师"), "Master at Arms");
    assert.equal(resolvePoe2ClassOrAscendancyEn("武器大師"), "Master at Arms");
    assert.equal(resolvePoe2ClassOrAscendancyEn("万兵之主"), "Master at Arms");
    assert.equal(resolvePoe2ClassOrAscendancyEn("萬兵之主"), "Master at Arms");
    assert.equal(resolvePoe2ClassOrAscendancyEn("The Master at Arms"), "Master at Arms");
    assert.equal(resolvePoe2ClassOrAscendancyEn("决斗"), "Duelist");
    assert.equal(resolvePoe2ClassOrAscendancyEn("決鬥"), "Duelist");
    assert.equal(resolvePoe2ClassOrAscendancyEn("驱炎使"), "Infernalist");
    assert.equal(resolvePoe2ClassOrAscendancyEn("狱火师"), "Infernalist");
    assert.equal(resolvePoe2ClassOrAscendancyEn("古灵使徒"), "Gemling Legionnaire");
    assert.equal(resolvePoe2ClassOrAscendancyEn("潜行者"), "Infiltrator");
    assert.equal(resolvePoe2ClassOrAscendancyEn("潛行者"), "Infiltrator");

    // Prototype-chain defense & blank inputs
    for (const bad of ["", "   ", "toString", "constructor", "__proto__", "valueOf", "NotAClass"]) {
      assert.equal(resolvePoe2ClassOrAscendancyEn(bad), undefined, bad);
    }
  });

  it("exposes PoE2 1.0 / 1.0.1 official rename tables including the 3 Crimson -> Sanguar Forgemark renames", () => {
    assert.deepEqual(POE2_BASE_RENAME_PAIRS, [["Sword Spear", "Bladed Spear"]]);
    assert.deepEqual(POE2_RUNE_RENAME_PAIRS, [["Rune of Acrobatics", "Rune of Liberation"]]);
    assert.deepEqual(POE2_FORGEMARK_RENAME_PAIRS, [
      ["Crimson Copper", "Sanguar Resin"],
      ["Crimson Leather", "Sanguar Thread"],
      ["Crimson Silver", "Sanguar Oil"],
    ]);
    const seen = new Set<string>();
    for (const [legacy, current] of POE2_FORGEMARK_RENAME_PAIRS) {
      assert.ok(legacy.length > 0 && current.length > 0 && legacy !== current);
      assert.equal(seen.has(legacy.toLowerCase()), false);
      assert.equal(seen.has(current.toLowerCase()), false);
      seen.add(legacy.toLowerCase());
      seen.add(current.toLowerCase());
    }
  });
});
