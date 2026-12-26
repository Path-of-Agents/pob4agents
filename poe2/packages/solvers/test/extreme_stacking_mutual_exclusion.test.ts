// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ExtremeCandidateInput,
  type ExtremeVetoContext,
  evaluateCandidateSevenGates,
} from "../src/extreme/p4_veto.js";
import { selectTierStackingCandidates } from "../src/extreme/p5_stacking.js";

function makeBaseContext(
  overrides?: Partial<ExtremeVetoContext>,
): Omit<ExtremeVetoContext, "targetTier"> {
  return {
    ascendancyName: "Deadeye",
    triggerModel: {
      kind: "standard",
      skillName: "Lightning Arrow",
      avgHit: 1000,
      rawPanelDps: 5000,
      modeledRealDps: 5000,
      cappedByMinUseTime: false,
      notes: [],
    },
    overcapTarget: 15,
    chaosFloor: 75,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    ...overrides,
  };
}

describe("P5 stacking mutual exclusion and G3 weapon handedness", () => {
  it("prevents stacking the same unique item on both Ring 1 and Ring 2", () => {
    const candidates: readonly ExtremeCandidateInput[] = [
      {
        id: "unique:ring_1:call_of_the_brotherhood",
        label: "Unique Swap (Ring 1): Call of the Brotherhood",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 1",
        rarity: "UNIQUE",
        uniqueName: "Call of the Brotherhood",
        deltaDpsPct: 14,
        deltaEhpPct: 0,
      },
      {
        id: "unique:ring_2:call_of_the_brotherhood",
        label: "Unique Swap (Ring 2): Call of the Brotherhood",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        rarity: "UNIQUE",
        uniqueName: "Call of the Brotherhood",
        deltaDpsPct: 12,
        deltaEhpPct: 0,
      },
      {
        id: "unique:ring_2:ming_heart",
        label: "Unique Swap (Ring 2): Ming's Heart",
        kind: "item",
        tierHint: "balanced",
        slot: "Ring 2",
        rarity: "UNIQUE",
        uniqueName: "Ming's Heart",
        deltaDpsPct: 8,
        deltaEhpPct: 0,
      },
    ];

    const res = selectTierStackingCandidates({
      tier: "balanced",
      candidates,
      baseContext: makeBaseContext(),
    });
    const ids = res.selected.map((s) => s.raw.id);
    assert.deepEqual(ids, ["unique:ring_1:call_of_the_brotherhood", "unique:ring_2:ming_heart"]);
  });

  it("mutually excludes Thief's Torment with any other ring slot in both score orders", () => {
    const thiefFirst = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [
        {
          id: "unique:ring_1:thiefs_torment",
          label: "Unique Swap (Ring 1): Thief's Torment",
          kind: "item",
          tierHint: "balanced",
          slot: "Ring 1",
          rarity: "UNIQUE",
          uniqueName: "Thief's Torment",
          deltaDpsPct: 18,
          deltaEhpPct: 2,
        },
        {
          id: "unique:ring_2:ming_heart",
          label: "Unique Swap (Ring 2): Ming's Heart",
          kind: "item",
          tierHint: "balanced",
          slot: "Ring 2",
          rarity: "UNIQUE",
          uniqueName: "Ming's Heart",
          deltaDpsPct: 12,
          deltaEhpPct: 0,
        },
      ],
      baseContext: makeBaseContext(),
    });
    assert.deepEqual(
      thiefFirst.selected.map((s) => s.raw.id),
      ["unique:ring_1:thiefs_torment"],
    );

    const otherRingFirst = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [
        {
          id: "unique:ring_2:ming_heart",
          label: "Unique Swap (Ring 2): Ming's Heart",
          kind: "item",
          tierHint: "balanced",
          slot: "Ring 2",
          rarity: "UNIQUE",
          uniqueName: "Ming's Heart",
          deltaDpsPct: 20,
          deltaEhpPct: 0,
        },
        {
          id: "unique:ring_1:thiefs_torment",
          label: "Unique Swap (Ring 1): Thief's Torment",
          kind: "item",
          tierHint: "balanced",
          slot: "Ring 1",
          rarity: "UNIQUE",
          uniqueName: "Thief's Torment",
          deltaDpsPct: 14,
          deltaEhpPct: 0,
        },
      ],
      baseContext: makeBaseContext(),
    });
    assert.deepEqual(
      otherRingFirst.selected.map((s) => s.raw.id),
      ["unique:ring_2:ming_heart"],
    );
  });

  it("prevents stacking duplicate limit=1 socketables across Helmet and Body Armour", () => {
    const res = selectTierStackingCandidates({
      tier: "balanced",
      candidates: [
        {
          id: "rune:helmet:soul_core_azcapa",
          label: "Rune Swap (Helmet): Soul Core of Azcapa",
          kind: "rune",
          tierHint: "balanced",
          slot: "Helmet",
          socketableLimitKey: "limit:azcapa",
          deltaDpsPct: 9,
          deltaEhpPct: 0,
        },
        {
          id: "rune:body_armour:soul_core_azcapa",
          label: "Rune Swap (Body Armour): Soul Core of Azcapa",
          kind: "rune",
          tierHint: "balanced",
          slot: "Body Armour",
          socketableLimitKey: "limit:azcapa",
          deltaDpsPct: 7,
          deltaEhpPct: 0,
        },
        {
          id: "rune:body_armour:iron_rune",
          label: "Rune Swap (Body Armour): Greater Iron Rune",
          kind: "rune",
          tierHint: "balanced",
          slot: "Body Armour",
          deltaDpsPct: 4,
          deltaEhpPct: 2,
        },
      ],
      baseContext: makeBaseContext(),
    });
    assert.deepEqual(
      res.selected.map((s) => s.raw.id),
      ["rune:helmet:soul_core_azcapa", "rune:body_armour:iron_rune"],
    );
  });

  it("mutually excludes a 2H Weapon 1 item swap against any Weapon 2 item or rune candidate", () => {
    const twoHandFirst = selectTierStackingCandidates({
      tier: "endgame",
      candidates: [
        {
          id: "unique:weapon_1:big_staff",
          label: "Unique Swap (Weapon 1): Whispering Ice",
          kind: "item",
          tierHint: "endgame",
          slot: "Weapon 1",
          rarity: "UNIQUE",
          uniqueName: "Whispering Ice",
          weaponHandedness: "2h",
          deltaDpsPct: 22,
          deltaEhpPct: 0,
        },
        {
          id: "unique:weapon_2:offhand_focus",
          label: "Unique Swap (Weapon 2): Threaded Light",
          kind: "item",
          tierHint: "balanced",
          slot: "Weapon 2",
          rarity: "UNIQUE",
          uniqueName: "Threaded Light",
          deltaDpsPct: 12,
          deltaEhpPct: 0,
        },
        {
          id: "rune:weapon_2:iron_rune",
          label: "Rune Swap (Weapon 2): Iron Rune",
          kind: "rune",
          tierHint: "budget",
          slot: "Weapon 2",
          deltaDpsPct: 6,
          deltaEhpPct: 0,
        },
      ],
      baseContext: makeBaseContext(),
    });
    assert.deepEqual(
      twoHandFirst.selected.map((s) => s.raw.id),
      ["unique:weapon_1:big_staff"],
    );

    const offhandFirst = selectTierStackingCandidates({
      tier: "endgame",
      candidates: [
        {
          id: "rune:weapon_2:iron_rune",
          label: "Rune Swap (Weapon 2): Iron Rune",
          kind: "rune",
          tierHint: "budget",
          slot: "Weapon 2",
          deltaDpsPct: 18,
          deltaEhpPct: 0,
        },
        {
          id: "unique:weapon_1:big_staff",
          label: "Unique Swap (Weapon 1): Whispering Ice",
          kind: "item",
          tierHint: "endgame",
          slot: "Weapon 1",
          rarity: "UNIQUE",
          uniqueName: "Whispering Ice",
          weaponHandedness: "2h",
          deltaDpsPct: 10,
          deltaEhpPct: 0,
        },
      ],
      baseContext: makeBaseContext(),
    });
    assert.deepEqual(
      offhandFirst.selected.map((s) => s.raw.id),
      ["rune:weapon_2:iron_rune"],
    );
  });

  it("allows a Weapon 2 unique Quiver on a 2H Bow build while still vetoing 1H Weapon 1 mismatch", () => {
    const bowCtx: ExtremeVetoContext = {
      ...makeBaseContext({ currentWeaponHandedness: "2h" }),
      targetTier: "balanced",
    };

    const quiverRes = evaluateCandidateSevenGates(
      {
        id: "unique:weapon_2:asphyxias_wrath",
        label: "Unique Swap (Weapon 2): Asphyxia's Wrath",
        kind: "item",
        tierHint: "balanced",
        slot: "Weapon 2",
        baseName: "Broadhead Quiver",
        rarity: "UNIQUE",
        uniqueName: "Asphyxia's Wrath",
        weaponHandedness: "1h",
        deltaDpsPct: 12,
        deltaEhpPct: 0,
      },
      bowCtx,
    );
    assert.equal(quiverRes.verdict, "SURVIVED");

    const wrongMainHandRes = evaluateCandidateSevenGates(
      {
        id: "unique:weapon_1:lifesprig",
        label: "Unique Swap (Weapon 1): Lifesprig",
        kind: "item",
        tierHint: "balanced",
        slot: "Weapon 1",
        baseName: "Attuned Wand",
        rarity: "UNIQUE",
        uniqueName: "Lifesprig",
        weaponHandedness: "1h",
        deltaDpsPct: 12,
        deltaEhpPct: 0,
      },
      bowCtx,
    );
    assert.equal(wrongMainHandRes.verdict, "VETOED");
    assert.ok(wrongMainHandRes.ledgerEntries.some((e) => e.gateId === "G3_LEGALITY"));
  });
});
