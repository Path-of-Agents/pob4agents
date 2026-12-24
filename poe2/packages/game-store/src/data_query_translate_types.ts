// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, isPrototypePollutionKey } from "@pob4agents/core";

export const TRANSLATE_ENTITY_DOMAINS = [
  "gem",
  "unique",
  "base",
  "passive",
  "currency",
  "omen",
  "rune",
  "keyword",
  "affinity",
] as const;

export const ALL_TRANSLATE_DOMAINS = [...TRANSLATE_ENTITY_DOMAINS, "stat"] as const;

export type TranslateEntityDomain = (typeof TRANSLATE_ENTITY_DOMAINS)[number];
export type TranslateDomain = (typeof ALL_TRANSLATE_DOMAINS)[number];

const VALID_TRANSLATE_DOMAIN_SET: ReadonlySet<string> = new Set(ALL_TRANSLATE_DOMAINS);

const DOMAIN_PRIORITY: Readonly<Record<TranslateDomain, number>> = {
  gem: 1,
  unique: 2,
  passive: 3,
  base: 4,
  omen: 5,
  currency: 6,
  rune: 7,
  affinity: 8,
  keyword: 9,
  stat: 10,
};

export interface TranslateCatalogEntry {
  readonly domain: TranslateDomain;
  readonly id: string;
  readonly disambiguation: string;
  readonly kind?: string | undefined;
  readonly en: string;
  readonly cn: string | null;
  readonly tw: string | null;
  readonly obtainable: boolean;
  readonly obtainabilityLabel?: string | undefined;
  readonly unobtainableNote?: string | undefined;
  readonly officialAliases: readonly string[];
  /** Search-only aliases (community/legacy/full-title/secondary zh) — NEVER exported as officialAliases. */
  readonly searchAliases?: readonly string[] | undefined;
  /** Search-only structured fields (e.g. affinity statId & grantText*) — NEVER exported as officialAliases. */
  readonly searchFields?: readonly string[] | undefined;
  readonly extra?: Readonly<Record<string, unknown>> | undefined;
}

export interface TranslateExportOtherDomain {
  readonly domain: TranslateDomain;
  readonly id: string;
  readonly cn: string | null;
  readonly tw: string | null;
  readonly obtainable: boolean;
}

export interface TranslateExportEntry {
  readonly en: string;
  readonly cn: string | null;
  readonly tw: string | null;
  readonly domain: TranslateDomain;
  readonly obtainable: boolean;
  readonly officialAliases: readonly string[];
  readonly otherDomains?: readonly TranslateExportOtherDomain[] | undefined;
}

export interface TranslateExportResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: "translate";
  readonly mode: "export";
  readonly schemaVersion: 1;
  readonly domains: readonly TranslateDomain[];
  readonly includeUnobtainable: boolean;
  readonly includeStats: boolean;
  readonly count: number;
  readonly entries: Readonly<Record<string, TranslateExportEntry>>;
}

export interface TranslateExportOptions {
  readonly domains?: readonly TranslateDomain[] | undefined;
  readonly includeStats?: boolean | undefined;
  readonly includeUnobtainable?: boolean | undefined;
}

export interface BuiltTranslateCatalog {
  readonly entities: readonly TranslateCatalogEntry[];
  readonly stats: readonly TranslateCatalogEntry[];
}

export function parseTranslateDomains(
  raw: string | readonly string[] | undefined,
): readonly TranslateDomain[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const chunks = Array.isArray(raw) ? raw : [raw];
  const out: TranslateDomain[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    for (const part of chunk.split(",")) {
      const clean = part.trim().toLowerCase();
      if (clean.length === 0) continue;
      if (!VALID_TRANSLATE_DOMAIN_SET.has(clean)) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unknown translate domain '${echoArg(clean)}'. Expected one of: ${ALL_TRANSLATE_DOMAINS.join(", ")}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        const matched = ALL_TRANSLATE_DOMAINS.find((d) => d === clean);
        if (matched !== undefined) {
          out.push(matched);
        }
      }
    }
  }
  if (out.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--domain' requires a non-empty domain (${ALL_TRANSLATE_DOMAINS.join(", ")}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return out;
}

export function assembleTranslateExport(
  catalog: BuiltTranslateCatalog,
  options: TranslateExportOptions = {},
): TranslateExportResult {
  const explicitDomains = options.domains;
  const includeStats =
    options.includeStats === true || (explicitDomains?.includes("stat") ?? false);
  const includeUnobtainable = options.includeUnobtainable === true;
  const effectiveDomains: TranslateDomain[] =
    explicitDomains !== undefined && explicitDomains.length > 0
      ? [...explicitDomains]
      : [...TRANSLATE_ENTITY_DOMAINS];
  if (includeStats && !effectiveDomains.includes("stat")) {
    effectiveDomains.push("stat");
  }
  const domainSet = new Set<TranslateDomain>(effectiveDomains);

  const pool: TranslateCatalogEntry[] = [];
  for (const e of catalog.entities) {
    if (!domainSet.has(e.domain)) continue;
    if (!includeUnobtainable && !e.obtainable) continue;
    pool.push(e);
  }
  if (domainSet.has("stat")) {
    for (const s of catalog.stats) {
      pool.push(s);
    }
  }

  const grouped = new Map<string, TranslateCatalogEntry[]>();
  for (const entry of pool) {
    if (isPrototypePollutionKey(entry.en)) continue;
    const list = grouped.get(entry.en);
    if (list === undefined) grouped.set(entry.en, [entry]);
    else list.push(entry);
  }

  const entriesObj: Record<string, TranslateExportEntry> = Object.assign(Object.create(null), {});
  const sortedKeys = [...grouped.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const enKey of sortedKeys) {
    const list = grouped.get(enKey);
    if (list === undefined || list.length === 0) continue;
    list.sort(
      (a, b) =>
        DOMAIN_PRIORITY[a.domain] - DOMAIN_PRIORITY[b.domain] ||
        Number(b.obtainable) - Number(a.obtainable) ||
        a.id.localeCompare(b.id),
    );
    const primary = list[0];
    if (primary === undefined) continue;
    const mergedAliases = new Set<string>(primary.officialAliases);
    const otherDomains: TranslateExportOtherDomain[] = [];
    for (let i = 1; i < list.length; i += 1) {
      const other = list[i];
      if (other === undefined) continue;
      for (const a of other.officialAliases) mergedAliases.add(a);
      if (!otherDomains.some((od) => od.domain === other.domain && od.id === other.id)) {
        otherDomains.push({
          domain: other.domain,
          id: other.id,
          cn: other.cn,
          tw: other.tw,
          obtainable: other.obtainable,
        });
      }
    }
    entriesObj[enKey] = {
      en: primary.en,
      cn: primary.cn,
      tw: primary.tw,
      domain: primary.domain,
      obtainable: primary.obtainable,
      officialAliases: [...mergedAliases].sort(),
      ...(otherDomains.length > 0 ? { otherDomains } : {}),
    };
  }

  return {
    ok: true,
    game: "poe2",
    kind: "translate",
    mode: "export",
    schemaVersion: 1,
    domains: effectiveDomains,
    includeUnobtainable,
    includeStats,
    count: sortedKeys.length,
    entries: entriesObj,
  };
}
