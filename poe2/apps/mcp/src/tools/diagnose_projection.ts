// SPDX-License-Identifier: GPL-3.0-only
import type { diagnoseBuild } from "@pob4agents/analyzer";
import { isRecord, ownValue } from "@pob4agents/core";
import type {
  DiagnoseFinding,
  RedTextModEntry,
  RedTextNativeConfigHint,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import { normalizeResponseLimit } from "../security.js";
import { MCP_COMPACT_AGENT_RULES } from "./guide_tool.js";

export type DiagnoseBuildOutput = Awaited<ReturnType<typeof diagnoseBuild>>;

const INSPECT_DRILLDOWN_HINT =
  "Use poe2_inspect_build(view='items'|'skills'|'tree'|'sets'|'config'|'notes') for full gear, ascendancy/keystone text, active skill inherent quality, or multi-set lists." as const;

const SEVERITY_RANK: ReadonlyMap<string, number> = new Map([
  ["critical", 0],
  ["warning", 1],
  ["advisory", 2],
  ["info", 3],
]);

interface CompactFinding {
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

export interface ProjectDiagnoseOptions {
  readonly buildId: string;
  readonly maxResponseBytes: number;
  readonly warnings?: readonly string[] | undefined;
}

function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function truncateUtf8Plain(text: string, maxBytes: number): string {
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

function compactUnsupportedMods(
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

function compactDehydration(
  raw: Readonly<Record<string, unknown>>,
  includeNotes: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [
    "flagged",
    "dpsInflationRatio",
    "ehpInflationRatio",
    "rawPrimaryDps",
    "dehydratedPrimaryDps",
    "rawTotalEhp",
    "dehydratedTotalEhp",
    "inflatedStats",
  ] as const) {
    const val = ownValue(raw, key);
    if (val !== undefined) {
      out[key] = val;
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

function compactSpiritAudit(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [
    "spiritTotal",
    "spiritReserved",
    "spiritUnreserved",
    "overReserved",
    "flagged",
    "status",
    "weaponSet1Unreserved",
    "weaponSet2Unreserved",
  ] as const) {
    const val = ownValue(raw, key);
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

function compactFindings(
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

function compactSummary(
  summary: DiagnoseBuildOutput["summary"],
  options: { readonly includeCoreStats: boolean; readonly includeWeaponSetState: boolean },
): Record<string, unknown> {
  return {
    build: summary.build,
    primaryDpsKey: summary.primaryDpsKey,
    primaryDps: summary.primaryDps,
    totalEhp: summary.totalEhp,
    life: summary.life,
    spirit: summary.spirit,
    offence: summary.offence,
    defence: summary.defence,
    ...(options.includeCoreStats ? { coreStats: summary.coreStats } : {}),
    warnings: summary.warnings,
    ...(options.includeWeaponSetState && summary.weaponSetState !== undefined
      ? { weaponSetState: summary.weaponSetState }
      : {}),
  };
}

function buildSecondaryAuditSignals(diag: DiagnoseBuildOutput): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  const spirit = compactSpiritAudit(diag.audit.spirit);
  if (Object.keys(spirit).length > 0) {
    extra.spirit = spirit;
  }
  if (
    diag.audit.dirtyConfig.dirtyEntries.length > 0 ||
    diag.audit.dirtyConfig.inflationToggleCount > 0
  ) {
    extra.dirtyConfig = {
      dirtyCount: diag.audit.dirtyConfig.dirtyEntries.length,
      hiddenActiveCount: diag.audit.dirtyConfig.hiddenActiveCount,
      inflationToggleCount: diag.audit.dirtyConfig.inflationToggleCount,
    };
  }
  if (diag.audit.paddingEhpSupports.length > 0) {
    extra.paddingEhpSupportCount = diag.audit.paddingEhpSupports.length;
  }
  if (diag.audit.lineageSupports.conflicts.length > 0) {
    extra.lineageSupportConflicts = diag.audit.lineageSupports.conflicts.slice(0, 6);
  }
  if (diag.audit.resOverride.matches.length > 0) {
    extra.resOverride = {
      matchCount: diag.audit.resOverride.matches.length,
      affectedElements: diag.audit.resOverride.affectedElements,
      affectedSlots: diag.audit.resOverride.affectedSlots,
    };
  }
  if (diag.audit.questRewards.missedRewards.length > 0) {
    extra.questRewards = {
      missedCount: diag.audit.questRewards.missedRewards.length,
      missingSpiritTotal: diag.audit.questRewards.missingSpiritTotal,
      missingSkillPointsTotal: diag.audit.questRewards.missingSkillPointsTotal,
    };
  }
  if (diag.audit.incursionLimbs.hasEquippedLimbs) {
    extra.incursionLimbs = {
      hasEquippedLimbs: true,
      dpsDependencyPct: diag.audit.incursionLimbs.dpsDependencyPct,
      ehpDependencyPct: diag.audit.incursionLimbs.ehpDependencyPct,
      lostOnDeathWarning: diag.audit.incursionLimbs.lostOnDeathWarning,
    };
  }
  if (diag.audit.qualityBreakpoints.breakpoints.length > 0) {
    extra.qualityBreakpointCount = diag.audit.qualityBreakpoints.breakpoints.length;
  }
  if (diag.audit.manaSustainability.firstOomLevelDelta !== null) {
    extra.manaSustainability = {
      skillName: diag.audit.manaSustainability.skillName,
      firstOomLevelDelta: diag.audit.manaSustainability.firstOomLevelDelta,
      maxSustainableLevelDelta: diag.audit.manaSustainability.maxSustainableLevelDelta,
    };
  }
  return extra;
}

function prioritizeWarnings(warnings: readonly string[], maxCount: number): readonly string[] {
  const gateWarnings = warnings.filter((w) => w.startsWith("[RED-TEXT-GATE]"));
  const degradedWarnings = warnings.filter(
    (w) =>
      !w.startsWith("[RED-TEXT-GATE]") &&
      (w.startsWith("[red-text-probe-degraded]") ||
        w.startsWith("[diagnose-degraded]") ||
        w.startsWith("[summary-degraded]")),
  );
  const otherWarnings = warnings.filter(
    (w) =>
      !w.startsWith("[RED-TEXT-GATE]") &&
      !w.startsWith("[red-text-probe-degraded]") &&
      !w.startsWith("[diagnose-degraded]") &&
      !w.startsWith("[summary-degraded]"),
  );
  return [...gateWarnings, ...degradedWarnings, ...otherWarnings].slice(0, maxCount);
}

interface ProjectionBudgetState {
  includeSecondaryAudit: boolean;
  includeNotesPreview: boolean;
  impactfulSummaryLimit: number;
  nodePowerLimit: number;
  findingsLimit: number;
  allowedSeverities: ReadonlySet<string> | undefined;
  includeCoreStats: boolean;
  includeWeaponSetState: boolean;
  warningsLimit: number;
  includeCoreImpactSummary: boolean;
  includeDehydrationNotes: boolean;
  includeUnsupportedHints: boolean;
  includeResistanceElements: boolean;
}

function assembleProjectedDiagnose(
  diag: DiagnoseBuildOutput,
  buildId: string,
  baseWarnings: readonly string[],
  state: ProjectionBudgetState,
): Record<string, unknown> {
  const findingSlice = compactFindings(diag.findings, state.findingsLimit, state.allowedSeverities);
  const resistances = state.includeResistanceElements
    ? diag.audit.resistances
    : {
        allElementalCapped: diag.audit.resistances.allElementalCapped,
        overcapTargetPct: diag.audit.resistances.overcapTargetPct,
        issues: diag.audit.resistances.issues,
      };
  const auditObj: Record<string, unknown> = {
    resistances,
    dehydration: compactDehydration(diag.audit.dehydration, state.includeDehydrationNotes),
    unsupportedMods: compactUnsupportedMods(
      diag.audit.unsupportedMods,
      state.impactfulSummaryLimit,
      {
        includeImpactSummary: state.includeCoreImpactSummary,
        includeHintsAndNotice: state.includeUnsupportedHints,
      },
    ),
    ...(state.includeSecondaryAudit ? buildSecondaryAuditSignals(diag) : {}),
  };

  const compactNodePower =
    diag.nodePower !== undefined && state.nodePowerLimit > 0
      ? {
          ...diag.nodePower,
          ...(Array.isArray(diag.nodePower.topNodes)
            ? { topNodes: diag.nodePower.topNodes.slice(0, state.nodePowerLimit) }
            : {}),
        }
      : undefined;

  const warnings = prioritizeWarnings(baseWarnings, state.warningsLimit);

  return {
    ok: true,
    game: diag.game,
    build_id: buildId,
    pob2Version: diag.pob2Version,
    gamePatch: diag.gamePatch,
    versionStamp: diag.versionStamp,
    ...(diag.reviewFlag !== undefined ? { reviewFlag: diag.reviewFlag } : {}),
    agent_rules: MCP_COMPACT_AGENT_RULES,
    redTextGate: diag.redTextGate,
    summary: compactSummary(diag.summary, {
      includeCoreStats: state.includeCoreStats,
      includeWeaponSetState: state.includeWeaponSetState,
    }),
    audit: auditObj,
    notes: {
      hasNotes: diag.notes.hasNotes,
      lineCount: diag.notes.lineCount,
      rawLength: diag.notes.rawLength,
      ...(state.includeNotesPreview && diag.notes.preview.length > 0
        ? { preview: truncateUtf8Plain(diag.notes.preview, 400) }
        : {}),
    },
    findings: findingSlice.items,
    findingsTotal: diag.findings.length,
    ...(findingSlice.omitted > 0 ? { findingsOmitted: findingSlice.omitted } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(compactNodePower !== undefined ? { nodePower: compactNodePower } : {}),
  };
}

function buildProjectionTrimSteps(
  state: ProjectionBudgetState,
): ReadonlyArray<{ readonly label: string; readonly apply: () => boolean }> {
  return [
    {
      label: "notes.preview+secondaryAudit",
      apply: () => {
        if (!state.includeNotesPreview && !state.includeSecondaryAudit) return false;
        state.includeNotesPreview = false;
        state.includeSecondaryAudit = false;
        return true;
      },
    },
    {
      label: "impactfulSummary(3)",
      apply: () => {
        if (state.impactfulSummaryLimit <= 3) return false;
        state.impactfulSummaryLimit = 3;
        return true;
      },
    },
    {
      label: "impactfulSummary(0)",
      apply: () => {
        if (state.impactfulSummaryLimit <= 0) return false;
        state.impactfulSummaryLimit = 0;
        return true;
      },
    },
    {
      label: "nodePower(5)",
      apply: () => {
        if (state.nodePowerLimit <= 5) return false;
        state.nodePowerLimit = 5;
        return true;
      },
    },
    {
      label: "nodePower(0)",
      apply: () => {
        if (state.nodePowerLimit <= 0) return false;
        state.nodePowerLimit = 0;
        return true;
      },
    },
    {
      label: "findings(critical+warning)",
      apply: () => {
        if (state.allowedSeverities !== undefined) return false;
        state.allowedSeverities = new Set(["critical", "warning"]);
        state.findingsLimit = 10;
        return true;
      },
    },
    {
      label: "findings(critical-only)",
      apply: () => {
        if (state.allowedSeverities?.size === 1 && state.allowedSeverities.has("critical")) {
          return false;
        }
        state.allowedSeverities = new Set(["critical"]);
        state.findingsLimit = 5;
        return true;
      },
    },
    {
      label: "summary.coreStats+weaponSetState",
      apply: () => {
        if (!state.includeCoreStats && !state.includeWeaponSetState) return false;
        state.includeCoreStats = false;
        state.includeWeaponSetState = false;
        return true;
      },
    },
    {
      label: "warnings(4)+coreImpactSummary",
      apply: () => {
        if (!state.includeCoreImpactSummary && state.warningsLimit <= 4) return false;
        state.warningsLimit = 4;
        state.includeCoreImpactSummary = false;
        return true;
      },
    },
    {
      label: "findings(2)+hints",
      apply: () => {
        if (
          !state.includeDehydrationNotes &&
          !state.includeUnsupportedHints &&
          state.findingsLimit <= 2
        ) {
          return false;
        }
        state.includeDehydrationNotes = false;
        state.includeUnsupportedHints = false;
        state.findingsLimit = Math.min(state.findingsLimit, 2);
        return true;
      },
    },
    {
      label: "findings(0)+resistances.elements",
      apply: () => {
        if (!state.includeResistanceElements && state.findingsLimit <= 0) return false;
        state.includeResistanceElements = false;
        state.findingsLimit = 0;
        return true;
      },
    },
  ];
}

/**
 * Project a full `DiagnoseBuildOutput` into a compact, budget-safe MCP response that fits
 * comfortably under `maxResponseBytes` (default 24 KB) without blunt mid-JSON truncation.
 *
 * Strict priority order preserved under tight budgets:
 * 1. `summary` core metrics, `redTextGate`, `audit.unsupportedMods.coreSuspects` (including
 *    `lines` and `nativeConfigHints`), `agent_rules`, and `[RED-TEXT-GATE]` warnings.
 * 2. `audit.resistances`, `audit.dehydration`, critical/warning `findings`.
 * 3. `impactfulSummary`, secondary audit flags, `notes.preview`, `nodePower`, low-severity findings.
 */
export function projectDiagnoseForMcp(
  diag: DiagnoseBuildOutput,
  options: ProjectDiagnoseOptions,
): Record<string, unknown> {
  const limit = normalizeResponseLimit(options.maxResponseBytes);
  const rawBytes = utf8JsonBytes(diag);
  const baseWarnings = options.warnings ?? diag.warnings ?? [];
  const droppedSections: string[] = [];

  const state: ProjectionBudgetState = {
    includeSecondaryAudit: true,
    includeNotesPreview: diag.notes.hasNotes,
    impactfulSummaryLimit: 8,
    nodePowerLimit: diag.nodePower !== undefined ? 10 : 0,
    findingsLimit: 20,
    allowedSeverities: undefined,
    includeCoreStats: true,
    includeWeaponSetState: true,
    warningsLimit: Math.max(12, baseWarnings.length),
    includeCoreImpactSummary: true,
    includeDehydrationNotes: true,
    includeUnsupportedHints: true,
    includeResistanceElements: true,
  };

  let payload = assembleProjectedDiagnose(diag, options.buildId, baseWarnings, state);
  for (const step of buildProjectionTrimSteps(state)) {
    if (utf8JsonBytes(payload) <= limit) {
      break;
    }
    if (step.apply()) {
      droppedSections.push(step.label);
      payload = assembleProjectedDiagnose(diag, options.buildId, baseWarnings, state);
    }
  }

  const projectedBytes = utf8JsonBytes(payload);
  const withMeta: Record<string, unknown> = {
    ...payload,
    projection: {
      compacted: true,
      rawBytes,
      projectedBytes,
      ...(droppedSections.length > 0 ? { droppedSections } : {}),
    },
  };
  return utf8JsonBytes(withMeta) <= limit ? withMeta : payload;
}

/**
 * Budget guard for `poe2_inspect_build` views (`tree`, `skills`, etc.) so high-value
 * verbatim slices (`ascendancyNotables`, `keystones`, `activeSkillDetails`, `specs`, `skillSets`)
 * stay intact instead of being wiped by the fallback truncation envelope.
 */
export function projectInspectForMcp(
  view: string,
  payload: Record<string, unknown>,
  maxResponseBytes: number,
): Record<string, unknown> {
  const limit = normalizeResponseLimit(maxResponseBytes);
  if (utf8JsonBytes(payload) <= limit) {
    return payload;
  }

  const candidate: Record<string, unknown> = { ...payload };
  if (view === "tree") {
    if (Object.hasOwn(candidate, "weaponSetState")) {
      delete candidate.weaponSetState;
      candidate.weaponSetStateOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    if (Object.hasOwn(candidate, "overrides")) {
      delete candidate.overrides;
      candidate.overridesOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    if (Array.isArray(candidate.allocatedNodes)) {
      delete candidate.allocatedNodes;
      candidate.allocatedNodesOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
  } else if (view === "skills") {
    if (Object.hasOwn(candidate, "skillWeaponSets")) {
      delete candidate.skillWeaponSets;
      candidate.skillWeaponSetsOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
    if (Array.isArray(candidate.activeSkillDetails)) {
      const trimmedDetails = candidate.activeSkillDetails.map((entry) => {
        if (!isRecord(entry)) return entry;
        const copy: Record<string, unknown> = { ...entry };
        delete copy.description;
        delete copy.skillTypes;
        return copy;
      });
      candidate.activeSkillDetails = trimmedDetails;
      if (utf8JsonBytes(candidate) <= limit) return candidate;
    }
  }

  return candidate;
}
