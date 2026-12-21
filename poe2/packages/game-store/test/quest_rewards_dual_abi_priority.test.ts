// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { clearGameDataStoreCache, GameDataStore } from "@pob4agents/game-store";

const LEGACY_QUEST_REWARDS_LUA = [
  "return {",
  '  ["Act 1"] = {',
  "    {",
  '      ["Act"] = 1,',
  '      ["Area"] = "Freythorn",',
  '      ["Description"] = "Act 1",',
  '      ["Info"] = "King In The Mists",',
  '      ["useConfig"] = true,',
  '      ["Stat"] = "+30 to Spirit",',
  "    },",
  "  },",
  "}",
].join("\n");

const V27_TREE_LUA = [
  "return {",
  "  nodes = {",
  '    [7753] = { name = "Uhtred\'s Boon", stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+10 to Spirit" } },',
  '    [46213] = { name = "Gembloom Skull", stringId = "QuestFlagRewardPassiveSpiritDraught1Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+30 to Spirit" } },',
  "  },",
  "}",
].join("\n");

describe("@pob4agents/game-store quest rewards dual-ABI priority", () => {
  it("prefers tree_nodes over orphaned Data/QuestRewards.lua when TreeData/1_0/tree.lua has isQuestReward nodes", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-store-quest-abi-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(path.join(poe2Dir, "Data", "QuestRewards.lua"), LEGACY_QUEST_REWARDS_LUA);
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "1_0", "tree.lua"), V27_TREE_LUA, "utf8");

      clearGameDataStoreCache();
      const store = new GameDataStore({ engineDir: tmp });
      const rewards = store.getQuestRewards();
      assert.equal(rewards.length, 2);
      assert.ok(rewards.every((r) => r.sourceAbi === "tree_nodes"));
      assert.ok(rewards.some((r) => r.nodeId === 7753));
      assert.ok(rewards.some((r) => r.nodeId === 46213));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prefers tree_nodes over orphaned Data/QuestRewards.lua when manifest.xml >= 0.27.0", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-store-manifest027-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "manifest.xml"),
        '<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.27.0" /></PoBVersion>\n',
        "utf8",
      );
      fs.writeFileSync(path.join(poe2Dir, "Data", "QuestRewards.lua"), LEGACY_QUEST_REWARDS_LUA);

      clearGameDataStoreCache();
      const store = new GameDataStore({ engineDir: tmp });
      const rewards = store.getQuestRewards();
      assert.equal(rewards.length, 19);
      assert.ok(rewards.every((r) => r.sourceAbi === "tree_nodes"));
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps legacy QuestRewards.lua compatibility on pure v0.26.0 engines without isQuestReward tree nodes", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-store-v26-compat-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "manifest.xml"),
        '<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.26.0" /></PoBVersion>\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "1_0", "tree.lua"),
        'return {\n  nodes = { [100] = { name = "Strength", stats = { [1] = "+5 to Strength" } } },\n}\n',
        "utf8",
      );
      fs.writeFileSync(path.join(poe2Dir, "Data", "QuestRewards.lua"), LEGACY_QUEST_REWARDS_LUA);

      clearGameDataStoreCache();
      const store = new GameDataStore({ engineDir: tmp });
      const rewards = store.getQuestRewards();
      assert.equal(rewards.length, 1);
      assert.notEqual(rewards[0]?.sourceAbi, "tree_nodes");
      assert.equal(rewards[0]?.configKey, "questAct 1FreythornKing In The Mists");
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
