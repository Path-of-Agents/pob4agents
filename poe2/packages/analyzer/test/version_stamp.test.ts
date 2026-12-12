// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVersionStamp, TARGET_GAME_PATCH } from "@pob4agents/analyzer";
import { SetSwitchOutputSchema } from "@pob4agents/schema";

const VersionStampSchema = SetSwitchOutputSchema.shape.versionStamp;

const EXPECTED_1_0_OVERLAY_REASON =
  "Legacy PoE2 0.5.5 engine with 1.0 passive tree overlay active; upgrade engine to PoB2 1.0 for native 1.0 gems, items, and passive ModParser lines.";

describe("version_stamp PoE2 1.0 target and legacy boundary disclosure", () => {
  it("keeps native 1.0.0 builds ok without mismatch or reviewReason", () => {
    assert.equal(TARGET_GAME_PATCH, "1.0.0");

    for (const opts of [
      { pob2Version: "0.26.0" },
      { pob2Version: "0.26.0", treeVersion: "1_0" },
      { pob2Version: "0.26.0", treeVersion: "1_0_0" },
      { pob2Version: "0.26.0", treeVersion: "1_0_hotfix1" },
      { pob2Version: "0.26.0", treeVersion: "1_0", gamePatch: "1.0.0" },
      { pob2Version: "0.26.0", treeVersion: "0_5", gamePatch: "1.0.0" },
    ]) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, false);
      assert.equal(stamp.reviewStatus, "ok");
      assert.equal(stamp.reviewFlag, undefined);
      assert.equal(stamp.reviewReason, undefined);
      assert.equal(stamp.gamePatch, "1.0.0");
      assert.equal(stamp.targetGamePatch, "1.0.0");
    }
  });

  it("flags legacy 0.5 builds with clear version-gap reviewReason against 1.0.0", () => {
    for (const [opts, expectedPatch] of [
      [{ pob2Version: "0.26.0", treeVersion: "0_5" }, "0.5"],
      [{ pob2Version: "0.26.0", treeVersion: "0_5_5" }, "0.5"],
      [{ pob2Version: "0.26.0", treeVersion: "0_5", gamePatch: "0.5.5" }, "0.5.5"],
    ] as const) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, true);
      assert.equal(stamp.reviewStatus, "[待复核]");
      assert.equal(stamp.reviewFlag, "[待复核]");
      assert.equal(stamp.gamePatch, expectedPatch);
      assert.equal(stamp.targetGamePatch, "1.0.0");
      assert.match(stamp.reviewReason ?? "", /0\.5.*1\.0\.0/);
    }
  });

  it("retains transitional overlay disclosure only when tree10OverlayActive is true", () => {
    const stamp = VersionStampSchema.parse(
      buildVersionStamp({
        pob2Version: "0.25.0",
        treeVersion: "1_0",
        tree10OverlayActive: true,
      }),
    );
    assert.equal(stamp.patchMismatch, true);
    assert.equal(stamp.reviewStatus, "[待复核]");
    assert.equal(stamp.reviewFlag, "[待复核]");
    assert.equal(stamp.reviewReason, EXPECTED_1_0_OVERLAY_REASON);
    assert.equal(stamp.targetGamePatch, "1.0.0");
  });

  it("retains generic mismatch reason for other non-1.0 patches", () => {
    for (const [opts, expectedPatch] of [
      [{ pob2Version: "0.26.0", treeVersion: "0_4" }, "0.4"],
      [{ pob2Version: "0.26.0", treeVersion: "0_6_1" }, "0.6"],
      [{ pob2Version: "0.26.0", gamePatch: "2.0.0" }, "2.0.0"],
    ] as const) {
      const stamp = VersionStampSchema.parse(buildVersionStamp(opts));
      assert.equal(stamp.patchMismatch, true);
      assert.equal(stamp.reviewStatus, "[待复核]");
      assert.equal(stamp.reviewFlag, "[待复核]");
      assert.equal(
        stamp.reviewReason,
        `Build tree/patch (${expectedPatch}) differs from target PoE2 1.0.0; mechanics & numbers require manual re-verification.`,
      );
    }
  });
});
