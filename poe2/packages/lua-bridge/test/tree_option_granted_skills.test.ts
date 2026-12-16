// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTreeGrantedSkillsFromLua } from "../src/tree/runtime.js";

const SAMPLE_1_0_TREE_LUA = `return {
  nodes = {
    [11641] = {
      name = "Virtuous",
      isNotable = true,
      stats = {
        [1] = "Grants Skill: Virtuous Barrier",
      },
    },
    [30726] = {
      name = "Formative Years",
      isMultipleChoiceVariant = true,
      isNotable = true,
      options = {
        [1] = {
          effectId = 19496,
          name = "Blackguard Training",
          stats = {
            [1] = "Grants Skill: Blades of the Blackguard",
          },
        },
        [2] = {
          effectId = 49529,
          name = "Pit Fighter",
          stats = {
            [1] = "Grants Skill: Blood of the Arena",
          },
        },
        [3] = {
          effectId = 52303,
          name = "Slumborn Cunning",
          stats = {
            [1] = "Grants Skill: Sand of the Dunes",
          },
        },
      },
      stats = {
        [1] = "Select a clever trick learned in your youth",
      },
    },
  },
}`;

describe("parseTreeGrantedSkillsFromLua switchable ascendancy options", () => {
  it("extracts Grants Skill entries from both top-level stats and multiple-choice options without duplicates", () => {
    const entries = parseTreeGrantedSkillsFromLua(SAMPLE_1_0_TREE_LUA);
    assert.deepEqual(entries, [
      { nodeId: 11641, skillName: "Virtuous Barrier", level: 1 },
      { nodeId: 30726, skillName: "Blades of the Blackguard", level: 1 },
      { nodeId: 30726, skillName: "Blood of the Arena", level: 1 },
      { nodeId: 30726, skillName: "Sand of the Dunes", level: 1 },
    ]);
  });
});
