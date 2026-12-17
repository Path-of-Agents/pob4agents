// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectAugmentSideEffects } from "../src/rebalance/rune_effects.js";
import { filterCompatibleSpiritOptions } from "../src/rebalance/spirit.js";
import { estimateCatalystGains } from "../src/rebalance/step_attributes_catalysts.js";
import {
  applyAnointToAmuletRaw,
  extractExistingAnoint,
  parseSocketedEffectModifiers,
  resolveItemAugmentTypes,
} from "../src/rune/socket_rules.js";
import { auditReverseRoll, inspectTablet } from "../src/tablet/inspect.js";
import type { RealmMeta } from "../src/tablet/types.js";

function emptyRealmMeta(): RealmMeta {
  return {
    realm: "intl",
    league: "Standard",
    normalBases: ["Breach Tablet"],
    canonicalToLocal: new Map([["Breach Tablet", "Breach Tablet"]]),
    uniqueToLocal: new Map(),
    explicitById: new Map(),
    explicitEntries: [],
    hasPseudoUses: true,
  };
}

describe("@pob4agents/solvers linear mod, socket, spirit, and tablet parsing", () => {
  it("evaluates augment side effects, spirit options, and catalyst tags linearly", () => {
    const fx = inspectAugmentSideEffects([
      "-5% to all Maximum Elemental Resistances",
      "20% increased Attribute Requirements",
      "10% reduced maximum Life",
      "15% less Skill Reservation Efficiency",
      "10% less Attack Damage",
      "0".repeat(20_000),
    ]);
    assert.equal(fx.reducesMaxRes, true);
    assert.equal(fx.maxResDeltas.fire, -5);
    assert.equal(fx.attrReqIncrease, 20);
    assert.equal(fx.penaltyEx, 630);

    const unicodeMaxRes = inspectAugmentSideEffects(["\u0130 20% reduced Maximum Fire Resistance"]);
    assert.equal(unicodeMaxRes.reducesMaxRes, true);
    assert.equal(unicodeMaxRes.maxResDeltas.fire, -20);

    const spirit = filterCompatibleSpiritOptions(
      [
        {
          optionId: "buff_wind_dancer",
          choiceGroup: "buff_wind_dancer",
          kind: "pack_item",
          label: "Wind Dancer (30 Spirit)",
          spiritDelta: 30,
          deltaDps: 8,
          deltaEhp: 26,
          lossScore: 0,
          valueScore: 8,
        },
        {
          optionId: "adv_spaces",
          choiceGroup: "adv_spaces",
          kind: "pack_item",
          label: `Custom${" ".repeat(20_000)}Buff`,
          spiritDelta: 10,
          deltaDps: 1,
          deltaEhp: 1,
          lossScore: 0,
          valueScore: 1,
        },
      ],
      { currentReservationNames: ["Wind Dancer"] },
    );
    assert.equal(spirit.excluded.length, 1);
    assert.equal(spirit.compatible.length, 1);

    const cat = estimateCatalystGains(
      `{crafted}+40% to Fire Resistance\n${"{{".repeat(10_000)}`,
      "Xoph's Catalyst",
      20,
    );
    assert.equal(cat.gains.fire, 8);
  });

  it("parses socket modifiers, rune headers, and anoint lines linearly", () => {
    assert.deepEqual(
      parseSocketedEffectModifiers(
        `20% increased effect of socketed items\n15% increased effect of socketed runes\n10% increased effect of socketed soul cores\n${"0".repeat(20_000)}`,
      ),
      [20, 15, 10],
    );
    assert.deepEqual(
      parseSocketedEffectModifiers("\u0130 20% increased effect of socketed items\u0130"),
      [20, 0, 0],
    );

    const parity = resolveItemAugmentTypes({
      itemType: "Body Armour",
      rawText: [
        "Rarity: Rare",
        "Vile Robe",
        "Sockets: S S",
        "Rune: Iron Rune",
        `Sockets:${" ".repeat(20_000)}`,
        `Rune:${" ".repeat(20_000)}`,
        "Implicits: 0",
      ].join("\n"),
    });
    assert.equal(parity.runeSocketCount, 2);
    assert.deepEqual(parity.existingRunes, ["Iron Rune"]);

    assert.equal(extractExistingAnoint("{enchant}Allocates Wild Storm"), "Wild Storm");
    assert.equal(extractExistingAnoint(`allocates ${"  ".repeat(10_000)}\n`), null);

    const anointed = applyAnointToAmuletRaw(
      `Rarity: Rare\nSolar Amulet\nImplicits: 1\n{enchant}Allocates Old\nallocates ${"  ".repeat(10_000)}`,
      "Pure Power",
    );
    assert.equal(anointed.ok, true);
    if (anointed.ok) {
      assert.ok(anointed.value.includes("{enchant}Allocates Pure Power"));
    }

    for (const footer of ["Twice Corrupted", "双重腐化"]) {
      const blocked = applyAnointToAmuletRaw(
        `Rarity: Unique\nChoir of the Storm\nJade Amulet\nImplicits: 0\n${footer}`,
        "Pure Power",
      );
      assert.equal(blocked.ok, false);
      if (!blocked.ok) {
        assert.ok(blocked.error.message.includes("twice corrupted"));
      }
    }
  });

  it("inspects tablets and reverse rolls linearly on normal and adversarial inputs", () => {
    const besieged = auditReverseRoll("Wraeclast Besieged", [
      "(-6)% reduced Pack Size",
      "0".repeat(20_000),
    ]);
    assert.equal(besieged?.value, -6);
    assert.equal(besieged?.assessment, "TOP_ROLL_GOOD");

    const skies = auditReverseRoll("Clear Skies", ["5% reduced Deliriousness", "0".repeat(20_000)]);
    assert.equal(skies?.value, 5);
    assert.equal(skies?.assessment, "SAFER_TOP_ROLL");

    const faith = auditReverseRoll("Freedom of Faith", [
      "11% increased Tribute",
      "0".repeat(20_000),
    ]);
    assert.equal(faith?.value, 11);
    assert.equal(faith?.assessment, "TOP_ROLL_BETTER");

    const inspected = inspectTablet({
      text: [
        "Rarity: Rare",
        "Breach Tablet",
        "--------",
        "8 uses remaining",
        "--------",
        "0".repeat(20_000),
      ].join("\n"),
      targetMeta: emptyRealmMeta(),
    });
    assert.equal(inspected.usesRemaining, 8);
    assert.equal(inspected.rarity, "Rare");

    const cnAdversarial = inspectTablet({
      text: `稀有度:${" ".repeat(20_000)}\n裂隙石板\n--------\n剩余次数：7`,
      targetMeta: emptyRealmMeta(),
      realm: "cn",
    });
    assert.equal(cnAdversarial.usesRemaining, 7);
  });
});
