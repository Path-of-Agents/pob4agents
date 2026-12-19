// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeCraftTargets } from "@pob4agents/craft";

describe("@pob4agents/craft", () => {
  it("deduplicates and sorts craft targets deterministically", () => {
    const targets = normalizeCraftTargets([
      { modId: "LifeMax", slot: "prefix", minTier: 2 },
      { modId: "  CritChance ", slot: "suffix" },
      { modId: "LifeMax", slot: "prefix", minTier: 1 },
      { modId: "   ", slot: "prefix" },
    ]);
    assert.deepEqual(targets, [
      { modId: "CritChance", slot: "suffix" },
      { modId: "LifeMax", slot: "prefix", minTier: 2 },
    ]);
  });
});
