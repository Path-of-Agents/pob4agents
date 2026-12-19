// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTransportWorkerAdapter, runWhatIf, runWhatIfVariants } from "@pob4agents/analyzer";
import { AppError } from "@pob4agents/core";
import { MAX_CHARACTER_LEVEL, MAX_GEM_LEVEL, MAX_GEM_QUALITY } from "@pob4agents/schema";
import { normalizeWhatIfSpec } from "../src/what_if/spec.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function refusal(message: string): (err: unknown) => boolean {
  return (err: unknown) =>
    err instanceof AppError &&
    err.code === "POE2-INVALID-ARGS" &&
    err.exitCode === 1 &&
    err.message === message;
}

describe("what-if spec bounds on gem level, gem quality and character level", () => {
  it("refuses a value outside the range the matching flag accepts, in every spelling of the key", () => {
    const overQuality = `\`gemQuality\` must be <= ${MAX_GEM_QUALITY} (got ${MAX_GEM_QUALITY + 1}).`;
    const overLevel = `\`gemLevel\` must be <= ${MAX_GEM_LEVEL} (got ${MAX_GEM_LEVEL + 1}).`;
    const cases: ReadonlyArray<readonly [Readonly<Record<string, unknown>>, string]> = [
      [{ gemGroup: 1, gemIndex: 1, gemQuality: MAX_GEM_QUALITY + 1 }, overQuality],
      [{ gem_group: 1, gem_index: 1, gem_quality: String(MAX_GEM_QUALITY + 1) }, overQuality],
      [{ skill: { group: 1, index: 1, quality: MAX_GEM_QUALITY + 1 } }, overQuality],
      [{ gemGroup: 1, gemIndex: 1, gemQuality: -1 }, "`gemQuality` must be >= 0 (got -1)."],
      [
        { gemGroup: 1, gemIndex: 1, gemQuality: 1_000_000 },
        "`gemQuality` must be <= 50 (got 1000000).",
      ],
      [{ gemGroup: 1, gemIndex: 1, gemLevel: MAX_GEM_LEVEL + 1 }, overLevel],
      [{ gem_group: 1, gem_index: 1, gem_level: String(MAX_GEM_LEVEL + 1) }, overLevel],
      [{ skill: { group: 1, index: 1, level: MAX_GEM_LEVEL + 1 } }, overLevel],
      [{ gemGroup: 1, gemIndex: 1, gemLevel: 0 }, "`gemLevel` must be >= 1 (got 0)."],
      [{ gemGroup: 1, gemIndex: 1, gemLevel: -5 }, "`gemLevel` must be >= 1 (got -5)."],
      [{ ops: [{ level: 95 }, { gemGroup: 1, gemIndex: 1, gemQuality: 51 }] }, overQuality],
      [{ variants: [{ gemGroup: 1, gemIndex: 1, gemLevel: 41 }] }, overLevel],
      [{ level: 0 }, "`level` must be >= 1 (got 0)."],
      [{ level: MAX_CHARACTER_LEVEL + 1 }, "`level` must be <= 100 (got 101)."],
      [{ config: { level: MAX_CHARACTER_LEVEL + 1 } }, "`level` must be <= 100 (got 101)."],
    ];
    for (const [spec, message] of cases) {
      assert.throws(() => normalizeWhatIfSpec(spec), refusal(message), JSON.stringify(spec));
    }
  });

  it("names the value given, not the integer it truncates to", () => {
    const cases: ReadonlyArray<readonly [Readonly<Record<string, unknown>>, string]> = [
      [{ gemGroup: 1, gemIndex: 1, gemLevel: 0.5 }, "`gemLevel` must be >= 1 (got 0.5)."],
      [{ gemGroup: 1, gemIndex: 1, gemLevel: -0.5 }, "`gemLevel` must be >= 1 (got -0.5)."],
      [
        { gemGroup: 1, gemIndex: 1, gemLevel: MAX_GEM_LEVEL + 1.5 },
        `\`gemLevel\` must be <= ${MAX_GEM_LEVEL} (got ${MAX_GEM_LEVEL + 1.5}).`,
      ],
      [
        { skill: { group: 1, index: 1, quality: MAX_GEM_QUALITY + 1.5 } },
        `\`gemQuality\` must be <= ${MAX_GEM_QUALITY} (got ${MAX_GEM_QUALITY + 1.5}).`,
      ],
      [{ gem_group: 1, gem_index: 1, gem_quality: " -1 " }, "`gemQuality` must be >= 0 (got -1)."],
      [{ gemGroup: 1, gemIndex: 1, gemLevel: "+0" }, "`gemLevel` must be >= 1 (got +0)."],
      [{ config: { level: 0.9 } }, "`level` must be >= 1 (got 0.9)."],
    ];
    for (const [spec, message] of cases) {
      assert.throws(() => normalizeWhatIfSpec(spec), refusal(message), JSON.stringify(spec));
    }
    // A fraction inside the range is still read as its integer part, as before.
    assert.equal(normalizeWhatIfSpec({ gemGroup: 1, gemIndex: 1, gemLevel: 20.7 }).gemLevel, 20);
  });

  it("keeps every value inside the range, the two ends included", () => {
    const low = normalizeWhatIfSpec({
      level: 1,
      gemGroup: 1,
      gemIndex: 1,
      gemLevel: 1,
      gemQuality: 0,
    });
    assert.deepEqual(
      { level: low.level, gemLevel: low.gemLevel, gemQuality: low.gemQuality },
      { level: 1, gemLevel: 1, gemQuality: 0 },
    );

    const high = normalizeWhatIfSpec({
      config: { level: MAX_CHARACTER_LEVEL },
      skill: { group: 1, index: 1, level: MAX_GEM_LEVEL, quality: String(MAX_GEM_QUALITY) },
    });
    assert.deepEqual(
      { level: high.level, gemLevel: high.gemLevel, gemQuality: high.gemQuality },
      { level: MAX_CHARACTER_LEVEL, gemLevel: MAX_GEM_LEVEL, gemQuality: MAX_GEM_QUALITY },
    );

    const absent = normalizeWhatIfSpec({ gemGroup: 1, set1: true });
    assert.equal("gemLevel" in absent || "gemQuality" in absent || "level" in absent, false);
  });

  it("refuses the run before the engine is asked anything", async () => {
    const mock = createStatefulMockBridge();
    const worker = createTransportWorkerAdapter(mock.transport);

    await assert.rejects(
      () => runWhatIf(worker, { ops: [{ gemGroup: 1, gemIndex: 1, gemQuality: 99 }] }),
      refusal("`gemQuality` must be <= 50 (got 99)."),
    );
    await assert.rejects(
      () => runWhatIfVariants(worker, [{ gem_group: 1, gem_index: 1, gem_level: 99 }]),
      refusal("`gemLevel` must be <= 40 (got 99)."),
    );
    assert.equal(mock.calls.length, 0, "an out-of-range op must reach no engine method");

    const inRange = await runWhatIf(worker, {
      gemGroup: 1,
      gemIndex: 1,
      gemLevel: MAX_GEM_LEVEL,
      gemQuality: MAX_GEM_QUALITY,
    });
    assert.equal(inRange.ok, true);
    const sent = mock.calls.find((call) => call.method === "set_gem");
    assert.deepEqual(sent?.params, {
      group: 1,
      index: 1,
      level: MAX_GEM_LEVEL,
      quality: MAX_GEM_QUALITY,
    });
  });
});
