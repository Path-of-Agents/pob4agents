// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  stripPobColorCodes,
} from "@pob4agents/core";
import {
  type EngineCaps,
  type EngineMethod,
  type EngineMethodParams,
  findDisconnectedPassiveNodes,
  loadTreeGraphFromTree,
  type TreeGraphData,
} from "@pob4agents/lua-bridge";
import { extractActiveSpecNodeIds } from "../classify.js";
import {
  detectAndSanitizeNonShamanBonded,
  detectWorkerResOverrideLines,
  fetchWorkerSavedXml,
} from "./bonded_fixup.js";
import {
  buildTreeDisconnectedWsContext,
  extractAlternateClassStartsFromXml,
  formatTreeDisconnectedWarning,
  parseBuildMetaFromXml,
} from "./scan.js";
import { detectAndFix2401Spirit } from "./spirit_fixup.js";

export { detectWorkerResOverrideLines };

export interface FixupBridgeCaller {
  call<M extends EngineMethod>(method: M, params: EngineMethodParams[M]): Promise<unknown>;
  readonly caps?: EngineCaps | undefined;
}

export interface CleanBuildNotes {
  readonly text: string;
  readonly preview: string;
  readonly lineCount: number;
  readonly rawLength: number;
  readonly hasNotes: boolean;
}

export interface PostLoadFixupsOptions {
  readonly autoFix?: boolean | undefined;
  readonly inputXml?: string | undefined;
  readonly savedXml?: string | null | undefined;
  readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
  readonly requestedNodeIds?: readonly number[] | undefined;
  readonly engineDir?: string | undefined;
  readonly treeGraph?: TreeGraphData | undefined;
}

export interface PostLoadFixupsResult {
  readonly fixups: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly notes: CleanBuildNotes;
  readonly savedXml?: string | null | undefined;
  readonly buildInfo?: Record<string, unknown> | undefined;
  readonly baselineStats?: Record<string, unknown> | undefined;
  readonly disconnectedNodesDropped?: number | undefined;
  readonly requestedNodeCount?: number | undefined;
  readonly loadedNodeCount?: number | undefined;
  readonly droppedNodeIds?: readonly number[] | undefined;
}

export async function fetchCleanNotes(worker: FixupBridgeCaller): Promise<CleanBuildNotes> {
  try {
    const res = await worker.call("get_notes", {});
    const rawText = isRecord(res) ? (readOptionalString(res, "text") ?? "") : "";
    const clean = stripPobColorCodes(rawText);
    const lines = clean.split(/\r?\n/).filter((ln) => ln.trim().length > 0);
    return {
      text: clean,
      preview: lines.slice(0, 12).join("\n"),
      lineCount: lines.length,
      rawLength: rawText.length,
      hasNotes: clean.length > 0,
    };
  } catch {
    return { text: "", preview: "", lineCount: 0, rawLength: 0, hasNotes: false };
  }
}

async function detectAndFix2536MainSkill(
  worker: FixupBridgeCaller,
  autoFix: boolean,
): Promise<{ readonly fixups: Record<string, unknown>[]; readonly warnings: string[] }> {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  if (worker.caps?.deepAuditProbe !== true) {
    return { fixups, warnings };
  }
  try {
    const res = await worker.call("select_best_main_skill", { apply: autoFix });
    if (!isRecord(res)) {
      return { fixups, warnings };
    }
    if (
      readOptionalBoolean(res, "changed") === true ||
      readOptionalBoolean(res, "recommended") === true
    ) {
      fixups.push({
        issue: "#2536",
        kind: "smart_main_skill_stat_set",
        applied: readOptionalBoolean(res, "applied") === true,
        beforeGroup: res.beforeGroup,
        afterGroup: res.afterGroup,
        beforeStatSet: res.beforeStatSet,
        afterStatSet: res.afterStatSet,
        skillName: res.skillName,
        statSetLabel: res.statSetLabel,
        beforeDps: readOptionalNumber(res, "beforeDps") ?? 0,
        afterDps: readOptionalNumber(res, "afterDps") ?? 0,
      });
      warnings.push(
        `[#2536] Main skill calibrated to group #${String(res.afterGroup ?? "")} '${String(res.skillName ?? "")}' (statSet=${String(res.afterStatSet ?? "")}, DPS ${Math.round(readOptionalNumber(res, "beforeDps") ?? 0)} -> ${Math.round(readOptionalNumber(res, "afterDps") ?? 0)}).`,
      );
    }
  } catch {
    // Skip if unsupported by worker.
  }
  return { fixups, warnings };
}

interface TreeDisconnectedCheckResult {
  readonly fixups: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly disconnectedNodesDropped?: number | undefined;
  readonly requestedNodeCount?: number | undefined;
  readonly loadedNodeCount?: number | undefined;
  readonly droppedNodeIds?: readonly number[] | undefined;
}

async function detectDisconnectedTreeNodes(
  worker: FixupBridgeCaller,
  options: PostLoadFixupsOptions,
): Promise<TreeDisconnectedCheckResult> {
  const rawRequested =
    options.requestedNodeIds ??
    (options.inputXml !== undefined ? extractActiveSpecNodeIds(options.inputXml) : []);
  const requestedSet = new Set<number>();
  for (const nid of rawRequested) {
    if (Number.isInteger(nid) && nid > 0) {
      requestedSet.add(nid);
    }
  }
  if (requestedSet.size === 0) {
    return { fixups: [], warnings: [] };
  }

  let droppedIds: number[] | null = null;
  let loadedCount = requestedSet.size;
  try {
    const ts = await worker.call("get_tree_state", {});
    if (isRecord(ts) && Array.isArray(ts.allocatedNodes)) {
      const loadedSet = new Set<number>();
      for (const n of ts.allocatedNodes) {
        if (typeof n === "number" && Number.isInteger(n)) {
          loadedSet.add(n);
        }
      }
      loadedCount = loadedSet.size;
      droppedIds = [...requestedSet].filter((id) => !loadedSet.has(id)).sort((a, b) => a - b);
    }
  } catch {
    // Fall back to TreeData graph connectivity when available.
  }

  if (droppedIds === null && (options.treeGraph !== undefined || options.engineDir !== undefined)) {
    const meta = options.inputXml !== undefined ? parseBuildMetaFromXml(options.inputXml) : null;
    let className = meta?.className ?? "";
    let ascendClassName = meta?.ascendClassName ?? "";
    let classId = meta?.classId;
    let treeVersion = meta?.treeVersion;
    try {
      const info = await worker.call("get_build_info", {});
      if (isRecord(info)) {
        className = readOptionalString(info, "className") ?? className;
        ascendClassName = readOptionalString(info, "ascendClassName") ?? ascendClassName;
        classId = readOptionalNumber(info, "classId") ?? classId;
        treeVersion = readOptionalString(info, "treeVersion") ?? treeVersion;
      }
    } catch {
      // Keep XML-derived metadata.
    }
    const graph =
      options.treeGraph ??
      (options.engineDir !== undefined
        ? loadTreeGraphFromTree(options.engineDir, treeVersion)
        : null);
    if (graph !== null) {
      const alternateClassStarts =
        options.inputXml !== undefined ? extractAlternateClassStartsFromXml(options.inputXml) : [];
      const disc = findDisconnectedPassiveNodes([...requestedSet], graph, {
        className,
        classId,
        ascendClassName,
        ...(alternateClassStarts.length > 0 ? { alternateClassStarts } : {}),
      });
      droppedIds = [...disc.droppedNodeIds];
      loadedCount = disc.connectedNodeCount;
    }
  }

  if (droppedIds === null || droppedIds.length === 0) {
    return { fixups: [], warnings: [] };
  }
  const capped = droppedIds.slice(0, 20);
  return {
    fixups: [
      {
        issue: "tree_disconnected",
        kind: "disconnected_passive_nodes",
        disconnectedNodesDropped: droppedIds.length,
        requestedNodeCount: requestedSet.size,
        loadedNodeCount: loadedCount,
        droppedNodeIds: capped,
      },
    ],
    warnings: [
      formatTreeDisconnectedWarning(
        requestedSet.size,
        loadedCount,
        droppedIds,
        buildTreeDisconnectedWsContext(options.inputXml, droppedIds),
      ),
    ],
    disconnectedNodesDropped: droppedIds.length,
    requestedNodeCount: requestedSet.size,
    loadedNodeCount: loadedCount,
    droppedNodeIds: capped,
  };
}

/**
 * Run post-load PoE2 fixups (tree-disconnected, #2401 Spirit, #2536 main skill, non-Shaman Bonded, res_override, Notes).
 */
export async function applyPostLoadFixups(
  worker: FixupBridgeCaller,
  options: PostLoadFixupsOptions = {},
): Promise<PostLoadFixupsResult> {
  const autoFix = options.autoFix !== false;
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];

  const treeDisc = await detectDisconnectedTreeNodes(worker, options);
  fixups.push(...treeDisc.fixups);
  warnings.push(...treeDisc.warnings);

  const r1 = await detectAndFix2401Spirit(worker, autoFix);
  fixups.push(...r1.fixups);
  warnings.push(...r1.warnings);
  const r1Mutated =
    r1.mutated || r1.fixups.some((f) => f.autoFixed === true || f.stateDirty === true);
  const r1RollbackFailed = r1.rollbackFailed || r1.fixups.some((f) => f.stateDirty === true);
  const effectiveAutoFix = r1RollbackFailed ? false : autoFix;

  const r2 = await detectAndFix2536MainSkill(worker, effectiveAutoFix);
  fixups.push(...r2.fixups);
  warnings.push(...r2.warnings);

  const savedXml =
    options.savedXml !== undefined && !r1Mutated
      ? options.savedXml
      : await fetchWorkerSavedXml(worker);
  const r3 = await detectAndSanitizeNonShamanBonded(
    worker,
    effectiveAutoFix,
    savedXml,
    options.buildInfo,
  );
  fixups.push(...r3.fixups);
  warnings.push(...r3.warnings);

  const xmlAfterBonded = r3.mutated || r1RollbackFailed ? null : savedXml;
  const resScan = await detectWorkerResOverrideLines(worker, xmlAfterBonded);
  if (resScan.matches.length > 0) {
    fixups.push({
      issue: "res_override_lines",
      kind: "asymmetric_resistance_is_lines",
      affectedElements: resScan.affectedElements,
      affectedSlots: resScan.affectedSlots,
      matches: resScan.matches,
    });
    warnings.push(...resScan.warnings);
  }

  const r2Applied = r2.fixups.some((f) => f.applied === true);
  const baselineStats = !r1Mutated && !r2Applied && !r3.mutated ? r1.baselineStats : undefined;
  const notes = await fetchCleanNotes(worker);
  return {
    fixups,
    warnings,
    notes,
    savedXml: xmlAfterBonded,
    ...(r3.buildInfo !== undefined ? { buildInfo: r3.buildInfo } : {}),
    ...(baselineStats !== undefined ? { baselineStats } : {}),
    ...(treeDisc.disconnectedNodesDropped !== undefined
      ? {
          disconnectedNodesDropped: treeDisc.disconnectedNodesDropped,
          requestedNodeCount: treeDisc.requestedNodeCount,
          loadedNodeCount: treeDisc.loadedNodeCount,
          droppedNodeIds: treeDisc.droppedNodeIds,
        }
      : {}),
  };
}
