// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildRelicTradeQuery,
  isRecord,
  parseRelicPoolDoc,
  parseRelicShapeKey,
  parseRelicStatFilter,
  RELIC_R10_DISCLOSURE,
  reconstructRelicPlacements,
  solveRelicPool,
  validateRelicAffixes,
} from "@pob4agents/solvers";

function findRepoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "tools", "golden-parity", "fixtures"))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error("Could not locate repository root from test directory");
}

describe("Workload S2 (#24) Sekhema 18-Cell 2D Relic Exact-Cover Solver", () => {
  const repoRoot = findRepoRoot();
  const relicPoolPath = path.join(
    repoRoot,
    "tools",
    "golden-parity",
    "fixtures",
    "workloads",
    "relic_pool_45.json",
  );

  it("matches WORKLOAD_SPEC S2 golden parity bit-for-bit on relic_pool_45.json (bestScore=965, nodes=630442)", () => {
    const raw: unknown = JSON.parse(fs.readFileSync(relicPoolPath, "utf8"));
    const parsed = parseRelicPoolDoc(raw);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) {
      return;
    }

    const result = solveRelicPool(parsed.value);
    assert.equal(result.bestScore, 965);
    assert.equal(result.nodesExplored, 630442);
    assert.equal(result.top5.length, 5);

    if (isRecord(raw) && isRecord(raw.golden)) {
      assert.deepEqual(result.top5, raw.golden.top5);
    }

    let blockedMask = 0;
    for (const c of parsed.value.board.blockedCells) {
      blockedMask |= 1 << c;
    }
    for (const layout of result.top5) {
      const coords = reconstructRelicPlacements(
        parsed.value.board,
        parsed.value.relics,
        layout.relicIds,
      );
      assert.notEqual(
        coords,
        null,
        `Failed to reconstruct coordinates for ${layout.relicIds.join(",")}`,
      );
      if (coords === null) {
        continue;
      }
      let occ = 0;
      let cells = 0;
      for (const p of coords) {
        assert.equal((p.cellMask & blockedMask) === 0, true);
        assert.equal((p.cellMask & occ) === 0, true, "Relic placements must not overlap");
        occ |= p.cellMask;
        cells += p.width * p.height;
      }
      assert.equal(cells, layout.cellsUsed);
      assert.equal(cells, 18);
    }
  });

  it("validates size-isolated affix pools with R-10 DropChance=1 disclosure", () => {
    const raw: unknown = JSON.parse(fs.readFileSync(relicPoolPath, "utf8"));
    const parsed = parseRelicPoolDoc(raw);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) {
      return;
    }
    for (const relic of parsed.value.relics) {
      const check = validateRelicAffixes(relic);
      assert.equal(
        check.valid,
        true,
        `Relic ${relic.id} should be valid: ${check.issues.join("; ")}`,
      );
      assert.equal(check.weightDisclosure, RELIC_R10_DISCLOSURE);
    }

    const badGeom = validateRelicAffixes({
      id: "BAD_GEOM",
      width: 2,
      height: 3,
      score: 50,
      tags: ["honour_res"],
    });
    assert.equal(badGeom.valid, false);
    assert.equal(badGeom.shapeKey, null);

    const badTag = validateRelicAffixes({
      id: "BAD_TAG",
      width: 1,
      height: 2,
      score: 50,
      tags: ["fountain"],
    });
    assert.equal(badTag.valid, false);
    assert.ok(badTag.issues.some((i) => i.includes("size-isolated")));
  });

  it("builds tri-realm securable Trade2 shortlinks for Sekhema relics", () => {
    const cn = buildRelicTradeQuery({
      realm: "cn",
      league: "Dawn of the Hunt",
      shapeKey: "urn_1x2",
      statFilters: [{ id: "explicit.stat_1234", min: 35 }],
      maxPrice: 25,
      priceCurrency: "exalted",
    });
    assert.equal(cn.queryPayload.query.status.option, "securable");
    assert.equal(cn.queryPayload.query.type, "古瓮圣物");
    assert.equal(
      cn.queryPayload.query.filters.type_filters.filters.category.option,
      "sanctum.relic",
    );
    assert.ok(cn.tradeUrl.startsWith("https://poe.game.qq.com/trade2/search/poe2/"));
    assert.ok(cn.weightDisclosure.includes("DropChance=1"));

    const tw = buildRelicTradeQuery({
      realm: "tw",
      league: "Standard",
      shapeKey: "coffer_2x2",
    });
    assert.equal(tw.localBase, "寶箱聖物");
    assert.equal(tw.queryPayload.query.status.option, "securable");

    // Shape aliases (short / localized) + stat filter expressions + budget/currency aliases.
    const parsedUrn = parseRelicShapeKey("古瓮圣物");
    assert.equal(parsedUrn.ok, true);
    if (parsedUrn.ok) {
      assert.equal(parsedUrn.value, "urn_1x2");
    }
    const parsedShort = parseRelicShapeKey("2x2");
    assert.equal(parsedShort.ok, true);
    if (parsedShort.ok) {
      assert.equal(parsedShort.value, "coffer_2x2");
    }
    for (const name of ["constructor", "__proto__", "toString"]) {
      assert.equal(parseRelicShapeKey(name).ok, false, name);
    }
    const parsedFilter = parseRelicStatFilter("explicit.stat_999>=25");
    assert.deepEqual(parsedFilter, { id: "explicit.stat_999", min: 25 });
    const parsedRange = parseRelicStatFilter("explicit.stat_888:10..30");
    assert.deepEqual(parsedRange, { id: "explicit.stat_888", min: 10, max: 30 });

    const intlWithAliases = buildRelicTradeQuery({
      realm: "intl",
      league: "Forbidden Rites",
      shape: "amphora",
      stats: ["explicit.stat_100>=20", "explicit.stat_200:5..15"],
      budget: 5,
      currency: "divine",
    });
    assert.equal(intlWithAliases.shapeKey, "amphora_1x3");
    assert.equal(intlWithAliases.localBase, "Amphora Relic");
    assert.equal(intlWithAliases.queryPayload.query.status.option, "securable");
    assert.equal(intlWithAliases.queryPayload.query.filters.trade_filters?.filters.price.max, 5);
    assert.equal(
      intlWithAliases.queryPayload.query.filters.trade_filters?.filters.price.option,
      "divine",
    );
    assert.equal(intlWithAliases.queryPayload.query.stats[0]?.filters.length, 2);

    // solveRelicPool accepts optional trade options & returns securable tradeQuery + R-10 disclosure.
    const raw: unknown = JSON.parse(fs.readFileSync(relicPoolPath, "utf8"));
    const parsed = parseRelicPoolDoc(raw);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      const solvedWithTrade = solveRelicPool(parsed.value, {
        realm: "cn",
        league: "周年庆巅峰挑战",
        shape: "seal",
        stats: ["explicit.stat_777>=30"],
        budget: 40,
        currency: "exalted",
      });
      assert.equal(solvedWithTrade.bestScore, 965);
      assert.equal(solvedWithTrade.nodesExplored, 630442);
      assert.equal(solvedWithTrade.weightDisclosure, RELIC_R10_DISCLOSURE);
      assert.equal(solvedWithTrade.tradeQuery?.localBase, "印记圣物");
      assert.equal(solvedWithTrade.tradeQuery?.queryPayload.query.status.option, "securable");
      assert.equal(
        solvedWithTrade.tradeQuery?.queryPayload.query.filters.type_filters.filters.category.option,
        "sanctum.relic",
      );
    }
  });

  // A pool is a file a player writes. A board the 32-bit solver cannot hold, or a cell count that
  // disagrees with the grid, used to come back as a confident plan that left relics out.
  it("refuses a board the solver cannot represent instead of planning it wrongly", () => {
    const relics = [
      { id: "A", width: 1, height: 2, score: 10 },
      { id: "B", width: 2, height: 2, score: 30 },
      { id: "C", width: 1, height: 4, score: 20 },
    ];
    const pool = (board: Record<string, unknown>): unknown => ({ board, relics });

    const whole = parseRelicPoolDoc(pool({ rows: 4, cols: 5, legalCells: 20 }));
    assert.equal(whole.ok, true);
    if (whole.ok) {
      assert.equal(solveRelicPool(whole.value).bestScore, 60);
    }
    // The largest board allowed fills every bit of the mask, the sign bit included.
    const columns = Array.from({ length: 8 }, (_, i) => ({
      id: `col${i}`,
      width: 1,
      height: 4,
      score: 100 + i,
    }));
    const widest = parseRelicPoolDoc({
      board: { rows: 4, cols: 8, legalCells: 32 },
      relics: columns,
    });
    assert.equal(widest.ok, true);
    if (widest.ok) {
      const filled = solveRelicPool(widest.value);
      assert.equal(filled.bestScore, 828);
      assert.equal(filled.top5[0]?.cellsUsed, 32);
      assert.equal(filled.top5[0]?.relicIds.length, 8);
    }

    const refused: readonly (readonly [Record<string, unknown>, RegExp])[] = [
      [
        { rows: 4, cols: 5, legalCells: 3 },
        /legalCells=3 must equal 4x5 minus the blocked cells \(20\)/,
      ],
      [{ rows: 4, cols: 5, legalCells: 18, blockedCells: [0, 0] }, /legalCells=18 must equal/],
      [
        { rows: 1, cols: 36, legalCells: 36 },
        /1x36 is 36 cells, and the planner handles at most 32/,
      ],
      [
        { rows: 4, cols: 5, legalCells: 18, blockedCells: [25, -1] },
        /cell indexes .* from 0 to 19/,
      ],
      [{ rows: 4, cols: 5, legalCells: 19, blockedCells: [1.5] }, /cell indexes .* from 0 to 19/],
      // A quoted index is not dropped: dropping it would leave cell 0 open and still add up.
      [
        { rows: 4, cols: 5, legalCells: 19, blockedCells: ["0", 19] },
        /cell indexes .* from 0 to 19/,
      ],
      [{ rows: 4, cols: 5, legalCells: 20, blockedCells: "0,19" }, /blockedCells must be a list/],
      [{ rows: 4, cols: 5, legalCells: 20, blockedCells: null }, /blockedCells must be a list/],
    ];
    for (const [board, message] of refused) {
      const parsed = parseRelicPoolDoc(pool(board));
      assert.equal(parsed.ok, false, JSON.stringify(board));
      if (!parsed.ok) {
        assert.equal(parsed.error.code, "POE2-INVALID-ARGS");
        assert.match(parsed.error.message, message);
      }
    }
  });

  it("folds identical relics to prevent combinatorial blowup (12 & 20 identical), preserves mixed-pool optimum, and honors maxNodes budget", () => {
    const sekhemaBoard = { rows: 4, cols: 5, blockedCells: [0, 19], legalCells: 18 };
    const makeIdenticalPool = (count: number) => ({
      board: sekhemaBoard,
      maxTagCaps: { honour_res: 20 },
      relics: Array.from({ length: count }, (_, i) => ({
        id: `U${String(i + 1).padStart(2, "0")}`,
        width: 1,
        height: 2,
        score: 100,
        tags: ["honour_res"],
        mods: ["+35% to Honour Resistance"],
      })),
    });

    // 12 identical 1x2 relics: cols have heights [3,4,4,4,3], so at most 1+2+2+2+1=8 vertical 1x2 fit (score=800, 16 cells).
    const res12 = solveRelicPool(makeIdenticalPool(12));
    assert.equal(res12.bestScore, 800);
    assert.equal(res12.truncated, undefined);
    assert.equal(res12.top5[0]?.cellsUsed, 16);
    assert.equal(res12.top5[0]?.relicIds.length, 8);
    assert.ok(
      res12.nodesExplored < 5_000,
      `Expected symmetry-broken search < 5,000 nodes, got ${res12.nodesExplored}`,
    );
    const placed12 = reconstructRelicPlacements(
      sekhemaBoard,
      makeIdenticalPool(12).relics,
      res12.top5[0]?.relicIds ?? [],
    );
    assert.ok(placed12 !== null && placed12.length === 8);

    // 20 identical 1x2 relics: exact same optimal score (800) and symmetry-broken node count (no C(20,8)*8! blowup).
    const res20 = solveRelicPool(makeIdenticalPool(20));
    assert.equal(res20.bestScore, 800);
    assert.equal(res20.truncated, undefined);
    assert.equal(res20.top5[0]?.cellsUsed, 16);
    assert.equal(res20.top5[0]?.relicIds.length, 8);
    assert.equal(res20.nodesExplored, res12.nodesExplored);

    // 20 identical 2x1 relics: rows have widths [4,5,5,4], so 2+2+2+2=8 fit (score=800) cleanly in <5,000 nodes.
    const pool20Horiz = {
      board: sekhemaBoard,
      maxTagCaps: { honour_res: 20 },
      relics: Array.from({ length: 20 }, (_, i) => ({
        id: `H${String(i + 1).padStart(2, "0")}`,
        width: 2,
        height: 1,
        score: 100,
        tags: ["honour_res"],
      })),
    };
    const res20Horiz = solveRelicPool(pool20Horiz);
    assert.equal(res20Horiz.bestScore, 800);
    assert.equal(res20Horiz.truncated, undefined);
    assert.ok(res20Horiz.nodesExplored < 5_000);

    // Mixed pool: identical duplicates combined with distinct high-density relics match exact distinct-mod reference optimum.
    const mixedBaseRelics = [
      { id: "BOSS_A", width: 2, height: 2, score: 260, tags: ["boss_dmg"] },
      { id: "BOSS_B", width: 1, height: 4, score: 250, tags: ["boss_dmg"] },
      { id: "MERCH_1", width: 2, height: 1, score: 130, tags: ["merchant"] },
    ];
    const mixedCaps = { boss_dmg: 2, honour_res: 4, merchant: 2 };
    const mixedPool = {
      board: sekhemaBoard,
      maxTagCaps: mixedCaps,
      relics: [
        ...mixedBaseRelics,
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `DUP_${String(i + 1).padStart(2, "0")}`,
          width: 1,
          height: 2,
          score: 110,
          tags: ["honour_res"],
        })),
      ],
    };
    const distinctRefPool = {
      board: sekhemaBoard,
      maxTagCaps: mixedCaps,
      relics: [
        ...mixedBaseRelics,
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `DUP_${String(i + 1).padStart(2, "0")}`,
          width: 1,
          height: 2,
          score: 110,
          tags: ["honour_res"],
          mods: [`unique_mod_${i}`],
        })),
      ],
    };
    const mixedRes = solveRelicPool(mixedPool);
    const distinctRefRes = solveRelicPool(distinctRefPool);
    assert.equal(mixedRes.truncated, undefined);
    assert.equal(mixedRes.bestScore, distinctRefRes.bestScore);
    assert.equal(mixedRes.top5[0]?.cellsUsed, distinctRefRes.top5[0]?.cellsUsed);
    const mixedPlaced = reconstructRelicPlacements(
      sekhemaBoard,
      mixedPool.relics,
      mixedRes.top5[0]?.relicIds ?? [],
    );
    assert.ok(
      mixedPlaced !== null && mixedPlaced.length === (mixedRes.top5[0]?.relicIds.length ?? 0),
    );

    // Hard node-budget guardrail stops cleanly on tight maxNodes, returning best feasible solution + truncation metadata.
    const raw45: unknown = JSON.parse(fs.readFileSync(relicPoolPath, "utf8"));
    const parsed45 = parseRelicPoolDoc(raw45);
    assert.equal(parsed45.ok, true);
    if (parsed45.ok) {
      const capped = solveRelicPool(parsed45.value, { maxNodes: 250 });
      assert.equal(capped.truncated, true);
      assert.equal(capped.truncationReason, "node_limit");
      assert.equal(capped.nodeBudget, 250);
      assert.equal(capped.nodesExplored, 250);
      assert.ok(capped.bestScore > 0);
      assert.ok(capped.top5.length >= 1);
      const cappedPlaced = reconstructRelicPlacements(
        parsed45.value.board,
        parsed45.value.relics,
        capped.top5[0]?.relicIds ?? [],
      );
      assert.ok(cappedPlaced !== null && cappedPlaced.length > 0);
    }
  });
});
