// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { z } from "zod";
import {
  DAEMON_RPC_PARAMS,
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
  EXTREME_SCHEMA_VERSION,
  type ExtremeOutput,
  ExtremeOutputSchema,
  type ExtremeProfile,
  type ExtremeProfileSchema,
  type ExtremeUserOverrides,
  ExtremeUserOverridesSchema,
} from "../src/index.js";

type SameKeys<A, B> = [keyof A] extends [keyof B]
  ? [keyof B] extends [keyof A]
    ? {
        [K in keyof A & keyof B]-?: Same<NonNullable<A[K]>, NonNullable<B[K]>>;
      }[keyof A & keyof B] extends true
      ? true
      : false
    : false
  : false;

type Same<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? [A] extends [readonly (infer EA)[]]
      ? [B] extends [readonly (infer EB)[]]
        ? Same<NonNullable<EA>, NonNullable<EB>>
        : false
      : [A] extends [object]
        ? SameKeys<A, B>
        : true
    : false
  : false;

const extremeTypesMatch: readonly true[] = [
  true satisfies Same<ExtremeProfile, z.infer<typeof ExtremeProfileSchema>>,
  true satisfies Same<ExtremeUserOverrides, z.infer<typeof ExtremeUserOverridesSchema>>,
  true satisfies Same<ExtremeOutput, z.infer<typeof ExtremeOutputSchema>>,
];

describe("extreme mode strict schemas and Same<> equality", () => {
  it("enforces compile-time Same<> equality and strict round-trip validation", () => {
    assert.equal(extremeTypesMatch.length, 3);
    const sample: ExtremeOutput = {
      ok: true,
      game: "poe2",
      schemaVersion: EXTREME_SCHEMA_VERSION,
      mode: "extreme",
      experimental: true,
      experimentalWarning: EXTREME_EXPERIMENTAL_WARNING_EN,
      experimentalWarningZh: EXTREME_EXPERIMENTAL_WARNING_ZH,
      targetSlot: "main",
      profile: "budget",
      gate: { required: false, coreCount: 0, gateKey: null, state: "CLEAR" },
      hygiene: {
        sourceSlot: "main",
        sourceSha256Before: "abc123",
        sourceSha256After: "abc123",
        sourceUnmodified: true,
        cloneGroupsDetected: 0,
        cloneGroupsRemoved: 0,
        cloneRemovalDeltas: [],
        customModifierBlocks: [],
        missingUniqueMetadata: [],
        injectedAllocates: [],
        preservedRawTags: [],
        ascendancyLocks: [],
        poolExclusions: [],
        warnings: [],
      },
      triggerModel: {
        kind: "standard",
        skillName: "Arc",
        avgHit: 1000,
        rawPanelDps: 2000,
        modeledRealDps: 2000,
        cappedByMinUseTime: false,
        notes: [],
      },
      engineMissingGems: [],
      shadowConfigs: [],
      baseline: {
        dps: 2000,
        ehp: 10000,
        life: 2500,
        energyShield: 0,
        mana: 500,
        spiritUnreserved: 30,
        hardFloorsMet: true,
        className: "Witch",
        ascendClassName: "Infernalist",
        level: 90,
        maxWeaponSets: 2,
        lockedBridgeNodeIds: [],
        buildProfileTags: ["Spell", "lightning"],
        verisiumAnvilAlerts: [],
      },
      tiers: [],
      vetoLedger: [],
      nonLinearOverlays: [],
      exportPlaceholders: [],
      inGameChecks: [],
      convergence: {
        roundsExecuted: 1,
        maxRounds: 3,
        elapsedSeconds: 0.5,
        maxSeconds: 180,
        stoppedReason: "converged",
        finalMarginalGainPct: 0,
      },
      priceSnapshot: {
        enabled: false,
        statusOption: "securable",
        priceSnapshotAt: "2026-12-21T00:00:00.000Z",
      },
      warnings: [],
    };
    assert.deepEqual(ExtremeOutputSchema.parse(sample), sample);
    assert.throws(() => ExtremeOutputSchema.parse({ ...sample, unexpectedKey: true }));
    assert.throws(() =>
      ExtremeOutputSchema.parse({
        ...sample,
        priceSnapshot: { ...sample.priceSnapshot, enabled: true },
      }),
    );
    assert.throws(() => ExtremeUserOverridesSchema.parse({ extra: 1 }));
    assert.equal(DAEMON_RPC_PARAMS.extreme.safeParse({ budget_div: -5 }).success, false);
    assert.equal(DAEMON_RPC_PARAMS.extreme.safeParse({ budget_div: 0 }).success, true);
    assert.equal(
      DAEMON_RPC_PARAMS.extreme.safeParse({
        export_formats: ["code", "build"],
        apply: true,
        apply_tier: "balanced",
        realm: "intl",
      }).success,
      true,
    );
    assert.equal(
      DAEMON_RPC_PARAMS.extreme.safeParse({ export_formats: ["invalid"] }).success,
      false,
    );
  });
});
