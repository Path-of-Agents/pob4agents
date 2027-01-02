// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, ownValue, readNumberOr, setOwnProperty } from "@pob4agents/core";

export const DEFAULT_TREE_PRUNE_SAFE_CAP = 12;
export const DEFAULT_TREE_PRUNE_PROTECTED_CAP = 8;
export const DEFAULT_TREE_RANK_WHEELS_CAP = 10;
export const DEFAULT_TREE_PLAN_SECTION_CAP = 6;
export const DEFAULT_TREE_PLAN_PROTECTED_CAP = 4;
export const DEFAULT_TREE_JEWEL_RADAR_CAP = 12;

export const TREE_PRUNE_SUGGESTED_FIELDS: readonly string[] = [
  "safeCandidates",
  "protectedCandidates",
  "socketSummary",
  "warnings",
] as const;

export const TREE_PRUNE_FALLBACK_SUGGESTED_FIELDS: readonly string[] = [
  "candidates",
  "metric",
  "warnings",
] as const;

export const TREE_RANK_WHEELS_SUGGESTED_FIELDS: readonly string[] = [
  "wheels",
  "metric",
  "warnings",
] as const;

export const TREE_PLAN_SUGGESTED_FIELDS: readonly string[] = [
  "prune",
  "globalPassives",
  "wheels",
  "jewelSockets",
  "healthHints",
  "warnings",
] as const;

export const TREE_JEWEL_RADAR_SUGGESTED_FIELDS: readonly string[] = [
  "candidates",
  "overlapHotspots",
  "r01Disclosure",
  "warnings",
] as const;

function readRecordProp(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> | undefined {
  const val = ownValue(obj, key);
  return isRecord(val) ? val : undefined;
}

function capArrayProp(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  cap: number,
): { readonly kept: readonly unknown[]; readonly omitted: number } {
  const arr = ownValue(obj, key);
  if (!isUnknownArray(arr) || arr.length <= cap) {
    return { kept: isUnknownArray(arr) ? arr : [], omitted: 0 };
  }
  return { kept: arr.slice(0, cap), omitted: arr.length - cap };
}

export function slimTreePruneLivePayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly hasExplicitLimit: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  // Fallback / offline prune payloads carry only `candidates` (without `safeCandidates`).
  if (!Object.hasOwn(res, "safeCandidates")) {
    if (options.hasExplicitLimit) {
      return { ...res };
    }
    const rawCands = isUnknownArray(res.candidates) ? res.candidates : [];
    if (rawCands.length <= DEFAULT_TREE_PRUNE_SAFE_CAP) {
      return { ...res };
    }
    const kept = rawCands.slice(0, DEFAULT_TREE_PRUNE_SAFE_CAP);
    return {
      ...res,
      candidates: kept,
      truncatedCount: rawCands.length - kept.length,
      suggestedFields: TREE_PRUNE_FALLBACK_SUGGESTED_FIELDS,
    };
  }

  const rawSafe = isUnknownArray(res.safeCandidates) ? res.safeCandidates : [];
  const rawProt = isUnknownArray(res.protectedCandidates) ? res.protectedCandidates : [];
  const safeCap = options.hasExplicitLimit ? rawSafe.length : DEFAULT_TREE_PRUNE_SAFE_CAP;
  const keptSafe = rawSafe.slice(0, safeCap);
  const keptProt = rawProt.slice(0, DEFAULT_TREE_PRUNE_PROTECTED_CAP);

  const safeTotal = Math.max(rawSafe.length, Math.trunc(readNumberOr(res, "safeTotalCount", 0)));
  const protTotal = Math.max(
    rawProt.length,
    Math.trunc(readNumberOr(res, "protectedTotalCount", 0)),
  );
  const safeOmitted = options.hasExplicitLimit
    ? Math.max(0, rawSafe.length - keptSafe.length)
    : Math.max(0, safeTotal - keptSafe.length);
  const protOmitted = Math.max(0, protTotal - keptProt.length);
  const truncatedCount = safeOmitted + protOmitted;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    // Omit duplicate `candidates` alias alongside `safeCandidates`/`protectedCandidates` when `!full`.
    if (k === "candidates") {
      continue;
    }
    if (k === "safeCandidates") {
      setOwnProperty(out, k, keptSafe);
      continue;
    }
    if (k === "protectedCandidates") {
      setOwnProperty(out, k, keptProt);
      continue;
    }
    if (k === "safeCount") {
      setOwnProperty(out, k, keptSafe.length);
      continue;
    }
    if (k === "protectedCount") {
      setOwnProperty(out, k, keptProt.length);
      continue;
    }
    setOwnProperty(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwnProperty(out, "truncatedCount", truncatedCount);
    setOwnProperty(out, "suggestedFields", TREE_PRUNE_SUGGESTED_FIELDS);
  }
  return out;
}

export function slimTreeRankWheelsPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly hasExplicitLimit: boolean },
): Record<string, unknown> {
  if (options.full || options.hasExplicitLimit) {
    return { ...res };
  }
  const rawWheels = isUnknownArray(res.wheels) ? res.wheels : [];
  if (rawWheels.length <= DEFAULT_TREE_RANK_WHEELS_CAP) {
    return { ...res };
  }
  const kept = rawWheels.slice(0, DEFAULT_TREE_RANK_WHEELS_CAP);
  const truncatedCount = rawWheels.length - kept.length;
  return {
    ...res,
    wheels: kept,
    truncatedCount,
    suggestedFields: TREE_RANK_WHEELS_SUGGESTED_FIELDS,
  };
}

export function slimTreePlanPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly hasExplicitLimit: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  let truncatedCount = 0;
  const out: Record<string, unknown> = { ...res };
  const sectionCap = options.hasExplicitLimit
    ? Number.POSITIVE_INFINITY
    : DEFAULT_TREE_PLAN_SECTION_CAP;
  const protCap = DEFAULT_TREE_PLAN_PROTECTED_CAP;

  const pruneSec = readRecordProp(res, "prune");
  if (pruneSec !== undefined) {
    const safeRes = capArrayProp(pruneSec, "safe", sectionCap);
    const protRes = capArrayProp(pruneSec, "protected", protCap);
    truncatedCount += safeRes.omitted + protRes.omitted;
    if (safeRes.omitted > 0 || protRes.omitted > 0) {
      out.prune = {
        ...pruneSec,
        safe: safeRes.kept,
        protected: protRes.kept,
      };
    }
  }

  const globalSec = readRecordProp(res, "globalPassives");
  if (globalSec !== undefined && !options.hasExplicitLimit) {
    const nearRes = capArrayProp(globalSec, "near", sectionCap);
    const midRes = capArrayProp(globalSec, "mid", sectionCap);
    const farRes = capArrayProp(globalSec, "far", sectionCap);
    truncatedCount += nearRes.omitted + midRes.omitted + farRes.omitted;
    if (nearRes.omitted > 0 || midRes.omitted > 0 || farRes.omitted > 0) {
      out.globalPassives = {
        ...globalSec,
        near: nearRes.kept,
        mid: midRes.kept,
        far: farRes.kept,
      };
    }
  }

  const wheelsSec = readRecordProp(res, "wheels");
  if (wheelsSec !== undefined && !options.hasExplicitLimit) {
    const wheelsRes = capArrayProp(wheelsSec, "wheels", sectionCap);
    truncatedCount += wheelsRes.omitted;
    if (wheelsRes.omitted > 0) {
      out.wheels = { ...wheelsSec, wheels: wheelsRes.kept };
    }
  }

  const socketsSec = readRecordProp(res, "jewelSockets");
  if (socketsSec !== undefined && !options.hasExplicitLimit) {
    const sockRes = capArrayProp(socketsSec, "sockets", sectionCap);
    truncatedCount += sockRes.omitted;
    if (sockRes.omitted > 0) {
      out.jewelSockets = { ...socketsSec, sockets: sockRes.kept };
    }
  }

  if (truncatedCount > 0) {
    out.truncatedCount = truncatedCount;
    out.suggestedFields = TREE_PLAN_SUGGESTED_FIELDS;
  }
  return out;
}

export function slimTreeJewelRadarPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly hasExplicitTopStage2: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const rawCands = isUnknownArray(res.candidates) ? res.candidates : [];
  const cap = options.hasExplicitTopStage2 ? rawCands.length : DEFAULT_TREE_JEWEL_RADAR_CAP;
  const keptCands = rawCands.slice(0, cap);
  const truncatedCount = Math.max(0, rawCands.length - keptCands.length);

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    // Omit redundant `tradeDescriptors` copy (each candidate carries `tradeQuery`).
    if (k === "tradeDescriptors" && Object.hasOwn(res, "candidates")) {
      continue;
    }
    if (k === "candidates") {
      setOwnProperty(out, k, keptCands);
      continue;
    }
    setOwnProperty(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwnProperty(out, "truncatedCount", truncatedCount);
    setOwnProperty(out, "suggestedFields", TREE_JEWEL_RADAR_SUGGESTED_FIELDS);
  }
  return out;
}
