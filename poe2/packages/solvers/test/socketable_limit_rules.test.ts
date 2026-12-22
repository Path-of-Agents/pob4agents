// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  checkSocketableLimitConflict,
  type EquippedSlotAudit,
  getSocketableLimitInfo,
  isLimitOneSocketable,
  parseRuneInstillCatalog,
  type RuneInstillCatalog,
  rankRunesOffline,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";
import { solveRuneAllocation } from "../src/rebalance/step_runes.js";

function loadRealCatalog(): RuneInstillCatalog {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const cand = path.join(dir, "assets", "data", "rune_instill_catalog.json.gz");
    if (fs.existsSync(cand)) {
      const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(cand)).toString("utf8"));
      const parsed = parseRuneInstillCatalog(raw);
      assert.equal(parsed.ok, true);
      if (!parsed.ok) {
        throw new Error("failed to parse real rune_instill_catalog.json.gz");
      }
      return parsed.value;
    }
    dir = path.dirname(dir);
  }
  throw new Error("Could not locate assets/data/rune_instill_catalog.json.gz");
}

describe("universal ModRunes.lua limit and limitId enforcement", () => {
  const catalog = loadRealCatalog();

  it("identifies limit=1 socketables and shared limitId groups directly from real catalog metadata", () => {
    const quipolatl = getSocketableLimitInfo(catalog, "Quipolatl's Soul Core of Flow");
    assert.ok(quipolatl !== null);
    assert.equal(quipolatl.limit, 1);
    assert.equal(quipolatl.limitId, undefined);
    assert.equal(isLimitOneSocketable(catalog, "Quipolatl's Soul Core of Flow"), true);

    const martyr = getSocketableLimitInfo(catalog, "Idol of the Martyr");
    assert.ok(martyr !== null);
    assert.equal(martyr.limit, 1);
    assert.equal(martyr.limitId, undefined);
    assert.equal(isLimitOneSocketable(catalog, "Idol of the Martyr"), true);

    const ironRune = getSocketableLimitInfo(catalog, "Iron Rune");
    assert.equal(ironRune, null);
    assert.equal(isLimitOneSocketable(catalog, "Iron Rune"), false);

    // Shared limitId group: AncientAugment
    const thesis = getSocketableLimitInfo(catalog, "Guatelitzi's Thesis");
    const gaze = getSocketableLimitInfo(catalog, "Amanamu's Gaze");
    assert.ok(thesis !== null && gaze !== null);
    assert.equal(thesis.limit, 1);
    assert.equal(thesis.limitId, "AncientAugment");
    assert.equal(gaze.limitId, "AncientAugment");
    assert.equal(thesis.groupKey, gaze.groupKey);

    // Shared limitId group: AldursLegacyLimit1
    const alkem = getSocketableLimitInfo(catalog, "Legacy of Alkem Eira");
    const oaksworn = getSocketableLimitInfo(catalog, "Legacy of Oaksworn");
    assert.ok(alkem !== null && oaksworn !== null);
    assert.equal(alkem.limit, 1);
    assert.equal(alkem.limitId, "AldursLegacyLimit1");
    assert.equal(oaksworn.limitId, "AldursLegacyLimit1");
    assert.equal(alkem.groupKey, oaksworn.groupKey);

    // Prototype keys never collide
    assert.equal(getSocketableLimitInfo(catalog, "constructor"), null);
    assert.equal(getSocketableLimitInfo(catalog, "__proto__"), null);
  });

  it("blocks duplicate limit=1 socketables and cross-item shared limitId conflicts", () => {
    const dupQuipolatl = checkSocketableLimitConflict(catalog, "Quipolatl's Soul Core of Flow", [
      "Quipolatl's Soul Core of Flow",
    ]);
    assert.ok(dupQuipolatl !== null);
    assert.equal(dupQuipolatl.limit, 1);
    assert.equal(dupQuipolatl.existingCount, 1);

    const dupMartyr = checkSocketableLimitConflict(catalog, "Idol of the Martyr", [
      "Idol of the Martyr",
    ]);
    assert.ok(dupMartyr !== null);
    assert.equal(dupMartyr.limit, 1);

    const sharedAncientConflict = checkSocketableLimitConflict(catalog, "Amanamu's Gaze", [
      "Guatelitzi's Thesis",
    ]);
    assert.ok(sharedAncientConflict !== null);
    assert.equal(sharedAncientConflict.limitId, "AncientAugment");
    assert.deepEqual(sharedAncientConflict.existingMatches, ["Guatelitzi's Thesis"]);

    const unlimitedOk = checkSocketableLimitConflict(catalog, "Iron Rune", [
      "Iron Rune",
      "Iron Rune",
    ]);
    assert.equal(unlimitedOk, null);
  });

  it("excludes limit-conflicting augments from rankRunesOffline when already equipped elsewhere", () => {
    const rawHelmet = [
      "Rarity: RARE",
      "Test Crown",
      "Ancestral Tiara",
      "Sockets: S S",
      "Implicits: 0",
    ].join("\n");

    const unrestricted = rankRunesOffline({
      catalog,
      itemType: "Helmet",
      rawItemText: rawHelmet,
      metric: "TotalEHP",
      limit: 100,
    });
    const restricted = rankRunesOffline({
      catalog,
      itemType: "Helmet",
      rawItemText: rawHelmet,
      metric: "TotalEHP",
      limit: 100,
      equippedRunesElsewhere: ["Quipolatl's Soul Core of Flow", "Guatelitzi's Thesis"],
    });

    assert.ok(unrestricted.evaluatedCount > restricted.evaluatedCount);
    assert.equal(
      restricted.topCandidates.some((c) => c.name === "Quipolatl's Soul Core of Flow"),
      false,
    );
    assert.equal(
      restricted.topCandidates.some((c) => c.name === "Amanamu's Gaze"),
      false,
    );
  });

  it("prevents solveRuneAllocation from assigning two copies of a limit=1 or shared limitId augment", () => {
    const limitedCatalogRes = parseRuneInstillCatalog({
      version: "1.0.0",
      runes: [
        {
          name: "Unique Fire Core",
          zh_cn: "",
          zh_tw: "",
          kind: "SoulCore",
          is_socket_bound: false,
          req_level: 50,
          limit: 1,
          limit_id: "SharedResLimit",
          slots: {
            armour: {
              kind: "SoulCore",
              req_level: 50,
              is_socket_bound: false,
              stats: ["+20% to Fire Resistance"],
              bonded: [],
            },
          },
        },
        {
          name: "Sibling Fire Core",
          zh_cn: "",
          zh_tw: "",
          kind: "SoulCore",
          is_socket_bound: false,
          req_level: 50,
          limit: 1,
          limit_id: "SharedResLimit",
          slots: {
            armour: {
              kind: "SoulCore",
              req_level: 50,
              is_socket_bound: false,
              stats: ["+18% to Fire Resistance"],
              bonded: [],
            },
          },
        },
        {
          name: "Desert Rune",
          zh_cn: "",
          zh_tw: "",
          kind: "Rune",
          is_socket_bound: false,
          req_level: 1,
          slots: {
            armour: {
              kind: "Rune",
              req_level: 1,
              is_socket_bound: false,
              stats: ["+12% to Fire Resistance"],
              bonded: [],
            },
          },
        },
      ],
      emotions: [],
      excluded_jewel_emotions: [],
      instills: [],
      gold_respec_prices: [],
      spirit_supports: [],
    });
    assert.equal(limitedCatalogRes.ok, true);
    if (!limitedCatalogRes.ok) return;

    const rawArmour = "Rarity: RARE\nTest Armour\nVile Robe\nSockets: S S\nImplicits: 0";
    const parity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: rawArmour,
      baseName: "Vile Robe",
      socketBoundNames: limitedCatalogRes.value.socketBoundNames,
    });
    const slot: EquippedSlotAudit = {
      slotName: "Body Armour",
      itemId: 1,
      name: "Test Armour",
      baseName: "Vile Robe",
      rarity: "RARE",
      itemType: "Body Armour",
      rawText: rawArmour,
      parity,
      editableSocketCount: 2,
      preservedBoundRunes: [],
      catalystEligible: false,
      isWeaponSlot: false,
    };

    const plan = solveRuneAllocation({
      slots: [slot],
      hardDeficits: {
        str: 0,
        dex: 0,
        int: 0,
        fire: 30,
        cold: 0,
        lightning: 0,
        chaos: 0,
        spirit: 0,
      },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: limitedCatalogRes.value,
      charLevel: 90,
    });

    assert.equal(plan.assignments.length, 2);
    const sharedGroupCount = plan.assignments.filter(
      (a) => a.runeName === "Unique Fire Core" || a.runeName === "Sibling Fire Core",
    ).length;
    assert.equal(sharedGroupCount, 1, "Must assign at most one augment from shared limitId group");
    assert.ok(plan.assignments.some((a) => a.runeName === "Desert Rune"));
  });
});
