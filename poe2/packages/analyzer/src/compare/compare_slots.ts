// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readNumberOr, readStringOr } from "@pob4agents/core";
import { type AnalyzerWorker, pctDelta, roundTo } from "../worker_adapter.js";
import {
  buildCompareSlotPlan,
  computeFallbackUnmetRequirements,
  type SkippedInactiveWeaponSetSlot,
  type UnmetItemRequirement,
  type WeaponSetNumber,
} from "./compare_slots_plan.js";

export interface CarriedGrantedSkillNote {
  readonly slot: string;
  readonly skillName: string;
  readonly supportCount: number;
  readonly supports: readonly string[];
}

export interface DroppedGrantedSkillNote {
  readonly slot: string;
  readonly skillName: string;
  readonly lostSupports: readonly string[];
  readonly wasMainSocketGroup: boolean;
}

export interface CompareSlotGapRow {
  readonly rank?: number | undefined;
  readonly slot: string;
  readonly slots: readonly string[];
  readonly atomicWeaponPair: boolean;
  readonly weaponSet?: WeaponSetNumber | undefined;
  readonly mainItemNames: readonly string[];
  readonly refItemNames: readonly string[];
  readonly evalMode: "calc_func" | "lua_cow" | "skipped" | "error";
  readonly dps?: number | undefined;
  readonly deltaDps: number;
  readonly deltaDpsPct: number;
  readonly totalEhp?: number | undefined;
  readonly deltaEhp: number;
  readonly deltaEhpPct: number;
  readonly lifeDelta?: number | undefined;
  readonly spiritDelta?: number | undefined;
  readonly impactScore: number;
  readonly equipable: boolean;
  readonly unmetRequirements: readonly UnmetItemRequirement[];
  readonly carriedGrantedSkills?: readonly CarriedGrantedSkillNote[] | undefined;
  readonly droppedGrantedSkills?: readonly DroppedGrantedSkillNote[] | undefined;
  readonly error?: string | undefined;
}

export interface CompareSlotAttributionReport {
  readonly normalizedConfig: boolean;
  readonly mainActiveWeaponSet: WeaponSetNumber;
  readonly refActiveWeaponSet: WeaponSetNumber;
  readonly evaluatedCount: number;
  readonly topGaps: readonly CompareSlotGapRow[];
  readonly blockedByRequirements: readonly CompareSlotGapRow[];
  readonly skippedInactiveWeaponSet: readonly SkippedInactiveWeaponSetSlot[];
  readonly allSlots: readonly CompareSlotGapRow[];
}

export interface EvaluateCompareSlotGapsOptions {
  readonly normalizeConfig?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly mainLevel?: number | undefined;
  readonly mainStats?: Readonly<Record<string, unknown>> | undefined;
}

const COMPARE_SLOTS_RPC_TIMEOUT_MS = 45_000;

function parseUnmetRequirementsFromRaw(raw: unknown): UnmetItemRequirement[] {
  if (!Array.isArray(raw)) return [];
  const out: UnmetItemRequirement[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const stat = readStringOr(item, "stat");
    if (stat !== "Level" && stat !== "Str" && stat !== "Dex" && stat !== "Int") continue;
    const required = readNumberOr(item, "required", 0);
    const current = readNumberOr(item, "current", 0);
    if (required > current) {
      out.push({ stat, required, current });
    }
  }
  return out;
}

function parseCarriedNotes(raw: unknown): CarriedGrantedSkillNote[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: CarriedGrantedSkillNote[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const supports = Array.isArray(item.supports)
      ? item.supports.filter((s): s is string => typeof s === "string")
      : [];
    out.push({
      slot: readStringOr(item, "slot"),
      skillName: readStringOr(item, "skillName"),
      supportCount: readNumberOr(item, "supportCount", supports.length),
      supports,
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseDroppedNotes(raw: unknown): DroppedGrantedSkillNote[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: DroppedGrantedSkillNote[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const lostSupports = Array.isArray(item.lostSupports)
      ? item.lostSupports.filter((s): s is string => typeof s === "string")
      : [];
    out.push({
      slot: readStringOr(item, "slot"),
      skillName: readStringOr(item, "skillName"),
      lostSupports,
      wasMainSocketGroup: item.wasMainSocketGroup === true,
    });
  }
  return out.length > 0 ? out : undefined;
}

export function rankCompareSlotGaps(rows: readonly CompareSlotGapRow[]): {
  readonly topGaps: readonly CompareSlotGapRow[];
  readonly blockedByRequirements: readonly CompareSlotGapRow[];
} {
  const equipable = rows.filter(
    (r) => r.equipable && r.error === undefined && r.evalMode !== "skipped",
  );
  const sortedEquipable = [...equipable].sort(
    (a, b) =>
      b.deltaDpsPct - a.deltaDpsPct ||
      b.deltaEhpPct - a.deltaEhpPct ||
      b.impactScore - a.impactScore ||
      a.slot.localeCompare(b.slot),
  );
  const topGaps = sortedEquipable.slice(0, 3).map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));
  const blockedByRequirements = rows
    .filter((r) => !r.equipable && r.unmetRequirements.length > 0)
    .sort((a, b) => a.slot.localeCompare(b.slot));
  return { topGaps, blockedByRequirements };
}

export async function evaluateCompareSlotGaps(
  mainWorker: AnalyzerWorker,
  mainXml: string,
  refXml: string,
  options: EvaluateCompareSlotGapsOptions = {},
): Promise<CompareSlotAttributionReport> {
  const normalizeConfig = options.normalizeConfig === true;
  const plan = buildCompareSlotPlan(mainXml, refXml, {
    engineDir: options.engineDir ?? mainWorker.engineDir,
  });
  if (plan.entries.length === 0) {
    return {
      normalizedConfig: normalizeConfig,
      mainActiveWeaponSet: plan.mainActiveWeaponSet,
      refActiveWeaponSet: plan.refActiveWeaponSet,
      evaluatedCount: 0,
      topGaps: [],
      blockedByRequirements: [],
      skippedInactiveWeaponSet: plan.skippedInactiveWeaponSet,
      allSlots: [],
    };
  }

  const rpcEntries = plan.entries.map((entry) => ({
    slot: entry.slot,
    atomicWeaponPair: entry.atomicWeaponPair,
    replacements: entry.replacements.map((rep) => ({
      slotName: rep.slotName,
      itemText: rep.itemText,
    })),
  }));

  const rawRes = await mainWorker.call(
    "eval_compare_slots",
    {
      normalizeConfig,
      entries: rpcEntries,
    },
    COMPARE_SLOTS_RPC_TIMEOUT_MS,
  );
  const baseDps = readNumberOr(rawRes, "baseDps", 0);
  const baseEhp = readNumberOr(rawRes, "baseEhp", 0);
  const rawResults = Array.isArray(rawRes.results) ? rawRes.results : [];

  const allSlots: CompareSlotGapRow[] = plan.entries.map((entry, idx) => {
    const rawRow = rawResults[idx];
    if (!isRecord(rawRow) || rawRow.valid !== true) {
      const reason = isRecord(rawRow)
        ? readStringOr(rawRow, "error") || readStringOr(rawRow, "reason") || "eval_failed"
        : "missing_result";
      return {
        slot: entry.slot,
        slots: entry.slots,
        atomicWeaponPair: entry.atomicWeaponPair,
        ...(entry.weaponSet !== undefined ? { weaponSet: entry.weaponSet } : {}),
        mainItemNames: entry.mainItemNames,
        refItemNames: entry.refItemNames,
        evalMode: "error",
        deltaDps: 0,
        deltaDpsPct: 0,
        deltaEhp: 0,
        deltaEhpPct: 0,
        impactScore: 0,
        equipable: false,
        unmetRequirements: computeFallbackUnmetRequirements(
          entry,
          options.mainLevel,
          options.mainStats,
        ),
        error: reason,
      };
    }

    const deltaDps = roundTo(readNumberOr(rawRow, "deltaDps", 0), 2);
    const deltaDpsPct =
      typeof rawRow.deltaDpsPct === "number" && Number.isFinite(rawRow.deltaDpsPct)
        ? roundTo(rawRow.deltaDpsPct, 2)
        : pctDelta(deltaDps, baseDps);
    const deltaEhp = roundTo(readNumberOr(rawRow, "deltaEhp", 0), 2);
    const deltaEhpPct =
      typeof rawRow.deltaEhpPct === "number" && Number.isFinite(rawRow.deltaEhpPct)
        ? roundTo(rawRow.deltaEhpPct, 2)
        : pctDelta(deltaEhp, baseEhp);

    const luaUnmet = parseUnmetRequirementsFromRaw(rawRow.unmetRequirements);
    const unmetRequirements =
      luaUnmet.length > 0 || Array.isArray(rawRow.unmetRequirements)
        ? luaUnmet
        : computeFallbackUnmetRequirements(entry, options.mainLevel, options.mainStats);
    const equipable = unmetRequirements.length === 0;
    const rawEvalMode = readStringOr(rawRow, "evalMode");
    const evalMode = rawEvalMode === "lua_cow" ? "lua_cow" : "calc_func";
    const carried = parseCarriedNotes(rawRow.carriedGrantedSkills);
    const dropped = parseDroppedNotes(rawRow.droppedGrantedSkills);

    return {
      slot: entry.slot,
      slots: entry.slots,
      atomicWeaponPair: entry.atomicWeaponPair || rawRow.atomicWeaponPair === true,
      ...(entry.weaponSet !== undefined ? { weaponSet: entry.weaponSet } : {}),
      mainItemNames: entry.mainItemNames,
      refItemNames: entry.refItemNames,
      evalMode,
      dps: roundTo(readNumberOr(rawRow, "dps", 0), 2),
      deltaDps,
      deltaDpsPct,
      totalEhp: roundTo(readNumberOr(rawRow, "totalEhp", 0), 2),
      deltaEhp,
      deltaEhpPct,
      lifeDelta: roundTo(readNumberOr(rawRow, "lifeDelta", 0), 2),
      spiritDelta: roundTo(readNumberOr(rawRow, "spiritDelta", 0), 2),
      impactScore: roundTo(Math.max(0, deltaDpsPct) + 0.5 * Math.max(0, deltaEhpPct), 1),
      equipable,
      unmetRequirements,
      ...(carried !== undefined ? { carriedGrantedSkills: carried } : {}),
      ...(dropped !== undefined ? { droppedGrantedSkills: dropped } : {}),
    };
  });

  const { topGaps, blockedByRequirements } = rankCompareSlotGaps(allSlots);

  return {
    normalizedConfig: normalizeConfig,
    mainActiveWeaponSet: plan.mainActiveWeaponSet,
    refActiveWeaponSet: plan.refActiveWeaponSet,
    evaluatedCount: allSlots.filter((r) => r.evalMode !== "error").length,
    topGaps,
    blockedByRequirements,
    skippedInactiveWeaponSet: plan.skippedInactiveWeaponSet,
    allSlots,
  };
}
