// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readStringOr, setOwnProperty } from "@pob4agents/core";

export const DEFAULT_SKILLS_ACTIVE_DETAILS_CAP = 8;
export const DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP = 10;

export const SKILLS_SUGGESTED_FIELDS: readonly string[] = [
  "mainSocketGroup",
  "groups",
  "activeSkillDetails",
  "skillWeaponSets",
  "skillSets",
] as const;

export const SKILLS_SUPPORTS_SUGGESTED_FIELDS: readonly string[] = [
  "skill",
  "baseline",
  "ranked",
  "skippedConflicts",
  "warnings",
] as const;

function slimActiveSkillDetailEntry(
  raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "description" || k === "skillTypes") {
      continue;
    }
    if (
      (k === "inherentQualityStats" ||
        k === "gemlingAltQualityStats" ||
        k === "externalQualitySources" ||
        k === "availableStatSets") &&
      Array.isArray(v) &&
      v.length === 0
    ) {
      continue;
    }
    setOwnProperty(out, k, v);
  }
  return out;
}

function slimSkillWeaponSetEntry(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === false || v === null) {
      continue;
    }
    if (Array.isArray(v) && v.length === 0) {
      continue;
    }
    setOwnProperty(out, k, v);
  }
  return out;
}

export function slimSkillsRpcPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const rawDetails = isUnknownArray(res.activeSkillDetails) ? res.activeSkillDetails : [];
  const sortedDetails = [...rawDetails].sort((a, b) => {
    const aMain = isRecord(a) && a.isMainGroup === true ? 0 : 1;
    const bMain = isRecord(b) && b.isMainGroup === true ? 0 : 1;
    return aMain - bMain;
  });
  const keptDetails = sortedDetails
    .slice(0, DEFAULT_SKILLS_ACTIVE_DETAILS_CAP)
    .map((entry) => (isRecord(entry) ? slimActiveSkillDetailEntry(entry) : entry));
  const truncatedCount = Math.max(0, rawDetails.length - keptDetails.length);

  const rawSws = isUnknownArray(res.skillWeaponSets) ? res.skillWeaponSets : [];
  const slimSws = rawSws.map((entry) => (isRecord(entry) ? slimSkillWeaponSetEntry(entry) : entry));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "activeSkillDetails") {
      setOwnProperty(out, k, keptDetails);
      continue;
    }
    if (k === "skillWeaponSets") {
      setOwnProperty(out, k, slimSws);
      continue;
    }
    setOwnProperty(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwnProperty(out, "truncatedCount", truncatedCount);
    setOwnProperty(out, "suggestedFields", SKILLS_SUGGESTED_FIELDS);
  }
  return out;
}

function slimRankedSupportRow(row: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const name = readStringOr(row, "name");
  const zhCn = readStringOr(row, "zhCn");
  const supportsAll = row.supportsAllParts === true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "zhTw" && (typeof v !== "string" || v.length === 0 || v === zhCn || v === name)) {
      continue;
    }
    if (
      k === "localizedName" &&
      (typeof v !== "string" || v.length === 0 || v === name || v === zhCn)
    ) {
      continue;
    }
    if (k === "supportedPartIndices" && supportsAll) {
      continue;
    }
    if (k === "unlockedBy" && Array.isArray(v) && v.length === 0) {
      continue;
    }
    setOwnProperty(out, k, v);
  }
  return out;
}

export function slimSkillsSupportsRpcPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const rawRanked = isUnknownArray(res.ranked) ? res.ranked : [];
  const keptRanked = rawRanked.map((row) => (isRecord(row) ? slimRankedSupportRow(row) : row));

  const rawConflicts = isUnknownArray(res.skippedConflicts) ? res.skippedConflicts : [];
  const keptConflicts = rawConflicts.slice(0, DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP);
  const conflictsOmitted = Math.max(0, rawConflicts.length - keptConflicts.length);

  const rawSkippedEval = isUnknownArray(res.skippedEval) ? res.skippedEval : [];
  const keptSkippedEval = rawSkippedEval.slice(0, DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP);
  const skippedEvalOmitted = Math.max(0, rawSkippedEval.length - keptSkippedEval.length);

  const truncatedCount = conflictsOmitted + skippedEvalOmitted;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "ranked") {
      setOwnProperty(out, k, keptRanked);
      continue;
    }
    if (k === "skippedConflicts") {
      setOwnProperty(out, k, keptConflicts);
      continue;
    }
    if (k === "skippedEval") {
      setOwnProperty(out, k, keptSkippedEval);
      continue;
    }
    setOwnProperty(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwnProperty(out, "truncatedCount", truncatedCount);
    setOwnProperty(out, "suggestedFields", SKILLS_SUPPORTS_SUGGESTED_FIELDS);
  }
  return out;
}
