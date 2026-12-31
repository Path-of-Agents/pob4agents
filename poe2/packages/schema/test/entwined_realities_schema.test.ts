// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EngineDiagnosticsSchema, SummaryOutputSchema } from "@pob4agents/schema";

const SAMPLE_BUILD_INFO = {
  level: 90,
  classId: 11,
  className: "Druid",
  ascendClassName: "Oracle",
  treeVersion: "1_0",
} as const;

const BASE_SUMMARY_PAYLOAD = {
  ok: true as const,
  game: "poe2" as const,
  build: SAMPLE_BUILD_INFO,
  primaryDpsKey: "CombinedDPS",
  primaryDps: 42000,
  totalEhp: 18500,
  life: 2800,
  spirit: 100,
  offence: { CombinedDPS: 42000 },
  defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 30 },
  warnings: [] as const,
};

describe("SummaryOutputSchema and EngineDiagnosticsSchema Entwined Realities diagnostics", () => {
  it("preserves retired v0.28.1 and <0.28.0 warning diagnostics through parse round-trip", () => {
    const warnMsg =
      "Loaded PoB2 engine reports Entwined Realities (#32905) radiusIndex=2 (<4, Very Large 1260) on treeVersion=1_0; PoB2 <0.28.0 drops jump-allocated nodes outside Medium radius. Run `pob2 update` to upgrade to PoB2 >= 0.28.0.";
    const parsedLegacy = SummaryOutputSchema.parse({
      ...BASE_SUMMARY_PAYLOAD,
      engineDiagnostics: EngineDiagnosticsSchema.parse({
        ok: true,
        game: "poe2",
        entwinedRealitiesShield: {
          installed: true,
          overrideActive: false,
          retired: false,
          upstreamRadiusIndex: 2,
          effectiveRadiusIndex: 2,
          allocatedInBuild: true,
          unallocKeystoneOrphansPruned: 0,
          orphanPruneGuardActive: true,
          reason: "upstream_below_very_large",
          warning: warnMsg,
        },
        engineWarnings: [
          {
            issue: "#32905",
            code: "entwined_realities_radius_below_very_large",
            severity: "warning",
            message: warnMsg,
          },
        ],
      }),
    });

    assert.equal(parsedLegacy.engineDiagnostics?.entwinedRealitiesShield?.retired, false);
    assert.equal(parsedLegacy.engineDiagnostics?.entwinedRealitiesShield?.upstreamRadiusIndex, 2);
    assert.equal(parsedLegacy.engineDiagnostics?.entwinedRealitiesShield?.warning, warnMsg);
    assert.equal(parsedLegacy.engineDiagnostics?.engineWarnings?.length, 1);

    const parsedV28 = SummaryOutputSchema.parse({
      ...BASE_SUMMARY_PAYLOAD,
      engineDiagnostics: EngineDiagnosticsSchema.parse({
        ok: true,
        game: "poe2",
        entwinedRealitiesShield: {
          installed: true,
          overrideActive: false,
          retired: true,
          upstreamRadiusIndex: 4,
          effectiveRadiusIndex: 4,
          allocatedInBuild: true,
          unallocKeystoneOrphansPruned: 1,
          orphanPruneGuardActive: true,
          reason: "upstream_very_large",
        },
      }),
    });
    assert.equal(parsedV28.engineDiagnostics?.entwinedRealitiesShield?.retired, true);
    assert.equal(parsedV28.engineDiagnostics?.entwinedRealitiesShield?.effectiveRadiusIndex, 4);
  });

  it("allows omitting engineDiagnostics and rejects empty shield warning string", () => {
    const omitted = SummaryOutputSchema.parse(BASE_SUMMARY_PAYLOAD);
    assert.equal(omitted.engineDiagnostics, undefined);

    assert.equal(
      EngineDiagnosticsSchema.safeParse({
        ok: true,
        game: "poe2",
        entwinedRealitiesShield: {
          installed: true,
          retired: false,
          warning: "",
        },
      }).success,
      false,
    );
  });
});
