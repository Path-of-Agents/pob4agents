// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildFactCardIndex,
  detectUniqueOnlyVerisiumBase,
  extractVerisiumMagicBase,
  formatUniqueOnlyBaseMessage,
  isUniqueOnlyVerisiumBase,
  parseFactCards,
  queryFactCards,
} from "@pob4agents/game-data";
import { UNIQUE_ONLY_RUNEFORGED_BASES } from "../src/guardrails/unique_only_bases_data.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MECHANICS_FACTS_PATH = path.resolve(HERE, "../../../../assets/data/mechanics_facts.json");

describe("Verisium Runeforged / Runemastered unique-only base guardrails", () => {
  it("classifies all 50 Class-A Runeforged unique-only bases across EN, CN, TW, and stacked quality prefixes", () => {
    assert.equal(UNIQUE_ONLY_RUNEFORGED_BASES.length, 50);

    for (const rec of UNIQUE_ONLY_RUNEFORGED_BASES) {
      const enHit = detectUniqueOnlyVerisiumBase(rec.canonicalEn);
      assert.ok(enHit !== null, `expected Class-A hit for ${rec.canonicalEn}`);
      assert.equal(enHit.tier, "runeforged");
      assert.equal(enHit.canonicalEn, rec.canonicalEn);
      assert.ok(enHit.reasonEn.includes(rec.canonicalEn));
      assert.ok(enHit.reasonZh.includes(rec.canonicalEn));

      const stackedEn = detectUniqueOnlyVerisiumBase(`Superior Exceptional ${rec.canonicalEn}`);
      assert.ok(stackedEn !== null, `expected stacked quality prefix hit for ${rec.canonicalEn}`);
      assert.equal(stackedEn.canonicalEn, rec.canonicalEn);

      for (const zh of rec.zhNames) {
        const zhHit = detectUniqueOnlyVerisiumBase(zh);
        assert.ok(zhHit !== null, `expected Class-A ZH hit for ${zh} (${rec.canonicalEn})`);
        assert.equal(zhHit.canonicalEn, rec.canonicalEn);

        const stackedZh = detectUniqueOnlyVerisiumBase(`精良的 ${zh}`);
        assert.ok(stackedZh !== null, `expected stacked ZH prefix hit for ${zh}`);
        assert.equal(stackedZh.canonicalEn, rec.canonicalEn);
      }
    }
  });

  it("classifies Class-A Runemastered upgrade bases (EN/CN/TW + notable unique carriers)", () => {
    const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
      ["Runemastered Wooden Club", "Runemastered Wooden Club", ["Brynhand's Mark"]],
      ["Superior Runemastered Wooden Club", "Runemastered Wooden Club", ["Brynhand's Mark"]],
      ["符文师匠木棒", "Runemastered Wooden Club", ["Brynhand's Mark"]],
      ["符煉木製棍棒", "Runemastered Wooden Club", ["Brynhand's Mark"]],
      ["Runemastered Torment Club", "Runemastered Torment Club", ["Mjölner", "Olrovasara"]],
      ["Runemastered Studded Boots", "Runemastered Studded Boots", ["Thunderstep"]],
      ["Runemastered Adorned Coat", "Runemastered Adorned Coat", ["Hyrri's Ire"]],
      ["Runemastered Altar Robe", "Runemastered Altar Robe", ["The Covenant"]],
      ["Runemastered Grand Regalia", "Runemastered Grand Regalia", ["Morior Invictus"]],
      ["符鍛吸血長劍", "Runemastered Vampiric Longsword", ["Agnar"]],
      ["Runemastered Aged Cuffs", "Runemastered Aged Cuffs", []],
      ["符文师匠饰装大衣", "符文师匠饰装大衣", []],
      ["符煉飾裝大衣", "符煉飾裝大衣", []],
    ];

    for (const [input, expectedCanonical, expectedCarriers] of cases) {
      const hit = detectUniqueOnlyVerisiumBase(input);
      assert.ok(hit !== null, `expected Runemastered hit for ${input}`);
      assert.equal(hit.tier, "runemastered");
      assert.equal(hit.canonicalEn, expectedCanonical);
      assert.deepEqual(hit.uniqueCarriers, expectedCarriers);
      assert.match(formatUniqueOnlyBaseMessage(hit, { rarity: "RARE" }), /暗金专属底材告警/);
      assert.match(
        formatUniqueOnlyBaseMessage(hit, { rarity: "RARE", lang: "en" }),
        /unique-only-base/,
      );
    }
  });

  it("preserves Class-B regular rare-craftable Runeforged armours and the Grasping Mail chain", () => {
    const allowedRareBases = [
      "Runeforged Steelmail Gauntlets",
      "Superior Runeforged Steelmail Gauntlets",
      "符文钢甲手甲",
      "符鍛鋼鎖護手",
      "Runeforged Vile Robe",
      "Runeforged Abyssal Cuirass",
      "Runeforged Fur Plate",
      "Runeforged Grasping Mail",
      "Runemastered Grasping Mail",
      "Runemastered  Grasping  Mail",
      "Runemastered Grasping Mail of the Fox",
      "Flaming Runemastered Grasping Mail of the Fox",
      "Superior Runemastered Grasping Mail",
      "Superior  Runemastered  Grasping  Mail  of  the  Fox",
      "符文师匠贪婪锁甲",
      "符煉貪婪鎧甲",
      "Runefather's Grasping Mail",
      "Wooden Club",
      "Slim Mace",
      "Vile Robe",
    ];

    for (const base of allowedRareBases) {
      assert.equal(
        isUniqueOnlyVerisiumBase(base),
        false,
        `must NOT false-positive on rare-craftable base: ${base}`,
      );
    }

    // Hint-assisted exemption must terminate without falling back to raw Magic text.
    assert.equal(
      detectUniqueOnlyVerisiumBase(
        "Runemastered Grasping Mail of the Fox",
        "Runemastered Grasping Mail",
      ),
      null,
    );

    // Control: Magic-suffixed and double-spaced Class-A bases still match with carriers.
    const magicRmClub = detectUniqueOnlyVerisiumBase("Runemastered Wooden Club of the Fox");
    assert.ok(magicRmClub !== null);
    assert.equal(magicRmClub.canonicalEn, "Runemastered Wooden Club");
    assert.deepEqual(magicRmClub.uniqueCarriers, ["Brynhand's Mark"]);

    const doubleSpaceRmClub = detectUniqueOnlyVerisiumBase("Runemastered  Wooden  Club");
    assert.ok(doubleSpaceRmClub !== null);
    assert.equal(doubleSpaceRmClub.canonicalEn, "Runemastered Wooden Club");
    assert.deepEqual(doubleSpaceRmClub.uniqueCarriers, ["Brynhand's Mark"]);

    const magicRfClub = detectUniqueOnlyVerisiumBase("Runeforged Wooden Club of the Fox");
    assert.ok(magicRfClub !== null);
    assert.equal(magicRfClub.canonicalEn, "Runeforged Wooden Club");
    assert.deepEqual(magicRfClub.uniqueCarriers, ["Brynhand's Mark"]);

    // Magic items carrying BOTH a prefix and suffix (plus CN/TW prefixed forms)
    const prefixedRmClub = detectUniqueOnlyVerisiumBase(
      "Flaming Runemastered Wooden Club of the Fox",
    );
    assert.ok(prefixedRmClub !== null);
    assert.equal(prefixedRmClub.tier, "runemastered");
    assert.equal(prefixedRmClub.canonicalEn, "Runemastered Wooden Club");
    assert.deepEqual(prefixedRmClub.uniqueCarriers, ["Brynhand's Mark"]);
    assert.equal(
      extractVerisiumMagicBase("Flaming Runemastered Wooden Club of the Fox"),
      "Runemastered Wooden Club",
    );

    const prefixedRfClub = detectUniqueOnlyVerisiumBase(
      "Flaming Runeforged Wooden Club of the Fox",
    );
    assert.ok(prefixedRfClub !== null);
    assert.equal(prefixedRfClub.tier, "runeforged");
    assert.equal(prefixedRfClub.canonicalEn, "Runeforged Wooden Club");
    assert.deepEqual(prefixedRfClub.uniqueCarriers, ["Brynhand's Mark"]);
    assert.equal(
      extractVerisiumMagicBase("Flaming Runeforged Wooden Club of the Fox"),
      "Runeforged Wooden Club",
    );

    for (const fistsCase of [
      "Flaming Runeforged Fists of Stone",
      "Flaming Runeforged Fists of Stone of the Fox",
    ]) {
      const hit = detectUniqueOnlyVerisiumBase(fistsCase);
      assert.ok(hit !== null, `expected Class-A hit for ${fistsCase}`);
      assert.equal(hit.canonicalEn, "Runeforged Fists of Stone");
      assert.equal(extractVerisiumMagicBase(fistsCase), "Runeforged Fists of Stone");
    }

    assert.equal(
      extractVerisiumMagicBase("Flaming Runemastered Grasping Mail of the Fox"),
      "Runemastered Grasping Mail",
    );
    assert.equal(
      extractVerisiumMagicBase("Superior  Flaming  Runemastered  Grasping  Mail  of  the  Fox"),
      "Runemastered Grasping Mail",
    );
    assert.equal(
      extractVerisiumMagicBase("Flaming Runeforged Steelmail Gauntlets of the Fox"),
      "Runeforged Steelmail Gauntlets",
    );
    assert.equal(
      isUniqueOnlyVerisiumBase("Flaming Runeforged Steelmail Gauntlets of the Fox"),
      false,
    );

    // CN/TW prefixed Magic Verisium forms
    const zhMagicRm = detectUniqueOnlyVerisiumBase("烈焰的 符文师匠木棒");
    assert.ok(zhMagicRm !== null);
    assert.equal(zhMagicRm.canonicalEn, "Runemastered Wooden Club");
    const zhMagicRf = detectUniqueOnlyVerisiumBase("烈焰的 符文木棒");
    assert.ok(zhMagicRf !== null);
    assert.equal(zhMagicRf.canonicalEn, "Runeforged Wooden Club");
    assert.equal(isUniqueOnlyVerisiumBase("烈焰的 符文师匠贪婪锁甲"), false);
    assert.equal(extractVerisiumMagicBase("烈焰的 符文师匠贪婪锁甲"), "符文师匠贪婪锁甲");
  });

  it("handles empty inputs, bare prefixes, and prototype-chain keys safely", () => {
    for (const input of [
      "",
      "   ",
      "Runemastered",
      "Runemastered   ",
      "Runemastered of the Fox",
      "Flaming Runemastered of the Fox",
      "Flaming Runeforged of the Fox",
      "Runeforged",
      "符文师匠",
      "符煉",
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty",
    ]) {
      assert.equal(detectUniqueOnlyVerisiumBase(input), null);
      assert.equal(extractVerisiumMagicBase(input), null);
    }
  });

  it("indexes the Verisium unique-only base fact card and reflects PR #415 mechanics_facts updates", () => {
    const raw = fs.readFileSync(MECHANICS_FACTS_PATH, "utf8");
    const cards = parseFactCards(raw);
    const index = buildFactCardIndex(cards);

    const slug = "crafting_verisium_unique_only_upgrade_bases_1_0";
    for (const query of [
      "Runemastered Wooden Club",
      "Runeforged Wooden Club",
      "Runeforged Slim Mace",
      "符文重铸",
      "师匠",
    ]) {
      const res = queryFactCards(index, query, { limit: 5, patch: "1.0.0" });
      assert.ok(
        res.cards.some((h) => h.slug === slug),
        `expected query '${query}' to retrieve '${slug}', got: ${res.cards.map((h) => h.slug).join(", ")}`,
      );
    }

    const orbCard = cards.find((c) => c.slug === "crafting_tiered_basic_orbs_floors");
    assert.ok(orbCard !== undefined);
    assert.ok(orbCard.poe2LiveRule.includes("Greater = floor 44"));
    assert.equal(orbCard.poe2LiveRule.includes("Greater = floor 55"), false);
    assert.ok(orbCard.formulaExpr.includes("{1, 44, 70}"));
    assert.equal(orbCard.reviewDate, "2026-12-21");

    const sanctCard = cards.find(
      (c) => c.slug === "crafting_sanctification_and_corruption_finishers",
    );
    assert.ok(sanctCard !== undefined);
    assert.equal(sanctCard.tags.includes("omen of corruption"), false);
    assert.equal(sanctCard.poe2LiveRule.includes("eliminate the no-change outcome"), false);
    assert.ok(sanctCard.poe2LiveRule.includes("retired"));
    assert.equal(sanctCard.reviewDate, "2026-12-21");
  });
});
