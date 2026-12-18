// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { queryGemsData } from "../src/game_data/data_query_gems.js";
import {
  buildEngineOnlyTriggeredCatalogGems,
  collectEngineOnlyTriggeredActiveSkills,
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
});
