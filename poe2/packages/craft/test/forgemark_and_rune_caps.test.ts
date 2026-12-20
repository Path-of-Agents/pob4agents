// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import {
  collectForgemarkAdvisories,
  getCraft10LeverNote,
} from "../src/rules/patch10_advisories.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("PoE2 1.0 Special Rune Caps (Astrid's Creativity / Serle's Triumph) & Forgemark Guardrails", () => {
  const engine = loadRealEngine();

  // =========================================================================
  // 1. Astrid's Creativity: effectiveMaxCrafted = 2
  // =========================================================================
  it("allows 2 Crafted modifiers when Astrid's Creativity is socketed via (rune) or Rune header, and still rejects 3", () => {
    const doubleCraftBase = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Astrid Carapace",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life (crafted)",
      "+42% to Fire Resistance (crafted)",
    ];

    // Without Astrid's Creativity: 2 crafted mods is illegal
    const repNoAstrid = inspectItemText(doubleCraftBase.join("\n"), engine);
    assert.equal(repNoAstrid.isLegal055, false);
    assert.deepEqual(repNoAstrid.craftedSlot, { count: 2, max: 1, occupied: true });
    assert.ok(repNoAstrid.structuredWarnings.some((w) => w.code === "CRAFTED_SLOT_OVERFLOW"));

    // With EN `(rune)` Astrid's Creativity effect: 2 crafted mods is LEGAL
    const withEnRune = [
      ...doubleCraftBase.slice(0, 6),
      "Can have 1 additional Crafted Modifier (rune)",
      "--------",
      ...doubleCraftBase.slice(7),
    ].join("\n");
    const repEnRune = inspectItemText(withEnRune, engine);
    assert.equal(repEnRune.isLegal055, true, repEnRune.legalityIssues.join("; "));
    assert.deepEqual(repEnRune.craftedSlot, { count: 2, max: 2, occupied: true });
    assert.equal(repEnRune.legalityIssues.length, 0);

    // With CN `(符文)` Astrid's Creativity effect: 2 crafted mods is LEGAL (no double-count)
    const withCnRune = [
      ...doubleCraftBase.slice(0, 6),
      "可以有 1 个额外工艺词缀 (符文)",
      "--------",
      ...doubleCraftBase.slice(7),
    ].join("\n");
    const repCnRune = inspectItemText(withCnRune, engine);
    assert.equal(repCnRune.isLegal055, true, repCnRune.legalityIssues.join("; "));
    assert.deepEqual(repCnRune.craftedSlot, { count: 2, max: 2, occupied: true });

    // With Astrid's Creativity and only 1 crafted mod: occupied is false (1/2)
    const withAstridOneCraft = [
      ...doubleCraftBase.slice(0, 6),
      "Can have 1 additional Crafted Modifier (rune)",
      "--------",
      "+105 to maximum Life (crafted)",
    ].join("\n");
    const repAstridOne = inspectItemText(withAstridOneCraft, engine);
    assert.deepEqual(repAstridOne.craftedSlot, { count: 1, max: 2, occupied: false });
    assert.equal(repAstridOne.isLegal055, true);

    // With BOTH `Rune: Astrid's Creativity` header AND `(rune)` stat line: cap stays 2 (never 3), so 3 crafted mods fails
    const withBothAnd3Crafted = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Astrid Overflow",
      "Vile Robe",
      "Sockets: S S",
      "Rune: Astrid's Creativity",
      "--------",
      "Item Level: 82",
      "--------",
      "Can have 1 additional Crafted Modifier (rune)",
      "--------",
      "+105 to maximum Life (crafted)",
      "+42% to Fire Resistance (crafted)",
      "+40% to Cold Resistance (crafted)",
    ].join("\n");
    const repOverflow = inspectItemText(withBothAnd3Crafted, engine);
    assert.equal(repOverflow.craftedSlot.max, 2);
    assert.equal(repOverflow.craftedSlot.count, 3);
    assert.equal(repOverflow.isLegal055, false);
    assert.ok(repOverflow.structuredWarnings.some((w) => w.code === "CRAFTED_SLOT_OVERFLOW"));

    // Untagged explicit line (not domain === "rune") must NOT expand crafted cap
    const untaggedExplicit = [
      ...doubleCraftBase.slice(0, 6),
      "Can have 1 additional Crafted Modifier",
      ...doubleCraftBase.slice(7),
    ].join("\n");
    const repUntagged = inspectItemText(untaggedExplicit, engine);
    assert.equal(repUntagged.craftedSlot.max, 1);
    assert.equal(repUntagged.isLegal055, false);
  });

  // =========================================================================
  // 2. Serle's Triumph: effectiveMaxSuffixes = 4 on Rare (2 on Magic)
  // =========================================================================
  it("allows 4 Suffixes on Rare when Serle's Triumph is socketed, while still rejecting 4 on normal gear and 5 with Serle", () => {
    const fourSuffixBase = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Serle Vestment",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life",
      "+42% to Fire Resistance",
      "+40% to Cold Resistance",
      "+38% to Lightning Resistance",
      "+22% to Chaos Resistance",
    ];

    // Without Serle's Triumph: 4 suffixes on Rare is illegal
    const repNormal = inspectItemText(fourSuffixBase.join("\n"), engine);
    assert.equal(repNormal.maxSuffixes, 3);
    assert.equal(repNormal.suffixes.length, 4);
    assert.equal(repNormal.isLegal055, false);
    assert.ok(repNormal.structuredWarnings.some((w) => w.code === "AFFIX_SLOT_OVERFLOW"));

    // With EN `(rune)` Serle's Triumph effect: 4 suffixes is LEGAL
    const withEnSerle = [
      ...fourSuffixBase.slice(0, 6),
      "+1 Suffix Modifier allowed (rune)",
      "--------",
      ...fourSuffixBase.slice(7),
    ].join("\n");
    const repSerle = inspectItemText(withEnSerle, engine);
    assert.equal(repSerle.maxSuffixes, 4);
    assert.equal(repSerle.suffixes.length, 4);
    assert.equal(repSerle.openSuffixes, 0);
    assert.equal(repSerle.isLegal055, true, repSerle.legalityIssues.join("; "));

    // With TW `(符文)` Serle's Triumph effect: 4 suffixes is LEGAL
    const withTwSerle = [
      ...fourSuffixBase.slice(0, 6),
      "允許 +1 條後綴 (符文)",
      "--------",
      ...fourSuffixBase.slice(7),
    ].join("\n");
    const repTwSerle = inspectItemText(withTwSerle, engine);
    assert.equal(repTwSerle.maxSuffixes, 4);
    assert.equal(repTwSerle.isLegal055, true, repTwSerle.legalityIssues.join("; "));

    // With BOTH `Rune: Serle's Triumph` header AND `(rune)` line: cap stays 4 (never 5), so 5 suffixes fails
    const fiveSuffixWithSerle = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Serle Overflow",
      "Vile Robe",
      "Sockets: S S",
      "Rune: Serle's Triumph",
      "--------",
      "Item Level: 82",
      "--------",
      "+1 Suffix Modifier allowed (rune)",
      "--------",
      "+42% to Fire Resistance",
      "+40% to Cold Resistance",
      "+38% to Lightning Resistance",
      "+22% to Chaos Resistance",
      "+28 to Intelligence",
    ].join("\n");
    const repFive = inspectItemText(fiveSuffixWithSerle, engine);
    assert.equal(repFive.maxSuffixes, 4);
    assert.equal(repFive.suffixes.length, 5);
    assert.equal(repFive.isLegal055, false);
    assert.ok(repFive.structuredWarnings.some((w) => w.code === "AFFIX_SLOT_OVERFLOW"));
  });

  // =========================================================================
  // 3. Forgemark / Bloodvial brick-prevention guardrails & 1.0.1 Sanguar renames
  // =========================================================================
  it("enforces Forgemark fractured block, ilvl > 35 replace-not-upgrade warning, and ilvl >= 65 Bloodvial single cap", () => {
    // Campaign ilvl <= 35, non-fractured: safe for Act 1-2 Upgrading Forgemark
    const lowSafe = collectForgemarkAdvisories({ ilvl: 35, hasFractured: false });
    assert.deepEqual(lowSafe, []);

    // Already Fractured: hard guardrail blocks Forgemark / Bloodvial
    const fracBlocked = collectForgemarkAdvisories({ ilvl: 30, hasFractured: true });
    assert.equal(fracBlocked.length, 1);
    assert.ok(fracBlocked[0]?.includes("分裂词缀"));
    assert.ok(fracBlocked[0]?.includes("Forgemark"));

    // ilvl = 36 (> 35, < 65): emits replace+fracture (not upgrade) brick warning, NO Bloodvial >= 65 warning
    const midRisk = collectForgemarkAdvisories({ ilvl: 36, hasFractured: false });
    assert.equal(midRisk.length, 1);
    assert.ok(midRisk[0]?.includes("ilvl=36 > 35"));
    assert.ok(midRisk[0]?.includes("替换为随机分裂词缀"));
    assert.equal(
      midRisk.some((w) => w.includes("Bloodvial")),
      false,
    );

    // ilvl = 64: still below Bloodvial 65 threshold
    const at64 = collectForgemarkAdvisories({ ilvl: 64, hasFractured: false });
    assert.equal(
      at64.some((w) => w.includes("Bloodvial")),
      false,
    );

    // ilvl = 65: emits BOTH ilvl > 35 Forgemark brick warning AND ilvl >= 65 Bloodvial single-mark cap
    const at65 = collectForgemarkAdvisories({ ilvl: 65, hasFractured: false });
    assert.ok(at65.some((w) => w.includes("ilvl=65 > 35")));
    assert.ok(at65.some((w) => w.includes("ilvl=65 >= 65") && w.includes("上限 1 条")));

    // Existing Bloodmark at ilvl 82: explicitly flags single-mark cap occupied
    const hasBlood = collectForgemarkAdvisories({
      ilvl: 82,
      hasFractured: false,
      hasBloodmark: true,
    });
    assert.ok(hasBlood.some((w) => w.includes("已含 1 条鲜血印记")));

    // Legacy 1.0.0 Crimson Copper/Leather/Silver triggers 1.0.1 Sanguar rename note + ilvl > 35 block
    for (const [legacy, renamed] of [
      ["Crimson Copper", "Sanguar Resin"],
      ["Crimson Leather", "Sanguar Thread"],
      ["Crimson Silver", "Sanguar Oil"],
    ] as const) {
      const adv = collectForgemarkAdvisories({
        ilvl: 70,
        hasFractured: false,
        leverName: legacy,
      });
      assert.ok(
        adv.some((w) => w.includes(legacy) && w.includes(renamed)),
        `Expected rename note ${legacy} -> ${renamed}`,
      );
      const leverNote = getCraft10LeverNote(legacy);
      assert.ok(leverNote?.includes(renamed));
    }

    // Bloodvial & Forgemark lever notes via getCraft10LeverNote
    const bloodNote = getCraft10LeverNote("Bloodvial of Komaki");
    assert.ok(bloodNote?.includes("ilvl >= 65"));
    const sanguarNote = getCraft10LeverNote("Sanguar Resin");
    assert.ok(sanguarNote?.includes("Sanguar Resin") && sanguarNote.includes("ilvl <= 35"));
    const forgemarkNote = getCraft10LeverNote("Crimson Iron");
    assert.ok(forgemarkNote?.includes("Forgemark") && forgemarkNote.includes("ilvl > 35"));
  });

  it("surfaces Forgemark advisories in inspectItemText ONLY when item carries Forgemark/Bloodmark lines", () => {
    const ordinaryRare = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Clean Vest",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life",
    ].join("\n");
    const repClean = inspectItemText(ordinaryRare, engine);
    assert.equal(
      repClean.warnings.some((w) => w.includes("熔炉印记") || w.includes("鲜血印记")),
      false,
    );

    const forgemarkedRare = [
      "Item Class: Body Armours",
      "Rarity: Rare",
      "Marked Vest",
      "Vile Robe",
      "--------",
      "Item Level: 82",
      "--------",
      "+105 to maximum Life (fractured)",
      "Forgemark (Armour)",
    ].join("\n");
    const repMarked = inspectItemText(forgemarkedRare, engine);
    assert.ok(repMarked.warnings.some((w) => w.includes("禁止操作") && w.includes("分裂词缀")));
    assert.ok(repMarked.warnings.some((w) => w.includes("ilvl=82 > 35")));
    assert.ok(repMarked.warnings.some((w) => w.includes("ilvl=82 >= 65")));
  });
});
