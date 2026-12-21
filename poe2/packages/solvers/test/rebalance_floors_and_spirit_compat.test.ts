// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  allHardFloorsMet,
  buildOfflineSpiritPackOptions,
  type EquippedSlotAudit,
  filterCompatibleSpiritOptions,
  parseRuneInstillCatalog,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  type StatSnapshot,
  solveFixGaps,
  solveSpiritPlan,
  statSnapshotFromPobStats,
} from "@pob4agents/solvers";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(HERE, "../../../../assets/data/rune_instill_catalog.json.gz");

function loadCatalog(): RuneInstillCatalog {
  const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
  const parsed = parseRuneInstillCatalog(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error("failed to parse rune instill catalog");
  }
  return parsed.value;
}

function makeSnapshot(overrides: Partial<StatSnapshot> = {}): StatSnapshot {
  return {
    level: 93,
    ascendancy: "Titan",
    strVal: 350,
    reqStr: 212,
    dexVal: 93,
    reqDex: 94,
    intVal: 70,
    reqInt: 60,
    fireTotal: 83,
    fireMax: 75,
    coldTotal: 96,
    coldMax: 75,
    lightningTotal: 54,
    lightningMax: 75,
    chaosTotal: 25,
    chaosMax: 75,
    spiritTotal: 150,
    spiritReserved: 120,
    spiritUnreserved: 30,
    combinedDps: 250_000,
    totalEhp: 45_000,
    giantsBlood: false,
    ws2ReqStr: 0,
    ws2ReqDex: 0,
    ws2ReqInt: 0,
    ws2StrVal: null,
    ws2DexVal: null,
    ws2IntVal: null,
    ...overrides,
  };
}

describe("fix-gaps hard-floor, overcap, attribute, and Hulking Form boundaries", () => {
  const catalog = loadCatalog();

  it("reports allHardFloorsMet=false and stage5.needed=true on real Lightning/Fire-overcap/Dex deficits when no sockets or swaps can fix them", () => {
    const snap = makeSnapshot();
    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots: [],
      attrNodes: [],
      catalog,
      overcapTarget: 20,
      chaosTarget: 0,
    });

    assert.equal(report.allHardFloorsMet, false);
    assert.equal(report.stage5.needed, true);
    assert.equal(report.stage5.requiredStats.lightning, 21);
    assert.equal(report.stage5.requiredStats.dex, 1);
    assert.equal(report.stage5.overcapBonusStats.fire, 12);
    assert.equal(report.stage5.overcapBonusStats.lightning, 41);
  });

  it("marks allHardFloorsMet=false when only elemental overcap, chaos floor, or spirit is unmet", () => {
    const baseHealthy = makeSnapshot({
      dexVal: 100,
      fireTotal: 95,
      coldTotal: 95,
      lightningTotal: 95,
      chaosTotal: 20,
      spiritUnreserved: 10,
    });
    assert.equal(allHardFloorsMet(baseHealthy, 0, 20), true);

    // Fire +8% overcap (< 20% overcapTarget) must fail hardFloorsMet!
    const lowOvercap = makeSnapshot({ ...baseHealthy, fireTotal: 83 });
    assert.equal(allHardFloorsMet(lowOvercap, 0, 20), false);
    const overcapReport = solveFixGaps({
      current: lowOvercap,
      bareNet: lowOvercap,
      slots: [],
      attrNodes: [],
      catalog,
      overcapTarget: 20,
      chaosTarget: 0,
    });
    assert.equal(overcapReport.allHardFloorsMet, false);
    assert.equal(overcapReport.stage5.needed, true);
    assert.equal(overcapReport.stage5.overcapBonusStats.fire, 12);

    // Chaos below chaosTarget must fail!
    const lowChaos = makeSnapshot({ ...baseHealthy, chaosTotal: -10 });
    assert.equal(allHardFloorsMet(lowChaos, 0, 20), false);

    // Negative SpiritUnreserved must fail!
    const badSpirit = makeSnapshot({ ...baseHealthy, spiritReserved: 160, spiritUnreserved: -10 });
    assert.equal(allHardFloorsMet(badSpirit, 0, 20), false);
  });

  it("uses exact +5 per selectable attribute node even for Titan (Hulking Form #30115 does not scale selectable +5 attribute nodes)", () => {
    const snap = makeSnapshot({
      ascendancy: "Titan",
      strVal: 350,
      reqStr: 212,
      dexVal: 93,
      reqDex: 94,
      fireTotal: 95,
      coldTotal: 95,
      lightningTotal: 95,
    });
    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots: [],
      attrNodes: [{ nodeId: 101, currentAttr: "str", allocMode: 0, inRadiusJewel: false }],
      catalog,
      overcapTarget: 20,
      chaosTarget: 0,
    });

    assert.equal(report.stage1.swaps.length, 1);
    assert.equal(report.stage1.swaps[0]?.delta, 5);
    assert.equal(report.afterEstimated.dexVal, 98);
    assert.equal(report.afterEstimated.strVal, 345);
    assert.equal(report.allHardFloorsMet, true);
  });

  it("upgrades socketed runes to higher tiers to satisfy cap + overcap and never clamps lightningMax below 75 on MissingLightningResist=0", () => {
    const fromStats = statSnapshotFromPobStats({
      Str: 250,
      ReqStr: 200,
      Dex: 93,
      ReqDex: 94,
      Int: 70,
      ReqInt: 60,
      FireResist: 75,
      FireResistOverCap: 8,
      ColdResist: 75,
      ColdResistOverCap: 25,
      LightningResist: 54,
      MissingLightningResist: 0,
      ChaosResist: 10,
      Spirit: 100,
      SpiritUnreserved: 20,
    });
    assert.equal(fromStats.lightningMax, 75);
    assert.equal(fromStats.lightningTotal, 54);
    assert.equal(fromStats.fireTotal, 83);
    assert.equal(allHardFloorsMet(fromStats, 0, 20), false);

    const bodyRaw = [
      "Rarity: RARE",
      "Titan Plate",
      "Vaal Cuirass",
      "Sockets: S S",
      "Implicits: 0",
      "+120 to maximum Life",
    ].join("\n");
    const bootsRaw = [
      "Rarity: RARE",
      "Storm Greaves",
      "Titan Greaves",
      "Sockets: S S",
      "Implicits: 0",
      "+30% increased Movement Speed",
    ].join("\n");
    const slots: EquippedSlotAudit[] = [
      {
        slotName: "Body Armour",
        itemId: 1,
        name: "Titan Plate",
        baseName: "Vaal Cuirass",
        rarity: "RARE",
        itemType: "Body Armour",
        rawText: bodyRaw,
        parity: resolveItemAugmentTypes({
          itemType: "Body Armour",
          rawText: bodyRaw,
          socketBoundNames: catalog.socketBoundNames,
        }),
        editableSocketCount: 2,
        preservedBoundRunes: [],
        catalystEligible: false,
        isWeaponSlot: false,
      },
      {
        slotName: "Boots",
        itemId: 2,
        name: "Storm Greaves",
        baseName: "Titan Greaves",
        rarity: "RARE",
        itemType: "Boots",
        rawText: bootsRaw,
        parity: resolveItemAugmentTypes({
          itemType: "Boots",
          rawText: bootsRaw,
          socketBoundNames: catalog.socketBoundNames,
        }),
        editableSocketCount: 2,
        preservedBoundRunes: [],
        catalystEligible: false,
        isWeaponSlot: false,
      },
    ];
    const report = solveFixGaps({
      current: fromStats,
      bareNet: fromStats,
      slots,
      attrNodes: [{ nodeId: 10, currentAttr: "str", allocMode: 0, inRadiusJewel: false }],
      catalog,
      overcapTarget: 20,
      chaosTarget: 0,
    });
    assert.equal(report.allHardFloorsMet, true);
    assert.ok(report.afterEstimated.lightningTotal >= 95);
    assert.ok(report.afterEstimated.fireTotal >= 95);
    assert.ok(report.afterEstimated.dexVal >= 94);
  });
});

describe("Spirit offline preset compatibility filtering (attack vs spell builds)", () => {
  const catalog = loadCatalog();

  it("never recommends Archmage or ES/Evasion-only buffs to pure melee/slam Warrior Titan builds", () => {
    const rawOpts = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS");
    const { compatible, excluded } = filterCompatibleSpiritOptions(rawOpts, {
      className: "Warrior",
      ascendancy: "Titan",
      life: 3600,
      mana: 320,
      energyShield: 0,
      evasion: 0,
      mainSkillIsAttack: true,
      mainSkillIsSpell: false,
      mainSkillTags: ["attack", "melee", "slam"],
    });

    assert.equal(
      compatible.some((o) => o.optionId === "buff_archmage"),
      false,
    );
    assert.equal(
      compatible.some((o) => o.optionId === "buff_grim_feast"),
      false,
    );
    assert.equal(
      compatible.some((o) => o.optionId === "buff_ghost_dance"),
      false,
    );
    assert.ok(excluded.some((e) => e.optionId === "buff_archmage"));

    const plan = solveSpiritPlan({
      mode: "pack",
      targetSpirit: 180,
      options: compatible,
    });
    assert.equal(
      plan.selected.some((s) => s.optionId === "buff_archmage"),
      false,
    );

    // Also blocks Archmage on pure martial Warrior/Titan even if main skill tags weren't recognized.
    const fallbackFiltered = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS", {
      className: "Warrior",
      ascendancy: "Titan",
      life: 3600,
      mana: 320,
      energyShield: 0,
    });
    assert.equal(
      fallbackFiltered.some((o) => o.optionId === "buff_archmage"),
      false,
    );
  });

  it("keeps and recommends Archmage for high-mana Spell caster builds", () => {
    const compatible = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS", {
      className: "Sorceress",
      ascendancy: "Stormweaver",
      life: 1200,
      mana: 4500,
      energyShield: 3000,
      mainSkillIsAttack: false,
      mainSkillIsSpell: true,
      mainSkillTags: ["spell", "lightning"],
    });
    assert.equal(
      compatible.some((o) => o.optionId === "buff_archmage"),
      true,
    );
    const plan = solveSpiritPlan({
      mode: "pack",
      targetSpirit: 160,
      options: compatible,
    });
    assert.equal(
      plan.selected.some((s) => s.optionId === "buff_archmage"),
      true,
    );
  });

  it("lets structured mainSkillTags override a polluted mainSkillIsSpell=true flag", () => {
    const rawOpts = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS");
    const { compatible, excluded } = filterCompatibleSpiritOptions(rawOpts, {
      className: "Warrior",
      ascendancy: "Titan",
      life: 3200,
      mana: 1200,
      energyShield: 0,
      mainSkillIsAttack: true,
      mainSkillIsSpell: true,
      mainSkillTags: ["Attack", "Melee", "Slam"],
    });
    assert.equal(
      compatible.some((o) => o.optionId === "buff_archmage"),
      false,
    );
    assert.ok(excluded.some((e) => e.optionId === "buff_archmage"));
  });

  it("uses mainSkillName fallback when tags and explicit booleans are omitted (Stormweaver Lightning Arrow vs high-mana Warrior Spark)", () => {
    const stormweaverBow = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS", {
      className: "Sorceress",
      ascendancy: "Stormweaver",
      life: 1100,
      mana: 4200,
      energyShield: 3000,
      mainSkillName: "Lightning Arrow",
    });
    assert.equal(
      stormweaverBow.some((o) => o.optionId === "buff_archmage"),
      false,
    );

    const warriorSpark = buildOfflineSpiritPackOptions(catalog.spiritSupports, "CombinedDPS", {
      className: "Warrior",
      ascendancy: "Titan",
      life: 1500,
      mana: 3500,
      energyShield: 500,
      mainSkillName: "Spark",
    });
    assert.equal(
      warriorSpark.some((o) => o.optionId === "buff_archmage"),
      true,
    );
  });
});
