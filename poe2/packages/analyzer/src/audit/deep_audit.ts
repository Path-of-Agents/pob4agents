// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  GAME_ID,
  ownValue,
  readBooleanOr,
  readStringOr,
} from "@pob4agents/core";
import {
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "@pob4agents/importers/pure";
import type { QuestRewardKeys } from "@pob4agents/lua-bridge";
import type {
  CookbookRuntimeBundle,
  DiagnoseCookbookNote,
  DiagnoseFinding,
  EngineDiagnostics,
  RedTextGateSummary,
  ResistanceAudit,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import { type BuildSummaryResult, buildSummary, fetchCleanNotesData } from "../inspect.js";
import { normalizeEngineDiagnostics } from "../inspect_slim.js";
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
import {
  annotateWs2MetAttributeWarnings,
  appendCoreProbeFindings,
  appendExtensionFindings,
  isWeGameImportedNotes,
} from "./deep_audit_findings.js";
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
}

export interface DiagnoseOptions extends DeepAuditOptions {
  readonly includeNodePower?: boolean | undefined;
  readonly maxDepth?: number | undefined;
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

  let itemsPayload: Record<string, unknown> = {};
  try {
    itemsPayload = await worker.call("list_items", {});
  } catch {
    itemsPayload = {};
  }

  let skillsPayload: Record<string, unknown> = {};
  try {
    skillsPayload = await worker.call("list_skills", {});
  } catch {
    skillsPayload = {};
  }

  let configPayload: Record<string, unknown> = {};
  let configPayloadOk = false;
  try {
    configPayload = await worker.call("list_config", {});
    configPayloadOk = true;
  } catch {
    configPayload = {};
    configPayloadOk = false;
  }

  let statsPayload: Record<string, unknown> = {};
  try {
    const sRes = await worker.call("get_stats", {});
    statsPayload = readRecord(sRes, "stats");
  } catch {
    statsPayload = {};
  }

  let treePayload: Record<string, unknown> = {};
  try {
    treePayload = await worker.call("get_tree_state", {});
  } catch {
    treePayload = {};
  }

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

function isTsUnsupportedError(error: unknown): boolean {
  return error instanceof AppError && error.code === "POE2-TS-ENGINE-UNSUPPORTED";
}

function readOwnFiniteNumber(
  stats: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const raw = ownValue(stats, key);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function buildResistsFromStatsPayload(
  stats: Readonly<Record<string, unknown>>,
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const elem of ["Fire", "Cold", "Lightning", "Chaos"] as const) {
    const finalVal = readOwnFiniteNumber(stats, `${elem}Resist`) ?? 0;
    const totalRaw = readOwnFiniteNumber(stats, `${elem}ResistTotal`);
    const totalVal = totalRaw ?? finalVal;
    const explicitCap = readOwnFiniteNumber(stats, `${elem}ResistMax`);
    const overcap = readOwnFiniteNumber(stats, `${elem}ResistOverCap`);
    const missing = readOwnFiniteNumber(stats, `Missing${elem}Resist`);
    let cap: number | undefined;
    if (explicitCap !== undefined) {
      cap = explicitCap;
    } else if (overcap !== undefined && overcap > 0) {
      cap = totalRaw !== undefined ? totalRaw - overcap : finalVal;
    } else if (missing !== undefined) {
      cap = finalVal + missing;
    }
    out[elem] = {
      final: finalVal,
      total: totalVal,
      ...(cap !== undefined ? { cap } : {}),
    };
  }
  return out;
}

async function fetchDeepAuditProbes(worker: AnalyzerWorker): Promise<{
  readonly probe: Record<string, unknown>;
  readonly dehydration: Record<string, unknown>;
  readonly probeNotPorted: boolean;
  readonly tsPartialWarnings: readonly string[];
}> {
  const tsPartialWarnings: string[] = [];
  const allowTsPartial = worker.getCaps().deepAuditProbe === false;

  let probe: Record<string, unknown>;
  let probeNotPorted = false;
  try {
    probe = await worker.call("deep_audit_probe", {}, 45_000);
  } catch (error) {
    if (!allowTsPartial || !isTsUnsupportedError(error)) {
      throw error;
    }
    probeNotPorted = true;
    probe = {};
    tsPartialWarnings.push(
      "[ts-engine-partial] deep_audit_probe is not ported on the experimental TS engine; Lua-only deep probes are marked notPorted.",
    );
  }

  let dehydration: Record<string, unknown>;
  try {
    dehydration = await worker.call("eval_honest_dehydration", {}, 45_000);
  } catch (error) {
    if (!allowTsPartial || !isTsUnsupportedError(error)) {
      throw error;
    }
    dehydration = { notPorted: true, engine: "ts", method: "eval_honest_dehydration" };
    tsPartialWarnings.push(
      "[ts-engine-partial] eval_honest_dehydration is not ported on the experimental TS engine; 4-dim dehydration skipped.",
    );
  }

  return { probe, dehydration, probeNotPorted, tsPartialWarnings };
}

export async function runDeepAudit(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DeepAuditOptions = {},
): Promise<DeepAuditResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const { probe, dehydration, probeNotPorted, tsPartialWarnings } =
    await fetchDeepAuditProbes(worker);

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
    equippedItemDetails
      .filter((d) => d.rawText.length > 0)
      .map((d) => ({ slotName: d.slotName, itemName: d.itemName, rawText: d.rawText })),
  );
  const constantLifeFlask = detectConstantLifeFlaskSynergy(equippedItemDetails);
  const rawResists = probeNotPorted
    ? buildResistsFromStatsPayload(statsPayload)
    : readRecord(probe, "resists");
  const resAudit = evaluateResistancesCapOvercap(rawResists, {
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
  });
  const lineageSupports = auditLineageSupportConflicts(skillGroups);
  const manaSustainability = await evaluateManaSustainabilityCurve(
    worker,
    statsPayload,
    skillGroups,
    { liveProbe: options.liveManaProbe, mainSocketGroup },
  );
  const qualityBreakpoints = detectQualityBreakpoints(skillGroups, {
    engineDir: resolvedEngineDir,
    qualityRules: options.qualityRules,
    extraRules: options.extraQualityRules,
  });
  const incursionLimbs = await auditIncursionLimbs(worker, itemsPayload, statsPayload, {
    evaluateCowDehydration: options.evaluateLimbDehydration,
  });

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
  );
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
  );

  const warnings: string[] = [
    ...tsPartialWarnings,
    ...resOverride.warnings,
    ...redTextRun.cookbookWarnings,
  ];
  if (!redTextRun.probeOk) {
    warnings.push(
      "[red-text-probe-degraded] red_text_probe failed; red-text gate cache skipped for this call.",
    );
  }
  if (incursionLimbs.lostOnDeathWarning !== null) {
    warnings.push(incursionLimbs.lostOnDeathWarning);
  }

  const unportedProbe = (section: string): Record<string, unknown> => ({
    notPorted: true,
    engine: "ts",
    section,
  });
  const basePayload = {
    ok: true as const,
    game: GAME_ID,
    redTextGate: unsupportedMods.gate,
    dehydration,
    conversion: probeNotPorted ? unportedProbe("conversion") : readRecord(probe, "conversion"),
    tabulateAttribution: readRecordArray(probe, "tabulateAttribution"),
    armour: probeNotPorted ? unportedProbe("armour") : readRecord(probe, "armour"),
    deflection: probeNotPorted ? unportedProbe("deflection") : readRecord(probe, "deflection"),
    block: probeNotPorted ? unportedProbe("block") : readRecord(probe, "block"),
    esChaosCi: probeNotPorted ? unportedProbe("esChaosCi") : readRecord(probe, "esChaosCi"),
    pinnacleBuildup: probeNotPorted
      ? unportedProbe("pinnacleBuildup")
      : readRecord(probe, "pinnacleBuildup"),
    crossbow: readOptionalRecord(probe, "crossbow") ?? null,
    spirit: probeNotPorted ? unportedProbe("spirit") : readRecord(probe, "spirit"),
    charmBloat: probeNotPorted ? unportedProbe("charmBloat") : readRecord(probe, "charmBloat"),
    bondedRunes: probeNotPorted ? unportedProbe("bondedRunes") : readRecord(probe, "bondedRunes"),
    weaponSetSwapAudit: probeNotPorted
      ? unportedProbe("weaponSetSwapAudit")
      : readRecord(probe, "weaponSetSwapAudit"),
    resistances: resAudit,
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
    engineDiagnostics: diag,
    findings,
    warnings,
  };

  return attachVersionStamp(basePayload, {
    pob2Version: readStringOr(probe, "pob2Version") || resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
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
  const audit = await runDeepAudit(worker, {
    ...options,
    charLevel: options.charLevel ?? rawSummary.build.level,
    notesText: options.notesText ?? notes.text,
  });
  const summary = annotateWs2MetAttributeWarnings(rawSummary, audit.weaponSetSwapAudit);
  const diagWarnings = [...audit.warnings];

  let nodePower: Record<string, unknown> | undefined;
  if (options.includeNodePower) {
    try {
      const npRaw = await worker.call("node_power", { maxDepth: options.maxDepth ?? 4 }, 45_000);
      const topNodes = readRecordArray(npRaw, "report")
        .filter((r) => !readBooleanOr(r, "allocated", false))
        .slice(0, 10);
      const classNameZh = readStringOr(npRaw, "classNameZh").trim();
      nodePower = {
        stat: npRaw.stat,
        classId: npRaw.classId,
        className: npRaw.className,
        ...(classNameZh.length > 0 ? { classNameZh } : {}),
        weaponSet: npRaw.weaponSet,
        topNodes,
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
    },
    {
      pob2Version: audit.pob2Version,
      treeVersion: audit.versionStamp.treeVersion,
    },
  );
}
