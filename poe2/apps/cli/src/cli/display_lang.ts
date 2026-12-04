// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { currentLang } from "@pob4agents/updater";
import type { CliCommandContext } from "./types.js";

/** Resolve the effective display language from CLI context without throwing on corrupt config. */
export function resolveDisplayLang(
  ctx?: Pick<CliCommandContext, "runtimeDir" | "env"> | undefined,
): ReturnType<typeof currentLang> {
  try {
    return currentLang(ctx?.runtimeDir, ctx?.env);
  } catch {
    return "en";
  }
}

export function isZhDisplayLang(lang: string | undefined): boolean {
  return lang !== undefined && lang !== "en";
}

export function zhLocaleKeys(lang: string): readonly ["zhTw", "zhCn"] | readonly ["zhCn", "zhTw"] {
  return lang === "zh-TW" ? ["zhTw", "zhCn"] : ["zhCn", "zhTw"];
}

function readFirstNonBlank(
  obj: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = readStringOr(obj, key).trim();
    if (val.length > 0) {
      return val;
    }
  }
  return "";
}

/**
 * Select a localized display value from `obj`:
 * - When `lang !== "en"`, prefer the first non-blank string in `zhKeys`, falling back to `enKeys`.
 * - When `lang === "en"`, strictly read from `enKeys` so English output stays unchanged.
 */
export function pickLocalizedField(
  obj: Readonly<Record<string, unknown>>,
  zhKeys: readonly string[],
  enKeys: readonly string[],
  lang: string = resolveDisplayLang(),
  fallback = "",
): string {
  if (isZhDisplayLang(lang)) {
    const zh = readFirstNonBlank(obj, zhKeys);
    if (zh.length > 0) {
      return zh;
    }
  }
  const en = readFirstNonBlank(obj, enKeys);
  return en.length > 0 ? en : fallback;
}

/**
 * Select localized names for a parallel list (e.g. `notableNames` + `notableNamesZh`),
 * falling back element-by-element to English when a slot is blank or untranslated.
 */
export function pickLocalizedNameList(
  enList: readonly string[],
  zhList: readonly string[] | undefined,
  lang: string = resolveDisplayLang(),
): string[] {
  const cleanEn = enList.map((s) => s.trim());
  if (!isZhDisplayLang(lang) || zhList === undefined || zhList.length === 0) {
    return cleanEn.filter((s) => s.length > 0);
  }
  if (zhList.length === cleanEn.length) {
    const out: string[] = [];
    for (let i = 0; i < cleanEn.length; i += 1) {
      const zh = (zhList[i] ?? "").trim();
      const en = cleanEn[i] ?? "";
      const chosen = zh.length > 0 ? zh : en;
      if (chosen.length > 0) {
        out.push(chosen);
      }
    }
    return out;
  }
  const cleanZh = zhList.map((s) => s.trim()).filter((s) => s.length > 0);
  return cleanZh.length > 0 ? cleanZh : cleanEn.filter((s) => s.length > 0);
}
