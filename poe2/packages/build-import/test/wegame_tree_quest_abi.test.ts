// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { clearGameDataStoreCache } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { buildWeGameConvertOptionsFromEngine } from "../src/build_import/wegame/engine_options.js";

const ALL_19_QUEST_HASHES = [
  7753, 7855, 9654, 14354, 17386, 22820, 30762, 34570, 44745, 46213, 48343, 49123, 49308, 52660,
  55625, 57906, 61559, 61963, 64768,
] as const;

describe("@pob4agents/build-import WeGame tree_nodes quest reward ABI", () => {
  it("retains all 19 quest/logbook reward hashes in <Spec nodes>, emits <VariantOverride>, and omits deprecated Config quest keys", () => {
    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 93, class_name: "Master at Arms" },
      talent_tree: {
        hashes: [50042, 34463, 4527, ...ALL_19_QUEST_HASHES],
        specialisations: { set1: [13437, 7753], set2: [18262], set3: [] },
        skill_overrides: {
          "4527": { grantedStrength: 5 },
          "7855": { grantedStrength: 5 },
          "30762": { stats: ["+5% to Lightning Resistance"] },
          "61559": { effectId: 29191 },
          "64768": { stats: ["30% increased Life Recovery from Flasks"] },
          "61963": { stats: ["30% increased Global Armour, Evasion and Energy Shield"] },
          "22820": null,
          "52660": null,
        },
        quest_stats: ["+30 to Spirit", "+10 to Spirit", "+5% to Fire Resistance"],
      },
      equipments: [],
      skills: [],
    };

    const res = convertWeGameBundleToPob2Xml(bundle, {
      questAbi: "tree_nodes",
    });

    // All 19 quest/logbook hashes MUST remain in <Spec nodes="..."/> (zero silent Spirit/Res loss).
    const specNodesMatch = /<Spec[^>]*\snodes="([^"]*)"/.exec(res.xml);
    assert.ok(specNodesMatch !== null);
    const nodeIds = new Set(
      (specNodesMatch[1] ?? "")
        .split(",")
        .filter(Boolean)
        .map((s) => Number.parseInt(s, 10)),
    );
    for (const h of ALL_19_QUEST_HASHES) {
      assert.equal(
        nodeIds.has(h),
        true,
        `Expected quest/logbook node ${h} preserved in <Spec nodes>`,
      );
    }
    assert.equal(res.stats.questPassives, 19);

    // Quest hashes never pollute WeaponSet1 or AttributeOverride.
    const ws1Line = /<WeaponSet1[^>]*\/>/.exec(res.xml)?.[0] ?? "";
    assert.equal(ws1Line.includes("7753"), false);
    const attrLine = /<AttributeOverride[^>]*\/>/.exec(res.xml)?.[0] ?? "";
    assert.equal(attrLine.includes("7855"), false);
    assert.ok(attrLine.includes("4527"));

    // Resolved choice quests emit PoB2 <VariantOverride> elements.
    assert.ok(res.xml.includes('<VariantOverride nodeId="7855" effectId="28411"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="30762" effectId="24890"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="61559" effectId="29191"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="61963" effectId="53541"/>'));
    assert.ok(res.xml.includes('<VariantOverride nodeId="64768" effectId="37114"/>'));

    // Zero deprecated questAct/questInterlude Config inputs emitted.
    assert.equal(res.xml.includes('name="questAct'), false);
    assert.equal(res.xml.includes('name="questInterlude'), false);

    // Hybrid quest_stats (+30 Spirit, +10 Spirit) already covered by allocated nodes 46213/7753 are deducted.
    assert.equal(res.xml.includes("+30 to Spirit"), false);
    assert.equal(res.xml.includes("+10 to Spirit"), false);

    // Unresolved choice quests (22820, 52660) warn specifically about Passive Tree <VariantOverride>.
    const warn = res.warnings.find((w) => w.includes("null skill_overrides"));
    assert.ok(warn !== undefined);
    assert.ok(warn.includes("2 campaign choice quest reward(s)"));
    assert.ok(warn.includes("Passive Tree (<VariantOverride>)"));
  });

  it("auto-selects tree_nodes ABI in buildWeGameConvertOptionsFromEngine when Data/QuestRewards.lua is absent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-tree-abi-"));
    try {
      const poe2Dir = path.join(tmp, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "1_0", "tree.lua"),
        [
          "return {",
          '  classes = { [1] = { name = "Duelist", integerId = 3, ascendancies = { [1] = { name = "Master at Arms", internalId = "Duelist1" } } } },',
          "  jewelSlots = { [1] = 26725 },",
          "  nodes = {",
          '    [7753] = { name = "Uhtred\'s Boon", stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+10 to Spirit" } },',
          '    [46213] = { name = "Gembloom Skull", stringId = "QuestFlagRewardPassiveSpiritDraught1Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+30 to Spirit" } },',
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );

      clearGameDataStoreCache();
      const opts = buildWeGameConvertOptionsFromEngine({ engineDir: tmp, treeVersion: "1_0" });
      assert.equal(opts.questAbi, "tree_nodes");
      assert.equal(opts.questBooleanKeys, undefined);
      assert.equal(opts.questOptionKeys, undefined);
      assert.equal(opts.questRewards, undefined);
      assert.equal(opts.treeQuestNodes?.length, 2);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prefers tree_nodes ABI over orphaned Data/QuestRewards.lua after 0.26.0 -> 0.27.0 upgrade and preserves v0.26.0 compatibility", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-abi-priority-"));
    const legacyQuestLua = [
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
    try {
      // 1. Upgraded v0.27.0 engine with BOTH isQuestReward tree nodes AND orphaned Data/QuestRewards.lua
      const upgradedDir = path.join(tmp, "upgraded");
      fs.mkdirSync(path.join(upgradedDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(path.join(upgradedDir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(path.join(upgradedDir, "PoE2", "Data", "QuestRewards.lua"), legacyQuestLua);
      fs.writeFileSync(
        path.join(upgradedDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        [
          "return {",
          '  classes = { [1] = { name = "Duelist", integerId = 3, ascendancies = { [1] = { name = "Master at Arms", internalId = "Duelist1" } } } },',
          "  jewelSlots = { [1] = 26725 },",
          "  nodes = {",
          '    [7753] = { name = "Uhtred\'s Boon", stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+10 to Spirit" } },',
          '    [46213] = { name = "Gembloom Skull", stringId = "QuestFlagRewardPassiveSpiritDraught1Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+30 to Spirit" } },',
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );

      clearGameDataStoreCache();
      const upgradedOpts = buildWeGameConvertOptionsFromEngine({
        engineDir: upgradedDir,
        treeVersion: "1_0",
      });
      assert.equal(upgradedOpts.questAbi, "tree_nodes");
      assert.equal(upgradedOpts.questBooleanKeys, undefined);
      assert.equal(upgradedOpts.questOptionKeys, undefined);
      assert.equal(upgradedOpts.questRewards, undefined);
      assert.equal(upgradedOpts.treeQuestNodes?.length, 2);

      // 2. Upgraded v0.27.0 manifest.xml + orphaned Data/QuestRewards.lua (without native tree.lua)
      const manifestOnlyDir = path.join(tmp, "manifest-027");
      fs.mkdirSync(path.join(manifestOnlyDir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(manifestOnlyDir, "PoE2", "manifest.xml"),
        '<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.27.0" /></PoBVersion>\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(manifestOnlyDir, "PoE2", "Data", "QuestRewards.lua"),
        legacyQuestLua,
      );

      clearGameDataStoreCache();
      const manifestOpts = buildWeGameConvertOptionsFromEngine({
        engineDir: manifestOnlyDir,
        treeVersion: "1_0",
      });
      assert.equal(manifestOpts.questAbi, "tree_nodes");
      assert.equal(manifestOpts.questBooleanKeys, undefined);
      assert.equal(manifestOpts.questRewards, undefined);

      // 3. Pure v0.26.0 engine (manifest 0.26.0, tree.lua without isQuestReward, Data/QuestRewards.lua present)
      const v26Dir = path.join(tmp, "v26");
      fs.mkdirSync(path.join(v26Dir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(path.join(v26Dir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(v26Dir, "PoE2", "manifest.xml"),
        '<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.26.0" /></PoBVersion>\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(v26Dir, "PoE2", "TreeData", "1_0", "tree.lua"),
        'return {\n  nodes = { [100] = { name = "Strength", stats = { [1] = "+5 to Strength" } } },\n}\n',
        "utf8",
      );
      fs.writeFileSync(path.join(v26Dir, "PoE2", "Data", "QuestRewards.lua"), legacyQuestLua);

      clearGameDataStoreCache();
      const v26Opts = buildWeGameConvertOptionsFromEngine({
        engineDir: v26Dir,
        treeVersion: "1_0",
      });
      assert.equal(v26Opts.questAbi, "quest_rewards_lua");
      assert.deepEqual(v26Opts.questBooleanKeys, ["questAct 1FreythornKing In The Mists"]);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
