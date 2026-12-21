// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { auditCampaignQuestRewards } from "@pob4agents/analyzer";
import { clearGameDataStoreCache } from "@pob4agents/game-store";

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

describe("@pob4agents/analyzer campaign quest rewards dual-ABI priority", () => {
  it("audits using tree_nodes when v0.27.0 TreeData/1_0/tree.lua coexists with orphaned Data/QuestRewards.lua", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-audit-quest-abi-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(path.join(poe2Dir, "Data", "QuestRewards.lua"), LEGACY_QUEST_REWARDS_LUA);
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "1_0", "tree.lua"), V27_TREE_LUA, "utf8");

      clearGameDataStoreCache();
      const satisfied = auditCampaignQuestRewards(
        {},
        {
          engineDir: tmp,
          allocatedNodeIds: [7753, 46213],
          treeVersion: "1_0",
        },
      );
      assert.equal(satisfied.source, "tree_nodes");
      assert.equal(satisfied.skipped, false);
      assert.equal(satisfied.missedRewards.length, 0);
      assert.equal(satisfied.missingSpiritTotal, 0);

      const missingOne = auditCampaignQuestRewards(
        {},
        {
          engineDir: tmp,
          allocatedNodeIds: [7753],
          treeVersion: "1_0",
        },
      );
      assert.equal(missingOne.source, "tree_nodes");
      assert.equal(missingOne.missingSpiritTotal, 30);
      assert.equal(missingOne.missedRewards.length, 1);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("audits using tree_nodes when manifest.xml >= 0.27.0 coexists with orphaned Data/QuestRewards.lua", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-audit-manifest027-"));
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
      const audit = auditCampaignQuestRewards(
        {},
        {
          engineDir: tmp,
          allocatedNodeIds: [],
          treeVersion: "1_0",
        },
      );
      assert.equal(audit.source, "tree_nodes");
      assert.equal(audit.skipped, false);
      assert.equal(audit.checkedCount, 19);
      assert.equal(audit.missingSpiritTotal, 110);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("stays backwards-compatible with QuestRewards.lua on pure v0.26.0 engines", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-audit-v26-compat-"));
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
      const audit = auditCampaignQuestRewards({}, { engineDir: tmp });
      assert.equal(audit.source, "QuestRewards.lua");
      assert.equal(audit.skipped, false);
      assert.equal(audit.missingSpiritTotal, 30);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
