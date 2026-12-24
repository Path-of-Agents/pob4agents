// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  parseCharmEmpowermentsLuaText,
  parseModBloodmarkedLuaText,
  parseRenamedBasesLuaText,
} from "@pob4agents/game-data";
import { GameDataStore } from "@pob4agents/game-store";
import { loadEngineRenamedBases } from "../src/engine_data_loaders.js";

const SAMPLE_MOD_BLOODMARKED_LUA = `
-- Auto-generated sample
return {
  ["ConquerorsMarakethRingReservationEfficiency1"] = {
    type = "Suffix",
    affix = "of Blood",
    "(5-10)% increased Reservation Efficiency of Skills",
    statOrder = { 2180 },
    level = 65,
    group = "ReservationEfficiency",
    weightKey = { "ring", "default", },
    weightVal = { 1, 0 },
    modTags = { "conquerors_maraketh_mod" },
    tradeHashes = { [2587176568] = { "(5-10)% increased Reservation Efficiency of Skills" }, }
  },
  ["ConquerorsAmuletBloodGroundBoost1"] = {
    type = "Suffix",
    affix = "of Blood",
    "Skills which can be boosted by Elemental Ground Surfaces can",
    "also be Boosted by Blood Ground",
    statOrder = { 10526, 10526.1 },
    level = 65,
    group = "VorticesCanBeBoostedByBloodGround",
    weightKey = { "amulet", "default", },
    weightVal = { 1, 0 },
    modTags = { "conquerors_vampire_mod" },
    tradeHashes = { [1094683419] = { "Skills which can be boosted by Elemental Ground Surfaces can" }, }
  },
}
`;

const SAMPLE_RENAMED_BASES_LUA = `
return {
  -- ["Arcane Raiment"] = "Enlightened Robe", -- reused
  ["Armoured Vest"] = "Adorned Coat",
  ["Runemastered Torment Jacket"] = "Runemastered Reckoner Jacket",
  ["Sword Spear"] = "Bladed Spear",
  ["__proto__"] = "BlockedProto",
}
`;

const SAMPLE_CHARM_EMPOWERMENTS_LUA = `
return {
  ["amethyst charm"] = {
    "+20% to Chaos Resistance",
    "5% less Chaos Damage taken",
  },
  ["ruby charm"] = {
    "+20% to Fire Resistance",
    "5% less Fire Damage taken",
  },
}
`;

const SAMPLE_TREE_1_0_QUESTS_LUA = `
return {
  nodes = {
    [46213] = {
      name = "Gembloom Skull",
      stringId = "QuestFlagRewardPassiveSpiritDraught1Used",
      isFreeAllocate = true,
      isQuestReward = true,
      stats = { [1] = "+30 to Spirit" },
    },
    [7753] = {
      name = "Uhtred's Boon",
      stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used",
      isFreeAllocate = true,
      isQuestReward = true,
      stats = { [1] = "+10 to Spirit" },
    },
    [44745] = {
      name = "Vorana's Boon",
      stringId = "QuestFlagRewardPassiveLogbookQuestRune2Used_",
      isFreeAllocate = true,
      isQuestReward = true,
      stats = { [1] = "+5% to all Elemental Resistances" },
    },
    [57906] = {
      name = "Medved's Boon",
      stringId = "QuestFlagRewardPassiveLogbookQuestRune4Used__",
      isFreeAllocate = true,
      isQuestReward = true,
      stats = { [1] = "5% increased maximum Life", [2] = "5% increased maximum Mana" },
    },
    [64768] = {
      name = "Goddess of Justice",
      stringId = "QuestFlagRewardPassiveJusticeScaleActive",
      isFreeAllocate = true,
      isMultipleChoiceVariant = true,
      isQuestReward = true,
      options = {
        [1] = { effectId = 37114, name = "Goddess of Justice", stats = { [1] = "30% increased Life Recovery from Flasks" } },
        [2] = { effectId = 57480, name = "Goddess of Justice", stats = { [1] = "30% increased Mana Recovery from Flasks" } },
      },
      stats = {},
    },
  },
}
`;

describe("@pob4agents/game-store dual-ABI quest rewards and 1.0 Lua data loaders", () => {
  it("parses ModBloodmarked.lua, RenamedBases_1_0.lua, and CharmEmpowerments.lua purely", () => {
    const mods = parseModBloodmarkedLuaText(SAMPLE_MOD_BLOODMARKED_LUA);
    assert.equal(mods.length, 2);
    const boost = mods.find((m) => m.id === "ConquerorsAmuletBloodGroundBoost1");
    assert.ok(boost !== undefined);
    assert.equal(boost.type, "Suffix");
    assert.equal(boost.affix, "of Blood");
    assert.equal(boost.level, 65);
    assert.deepEqual(boost.applicableSlots, ["amulet"]);
    assert.equal(boost.stats.length, 2);

    const renamed = parseRenamedBasesLuaText(SAMPLE_RENAMED_BASES_LUA);
    assert.equal(renamed["Armoured Vest"], "Adorned Coat");
    assert.equal(renamed["Runemastered Torment Jacket"], "Runemastered Reckoner Jacket");
    assert.equal(renamed["Sword Spear"], "Bladed Spear");
    assert.equal(Object.hasOwn(renamed, "Arcane Raiment"), false);
    assert.equal(Object.hasOwn(renamed, "__proto__"), false);

    const charms = parseCharmEmpowermentsLuaText(SAMPLE_CHARM_EMPOWERMENTS_LUA);
    assert.equal(charms.length, 2);
    assert.equal(charms[0]?.charmKey, "amethyst charm");
    assert.deepEqual(charms[0]?.stats, ["+20% to Chaos Resistance", "5% less Chaos Damage taken"]);
  });

  it("loads dual-ABI quest rewards from TreeData/1_0/tree.lua when Data/QuestRewards.lua is absent and degrades safely offline", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-store-dual-abi-"));
    try {
      const poe2Dir = path.join(tmp, "eng", "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "1_0", "tree.lua"),
        SAMPLE_TREE_1_0_QUESTS_LUA,
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, "Data", "ModBloodmarked.lua"),
        SAMPLE_MOD_BLOODMARKED_LUA,
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, "Data", "RenamedBases_1_0.lua"),
        SAMPLE_RENAMED_BASES_LUA,
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, "Data", "CharmEmpowerments.lua"),
        SAMPLE_CHARM_EMPOWERMENTS_LUA,
        "utf8",
      );

      const dataDir = path.join(tmp, "data");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, "poe2_en_bases.json.gz"),
        zlib.gzipSync(
          JSON.stringify({
            "Adorned Coat": "Body_Armours_str_dex",
            "Runemastered Reckoner Jacket": "Body_Armours_dex_int",
          }),
        ),
      );

      const engDir = path.join(tmp, "eng");
      const loadedRenamed = loadEngineRenamedBases(engDir);
      assert.equal(loadedRenamed["Runemastered Torment Jacket"], "Runemastered Reckoner Jacket");

      const store = new GameDataStore({ engineDir: engDir, dataDir });
      const quests = store.getQuestRewards();
      assert.equal(quests.length, 5);
      assert.equal(
        quests.every(
          (q) => q.sourceAbi === "tree_nodes" && q.useConfig === false && q.configKey === null,
        ),
        true,
      );
      assert.ok(quests.some((q) => q.nodeId === 7753 && q.act === "Expedition Logbook"));
      assert.ok(quests.some((q) => q.nodeId === 44745 && q.type === "Resistance"));
      assert.ok(
        quests.some((q) => q.nodeId === 57906 && q.stat.includes("5% increased maximum Mana")),
      );
      assert.ok(quests.some((q) => q.nodeId === 64768 && q.hasOptions && q.options.length === 2));

      assert.equal(store.getBloodmarkedMods().length, 2);
      assert.equal(store.getRenamedBases()["Armoured Vest"], "Adorned Coat");
      assert.equal(
        store.getRenamedBases()["Runemastered Torment Jacket"],
        "Runemastered Reckoner Jacket",
      );
      assert.equal(store.getEnBases()["Armoured Vest"], "Body_Armours_str_dex");
      assert.equal(store.getEnBases()["Runemastered Torment Jacket"], "Body_Armours_dex_int");
      assert.equal(store.getCharmEmpowerments().length, 2);
      assert.deepEqual(store.lookupCharmEmpowerment("Ruby Charm")?.stats, [
        "+20% to Fire Resistance",
        "5% less Fire Damage taken",
      ]);
      assert.equal(store.lookupCharmEmpowerment("constructor"), null);

      // Offline / missing engine files degrade cleanly to empty lists (bundled tree_1_0.lua.gz provides 19 quest nodes).
      const offlineStore = new GameDataStore({ dataDir });
      assert.deepEqual(offlineStore.getBloodmarkedMods(), []);
      assert.deepEqual(offlineStore.getCharmEmpowerments(), []);
      assert.equal(offlineStore.lookupCharmEmpowerment("Amethyst Charm"), null);
      assert.equal(offlineStore.getRenamedBases()["Sword Spear"], "Bladed Spear");

      const defaultStore = new GameDataStore();
      assert.equal(defaultStore.getQuestRewards().length, 19);
      const queensProcession = defaultStore
        .getGems()
        .find((g) => g.skillId === "QueensProcessionReservationPlayer");
      assert.ok(queensProcession !== undefined);
      assert.equal(queensProcession.name, "Queen's Procession");
      assert.equal(queensProcession.isItemGranted, true);
      assert.equal(queensProcession.zhCn, "女王冲锋");
      assert.equal(queensProcession.zhTw, "女王進軍");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
