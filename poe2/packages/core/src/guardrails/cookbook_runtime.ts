// SPDX-License-Identifier: GPL-3.0-only
import {
  COOKBOOK_DIAGNOSE_NOTES_CAP,
  type CookbookArchivedEntry,
  type CookbookCompoundTrigger,
  type CookbookEvidenceTier,
  type CookbookRuntimeBundle,
  type CookbookRuntimeEntry,
  type CookbookSeverity,
  type DiagnoseCookbookNote,
} from "@pob4agents/schema";
import { foldHan } from "../i18n/han_fold.js";
import { isAscii, normalizeLookupKey } from "../text.js";
import { isCookbookPatchStale } from "./cookbook_validation.js";
import {
  GROUND_STOPWORDS,
  hasAsciiWordBoundaryPhrase,
  isStopwordOnlyPhrase,
  tokenizeGroundText,
  tokenMatchesAsciiSet,
} from "./ground_tokens.js";
import { matchWordEn } from "./matcher.js";

export interface CookbookBuildSignals {
  readonly skills: readonly string[];
  readonly items: readonly string[];
  readonly passives: readonly string[];
}

export interface CookbookGateHit {
  readonly entry: CookbookRuntimeEntry;
  readonly matchedBy: readonly string[];
}

export interface CookbookMatchOptions {
  readonly enginePatch?: string | null | undefined;
  readonly maxNotes?: number | undefined;
}

export interface CookbookMatchResult {
  readonly gates: readonly CookbookGateHit[];
  readonly notes: readonly DiagnoseCookbookNote[];
  readonly totalAdvisoryMatches: number;
}

export interface GroundCookbookMatch {
  readonly slug: string;
  readonly title: string;
  readonly titleZh: string;
  readonly category: CookbookRuntimeEntry["category"];
  readonly severity: CookbookSeverity;
  readonly effectiveSeverity: CookbookSeverity;
  readonly status: CookbookRuntimeEntry["status"] | CookbookArchivedEntry["status"];
  readonly historical: boolean;
  readonly stale: boolean;
  readonly staleNotice?: string;
  readonly staleNoticeZh?: string;
  readonly misconception?: string;
  readonly misconceptionZh?: string;
  readonly summary?: string;
  readonly summaryZh?: string;
  readonly gateQuestion?: string;
  readonly gateQuestionZh?: string;
  readonly evidenceTier: CookbookEvidenceTier;
  readonly patchVerified: string;
  readonly verifiedAt: string;
  readonly contributor: string;
  readonly sources: CookbookRuntimeEntry["sources"];
}

export interface QueryCookbookOptions {
  readonly category?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly activeEnginePatch?: string | null | undefined;
}

export interface CookbookKnowledgeCoverage {
  readonly total: number;
  readonly active: number;
  readonly needsReverify: number;
  readonly staleByPatch: number;
  readonly upstreamFixed: number;
  readonly retired: number;
  readonly byEvidenceTier: Readonly<Record<CookbookEvidenceTier, number>>;
  readonly bySeverity: Readonly<Record<CookbookSeverity, number>>;
  readonly staleSlugs: readonly string[];
  readonly needsReverifySlugs: readonly string[];
  readonly upstreamFixedSlugs: readonly string[];
  readonly retiredSlugs: readonly string[];
}

export const EMPTY_COOKBOOK_RUNTIME_BUNDLE: CookbookRuntimeBundle = {
  schemaVersion: 1,
  generatedFrom: "empty",
  counts: {
    total: 0,
    active: 0,
    needsReverify: 0,
    upstreamFixed: 0,
    retired: 0,
  },
  entries: [],
  archived: [],
};

function normalizeSignal(raw: string): string {
  return normalizeLookupKey(foldHan(raw));
}

function normalizeSignalList(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const norm = normalizeSignal(raw);
    if (norm.length > 0 && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function triggerMatchesSignal(normSignal: string, normTrigger: string): boolean {
  if (normSignal === normTrigger) {
    return true;
  }
  if (isAscii(normTrigger)) {
    return matchWordEn(normSignal, normTrigger) !== null;
  }
  return normTrigger.length >= 2 && normSignal.includes(normTrigger);
}

function matchTriggerList(
  signals: readonly string[],
  triggers: readonly string[] | undefined,
  prefix: string,
): readonly string[] {
  if (triggers === undefined || triggers.length === 0 || signals.length === 0) {
    return [];
  }
  const matched: string[] = [];
  for (const rawTrigger of triggers) {
    const normTrigger = normalizeSignal(rawTrigger);
    if (normTrigger.length === 0) {
      continue;
    }
    if (signals.some((sig) => triggerMatchesSignal(sig, normTrigger))) {
      matched.push(`${prefix}:${normTrigger}`);
    }
  }
  return matched;
}

function matchCompoundClause(
  normSkills: readonly string[],
  normItems: readonly string[],
  normPassives: readonly string[],
  clause: CookbookCompoundTrigger,
): string | null {
  const parts: string[] = [];
  if (clause.skills !== undefined && clause.skills.length > 0) {
    const m = matchTriggerList(normSkills, clause.skills, "skill");
    if (m.length === 0 || m[0] === undefined) {
      return null;
    }
    parts.push(m[0]);
  }
  if (clause.items !== undefined && clause.items.length > 0) {
    const m = matchTriggerList(normItems, clause.items, "item");
    if (m.length === 0 || m[0] === undefined) {
      return null;
    }
    parts.push(m[0]);
  }
  if (clause.passives !== undefined && clause.passives.length > 0) {
    const m = matchTriggerList(normPassives, clause.passives, "passive");
    if (m.length === 0 || m[0] === undefined) {
      return null;
    }
    parts.push(m[0]);
  }
  return parts.length > 0 ? `all_of(${parts.join("+")})` : null;
}

function formatStaleNotice(
  patchVerified: string,
  enginePatch: string | null | undefined,
  staleByPatch: boolean,
): { readonly en: string; readonly zh: string } {
  if (staleByPatch && enginePatch !== undefined && enginePatch !== null && enginePatch.length > 0) {
    return {
      en: `[Last verified in ${patchVerified}, pending re-verification for ${enginePatch}]`,
      zh: `[上次验证于 ${patchVerified}，当前 ${enginePatch} 待复核]`,
    };
  }
  return {
    en: `[Marked needs_reverify (verified ${patchVerified})]`,
    zh: `[已标记待复核（验证于 ${patchVerified}）]`,
  };
}

/**
 * `<1ms` pure build matcher for the compiled PoE2 mechanics cookbook.
 *
 * - Non-stale `severity: "gate"` hits return in `gates` (merged into `redTextGate`).
 * - `severity: "advisory"` hits and stale `gate` hits (auto-downgraded across major.minor
 *   patches) return in `notes`, deterministically sorted and capped at `maxNotes` (default 5).
 * - `upstream_fixed` and `retired` entries never participate in runtime matching.
 */
export function matchCookbookForBuild(
  bundle: CookbookRuntimeBundle,
  signals: CookbookBuildSignals,
  options: CookbookMatchOptions = {},
): CookbookMatchResult {
  const normSkills = normalizeSignalList(signals.skills);
  const normItems = normalizeSignalList(signals.items);
  const normPassives = normalizeSignalList(signals.passives);
  const maxNotes = Math.max(0, options.maxNotes ?? COOKBOOK_DIAGNOSE_NOTES_CAP);

  const gates: CookbookGateHit[] = [];
  const allNotes: DiagnoseCookbookNote[] = [];

  for (const entry of bundle.entries) {
    const matched: string[] = [
      ...matchTriggerList(normSkills, entry.triggers.skills, "skill"),
      ...matchTriggerList(normItems, entry.triggers.items, "item"),
      ...matchTriggerList(normPassives, entry.triggers.passives, "passive"),
    ];
    if (entry.triggers.all_of !== undefined) {
      for (const clause of entry.triggers.all_of) {
        const hit = matchCompoundClause(normSkills, normItems, normPassives, clause);
        if (hit !== null) {
          matched.push(hit);
        }
      }
    }
    if (matched.length === 0) {
      continue;
    }
    const dedupMatched = [...new Set(matched)];
    const staleByPatch = isCookbookPatchStale(entry.patch_verified, options.enginePatch);
    const stale = staleByPatch || entry.status === "needs_reverify";

    if (entry.severity === "gate" && !stale) {
      gates.push({ entry, matchedBy: dedupMatched });
      continue;
    }

    const downgradedFromGate = entry.severity === "gate" && stale;
    const notice = stale
      ? formatStaleNotice(entry.patch_verified, options.enginePatch, staleByPatch)
      : null;
    allNotes.push({
      slug: entry.slug,
      title: entry.title,
      titleZh: entry.title_zh,
      summary: entry.summary,
      summaryZh: entry.summary_zh,
      category: entry.category,
      patchVerified: entry.patch_verified,
      stale,
      ...(notice !== null ? { staleNotice: notice.en, staleNoticeZh: notice.zh } : {}),
      ...(downgradedFromGate ? { downgradedFromGate: true } : {}),
      evidenceTier: entry.evidence_tier,
      matchedBy: dedupMatched,
    });
  }

  const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  gates.sort((a, b) => compareCodeUnits(a.entry.slug, b.entry.slug));
  allNotes.sort((a, b) => {
    if (a.stale !== b.stale) {
      return a.stale ? 1 : -1;
    }
    if (a.stale) {
      const downgradedDiff = (b.downgradedFromGate ? 1 : 0) - (a.downgradedFromGate ? 1 : 0);
      if (downgradedDiff !== 0) {
        return downgradedDiff;
      }
    }
    return compareCodeUnits(a.slug, b.slug);
  });

  return {
    gates,
    notes: allNotes.slice(0, maxNotes),
    totalAdvisoryMatches: allNotes.length,
  };
}

function collectTriggerTerms(entry: CookbookRuntimeEntry): readonly string[] {
  const out: string[] = [];
  for (const s of entry.triggers.skills ?? []) out.push(s);
  for (const i of entry.triggers.items ?? []) out.push(i);
  for (const p of entry.triggers.passives ?? []) out.push(p);
  for (const clause of entry.triggers.all_of ?? []) {
    for (const s of clause.skills ?? []) out.push(s);
    for (const i of clause.items ?? []) out.push(i);
    for (const p of clause.passives ?? []) out.push(p);
  }
  return out;
}

function tokenizeQuery(text: string): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of tokenizeGroundText(text)) {
    if (GROUND_STOPWORDS.has(tok) || (isAscii(tok) && tok.length < 2)) {
      continue;
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

function matchesPhrase(haystack: string, needle: string, queryIsAscii: boolean): boolean {
  if (needle.length === 0 || isStopwordOnlyPhrase(needle)) {
    return false;
  }
  if (queryIsAscii) {
    return needle.length >= 3 && hasAsciiWordBoundaryPhrase(haystack, needle);
  }
  return needle.length >= 2 && haystack.includes(needle);
}

interface IndexedCookbookEntry {
  readonly entry: CookbookRuntimeEntry;
  readonly categoryLow: string;
  readonly normSlug: string;
  readonly normTitle: string;
  readonly normTitleZh: string;
  readonly normTriggers: readonly string[];
  readonly fullBlob: string;
  readonly triggerTokens: ReadonlySet<string>;
  readonly titleTokens: ReadonlySet<string>;
  readonly blobTokens: ReadonlySet<string>;
}

const COOKBOOK_INDEX_CACHE = new WeakMap<
  readonly CookbookRuntimeEntry[],
  readonly IndexedCookbookEntry[]
>();

function getIndexedCookbookEntries(
  entries: readonly CookbookRuntimeEntry[],
): readonly IndexedCookbookEntry[] {
  const cached = COOKBOOK_INDEX_CACHE.get(entries);
  if (cached !== undefined) {
    return cached;
  }
  const indexed: IndexedCookbookEntry[] = entries.map((entry) => {
    const normSlug = entry.slug.toLowerCase();
    const normTitle = normalizeSignal(entry.title);
    const normTitleZh = normalizeSignal(entry.title_zh);
    const normTriggers = collectTriggerTerms(entry).map(normalizeSignal);
    const fullBlob = normalizeSignal(
      `${entry.slug} ${entry.title} ${entry.title_zh} ${entry.category} ${entry.misconception} ${entry.misconception_zh} ${entry.summary} ${entry.summary_zh} ${normTriggers.join(" ")}`,
    );
    return {
      entry,
      categoryLow: entry.category.toLowerCase(),
      normSlug,
      normTitle,
      normTitleZh,
      normTriggers,
      fullBlob,
      triggerTokens: new Set(tokenizeGroundText(normTriggers.join(" "))),
      titleTokens: new Set(tokenizeGroundText(`${normSlug} ${normTitle} ${normTitleZh}`)),
      blobTokens: new Set(tokenizeGroundText(fullBlob)),
    };
  });
  COOKBOOK_INDEX_CACHE.set(entries, indexed);
  return indexed;
}

/**
 * Search active/`needs_reverify` cookbook entries for `pob2 ground` and MCP `poe2_ground`.
 * Archived (`upstream_fixed`/`retired`) entries are excluded from fuzzy recommendations and
 * only surfaced with `historical: true` when explicitly queried by exact slug or exact title.
 */
export function queryCookbookEntries(
  bundle: CookbookRuntimeBundle,
  query: string,
  options: QueryCookbookOptions = {},
): readonly GroundCookbookMatch[] {
  const normQuery = normalizeSignal(query);
  if (normQuery.length === 0) {
    return [];
  }
  const queryIsAscii = isAscii(normQuery);
  const tokens = tokenizeQuery(normQuery);
  const catFilter =
    options.category !== undefined &&
    options.category !== null &&
    options.category.trim().length > 0
      ? options.category.trim().toLowerCase()
      : null;
  const limit = Math.max(1, options.limit ?? 5);

  const scored: Array<{ readonly score: number; readonly match: GroundCookbookMatch }> = [];

  for (const indexed of getIndexedCookbookEntries(bundle.entries)) {
    const {
      entry,
      categoryLow,
      normSlug,
      normTitle,
      normTitleZh,
      normTriggers,
      fullBlob,
      triggerTokens,
      titleTokens,
      blobTokens,
    } = indexed;
    if (catFilter !== null && categoryLow !== catFilter) {
      continue;
    }

    let score = 0;
    let matchedToks = 0;
    let highSignalToks = 0;
    let hasDirectMatch = false;

    if (normQuery === normSlug) {
      score += 240;
      hasDirectMatch = true;
    }
    if (normTriggers.some((t) => t === normQuery || matchesPhrase(t, normQuery, queryIsAscii))) {
      score += 150;
      hasDirectMatch = true;
    }
    if (
      matchesPhrase(normTitle, normQuery, queryIsAscii) ||
      matchesPhrase(normTitleZh, normQuery, queryIsAscii)
    ) {
      score += 100;
      hasDirectMatch = true;
    }
    if (normQuery === entry.category.toLowerCase()) {
      score += 40;
      hasDirectMatch = true;
    }
    for (const tok of tokens) {
      const asciiTok = isAscii(tok);
      if (
        asciiTok
          ? tokenMatchesAsciiSet(triggerTokens, tok)
          : normTriggers.some((t) => t === tok || (tok.length >= 2 && t.includes(tok)))
      ) {
        score += 45;
        matchedToks += 1;
        highSignalToks += 1;
      } else if (
        asciiTok
          ? tokenMatchesAsciiSet(titleTokens, tok)
          : tok.length >= 2 && (normTitle.includes(tok) || normTitleZh.includes(tok))
      ) {
        score += 30;
        matchedToks += 1;
        highSignalToks += 1;
      } else if (
        asciiTok
          ? tok.length >= 4 && tokenMatchesAsciiSet(blobTokens, tok)
          : tok.length >= 2 && fullBlob.includes(tok)
      ) {
        score += 20;
        matchedToks += 1;
      }
    }
    if (!hasDirectMatch) {
      if (tokens.length === 0) {
        continue;
      }
      if (tokens.length === 1) {
        if (score < 20) {
          continue;
        }
      } else if (tokens.length === 2) {
        if (matchedToks < 2 || score < 40) {
          continue;
        }
      } else if (matchedToks * 2 <= tokens.length || (highSignalToks === 0 && score < 45)) {
        continue;
      }
    }

    const staleByPatch = isCookbookPatchStale(entry.patch_verified, options.activeEnginePatch);
    const stale = staleByPatch || entry.status === "needs_reverify";
    const effectiveSeverity: CookbookSeverity =
      entry.severity === "gate" && stale ? "advisory" : entry.severity;
    const notice = stale
      ? formatStaleNotice(entry.patch_verified, options.activeEnginePatch, staleByPatch)
      : null;

    scored.push({
      score,
      match: {
        slug: entry.slug,
        title: entry.title,
        titleZh: entry.title_zh,
        category: entry.category,
        severity: entry.severity,
        effectiveSeverity,
        status: entry.status,
        historical: false,
        stale,
        ...(notice !== null ? { staleNotice: notice.en, staleNoticeZh: notice.zh } : {}),
        misconception: entry.misconception,
        misconceptionZh: entry.misconception_zh,
        summary: entry.summary,
        summaryZh: entry.summary_zh,
        ...(entry.gate_question !== undefined ? { gateQuestion: entry.gate_question } : {}),
        ...(entry.gate_question_zh !== undefined ? { gateQuestionZh: entry.gate_question_zh } : {}),
        evidenceTier: entry.evidence_tier,
        patchVerified: entry.patch_verified,
        verifiedAt: entry.verified_at,
        contributor: entry.contributor,
        sources: entry.sources,
      },
    });
  }

  for (const archived of bundle.archived) {
    if (catFilter !== null && archived.category.toLowerCase() !== catFilter) {
      continue;
    }
    const exactMatch =
      normQuery === archived.slug.toLowerCase() ||
      normQuery === normalizeSignal(archived.title) ||
      normQuery === normalizeSignal(archived.title_zh);
    if (!exactMatch) {
      continue;
    }
    scored.push({
      score: 180,
      match: {
        slug: archived.slug,
        title: archived.title,
        titleZh: archived.title_zh,
        category: archived.category,
        severity: archived.severity,
        effectiveSeverity: "advisory",
        status: archived.status,
        historical: true,
        stale: true,
        staleNotice: `[Historical: ${archived.status} (verified ${archived.patch_verified})]`,
        staleNoticeZh:
          archived.status === "upstream_fixed"
            ? `[历史归档：上游已修复（验证于 ${archived.patch_verified}）]`
            : `[历史归档：已退场（验证于 ${archived.patch_verified}）]`,
        evidenceTier: archived.evidence_tier,
        patchVerified: archived.patch_verified,
        verifiedAt: archived.verified_at,
        contributor: archived.contributor,
        sources: archived.sources,
      },
    });
  }

  scored.sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.match.slug.localeCompare(b.match.slug),
  );
  return scored.slice(0, limit).map((item) => item.match);
}

/**
 * Audit Cookbook coverage, evidence tiers (`empirical_verified`, `engine_verified`,
 * `wiki_cross_checked`), patch staleness, and retired/upstream_fixed entries.
 */
export function auditCookbookKnowledge(
  bundle: CookbookRuntimeBundle,
  enginePatch?: string | null,
): CookbookKnowledgeCoverage {
  const byEvidenceTier: Record<CookbookEvidenceTier, number> = {
    engine_verified: 0,
    empirical_verified: 0,
    wiki_cross_checked: 0,
  };
  const bySeverity: Record<CookbookSeverity, number> = {
    gate: 0,
    advisory: 0,
  };
  let active = 0;
  let needsReverify = 0;
  const staleSlugs: string[] = [];
  const needsReverifySlugs: string[] = [];
  const upstreamFixedSlugs: string[] = [];
  const retiredSlugs: string[] = [];

  for (const entry of bundle.entries) {
    byEvidenceTier[entry.evidence_tier] += 1;
    bySeverity[entry.severity] += 1;
    if (entry.status === "active") {
      active += 1;
    } else {
      needsReverify += 1;
      needsReverifySlugs.push(entry.slug);
    }
    if (isCookbookPatchStale(entry.patch_verified, enginePatch)) {
      staleSlugs.push(entry.slug);
    }
  }

  for (const archived of bundle.archived) {
    byEvidenceTier[archived.evidence_tier] += 1;
    bySeverity[archived.severity] += 1;
    if (archived.status === "upstream_fixed") {
      upstreamFixedSlugs.push(archived.slug);
    } else {
      retiredSlugs.push(archived.slug);
    }
  }

  return {
    total: bundle.entries.length + bundle.archived.length,
    active,
    needsReverify,
    staleByPatch: staleSlugs.length,
    upstreamFixed: upstreamFixedSlugs.length,
    retired: retiredSlugs.length,
    byEvidenceTier,
    bySeverity,
    staleSlugs,
    needsReverifySlugs,
    upstreamFixedSlugs,
    retiredSlugs,
  };
}
