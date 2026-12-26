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
import { captureDigest, type QuestRewardKeys } from "@pob4agents/lua-bridge";
import type {
  CookbookRuntimeBundle,
  DiagnoseCookbookNote,
  DiagnoseFinding,
  DiagnoseIncludeSection,
  EngineDiagnostics,
  RedTextGateSummary,
} from "@pob4agents/schema";
import type { TreeGraph, TreeHealthHints } from "@pob4agents/solvers";
import { type BuildSummaryResult, buildSummary, fetchCleanNotesData } from "../inspect.js";
import { normalizeEngineDiagnostics } from "../inspect_slim.js";
import {
  DIAGNOSE_SUGGESTED_FIELDS,
  type DiagnoseNotesPayload,
  type SlimmedDiagnoseAudit,
  slimDiagnoseAuditBundle,
  slimDiagnoseNotes,
  slimDiagnoseSummary,
} from "../output_slim.js";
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
import { buildBlueflameElementalDischargeFinding } from "./blueflame_ed_audit.js";
import { computeCalcConfidence } from "./calc_confidence.js";
import {
  annotateWs2MetAttributeWarnings,
  appendCoreProbeFindings,
  appendExtensionFindings,
  collectDeepAuditWarnings,
  isWeGameImportedNotes,
} from "./deep_audit_findings.js";
import {
  appendTriggerSpeedCapFinding,
  buildPreloadedDigest,
  extractAllocatedNodeIds,
  fetchDeepAuditRpcInputs,
  fetchNotesAndCharLevel,
  resolveAuditAltGemQuality,
  resolveAuditEngineContext,
  resolveAuditTreeHealthHints,
  runDeepAuditSupplementalModules,
  sanitizeNodePowerRows,
} from "./deep_audit_helpers.js";
import { assembleDeepAuditBasePayload, type DeepAuditResult } from "./deep_audit_payload.js";
import { getEffectiveInversionChance, parseEnemyEleResists } from "./enemy_resist_audit.js";
import {
  detectConstantLifeFlaskSynergy,
  findHerbalismConstantFlaskSynergies,
} from "./flask_synergy.js";
import {
  type AttrDeficitEntry,
  buildCompactItemsTriage,
  buildCompactSkillsTriage,
  buildCompactSpiritTriage,
  type CompactItemsTriage,
  type CompactSkillsTriage,
  type CompactSpiritTriage,
  extractAttrDeficits,
  parseDiagnoseIncludeSections,
} from "./intake_sections.js";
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
  readonly preloadedStats?: Readonly<Record<string, unknown>> | undefined;
  readonly preloadedDiag?: EngineDiagnostics | undefined;
}

export type { DeepAuditResult };

export interface DiagnoseOptions extends DeepAuditOptions {
  readonly includeNodePower?: boolean | undefined;
  readonly maxDepth?: number | undefined;
  readonly nodePowerStat?: string | undefined;
  readonly nodePowerSortBy?: "pathPower" | "power" | undefined;
  readonly full?: boolean | undefined;
  readonly include?: readonly DiagnoseIncludeSection[] | undefined;
  readonly preloadedBuildInfo?: Readonly<Record<string, unknown>> | undefined;
  readonly preloadedNotes?: DiagnoseNotesPayload | undefined;
}

export type DiagnoseAuditResult = SlimmedDiagnoseAudit;

export interface DiagnoseResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly summary: BuildSummaryResult;
  readonly audit: DiagnoseAuditResult;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly notes: DiagnoseNotesPayload;
  readonly findings: readonly DiagnoseFinding[];
  readonly truncatedCount?: number | undefined;
  readonly suggestedFields?: readonly string[] | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly nodePower?: Readonly<Record<string, unknown>> | undefined;
  readonly treeHealthHints?: TreeHealthHints | undefined;
  readonly items?: CompactItemsTriage | undefined;
  readonly skills?: CompactSkillsTriage | undefined;
  readonly spirit?: CompactSpiritTriage | undefined;
  readonly attrDeficits?: Readonly<Record<string, AttrDeficitEntry>> | undefined;
}

function collectCoreAndExtensionFindings(ctx: {
  readonly probe: Readonly<Record<string, unknown>>;
  readonly dehydration: Readonly<Record<string, unknown>>;
  readonly statsPayload: Readonly<Record<string, unknown>>;
  readonly hasFoxIdol: boolean;
  readonly isWeGameImport: boolean;
  readonly qualityBreakpoints: ReturnType<typeof detectQualityBreakpoints>;
  readonly skillGroups: readonly Readonly<Record<string, unknown>>[];
  readonly mainSocketGroup: number;
  readonly equippedItemDetails: Awaited<ReturnType<typeof collectEquippedItemRecords>>;
  readonly configPayload: Readonly<Record<string, unknown>>;
  readonly unsupportedMods: Awaited<ReturnType<typeof probeAndTriageRedText>>["audit"];
  readonly resAudit: ReturnType<typeof evaluateResistancesCapOvercap>;
  readonly resOverride: ReturnType<typeof scanResOverrideLinesInItems>;
  readonly dirtyConfig: ReturnType<typeof auditDirtyConfigAttribution>;
  readonly paddingEhpSupports: ReturnType<typeof auditPaddingEhpSupports>;
  readonly questRewards: ReturnType<typeof auditCampaignQuestRewards>;
  readonly lineageSupports: ReturnType<typeof auditLineageSupportConflicts>;
  readonly manaSustainability: Awaited<ReturnType<typeof evaluateManaSustainabilityCurve>>;
  readonly incursionLimbs: Awaited<ReturnType<typeof auditIncursionLimbs>>;
  readonly herbalismSynergies: ReturnType<typeof findHerbalismConstantFlaskSynergies>;
  readonly charLevel: number | undefined;
  readonly target: string | undefined;
  readonly configPayloadOk: boolean;
}): DiagnoseFinding[] {
  const currentPrimaryDps =
    readFiniteNumber(ctx.statsPayload, "CombinedDPS", 0) ||
    readFiniteNumber(ctx.statsPayload, "TotalDPS", 0);
  const evadeChance = readFiniteNumber(ctx.statsPayload, "EvadeChance", 0);
  const findings: DiagnoseFinding[] = [];
  appendCoreProbeFindings(
    ctx.probe,
    ctx.dehydration,
    findings,
    currentPrimaryDps,
    evadeChance,
    ctx.hasFoxIdol,
    ctx.isWeGameImport,
    ctx.qualityBreakpoints,
  );
  const patch10MigrationFindings = buildPatch10MigrationFindings({
    skillGroups: ctx.skillGroups,
    equippedItems: ctx.equippedItemDetails,
    configPayload: ctx.configPayload,
    unsupportedMods: ctx.unsupportedMods,
  });
  appendExtensionFindings(
    ctx.resAudit,
    ctx.resOverride,
    ctx.dirtyConfig,
    ctx.paddingEhpSupports,
    ctx.unsupportedMods,
    ctx.questRewards,
    ctx.lineageSupports,
    ctx.manaSustainability,
    ctx.incursionLimbs,
    findings,
    ctx.herbalismSynergies,
    {
      isWeGameImport: ctx.isWeGameImport,
      charLevel: ctx.charLevel,
      target: ctx.target,
      configPayloadOk: ctx.configPayloadOk,
    },
    patch10MigrationFindings,
    readRecord(ctx.probe, "esChaosCi"),
  );
  appendTriggerSpeedCapFinding(
    ctx.skillGroups,
    ctx.equippedItemDetails,
    ctx.statsPayload,
    findings,
    ctx.mainSocketGroup,
  );
  const blueflameEdFinding = buildBlueflameElementalDischargeFinding({
    equippedItems: ctx.equippedItemDetails,
    skillGroups: ctx.skillGroups,
    unsupportedMods: ctx.unsupportedMods,
  });
  if (blueflameEdFinding !== null) {
    findings.push(blueflameEdFinding);
  }
  return findings;
}

async function runDeepAuditInternal(worker: AnalyzerWorker, options: DeepAuditOptions = {}) {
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
  } = await fetchDeepAuditRpcInputs(worker, {
    stats: options.preloadedStats,
    diag: options.preloadedDiag,
  });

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

  const findings = collectCoreAndExtensionFindings({
    probe,
    dehydration,
    statsPayload,
    hasFoxIdol: redTextRun.hasFoxIdol,
    isWeGameImport,
    qualityBreakpoints,
    skillGroups,
    mainSocketGroup,
    equippedItemDetails,
    configPayload,
    unsupportedMods,
    resAudit,
    resOverride,
    dirtyConfig,
    paddingEhpSupports,
    questRewards,
    lineageSupports,
    manaSustainability,
    incursionLimbs,
    herbalismSynergies,
    charLevel,
    target: options.target,
    configPayloadOk,
  });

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

  const audit = attachVersionStamp(basePayload, {
    pob2Version: readStringOr(probe, "pob2Version") || resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
    ...(worker.getCaps().tree10Overlay === true ? { tree10OverlayActive: true } : {}),
  });
  return { audit, itemsPayload, equippedItemDetails, skillsPayload, probe, statsPayload };
}

export async function runDeepAudit(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DeepAuditOptions = {},
): Promise<DeepAuditResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  return (await runDeepAuditInternal(worker, options)).audit;
}

export async function diagnoseBuild(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DiagnoseOptions = {},
): Promise<DiagnoseResult> {
  const full = options.full !== false;
  const includeSections =
    options.include !== undefined && options.include.length > 0
      ? parseDiagnoseIncludeSections(options.include)
      : [];
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const digest =
    options.preloadedStats !== undefined
      ? await buildPreloadedDigest(worker, options.preloadedStats, options.preloadedBuildInfo)
      : await captureDigest(worker);
  let preloadedDiag: EngineDiagnostics | undefined;
  try {
    const rawDiag =
      typeof worker.getEngineDiagnostics === "function"
        ? await worker.getEngineDiagnostics()
        : await worker.call("get_engine_diagnostics", {});
    preloadedDiag = normalizeEngineDiagnostics(rawDiag);
  } catch {
    preloadedDiag = undefined;
  }
  const rawSummary = await buildSummary(worker, {
    full,
    preloadedDigest: digest,
    ...(preloadedDiag !== undefined ? { preloadedDiag } : {}),
  });
  const notes = options.preloadedNotes ?? (await fetchCleanNotesData(worker));
  const rawPoints = rawSummary.build.points;
  const deepRun = await runDeepAuditInternal(worker, {
    ...options,
    charLevel: options.charLevel ?? rawSummary.build.level,
    notesText: options.notesText ?? notes.text,
    preloadedStats: digest.stats,
    ...(preloadedDiag !== undefined ? { preloadedDiag } : {}),
    ...(isRecord(rawPoints) ? { treePoints: rawPoints } : {}),
  });
  const audit = deepRun.audit;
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
      const topNodes = sanitizeNodePowerRows(sortedRows.slice(0, 10));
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

  const slimmed = slimDiagnoseAuditBundle(audit, { full, allRed: options.allRed });
  const notesSlim = slimDiagnoseNotes(notes, full);
  let auditPayload: DiagnoseAuditResult = slimmed.audit;
  const totalTruncatedCount = slimmed.truncatedCount + notesSlim.truncated;
  const effectiveFindings = slimmed.findings;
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
      ...(full || refreshed.partialCalc.isPartial ? { partialCalc: refreshed.partialCalc } : {}),
    };
  }

  const includeSet = new Set<DiagnoseIncludeSection>(includeSections);
  const includedItems = includeSet.has("items")
    ? buildCompactItemsTriage({
        equippedItems: deepRun.equippedItemDetails,
        itemsPayload: deepRun.itemsPayload,
        engineDiagnostics: preloadedDiag ?? audit.engineDiagnostics,
        rawStats: digest.stats,
      })
    : undefined;
  const includedSkills = includeSet.has("skills")
    ? buildCompactSkillsTriage({
        skillsPayload: deepRun.skillsPayload,
        weaponSetState: summary.weaponSetState,
      })
    : undefined;
  const includedSpirit = includeSet.has("spirit")
    ? buildCompactSpiritTriage({
        probeSpirit: audit.spirit,
        weaponSetSwapAudit: audit.weaponSetSwapAudit,
        questRewards: audit.questRewards,
        rawStats: digest.stats,
      })
    : undefined;

  const attrDeficits = extractAttrDeficits(digest.stats, audit.weaponSetSwapAudit);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      redTextGate: audit.redTextGate,
      summary: slimDiagnoseSummary(summary, full),
      audit: auditPayload,
      cookbookNotes: audit.cookbookNotes,
      notes: notesSlim.notes,
      findings: effectiveFindings,
      ...(totalTruncatedCount > 0 ? { truncatedCount: totalTruncatedCount } : {}),
      ...(!full ? { suggestedFields: DIAGNOSE_SUGGESTED_FIELDS } : {}),
      ...(diagWarnings.length > 0 ? { warnings: diagWarnings } : {}),
      ...(nodePower !== undefined ? { nodePower } : {}),
      ...(audit.treeHealthHints?.hasIssues ? { treeHealthHints: audit.treeHealthHints } : {}),
      ...(includedItems !== undefined ? { items: includedItems } : {}),
      ...(includedSkills !== undefined ? { skills: includedSkills } : {}),
      ...(includedSpirit !== undefined ? { spirit: includedSpirit } : {}),
      ...(attrDeficits !== undefined ? { attrDeficits } : {}),
    },
    {
      pob2Version: audit.pob2Version,
      treeVersion: audit.versionStamp.treeVersion,
      ...(worker.getCaps().tree10Overlay === true ? { tree10OverlayActive: true } : {}),
    },
  );
}
