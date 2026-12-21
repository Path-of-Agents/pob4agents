// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isUniqueOnlyVerisiumBase } from "@pob4agents/game-data";
import {
  CraftMdpSolver,
  CraftSspV2Solver,
  computeIlvlSweetspot,
  inspectBasePool,
  inspectItemText,
  UniqueOnlyBaseError,
} from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("Craft rare-base guard for Verisium unique-only upgrade bases", () => {
  const engine = loadRealEngine();

  it("blocks Class-A unique-only Verisium bases across resolveBase, base-pool, sweetspot, and craft solvers", () => {
    const blockedBases = [
      "Runemastered Wooden Club",
      "Runeforged Wooden Club",
      "Runeforged Slim Mace",
      "Runemastered Adorned Coat",
      "Superior Runemastered Wooden Club",
      "符文师匠木棒",
      "符煉木製棍棒",
      "符文细柄钉锤",
    ];

    for (const base of blockedBases) {
      assert.throws(
        () => engine.resolveBase(base),
        (err: unknown) =>
          err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `resolveBase must reject ${base}`,
      );
      assert.throws(
        () => inspectBasePool(base, engine, { ilvl: 82 }),
        (err: unknown) =>
          err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `inspectBasePool must reject ${base}`,
      );
    }

    assert.throws(
      () => computeIlvlSweetspot(engine, "Runemastered Wooden Club", ["Physical Damage"]),
      (err: unknown) => err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );

    const mdp = new CraftMdpSolver(engine);
    assert.throws(
      () => mdp.planCraft("Runeforged Slim Mace", 82, ["Physical Damage"]),
      (err: unknown) => err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );

    const ssp = new CraftSspV2Solver(engine);
    assert.throws(
      () =>
        ssp.planCraftV2("Runemastered Wooden Club", 82, {
          mustHave: ["Physical Damage"],
        }),
      (err: unknown) => err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );
  });

  it("preserves Class-B rare-craftable Runeforged armours and Grasping Mail variants", () => {
    for (const base of [
      "Runeforged Steelmail Gauntlets",
      "Superior Runeforged Steelmail Gauntlets",
      "符文钢甲手甲",
      "Runeforged Vile Robe",
      "Runeforged Fur Plate",
      "Runeforged Grasping Mail",
      "Runemastered Grasping Mail",
      "Runemastered Grasping Mail of the Fox",
      "Flaming Runemastered Grasping Mail of the Fox",
    ]) {
      const resolved = engine.resolveBase(base);
      assert.ok(resolved.poe2dbSlug.length > 0, `expected valid rare base for ${base}`);
    }

    // Magic-suffixed Class-A controls must still reject in resolveBase and flag in inspectItemText.
    for (const badMagic of [
      "Runemastered Wooden Club of the Fox",
      "Runeforged Wooden Club of the Fox",
      "Runeforged Slim Mace of Skill",
    ]) {
      assert.throws(
        () => engine.resolveBase(badMagic),
        (err: unknown) =>
          err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `resolveBase must reject Magic Class-A base: ${badMagic}`,
      );
    }

    const magicGraspingMail = [
      "Item Class: Body Armours",
      "Rarity: Magic",
      "Runemastered Grasping Mail of the Fox",
      "--------",
      "Item Level: 82",
      "--------",
      "+25 to Dexterity",
    ].join("\n");
    const magicGraspingRep = inspectItemText(magicGraspingMail, engine);
    assert.equal(magicGraspingRep.baseType, "Runemastered Grasping Mail");
    assert.equal(
      magicGraspingRep.structuredWarnings.some((w) => w.code === "UNIQUE_ONLY_VERISIUM_BASE"),
      false,
    );

    const magicClassAClub = [
      "Item Class: One Hand Maces",
      "Rarity: Magic",
      "Runemastered Wooden Club of the Fox",
      "--------",
      "Item Level: 82",
      "--------",
      "+25 to Dexterity",
    ].join("\n");
    const magicClubRep = inspectItemText(magicClassAClub, engine);
    assert.equal(magicClubRep.isLegal055, false);
    assert.ok(
      magicClubRep.structuredWarnings.some(
        (w) => w.code === "UNIQUE_ONLY_VERISIUM_BASE" && w.severity === "error",
      ),
    );
  });

  it("flags non-Unique items on Class-A bases in inspectItemText and blocks crafting continuation", () => {
    const rareRunemasteredClub = [
      "Item Class: One Hand Maces",
      "Rarity: Rare",
      "Dread Crusher",
      "Runemastered Wooden Club",
      "--------",
      "Item Level: 82",
      "--------",
      "120% increased Physical Damage",
    ].join("\n");

    const rep = inspectItemText(rareRunemasteredClub, engine);
    assert.equal(rep.rarity, "RARE");
    assert.equal(rep.isLegal055, false);
    assert.ok(
      rep.structuredWarnings.some(
        (w) => w.code === "UNIQUE_ONLY_VERISIUM_BASE" && w.severity === "error",
      ),
    );
    assert.ok(rep.legalityIssues.some((l) => l.includes("Brynhand's Mark")));

    // Passing pre-resolved BaseItemEntry into MDP / SSP v2 (as `craft next` / `next-v2` do) must still reject.
    const mdp = new CraftMdpSolver(engine);
    assert.throws(
      () =>
        mdp.planCraft(rep.state.base, rep.state.ilvl, ["Physical Damage"], {
          startingState: rep.state,
        }),
      (err: unknown) => err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );

    const ssp = new CraftSspV2Solver(engine);
    assert.throws(
      () =>
        ssp.planCraftV2(
          rep.state.base,
          rep.state.ilvl,
          { mustHave: ["Physical Damage"] },
          { startingState: rep.state },
        ),
      (err: unknown) => err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
    );
  });

  it("allows legitimate Rarity: UNIQUE carriers on Class-A bases and Rarity: RARE on Class-B bases without warning", () => {
    const uniqueBrynhand = [
      "Item Class: One Hand Maces",
      "Rarity: Unique",
      "Brynhand's Mark",
      "Runemastered Wooden Club",
      "--------",
      "Item Level: 75",
      "--------",
      "Causes 40% increased Stun Buildup",
    ].join("\n");

    const uniqueMjolner = [
      "Item Class: One Hand Maces",
      "Rarity: Unique",
      "Mjölner",
      "Runemastered Torment Club",
      "--------",
      "Item Level: 82",
      "--------",
      "100% increased Physical Damage",
    ].join("\n");

    const uniqueThunderstep = [
      "Item Class: Boots",
      "Rarity: Unique",
      "Thunderstep",
      "Runemastered Studded Boots",
      "--------",
      "Item Level: 78",
      "--------",
      "20% increased Movement Speed",
    ].join("\n");

    const rareSteelmail = [
      "Item Class: Gloves",
      "Rarity: Rare",
      "Gale Grip",
      "Runeforged Steelmail Gauntlets",
      "--------",
      "Item Level: 82",
      "--------",
      "+65 to maximum Life",
    ].join("\n");

    for (const raw of [uniqueBrynhand, uniqueMjolner, uniqueThunderstep, rareSteelmail]) {
      const rep = inspectItemText(raw, engine);
      assert.equal(
        rep.structuredWarnings.some((w) => w.code === "UNIQUE_ONLY_VERISIUM_BASE"),
        false,
        `expected no UNIQUE_ONLY_VERISIUM_BASE warning for ${rep.itemName} (${rep.baseType})`,
      );
    }
  });

  it("excludes Class-A unique-only Verisium bases from suggestBases recommendations", () => {
    const enSuggestions = engine.store.l10n.suggestBases("Runemastered Wooden", 10);
    for (const s of enSuggestions) {
      assert.equal(isUniqueOnlyVerisiumBase(s), false, `suggestBases must not recommend ${s}`);
    }

    const zhSuggestions = engine.store.l10n.suggestBases("符文师匠木棒", 10);
    for (const s of zhSuggestions) {
      const enPart = /\(([^)]+)\)$/.exec(s)?.[1] ?? s;
      assert.equal(
        isUniqueOnlyVerisiumBase(enPart),
        false,
        `ZH suggestBases must not recommend ${s}`,
      );
    }
  });
});
