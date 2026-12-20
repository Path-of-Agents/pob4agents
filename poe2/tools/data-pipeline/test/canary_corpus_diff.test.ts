// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type BuildDiagnoseMetrics,
  compareBuildCorpus,
  compareMetricValue,
  extractBuildMetricsFromDiagnoseJson,
  extractFactCardProbeSnapshot,
  formatCorpusDiffMarkdown,
  parseTapSummary,
  runCorpusDiffCli,
  runFactCardProbesCommand,
} from "../src/canary/corpus_diff.js";

function makeMetrics(
  buildName: string,
  overrides: Partial<BuildDiagnoseMetrics> = {},
): BuildDiagnoseMetrics {
  return {
    buildName,
    ok: true,
    combinedDps: 100_000,
    totalDps: 95_000,
    totalEhp: 25_000,
    life: 2_500,
    spirit: 120,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 30,
    redTextEntries: [],
    ...overrides,
  };
}

describe("corpus_diff dual-engine comparison", () => {
  it("enforces the >0.5% threshold and handles 0 -> >0 and >0 -> 0 boundaries", () => {
    const within = compareMetricValue("combinedDps", 100_000, 100_499, 0.5);
    assert.equal(within.exceedsThreshold, false);

    const exact = compareMetricValue("combinedDps", 100_000, 100_500, 0.5);
    assert.equal(exact.exceedsThreshold, false);

    const drifted = compareMetricValue("combinedDps", 100_000, 100_501, 0.5);
    assert.equal(drifted.exceedsThreshold, true);

    const zeroStable = compareMetricValue("spirit", 0, 0, 0.5);
    assert.equal(zeroStable.exceedsThreshold, false);
    assert.equal(zeroStable.zeroBaselineTransition, false);
    assert.equal(zeroStable.deltaPct, 0);

    const zeroToPositive = compareMetricValue("spirit", 0, 30, 0.5);
    assert.equal(zeroToPositive.exceedsThreshold, true);
    assert.equal(zeroToPositive.zeroBaselineTransition, true);
    assert.equal(zeroToPositive.deltaPct, null);

    const positiveToZero = compareMetricValue("totalEhp", 10_000, 0, 0.5);
    assert.equal(positiveToZero.exceedsThreshold, true);
    assert.equal(positiveToZero.deltaPct, -100);

    for (const [p, c] of [
      [Number.NaN, 100],
      [100, Number.NaN],
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 100],
      [100, Number.POSITIVE_INFINITY],
    ] as const) {
      const nonFinite = compareMetricValue("combinedDps", p, c, 0.5);
      assert.equal(nonFinite.exceedsThreshold, true, `expected drift for (${p}, ${c})`);
      assert.equal(nonFinite.deltaPct, null);
    }

    const nonFiniteReport = compareBuildCorpus(
      [makeMetrics("nf.xml", { combinedDps: Number.POSITIVE_INFINITY })],
      [makeMetrics("nf.xml", { combinedDps: Number.POSITIVE_INFINITY })],
    );
    assert.equal(nonFiniteReport.hasRegressions, true);
    assert.ok(formatCorpusDiffMarkdown(nonFiniteReport).includes("non-finite"));
  });

  it("captures fact_card_probes failures on exit 1 and reports explicit errors on malformed or non-0/1 exits", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-canary-probe-cmd-"));
    try {
      const exit1FailedScript = path.join(tmp, "exit1_failed.mjs");
      fs.writeFileSync(
        exit1FailedScript,
        `process.stdout.write(JSON.stringify({
          totalCards: 40,
          verifiedCount: 38,
          needsReviewCount: 2,
          entries: [
            { results: [{ assertionId: "armour_ratio_10", passed: false }, { assertionId: "ok_card", passed: true }] },
            { results: [{ assertionId: "quest_rewards_table", passed: false }] }
          ]
        }));
        process.exit(1);\n`,
      );
      const snap1 = runFactCardProbesCommand(exit1FailedScript, process.env);
      assert.equal(snap1.totalCards, 40);
      assert.equal(snap1.needsReviewCount, 2);
      assert.deepEqual(snap1.failedAssertionIds, ["armour_ratio_10", "quest_rewards_table"]);
      assert.equal(snap1.error, undefined);

      const exit1BadJsonScript = path.join(tmp, "exit1_bad_json.mjs");
      fs.writeFileSync(exit1BadJsonScript, 'process.stdout.write("not-json"); process.exit(1);\n');
      const snapBadJson = runFactCardProbesCommand(exit1BadJsonScript, process.env);
      assert.deepEqual(snapBadJson.failedAssertionIds, ["__fact_probe_invalid_json__"]);
      assert.ok(snapBadJson.error?.includes("Invalid ground --verify JSON"));

      const exit2Script = path.join(tmp, "exit2.mjs");
      fs.writeFileSync(
        exit2Script,
        'process.stderr.write("fatal cli crash\\n"); process.exit(2);\n',
      );
      const snapExit2 = runFactCardProbesCommand(exit2Script, process.env);
      assert.deepEqual(snapExit2.failedAssertionIds, ["__fact_probe_exit_2__"]);
      assert.ok(snapExit2.error?.includes("fatal cli crash"));

      const regressed = compareBuildCorpus([makeMetrics("a.xml")], [makeMetrics("a.xml")], {
        pinnedFactProbes: snapBadJson,
        candidateFactProbes: snapBadJson,
      });
      assert.equal(regressed.hasRegressions, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports zero regressions when metrics, red-text, live RPCs, and fact probes match", () => {
    const builds = [makeMetrics("a.xml"), makeMetrics("b.xml")];
    const tap = parseTapSummary("ok 1\n# pass 22\n# fail 0\n# skipped 0\n");
    const probes = {
      totalCards: 40,
      verifiedCount: 40,
      needsReviewCount: 0,
      failedAssertionIds: [],
    };
    const report = compareBuildCorpus(builds, builds, {
      pinnedLiveRpc: tap,
      candidateLiveRpc: tap,
      pinnedFactProbes: probes,
      candidateFactProbes: probes,
    });
    assert.equal(report.hasRegressions, false);
    assert.equal(report.driftedBuildCount, 0);
    assert.equal(report.errorBuildCount, 0);
    assert.equal(report.redTextChangedCount, 0);
    assert.equal(report.liveRpcGate.regressed, false);
    assert.deepEqual(report.factCardProbes.newFailures, []);
  });

  it("flags metric drift, red-text changes, new build errors, RPC regression, and probe failures", () => {
    const pinned = [
      makeMetrics("01.xml", { redTextEntries: ["core_suspect|ascendancy|Knight|Old line"] }),
      makeMetrics("02.xml", { spirit: 0 }),
      makeMetrics("03.xml"),
    ];
    const candidate = [
      makeMetrics("01.xml", {
        combinedDps: 103_000,
        redTextEntries: ["core_suspect|ascendancy|Knight|New line"],
      }),
      makeMetrics("02.xml", { spirit: 100 }),
      makeMetrics("03.xml", { ok: false, error: "Lua crash on load" }),
    ];
    const report = compareBuildCorpus(pinned, candidate, {
      pinnedLiveRpc: { passed: 22, failed: 0, skipped: 0, ok: true },
      candidateLiveRpc: { passed: 21, failed: 1, skipped: 0, ok: false },
      pinnedFactProbes: {
        totalCards: 40,
        verifiedCount: 40,
        needsReviewCount: 0,
        failedAssertionIds: [],
      },
      candidateFactProbes: {
        totalCards: 40,
        verifiedCount: 39,
        needsReviewCount: 1,
        failedAssertionIds: ["quest_rewards_table_present"],
      },
    });

    assert.equal(report.hasRegressions, true);
    assert.equal(report.driftedBuildCount, 3);
    assert.equal(report.errorBuildCount, 1);
    assert.equal(report.redTextChangedCount, 1);
    assert.equal(report.liveRpcGate.regressed, true);
    assert.deepEqual(report.factCardProbes.newFailures, ["quest_rewards_table_present"]);

    const b1 = report.builds[0];
    assert.ok(b1 !== undefined);
    assert.deepEqual(b1.addedRedText, ["core_suspect|ascendancy|Knight|New line"]);
    assert.deepEqual(b1.removedRedText, ["core_suspect|ascendancy|Knight|Old line"]);
    assert.equal(report.builds[2]?.newError, true);

    const md = formatCorpusDiffMarkdown(report);
    assert.ok(md.includes("combinedDps"));
    assert.ok(md.includes("0 -> non-zero"));
    assert.ok(md.includes("ERROR"));
    assert.ok(md.includes("quest_rewards_table_present"));
  });

  it("extracts metrics and fact card probes safely from JSON payloads", () => {
    const metrics = extractBuildMetricsFromDiagnoseJson("sample.xml", {
      summary: {
        primaryDps: 5000,
        totalEhp: 12000,
        life: 1800,
        spirit: 100,
        offence: { CombinedDPS: 6200, TotalDPS: 5800 },
      },
      audit: {
        resistances: {
          elements: {
            Fire: { final: 75 },
            Cold: { final: 75 },
            Lightning: { final: 70 },
            Chaos: { final: 20 },
          },
        },
        unsupportedMods: {
          coreSuspects: [
            {
              tier: "core_suspect",
              sourceKind: "skill_loop",
              sourceName: "Squire",
              line: "Unsimulated",
            },
          ],
          impactful: [],
          lowRelevance: [],
        },
      },
    });
    assert.equal(metrics.ok, true);
    assert.equal(metrics.combinedDps, 6200);
    assert.equal(metrics.lightningRes, 70);
    assert.deepEqual(metrics.redTextEntries, ["core_suspect|skill_loop|Squire|Unsimulated"]);

    const bad = extractBuildMetricsFromDiagnoseJson("broken.xml", { ok: true });
    assert.equal(bad.ok, false);

    const probeSnap = extractFactCardProbeSnapshot({
      totalCards: 2,
      verifiedCount: 1,
      needsReviewCount: 1,
      entries: [
        { results: [{ assertionId: "ok_1", passed: true }] },
        {
          results: [
            { assertionId: "fail_1", passed: false },
            { assertionId: "skip_1", passed: false, skipped: true },
          ],
        },
      ],
    });
    assert.deepEqual(probeSnap.failedAssertionIds, ["fail_1"]);
    assert.equal(runCorpusDiffCli(["--unknown-flag"]), 2);
  });

  it("fails loud with hasRegressions=true when explicit RPC TAP files are missing or unreadable", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-canary-missing-tap-"));
    try {
      const corpusDir = path.join(tmp, "corpus");
      const engineDir = path.join(tmp, "engine");
      fs.mkdirSync(corpusDir, { recursive: true });
      fs.mkdirSync(engineDir, { recursive: true });
      const fakeCli = path.join(tmp, "fake_cli.mjs");
      fs.writeFileSync(
        fakeCli,
        "process.stdout.write(JSON.stringify({ totalCards: 1, verifiedCount: 1, needsReviewCount: 0, entries: [] }));\n",
      );
      const validTap = path.join(tmp, "valid.tap");
      fs.writeFileSync(validTap, "ok 1\n# pass 22\n# fail 0\n# skipped 0\n");

      const missingPinJson = path.join(tmp, "missing-pin.json");
      const missingPinMd = path.join(tmp, "missing-pin.md");
      const missingPinGh = path.join(tmp, "missing-pin.gh");
      const pinCode = runCorpusDiffCli([
        "--pinned-engine",
        engineDir,
        "--candidate-engine",
        engineDir,
        "--corpus-dir",
        corpusDir,
        "--cli-entry",
        fakeCli,
        "--pinned-rpc-tap",
        path.join(tmp, "does-not-exist-pinned.tap"),
        "--candidate-rpc-tap",
        validTap,
        "--json-out",
        missingPinJson,
        "--md-out",
        missingPinMd,
        "--github-output",
        missingPinGh,
      ]);
      assert.equal(pinCode, 0);
      const pinReport: unknown = JSON.parse(fs.readFileSync(missingPinJson, "utf8"));
      assert.equal(
        typeof pinReport === "object" &&
          pinReport !== null &&
          "hasRegressions" in pinReport &&
          pinReport.hasRegressions,
        true,
      );
      assert.ok(fs.readFileSync(missingPinGh, "utf8").includes("has_regressions=true"));
      assert.ok(fs.readFileSync(missingPinMd, "utf8").includes("Unreadable --pinned-rpc-tap"));

      const missingCandJson = path.join(tmp, "missing-cand.json");
      const candCode = runCorpusDiffCli([
        "--pinned-engine",
        engineDir,
        "--candidate-engine",
        engineDir,
        "--corpus-dir",
        corpusDir,
        "--cli-entry",
        fakeCli,
        "--pinned-rpc-tap",
        validTap,
        "--candidate-rpc-tap",
        path.join(tmp, "does-not-exist-candidate.tap"),
        "--json-out",
        missingCandJson,
      ]);
      assert.equal(candCode, 0);
      const candReport: unknown = JSON.parse(fs.readFileSync(missingCandJson, "utf8"));
      assert.equal(
        typeof candReport === "object" &&
          candReport !== null &&
          "hasRegressions" in candReport &&
          candReport.hasRegressions,
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ships 6 clean anonymized PoE2 1.0 canary corpus XML builds", () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const corpusDir = path.resolve(thisDir, "..", "..", "fixtures", "canary_corpus");
    const files = fs
      .readdirSync(corpusDir)
      .filter((f) => f.endsWith(".xml"))
      .sort((a, b) => a.localeCompare(b));
    assert.equal(files.length, 6, `expected 6 canary corpus XMLs, found ${files.length}`);

    const classes = new Set<string>();
    const localPathRe = /(?:[A-Za-z]:[/\\]|\/(?:Users|home)\/)/;
    for (const file of files) {
      const xml = fs.readFileSync(path.join(corpusDir, file), "utf8");
      assert.ok(xml.includes("<PathOfBuilding2>"), `${file} missing <PathOfBuilding2>`);
      assert.ok(xml.includes('treeVersion="1_0"'), `${file} must target 1_0 treeVersion`);
      assert.equal(localPathRe.test(xml), false, `${file} must not contain local paths`);
      const cls = /className="([^"]+)"/.exec(xml)?.[1];
      const asc = /ascendClassName="([^"]+)"/.exec(xml)?.[1];
      assert.ok(cls !== undefined && asc !== undefined, `${file} missing class/ascendancy`);
      classes.add(`${cls}/${asc}`);
    }
    assert.equal(classes.size, 6, "each canary corpus XML should cover a distinct ascendancy");
  });
});
