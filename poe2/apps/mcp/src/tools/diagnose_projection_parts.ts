// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue } from "@pob4agents/core";
import type {
  DiagnoseCookbookNote,
  DiagnoseFinding,
  RedTextModEntry,
  RedTextNativeConfigHint,
  UnsupportedModsAudit,
} from "@pob4agents/schema";

const INSPECT_DRILLDOWN_HINT =
  "Use poe2_inspect_build(view='items'|'skills'|'tree'|'sets'|'config'|'notes') for full gear, ascendancy/keystone text, active skill inherent quality, or multi-set lists." as const;

const SEVERITY_RANK: ReadonlyMap<string, number> = new Map([
  ["critical", 0],
  ["warning", 1],
  ["advisory", 2],
  ["info", 3],
]);

export interface CompactFinding {
  readonly category: string;
  readonly severity: DiagnoseFinding["severity"];
  readonly code?: string;
  readonly message: string;
}

interface CompactImpactfulEntry {
  readonly sourceKind: RedTextModEntry["sourceKind"];
  readonly slot?: string;
  readonly sourceName: string;
  readonly sourceNameZh?: string;
  readonly line: string;
  readonly directionHint: RedTextModEntry["directionHint"];
  readonly nativeConfigHints?: readonly RedTextNativeConfigHint[];
}

export function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function truncateUtf8Plain(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  let bytes = 0;
  let cut = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > budget) {
      break;
    }
    bytes += chBytes;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

function compactCoreSuspect(
  entry: RedTextModEntry,
  includeImpactSummary = true,
): Record<string, unknown> {
  return {
    kind: entry.kind,
    sourceKind: entry.sourceKind,
    ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
    sourceName: entry.sourceName,
    ...(entry.sourceNameZh !== undefined ? { sourceNameZh: entry.sourceNameZh } : {}),
    ...(entry.weaponSet !== undefined ? { weaponSet: entry.weaponSet } : {}),
    ...(entry.inWeaponSetActive !== undefined
      ? { inWeaponSetActive: entry.inWeaponSetActive }
      : {}),
    line: entry.line,
    ...(entry.lines !== undefined ? { lines: entry.lines } : {}),
    ...(entry.untranslatedLineCount !== undefined
      ? { untranslatedLineCount: entry.untranslatedLineCount }
      : {}),
    ...(entry.cookbookSlug !== undefined ? { cookbookSlug: entry.cookbookSlug } : {}),
    ...(entry.gateQuestion !== undefined ? { gateQuestion: entry.gateQuestion } : {}),
    ...(entry.gateQuestionZh !== undefined ? { gateQuestionZh: entry.gateQuestionZh } : {}),
    affectedDimensions: entry.affectedDimensions,
    directionHint: entry.directionHint,
    ...(includeImpactSummary ? { impactSummary: entry.impactSummary } : {}),
    ...(entry.nativeConfigHints !== undefined
      ? { nativeConfigHints: entry.nativeConfigHints }
      : {}),
  };
}

function compactImpactfulEntry(entry: RedTextModEntry): CompactImpactfulEntry {
  return {
    sourceKind: entry.sourceKind,
    ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
    sourceName: entry.sourceName,
    ...(entry.sourceNameZh !== undefined ? { sourceNameZh: entry.sourceNameZh } : {}),
    line: truncateUtf8Plain(entry.line, 160),
    directionHint: entry.directionHint,
    ...(entry.nativeConfigHints !== undefined
      ? { nativeConfigHints: entry.nativeConfigHints }
      : {}),
  };
}

export function compactUnsupportedMods(
  unsupported: UnsupportedModsAudit,
  maxImpactfulSummary: number,
  options: {
    readonly includeImpactSummary: boolean;
    readonly includeHintsAndNotice: boolean;
  },
): Record<string, unknown> {
  const impactfulSummary =
    maxImpactfulSummary > 0
      ? unsupported.impactful.slice(0, maxImpactfulSummary).map(compactImpactfulEntry)
      : [];
  return {
    totalRawCount: unsupported.totalRawCount,
    filteredLowNoiseCount: unsupported.filteredLowNoiseCount,
    lowRelevanceCount: unsupported.lowRelevanceCount,
    gate: unsupported.gate,
    coreSuspects: unsupported.coreSuspects.map((entry) =>
      compactCoreSuspect(entry, options.includeImpactSummary),
    ),
    impactfulCount: unsupported.impactful.length,
    ...(impactfulSummary.length > 0 ? { impactfulSummary } : {}),
    ...(options.includeHintsAndNotice
      ? {
          guardrailNotice: unsupported.guardrailNotice,
          inspectHint: INSPECT_DRILLDOWN_HINT,
        }
      : {}),
  };
}

export function compactCookbookNotes(
  notes: readonly DiagnoseCookbookNote[],
  limit: number,
): readonly Record<string, unknown>[] {
  if (limit <= 0 || notes.length === 0) {
    return [];
  }
  return notes.slice(0, limit).map((note) => ({
    slug: note.slug,
    title: note.title,
    titleZh: note.titleZh,
    summary: truncateUtf8Plain(note.summary, 280),
    summaryZh: truncateUtf8Plain(note.summaryZh, 240),
    category: note.category,
    patchVerified: note.patchVerified,
    stale: note.stale,
    ...(note.staleNotice !== undefined ? { staleNotice: note.staleNotice } : {}),
    ...(note.staleNoticeZh !== undefined ? { staleNoticeZh: note.staleNoticeZh } : {}),
    ...(note.downgradedFromGate === true ? { downgradedFromGate: true } : {}),
    matchedBy: note.matchedBy,
  }));
}

const DEHYDRATION_SCENARIO_KEYS = [
  "dps",
  "dpsKey",
  "totalEhp",
  "spirit",
  "spiritUnreserved",
  "physMaxHit",
  "eleMinMaxHit",
  "chaosMaxHit",
  "chaosImmune",
] as const;

const SPIRIT_RESERVATION_KEYS = [
  "groupIndex",
  "name",
  "nameZh",
  "reservedFlat",
  "totalGroupReservedFlat",
  "reservedPercent",
  "noReservation",
  "fromItem",
  "sourceSlot",
] as const;

function pickOwnKeys(
  raw: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const val = ownValue(raw, key);
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

export function compactDehydration(
  raw: Readonly<Record<string, unknown>>,
  includeNotes: boolean,
): Record<string, unknown> {
  const out = pickOwnKeys(raw, [
    "flagged",
    "dpsInflationRatio",
    "ehpInflationRatio",
    "rawPrimaryDps",
    "dehydratedPrimaryDps",
    "rawTotalEhp",
    "dehydratedTotalEhp",
    "inflatedStats",
    "preservedQuestRewards",
    "preservedResistancePenalty",
    "strippedCharmAndUtopiaBloat",
  ]);
  const rawScenarios = ownValue(raw, "scenarios");
  if (isRecord(rawScenarios)) {
    const scenarioNames = includeNotes
      ? (["Raw", "PinnacleSustained", "Burst", "WorstHit"] as const)
      : (["Raw", "PinnacleSustained"] as const);
    const scenarios: Record<string, unknown> = {};
    for (const scName of scenarioNames) {
      const scVal = ownValue(rawScenarios, scName);
      if (!isRecord(scVal)) continue;
      const compactSc = pickOwnKeys(scVal, DEHYDRATION_SCENARIO_KEYS);
      if (Object.keys(compactSc).length > 0) {
        scenarios[scName] = compactSc;
      }
    }
    if (Object.keys(scenarios).length > 0) {
      out.scenarios = scenarios;
    }
  }
  const notes = includeNotes ? ownValue(raw, "notes") : undefined;
  if (Array.isArray(notes)) {
    const cleanNotes = notes
      .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
      .slice(0, 4)
      .map((n) => truncateUtf8Plain(n, 160));
    if (cleanNotes.length > 0) {
      out.notes = cleanNotes;
    }
  }
  return out;
}

export function compactSpiritAudit(
  raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out = pickOwnKeys(raw, [
    "total",
    "unreserved",
    "demanded",
    "overloaded",
    "spiritTotal",
    "spiritReserved",
    "spiritUnreserved",
    "overReserved",
    "flagged",
    "status",
    "weaponSet1Unreserved",
    "weaponSet2Unreserved",
  ]);
  const rawReservations = ownValue(raw, "reservations");
  if (Array.isArray(rawReservations)) {
    const compacted: Record<string, unknown>[] = [];
    for (const entry of rawReservations.slice(0, 12)) {
      if (!isRecord(entry)) continue;
      const item = pickOwnKeys(entry, SPIRIT_RESERVATION_KEYS);
      if (Object.keys(item).length > 0) {
        compacted.push(item);
      }
    }
    out.reservations = compacted;
    if (rawReservations.length > 12) {
      out.reservationsOmitted = rawReservations.length - 12;
    }
  }
  return out;
}

export function compactFindings(
  findings: readonly DiagnoseFinding[],
  maxCount: number,
  allowedSeverities?: ReadonlySet<string>,
): { readonly items: readonly CompactFinding[]; readonly omitted: number } {
  const sorted = [...findings].sort(
    (a, b) => (SEVERITY_RANK.get(a.severity) ?? 9) - (SEVERITY_RANK.get(b.severity) ?? 9),
  );
  const filtered =
    allowedSeverities !== undefined
      ? sorted.filter((f) => allowedSeverities.has(f.severity))
      : sorted;
  const kept = filtered.slice(0, maxCount).map(
    (f): CompactFinding => ({
      category: f.category,
      severity: f.severity,
      ...(f.code !== undefined ? { code: f.code } : {}),
      message: truncateUtf8Plain(f.message, 240),
    }),
  );
  return {
    items: kept,
    omitted: Math.max(0, findings.length - kept.length),
  };
}
