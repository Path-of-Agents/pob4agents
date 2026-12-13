// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { compactDigestSummary, diffDigest } from "@pob4agents/lua-bridge";
import { digestFromStats } from "../src/snapshot/digest.js";

const NIGHTGUARD_KEYS = ["Nightguard", "ReservedNightguard", "UnreservedNightguard"] as const;

describe("@pob4agents/lua-bridge Nightguard snapshot digest & diff boundaries", () => {
  it("exposes Nightguard fields in compactDigestSummary when Nightguard > 0 and omits them for 0, undefined, NaN, and negative values", () => {
    const activeCases: ReadonlyArray<{
      readonly label: string;
      readonly reserved: number;
      readonly unreserved: number;
    }> = [
      { label: "Nightguard=600 with ReservedNightguard=0", reserved: 0, unreserved: 600 },
      { label: "Nightguard=600 with ReservedNightguard=30", reserved: 30, unreserved: 570 },
    ];

    for (const tc of activeCases) {
      const digest = digestFromStats({
        CombinedDPS: 12000,
        TotalEHP: 25000,
        Life: 2000,
        Spirit: 0,
        Nightguard: 600,
        ReservedNightguard: tc.reserved,
        UnreservedNightguard: tc.unreserved,
      });
      const summary = compactDigestSummary(digest);
      assert.equal(isRecord(summary.defence), true, tc.label);
      assert.equal(isRecord(summary.coreStats), true, tc.label);
      if (isRecord(summary.defence) && isRecord(summary.coreStats)) {
        assert.equal(summary.defence.Nightguard, 600, tc.label);
        assert.equal(summary.defence.ReservedNightguard, tc.reserved, tc.label);
        assert.equal(summary.defence.UnreservedNightguard, tc.unreserved, tc.label);
        assert.equal(summary.coreStats.Nightguard, 600, tc.label);
        assert.equal(summary.coreStats.ReservedNightguard, tc.reserved, tc.label);
        assert.equal(summary.coreStats.UnreservedNightguard, tc.unreserved, tc.label);
      }
    }

    const inactiveCases: ReadonlyArray<{
      readonly label: string;
      readonly stats: Readonly<Record<string, unknown>>;
    }> = [
      {
        label: "Nightguard=0",
        stats: {
          Life: 2000,
          Spirit: 100,
          Nightguard: 0,
          ReservedNightguard: 0,
          UnreservedNightguard: 0,
        },
      },
      {
        label: "Nightguard=undefined",
        stats: { Life: 2000, Spirit: 100, ReservedNightguard: 0, UnreservedNightguard: 0 },
      },
      {
        label: "Nightguard=NaN",
        stats: {
          Life: 2000,
          Spirit: 100,
          Nightguard: Number.NaN,
          ReservedNightguard: 0,
          UnreservedNightguard: 0,
        },
      },
      {
        label: "Nightguard=-10",
        stats: {
          Life: 2000,
          Spirit: 100,
          Nightguard: -10,
          ReservedNightguard: 0,
          UnreservedNightguard: -10,
        },
      },
    ];

    for (const tc of inactiveCases) {
      const summary = compactDigestSummary(digestFromStats(tc.stats));
      assert.equal(isRecord(summary.defence), true, tc.label);
      assert.equal(isRecord(summary.coreStats), true, tc.label);
      if (isRecord(summary.defence) && isRecord(summary.coreStats)) {
        for (const key of NIGHTGUARD_KEYS) {
          assert.equal(Object.hasOwn(summary.defence, key), false, `${tc.label}: defence.${key}`);
          assert.equal(
            Object.hasOwn(summary.coreStats, key),
            false,
            `${tc.label}: coreStats.${key}`,
          );
        }
      }
    }
  });

  it("diffs Nightguard across 0 -> 600 and 600 -> 0 transitions while omitting Nightguard rows when both sides are inactive", () => {
    const beforeNone = digestFromStats({
      Life: 2000,
      Spirit: 100,
      Nightguard: 0,
      ReservedNightguard: 0,
      UnreservedNightguard: 0,
    });
    const afterActive = digestFromStats({
      Life: 2000,
      Spirit: 0,
      Nightguard: 600,
      ReservedNightguard: 30,
      UnreservedNightguard: 570,
    });

    const gainDiff = diffDigest(beforeNone, afterActive);
    const byStat = new Map(gainDiff.deltas.map((d) => [d.stat, d]));
    assert.equal(byStat.get("Spirit")?.before, 100);
    assert.equal(byStat.get("Spirit")?.after, 0);
    assert.equal(byStat.get("Nightguard")?.before, 0);
    assert.equal(byStat.get("Nightguard")?.after, 600);
    assert.equal(byStat.get("ReservedNightguard")?.before, 0);
    assert.equal(byStat.get("ReservedNightguard")?.after, 30);
    assert.equal(byStat.get("UnreservedNightguard")?.before, 0);
    assert.equal(byStat.get("UnreservedNightguard")?.after, 570);

    const dropDiff = diffDigest(afterActive, beforeNone);
    const dropByStat = new Map(dropDiff.deltas.map((d) => [d.stat, d]));
    assert.equal(dropByStat.get("Nightguard")?.before, 600);
    assert.equal(dropByStat.get("Nightguard")?.after, 0);
    assert.equal(dropByStat.get("ReservedNightguard")?.before, 30);
    assert.equal(dropByStat.get("ReservedNightguard")?.after, 0);
    assert.equal(dropByStat.get("UnreservedNightguard")?.before, 570);
    assert.equal(dropByStat.get("UnreservedNightguard")?.after, 0);

    // Non-positive / NaN / undefined transitions emit zero Nightguard rows.
    const inactiveBefore = digestFromStats({ Life: 2000, Nightguard: Number.NaN });
    const inactiveAfter = digestFromStats({ Life: 2100, Nightguard: -5, ReservedNightguard: 0 });
    const inactiveDiff = diffDigest(inactiveBefore, inactiveAfter);
    for (const key of NIGHTGUARD_KEYS) {
      assert.equal(
        inactiveDiff.deltas.some((d) => d.stat === key),
        false,
        `expected no ${key} delta for inactive transition`,
      );
    }
  });
});
