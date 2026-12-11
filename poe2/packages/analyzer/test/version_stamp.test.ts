// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVersionStamp, TARGET_GAME_PATCH } from "@pob4agents/analyzer";
import { SetSwitchOutputSchema } from "@pob4agents/schema";

const VersionStampSchema = SetSwitchOutputSchema.shape.versionStamp;

const EXPECTED_1_0_REASON =
  "PoE2 1.0 passive tree active (GGG 1.0.0 overlay); 1.0 gems, items, and ~15.8% new passive ModParser lines await post-launch game data unpack (poe2-v0.2.0).";

describe("version_stamp transitional boundary disclosure", () => {
  it("keeps 0.5.5 builds ok without mismatch or reviewReason", () => {
    assert.equal(TARGET_GAME_PATCH, "0.5.5");

    for (const opts of [
      { pob2Version: "0.24.0" },
      { pob2Version: "0.24.0", treeVersion: "0_5" },
      { pob2Version: "0.24.0", treeVersion: "0_5_5" },
      { pob2Version: "0.24.0", treeVersion: "0_5", gamePatch: "0.5.5" },
    ]) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, false);
      assert.equal(stamp.reviewStatus, "ok");
      assert.equal(stamp.reviewFlag, undefined);
      assert.equal(stamp.reviewReason, undefined);
      assert.equal(stamp.gamePatch, "0.5.5");
      assert.equal(stamp.targetGamePatch, "0.5.5");
    }
  });

  it("discloses 1.0 transitional overlay scope for 1_0, 1_0_*, and 1.0.* builds", () => {
    for (const opts of [
      { pob2Version: "0.24.0", treeVersion: "1_0" },
      { pob2Version: "0.24.0", treeVersion: "1_0_0" },
      { pob2Version: "0.24.0", treeVersion: "1_0_hotfix1" },
      { pob2Version: "0.24.0", treeVersion: "0_5", gamePatch: "1.0.0" },
    ]) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, true);
      assert.equal(stamp.reviewStatus, "[待复核]");
      assert.equal(stamp.reviewFlag, "[待复核]");
      assert.equal(stamp.reviewReason, EXPECTED_1_0_REASON);
      assert.equal(stamp.targetGamePatch, "0.5.5");
    }
  });

  it("retains generic mismatch reason for other non-0.5 patches", () => {
    for (const [opts, expectedPatch] of [
      [{ pob2Version: "0.24.0", treeVersion: "0_4" }, "0.4"],
      [{ pob2Version: "0.24.0", treeVersion: "0_6_1" }, "0.6"],
      [{ pob2Version: "0.24.0", gamePatch: "2.0.0" }, "2.0.0"],
    ] as const) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, true);
      assert.equal(stamp.reviewStatus, "[待复核]");
      assert.equal(stamp.reviewFlag, "[待复核]");
      assert.equal(
        stamp.reviewReason,
        `Build tree/patch (${expectedPatch}) differs from target PoE2 0.5.5; mechanics & numbers require manual re-verification.`,
      );
    }
  });
});
