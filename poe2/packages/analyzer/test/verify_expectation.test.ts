// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_FLAT_TOLERANCE,
  evaluateExpectation,
  parseExpectation,
  resolveVerifyMetric,
  selectPrimaryMetric,
} from "@pob4agents/analyzer";

describe("verify expectation", () => {
  it("picks the primary metric in summary order", () => {
    assert.equal(selectPrimaryMetric({ TotalEHP: 1, CombinedDPS: 2, FullDPS: 3 }), "FullDPS");
    assert.equal(selectPrimaryMetric({ TotalEHP: 1, Life: 2 }), "TotalEHP");
    assert.equal(selectPrimaryMetric({ Spirit: 1 }), null);
    assert.equal(
      resolveVerifyMetric({ before: { Spirit: 1 }, after: {}, metric: "Spirit" }),
      "Spirit",
    );
    assert.equal(resolveVerifyMetric({ before: {}, after: {}, metric: "Spirit" }), null);
  });

  it("meets up, down and flat within tolerance", () => {
    const up = evaluateExpectation(
      { before: { CombinedDPS: 100 }, after: { CombinedDPS: 110 } },
      "up",
    );
    assert.equal(up.metric, "CombinedDPS");
    assert.equal(up.delta, 10);
    assert.equal(up.met, true);

    const down = evaluateExpectation(
      { before: { CombinedDPS: 100 }, after: { CombinedDPS: 90 } },
      "down",
    );
    assert.equal(down.met, true);

    const flat = evaluateExpectation(
      { before: { TotalEHP: 100 }, after: { TotalEHP: 100.0000001 } },
      "flat",
    );
    assert.equal(flat.met, true);
    assert.equal(flat.tolerance, DEFAULT_FLAT_TOLERANCE);
  });

  it("reports an unmet prediction with a reason", () => {
    const res = evaluateExpectation(
      { before: { CombinedDPS: 100 }, after: { CombinedDPS: 100 } },
      "up",
    );
    assert.equal(res.met, false);
    assert.match(res.reason ?? "", /did not rise/);

    const wrongWay = evaluateExpectation(
      { before: { CombinedDPS: 100 }, after: { CombinedDPS: 120 } },
      "down",
    );
    assert.equal(wrongWay.met, false);
  });

  it("treats float noise as flat, not as movement", () => {
    const noisy = 0.3 - (0.1 + 0.2);
    const res = evaluateExpectation(
      { before: { CombinedDPS: 0 }, after: { CombinedDPS: noisy } },
      "flat",
    );
    assert.equal(res.met, true);
    const notUp = evaluateExpectation(
      { before: { CombinedDPS: 1000 }, after: { CombinedDPS: 1000 + 1e-9 } },
      "up",
    );
    assert.equal(notUp.met, false);
  });

  it("honours an explicit metric and a custom tolerance", () => {
    const res = evaluateExpectation(
      { before: { CombinedDPS: 1, TotalEHP: 100 }, after: { CombinedDPS: 1000, TotalEHP: 100.4 } },
      "flat",
      { metric: "TotalEHP", tolerance: 0.5 },
    );
    assert.equal(res.metric, "TotalEHP");
    assert.equal(res.met, true);
  });

  it("uses the metric carried on the input, as the CLI supplies it", () => {
    // DPS rose while EHP fell: `--expect up --metric TotalEHP` must fail.
    const res = evaluateExpectation(
      {
        before: { CombinedDPS: 100, TotalEHP: 100 },
        after: { CombinedDPS: 110, TotalEHP: 90 },
        metric: "TotalEHP",
      },
      "up",
    );
    assert.equal(res.metric, "TotalEHP");
    assert.equal(res.met, false);
    // An explicit option still wins over the input metric.
    const override = evaluateExpectation(
      {
        before: { CombinedDPS: 100, TotalEHP: 100 },
        after: { CombinedDPS: 110, TotalEHP: 90 },
        metric: "TotalEHP",
      },
      "up",
      { metric: "CombinedDPS" },
    );
    assert.equal(override.metric, "CombinedDPS");
    assert.equal(override.met, true);
  });

  it("fails cleanly when no comparable stat exists", () => {
    const res = evaluateExpectation({ before: {}, after: {} }, "up");
    assert.equal(res.met, false);
    assert.match(res.reason ?? "", /No comparable stat/);
  });

  it("fails closed when a metric is missing on either side instead of treating it as zero", () => {
    const missingAfter = evaluateExpectation(
      { before: { Spirit: 160 }, after: {}, metric: "Spirit" },
      "down",
    );
    assert.equal(missingAfter.metric, "Spirit");
    assert.equal(missingAfter.met, false);
    assert.match(missingAfter.reason ?? "", /not reported after/);

    const missingBefore = evaluateExpectation(
      { before: {}, after: { Spirit: 160 }, metric: "Spirit" },
      "up",
    );
    assert.equal(missingBefore.metric, "Spirit");
    assert.equal(missingBefore.met, false);
    assert.match(missingBefore.reason ?? "", /not reported before/);

    const missingFlat = evaluateExpectation({ before: { CombinedDPS: 100 }, after: {} }, "flat");
    assert.equal(missingFlat.metric, "CombinedDPS");
    assert.equal(missingFlat.met, false);
    assert.match(missingFlat.reason ?? "", /not reported after/);
  });

  it("parses only the three known expectations", () => {
    assert.equal(parseExpectation("UP"), "up");
    assert.equal(parseExpectation("down"), "down");
    assert.equal(parseExpectation("flat"), "flat");
    assert.equal(parseExpectation("sideways"), null);
    assert.equal(parseExpectation(undefined), null);
  });
});
