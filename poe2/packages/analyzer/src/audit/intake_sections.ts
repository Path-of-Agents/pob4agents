// SPDX-License-Identifier: GPL-3.0-only

import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readBooleanOr,
  readStringOr,
} from "@pob4agents/core";
import { isTwoHandBlockingOffhand } from "@pob4agents/game-data";
import {
  DIAGNOSE_INCLUDE_SECTIONS,
  type DiagnoseIncludeSection,
  type EngineDiagnostics,
} from "@pob4agents/schema";
import {
  detectDuplicateFreeSpiritGroups,
  parseEngineSpiritReservations,
} from "@pob4agents/solvers";
import { slotSelectedItemId } from "../inspect_slim.js";
import { readFiniteNumber, readInteger, readRecord, readRecordArray } from "../worker_adapter.js";
import type { EquippedItemDetail } from "./flask_synergy.js";
import type { CampaignQuestRewardsAudit } from "./l2_quest_lineage.js";

const INCLUDE_SECTION_SET: ReadonlySet<string> = new Set(DIAGNOSE_INCLUDE_SECTIONS);

export const CORE_TRIAGE_SLOTS = [
  "Weapon 1",
  "Weapon 2",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Belt",
] as const;

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
}

function stripModTagPrefixes(val: string): string {
  let i = 0;
  while (i < val.length && val.charCodeAt(i) === 123) {
    const close = val.indexOf("}", i + 1);
    if (close <= i + 1) break;
    i = close + 1;
    while (i < val.length && isAsciiSpace(val.charCodeAt(i))) i += 1;
  }
  return val.slice(i).trim();
}

function parseColonHeaderValue(
  line: string,
  lineLower: string,
  prefixLower: string,
): string | null {
  if (!lineLower.startsWith(prefixLower)) return null;
  let i = prefixLower.length;
  while (i < line.length && isAsciiSpace(line.charCodeAt(i))) i += 1;
  if (line.charCodeAt(i) !== 58) return null;
  const rest = line.slice(i + 1).trim();
  return rest.length > 0 ? rest : null;
}

function parseLeadingNonNegativeInt(text: string): number | undefined {
  let end = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    if (code < 48 || code > 57) break;
    end += 1;
  }
  if (end === 0) return undefined;
  const parsed = Number.parseInt(text.slice(0, end), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export interface CompactItemSlotTriage {
  readonly slot: string;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly baseName?: string | undefined;
  readonly rarity?: string | undefined;
  readonly enchants?: readonly string[] | undefined;
  readonly runes?: readonly string[] | undefined;
  readonly runicWard?: number | undefined;
  readonly hasRunicWard?: true | undefined;
}

export interface CompactItemsTriage {
  readonly coreSlotCount: number;
  readonly missingCoreSlots: readonly string[];
  readonly occupiedBy2H?: readonly string[] | undefined;
  readonly otherEquippedCount?: number | undefined;
  readonly runicWardActive?: boolean | undefined;
  readonly runicWardModelStatus?: string | undefined;
  readonly slots: readonly CompactItemSlotTriage[];
}

export interface CompactSkillGroupSummary {
  readonly index: number;
  readonly label: string;
  readonly labelZh?: string | undefined;
  readonly slot?: string | undefined;
  readonly enabled: boolean;
  readonly statSetLabel?: string | undefined;
  readonly weaponSets?: readonly number[] | undefined;
  readonly gems: readonly string[];
}

export interface CompactSkillsTriage {
  readonly mainSocketGroup: number;
  readonly totalGroups: number;
  readonly mainGroup: CompactSkillGroupSummary | null;
  readonly secondaryGroups: readonly CompactSkillGroupSummary[];
  readonly omittedGroups?: number | undefined;
}

export interface CompactSpiritReservationEntry {
  readonly groupIndex?: number | undefined;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly spiritCost: number;
  readonly noReservation?: true | undefined;
  readonly sourceSlot?: string | undefined;
}

export interface CompactSpiritTriage {
  readonly total: number;
  readonly reserved: number;
  readonly unreserved: number;
  readonly overloaded: boolean;
  readonly reservationsSum: number;
  readonly reservations: readonly CompactSpiritReservationEntry[];
  readonly duplicateFreeCount?: number | undefined;
  readonly ws2Populated?: true | undefined;
  readonly missingCampaignSpirit?: number | undefined;
}

export interface AttrDeficitEntry {
  readonly current: number;
  readonly required: number;
  readonly deficit: number;
}

export function truncateUtf8Text(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const suffix = "...";
  const budget = Math.max(0, maxBytes - suffix.length);
  let bytes = 0;
  let cut = 0;
  for (const ch of text) {
    const cb = Buffer.byteLength(ch, "utf8");
    if (bytes + cb > budget) break;
    bytes += cb;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

/**
 * Parse & validate `--include <comma-list>` for `diagnose`.
 * Rejects empty segments and unknown keys (including prototype keys) with `POE2-INVALID-ARGS`.
 */
export function parseDiagnoseIncludeSections(
  raw: string | readonly string[] | undefined,
): readonly DiagnoseIncludeSection[] {
  if (raw === undefined) {
    return [];
  }
  const tokens: string[] = [];
  if (typeof raw === "string") {
    if (raw.trim().length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '--include' requires a comma-separated list from: ${DIAGNOSE_INCLUDE_SECTIONS.join(", ")}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    for (const part of raw.split(",")) tokens.push(part);
  } else {
    for (const entry of raw) {
      for (const part of entry.split(",")) tokens.push(part);
    }
  }
  const selected = new Set<DiagnoseIncludeSection>();
  const invalid: string[] = [];
  for (const part of tokens) {
    const norm = part.trim().toLowerCase();
    if (norm.length === 0) {
      invalid.push("(empty)");
      continue;
    }
    if (!INCLUDE_SECTION_SET.has(norm)) {
      invalid.push(echoArg(part.trim()));
      continue;
    }
    for (const allowed of DIAGNOSE_INCLUDE_SECTIONS) {
      if (allowed === norm) selected.add(allowed);
    }
  }
  if (invalid.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown '--include' section(s): ${invalid.join(", ")}. Valid values: ${DIAGNOSE_INCLUDE_SECTIONS.join(", ")}.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { invalidSections: invalid, validSections: [...DIAGNOSE_INCLUDE_SECTIONS] },
      },
    );
  }
  return DIAGNOSE_INCLUDE_SECTIONS.filter((sec) => selected.has(sec));
}

function extractItemAnnotations(
  detail: EquippedItemDetail,
  rawItemMeta?: Readonly<Record<string, unknown>>,
): {
  readonly enchants: readonly string[];
  readonly runes: readonly string[];
  readonly runicWard?: number | undefined;
  readonly hasRunicWard: boolean;
} {
  const enchants: string[] = [];
  const runes: string[] = [];
  const seenEnchants = new Set<string>();
  const seenRunes = new Set<string>();
  let runicWard: number | undefined;
  let hasRunicWard = false;

  const pushUnique = (dst: string[], seen: Set<string>, val: string, limit: number): void => {
    const clean = stripModTagPrefixes(val);
    if (clean.length === 0 || seen.has(clean) || dst.length >= limit) return;
    seen.add(clean);
    dst.push(truncateUtf8Text(clean, 80));
  };

  if (detail.rawText.length > 0) {
    for (const rawLine of detail.rawText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const low = line.toLowerCase();
      const wardRaw =
        parseColonHeaderValue(line, low, "runic ward") ?? parseColonHeaderValue(line, low, "ward");
      if (wardRaw !== null) {
        const parsed = parseLeadingNonNegativeInt(wardRaw);
        if (parsed !== undefined) {
          if (parsed > 0) {
            runicWard = parsed;
            hasRunicWard = true;
          }
          continue;
        }
      }
      if (low.includes("runic ward") || line.includes("符文结界")) hasRunicWard = true;
      const runeHdr = parseColonHeaderValue(line, low, "rune");
      if (runeHdr !== null) {
        pushUnique(runes, seenRunes, runeHdr, 4);
        continue;
      }
      if (low.includes("{rune}")) pushUnique(runes, seenRunes, line, 4);
      else if (low.includes("{enchant}")) pushUnique(enchants, seenEnchants, line, 3);
    }
  }

  if (rawItemMeta !== undefined) {
    if (enchants.length === 0 && isUnknownArray(rawItemMeta.enchantMods)) {
      for (const m of rawItemMeta.enchantMods) {
        if (typeof m === "string") pushUnique(enchants, seenEnchants, m, 3);
      }
    }
    if (runes.length === 0) {
      for (const key of ["runes", "runeMods"] as const) {
        const arr = ownValue(rawItemMeta, key);
        if (!isUnknownArray(arr)) continue;
        for (const m of arr) {
          if (typeof m === "string") pushUnique(runes, seenRunes, m, 4);
        }
      }
    }
  }

  return { enchants, runes, ...(runicWard !== undefined ? { runicWard } : {}), hasRunicWard };
}

export function buildCompactItemsTriage(params: {
  readonly equippedItems: readonly EquippedItemDetail[];
  readonly itemsPayload: Readonly<Record<string, unknown>>;
  readonly engineDiagnostics?: EngineDiagnostics | undefined;
  readonly rawStats?: Readonly<Record<string, unknown>> | undefined;
}): CompactItemsTriage {
  const rawSlots = readRecordArray(params.itemsPayload, "slots");
  const rawItems = readRecordArray(params.itemsPayload, "items");
  const itemMetaBySlot = new Map<string, Readonly<Record<string, unknown>>>();
  const rawItemsById = new Map<number, Readonly<Record<string, unknown>>>();
  const slotRecordByLower = new Map<string, Readonly<Record<string, unknown>>>();

  for (const it of rawItems) {
    const id = readInteger(it, "id", 0);
    if (id > 0) rawItemsById.set(id, it);
  }
  for (const sl of rawSlots) {
    const nm = readStringOr(sl, "name").trim();
    if (nm.length === 0) continue;
    slotRecordByLower.set(nm.toLowerCase(), sl);
    const selId = slotSelectedItemId(sl);
    const meta = selId > 0 ? rawItemsById.get(selId) : undefined;
    if (meta !== undefined) itemMetaBySlot.set(nm.toLowerCase(), meta);
  }

  const equippedByLower = new Map<string, EquippedItemDetail>();
  for (const d of params.equippedItems) {
    if (d.inactive === true) continue;
    const key = d.slotName.trim().toLowerCase();
    if (key.length > 0 && !equippedByLower.has(key)) equippedByLower.set(key, d);
  }

  const slots: CompactItemSlotTriage[] = [];
  const missingCoreSlots: string[] = [];
  const occupiedBy2H: string[] = [];
  let anyItemRunicWard = false;

  const weapon1 = equippedByLower.get("weapon 1");
  const weapon2SlotRec = slotRecordByLower.get("weapon 2");
  const engineAllowsOffhand =
    weapon2SlotRec !== undefined &&
    (weapon2SlotRec.valid === true ||
      (isUnknownArray(weapon2SlotRec.valid) && weapon2SlotRec.valid.length > 0));

  for (const coreSlot of CORE_TRIAGE_SLOTS) {
    const key = coreSlot.toLowerCase();
    const detail = equippedByLower.get(key);
    if (detail === undefined) {
      if (
        coreSlot === "Weapon 2" &&
        !engineAllowsOffhand &&
        weapon1 !== undefined &&
        isTwoHandBlockingOffhand(weapon1.type)
      ) {
        occupiedBy2H.push(coreSlot);
      } else {
        missingCoreSlots.push(coreSlot);
      }
      continue;
    }
    const ann = extractItemAnnotations(detail, itemMetaBySlot.get(key));
    if (ann.hasRunicWard) anyItemRunicWard = true;
    const cleanBase = detail.baseName.trim();
    const cleanName = detail.itemName.trim();
    slots.push({
      slot: coreSlot,
      name: cleanName,
      ...(detail.nameZh !== undefined && detail.nameZh.trim().length > 0
        ? { nameZh: detail.nameZh.trim() }
        : {}),
      ...(cleanBase.length > 0 && cleanBase !== cleanName ? { baseName: cleanBase } : {}),
      ...(detail.rarity.trim().length > 0 ? { rarity: detail.rarity.trim() } : {}),
      ...(ann.enchants.length > 0 ? { enchants: ann.enchants } : {}),
      ...(ann.runes.length > 0 ? { runes: ann.runes } : {}),
      ...(ann.runicWard !== undefined ? { runicWard: ann.runicWard } : {}),
      ...(ann.hasRunicWard && ann.runicWard === undefined ? { hasRunicWard: true as const } : {}),
    });
  }

  const coreLowerSet = new Set<string>(CORE_TRIAGE_SLOTS.map((s) => s.toLowerCase()));
  const otherEquippedCount = [...equippedByLower.keys()].filter((k) => !coreLowerSet.has(k)).length;
  const wardDiag = params.engineDiagnostics?.runicWardModel;
  const statWard = params.rawStats !== undefined ? readFiniteNumber(params.rawStats, "Ward", 0) : 0;
  const runicWardActive = wardDiag?.active === true || anyItemRunicWard || statWard > 0;

  return {
    coreSlotCount: slots.length,
    missingCoreSlots,
    ...(occupiedBy2H.length > 0 ? { occupiedBy2H } : {}),
    ...(otherEquippedCount > 0 ? { otherEquippedCount } : {}),
    ...(runicWardActive ? { runicWardActive: true } : {}),
    ...(runicWardActive && wardDiag?.status !== undefined
      ? { runicWardModelStatus: wardDiag.status }
      : {}),
    slots,
  };
}

function summarizeOneSkillGroup(
  grp: Readonly<Record<string, unknown>>,
  index: number,
  wsMap: ReadonlyMap<number, readonly number[]>,
  isMain: boolean,
): CompactSkillGroupSummary {
  const rawGems = isUnknownArray(grp.gems)
    ? grp.gems
    : isUnknownArray(grp.gemList)
      ? grp.gemList
      : [];
  const gems: string[] = [];
  let firstActiveName = "";
  let firstActiveZh = "";
  const gemCap = isMain ? 10 : 5;

  for (const rawGem of rawGems) {
    if (!isRecord(rawGem) || rawGem.enabled === false) continue;
    const name = readStringOr(rawGem, "nameSpec").trim() || readStringOr(rawGem, "name").trim();
    const nameZh = readStringOr(rawGem, "nameZh").trim();
    if (name.length === 0) continue;
    if (firstActiveName.length === 0 && rawGem.support !== true && rawGem.isSupport !== true) {
      firstActiveName = name;
      firstActiveZh = nameZh;
    }
    if (gems.length >= gemCap) continue;
    const lv = readInteger(rawGem, "level", 0);
    const qual = readInteger(rawGem, "quality", 0);
    const display = nameZh.length > 0 && nameZh !== name ? `${nameZh}(${name})` : name;
    if (isMain && lv > 0) {
      gems.push(qual > 0 ? `${display} ${lv}/${qual}` : `${display} ${lv}`);
    } else {
      gems.push(display);
    }
  }

  const label =
    readStringOr(grp, "label").trim() ||
    readStringOr(grp, "displayLabel").trim() ||
    firstActiveName ||
    `Group #${index}`;
  const labelZh =
    readStringOr(grp, "labelZh").trim() ||
    readStringOr(grp, "displayLabelZh").trim() ||
    firstActiveZh;
  const slot = readStringOr(grp, "slot").trim();
  const statSetLabel = readStringOr(grp, "statSetLabel").trim();
  const ws = wsMap.get(index);

  return {
    index,
    label,
    ...(labelZh.length > 0 && labelZh !== label ? { labelZh } : {}),
    ...(slot.length > 0 ? { slot } : {}),
    enabled: grp.enabled !== false,
    ...(statSetLabel.length > 0 ? { statSetLabel } : {}),
    ...(ws !== undefined && ws.length > 0 ? { weaponSets: ws } : {}),
    gems,
  };
}

export function buildCompactSkillsTriage(params: {
  readonly skillsPayload: Readonly<Record<string, unknown>>;
  readonly weaponSetState?: Readonly<Record<string, unknown>> | undefined;
}): CompactSkillsTriage {
  const groups = readRecordArray(params.skillsPayload, "groups");
  const mainSocketGroup = readInteger(params.skillsPayload, "mainSocketGroup", 1);
  const wsMap = new Map<number, number[]>();
  const skillWs =
    params.weaponSetState !== undefined
      ? readRecordArray(params.weaponSetState, "skillWeaponSets")
      : [];
  for (const row of skillWs) {
    const idx = readInteger(row, "index", readInteger(row, "groupIndex", 0));
    if (idx <= 0) continue;
    const sets: number[] = [];
    if (row.set1 === true) sets.push(1);
    if (row.set2 === true) sets.push(2);
    if (row.set3 === true) sets.push(3);
    if (sets.length > 0) wsMap.set(idx, sets);
  }

  let mainGroup: CompactSkillGroupSummary | null = null;
  const secondaryAll: CompactSkillGroupSummary[] = [];

  for (let i = 0; i < groups.length; i += 1) {
    const grp = groups[i];
    if (grp === undefined) continue;
    const idx = readInteger(grp, "index", i + 1);
    if (idx === mainSocketGroup) {
      mainGroup = summarizeOneSkillGroup(grp, idx, wsMap, true);
    } else if (grp.enabled !== false) {
      secondaryAll.push(summarizeOneSkillGroup(grp, idx, wsMap, false));
    }
  }

  const secondaryGroups = secondaryAll.slice(0, 6);
  const omittedGroups = secondaryAll.length - secondaryGroups.length;
  return {
    mainSocketGroup,
    totalGroups: groups.length,
    mainGroup,
    secondaryGroups,
    ...(omittedGroups > 0 ? { omittedGroups } : {}),
  };
}

export function buildCompactSpiritTriage(params: {
  readonly probeSpirit: Readonly<Record<string, unknown>>;
  readonly weaponSetSwapAudit: Readonly<Record<string, unknown>>;
  readonly questRewards: CampaignQuestRewardsAudit;
  readonly rawStats?: Readonly<Record<string, unknown>> | undefined;
}): CompactSpiritTriage {
  const total = readFiniteNumber(
    params.probeSpirit,
    "total",
    params.rawStats !== undefined ? readFiniteNumber(params.rawStats, "Spirit", 0) : 0,
  );
  const unreserved = readFiniteNumber(
    params.probeSpirit,
    "unreserved",
    params.rawStats !== undefined
      ? readFiniteNumber(params.rawStats, "SpiritUnreserved", total)
      : 0,
  );
  const reserved = readFiniteNumber(
    params.probeSpirit,
    "demanded",
    Math.max(0, total - unreserved),
  );
  const overloaded = readBooleanOr(params.probeSpirit, "overloaded", unreserved < 0);
  const parsed = parseEngineSpiritReservations(params.probeSpirit.reservations);
  const duplicateFree = detectDuplicateFreeSpiritGroups(parsed, unreserved);
  const reservationsSum = parsed.reduce((acc, r) => acc + r.spiritCost, 0);
  const reservations: CompactSpiritReservationEntry[] = parsed.slice(0, 10).map((r) => ({
    ...(r.groupIndex !== undefined && r.groupIndex > 0 ? { groupIndex: r.groupIndex } : {}),
    name: r.name,
    ...(r.nameZh !== undefined && r.nameZh.trim().length > 0 ? { nameZh: r.nameZh.trim() } : {}),
    spiritCost: r.spiritCost,
    ...(r.noReservation === true ? { noReservation: true as const } : {}),
    ...(r.sourceSlot !== undefined && r.sourceSlot.trim().length > 0
      ? { sourceSlot: r.sourceSlot.trim() }
      : {}),
  }));
  const ws2Populated = readBooleanOr(params.weaponSetSwapAudit, "ws2Populated", false);
  const missingCampaignSpirit = params.questRewards.missingSpiritTotal;

  return {
    total,
    reserved,
    unreserved,
    overloaded,
    reservationsSum,
    reservations,
    ...(duplicateFree.length > 0 ? { duplicateFreeCount: duplicateFree.length } : {}),
    ...(ws2Populated ? { ws2Populated: true as const } : {}),
    ...(missingCampaignSpirit > 0 ? { missingCampaignSpirit } : {}),
  };
}

export function extractAttrDeficits(
  rawStats: Readonly<Record<string, unknown>>,
  weaponSetSwapAudit?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, AttrDeficitEntry>> | undefined {
  const out: Record<string, AttrDeficitEntry> = {};
  for (const attr of ["Str", "Dex", "Int"] as const) {
    const cur = readFiniteNumber(rawStats, attr, Number.NaN);
    const req = readFiniteNumber(rawStats, `Req${attr}`, Number.NaN);
    if (Number.isFinite(cur) && Number.isFinite(req) && cur < req) {
      out[attr] = {
        current: Math.round(cur),
        required: Math.round(req),
        deficit: Math.round(cur - req),
      };
    }
  }
  if (Object.keys(out).length === 0 && weaponSetSwapAudit !== undefined) {
    const activeWs = readInteger(weaponSetSwapAudit, "activeWeaponSet", 1);
    const wsRec = readRecord(weaponSetSwapAudit, `ws${activeWs}`);
    const wsDeficits = readRecord(wsRec, "attrDeficits");
    for (const attr of ["Str", "Dex", "Int"] as const) {
      const entry = ownValue(wsDeficits, attr);
      if (!isRecord(entry)) continue;
      const cur = readFiniteNumber(entry, "current", Number.NaN);
      const req = readFiniteNumber(entry, "required", Number.NaN);
      if (Number.isFinite(cur) && Number.isFinite(req) && cur < req) {
        out[attr] = {
          current: Math.round(cur),
          required: Math.round(req),
          deficit: Math.round(cur - req),
        };
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const ATTR_FULL_LABELS: Readonly<Record<string, string>> = {
  Str: "Strength",
  Dex: "Dexterity",
  Int: "Intelligence",
};

export function appendMissingAttrDeficitWarnings(
  warnings: string[],
  attrDeficits: Readonly<Record<string, AttrDeficitEntry>> | undefined,
): void {
  if (attrDeficits === undefined) return;
  for (const [key, entry] of Object.entries(attrDeficits)) {
    const fullLabel = ATTR_FULL_LABELS[key] ?? key;
    const alreadyMentioned = warnings.some(
      (w) =>
        w.toLowerCase().includes(fullLabel.toLowerCase()) ||
        new RegExp(`\\b${key}\\b.*${entry.required}`, "i").test(w),
    );
    if (!alreadyMentioned) {
      warnings.push(
        `You do not meet the ${fullLabel} requirement (${entry.current}/${entry.required}, ${entry.deficit}).`,
      );
    }
  }
}
