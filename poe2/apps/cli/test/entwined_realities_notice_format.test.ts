// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io_format.js";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { formatTreeInspectMarkdown } from "../src/cli/commands/builds/tree_format.js";

describe("CLI Entwined Realities (#32905) <0.28.0 engine warning formatting", () => {
  it("renders non-silent <0.28.0 upgrade warning on summary, tree, and load markdown while emitting zero warnings on v0.28.1", () => {
    const warnMsg =
      "Loaded PoB2 engine reports Entwined Realities (#32905) radiusIndex=2 (<4, Very Large 1260) on treeVersion=1_0; PoB2 <0.28.0 drops jump-allocated nodes outside Medium radius. Run `pob2 update` to upgrade to PoB2 >= 0.28.0.";
    const engineWarning = {
      issue: "#32905",
      code: "entwined_realities_radius_below_very_large",
      severity: "warning",
      message: warnMsg,
    };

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
    const mdHealthy = formatSummaryMarkdown(
      {
        ...baseSummary,
        engineDiagnostics: {
          entwinedRealitiesShield: {
            installed: true,
            retired: true,
            upstreamRadiusIndex: 4,
            effectiveRadiusIndex: 4,
            reason: "upstream_very_large",
          },
          engineWarnings: [],
        },
      },
      undefined,
      "en",
    );
    assert.equal(mdHealthy.includes("#32905"), false);
    assert.equal(mdHealthy.includes("pob2 update"), false);

    // Summary surfaces warning from engineWarnings and deduplicates against shield fallback
    const mdWithWarn = formatSummaryMarkdown(
      {
        ...baseSummary,
        engineDiagnostics: {
          entwinedRealitiesShield: {
            installed: true,
            retired: false,
            upstreamRadiusIndex: 2,
            effectiveRadiusIndex: 2,
            reason: "upstream_below_very_large",
            warning: warnMsg,
          },
          engineWarnings: [engineWarning],
        },
      },
      undefined,
      "en",
    );
    assert.equal(mdWithWarn.split(warnMsg).length - 1, 1);
    assert.ok(mdWithWarn.includes(`- [engine] ${warnMsg}`));

    // Summary fallback synthesizes upgrade warning from entwinedRealitiesShield even if engineWarnings is empty
    const mdFallback = formatSummaryMarkdown(
      {
        ...baseSummary,
        engineDiagnostics: {
          entwinedRealitiesShield: {
            installed: true,
            retired: false,
            upstreamRadiusIndex: null,
            reason: "upstream_radius_unreadable",
          },
          engineWarnings: [],
        },
      },
      undefined,
      "en",
    );
    assert.ok(mdFallback.includes("- [engine]") && mdFallback.includes("pob2 update"));

    // Tree markdown surfaces engineWarnings cleanly
    const baseTree = {
      className: "Druid",
      ascendClassName: "Oracle",
      allocatedCount: 20,
      ascendancyNotables: [],
      keystones: [],
    };
    const treeHealthy = formatTreeInspectMarkdown(baseTree, "en");
    assert.equal(treeHealthy.includes("#32905"), false);
    const treeWithWarn = formatTreeInspectMarkdown(
      { ...baseTree, engineWarnings: [engineWarning] },
      "en",
    );
    assert.ok(treeWithWarn.includes(`- [engine] ${warnMsg}`));

    // Load markdown surfaces engineWarnings cleanly
    const loadWithWarn = formatLoadMarkdown(
      {
        buildInfo: { level: 90, className: "Druid", ascendClassName: "Oracle" },
        engineWarnings: [engineWarning],
      },
      "main",
      "en",
    );
    assert.ok(loadWithWarn.includes(`- [engine] ${warnMsg}`));
  });
});
