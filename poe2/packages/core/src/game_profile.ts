// SPDX-License-Identifier: GPL-3.0-only

import { GAME_ID } from "@pob4agents/schema";
import { extractLuaTableBody, luaTokenScanner, splitTopLevelLuaEntries } from "./lua_table.js";

export { GAME_ID };

export const GAME_NAME = "Path of Exile 2" as const;
export const CLI_NAME = "pob2" as const;
export const PACKAGE_NAME = "pob4agents2" as const;
/**
 * The product version, written here and nowhere else: `pob2 --version`, the daemon handshake,
 * the MCP server info and the updater's User-Agent all read it, and `release-poe2.yml` accepts a
 * `poe2-v*` tag only when it matches this literal (it parses this line, so keep its shape).
 */
export const PACKAGE_VERSION = "0.2.21";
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
  DEBUG: "POB2_DEBUG",
  POESESSID: "POB2_POESESSID",
  POE_COOKIE: "POB2_POE_COOKIE",
  CN_POESESSID: "POB2_CN_POESESSID",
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
 * PoE2 1.0 non-contiguous class integer IDs aligned with the official GGG 1.0.0
 * passive tree export (`3: Duelist`, `4: Shadow`, plus 0.5.5 classes), used as
 * offline fallback when dynamic `TreeData/<ver>/tree.lua` is unavailable.
 */
export const POE2_FALLBACK_CLASS_NAMES: Readonly<Record<number, string>> = {
  1: "Witch",
  2: "Ranger",
  3: "Duelist",
  4: "Shadow",
  6: "Warrior",
  7: "Sorceress",
  8: "Huntress",
  9: "Mercenary",
  10: "Monk",
  11: "Druid",
} as const;

/** Bidirectional PoE2 0.5.5 <-> 1.0 official item base renames (EN Patch Notes). */
export const POE2_BASE_RENAME_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["Sword Spear", "Bladed Spear"],
];

/** Bidirectional PoE2 0.5.5 <-> 1.0 official rune renames (EN Patch Notes). */
export const POE2_RUNE_RENAME_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["Rune of Acrobatics", "Rune of Liberation"],
];

const TREE_DIR_VER_RE = /^(\d+)_(\d+)(?:_([a-z0-9]+))?$/i;
const LUA_CLASS_HEADER_RE = /(?:\[\s*"name"\s*\]|\bname)\s*=\s*"([^"]+)"/;
const LUA_INT_ID_RE = /(?:\[\s*"integerId"\s*\]|\bintegerId)\s*=\s*(\d+)/;
const LUA_NODE_ENTRY_RE = /(?:\[\s*(\d+)\s*\]|\[\s*"(\d+)"\s*\])\s*=\s*$/;
const LUA_IS_JEWEL_SOCKET_RE = /(?:\[\s*"isJewelSocket"\s*\]|\bisJewelSocket)\s*=\s*true\b/;
const LUA_CLASS_START_RE = /(?:\[\s*"classStartIndex"\s*\]|\bclassStartIndex)\s*=/;
const LUA_ASC_START_RE = /(?:\[\s*"isAscendancyStart"\s*\]|\bisAscendancyStart)\s*=\s*true\b/;
const LUA_SKILL_ID_RE = /(?:\[\s*"skill"\s*\]|\bskill)\s*=\s*(\d+)/;

interface ParsedTreeVersion {
  readonly major: number;
  readonly minor: number;
  readonly suffix: string | null;
}

function parseTreeVersion(version: string): ParsedTreeVersion | null {
  const match = TREE_DIR_VER_RE.exec(version.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) {
    return null;
  }
  const rawSuffix = match[3];
  return {
    major,
    minor,
    suffix: rawSuffix !== undefined ? rawSuffix.toLowerCase() : null,
  };
}

export function parseTreeVersionTuple(version: string): readonly [number, number] | null {
  const parsed = parseTreeVersion(version);
  return parsed === null ? null : ([parsed.major, parsed.minor] as const);
}

const SUFFIX_SEG_RE = /\d+|[a-z]+/g;

function compareTreeSuffixes(a: string, b: string): number {
  const partsA = a.match(SUFFIX_SEG_RE) ?? [];
  const partsB = b.match(SUFFIX_SEG_RE) ?? [];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const sa = partsA[i] ?? "";
    const sb = partsB[i] ?? "";
    if (sa === sb) {
      continue;
    }
    const aIsNum = sa.charCodeAt(0) >= 48 && sa.charCodeAt(0) <= 57;
    const bIsNum = sb.charCodeAt(0) >= 48 && sb.charCodeAt(0) <= 57;
    if (aIsNum && bIsNum) {
      const na = sa.replace(/^0+/, "") || "0";
      const nb = sb.replace(/^0+/, "") || "0";
      if (na.length !== nb.length) {
        return na.length < nb.length ? -1 : 1;
      }
      if (na !== nb) {
        return na < nb ? -1 : 1;
      }
      if (sa.length !== sb.length) {
        return sa.length < sb.length ? -1 : 1;
      }
      continue;
    }
    return sa < sb ? -1 : 1;
  }
  return partsA.length < partsB.length ? -1 : partsA.length > partsB.length ? 1 : 0;
}

export function compareTreeVersions(a: string, b: string): number {
  const pa = parseTreeVersion(a);
  const pb = parseTreeVersion(b);
  if (pa === null && pb === null) {
    return 0;
  }
  if (pa === null) {
    return -1;
  }
  if (pb === null) {
    return 1;
  }
  if (pa.major !== pb.major) {
    return pa.major < pb.major ? -1 : 1;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor < pb.minor ? -1 : 1;
  }
  if (pa.suffix === pb.suffix) {
    return 0;
  }
  if (pa.suffix === null) {
    return 1;
  }
  if (pb.suffix === null) {
    return -1;
  }
  return compareTreeSuffixes(pa.suffix, pb.suffix);
}

export function selectLatestTreeVersion(
  availableVersions: readonly string[],
  defaultVersion = "1_0",
): string {
  let best: string | null = null;
  for (const raw of availableVersions) {
    const trimmed = raw.trim();
    if (parseTreeVersionTuple(trimmed) === null) {
      continue;
    }
    if (best === null || compareTreeVersions(trimmed, best) > 0) {
      best = trimmed;
    }
  }
  return best ?? defaultVersion;
}

/**
 * Dynamically parse `integerId -> className` from PoB2 `TreeData/<ver>/tree.lua` text.
 */
export function parseClassesFromTreeLua(luaText: string): Record<number, string> {
  const body = extractLuaTableBody(luaText, "classes", { topLevelReturn: true });
  if (body === null || body.length === 0) {
    return {};
  }
  const out: Record<number, string> = {};
  for (const entry of splitTopLevelLuaEntries(body)) {
    const ascBody = extractLuaTableBody(entry, "ascendancies");
    const head = ascBody !== null ? entry.replace(ascBody, "") : entry;
    const nameMatch = LUA_CLASS_HEADER_RE.exec(head);
    const idMatch = LUA_INT_ID_RE.exec(head);
    if (
      nameMatch !== null &&
      nameMatch[1] !== undefined &&
      idMatch !== null &&
      idMatch[1] !== undefined
    ) {
      out[Number.parseInt(idMatch[1], 10)] = nameMatch[1].trim();
    }
  }
  return out;
}

/**
 * Dynamically extract jewel socket node IDs from top-level `nodes` table in `tree.lua`
 * (zero hardcoded socket counts; automatically adapts to PoE2 1.0 passive tree additions).
 */
export function parseJewelSocketsFromTreeLua(luaText: string): number[] {
  const nodesBody = extractLuaTableBody(luaText, "nodes", { topLevelReturn: true });
  if (nodesBody === null || nodesBody.length === 0) {
    return [];
  }

  const socketIds = new Set<number>();
  let depth = 0;
  let entryStart: number | null = null;
  let currentKeyId: number | null = null;
  let prevBraceEnd = 0;

  const scan = luaTokenScanner();
  let match = scan.exec(nodesBody);
  while (match !== null) {
    const tok = match[0];
    if (tok === "{") {
      if (depth === 0) {
        const prefix = nodesBody.slice(Math.max(prevBraceEnd, match.index - 32), match.index);
        const keyMatch = LUA_NODE_ENTRY_RE.exec(prefix);
        const rawKey = keyMatch?.[1] ?? keyMatch?.[2];
        currentKeyId = rawKey !== undefined ? Number.parseInt(rawKey, 10) : null;
        entryStart = match.index + 1;
      }
      depth += 1;
    } else if (tok === "}") {
      if (depth === 0) {
        break;
      }
      depth -= 1;
      if (depth === 0 && entryStart !== null) {
        const body = nodesBody.slice(entryStart, match.index);
        if (
          LUA_IS_JEWEL_SOCKET_RE.test(body) &&
          !LUA_CLASS_START_RE.test(body) &&
          !LUA_ASC_START_RE.test(body)
        ) {
          const skillMatch = LUA_SKILL_ID_RE.exec(body);
          const resolvedId =
            skillMatch !== null && skillMatch[1] !== undefined
              ? Number.parseInt(skillMatch[1], 10)
              : currentKeyId;
          if (resolvedId !== null && Number.isFinite(resolvedId)) {
            socketIds.add(resolvedId);
          }
        }
        entryStart = null;
        currentKeyId = null;
        prevBraceEnd = match.index + 1;
      }
    }
    match = scan.exec(nodesBody);
  }

  return [...socketIds].sort((a, b) => a - b);
}

export function resolvePoe2Classes(dynamicTreeLuaText?: string | null): Record<number, string> {
  if (
    dynamicTreeLuaText !== undefined &&
    dynamicTreeLuaText !== null &&
    dynamicTreeLuaText.length > 0
  ) {
    const parsed = parseClassesFromTreeLua(dynamicTreeLuaText);
    if (Object.keys(parsed).length > 0) {
      return parsed;
    }
  }
  return { ...POE2_FALLBACK_CLASS_NAMES };
}

export function getValidPoe2ClassNames(dynamicTreeLuaText?: string | null): ReadonlySet<string> {
  const dynamic = resolvePoe2Classes(dynamicTreeLuaText);
  const names = new Set<string>();
  for (const name of Object.values(dynamic)) {
    if (name.trim().length > 0) {
      names.add(name.trim().toLowerCase());
    }
  }
  return names;
}

/**
 * Build a prototype-safe `lowercased className -> integerId` map from PoE2 class tables
 * (`POE2_FALLBACK_CLASS_NAMES` by default, or dynamically resolved 1.0+ `tree.lua` classes).
 */
export function buildPoe2ClassNameToIdMap(
  classes: Readonly<Record<number, string>> = POE2_FALLBACK_CLASS_NAMES,
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const [rawId, rawName] of Object.entries(classes)) {
    if (!/^\d+$/.test(rawId)) {
      continue;
    }
    const id = Number.parseInt(rawId, 10);
    const name = rawName.trim().toLowerCase();
    if (Number.isSafeInteger(id) && id >= 0 && name.length > 0 && !out.has(name)) {
      out.set(name, id);
    }
  }
  return out;
}
