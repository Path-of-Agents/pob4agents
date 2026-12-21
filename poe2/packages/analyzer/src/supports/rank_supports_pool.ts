// SPDX-License-Identifier: GPL-3.0-only
import { extractExpressionSkillTypes } from "@pob4agents/game-data";
import type { SupportsForwardQueryResult } from "@pob4agents/game-store";

const NORMAL_SUPPORT_QUOTA_RATIO = 0.75;
const UNLOCKED_PRIORITY_BONUS = 1_000;

/**
 * High-signal PoE2 SkillType tokens (delivery archetype, damage type, ailment, crit,
 * duration, curse/mark, weapon/form specialization) used to prioritize relevant supports
 * ahead of broad generic/unconstrained supports when `--max-candidates` truncates the pool.
 */
const HIGH_SIGNAL_SKILL_TYPES: ReadonlySet<string> = new Set([
  "attack",
  "spell",
  "melee",
  "rangedattack",
  "projectile",
  "projectilespeed",
  "projectilenumber",
  "projectilesfromuser",
  "chains",
  "area",
  "areaspell",
  "channel",
  "channelling",
  "totem",
  "summonstotem",
  "totemable",
  "totemcastsalone",
  "minion",
  "createsminion",
  "trap",
  "trappable",
  "mine",
  "mineable",
  "duration",
  "curse",
  "appliescurse",
  "hex",
  "mark",
  "slam",
  "strike",
  "warcry",
  "shapeshift",
  "crossbowskill",
  "crossbowammoskill",
  "aura",
  "herald",
  "banner",
  "guard",
  "travel",
  "blink",
  "nova",
  "orb",
  "brand",
  "triggered",
  "triggerable",
  "multicastable",
  "cooldown",
  "fire",
  "cold",
  "lightning",
  "chaos",
  "physical",
  "damageovertime",
  "causesburning",
  "bleeding",
  "ignite",
  "poison",
  "freeze",
  "shock",
  "chill",
  "chillingarea",
  "elementalstatus",
  "crit",
  "critical",
]);

const BROAD_GENERIC_SKILL_TYPES: ReadonlySet<string> = new Set([
  "hit",
  "damage",
  "skill",
  "canbepaired",
]);

export type OfflineSupportCandidate = SupportsForwardQueryResult["items"][number];
export type ActiveSkillPartSummary = SupportsForwardQueryResult["skill"]["parts"][number];

/**
 * Collect normalized lowercase SkillType tokens from the target active skill's parts
 * (base `skillTypes`, `minionSkillTypes`, and `addedSkillTypes` from equipped supports).
 */
export function collectTargetSkillTypes(
  parts: readonly ActiveSkillPartSummary[],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const part of parts) {
    for (const tok of part.skillTypes) {
      const low = tok.trim().toLowerCase();
      if (low.length > 0) {
        out.add(low);
      }
    }
    for (const tok of part.minionSkillTypes) {
      const low = tok.trim().toLowerCase();
      if (low.length > 0) {
        out.add(low);
      }
    }
    for (const tok of part.addedSkillTypes) {
      const low = tok.trim().toLowerCase();
      if (low.length > 0) {
        out.add(low);
      }
    }
  }
  return out;
}

/**
 * Score a candidate support's SkillType intersection relevance against the target active skill.
 * Reuses `@pob4agents/game-data` `extractExpressionSkillTypes` over `cand.requireSkillTypes`.
 */
export function scoreCandidateRelevance(
  cand: OfflineSupportCandidate,
  targetSkillTypes: ReadonlySet<string>,
): number {
  let score = 0;
  for (const token of extractExpressionSkillTypes(cand.requireSkillTypes)) {
    const low = token.trim().toLowerCase();
    if (low.length === 0 || !targetSkillTypes.has(low)) {
      continue;
    }
    if (HIGH_SIGNAL_SKILL_TYPES.has(low)) {
      score += 3;
    } else if (BROAD_GENERIC_SKILL_TYPES.has(low)) {
      score += 1;
    } else {
      score += 2;
    }
  }
  return score;
}

interface ScoredCandidate {
  readonly cand: OfflineSupportCandidate;
  readonly relevanceScore: number;
  readonly priorityBand: number;
}

function compareWithinBand(a: OfflineSupportCandidate, b: OfflineSupportCandidate): number {
  const allPartsDiff = Number(b.supportsAllParts) - Number(a.supportsAllParts);
  if (allPartsDiff !== 0) {
    return allPartsDiff;
  }
  const partCountDiff = b.supportedPartIndices.length - a.supportedPartIndices.length;
  if (partCountDiff !== 0) {
    return partCountDiff;
  }
  return a.name.localeCompare(b.name);
}

function orderTierBucketsRoundRobin(
  items: readonly OfflineSupportCandidate[],
): readonly OfflineSupportCandidate[] {
  const byTier = new Map<number, OfflineSupportCandidate[]>();
  for (const cand of items) {
    const tierKey = cand.tier ?? 0;
    const bucket = byTier.get(tierKey);
    if (bucket !== undefined) {
      bucket.push(cand);
    } else {
      byTier.set(tierKey, [cand]);
    }
  }
  const tierBuckets = [...byTier.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, list]) => list.sort(compareWithinBand));

  const ordered: OfflineSupportCandidate[] = [];
  let offset = 0;
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const bucket of tierBuckets) {
      const item = bucket[offset];
      if (item !== undefined) {
        ordered.push(item);
        if (offset + 1 < bucket.length) {
          remaining = true;
        }
      }
    }
    offset += 1;
  }
  return ordered;
}

function orderNormalsByRelevanceAndTier(
  normals: readonly ScoredCandidate[],
): readonly OfflineSupportCandidate[] {
  const byBand = new Map<number, OfflineSupportCandidate[]>();
  for (const entry of normals) {
    const list = byBand.get(entry.priorityBand);
    if (list !== undefined) {
      list.push(entry.cand);
    } else {
      byBand.set(entry.priorityBand, [entry.cand]);
    }
  }
  const ordered: OfflineSupportCandidate[] = [];
  for (const [, bandList] of [...byBand.entries()].sort((a, b) => b[0] - a[0])) {
    ordered.push(...orderTierBucketsRoundRobin(bandList));
  }
  return ordered;
}

/**
 * Select up to `maxCandidates` supports for CoW evaluation:
 * - Full pool when `eligible.length <= maxCandidates`.
 * - When truncated, pre-ranks candidates by SkillType intersection relevance against the target
 *   active skill's real tags/damage types (`unlockedBy` bonus + relevance score), stratified by
 *   descending Tier round-robin within each relevance band and preserving >=75% quota for normal
 *   supports over Lineage gems, using canonical `name` strictly as the final deterministic tie-breaker.
 */
export function selectCandidateEvaluationPool(
  eligible: readonly OfflineSupportCandidate[],
  maxCandidates: number,
  targetParts: readonly ActiveSkillPartSummary[],
): readonly OfflineSupportCandidate[] {
  if (eligible.length <= maxCandidates) {
    return eligible;
  }
  const targetSkillTypes = collectTargetSkillTypes(targetParts);
  const scoredNormals: ScoredCandidate[] = [];
  const scoredLineages: ScoredCandidate[] = [];

  for (const cand of eligible) {
    const relevanceScore = scoreCandidateRelevance(cand, targetSkillTypes);
    const unlockedBonus = (cand.unlockedBy?.length ?? 0) > 0 ? UNLOCKED_PRIORITY_BONUS : 0;
    const entry: ScoredCandidate = {
      cand,
      relevanceScore,
      priorityBand: unlockedBonus + relevanceScore,
    };
    if (cand.isLineage) {
      scoredLineages.push(entry);
    } else {
      scoredNormals.push(entry);
    }
  }

  const normals = orderNormalsByRelevanceAndTier(scoredNormals);
  const lineages = scoredLineages
    .sort((a, b) => b.priorityBand - a.priorityBand || compareWithinBand(a.cand, b.cand))
    .map((entry) => entry.cand);

  const normalQuota = Math.min(
    normals.length,
    Math.ceil(maxCandidates * NORMAL_SUPPORT_QUOTA_RATIO),
  );
  const pickedNormals = normals.slice(0, normalQuota);
  const remainingAfterNormalQuota = maxCandidates - pickedNormals.length;
  const pickedLineages = lineages.slice(0, remainingAfterNormalQuota);
  const leftoverSlots = maxCandidates - pickedNormals.length - pickedLineages.length;
  const extraNormals =
    leftoverSlots > 0 ? normals.slice(normalQuota, normalQuota + leftoverSlots) : [];

  return [...pickedNormals, ...extraNormals, ...pickedLineages];
}
