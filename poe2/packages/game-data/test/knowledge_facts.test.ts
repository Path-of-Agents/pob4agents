// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  auditFactKnowledge,
  buildFactCardIndex,
  classifyFactProvenance,
  type FactCard,
  parseFactCards,
  queryFactCards,
  unquotableFactSlugs,
} from "@pob4agents/game-data";
import { FACT_CARD_PROVENANCE_RE, FactCardSchema } from "@pob4agents/schema";
import { validateFactProvenance } from "../src/knowledge/fact_cards.js";

function card(
  slug: string,
  sourceRef: string,
  patchVerified = "0.5.5",
  reviewDate?: string,
): FactCard {
  return {
    slug,
    title: slug,
    category: "mechanics",
    tags: [],
    poe1OrStaleTrap: "trap",
    poe2LiveRule: "rule",
    formulaExpr: "1",
    sourceRef,
    patchVerified,
    ...(reviewDate !== undefined ? { reviewDate } : {}),
  };
}

describe("knowledge fact trust classification", () => {
  it("marks a PoB2 Lua source official and a wiki source manual", () => {
    const engine = classifyFactProvenance(card("a", "PoB2 v0.23.1 CalcOffence.lua"));
    assert.equal(engine.trust, "official");
    assert.equal(engine.sourceKind, "engine-lua");

    const wiki = classifyFactProvenance(card("b", "https://www.poe2wiki.net/wiki/Flux"));
    assert.equal(wiki.trust, "manual");
    assert.equal(wiki.sourceKind, "wiki");
    assert.equal(wiki.url, "https://www.poe2wiki.net/wiki/Flux");

    const patch = classifyFactProvenance(card("c", "Patch 0.5.5 notes"));
    assert.equal(patch.trust, "manual");
    assert.equal(patch.sourceKind, "patch-notes");

    for (const ref of ["Patch 1.0 Notes", "Patch 1.0.0", "Patch 2.1.3 hotfix"]) {
      const nextPatch = classifyFactProvenance(card("p10", ref, "1.0.0"));
      assert.equal(nextPatch.trust, "manual", ref);
      assert.equal(nextPatch.sourceKind, "patch-notes", ref);
    }
  });

  it("accepts PoE2 1.0+ patch provenance and rejects missing or unverifiable sources", () => {
    for (const sourceRef of [
      "Patch 0.5.5 Notes",
      "Patch 1.0 Notes",
      "Patch 1.0.0",
      "Patch 1.2.3 Balance Manifesto",
    ]) {
      const parsed = parseFactCards([
        {
          slug: "patch_provenance_ok",
          title: "Patch provenance check",
          category: "mechanics",
          tags: ["patch"],
          poe1_or_stale_trap: "Old 0.5 behavior",
          poe2_live_rule: "Updated 1.0 behavior",
          formula_expr: "1",
          source_ref: sourceRef,
          patch_verified: "1.0.0",
        },
      ]);
      assert.equal(parsed.length, 1, sourceRef);
      assert.equal(parsed[0]?.sourceRef, sourceRef);
    }

    for (const badRef of ["", "   ", "Patch Notes", "Patch 1", "somewhere in my notes"]) {
      assert.throws(
        () => validateFactProvenance(card("missing_ref", badRef, "1.0.0")),
        (caught: unknown) => {
          assert.ok(caught instanceof AppError, badRef);
          assert.equal(caught.code, "POE2-MISSING-PROVENANCE", badRef);
          assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS, badRef);
          return true;
        },
      );
    }

    assert.throws(
      () => validateFactProvenance(card("missing_patch_verified", "Patch 1.0.0", "   ")),
      (caught: unknown) =>
        caught instanceof AppError &&
        caught.code === "POE2-MISSING-PROVENANCE" &&
        caught.exitCode === EXIT_CODES.INVALID_ARGS,
    );
  });

  it("refuses to promote a repo-local or unrecognised reference", () => {
    for (const ref of ["repo://docs/PHASE1_MVP.md", "somewhere in my notes"]) {
      const provenance = classifyFactProvenance(card("x", ref));
      assert.equal(provenance.trust, "unverified", ref);
    }
  });

  it("counts coverage and honors both card.reviewDate and knownReviewDates", () => {
    const cards = [
      card("a", "PoB2 CalcOffence.lua"),
      card("b", "https://poe2db.tw/us/Flux"),
      card("c", "docs/PHASE1_MVP.md"),
    ];
    const coverage = auditFactKnowledge(cards);
    assert.equal(coverage.total, 3);
    assert.equal(coverage.byTrust.official, 1);
    assert.equal(coverage.byTrust.manual, 1);
    assert.equal(coverage.byTrust.unverified, 1);
    assert.deepEqual([...coverage.unknownAge], ["a", "b", "c"]);

    const reviewedByArg = auditFactKnowledge(cards, ["b"]);
    assert.deepEqual([...reviewedByArg.unknownAge], ["a", "c"]);

    const mixedCards = [
      card("a", "PoB2 CalcOffence.lua", "1.0.0", "2026-12-19"),
      card("b", "https://poe2db.tw/us/Flux", "1.0.0"),
      card("c", "docs/PHASE1_MVP.md", "1.0.0", "   "),
    ];
    const reviewedMixed = auditFactKnowledge(mixedCards, ["b"]);
    assert.deepEqual([...reviewedMixed.unknownAge], ["c"]);
  });

  it("parses review_date onto FactCard when present and rejects invalid calendar dates", () => {
    const base = {
      slug: "review_date_passthrough",
      title: "Review date passthrough",
      category: "mechanics",
      tags: ["review"],
      poe1_or_stale_trap: "old",
      poe2_live_rule: "live",
      formula_expr: "1",
      source_ref: "Patch 1.0.0 Notes",
      patch_verified: "1.0.0",
    };

    const withDate = parseFactCards([{ ...base, review_date: "2026-12-19" }]);
    assert.equal(withDate.length, 1);
    assert.equal(withDate[0]?.reviewDate, "2026-12-19");

    const withoutDate = parseFactCards([base]);
    assert.equal(withoutDate.length, 1);
    assert.equal(withoutDate[0] !== undefined && "reviewDate" in withoutDate[0], false);

    assert.throws(() => parseFactCards([{ ...base, review_date: "2026-02-30" }]));
  });

  it("lists unquotable cards by trust and by weak patch tier", () => {
    const cards = [
      card("official", "PoB2 CalcOffence.lua"),
      card("manual", "https://poe2wiki.net/wiki/Omen"),
      card("repo", "docs/x.md"),
      card("estimate", "PoB2 CalcOffence.lua", "empirical_estimate"),
    ];
    const slugs = unquotableFactSlugs(cards, ["empirical_estimate"]);
    assert.deepEqual([...slugs].sort(), ["estimate", "repo"]);
  });

  it("validates 1.0 Duelist & Shadow ascendancy SSOT cards against FactCardSchema, PROVENANCE_RE, and bilingual queryFactCards", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const factsPath = path.resolve(here, "../../../../assets/data/mechanics_facts.json");
    const rawText = fs.readFileSync(factsPath, "utf8");
    const rawParsed: unknown = JSON.parse(rawText);
    assert.ok(Array.isArray(rawParsed));

    const targetSlugs = [
      "duelist_1_0_ascendancies_master_at_arms_and_knight",
      "shadow_1_0_ascendancies_assassin_and_infiltrator",
    ] as const;

    for (const slug of targetSlugs) {
      const rawCard: unknown = rawParsed.find(
        (item: unknown) =>
          typeof item === "object" &&
          item !== null &&
          Object.hasOwn(item, "slug") &&
          Reflect.get(item, "slug") === slug,
      );
      assert.ok(rawCard !== undefined, `missing SSOT card '${slug}' in mechanics_facts.json`);
      const validated = FactCardSchema.parse(rawCard);
      assert.equal(validated.patch_verified, "1.0.0");
      assert.match(validated.source_ref, /PoE2 Patch 1\.0\.0 Notes/);
      assert.equal(
        FACT_CARD_PROVENANCE_RE.test(validated.source_ref.trim()),
        true,
        `source_ref for '${slug}' must satisfy FACT_CARD_PROVENANCE_RE`,
      );
    }

    const cards = parseFactCards(rawText);
    assert.equal(cards.length, 67);
    for (const entry of cards) {
      assert.match(
        entry.reviewDate ?? "",
        /^\d{4}-\d{2}-\d{2}$/,
        `card '${entry.slug}' must carry ISO reviewDate`,
      );
    }
    const verisiumCard = cards.find(
      (c) => c.slug === "crafting_verisium_unique_only_upgrade_bases_1_0",
    );
    assert.ok(verisiumCard !== undefined);
    assert.equal(verisiumCard.reviewDate, "2026-12-21");
    const shippedCoverage = auditFactKnowledge(cards);
    assert.equal(shippedCoverage.total, 67);
    assert.deepEqual([...shippedCoverage.unknownAge], []);

    for (const slug of targetSlugs) {
      const found = cards.find((c) => c.slug === slug);
      assert.ok(found !== undefined);
      const prov = classifyFactProvenance(found);
      assert.equal(prov.trust, "official");
    }

    const index = buildFactCardIndex(cards);
    const bilingualExpectations: ReadonlyArray<readonly [string, string]> = [
      ["武器大师", "duelist_1_0_ascendancies_master_at_arms_and_knight"],
      ["骑士", "duelist_1_0_ascendancies_master_at_arms_and_knight"],
      ["Master at Arms", "duelist_1_0_ascendancies_master_at_arms_and_knight"],
      ["Honourbound", "duelist_1_0_ascendancies_master_at_arms_and_knight"],
      ["刺客", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
      ["潜行者", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
      ["Runic Ward", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
      ["Lethal Venom", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
      ["符文结界", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
      ["坏死中毒", "shadow_1_0_ascendancies_assassin_and_infiltrator"],
    ];

    for (const [query, expectedSlug] of bilingualExpectations) {
      const res = queryFactCards(index, query, { patch: "1.0.0" });
      assert.ok(
        res.cards.some((c) => c.slug === expectedSlug),
        `queryFactCards(${JSON.stringify(query)}) expected '${expectedSlug}', got ${JSON.stringify(res.cards.map((c) => c.slug))}`,
      );
    }
  });
});
