// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, echoArg, ownValue } from "@pob4agents/core";
import { atomicWriteJson, ensureWritableDir, readJsonRecord } from "@pob4agents/platform";
import { resolveRuntimeDir } from "./constants.js";

export const SUPPORTED_LANGS = ["zh-CN", "zh-TW", "en"] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];
export const DEFAULT_LANG: SupportedLang = "zh-CN";

const LANG_ALIASES: Readonly<Record<string, SupportedLang>> = {
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  zh_cn: "zh-CN",
  "zh-rcn": "zh-CN",
  zh_rcn: "zh-CN",
  cn: "zh-CN",
  chs: "zh-CN",
  simplified: "zh-CN",
  "zh-tw": "zh-TW",
  zh_tw: "zh-TW",
  "zh-rtw": "zh-TW",
  zh_rtw: "zh-TW",
  "zh-hk": "zh-TW",
  zh_hk: "zh-TW",
  tw: "zh-TW",
  cht: "zh-TW",
  traditional: "zh-TW",
  en: "en",
  "en-us": "en",
  en_us: "en",
  "en-gb": "en",
  en_gb: "en",
  english: "en",
};

const DATA_SUBDIRS: Readonly<Record<SupportedLang, string | null>> = {
  "zh-CN": "zh-rCN",
  "zh-TW": "zh-rTW",
  en: null,
};

export interface ActiveLangResult {
  readonly lang: SupportedLang;
  readonly source: "env" | "config" | "default";
}

export interface SetLangResult {
  readonly lang: SupportedLang;
  readonly configPath: string;
}

export function normalizeLang(val: string | null | undefined): SupportedLang {
  if (val === null || val === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported language '${String(val)}'; valid choices: ${SUPPORTED_LANGS.join(", ")}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const cleaned = val.trim().toLowerCase();
  const mapped = ownValue(LANG_ALIASES, cleaned);
  if (mapped === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported language '${echoArg(val)}'; valid choices: ${SUPPORTED_LANGS.join(", ")}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return mapped;
}

export function langToDataSubdir(lang: string): string | null {
  return DATA_SUBDIRS[normalizeLang(lang)];
}

export function invalidEnvLang(env: Readonly<NodeJS.ProcessEnv> = process.env): string | null {
  const envVal = (env.POB2_LANG ?? "").trim();
  if (envVal.length === 0) {
    return null;
  }
  try {
    normalizeLang(envVal);
    return null;
  } catch {
    return envVal;
  }
}

export function getActiveLang(
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): ActiveLangResult {
  const envVal = (env.POB2_LANG ?? "").trim();
  if (envVal.length > 0) {
    try {
      return { lang: normalizeLang(envVal), source: "env" };
    } catch {
      // Ignore invalid env value and fall through to persisted config or default.
    }
  }

  const cfgPath = path.join(resolveRuntimeDir(runtimeDir, { env }), "config.json");
  if (fs.existsSync(cfgPath)) {
    const raw = readJsonRecord(cfgPath);
    if (raw !== null && typeof raw.lang === "string") {
      try {
        return { lang: normalizeLang(raw.lang), source: "config" };
      } catch {
        // Ignore invalid persisted language value.
      }
    }
  }
  return { lang: DEFAULT_LANG, source: "default" };
}

export function currentLang(
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): SupportedLang {
  return getActiveLang(runtimeDir, env).lang;
}

export function setActiveLang(
  lang: string,
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): SetLangResult {
  const norm = normalizeLang(lang);
  const rtDir = ensureWritableDir(resolveRuntimeDir(runtimeDir, { env }));
  const cfgPath = path.join(rtDir, "config.json");
  const existing = readJsonRecord(cfgPath) ?? {};
  const payload: Record<string, unknown> = { ...existing, lang: norm };
  atomicWriteJson(cfgPath, payload);
  return { lang: norm, configPath: cfgPath };
}
