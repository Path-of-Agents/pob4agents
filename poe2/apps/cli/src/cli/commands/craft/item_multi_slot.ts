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
import { type CraftDataStore, type ItemInspectionReport, inspectItemText } from "@pob4agents/craft";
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
import { formatInspectMarkdown, serializeInspectionReport } from "./format.js";

const MAX_ITEM_INSPECT_SLOTS = 25;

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

interface InspectedSlotRecord {
  readonly slot: string;
  readonly empty: boolean;
  readonly report?: ItemInspectionReport | undefined;
  readonly payload: Readonly<Record<string, unknown>>;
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
    if (slotName.length > 0 && !slotRecByLower.has(slotName.toLowerCase())) {
      slotRecByLower.set(slotName.toLowerCase(), sl);
    }
  }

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

  const inspectedRecords: InspectedSlotRecord[] = [];
  let inspectedCount = 0;
  let emptyCount = 0;
  let anyAffinities = false;

  for (const canonSlot of canonSlots) {
    const slotRec = slotRecByLower.get(canonSlot.toLowerCase());
    const selId =
      slotRec !== undefined
        ? Math.trunc(
            readNumberOr(slotRec, "selItemId", 0) ||
              readNumberOr(slotRec, "selectedId", 0) ||
              readNumberOr(slotRec, "itemId", 0),
          )
        : 0;
    const meta = selId > 0 ? itemsById.get(selId) : undefined;
    const rawVal = meta !== undefined ? readStringOr(meta, "raw") : "";
    if (rawVal.trim().length === 0) {
      emptyCount += 1;
      inspectedRecords.push({
        slot: canonSlot,
        empty: true,
        payload: { slot: canonSlot, empty: true },
      });
      continue;
    }

    const fallbackBase =
      meta !== undefined ? readStringOr(meta, "baseName").trim() || undefined : undefined;
    let rep: ItemInspectionReport;
    try {
      rep = inspectItemText(rawVal, engine, {
        ...(options.ilvlOverride !== undefined ? { ilvlOverride: options.ilvlOverride } : {}),
        ...(socketBoundRuneNames !== undefined ? { socketBoundRuneNames } : {}),
        ...(affinityCatalog !== undefined ? { affinityCatalog } : {}),
      });
    } catch (err) {
      if (fallbackBase !== undefined) {
        rep = inspectItemText(rawVal, engine, {
          baseOverride: fallbackBase,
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
      report: rep,
      payload: {
        slot: canonSlot,
        empty: false,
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
      mdLines.push(`\n#### [${rec.slot}]`);
      mdLines.push(formatInspectMarkdown(rec.report, liveAffinityAudit, { engine, lang }));
    }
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
