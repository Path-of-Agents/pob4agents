// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr, resolveLocalizedPoe2ClassName } from "@pob4agents/core";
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

export function resolveClassDisplayLocale(lang: string | undefined): "cn" | "tw" | null {
  if (!isZhDisplayLang(lang)) {
    return null;
  }
  const low = (lang ?? "").trim().toLowerCase();
  return low.includes("tw") || low.includes("hk") || low.includes("cht") ? "tw" : "cn";
}

/**
 * Resolve a localized class/ascendancy display value from `obj`, falling back to L0
 * 1.0 tri-realm dictionary when `*Zh` is blank, equals the raw English name, or carries
 * Simplified Chinese under `zh-TW`. Returns strict English when `lang === "en"`.
 */
export function pickLocalizedClassField(
  obj: Readonly<Record<string, unknown>>,
  zhKey: string,
  enKey: string,
  lang = "en",
  fallback = "",
): string {
  const en = readStringOr(obj, enKey).trim();
  const locale = resolveClassDisplayLocale(lang);
  if (locale !== null) {
    const resolved = resolveLocalizedPoe2ClassName(en, readStringOr(obj, zhKey), locale);
    if (resolved !== undefined && resolved.length > 0) {
      return resolved;
    }
    const rawZh = readStringOr(obj, zhKey).trim();
    if (rawZh.length > 0 && rawZh.toLowerCase() !== "none") {
      return rawZh;
    }
  }
  return en.length > 0 ? en : fallback;
}

/**
 * Return a shallow copy of `obj` with `classNameZh` / `ascendClassNameZh` resolved for
 * `lang` (`zh-CN` / `zh-TW`), leaving English mode unchanged.
 */
export function normalizeLocalizedBuildClassFields(
  obj: Readonly<Record<string, unknown>>,
  lang: string | undefined,
): Record<string, unknown> {
  const locale = resolveClassDisplayLocale(lang);
  if (locale === null) {
    return { ...obj };
  }
  const clsZh = resolveLocalizedPoe2ClassName(
    readStringOr(obj, "className"),
    readStringOr(obj, "classNameZh"),
    locale,
  );
  const ascZh = resolveLocalizedPoe2ClassName(
    readStringOr(obj, "ascendClassName"),
    readStringOr(obj, "ascendClassNameZh"),
    locale,
  );
  return {
    ...obj,
    ...(clsZh !== undefined ? { classNameZh: clsZh } : {}),
    ...(ascZh !== undefined ? { ascendClassNameZh: ascZh } : {}),
  };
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
  lang = "en",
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
  lang = "en",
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
