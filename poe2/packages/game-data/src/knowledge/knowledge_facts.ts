// SPDX-License-Identifier: GPL-3.0-only
/**
 * Trust classification and coverage auditing for the bundled PoE2 fact cards.
 *
 * The cards in `assets/data/mechanics_facts.json` already carry a mandatory
 * `source_ref` (enforced by `validateFactProvenance`). This module derives the
 * trust tier from that reference instead of asking authors to duplicate it, and
 * reports how much of the knowledge base is backed by a PoB2 `.lua` source, a
 * community wiki page, or nothing checkable at all.
 *
 * Nothing here invents a date: cards carrying a `review_date` (or explicitly
 * listed in `knownReviewDates`) have a known review age, while any card without
 * one is reported in `unknownAge` rather than given a made-up review date.
 */
import type { FactCard } from "./fact_cards.js";

/** How far a fact may be quoted without re-checking it first. */
export type KnowledgeTrust = "official" | "manual" | "unverified";

/** Which kind of source backs a fact. */
export type KnowledgeSourceKind = "engine-lua" | "patch-notes" | "wiki" | "repo" | "unknown";

export interface FactProvenance {
  readonly slug: string;
  readonly trust: KnowledgeTrust;
  readonly sourceKind: KnowledgeSourceKind;
  /** The first URL-shaped token of `sourceRef`, when there is one. */
  readonly url: string | null;
}

export interface FactKnowledgeCoverage {
  readonly total: number;
  readonly byTrust: Readonly<Record<KnowledgeTrust, number>>;
  readonly bySourceKind: Readonly<Record<KnowledgeSourceKind, number>>;
  readonly official: readonly string[];
  readonly manual: readonly string[];
  readonly unverified: readonly string[];
  /** Cards with neither a card-level `reviewDate` nor an explicit `knownReviewDates` entry. */
  readonly unknownAge: readonly string[];
}

/** A card is only `official` when a PoB2/engine source can be re-read locally. */
const ENGINE_SOURCE_RE = /(?:\.lua\b|PoB2\s|RePoE\s|EE2\s)/i;
const PATCH_SOURCE_RE = /Patch\s+\d+\.\d+/i;
const WIKI_SOURCE_RE = /(?:poe2db\.tw|poe2wiki\.net|pathofexile\.com)/i;
const REPO_SOURCE_RE = /(?:repo:\/\/|docs\/|tests\/|scripts\/)/i;
const URL_RE = /https?:\/\/[^\s,;)\]]+/;

function sourceKindOf(ref: string): KnowledgeSourceKind {
  if (ENGINE_SOURCE_RE.test(ref)) {
    return "engine-lua";
  }
  if (PATCH_SOURCE_RE.test(ref)) {
    return "patch-notes";
  }
  if (WIKI_SOURCE_RE.test(ref)) {
    return "wiki";
  }
  if (REPO_SOURCE_RE.test(ref)) {
    return "repo";
  }
  return "unknown";
}

function trustOf(kind: KnowledgeSourceKind): KnowledgeTrust {
  if (kind === "engine-lua") {
    return "official";
  }
  if (kind === "patch-notes" || kind === "wiki") {
    return "manual";
  }
  // A repository-local note or an unrecognised reference cannot be re-verified
  // against the game, so it is reported as unverified rather than promoted.
  return "unverified";
}

/** Classify one fact card by the source it cites. */
export function classifyFactProvenance(card: FactCard): FactProvenance {
  const ref = card.sourceRef;
  const sourceKind = sourceKindOf(ref);
  const match = URL_RE.exec(ref);
  return {
    slug: card.slug,
    trust: trustOf(sourceKind),
    sourceKind,
    url: match === null ? null : match[0],
  };
}

/**
 * Coverage of the knowledge base, grouped by trust tier and source kind.
 *
 * `unknownAge` lists cards that have neither a non-empty `card.reviewDate` nor
 * an explicit entry in `knownReviewDates`.
 */
export function auditFactKnowledge(
  cards: readonly FactCard[],
  knownReviewDates: readonly string[] = [],
): FactKnowledgeCoverage {
  const byTrust: Record<KnowledgeTrust, number> = { official: 0, manual: 0, unverified: 0 };
  const bySourceKind: Record<KnowledgeSourceKind, number> = {
    "engine-lua": 0,
    "patch-notes": 0,
    wiki: 0,
    repo: 0,
    unknown: 0,
  };
  const official: string[] = [];
  const manual: string[] = [];
  const unverified: string[] = [];
  const reviewed = new Set(knownReviewDates);
  const unknownAge: string[] = [];

  for (const card of cards) {
    const provenance = classifyFactProvenance(card);
    byTrust[provenance.trust] += 1;
    bySourceKind[provenance.sourceKind] += 1;
    if (provenance.trust === "official") {
      official.push(card.slug);
    } else if (provenance.trust === "manual") {
      manual.push(card.slug);
    } else {
      unverified.push(card.slug);
    }
    const hasReviewDate =
      (card.reviewDate !== undefined && card.reviewDate.trim().length > 0) ||
      reviewed.has(card.slug);
    if (!hasReviewDate) {
      unknownAge.push(card.slug);
    }
  }

  return {
    total: cards.length,
    byTrust,
    bySourceKind,
    official,
    manual,
    unverified,
    unknownAge,
  };
}

/**
 * Cards an agent must not quote as settled fact: unverified trust, or a
 * maturity tier the caller considers too weak (for example `empirical_estimate`).
 */
export function unquotableFactSlugs(
  cards: readonly FactCard[],
  weakPatchValues: readonly string[] = [],
): readonly string[] {
  const weak = new Set(weakPatchValues.map((value) => value.trim().toLowerCase()));
  const out: string[] = [];
  for (const card of cards) {
    const provenance = classifyFactProvenance(card);
    const patch = card.patchVerified.trim().toLowerCase();
    if (provenance.trust === "unverified" || weak.has(patch) || patch.length === 0) {
      out.push(card.slug);
    }
  }
  return out;
}
