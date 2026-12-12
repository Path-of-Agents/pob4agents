// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  buildAppraiseReport,
  buildShoppingList,
  createNetHttpClient,
  decodeTrade2Shortlink,
  extractCleanUniqueName,
  extractXmlImportSummaryAndStats,
  fetchPoeNinjaUniquePrices,
  formatFoxIdolUnsimulatedWarning,
  groundQuery,
  parsePoeNinjaUniqueOverviewPayload,
  parseUniquesLuaText,
  partitionItemBondedLines,
  queryGameData,
  resolvePoe2BuildSource,
  scanNonShamanBondedInXml,
  shouldBypassProxy,
  stripConsumablesFromItemRaw,
} from "@pob4agents/importers";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("PoE2 7-Fix Suite (P1-1 Fox Idol, P1-2 Trade, P1-3 Import Summary, P2-6 Proxy/Ninja, P2-7 Data/Translate)", () => {
  it("P1-1: preserves Body Armour Idol Bonded under Fox Idol while flagging non-Idol Runes and other slots", () => {
    const baFoxAndIdolOnly = [
      "Rarity: RARE",
      "Brimstone Shell",
      "Expert Hexer's Robe",
      "Sockets: S S",
      "Rune: Fox Idol",
      "Rune: Panther Idol",
      "Implicits: 4",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}+10% of Armour also applies to Chaos Damage",
      "{rune}Bonded: +8% to Chaos Resistance",
      "+95 to maximum Life",
    ].join("\n");

    const partOnly = partitionItemBondedLines("Body Armour", baFoxAndIdolOnly);
    assert.equal(partOnly.hasFoxIdolOnBodyArmour, true);
    assert.equal(partOnly.localIdolBondedLines.length, 2);
    assert.equal(partOnly.inactiveBondedLines.length, 0);
    assert.ok(partOnly.cleanedWithoutInactive.includes("Bonded: +5% to Quality of all Skills"));

    const baMixedWithRune = [
      "Rarity: RARE",
      "Brimstone Shell",
      "Expert Hexer's Robe",
      "Sockets: S S S",
      "Rune: Fox Idol",
      "Rune: Panther Idol",
      "Rune: Legacy of Foxshade",
      "Implicits: 6",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}+10% of Armour also applies to Chaos Damage",
      "{rune}Bonded: +8% to Chaos Resistance",
      "{rune}10% increased Movement Speed when on Full Life",
      "{rune}Bonded: 20% increased Evasion Rating",
    ].join("\n");

    const partMixed = partitionItemBondedLines("Body Armour", baMixedWithRune);
    assert.equal(partMixed.hasFoxIdolOnBodyArmour, true);
    assert.equal(partMixed.localIdolBondedLines.length, 2);
    assert.deepEqual(partMixed.inactiveBondedLines, ["{rune}Bonded: 20% increased Evasion Rating"]);

    // Raw paste without Rune: header but with Fox Idol enabler line MUST NOT strip Idol Bonded lines
    const baRawNoRuneHeader = [
      "Rarity: RARE",
      "Raw Chest",
      "Expert Hexer's Robe",
      "Implicits: 2",
      "Idols socketed in this item gain the benefits of their Bonded modifiers",
      "Bonded: +5% to Quality of all Skills",
    ].join("\n");
    const partRaw = partitionItemBondedLines("Body Armour", baRawNoRuneHeader);
    assert.equal(partRaw.hasFoxIdolOnBodyArmour, true);
    assert.equal(partRaw.inactiveBondedLines.length, 0);
    assert.equal(partRaw.localIdolBondedLines.length, 1);

    // Other slot (Weapon 1 with Idol of Thruldana) remains inactive on non-Shaman
    const xml = `<PathOfBuilding2>
      <Build level="92" className="Warrior" ascendClassName="Smith of Kitava" />
      <Items activeItemSet="1">
        <Item id="1">${baFoxAndIdolOnly}</Item>
        <Item id="2">Rarity: UNIQUE
Hoghunt
Runemastered Felled Greatclub
Sockets: S
Rune: Idol of Thruldana
Implicits: 2
{rune}25% reduced Poison Duration
{rune}Bonded: Gain 13% of Physical Damage as extra Chaos Damage</Item>
        <ItemSet id="1">
          <Slot name="Body Armour" itemId="1"/>
          <Slot name="Weapon 1" itemId="2"/>
        </ItemSet>
      </Items>
    </PathOfBuilding2>`;

    const scan = scanNonShamanBondedInXml(xml, "Smith of Kitava");
    assert.ok(scan.warnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]")));
    assert.ok(scan.warnings.some((w) => w.includes("[PoB2未模拟]")));
    assert.equal(scan.affectedItems.length, 1);
    assert.equal(scan.affectedItems[0]?.slot, "Weapon 1");

    // Grounding knowledge card includes Fox Idol Body Armour exception
    const grounded = groundQuery("fox idol bonded");
    assert.ok(
      grounded.cards.some((c) => c.slug === "crafting_augment_sockets_overwrite_and_bonded"),
    );
    assert.ok(
      grounded.cards.some(
        (c) => c.poe2LiveRule.includes("Fox Idol") && c.poe2LiveRule.includes("Body Armour"),
      ),
    );
  });

  it("excludes Fox Idol self Bonded on Body Armour when excludeFoxIdolSelfBonded 1.0 gate is enabled", () => {
    const opts10 = { excludeFoxIdolSelfBonded: true } as const;

    // 1. Body Armour with ONLY Fox Idol: Fox Idol's own Bonded line moves to inactiveBondedLines
    const baFoxOnly = [
      "Rarity: RARE",
      "Brimstone Shell",
      "Expert Hexer's Robe",
      "Sockets: S",
      "Rune: Fox Idol",
      "Implicits: 2",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "+95 to maximum Life",
    ].join("\n");
    const partFoxOnly = partitionItemBondedLines("Body Armour", baFoxOnly, opts10);
    assert.equal(partFoxOnly.hasFoxIdolOnBodyArmour, true);
    assert.deepEqual(partFoxOnly.localIdolBondedLines, []);
    assert.deepEqual(partFoxOnly.inactiveBondedLines, [
      "{rune}Bonded: +5% to Quality of all Skills",
    ]);
    assert.equal(
      formatFoxIdolUnsimulatedWarning(
        "Smith of Kitava",
        partFoxOnly.localIdolBondedLines.length,
        partFoxOnly.idolRunes,
        opts10,
      ),
      "",
    );
    // Default 0.5.5 formatting behavior remains unchanged when options are omitted
    assert.match(
      formatFoxIdolUnsimulatedWarning("Smith of Kitava", 1, ["Fox Idol"]),
      /\[fox-idol-bonded-unsimulated\].*all Idols socketed in Body Armour/,
    );

    // 2. Body Armour with Fox Idol + Panther Idol + Carved Majesty: other Idols stay active, Fox self excluded
    const baFoxAndOtherIdols = [
      "Rarity: RARE",
      "Brimstone Shell",
      "Expert Hexer's Robe",
      "Sockets: S S S",
      "Rune: Fox Idol",
      "Rune: Panther Idol",
      "Rune: Carved Majesty",
      "Implicits: 6",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}+10% of Armour also applies to Chaos Damage",
      "{rune}Bonded: +8% to Chaos Resistance",
      "{rune}10% increased Mana Regeneration Rate",
      "{rune}Bonded: 5% increased Spirit",
      "+95 to maximum Life",
    ].join("\n");
    const partOther = partitionItemBondedLines("Body Armour", baFoxAndOtherIdols, opts10);
    assert.deepEqual(partOther.localIdolBondedLines, [
      "{rune}Bonded: +8% to Chaos Resistance",
      "{rune}Bonded: 5% increased Spirit",
    ]);
    assert.deepEqual(partOther.inactiveBondedLines, ["{rune}Bonded: +5% to Quality of all Skills"]);
    assert.match(
      formatFoxIdolUnsimulatedWarning(
        "Smith of Kitava",
        partOther.localIdolBondedLines.length,
        partOther.idolRunes,
        opts10,
      ),
      /excluding Fox Idol's own Bonded modifier.*2 line\(s\)/,
    );

    // 3. Body Armour with Fox Idol + non-Idol Rune: both Fox self and non-Idol Rune stay inactive
    const baFoxAndRune = [
      "Rarity: RARE",
      "Brimstone Shell",
      "Expert Hexer's Robe",
      "Sockets: S S",
      "Rune: Fox Idol",
      "Rune: Legacy of Foxshade",
      "Implicits: 4",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}10% increased Movement Speed when on Full Life",
      "{rune}Bonded: 20% increased Evasion Rating",
    ].join("\n");
    const partMixed = partitionItemBondedLines("Body Armour", baFoxAndRune, opts10);
    assert.deepEqual(partMixed.localIdolBondedLines, []);
    assert.deepEqual(partMixed.inactiveBondedLines, [
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}Bonded: 20% increased Evasion Rating",
    ]);

    // 4. Raw paste without Rune: headers: Fox Idol self excluded, other Idol Bonded preserved
    const baRaw = [
      "Rarity: RARE",
      "Raw Chest",
      "Expert Hexer's Robe",
      "Implicits: 3",
      "Idols socketed in this item gain the benefits of their Bonded modifiers",
      "Bonded: +5% to Quality of all Skills",
      "Bonded: +8% to Chaos Resistance",
    ].join("\n");
    const partRaw = partitionItemBondedLines("Body Armour", baRaw, opts10);
    assert.deepEqual(partRaw.localIdolBondedLines, ["Bonded: +8% to Chaos Resistance"]);
    assert.deepEqual(partRaw.inactiveBondedLines, ["Bonded: +5% to Quality of all Skills"]);

    // 4b. Auto-detects 1.0 "Other Idols" wording in EN, CN (其他雕像/其他魔偶), and TW (其他魔偶/其他雕像) without explicit option
    for (const enablerLine of [
      "Other Idols socketed in this item gain the benefits of their Bonded modifiers",
      "镶嵌在该物品上的其他雕像获得其绑定词缀",
      "镶嵌在该物品上的其他魔偶获得其自身的命定词缀",
      "鑲嵌在此物品中的其他魔偶獲得其命定詞綴",
      "鑲嵌在此物品中的其他雕像獲得其自身的綁定詞綴",
    ]) {
      const raw10 = [
        "Rarity: RARE",
        "Localized 1.0 Chest",
        "Expert Hexer's Robe",
        "Implicits: 3",
        enablerLine,
        "Bonded: +5% to Quality of all Skills",
        "Bonded: +8% to Chaos Resistance",
      ].join("\n");
      const part10 = partitionItemBondedLines("Body Armour", raw10);
      assert.equal(part10.hasFoxIdolOnBodyArmour, true, enablerLine);
      assert.deepEqual(
        part10.localIdolBondedLines,
        ["Bonded: +8% to Chaos Resistance"],
        enablerLine,
      );
      assert.deepEqual(
        part10.inactiveBondedLines,
        ["Bonded: +5% to Quality of all Skills"],
        enablerLine,
      );
    }

    // Legacy 0.5.5 CN/TW wording (without 其他) keeps Fox Idol's own Bonded line active by default
    for (const legacyLine of [
      "镶嵌在该物品上的雕像获得其绑定词缀",
      "鑲嵌在此物品中的魔偶獲得其命定詞綴",
    ]) {
      const raw055 = [
        "Rarity: RARE",
        "Legacy 0.5.5 Chest",
        "Expert Hexer's Robe",
        "Implicits: 2",
        legacyLine,
        "Bonded: +5% to Quality of all Skills",
      ].join("\n");
      const part055 = partitionItemBondedLines("Body Armour", raw055);
      assert.equal(part055.hasFoxIdolOnBodyArmour, true, legacyLine);
      assert.deepEqual(
        part055.localIdolBondedLines,
        ["Bonded: +5% to Quality of all Skills"],
        legacyLine,
      );
      assert.deepEqual(part055.inactiveBondedLines, [], legacyLine);
    }

    // 5. Two Fox Idols in Body Armour with no other Idols: both self Bonded lines are inactive under 1.0 gate,
    //    while 0.5.5 default (options omitted) keeps both active.
    const baDoubleFox = [
      "Rarity: RARE",
      "Twin Fox Chest",
      "Expert Hexer's Robe",
      "Sockets: S S",
      "Rune: Fox Idol",
      "Rune: Fox Idol",
      "Implicits: 4",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
      "{rune}Idols socketed in this item gain the benefits of their Bonded modifiers",
      "{rune}Bonded: +5% to Quality of all Skills",
    ].join("\n");
    const partDouble10 = partitionItemBondedLines("Body Armour", baDoubleFox, opts10);
    assert.deepEqual(partDouble10.localIdolBondedLines, []);
    assert.equal(partDouble10.inactiveBondedLines.length, 2);
    assert.equal(
      formatFoxIdolUnsimulatedWarning(
        "Smith of Kitava",
        partDouble10.localIdolBondedLines.length,
        partDouble10.idolRunes,
        opts10,
      ),
      "",
    );
    const partDouble055 = partitionItemBondedLines("Body Armour", baDoubleFox);
    assert.equal(partDouble055.localIdolBondedLines.length, 2);
    assert.equal(partDouble055.inactiveBondedLines.length, 0);
  });

  it("P1-2: extracts clean unique title, strips consumables with quality/anoint/runes, and parses poe.ninja L0 unique prices", async () => {
    assert.equal(
      extractCleanUniqueName({
        name: "Hoghunt, Runemastered Felled Greatclub",
        baseType: "Runemastered Felled Greatclub",
        rarity: "Unique",
      }),
      "Hoghunt",
    );
    assert.equal(
      extractCleanUniqueName({
        name: "Hoghunt, Runemastered Felled Greatclub",
        title: "Hoghunt",
        baseType: "Runemastered Felled Greatclub",
        rarity: "Unique",
      }),
      "Hoghunt",
    );

    const shopping = buildShoppingList({
      realm: "intl",
      league: "Runes of Aldur",
      gradients: {},
      buildContext: {},
      priceBook: {
        league: "Runes of Aldur",
        divineRateEx: 500,
        chaosRateEx: 10,
        pricesByKey: {
          exalted_orb: 1,
          artificers_orb: 0.5,
          blacksmiths_whetstone: 0.5,
          distilled_ire: 2,
          distilled_greed: 4,
          fox_idol: 35,
        },
        quotesByKey: {},
        sourceSummary: "ggg_cx_api",
        stale: false,
        hoursAggregated: [1_700_000_000],
        warnings: [],
      },
      instillRecipes: new Map([["pure power", ["Distilled Ire", "Ire", "Greed"]]]),
      items: [
        {
          slot: "Weapon 1",
          name: "Hoghunt, Runemastered Felled Greatclub",
          baseType: "Runemastered Felled Greatclub",
          rarity: "Unique",
          rawText: [
            "Rarity: UNIQUE",
            "Hoghunt",
            "Runemastered Felled Greatclub",
            "Quality: +20%",
            "Sockets: S S",
            "Rune: Fox Idol",
            "{rune}Bonded: +5% to Quality of all Skills",
            "Physical Damage: 120-220",
          ].join("\n"),
        },
        {
          slot: "Amulet",
          name: "Fury of the King, Gold Amulet",
          baseType: "Gold Amulet",
          rarity: "Unique",
          rawText: [
            "Rarity: UNIQUE",
            "Fury of the King",
            "Gold Amulet",
            "{enchant}Allocates Pure Power",
          ].join("\n"),
        },
      ],
    });

    assert.equal(shopping.searchApiCalls, 0);
    const w1 = shopping.items.find((i) => i.slot === "Weapon 1");
    assert.ok(w1 !== undefined);
    assert.equal(w1.name, "Hoghunt");
    assert.equal(w1.queryPayload.query.name, "Hoghunt");
    assert.equal(w1.queryPayload.query.type, "Runemastered Felled Greatclub");
    const decoded = decodeTrade2Shortlink(w1.tradeUrl);
    assert.equal(decoded.query.name, "Hoghunt");
    assert.equal(decoded.query.type, "Runemastered Felled Greatclub");
    assert.equal(decoded.query.status.option, "securable");
    assert.deepEqual(w1.strippedRunes, ["Fox Idol"]);
    assert.ok(shopping.consumables.some((c) => c.name === "Distilled Ire" && c.quantity === 2));
    assert.ok(!shopping.consumables.some((c) => c.name.includes("Distilled Distilled")));
  });

  it("P1-2b: parses poe.ninja L0 unique prices, populates appraise totals/notes, and extracts quality currency", async () => {
    // Verify poe.ninja unique overview parser + loopback disk cache (0 searchApiCalls)
    const parsedMap = parsePoeNinjaUniqueOverviewPayload({
      core: { primary: "divine", rates: { exalted: 500, chaos: 8 } },
      lines: [
        {
          name: "Hoghunt",
          baseType: "Runemastered Felled Greatclub",
          primaryValue: 0.04,
          listingCount: 40,
          corrupted: false,
        },
        {
          name: "Hoghunt",
          baseType: "Felled Greatclub",
          primaryValue: 0.002,
          listingCount: 5000,
          corrupted: false,
        },
      ],
    });
    assert.equal(parsedMap.get("hoghunt|runemastered felled greatclub"), 20);
    assert.equal(parsedMap.get("hoghunt|felled greatclub"), 1);

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          core: { primary: "divine", rates: { exalted: 500 } },
          lines: [
            {
              name: "Hoghunt",
              baseType: "Runemastered Felled Greatclub",
              primaryValue: 0.04,
              listingCount: 40,
              corrupted: false,
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    const tmp = makeTempDir("pob2-ninja-uniq-");
    try {
      const prices = await fetchPoeNinjaUniquePrices({
        league: "Runes of Aldur",
        categories: ["UniqueWeapons"],
        baseUrl: `http://127.0.0.1:${addr.port}/overview`,
        client: createNetHttpClient({ cacheDir: tmp }),
      });
      assert.equal(prices.get("hoghunt|runemastered felled greatclub"), 20);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const appraise = buildAppraiseReport({
      realm: "intl",
      league: "Runes of Aldur",
      gradients: {},
      buildContext: {},
      priceBook: {
        league: "Runes of Aldur",
        divineRateEx: 500,
        chaosRateEx: 10,
        pricesByKey: {
          exalted_orb: 1,
          artificers_orb: 0.5,
          blacksmiths_whetstone: 0.5,
          fox_idol: 35,
        },
        quotesByKey: {},
        sourceSummary: "ggg_cx_api",
        stale: false,
        hoursAggregated: [1_700_000_000],
        warnings: [],
      },
      items: [
        {
          slot: "Weapon 1",
          name: "Hoghunt, Runemastered Felled Greatclub",
          baseType: "Runemastered Felled Greatclub",
          rarity: "Unique",
          cachedPriceEx: 20,
          cachedPriceSource: "poe_ninja_l0",
          rawText:
            "Rarity: UNIQUE\nHoghunt\nRunemastered Felled Greatclub\nQuality: +20%\nSockets: S S\nRune: Fox Idol\nPhysical Damage: 120-220",
        },
        {
          slot: "Amulet",
          name: "Fury of the King",
          baseType: "Gold Amulet",
          rarity: "Unique",
          rawText: "Rarity: UNIQUE\nFury of the King\nGold Amulet",
        },
      ],
    });
    assert.equal(appraise.searchApiCalls, 0);
    assert.ok(appraise.consumablesTotalEx > 0);
    assert.equal(appraise.uniquesKnownTotalEx, 20);
    assert.equal(appraise.pricedUniqueSlots.length, 1);
    assert.equal(appraise.unpricedUniqueSlots.length, 1);
    assert.ok(appraise.uniquePricingNote.includes("GGG CDN CX"));

    const strippedCheck = stripConsumablesFromItemRaw(
      "Rarity: RARE\nTest\nExpert Plate\nQuality: +20%\nSockets: S-S\nArmour: 400",
      { slot: "Body Armour" },
    );
    assert.equal(strippedCheck.artificerSocketCount, 2);
    assert.equal(strippedCheck.qualityCurrencyKind, "armourers_scrap");
    assert.equal(strippedCheck.qualityCurrencyCount, 20);
  });

  it("P1-3: extracts compact XML import summary and PlayerStat entries", () => {
    const xml = `<PathOfBuilding2>
      <Build level="95" className="Warrior" ascendClassName="Smith of Kitava" mainSocketGroup="2">
        <PlayerStat stat="CombinedDPS" value="185420.5"/>
        <PlayerStat stat="Life" value="3420"/>
        <PlayerStat stat="Spirit" value="189"/>
      </Build>
      <Tree activeSpec="1"><Spec treeVersion="0_5" classId="6" nodes="101,102,103,104"/></Tree>
      <Skills activeSkillSet="1"><SkillSet id="1">
        <Skill enabled="true" label="Auras"><Gem enabled="true" nameSpec="Herald of Ash"/></Skill>
        <Skill enabled="true"><Gem enabled="true" nameSpec="Rolling Slam"/></Skill>
      </SkillSet></Skills>
      <Items activeItemSet="1">
        <Item id="1">Rarity: RARE\nChest\nExpert Plate</Item>
        <ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>
      </Items>
    </PathOfBuilding2>`;

    const out = extractXmlImportSummaryAndStats(xml);
    assert.equal(out.summary.level, 95);
    assert.equal(out.summary.className, "Warrior");
    assert.equal(out.summary.ascendClassName, "Smith of Kitava");
    assert.equal(out.summary.classNameZh, "战士");
    assert.equal(out.summary.ascendClassNameZh, "奇塔弗匠师");
    assert.equal(out.summary.mainSocketGroup, 2);
    assert.equal(out.summary.mainSkillLabel, "Rolling Slam");
    assert.equal(out.summary.allocatedNodesCount, 4);
    assert.equal(out.summary.equippedItemsCount, 1);
    assert.equal(out.summary.skillGroupsCount, 2);
    assert.equal(out.statsSource, "xml_player_stat");
    assert.equal(out.stats.CombinedDPS, 185420.5);
    assert.equal(out.stats.Life, 3420);
  });

  it("P2-6: honors NO_PROXY bypass rules, rejects poe.ninja overview pages with 0 network calls, and guides on 404 character lookups", async () => {
    assert.equal(
      shouldBypassProxy("https://example.com/a", { NO_PROXY: "example.com,foo.bar" }),
      true,
    );
    assert.equal(
      shouldBypassProxy("https://sub.example.com/a", { NO_PROXY: ".example.com" }),
      true,
    );
    assert.equal(
      shouldBypassProxy("https://poe.ninja/poe2", { NO_PROXY: "localhost,127.0.0.1" }),
      false,
    );

    await assert.rejects(
      () => resolvePoe2BuildSource("https://poe.ninja/poe2/builds/forbiddenrites"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.details?.reason === "poe_ninja_overview_page_unsupported" &&
        err.message.includes("poe.ninja/poe2/pob/") &&
        err.message.includes("pobb.in") &&
        err.message.includes("--clipboard"),
    );

    const server = http.createServer((req, res) => {
      if ((req.url ?? "").startsWith("/api/data/snapshot-versions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              url: "forbiddenrites",
              name: "Forbidden Rites",
              snapshotName: "forbidden-rites",
              overviewType: 0,
            },
          ]),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    try {
      await assert.rejects(
        () =>
          resolvePoe2BuildSource(
            "https://poe.ninja/poe2/builds/forbiddenrites/character/Keiriel-1675/WallOfFleshV?timemachine=week-1",
            {
              poeNinjaBaseUrl: `http://127.0.0.1:${addr.port}`,
              allowLoopbackForTest: true,
            },
          ),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.reason === "poe_ninja_character_not_indexed" &&
          err.message.includes("Copy PoB Code") &&
          err.message.includes("pob2 load --clipboard") &&
          err.message.includes("poe.ninja/poe2/pob/") &&
          err.message.includes("pobb.in"),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("P2-7: translates PoE2 classes & ascendancies bidirectionally and parses Unique implicits/mods", () => {
    const cnRes = queryGameData("translate", "Smith of Kitava", { realm: "cn" });
    assert.ok(cnRes.count >= 1);
    assert.equal(cnRes.missingTranslations.length, 0);
    assert.equal(cnRes.items[0]?.kind, "ascendancy");
    assert.equal(cnRes.items[0]?.cn, "奇塔弗匠师");
    assert.equal(cnRes.items[0]?.targetRealmValue, "奇塔弗匠师");

    const revRes = queryGameData("translate", "奇塔弗匠师", { realm: "intl" });
    assert.ok(revRes.count >= 1);
    assert.equal(revRes.items[0]?.en, "Smith of Kitava");

    const parsedUniques = parseUniquesLuaText(
      `return { [[
Fury of the King
Gold Amulet
Implicits: 1
15% increased Rarity of Items found
+30 to Strength
Attacks deal 20 to 40 added Fire Damage
]] }`,
      "amulet",
    );
    assert.equal(parsedUniques.length, 1);
    assert.deepEqual(parsedUniques[0]?.implicits, ["15% increased Rarity of Items found"]);
    assert.equal(parsedUniques[0]?.mods.length, 3);
  });
});
