// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./fox_idol_bonded.js";
import type { FixupBridgeCaller } from "./post_load.js";
import {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "./res_override.js";
import {
  extractEquippedItemsFromXml,
  formatBondedNonShamanWarning,
  type XmlEquippedItem,
} from "./scan.js";

export async function fetchWorkerSavedXml(worker: FixupBridgeCaller): Promise<string | null> {
  try {
    const res = await worker.call("save_xml", {});
    const xml = isRecord(res) ? readOptionalString(res, "xml") : undefined;
    return xml?.includes("<Items") ? xml : null;
  } catch {
    return null;
  }
}

export async function collectWorkerEquippedItems(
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

export async function detectAndSanitizeNonShamanBonded(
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
