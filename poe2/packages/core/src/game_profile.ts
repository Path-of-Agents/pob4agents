// SPDX-License-Identifier: GPL-3.0-only

export const GAME_ID = "poe2" as const;

export const GAME_NAME = "Path of Exile 2" as const;
export const CLI_NAME = "pob2" as const;
export const PACKAGE_NAME = "pob4agents2" as const;
/**
 * The product version, written here and nowhere else: `pob2 --version`, the daemon handshake,
 * the MCP server info and the updater's User-Agent all read it, and `release-poe2.yml` accepts a
 * `poe2-v*` tag only when it matches this literal (it parses this line, so keep its shape).
 */
export const PACKAGE_VERSION = "0.3.2";
export const LICENSE_SPDX = "GPL-3.0-only" as const;
export const ENGINE_SUBDIR = "PoE2" as const;
export const APP_DIR_NAME = "pob4agents2" as const;

export const TOKEN_HEADER = "X-PoB2-Token" as const;
export const DAEMON_STATE_FILENAME = "daemon_poe2.json" as const;
export const DAEMON_LOCK_FILENAME = "daemon_poe2.lock" as const;
export const DAEMON_LOG_FILENAME = "daemon_poe2.log" as const;
export const DAEMON_BOOT_ERROR_FILENAME = "daemon_poe2_boot_error.json" as const;
export const DEFAULT_DAEMON_HOST = "127.0.0.1" as const;
export const DEFAULT_DAEMON_IDLE_SEC = 1800 as const;

/**
 * Environment variable registry (`POB2_*` ONLY — NEVER `POB_*`).
 */
export const POB2_ENV_KEYS = {
  RUNTIME_DIR: "POB2_RUNTIME_DIR",
  HOME: "POB2_HOME",
  CACHE_DIR: "POB2_CACHE_DIR",
  MEMORY_DIR: "POB2_MEMORY_DIR",
  ENGINE_DIR: "POB2_ENGINE_DIR",
  ROOT: "POB2_ROOT",
  ASSETS_DIR: "POB2_ASSETS_DIR",
  // The engine's `Data/` directory, as in the Python pob2; never the asset data directory.
  DATA_DIR: "POB2_DATA_DIR",
  L10N_DIR: "POB2_L10N_DIR",
  LEGACY_DIR: "POB2_LEGACY_DIR",
  META_FIXTURE_DIR: "POB2_META_FIXTURE_DIR",
  WAYSTONE_BRICKS_PATH: "POB2_WAYSTONE_BRICKS_PATH",
  BUILDS_DIR: "POB2_BUILDS_DIR",
  LANG: "POB2_LANG",
  SLOT: "POB2_SLOT",
  OFFLINE: "POB2_OFFLINE",
  PROXY: "POB2_PROXY",
  GITHUB_MIRROR: "POB2_GITHUB_MIRROR",
  MIRROR: "POB2_MIRROR",
  RAW_DIRECT: "POB2_RAW_DIRECT",
  DOWNLOAD_CONCURRENCY: "POB2_DOWNLOAD_CONCURRENCY",
  SOURCE: "POB2_SOURCE",
  RELEASE_TAG: "POB2_RELEASE_TAG",
  LUAJIT: "POB2_LUAJIT",
  LUA51_DLL: "POB2_LUA51_DLL",
  TREE_1_0_LUA_PATH: "POB2_TREE_1_0_LUA_PATH",
  DISABLE_TREE_1_0_OVERLAY: "POB2_DISABLE_TREE_1_0_OVERLAY",
  DISABLE_ENTWINED_REALITIES_SHIELD: "POB2_DISABLE_ENTWINED_REALITIES_SHIELD",
  ENGINE_CMD: "POB2_ENGINE_CMD",
  DAEMON_HOST: "POB2_DAEMON_HOST",
  DAEMON_PORT: "POB2_DAEMON_PORT",
  DAEMON_IDLE_SEC: "POB2_DAEMON_IDLE_SEC",
  MAX_LIVE_SLOTS: "POB2_MAX_LIVE_SLOTS",
  OAUTH_CLIENT_ID: "POB2_OAUTH_CLIENT_ID",
  TEST_PERF_SLACK: "POB2_TEST_PERF_SLACK",
  NO_CHANGELOG_NOTICE: "POB2_NO_CHANGELOG_NOTICE",
  NO_SKILL_SYNC: "POB2_NO_SKILL_SYNC",
  NO_PREWARM: "POB2_NO_PREWARM",
  DISABLE_ELASTIC_POOL: "POB2_DISABLE_ELASTIC_POOL",
  DEBUG: "POB2_DEBUG",
  POESESSID: "POB2_POESESSID",
  POE_COOKIE: "POB2_POE_COOKIE",
  CN_POESESSID: "POB2_CN_POESESSID",
  CN_POECURRENCY_TOKEN: "POB2_CN_POECURRENCY_TOKEN",
  CN_TRADE_BASE_URL: "POB2_CN_TRADE_BASE_URL",
  MCP_SERVER_NAME: "POB2_MCP_SERVER_NAME",
  MCP_SERVER_TITLE: "POB2_MCP_SERVER_TITLE",
  COOKBOOK_URL: "POB2_COOKBOOK_URL",
  COOKBOOK_INTERNAL_URL: "POB2_COOKBOOK_INTERNAL_URL",
  COOKBOOK_AGENT_TOKEN: "POB2_COOKBOOK_AGENT_TOKEN",
  D2CORE_APP_ACCESS_KEY: "POB2_D2CORE_APP_ACCESS_KEY",
} as const;

const TRUTHY_ENV_VALUES: ReadonlySet<string> = new Set(["1", "true", "yes", "on"]);

/** Whether a boolean env switch (`POB2_OFFLINE`, `POB2_DEBUG`, ...) is on: `1`, `true`, `yes` or `on`, any case. */
export function isTruthyEnv(value: string | undefined): boolean {
  return value !== undefined && TRUTHY_ENV_VALUES.has(value.trim().toLowerCase());
}

export const POE2BRAIN_ATTRIBUTION =
  "Based on poe2brain by lifan-builds (https://github.com/lifan-builds/poe2brain)" as const;

/**
 * PoE2 1.0+ effective tree-space `Very Large` jewel radius (`1050 * 1.2 = 1260`,
 * post-1.0 `-30%` radius adjustment; also used by Oracle Entwined Realities 1.0.1+).
 */
export const POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE = 1260 as const;

/**
 * True iff a PoB2 `TreeData/1_0/tree.lua` `isQuestReward` node `stringId` (or audit key)
 * belongs to the endgame Expedition Logbook boons (`LogbookQuestRune*` — 10-Rune Verisium
 * Remnant drops, not regular campaign quest rewards).
 */
export function isExpeditionLogbookQuestReward(stringIdOrKey: string): boolean {
  return stringIdOrKey.toLowerCase().includes("logbookquestrune");
}

/**
 * Infer PoE2 1.0 campaign act number (1..5, or 6 for Expedition Logbook / endgame fallback)
 * and display label from a PoB2 `TreeData/1_0/tree.lua` `isQuestReward` node's `stringId`.
 */
export function inferQuestRewardActFromStringId(stringId: string): {
  readonly act: number;
  readonly label: string;
} {
  const sid = stringId.toLowerCase();
  if (isExpeditionLogbookQuestReward(sid)) {
    return { act: 6, label: "Expedition Logbook" };
  }
  if (
    sid.includes("spiritdraught1") ||
    sid.includes("manorgargoyle") ||
    sid.includes("cronedrop")
  ) {
    return { act: 1, label: "Act 1" };
  }
  if (sid.includes("medallion") || sid.includes("kinarhashrine")) {
    return { act: 2, label: "Act 2" };
  }
  if (
    sid.includes("spiritdraught2") ||
    sid.includes("soulcoreconsumable") ||
    sid.includes("snakeladypotion")
  ) {
    return { act: 3, label: "Act 3" };
  }
  if (
    sid.includes("tattoo") ||
    sid.includes("navalicorpse") ||
    sid.includes("act4totem") ||
    sid.includes("justicescale")
  ) {
    return { act: 4, label: "Act 4" };
  }
  if (sid.includes("gemcrustskull") || sid.includes("waterwheelvial")) {
    return { act: 5, label: "Act 5" };
  }
  return { act: 6, label: "Campaign" };
}
