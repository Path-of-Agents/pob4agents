// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  COMPLEXITY_BUDGET_GUEST,
  consolidatePseudoStats,
  estimateQueryComplexity,
  prepareDualModeQuery,
  shardCountCandidates,
} from "../src/trade/complexity.js";
import { extractExactOptionStatFiltersFromItemRaw } from "../src/trade/item_option_stats.js";
import { loadTrade2MetaBundle, resolveTrade2MetaFixtureDir } from "../src/trade/meta_store.js";
import { lockSecurableQuery } from "../src/trade/securable.js";
import {
  isExplicitStatFilterSpec,
  mergeStatFiltersIntoQuery,
  parseStatFilterSpec,
} from "../src/trade/stat_filter_spec.js";
import {
  formatCompoundTrade2StatId,
  indexTrade2StatCatalog,
  isCompoundTrade2StatId,
  parseCompoundTrade2StatId,
} from "../src/trade/stat_options.js";
import { searchTrade2StatCatalog } from "../src/trade/stat_search_helpers.js";

function makeSyntheticDualFormDocs(): {
  readonly intl: Record<string, unknown>;
  readonly cn: Record<string, unknown>;
} {
  return {
    intl: {
      result: [
        {
          id: "explicit",
          label: "Explicit",
          entries: [
            {
              id: "explicit.stat_3850797892|33",
              text: "Grants Moderate Reaper Affinity",
              type: "explicit",
            },
            {
              id: "explicit.stat_3850797892|22",
              text: "Grants Moderate Thirst Affinity",
              type: "explicit",
            },
            {
              id: "explicit.stat_3299347043",
              text: "+# to maximum Life",
              type: "explicit",
            },
            {
              id: "explicit.stat_2954116742",
              text: "Allocates #",
              type: "explicit",
              option: {
                options: [
                  { id: 12345, text: "Beef" },
                  { id: 67890, text: "Deep Breathing" },
                ],
              },
            },
          ],
        },
        {
          id: "implicit",
          label: "Implicit",
          entries: [
            {
              id: "implicit.stat_3299347043",
              text: "+# to maximum Life",
              type: "implicit",
            },
          ],
        },
        {
          id: "enchant",
          label: "Enchant",
          entries: [
            {
              id: "enchant.stat_2954116742",
              text: "Allocates #",
              type: "enchant",
              option: {
                options: [
                  { id: 12345, text: "Beef" },
                  { id: "key_custom", text: "Custom Notable" },
                ],
              },
            },
          ],
        },
      ],
    },
    cn: {
      result: [
        {
          id: "explicit",
          label: "Explicit",
          entries: [
            {
              id: "explicit.stat_3850797892|33",
              text: "获得 Moderate Reaper Affinity",
              type: "explicit",
            },
            {
              id: "explicit.stat_3299347043",
              text: "+# 最大生命",
              type: "explicit",
            },
            {
              id: "explicit.stat_2954116742",
              text: "配置 #",
              type: "explicit",
              option: {
                options: [{ id: 12345, text: "蛮牛" }],
              },
            },
          ],
        },
        {
          id: "enchant",
          label: "Enchant",
          entries: [
            {
              id: "enchant.stat_2954116742",
              text: "配置 #",
              type: "enchant",
              option: {
                options: [
                  { id: 12345, text: "蛮牛" },
                  { id: "key_custom", text: "自定义核心" },
                ],
              },
            },
          ],
        },
      ],
    },
  };
}

describe("@pob4agents/market Trade2 compound stat|option and value.option base", () => {
  it("parses, formats, and strictly validates compound stat|option IDs and value.option shorthands", () => {
    const compound = parseCompoundTrade2StatId("explicit.stat_3850797892|33");
    assert.deepEqual(compound, {
      mode: "compound_id",
      id: "explicit.stat_3850797892|33",
      baseStatId: "explicit.stat_3850797892",
      groupType: "explicit",
      optionId: "33",
      optionValue: 33,
    });
    assert.equal(isCompoundTrade2StatId("explicit.stat_3850797892|33"), true);
    assert.equal(
      formatCompoundTrade2StatId("explicit.stat_3850797892", 33),
      "explicit.stat_3850797892|33",
    );
    assert.equal(
      formatCompoundTrade2StatId("ultimatum.stat_5", "alpha_1"),
      "ultimatum.stat_5|alpha_1",
    );

    const valueOptNum = parseCompoundTrade2StatId("enchant.stat_2954116742@12345");
    assert.deepEqual(valueOptNum, {
      mode: "value_option",
      id: "enchant.stat_2954116742",
      baseStatId: "enchant.stat_2954116742",
      groupType: "enchant",
      optionId: "12345",
      optionValue: 12345,
    });
    assert.equal(isCompoundTrade2StatId("enchant.stat_2954116742@12345"), false);

    const valueOptStr = parseCompoundTrade2StatId("explicit.stat_99@key_custom");
    assert.equal(valueOptStr?.optionValue, "key_custom");

    const leadingZero = parseCompoundTrade2StatId("explicit.stat_99@012");
    assert.equal(leadingZero?.optionValue, "012");

    const invalidInputs = [
      "",
      "explicit.stat_3850797892",
      "explicit.stat_3850797892|",
      "explicit.stat_3850797892|33|44",
      "explicit.stat_3850797892@1@2",
      "explicit.stat_3850797892|33@44",
      "explicit.stat_3850797892| 33",
      "explicit.stat_3850797892|33\n",
      "unknown.stat_1|2",
      "__proto__.stat_1|2",
      "explicit.__proto__|2",
      "explicit.stat_1|__proto__",
      "explicit.stat_1|constructor",
      "explicit.stat_1|prototype",
    ];
    for (const bad of invalidInputs) {
      assert.equal(parseCompoundTrade2StatId(bad), null, `Expected null for '${bad}'`);
      assert.equal(isCompoundTrade2StatId(bad), false, `Expected false for '${bad}'`);
    }

    assert.throws(
      () => formatCompoundTrade2StatId("bad.stat_1", 1),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () => formatCompoundTrade2StatId("explicit.stat_1", Number.NaN),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () => formatCompoundTrade2StatId("explicit.stat_1", "constructor"),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("indexes real tri-realm Trade2 fixtures and supports bilingual foldHan search on statCatalog", async () => {
    const fixtureDir = resolveTrade2MetaFixtureDir();
    assert.ok(fixtureDir !== null, "Expected bundled trade2_meta fixture directory");

    const [intlBundle, cnBundle, twBundle] = await Promise.all([
      loadTrade2MetaBundle("intl", { fixtureDir }),
      loadTrade2MetaBundle("cn", { fixtureDir }),
      loadTrade2MetaBundle("tw", { fixtureDir }),
    ]);

    // Real fixture entry present across intl, cn, tw
    const intlEntry = intlBundle.statCatalog.byId.get("explicit.stat_3850797892|33");
    assert.ok(intlEntry !== undefined);
    assert.equal(intlEntry.filterMode, "compound_id");
    assert.equal(intlEntry.baseStatId, "explicit.stat_3850797892");
    assert.equal(intlEntry.optionId, "33");
    assert.equal(intlEntry.text, "Grants Moderate Reaper Affinity");
    assert.deepEqual(intlEntry.filter, { id: "explicit.stat_3850797892|33" });

    const cnEntry = cnBundle.statCatalog.byId.get("explicit.stat_3850797892|33");
    assert.ok(cnEntry !== undefined);
    assert.equal(cnEntry.text, "获得 Moderate Reaper Affinity");
    assert.equal(cnEntry.intlText, "Grants Moderate Reaper Affinity");

    const twEntry = twBundle.statCatalog.byId.get("explicit.stat_3850797892|33");
    assert.ok(twEntry !== undefined);
    assert.equal(twEntry.text, "賦予Moderate Reaper Affinity");
    assert.equal(twEntry.intlText, "Grants Moderate Reaper Affinity");

    // tw official fixture lacks |54 (Moderate Order Affinity); intl fallback ensures it is still indexed
    const twFallback = twBundle.statCatalog.byId.get("explicit.stat_3850797892|54");
    assert.ok(twFallback !== undefined);
    assert.equal(twFallback.text, "Grants Moderate Order Affinity");

    // Simplified query hits Traditional text via foldHan
    const foldedTwHits = searchTrade2StatCatalog(
      twBundle.statCatalog,
      "赋予Moderate Reaper Affinity",
    );
    assert.equal(foldedTwHits[0]?.id, "explicit.stat_3850797892|33");

    // Base stat ID search returns all 59 Moderate Affinities deterministically
    const byBase = searchTrade2StatCatalog(intlBundle.statCatalog, "explicit.stat_3850797892", {
      compoundOnly: true,
      limit: 100,
    });
    assert.equal(byBase.length, 59);
    const byBaseIds = new Set(byBase.map((e) => e.id));
    assert.ok(byBaseIds.has("explicit.stat_3850797892|22"));
    assert.ok(byBaseIds.has("explicit.stat_3850797892|33"));
    assert.ok(byBaseIds.has("explicit.stat_3850797892|55"));
    assert.ok(byBase.every((e) => e.filterMode === "compound_id"));
  });

  it("indexes nested entry.option.options[] entries alongside compound_id entries and parses --stat-filter specs", () => {
    const docs = makeSyntheticDualFormDocs();
    const catalog = indexTrade2StatCatalog(docs.cn, docs.intl);

    // Nested option.options[] expanded with localized + English text and fallback intl-only options
    const enchantBeef = catalog.byId.get("enchant.stat_2954116742@12345");
    assert.ok(enchantBeef !== undefined);
    assert.equal(enchantBeef.filterMode, "value_option");
    assert.equal(enchantBeef.text, "配置 蛮牛");
    assert.equal(enchantBeef.intlText, "Allocates Beef");
    assert.deepEqual(enchantBeef.filter, {
      id: "enchant.stat_2954116742",
      value: { option: 12345 },
    });

    const explicitDeep = catalog.byId.get("explicit.stat_2954116742@67890");
    assert.ok(explicitDeep !== undefined);
    assert.equal(explicitDeep.text, "Allocates Deep Breathing");

    const compoundOnlyHits = searchTrade2StatCatalog(catalog, "", { compoundOnly: true });
    assert.ok(compoundOnlyHits.some((e) => e.filterMode === "compound_id"));
    assert.ok(compoundOnlyHits.some((e) => e.filterMode === "value_option"));
    assert.ok(compoundOnlyHits.every((e) => e.filterMode !== "scalar"));

    // parseStatFilterSpec: explicit compound, value.option shorthand, scalar ranges, bilingual exact text
    assert.deepEqual(parseStatFilterSpec("explicit.stat_3850797892|33"), {
      id: "explicit.stat_3850797892|33",
    });
    assert.deepEqual(parseStatFilterSpec("explicit.stat_3418580811|24=1000..5000"), {
      id: "explicit.stat_3418580811|24",
      value: { min: 1000, max: 5000 },
    });
    assert.deepEqual(parseStatFilterSpec("enchant.stat_2954116742@12345"), {
      id: "enchant.stat_2954116742",
      value: { option: 12345 },
    });
    assert.deepEqual(parseStatFilterSpec("enchant.stat_2954116742@key_custom>=2"), {
      id: "enchant.stat_2954116742",
      value: { option: "key_custom", min: 2 },
    });
    assert.deepEqual(parseStatFilterSpec("explicit.stat_3299347043>=80"), {
      id: "explicit.stat_3299347043",
      value: { min: 80 },
    });
    assert.deepEqual(parseStatFilterSpec("explicit.stat_3299347043=80..120"), {
      id: "explicit.stat_3299347043",
      value: { min: 80, max: 120 },
    });
    assert.deepEqual(parseStatFilterSpec("explicit.stat_3299347043<=50"), {
      id: "explicit.stat_3299347043",
      value: { max: 50 },
    });
    assert.deepEqual(parseStatFilterSpec("Grants Moderate Reaper Affinity", catalog), {
      id: "explicit.stat_3850797892|33",
    });
    assert.deepEqual(parseStatFilterSpec("获得 Moderate Reaper Affinity", catalog), {
      id: "explicit.stat_3850797892|33",
    });

    // Fail-closed on ambiguous exact text ("Allocates Beef" matches both explicit and enchant)
    assert.throws(
      () => parseStatFilterSpec("Allocates Beef", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Ambiguous") &&
        (err.hint ?? "").includes("explicit.stat_2954116742@12345") &&
        (err.hint ?? "").includes("enchant.stat_2954116742@12345"),
    );

    // Fail-closed on 0-match text with candidate hints
    assert.throws(
      () => parseStatFilterSpec("Moderate Reaper", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        (err.hint ?? "").includes("explicit.stat_3850797892|33"),
    );

    // Fail-closed on inverted range or bad compound ID
    assert.throws(
      () => parseStatFilterSpec("explicit.stat_3299347043=120..80"),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () => parseStatFilterSpec("explicit.stat_3850797892|33|99"),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("merges stat filters while locking securable status and preserving existing weight groups", () => {
    const weighted = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [{ id: "pseudo.pseudo_total_life", value: { weight: 3 } }],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });

    const merged = mergeStatFiltersIntoQuery(
      weighted,
      [
        { id: "explicit.stat_3850797892|33" },
        { id: "enchant.stat_2954116742", value: { option: 12345 } },
      ],
      { groupType: "count", minMatch: 2 },
    );

    assert.equal(merged.query.status.option, "securable");
    assert.equal(merged.query.stats?.[0]?.type, "weight");
    assert.equal(merged.query.stats?.[1]?.type, "count");
    assert.equal(merged.query.stats?.[1]?.value?.min, 2);
    assert.deepEqual(merged.query.stats?.[1]?.filters, [
      { id: "explicit.stat_3850797892|33" },
      { id: "enchant.stat_2954116742", value: { option: 12345 } },
    ]);

    assert.throws(
      () =>
        mergeStatFiltersIntoQuery(weighted, [{ id: "explicit.stat_3850797892|33" }], {
          groupType: "and",
          minMatch: 1,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.throws(
      () =>
        mergeStatFiltersIntoQuery(weighted, [{ id: "explicit.stat_3850797892|33" }], {
          groupType: "count",
          minMatch: 2,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("extracts only 100% exact explicit option-stat lines from unique item raw text", () => {
    const docs = makeSyntheticDualFormDocs();
    const catalog = indexTrade2StatCatalog(docs.cn, docs.intl);
    const raw = [
      "Rarity: UNIQUE",
      "Pale Sovereign's Demand",
      "Diamond",
      "Selected Variant: 2",
      "Item Level: 82",
      "Implicits: 1",
      "Allocates Beef",
      "{variant:1}Grants Moderate Thirst Affinity",
      "{variant:2}{tags:jewel}Grants Moderate Reaper Affinity",
      "Allocates Beef",
      "Allocates Custom Notable (enchant)",
      "{enchant}Allocates Beef",
      "+10 to Intelligence",
    ].join("\r\n");

    const extracted = extractExactOptionStatFiltersFromItemRaw(raw, catalog);
    // Implicit line skipped, inactive variant:1 skipped, (enchant)/{enchant} skipped,
    // ambiguous scalar skipped; explicit compound + explicit value_option extracted cleanly!
    assert.deepEqual(extracted, [
      { id: "explicit.stat_3850797892|33" },
      { id: "explicit.stat_2954116742", value: { option: 12345 } },
    ]);
  });

  it("preserves compound stat|option IDs and value.option filters across complexity.ts functions", () => {
    const query = lockSecurableQuery({
      query: {
        status: { option: "securable" },
        stats: [
          {
            type: "weight",
            filters: [
              { id: "explicit.stat_3850797892|33", value: { weight: 10 } },
              { id: "enchant.stat_2954116742", value: { weight: 8, option: 12345 } },
              { id: "enchant.stat_2954116742", value: { weight: 6, option: 67890 } },
            ],
          },
          {
            type: "and",
            filters: [
              { id: "explicit.stat_3850797892|22" },
              { id: "explicit.stat_2954116742", value: { option: 12345 } },
            ],
          },
        ],
      },
      sort: { "statgroup.0": "desc" },
    });

    assert.ok(estimateQueryComplexity(query).estimated > 0);

    const consolidated = consolidatePseudoStats(query);
    assert.deepEqual(consolidated.queryPayload.query.stats, query.query.stats);

    const authPlan = prepareDualModeQuery(query, {
      realm: "intl",
      league: "Standard",
      authTier: "auth",
    });
    assert.equal(
      authPlan.liveQuery?.query.stats?.[0]?.filters[0]?.id,
      "explicit.stat_3850797892|33",
    );
    assert.equal(authPlan.liveQuery?.query.stats?.[0]?.filters[1]?.value?.option, 12345);
    assert.equal(authPlan.liveQuery?.query.stats?.[0]?.filters[2]?.value?.option, 67890);

    const guestPlan = prepareDualModeQuery(query, {
      realm: "intl",
      league: "Standard",
      authTier: "guest",
    });
    assert.ok(guestPlan.complexity.estimated <= COMPLEXITY_BUDGET_GUEST);
    const guestGroups = guestPlan.liveQuery?.query.stats ?? [];
    const guestAnd = guestGroups.find((g) => g.type === "and");
    const guestCount = guestGroups.find((g) => g.type === "count");
    assert.deepEqual(guestAnd?.filters, [
      { id: "explicit.stat_3850797892|22" },
      { id: "explicit.stat_2954116742", value: { option: 12345 } },
    ]);
    assert.deepEqual(guestCount?.filters, [
      { id: "explicit.stat_3850797892|33" },
      { id: "enchant.stat_2954116742", value: { option: 12345 } },
      { id: "enchant.stat_2954116742", value: { option: 67890 } },
    ]);

    const sharded = shardCountCandidates({
      baseQuery: lockSecurableQuery({
        query: { status: { option: "securable" }, name: "Pale Sovereign's Demand", stats: [] },
      }),
      candidates: [
        { id: "explicit.stat_3850797892|33" },
        { id: "enchant.stat_2954116742", value: { option: 12345 } },
      ],
      minMatch: 1,
      realm: "intl",
      league: "Standard",
      authTier: "auth",
    });
    assert.deepEqual(sharded.liveShards[0]?.query.stats?.[0]?.filters, [
      { id: "explicit.stat_3850797892|33" },
      { id: "enchant.stat_2954116742", value: { option: 12345 } },
    ]);
  });

  it("handles pathological whitespace/operator inputs linearly, fails closed on bad operators or empty bounds, and preserves $ in option text", () => {
    // 1. Pathological inputs that triggered polynomial ReDoS in regex splitters
    const redosInputs = [
      `!=${" ".repeat(2000)}`,
      `!=${" ".repeat(20000)}x`,
      `${"a".repeat(2000)}${" ".repeat(2000)}!=1`,
    ];
    for (const raw of redosInputs) {
      assert.equal(isExplicitStatFilterSpec(raw), false);
      assert.throws(
        () => parseStatFilterSpec(raw),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    }

    // 2. Explicit stat prefix with unsupported operators or empty RHS fails closed without needing stats catalog
    const badExplicitSpecs = [
      "explicit.stat_3299347043 > 80",
      "explicit.stat_3299347043 < 50",
      "explicit.stat_3299347043 != 80",
      "explicit.stat_3299347043>=",
      "explicit.stat_3299347043<=   ",
      "explicit.stat_3299347043 =   ",
    ];
    for (const spec of badExplicitSpecs) {
      assert.equal(
        isExplicitStatFilterSpec(spec),
        true,
        `Expected isExplicitStatFilterSpec=true for '${spec}'`,
      );
      assert.throws(
        () => parseStatFilterSpec(spec),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          !err.message.includes("without Trade2 stats metadata"),
      );
    }

    // 3. Literal '$' replacement sequences in nested option.options[] text are preserved verbatim
    const dollarDoc = {
      result: [
        {
          id: "enchant",
          entries: [
            {
              id: "enchant.stat_2954116742",
              text: "Allocates #",
              type: "enchant",
              option: {
                options: [{ id: 777, text: "Literal $& and $1" }],
              },
            },
          ],
        },
      ],
    };
    const dollarCatalog = indexTrade2StatCatalog(dollarDoc, dollarDoc);
    const entry = dollarCatalog.byId.get("enchant.stat_2954116742@777");
    assert.ok(entry !== undefined);
    assert.equal(entry.text, "Allocates Literal $& and $1");
    assert.equal(entry.intlText, "Allocates Literal $& and $1");
  });

  it("resolves unambiguous synonym and placeholder-stripped text --stat-filter with numeric ranges while failing closed on multi-family conflicts", () => {
    const cnMultiPrefix = {
      result: [
        {
          id: "explicit",
          entries: [
            { id: "explicit.stat_3299347043", text: "# 生命上限", type: "explicit" },
            { id: "explicit.stat_587431675", text: "#% 暴击率", type: "explicit" },
            { id: "explicit.stat_2375316951", text: "#% 暴击几率", type: "explicit" },
          ],
        },
        {
          id: "implicit",
          entries: [{ id: "implicit.stat_3299347043", text: "# 生命上限", type: "implicit" }],
        },
        {
          id: "crafted",
          entries: [{ id: "crafted.stat_3299347043", text: "# 生命上限", type: "crafted" }],
        },
      ],
    };
    const intlMultiPrefix = {
      result: [
        {
          id: "explicit",
          entries: [
            { id: "explicit.stat_3299347043", text: "+# to maximum Life", type: "explicit" },
            {
              id: "explicit.stat_587431675",
              text: "#% increased Global Critical Hit Chance",
              type: "explicit",
            },
            {
              id: "explicit.stat_2375316951",
              text: "#% increased Critical Hit Chance",
              type: "explicit",
            },
          ],
        },
        {
          id: "implicit",
          entries: [
            { id: "implicit.stat_3299347043", text: "+# to maximum Life", type: "implicit" },
          ],
        },
        {
          id: "crafted",
          entries: [{ id: "crafted.stat_3299347043", text: "+# to maximum Life", type: "crafted" }],
        },
      ],
    };
    const catalog = indexTrade2StatCatalog(cnMultiPrefix, intlMultiPrefix);

    // Unambiguous single stat_* family across explicit/implicit/crafted prefers explicit
    // (both bare synonym queries AND exact multi-prefix catalog lines without range suffix)
    assert.deepEqual(parseStatFilterSpec("最大生命", catalog), {
      id: "explicit.stat_3299347043",
    });
    assert.deepEqual(parseStatFilterSpec("生命上限", catalog), {
      id: "explicit.stat_3299347043",
    });
    assert.deepEqual(parseStatFilterSpec("# 生命上限", catalog), {
      id: "explicit.stat_3299347043",
    });
    assert.deepEqual(parseStatFilterSpec("+# to maximum Life", catalog), {
      id: "explicit.stat_3299347043",
    });
    assert.deepEqual(parseStatFilterSpec("最大生命>=80", catalog), {
      id: "explicit.stat_3299347043",
      value: { min: 80 },
    });
    assert.deepEqual(parseStatFilterSpec("生命上限=80..120", catalog), {
      id: "explicit.stat_3299347043",
      value: { min: 80, max: 120 },
    });
    assert.deepEqual(parseStatFilterSpec("最大生命<=50", catalog), {
      id: "explicit.stat_3299347043",
      value: { max: 50 },
    });
    assert.deepEqual(parseStatFilterSpec("+# to maximum Life>=80", catalog), {
      id: "explicit.stat_3299347043",
      value: { min: 80 },
    });

    // CN-only catalog resolves English "+# to maximum Life" via stripped synonym alignment
    const cnOnlyCatalog = indexTrade2StatCatalog(cnMultiPrefix, cnMultiPrefix);
    assert.deepEqual(parseStatFilterSpec("+# to maximum Life", cnOnlyCatalog), {
      id: "explicit.stat_3299347043",
    });

    // Multi-family conflict (two distinct stat_* IDs matching 暴击率/暴击几率) fails closed
    assert.throws(
      () => parseStatFilterSpec("暴击率", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Ambiguous") &&
        (err.hint ?? "").includes("explicit.stat_587431675") &&
        (err.hint ?? "").includes("explicit.stat_2375316951"),
    );

    // Unknown term fails closed
    assert.throws(
      () => parseStatFilterSpec("完全不存在的词缀xyz", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Unknown --stat-filter"),
    );

    // Unsupported operator or empty range bound on text spec fails closed
    assert.throws(
      () => parseStatFilterSpec("最大生命 > 80", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Unsupported operator"),
    );
    assert.throws(
      () => parseStatFilterSpec("最大生命>=", catalog),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.message.includes("Missing numeric bound"),
    );
  });
});
