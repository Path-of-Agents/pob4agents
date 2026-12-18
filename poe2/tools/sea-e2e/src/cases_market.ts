// SPDX-License-Identifier: GPL-3.0-only
import { type E2eCase, EMPTY, GOLDEN, SEEN_WATERMARK } from "./case_types.js";
import { COOKBOOK_DRAFT_JSON, POE2_RARE_HELMET, TRADE_BUILD_FILE_JSON } from "./fixtures.js";

const HELMET = { "cwd/helmet.txt": POE2_RARE_HELMET } as const;
const TRADE_BUILD = { "cwd/trade_build.json": TRADE_BUILD_FILE_JSON } as const;
const DRAFT = { "cwd/draft.json": COOKBOOK_DRAFT_JSON } as const;

/**
 * Runes, instills, items, Trade2 and the cookbook: every command here answers from bundled
 * data, and falls back to an offline baseline where it would otherwise ask the trade site.
 */
export const MARKET_CASES: readonly E2eCase[] = [
  {
    id: "rune-list-json",
    area: "items",
    argv: ["rune", "list", "--limit", "2", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, count: 2 },
    scrub: ["catalogTotal"],
    catalogFloor: 150,
  },
  {
    id: "rune-inspect-json",
    area: "items",
    argv: ["rune", "inspect", "Iron Rune", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },
  {
    id: "rune-rank-offline-heuristic",
    area: "items",
    argv: ["rune", "rank", "--type", "Wand", "--offline-heuristic"],
    exit: 0,
    stdout: GOLDEN,
    scrub: ["catalogTotal"],
    catalogFloor: 40,
    writes: [SEEN_WATERMARK],
  },
  {
    id: "instill-lookup-json",
    area: "items",
    argv: ["instill", "lookup", "Life", "--limit", "2", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },
  {
    id: "instill-bridge-json",
    area: "items",
    argv: ["instill", "bridge", "Greed", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },
  {
    // Unpacks the bundled passive tree into the cache once, under a name that carries its hash.
    id: "instill-rank-offline-heuristic",
    area: "items",
    argv: ["instill", "rank", "--offline-heuristic"],
    exit: 0,
    stdout: GOLDEN,
    scrub: ["catalogTotal"],
    catalogFloor: 480,
    writes: [SEEN_WATERMARK, "rt/cache/tree-overlay/*/tree.*.lua"],
  },
  {
    id: "item-inspect-file-json",
    area: "items",
    argv: ["item", "inspect", "--file", "helmet.txt", "--json"],
    seed: HELMET,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true },
  },
  {
    id: "item-db-offline-catalog-json",
    area: "items",
    argv: ["item", "db", "--search", "Tablet", "--offline-catalog", "--limit", "2", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, mode: "offline_catalog", count: 2 },
  },

  // trade: links are built locally; a price or a search degrades to the link
  {
    id: "trade-link-offline-json",
    area: "trade",
    argv: ["trade", "link", "--slot", "Helmet", "--realm", "intl", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, statusOption: "securable", "queryPayload.query.status.option": "securable" },
  },
  {
    id: "trade-link-type-json",
    area: "trade",
    argv: ["trade", "link", "--type", "Kamasan Tiara", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, statusOption: "securable", format: "gzip_path" },
  },
  {
    id: "trade-link-unknown-stat-filter-json",
    area: "trade",
    argv: ["trade", "link", "--stat-filter", "maximum Life>=100", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: { ok: false, code: "POE2-INVALID-ARGS" },
  },
  {
    id: "trade-search-offline-json",
    area: "trade",
    argv: ["trade", "search", "--type", "Kamasan Tiara", "--json"],
    exit: 0,
    stdout: GOLDEN,
    stderr: EMPTY,
    json: { ok: true, degradedReason: "offline_blocked", total: null },
  },
  {
    id: "trade-price-offline-json",
    area: "trade",
    argv: ["trade", "price", "--type", "Kamasan Tiara", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, tier: "L0", degradedReason: "offline_blocked", statusOption: "securable" },
  },
  {
    id: "trade-recommend-offline-json",
    area: "trade",
    argv: ["trade", "recommend", "--slot", "Helmet", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, tier: "L0", degradedReason: "offline_blocked", luaEvaluated: false },
  },
  {
    id: "trade-stats-json",
    area: "trade",
    argv: ["trade", "stats", "maximum Life", "--limit", "2", "--json"],
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, source: "fixture", count: 2 },
  },
  {
    id: "trade-shopping-list-build-file-json",
    area: "trade",
    argv: ["trade", "shopping-list", "--build-file", "trade_build.json", "--json"],
    seed: TRADE_BUILD,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, tier: "L0", searchApiCalls: 0, economyBasis: "offline_baseline" },
  },
  {
    id: "trade-appraise-build-file-json",
    area: "trade",
    argv: ["trade", "appraise", "--build-file", "trade_build.json", "--json"],
    seed: TRADE_BUILD,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, tier: "L0", searchApiCalls: 0, economyBasis: "offline_baseline" },
  },

  // cookbook: validates a submission locally and prints a link; it submits nothing
  {
    id: "cookbook-draft-stdin-json",
    area: "cookbook",
    argv: ["cookbook", "draft", "--json", "-", "--json"],
    stdin: COOKBOOK_DRAFT_JSON,
    exit: 0,
    stdout: GOLDEN,
    json: { ok: true, mode: "cookbook-draft", valid: true },
  },
  {
    id: "cookbook-draft-file-text",
    area: "cookbook",
    argv: ["cookbook", "draft", "--draft", "@draft.json"],
    seed: DRAFT,
    exit: 0,
    stdout: GOLDEN,
    writes: [SEEN_WATERMARK],
  },
  {
    id: "cookbook-draft-invalid-json",
    area: "cookbook",
    argv: ["cookbook", "draft", "--category", "skill", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: { ok: false, code: "POE2-INVALID-ARGS" },
  },
  {
    id: "cookbook-missing-subcommand-json",
    area: "cookbook",
    argv: ["cookbook", "--json"],
    exit: 1,
    stdout: GOLDEN,
    json: { ok: false, code: "POE2-INVALID-ARGS" },
  },
];
