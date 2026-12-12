// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ablateItemAffixes,
  buildTreePlan,
  buildVersionStamp,
  compareBuilds,
  createTransportWorkerAdapter,
  diffBuilds,
  rankTreeWheelsLive,
  scanSpecialJewelRadar,
  TARGET_GAME_PATCH,
} from "@pob4agents/analyzer";
import { ok } from "@pob4agents/core";
import { SetSwitchOutputSchema } from "@pob4agents/schema";
import { createStatefulMockBridge, GOLDEN_MAIN_XML, GOLDEN_REF_XML } from "./mock_bridge.js";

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

  it("propagates tree10OverlayActive across compare, diff, affix ablation, jewel radar, and tree plan/wheels", async () => {
    const main10Xml = GOLDEN_MAIN_XML.replace('treeVersion="0_5"', 'treeVersion="1_0"');
    const ref10Xml = GOLDEN_REF_XML.replace('treeVersion="0_5"', 'treeVersion="1_0"');
    const mock = createStatefulMockBridge({ treeVersion: "1_0", xml: main10Xml });
    const refMock = createStatefulMockBridge({ treeVersion: "1_0", xml: ref10Xml });
    const overlayCaps = { pobVersion: "0.25.0", tree10Overlay: true } as const;
    const baseTransport = mock.transport;
    const planTransport = {
      ...baseTransport,
      request: async (req: Parameters<typeof baseTransport.request>[0]) => {
        if (req.method === "eval_node_paths") {
          return ok({
            id: req.id,
            ok: true,
            durationMs: 1,
            result: {
              useFullDPS: false,
              baseStats: { CombinedDPS: 123729.47, TotalEHP: 10702.3, Life: 2409 },
              results: [],
              evaluatedCount: 0,
              elapsedMs: 1,
            },
          });
        }
        return baseTransport.request(req);
      },
    };
    const worker = createTransportWorkerAdapter(planTransport, {
      pobVersion: "0.25.0",
      caps: overlayCaps,
    });
    const refWorker = createTransportWorkerAdapter(refMock.transport, {
      pobVersion: "0.25.0",
      caps: overlayCaps,
    });

    const assertOverlayStamp = (
      stamp: {
        readonly patchMismatch: boolean;
        readonly reviewStatus: string;
        readonly reviewReason?: string | undefined;
      },
      label: string,
    ): void => {
      assert.equal(stamp.patchMismatch, true, `${label}: expected patchMismatch=true`);
      assert.equal(stamp.reviewStatus, "[待复核]", `${label}: expected reviewStatus=[待复核]`);
      assert.equal(stamp.reviewReason, EXPECTED_1_0_OVERLAY_REASON, `${label}: reason mismatch`);
    };

    const compared = await compareBuilds(worker, { refWorker });
    assertOverlayStamp(compared.versionStamp, "compareBuilds");

    const diffed = await diffBuilds(worker, { xml: ref10Xml });
    assertOverlayStamp(diffed.versionStamp, "diffBuilds");

    const ablated = await ablateItemAffixes(worker, { slot: "Weapon 1" });
    assertOverlayStamp(ablated.versionStamp, "ablateItemAffixes(non-empty)");

    // Empty-affix early-return branch of ablateItemAffixes
    const emptyMock = createStatefulMockBridge({
      treeVersion: "1_0",
      xml: main10Xml,
      items: [
        {
          id: 1,
          name: "Plain Bow",
          baseName: "Warmonger Bow",
          rarity: "NORMAL",
          raw: "Rarity: NORMAL\nWarmonger Bow\nImplicits: 0",
        },
      ],
    });
    const emptyWorker = createTransportWorkerAdapter(emptyMock.transport, {
      pobVersion: "0.25.0",
      caps: overlayCaps,
    });
    const ablatedEmpty = await ablateItemAffixes(emptyWorker, { slot: "Weapon 1" });
    assertOverlayStamp(ablatedEmpty.versionStamp, "ablateItemAffixes(empty)");

    const node1 = {
      nodeId: 1,
      name: "Start",
      x: 0,
      y: 0,
      isJewelSocket: false,
      isKeystone: false,
      isNotable: false,
      isSmall: false,
      isClassStart: true,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 1,
      stats: [],
      neighbors: [10],
    };
    const node10 = {
      nodeId: 10,
      name: "Small A",
      x: 100,
      y: 0,
      isJewelSocket: false,
      isKeystone: false,
      isNotable: false,
      isSmall: true,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 1,
      stats: ["+10 to Dexterity"],
      neighbors: [1, 20],
    };
    const node20 = {
      nodeId: 20,
      name: "Jewel Socket",
      x: 200,
      y: 0,
      isJewelSocket: true,
      isKeystone: false,
      isNotable: false,
      isSmall: false,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 1,
      stats: [],
      neighbors: [10, 30],
    };
    const node30 = {
      nodeId: 30,
      name: "Notable B",
      x: 300,
      y: 0,
      isJewelSocket: false,
      isKeystone: false,
      isNotable: true,
      isSmall: false,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 2,
      stats: ["15% increased Attack Damage"],
      neighbors: [20, 40],
    };
    const node40 = {
      nodeId: 40,
      name: "Small C",
      x: 400,
      y: 0,
      isJewelSocket: false,
      isKeystone: false,
      isNotable: false,
      isSmall: true,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: false,
      groupId: 2,
      stats: ["+10 to Strength"],
      neighbors: [30],
    };
    const mockTopo = {
      treeVersion: "1_0",
      source: "injected" as const,
      nodes: new Map([
        [1, node1],
        [10, node10],
        [20, node20],
        [30, node30],
        [40, node40],
      ]),
      jewelSockets: [node20],
      keystones: [],
      classStartNodeIds: [1],
      jewelRadii: [
        {
          index: 1,
          label: "Small",
          inner: 0,
          outer: 1000,
          effectiveInner: 0,
          effectiveOuter: 1000,
        },
      ],
      maxJewelRadius: 1000,
    };

    const radar = await scanSpecialJewelRadar(worker, { topologyOverride: mockTopo });
    assertOverlayStamp(radar.versionStamp, "scanSpecialJewelRadar");

    const wheels = await rankTreeWheelsLive(worker, { topologyOverride: mockTopo, limit: 2 });
    assertOverlayStamp(wheels.versionStamp, "rankTreeWheelsLive");

    const planned = await buildTreePlan(worker, { topologyOverride: mockTopo, limit: 2 });
    assertOverlayStamp(planned.versionStamp, "buildTreePlan");
  });
});
