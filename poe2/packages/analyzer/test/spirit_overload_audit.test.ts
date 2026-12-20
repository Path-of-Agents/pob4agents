// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BridgeTransport, ok } from "@pob4agents/core";
import { diagnoseBuild } from "../src/index.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function makeSpiritDiagnoseTransport(opts: {
  readonly spiritTotal: number;
  readonly spiritUnreserved: number;
  readonly ws2Populated: boolean;
  readonly ws2TreeConfigured?: boolean;
  readonly ws3Populated?: boolean;
  readonly ws3TreeConfigured?: boolean;
  readonly ws2SpiritTotal?: number;
  readonly ws3SpiritTotal?: number;
  readonly reservations: readonly Record<string, unknown>[];
}): BridgeTransport {
  const base = createStatefulMockBridge();
  return {
    start: base.transport.start,
    health: base.transport.health,
    close: base.transport.close,
    async request(req) {
      if (req.method === "get_stats") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: {
            stats: {
              CombinedDPS: 120000,
              TotalEHP: 20000,
              Life: 2500,
              Mana: 800,
              Spirit: opts.spiritTotal,
              SpiritReserved: Math.min(opts.spiritTotal, opts.spiritTotal - opts.spiritUnreserved),
              SpiritUnreserved: opts.spiritUnreserved,
            },
          },
        });
      }
      if (req.method === "deep_audit_probe") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: {
            pob2Version: "0.23.1",
            treeVersion: "0_5",
            resists: { Fire: { final: 75, cap: 75, total: 95 } },
            spirit: {
              total: opts.spiritTotal,
              unreserved: opts.spiritUnreserved,
              demanded: opts.spiritTotal - opts.spiritUnreserved,
              overloaded: opts.spiritUnreserved < 0,
              reservations: opts.reservations,
            },
            weaponSetSwapAudit: {
              checked: true,
              ws1Populated: true,
              ws2Populated: opts.ws2Populated,
              ws2Empty: !opts.ws2Populated,
              ws2TreeConfigured: opts.ws2TreeConfigured ?? false,
              ...(opts.ws3Populated !== undefined ? { ws3Populated: opts.ws3Populated } : {}),
              ...(opts.ws3TreeConfigured !== undefined
                ? { ws3TreeConfigured: opts.ws3TreeConfigured }
                : {}),
              ws1: {
                populated: true,
                spirit: opts.spiritTotal,
                spiritUnreserved: opts.spiritUnreserved,
                hasAttrDeficit: false,
              },
              ws2: {
                populated: opts.ws2Populated,
                spirit: opts.ws2SpiritTotal ?? opts.spiritTotal,
                spiritUnreserved: opts.spiritUnreserved,
                hasAttrDeficit: false,
              },
              ...(opts.ws3Populated !== undefined || opts.ws3SpiritTotal !== undefined
                ? {
                    ws3: {
                      populated: opts.ws3Populated ?? false,
                      spirit: opts.ws3SpiritTotal ?? opts.spiritTotal,
                      spiritUnreserved: opts.spiritUnreserved,
                      hasAttrDeficit: false,
                    },
                  }
                : {}),
              hasSwapSpiritDrop: false,
              hasSwapAttrRedText: false,
              introducesNewAttrDeficit: false,
              introducesSpiritDeficit: false,
              disablesAuraOnSwap: false,
            },
          },
        });
      }
      if (req.method === "eval_honest_dehydration") {
        return ok({
          id: req.id,
          ok: true,
          durationMs: 0,
          result: { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} },
        });
      }
      return base.transport.request(req);
    },
  };
}

const DUP_RESERVATIONS = [
  {
    groupIndex: 3,
    label: "Eternal Rage",
    name: "Eternal Rage",
    reservedFlat: 100,
    noReservation: false,
    fromItem: false,
    supports: [],
  },
  {
    groupIndex: 14,
    label: "Eternal Rage",
    name: "Eternal Rage",
    reservedFlat: 0,
    noReservation: true,
    fromItem: true,
    sourceSlot: "Amulet",
    supports: [],
  },
];

describe("spirit_overloaded classification across single WS, duplicate free skills, and dual WS2", () => {
  it("keeps critical severity for true single-weapon-set overload with no duplicate free skill", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 100,
        spiritUnreserved: -60,
        ws2Populated: false,
        reservations: [
          { groupIndex: 1, name: "Archmage", reservedFlat: 100, supports: [] },
          { groupIndex: 2, name: "Mirage Archer", reservedFlat: 60, supports: [] },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "critical");
    assert.equal(finding.details?.classification, "overloaded");
    assert.equal(finding.details?.ws2Populated, false);
    assert.equal(finding.details?.ws2TreeConfigured, undefined);
    assert.match(finding.message, /Spirit is overloaded \(-60 unreserved \/ 100 total\)/);
    assert.doesNotMatch(finding.message, /dual-weapon-set|WS2 passive tree/i);
  });

  it("keeps critical severity when only residual WS2 passive tree nodes exist (no Swap weapon and no WS2-exclusive skill)", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 100,
        spiritUnreserved: -60,
        ws2Populated: false,
        ws2TreeConfigured: true,
        reservations: [
          { groupIndex: 1, name: "Archmage", reservedFlat: 100, supports: [] },
          { groupIndex: 2, name: "Mirage Archer", reservedFlat: 60, supports: [] },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "critical");
    assert.equal(finding.details?.classification, "overloaded");
    assert.equal(finding.details?.ws2Populated, false);
    assert.equal(finding.details?.ws2TreeConfigured, true);
    assert.match(finding.message, /Spirit is overloaded \(-60 unreserved \/ 100 total\)/);
    assert.match(finding.message, /WS2 passive tree nodes are allocated.*not downgraded/i);
    assert.doesNotMatch(finding.message, /dual-weapon-set|ws2Populated=true/);
  });

  it("downgrades to warning and reports recovery when duplicate manual + item-granted free skill resolves negative Spirit", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 150,
        spiritUnreserved: -95,
        ws2Populated: false,
        reservations: DUP_RESERVATIONS,
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.equal(finding.details?.classification, "duplicate_free_resolves");
    assert.equal(finding.details?.totalRecoverableSpirit, 100);
    assert.equal(finding.details?.unreservedAfterDedup, 5);
    assert.match(finding.message, /delete manual Group #3 Eternal Rage/);
    assert.match(finding.message, /\+5 \(legal\)/);
  });

  it("counts linked support Spirit in duplicate manual group recovery and downgrades to warning when whole-group dedup resolves deficit", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 150,
        spiritUnreserved: -120,
        ws2Populated: false,
        reservations: [
          {
            groupIndex: 3,
            label: "Eternal Rage",
            name: "Eternal Rage",
            reservedFlat: 100,
            totalGroupReservedFlat: 125,
            noReservation: false,
            fromItem: false,
            supports: [
              { name: "Precision I", baseFlat: 10, reservedFlat: 10 },
              { name: "Herbalism I", baseFlat: 15, reservedFlat: 15 },
            ],
          },
          {
            groupIndex: 14,
            label: "Eternal Rage",
            name: "Eternal Rage",
            reservedFlat: 0,
            totalGroupReservedFlat: 0,
            noReservation: true,
            fromItem: true,
            sourceSlot: "Amulet",
            supports: [],
          },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.equal(finding.details?.classification, "duplicate_free_resolves");
    assert.equal(finding.details?.totalRecoverableSpirit, 125);
    assert.equal(finding.details?.unreservedAfterDedup, 5);
    assert.match(finding.message, /recovers 125 Spirit/);
    assert.match(finding.message, /\+5 \(legal\)/);
  });

  it("downgrades dual-weapon-set (ws2Populated=true) negative Spirit to warning with PoB2 WS1/WS2 stacking caveat", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 130,
        spiritUnreserved: -100,
        ws2Populated: true,
        reservations: [
          { groupIndex: 2, name: "Archmage", reservedFlat: 100, supports: [] },
          { groupIndex: 4, name: "Cast on Critical", reservedFlat: 100, supports: [] },
          { groupIndex: 6, name: "Herald of Thunder", reservedFlat: 30, supports: [] },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.equal(finding.details?.ws2Populated, true);
    assert.equal(finding.details?.classification, "dual_weapon_set_possible_false_positive");
    assert.match(finding.message, /ws2Populated=true/);
    assert.match(finding.message, /WS1 vs WS2/);
    assert.match(finding.message, /confirm with the user/i);
  });

  it("merges duplicate free-group recovery and dual-weapon-set caveat when both conditions apply", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 150,
        spiritUnreserved: -95,
        ws2Populated: true,
        reservations: DUP_RESERVATIONS,
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.equal(finding.details?.classification, "duplicate_and_dual_weapon_set");
    assert.equal(finding.details?.ws2Populated, true);
    assert.equal(finding.details?.totalRecoverableSpirit, 100);
    assert.match(finding.message, /delete manual Group #3 Eternal Rage/);
    assert.match(finding.message, /Weapon Set 2 is populated/);
    assert.match(finding.message, /WS1\/WS2/);
  });

  it("refuses to downgrade when reservesInAllWeaponSets skills overload a populated weapon set", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 100,
        spiritUnreserved: -60,
        ws2Populated: true,
        ws2SpiritTotal: 50,
        reservations: [
          {
            groupIndex: 1,
            name: "Blink",
            reservedFlat: 60,
            totalGroupReservedFlat: 60,
            reservesInAllWeaponSets: true,
            set1: true,
            set2: true,
            set3: true,
            supports: [],
          },
          {
            groupIndex: 2,
            name: "Archmage",
            reservedFlat: 100,
            totalGroupReservedFlat: 100,
            reservesInAllWeaponSets: false,
            set1: true,
            set2: false,
            set3: false,
            supports: [],
          },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "critical");
    assert.equal(finding.details?.classification, "all_weapon_sets_overloaded");
    assert.deepEqual(finding.details?.overloadedWeaponSets, [2]);
    assert.match(finding.message, /reserving in ALL weapon sets \(Blink, 60 Spirit\)/);
  });

  it("supports ws3Populated for Master at Arms triple-weapon-set Spirit caveat", async () => {
    const diag = await diagnoseBuild(
      makeSpiritDiagnoseTransport({
        spiritTotal: 100,
        spiritUnreserved: -60,
        ws2Populated: false,
        ws3Populated: true,
        reservations: [
          { groupIndex: 2, name: "Archmage", reservedFlat: 100, supports: [] },
          { groupIndex: 3, name: "Mirage Archer", reservedFlat: 60, supports: [] },
        ],
      }),
    );
    const finding = diag.findings.find((f) => f.category === "spirit_overloaded");
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, "warning");
    assert.equal(finding.details?.ws3Populated, true);
    assert.equal(finding.details?.classification, "dual_weapon_set_possible_false_positive");
    assert.match(finding.message, /ws3Populated=true/);
    assert.match(finding.message, /WS1\/WS2\/WS3/);
  });
});
