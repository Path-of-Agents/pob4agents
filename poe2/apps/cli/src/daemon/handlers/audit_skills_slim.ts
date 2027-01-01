// SPDX-License-Identifier: GPL-3.0-only
import {
  isPrototypePollutionKey,
  isRecord,
  isUnknownArray,
  ownValue,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { RunicWardDiagnosticSchema } from "@pob4agents/schema";

export const DEFAULT_AUDIT_IMPACTFUL_RED_TEXT_CAP = 8;
export const DEFAULT_AUDIT_MISSED_QUEST_CAP = 1;
export const DEFAULT_AUDIT_FINDINGS_CAP = 12;
export const DEFAULT_SKILLS_ACTIVE_DETAILS_CAP = 8;
export const DEFAULT_SKILLS_SUPPORTS_RANKED_CAP = 20;
export const DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP = 10;

export const AUDIT_SUGGESTED_FIELDS: readonly string[] = [
  "redTextGate",
  "findings",
  "resistances",
  "dehydration",
  "unsupportedMods",
  "warnings",
] as const;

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

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  warning: 1,
  advisory: 2,
  info: 3,
};

const QUEST_CATEGORY_RANK: Readonly<Record<string, number>> = {
  skill_points: 0,
  spirit: 1,
  resistance: 2,
  life: 3,
  choice: 4,
};

const AUDIT_SECONDARY_BLOBS: ReadonlySet<string> = new Set([
  "tabulateAttribution",
  "crossbow",
  "charmBloat",
  "bondedRunes",
  "pinnacleBuildup",
  "armour",
  "deflection",
  "block",
  "conversion",
]);

function setOwn(out: Record<string, unknown>, key: string, value: unknown): void {
  if (isPrototypePollutionKey(key)) {
    return;
  }
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function readRecordProp(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> | undefined {
  const val = ownValue(obj, key);
  return isRecord(val) ? val : undefined;
}

export function hasEngineDiagnosticProblem(diag: unknown): boolean {
  if (!isRecord(diag)) {
    return false;
  }
  if (isUnknownArray(diag.engineWarnings) && diag.engineWarnings.length > 0) {
    return true;
  }
  const wardParsed = RunicWardDiagnosticSchema.safeParse(ownValue(diag, "runicWardModel"));
  if (
    wardParsed.success &&
    (wardParsed.data.status === "legacy" || wardParsed.data.status === "unknown")
  ) {
    return true;
  }
  const shield = readRecordProp(diag, "mainOutputShield");
  if (shield !== undefined) {
    if (shield.triggered === true || shield.installed === false) {
      return true;
    }
    const status = readStringOr(shield, "status");
    if (status.length > 0 && status !== "healthy") {
      return true;
    }
  }
  const erShield = readRecordProp(diag, "entwinedRealitiesShield");
  if (erShield !== undefined) {
    const erReason = readStringOr(erShield, "reason").trim();
    if (
      erReason === "upstream_below_very_large" ||
      erReason === "upstream_radius_unreadable" ||
      readStringOr(erShield, "warning").trim().length > 0
    ) {
      return true;
    }
  }
  const detector = readRecordProp(diag, "missingBaseDetector");
  return (
    detector !== undefined &&
    (detector.installed === false || Math.trunc(readNumberOr(detector, "droppedCount", 0)) > 0)
  );
}

function compactFindingDetailsRecord(
  details: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (isPrototypePollutionKey(k)) continue;
    if (Array.isArray(v)) {
      const hasObjectItems = v.some((item) => isRecord(item));
      if (hasObjectItems && v.length > 0) {
        setOwn(out, `${k}Count`, v.length);
        continue;
      }
      if (v.length > 3) {
        setOwn(out, k, v.slice(0, 3));
        setOwn(out, `${k}Truncated`, v.length - 3);
        continue;
      }
    }
    if (isRecord(v) && Buffer.byteLength(JSON.stringify(v), "utf8") > 160) {
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

function slimFindingsList(rawFindings: unknown): {
  readonly findings: readonly unknown[];
  readonly truncated: number;
} {
  if (!isUnknownArray(rawFindings)) {
    return { findings: [], truncated: 0 };
  }
  const indexed = rawFindings.map((item, idx) => {
    const sev = isRecord(item) ? readStringOr(item, "severity", "info").toLowerCase() : "info";
    return { item, idx, rank: ownValue(SEVERITY_RANK, sev) ?? 9 };
  });
  indexed.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  const kept = indexed.slice(0, DEFAULT_AUDIT_FINDINGS_CAP).map((entry) => {
    const item = entry.item;
    if (!isRecord(item) || !isRecord(item.details)) {
      return item;
    }
    const compact = compactFindingDetailsRecord(item.details);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (k === "details") continue;
      setOwn(out, k, v);
    }
    if (Object.keys(compact).length > 0) {
      setOwn(out, "details", compact);
    }
    return out;
  });
  return {
    findings: kept,
    truncated: Math.max(0, rawFindings.length - kept.length),
  };
}

function slimUnsupportedModsRecord(
  raw: unknown,
  allRed: boolean,
): { readonly value: unknown; readonly truncated: number } {
  if (allRed || !isRecord(raw) || !isUnknownArray(raw.impactful)) {
    return { value: raw, truncated: 0 };
  }
  if (raw.impactful.length <= DEFAULT_AUDIT_IMPACTFUL_RED_TEXT_CAP) {
    return { value: raw, truncated: 0 };
  }
  const truncated = raw.impactful.length - DEFAULT_AUDIT_IMPACTFUL_RED_TEXT_CAP;
  return {
    value: {
      ...raw,
      impactful: raw.impactful.slice(0, DEFAULT_AUDIT_IMPACTFUL_RED_TEXT_CAP),
      truncatedCount: truncated,
    },
    truncated,
  };
}

function slimQuestRewardsRecord(raw: unknown): {
  readonly value: unknown;
  readonly truncated: number;
} {
  if (!isRecord(raw) || !isUnknownArray(raw.missedRewards)) {
    return { value: raw, truncated: 0 };
  }
  const sorted = [...raw.missedRewards].sort((a, b) => {
    const catA = isRecord(a) ? readStringOr(a, "category") : "";
    const catB = isRecord(b) ? readStringOr(b, "category") : "";
    const ra = ownValue(QUEST_CATEGORY_RANK, catA) ?? 9;
    const rb = ownValue(QUEST_CATEGORY_RANK, catB) ?? 9;
    if (ra !== rb) return ra - rb;
    const keyA = isRecord(a) ? readStringOr(a, "key") : "";
    const keyB = isRecord(b) ? readStringOr(b, "key") : "";
    return keyA.localeCompare(keyB);
  });
  const kept = sorted.slice(0, DEFAULT_AUDIT_MISSED_QUEST_CAP);
  const missedTrunc = Math.max(0, sorted.length - kept.length);
  const logbookTrunc = isUnknownArray(raw.missedLogbookBoons) ? raw.missedLogbookBoons.length : 0;
  const totalTrunc = missedTrunc + logbookTrunc;
  if (totalTrunc === 0) {
    return { value: raw, truncated: 0 };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "missedLogbookBoons") continue;
    setOwn(out, k, k === "missedRewards" ? kept : v);
  }
  setOwn(out, "truncatedCount", totalTrunc);
  return { value: out, truncated: totalTrunc };
}

function slimManaCurveRecord(raw: unknown): {
  readonly value: unknown;
  readonly truncated: number;
} {
  if (!isRecord(raw) || !isUnknownArray(raw.curve) || raw.curve.length <= 1) {
    return { value: raw, truncated: 0 };
  }
  const firstOom = typeof raw.firstOomLevelDelta === "number" ? raw.firstOomLevelDelta : 0;
  const preferred =
    raw.curve.find((pt) => isRecord(pt) && pt.levelDelta === firstOom) ??
    raw.curve.find((pt) => isRecord(pt) && pt.levelDelta === 0) ??
    raw.curve[0];
  const kept = preferred !== undefined ? [preferred] : [];
  const truncated = Math.max(0, raw.curve.length - kept.length);
  return {
    value: {
      ...raw,
      curve: kept,
      ...(truncated > 0 ? { truncatedCount: truncated } : {}),
    },
    truncated,
  };
}

function slimAuditDehydration(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "scenarios" && isRecord(v)) {
      const compactScenarios: Record<string, unknown> = {};
      for (const keepKey of ["asLoaded", "PinnacleSustained", "fullBuffedCeiling"] as const) {
        if (Object.hasOwn(v, keepKey)) {
          setOwn(compactScenarios, keepKey, ownValue(v, keepKey));
        }
      }
      setOwn(out, k, compactScenarios);
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

function slimAuditEsChaosCi(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (raw.isCI === true || raw.chaosImmune === true) {
    return { ...raw };
  }
  const out: Record<string, unknown> = { isCI: false, chaosImmune: false };
  if (typeof raw.energyShield === "number" && raw.energyShield > 0) {
    out.energyShield = raw.energyShield;
  }
  if (typeof raw.chaosResist === "number") {
    out.chaosResist = raw.chaosResist;
  }
  return out;
}

function slimAuditWeaponSetSwap(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const ws2Empty = raw.ws2Empty === true && raw.ws3Populated !== true;
  const hasSwapRisk =
    !ws2Empty &&
    (raw.hasSwapSpiritDrop === true ||
      raw.hasSwapAttrRedText === true ||
      raw.introducesNewAttrDeficit === true ||
      raw.introducesSpiritDeficit === true ||
      raw.disablesAuraOnSwap === true);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!hasSwapRisk && (k === "ws1" || k === "ws2" || k === "ws3")) {
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

function isActiveEnemyEleResists(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if (raw.hasInversion === true || readNumberOr(raw, "elementalPenetration", 0) > 0) {
    return true;
  }
  if (
    (isUnknownArray(raw.activeExposureSources) && raw.activeExposureSources.length > 0) ||
    (isUnknownArray(raw.activeCurseSources) && raw.activeCurseSources.length > 0)
  ) {
    return true;
  }
  const pen = readRecordProp(raw, "penetration");
  return (
    pen !== undefined &&
    (readNumberOr(pen, "Fire", 0) > 0 ||
      readNumberOr(pen, "Cold", 0) > 0 ||
      readNumberOr(pen, "Lightning", 0) > 0)
  );
}

export function slimAuditRpcPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly allRed: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const unsup = slimUnsupportedModsRecord(ownValue(res, "unsupportedMods"), options.allRed);
  const quest = slimQuestRewardsRecord(ownValue(res, "questRewards"));
  const mana = slimManaCurveRecord(ownValue(res, "manaSustainability"));
  const findingsSlim = slimFindingsList(ownValue(res, "findings"));
  const truncatedCount =
    unsup.truncated + quest.truncated + mana.truncated + findingsSlim.truncated;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    if (AUDIT_SECONDARY_BLOBS.has(k)) {
      continue;
    }
    if (k === "engineDiagnostics") {
      if (hasEngineDiagnosticProblem(v)) {
        setOwn(out, k, v);
      }
      continue;
    }
    if (k === "partialCalc") {
      if (isRecord(v) && v.isPartial === true) {
        setOwn(out, k, v);
      }
      continue;
    }
    if (k === "enemyEleResists") {
      if (isActiveEnemyEleResists(v)) {
        setOwn(out, k, v);
      }
      continue;
    }
    if (k === "esChaosCi" && isRecord(v)) {
      setOwn(out, k, slimAuditEsChaosCi(v));
      continue;
    }
    if (k === "dehydration" && isRecord(v)) {
      setOwn(out, k, slimAuditDehydration(v));
      continue;
    }
    if (k === "weaponSetSwapAudit" && isRecord(v)) {
      setOwn(out, k, slimAuditWeaponSetSwap(v));
      continue;
    }
    if (k === "unsupportedMods") {
      setOwn(out, k, unsup.value);
      continue;
    }
    if (k === "questRewards") {
      setOwn(out, k, quest.value);
      continue;
    }
    if (k === "manaSustainability") {
      setOwn(out, k, mana.value);
      continue;
    }
    if (k === "findings") {
      setOwn(out, k, findingsSlim.findings);
      continue;
    }
    setOwn(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwn(out, "truncatedCount", truncatedCount);
    setOwn(out, "suggestedFields", AUDIT_SUGGESTED_FIELDS);
  }
  return out;
}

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
    setOwn(out, k, v);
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
    setOwn(out, k, v);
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
      setOwn(out, k, keptDetails);
      continue;
    }
    if (k === "skillWeaponSets") {
      setOwn(out, k, slimSws);
      continue;
    }
    setOwn(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwn(out, "truncatedCount", truncatedCount);
    setOwn(out, "suggestedFields", SKILLS_SUGGESTED_FIELDS);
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
    setOwn(out, k, v);
  }
  return out;
}

export function slimSkillsSupportsRpcPayload(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full: boolean; readonly hasExplicitTop: boolean },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const rawRanked = isUnknownArray(res.ranked) ? res.ranked : [];
  const rankedCap = options.hasExplicitTop ? rawRanked.length : DEFAULT_SKILLS_SUPPORTS_RANKED_CAP;
  const keptRanked = rawRanked
    .slice(0, rankedCap)
    .map((row) => (isRecord(row) ? slimRankedSupportRow(row) : row));
  const rankedOmitted = Math.max(0, rawRanked.length - keptRanked.length);

  const rawConflicts = isUnknownArray(res.skippedConflicts) ? res.skippedConflicts : [];
  const keptConflicts = rawConflicts.slice(0, DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP);
  const conflictsOmitted = Math.max(0, rawConflicts.length - keptConflicts.length);

  const rawSkippedEval = isUnknownArray(res.skippedEval) ? res.skippedEval : [];
  const keptSkippedEval = rawSkippedEval.slice(0, DEFAULT_SKILLS_SUPPORTS_SKIPPED_CAP);
  const skippedEvalOmitted = Math.max(0, rawSkippedEval.length - keptSkippedEval.length);

  const truncatedCount = rankedOmitted + conflictsOmitted + skippedEvalOmitted;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "ranked") {
      setOwn(out, k, keptRanked);
      continue;
    }
    if (k === "skippedConflicts") {
      setOwn(out, k, keptConflicts);
      continue;
    }
    if (k === "skippedEval") {
      setOwn(out, k, keptSkippedEval);
      continue;
    }
    setOwn(out, k, v);
  }
  if (truncatedCount > 0) {
    setOwn(out, "truncatedCount", truncatedCount);
    setOwn(out, "suggestedFields", SKILLS_SUPPORTS_SUGGESTED_FIELDS);
  }
  return out;
}
