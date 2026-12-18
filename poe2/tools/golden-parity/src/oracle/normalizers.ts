// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "../types.js";

function asArray(val: unknown): readonly unknown[] {
  return Array.isArray(val) ? val : [];
}

function projectModSummary(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) {
    return null;
  }
  return {
    rawText: raw.rawText ?? null,
    modId: raw.modId ?? null,
    affixSide: raw.affixSide ?? null,
    sourcePool: raw.sourcePool ?? null,
    familyId: raw.familyId ?? null,
    displayTier: raw.displayTier ?? null,
    requiredLevel: raw.requiredLevel ?? null,
    isCrafted: raw.isCrafted ?? false,
    fractured: raw.fractured ?? false,
    isDesecrated: raw.isDesecrated ?? false,
    resolved: raw.resolved ?? false,
    weightConfidence: raw.weightConfidence ?? null,
  };
}

const PRODUCT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
export const PRODUCT_VERSION_PLACEHOLDER = "<version>";

/**
 * The product's own version changes with every release, so parity pins its shape and not its
 * value: a well-formed version becomes the placeholder on both sides, anything else is kept and
 * fails the comparison.
 */
export function maskProductVersion(version: unknown): unknown {
  return typeof version === "string" && PRODUCT_VERSION_RE.test(version)
    ? PRODUCT_VERSION_PLACEHOLDER
    : version;
}

/** `json` with its top-level `version` masked; any other value is returned as it is. */
export function maskProductVersionField(json: unknown): unknown {
  return isRecord(json) && Object.hasOwn(json, "version")
    ? { ...json, version: maskProductVersion(json.version) }
    : json;
}

export function normalizeVersionOutput(stdout: string, json: unknown): Record<string, unknown> {
  // A JSON answer is judged by its `version` field alone: falling back to the text here would
  // let a renamed or nested version pass on any version-shaped number in the output.
  if (isRecord(json)) {
    return {
      name: typeof json.name === "string" ? json.name : "pob2",
      version: maskProductVersion(json.version),
    };
  }
  const match = /\b(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)\b/.exec(stdout);
  return {
    name: stdout.toLowerCase().includes("pob2") ? "pob2" : "unknown",
    version: maskProductVersion(match?.[1] ?? stdout.trim()),
  };
}

export function normalizeCraftInspect(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) {
    return null;
  }
  const slots = isRecord(json.slots) ? json.slots : null;
  const openPrefixes =
    typeof json.openPrefixes === "number" ? json.openPrefixes : (slots?.openPrefixes ?? null);
  const openSuffixes =
    typeof json.openSuffixes === "number" ? json.openSuffixes : (slots?.openSuffixes ?? null);
  const maxPrefixes =
    typeof json.maxPrefixes === "number" ? json.maxPrefixes : (slots?.maxPrefixes ?? null);
  const maxSuffixes =
    typeof json.maxSuffixes === "number" ? json.maxSuffixes : (slots?.maxSuffixes ?? null);

  const craftedSlot = isRecord(json.craftedSlot) ? json.craftedSlot : null;
  const craftedModCount =
    typeof json.craftedModCount === "number"
      ? json.craftedModCount
      : typeof craftedSlot?.count === "number"
        ? craftedSlot.count
        : typeof craftedSlot?.used === "number"
          ? craftedSlot.used
          : null;

  const whittling = isRecord(json.whittlingPreview) ? json.whittlingPreview : null;
  const whittlingTargetIds =
    whittling !== null
      ? asArray(whittling.targets)
          .map((t) => (isRecord(t) && typeof t.modId === "string" ? t.modId : ""))
          .filter((id) => id.length > 0)
          .sort()
      : [];

  return {
    ok: json.ok ?? null,
    game: json.game ?? null,
    patch: json.patch ?? null,
    rarity: json.rarity ?? null,
    itemName: json.itemName ?? null,
    baseType: json.baseType ?? null,
    baseSlug: json.baseSlug ?? null,
    ilvl: json.ilvl ?? null,
    quality: json.quality ?? 0,
    corrupted: json.corrupted ?? false,
    sanctified: json.sanctified ?? false,
    maxPrefixes,
    maxSuffixes,
    openPrefixes,
    openSuffixes,
    craftedModCount,
    isLegal055: json.isLegal055 ?? null,
    prefixes: asArray(json.prefixes)
      .map(projectModSummary)
      .filter((x): x is Record<string, unknown> => x !== null),
    suffixes: asArray(json.suffixes)
      .map(projectModSummary)
      .filter((x): x is Record<string, unknown> => x !== null),
    whittlingMinReqLevel: whittling?.minRequiredLevel ?? null,
    whittlingIsTied: whittling?.isTied ?? null,
    whittlingTargetIds,
  };
}

export function normalizeCraftOdds(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) {
    return null;
  }
  const evalObj = isRecord(json.evaluation) ? json.evaluation : null;
  const tiers = asArray(json.matchedTiers)
    .filter(isRecord)
    .map((t) => ({
      modId: t.modId ?? null,
      tier: t.tier ?? null,
      ilvlReq: t.ilvlReq ?? null,
      valueRange: t.valueRange ?? null,
      statText: t.statText ?? null,
      weight: t.weight ?? null,
      probability: t.probability ?? null,
    }));

  return {
    ok: json.ok ?? null,
    game: json.game ?? null,
    patch: json.patch ?? null,
    base: json.base ?? null,
    ilvl: json.ilvl ?? null,
    matchedTiers: tiers,
    evaluation:
      evalObj === null
        ? null
        : {
            lever: evalObj.lever ?? null,
            omens: evalObj.omens ?? [],
            hitProbability: evalObj.hitProbability ?? null,
            targetWeight: evalObj.targetWeight ?? null,
            eligiblePoolWeight: evalObj.eligiblePoolWeight ?? null,
            collateralRemoveProbability: evalObj.collateralRemoveProbability ?? null,
            weightConfidence: evalObj.weightConfidence ?? null,
            notes: evalObj.notes ?? null,
          },
  };
}

export function normalizeCraftPlan(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) {
    return null;
  }
  const steps = asArray(json.policySteps)
    .filter(isRecord)
    .map((s) => ({
      step: typeof s.step === "number" ? s.step : (s.stepIndex ?? null),
      stage: s.stage ?? null,
      action: s.action ?? null,
      omens: s.omens ?? [],
      stepCostEx: s.stepCostEx ?? null,
      hitProbability: s.hitProbability ?? null,
    }));
  const candidates = asArray(json.candidateActions)
    .filter(isRecord)
    .map((a) => ({
      lever: a.lever ?? null,
      omens: a.omens ?? [],
      stepCostEx: a.stepCostEx ?? null,
      hitProbability: a.hitProbability ?? null,
      expectedCostPerHitEx: a.expectedCostPerHitEx ?? null,
      weightConfidence: a.weightConfidence ?? null,
    }));

  return {
    ok: json.ok ?? null,
    game: json.game ?? null,
    patch: json.patch ?? null,
    baseType: json.baseType ?? null,
    baseSlug: json.baseSlug ?? null,
    ilvl: json.ilvl ?? null,
    targets: json.targets ?? [],
    mdpStatesSolved: json.mdpStatesSolved ?? null,
    mdpIterations: json.mdpIterations ?? null,
    recommendation: json.recommendation ?? null,
    weightConfidence: json.weightConfidence ?? null,
    usedFallbackPrices: json.usedFallbackPrices ?? null,
    expectedCostEx: json.expectedCostEx ?? null,
    p50CostEx: json.p50CostEx ?? null,
    p80CostEx: json.p80CostEx ?? null,
    p95CostEx: json.p95CostEx ?? null,
    restartRate: json.restartRate ?? null,
    policySteps: steps,
    candidateActions: candidates,
  };
}

export function normalizeSpiritPack(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) {
    return null;
  }
  const selected = asArray(json.selected)
    .filter(isRecord)
    .map((item) => ({
      id: typeof item.id === "string" ? item.id : (item.optionId ?? null),
      group: typeof item.group === "string" ? item.group : (item.choiceGroup ?? null),
      kind: item.kind ?? null,
      label: item.label ?? null,
      spirit: typeof item.spirit === "number" ? item.spirit : (item.spiritDelta ?? null),
      deltaDps: item.deltaDps ?? null,
      deltaEhp: item.deltaEhp ?? null,
      valueScore: item.valueScore ?? null,
    }));

  return {
    ok: json.ok ?? null,
    game: json.game ?? null,
    stage: json.stage ?? null,
    mode: json.mode ?? null,
    targetSpirit: json.targetSpirit ?? null,
    achievedSpirit: json.achievedSpirit ?? null,
    remainingDeficit: json.remainingDeficit ?? null,
    evalMode: json.evalMode ?? null,
    applied: json.applied ?? null,
    selected,
  };
}

export function normalizeGroundOutput(json: unknown): Record<string, unknown> | null {
  if (!isRecord(json)) {
    return null;
  }
  const cards = asArray(json.cards)
    .filter(isRecord)
    .map((c) => ({
      slug: c.slug ?? null,
      title: c.title ?? null,
      category: c.category ?? null,
      patchVerified: c.patchVerified ?? null,
    }));

  return {
    ok: json.ok ?? null,
    game: json.game ?? null,
    patch: json.patch ?? null,
    query: json.query ?? null,
    normalizedQuery: json.normalizedQuery ?? null,
    count: json.count ?? null,
    cards,
  };
}
