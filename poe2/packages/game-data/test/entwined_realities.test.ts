// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildEntwinedRealitiesJumpMap,
  collectEntwinedRealitiesJumpableIds,
  ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL,
  ENTWINED_REALITIES_NODE_ID,
  ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS,
  ENTWINED_REALITIES_VIZ_LABEL,
  findEntwinedRealitiesNativeStats,
  formatEntwinedRealitiesOverrideNotice,
  isEntwinedRealitiesTargetEligible,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";

describe("Entwined Realities (#32905) version-gated radius resolver, eligibility contract, exact boundary, and l10n", () => {
  it("resolves 1_0 to 1.0.1 Very Large (1260) and gates 0_4, 0_5, unknown, and disabled to native Medium", () => {
    const v10 = resolveEntwinedRealitiesRadius({ treeVersion: "1_0" });
    assert.equal(v10.previewActive, true);
    assert.equal(v10.tier, "very_large");
    assert.equal(v10.radiusIndex, 4);
    assert.equal(v10.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.equal(v10.vizLabel, ENTWINED_REALITIES_VIZ_LABEL);

    for (const ver of ["0_4", "0_5", "", "unknown", undefined]) {
      const res = resolveEntwinedRealitiesRadius({ treeVersion: ver });
      assert.equal(res.previewActive, false, `treeVersion=${String(ver)} must not activate 1.0.1`);
      assert.equal(res.tier, "medium");
      assert.equal(res.radiusIndex, 2);
      assert.equal(res.radius, ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS);
      assert.equal(res.vizLabel.includes("1.0.1"), false);
    }

    const disabled10 = resolveEntwinedRealitiesRadius({
      treeVersion: "1_0",
      previewDisabled: true,
    });
    assert.equal(disabled10.previewActive, false);
    assert.equal(disabled10.tier, "medium");
    assert.equal(disabled10.radiusIndex, 2);
    assert.equal(disabled10.radius, ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS);

    // Honors explicit runtime/parsed jewelRadii table (e.g. legacy 1.2x multiplier where Medium = 1380)
    const legacyRadii = [
      { index: 1, label: "Small", effectiveOuter: 1200 },
      { index: 2, label: "Medium", effectiveOuter: 1380 },
      { index: 3, label: "Large", effectiveOuter: 1560 },
      { index: 4, label: "Very Large", effectiveOuter: 1800 },
    ] as const;
    const v05Legacy = resolveEntwinedRealitiesRadius({
      treeVersion: "0_5",
      jewelRadii: legacyRadii,
    });
    assert.equal(v05Legacy.previewActive, false);
    assert.equal(v05Legacy.tier, "medium");
    assert.equal(v05Legacy.radius, 1380);

    // 4-quadrant matrix: (Native Medium | Native Very Large) x (preview enabled | preview disabled)
    const mediumStats = [
      "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree",
    ] as const;
    const veryLargeStats = [
      "Non-Keystone Passive Skills in Very Large Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree",
    ] as const;

    const extracted = findEntwinedRealitiesNativeStats([
      { id: ENTWINED_REALITIES_NODE_ID, name: "Entwined Realities", stats: veryLargeStats },
    ]);
    assert.deepEqual(extracted, veryLargeStats);

    const qMedOn = resolveEntwinedRealitiesRadius({
      treeVersion: "1_0",
      nativeStats: mediumStats,
      previewDisabled: false,
    });
    assert.equal(qMedOn.previewActive, true);
    assert.equal(qMedOn.nativeTier, "medium");
    assert.equal(qMedOn.tier, "very_large");
    assert.equal(qMedOn.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.equal(qMedOn.vizLabel, ENTWINED_REALITIES_VIZ_LABEL);

    const qMedOff = resolveEntwinedRealitiesRadius({
      treeVersion: "1_0",
      nativeStats: mediumStats,
      previewDisabled: true,
    });
    assert.equal(qMedOff.previewActive, false);
    assert.equal(qMedOff.nativeTier, "medium");
    assert.equal(qMedOff.tier, "medium");
    assert.equal(qMedOff.radius, ENTWINED_REALITIES_MEDIUM_EFFECTIVE_RADIUS);
    assert.equal(qMedOff.vizLabel.includes("1.0.1"), false);

    const qVlOn = resolveEntwinedRealitiesRadius({
      treeVersion: "1_0",
      nativeStats: veryLargeStats,
      previewDisabled: false,
    });
    assert.equal(qVlOn.previewActive, false);
    assert.equal(qVlOn.nativeTier, "very_large");
    assert.equal(qVlOn.nativeRadiusIndex, 4);
    assert.equal(qVlOn.tier, "very_large");
    assert.equal(qVlOn.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.equal(qVlOn.vizLabel, ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL);
    assert.equal(qVlOn.vizLabel.includes("1.0.1"), false);

    const qVlOff = resolveEntwinedRealitiesRadius({
      treeVersion: "1_0",
      nativeStats: veryLargeStats,
      previewDisabled: true,
    });
    assert.equal(qVlOff.previewActive, false);
    assert.equal(qVlOff.nativeTier, "very_large");
    assert.equal(qVlOff.tier, "very_large");
    assert.equal(qVlOff.radius, ENTWINED_REALITIES_VERY_LARGE_EFFECTIVE_RADIUS);
    assert.equal(qVlOff.vizLabel, ENTWINED_REALITIES_NATIVE_VERY_LARGE_VIZ_LABEL);
    assert.equal(qVlOff.vizLabel.includes("1.0.1"), false);
  });

  it("enforces exact inclusive boundary at d === 1260 (and d === 966) and rejects d > radius", () => {
    // 756^2 + 1008^2 = 571536 + 1016064 = 1587600 = 1260^2 (exact Pythagorean triple 3-4-5 * 252)
    const nodes = [
      { id: 1, x: 0, y: 0, kind: "keystone", isKeystone: true, groupId: 1 },
      { id: 10, x: 1260, y: 0, kind: "small", groupId: 2 },
      { id: 11, x: 756, y: 1008, kind: "notable", groupId: 3 },
      { id: 12, x: 1260.001, y: 0, kind: "small", groupId: 4 },
      { id: 13, x: 966, y: 0, kind: "small", groupId: 5 },
      { id: 14, x: 966.001, y: 0, kind: "small", groupId: 6 },
    ] as const;

    const jumpMap1260 = buildEntwinedRealitiesJumpMap(nodes, 1260);
    assert.deepEqual(jumpMap1260.get(1), [10, 11, 13, 14]);
    const set1260 = collectEntwinedRealitiesJumpableIds(nodes, new Set([1]), 1260);
    assert.equal(set1260.has(10), true, "axial d === 1260 must be included");
    assert.equal(set1260.has(11), true, "diagonal d === 1260 (756, 1008) must be included");
    assert.equal(set1260.has(12), false, "d = 1260.001 must be excluded");

    const set966 = collectEntwinedRealitiesJumpableIds(nodes, new Set([1]), 966);
    assert.equal(set966.has(13), true, "d === 966 must be included under Medium");
    assert.equal(set966.has(14), false, "d = 966.001 must be excluded under Medium");
    assert.equal(set966.has(10), false);
  });

  it("matches PoB2 nodesInRadius + AllocateFromNodeRadius(Notable|Normal) eligibility contract", () => {
    assert.equal(isEntwinedRealitiesTargetEligible({ id: 1, kind: "small", groupId: 1 }), true);
    assert.equal(isEntwinedRealitiesTargetEligible({ id: 2, kind: "notable", groupId: 1 }), true);
    assert.equal(isEntwinedRealitiesTargetEligible({ id: 3, kind: "normal", groupId: 1 }), true);

    const ineligibleCases = [
      { id: 10, kind: "keystone", isKeystone: true, groupId: 1 },
      { id: 11, kind: "jewel", isJewelSocket: true, groupId: 1 },
      { id: 12, kind: "jewelSocket", groupId: 1 },
      { id: 13, kind: "start", isClassStart: true, groupId: 1 },
      { id: 14, kind: "classStart", groupId: 1 },
      { id: 15, kind: "ascendancyStart", isAscendancyStart: true, groupId: 1 },
      { id: 16, kind: "ascendancy", isAscendancy: true, groupId: 1 },
      { id: 17, kind: "mastery", isMastery: true, groupId: 1 },
      { id: 18, kind: "notable", isBlighted: true, groupId: 1 },
      { id: 19, kind: "notable", isQuestReward: true, groupId: 1 },
      { id: 20, kind: "small", groupId: -1 },
    ] as const;
    for (const nd of ineligibleCases) {
      assert.equal(
        isEntwinedRealitiesTargetEligible(nd),
        false,
        `node ${nd.id} (${nd.kind}) must be ineligible for Entwined Realities jump`,
      );
    }
  });

  it("formats distinct zh-CN, zh-TW, and en 1.0.1 preview notices", () => {
    const zhCn = formatEntwinedRealitiesOverrideNotice("zh-CN");
    const zhTw = formatEntwinedRealitiesOverrideNotice("zh-TW");
    const en = formatEntwinedRealitiesOverrideNotice("en");

    assert.ok(zhCn.includes("神谕者") && zhCn.includes("纠缠实相") && zhCn.includes("1260"));
    assert.ok(zhTw.includes("先知") && zhTw.includes("虛實交織") && zhTw.includes("1260"));
    assert.notEqual(zhTw, zhCn);
    assert.ok(en.includes("Entwined Realities") && en.includes("1260"));
  });
});
