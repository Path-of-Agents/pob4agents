// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectStaleBase } from "@pob4agents/game-data";
import { normalizeGuardrailText, stripScopeSuffix } from "../src/guardrails/matcher.js";

describe("@pob4agents/game-data guardrail text", () => {
  it("normalizes guardrail text, strips scope suffixes, and detects stale bases linearly", () => {
    assert.equal(normalizeGuardrailText("^7[Tag|Chaos Inoculation]"), "chaos inoculation");
    assert.equal(normalizeGuardrailText("[".repeat(20_000)), "[".repeat(20_000));

    assert.equal(stripScopeSuffix('"Spark:20:20"', "gem_name"), "Spark");
    assert.equal(stripScopeSuffix("TotalEHP >= 50000", "stat_query"), "TotalEHP");
    assert.equal(stripScopeSuffix(`${'"'.repeat(20_000)}Spark`, "gem_name"), "Spark");

    const stale = detectStaleBase("Expert Hexer's Robe");
    assert.equal(stale?.legacyPrefix, "Expert");
    assert.equal(stale?.canonicalBase, "Hexer's Robe");
    assert.equal(detectStaleBase(`expert ${"  ".repeat(10_000)}`), null);
    assert.equal(detectStaleBase(`expert ${"  ".repeat(10_000)}a\nb`), null);
  });
});
