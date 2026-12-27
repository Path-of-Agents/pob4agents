// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import type { SspV2PlanReport, SspV2ProfileId, SspV2RoutePlan } from "@pob4agents/craft";
import { formatCraftV2Markdown } from "../src/cli/commands/craft/ssp_v2_format.js";
import { captureCli } from "./support/cli.js";

function makeRoute(
  profileId: SspV2ProfileId,
  expectedCostEx: number,
  expectedClicks = 10,
): SspV2RoutePlan {
  return {
    profileId,
    profileLabel: profileId,
    expectedCostEx,
    expectedCostDiv: null,
    p50CostEx: expectedCostEx,
    p80CostEx: expectedCostEx,
    p95CostEx: expectedCostEx,
    expectedClicks,
    expectedRestarts: 1,
    restartRate: 0.1,
    gateTier: "best",
    exceedsHumanGate: false,
    gateNotes: [],
    converged: true,
    playbookComplete: true,
    weightConfidence: "verified_community",
    policySteps: [],
    riskSummary: [],
  };
}

function makeReport(
  routes: readonly SspV2RoutePlan[],
  recommendedProfile: SspV2ProfileId | null = "safe_steady",
): SspV2PlanReport {
  return {
    ok: true,
    game: "poe2",
    engine: "ssp_v2",
    patch: "1.0.0",
    baseType: "Kamasan Tiara",
    baseSlug: "Helmets_int",
    ilvl: 82,
    mustHaveTargets: ["+(150-174) to maximum Life (<=T1)"],
    flexibleGoalsSummary: [],
    gateConfig: {
      stepProbGate: 0.1,
      minFallbackActionsPerState: 3,
      maxExpectedRestarts: 30,
      maxExpectedClicks: 150,
      secondaryMaxExpectedRestarts: 100,
      secondaryMaxExpectedClicks: 1000,
    },
    jackpotEnabled: false,
    jackpotValuationSource: "none",
    finisherApplied: false,
    feasible: true,
    infeasibleReason: null,
    graphStats: {
      forwardReachableCount: 10,
      backwardViableCount: 10,
      intersectionStateCount: 10,
      prunedDeadEnds: 0,
      gatedOutActions: 0,
      fallbackExemptStates: 0,
      jackpotBranchesActive: 0,
      truncated: false,
    },
    recommendedProfile,
    verdict: "craft",
    routes,
    rejectedAlternatives: [],
    buyPriceEx: null,
    buyVsCraft: null,
    fracturedComparison: null,
    modelNotes: [],
    warnings: [],
  };
}

describe("craft plan-v2 min_clicks high-cost Markdown hint", () => {
  it("emits cost efficiency hint when min_clicks / min_cost >= 2x (including ~17x) in ZH and EN", () => {
    const report17x = makeReport([
      makeRoute("safe_steady", 32.2, 30.4),
      makeRoute("min_cost", 32.2, 30.4),
      makeRoute("min_clicks", 538.8, 8.7),
    ]);
    const zh17 = formatCraftV2Markdown(report17x, "PoE2 Crafting Hypergraph SSP Plan (v2)", {
      lang: "zh-CN",
    });
    assert.ok(zh17.includes("[性价比提示]"), `expected ZH cost hint, got:\n${zh17}`);
    assert.ok(zh17.includes("16.7x"), `expected ratio 16.7x, got:\n${zh17}`);
    assert.ok(zh17.includes("`min_cost`"));
    assert.ok(zh17.includes("`safe_steady`"));

    const en17 = formatCraftV2Markdown(report17x, "PoE2 Crafting Hypergraph SSP Plan (v2)", {
      lang: "en",
    });
    assert.ok(en17.includes("[Cost note]"), `expected EN cost hint, got:\n${en17}`);
    assert.ok(en17.includes("16.7x"));
    assert.ok(en17.includes("`min_cost`"));

    // Exact 2.0x boundary triggers the hint
    const report2x = makeReport([
      makeRoute("safe_steady", 50.0),
      makeRoute("min_cost", 50.0),
      makeRoute("min_clicks", 100.0),
    ]);
    const zh2 = formatCraftV2Markdown(report2x, "Test Plan", { lang: "zh-CN" });
    assert.ok(zh2.includes("[性价比提示]"));
    assert.ok(zh2.includes("2.0x"));

    // When min_clicks itself is recommendedProfile, do not suggest preferring min_clicks
    const reportRecClicks = makeReport(
      [makeRoute("min_cost", 20.0), makeRoute("min_clicks", 80.0)],
      "min_clicks",
    );
    const zhRecClicks = formatCraftV2Markdown(reportRecClicks, "Test Plan", { lang: "zh-CN" });
    assert.ok(zhRecClicks.includes("[性价比提示]"));
    assert.ok(zhRecClicks.includes("常规预算优先参考 `min_cost`。"));
  });

  it("omits hint when ratio < 2x, minCost <= 0, non-finite cost, or a route is missing", () => {
    const cases: readonly SspV2PlanReport[] = [
      makeReport([
        makeRoute("safe_steady", 32.0),
        makeRoute("min_cost", 32.0),
        makeRoute("min_clicks", 63.9),
      ]),
      makeReport([makeRoute("min_cost", 0), makeRoute("min_clicks", 100)]),
      makeReport([makeRoute("min_cost", -5), makeRoute("min_clicks", 100)]),
      makeReport([makeRoute("min_cost", 10), makeRoute("min_clicks", Number.POSITIVE_INFINITY)]),
      makeReport([makeRoute("min_cost", Number.NaN), makeRoute("min_clicks", 100)]),
      makeReport([makeRoute("safe_steady", 32.0), makeRoute("min_cost", 32.0)]),
      makeReport([makeRoute("safe_steady", 32.0), makeRoute("min_clicks", 500.0)]),
      makeReport([]),
    ];

    for (const rep of cases) {
      const zh = formatCraftV2Markdown(rep, "Test Plan", { lang: "zh-CN" });
      const en = formatCraftV2Markdown(rep, "Test Plan", { lang: "en" });
      assert.equal(zh.includes("[性价比提示]"), false, `unexpected ZH hint:\n${zh}`);
      assert.equal(en.includes("[Cost note]"), false, `unexpected EN hint:\n${en}`);
    }
  });

  it("emits Markdown hint on live craft plan-v2 ~17x case without altering --json schema", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-craft-hint-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const mdRes = await captureCli(
        ["craft", "plan-v2", "--base", "Kamasan Tiara", "--ilvl", "82", "--want", "Life"],
        { env },
      );
      assert.equal(mdRes.code, 0, mdRes.stderr || mdRes.stdout);
      assert.ok(
        mdRes.stdout.includes("[性价比提示]"),
        `expected cost hint in plan-v2 Markdown:\n${mdRes.stdout}`,
      );

      const enMdRes = await captureCli(
        ["craft", "plan-v2", "--base", "Kamasan Tiara", "--ilvl", "82", "--want", "Life"],
        { env: { ...env, POB2_LANG: "en" } },
      );
      assert.equal(enMdRes.code, 0, enMdRes.stderr || enMdRes.stdout);
      assert.ok(
        enMdRes.stdout.includes("[Cost note]"),
        `expected EN cost hint in plan-v2 Markdown:\n${enMdRes.stdout}`,
      );

      const jsonRes = await captureCli(
        ["craft", "plan-v2", "--base", "Kamasan Tiara", "--ilvl", "82", "--want", "Life", "--json"],
        { env },
      );
      assert.equal(jsonRes.code, 0, jsonRes.stderr || jsonRes.stdout);
      const parsed: unknown = JSON.parse(jsonRes.stdout);
      assert.ok(isRecord(parsed));
      assert.equal(parsed.ok, true);
      assert.equal(parsed.engine, "ssp_v2");
      assert.equal("minClicksCostHint" in parsed, false);
      assert.equal("costEfficiencyNote" in parsed, false);
      assert.ok(Array.isArray(parsed.routes) && parsed.routes.length === 3);
      const minCost = parsed.routes.find((r) => isRecord(r) && r.profileId === "min_cost");
      const minClicks = parsed.routes.find((r) => isRecord(r) && r.profileId === "min_clicks");
      assert.ok(isRecord(minCost) && typeof minCost.expectedCostEx === "number");
      assert.ok(isRecord(minClicks) && typeof minClicks.expectedCostEx === "number");
      assert.ok(minClicks.expectedCostEx / minCost.expectedCostEx >= 2);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("renders Why-A-beats-B rejectedAlternatives in plan-v2 and next-v2 Markdown/JSON within 16KB budget and omits when empty", async () => {
    const emptyZh = formatCraftV2Markdown(makeReport([makeRoute("safe_steady", 10.0)]), "Test", {
      lang: "zh-CN",
    });
    const emptyEn = formatCraftV2Markdown(makeReport([makeRoute("safe_steady", 10.0)]), "Test", {
      lang: "en",
    });
    assert.equal(emptyZh.includes("为什么选 A 不选 B"), false);
    assert.equal(emptyEn.includes("Why A Beats B"), false);

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-craft-why-ab-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      const planJson = await captureCli(
        [
          "craft",
          "plan-v2",
          "--base",
          "Attuned Wand",
          "--ilvl",
          "82",
          "--want",
          "T2 Gain Extra Lightning Damage",
          "--want",
          "T2 Cast Speed",
          "--sims",
          "60",
          "--json",
        ],
        { env },
      );
      assert.equal(planJson.code, 0, planJson.stderr || planJson.stdout);
      assert.ok(
        Buffer.byteLength(planJson.stdout, "utf8") <= 16_384,
        `plan-v2 JSON exceeded 16KB budget: ${Buffer.byteLength(planJson.stdout, "utf8")}B`,
      );
      const planObj: unknown = JSON.parse(planJson.stdout);
      assert.ok(isRecord(planObj) && Array.isArray(planObj.rejectedAlternatives));
      assert.ok(
        planObj.rejectedAlternatives.length >= 1 && planObj.rejectedAlternatives.length <= 2,
      );

      const rareHelmet = [
        "Item Class: Helmets",
        "Rarity: Rare",
        "Blight Crown",
        "Kamasan Tiara",
        "--------",
        "Item Level: 82",
        "--------",
        "+82 to maximum Life",
        "+38% to Fire Resistance",
        "+34% to Cold Resistance",
      ].join("\n");

      const nextMdZh = await captureCli(
        ["craft", "next-v2", "--text", rareHelmet, "--want", "Life", "--sims", "40"],
        { env },
      );
      assert.equal(nextMdZh.code, 0, nextMdZh.stderr || nextMdZh.stdout);
      assert.ok(nextMdZh.stdout.includes("为什么选 A 不选 B"), nextMdZh.stdout);
      assert.ok(nextMdZh.stdout.includes("止损换白底重开"), nextMdZh.stdout);
      assert.ok(nextMdZh.stdout.includes("继续 崇高石"), nextMdZh.stdout);
      // Identical hitProbability/poolWeightShare (0.88% vs 0.88%) must not repeat both percentages
      assert.equal(nextMdZh.stdout.includes("0.88%，池权重占比 0.88%"), false, nextMdZh.stdout);
      // Distinct 3-choice unveil hitProbability (2.08%) vs poolWeightShare (0.69%) stays shown
      assert.ok(nextMdZh.stdout.includes("2.08%，池权重占比 0.69%"), nextMdZh.stdout);

      const nextMdEn = await captureCli(
        ["craft", "next-v2", "--text", rareHelmet, "--want", "Life", "--sims", "40"],
        { env: { ...env, POB2_LANG: "en" } },
      );
      assert.equal(nextMdEn.code, 0, nextMdEn.stderr || nextMdEn.stdout);
      assert.ok(nextMdEn.stdout.includes("Why A Beats B"), nextMdEn.stdout);
      assert.ok(nextMdEn.stdout.includes("Restart on fresh base"), nextMdEn.stdout);
      assert.equal(nextMdEn.stdout.includes("0.88%, pool share 0.88%"), false, nextMdEn.stdout);

      const nextJson = await captureCli(
        ["craft", "next-v2", "--text", rareHelmet, "--want", "Life", "--sims", "40", "--json"],
        { env },
      );
      assert.equal(nextJson.code, 0, nextJson.stderr || nextJson.stdout);
      assert.ok(
        Buffer.byteLength(nextJson.stdout, "utf8") <= 16_384,
        `next-v2 JSON exceeded 16KB budget: ${Buffer.byteLength(nextJson.stdout, "utf8")}B`,
      );
      const nextObj: unknown = JSON.parse(nextJson.stdout);
      assert.ok(isRecord(nextObj) && Array.isArray(nextObj.rejectedAlternatives));
      assert.ok(
        nextObj.rejectedAlternatives.length >= 1 && nextObj.rejectedAlternatives.length <= 2,
      );
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
