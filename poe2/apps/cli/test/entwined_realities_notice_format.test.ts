// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatEntwinedRealitiesOverrideNotice } from "@pob4agents/game-data";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { formatTreeInspectMarkdown } from "../src/cli/commands/builds/tree_format.js";

describe("CLI targeted Entwined Realities 1.0.1 preview notice formatting", () => {
  it("appends 1-line notice to summary and tree markdown only when entwinedRealitiesNotice is present", () => {
    const notice = formatEntwinedRealitiesOverrideNotice("zh");
    const baseSummary = {
      build: { level: 90, className: "Druid", ascendClassName: "Oracle" },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 50000,
      totalEhp: 20000,
      life: 2500,
      spirit: 100,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 0 },
      warnings: [],
    };
    const mdWithout = formatSummaryMarkdown(baseSummary, undefined, "zh");
    const mdWith = formatSummaryMarkdown(
      { ...baseSummary, entwinedRealitiesOverrideActive: true, entwinedRealitiesNotice: notice },
      undefined,
      "zh",
    );
    assert.equal(mdWithout.includes("1.0.1 preview"), false);
    assert.equal(mdWith, `${mdWithout}\n- [1.0.1 preview] ${notice}`);

    const baseTree = {
      className: "Druid",
      ascendClassName: "Oracle",
      allocatedCount: 20,
      ascendancyNotables: [],
      keystones: [],
    };
    const treeWithout = formatTreeInspectMarkdown(baseTree, "zh");
    const treeWith = formatTreeInspectMarkdown(
      { ...baseTree, entwinedRealitiesOverrideActive: true, entwinedRealitiesNotice: notice },
      "zh",
    );
    assert.equal(treeWithout.includes("1.0.1 preview"), false);
    assert.equal(treeWith, `${treeWithout}\n- [1.0.1 preview] ${notice}`);

    // Traditional Chinese (zh-TW) notice formatting
    const noticeTw = formatEntwinedRealitiesOverrideNotice("zh-TW");
    assert.ok(noticeTw.includes("先知") && noticeTw.includes("虛實交織"));
    const mdTw = formatSummaryMarkdown(
      { ...baseSummary, entwinedRealitiesOverrideActive: true, entwinedRealitiesNotice: noticeTw },
      undefined,
      "zh-TW",
    );
    assert.ok(mdTw.endsWith(`\n- [1.0.1 preview] ${noticeTw}`));
    const treeTw = formatTreeInspectMarkdown(
      { ...baseTree, entwinedRealitiesOverrideActive: true, entwinedRealitiesNotice: noticeTw },
      "zh-TW",
    );
    assert.ok(treeTw.endsWith(`\n- [1.0.1 preview] ${noticeTw}`));
  });
});
