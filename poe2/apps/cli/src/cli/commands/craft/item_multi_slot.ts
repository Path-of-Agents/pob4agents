// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import {
  type CraftDataStore,
  type ItemInspectionReport,
  inspectItemText,
  type ModPoolEngine,
} from "@pob4agents/craft";
import { type AffinityCatalogIndex, normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import type { AffinityAuditResult } from "@pob4agents/schema";
import {
  loadAffinityCatalogAsset,
  loadCraftEngine,
  loadRuneInstillCatalog,
} from "../../../assets/data_loader.js";
import { callDaemon } from "../../../daemon/index.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import {
  formatBuildAffinityAuditMarkdown,
  formatInspectMarkdown,
  serializeInspectionReport,
} from "./format.js";

const MAX_ITEM_INSPECT_SLOTS = 25;

export interface LoadedItemInspectAssets {
  readonly engine: ModPoolEngine;
  readonly socketBoundRuneNames: ReadonlySet<string> | undefined;
  readonly affinityCatalog: AffinityCatalogIndex | undefined;
}

export function loadItemInspectAssets(ctx: CliCommandContext): LoadedItemInspectAssets {
  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  let socketBoundRuneNames: ReadonlySet<string> | undefined;
  try {
    socketBoundRuneNames = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    }).socketBoundNames;
  } catch {
    socketBoundRuneNames = undefined;
  }
  let affinityCatalog: AffinityCatalogIndex | undefined;
  try {
    affinityCatalog = loadAffinityCatalogAsset({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
  } catch {
    affinityCatalog = undefined;
  }
  return { engine, socketBoundRuneNames, affinityCatalog };
}

export function parseMultiSlotCsv(rawSlots: string): readonly string[] {
  const rawTokens = rawSlots
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (rawTokens.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--slots' requires at least one equipment slot (got '${echoArg(rawSlots)}').`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: 'Pass comma-separated PoE2 equipment slots, e.g. `--slots "Weapon 1,Ring 1,Amulet"`.',
      },
    );
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    const canon = normalizePoe2EquipmentSlot(tok, { command: "item inspect --slots" });
    if (!seen.has(canon)) {
      seen.add(canon);
      deduped.push(canon);
    }
  }
  if (deduped.length > MAX_ITEM_INSPECT_SLOTS) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--slots' accepts at most ${MAX_ITEM_INSPECT_SLOTS} distinct slots per call (got ${deduped.length}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return deduped;
}

export interface MultiSlotInspectOptions {
  readonly rawSlots: string;
  readonly target: string;
  readonly ilvlOverride?: number | undefined;
  readonly computeAffinityAudit: (
    ctx: CliCommandContext,
    target: string,
    craftStore: CraftDataStore,
    affinityCatalog: AffinityCatalogIndex | undefined,
  ) => Promise<AffinityAuditResult | null>;
}

interface ResolvedSlotRawItem {
  readonly rawVal: string;
  readonly fallbackBase: string | undefined;
  readonly fromSquire: boolean;
}

interface InspectedSlotRecord {
  readonly slot: string;
  readonly empty: boolean;
  readonly fromSquire: boolean;
  readonly report?: ItemInspectionReport | undefined;
  readonly payload: Readonly<Record<string, unknown>>;
}

function indexLoadedSlotsAndSquire(loaded: Readonly<Record<string, unknown>>): {
  readonly itemsById: ReadonlyMap<number, Readonly<Record<string, unknown>>>;
  readonly slotRecByLower: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  readonly squireSlotByLower: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
} {
  const rawSlotList: readonly unknown[] = isUnknownArray(loaded.slots) ? loaded.slots : [];
  const rawItemList: readonly unknown[] = isUnknownArray(loaded.items) ? loaded.items : [];

  const itemsById = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of rawItemList) {
    if (!isRecord(it)) continue;
    const id = Math.trunc(readNumberOr(it, "id", 0));
    if (id > 0) {
      itemsById.set(id, it);
    }
  }

  const slotRecByLower = new Map<string, Readonly<Record<string, unknown>>>();
  for (const sl of rawSlotList) {
    if (!isRecord(sl)) continue;
    const slotName = readStringOr(sl, "name").trim();
    if (slotName.length === 0) continue;
    const key = slotName.toLowerCase();
    const selId = Math.trunc(
      readNumberOr(sl, "selItemId", 0) ||
        readNumberOr(sl, "selectedId", 0) ||
        readNumberOr(sl, "itemId", 0),
    );
    const prev = slotRecByLower.get(key);
    if (prev === undefined || selId > 0) {
      slotRecByLower.set(key, sl);
    }
  }

  const squireSlotByLower = new Map<string, Readonly<Record<string, unknown>>>();
  const squireObj = isRecord(loaded.squire) ? loaded.squire : null;
  if (squireObj !== null) {
    const sqItems = isUnknownArray(squireObj.items) ? squireObj.items : [];
    for (const it of sqItems) {
      if (!isRecord(it)) continue;
      const id = Math.trunc(readNumberOr(it, "id", 0) || readNumberOr(it, "itemId", 0));
      if (id > 0 && (!itemsById.has(id) || readStringOr(it, "raw").length > 0)) {
        itemsById.set(id, it);
      }
    }
    const sqSlots = isUnknownArray(squireObj.slots) ? squireObj.slots : [];
    for (const sq of sqSlots) {
      if (!isRecord(sq)) continue;
      const sqSlotName = (readStringOr(sq, "slot") || readStringOr(sq, "name")).trim();
      if (sqSlotName.length === 0) continue;
      squireSlotByLower.set(sqSlotName.toLowerCase(), sq);
      const sqId = Math.trunc(readNumberOr(sq, "itemId", 0) || readNumberOr(sq, "selItemId", 0));
      if (sqId > 0 && (!itemsById.has(sqId) || readStringOr(sq, "raw").length > 0)) {
        itemsById.set(sqId, sq);
      }
    }
  }

  return { itemsById, slotRecByLower, squireSlotByLower };
}

function lookupSlotRawItem(
  canonSlot: string,
  index: ReturnType<typeof indexLoadedSlotsAndSquire>,
): ResolvedSlotRawItem | null {
  const key = canonSlot.toLowerCase();
  const slotRec = index.slotRecByLower.get(key);
  if (slotRec !== undefined) {
    const selId = Math.trunc(
      readNumberOr(slotRec, "selItemId", 0) ||
        readNumberOr(slotRec, "selectedId", 0) ||
        readNumberOr(slotRec, "itemId", 0),
    );
    const meta = selId > 0 ? index.itemsById.get(selId) : undefined;
    const rawVal =
      readStringOr(slotRec, "raw") || (meta !== undefined ? readStringOr(meta, "raw") : "");
    if (rawVal.trim().length > 0) {
      const fallbackBase =
        (meta !== undefined ? readStringOr(meta, "baseName").trim() : "") ||
        readStringOr(slotRec, "baseName").trim() ||
        undefined;
      return { rawVal, fallbackBase, fromSquire: false };
    }
  }

  const sqRec = index.squireSlotByLower.get(key);
  if (sqRec !== undefined) {
    const sqId = Math.trunc(
      readNumberOr(sqRec, "itemId", 0) || readNumberOr(sqRec, "selItemId", 0),
    );
    const meta = sqId > 0 ? index.itemsById.get(sqId) : undefined;
    const rawVal =
      readStringOr(sqRec, "raw") || (meta !== undefined ? readStringOr(meta, "raw") : "");
    if (rawVal.trim().length > 0) {
      const fallbackBase =
        readStringOr(sqRec, "baseName").trim() ||
        (meta !== undefined ? readStringOr(meta, "baseName").trim() : "") ||
        undefined;
      return { rawVal, fallbackBase, fromSquire: true };
    }
  }

  return null;
}

export async function handleItemInspectMultiSlots(
  ctx: CliCommandContext,
  options: MultiSlotInspectOptions,
): Promise<number> {
  const canonSlots = parseMultiSlotCsv(options.rawSlots);

  const loaded = await callDaemon(
    "items",
    { target: options.target, include_raw: true },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const index = indexLoadedSlotsAndSquire(loaded);
  const { engine, socketBoundRuneNames, affinityCatalog } = loadItemInspectAssets(ctx);

  const inspectedRecords: InspectedSlotRecord[] = [];
  let inspectedCount = 0;
  let emptyCount = 0;
  let anyAffinities = false;

  for (const canonSlot of canonSlots) {
    const resolved = lookupSlotRawItem(canonSlot, index);
    if (resolved === null) {
      emptyCount += 1;
      inspectedRecords.push({
        slot: canonSlot,
        empty: true,
        fromSquire: false,
        payload: { slot: canonSlot, empty: true },
      });
      continue;
    }

    let rep: ItemInspectionReport;
    try {
      rep = inspectItemText(resolved.rawVal, engine, {
        ...(options.ilvlOverride !== undefined ? { ilvlOverride: options.ilvlOverride } : {}),
        ...(socketBoundRuneNames !== undefined ? { socketBoundRuneNames } : {}),
        ...(affinityCatalog !== undefined ? { affinityCatalog } : {}),
      });
    } catch (err) {
      if (resolved.fallbackBase !== undefined) {
        rep = inspectItemText(resolved.rawVal, engine, {
          baseOverride: resolved.fallbackBase,
          ...(options.ilvlOverride !== undefined ? { ilvlOverride: options.ilvlOverride } : {}),
          ...(socketBoundRuneNames !== undefined ? { socketBoundRuneNames } : {}),
          ...(affinityCatalog !== undefined ? { affinityCatalog } : {}),
        });
      } else {
        throw err;
      }
    }

    if (rep.affinities.length > 0) {
      anyAffinities = true;
    }
    inspectedCount += 1;
    inspectedRecords.push({
      slot: canonSlot,
      empty: false,
      fromSquire: resolved.fromSquire,
      report: rep,
      payload: {
        slot: canonSlot,
        empty: false,
        ...(resolved.fromSquire ? { squire: true } : {}),
        ...serializeInspectionReport(rep),
      },
    });
  }

  const liveAffinityAudit = anyAffinities
    ? await options.computeAffinityAudit(ctx, options.target, engine.store, affinityCatalog)
    : null;

  const lang = resolveDisplayLang(ctx);
  const mdLines: string[] = [
    `### PoE2 Multi-Slot Item Inspection (target=${options.target}, requested=${canonSlots.length}, inspected=${inspectedCount}, empty=${emptyCount})`,
  ];
  for (const rec of inspectedRecords) {
    if (rec.empty || rec.report === undefined) {
      mdLines.push(`\n#### [${rec.slot}] (empty)`);
    } else {
      const squireTag = rec.fromSquire ? " [Squire]" : "";
      mdLines.push(`\n#### [${rec.slot}]${squireTag}`);
      mdLines.push(formatInspectMarkdown(rec.report, null, { engine, lang }));
    }
  }
  if (liveAffinityAudit !== null) {
    mdLines.push(`\n${formatBuildAffinityAuditMarkdown(liveAffinityAudit)}`);
  }

  const payload: Record<string, unknown> = {
    targetSlot: options.target,
    requestedSlots: canonSlots,
    inspectedCount,
    emptyCount,
    slots: inspectedRecords.map((r) => r.payload),
    ...(liveAffinityAudit !== null ? { affinityAudit: liveAffinityAudit } : {}),
  };
  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}
