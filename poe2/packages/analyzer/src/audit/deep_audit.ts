// SPDX-License-Identifier: GPL-3.0-only
import {
  type BridgeTransport,
  GAME_ID,
  isRecord,
  readBooleanOr,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import { resolveLocalizedPoe2ClassName, resolvePoe2ClassLocale } from "@pob4agents/game-data";
import {
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "@pob4agents/importers/pure";
import type { QuestRewardKeys } from "@pob4agents/lua-bridge";
import type {
  AffinityAuditResult,
  CookbookRuntimeBundle,
  DarknessRageAuditResult,
  DiagnoseCookbookNote,
  DiagnoseFinding,
  EnemyEleResistsContext,
  EngineDiagnostics,
  RedTextGateSummary,
  ResistanceAudit,
  SquireSummary,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import type { TreeGraph, TreeHealthHints } from "@pob4agents/solvers";
import { type BuildSummaryResult, buildSummary, fetchCleanNotesData } from "../inspect.js";
import { resolveUseAltGemQualityFromPayloads } from "../inspect_details.js";
import { normalizeEngineDiagnostics } from "../inspect_slim.js";
import { runAndAppendSquireAudit } from "../squire_worker.js";
import { resolveTreeHealthHints } from "../tree/health_hints.js";
import { resolveLockedNodeIdsForWorker } from "../tree/unlock_guard.js";
import {
  attachVersionStamp,
  inferPatchFromTreeVersion,
  type VersionStampMeta,
} from "../version_stamp.js";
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
import { runAndAppendAffinityAudit } from "./affinity_audit.js";
import { runAndAppendDarknessRageAudit } from "./darkness_rage_audit.js";
import {
  annotateWs2MetAttributeWarnings,
  appendCoreProbeFindings,
  appendExtensionFindings,
  collectDeepAuditWarnings,
  isWeGameImportedNotes,
} from "./deep_audit_findings.js";
import { assembleDeepAuditBasePayload } from "./deep_audit_payload.js";
import { getEffectiveInversionChance, parseEnemyEleResists } from "./enemy_resist_audit.js";
import {
  detectConstantLifeFlaskSynergy,
  findHerbalismConstantFlaskSynergies,
} from "./flask_synergy.js";
import {
  auditCampaignQuestRewards,
  auditLineageSupportConflicts,
  type CampaignQuestRewardsAudit,
  type LineageSupportAudit,
  type StructuredQuestRewardMetadata,
} from "./l2_quest_lineage.js";
import {
  auditIncursionLimbs,
  detectQualityBreakpoints,
  evaluateManaSustainabilityCurve,
  type IncursionLimbsAudit,
  type ManaSustainabilityAudit,
  type QualityBreakpointRule,
  type QualityBreakpointsAudit,
} from "./mana_limbs.js";
import { buildPatch10MigrationFindings } from "./patch10_migration.js";
import { probeAndTriageRedText } from "./red_text.js";
import { collectEquippedItemRecords } from "./res_override.js";
import {
  auditDirtyConfigAttribution,
  auditPaddingEhpSupports,
  DEFAULT_OVERCAP_TARGET,
  type DirtyConfigAudit,
  evaluateResistancesCapOvercap,
  type PaddingEhpSupportWarning,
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

export interface DeepAuditResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly redTextGate: RedTextGateSummary;
  readonly dehydration: Readonly<Record<string, unknown>>;
  readonly conversion: Readonly<Record<string, unknown>>;
  readonly tabulateAttribution: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly armour: Readonly<Record<string, unknown>>;
  readonly deflection: Readonly<Record<string, unknown>>;
  readonly block: Readonly<Record<string, unknown>>;
  readonly esChaosCi: Readonly<Record<string, unknown>>;
  readonly pinnacleBuildup: Readonly<Record<string, unknown>>;
  readonly crossbow: Readonly<Record<string, unknown>> | null;
  readonly spirit: Readonly<Record<string, unknown>>;
  readonly charmBloat: Readonly<Record<string, unknown>>;
  readonly bondedRunes: Readonly<Record<string, unknown>>;
  readonly weaponSetSwapAudit: Readonly<Record<string, unknown>>;
  readonly enemyEleResists?: EnemyEleResistsContext | undefined;
  readonly resistances: ResistanceAudit;
  readonly resOverride: ResOverrideScanResult;
  readonly unsupportedMods: UnsupportedModsAudit;
  readonly cookbookNotes: readonly DiagnoseCookbookNote[];
  readonly dirtyConfig: DirtyConfigAudit;
  readonly paddingEhpSupports: readonly PaddingEhpSupportWarning[];
  readonly questRewards: CampaignQuestRewardsAudit;
  readonly lineageSupports: LineageSupportAudit;
  readonly manaSustainability: ManaSustainabilityAudit;
  readonly qualityBreakpoints: QualityBreakpointsAudit;
  readonly incursionLimbs: IncursionLimbsAudit;
  readonly engineDiagnostics: EngineDiagnostics;
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings: readonly string[];
  readonly affinityAudit?: AffinityAuditResult | undefined;
  readonly darknessRageAudit?: DarknessRageAuditResult | undefined;
  readonly treeHealthHints?: TreeHealthHints | undefined;
  readonly squire?: SquireSummary | undefined;
}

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

async function fetchDeepAuditRpcInputs(worker: AnalyzerWorker): Promise<{
  readonly diag: EngineDiagnostics;
  readonly itemsPayload: Record<string, unknown>;
  readonly skillsPayload: Record<string, unknown>;
  readonly configPayload: Record<string, unknown>;
  readonly configPayloadOk: boolean;
  readonly statsPayload: Record<string, unknown>;
  readonly treePayload: Record<string, unknown>;
}> {
  let diag: EngineDiagnostics = {};
  try {
    const rawDiag =
      typeof worker.getEngineDiagnostics === "function"
        ? await worker.getEngineDiagnostics()
        : await worker.call("get_engine_diagnostics", {});
    diag = normalizeEngineDiagnostics(rawDiag);
  } catch {
    diag = {};
  }

  const itemsPayload = await worker.call("list_items", {}).catch(() => ({}));
  const skillsPayload = await worker.call("list_skills", {}).catch(() => ({}));
  let configPayload: Record<string, unknown> = {};
  let configPayloadOk = false;
  try {
    configPayload = await worker.call("list_config", {});
    configPayloadOk = true;
  } catch {
    configPayload = {};
  }
  const statsPayload = await worker
    .call("get_stats", {})
    .then((sRes) => readRecord(sRes, "stats"))
    .catch(() => ({}));
  const treePayload = await worker.call("get_tree_state", {}).catch(() => ({}));

  return {
    diag,
    itemsPayload,
    skillsPayload,
    configPayload,
    configPayloadOk,
    statsPayload,
    treePayload,
  };
}

async function fetchNotesAndCharLevel(
  worker: AnalyzerWorker,
  options: Pick<DeepAuditOptions, "notesText" | "charLevel">,
): Promise<{ readonly notesText: string; readonly charLevel: number | undefined }> {
  let notesText = options.notesText;
  if (notesText === undefined) {
    try {
      const notesRes = await worker.call("get_notes", {});
      notesText = readStringOr(notesRes, "text");
    } catch {
      notesText = "";
    }
  }
  let charLevel = options.charLevel;
  if (charLevel === undefined) {
    try {
      const infoRes = await worker.call("get_build_info", {});
      const lvl = readInteger(infoRes, "level", 0);
      if (lvl > 0) {
        charLevel = lvl;
      }
    } catch {
      charLevel = undefined;
    }
  }
  return { notesText, charLevel };
}

function extractAllocatedNodeIds(
  treePayload: Readonly<Record<string, unknown>>,
): number[] | undefined {
  if (!Array.isArray(treePayload.allocatedNodes)) return undefined;
  return treePayload.allocatedNodes
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    .map((n) => Math.trunc(n));
}

function resolveAuditTreeHealthHints(
  treePayload: Readonly<Record<string, unknown>>,
  statsPayload: Readonly<Record<string, unknown>>,
  probe: Readonly<Record<string, unknown>>,
  worker: AnalyzerWorker,
  options: DeepAuditOptions,
): TreeHealthHints {
  const allocatedNodes = extractAllocatedNodeIds(treePayload) ?? [];
  const rawStats = isRecord(statsPayload.stats) ? statsPayload.stats : statsPayload;
  const className =
    readStringOr(treePayload, "className").trim() ||
    readStringOr(probe, "className").trim() ||
    undefined;
  const ascendClassName =
    readStringOr(treePayload, "ascendClassName").trim() ||
    readStringOr(probe, "ascendClassName").trim() ||
    readStringOr(readRecord(probe, "bondedRunes"), "ascendClassName").trim() ||
    undefined;
  return resolveTreeHealthHints({
    treeState: treePayload,
    allocatedNodes,
    points: options.treePoints,
    stats: rawStats,
    className,
    ascendClassName,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
    graphOverride: options.treeGraphOverride,
  });
}

function resolveAuditAltGemQuality(
  skillsPayload: Readonly<Record<string, unknown>>,
  treePayload: Readonly<Record<string, unknown>>,
  engineDir: string | undefined,
  treeVer: string,
  lang: string | undefined,
): boolean {
  try {
    return (
      resolveUseAltGemQualityFromPayloads({
        skillsPayload,
        treePayload,
        engineDir,
        treeVersion: treeVer || undefined,
        lang,
      }) ?? false
    );
  } catch {
    return false;
  }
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
  const diagEngineDir =
    readStringOr(diag, "engineDir").trim() || readStringOr(diag, "gameDir").trim() || undefined;
  const resolvedEngineDir = options.engineDir ?? worker.engineDir ?? diagEngineDir;
  const treeVer = readStringOr(probe, "treeVersion").trim();
  const effectiveEnginePatch =
    options.enginePatch ?? (treeVer.length > 0 ? inferPatchFromTreeVersion(treeVer) : undefined);
  const redTextRun = await probeAndTriageRedText(worker, {
    allRed: options.allRed,
    skillGroups,
    mainSocketGroup,
    equippedItems: equippedItemDetails,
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
  const unsupportedMods = redTextRun.audit;
  const cookbookNotes = redTextRun.cookbookNotes;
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

  const affinityAudit = runAndAppendAffinityAudit(findings, {
    equippedItems: equippedItemDetails,
    skillGroups,
    treePayload,
    probe,
    enemyEleResists,
    assetsDir: options.assetsDir,
  });

  const darknessRageAudit = runAndAppendDarknessRageAudit(findings, {
    equippedItems: equippedItemDetails,
    skillGroups,
    mainSocketGroup,
    treePayload,
    statsPayload,
    configPayload,
    probe,
    engineDir: resolvedEngineDir,
    assetsDir: options.assetsDir,
  });

  const squire = await runAndAppendSquireAudit(worker, findings, {
    itemsPayload,
    skillsPayload,
    treePayload,
    notesText,
  });
  const warnings = collectDeepAuditWarnings(resOverride, redTextRun, incursionLimbs);

  const treeHealthHints = resolveAuditTreeHealthHints(
    treePayload,
    statsPayload,
    probe,
    worker,
    options,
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
  });

  const tree10OverlayActive = worker.getCaps().tree10Overlay === true;
  return attachVersionStamp(basePayload, {
    pob2Version: readStringOr(probe, "pob2Version") || resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
    ...(tree10OverlayActive ? { tree10OverlayActive: true } : {}),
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
