// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exportPob2XmlToBuildPlanner } from "../src/build_export/build_planner.js";

describe("Build Planner tree export parallel variant detection", () => {
  it("does not fabricate fake 1-100 level transitions for parallel non-monotonic Sets without level hints", () => {
    const parallelXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Tree activeSpec="2">
    <Spec title="Mapping (Clear)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,52,55,71"/>
    <Spec title="Bossing (Pinnacle)" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,60,65,71"/>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
</PathOfBuilding2>`;

    const result = exportPob2XmlToBuildPlanner(parallelXml, { mergeStages: true });

    assert.equal(result.stats.stageCount, 1);
    assert.deepEqual(result.stats.parallelVariants, [
      { index: 1, title: "Mapping (Clear)", passiveCount: 4, isActive: false },
      { index: 2, title: "Bossing (Pinnacle)", passiveCount: 4, isActive: true },
    ]);
    assert.ok(
      result.warnings.some(
        (w) =>
          w.includes("[parallel-tree-variants]") &&
          w.includes("Mapping (Clear)") &&
          w.includes("Bossing (Pinnacle)"),
      ),
    );
    // Exported active Set #2 only, with ZERO fabricated [1, 50] / [51, 100] level_interval spans.
    assert.equal(result.build.passives?.length, 4);
    for (const p of result.build.passives ?? []) {
      assert.equal(
        typeof p === "string" || p.level_interval === undefined,
        true,
        "parallel variants must not emit fabricated level_interval spans",
      );
    }
    assert.equal(result.build.description, undefined);
  });

  it("still merges monotonic node-count progression Sets cleanly even without level hints", () => {
    const progressionXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Tree activeSpec="3">
    <Spec title="Campaign" treeVersion="1_0" classId="6" ascendClassId="0" nodes="4,52"/>
    <Spec title="Early Maps" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,52,55,60"/>
    <Spec title="Endgame" treeVersion="1_0" classId="6" ascendClassId="1" nodes="4,52,55,60,65,71"/>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
</PathOfBuilding2>`;

    const result = exportPob2XmlToBuildPlanner(progressionXml, { mergeStages: true });

    assert.equal(result.stats.stageCount, 3);
    assert.equal(result.stats.parallelVariants, undefined);
    assert.equal(
      result.warnings.some((w) => w.includes("[parallel-tree-variants]")),
      false,
    );
    assert.ok(result.build.description?.includes("Campaign"));
    assert.ok(result.build.description?.includes("Endgame"));
  });
});
