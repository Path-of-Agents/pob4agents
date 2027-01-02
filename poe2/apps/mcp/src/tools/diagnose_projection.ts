// SPDX-License-Identifier: GPL-3.0-only
import type { diagnoseBuild } from "@pob4agents/analyzer";
import { extractVetFactsSync, renderVetShortCard } from "@pob4agents/analyzer/vet";
import { normalizeResponseLimit } from "../security.js";
import {
  compactCookbookNotes,
  compactDehydration,
  compactFindings,
  compactSpiritAudit,
  compactUnsupportedMods,
  truncateUtf8Plain,
  utf8JsonBytes,
} from "./diagnose_projection_parts.js";
import { MCP_COMPACT_AGENT_RULES } from "./guide_tool.js";

export type DiagnoseBuildOutput = Awaited<ReturnType<typeof diagnoseBuild>>;

export interface ProjectDiagnoseOptions {
  readonly buildId: string;
  readonly maxResponseBytes: number;
  readonly warnings?: readonly string[] | undefined;
  readonly rawXml?: string | undefined;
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
    ...(summary.engineDiagnostics !== undefined
      ? { engineDiagnostics: summary.engineDiagnostics }
      : {}),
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
  const negQualityCount = diag.audit.qualityBreakpoints.negativeSynergies?.length ?? 0;
  if (negQualityCount > 0) {
    extra.qualityNegativeSynergyCount = negQualityCount;
  }
  const enemyRes = diag.audit.enemyEleResists;
  const hasAnyPen =
    enemyRes !== undefined &&
    (enemyRes.elementalPenetration > 0 ||
      enemyRes.penetration.Fire > 0 ||
      enemyRes.penetration.Cold > 0 ||
      enemyRes.penetration.Lightning > 0);
  if (
    enemyRes !== undefined &&
    (enemyRes.hasInversion ||
      enemyRes.activeExposureSources.length > 0 ||
      enemyRes.activeCurseSources.length > 0 ||
      hasAnyPen)
  ) {
    const hasPerElemPenDiff =
      enemyRes.penetration.Fire !== enemyRes.elementalPenetration ||
      enemyRes.penetration.Cold !== enemyRes.elementalPenetration ||
      enemyRes.penetration.Lightning !== enemyRes.elementalPenetration;
    extra.enemyEleResists = {
      enemyIsBoss: enemyRes.enemyIsBoss,
      exposureEffectOnSelf: enemyRes.exposureEffectOnSelf,
      hitsInvertEleResChance: enemyRes.hitsInvertEleResChance,
      elementalPenetration: enemyRes.elementalPenetration,
      ...(hasPerElemPenDiff ? { penetration: enemyRes.penetration } : {}),
      ...(enemyRes.activeExposureSources.length > 0
        ? { activeExposureSources: enemyRes.activeExposureSources }
        : {}),
      ...(enemyRes.activeCurseSources.length > 0
        ? { activeCurseSources: enemyRes.activeCurseSources }
        : {}),
      preInversionResist: {
        Fire: enemyRes.elements.Fire.preInversionResist,
        Cold: enemyRes.elements.Cold.preInversionResist,
        Lightning: enemyRes.elements.Lightning.preInversionResist,
      },
      effectiveResist: {
        Fire: enemyRes.elements.Fire.effectiveResist,
        Cold: enemyRes.elements.Cold.effectiveResist,
        Lightning: enemyRes.elements.Lightning.effectiveResist,
      },
    };
  }
  if (diag.audit.manaSustainability.firstOomLevelDelta !== null) {
    extra.manaSustainability = {
      skillName: diag.audit.manaSustainability.skillName,
      firstOomLevelDelta: diag.audit.manaSustainability.firstOomLevelDelta,
      maxSustainableLevelDelta: diag.audit.manaSustainability.maxSustainableLevelDelta,
    };
  }
  if (diag.audit.darknessRageAudit !== undefined) {
    const dra = diag.audit.darknessRageAudit;
    extra.darknessRageAudit = {
      active: true,
      hasActiveConflict: dra.hasActiveConflict,
      ...(dra.currentStr !== undefined ? { currentStr: dra.currentStr } : {}),
      signalSources: dra.signals.slice(0, 6).map((s) => s.source),
      conflictCount: dra.conflicts.length,
      bridgeCount: dra.bridges.length,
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
  includeVetCard: boolean;
  includeSecondaryAudit: boolean;
  includeNotesPreview: boolean;
  impactfulSummaryLimit: number;
  cookbookNotesLimit: number;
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
  vetCardText: string,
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

  const cookbookNotes = compactCookbookNotes(diag.cookbookNotes ?? [], state.cookbookNotesLimit);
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
    ...(state.includeVetCard && vetCardText.length > 0 ? { vetCard: vetCardText } : {}),
    redTextGate: diag.redTextGate,
    summary: compactSummary(diag.summary, {
      includeCoreStats: state.includeCoreStats,
      includeWeaponSetState: state.includeWeaponSetState,
    }),
    audit: auditObj,
    ...(cookbookNotes.length > 0 ? { cookbookNotes } : {}),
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
      label: "vetCard",
      apply: () => {
        if (!state.includeVetCard) return false;
        state.includeVetCard = false;
        return true;
      },
    },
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
      label: "cookbookNotes(2)",
      apply: () => {
        if (state.cookbookNotesLimit <= 2) return false;
        state.cookbookNotesLimit = 2;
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
      label: "cookbookNotes(0)",
      apply: () => {
        if (state.cookbookNotesLimit <= 0) return false;
        state.cookbookNotesLimit = 0;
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
 *    `lines`, Cookbook gate questions, and `nativeConfigHints`), `agent_rules`, and `[RED-TEXT-GATE]` warnings.
 * 2. `audit.resistances`, `audit.dehydration`, critical/warning `findings`, `cookbookNotes`.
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

  const vetCardText = renderVetShortCard(
    extractVetFactsSync({
      mode: "vet",
      sourceKind: "xml",
      sourceLabel: options.buildId,
      ...(options.rawXml !== undefined ? { rawXml: options.rawXml } : {}),
      diagnoseResult: diag,
    }),
    { projection: "qq", maxBytes: 900 },
  ).text;

  const state: ProjectionBudgetState = {
    includeVetCard: true,
    includeSecondaryAudit: true,
    includeNotesPreview: diag.notes.hasNotes,
    impactfulSummaryLimit: 8,
    cookbookNotesLimit: Math.min(5, (diag.cookbookNotes ?? []).length),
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

  let payload = assembleProjectedDiagnose(diag, options.buildId, baseWarnings, vetCardText, state);
  for (const step of buildProjectionTrimSteps(state)) {
    if (utf8JsonBytes(payload) <= limit) {
      break;
    }
    if (step.apply()) {
      droppedSections.push(step.label);
      payload = assembleProjectedDiagnose(diag, options.buildId, baseWarnings, vetCardText, state);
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
