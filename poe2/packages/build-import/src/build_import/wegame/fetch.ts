// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord, trimTrailingChars } from "@pob4agents/core";
import { validateUrl } from "@pob4agents/game-data";
import {
  enrichCatalogGemsFromEngineLua,
  type GameDataStore,
  getGameDataStore,
} from "@pob4agents/game-store";
import {
  assertNotOffline,
  checkPublicHttpsUrl,
  createNetHttpClient,
  type NetHttpClient,
  type RetrySleepFn,
} from "@pob4agents/platform";
import {
  addZhToBasesEntry,
  buildL10nCacheKey,
  discoverOptionalL10nLocaleDirs,
  loadPassiveStringIdOverlay,
  mergeL10nDirIntoCatalog,
} from "./fetch_l10n_overlay.js";
import { callWeGameEndpointWithRetry, createWeGameAbortError } from "./retry.js";
import {
  type SanitizedWeGameBundle,
  sanitizeWeGameResponses,
  WEGAME_METHODS,
  type WeGameMethod,
} from "./sanitize.js";
import { countChar } from "./template_conflicts.js";
import { normExactWeGameKey } from "./text_normalize.js";
import {
  cleanWeGameText,
  normWeGameKey,
  type WeGameStatTemplateLayer,
  WeGameTranslator,
} from "./translate.js";
import { RUNE_NAME_LIKE_RE } from "./translate_types.js";

const WEGAME_API_BASE = "https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile/" as const;
const WEGAME_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const SHARE_FRAGMENT_RE = /^#?\/share\/([A-Za-z0-9_-]{16,256})\/?$/;

export type WeGameEndpointPoster = (
  method: WeGameMethod,
  payload: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

export interface FetchWeGameShareOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly poster?: WeGameEndpointPoster | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly allowLoopbackForTest?: boolean | undefined;
  readonly retryDelaysMs?: readonly number[] | undefined;
  readonly retrySleep?: RetrySleepFn | undefined;
  readonly nowMs?: (() => number) | undefined;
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
  if (options.signal?.aborted === true) {
    throw createWeGameAbortError("GetShare", options.signal.reason);
  }
  const body = { share_code: shareCode, area: 0, from_src: "poe2_helper" };
  const client = options.client ?? createNetHttpClient();
  const base = trimTrailingChars(options.apiBaseUrl ?? WEGAME_API_BASE, "/");
  const timeoutMs = options.timeoutMs ?? 15_000;

  const callEndpoint = async (method: WeGameMethod): Promise<readonly [WeGameMethod, unknown]> => {
    if (options.poster !== undefined) {
      const poster = options.poster;
      const data = await callWeGameEndpointWithRetry(() => poster(method, { ...body }), {
        method,
        timeoutMs,
        signal: options.signal,
        retryDelaysMs: options.retryDelaysMs,
        retrySleep: options.retrySleep,
        nowMs: options.nowMs,
      });
      return [method, data];
    }
    const endpointUrl = `${base}/${method}`;
    assertNotOffline(client, endpointUrl);
    await checkPublicHttpsUrl(endpointUrl, { allowLoopbackForTest: options.allowLoopbackForTest });
    const data = await callWeGameEndpointWithRetry(
      async (attemptTimeoutMs) => {
        const resp = await client.request({
          method: "POST",
          url: endpointUrl,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
          timeoutMs: attemptTimeoutMs,
          maxBytes: WEGAME_MAX_RESPONSE_BYTES,
          signal: options.signal,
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
        return parsed;
      },
      {
        method,
        timeoutMs,
        signal: options.signal,
        retryDelaysMs: options.retryDelaysMs,
        retrySleep: options.retrySleep,
        nowMs: options.nowMs,
      },
    );
    return [method, data];
  };

  const pairs = await Promise.all(WEGAME_METHODS.map((m) => callEndpoint(m)));
  const responses: Record<string, unknown> = {};
  for (const [m, data] of pairs) {
    responses[m] = data;
  }
  return sanitizeWeGameResponses(responses);
}

const MAX_TRANSLATOR_CACHE_PER_STORE = 8;
const TRANSLATOR_STORE_CACHE = new WeakMap<GameDataStore, Map<string, WeGameTranslator>>();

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

  const effEngineDir = (engineDir ?? s.engineDir ?? "").trim();
  const { twDir, cnDir } = discoverOptionalL10nLocaleDirs(
    effEngineDir.length > 0 ? effEngineDir : undefined,
    env,
  );
  const cacheKey = `${buildL10nCacheKey(twDir, cnDir)}|${effEngineDir}`;
  let storeCache = TRANSLATOR_STORE_CACHE.get(s);
  const cached = storeCache?.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const l10n = s.getCraftL10n();
  const runeInstillData = s.getRuneInstillData();
  const cnStatPatch = s.getWegameCnStatPatch();
  const runes = runeInstillData.runes;
  const instills = runeInstillData.instills;
  const rawGems = s.getGems();
  const luaSource =
    s.engineDir !== undefined && s.engineDir.trim().length > 0
      ? s.getGemLuaSource()
      : { gems: [], skills: [] };
  const gems = enrichCatalogGemsFromEngineLua(rawGems, luaSource.gems, luaSource.skills, {
    twDir,
    cnDir,
  });

  const validBases = Object.keys(l10n.baseToSlug);
  const validSet = new Set(validBases);
  const zhToBaseMap = new Map<string, string>();
  const zhToBasesMap = new Map<string, Set<string>>();
  for (const [zh, en] of Object.entries(l10n.zhToBase)) {
    const exactZh = normExactWeGameKey(zh);
    if (exactZh.length > 0) {
      zhToBaseMap.set(exactZh, en);
      if (validSet.size === 0 || validSet.has(en)) {
        addZhToBasesEntry(zhToBasesMap, exactZh, en);
      }
    }
  }
  for (const [zh, ens] of Object.entries(l10n.zhToBases ?? {})) {
    const exactZh = normExactWeGameKey(zh);
    if (exactZh.length === 0) continue;
    for (const en of ens) {
      if (validSet.size === 0 || validSet.has(en)) {
        addZhToBasesEntry(zhToBasesMap, exactZh, en);
      }
    }
  }
  for (const [en, cn] of Object.entries(cnStatPatch.baseEnToCn)) {
    const exactCn = normExactWeGameKey(cn);
    if (exactCn.length > 0 && (validSet.size === 0 || validSet.has(en))) {
      addZhToBasesEntry(zhToBasesMap, exactCn, en);
      if (!zhToBaseMap.has(exactCn)) {
        zhToBaseMap.set(exactCn, en);
      }
    }
  }
  const zhToUniqueMap = new Map<string, string>();
  for (const [zh, en] of Object.entries(cnStatPatch.zhToUnique)) {
    const exactZh = normExactWeGameKey(zh);
    if (exactZh.length > 0) {
      zhToUniqueMap.set(exactZh, en);
    }
  }
  const zhToPassiveMap = new Map<string, string>();
  const zhToInstillMap = new Map<string, string>();
  const twTemplates: Array<readonly [string, string]> = [];
  const cnTemplates: Array<readonly [string, string]> = [];
  const extraRunes: Array<{
    readonly name: string;
    readonly zhCn?: string | undefined;
    readonly zhTw?: string | undefined;
  }> = [...runes];
  const knownRuneNames = new Set(runes.map((r) => r.name));
  for (const [en, cn] of Object.entries(cnStatPatch.staticEnToCn)) {
    const exactCn = normExactWeGameKey(cn);
    if (exactCn.length === 0) {
      continue;
    }
    if (validSet.size === 0 || validSet.has(en)) {
      addZhToBasesEntry(zhToBasesMap, exactCn, en);
      if (!zhToBaseMap.has(exactCn)) {
        zhToBaseMap.set(exactCn, en);
      }
    }
    if (knownRuneNames.has(en) || RUNE_NAME_LIKE_RE.test(en)) {
      extraRunes.push({ name: en, zhCn: exactCn });
    }
  }

  const localeSources: ReadonlyArray<readonly [string | null, boolean]> = [
    [twDir, false],
    [cnDir, true],
  ];
  for (const [locDir, isCn] of localeSources) {
    if (locDir === null) {
      continue;
    }
    mergeL10nDirIntoCatalog(locDir, isCn, {
      validSet,
      knownRuneNames,
      zhToBaseMap,
      zhToBasesMap,
      zhToUniqueMap,
      zhToPassiveMap,
      extraRunes,
      targetTemplates: isCn ? cnTemplates : twTemplates,
    });
  }

  // SSOT instills (anointable PoE2 Notables) live in their own map so spaced Tencent CN anoints
  // (`配置 <CN notable>`) and unspaced CN fallbacks never get shadowed by class/ascendancy names
  // in passives.json (e.g. `猎手` -> Hunter, not Huntress) while preserving TW stats.json Allocates.
  for (const ins of instills) {
    const compactZh = normWeGameKey(cleanWeGameText(ins.zhCn)).replace(/\s+/g, "");
    const cleanEn = ins.name.trim();
    if (compactZh.length > 0 && cleanEn.length > 0) {
      zhToInstillMap.set(compactZh, cleanEn);
    }
  }

  const zhStatTemplateLayers: WeGameStatTemplateLayer[] = [];
  if (twTemplates.length > 0) {
    zhStatTemplateLayers.push({ priority: 10, entries: twTemplates, preCleaned: true });
  }
  if (cnTemplates.length > 0) {
    zhStatTemplateLayers.push({ priority: 20, entries: cnTemplates, preCleaned: true });
  }
  const trade2CnPatchEntries: Array<readonly [string, string]> = [];
  for (const [zhTmpl, enTmpl] of Object.entries(cnStatPatch.templates)) {
    if (countChar(zhTmpl, 35) <= 1 && countChar(enTmpl, 35) <= 1) {
      trade2CnPatchEntries.push([zhTmpl, enTmpl]);
    }
  }
  if (trade2CnPatchEntries.length > 0) {
    zhStatTemplateLayers.push({ priority: 25, entries: trade2CnPatchEntries, preCleaned: true });
  }

  const passiveByStringIdMap = loadPassiveStringIdOverlay(effEngineDir, s.dataDir, env);

  const zhToBases: Record<string, readonly string[]> = {};
  for (const [zh, set] of zhToBasesMap) {
    if (set.size > 0) {
      zhToBases[zh] = [...set];
    }
  }

  const translator = new WeGameTranslator({
    validBases,
    zhToBase: Object.fromEntries(zhToBaseMap),
    zhToBases,
    zhToUnique: Object.fromEntries(zhToUniqueMap),
    zhToInstill: Object.fromEntries(zhToInstillMap),
    zhToPassive: Object.fromEntries(zhToPassiveMap),
    ...(passiveByStringIdMap !== null && passiveByStringIdMap.size > 0
      ? { passiveByStringId: Object.fromEntries(passiveByStringIdMap) }
      : {}),
    zhStatTemplates: l10n.zhStatTemplates,
    ...(zhStatTemplateLayers.length > 0 ? { zhStatTemplateLayers } : {}),
    runes: extraRunes,
    gems,
  });

  if (storeCache === undefined) {
    storeCache = new Map<string, WeGameTranslator>();
    TRANSLATOR_STORE_CACHE.set(s, storeCache);
  }
  if (storeCache.size >= MAX_TRANSLATOR_CACHE_PER_STORE) {
    const oldest = storeCache.keys().next().value;
    if (oldest !== undefined) {
      storeCache.delete(oldest);
    }
  }
  storeCache.set(cacheKey, translator);
  return translator;
}
