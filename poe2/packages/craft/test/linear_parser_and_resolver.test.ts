// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CraftL10nIndex } from "../src/catalog/l10n_index.js";
import { normKey, stripNumbersToPattern } from "../src/catalog/slug_compiler.js";
import {
  cleanRichMarkup,
  detectDomainAndStrip,
  parseCatalystTag,
  parseItemDocument,
} from "../src/item/clipboard_parser.js";
import { evaluateItemDivineEv } from "../src/item/divine_ev.js";
import { cleanModPhrase, rankTargetSuggestions } from "../src/pool/math.js";
import { resolveTargetSpec } from "../src/pool/target_resolver.js";
import type { ModEntry } from "../src/types.js";

function sampleLifeMod(overrides: Partial<ModEntry> = {}): ModEntry {
  return {
    modId: "IncreasedLife1_",
    modType: "IncreasedLife",
    familyId: "IncreasedLife",
    families: ["IncreasedLife"],
    baseGroupSlug: "Body_Armours_str",
    sourcePool: "normal",
    affixSide: "prefix",
    affixName: "Athlete's",
    internalRankAsc: 1,
    displayTier: 1,
    requiredLevel: 54,
    weight: 1000,
    weightConfidence: "verified_community",
    bossTag: null,
    currencyName: null,
    isAlloy: false,
    removesMod: false,
    addsTags: [],
    modTags: ["life"],
    statText: "+(90-99) to maximum Life",
    isCraftedPool: false,
    ...overrides,
  };
}

describe("@pob4agents/craft linear parsing and target resolution", () => {
  it("parses EN/CN/TW waystone tiers and handles adversarial spaces linearly", () => {
    const l10n = new CraftL10nIndex();
    assert.equal(l10n.lookupExactBase("Waystone (Tier 15)")?.slug, "Waystones_top_tier");
    assert.equal(l10n.lookupExactBase("引路石 (阶级 12 阶)")?.slug, "Waystones_top_tier");
    assert.equal(l10n.lookupExactBase("换界石（6阶）")?.slug, "Waystones_mid_tier");
    assert.equal(l10n.lookupExactBase(`引路石(0${" ".repeat(20_000)}`), null);
  });

  it("normalizes keys, patterns, and rich markup without quadratic backtracking", () => {
    assert.equal(normKey("___Fire_Res___"), "fire_res");
    assert.equal(normKey(`${"_".repeat(20_000)}a`), "a");
    assert.equal(stripNumbersToPattern("+(10-20) to maximum Life"), "# to maximum life");
    assert.equal(stripNumbersToPattern("(".repeat(20_000)), "(".repeat(20_000));
    assert.equal(cleanRichMarkup("[Fire|Fire Damage]"), "Fire Damage");
    assert.equal(cleanRichMarkup("[".repeat(20_000)), "[".repeat(20_000));
  });

  it("cleans mod phrases, ranks suggestions, and resolves targets linearly", () => {
    assert.equal(cleanModPhrase("+(10-20)% to Fire Resistance", "fallback"), "Fire Resistance");
    assert.equal(cleanModPhrase("(".repeat(20_000), "fallback"), "(".repeat(20_000));

    const mods = [sampleLifeMod()];
    const ranked = rankTargetSuggestions(mods, `T1 ${" ".repeat(20_000)}maximum life`);
    assert.ok(ranked.length > 0);
    assert.ok(ranked[0]?.includes("maximum Life"));

    const byId = resolveTargetSpec(mods, "Body_Armours_str", "IncreasedLife1");
    assert.equal(byId.modType, "IncreasedLife");

    const byTier = resolveTargetSpec(mods, "Body_Armours_str", "T1 maximum life");
    assert.equal(byTier.modType, "IncreasedLife");

    assert.throws(() => resolveTargetSpec(mods, "Body_Armours_str", `T0 ${"  ".repeat(10_000)}`));
    assert.throws(() =>
      resolveTargetSpec(mods, "Body_Armours_str", `${"_".repeat(20_000)}no_such_mod`),
    );
  });

  it("strips PoB meta tags cleanly and handles adversarial repeated {range:/tags:/variant: linearly", () => {
    assert.equal(
      detectDomainAndStrip(
        "{range:0.5}{tags:life,defence}{variant:1,2}{mutated}{unscalable}{custom}+85 to maximum Life",
      ).cleanedText,
      "+85 to maximum Life",
    );
    assert.equal(
      detectDomainAndStrip("{RANGE:0.5}{TAGS:fire}{VARIANT:2}{MUTATED}+10% to Fire Resistance")
        .cleanedText,
      "+10% to Fire Resistance",
    );
    assert.equal(
      detectDomainAndStrip("{range:}{tags:}{variant:}{unknown}+10 to maximum Life").cleanedText,
      "{range:}{tags:}{variant:}{unknown}+10 to maximum Life",
    );
    assert.equal(
      detectDomainAndStrip("{foo{range:0.5}+50 to maximum Life").cleanedText,
      "{foo+50 to maximum Life",
    );
    assert.equal(
      detectDomainAndStrip("{{range:0.5}}+50 to maximum Life").cleanedText,
      "{}+50 to maximum Life",
    );

    const repeatedDoubleRange = "{{range:".repeat(4000);
    const repeatedRange = "{range:".repeat(20_000);
    const repeatedTags = "{{tags:".repeat(4000);
    const repeatedVariant = "{{variant:".repeat(4000);
    const repeatedUnmatchedWithClose = `${"{foo".repeat(4000)}}`;
    const repeatedRangeWithClose = `${"{range:".repeat(4000)}}`;

    const t0 = performance.now();
    assert.equal(detectDomainAndStrip(repeatedDoubleRange).cleanedText, repeatedDoubleRange);
    assert.equal(detectDomainAndStrip(repeatedRange).cleanedText, repeatedRange);
    assert.equal(detectDomainAndStrip(repeatedTags).cleanedText, repeatedTags);
    assert.equal(detectDomainAndStrip(repeatedVariant).cleanedText, repeatedVariant);
    assert.equal(
      detectDomainAndStrip(repeatedUnmatchedWithClose).cleanedText,
      repeatedUnmatchedWithClose,
    );
    assert.equal(detectDomainAndStrip(repeatedRangeWithClose).cleanedText, "");

    const doc = parseItemDocument(
      [
        "Rarity: Rare",
        "Stress Ring",
        "Ruby Ring",
        "--------",
        "Item Level: 82",
        "--------",
        repeatedDoubleRange,
      ].join("\n"),
    );
    assert.equal(doc.rawModLines.length, 1);
    assert.equal(doc.rawModLines[0]?.cleanText, repeatedDoubleRange);

    const divineRes = evaluateItemDivineEv(
      [
        "Rarity: Rare",
        "Stress Ring",
        "Ruby Ring",
        "--------",
        "Item Level: 82",
        "--------",
        repeatedDoubleRange,
      ].join("\n"),
    );
    assert.equal(divineRes.ok, false);
    assert.equal(parseCatalystTag("(".repeat(4000)), null);
    assert.equal(parseItemDocument(`{Prefix ${"“".repeat(4000)}}`).rawModLines.length, 0);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 2000, `expected linear-time PoB tag stripping, took ${elapsedMs}ms`);
  });
});
