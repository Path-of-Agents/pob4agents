// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { clearGameDataStoreCache } from "@pob4agents/game-store";
import { buildWeGameConvertOptionsFromEngine } from "../src/build_import/wegame/engine_options.js";

describe("@pob4agents/build-import — WeGame resident engine options cache", () => {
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

  it("refreshes cached engine tables automatically when tree.lua content and mtime change without clearing store cache", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-stat-refresh-"));
    try {
      const poe2Dir = path.join(tmpDir, "PoE2");
      const treeFile = path.join(poe2Dir, "TreeData", "1_0", "tree.lua");
      fs.mkdirSync(path.dirname(treeFile), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.writeFileSync(
        treeFile,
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
      const before = buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: "1_0" });
      assert.equal(before.jewelSlots?.[0], 26725);

      // Update tree.lua content and bump mtime by +5s without calling clearGameDataStoreCache().
      fs.writeFileSync(
        treeFile,
        [
          "return {",
          '  classes = { [1] = { name = "Duelist", integerId = 3, ascendancies = { [1] = { name = "Master at Arms", internalId = "Duelist1" } } } },',
          "  jewelSlots = { [1] = 26725, [2] = 36634 },",
          '  nodes = { [30726] = { name = "Formative Years", isNotable = true, stats = { [1] = "Grants Skill: Blades of the Blackguard" } } },',
          "}",
        ].join("\n"),
        "utf8",
      );
      const bumped = new Date(Date.now() + 5_000);
      fs.utimesSync(treeFile, bumped, bumped);

      const after = buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: "1_0" });
      assert.equal(after.translator, before.translator);
      assert.notEqual(after.jewelSlots, before.jewelSlots);
      assert.equal(after.jewelSlots?.[1], 36634);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("evicts oldest cached treeVersion entry once a single GameDataStore exceeds the 8-entry bound", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-cache-bound-"));
    try {
      const poe2Dir = path.join(tmpDir, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(poe2Dir, "Data", "QuestRewards.lua"),
        'return { { Act = "1", Area = "Clearfell", Description = "Act 1", Info = "Beira", useConfig = true } }',
        "utf8",
      );
      const versions = ["1_0", "1_1", "1_2", "1_3", "1_4", "1_5", "1_6", "1_7", "1_8"];
      for (let i = 0; i < versions.length; i += 1) {
        const ver = versions[i];
        if (ver === undefined) continue;
        const dir = path.join(poe2Dir, "TreeData", ver);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, "tree.lua"),
          `return { classes = { [1] = { name = "Duelist", integerId = 3, ascendancies = {} } }, jewelSlots = { [1] = ${20000 + i} }, nodes = {} }\n`,
          "utf8",
        );
      }

      clearGameDataStoreCache();
      const firstV0 = buildWeGameConvertOptionsFromEngine({
        engineDir: tmpDir,
        treeVersion: "1_0",
      });
      const firstV1 = buildWeGameConvertOptionsFromEngine({
        engineDir: tmpDir,
        treeVersion: "1_1",
      });
      for (const ver of versions.slice(2)) {
        buildWeGameConvertOptionsFromEngine({ engineDir: tmpDir, treeVersion: ver });
      }
      // 9 distinct versions loaded -> v1_0 (oldest) was evicted, while v1_1..v1_8 remain cached.
      const cachedV1 = buildWeGameConvertOptionsFromEngine({
        engineDir: tmpDir,
        treeVersion: "1_1",
      });
      assert.equal(cachedV1.jewelSlots, firstV1.jewelSlots);

      const reloadedV0 = buildWeGameConvertOptionsFromEngine({
        engineDir: tmpDir,
        treeVersion: "1_0",
      });
      assert.notEqual(reloadedV0.jewelSlots, firstV0.jewelSlots);
      assert.equal(reloadedV0.jewelSlots?.[0], 20000);
    } finally {
      clearGameDataStoreCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
