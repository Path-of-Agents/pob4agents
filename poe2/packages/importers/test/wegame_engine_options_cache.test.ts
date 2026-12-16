// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildWeGameConvertOptionsFromEngine } from "../src/build_import/wegame/engine_options.js";
import { clearGameDataStoreCache } from "../src/game_data/store.js";

describe("@pob4agents/importers — WeGame resident engine options cache", () => {
  it("reuses static translator, TreeData, and QuestRewards tables per GameDataStore and resets cleanly on cache clear", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-engine-cache-"));
    try {
      const poe2Dir = path.join(tmpDir, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "TreeData", "1_0", "tree.lua"),
        [
          "return {",
          '  classes = { [1] = { name = "Duelist", integerId = 3, ascendancies = { [1] = { name = "Master at Arms", internalId = "Duelist1" } } } },',
          "  jewelSlots = { [1] = 26725 },",
          '  nodes = { [30726] = { name = "Formative Years", isNotable = true, stats = { [1] = "Grants Skill: Blades of the Blackguard" } } },',
          "}",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, "Data", "QuestRewards.lua"),
        'return { { Act = "1", Area = "Clearfell", Description = "Act 1", Info = "Beira", useConfig = true } }',
        "utf8",
      );

      clearGameDataStoreCache();
      const first = buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: "1_0" });
      const second = buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: "1_0" });
      assert.equal(first.translator, second.translator);
      assert.equal(first.extraClassSpecs, second.extraClassSpecs);
      assert.equal(first.jewelSlots, second.jewelSlots);
      assert.equal(first.questBooleanKeys, second.questBooleanKeys);
      assert.equal(first.treeGrantedSkills, second.treeGrantedSkills);

      // Clearing GameDataStore cache must drop the WeakMap-keyed static tables cleanly.
      clearGameDataStoreCache();
      const third = buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: "1_0" });
      assert.notEqual(third.translator, first.translator);
      assert.notEqual(third.extraClassSpecs, first.extraClassSpecs);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
