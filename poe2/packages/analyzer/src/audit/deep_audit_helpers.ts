// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readStringOr, stripPobColorCodes } from "@pob4agents/core";
import { captureDigest } from "@pob4agents/lua-bridge";
import type { DiagnoseFinding, EngineDiagnostics } from "@pob4agents/schema";
import {
  detectKnownTriggerSkillFromText,
  evaluateTriggerModel,
  hasTriggerSkillAssociation,
  resolveKnownMinUseTime,
  type TreeGraph,
  type TreeHealthHints,
} from "@pob4agents/solvers";
import { resolveUseAltGemQualityFromPayloads } from "../inspect_details.js";
import { normalizeEngineDiagnostics } from "../inspect_slim.js";
import { runAndAppendSquireAudit } from "../squire_worker.js";
import { resolveTreeHealthHints } from "../tree/health_hints.js";
import { inferPatchFromTreeVersion } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
} from "../worker_adapter.js";
import { runAndAppendAffinityAudit } from "./affinity_audit.js";
import { runAndAppendDarknessRageAudit } from "./darkness_rage_audit.js";
import type { parseEnemyEleResists } from "./enemy_resist_audit.js";
import type { collectEquippedItemRecords } from "./res_override.js";

export function resolvePrimaryDpsFromStats(stats: Readonly<Record<string, unknown>>): number {
  const fullDps = readFiniteNumber(stats, "FullDPS", 0);
  if (fullDps > 0) {
    return fullDps;
  }
  return readFiniteNumber(stats, "CombinedDPS", 0) || readFiniteNumber(stats, "TotalDPS", 0);
}

export interface DeepAuditHelperOptions {
  readonly engineDir?: string | undefined;
  readonly enginePatch?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly charLevel?: number | undefined;
  readonly notesText?: string | undefined;
  readonly treePoints?: Readonly<Record<string, unknown>> | undefined;
  readonly treeGraphOverride?: TreeGraph | undefined;
}

export interface PreloadedDeepAuditInputs {
  readonly diag?: EngineDiagnostics | undefined;
  readonly stats?: Readonly<Record<string, unknown>> | undefined;
}

export async function fetchDeepAuditRpcInputs(
  worker: AnalyzerWorker,
  preloaded?: PreloadedDeepAuditInputs,
): Promise<{
  readonly diag: EngineDiagnostics;
  readonly itemsPayload: Record<string, unknown>;
  readonly skillsPayload: Record<string, unknown>;
  readonly configPayload: Record<string, unknown>;
  readonly configPayloadOk: boolean;
  readonly statsPayload: Record<string, unknown>;
  readonly treePayload: Record<string, unknown>;
}> {
  let diag: EngineDiagnostics = preloaded?.diag ?? {};
  if (preloaded?.diag === undefined) {
    try {
      const rawDiag =
        typeof worker.getEngineDiagnostics === "function"
          ? await worker.getEngineDiagnostics()
          : await worker.call("get_engine_diagnostics", {});
      diag = normalizeEngineDiagnostics(rawDiag);
    } catch {
      diag = {};
    }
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
  const statsPayload =
    preloaded?.stats !== undefined
      ? { ...preloaded.stats }
      : await worker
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

export async function fetchNotesAndCharLevel(
  worker: AnalyzerWorker,
  options: Pick<DeepAuditHelperOptions, "notesText" | "charLevel">,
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

export function extractAllocatedNodeIds(
  treePayload: Readonly<Record<string, unknown>>,
): number[] | undefined {
  if (!Array.isArray(treePayload.allocatedNodes)) return undefined;
  return treePayload.allocatedNodes
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    .map((n) => Math.trunc(n));
}

export function resolveAuditTreeHealthHints(
  treePayload: Readonly<Record<string, unknown>>,
  statsPayload: Readonly<Record<string, unknown>>,
  probe: Readonly<Record<string, unknown>>,
  worker: AnalyzerWorker,
  options: DeepAuditHelperOptions,
  charLevel?: number,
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
  const resolvedLevel = charLevel ?? options.charLevel;
  return resolveTreeHealthHints({
    treeState: treePayload,
    allocatedNodes,
    points: options.treePoints,
    ...(resolvedLevel !== undefined && resolvedLevel > 0 ? { charLevel: resolvedLevel } : {}),
    stats: rawStats,
    className,
    ascendClassName,
    engineDir: options.engineDir ?? worker.engineDir,
    treeVersion: readStringOr(probe, "treeVersion") || undefined,
    graphOverride: options.treeGraphOverride,
  });
}

export function resolveAuditAltGemQuality(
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

export function resolveAuditEngineContext(
  diag: EngineDiagnostics,
  probe: Readonly<Record<string, unknown>>,
  worker: AnalyzerWorker,
  options: DeepAuditHelperOptions,
): {
  readonly resolvedEngineDir: string | undefined;
  readonly treeVer: string;
  readonly effectiveEnginePatch: string | undefined;
} {
  const diagEngineDir =
    readStringOr(diag, "engineDir").trim() || readStringOr(diag, "gameDir").trim() || undefined;
  const resolvedEngineDir = options.engineDir ?? worker.engineDir ?? diagEngineDir;
  const treeVer = readStringOr(probe, "treeVersion").trim();
  const effectiveEnginePatch =
    options.enginePatch ?? (treeVer.length > 0 ? inferPatchFromTreeVersion(treeVer) : undefined);
  return { resolvedEngineDir, treeVer, effectiveEnginePatch };
}

export async function runDeepAuditSupplementalModules(
  worker: AnalyzerWorker,
  findings: DiagnoseFinding[],
  ctx: {
    readonly equippedItemDetails: Awaited<ReturnType<typeof collectEquippedItemRecords>>;
    readonly skillGroups: readonly Readonly<Record<string, unknown>>[];
    readonly mainSocketGroup: number;
    readonly itemsPayload: Readonly<Record<string, unknown>>;
    readonly skillsPayload: Readonly<Record<string, unknown>>;
    readonly treePayload: Readonly<Record<string, unknown>>;
    readonly statsPayload: Readonly<Record<string, unknown>>;
    readonly configPayload: Readonly<Record<string, unknown>>;
    readonly probe: Readonly<Record<string, unknown>>;
    readonly redTextProbe?: Readonly<Record<string, unknown>> | undefined;
    readonly enemyEleResists: ReturnType<typeof parseEnemyEleResists>;
    readonly resolvedEngineDir: string | undefined;
    readonly notesText: string;
    readonly options: DeepAuditHelperOptions;
  },
) {
  const affinityAudit = runAndAppendAffinityAudit(findings, {
    equippedItems: ctx.equippedItemDetails,
    skillGroups: ctx.skillGroups,
    treePayload: ctx.treePayload,
    probe: ctx.probe,
    redTextProbe: ctx.redTextProbe,
    enemyEleResists: ctx.enemyEleResists,
    assetsDir: ctx.options.assetsDir,
  });
  const darknessRageAudit = runAndAppendDarknessRageAudit(findings, {
    equippedItems: ctx.equippedItemDetails,
    skillGroups: ctx.skillGroups,
    mainSocketGroup: ctx.mainSocketGroup,
    treePayload: ctx.treePayload,
    statsPayload: ctx.statsPayload,
    configPayload: ctx.configPayload,
    probe: ctx.probe,
    engineDir: ctx.resolvedEngineDir,
    assetsDir: ctx.options.assetsDir,
  });
  const squire = await runAndAppendSquireAudit(worker, findings, {
    itemsPayload: ctx.itemsPayload,
    skillsPayload: ctx.skillsPayload,
    treePayload: ctx.treePayload,
    notesText: ctx.notesText,
  });
  return { affinityAudit, darknessRageAudit, squire };
}

export function sanitizeNodePowerRows(
  rows: readonly Readonly<Record<string, unknown>>[],
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  return rows.map((row) => {
    const next: Record<string, unknown> = { ...row };
    for (const key of ["name", "dn", "powerStr", "pathPowerStr"] as const) {
      const val = next[key];
      if (typeof val === "string") {
        next[key] = stripPobColorCodes(val);
      }
    }
    return next;
  });
}

export async function buildPreloadedDigest(
  worker: AnalyzerWorker,
  preloadedStats: Readonly<Record<string, unknown>>,
  preloadedBuildInfo?: Readonly<Record<string, unknown>>,
): Promise<Awaited<ReturnType<typeof captureDigest>>> {
  const { callBatch: _omitBatch, ...rest } = worker;
  return captureDigest({
    ...rest,
    call: async (method, params) => {
      if (method === "get_stats") {
        return { stats: preloadedStats };
      }
      if (method === "get_build_info" && preloadedBuildInfo !== undefined) {
        return { ...preloadedBuildInfo };
      }
      return worker.call(method, params ?? {});
    },
  });
}

export function appendTriggerSpeedCapFinding(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  equippedItems: readonly { readonly name?: string; readonly rawText: string }[],
  statsPayload: Readonly<Record<string, unknown>>,
  findings: DiagnoseFinding[],
  mainSocketGroup = 1,
): void {
  const mainGrp = skillGroups[mainSocketGroup - 1] ?? skillGroups[0];
  if (mainGrp === undefined) return;
  const allSkillTexts: string[] = [];
  for (const g of skillGroups) {
    allSkillTexts.push(
      readStringOr(g, "label"),
      readStringOr(g, "displayLabel"),
      readStringOr(g, "source"),
    );
    for (const gem of readRecordArray(g, "gems")) {
      if (gem.enabled === false) continue;
      allSkillTexts.push(readStringOr(gem, "nameSpec"), readStringOr(gem, "name"));
    }
  }
  const itemText = equippedItems.map((it) => `${it.name ?? ""}\n${it.rawText}`).join("\n");
  const combinedText = `${allSkillTexts.join("\n")}\n${itemText}`;

  const mainLabel =
    readStringOr(mainGrp, "displayLabel") || readStringOr(mainGrp, "label") || "Main Skill";
  const mainSource = readStringOr(mainGrp, "source");
  const mainGems = readRecordArray(mainGrp, "gems").filter((g) => g.enabled !== false);
  const firstGemName =
    mainGems[0] !== undefined
      ? readStringOr(mainGems[0], "nameSpec") || readStringOr(mainGems[0], "name")
      : "";
  const primarySkillName = firstGemName || mainLabel;

  const detectedTrigger = detectKnownTriggerSkillFromText(combinedText);
  const hasMjolnerOrThunderstep =
    /\bmj[öo]lner\b|\bthundergod'?s\s+wrath\b|\bthunderstep\b|\bthunderous\s+impact\b/i.test(
      combinedText,
    );
  const triggerSkill =
    detectedTrigger !== undefined &&
    hasTriggerSkillAssociation({
      primarySkillName,
      primarySkillSource: mainSource,
      candidateTriggerSkill: detectedTrigger,
      buildXmlText: combinedText,
    })
      ? detectedTrigger
      : undefined;
  if (triggerSkill === undefined && !hasMjolnerOrThunderstep) return;

  const known = resolveKnownMinUseTime(triggerSkill ?? primarySkillName);
  const speed = readFiniteNumber(statsPayload, "Speed", 0);
  const avgHit = readFiniteNumber(statsPayload, "AverageDamage", 0);
  const rawPanelDps =
    readFiniteNumber(statsPayload, "CombinedDPS", 0) ||
    readFiniteNumber(statsPayload, "TotalDPS", 0);
  const model = evaluateTriggerModel({
    skillName: primarySkillName,
    triggerSkillName: triggerSkill ?? (hasMjolnerOrThunderstep ? primarySkillName : undefined),
    avgHit,
    rawPanelDps,
    triggerAps: speed > 0 ? speed : undefined,
    minUseTimeSec: known.minUseTimeSec,
  });
  const capRateText =
    known.minUseTimeSec !== undefined
      ? `fixed +${known.minUseTimeSec}s attack-time floor (minUseTime=${known.minUseTimeSec}s, asymptotic max ~${(1 / known.minUseTimeSec).toFixed(2)} triggers/s; not a fixed cooldown)`
      : "trigger cooldown / minUseTime ceiling";
  const speedPart = speed > 0 ? ` (current Speed=${speed.toFixed(2)}/s)` : "";
  findings.push({
    category: "trigger_speed_cap",
    severity: model.cappedByMinUseTime ? "warning" : "advisory",
    code: model.cappedByMinUseTime ? "trigger_min_use_time_capped" : "trigger_cooldown_ceiling",
    message: `Trigger setup (\`${primarySkillName}\`${triggerSkill ? ` via ${triggerSkill}` : ""}) is bounded by ${capRateText}${speedPart}; do not over-invest in attack speed above the trigger ceiling (yields 0% true trigger DPS).`,
    details: {
      primarySkillName,
      ...(triggerSkill !== undefined ? { triggerSkillName: triggerSkill } : {}),
      ...(known.minUseTimeSec !== undefined ? { minUseTimeSec: known.minUseTimeSec } : {}),
      ...(speed > 0 ? { speed } : {}),
      cappedByMinUseTime: model.cappedByMinUseTime,
    },
  });
}
