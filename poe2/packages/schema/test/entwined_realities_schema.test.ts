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

describe("SummaryOutputSchema Entwined Realities preview notice fields", () => {
  it("preserves optional entwinedRealitiesOverrideActive and entwinedRealitiesNotice through parse round-trip", () => {
    const notice =
      "PoE2 1.0.1 preview active: Entwined Realities keystone jump radius is modeled as Very Large (1260).";
    const parsed = SummaryOutputSchema.parse({
      ...BASE_SUMMARY_PAYLOAD,
      entwinedRealitiesOverrideActive: true,
      entwinedRealitiesNotice: notice,
      engineDiagnostics: EngineDiagnosticsSchema.parse({
        ok: true,
        game: "poe2",
        entwinedRealitiesShield: {
          installed: true,
          overrideActive: true,
          retired: false,
          upstreamRadiusIndex: 2,
          effectiveRadiusIndex: 4,
          allocatedInBuild: true,
          unallocKeystoneOrphansPruned: 0,
          reason: "preview_override_active",
        },
      }),
    });

    assert.equal(parsed.entwinedRealitiesOverrideActive, true);
    assert.equal(parsed.entwinedRealitiesNotice, notice);
    assert.equal(parsed.engineDiagnostics?.entwinedRealitiesShield?.effectiveRadiusIndex, 4);
  });

  it("allows omitting both fields and rejects false or empty notice values", () => {
    const omitted = SummaryOutputSchema.parse(BASE_SUMMARY_PAYLOAD);
    assert.equal(omitted.entwinedRealitiesOverrideActive, undefined);
    assert.equal(omitted.entwinedRealitiesNotice, undefined);
    assert.equal(Object.hasOwn(omitted, "entwinedRealitiesOverrideActive"), false);
    assert.equal(Object.hasOwn(omitted, "entwinedRealitiesNotice"), false);

    assert.equal(
      SummaryOutputSchema.safeParse({
        ...BASE_SUMMARY_PAYLOAD,
        entwinedRealitiesOverrideActive: false,
      }).success,
      false,
    );
    assert.equal(
      SummaryOutputSchema.safeParse({
        ...BASE_SUMMARY_PAYLOAD,
        entwinedRealitiesNotice: "",
      }).success,
      false,
    );
  });
});
