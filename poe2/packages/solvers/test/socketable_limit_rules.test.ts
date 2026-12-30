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
  type PriceLookup,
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

function makePriceBook(prices: Readonly<Record<string, number>>): PriceLookup {
  const pricesByKey: Record<string, number> = {};
  for (const [name, price] of Object.entries(prices)) {
    pricesByKey[name.trim().toLowerCase().replace(/\s+/g, " ")] = price;
  }
  return { pricesByKey, sourceSummary: "test_fixture" };
}

function buildLimitScenarioCatalog(): RuneInstillCatalog {
  const res = parseRuneInstillCatalog({
    version: "1.0.0",
    runes: [
      {
        name: "Guatelitzi's Thesis",
        zh_cn: "",
        zh_tw: "",
        kind: "Rune",
        is_socket_bound: false,
        req_level: 50,
        limit: 1,
        limit_id: "AncientAugment",
        slots: {
          armour: {
            kind: "Rune",
            req_level: 50,
            is_socket_bound: false,
            stats: ["+10% to Cold Resistance"],
            bonded: [],
          },
        },
      },
      {
        name: "Amanamu's Gaze",
        zh_cn: "",
        zh_tw: "",
        kind: "Rune",
        is_socket_bound: false,
        req_level: 50,
        limit: 1,
        limit_id: "AncientAugment",
        slots: {
          armour: {
            kind: "Rune",
            req_level: 50,
            is_socket_bound: false,
            stats: ["+25% to Fire Resistance"],
            bonded: [],
          },
        },
      },
      {
        name: "Quipolatl's Soul Core of Flow",
        zh_cn: "",
        zh_tw: "",
        kind: "SoulCore",
        is_socket_bound: false,
        req_level: 50,
        limit: 1,
        slots: {
          armour: {
            kind: "SoulCore",
            req_level: 50,
            is_socket_bound: false,
            stats: ["+24% to Lightning Resistance"],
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
      {
        name: "Storm Rune",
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
            stats: ["+12% to Lightning Resistance"],
            bonded: [],
          },
        },
      },
      {
        name: "Iron Rune",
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
            stats: ["+10 to Armour"],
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
  assert.equal(res.ok, true);
  if (!res.ok) {
    throw new Error("failed to parse scenario catalog");
  }
  return res.value;
}

function makeOccupiedSlot(
  catalog: RuneInstillCatalog,
  slotName: string,
  itemType: string,
  socketsLine: string,
  existingRunes: readonly string[],
  editableSocketCount: number,
  isWeaponSlot = false,
): EquippedSlotAudit {
  const rawText = [
    "Rarity: RARE",
    `Test ${slotName}`,
    "Vile Robe",
    socketsLine,
    ...existingRunes.map((rn) => `{rune}${rn}`),
    "Implicits: 0",
  ].join("\n");
  const baseParity = resolveItemAugmentTypes({
    itemType,
    rawText,
    baseName: "Vile Robe",
    socketBoundNames: catalog.socketBoundNames,
  });
  return {
    slotName,
    itemId: 1,
    name: `Test ${slotName}`,
    baseName: "Vile Robe",
    rarity: "RARE",
    itemType,
    rawText,
    parity: { ...baseParity, existingRunes: [...existingRunes] },
    editableSocketCount,
    preservedBoundRunes: [],
    catalystEligible: false,
    isWeaponSlot,
  };
}

function applySlotAssignments(
  existing: readonly string[],
  plan: ReturnType<typeof solveRuneAllocation>,
  slotName: string,
): string[] {
  const out = [...existing];
  for (const asgn of plan.assignments) {
    if (asgn.slotName === slotName) {
      out[asgn.socketIndex] = asgn.runeName;
    }
  }
  return out;
}

const ZERO_HARD_DEFICITS = {
  str: 0,
  dex: 0,
  int: 0,
  fire: 0,
  cold: 0,
  lightning: 0,
  chaos: 0,
  spirit: 0,
} as const;

describe("universal ModRunes.lua limit and limitId enforcement", () => {
  const catalog = loadRealCatalog();
  const scenarioCatalog = buildLimitScenarioCatalog();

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

    const thesis = getSocketableLimitInfo(catalog, "Guatelitzi's Thesis");
    const gaze = getSocketableLimitInfo(catalog, "Amanamu's Gaze");
    assert.ok(thesis !== null && gaze !== null);
    assert.equal(thesis.limit, 1);
    assert.equal(thesis.limitId, "AncientAugment");
    assert.equal(gaze.limitId, "AncientAugment");
    assert.equal(thesis.groupKey, gaze.groupKey);

    const alkem = getSocketableLimitInfo(catalog, "Legacy of Alkem Eira");
    const oaksworn = getSocketableLimitInfo(catalog, "Legacy of Oaksworn");
    assert.ok(alkem !== null && oaksworn !== null);
    assert.equal(alkem.limit, 1);
    assert.equal(alkem.limitId, "AldursLegacyLimit1");
    assert.equal(oaksworn.limitId, "AldursLegacyLimit1");
    assert.equal(alkem.groupKey, oaksworn.groupKey);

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

  it("prevents solveRuneAllocation from assigning two augments from the same shared limitId group into empty sockets", () => {
    const emptyTwoSockets = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S S",
      [],
      2,
    );
    const plan = solveRuneAllocation({
      slots: [emptyTwoSockets],
      hardDeficits: { ...ZERO_HARD_DEFICITS, fire: 30, cold: 10 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({
        "Amanamu's Gaze": 1,
        "Guatelitzi's Thesis": 1,
        "Desert Rune": 5,
      }),
    });

    assert.equal(plan.assignments.length, 2);
    const ancientCount = plan.assignments.filter(
      (a) => a.runeName === "Amanamu's Gaze" || a.runeName === "Guatelitzi's Thesis",
    ).length;
    assert.equal(ancientCount, 1, "Must assign at most one AncientAugment");
    assert.ok(plan.assignments.some((a) => a.runeName === "Desert Rune"));
  });

  it("enforces shared limitId across 2 occupied sockets when replacing only 1 socket", () => {
    const existing = ["Iron Rune", "Guatelitzi's Thesis"] as const;
    const twoSockEditable = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S S",
      existing,
      2,
    );
    const plan = solveRuneAllocation({
      slots: [twoSockEditable],
      hardDeficits: { ...ZERO_HARD_DEFICITS, fire: 12 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({ "Amanamu's Gaze": 1, "Desert Rune": 5 }),
    });
    assert.equal(plan.assignments.length, 1);
    const finalSockets = applySlotAssignments(existing, plan, "Body Armour");
    assert.equal(
      finalSockets.filter((r) => r === "Guatelitzi's Thesis" || r === "Amanamu's Gaze").length,
      1,
    );
    assert.equal(
      plan.assignments[0]?.socketIndex,
      1,
      "Amanamu's Gaze may only replace socket 1 holding Guatelitzi's Thesis, not socket 0",
    );

    const onlyFirstEditable = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S S",
      existing,
      1,
    );
    const blockedPlan = solveRuneAllocation({
      slots: [onlyFirstEditable],
      hardDeficits: { ...ZERO_HARD_DEFICITS, fire: 12 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({ "Amanamu's Gaze": 1, "Desert Rune": 5 }),
    });
    assert.equal(blockedPlan.assignments.length, 1);
    assert.equal(blockedPlan.assignments[0]?.runeName, "Desert Rune");
  });

  it("blocks duplicate same-name limit=1 augments in untouched sockets while allowing self-replacement", () => {
    const twoSockQuip = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S S",
      ["Iron Rune", "Quipolatl's Soul Core of Flow"],
      1,
    );
    const dupBlocked = solveRuneAllocation({
      slots: [twoSockQuip],
      hardDeficits: { ...ZERO_HARD_DEFICITS, lightning: 12 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({ "Quipolatl's Soul Core of Flow": 1, "Storm Rune": 5 }),
    });
    assert.equal(dupBlocked.assignments.length, 1);
    assert.equal(dupBlocked.assignments[0]?.runeName, "Storm Rune");

    const selfSlot = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S",
      ["Quipolatl's Soul Core of Flow"],
      1,
    );
    const selfAllowed = solveRuneAllocation({
      slots: [selfSlot],
      hardDeficits: { ...ZERO_HARD_DEFICITS, lightning: 20 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({ "Quipolatl's Soul Core of Flow": 1, "Storm Rune": 5 }),
    });
    assert.equal(selfAllowed.assignments.length, 1);
    assert.equal(selfAllowed.assignments[0]?.runeName, "Quipolatl's Soul Core of Flow");
  });

  it("blocks cross-item shared limitId conflicts from untouched editable slots during overcap and upgrade phases", () => {
    const editableWeaponHoldingThesis = makeOccupiedSlot(
      scenarioCatalog,
      "Weapon 1",
      "One Handed Axe",
      "Sockets: S",
      ["Guatelitzi's Thesis"],
      1,
      true,
    );
    const armourNeedingOvercap = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S",
      ["Iron Rune"],
      1,
    );
    const crossItemPlan = solveRuneAllocation({
      slots: [editableWeaponHoldingThesis, armourNeedingOvercap],
      hardDeficits: { ...ZERO_HARD_DEFICITS },
      overcapNeeds: { fire: 20, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      overcapMaxSingleEx: 5,
      maxSingleEx: 50,
      priceBook: makePriceBook({ "Amanamu's Gaze": 10, "Desert Rune": 4 }),
    });
    assert.equal(crossItemPlan.assignments.length, 1);
    assert.equal(crossItemPlan.assignments[0]?.runeName, "Desert Rune");
  });

  it("never lets a cheaper higher-stat limited augment Pareto-prune an unlimited fallback when another slot already holds that limitId", () => {
    const lockedHelmetWithThesis = makeOccupiedSlot(
      scenarioCatalog,
      "Helmet",
      "Helmet",
      "Sockets: S",
      ["Guatelitzi's Thesis"],
      0,
    );
    const emptyBodyArmour = makeOccupiedSlot(
      scenarioCatalog,
      "Body Armour",
      "Body Armour",
      "Sockets: S",
      [],
      1,
    );
    // Amanamu's Gaze (+25% Fire, 1 ex) strictly beats Desert Rune (+12% Fire, 10 ex) on cost and stats,
    // yet carries limit=1 / limitId=AncientAugment. Pareto pruning must keep Desert Rune so Body Armour
    // falls back cleanly when Helmet already holds Guatelitzi's Thesis (AncientAugment).
    const plan = solveRuneAllocation({
      slots: [lockedHelmetWithThesis, emptyBodyArmour],
      hardDeficits: { ...ZERO_HARD_DEFICITS, fire: 12 },
      overcapNeeds: { fire: 0, cold: 0, lightning: 0 },
      catalog: scenarioCatalog,
      charLevel: 90,
      priceBook: makePriceBook({ "Amanamu's Gaze": 1, "Desert Rune": 10 }),
    });
    assert.equal(plan.assignments.length, 1);
    assert.equal(plan.assignments[0]?.slotName, "Body Armour");
    assert.equal(plan.assignments[0]?.runeName, "Desert Rune");
    assert.equal(plan.remainingHard.fire, 0);
  });

  it("accumulates rune and jewel sockets across multi-line Sockets headers so trailing Sockets: J never zeroes editable sockets for rune rank", () => {
    const emptyTwoWithJ = [
      "Rarity: RARE",
      "Tempest Vest",
      "Vile Robe",
      "Sockets: S S",
      "Rune: None",
      "Rune: None",
      "Sockets: J",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const parity2 = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: emptyTwoWithJ,
      baseName: "Vile Robe",
      socketBoundNames: scenarioCatalog.socketBoundNames,
    });
    assert.equal(parity2.runeSocketCount, 2);
    assert.equal(parity2.jewelSocketCount, 1);

    const emptyThreeWithJ = [
      "Rarity: RARE",
      "Gale Coat",
      "Vile Robe",
      "Sockets: S S S",
      "Sockets: J",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");
    const parity3 = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: emptyThreeWithJ,
      baseName: "Vile Robe",
      socketBoundNames: scenarioCatalog.socketBoundNames,
    });
    assert.equal(parity3.runeSocketCount, 3);
    assert.equal(parity3.jewelSocketCount, 1);

    const oneRuneInTwoWithJ = [
      "Rarity: RARE",
      "Iron Garb",
      "Vile Robe",
      "Sockets: S S",
      "Rune: Desert Rune",
      "Sockets: J",
      "Implicits: 1",
      "{rune}+12% to Fire Resistance",
      "+80 to maximum Life",
    ].join("\n");
    const parity1 = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: oneRuneInTwoWithJ,
      baseName: "Vile Robe",
      socketBoundNames: scenarioCatalog.socketBoundNames,
    });
    assert.equal(parity1.runeSocketCount, 2);
    assert.equal(parity1.jewelSocketCount, 1);
    assert.deepEqual(parity1.existingRunes, ["Desert Rune"]);

    const ranked = rankRunesOffline({
      catalog: scenarioCatalog,
      itemType: "Body Armour",
      rawItemText: emptyTwoWithJ,
      metric: "TotalEHP",
      limit: 50,
    });
    assert.ok(ranked.evaluatedCount > 0);
    assert.ok(ranked.topCandidates.length > 0);
  });
});
