// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isRecord, readOptionalBoolean, readOptionalString } from "@pob4agents/core";
import {
  compileOfficialCnOverrideTable,
  type OfficialCnOverrideBundle,
  type OfficialCnOverridePayload,
  resolvePoe2ClassLocale,
} from "@pob4agents/game-data";
import { locatePoe2Assets } from "../asset_locator.js";
import { type EngineCaps, parseEngineCaps } from "./caps.js";
import type { EngineCall } from "./methods.js";
import { type BatchCallItem, toBridgeAppError } from "./protocol.js";

const MAX_CACHE_ENTRIES = 8;
const BUNDLE_CACHE = new Map<string, OfficialCnOverrideBundle>();

export interface LoadCnOverrideOptions {
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export type SetCnOverrideCall = Extract<EngineCall, { readonly method: "set_cn_override" }>;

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

export function loadOfficialCnOverridePayload(
  options: LoadCnOverrideOptions = {},
): OfficialCnOverridePayload | null {
  return loadOfficialCnOverrideBundle(options)?.payload ?? null;
}

export function isCnOverrideTargetLocale(
  requestedLang: string | undefined,
  engineReportedLang?: string | undefined,
): boolean {
  const effective = requestedLang?.trim() || engineReportedLang?.trim() || "zh-CN";
  return resolvePoe2ClassLocale(effective) === "cn";
}

export function buildCnOverrideCallIfNeeded(options: {
  readonly cnOverrideCap: boolean;
  readonly alreadyInjected: boolean;
  readonly requestedLang: string | undefined;
  readonly engineReportedLang?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): SetCnOverrideCall | null {
  if (!options.cnOverrideCap || options.alreadyInjected) {
    return null;
  }
  if (!isCnOverrideTargetLocale(options.requestedLang, options.engineReportedLang)) {
    return null;
  }
  const payload = loadOfficialCnOverridePayload({
    assetsDir: options.assetsDir,
    execPath: options.execPath,
    env: options.env,
  });
  return payload !== null ? { method: "set_cn_override", params: payload } : null;
}

export interface StartupProbeResult {
  readonly caps?: EngineCaps | undefined;
  readonly pobVersion?: string | undefined;
  readonly translateEnabled?: boolean | undefined;
  readonly locale?: string | undefined;
  readonly cnOverrideInjected: boolean;
}

export async function runStartupVersionAndLocaleProbe(input: {
  readonly skipVersionProbe: boolean;
  readonly initialCaps: EngineCaps;
  readonly initialLocale: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly isAlive: () => boolean;
  readonly isClosing: () => boolean;
  readonly sendBatch: (
    calls: readonly BatchCallItem[],
    timeoutMs: number,
  ) => Promise<Array<Record<string, unknown>>>;
  readonly terminateChild: (error: ReturnType<typeof toBridgeAppError>) => void;
}): Promise<StartupProbeResult> {
  let caps = input.initialCaps;
  let pobVersion: string | undefined;
  let translateEnabled: boolean | undefined;
  let locale = input.initialLocale;
  let verLang: string | undefined;

  if (!input.skipVersionProbe) {
    try {
      const verRes = await input.sendBatch([{ method: "version", params: {} }], 10_000);
      const ver = verRes[0];
      if (ver !== undefined) {
        if (isRecord(ver.caps)) caps = parseEngineCaps(ver.caps);
        pobVersion = readOptionalString(ver, "pobVersion");
        translateEnabled = readOptionalBoolean(ver, "translate");
        verLang = readOptionalString(ver, "lang");
        if (locale === undefined && verLang) locale = verLang;
      }
    } catch (error) {
      if (input.isClosing() || !input.isAlive()) throw toBridgeAppError(error);
    }
  }

  let cnOverrideInjected = false;
  const cnCall = buildCnOverrideCallIfNeeded({
    cnOverrideCap: caps.cnOverride === true,
    alreadyInjected: false,
    requestedLang: locale,
    engineReportedLang: verLang,
    assetsDir: input.assetsDir,
    execPath: input.execPath,
    env: input.env,
  });
  if (cnCall !== null) {
    try {
      await input.sendBatch([cnCall], 10_000);
      cnOverrideInjected = true;
    } catch (error) {
      const appErr = toBridgeAppError(error);
      input.terminateChild(appErr);
      throw appErr;
    }
  }

  if (locale && caps.localeSwitch === true) {
    try {
      await input.sendBatch([{ method: "set_locale", params: { lang: locale } }], 5_000);
    } catch (error) {
      if (input.isClosing() || !input.isAlive()) throw toBridgeAppError(error);
    }
  }

  return { caps, pobVersion, translateEnabled, locale, cnOverrideInjected };
}

export function clearOfficialCnOverrideCache(): void {
  BUNDLE_CACHE.clear();
}
