// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import type { GroundBatchLookupResult } from "@pob4agents/game-store";
import { utf8JsonBytes } from "../src/tool_result.js";
import { shrinkBatchResultToBudget } from "../src/tools/ground_budget.js";

function makeOversizedBatchResult(missedQueries: readonly string[]): GroundBatchLookupResult {
  const emptyStrings: readonly string[] = [];
  const results = missedQueries.map((q) => ({
    query: q,
    normalizedQuery: q.toLowerCase(),
    hit: false,
    status: "miss" as const,
    cardCount: 0,
    cookbookCount: 0,
    referenceCount: 0,
    cardSlugs: emptyStrings,
    cookbookSlugs: emptyStrings,
    referenceSlugs: emptyStrings,
    warningRuleIds: emptyStrings,
  }));
  return {
    ok: true,
    game: "poe2",
    batch: true,
    patch: "1.0",
    activeEnginePatch: "1.0",
    queries: [...missedQueries],
    inputQueryCount: missedQueries.length,
    queryCount: missedQueries.length,
    limitPerQuery: 5,
    hitQueryCount: 0,
    missQueryCount: missedQueries.length,
    missedQueries: [...missedQueries],
    totalUniqueCards: 123456,
    totalUniqueCookbookEntries: 123456,
    totalUniqueReferenceEntries: 123456,
    count: 0,
    cards: [],
    cookbookCount: 0,
    cookbookEntries: [],
    referenceCount: 0,
    referenceEntries: [],
    results,
    warnings: [],
    elapsedMs: 1,
    truncated: false,
  };
}

describe("ground_budget 512B missedQueries retention", () => {
  it("continues past an oversized first missedQueries entry under a tight 512B-class budget to retain shorter trailing entries", () => {
    // Under dual-track 512B responses, the structured track receives ~256B.
    // Construct a minimal batch fallback where remaining bytes fit a 1-byte ASCII query (`"a"`)
    // but cannot fit even a single 4-byte emoji character (`"🔥"`) from the first missed query.
    const sample = makeOversizedBatchResult(["🔥_multibyte_first_miss", "a"]);
    const baseProbe = {
      ok: true,
      batch: true,
      truncated: true,
      totalQueries: sample.queryCount,
      count: 0,
      cards: [],
      cookbookEntries: [],
      referenceEntries: [],
      results: [],
      resultsOmitted: sample.results.length,
      cardsOmitted: sample.totalUniqueCards,
      cookbookEntriesOmitted: sample.totalUniqueCookbookEntries,
      referenceEntriesOmitted: sample.totalUniqueReferenceEntries,
    };
    const exactBudgetForAsciiOnly = utf8JsonBytes({ ...baseProbe, missedQueries: ["a"] });
    const budgetForEmoji = utf8JsonBytes({ ...baseProbe, missedQueries: ["🔥"] });
    assert.ok(
      exactBudgetForAsciiOnly < budgetForEmoji && exactBudgetForAsciiOnly <= 512,
      `expected ascii-only budget (${exactBudgetForAsciiOnly}) < emoji budget (${budgetForEmoji}) <= 512`,
    );

    const out = shrinkBatchResultToBudget(sample, exactBudgetForAsciiOnly);
    assert.ok(utf8JsonBytes(out) <= exactBudgetForAsciiOnly);
    assert.ok(isRecord(out));
    const missed = out.missedQueries;
    assert.deepEqual(
      missed,
      ["a"],
      `expected trailing shorter ASCII missed query to survive instead of early break dropping all: ${JSON.stringify(out)}`,
    );
  });

  it("skips a non-fitting middle missedQueries entry and retains a subsequent short entry within 512B", () => {
    const sample = makeOversizedBatchResult(["hit0", "long_middle_unmodeled_term", "z"]);
    const baseProbe = {
      ok: true,
      batch: true,
      truncated: true,
      totalQueries: sample.queryCount,
      count: 0,
      cards: [],
      cookbookEntries: [],
      referenceEntries: [],
      results: [],
      resultsOmitted: sample.results.length,
      cardsOmitted: sample.totalUniqueCards,
      cookbookEntriesOmitted: sample.totalUniqueCookbookEntries,
      referenceEntriesOmitted: sample.totalUniqueReferenceEntries,
    };
    // Fits ["hit0","z"] (second entry `lo...` needs 5 chars + 3 overhead = 8B, whereas `z` needs 4B).
    const exactBudget = utf8JsonBytes({ ...baseProbe, missedQueries: ["hit0", "z"] });
    assert.ok(exactBudget <= 512);

    const out = shrinkBatchResultToBudget(sample, exactBudget);
    assert.ok(utf8JsonBytes(out) <= exactBudget);
    assert.ok(isRecord(out));
    const missed = out.missedQueries;
    assert.deepEqual(
      missed,
      ["hit0", "z"],
      `expected short third missed query to be retained after middle entry could not shrink: ${JSON.stringify(out)}`,
    );
  });
});
