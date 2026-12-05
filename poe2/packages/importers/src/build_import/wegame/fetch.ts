// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, POB2_ENV_KEYS, validateUrl } from "@pob4agents/core";
import {
  discoverLatestTreeVersion,
  loadClassSpecsFromTree,
  loadJewelSlotsFromTree,
  loadQuestKeysFromLua,
  loadTreeGrantedSkillsFromTree,
} from "@pob4agents/lua-bridge";
import { type GameDataStore, getGameDataStore } from "../../game_data/store.js";
import { assertNotOffline, createNetHttpClient, type NetHttpClient } from "../../http/net_http.js";
import { isRecord } from "../../shared/guards.js";
import { checkPublicHttpsUrl } from "../url_guard.js";
import type { WeGameConvertOptions } from "./convert.js";
import {
  type SanitizedWeGameBundle,
  sanitizeWeGameResponses,
  WEGAME_METHODS,
  type WeGameMethod,
} from "./sanitize.js";
import type { ClassSpec } from "./tables.js";
import { WeGameTranslator } from "./translate.js";

export const WEGAME_API_BASE =
  "https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile/" as const;
export const WEGAME_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const SHARE_FRAGMENT_RE = /^#?\/share\/([A-Za-z0-9_-]{16,256})\/?$/;

export type WeGameEndpointPoster = (
  method: WeGameMethod,
  payload: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

export interface FetchWeGameShareOptions {
  readonly timeoutMs?: number | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly poster?: WeGameEndpointPoster | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly allowLoopbackForTest?: boolean | undefined;
}

/**
 * Validate CN WeGame PoE2 share URL (`https://www.wegame.com.cn/helper/poe2/#/share/<16..256>`).
 * Runs PoE1/PoE2 URL gate first so PoE1 URLs throw `POE2-CROSS-GAME-BLOCK`.
 */
export function parseWeGameShareUrl(rawUrl: string): string {
  const raw = rawUrl.trim();
  validateUrl(raw, { expectedGame: "poe2", cliSubcommand: "import" });

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame PoE2 share URL: expected `https://www.wegame.com.cn/helper/poe2/#/share/<share_code>`.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    parsed.hostname.toLowerCase() === "www.wegame.com.cn" &&
    parsed.pathname.toLowerCase().startsWith("/helper/poe/")
  ) {
    throw new AppError(
      "POE2-CROSS-GAME-BLOCK",
      "CrossGameBlock",
      "WeGame PoE1 share URL (`/helper/poe/`) is blocked in PoE2 CLI; expected PoE2 URL (`/helper/poe2/#/share/<share_code>`).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (
    parsed.protocol.toLowerCase() !== "https:" ||
    parsed.hostname.toLowerCase() !== "www.wegame.com.cn" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/helper/poe2/"
  ) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame PoE2 share URL: expected `https://www.wegame.com.cn/helper/poe2/#/share/<share_code>` (no custom port or credentials).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const m = SHARE_FRAGMENT_RE.exec(parsed.hash);
  if (m?.[1] === undefined) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame PoE2 share code: fragment must match `#/share/<16..256 chars [A-Za-z0-9_-]>`.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return m[1];
}

/**
 * Concurrently fetch all 5 WeGame endpoints (zero cookies, zero redirects, 4 MiB cap)
 * and return a PII-free sanitized v1 bundle (all-or-nothing).
 */
export async function fetchWeGameShare(
  url: string,
  options: FetchWeGameShareOptions = {},
): Promise<SanitizedWeGameBundle> {
  const shareCode = parseWeGameShareUrl(url);
  const body = { share_code: shareCode, area: 0, from_src: "poe2_helper" };
  const client = options.client ?? createNetHttpClient();
  const base = (options.apiBaseUrl ?? WEGAME_API_BASE).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 15_000;

  const callEndpoint = async (method: WeGameMethod): Promise<readonly [WeGameMethod, unknown]> => {
    if (options.poster !== undefined) {
      return [method, await options.poster(method, { ...body })];
    }
    const endpointUrl = `${base}/${method}`;
    assertNotOffline(client, endpointUrl);
    await checkPublicHttpsUrl(endpointUrl, { allowLoopbackForTest: options.allowLoopbackForTest });
    const resp = await client.request({
      method: "POST",
      url: endpointUrl,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      timeoutMs,
      maxBytes: WEGAME_MAX_RESPONSE_BYTES,
    });
    if (resp.status !== 200) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `WeGame ${method} returned HTTP ${resp.status} (redirects and non-200 responses are rejected).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(resp.body.toString("utf8"));
    } catch (err) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `WeGame ${method} returned invalid JSON.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
    if (!isRecord(parsed)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `WeGame ${method} returned non-object JSON.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return [method, parsed];
  };

  const pairs = await Promise.all(WEGAME_METHODS.map((m) => callEndpoint(m)));
  const responses: Record<string, unknown> = {};
  for (const [m, data] of pairs) {
    responses[m] = data;
  }
  return sanitizeWeGameResponses(responses);
}

function discoverOptionalL10nDir(
  engineDir: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): string | null {
  for (const envKey of [POB2_ENV_KEYS.DATA_DIR, POB2_ENV_KEYS.L10N_DIR]) {
    const raw = (env[envKey] ?? "").trim();
    if (raw.length > 0) {
      if (fs.existsSync(path.join(raw, "zh-rCN"))) {
        return raw;
      }
      const nested = path.join(raw, "Data", "poe2");
      if (fs.existsSync(path.join(nested, "zh-rCN"))) {
        return nested;
      }
    }
  }
  const effEngine = engineDir?.trim() || (env[POB2_ENV_KEYS.ENGINE_DIR] ?? "").trim();
  if (effEngine.length > 0) {
    const cand = path.join(path.dirname(effEngine), "Data", "poe2");
    if (fs.existsSync(path.join(cand, "zh-rCN"))) {
      return cand;
    }
  }
  return null;
}

function readL10nEntries(filePath: string): Readonly<Record<string, string>> {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.entries)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Construct a `WeGameTranslator` enriched from the unified SSOT `GameDataStore`
 * (including `poe2_craft_l10n.json.gz` stat templates) plus optional local `Data/poe2` l10n overlays.
 */
export function createWeGameTranslatorFromStore(
  store?: GameDataStore | undefined,
  engineDir?: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): WeGameTranslator {
  const s =
    store ??
    (engineDir !== undefined && engineDir.trim().length > 0
      ? getGameDataStore({ engineDir })
      : getGameDataStore());
  const l10n = s.getCraftL10n();
  const runes = s.getRuneInstillData().runes;
  const rawGems = s.getGems();
  const baseTypeBySkillId = new Map<string, string>();
  const gameIdByGemId = new Map<string, string>();
  const gameIdBySkillId = new Map<string, string>();
  if (s.engineDir !== undefined && s.engineDir.trim().length > 0) {
    const luaSource = s.getGemLuaSource();
    for (const sk of luaSource.skills) {
      if (sk.fromItem === true && sk.baseTypeName !== undefined && sk.baseTypeName.length > 0) {
        baseTypeBySkillId.set(sk.skillId, sk.baseTypeName);
      }
    }
    for (const lg of luaSource.gems) {
      if (lg.gameId !== undefined && lg.gameId.length > 0) {
        gameIdByGemId.set(lg.gemId, lg.gameId);
        if (!gameIdBySkillId.has(lg.grantedEffectId)) {
          gameIdBySkillId.set(lg.grantedEffectId, lg.gameId);
        }
      }
    }
  }
  const gems =
    baseTypeBySkillId.size > 0 || gameIdByGemId.size > 0
      ? rawGems.map((g) => {
          const baseTypeName = baseTypeBySkillId.get(g.skillId);
          const gameId = gameIdByGemId.get(g.gemId) ?? gameIdBySkillId.get(g.skillId);
          if (baseTypeName === undefined && gameId === undefined) {
            return g;
          }
          return {
            ...g,
            ...(baseTypeName !== undefined ? { baseTypeName } : {}),
            ...(gameId !== undefined ? { gameId } : {}),
          };
        })
      : rawGems;

  const validBases = Object.keys(l10n.baseToSlug);
  const validSet = new Set(validBases);
  const zhToBase: Record<string, string> = { ...l10n.zhToBase };
  const zhToUnique: Record<string, string> = {};
  const zhStatsExact: Record<string, string> = {};
  const extraRunes: Array<{
    readonly name: string;
    readonly zhCn?: string | undefined;
    readonly zhTw?: string | undefined;
  }> = [...runes];
  const knownRuneNames = new Set(runes.map((r) => r.name));

  const l10nDir = discoverOptionalL10nDir(engineDir ?? s.engineDir, env);
  if (l10nDir !== null) {
    for (const loc of ["zh-rTW", "zh-rCN"] as const) {
      const locDir = path.join(l10nDir, loc);
      if (!fs.existsSync(locDir)) {
        continue;
      }
      const isCn = loc === "zh-rCN";
      for (const [en, zh] of Object.entries(readL10nEntries(path.join(locDir, "items.json")))) {
        if ((validSet.size === 0 || validSet.has(en)) && (isCn || zhToBase[zh] === undefined)) {
          zhToBase[zh] = en;
        }
        if (knownRuneNames.has(en)) {
          extraRunes.push(isCn ? { name: en, zhCn: zh } : { name: en, zhTw: zh });
        }
      }
      for (const [en, zh] of Object.entries(readL10nEntries(path.join(locDir, "uniques.json")))) {
        if (isCn || zhToUnique[zh] === undefined) {
          zhToUnique[zh] = en;
        }
      }
      for (const [en, zh] of Object.entries(readL10nEntries(path.join(locDir, "stats.json")))) {
        if (!zh.includes("{") && !en.includes("{") && (isCn || zhStatsExact[zh] === undefined)) {
          zhStatsExact[zh] = en;
        }
      }
    }
  }

  return new WeGameTranslator({
    validBases,
    zhToBase,
    zhToUnique,
    zhStatsExact,
    zhStatTemplates: l10n.zhStatTemplates,
    runes: extraRunes,
    gems,
  });
}

/**
 * Dynamically load TreeData class specs, jewelSlots, and QuestRewards keys from `engineDir`
 * so `1.0` changes automatically flow into WeGame conversion without hardcoded IDs.
 */
export function buildWeGameConvertOptionsFromEngine(
  options: {
    readonly engineDir?: string | undefined;
    readonly store?: GameDataStore | undefined;
    readonly treeVersion?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): WeGameConvertOptions {
  if (options.engineDir === undefined || options.engineDir.trim().length === 0) {
    const translator = createWeGameTranslatorFromStore(
      options.store,
      options.engineDir,
      options.env,
    );
    return {
      translator,
      ...(options.treeVersion !== undefined ? { treeVersion: options.treeVersion } : {}),
    };
  }
  const storeForEngine =
    options.store !== undefined && options.store.engineDir === options.engineDir
      ? options.store
      : getGameDataStore({ engineDir: options.engineDir });
  const translator = createWeGameTranslatorFromStore(
    storeForEngine,
    options.engineDir,
    options.env,
  );
  const treeVersion = options.treeVersion ?? discoverLatestTreeVersion(options.engineDir);
  const dynClasses = loadClassSpecsFromTree(options.engineDir, treeVersion);
  const extraClassSpecs: ClassSpec[] | undefined = dynClasses
    ? dynClasses.map((c) => ({
        className: c.className,
        ascendancyName: c.ascendancyName,
        classId: c.classId,
        ascendId: c.ascendId,
        ascendancyInternalId: c.ascendancyInternalId,
      }))
    : undefined;

  const dynSlots = loadJewelSlotsFromTree(options.engineDir, treeVersion);
  let jewelSlots: Record<number, number> | undefined;
  if (dynSlots !== null) {
    jewelSlots = {};
    for (const [k, v] of dynSlots.entries()) {
      jewelSlots[k] = v;
    }
  }

  const dynQuests = loadQuestKeysFromLua(options.engineDir);
  const questRewards = storeForEngine.getQuestRewards();
  const treeGrantedSkills = loadTreeGrantedSkillsFromTree(options.engineDir, treeVersion);
  return {
    translator,
    treeVersion,
    ...(extraClassSpecs !== undefined ? { extraClassSpecs } : {}),
    ...(jewelSlots !== undefined ? { jewelSlots } : {}),
    ...(dynQuests !== null
      ? { questBooleanKeys: dynQuests.booleanKeys, questOptionKeys: dynQuests.optionKeys }
      : {}),
    ...(questRewards.length > 0 ? { questRewards } : {}),
    ...(treeGrantedSkills !== null
      ? { treeGrantedSkills, treeGrantedSkillsVersion: treeVersion }
      : {}),
  };
}
