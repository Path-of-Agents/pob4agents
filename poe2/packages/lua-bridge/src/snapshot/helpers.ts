// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, ownValue, POB_COLOR_CODE_RE } from "@pob4agents/core";
import type { EngineCall } from "../bridge/methods.js";
import { SNAPSHOT_BATCH_RPC_TIMEOUT_MS } from "../bridge/protocol.js";

import type { SnapshotWorker } from "./types.js";

/**
 * Derived/cached PoB2 stats (e.g. Tribute from Undying Hate / Heroic Tragedy) that can
 * retain stale values across level/config CoW rollbacks (#34-B4).
 */
export const DERIVED_CACHE_STAT_KEYS: readonly string[] = ["Tribute", "Devotion"] as const;

export const NIGHTGUARD_STAT_KEYS: ReadonlyArray<readonly [string, string, string]> = [
  ["Nightguard", "Maximum Nightguard", ""],
  ["ReservedNightguard", "Reserved Nightguard", ""],
  ["UnreservedNightguard", "Unreserved Nightguard", ""],
];

export const CORE_STAT_KEYS: ReadonlyArray<readonly [string, string, string]> = [
  ["FullDPS", "Full DPS", ""],
  ["CombinedDPS", "Combined DPS", ""],
  ["TotalDPS", "Hit DPS", ""],
  ["TotalDotDPS", "DoT DPS", ""],
  ["MinionCombinedDPS", "Minion Combined DPS", ""],
  ["MinionTotalDPS", "Minion Hit DPS", ""],
  ["AverageDamage", "Average Hit", ""],
  ["Speed", "Attack/Cast Rate", "/s"],
  ["CritChance", "Crit Chance", "%"],
  ["CritMultiplier", "Crit Multiplier", "x"],
  ["HitChance", "Hit Chance", "%"],
  ["ManaCost", "Mana Cost", ""],
  ["TotalEHP", "Effective HP (TotalEHP)", ""],
  ["Life", "Maximum Life", ""],
  ["LifeUnreserved", "Unreserved Life", ""],
  ["Mana", "Maximum Mana", ""],
  ["ManaUnreserved", "Unreserved Mana", ""],
  ["Spirit", "Maximum Spirit", ""],
  ["SpiritUnreserved", "Unreserved Spirit", ""],
  ["EnergyShield", "Energy Shield", ""],
  ["Armour", "Armour", ""],
  ["Evasion", "Evasion", ""],
  ["EvadeChance", "Evade Chance", "%"],
  ["DeflectionRating", "Deflection Rating", ""],
  ["DeflectChance", "Deflection Chance", "%"],
  ["EffectiveBlockChance", "Block Chance", "%"],
  ["PhysicalMaximumHitTaken", "Phys Max Hit", ""],
  ["FireMaximumHitTaken", "Fire Max Hit", ""],
  ["ColdMaximumHitTaken", "Cold Max Hit", ""],
  ["LightningMaximumHitTaken", "Lightning Max Hit", ""],
  ["ChaosMaximumHitTaken", "Chaos Max Hit", ""],
  ["FireResist", "Fire Resist", "%"],
  ["ColdResist", "Cold Resist", "%"],
  ["LightningResist", "Lightning Resist", "%"],
  ["ChaosResist", "Chaos Resist", "%"],
  ["LifeRegenRecovery", "Net Life Regen", "/s"],
  ["ManaRegenRecovery", "Net Mana Regen", "/s"],
  ["Str", "Strength", ""],
  ["Dex", "Dexterity", ""],
  ["Int", "Intelligence", ""],
];

export const OFFENCE_SUMMARY_KEYS: readonly string[] = [
  "FullDPS",
  "CombinedDPS",
  "TotalDPS",
  "TotalDotDPS",
  "MinionCombinedDPS",
  "MinionTotalDPS",
  "AverageDamage",
  "Speed",
  "CritChance",
  "CritMultiplier",
  "HitChance",
  "ManaCost",
];

export const DEFENCE_SUMMARY_KEYS: readonly string[] = [
  "TotalEHP",
  "Life",
  "LifeUnreserved",
  "Mana",
  "ManaUnreserved",
  "Spirit",
  "SpiritUnreserved",
  "EnergyShield",
  "Armour",
  "Evasion",
  "EvadeChance",
  "DeflectionRating",
  "DeflectChance",
  "EffectiveBlockChance",
  "PhysicalMaximumHitTaken",
  "FireMaximumHitTaken",
  "ColdMaximumHitTaken",
  "LightningMaximumHitTaken",
  "ChaosMaximumHitTaken",
  "FireResist",
  "FireResistOverCap",
  "FireResistMax",
  "ColdResist",
  "ColdResistOverCap",
  "ColdResistMax",
  "LightningResist",
  "LightningResistOverCap",
  "LightningResistMax",
  "ChaosResist",
  "ChaosResistOverCap",
  "ChaosResistMax",
  "LifeRegenRecovery",
  "ManaRegenRecovery",
];

export function stripPobEscapes(val: unknown): string {
  if (typeof val !== "string") {
    return "";
  }
  return val.replace(POB_COLOR_CODE_RE, "").trim();
}

const MAX_CANONICAL_SORT_DEPTH = 32;

function compareAsciiKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortValueKeysDeterministic(value: unknown, depth = 0): unknown {
  if (depth >= MAX_CANONICAL_SORT_DEPTH) {
    return value;
  }
  if (isUnknownArray(value)) {
    return value.map((item) => sortValueKeysDeterministic(item, depth + 1));
  }
  if (!isRecord(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  const keys = Object.keys(value).sort(compareAsciiKeys);
  for (const key of keys) {
    const entry = ownValue(value, key);
    if (entry === undefined) {
      continue;
    }
    Object.defineProperty(out, key, {
      value: sortValueKeysDeterministic(entry, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function parsePointDisplayPairs(rawDisplay: unknown): Array<readonly [number, number]> {
  if (typeof rawDisplay !== "string" || rawDisplay.length === 0) {
    return [];
  }
  const clean = stripPobEscapes(rawDisplay);
  const out: Array<readonly [number, number]> = [];
  const len = clean.length;
  let i = 0;
  while (i < len) {
    if (!isAsciiDigit(clean.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const leftStart = i;
    while (i < len && isAsciiDigit(clean.charCodeAt(i))) {
      i += 1;
    }
    const leftEnd = i;
    let j = i;
    while (j < len && isAsciiSpace(clean.charCodeAt(j))) {
      j += 1;
    }
    if (j >= len || clean.charCodeAt(j) !== 47) {
      i = j;
      continue;
    }
    j += 1;
    while (j < len && isAsciiSpace(clean.charCodeAt(j))) {
      j += 1;
    }
    const rightStart = j;
    while (j < len && isAsciiDigit(clean.charCodeAt(j))) {
      j += 1;
    }
    if (j === rightStart) {
      i = j;
      continue;
    }
    const u = Number.parseInt(clean.slice(leftStart, leftEnd), 10);
    const max = Number.parseInt(clean.slice(rightStart, j), 10);
    if (Number.isFinite(u) && Number.isFinite(max)) {
      out.push([u, max]);
    }
    i = j;
  }
  return out;
}

export function cleanPointsRecord(pts: unknown): Record<string, unknown> {
  if (!isRecord(pts)) {
    return {};
  }
  const normalized: Record<string, unknown> = { ...pts };
  // PoB2 0.25+ emits 5 `used / max` pairs when 3 weapon sets are active (e.g. Master at Arms):
  // `[passives, ws1, ws2, ws3, ascendancy]`. Repair payloads from older 4-pair bridge parsers.
  const displayPairs = parsePointDisplayPairs(ownValue(pts, "display"));
  if (displayPairs.length >= 5) {
    const first = displayPairs[0];
    const last = displayPairs[displayPairs.length - 1];
    if (first !== undefined && last !== undefined) {
      normalized.used = first[0];
      normalized.usedMax = first[1];
      normalized.weaponSets = displayPairs.slice(1, -1).map(([used, max]) => ({ max, used }));
      normalized.ascUsed = last[0];
      normalized.ascMax = last[1];
    }
  }
  const out: Record<string, unknown> = {};
  const keys = Object.keys(normalized).sort(compareAsciiKeys);
  for (const key of keys) {
    const raw = ownValue(normalized, key);
    if (raw === undefined) {
      continue;
    }
    const cleaned =
      key === "display" && typeof raw === "string"
        ? stripPobEscapes(raw)
        : sortValueKeysDeterministic(raw, 1);
    Object.defineProperty(out, key, {
      value: cleaned,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function parseNumericOrNull(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === "boolean") {
    return null;
  }
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "string") {
    const cleaned = val.trim().replaceAll(",", "");
    if (cleaned.length === 0) {
      return null;
    }
    const low = cleaned.toLowerCase();
    if (low === "inf" || low === "+inf" || low === "infinity") {
      return Number.POSITIVE_INFINITY;
    }
    if (low === "-inf" || low === "-infinity") {
      return Number.NEGATIVE_INFINITY;
    }
    if (low === "nan") {
      return Number.NaN;
    }
    const num = Number(cleaned);
    return Number.isNaN(num) ? null : num;
  }
  return null;
}

export function formatStatNumber(val: unknown): string {
  const parsed = parseNumericOrNull(val);
  if (parsed === null) {
    return val !== null && val !== undefined ? String(val) : "0";
  }
  if (Number.isNaN(parsed)) {
    return "nan";
  }
  if (!Number.isFinite(parsed)) {
    return parsed > 0 ? "inf" : "-inf";
  }
  if (Math.abs(parsed) >= 1_000_000) {
    return `${(parsed / 1_000_000).toFixed(2)}M`;
  }
  if (Math.abs(parsed) >= 10_000) {
    return `${(parsed / 1_000).toFixed(1)}k`;
  }
  if (parsed === Math.floor(parsed)) {
    return String(Math.trunc(parsed));
  }
  return parsed.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatStatDelta(before: unknown, after: unknown, unit = ""): string {
  const bf = parseNumericOrNull(before);
  const af = parseNumericOrNull(after);
  if (bf === null || af === null || !Number.isFinite(bf) || !Number.isFinite(af)) {
    return `${formatStatNumber(before)}${unit} -> ${formatStatNumber(after)}${unit}`;
  }
  const diff = af - bf;
  const sign = diff >= 0 ? "+" : "";
  let pctStr = "";
  if (Math.abs(bf) > 1e-6) {
    const pct = (diff / Math.abs(bf)) * 100.0;
    pctStr = ` (${sign}${pct.toFixed(1)}%)`;
  }
  return `${sign}${formatStatNumber(diff)}${unit}${pctStr}`;
}

export function statFloat(val: unknown): number {
  const parsed = parseNumericOrNull(val);
  if (parsed === null || Number.isNaN(parsed)) {
    return 0.0;
  }
  return parsed;
}

export function jsonSafeStat(val: unknown): number | string {
  if (val === null || val === undefined) {
    return 0.0;
  }
  const parsed = parseNumericOrNull(val);
  if (parsed === null) {
    return typeof val === "string" && val.trim().length > 0 ? val : 0.0;
  }
  return Number.isFinite(parsed) ? parsed : formatStatNumber(parsed);
}

export function safeMinEleMaxHit(stats: Readonly<Record<string, unknown>>): number | string | null {
  const vals: number[] = [];
  for (const key of ["FireMaximumHitTaken", "ColdMaximumHitTaken", "LightningMaximumHitTaken"]) {
    const parsed = parseNumericOrNull(stats[key]);
    if (parsed !== null && !Number.isNaN(parsed)) {
      vals.push(parsed);
    }
  }
  if (vals.length === 0) {
    return null;
  }
  const minVal = Math.min(...vals);
  return Number.isFinite(minVal) ? minVal : formatStatNumber(minVal);
}

export function extractPointsUsed(info?: unknown, stats?: unknown, pts?: unknown): number | null {
  let raw: unknown;
  if (isRecord(pts) && pts.used !== undefined) {
    raw = pts.used;
  } else if (isRecord(info) && isRecord(info.points) && info.points.used !== undefined) {
    raw = info.points.used;
  } else if (isRecord(stats) && stats.pointsUsed !== undefined) {
    raw = stats.pointsUsed;
  }
  if (raw === undefined || raw === null || typeof raw === "boolean") {
    return null;
  }
  const parsed = parseNumericOrNull(raw);
  return parsed !== null && Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

export async function callBatchOrSequential(
  worker: SnapshotWorker,
  calls: readonly EngineCall[],
  timeoutMs = SNAPSHOT_BATCH_RPC_TIMEOUT_MS,
): Promise<Array<Record<string, unknown>>> {
  if (calls.length === 0) {
    return [];
  }
  if (typeof worker.callBatch === "function") {
    return worker.callBatch(calls, timeoutMs);
  }
  const results: Array<Record<string, unknown>> = [];
  for (const item of calls) {
    results.push(await worker.call(item.method, item.params ?? {}, timeoutMs));
  }
  return results;
}
