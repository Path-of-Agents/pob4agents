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
});
