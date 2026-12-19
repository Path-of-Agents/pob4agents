// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRelicSolver, validateRelicGridDimensions } from "@pob4agents/solvers";

describe("@pob4agents/solvers", () => {
  it("validates relic grid bounds cleanly", () => {
    const valid = validateRelicGridDimensions(6, 4);
    assert.equal(valid.ok, true);

    const invalid = validateRelicGridDimensions(0, 4);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.equal(invalid.error.code, "POE2-INVALID-ARGS");
    }
  });

  it("packs relics cleanly via createRelicSolver", () => {
    const solver = createRelicSolver([0, 19]);
    const res = solver.solve({
      gridWidth: 5,
      gridHeight: 4,
      relics: [
        { id: "a", width: 1, height: 2, score: 100 },
        { id: "b", width: 2, height: 1, score: 90 },
        { id: "c", width: 2, height: 2, score: 180 },
      ],
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.value.totalScore, 370);
      assert.equal(res.value.placedCount, 3);
      assert.equal(res.value.placements.length, 3);
    }
  });
});
