// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { classifyInvalidItemBaseError, type SnapshotWorker } from "@pob4agents/lua-bridge";
import {
  BLUEFLAME_ED_FACT_CARD_SLUGS,
  buildBlueflameElementalDischargeFinding,
} from "../src/audit/blueflame_ed_audit.js";
import { applyEquipItemOp } from "../src/what_if/equip_op.js";
import { applySingleMutationSpec } from "../src/what_if/ops.js";

function makeStubSnapshotWorker(
  callImpl: (
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>,
): SnapshotWorker {
  return {
    slotName: "main",
    lastGoodCode: null,
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 0,
    getCaps: () => ({}),
    call: (method, params) => callImpl(method, params),
    callBatch: async () => [],
  };
}

describe("0-group range guard, add_item POE2-INVALID-ITEM-BASE, and Blueflame+ED diagnose hint", () => {
  it("reports non-contradictory 0-socket-group error message when setting mainSocketGroup on an empty-skills build", async () => {
    const worker = makeStubSnapshotWorker(async (method) => {
      if (method === "list_skills") {
        return { mainSocketGroup: 1, groups: [] };
      }
      return {};
    });

    await assert.rejects(
      () => applySingleMutationSpec(worker, { mainSocketGroup: 1 }, false),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("build has 0 socket group(s)") &&
        !err.message.includes("1..1"),
    );
  });

  it("reclassifies add_item unrecognised base errors to POE2-INVALID-ITEM-BASE echoing actual base line + Top-3 candidates", async () => {
    const rareRaw = [
      "Rarity: RARE",
      "Fake",
      "Nonexistent Base XYZ",
      "Item Level: 82",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");

    const luaErr = new AppError(
      "POE2-LUA-RUNTIME-ERROR",
      "LuaError",
      "RPC 'add_item' failed: item base not recognised: Fake",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
    const classified = classifyInvalidItemBaseError(luaErr, rareRaw, {
      knownBases: ["Kamasan Tiara", "Sapphire Charm", "Ruby Ring", "Withered Wand"],
    });
    assert.ok(classified !== null);
    assert.equal(classified.code, "POE2-INVALID-ITEM-BASE");
    assert.equal(classified.exitCode, EXIT_CODES.INVALID_ARGS);
    assert.ok(classified.message.includes("Nonexistent Base XYZ"));
    assert.equal(classified.message.includes("'Fake'"), false);
    const cands = classified.details?.candidates;
    assert.ok(Array.isArray(cands));
    assert.equal(cands.length, 3);

    // Also verify applyEquipItemOp propagates POE2-INVALID-ITEM-BASE directly
    const worker = makeStubSnapshotWorker(async (method) => {
      if (method === "list_items") return { items: [], slots: [] };
      if (method === "add_item") throw luaErr;
      return {};
    });
    await assert.rejects(
      () => applyEquipItemOp(worker, rareRaw, "Helmet"),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ITEM-BASE" &&
        err.message.includes("Nonexistent Base XYZ") &&
        !err.message.includes("'Fake'"),
    );
  });

  it("emits structured diagnose finding for Blueflame Bracers + Elemental Discharge incl. unmodeled of Blood branch", () => {
    const finding = buildBlueflameElementalDischargeFinding({
      equippedItems: [
        {
          slotName: "Gloves",
          itemName: "Blueflame Bracers",
          baseName: "Goldcast Cuffs",
          rarity: "UNIQUE",
          type: "Gloves",
          rawText:
            "Rarity: UNIQUE\nBlueflame Bracers\nGoldcast Cuffs\nImplicits: 0\n100% of Fire Damage Converted to Cold Damage",
        },
        {
          slotName: "Weapon 1",
          itemName: "Bloodmarked Wand of Blood",
          baseName: "Withered Wand",
          rarity: "RARE",
          type: "Wand",
          rawText:
            "Rarity: RARE\nBloodmarked Wand of Blood\nWithered Wand\nImplicits: 0\nTrigger Elemental Discharge when you Consume Ignite",
        },
      ],
      skillGroups: [
        {
          enabled: true,
          gems: [
            { enabled: true, nameSpec: "Frostflame" },
            { enabled: true, nameSpec: "Elemental Discharge" },
          ],
        },
      ],
    });

    assert.ok(finding !== null);
    assert.equal(finding.category, "blueflame_elemental_discharge");
    assert.equal(finding.severity, "warning");
    assert.equal(finding.code, "POE2-BLUEFLAME-ED-INTERACTION");
    assert.ok(finding.message.includes("of Blood"));
    assert.ok(finding.message.includes("Data/ModCache.lua"));
    for (const slug of BLUEFLAME_ED_FACT_CARD_SLUGS) {
      assert.ok(finding.message.includes(slug));
    }

    // Inactive swap weapon carrying `of Blood` in unsupportedMods must NOT false-trigger Bloodmarked finding
    const inactiveSwap = buildBlueflameElementalDischargeFinding({
      equippedItems: [
        {
          slotName: "Gloves",
          itemName: "Blueflame Bracers",
          baseName: "Goldcast Cuffs",
          rarity: "UNIQUE",
          type: "Gloves",
          rawText:
            "Rarity: UNIQUE\nBlueflame Bracers\nGoldcast Cuffs\nImplicits: 0\n100% of Fire Damage Converted to Cold Damage",
        },
      ],
      skillGroups: [],
      unsupportedMods: {
        totalRawCount: 1,
        filteredLowNoiseCount: 0,
        filteredByRule: { qol: 0, comment: 0, zero: 0, duplicate: 0, comboConsumed: 0 },
        lowRelevanceCount: 1,
        coreSuspects: [],
        impactful: [
          {
            kind: "unparsed_red_text",
            tier: "impactful",
            sourceKind: "rare_or_magic_item",
            slot: "Weapon 1 Swap",
            sourceName: "Swap Wand of Blood",
            weaponSet: 2,
            inWeaponSetActive: false,
            line: "Trigger Elemental Discharge when you Consume Ignite",
            parseFailure: "unsimulated",
            affectedDimensions: ["dps"],
            directionHint: "likely_understated",
            impactSummary: "unmodeled",
          },
        ],
        gate: { required: false, coreCount: 0, gateKey: null },
        confirmPrompts: [],
        guardrailNotice: "",
      },
    });
    assert.equal(inactiveSwap, null);

    // Absent Blueflame Bracers -> null
    assert.equal(
      buildBlueflameElementalDischargeFinding({
        equippedItems: [],
        skillGroups: [
          { enabled: true, gems: [{ enabled: true, nameSpec: "Elemental Discharge" }] },
        ],
      }),
      null,
    );
  });
});
