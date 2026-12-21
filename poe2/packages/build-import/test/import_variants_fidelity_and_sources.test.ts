// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, xmlToShareCode } from "@pob4agents/core";
import { validateUrl } from "@pob4agents/game-data";
import {
  classifyImportInput,
  isMaxrollPlannerUrl,
  parseShareUrl,
} from "../src/build_import/classify.js";
import { convertD2CorePlanToPob2Xml } from "../src/build_import/d2core/convert.js";
import type {
  D2CoreEngineTables,
  D2CoreGemMeta,
} from "../src/build_import/d2core/engine_tables.js";
import { parseD2CorePassives } from "../src/build_import/d2core/passives.js";
import { resolvePoe2BuildSource } from "../src/build_import/resolver.js";
import {
  detectStalePre10BuildWarnings,
  isExplicitLegacyZeroXTree,
} from "../src/build_import/stale_build_guard.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { buildWeGameNotesText } from "../src/build_import/wegame/skill_notes.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function createTestWeGameTranslator(): WeGameTranslator {
  return new WeGameTranslator({
    validBases: ["Heavy Belt", "Titan Maul"],
    zhToUnique: {
      梅吉诺德的巨力豪带: "Meginord's Girdle",
      妄想症: "Megalomaniac",
    },
    zhToBase: {
      重革腰带: "Heavy Belt",
      强袭巨锤: "Titan Maul",
      坚铁符文: "Iron Rune",
    },
    gems: [
      {
        name: "Leap Slam",
        gemId: "Metadata/Items/Gems/SkillGemLeapSlam",
        skillId: "LeapSlamPlayer",
        variantId: "LeapSlam",
        isSupport: false,
        isItemGranted: false,
        zhCn: "跃击",
      },
      {
        name: "Tempest Flurry",
        gemId: "Metadata/Items/Gems/SkillGemTempestFlurry",
        skillId: "TempestFlurryPlayer",
        variantId: "TempestFlurry",
        isSupport: false,
        isItemGranted: false,
        zhCn: "风暴旋涡",
      },
      {
        name: "Overreach",
        gemId: "Metadata/Items/Gems/SupportGemOverreach",
        skillId: "SupportOverreachPlayer",
        variantId: "Overreach",
        isSupport: true,
        isItemGranted: false,
        zhCn: "过度延伸",
      },
    ],
    zhStatsExact: {
      "生命药剂每秒回复 +(5-10) 生命": "Life Flasks gain 5 to 10 Charges per Second",
      药剂恢复也作用于友军:
        "50% of Life Recovery from Flasks\nis also granted to Allies in your Presence",
      "+50 力量": "+50 to Strength",
    },
    zhStatTemplates: {
      "复合第一行\n复合第二行": "20% increased Damage\n10% increased Attack Speed",
    },
    runes: [{ name: "Iron Rune", zhCn: "坚铁符文" }],
  });
}

function createMinimalD2CoreTables(): D2CoreEngineTables {
  const activeMeta: D2CoreGemMeta = {
    name: "Gemini Surge",
    baseTypeName: "Gemini Surge",
    gemId: "Metadata/Items/Gems/SkillGemGeminiSurge",
    skillId: "GeminiSurgePlayer",
    variantId: "GeminiSurge",
    isSupport: false,
    isItemGranted: true,
  };
  const supportMeta: D2CoreGemMeta = {
    name: "Overreach",
    gemId: "Metadata/Items/Gems/SupportGemOverreach",
    skillId: "SupportOverreachPlayer",
    variantId: "Overreach",
    isSupport: true,
    isItemGranted: false,
  };
  return {
    treeVersion: "1_0",
    baseByMetadata: new Map([
      [
        "Metadata/Items/Weapons/TwoHandWeapons/Crossbows/CrossbowFour",
        { name: "Dyad Crossbow", type: "Crossbow" },
      ],
    ]),
    uniqueNameById: new Map(),
    modTextById: new Map(),
    statDescIndex: { byStat: new Map() },
    specificSkillById: new Map(),
    notableByStringId: new Map(),
    nodeNameByHash: new Map(),
    gemByGameId: new Map([
      ["metadata/items/gems/skillgemgeminisurge", activeMeta],
      ["metadata/items/gems/supportgemoverreach", supportMeta],
    ]),
    gemByTailLower: new Map([
      ["skillgemgeminisurge", activeMeta],
      ["supportgemoverreach", supportMeta],
    ]),
    gemByVariantLower: new Map([
      ["geminisurge", activeMeta],
      ["overreach", supportMeta],
    ]),
    gemByNameLower: new Map([
      ["gemini surge", activeMeta],
      ["overreach", supportMeta],
    ]),
    runeNames: new Set(["Iron Rune"]),
    classSpecs: [],
    questBooleanKeys: [],
    questOptionKeys: [],
    resolveSoulCoreMetadata: () => null,
  };
}

describe("Ascendancy VariantOverride in WeGame and d2core importers", () => {
  it("emits <VariantOverride> and leaves <AttributeOverride> clean for WeGame Master at Arms nodes", () => {
    const translator = createTestWeGameTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 92, class_name: "Master at Arms" },
        talent_tree: {
          tree_version: "1_0",
          hashes: [1001, 30726, 57008],
          skill_overrides: {
            "30726": {
              name: "Slumborn Cunning",
              stats: ["+15 to Dexterity"],
              grantedDexterity: 15,
            },
            "57008": {
              name: "Restraint",
              stats: ["+15 to Strength"],
              grantedStrength: 15,
            },
          },
        },
        equipments: [],
        jewel_data: "[]",
        skills: [],
      },
      { translator, treeVersion: "1_0" },
    );

    assert.ok(res.xml.includes('<VariantOverride nodeId="30726" effectId="52303"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="57008" effectId="60964"/>'));
    assert.ok(res.xml.includes('<AttributeOverride strNodes="" dexNodes="" intNodes=""/>'));
    assert.equal(res.stats.variantOverrides, 2);
  });

  it("maps d2core attributes variant indices to <VariantOverride> and directly attaches item supports", () => {
    const passives = parseD2CorePassives(
      {
        charClass: "strdexfour",
        ascendancy: "duelist1",
        version: 405,
        active: 0,
        variants: [
          {
            history: [100, 30726, 57008],
            attributes: { "100": 0, "30726": 2, "57008": 0 },
          },
        ],
      },
      "strdexfour",
      "duelist1",
    );

    assert.deepEqual(passives.attrNodes, { str: [100], dex: [], int: [] });
    assert.deepEqual(passives.variantOverrides, [
      { nodeId: 30726, effectId: 52303 },
      { nodeId: 57008, effectId: 60964 },
    ]);

    const tables = createMinimalD2CoreTables();
    const converted = convertD2CorePlanToPob2Xml(
      {
        id: "26mc",
        game: "poe2",
        title: "Master at Arms Test",
        owner: "u1",
        ownerNick: "tester",
        season: "0.5.0",
        charClass: "strdexfour",
        ascendancy: "duelist1",
        updatedAt: undefined,
        desc: "",
        description: "",
        video: "",
        videoData: undefined,
        buildGuide: undefined,
        rawPassives: undefined,
        rawSkill: undefined,
        rawGear: undefined,
        commentCount: 0,
        variants: [
          {
            name: "Endgame",
            level: 95,
            passives: {
              charClass: "strdexfour",
              ascendancy: "duelist1",
              version: 405,
              active: 0,
              variants: [
                {
                  history: [100, 30726, 57008],
                  attributes: { "100": 0, "30726": 2, "57008": 0 },
                },
              ],
            },
            gear: {
              schemaVersion: 1,
              active: 0,
              sets: [{ slots: { Weapon: "item1" } }],
              items: {
                item1: {
                  rarity: "Rare",
                  name: "Test Crossbow",
                  base: "Metadata/Items/Weapons/TwoHandWeapons/Crossbows/CrossbowFour",
                  grantedSkill: "Metadata/Items/Gems/SkillGemGeminiSurge",
                  grantedSkillLevel: 19,
                },
              },
            },
            skill: {
              "0_0": {
                key: "Metadata/Items/Gems/SkillGemGeminiSurge",
                name: "Gemini Surge",
                level: 19,
                quality: 0,
                fromItem: true,
              },
              "0_1": {
                key: "Metadata/Items/Gems/SupportGemOverreach",
                name: "Overreach",
                level: 20,
                quality: 0,
              },
            },
          },
        ],
      },
      { tables },
    );

    assert.ok(converted.xml.includes('<VariantOverride nodeId="30726" effectId="52303"/>'));
    assert.ok(converted.xml.includes('<VariantOverride nodeId="57008" effectId="60964"/>'));
    assert.ok(
      converted.xml.includes('<AttributeOverride strNodes="100" dexNodes="" intNodes=""/>'),
    );
    assert.equal(converted.stats.variantOverrides, 2);
    assert.equal(converted.xml.includes("(Supports)"), false);
    const itemSkillBlock =
      /<Skill[^>]*slot="Weapon 1"[^>]*source="Item:1:[^"]*"[^>]*>([\s\S]*?)<\/Skill>/.exec(
        converted.xml,
      )?.[1] ?? "";
    assert.ok(itemSkillBlock.includes('nameSpec="Gemini Surge"'));
    assert.ok(itemSkillBlock.includes('nameSpec="Overreach"'));
  });
});

describe("WeGame line-break collapse, fidelity gate, swap-weapon hint, and import cleanups", () => {
  it("collapses single-mod internal newlines (Meginord's Girdle) while keeping composite mod splits intact", () => {
    const translator = createTestWeGameTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 85, class_name: "Warrior" },
        talent_tree: { hashes: [10] },
        equipments: [
          {
            inventoryId: "Belt",
            frameType: 3,
            name: "梅吉诺德的巨力豪带",
            typeLine: "重革腰带",
            baseType: "重革腰带",
            explicitMods: [
              "生命药剂每秒回复\n+(5-10) 生命",
              "药剂恢复也作用于友军",
              "+50 力量",
              "复合第一行\n复合第二行",
            ],
          },
        ],
        jewel_data: "[]",
        skills: [],
      },
      { translator, treeVersion: "1_0" },
    );

    assert.ok(res.xml.includes("Life Flasks gain 5 to 10 Charges per Second"));
    assert.ok(
      res.xml.includes(
        "50% of Life Recovery from Flasks is also granted to Allies in your Presence",
      ),
    );
    assert.ok(res.xml.includes("+50 to Strength"));
    assert.ok(res.xml.includes("20% increased Damage\n10% increased Attack Speed"));
    assert.equal(res.stats.totalMods, 4);
    assert.equal(res.stats.untranslatedMods, 0);
    assert.equal(res.stats.unresolvedRate, 0);
    assert.equal(res.stats.equippedItemsCount, 1);
  });

  it("emits fidelity metrics, empty-equipment warning for Lv>=40, WS2/WS3 empty-weapon hint, Megalomaniac warning, and prefers primary skill over Lv7 Leap Slam", () => {
    const translator = createTestWeGameTranslator();
    const res = convertWeGameBundleToPob2Xml(
      {
        format: "wegame",
        version: 1,
        role: { level: 88, class_name: "Warrior" },
        talent_tree: {
          hashes: [10, 20, 30],
          specialisations: { set2: [20], set3: [30] },
        },
        equipments: [],
        jewel_data: JSON.stringify([
          {
            socket_id: "0",
            jewel: {
              display_name: "妄想症",
              base_name: "Diamond",
              mod_descriptions: [],
            },
          },
        ]),
        skills: [
          {
            baseType: "跃击",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["7", 0]] }],
            socketedItems: [{ baseType: "过度延伸", support: true }],
          },
          {
            baseType: "风暴旋涡",
            inventoryId: "SkillSlots",
            support: false,
            properties: [{ type: 5, values: [["20", 0]] }],
            socketedItems: [{ baseType: "过度延伸", support: true }],
          },
        ],
      },
      { translator, treeVersion: "1_0", jewelSlots: { 0: 12345 } },
    );

    assert.equal(res.stats.equippedItemsCount, 0);
    assert.ok(res.warnings.some((w) => w.includes("[wegame-empty-equipment]")));
    assert.ok(
      res.warnings.some(
        (w) =>
          w.includes("WS2/WS3") && w.includes("lock a single weapon across multiple weapon sets"),
      ),
    );
    assert.ok(res.warnings.some((w) => w.includes("Megalomaniac") && w.includes("Allocates")));
    // Primary Lv20 Tempest Flurry (group 2) must win over Lv7 Leap Slam (group 1).
    assert.ok(res.xml.includes('mainSocketGroup="2"'));
  });

  it("rejects untranslated WeGame mods under strict mode and suppresses resolved rune warnings in Notes", async () => {
    const translator = createTestWeGameTranslator();
    const payload = JSON.stringify({
      format: "wegame",
      version: 1,
      role: { level: 90, class_name: "Warrior" },
      talent_tree: { hashes: [10] },
      equipments: [
        {
          inventoryId: "Weapon",
          frameType: 2,
          name: "Test Maul",
          typeLine: "强袭巨锤",
          baseType: "强袭巨锤",
          explicitMods: ["无法翻译的神秘词缀 999"],
        },
      ],
      jewel_data: "[]",
      skills: [],
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-strict-"));
    const jsonPath = path.join(tmpDir, "wegame.json");
    try {
      fs.writeFileSync(jsonPath, payload, "utf8");
      const lenient = await resolvePoe2BuildSource(jsonPath);
      assert.equal(lenient.stats.untranslatedMods, 1);
      assert.ok(lenient.warnings.some((w) => w.includes("[wegame-fidelity]")));

      await assert.rejects(
        () => resolvePoe2BuildSource(jsonPath, { strict: true }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.details?.strictFidelity === true,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const notes = buildWeGameNotesText({
      existingNotes:
        "Previous note\n- Untranslated rune preserved: 坚铁符文\n- Untranslated rune preserved: 未知神秘符文",
      warnings: [
        "Untranslated rune preserved: 坚铁符文",
        "Untranslated rune preserved: 未知神秘符文",
      ],
      preservedSkillNotes: [],
      resolvedRunes: new Set(["坚铁符文", "Iron Rune"]),
      translator,
    });
    assert.equal(notes.includes("Untranslated rune preserved: 坚铁符文"), false);
    assert.ok(notes.includes("Untranslated rune preserved: 未知神秘符文"));
  });
});

describe("pob.codes unblocking, Maxroll guidance, and stale pre-1.0 build banner", () => {
  it("classifies pob.codes to api.pob.codes/{id}/raw, allows valid PoE2 XML, and blocks PoE1 XML", async () => {
    assert.doesNotThrow(() => validateUrl("https://pob.codes/test123", { expectedGame: "poe2" }));
    const web = classifyImportInput("https://pob.codes/test123");
    assert.equal(web.kind, "pob_codes");
    assert.equal(web.downloadUrl, "https://api.pob.codes/test123/raw");

    const uri = classifyImportInput("pob2://pobcodes/test123");
    assert.equal(uri.kind, "pob_codes");
    assert.equal(uri.downloadUrl, "https://api.pob.codes/test123/raw");

    const poe2Xml =
      '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" className="Warrior" ascendClassName="Titan"/><Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"/></PathOfBuilding2>';
    const poe1Xml =
      '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding><Build level="90" className="Marauder"/><Tree activeSpec="1"><Spec treeVersion="3_26" nodes="1,2"/></Tree></PathOfBuilding>';

    const resolved = await resolvePoe2BuildSource("https://pob.codes/test123", {
      textFetcher: async (url) => {
        assert.equal(url, "https://api.pob.codes/test123/raw");
        return xmlToShareCode(poe2Xml);
      },
    });
    assert.equal(resolved.sourceKind, "pob_codes_url");
    assert.equal(
      resolved.warnings.some((w) => w.includes("[stale-pre-1.0-build]")),
      false,
    );

    await assert.rejects(
      () =>
        resolvePoe2BuildSource("https://pob.codes/poe1id", {
          textFetcher: async () => xmlToShareCode(poe1Xml),
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK",
    );
  });

  it("guides Maxroll PoE2 planner URLs to Export PoB / .build instead of Cloudflare error", async () => {
    assert.equal(isMaxrollPlannerUrl("https://maxroll.gg/poe2/planner/abc12345"), true);
    assert.equal(isMaxrollPlannerUrl("https://maxroll.gg/poe/planner/abc12345"), false);

    await assert.rejects(
      () => resolvePoe2BuildSource("https://maxroll.gg/poe2/planner/abc12345", { offline: true }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.details?.reason === "maxroll_planner_unsupported" &&
        /export/i.test(err.message) &&
        err.message.includes(".build") &&
        !err.message.toLowerCase().includes("cloudflare"),
    );
  });

  it("emits [stale-pre-1.0-build] banner for legacy 0.x trees and Patch 1.0 removed gems", async () => {
    assert.equal(isExplicitLegacyZeroXTree("0_5"), true);
    assert.equal(isExplicitLegacyZeroXTree("0_1"), true);
    assert.equal(isExplicitLegacyZeroXTree("1_0"), false);

    const legacyXml =
      '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" className="Witch"/><Tree activeSpec="1"><Spec treeVersion="0_5" nodes="1,2"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer"/></Skill></SkillSet></Skills><Items activeItemSet="1"/></PathOfBuilding2>';
    const legacyResolved = await resolvePoe2BuildSource(legacyXml);
    assert.ok(legacyResolved.warnings.some((w) => w.includes("[stale-pre-1.0-build]")));

    const removedGemXml =
      '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" className="Witch"/><Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1,2"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Brutus&apos; Brain" skillId="SupportBrutusBrain"/></Skill></SkillSet></Skills><Items activeItemSet="1"/></PathOfBuilding2>';
    const gemWarns = detectStalePre10BuildWarnings(removedGemXml);
    assert.equal(gemWarns.length, 1);
    assert.ok(gemWarns[0]?.includes("[stale-pre-1.0-build]"));
    assert.ok(gemWarns[0]?.includes("Brutus' Brain"));
  });

  it("rejects unsafe path segments (., .., raw) in pob2:// template URIs and web share URLs", () => {
    const unsafeInputs = [
      "pob2://pobcodes/.",
      "pob2://pobcodes/..",
      "pob2://pobcodes/...",
      "pob2://pobcodes/raw",
      "pob2://pobcodes/RAW",
      "pob2:pobcodes/..",
      "pob2://poe2db/..",
      "pob2://poeninja/raw",
      "pob2://pobbin/..",
      "pob2://maxroll/..",
      "pob2://rentry/raw",
      "https://pobb.in/..",
      "https://maxroll.gg/poe2/pob/..",
    ];
    for (const raw of unsafeInputs) {
      assert.equal(parseShareUrl(raw), null, `parseShareUrl must reject: ${raw}`);
      const classified = classifyImportInput(raw);
      if (raw.startsWith("pob2:")) {
        assert.equal(classified.kind, "unknown", `classifyImportInput must reject: ${raw}`);
      }
    }

    // Valid dot-containing or alphanumeric share IDs remain accepted.
    assert.equal(
      parseShareUrl("pob2://pobcodes/test123")?.downloadUrl,
      "https://api.pob.codes/test123/raw",
    );
    assert.equal(
      parseShareUrl("pob2://poe2db/abc.123")?.downloadUrl,
      "https://poe2db.tw/pob/abc.123/raw",
    );
  });
});
