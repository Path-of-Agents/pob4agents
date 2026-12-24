// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type BetterDirection,
  type CdnCxSnapshot,
  CdnCxSnapshotSchema,
  Ee2ItemLineSchema,
  Ee2StatLineSchema,
} from "../common/schemas.js";
import { isDntItem, MAX_PAYLOAD_BYTES, parseJsonSafely } from "../guards.js";
import { parseWithSchema } from "../schemas.js";
import { type FetchJsonResult, fetchJson } from "../trade2/snapshot.js";

export const CDN_CX_BASE_URL = "https://web.poecdn.com/api/currency-exchange/poe2";
export const EE2_RAW_BASE_URL = "https://raw.githubusercontent.com/Kvan7/Exiled-Exchange-2";
export const DEFAULT_EE2_REF = "dev";
export const REPOE2_BASE_URL = "https://repoe-fork.github.io/poe2";

/**
 * Built-in offline fallback map of known PoE2 reverse/neutral `better` directions
 * (used when `--offline` is enabled or no local EE2 fixture is provided).
 */
export const OFFLINE_BETTER_DIRECTIONS_FALLBACK: Readonly<Record<string, BetterDirection>> = {
  "explicit.stat_2065500219": 1, // Monsters have #% increased Effectiveness
  "explicit.stat_4181072906": -1, // Players have #% less Recovery Rate of Life and Energy Shield
  "explicit.stat_1898978455": -1, // Monster Damage Penetrates #% Elemental Resistances
};

export interface ProbeCdnCxOptions {
  readonly nowMs?: number;
  readonly maxFallbackHours?: number;
  readonly baseUrl?: string;
  readonly offline?: boolean;
  readonly fixturePath?: string;
  readonly fetcher?: (url: string) => Promise<FetchJsonResult>;
}

export interface ProbeCdnCxResult {
  readonly ok: boolean;
  readonly source: "live_cdn" | "offline_fixture" | "offline_skipped" | "failed";
  readonly hourTs: number;
  readonly attempts: number;
  readonly marketCount: number;
  readonly snapshot: CdnCxSnapshot | null;
  readonly error: string | null;
}

export function floorToUtcHourSeconds(nowMs: number): number {
  return Math.floor(nowMs / 3_600_000) * 3_600;
}

/**
 * Probes GGG zero-auth CDN Currency Exchange endpoint (`web.poecdn.com/api/currency-exchange/poe2/{hour_ts}`).
 * Automatically falls back to `hour_ts - 3600` on HTTP 404 (unsealed current UTC hour).
 */
export async function probeCdnCx(options: ProbeCdnCxOptions = {}): Promise<ProbeCdnCxResult> {
  const initialHourTs = floorToUtcHourSeconds(options.nowMs ?? Date.now());

  if (options.fixturePath !== undefined && fs.existsSync(options.fixturePath)) {
    const raw = parseJsonSafely(
      fs.readFileSync(options.fixturePath, "utf8"),
      options.fixturePath,
      MAX_PAYLOAD_BYTES,
    );
    const snapshot = parseWithSchema(CdnCxSnapshotSchema, raw, options.fixturePath);
    return {
      ok: true,
      source: "offline_fixture",
      hourTs: initialHourTs,
      attempts: 0,
      marketCount: snapshot.markets.length,
      snapshot,
      error: null,
    };
  }

  if (options.offline === true && options.fetcher === undefined) {
    return {
      ok: true,
      source: "offline_skipped",
      hourTs: initialHourTs,
      attempts: 0,
      marketCount: 0,
      snapshot: null,
      error: null,
    };
  }

  const fetcher = options.fetcher ?? fetchJson;
  const baseUrl = (options.baseUrl ?? CDN_CX_BASE_URL).replace(/\/$/, "");
  const maxBack = Math.max(0, options.maxFallbackHours ?? 3);

  let lastError: string | null = null;
  let attempts = 0;

  for (let back = 0; back <= maxBack; back += 1) {
    const hourTs = initialHourTs - back * 3_600;
    attempts += 1;
    const res = await fetcher(`${baseUrl}/${hourTs}`);
    if (res.status === 404) {
      lastError = `HTTP 404 at hour_ts=${hourTs}`;
      continue;
    }
    if (!res.ok || res.data === null) {
      lastError = res.error ?? `HTTP ${res.status} at hour_ts=${hourTs}`;
      continue;
    }
    const snapshot = parseWithSchema(CdnCxSnapshotSchema, res.data, `cx_probe:${hourTs}`);
    return {
      ok: true,
      source: "live_cdn",
      hourTs,
      attempts,
      marketCount: snapshot.markets.length,
      snapshot,
      error: null,
    };
  }

  return {
    ok: false,
    source: "failed",
    hourTs: initialHourTs,
    attempts,
    marketCount: 0,
    snapshot: null,
    error: lastError ?? "CDN CX probe exhausted fallback hours",
  };
}

export interface Ee2BetterDirectionsResult {
  readonly source: "ee2_live" | "ee2_fixture" | "offline_fallback";
  readonly ref: string;
  readonly betterByStatId: Readonly<Record<string, BetterDirection>>;
  readonly twStatsByStatId: Readonly<Record<string, readonly string[]>>;
  readonly liveItemNames: ReadonlySet<string>;
  readonly dntItemsDropped: number;
  readonly repoe2Checked: boolean;
}

export function parseEe2StatsNdjson(
  ndjsonText: string,
  label = "ee2/stats.ndjson",
): {
  readonly betterByStatId: Record<string, BetterDirection>;
  readonly textsByStatId: Record<string, string[]>;
} {
  const betterByStatId: Record<string, BetterDirection> = {};
  const textsByStatId: Record<string, string[]> = {};
  const lines = ndjsonText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? "";
    if (line.length === 0) {
      continue;
    }
    const raw = parseJsonSafely(line, `${label}:${i + 1}`);
    const parsed = parseWithSchema(Ee2StatLineSchema, raw, `${label}:${i + 1}`);
    const idGroups = parsed.trade?.ids;
    if (idGroups === undefined) {
      continue;
    }
    const matcherTexts = (parsed.matchers ?? [])
      .map((m) => m.string?.trim() ?? "")
      .filter((s) => s.length > 0);
    const fallbackText = parsed.ref?.trim() ?? "";
    const texts =
      matcherTexts.length > 0 ? matcherTexts : fallbackText.length > 0 ? [fallbackText] : [];

    for (const ids of Object.values(idGroups)) {
      for (const statId of ids) {
        if (parsed.better !== undefined) {
          betterByStatId[statId] = parsed.better;
        }
        if (texts.length > 0) {
          const existing = textsByStatId[statId] ?? [];
          for (const t of texts) {
            if (!existing.includes(t)) {
              existing.push(t);
            }
          }
          textsByStatId[statId] = existing;
        }
      }
    }
  }

  return { betterByStatId, textsByStatId };
}

export function parseEe2ItemsNdjson(
  ndjsonText: string,
  label = "ee2/items.ndjson",
): { readonly liveItemNames: Set<string>; readonly dntItemsDropped: number } {
  const liveItemNames = new Set<string>();
  let dntItemsDropped = 0;
  const lines = ndjsonText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? "";
    if (line.length === 0) {
      continue;
    }
    const raw = parseJsonSafely(line, `${label}:${i + 1}`);
    const parsed = parseWithSchema(Ee2ItemLineSchema, raw, `${label}:${i + 1}`);
    if (isDntItem({ name: parsed.name, release_state: parsed.release_state })) {
      dntItemsDropped += 1;
      continue;
    }
    liveItemNames.add(parsed.refName ?? parsed.name);
  }

  return { liveItemNames, dntItemsDropped };
}

export interface FetchEe2BetterOptions {
  readonly offline?: boolean;
  readonly ee2Ref?: string;
  readonly fixtureDir?: string;
  readonly textFetcher?: (url: string) => Promise<{ readonly ok: boolean; readonly text: string }>;
  readonly checkRepoe2?: boolean;
}

async function defaultTextFetcher(
  url: string,
): Promise<{ readonly ok: boolean; readonly text: string }> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "User-Agent": "pob4agents-data-pipeline/0.1" },
    });
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_PAYLOAD_BYTES) {
      return { ok: false, text: "" };
    }
    return { ok: res.ok, text };
  } catch {
    return { ok: false, text: "" };
  }
}

/**
 * Fetches EE2 `dev` branch `better` roll directions (plus optional `cmn-Hant` texts & `items.ndjson`
 * live whitelist), with clean offline fixture fallback and optional RePoE2 cross-check signal.
 */
export async function fetchEe2BetterDirections(
  options: FetchEe2BetterOptions = {},
): Promise<Ee2BetterDirectionsResult> {
  const ref = options.ee2Ref ?? DEFAULT_EE2_REF;

  if (options.fixtureDir !== undefined && fs.existsSync(options.fixtureDir)) {
    const absDir = path.resolve(options.fixtureDir);
    const enStatsPath = path.join(absDir, "en_stats.ndjson");
    const enStatsAlt = path.join(absDir, "en", "stats.ndjson");
    const statsFile = fs.existsSync(enStatsPath)
      ? enStatsPath
      : fs.existsSync(enStatsAlt)
        ? enStatsAlt
        : null;

    const twStatsPath = path.join(absDir, "tw_stats.ndjson");
    const twStatsAlt = path.join(absDir, "cmn-Hant", "stats.ndjson");
    const twFile = fs.existsSync(twStatsPath)
      ? twStatsPath
      : fs.existsSync(twStatsAlt)
        ? twStatsAlt
        : null;

    const itemsPath = path.join(absDir, "en_items.ndjson");
    const itemsAlt = path.join(absDir, "en", "items.ndjson");
    const itemsFile = fs.existsSync(itemsPath)
      ? itemsPath
      : fs.existsSync(itemsAlt)
        ? itemsAlt
        : null;

    const enParsed =
      statsFile !== null
        ? parseEe2StatsNdjson(fs.readFileSync(statsFile, "utf8"), statsFile)
        : { betterByStatId: { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK }, textsByStatId: {} };
    const twParsed =
      twFile !== null
        ? parseEe2StatsNdjson(fs.readFileSync(twFile, "utf8"), twFile)
        : { betterByStatId: {}, textsByStatId: {} };
    const itemsParsed =
      itemsFile !== null
        ? parseEe2ItemsNdjson(fs.readFileSync(itemsFile, "utf8"), itemsFile)
        : { liveItemNames: new Set<string>(), dntItemsDropped: 0 };

    return {
      source: "ee2_fixture",
      ref,
      betterByStatId: { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK, ...enParsed.betterByStatId },
      twStatsByStatId: twParsed.textsByStatId,
      liveItemNames: itemsParsed.liveItemNames,
      dntItemsDropped: itemsParsed.dntItemsDropped,
      repoe2Checked: false,
    };
  }

  if (options.offline === true && options.textFetcher === undefined) {
    return {
      source: "offline_fallback",
      ref,
      betterByStatId: { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK },
      twStatsByStatId: {},
      liveItemNames: new Set<string>(),
      dntItemsDropped: 0,
      repoe2Checked: false,
    };
  }

  const fetcher = options.textFetcher ?? defaultTextFetcher;
  const enStatsUrl = `${EE2_RAW_BASE_URL}/${ref}/renderer/public/data/en/stats.ndjson`;
  const twStatsUrl = `${EE2_RAW_BASE_URL}/${ref}/renderer/public/data/cmn-Hant/stats.ndjson`;
  const enItemsUrl = `${EE2_RAW_BASE_URL}/${ref}/renderer/public/data/en/items.ndjson`;

  const [enRes, twRes, itemsRes] = await Promise.all([
    fetcher(enStatsUrl),
    fetcher(twStatsUrl),
    fetcher(enItemsUrl),
  ]);

  let repoe2Checked = false;
  if (options.checkRepoe2 === true) {
    const repoeRes = await fetcher(`${REPOE2_BASE_URL}/base_items.min.json`);
    repoe2Checked = repoeRes.ok && repoeRes.text.length > 0;
  }

  if (!enRes.ok) {
    return {
      source: "offline_fallback",
      ref,
      betterByStatId: { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK },
      twStatsByStatId: {},
      liveItemNames: new Set<string>(),
      dntItemsDropped: 0,
      repoe2Checked,
    };
  }

  const enParsed = parseEe2StatsNdjson(enRes.text, enStatsUrl);
  const twParsed = twRes.ok
    ? parseEe2StatsNdjson(twRes.text, twStatsUrl)
    : { betterByStatId: {}, textsByStatId: {} };
  const itemsParsed = itemsRes.ok
    ? parseEe2ItemsNdjson(itemsRes.text, enItemsUrl)
    : { liveItemNames: new Set<string>(), dntItemsDropped: 0 };

  return {
    source: "ee2_live",
    ref,
    betterByStatId: { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK, ...enParsed.betterByStatId },
    twStatsByStatId: twParsed.textsByStatId,
    liveItemNames: itemsParsed.liveItemNames,
    dntItemsDropped: itemsParsed.dntItemsDropped,
    repoe2Checked,
  };
}

/** Loads offline Exiled-Exchange-2 stat direction & zh-TW maps when `ee2Dir` is provided. */
export function loadOfflineEe2Data(ee2Dir: string | undefined): {
  readonly betterByStatId: Record<string, -1 | 0 | 1>;
  readonly twStatsByStatId: Record<string, string[]>;
} {
  const betterByStatId: Record<string, -1 | 0 | 1> = { ...OFFLINE_BETTER_DIRECTIONS_FALLBACK };
  const twStatsByStatId: Record<string, string[]> = {};
  if (ee2Dir === undefined || !fs.existsSync(ee2Dir)) {
    return { betterByStatId, twStatsByStatId };
  }
  const absDir = path.resolve(ee2Dir);
  const enPath = fs.existsSync(path.join(absDir, "en_stats.ndjson"))
    ? path.join(absDir, "en_stats.ndjson")
    : path.join(absDir, "en", "stats.ndjson");
  if (fs.existsSync(enPath)) {
    const parsed = parseEe2StatsNdjson(fs.readFileSync(enPath, "utf8"), enPath);
    Object.assign(betterByStatId, parsed.betterByStatId);
  }
  const twPath = fs.existsSync(path.join(absDir, "tw_stats.ndjson"))
    ? path.join(absDir, "tw_stats.ndjson")
    : path.join(absDir, "cmn-Hant", "stats.ndjson");
  if (fs.existsSync(twPath)) {
    const parsed = parseEe2StatsNdjson(fs.readFileSync(twPath, "utf8"), twPath);
    Object.assign(twStatsByStatId, parsed.textsByStatId);
  }
  return { betterByStatId, twStatsByStatId };
}
