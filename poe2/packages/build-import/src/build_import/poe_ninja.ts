// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  isRecord,
  isUnknownArray,
  MAX_SHARE_XML_BYTES,
  ownValue,
  readOptionalNumber,
  readOptionalString,
  redactSecrets,
  trimOuterChars,
  trimTrailingChars,
} from "@pob4agents/core";
import { parseSquireSignalsFromXml } from "@pob4agents/game-data";
import {
  assertNotOffline,
  atomicWriteFile,
  createNetHttpClient,
  fetchPublicHttps,
  type HttpResponsePayload,
  isBlockedFetchResponse,
  isLoopbackUrl,
  type NetHttpClient,
  type UrlGuardOptions,
} from "@pob4agents/platform";
import {
  decodeBuildPayloadPure,
  looksLikeHtmlChallengePage,
  type ParsedPoeNinjaCharacterUrl,
} from "./classify.js";

const DEFAULT_POE_NINJA_BASE_URL = "https://poe.ninja/poe2";
const SNAPSHOT_CACHE_TTL_MS = 15 * 60 * 1000;
const SNAPSHOT_CACHE_MAX_ENTRIES = 128;
const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

const SNAPSHOT_FETCH_HEADERS: Readonly<Record<string, string>> = {
  Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
  "Accept-Encoding": "identity",
};

const CODE_FETCH_HEADERS: Readonly<Record<string, string>> = {
  Accept: "text/plain, application/json, */*;q=0.8",
  "Accept-Encoding": "identity",
};

const COPY_POB_GUIDANCE =
  "Open the poe.ninja character page, click 'Copy PoB Code', then run `pob2 load --clipboard` (or pass `https://poe.ninja/poe2/pob/<id>`, `https://pobb.in/<id>`, a local `Builds/*.xml`, or a CN WeGame share link).";

export interface ResolvePoeNinjaCharacterOptions extends UrlGuardOptions {
  readonly client?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly poeNinjaBaseUrl?: string | undefined;
}

export interface ResolvedPoeNinjaCharacterBuild {
  readonly xml: string;
  readonly code: string;
  readonly sourceKind: "poe_ninja_url";
  readonly sourceLabel: string;
  readonly downloadUrl: string;
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
  readonly summary: Readonly<Record<string, unknown>>;
}

interface SnapshotVersionEntry {
  readonly url?: string | undefined;
  readonly name?: string | undefined;
  readonly snapshotName: string;
  readonly overviewType?: number | undefined;
}

interface SnapshotCacheEntry {
  readonly cachedAtMs: number;
  readonly entries: readonly SnapshotVersionEntry[];
}

const snapshotVersionsMemoryCache = new Map<string, SnapshotCacheEntry>();
const customTransportClientIds = new WeakMap<NetHttpClient, number>();
let nextCustomTransportClientId = 1;

function resolveSnapshotCacheScope(client: NetHttpClient): string {
  if (client.hasCustomTransport && !client.hasExplicitCacheDir) {
    let id = customTransportClientIds.get(client);
    if (id === undefined) {
      id = nextCustomTransportClientId;
      nextCustomTransportClientId += 1;
      customTransportClientIds.set(client, id);
    }
    return `custom-transport:${id}`;
  }
  return client.cacheDir;
}

function buildPoeNinjaBlockedError(
  rawUrl: string,
  resp: HttpResponsePayload,
  client: NetHttpClient,
): AppError {
  const safeUrl = echoUrl(client.redact(rawUrl));
  const cfMitigated = resp.headers["cf-mitigated"]?.trim();
  const detailReason =
    cfMitigated !== undefined && cfMitigated.length > 0
      ? `HTTP ${resp.status}, cf-mitigated=${echoArg(cfMitigated)}`
      : `HTTP ${resp.status}`;
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `[POE2-FETCH-BLOCKED] poe.ninja PoB2 export for '${safeUrl}' was blocked (${detailReason}; anti-bot / Cloudflare challenge or rate limit). ${COPY_POB_GUIDANCE}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: COPY_POB_GUIDANCE,
      details: {
        reason: "poe_ninja_fetch_blocked",
        status: resp.status,
        url: safeUrl,
        ...(cfMitigated !== undefined && cfMitigated.length > 0
          ? { cfMitigated: echoArg(cfMitigated) }
          : {}),
      },
    },
  );
}

function buildPoeNinjaNotIndexedError(
  rawUrl: string,
  parsed: ParsedPoeNinjaCharacterUrl,
  primaryOverview: string,
  client: NetHttpClient,
): AppError {
  const safeUrl = echoUrl(client.redact(rawUrl));
  const safeLeague = echoArg(parsed.leagueSlug);
  const safeOverview = echoArg(primaryOverview);
  const safeAccount = echoArg(parsed.account);
  const safeCharacter = echoArg(parsed.characterName);
  const safeTimeMachine =
    parsed.timeMachine !== undefined ? echoArg(parsed.timeMachine) : undefined;
  const tmNote = safeTimeMachine !== undefined ? `, timemachine '${safeTimeMachine}'` : "";
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `poe.ninja character '${safeCharacter}' (account '${safeAccount}', league '${safeLeague}'${tmNote}) is not indexed in poe.ninja's public snapshot (HTTP 404, or requires the matching timemachine snapshot). ${COPY_POB_GUIDANCE}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: COPY_POB_GUIDANCE,
      details: {
        reason: "poe_ninja_character_not_indexed",
        url: safeUrl,
        league: safeLeague,
        overview: safeOverview,
        account: safeAccount,
        character: safeCharacter,
        ...(safeTimeMachine !== undefined ? { timeMachine: safeTimeMachine } : {}),
      },
    },
  );
}

export function createPoeNinjaOverviewUnsupportedError(rawUrl: string): AppError {
  const safeUrl = echoUrl(redactSecrets(rawUrl));
  const guidance =
    "Pass a single poe.ninja PoE2 character URL (`/builds/<league>/character/<account>/<name>` or `/profile/<account>/<league>/character/<name>`), `https://poe.ninja/poe2/pob/<id>`, `https://pobb.in/<id>`, or click 'Copy PoB Code' and run `pob2 load --clipboard`.";
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `poe.ninja overview/ladder/account page '${safeUrl}' cannot be imported directly (R-08: no HTML scraping). ${guidance}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: guidance,
      details: {
        reason: "poe_ninja_overview_page_unsupported",
        url: safeUrl,
      },
    },
  );
}

function parseSnapshotVersionEntries(parsed: unknown): readonly SnapshotVersionEntry[] {
  if (!isUnknownArray(parsed)) {
    return [];
  }
  const out: SnapshotVersionEntry[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) {
      continue;
    }
    const snapshotName = readOptionalString(item, "snapshotName")?.trim();
    if (snapshotName === undefined || snapshotName.length === 0) {
      continue;
    }
    const url = readOptionalString(item, "url")?.trim();
    const name = readOptionalString(item, "name")?.trim();
    const overviewType = readOptionalNumber(item, "overviewType");
    out.push({
      snapshotName,
      ...(url !== undefined && url.length > 0 ? { url } : {}),
      ...(name !== undefined && name.length > 0 ? { name } : {}),
      ...(overviewType !== undefined ? { overviewType } : {}),
    });
  }
  return out;
}

function matchSnapshotName(
  entries: readonly SnapshotVersionEntry[],
  leagueSlug: string,
  type: string,
): string | null {
  const target = leagueSlug.trim().toLowerCase();
  if (target.length === 0) {
    return null;
  }
  const matches = entries.filter(
    (entry) =>
      entry.url?.toLowerCase() === target ||
      entry.snapshotName.toLowerCase() === target ||
      entry.name?.toLowerCase() === target,
  );
  if (matches.length === 0) {
    return null;
  }
  if (type.trim().toLowerCase() === "exp") {
    const expEntry = matches.find((entry) => entry.overviewType === 0);
    if (expEntry !== undefined) {
      return expEntry.snapshotName;
    }
  }
  return matches[0]?.snapshotName ?? null;
}

function setMemorySnapshotCache(key: string, entry: SnapshotCacheEntry): void {
  if (snapshotVersionsMemoryCache.has(key)) {
    snapshotVersionsMemoryCache.delete(key);
  } else if (snapshotVersionsMemoryCache.size >= SNAPSHOT_CACHE_MAX_ENTRIES) {
    const oldestKey = snapshotVersionsMemoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      snapshotVersionsMemoryCache.delete(oldestKey);
    }
  }
  snapshotVersionsMemoryCache.set(key, entry);
}

function buildDiskSnapshotCachePath(cacheDir: string, cacheKey: string): string {
  const digest = crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 20);
  return path.join(cacheDir, "http", `poe_ninja_snapshots_${digest}.json`);
}

function readDiskSnapshotCache(filePath: string, nowMs: number): SnapshotCacheEntry | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed)) {
      return null;
    }
    const cachedAtMs = readOptionalNumber(parsed, "cachedAtMs");
    if (
      cachedAtMs === undefined ||
      cachedAtMs > nowMs ||
      nowMs - cachedAtMs > SNAPSHOT_CACHE_TTL_MS
    ) {
      return null;
    }
    const entries = parseSnapshotVersionEntries(ownValue(parsed, "entries"));
    return entries.length > 0 ? { cachedAtMs, entries } : null;
  } catch {
    return null;
  }
}

function writeDiskSnapshotCache(
  filePath: string,
  entries: readonly SnapshotVersionEntry[],
  cachedAtMs: number,
): void {
  try {
    atomicWriteFile(filePath, JSON.stringify({ cachedAtMs, entries }), {
      guardRuntimePermission: false,
    });
  } catch {
    // Best-effort cache write; read-only cache dirs must not fail build import.
  }
}

async function resolveSnapshotName(
  baseUrl: string,
  leagueSlug: string,
  type: string,
  rawUrl: string,
  client: NetHttpClient,
  useDiskCache: boolean,
  guardOptions: UrlGuardOptions,
  timeoutMs: number,
): Promise<string | null> {
  const snapshotUrl = `${baseUrl}/api/data/snapshot-versions?league=${encodeURIComponent(leagueSlug)}`;
  assertNotOffline(client, snapshotUrl);

  const nowMs = Date.now();
  const originLeagueKey = `${baseUrl.toLowerCase()}\0${leagueSlug.trim().toLowerCase()}`;
  const memKey = `${resolveSnapshotCacheScope(client)}\0${originLeagueKey}`;
  const memHit = snapshotVersionsMemoryCache.get(memKey);
  if (
    memHit !== undefined &&
    memHit.cachedAtMs <= nowMs &&
    nowMs - memHit.cachedAtMs <= SNAPSHOT_CACHE_TTL_MS
  ) {
    return matchSnapshotName(memHit.entries, leagueSlug, type);
  }

  const diskPath = useDiskCache
    ? buildDiskSnapshotCachePath(client.cacheDir, originLeagueKey)
    : null;
  if (diskPath !== null) {
    const diskHit = readDiskSnapshotCache(diskPath, nowMs);
    if (diskHit !== null) {
      setMemorySnapshotCache(memKey, diskHit);
      return matchSnapshotName(diskHit.entries, leagueSlug, type);
    }
  }

  let resp: HttpResponsePayload;
  try {
    resp = await fetchPublicHttps(client, snapshotUrl, {
      allowLoopbackForTest: guardOptions.allowLoopbackForTest,
      resolveHost: guardOptions.resolveHost,
      headers: SNAPSHOT_FETCH_HEADERS,
      timeoutMs,
      maxBytes: SNAPSHOT_MAX_BYTES,
    });
  } catch (err) {
    if (
      err instanceof AppError &&
      (err.code === "POE2-OFFLINE-BLOCKED" || err.message.startsWith("Refusing to fetch "))
    ) {
      throw err;
    }
    return null;
  }

  if (isBlockedFetchResponse(resp)) {
    throw buildPoeNinjaBlockedError(rawUrl, resp, client);
  }
  if (resp.status !== 200) {
    return null;
  }

  const text = resp.body.toString("utf8");
  if (looksLikeHtmlChallengePage(text)) {
    throw buildPoeNinjaBlockedError(rawUrl, resp, client);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  const entries = parseSnapshotVersionEntries(parsed);
  if (entries.length === 0) {
    return null;
  }
  setMemorySnapshotCache(memKey, { cachedAtMs: nowMs, entries });
  if (diskPath !== null) {
    writeDiskSnapshotCache(diskPath, entries, nowMs);
  }
  return matchSnapshotName(entries, leagueSlug, type);
}

function buildOverviewCodeUrl(
  baseUrl: string,
  candidateOverview: string,
  parsed: ParsedPoeNinjaCharacterUrl,
): string {
  const query = new URLSearchParams();
  query.set("overview", candidateOverview);
  query.set("type", parsed.type);
  query.set("account", parsed.account);
  query.set("name", parsed.characterName);
  if (parsed.timeMachine !== undefined) {
    query.set("timeMachine", parsed.timeMachine);
  }
  return `${baseUrl}/pob/raw/overview/code?${query.toString()}`;
}

/**
 * R-08-compliant direct API resolver for `poe.ninja/poe2` character URLs:
 * 1. Resolves league slug -> `snapshotName` via `/api/data/snapshot-versions` (with 15m TTL cache).
 * 2. Fetches raw PoB2 share code via `/pob/raw/overview/code` and validates `<PathOfBuilding2>`.
 */
export async function resolvePoeNinjaCharacterBuild(
  rawUrl: string,
  parsed: ParsedPoeNinjaCharacterUrl,
  options: ResolvePoeNinjaCharacterOptions = {},
): Promise<ResolvedPoeNinjaCharacterBuild> {
  const baseUrl = trimTrailingChars(options.poeNinjaBaseUrl ?? DEFAULT_POE_NINJA_BASE_URL, "/");
  const timeoutMs = options.timeoutMs ?? 15_000;
  const guardOptions: UrlGuardOptions = {
    allowLoopbackForTest: options.allowLoopbackForTest,
    resolveHost: options.resolveHost,
  };
  const client =
    options.client ??
    createNetHttpClient({
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
    });
  const useDiskCache =
    (!isLoopbackUrl(baseUrl) && !client.hasCustomTransport) || client.hasExplicitCacheDir;

  assertNotOffline(client, `${baseUrl}/pob/raw/overview/code`);

  const snapshotName = await resolveSnapshotName(
    baseUrl,
    parsed.leagueSlug,
    parsed.type,
    rawUrl,
    client,
    useDiskCache,
    guardOptions,
    timeoutMs,
  );

  const overviewCandidates: string[] = [];
  if (snapshotName !== null && snapshotName.length > 0) {
    overviewCandidates.push(snapshotName);
  }
  if (!overviewCandidates.some((cand) => cand.toLowerCase() === parsed.leagueSlug.toLowerCase())) {
    overviewCandidates.push(parsed.leagueSlug);
  }
  const primaryOverview = overviewCandidates[0] ?? parsed.leagueSlug;

  for (let i = 0; i < overviewCandidates.length; i += 1) {
    const candidate = overviewCandidates[i];
    if (candidate === undefined) {
      continue;
    }
    const codeUrl = buildOverviewCodeUrl(baseUrl, candidate, parsed);
    assertNotOffline(client, codeUrl);

    const resp = await fetchPublicHttps(client, codeUrl, {
      allowLoopbackForTest: options.allowLoopbackForTest,
      resolveHost: options.resolveHost,
      headers: CODE_FETCH_HEADERS,
      timeoutMs,
      maxBytes: MAX_SHARE_XML_BYTES,
    });

    if (isBlockedFetchResponse(resp)) {
      throw buildPoeNinjaBlockedError(rawUrl, resp, client);
    }

    if (resp.status === 404) {
      if (i + 1 < overviewCandidates.length) {
        continue;
      }
      throw buildPoeNinjaNotIndexedError(rawUrl, parsed, primaryOverview, client);
    }

    if (resp.status !== 200) {
      const safeUrl = echoUrl(client.redact(rawUrl));
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `[POE2-FETCH-HTTP-ERROR] poe.ninja PoB2 export for '${safeUrl}' returned HTTP ${resp.status}. ${COPY_POB_GUIDANCE}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: COPY_POB_GUIDANCE,
          details: { status: resp.status, url: safeUrl },
        },
      );
    }

    const rawBody = resp.body.toString("utf8");
    if (looksLikeHtmlChallengePage(rawBody)) {
      throw buildPoeNinjaBlockedError(rawUrl, resp, client);
    }

    const code = trimOuterChars(rawBody.trim(), '"').trim();
    const decoded = decodeBuildPayloadPure(code, "poe_ninja", rawUrl);
    const squireSignals = parseSquireSignalsFromXml(decoded.xml);
    const warnings =
      (squireSignals.hasAscendancyNode || squireSignals.hasSquireSkill) &&
      !squireSignals.hasSquireItemSet
        ? [
            "poe.ninja PoB2 export does not include Knight Squire's 6-slot equipment (character JSON is internal/Cloudflare-gated); import via PoB2 XML/pobb.in with a [Squire] ItemSet or d2core with squireGear.",
          ]
        : [];
    return {
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: "poe_ninja_url",
      sourceLabel: rawUrl,
      downloadUrl: codeUrl,
      warnings,
      stats: {},
      summary: {},
    };
  }

  throw buildPoeNinjaNotIndexedError(rawUrl, parsed, primaryOverview, client);
}
