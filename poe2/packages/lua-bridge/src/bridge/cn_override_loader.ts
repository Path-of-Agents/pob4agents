// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isRecord } from "@pob4agents/core";
import {
  compileOfficialCnOverrideTable,
  type OfficialCnOverrideBundle,
} from "@pob4agents/game-data";
import { locatePoe2Assets } from "../asset_locator.js";

const MAX_CACHE_ENTRIES = 8;
const BUNDLE_CACHE = new Map<string, OfficialCnOverrideBundle>();

export interface LoadCnOverrideOptions {
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

function readOptionalGzJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
    return raw;
  } catch {
    return undefined;
  }
}

function readOptionalHanFoldEntries(
  filePath: string,
): Readonly<Record<string, string>> | undefined {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) {
      return undefined;
    }
    const out: Record<string, string> = Object.assign(Object.create(null), {});
    for (const [k, v] of Object.entries(parsed.entries)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

function resolveAssetsDataDir(options: LoadCnOverrideOptions): string | null {
  const explicitDataDir = options.dataDir?.trim();
  if (explicitDataDir) {
    return path.resolve(explicitDataDir);
  }
  try {
    return locatePoe2Assets({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env: options.env,
    }).dataDir;
  } catch {
    return null;
  }
}

/**
 * Compile and cache the single-source official PoE2 1.0 zh-CN override bundle directly from the
 * four shipped SSOT `.json.gz` goldmines in `assets/data/`. Returns `null` if no goldmines are
 * available in the resolved asset directory.
 */
export function loadOfficialCnOverrideBundle(
  options: LoadCnOverrideOptions = {},
): OfficialCnOverrideBundle | null {
  const dataDir = resolveAssetsDataDir(options);
  if (dataDir === null) {
    return null;
  }
  const cached = BUNDLE_CACHE.get(dataDir);
  if (cached !== undefined) {
    return cached;
  }

  const wegameRunesGemsRaw = readOptionalGzJson(path.join(dataDir, "wegame_runes_gems.json.gz"));
  const runeInstillRaw = readOptionalGzJson(path.join(dataDir, "rune_instill_catalog.json.gz"));
  const wegameCnStatPatchRaw = readOptionalGzJson(
    path.join(dataDir, "wegame_cn_stat_patch.json.gz"),
  );
  const poe2dbReferenceRaw = readOptionalGzJson(path.join(dataDir, "poe2db_reference.json.gz"));

  if (
    wegameRunesGemsRaw === undefined &&
    runeInstillRaw === undefined &&
    wegameCnStatPatchRaw === undefined &&
    poe2dbReferenceRaw === undefined
  ) {
    return null;
  }

  const hanFoldEntries = readOptionalHanFoldEntries(path.join(dataDir, "han_fold.json"));
  const bundle = compileOfficialCnOverrideTable({
    wegameRunesGemsRaw,
    runeInstillRaw,
    wegameCnStatPatchRaw,
    poe2dbReferenceRaw,
    hanFoldEntries,
  });

  if (BUNDLE_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = BUNDLE_CACHE.keys().next().value;
    if (oldest !== undefined) {
      BUNDLE_CACHE.delete(oldest);
    }
  }
  BUNDLE_CACHE.set(dataDir, bundle);
  return bundle;
}

export function loadOfficialCnOverrideRpcParams(
  options: LoadCnOverrideOptions = {},
): Readonly<Record<string, unknown>> | null {
  const bundle = loadOfficialCnOverrideBundle(options);
  if (bundle === null) {
    return null;
  }
  const { payload } = bundle;
  return {
    gems: payload.gems,
    gemIds: payload.gemIds,
    passives: payload.passives,
    items: payload.items,
    uniques: payload.uniques,
    merged: payload.merged,
  };
}

export function buildPostProbeStartupCalls(options: {
  readonly cnOverrideCap: boolean;
  readonly localeSwitchCap: boolean;
  readonly locale: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): Array<{ readonly method: string; readonly params: Readonly<Record<string, unknown>> }> {
  const calls: Array<{
    readonly method: string;
    readonly params: Readonly<Record<string, unknown>>;
  }> = [];
  if (options.cnOverrideCap) {
    const params = loadOfficialCnOverrideRpcParams({
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env: options.env,
    });
    if (params !== null) {
      calls.push({ method: "set_cn_override", params });
    }
  }
  if (options.locale && options.localeSwitchCap) {
    calls.push({ method: "set_locale", params: { lang: options.locale } });
  }
  return calls;
}

export function clearOfficialCnOverrideCache(): void {
  BUNDLE_CACHE.clear();
}
