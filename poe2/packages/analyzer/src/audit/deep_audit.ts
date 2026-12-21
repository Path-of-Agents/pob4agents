// SPDX-License-Identifier: GPL-3.0-only

import { scanResOverrideLinesInItems } from "@pob4agents/build-import/pure";
import {
  type BridgeTransport,
  GAME_ID,
  isRecord,
  readBooleanOr,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import { resolveLocalizedPoe2ClassName, resolvePoe2ClassLocale } from "@pob4agents/game-data";
import type { QuestRewardKeys } from "@pob4agents/lua-bridge";
import type {
  CookbookRuntimeBundle,
  DiagnoseCookbookNote,
  DiagnoseFinding,
  EngineDiagnostics,
  RedTextGateSummary,
} from "@pob4agents/schema";
import type { TreeGraph, TreeHealthHints } from "@pob4agents/solvers";
import { type BuildSummaryResult, buildSummary, fetchCleanNotesData } from "../inspect.js";
import { resolveLockedNodeIdsForWorker } from "../tree/unlock_guard.js";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readOptionalRecord,
  readRecord,
  readRecordArray,
  resolveWorkerPobVersion,
} from "../worker_adapter.js";
import { computeCalcConfidence } from "./calc_confidence.js";
import {
  annotateWs2MetAttributeWarnings,
  appendCoreProbeFindings,
  appendExtensionFindings,
  collectDeepAuditWarnings,
  isWeGameImportedNotes,
} from "./deep_audit_findings.js";
import {
  extractAllocatedNodeIds,
  fetchDeepAuditRpcInputs,
  fetchNotesAndCharLevel,
  resolveAuditAltGemQuality,
  resolveAuditEngineContext,
  resolveAuditTreeHealthHints,
  runDeepAuditSupplementalModules,
} from "./deep_audit_helpers.js";
import { assembleDeepAuditBasePayload, type DeepAuditResult } from "./deep_audit_payload.js";
import { getEffectiveInversionChance, parseEnemyEleResists } from "./enemy_resist_audit.js";
import {
  detectConstantLifeFlaskSynergy,
  findHerbalismConstantFlaskSynergies,
} from "./flask_synergy.js";
import {
  auditCampaignQuestRewards,
  auditLineageSupportConflicts,
  type StructuredQuestRewardMetadata,
} from "./l2_quest_lineage.js";
import {
  auditIncursionLimbs,
  detectQualityBreakpoints,
  evaluateManaSustainabilityCurve,
  type QualityBreakpointRule,
} from "./mana_limbs.js";
import { buildPatch10MigrationFindings } from "./patch10_migration.js";
import { probeAndTriageRedText } from "./red_text.js";
import { collectEquippedItemRecords } from "./res_override.js";
import {
  auditDirtyConfigAttribution,
  auditPaddingEhpSupports,
  DEFAULT_OVERCAP_TARGET,
  evaluateResistancesCapOvercap,
} from "./rules.js";

export interface DeepAuditOptions {
  readonly overcapTarget?: number | undefined;
  readonly chaosFloor?: number | undefined;
  readonly engineDir?: string | undefined;
  readonly enginePatch?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly cookbookBundle?: CookbookRuntimeBundle | undefined;
  readonly lang?: string | undefined;
  readonly questMetadata?: readonly StructuredQuestRewardMetadata[] | undefined;
  readonly questKeysOverride?: QuestRewardKeys | undefined;
  readonly importedQuestStats?: readonly string[] | undefined;
  readonly qualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly extraQualityRules?: readonly QualityBreakpointRule[] | undefined;
  readonly liveManaProbe?: boolean | undefined;
  readonly evaluateLimbDehydration?: boolean | undefined;
  readonly allRed?: boolean | undefined;
  readonly charLevel?: number | undefined;
  readonly notesText?: string | undefined;
  readonly target?: string | undefined;
  readonly treePoints?: Readonly<Record<string, unknown>> | undefined;
  readonly treeGraphOverride?: TreeGraph | undefined;
}

export type { DeepAuditResult };

export interface DiagnoseOptions extends DeepAuditOptions {
  readonly includeNodePower?: boolean | undefined;
  readonly maxDepth?: number | undefined;
  readonly nodePowerStat?: string | undefined;
  readonly nodePowerSortBy?: "pathPower" | "power" | undefined;
  readonly full?: boolean | undefined;
}

export type DiagnoseAuditResult = Omit<
  DeepAuditResult,
  "findings" | "engineDiagnostics" | "cookbookNotes"
> & {
  readonly findings?: readonly DiagnoseFinding[] | undefined;
  readonly engineDiagnostics?: EngineDiagnostics | undefined;
  readonly cookbookNotes?: readonly DiagnoseCookbookNote[] | undefined;
};

export interface DiagnoseResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly summary: BuildSummaryResult;
  readonly audit: DiagnoseAuditResult;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly notes: {
    readonly text: string;
    readonly preview: string;
    readonly lineCount: number;
    readonly rawLength: number;
    readonly hasNotes: boolean;
  };
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings?: readonly string[] | undefined;
  readonly nodePower?: Readonly<Record<string, unknown>> | undefined;
  readonly treeHealthHints?: TreeHealthHints | undefined;
}

export async function runDeepAudit(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DeepAuditOptions = {},
): Promise<DeepAuditResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const probe = await worker.call("deep_audit_probe", {}, 45_000);
  const dehydration = await worker.call("eval_honest_dehydration", {}, 45_000);
  const {
    diag,
    itemsPayload,
    skillsPayload,
    configPayload,
    configPayloadOk,
    statsPayload,
    treePayload,
  } = await fetchDeepAuditRpcInputs(worker);

  const equippedItemDetails = await collectEquippedItemRecords(worker, itemsPayload);
  const resOverride = scanResOverrideLinesInItems(
    equippedItemDetails.filter((d) => d.rawText.length > 0),
  );
  const constantLifeFlask = detectConstantLifeFlaskSynergy(equippedItemDetails);
  const resAudit = evaluateResistancesCapOvercap(readRecord(probe, "resists"), {
    overcapTarget: options.overcapTarget ?? DEFAULT_OVERCAP_TARGET,
    chaosFloor: options.chaosFloor ?? 0,
  });

  const skillGroups = readRecordArray(skillsPayload, "groups");
  const mainSocketGroup = readInteger(skillsPayload, "mainSocketGroup", 1);
  const dirtyConfig = auditDirtyConfigAttribution(configPayload);
  const paddingEhpSupports = auditPaddingEhpSupports(skillGroups, { constantLifeFlask });
  const herbalismSynergies = findHerbalismConstantFlaskSynergies(skillGroups, constantLifeFlask);
  const bondedProbe = readRecord(probe, "bondedRunes");
  const charmProbe = readRecord(probe, "charmBloat");
  const { resolvedEngineDir, treeVer, effectiveEnginePatch } = resolveAuditEngineContext(
    diag,
    probe,
    worker,
    options,
  );
  const redTextRun = await probeAndTriageRedText(worker, {
    allRed: options.allRed,
    skillGroups,
    mainSocketGroup,
    equippedItems: equippedItemDetails,
    equippedItemDetails,
    preloadedTreePayload: treePayload,
    ascendClassName: readStringOr(bondedProbe, "ascendClassName"),
    hasCharmCorePassive: readBooleanOr(charmProbe, "hasForUtopia", false),
    engineDir: resolvedEngineDir,
    enginePatch: effectiveEnginePatch,
    assetsDir: options.assetsDir,
    cookbookBundle: options.cookbookBundle,
    lang: options.lang,
    configSections: readRecordArray(configPayload, "sections"),
  });
  const { audit: unsupportedMods, cookbookNotes } = redTextRun;
  const questRewards = auditCampaignQuestRewards(configPayload, {
    engineDir: resolvedEngineDir,
    questMetadata: options.questMetadata,
    questKeysOverride: options.questKeysOverride,
    importedQuestStats: options.importedQuestStats,
    configUnavailable: !configPayloadOk,
    allocatedNodeIds: extractAllocatedNodeIds(treePayload),
    treeVersion: treeVer || undefined,
  });
  const lineageSupports = auditLineageSupportConflicts(skillGroups);
  const manaSustainability = await evaluateManaSustainabilityCurve(
    worker,
    statsPayload,
    skillGroups,
    { liveProbe: options.liveManaProbe, mainSocketGroup },
  );
  const useAltGemQualityStats = resolveAuditAltGemQuality(
    skillsPayload,
    treePayload,
    resolvedEngineDir,
    treeVer,
    options.lang,
  );
  const enemyEleResists = parseEnemyEleResists(probe.enemyEleResists);
  const qualityBreakpoints = detectQualityBreakpoints(skillGroups, {
    engineDir: resolvedEngineDir,
    qualityRules: options.qualityRules,
    extraRules: options.extraQualityRules,
    useAltGemQualityStats,
    hitsInvertEleResChance: getEffectiveInversionChance(enemyEleResists),
  });
  const incursionLimbs = await auditIncursionLimbs(worker, itemsPayload, statsPayload, {
    evaluateCowDehydration: options.evaluateLimbDehydration,
  });

  const { notesText, charLevel } = await fetchNotesAndCharLevel(worker, options);
  const isWeGameImport = isWeGameImportedNotes(notesText);

  const currentPrimaryDps =
    readFiniteNumber(statsPayload, "CombinedDPS", 0) ||
    readFiniteNumber(statsPayload, "TotalDPS", 0);
  const evadeChance = readFiniteNumber(statsPayload, "EvadeChance", 0);
  const findings: DiagnoseFinding[] = [];
  appendCoreProbeFindings(
    probe,
    dehydration,
    findings,
    currentPrimaryDps,
    evadeChance,
    redTextRun.hasFoxIdol,
    isWeGameImport,
    qualityBreakpoints,
  );
  const patch10MigrationFindings = buildPatch10MigrationFindings({
    skillGroups,
    equippedItems: equippedItemDetails,
    configPayload,
    unsupportedMods,
  });
  appendExtensionFindings(
    resAudit,
    resOverride,
    dirtyConfig,
    paddingEhpSupports,
    unsupportedMods,
    questRewards,
    lineageSupports,
    manaSustainability,
    incursionLimbs,
    findings,
    herbalismSynergies,
    { isWeGameImport, charLevel, target: options.target, configPayloadOk },
    patch10MigrationFindings,
  );

  const { affinityAudit, darknessRageAudit, squire } = await runDeepAuditSupplementalModules(
    worker,
    findings,
    {
      equippedItemDetails,
      skillGroups,
      mainSocketGroup,
      itemsPayload,
      skillsPayload,
      treePayload,
      statsPayload,
      configPayload,
      probe,
      redTextProbe: redTextRun.rawProbe,
      enemyEleResists,
      resolvedEngineDir,
      notesText,
      options,
    },
  );
  const warnings = collectDeepAuditWarnings(
    resOverride,
    redTextRun,
    incursionLimbs,
    findings,
    equippedItemDetails,
  );
  const treeHealthHints = resolveAuditTreeHealthHints(
    treePayload,
    statsPayload,
    probe,
    worker,
    options,
    charLevel,
  );

  const basePayload = assembleDeepAuditBasePayload({
    probe,
    dehydration,
    enemyEleResists,
    resAudit,
    resOverride,
    unsupportedMods,
    cookbookNotes,
    dirtyConfig,
    paddingEhpSupports,
    questRewards,
    lineageSupports,
    manaSustainability,
    qualityBreakpoints,
    incursionLimbs,
    diag,
    findings,
    warnings,
    affinityAudit,
    darknessRageAudit,
    treeHealthHints,
    squire,
    charLevel,
    configPayload,
  });

  return attachVersionStamp(basePayload, {
    pob2Version: readStringOr(probe, "pob2Version") || resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
    ...(worker.getCaps().tree10Overlay === true ? { tree10OverlayActive: true } : {}),
  });
}

export async function diagnoseBuild(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DiagnoseOptions = {},
): Promise<DiagnoseResult> {
  const full = options.full === true;
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const rawSummary = await buildSummary(worker, { full });
  const notes = await fetchCleanNotesData(worker);
  const rawPoints = rawSummary.build.points;
  const audit = await runDeepAudit(worker, {
    ...options,
    charLevel: options.charLevel ?? rawSummary.build.level,
    notesText: options.notesText ?? notes.text,
    ...(isRecord(rawPoints) ? { treePoints: rawPoints } : {}),
  });
  const summary = annotateWs2MetAttributeWarnings(rawSummary, audit.weaponSetSwapAudit);
  const diagWarnings = [...audit.warnings];

  let nodePower: Record<string, unknown> | undefined;
  if (options.includeNodePower) {
    try {
      const caps = worker.getCaps();
      // node_power_kernel.lua saves & restores calcsTab.nodePowerMaxDepth/powerStat/viewMode;
      // on legacy bridge.lua (nodePowerKernel !== true) mutating maxDepth persists across calls,
      // so only pass default maxDepth when the restoring kernel is explicitly advertised.
      const effectiveMaxDepth = options.maxDepth ?? (caps.nodePowerKernel === true ? 4 : undefined);
      const npParams = {
        ...(effectiveMaxDepth !== undefined ? { maxDepth: effectiveMaxDepth } : {}),
        ...(options.nodePowerStat !== undefined && options.nodePowerStat.trim().length > 0
          ? { stat: options.nodePowerStat.trim() }
          : {}),
      };
      const npRaw = await worker.call("node_power", npParams, 45_000);
      const sortBy = options.nodePowerSortBy ?? "pathPower";
      const lockedNodeIds = await resolveLockedNodeIdsForWorker(worker, {
        ascendancyName: summary.build.ascendClassName,
        treeVersion: audit.versionStamp.treeVersion,
        engineDir: options.engineDir ?? worker.engineDir,
        graphOverride: options.treeGraphOverride,
      });
      const unallocRows = readRecordArray(npRaw, "report").filter(
        (r) => !readBooleanOr(r, "allocated", false) && !lockedNodeIds.has(readInteger(r, "id", 0)),
      );
      const sortedRows = [...unallocRows].sort((a, b) => {
        const scoreA =
          sortBy === "pathPower"
            ? readFiniteNumber(a, "pathPower", readFiniteNumber(a, "power", 0))
            : readFiniteNumber(a, "power", 0);
        const scoreB =
          sortBy === "pathPower"
            ? readFiniteNumber(b, "pathPower", readFiniteNumber(b, "power", 0))
            : readFiniteNumber(b, "power", 0);
        if (scoreB !== scoreA) {
          return scoreB - scoreA;
        }
        return readInteger(a, "id", 0) - readInteger(b, "id", 0);
      });
      const topNodes = sortedRows.slice(0, 10);
      const npClassName = readStringOr(npRaw, "className");
      const npLocale = resolvePoe2ClassLocale(worker.getLocale?.());
      const classNameZh =
        (npLocale !== null
          ? resolveLocalizedPoe2ClassName(
              npClassName,
              readOptionalString(npRaw, "classNameZh"),
              npLocale,
            )
          : readStringOr(npRaw, "classNameZh").trim()) ?? "";
      const socketSummary = readOptionalRecord(npRaw, "socketSummary");
      const nearbySockets = readRecordArray(npRaw, "nearbySockets");
      nodePower = {
        stat: npRaw.stat,
        sortBy,
        classId: npRaw.classId,
        className: npRaw.className,
        ...(classNameZh.length > 0 ? { classNameZh } : {}),
        weaponSet: npRaw.weaponSet,
        topNodes,
        ...(socketSummary !== undefined ? { socketSummary } : {}),
        ...(nearbySockets.length > 0 ? { nearbySockets } : {}),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      diagWarnings.push(
        `[diagnose-degraded] node_power failed (${msg}); omitted passive power ranking.`,
      );
    }
  }

  let auditPayload: DiagnoseAuditResult = audit;
  if (!full) {
    const {
      findings: _dupFindings,
      engineDiagnostics: _dupEngineDiagnostics,
      cookbookNotes: _dupCookbookNotes,
      ...slimAudit
    } = audit;
    auditPayload = slimAudit;
  }
  const summaryWarnings = summary.warnings ?? [];
  if (diagWarnings.length !== audit.warnings.length || summaryWarnings.length > 0) {
    const refreshed = computeCalcConfidence({
      unsupportedMods: audit.unsupportedMods,
      squire: audit.squire,
      diag: audit.engineDiagnostics,
      warnings: summaryWarnings.length > 0 ? [...summaryWarnings, ...diagWarnings] : diagWarnings,
    });
    auditPayload = {
      ...auditPayload,
      calcConfidence: refreshed.calcConfidence,
      partialCalc: refreshed.partialCalc,
    };
  }

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      redTextGate: audit.redTextGate,
      summary,
      audit: auditPayload,
      cookbookNotes: audit.cookbookNotes,
      notes,
      findings: audit.findings,
      ...(diagWarnings.length > 0 ? { warnings: diagWarnings } : {}),
      ...(nodePower !== undefined ? { nodePower } : {}),
      ...(audit.treeHealthHints?.hasIssues ? { treeHealthHints: audit.treeHealthHints } : {}),
    },
    {
      pob2Version: audit.pob2Version,
      treeVersion: audit.versionStamp.treeVersion,
      ...(worker.getCaps().tree10Overlay === true ? { tree10OverlayActive: true } : {}),
    },
  );
}
