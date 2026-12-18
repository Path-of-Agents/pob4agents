// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  createTransportWorkerAdapter,
  diagnoseBuild,
} from "@pob4agents/analyzer";
import {
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  isRecord,
  isUnknownArray,
  ok,
} from "@pob4agents/core";
import { projectDiagnoseForMcp } from "../src/tools/diagnose_projection.js";

function createMcpDiagnoseWorker(darknessEnabled: boolean): AnalyzerWorker {
  const transport: BridgeTransport = {
    start: async () => ok(undefined),
    request: async (req: BridgeRequest) => {
      let result: Record<string, unknown> = { ok: true };
      switch (req.method) {
        case "get_build_info":
          result = {
            level: 88,
            classId: 4,
            className: "Shadow",
            ascendClassName: "Assassin",
            treeVersion: "1_0",
          };
          break;
        case "get_stats":
          result = {
            stats: {
              CombinedDPS: 100_000,
              TotalEHP: 30_000,
              Life: 2200,
              EnergyShield: 800,
              FireResist: 75,
              ColdResist: 75,
              LightningResist: 75,
              ChaosResist: 40,
              Spirit: 100,
              SpiritUnreserved: 40,
              Str: 92,
              Dex: 110,
              Int: 121,
            },
          };
          break;
        case "list_skills":
          result = {
            mainSocketGroup: 1,
            groups: [
              {
                enabled: true,
                label: "Ice Strike",
                gems: [
                  { name: "Ice Strike", skillId: "IceStrikePlayer", enabled: true },
                  ...(darknessEnabled
                    ? [
                        {
                          name: "Inner Rage",
                          skillId: "SupportDeathsFuryPlayer",
                          support: true,
                          enabled: true,
                        },
                      ]
                    : []),
                ],
              },
              ...(darknessEnabled
                ? [
                    {
                      enabled: true,
                      label: "Eclipse",
                      gems: [{ name: "Eclipse", skillId: "EclipsePlayer", enabled: true }],
                    },
                  ]
                : []),
            ],
          };
          break;
        case "list_items":
          result = {
            activeItemSetId: "1",
            slots: [{ name: "Belt", selItemId: 1 }],
            items: [
              {
                id: 1,
                name: "Meginord's Girdle",
                baseName: "Rawhide Belt",
                rarity: "UNIQUE",
                type: "Belt",
                raw: "Rarity: UNIQUE\nMeginord's Girdle\nRawhide Belt\nGain 12 Rage when any Life Flask effect ends if you have at least 200 Strength",
              },
            ],
          };
          break;
        case "get_tree_state":
          result = {
            allocatedNodes: darknessEnabled ? [63282] : [],
            nodes: [],
          };
          break;
        case "get_config":
          result = { vars: {}, inputs: {}, sections: [] };
          break;
        case "get_notes":
          result = { notes: "" };
          break;
        default:
          break;
      }
      const resp: BridgeResponse = { id: req.id, result, durationMs: 1 };
      return ok(resp);
    },
    health: async () => ok({ ready: true, backend: "mock" }),
    close: async () => {},
  };
  return createTransportWorkerAdapter(transport);
}

describe("@pob4agents/pob2-mcp Darkness vs Rage diagnose projection", () => {
  it("projects darknessRageAudit summary when active and omits it on non-Darkness builds", async () => {
    const nonDarkDiag = await diagnoseBuild(createMcpDiagnoseWorker(false));
    const nonDarkProj = projectDiagnoseForMcp(nonDarkDiag, {
      buildId: "b_non_dark",
      maxResponseBytes: 32_768,
    });
    assert.ok(isRecord(nonDarkProj.audit));
    assert.equal("darknessRageAudit" in nonDarkProj.audit, false);

    const darkDiag = await diagnoseBuild(createMcpDiagnoseWorker(true));
    const darkProj = projectDiagnoseForMcp(darkDiag, {
      buildId: "b_dark",
      maxResponseBytes: 32_768,
    });
    assert.ok(isRecord(darkProj.audit));
    const dra = darkProj.audit.darknessRageAudit;
    assert.ok(isRecord(dra));
    assert.equal(dra.active, true);
    assert.equal(dra.currentStr, 92);
    assert.equal(dra.hasActiveConflict, false);
    assert.ok(isUnknownArray(dra.signalSources) && dra.signalSources.length > 0);
    assert.equal(dra.conflictCount, 1);
    assert.equal(dra.bridgeCount, 1);
  });
});
