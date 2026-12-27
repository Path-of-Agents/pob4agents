// SPDX-License-Identifier: GPL-3.0-only

import {
  applyPostLoadFixups,
  buildTreeDisconnectedWsContext,
  type CleanBuildNotes,
  extractActiveSpecNodeIds,
  extractEquippedItemsFromXml,
  formatFoxIdolUnsimulatedWarning,
  formatTreeDisconnectedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
  type TreeDisconnectedWarningContext,
} from "@pob4agents/build-import";
import { isUnknownArray, readOptionalString, readStringOr, xmlToShareCode } from "@pob4agents/core";
import {
  ensurePoe2XmlSkeletonSections,
  escapeQuotedGtInXmlTags,
  parseSquireSignalsFromXml,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
} from "@pob4agents/game-data";
import type { EngineCaller, EngineCaps } from "@pob4agents/lua-bridge";
import { inspectSquireWithLivePayloads } from "./squire_worker.js";

export interface TreeDisconnectedFixup {
  readonly disconnectedNodesDropped: number;
  readonly requestedNodeCount: number;
  readonly loadedNodeCount: number;
  readonly droppedNodeIds: readonly number[];
  readonly warning: string;
  readonly fixup: Readonly<Record<string, unknown>>;
}

export interface BondedNonShamanFixup {
  readonly warning: string;
  readonly fixup: Readonly<Record<string, unknown>>;
  readonly extraWarnings?: readonly string[] | undefined;
  readonly extraFixups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly mutated?: boolean | undefined;
}

export function computeTreeDisconnectedFixup(
  requestedNodes: ReadonlySet<number>,
  allocatedNodes: readonly number[],
  wsContext?: TreeDisconnectedWarningContext | undefined,
): TreeDisconnectedFixup | null {
  if (requestedNodes.size === 0) {
    return null;
  }
  const loadedSet = new Set<number>();
  for (const n of allocatedNodes) {
    if (typeof n === "number" && Number.isFinite(n)) {
      loadedSet.add(Math.trunc(n));
    }
  }
  const dropped: number[] = [];
  for (const id of requestedNodes) {
    if (!loadedSet.has(id)) {
      dropped.push(id);
    }
  }
  if (dropped.length === 0) {
    return null;
  }
  dropped.sort((a, b) => a - b);
  const droppedSlice = dropped.slice(0, 20);
  const warning = formatTreeDisconnectedWarning(
    requestedNodes.size,
    loadedSet.size,
    dropped,
    wsContext,
  );
  return {
    disconnectedNodesDropped: dropped.length,
    requestedNodeCount: requestedNodes.size,
    loadedNodeCount: loadedSet.size,
    droppedNodeIds: droppedSlice,
    warning,
    fixup: {
      issue: "tree_disconnected",
      kind: "disconnected_passive_nodes_dropped",
      disconnectedNodesDropped: dropped.length,
      requestedNodeCount: requestedNodes.size,
      loadedNodeCount: loadedSet.size,
      droppedNodeIds: droppedSlice,
    },
  };
}

/**
 * Scan `<Items>` in XML (from `save_xml` after PoB2 rune expansion or input XML) for inactive
 * `Bonded:` rune modifiers on non-Shaman characters, respecting the Body Armour `Fox Idol`
 * local Idol Bonded exception.
 */
export async function detectNonShamanBondedFromXml(
  xmlText: string,
  ascendClassName: string,
  callBridge?: EngineCaller | undefined,
  autoFix = true,
): Promise<BondedNonShamanFixup | null> {
  const asc = ascendClassName.trim();
  if (asc.toLowerCase() === "shaman") {
    return null;
  }
  if (
    !xmlText.includes("Bonded:") &&
    !xmlText.includes("Fox Idol") &&
    !xmlText.includes("狐狸魔偶") &&
    !hasFoxIdolEnablerInRaw(xmlText)
  ) {
    return null;
  }

  const equipped = extractEquippedItemsFromXml(xmlText);
  if (equipped.length === 0) {
    return null;
  }

  const candidates: Array<{
    readonly slotName: string;
    readonly itemId: number;
    readonly part: ReturnType<typeof partitionItemBondedLines>;
  }> = [];
  let hasFoxIdol = false;

  for (const item of equipped) {
    const body = item.rawText;
    if (
      !body.includes("Bonded:") &&
      !body.includes("Fox Idol") &&
      !body.includes("狐狸魔偶") &&
      !hasFoxIdolEnablerInRaw(body)
    ) {
      continue;
    }
    const part = partitionItemBondedLines(item.slotName, body);
    if (part.hasFoxIdolOnBodyArmour) {
      hasFoxIdol = true;
    }
    candidates.push({ slotName: item.slotName, itemId: item.itemId, part });
  }

  // PoB2 natively gates `^bonded: ` behind `Condition:CanUseBondedModifiers`.
  // Without Fox Idol on Body Armour, stay strictly read-only (zero silent `add_item` writes).
  if (!hasFoxIdol) {
    return null;
  }

  const affected: Record<string, unknown>[] = [];
  const strippedSlots: string[] = [];
  const extraWarnings: string[] = [];
  const extraFixups: Readonly<Record<string, unknown>>[] = [];

  for (const { slotName, itemId, part } of candidates) {
    if (part.hasFoxIdolOnBodyArmour) {
      extraWarnings.push(
        formatFoxIdolUnsimulatedWarning(asc, part.localIdolBondedLines.length, part.idolRunes),
      );
      extraFixups.push({
        issue: "fox_idol_bonded_unsimulated",
        kind: "pob2_unsimulated_fox_idol_bonded",
        slot: slotName,
        itemId,
        ascendClassName: asc || "None",
        idolRunes: part.idolRunes,
        localIdolBondedLines: part.localIdolBondedLines,
      });
    }
    if (part.inactiveBondedLines.length === 0) {
      continue;
    }
    let sanitized = false;
    if (autoFix && !part.hasRuneHeader && callBridge !== undefined) {
      try {
        await callBridge("add_item", { raw: part.cleanedWithoutInactive, slotName });
        sanitized = true;
        strippedSlots.push(slotName);
      } catch {
        sanitized = false;
      }
    }
    affected.push({
      slot: slotName,
      itemId,
      bondedLines: part.inactiveBondedLines,
      hasRuneHeader: part.hasRuneHeader,
      stripped: sanitized,
      gatedByEngine: part.hasRuneHeader && !sanitized,
    });
  }

  if (affected.length === 0) {
    if (extraWarnings.length > 0 && extraFixups[0] !== undefined) {
      return {
        warning: extraWarnings[0] ?? "",
        fixup: extraFixups[0],
        extraWarnings: extraWarnings.slice(1),
        extraFixups: extraFixups.slice(1),
      };
    }
    return null;
  }

  const suffix =
    strippedSlots.length > 0
      ? `; stripped explicit lines on [${strippedSlots.join(", ")}]`
      : " (gated off by engine)";
  const warning =
    `[bonded-non-shaman] Non-Shaman build (${asc || "None"}) has inactive 'Bonded:' rune line(s) on ` +
    `${affected.length} equipped item(s) — Bonded modifiers require Shaman's 'Wisdom of the Maji' ` +
    `(CanUseBondedModifiers)${suffix}.`;

  return {
    warning,
    fixup: {
      issue: "non_shaman_bonded_runes",
      kind: "inactive_bonded_rune_lines",
      ascendClassName: asc || "None",
      affectedItems: affected,
      strippedSlots,
    },
    ...(extraWarnings.length > 0 ? { extraWarnings } : {}),
    ...(extraFixups.length > 0 ? { extraFixups } : {}),
    ...(strippedSlots.length > 0 ? { mutated: true } : {}),
  };
}

export function mergeUniqueWarnings(...lists: ReadonlyArray<readonly string[]>): string[] {
  const out: string[] = [];
  const seenExact = new Set<string>();
  let hasTreeDisconnected = false;
  let hasBondedNonShaman = false;
  let hasFoxIdolUnsimulated = false;

  for (const list of lists) {
    for (const raw of list) {
      const w = raw.trim();
      if (w.length === 0 || seenExact.has(w)) {
        continue;
      }
      if (w.includes("[tree-disconnected]")) {
        if (hasTreeDisconnected) {
          continue;
        }
        hasTreeDisconnected = true;
      }
      if (w.includes("[bonded-non-shaman]")) {
        if (hasBondedNonShaman) {
          continue;
        }
        hasBondedNonShaman = true;
      }
      if (w.includes("[fox-idol-bonded-unsimulated]")) {
        if (hasFoxIdolUnsimulated) {
          continue;
        }
        hasFoxIdolUnsimulated = true;
      }
      seenExact.add(w);
      out.push(w);
    }
  }
  return out;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !isUnknownArray(value);
}

function readNumArray(raw: unknown): number[] | null {
  if (!isUnknownArray(raw)) {
    return null;
  }
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(Math.trunc(item));
    }
  }
  return out;
}

export interface AugmentPostLoadFixupsResult {
  readonly fixupWarnings: readonly string[];
  readonly postLoadFixups: readonly Readonly<Record<string, unknown>>[];
  readonly treeDisconnected: TreeDisconnectedFixup | null;
  readonly mutated: boolean;
}

/**
 * Supplement `applyPostLoadFixups()` with `[tree-disconnected]` and `save_xml`-backed
 * `[bonded-non-shaman]` detection without duplicating warnings if already emitted.
 */
export async function augmentPostLoadFixups(options: {
  readonly resolvedXml: string;
  readonly savedXml?: string | null | undefined;
  readonly ascendClassName: string;
  readonly existingWarnings: readonly string[];
  readonly existingFixups: readonly Readonly<Record<string, unknown>>[];
  readonly callBridge?: EngineCaller | undefined;
}): Promise<AugmentPostLoadFixupsResult> {
  const warnings: string[] = [...options.existingWarnings];
  const fixups: Readonly<Record<string, unknown>>[] = [...options.existingFixups];
  let treeDisconnected: TreeDisconnectedFixup | null = null;
  let mutated = false;

  const hasTreeWarn = warnings.some((w) => w.includes("[tree-disconnected]"));
  if (!hasTreeWarn && options.callBridge !== undefined) {
    const requestedNodes = new Set(extractActiveSpecNodeIds(options.resolvedXml));
    if (requestedNodes.size > 0) {
      const treeState = await options.callBridge("get_tree_state", {}).catch(() => null);
      if (isPlainRecord(treeState)) {
        const allocated = readNumArray(treeState.allocatedNodes);
        if (allocated !== null) {
          const loadedSet = new Set<number>(allocated);
          const droppedForWs = [...requestedNodes]
            .filter((id) => !loadedSet.has(id))
            .sort((a, b) => a - b);
          treeDisconnected = computeTreeDisconnectedFixup(
            requestedNodes,
            allocated,
            buildTreeDisconnectedWsContext(options.resolvedXml, droppedForWs),
          );
          if (treeDisconnected !== null) {
            warnings.push(treeDisconnected.warning);
            fixups.push(treeDisconnected.fixup);
          }
        }
      }
    }
  }

  const hasBondedWarn =
    warnings.some((w) => w.includes("[bonded-non-shaman]")) ||
    warnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]"));
  if (!hasBondedWarn) {
    let xmlForBonded = options.resolvedXml;
    if (options.savedXml !== undefined) {
      if (typeof options.savedXml === "string" && options.savedXml.includes("<")) {
        xmlForBonded = options.savedXml;
      }
    } else if (options.callBridge !== undefined) {
      const saved = await options.callBridge("save_xml", {}).catch(() => null);
      if (isPlainRecord(saved) && typeof saved.xml === "string" && saved.xml.includes("<")) {
        xmlForBonded = saved.xml;
      }
    }
    const bonded = await detectNonShamanBondedFromXml(
      xmlForBonded,
      options.ascendClassName,
      options.callBridge,
      options.callBridge !== undefined,
    );
    if (bonded !== null) {
      if (bonded.mutated === true) {
        mutated = true;
      }
      warnings.push(bonded.warning);
      fixups.push(bonded.fixup);
      if (bonded.extraWarnings !== undefined) {
        warnings.push(...bonded.extraWarnings);
      }
      if (bonded.extraFixups !== undefined) {
        fixups.push(...bonded.extraFixups);
      }
    }
  }

  return {
    fixupWarnings: mergeUniqueWarnings(warnings),
    postLoadFixups: fixups,
    treeDisconnected,
    mutated,
  };
}

function isMutatingPostLoadFixup(fixup: Readonly<Record<string, unknown>>): boolean {
  const issue = readStringOr(fixup, "issue");
  if (
    issue === "tree_disconnected" ||
    issue === "res_override_lines" ||
    issue === "fox_idol_bonded_unsimulated" ||
    issue === "spirit_negative_active_set"
  ) {
    return false;
  }
  if (issue === "#2401") {
    return fixup.autoFixed === true || fixup.stateDirty === true;
  }
  if (issue === "#2536") {
    return fixup.applied === true;
  }
  if (issue === "non_shaman_bonded_runes") {
    return isUnknownArray(fixup.strippedSlots) && fixup.strippedSlots.length > 0;
  }
  return true;
}

export function buildLoadFixupExtras(
  augmented: AugmentPostLoadFixupsResult,
  importResult: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (augmented.treeDisconnected !== null) {
    out.disconnectedNodesDropped = augmented.treeDisconnected.disconnectedNodesDropped;
    out.requestedNodeCount = augmented.treeDisconnected.requestedNodeCount;
    out.loadedNodeCount = augmented.treeDisconnected.loadedNodeCount;
    out.droppedNodeIds = augmented.treeDisconnected.droppedNodeIds;
  }
  if (isPlainRecord(importResult)) {
    if (isUnknownArray(importResult.droppedItems) && importResult.droppedItems.length > 0) {
      out.droppedItems = importResult.droppedItems;
    }
    if (isUnknownArray(importResult.engineWarnings) && importResult.engineWarnings.length > 0) {
      out.engineWarnings = importResult.engineWarnings;
    }
    if (typeof importResult.mainOutputShield === "string" && importResult.mainOutputShield) {
      out.mainOutputShield = importResult.mainOutputShield;
    }
  }
  if (augmented.postLoadFixups.length > 0) {
    out.postLoadFixups = augmented.postLoadFixups;
  }
  return out;
}

/**
 * Re-export the post-fixup build code from Lua whenever post-load fixups ran
 * (e.g. `#2536` mainSocketGroup calibration, `#2401` off-set aura disable, or
 * non-Shaman `Bonded:` line stripping) so `lastGoodCode` and `undoStack` preserve
 * the calibrated baseline rather than reverting to pre-fixup XML on `undo`.
 */
export async function exportPostFixupCode(
  fallbackCode: string,
  augmented: AugmentPostLoadFixupsResult,
  callBridge: EngineCaller,
): Promise<string> {
  if (augmented.postLoadFixups.length === 0) {
    return fallbackCode;
  }
  const exported = await callBridge("export_code", {}).catch(() => null);
  if (
    isPlainRecord(exported) &&
    typeof exported.code === "string" &&
    exported.code.trim().length > 0
  ) {
    return exported.code;
  }
  return fallbackCode;
}

export interface BridgeLoadClient {
  call: EngineCaller;
  getCaps(): EngineCaps;
  getLocale?(): string | undefined;
  recordLoadedBuild(code: string, buildInfo?: Record<string, unknown>): void;
}

export interface BridgeLoadWithFixupsResult {
  readonly effectiveCode: string;
  readonly buildInfo: Record<string, unknown>;
  readonly notes: CleanBuildNotes;
  readonly fixupWarnings: readonly string[];
  readonly loadExtras: Record<string, unknown>;
  readonly baselineStats?: Record<string, unknown> | undefined;
}

/**
 * Import a PoB2 build into a live bridge client, run post-load fixups, re-export the
 * post-fixup calibrated share code when fixups mutated Lua state, and record it on the client.
 */
export async function runBridgeLoadWithFixups(
  client: BridgeLoadClient,
  resolvedCode: string,
  resolvedXml: string,
): Promise<BridgeLoadWithFixupsResult> {
  const escapedXml = escapeQuotedGtInXmlTags(resolvedXml);
  const skeleton = ensurePoe2XmlSkeletonSections(escapedXml);
  const loadXml = skeleton.xml;
  const loadCode =
    skeleton.changed || escapedXml !== resolvedXml ? xmlToShareCode(loadXml) : resolvedCode;
  const impRes = await client.call("import_code", { code: loadCode, mode: "replace" });
  const fixups = await applyPostLoadFixups({
    call: (m, p) => client.call(m, p),
    caps: client.getCaps(),
  });
  const rawBuildInfo = fixups.buildInfo ?? (await client.call("get_build_info", {}));
  const buildInfo: Record<string, unknown> = { ...rawBuildInfo };
  const locale = resolvePoe2ClassLocale(client.getLocale?.());
  if (locale !== null) {
    const clsZh = resolveLocalizedPoe2ClassName(
      readStringOr(buildInfo, "className"),
      readOptionalString(buildInfo, "classNameZh"),
      locale,
    );
    if (clsZh !== undefined) {
      buildInfo.classNameZh = clsZh;
    }
    const ascZh = resolveLocalizedPoe2ClassName(
      readStringOr(buildInfo, "ascendClassName"),
      readOptionalString(buildInfo, "ascendClassNameZh"),
      locale,
    );
    if (ascZh !== undefined) {
      buildInfo.ascendClassNameZh = ascZh;
    }
  }
  const ascendRaw = buildInfo.ascendClassName;
  const aug = await augmentPostLoadFixups({
    resolvedXml: loadXml,
    savedXml: fixups.savedXml,
    ascendClassName: typeof ascendRaw === "string" ? ascendRaw : "",
    existingWarnings: fixups.warnings,
    existingFixups: fixups.fixups,
    callBridge: (m, p) => client.call(m, p),
  });
  const loadExtras = buildLoadFixupExtras(aug, impRes);
  const squireXml = fixups.savedXml ?? loadXml;
  const squireSig = parseSquireSignalsFromXml(squireXml);
  if (
    squireSig.hasAscendancyNode ||
    squireSig.hasSquireSkill ||
    squireSig.hasSquireItemSet ||
    (typeof ascendRaw === "string" && ascendRaw.trim().toLowerCase() === "knight")
  ) {
    const squire = await inspectSquireWithLivePayloads(
      { call: (m, p) => client.call(m, p) },
      {
        buildInfo,
        notesText: fixups.notes.text,
        savedXml: squireXml,
      },
    ).catch(() => undefined);
    if (squire !== undefined) {
      loadExtras.squire = squire;
    }
  }
  const effectiveCode = await exportPostFixupCode(loadCode, aug, (m, p) => client.call(m, p));
  client.recordLoadedBuild(effectiveCode, buildInfo);
  const stateMutated = aug.mutated || aug.postLoadFixups.some(isMutatingPostLoadFixup);
  const baselineStats = stateMutated ? undefined : fixups.baselineStats;
  return {
    effectiveCode,
    buildInfo,
    notes: fixups.notes,
    fixupWarnings: aug.fixupWarnings,
    loadExtras,
    ...(baselineStats !== undefined ? { baselineStats } : {}),
  };
}
