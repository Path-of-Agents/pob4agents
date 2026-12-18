// SPDX-License-Identifier: GPL-3.0-only
import {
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
import { isRecord } from "../../shared/guards.js";
import { extractActiveSpecNodeIds } from "../classify.js";
import {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./fox_idol_bonded.js";
import {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "./res_override.js";
import {
  buildTreeDisconnectedWsContext,
  extractAlternateClassStartsFromXml,
  extractEquippedItemsFromXml,
  formatBondedNonShamanWarning,
  formatTreeDisconnectedWarning,
  parseBuildMetaFromXml,
  type XmlEquippedItem,
} from "./scan.js";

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

async function detectAndFix2401Spirit(
  worker: FixupBridgeCaller,
  autoFix: boolean,
): Promise<{ readonly fixups: Record<string, unknown>[]; readonly warnings: string[] }> {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let stats: Record<string, unknown>;
  let wsState: Record<string, unknown>;
  let skills: Record<string, unknown>;
  try {
    const statsResp = await worker.call("get_stats", {});
    stats = isRecord(statsResp) && isRecord(statsResp.stats) ? statsResp.stats : {};
    const wsResp = await worker.call("get_weapon_set_state", {});
    wsState = isRecord(wsResp) ? wsResp : {};
    const skillsResp = await worker.call("list_skills", {});
    skills = isRecord(skillsResp) ? skillsResp : {};
  } catch {
    return { fixups, warnings };
  }

  const spiritTotal = readOptionalNumber(stats, "Spirit") ?? 0;
  const spiritUnres = readOptionalNumber(stats, "SpiritUnreserved") ?? spiritTotal;
  if (spiritUnres >= 0) {
    return { fixups, warnings };
  }

  const activeWs = readOptionalBoolean(wsState, "useSecondWeaponSet") === true ? 2 : 1;
  const wsGroups = Array.isArray(wsState.skillWeaponSets) ? wsState.skillWeaponSets : [];
  const groups = Array.isArray(skills.groups) ? skills.groups : [];
  const offSet: Array<{
    readonly index: number;
    readonly label: string;
    readonly slot: string;
    readonly reason: string;
  }> = [];

  for (let i = 0; i < wsGroups.length; i += 1) {
    const gWs = wsGroups[i];
    if (!isRecord(gWs) || readOptionalBoolean(gWs, "enabled") !== true) {
      continue;
    }
    const idx = i + 1;
    const rawGrp = groups[i];
    const grpInfo = isRecord(rawGrp) ? rawGrp : {};
    const slotName = readOptionalString(grpInfo, "slot") ?? "";
    const set1 = readOptionalBoolean(gWs, "set1");
    const set2 = readOptionalBoolean(gWs, "set2");
    const eg1 = readOptionalBoolean(gWs, "gem1EnableGlobal1");
    const eg2 = readOptionalBoolean(gWs, "gem1EnableGlobal2");

    const isOffSlot =
      (activeWs === 1 && slotName.includes("Swap")) ||
      (activeWs === 2 && (slotName === "Weapon 1" || slotName === "Weapon 2"));
    const isOffBinding =
      (activeWs === 1 && set1 === false && set2 === true) ||
      (activeWs === 2 && set2 === false && set1 === true) ||
      (activeWs === 1 && eg1 === false && eg2 === true) ||
      (activeWs === 2 && eg2 === false && eg1 === true);

    if (isOffSlot || isOffBinding) {
      offSet.push({
        index: idx,
        label:
          readOptionalString(gWs, "label") ??
          readOptionalString(grpInfo, "label") ??
          `Group #${idx}`,
        slot: slotName,
        reason: isOffSlot ? "off_weapon_set_slot" : "off_weapon_set_binding",
      });
    }
  }

  if (offSet.length === 0) {
    let isWeGame = false;
    try {
      const notesResp = await worker.call("get_notes", {});
      const notesRaw = isRecord(notesResp) ? (readOptionalString(notesResp, "text") ?? "") : "";
      isWeGame = notesRaw.includes("WeGame PoE2 CN Import");
    } catch {
      // Best-effort check.
    }
    fixups.push({
      issue: "spirit_negative_active_set",
      kind: "negative_spirit_active_set",
      activeWeaponSet: activeWs,
      spiritTotal,
      spiritUnreserved: spiritUnres,
      isWeGameImport: isWeGame,
      autoFixed: false,
    });
    warnings.push(
      isWeGame
        ? `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): WeGame API does not export persistent Spirit aura toggle states; verify enabled auras.`
        : `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): Active weapon-set persistent Spirit is negative; verify enabled auras.`,
    );
    return { fixups, warnings };
  }

  const disabledGroups: typeof offSet = [];
  let afterUnres = spiritUnres;
  if (autoFix) {
    for (const cand of offSet) {
      try {
        await worker.call("set_group", { index: cand.index, enabled: false });
        disabledGroups.push(cand);
      } catch {
        // Continue best-effort.
      }
    }
    if (disabledGroups.length > 0) {
      try {
        const afterResp = await worker.call("get_stats", {});
        const afterStats = isRecord(afterResp) && isRecord(afterResp.stats) ? afterResp.stats : {};
        afterUnres = readOptionalNumber(afterStats, "SpiritUnreserved") ?? afterUnres;
      } catch {
        // Keep previous value.
      }
    }
  }

  fixups.push({
    issue: "#2401",
    kind: "false_negative_spirit_offset_aura",
    activeWeaponSet: activeWs,
    spiritUnreservedBefore: spiritUnres,
    spiritUnreservedAfter: afterUnres,
    detectedGroups: offSet,
    autoFixed: disabledGroups.length > 0,
    disabledGroups,
  });
  warnings.push(
    disabledGroups.length > 0
      ? `[#2401] Disabled ${disabledGroups.length} inactive weapon-set aura/persistent group(s) (SpiritUnreserved ${Math.round(spiritUnres)} -> ${Math.round(afterUnres)}).`
      : `[#2401] Detected ${offSet.length} inactive weapon-set aura/persistent group(s) causing negative SpiritUnreserved (${Math.round(spiritUnres)}).`,
  );
  return { fixups, warnings };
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

async function fetchWorkerSavedXml(worker: FixupBridgeCaller): Promise<string | null> {
  try {
    const res = await worker.call("save_xml", {});
    const xml = isRecord(res) ? readOptionalString(res, "xml") : undefined;
    return xml?.includes("<Items") ? xml : null;
  } catch {
    return null;
  }
}

async function collectWorkerEquippedItems(
  worker: FixupBridgeCaller,
  savedXml: string | null,
): Promise<readonly XmlEquippedItem[]> {
  if (savedXml !== null) {
    const fromXml = extractEquippedItemsFromXml(savedXml);
    if (fromXml.length > 0) {
      return fromXml;
    }
  }
  const equipped: XmlEquippedItem[] = [];
  try {
    const listing = await worker.call("list_items", {});
    if (isRecord(listing) && Array.isArray(listing.slots) && Array.isArray(listing.items)) {
      const byId = new Map<number, Record<string, unknown>>();
      for (const it of listing.items) {
        if (isRecord(it)) {
          const id = readOptionalNumber(it, "id");
          if (id !== undefined) {
            byId.set(id, it);
          }
        }
      }
      for (const sl of listing.slots) {
        if (!isRecord(sl)) {
          continue;
        }
        const sname = (readOptionalString(sl, "name") ?? "").trim();
        const selId =
          readOptionalNumber(sl, "selItemId") ??
          readOptionalNumber(sl, "selectedId") ??
          readOptionalNumber(sl, "itemId") ??
          0;
        const meta = byId.get(selId);
        if (sname.length === 0 || selId <= 0 || meta === undefined) {
          continue;
        }
        let rawText = readOptionalString(meta, "raw") ?? "";
        if (rawText.length === 0) {
          try {
            const rawRes = await worker.call("item_raw", { id: selId });
            rawText = isRecord(rawRes) ? (readOptionalString(rawRes, "raw") ?? "") : "";
          } catch {
            rawText = "";
          }
        }
        if (rawText.length > 0) {
          equipped.push({
            slotName: sname,
            itemId: selId,
            itemName:
              readOptionalString(meta, "name") ?? readOptionalString(meta, "baseName") ?? "",
            rawText,
          });
        }
      }
    }
  } catch {
    // Empty scan if worker doesn't support list_items.
  }
  return equipped;
}

export async function detectWorkerResOverrideLines(
  worker: FixupBridgeCaller,
  savedXml?: string | null | undefined,
): Promise<ResOverrideScanResult> {
  const effectiveXml = savedXml !== undefined ? savedXml : await fetchWorkerSavedXml(worker);
  const items = await collectWorkerEquippedItems(worker, effectiveXml);
  const equipped: EquippedItemRawTuple[] = items.map((it) => ({
    slotName: it.slotName,
    itemName: it.itemName,
    rawText: it.rawText,
  }));
  return scanResOverrideLinesInItems(equipped);
}

async function detectAndSanitizeNonShamanBonded(
  worker: FixupBridgeCaller,
  autoFix: boolean,
  savedXml: string | null,
  preFetchedBuildInfo?: Readonly<Record<string, unknown>> | undefined,
): Promise<{
  readonly fixups: Record<string, unknown>[];
  readonly warnings: string[];
  readonly buildInfo?: Record<string, unknown> | undefined;
  readonly mutated?: boolean | undefined;
}> {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let buildInfo: Record<string, unknown> | undefined;
  let asc = "";
  if (preFetchedBuildInfo !== undefined) {
    buildInfo = { ...preFetchedBuildInfo };
    asc = (readOptionalString(buildInfo, "ascendClassName") ?? "").trim();
  } else {
    try {
      const info = await worker.call("get_build_info", {});
      if (isRecord(info)) {
        buildInfo = info;
        asc = (readOptionalString(info, "ascendClassName") ?? "").trim();
      }
    } catch {
      return { fixups, warnings };
    }
  }
  if (asc.toLowerCase() === "shaman") {
    return { fixups, warnings, ...(buildInfo !== undefined ? { buildInfo } : {}) };
  }

  const equipped = await collectWorkerEquippedItems(worker, savedXml);
  const candidates: Array<{
    readonly item: (typeof equipped)[number];
    readonly part: ReturnType<typeof partitionItemBondedLines>;
  }> = [];
  let hasFoxIdol = false;
  for (const item of equipped) {
    if (
      !item.rawText.includes("Bonded:") &&
      !item.rawText.includes("Fox Idol") &&
      !item.rawText.includes("狐狸魔偶") &&
      !hasFoxIdolEnablerInRaw(item.rawText)
    ) {
      continue;
    }
    const part = partitionItemBondedLines(item.slotName, item.rawText);
    if (part.hasFoxIdolOnBodyArmour) {
      hasFoxIdol = true;
    }
    candidates.push({ item, part });
  }

  // PoB2 natively gates every `^bonded: ` line behind `Condition:CanUseBondedModifiers`
  // (Modules/ModParser.lua). On non-Shaman builds without Fox Idol, stay strictly read-only
  // (zero silent `add_item` mutations, zero fixups, zero user-facing warnings).
  if (!hasFoxIdol) {
    return { fixups, warnings, ...(buildInfo !== undefined ? { buildInfo } : {}) };
  }

  const affected: Record<string, unknown>[] = [];
  const strippedSlots: string[] = [];
  for (const { item, part } of candidates) {
    if (part.hasFoxIdolOnBodyArmour) {
      fixups.push({
        issue: "fox_idol_bonded_unsimulated",
        kind: "pob2_unsimulated_fox_idol_bonded",
        slot: item.slotName,
        itemId: item.itemId,
        ascendClassName: asc || "None",
        idolRunes: part.idolRunes,
        localIdolBondedLines: part.localIdolBondedLines,
      });
      warnings.push(
        formatFoxIdolUnsimulatedWarning(asc, part.localIdolBondedLines.length, part.idolRunes),
      );
    }
    if (part.inactiveBondedLines.length === 0) {
      continue;
    }
    let sanitized = false;
    if (autoFix && !part.hasRuneHeader) {
      try {
        await worker.call("add_item", {
          raw: part.cleanedWithoutInactive,
          slotName: item.slotName,
        });
        sanitized = true;
        strippedSlots.push(item.slotName);
      } catch {
        sanitized = false;
      }
    }
    affected.push({
      slot: item.slotName,
      itemId: item.itemId,
      bondedLines: part.inactiveBondedLines,
      hasRuneHeader: part.hasRuneHeader,
      stripped: sanitized,
      gatedByEngine: part.hasRuneHeader && !sanitized,
    });
  }

  if (affected.length > 0) {
    fixups.push({
      issue: "non_shaman_bonded_runes",
      kind: "inactive_bonded_rune_lines",
      ascendClassName: asc || "None",
      affectedItems: affected,
      strippedSlots,
    });
    warnings.push(formatBondedNonShamanWarning(asc, affected.length, strippedSlots));
  }
  return {
    fixups,
    warnings,
    ...(buildInfo !== undefined ? { buildInfo } : {}),
    ...(strippedSlots.length > 0 ? { mutated: true } : {}),
  };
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

  const r2 = await detectAndFix2536MainSkill(worker, autoFix);
  fixups.push(...r2.fixups);
  warnings.push(...r2.warnings);

  const savedXml =
    options.savedXml !== undefined ? options.savedXml : await fetchWorkerSavedXml(worker);
  const r3 = await detectAndSanitizeNonShamanBonded(worker, autoFix, savedXml, options.buildInfo);
  fixups.push(...r3.fixups);
  warnings.push(...r3.warnings);

  const xmlAfterBonded = r3.mutated ? null : savedXml;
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

  const notes = await fetchCleanNotes(worker);
  return {
    fixups,
    warnings,
    notes,
    savedXml: xmlAfterBonded,
    ...(r3.buildInfo !== undefined ? { buildInfo: r3.buildInfo } : {}),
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
