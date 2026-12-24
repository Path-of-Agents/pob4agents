// SPDX-License-Identifier: GPL-3.0-only

import { decodeXmlEntities } from "@pob4agents/build-import";
import {
  type BridgeTransport,
  GAME_ID,
  isRecord,
  readOptionalString,
  readStringOr,
  stripPobColorCodes,
} from "@pob4agents/core";
import {
  formatEntwinedRealitiesOverrideNotice,
  isSquireItemSetTitle,
  normalizePoe2EquipmentSlot,
  normalizeSquireEquipmentSlot,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
} from "@pob4agents/game-data";
import {
  captureDigest,
  cleanPointsRecord,
  compactDigestSummary,
  parseNumericOrNull,
} from "@pob4agents/lua-bridge";
import type {
  BuildInfo,
  BuildPoints,
  BuildSetEntry,
  EngineDiagnostics,
  SquireSummary,
} from "@pob4agents/schema";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import {
  type AttrDeficitEntry,
  appendMissingAttrDeficitWarnings,
  extractAttrDeficits,
} from "./audit/intake_sections.js";
import { auditEquippedItemRecordsForUniqueOnlyBases } from "./audit/unique_only_base_audit.js";
import { normalizeBuildSetEntries } from "./build_sets.js";
import {
  hasEngineDiagnosticIssues,
  normalizeEngineDiagnostics,
  slimItemSlot,
  slimWeaponSetState,
  slotSelectedItemId,
} from "./inspect_slim.js";
import { itemsPayloadHasSquireSet } from "./squire.js";
import { buildSquireEquippedItemsPayload, inspectSquireWithLivePayloads } from "./squire_worker.js";
import { attachVersionStamp, type VersionStampMeta } from "./version_stamp.js";
import { extractNormalizedCustomMods } from "./what_if/helpers.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  readStringArray,
  resolveWorkerPobVersion,
  workerStampOptions,
} from "./worker_adapter.js";
import { extractConfigValuesFromSections, parseActiveConfigSetInputsFromXml } from "./xml_utils.js";

export type BuildSummaryPoints = BuildPoints & {
  readonly ascUsed?: number | undefined;
};

export interface BuildSummaryOptions {
  readonly full?: boolean | undefined;
  readonly preloadedDigest?: Awaited<ReturnType<typeof captureDigest>> | undefined;
  readonly preloadedDiag?: EngineDiagnostics | undefined;
}

export interface BuildSummaryResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly build: Omit<BuildInfo, "points"> & {
    readonly points?: number | BuildSummaryPoints | undefined;
    readonly classNameZh?: string | undefined;
    readonly ascendClassNameZh?: string | undefined;
  };
  readonly primaryDpsKey: string;
  readonly primaryDps: number;
  readonly totalEhp: number;
  readonly life: number;
  readonly spirit: number;
  readonly offence: Readonly<Record<string, number | null>>;
  readonly defence: Readonly<Record<string, number | null>>;
  readonly coreStats: Readonly<Record<string, number | string>>;
  readonly warnings: readonly string[];
  readonly attrDeficits?: Readonly<Record<string, AttrDeficitEntry>> | undefined;
  readonly entwinedRealitiesOverrideActive?: boolean | undefined;
  readonly entwinedRealitiesNotice?: string | undefined;
  readonly engineDiagnostics?: EngineDiagnostics | undefined;
  readonly weaponSetState?: Readonly<Record<string, unknown>> | undefined;
  readonly squire?: SquireSummary | undefined;
}

export interface BuildNotesResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly text: string;
  readonly preview: string;
  readonly lineCount: number;
  readonly rawLength: number;
  readonly hasNotes: boolean;
}

export interface InspectItemsOptions {
  readonly slot?: string | undefined;
  readonly includeRaw?: boolean | undefined;
  readonly full?: boolean | undefined;
  readonly squire?: boolean | undefined;
}

export interface EquippedItemsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly slots: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly items: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly activeItemSetId: number | string | null;
  readonly itemSets: readonly BuildSetEntry[];
  readonly slot?: string | undefined;
  readonly raw?: string | null | undefined;
  readonly squire?: SquireSummary | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface InspectConfigOptions {
  readonly full?: boolean | undefined;
}

export interface BuildConfigResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly vars: Readonly<Record<string, unknown>>;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly customMods: string;
  readonly activeConfigSetId?: number | string | null | undefined;
  readonly configSets?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined;
  readonly rev?: number | undefined;
  readonly sections?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined;
  readonly raw?: Readonly<Record<string, unknown>> | undefined;
}

function toNullableFiniteRecord(raw: unknown): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  if (!isRecord(raw)) {
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    const parsed = parseNumericOrNull(v);
    out[k] = parsed !== null && Number.isFinite(parsed) ? parsed : null;
  }
  return out;
}

function toCoreStatsRecord(raw: unknown): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  if (!isRecord(raw)) {
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function readWeaponSetUsedFromField(rawWs: unknown, index: 1 | 2 | 3): number {
  if (Array.isArray(rawWs)) {
    const entry: unknown = rawWs[index - 1];
    return isRecord(entry) ? readInteger(entry, "used", -1) : -1;
  }
  if (isRecord(rawWs)) {
    return readInteger(rawWs, `set${index}`, readInteger(rawWs, String(index), -1));
  }
  return -1;
}

function parseBuildPoints(rawPts: unknown): BuildSummaryPoints | undefined {
  if (!isRecord(rawPts)) {
    return undefined;
  }
  const pts = cleanPointsRecord(rawPts);
  const used = readInteger(pts, "used", -1);
  if (used < 0) {
    return undefined;
  }
  const total = readInteger(pts, "usedMax", readInteger(pts, "total", -1));
  const ascUsed = readInteger(pts, "ascUsed", readInteger(pts, "ascendancyUsed", -1));
  const ascTotal = readInteger(pts, "ascMax", readInteger(pts, "ascendancyTotal", -1));
  const ws1Direct = readInteger(pts, "weaponSet1Used", -1);
  const ws2Direct = readInteger(pts, "weaponSet2Used", -1);
  const ws3Direct = readInteger(pts, "weaponSet3Used", -1);
  const ws1 = ws1Direct >= 0 ? ws1Direct : readWeaponSetUsedFromField(pts.weaponSets, 1);
  const ws2 = ws2Direct >= 0 ? ws2Direct : readWeaponSetUsedFromField(pts.weaponSets, 2);
  const ws3 = ws3Direct >= 0 ? ws3Direct : readWeaponSetUsedFromField(pts.weaponSets, 3);

  return {
    used,
    ...(total >= 0 ? { total } : {}),
    ...(ascUsed >= 0 ? { ascendancyUsed: ascUsed, ascUsed } : {}),
    ...(ascTotal >= 0 ? { ascendancyTotal: ascTotal } : {}),
    ...(ws1 >= 0 ? { weaponSet1Used: ws1 } : {}),
    ...(ws2 >= 0 ? { weaponSet2Used: ws2 } : {}),
    ...(ws3 > 0 ? { weaponSet3Used: ws3 } : {}),
  };
}

export async function fetchCleanNotesData(worker: AnalyzerWorker): Promise<{
  readonly text: string;
  readonly preview: string;
  readonly lineCount: number;
  readonly rawLength: number;
  readonly hasNotes: boolean;
}> {
  let rawText = "";
  try {
    const res = await worker.call("get_notes", {});
    rawText = readStringOr(res, "text");
  } catch {
    return { text: "", preview: "", lineCount: 0, rawLength: 0, hasNotes: false };
  }
  const clean = stripPobColorCodes(rawText).trim();
  const lines = clean
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  return {
    text: clean,
    preview: lines.slice(0, 12).join("\n"),
    lineCount: lines.length,
    rawLength: rawText.length,
    hasNotes: clean.length > 0,
  };
}

export async function buildSummary(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: BuildSummaryOptions = {},
): Promise<BuildSummaryResult> {
  const full = options.full === true;
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const workerLang = worker.getLocale?.();
  const digest = options.preloadedDigest ?? (await captureDigest(worker));
  const compact = compactDigestSummary(digest, workerLang);
  const info = digest.buildInfo;
  const buildRaw = readRecord(compact, "build");
  const warnings = [...readStringArray(compact, "warnings")];
  const attrDeficits = extractAttrDeficits(digest.stats);
  appendMissingAttrDeficitWarnings(warnings, attrDeficits);

  let engineDiagnostics: EngineDiagnostics | undefined = options.preloadedDiag;
  if (engineDiagnostics === undefined) {
    try {
      const rawDiagnostics =
        typeof worker.getEngineDiagnostics === "function"
          ? await worker.getEngineDiagnostics()
          : await worker.call("get_engine_diagnostics", {});
      engineDiagnostics = normalizeEngineDiagnostics(rawDiagnostics);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      warnings.push(`[summary-degraded] get_engine_diagnostics failed (${msg}).`);
    }
  }

  let weaponSetState: Record<string, unknown> | undefined;
  try {
    weaponSetState = await worker.call("get_weapon_set_state", {});
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    warnings.push(`[summary-degraded] get_weapon_set_state failed (${msg}).`);
  }

  const effectiveDiagnostics =
    engineDiagnostics !== undefined && (full || hasEngineDiagnosticIssues(engineDiagnostics))
      ? engineDiagnostics
      : undefined;
  const effectiveWeaponSetState =
    weaponSetState !== undefined
      ? full
        ? weaponSetState
        : slimWeaponSetState(weaponSetState)
      : undefined;

  const level = Math.max(1, Math.min(MAX_CHARACTER_LEVEL, readInteger(buildRaw, "level", 1)));
  const classId = Math.max(0, readInteger(buildRaw, "classId", 0));
  const rawClassName = readOptionalString(buildRaw, "className")?.trim() ?? "";
  const className = rawClassName || "Unknown";
  const ascendClassName = readStringOr(buildRaw, "ascendClassName");
  const treeVersion = readStringOr(buildRaw, "treeVersion") || "1_0";
  const points = parseBuildPoints(buildRaw.points);
  const workerLocale = resolvePoe2ClassLocale(workerLang);
  const classNameZh =
    workerLocale !== null
      ? resolveLocalizedPoe2ClassName(
          rawClassName.toLowerCase() === "unknown" ? "" : rawClassName,
          readOptionalString(buildRaw, "classNameZh"),
          workerLocale,
        )
      : readStringOr(buildRaw, "classNameZh") || undefined;
  const ascendClassNameZh =
    workerLocale !== null
      ? resolveLocalizedPoe2ClassName(
          ascendClassName,
          readOptionalString(buildRaw, "ascendClassNameZh"),
          workerLocale,
        )
      : readStringOr(buildRaw, "ascendClassNameZh") || undefined;

  const squire =
    ascendClassName.trim().toLowerCase() === "knight"
      ? await inspectSquireWithLivePayloads(worker, { buildInfo: info }).catch(() => undefined)
      : undefined;

  const erShield = engineDiagnostics?.entwinedRealitiesShield;
  const erOverrideActive =
    treeVersion.trim() === "1_0" &&
    erShield?.overrideActive === true &&
    erShield.allocatedInBuild === true;

  const basePayload = {
    ok: true as const,
    game: GAME_ID,
    build: {
      level,
      classId,
      className,
      ascendClassName,
      treeVersion,
      ...(points !== undefined ? { points } : {}),
      ...(classNameZh !== undefined ? { classNameZh } : {}),
      ...(ascendClassNameZh !== undefined ? { ascendClassNameZh } : {}),
    },
    primaryDpsKey: readStringOr(compact, "primaryDpsKey") || "CombinedDPS",
    primaryDps: readFiniteNumber(compact, "primaryDps", 0),
    totalEhp: readFiniteNumber(compact, "totalEhp", 0),
    life: readFiniteNumber(compact, "life", 0),
    spirit: readFiniteNumber(compact, "spirit", 0),
    offence: toNullableFiniteRecord(compact.offence),
    defence: toNullableFiniteRecord(compact.defence),
    coreStats: toCoreStatsRecord(compact.coreStats),
    warnings,
    ...(attrDeficits !== undefined ? { attrDeficits } : {}),
    ...(erOverrideActive
      ? {
          entwinedRealitiesOverrideActive: true,
          entwinedRealitiesNotice: formatEntwinedRealitiesOverrideNotice(workerLang),
        }
      : {}),
    ...(effectiveDiagnostics !== undefined ? { engineDiagnostics: effectiveDiagnostics } : {}),
    ...(effectiveWeaponSetState !== undefined ? { weaponSetState: effectiveWeaponSetState } : {}),
    ...(squire !== undefined ? { squire } : {}),
  };

  const tree10OverlayActive = worker.getCaps().tree10Overlay === true;
  return attachVersionStamp(basePayload, {
    pob2Version: resolveWorkerPobVersion(worker),
    treeVersion: readStringOr(info, "treeVersion") || treeVersion,
    ...(tree10OverlayActive ? { tree10OverlayActive: true } : {}),
  });
}

export async function inspectBaseline(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
): Promise<BuildSummaryResult> {
  return buildSummary(workerOrTransport);
}

export async function extractBuildNotes(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
): Promise<BuildNotesResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const notes = await fetchCleanNotesData(worker);
  const info = await fetchBuildInfoOrEmpty(worker);
  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      ...notes,
    },
    workerStampOptions(worker, info),
  );
}

export async function inspectEquippedItems(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: InspectItemsOptions = {},
): Promise<EquippedItemsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  if (options.squire === true) {
    const squireSlot =
      options.slot !== undefined && options.slot.trim().length > 0
        ? normalizeSquireEquipmentSlot(options.slot)
        : undefined;
    const res = await worker.call("list_items", {});
    const info = await fetchBuildInfoOrEmpty(worker);
    const rawSetId = res.activeItemSetId;
    const activeItemSetId =
      typeof rawSetId === "number" || typeof rawSetId === "string" ? rawSetId : null;
    const itemSets = normalizeBuildSetEntries(
      readRecordArray(res, "itemSets"),
      activeItemSetId,
      "Item Set",
    ).filter((entry) => entry.active || !isSquireItemSetTitle(entry.title));
    const sq = await buildSquireEquippedItemsPayload(
      worker,
      res,
      info,
      squireSlot,
      options.includeRaw,
    );
    return attachVersionStamp(
      {
        ok: true as const,
        game: GAME_ID,
        slots: sq.slots,
        items: sq.items,
        activeItemSetId,
        itemSets,
        ...(squireSlot !== undefined ? { slot: squireSlot } : {}),
        ...(options.includeRaw ? { raw: sq.rawText } : {}),
        ...(sq.squire !== undefined ? { squire: sq.squire } : {}),
      },
      workerStampOptions(worker, info),
    );
  }

  const canonSlot =
    options.slot !== undefined && options.slot.trim().length > 0
      ? normalizePoe2EquipmentSlot(options.slot, { command: "items" })
      : undefined;

  const res = await worker.call("list_items", {});
  let items = readRecordArray(res, "items");
  let slots = readRecordArray(res, "slots");
  let rawText: string | null = null;

  if (canonSlot !== undefined) {
    const slLow = canonSlot.toLowerCase();
    slots = slots.filter((s) => readStringOr(s, "name").toLowerCase() === slLow);
    const slotIds = new Set<number>();
    for (const s of slots) {
      const id =
        readInteger(s, "selItemId", 0) ||
        readInteger(s, "selectedId", 0) ||
        readInteger(s, "itemId", 0);
      if (id > 0) {
        slotIds.add(id);
      }
    }
    items = items.filter((it) => slotIds.has(readInteger(it, "id", 0)));
    const first = items[0];
    if (options.includeRaw && first !== undefined) {
      const firstId = readInteger(first, "id", 0);
      rawText = readStringOr(first, "raw") || null;
      if (!rawText && firstId > 0) {
        try {
          const rawRes = await worker.call("item_raw", { id: firstId });
          rawText = readStringOr(rawRes, "raw") || null;
        } catch {
          rawText = null;
        }
      }
      if (rawText !== null && !readStringOr(first, "raw")) {
        items = items.map((it) =>
          readInteger(it, "id", 0) === firstId ? { ...it, raw: rawText } : it,
        );
      }
    }
  } else if (options.includeRaw) {
    const equippedIds = new Set<number>();
    for (const s of slots) {
      const id =
        readInteger(s, "selItemId", 0) ||
        readInteger(s, "selectedId", 0) ||
        readInteger(s, "itemId", 0);
      if (id > 0) {
        equippedIds.add(id);
      }
    }
    const rawById = new Map<number, string>();
    try {
      const xmlRes = await worker.call("save_xml", {});
      const xmlStr = readStringOr(xmlRes, "xml");
      if (xmlStr.includes("<Item")) {
        const itemRe = /<\s*Item\b([^>]*)>([\s\S]*?)<\s*\/\s*Item\s*>/gi;
        const idAttrRe = /\bid\s*=\s*["'](\d+)["']/i;
        let m = itemRe.exec(xmlStr);
        while (m !== null) {
          const rawId = idAttrRe.exec(m[1] ?? "")?.[1];
          const iid = rawId !== undefined ? Number.parseInt(rawId, 10) : 0;
          if (iid > 0 && equippedIds.has(iid)) {
            const body = decodeXmlEntities((m[2] ?? "").trim());
            if (body.length > 0) {
              rawById.set(iid, body);
            }
          }
          m = itemRe.exec(xmlStr);
        }
      }
    } catch {
      // Fall back to per-item item_raw calls below.
    }
    const enriched: Record<string, unknown>[] = [];
    for (const it of items) {
      const iid = readInteger(it, "id", 0);
      if (!equippedIds.has(iid) || readStringOr(it, "raw").length > 0) {
        enriched.push(it);
        continue;
      }
      let itemRaw = rawById.get(iid) ?? "";
      if (itemRaw.length === 0 && iid > 0) {
        try {
          const rawRes = await worker.call("item_raw", { id: iid });
          itemRaw = readStringOr(rawRes, "raw");
        } catch {
          itemRaw = "";
        }
      }
      enriched.push(itemRaw.length > 0 ? { ...it, raw: itemRaw } : it);
    }
    items = enriched;
  }

  const info = await fetchBuildInfoOrEmpty(worker);

  const rawSetId = res.activeItemSetId;
  const activeItemSetId =
    typeof rawSetId === "number" || typeof rawSetId === "string" ? rawSetId : null;
  const itemSets = normalizeBuildSetEntries(
    readRecordArray(res, "itemSets"),
    activeItemSetId,
    "Item Set",
  ).filter((entry) => entry.active || !isSquireItemSetTitle(entry.title));

  const full = options.full === true;
  const outputSlots = full
    ? slots
    : (canonSlot !== undefined
        ? slots
        : slots.filter((s) => slotSelectedItemId(s) > 0 || s.shown === true)
      ).map(slimItemSlot);

  const shouldCheckSquire =
    canonSlot === undefined &&
    (itemsPayloadHasSquireSet(res) ||
      readStringOr(info, "ascendClassName").trim().toLowerCase() === "knight");
  const squire = shouldCheckSquire
    ? await inspectSquireWithLivePayloads(worker, {
        buildInfo: info,
        itemsPayload: res,
        includeRaw: options.includeRaw,
      }).catch(() => undefined)
    : undefined;

  const uniqueOnlyBaseWarnings = auditEquippedItemRecordsForUniqueOnlyBases(outputSlots, items);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      slots: outputSlots,
      items,
      activeItemSetId,
      itemSets,
      ...(canonSlot !== undefined ? { slot: canonSlot } : {}),
      ...(options.includeRaw ? { raw: rawText } : {}),
      ...(squire !== undefined ? { squire } : {}),
      ...(uniqueOnlyBaseWarnings.length > 0 ? { warnings: uniqueOnlyBaseWarnings } : {}),
    },
    workerStampOptions(worker, info),
  );
}

export async function inspectBuildConfig(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: InspectConfigOptions = {},
): Promise<BuildConfigResult> {
  const full = options.full === true;
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const cfg = await worker.call("list_config", {});
  const info = await fetchBuildInfoOrEmpty(worker);

  const sectionVars = extractConfigValuesFromSections(cfg);
  const rawInputs = readRecord(cfg, "inputs");
  const rawVars = readRecord(cfg, "vars");

  const rawSetId = cfg.activeConfigSetId;
  const activeConfigSetId =
    typeof rawSetId === "number" || typeof rawSetId === "string" || rawSetId === null
      ? rawSetId
      : undefined;

  const inputsMap = new Map<string, unknown>();
  if (Object.keys(rawInputs).length === 0) {
    try {
      const xmlRes = await worker.call("save_xml", {});
      const xmlStr = readStringOr(xmlRes, "xml");
      for (const [k, v] of parseActiveConfigSetInputsFromXml(xmlStr, activeConfigSetId ?? null)) {
        inputsMap.set(k, v);
      }
    } catch {
      // Optional XML fallback unavailable in minimal mock workers.
    }
  }
  for (const [k, v] of Object.entries(rawInputs)) {
    inputsMap.set(k, v);
  }

  const varsMap = new Map<string, unknown>(sectionVars);
  for (const [k, v] of inputsMap) {
    varsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(rawVars)) {
    varsMap.set(k, v);
  }

  const configSets = readRecordArray(cfg, "configSets");
  const cfgRev =
    typeof cfg.rev === "number" && Number.isFinite(cfg.rev) ? Math.trunc(cfg.rev) : undefined;

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      vars: Object.fromEntries(varsMap),
      inputs: Object.fromEntries(inputsMap),
      customMods: extractNormalizedCustomMods(cfg),
      ...(activeConfigSetId !== undefined ? { activeConfigSetId } : {}),
      ...(Array.isArray(cfg.configSets) ? { configSets } : {}),
      ...(cfgRev !== undefined ? { rev: cfgRev } : {}),
      ...(full ? { sections: readRecordArray(cfg, "sections"), raw: cfg } : {}),
    },
    workerStampOptions(worker, info),
  );
}
