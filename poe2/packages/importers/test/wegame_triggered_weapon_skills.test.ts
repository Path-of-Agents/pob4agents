// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { queryGameData } from "../src/game_data/data_query.js";
import { queryGemsData } from "../src/game_data/data_query_gems.js";
import {
  buildEngineOnlyTriggeredCatalogGems,
  collectEngineOnlyTriggeredActiveSkills,
  enrichCatalogGemsFromEngineLua,
} from "../src/game_data/engine_triggered_skills.js";
import {
  parseGemsLuaText,
  parseSkillQualityStatsLuaText,
} from "../src/game_data/gem_quality_parser.js";
import { GameDataStore } from "../src/game_data/store.js";

const SYNTHETIC_GEMS_LUA = `
return {
\t["Metadata/Items/Gems/SkillGemCraterSupport"] = {
\t\tname = "Crater",
\t\tgameId = "Metadata/Items/Gem/SupportGemCrater",
\t\tvariantId = "CraterSupport",
\t\tgrantedEffectId = "SupportCraterPlayer",
\t\tadditionalGrantedEffectId1 = "TriggeredCraterPlayer",
\t\ttags = { support = true, grants_active_skill = true, fire = true, melee = true },
\t\tgemType = "Support",
\t\tTier = 2,
\t\tnaturalMaxLevel = 1,
\t},
\t["Metadata/Items/Gems/SkillGemMoltenShower"] = {
\t\tname = "Molten Shower",
\t\tgameId = "Metadata/Items/Gems/SkillGemMoltenShower",
\t\tvariantId = "MoltenShower",
\t\tgrantedEffectId = "TriggeredMoltenShowerPlayer",
\t\ttags = { grants_active_skill = true, fire = true },
\t\tgemType = "Skill",
\t\tTier = 0,
\t\tnaturalMaxLevel = 20,
\t},
\t["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {
\t\tname = "Elemental Penetration",
\t\tgameId = "Metadata/Items/Gem/SupportGemElementalPenetration",
\t\tvariantId = "ElementalPenetrationSupport",
\t\tgrantedEffectId = "SupportElementalPenetrationPlayer",
\t\ttags = { support = true },
\t\tgemType = "Support",
\t\tTier = 2,
\t\tnaturalMaxLevel = 1,
\t},
}
`;

const SYNTHETIC_OTHER_LUA = `
local skills = ...
skills["SupportCraterPlayer"] = {
\tname = "Crater",
\tdescription = "Supports Melee Attacks that leap into the air.",
\tsupport = true,
\tlevels = { [1] = { levelRequirement = 0 } },
}
skills["TriggeredCraterPlayer"] = {
\tname = "Crater",
\thidden = true,
\tdescription = "Creates multiple Fissures when landing with Supported Skill.",
\tskillTypes = { [SkillType.SkillGrantedBySupport] = true, [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true },
\tlevels = { [1] = { levelRequirement = 0 }, [2] = { levelRequirement = 3 } },
}
skills["TriggeredCraterFromEnduranceChargePlayer"] = {
\tname = "Crater",
\thidden = true,
\tdescription = "Spends an Endurance Charge to create multiple Fissures when you Slam.",
\tskillTypes = { [SkillType.Area] = true, [SkillType.Fire] = true, [SkillType.Triggerable] = true, [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true, [SkillType.Attack] = true, [SkillType.Melee] = true },
\tcastTime = 0,
\tqualityStats = {},
\taltQualityStats = {},
\tlevels = {
\t\t[1] = { baseMultiplier = 0.35, levelRequirement = 0 },
\t\t[18] = { baseMultiplier = 0.99, levelRequirement = 78 },
\t},
}
skills["TriggeredAcceleratedGrowthOnDrenchPlayer"] = {
\tname = "Accelerated Growth",
\thidden = true,
\tdescription = "Spawn a verdant flower that grows and explodes.",
\tskillTypes = { [SkillType.Spell] = true, [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true, [SkillType.Area] = true },
\tcastTime = 0,
\tqualityStats = {},
\taltQualityStats = {},
\tlevels = {
\t\t[1] = { critChance = 10, levelRequirement = 0 },
\t\t[18] = { critChance = 10, levelRequirement = 78 },
\t},
}
skills["TriggeredMoltenShowerPlayer"] = {
\tname = "Molten Shower",
\tbaseTypeName = "Molten Shower",
\tfromItem = true,
\tdescription = "Triggered fire projectiles.",
\tskillTypes = { [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true },
\tlevels = { [1] = { levelRequirement = 0 }, [18] = { levelRequirement = 78 } },
}
`;

function createSyntheticEngineDir(): { readonly dir: string; readonly cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-crater-engine-"));
  const dataDir = path.join(dir, "PoE2", "Data");
  const skillsDir = path.join(dataDir, "Skills");
  const cnDir = path.join(dir, "Data", "poe2", "zh-rCN");
  const twDir = path.join(dir, "Data", "poe2", "zh-rTW");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(cnDir, { recursive: true });
  fs.mkdirSync(twDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "Gems.lua"), SYNTHETIC_GEMS_LUA, "utf8");
  fs.writeFileSync(path.join(skillsDir, "other.lua"), SYNTHETIC_OTHER_LUA, "utf8");
  fs.writeFileSync(
    path.join(cnDir, "gems.json"),
    JSON.stringify({
      entries: {
        Crater: "陨坑",
        "Accelerated Growth": "迅猛绽放",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(twDir, "gems.json"),
    JSON.stringify({
      entries: {
        Crater: "隕石坑",
        "Accelerated Growth": "飛速生長",
      },
    }),
    "utf8",
  );
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe("Engine-only Conqueror triggered weapon skills (Crater)", () => {
  it("extracts engine-only Triggered*Player active skills without colliding with support-granted subskills", () => {
    const luaGems = parseGemsLuaText(SYNTHETIC_GEMS_LUA);
    const luaSkills = parseSkillQualityStatsLuaText(SYNTHETIC_OTHER_LUA);

    const activeOnly = collectEngineOnlyTriggeredActiveSkills(
      luaGems,
      luaSkills,
      new Set(),
      new Set(),
    );
    assert.deepEqual(
      activeOnly.map((s) => s.skillId),
      ["TriggeredCraterFromEnduranceChargePlayer", "TriggeredAcceleratedGrowthOnDrenchPlayer"],
    );

    const synthesized = buildEngineOnlyTriggeredCatalogGems(
      [
        {
          name: "Crater",
          isSupport: true,
          skillId: "SupportCraterPlayer",
          zhCn: "陨坑",
          zhTw: "隕石坑",
        },
      ],
      luaGems,
      luaSkills,
    );
    const crater = synthesized.find(
      (g) => g.skillId === "TriggeredCraterFromEnduranceChargePlayer",
    );
    assert.ok(crater !== undefined);
    assert.equal(crater.isSupport, false);
    assert.equal(crater.gemId, "");
    assert.equal(crater.isItemGranted, true);
    assert.equal(crater.zhCn, "陨坑");
    assert.equal(crater.zhTw, "隕石坑");
  });

  it("imports Conqueror weapon Crater skill group with supports and omits gemId/Grants Skill to avoid ModParser support collision", () => {
    const eng = createSyntheticEngineDir();
    try {
      const store = new GameDataStore({ engineDir: eng.dir });
      const translator = createWeGameTranslatorFromStore(store, eng.dir);

      const bundle = {
        format: "wegame",
        version: 1,
        role: { level: 94, class_name: "万兵之主" },
        equipments: [
          {
            inventoryId: "Weapon",
            frameType: 2,
            name: "测试大锤",
            baseType: "Ironwood Greathammer",
            ilvl: 83,
            grantedSkills: [
              {
                name: "获得技能",
                values: [["等级 18 陨坑", 25]],
              },
            ],
            explicitMods: [
              {
                description: "Spend an Endurance Charge if able when you Slam to Trigger Crater",
                flags: { fractured: true },
              },
            ],
          },
        ],
        talent_tree: {
          hashes: [],
          specialisations: {},
          skill_overrides: {},
          quest_stats: [],
          tree_version: "1_0",
        },
        jewel_data: "",
        skills: [
          {
            baseType: "陨坑",
            typeLine: "陨坑",
            support: false,
            inventoryId: null,
            properties: [{ name: "等级", type: 5, values: [["18", 0]] }],
            socketedItems: [
              {
                baseType: "元素穿透",
                typeLine: "元素穿透",
                support: true,
                properties: [],
              },
              {
                baseType: "元素集中",
                typeLine: "元素集中",
                support: true,
                properties: [],
              },
            ],
          },
        ],
      };

      const res = convertWeGameBundleToPob2Xml(bundle, {
        translator,
        treeVersion: "1_0",
      });

      assert.equal(
        res.warnings.some((w) => w.includes("Unknown gem (active): 陨坑")),
        false,
        `unexpected warning: ${res.warnings.join("; ")}`,
      );
      assert.equal(
        res.xml.includes("Unrecognized skill group preserved: 陨坑"),
        false,
        "Crater must not fall back to Notes",
      );
      assert.equal(
        res.xml.includes("Grants Skill: Level 18 Crater"),
        false,
        "engine-only Crater must not emit Grants Skill implicit that PoB2 resolves to SupportCraterPlayer",
      );
      assert.ok(
        res.xml.includes('label="Crater (Weapon 1)">'),
        "expected self-contained Crater skill group without source/slot attributes",
      );
      assert.ok(
        res.xml.includes(
          '<Gem count="1" skillId="TriggeredCraterFromEnduranceChargePlayer" nameSpec="Crater" level="18"',
        ),
        "expected skillId-only Gem without empty gemId attribute",
      );
      assert.ok(res.xml.includes('skillId="SupportElementalPenetrationPlayer"'));
      assert.ok(res.xml.includes('skillId="SupportElementalFocusPlayer"'));
    } finally {
      eng.cleanup();
    }
  });

  it("surfaces both Crater support and Conqueror item-triggered Crater active skill in queryGemsData", () => {
    const eng = createSyntheticEngineDir();
    try {
      const store = new GameDataStore({ engineDir: eng.dir });
      const enRes = queryGemsData(store, "crater", "crater", 10);
      assert.ok(
        enRes.items.some(
          (item) => item.skillId === "SupportCraterPlayer" && item.isSupport === true,
        ),
      );
      const activeCrater = enRes.items.find(
        (item) =>
          item.skillId === "TriggeredCraterFromEnduranceChargePlayer" && item.isSupport === false,
      );
      assert.ok(activeCrater !== undefined, "expected TriggeredCraterFromEnduranceChargePlayer");
      assert.equal(activeCrater.gemType, "Item-Granted");
      assert.equal(activeCrater.zhCn, "陨坑");
      assert.equal(activeCrater.zhTw, "隕石坑");

      const zhRes = queryGemsData(store, "陨坑", "陨坑", 10);
      assert.ok(
        zhRes.items.some((item) => item.skillId === "TriggeredCraterFromEnduranceChargePlayer"),
      );
    } finally {
      eng.cleanup();
    }
  });

  it("maps WeGame 1.0 item-granted '谱写镇魂曲' <-> 'Compose Requiem' (CrossbowRequiemAmmoPlayer) in import, data gem, and data translate", () => {
    const requiemBundle = {
      format: "wegame",
      version: 1,
      role: { level: 92, class_name: "战术家" },
      equipments: [
        {
          inventoryId: "Weapon",
          frameType: 3,
          name: "测试弩",
          baseType: "Dyad Crossbow",
          ilvl: 82,
          grantedSkills: [
            {
              name: "获得技能",
              values: [["等级 20 谱写镇魂曲", 25]],
            },
          ],
        },
      ],
      talent_tree: {
        hashes: [],
        specialisations: {},
        skill_overrides: {},
        quest_stats: [],
        tree_version: "1_0",
      },
      jewel_data: "",
      skills: [
        {
          baseType: "谱写镇魂曲",
          typeLine: "谱写镇魂曲",
          support: false,
          inventoryId: null,
          properties: [{ name: "等级", type: 5, values: [["20", 0]] }],
          socketedItems: [
            {
              baseType: "元素穿透",
              typeLine: "元素穿透",
              support: true,
              properties: [],
            },
          ],
        },
      ],
    };

    // 1. Offline (no engineDir / no PobTools-zh files) still maps 谱写镇魂曲 cleanly
    const offlineStore = new GameDataStore();
    const offlineTranslator = createWeGameTranslatorFromStore(offlineStore, undefined, {});
    const offlineImport = convertWeGameBundleToPob2Xml(requiemBundle, {
      translator: offlineTranslator,
      treeVersion: "1_0",
    });
    assert.equal(
      offlineImport.warnings.some((w) => w.includes("Unknown gem (active): 谱写镇魂曲")),
      false,
      `unexpected warning: ${offlineImport.warnings.join("; ")}`,
    );
    assert.ok(offlineImport.xml.includes("Grants Skill: Level 20 Compose Requiem"));
    assert.ok(offlineImport.xml.includes('skillId="CrossbowRequiemAmmoPlayer"'));

    const offlineGemZh = queryGameData("gem", "谱写镇魂曲", { store: offlineStore, limit: 10 });
    assert.ok(
      offlineGemZh.items.some(
        (item) =>
          item.skillId === "CrossbowRequiemAmmoPlayer" && item.baseTypeName === "Compose Requiem",
      ),
    );
    const offlineGemEn = queryGameData("gem", "Compose Requiem", {
      store: offlineStore,
      limit: 10,
    });
    assert.ok(offlineGemEn.items.some((item) => item.skillId === "CrossbowRequiemAmmoPlayer"));

    const trZhToEn = queryGameData("translate", "谱写镇魂曲", {
      store: offlineStore,
      realm: "intl",
      limit: 10,
    });
    assert.equal(trZhToEn.missingTranslations.length, 0);
    assert.ok(
      trZhToEn.items.some(
        (item) =>
          item.domain === "gem" && item.en === "Compose Requiem" && item.cn === "谱写镇魂曲",
      ),
    );
    const trEnToCn = queryGameData("translate", "Compose Requiem", {
      store: offlineStore,
      realm: "cn",
      limit: 10,
    });
    assert.ok(
      trEnToCn.items.some(
        (item) =>
          item.domain === "gem" &&
          item.en === "Compose Requiem" &&
          item.targetRealmValue === "谱写镇魂曲",
      ),
    );
  });

  it("prioritizes live gems.json overlays over offline fallbacks, preserves same-Han-origin baseTypeNameZhTw, and discovers nested PoE2 locale dirs", () => {
    const eng = createSyntheticEngineDir();
    try {
      const skillsPath = path.join(eng.dir, "PoE2", "Data", "Skills", "act_str.lua");
      fs.writeFileSync(
        skillsPath,
        [
          "local skills = ...",
          'skills["CrossbowRequiemAmmoPlayer"] = {',
          '\tname = "Compose Requiem",',
          '\tbaseTypeName = "Compose Requiem",',
          "\tfromItem = true,",
          "\tlevels = { [1] = { levelRequirement = 0 }, [20] = { levelRequirement = 90 } },",
          "}",
          'skills["SyntheticSameOriginPlayer"] = {',
          '\tname = "Meteor Drop",',
          '\tbaseTypeName = "Meteor Drop",',
          "\tfromItem = true,",
          "\tlevels = { [1] = { levelRequirement = 0 } },",
          "}",
        ].join("\n"),
        "utf8",
      );
      const cnPath = path.join(eng.dir, "Data", "poe2", "zh-rCN", "gems.json");
      fs.writeFileSync(
        cnPath,
        JSON.stringify({
          entries: {
            "Compose Requiem": "合成镇魂曲覆写",
            Requiem: "镇魂曲",
            "Meteor Drop": "陨星坠落",
          },
        }),
        "utf8",
      );
      const twPath = path.join(eng.dir, "Data", "poe2", "zh-rTW", "gems.json");
      fs.writeFileSync(
        twPath,
        JSON.stringify({
          entries: {
            "Compose Requiem": "合成安魂之奏覆寫",
            Requiem: "安魂曲",
            "Meteor Drop": "隕星墜落",
          },
        }),
        "utf8",
      );
      const engStore = new GameDataStore({ engineDir: eng.dir });
      const engTranslator = createWeGameTranslatorFromStore(engStore, eng.dir);
      const engCnRes = engTranslator.translateGem("合成镇魂曲覆写", false, {
        preferItemGranted: true,
      });
      assert.equal(engCnRes.warning, null);
      assert.equal(engCnRes.candidate?.skillId, "CrossbowRequiemAmmoPlayer");
      assert.equal(engCnRes.candidate?.baseTypeName, "Compose Requiem");

      const engTwRes = engTranslator.translateGem("合成安魂之奏覆寫", false, {
        preferItemGranted: true,
      });
      assert.equal(engTwRes.warning, null);
      assert.equal(engTwRes.candidate?.skillId, "CrossbowRequiemAmmoPlayer");

      // Same-Han-origin CN/TW pair ("陨星坠落" vs "隕星墜落") must preserve baseTypeNameZhTw
      const luaSrc = engStore.getGemLuaSource();
      const enriched = enrichCatalogGemsFromEngineLua(
        [
          {
            name: "Star Fall",
            isSupport: false,
            gemId: "Metadata/Items/Gems/SkillGemStarFall",
            skillId: "SyntheticSameOriginPlayer",
            variantId: "StarFall",
            isItemGranted: true,
            zhCn: "星落",
            zhTw: "星辰墜落",
          },
        ],
        luaSrc.gems,
        luaSrc.skills,
        { engineDir: eng.dir },
      );
      const sameOrigin = enriched.find((g) => g.skillId === "SyntheticSameOriginPlayer");
      assert.ok(sameOrigin !== undefined);
      assert.equal(sameOrigin.baseTypeName, "Meteor Drop");
      assert.equal(sameOrigin.baseTypeNameZhCn, "陨星坠落");
      assert.equal(sameOrigin.baseTypeNameZhTw, "隕星墜落");

      // Nested <engineDir>/PoE2/Data/poe2/zh-r{CN,TW} layout is also discovered when root Data/poe2 is absent
      fs.rmSync(path.join(eng.dir, "Data", "poe2"), { recursive: true, force: true });
      const nestedCnDir = path.join(eng.dir, "PoE2", "Data", "poe2", "zh-rCN");
      fs.mkdirSync(nestedCnDir, { recursive: true });
      fs.writeFileSync(
        path.join(nestedCnDir, "gems.json"),
        JSON.stringify({ entries: { "Meteor Drop": "嵌套路径陨星" } }),
        "utf8",
      );
      const nestedEnriched = enrichCatalogGemsFromEngineLua(
        [
          {
            name: "Star Fall",
            isSupport: false,
            gemId: "Metadata/Items/Gems/SkillGemStarFall",
            skillId: "SyntheticSameOriginPlayer",
            variantId: "StarFall",
            isItemGranted: true,
            zhCn: "星落",
            zhTw: "星辰墜落",
          },
        ],
        luaSrc.gems,
        luaSrc.skills,
        { engineDir: eng.dir },
      );
      const nestedGem = nestedEnriched.find((g) => g.skillId === "SyntheticSameOriginPlayer");
      assert.equal(nestedGem?.baseTypeNameZhCn, "嵌套路径陨星");
      assert.equal(nestedGem?.baseTypeNameZhTw, undefined);

      // queryGameData("translate") must not leak base gem zhTw when baseTypeNameZhTw is missing
      const tmpDataDir = path.join(eng.dir, "synth-data");
      fs.mkdirSync(tmpDataDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpDataDir, "wegame_runes_gems.json.gz"),
        zlib.gzipSync(
          JSON.stringify({
            version: "1.0.0",
            bases: [],
            runes: [],
            gems: [
              [
                "Star Fall",
                0,
                "Metadata/Items/Gems/SkillGemStarFall",
                "SyntheticSameOriginPlayer",
                "StarFall",
                1,
                "星落",
                "星辰墜落",
              ],
            ],
          }),
        ),
      );
      const synthStore = new GameDataStore({ dataDir: tmpDataDir, engineDir: eng.dir });
      const synthTr = queryGameData("translate", "Meteor Drop", {
        store: synthStore,
        realm: "tw",
        limit: 10,
      });
      const meteorRow = synthTr.items.find(
        (item) => item.domain === "gem" && item.en === "Meteor Drop",
      );
      assert.ok(meteorRow !== undefined);
      assert.equal(meteorRow.cn, "嵌套路径陨星");
      assert.equal(meteorRow.tw, undefined, "must not leak base gem zhTw into baseTypeName entry");
    } finally {
      eng.cleanup();
    }
  });
});
