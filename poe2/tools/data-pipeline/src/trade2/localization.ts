// SPDX-License-Identifier: GPL-3.0-only

import type { PobToolsZhPack } from "../common/pobtools_zh.js";
import {
  type BetterDirection,
  type RealmTranslationStatus,
  type StatI18nEntry,
  type StatI18nTier,
  type Trade2StatI18nDoc,
  Trade2StatI18nDocSchema,
} from "../common/schemas.js";
import { buildZhToBaseOverlay, TRI_REALM_TABLET_RELIC_DICT } from "../common/tablet_relic_dict.js";
import {
  type CrossRealmStatEntry,
  type CrossRealmStatMap,
  CrossRealmStatMapSchema,
  type MissingTranslationEntry,
  type Pob2BaseItem,
  parseWithSchema,
  type TriRealmTabletRelicDict,
} from "../schemas.js";
import type { RealmMetadataBundle, Trade2Realm, Trade2StatsDoc } from "../types.js";
import { resolveAllNormativeIntents } from "./fingerprint.js";
import { PSEUDO_KEEP_IDS, TABLET_IMPLICIT_IDS } from "./snapshot.js";

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const P2_GROUPS: ReadonlySet<string> = new Set(["fractured", "crafted", "enchant", "rune"]);
const TIER_ORDER: Readonly<Record<StatI18nTier, number>> = { P0: 0, P1: 1, P2: 2 };

export interface IndexedStatEntry {
  readonly group: string;
  readonly texts: readonly string[];
}

/**
 * Indexes Trade2 `stats` preserving all deduplicated texts per `stat_id` (`string[]`)
 * so duplicate IDs (e.g. `in this Area` vs `in Map`) are never overwritten.
 */
export function indexStatsById(stats: Trade2StatsDoc): {
  readonly index: Map<string, IndexedStatEntry>;
  readonly duplicateStatIdCount: number;
} {
  const index = new Map<string, { group: string; texts: string[] }>();
  let duplicateStatIdCount = 0;

  for (const group of stats.result) {
    for (const entry of group.entries) {
      const trimmed = entry.text.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const existing = index.get(entry.id);
      if (existing === undefined) {
        index.set(entry.id, { group: group.id, texts: [trimmed] });
      } else {
        if (!existing.texts.includes(trimmed)) {
          existing.texts.push(trimmed);
          if (existing.texts.length === 2) {
            duplicateStatIdCount += 1;
          }
        }
      }
    }
  }
  return { index, duplicateStatIdCount };
}

function normalizeForVerbatimCompare(text: string): string {
  return text.replace(/[#\s\p{P}]/gu, "").toLowerCase();
}

/**
 * Returns true when a TW/CN stat text contains no CJK characters and matches an INTL English
 * template verbatim after stripping `#`, whitespace, and punctuation.
 */
export function isEnglishVerbatim(
  intlTexts: readonly string[],
  realmTexts: readonly string[],
): boolean {
  if (realmTexts.length === 0) {
    return false;
  }
  const hasAnyCjk = realmTexts.some((t) => CJK_CHAR_RE.test(t));
  if (hasAnyCjk) {
    return false;
  }
  const intlNorms = new Set(intlTexts.map((t) => normalizeForVerbatimCompare(t)));
  return realmTexts.every((t) => intlNorms.has(normalizeForVerbatimCompare(t)));
}

export function classifyStatI18nTier(
  statId: string,
  group: string,
  p0StatIds: ReadonlySet<string>,
): StatI18nTier {
  if (p0StatIds.has(statId) || TABLET_IMPLICIT_IDS.has(statId) || PSEUDO_KEEP_IDS.has(statId)) {
    return "P0";
  }
  if (statId.includes("|") || P2_GROUPS.has(group)) {
    return "P2";
  }
  return "P1";
}

function roundPct(count: number, total: number): number {
  if (total === 0) {
    return 100;
  }
  return Math.round((count / total) * 10_000) / 100;
}

export interface CrossRealmStatMapOptions {
  readonly pobtoolsZh?: PobToolsZhPack;
  readonly betterByStatId?: Readonly<Record<string, BetterDirection>>;
  readonly ee2TwStatsByStatId?: Readonly<Record<string, readonly string[]>>;
  readonly p0StatIds?: ReadonlySet<string>;
}

function lookupPatchedTranslation(
  statId: string,
  intlTexts: readonly string[],
  realm: "tw" | "cn",
  options: CrossRealmStatMapOptions,
): string | undefined {
  const zh = options.pobtoolsZh;
  if (realm === "tw") {
    const byId = zh?.twStatsById[statId];
    if (byId !== undefined && CJK_CHAR_RE.test(byId)) {
      return byId;
    }
    for (const en of intlTexts) {
      const byEn = zh?.twStats[en];
      if (byEn !== undefined && CJK_CHAR_RE.test(byEn)) {
        return byEn;
      }
    }
    const ee2Tw = options.ee2TwStatsByStatId?.[statId];
    const firstEe2 = ee2Tw?.find((t) => CJK_CHAR_RE.test(t));
    if (firstEe2 !== undefined) {
      return firstEe2;
    }
    return undefined;
  }

  for (const en of intlTexts) {
    const byEn = zh?.cnStats[en];
    if (byEn !== undefined && CJK_CHAR_RE.test(byEn)) {
      return byEn;
    }
  }
  return undefined;
}

function evaluateRealmTranslation(
  statId: string,
  intlTexts: readonly string[],
  realmIndexed: IndexedStatEntry | undefined,
  realm: "tw" | "cn",
  options: CrossRealmStatMapOptions,
): {
  readonly texts: readonly string[];
  readonly fallback: boolean;
  readonly status: RealmTranslationStatus;
  readonly patchedSuggestion?: string;
} {
  const realmTexts = realmIndexed?.texts ?? [];
  if (realmTexts.length > 0 && !isEnglishVerbatim(intlTexts, realmTexts)) {
    return { texts: realmTexts, fallback: false, status: "translated" };
  }

  const rawStatus: RealmTranslationStatus =
    realmTexts.length === 0 ? "missing_id" : "english_verbatim";
  const patched = lookupPatchedTranslation(statId, intlTexts, realm, options);
  if (patched !== undefined) {
    return {
      texts: [patched],
      fallback: false,
      status: "patched_pobtools",
      patchedSuggestion: patched,
    };
  }

  return { texts: intlTexts, fallback: true, status: rawStatus };
}

/**
 * Builds a tri-realm (`intl` / `tw` / `cn`) `stat_id` map using `intl` as the canonical keyset.
 * Preserves duplicate `stat_id` texts as `string[]`, detects `english_verbatim`, supports
 * `PobTools-zh` / `EE2` patching (`patched_pobtools`), and tiers missing items `P0`/`P1`/`P2`.
 */
export function buildCrossRealmStatMap(
  bundles: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
  poe2Patch = "1.0.0",
  options: CrossRealmStatMapOptions = {},
): CrossRealmStatMap {
  const { index: intlMap, duplicateStatIdCount } = indexStatsById(bundles.intl.stats);
  const { index: twMap } = indexStatsById(bundles.tw.stats);
  const { index: cnMap } = indexStatsById(bundles.cn.stats);

  const p0StatIds =
    options.p0StatIds ?? resolveAllNormativeIntents(bundles.intl.stats).allResolvedStatIds;
  const sortedIds = [...intlMap.keys()].sort();
  const entries: CrossRealmStatEntry[] = [];
  const missingTranslations: MissingTranslationEntry[] = [];

  let twTranslatedCount = 0;
  let cnTranslatedCount = 0;
  let twVerbatimCount = 0;
  let cnVerbatimCount = 0;

  for (const statId of sortedIds) {
    const intlEntry = intlMap.get(statId);
    if (intlEntry === undefined) {
      continue;
    }
    const tier = classifyStatI18nTier(statId, intlEntry.group, p0StatIds);
    const twEval = evaluateRealmTranslation(
      statId,
      intlEntry.texts,
      twMap.get(statId),
      "tw",
      options,
    );
    const cnEval = evaluateRealmTranslation(
      statId,
      intlEntry.texts,
      cnMap.get(statId),
      "cn",
      options,
    );

    if (!twEval.fallback) {
      twTranslatedCount += 1;
    } else if (twEval.status === "english_verbatim") {
      twVerbatimCount += 1;
    }
    if (!cnEval.fallback) {
      cnTranslatedCount += 1;
    } else if (cnEval.status === "english_verbatim") {
      cnVerbatimCount += 1;
    }

    const better = options.betterByStatId?.[statId];
    entries.push({
      statId,
      group: intlEntry.group,
      intl: intlEntry.texts[0] ?? "",
      tw: twEval.texts[0] ?? intlEntry.texts[0] ?? "",
      cn: cnEval.texts[0] ?? intlEntry.texts[0] ?? "",
      intlTexts: [...intlEntry.texts],
      twTexts: [...twEval.texts],
      cnTexts: [...cnEval.texts],
      twFallback: twEval.fallback,
      cnFallback: cnEval.fallback,
      twStatus: twEval.status,
      cnStatus: cnEval.status,
      tier,
      ...(better !== undefined ? { better } : {}),
    });

    const missingRealms: Array<"tw" | "cn"> = [];
    if (twEval.fallback) {
      missingRealms.push("tw");
    }
    if (cnEval.fallback) {
      missingRealms.push("cn");
    }
    if (missingRealms.length > 0) {
      const ee2Tw = options.ee2TwStatsByStatId?.[statId]?.[0];
      const pobZh = options.pobtoolsZh?.cnStats[intlEntry.texts[0] ?? ""];
      missingTranslations.push({
        statId,
        group: intlEntry.group,
        tier,
        intlText: intlEntry.texts[0] ?? "",
        missingRealms,
        twStatus: twEval.status,
        cnStatus: cnEval.status,
        ...(pobZh !== undefined ? { suggestedPobtoolsZh: pobZh } : {}),
        ...(ee2Tw !== undefined ? { suggestedEe2Tw: ee2Tw } : {}),
      });
    }
  }

  missingTranslations.sort(
    (a, b) =>
      TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
      a.group.localeCompare(b.group) ||
      a.statId.localeCompare(b.statId),
  );

  const twOnly: Record<string, string[]> = {};
  for (const [id, entry] of twMap) {
    if (!intlMap.has(id)) {
      twOnly[id] = [...entry.texts];
    }
  }
  const cnOnly: Record<string, string[]> = {};
  for (const [id, entry] of cnMap) {
    if (!intlMap.has(id)) {
      cnOnly[id] = [...entry.texts];
    }
  }

  const totalStats = entries.length;
  return parseWithSchema(
    CrossRealmStatMapSchema,
    {
      poe2Patch,
      totalStats,
      duplicateStatIdCount,
      twTranslatedCount,
      cnTranslatedCount,
      twVerbatimCount,
      cnVerbatimCount,
      twCoveragePct: roundPct(twTranslatedCount, totalStats),
      cnCoveragePct: roundPct(cnTranslatedCount, totalStats),
      entries,
      missingTranslations,
      realmOnlyStats: { tw: twOnly, cn: cnOnly },
    },
    "CrossRealmStatMap",
  );
}

export function compileTrade2StatI18nDoc(
  bundles: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
  statMap: CrossRealmStatMap,
  tabletRelicDict: TriRealmTabletRelicDict = TRI_REALM_TABLET_RELIC_DICT,
  generatedAt = "1970-01-01T00:00:00Z",
): Trade2StatI18nDoc {
  const allIntents = resolveAllNormativeIntents(bundles.intl.stats);
  const normativeBindings: Record<string, string[]> = {};
  for (const [domain, group] of [
    ["tablet", allIntents.tablet.resolvedIdsByIntent],
    ["waystone", allIntents.waystone.resolvedIdsByIntent],
    ["craftCore", allIntents.craftCore.resolvedIdsByIntent],
  ] as const) {
    for (const [intent, ids] of Object.entries(group)) {
      if (ids.length > 0) {
        normativeBindings[`${domain}.${intent}`] = [...ids];
      }
    }
  }

  const tabletBases: Record<
    string,
    { implicit_stat_id: string; intl: string; tw?: string; cn?: string; max_uses: number }
  > = {};
  for (const tb of tabletRelicDict.tabletBases) {
    tabletBases[tb.slug] = {
      implicit_stat_id: tb.implicitStatId,
      intl: tb.realmNames.intl,
      tw: tb.realmNames.tw,
      cn: tb.realmNames.cn,
      max_uses: tb.baseUsesMax,
    };
  }

  const stats: Record<string, StatI18nEntry> = {};
  for (const entry of statMap.entries) {
    stats[entry.statId] = {
      g: entry.group,
      en: [...entry.intlTexts],
      ...(!entry.twFallback ? { tw: [...entry.twTexts] } : {}),
      ...(!entry.cnFallback ? { cn: [...entry.cnTexts] } : {}),
      tw_st: entry.twStatus,
      cn_st: entry.cnStatus,
      ...(entry.better !== undefined ? { better: entry.better } : {}),
      tier: entry.tier,
    };
  }

  return parseWithSchema(
    Trade2StatI18nDocSchema,
    {
      schema_version: 1,
      patch: statMap.poe2Patch,
      generated_at: generatedAt,
      leagues: {
        intl: bundles.intl.leagues.result.map((l) => ({
          id: l.id,
          ...(l.text !== undefined ? { text: l.text } : {}),
        })),
        tw: bundles.tw.leagues.result.map((l) => ({
          id: l.id,
          ...(l.text !== undefined ? { text: l.text } : {}),
        })),
        cn: bundles.cn.leagues.result.map((l) => ({
          id: l.id,
          ...(l.text !== undefined ? { text: l.text } : {}),
        })),
      },
      tablet_bases: tabletBases,
      normative_bindings: normativeBindings,
      stats,
      realm_only_stats: statMap.realmOnlyStats,
      summary: {
        intl_unique_ids: statMap.totalStats,
        tw_translated: statMap.twTranslatedCount,
        tw_fallback_en: statMap.totalStats - statMap.twTranslatedCount,
        cn_translated: statMap.cnTranslatedCount,
        cn_fallback_en: statMap.totalStats - statMap.cnTranslatedCount,
      },
    },
    "trade2_stat_i18n.json",
  );
}

export interface ResolvedStatText {
  readonly text: string;
  readonly allTexts: readonly string[];
  readonly fallbackUsed: boolean;
  readonly status: RealmTranslationStatus | "unknown_stat_id";
  readonly fallbackReason?: RealmTranslationStatus;
}

export function resolveStatText(
  doc: Trade2StatI18nDoc,
  statId: string,
  realm: Trade2Realm,
): ResolvedStatText {
  const entry = doc.stats[statId];
  if (entry === undefined) {
    return { text: statId, allTexts: [], fallbackUsed: true, status: "unknown_stat_id" };
  }
  if (realm === "intl") {
    return {
      text: entry.en[0] ?? statId,
      allTexts: entry.en,
      fallbackUsed: false,
      status: "translated",
    };
  }
  const localized = realm === "tw" ? entry.tw : entry.cn;
  const status = realm === "tw" ? entry.tw_st : entry.cn_st;
  if (
    localized !== undefined &&
    localized.length > 0 &&
    (status === "translated" || status === "patched_pobtools")
  ) {
    return {
      text: localized[0] ?? entry.en[0] ?? statId,
      allTexts: localized,
      fallbackUsed: false,
      status,
    };
  }
  return {
    text: entry.en[0] ?? statId,
    allTexts: entry.en,
    fallbackUsed: true,
    status,
    fallbackReason: status,
  };
}

export function formatMissingTranslationReportMd(statMap: CrossRealmStatMap): string {
  const p0Count = statMap.missingTranslations.filter((m) => m.tier === "P0").length;
  const p1Count = statMap.missingTranslations.filter((m) => m.tier === "P1").length;
  const p2Count = statMap.missingTranslations.filter((m) => m.tier === "P2").length;

  const lines: string[] = [
    `# PoE2 ${statMap.poe2Patch} Missing Translation Report`,
    "",
    `- Total canonical \`stat_id\` entries: **${statMap.totalStats}** (duplicate multi-text IDs: **${statMap.duplicateStatIdCount}**)`,
    `- TW coverage: **${statMap.twTranslatedCount}/${statMap.totalStats}** (${statMap.twCoveragePct}%, english_verbatim=${statMap.twVerbatimCount})`,
    `- CN coverage: **${statMap.cnTranslatedCount}/${statMap.totalStats}** (${statMap.cnCoveragePct}%, english_verbatim=${statMap.cnVerbatimCount})`,
    `- Entries falling back to English: **${statMap.missingTranslations.length}** (P0=**${p0Count}**, P1=**${p1Count}**, P2=**${p2Count}**)`,
    "",
  ];

  if (statMap.missingTranslations.length === 0) {
    lines.push("All canonical `stat_id` entries have complete `tw` and `cn` translations.");
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    "| Tier | `stat_id` | Group | Missing Realms | TW Status | CN Status | English Fallback |",
  );
  lines.push("| :---: | :--- | :---: | :---: | :---: | :---: | :--- |");
  for (const item of statMap.missingTranslations) {
    const escapedText = item.intlText.replaceAll("|", "\\|");
    lines.push(
      `| ${item.tier} | \`${item.statId}\` | ${item.group} | ${item.missingRealms.join(", ")} | ${item.twStatus} | ${item.cnStatus} | ${escapedText} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export interface BilingualBaseIndexResult {
  readonly baseToSlug: Readonly<Record<string, string>>;
  readonly zhToBase: Readonly<Record<string, string>>;
  readonly missingBaseTranslations: readonly {
    readonly canonicalEn: string;
    readonly missingRealms: readonly ("tw" | "cn")[];
  }[];
}

export function buildBilingualBaseIndex(
  bases: readonly Pob2BaseItem[],
  cnBaseNames: Readonly<Record<string, string>> = {},
  twBaseNames: Readonly<Record<string, string>> = {},
  tabletRelicDict: TriRealmTabletRelicDict = TRI_REALM_TABLET_RELIC_DICT,
): BilingualBaseIndexResult {
  const baseToSlug: Record<string, string> = {};
  const zhToBase: Record<string, string> = { ...buildZhToBaseOverlay() };
  const missingBaseTranslations: Array<{
    canonicalEn: string;
    missingRealms: Array<"tw" | "cn">;
  }> = [];

  for (const tablet of tabletRelicDict.tabletBases) {
    baseToSlug[tablet.canonicalEn] = tablet.slug;
  }
  for (const relic of tabletRelicDict.relicBases) {
    baseToSlug[relic.canonicalEn] = relic.slug;
  }

  for (const base of bases) {
    baseToSlug[base.name] = base.baseSlug;
    const cn = cnBaseNames[base.name]?.trim();
    const tw = twBaseNames[base.name]?.trim();
    const missing: Array<"tw" | "cn"> = [];
    if (tw !== undefined && tw.length > 0) {
      zhToBase[tw] = base.name;
    } else {
      missing.push("tw");
    }
    if (cn !== undefined && cn.length > 0) {
      zhToBase[cn] = base.name;
    } else {
      missing.push("cn");
    }
    if (missing.length > 0) {
      missingBaseTranslations.push({ canonicalEn: base.name, missingRealms: missing });
    }
  }

  missingBaseTranslations.sort((a, b) => a.canonicalEn.localeCompare(b.canonicalEn));
  return { baseToSlug, zhToBase, missingBaseTranslations };
}
