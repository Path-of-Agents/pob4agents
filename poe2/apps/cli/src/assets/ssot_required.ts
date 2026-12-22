// SPDX-License-Identifier: GPL-3.0-only
// No imports: scripts/build-sea.mjs loads this file directly (Node strips the types) to check its
// staged bundle. The CLI's asset health check reads the same lists.

/** Files each SSOT asset group must hold, as POSIX paths relative to the group's directory. */
export const REQUIRED_SSOT_LUA_FILES = ["headless_runner.lua", "red_text_probe.lua"] as const;

export const REQUIRED_SSOT_DATA_FILES = [
  "affinity_catalog.json.gz",
  "affix_families.json",
  "mechanics_facts.json",
  "modsview_weights.json.gz",
  "rune_instill_catalog.json.gz",
  "poe2_en_bases.json.gz",
  "poe2_craft_l10n.json.gz",
] as const;

// The two entries below also live in the data directory, but a flag or env var can stand in for
// each (`--bricks-file`, `--meta-dir`), so the health check looks where the commands will read.

/** The waystone brick table, relative to the data directory. */
export const SSOT_WAYSTONE_BRICKS_FILE = "waystone_bricks.json";

/** The Trade2 metadata snapshot's directory, relative to the data directory. */
export const SSOT_TRADE2_META_SUBDIR = "trade2_meta";

export const REQUIRED_SSOT_TRADE2_META_FILES = [
  "intl_leagues.json",
  "intl_items.json",
  "intl_stats.json",
  "tw_leagues.json",
  "tw_items.json",
  "tw_stats.json",
  "cn_leagues.json",
  "cn_items.json",
  "cn_stats.json",
] as const;
