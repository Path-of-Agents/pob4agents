// SPDX-License-Identifier: GPL-3.0-only
import type { RuneInstillCatalog } from "../rune/catalog.js";
import { applyRunesToItemRaw, resolveItemAugmentTypes } from "../rune/socket_rules.js";
import type { StatSnapshot } from "./types.js";

function readStatNum(
  stats: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback = 0,
): number {
  if (stats === undefined) {
    return fallback;
  }
  const val = stats[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function hasStatNum(stats: Readonly<Record<string, unknown>>, key: string): boolean {
  const val = stats[key];
  return typeof val === "number" && Number.isFinite(val);
}

function resolveResMax(
  stats: Readonly<Record<string, unknown>>,
  elem: "Fire" | "Cold" | "Lightning" | "Chaos",
  cappedRes: number,
  overcap: number,
): number {
  const explicitKey = `${elem}ResistMax`;
  if (hasStatNum(stats, explicitKey)) {
    return readStatNum(stats, explicitKey, 75);
  }
  const missingKey = `Missing${elem}Resist`;
  const resKey = `${elem}Resist`;
  if (hasStatNum(stats, missingKey)) {
    const missing = readStatNum(stats, missingKey, 0);
    if (missing > 0) {
      return cappedRes + missing;
    }
    if (hasStatNum(stats, resKey) && (elem === "Chaos" || cappedRes >= 75)) {
      return cappedRes;
    }
  }
  if (overcap > 0 && hasStatNum(stats, resKey)) {
    return cappedRes;
  }
  const over75 = readStatNum(stats, `${elem}ResistOver75`, 0);
  return 75 + over75;
}

export interface StatSnapshotFromPobStatsOptions {
  readonly level?: number | undefined;
  readonly ascendancy?: string | undefined;
  readonly giantsBlood?: boolean | undefined;
  readonly chaosImmune?: boolean | undefined;
  readonly ws2Stats?: Readonly<Record<string, unknown>> | null | undefined;
  readonly maxItemOrGemReq?:
    | { readonly str?: number; readonly dex?: number; readonly int?: number }
    | undefined;
}

/**
 * Build an authentic `StatSnapshot` directly from PoB2 `get_stats().stats`
 * (including `*ResistTotal`, `*ResistOverCap`, `Missing*Resist`, real `Str`/`Dex`/`Int`,
 * true `ReqStr`/`ReqDex`/`ReqInt`, Spirit, and optional WS2 stats).
 */
export function statSnapshotFromPobStats(
  stats: Readonly<Record<string, unknown>>,
  options: StatSnapshotFromPobStatsOptions = {},
): StatSnapshot {
  const fireRes = readStatNum(stats, "FireResist", 0);
  const fireOver = readStatNum(stats, "FireResistOverCap", readStatNum(stats, "FireOvercap", 0));
  const fireMax = resolveResMax(stats, "Fire", fireRes, fireOver);
  const fireTotal = hasStatNum(stats, "FireResistTotal")
    ? readStatNum(stats, "FireResistTotal", fireRes + fireOver)
    : fireRes + fireOver;

  const coldRes = readStatNum(stats, "ColdResist", 0);
  const coldOver = readStatNum(stats, "ColdResistOverCap", readStatNum(stats, "ColdOvercap", 0));
  const coldMax = resolveResMax(stats, "Cold", coldRes, coldOver);
  const coldTotal = hasStatNum(stats, "ColdResistTotal")
    ? readStatNum(stats, "ColdResistTotal", coldRes + coldOver)
    : coldRes + coldOver;

  const lightRes = readStatNum(stats, "LightningResist", 0);
  const lightOver = readStatNum(
    stats,
    "LightningResistOverCap",
    readStatNum(stats, "LightningOvercap", 0),
  );
  const lightningMax = resolveResMax(stats, "Lightning", lightRes, lightOver);
  const lightningTotal = hasStatNum(stats, "LightningResistTotal")
    ? readStatNum(stats, "LightningResistTotal", lightRes + lightOver)
    : lightRes + lightOver;

  const chaosRes = readStatNum(stats, "ChaosResist", 0);
  const chaosOver = readStatNum(stats, "ChaosResistOverCap", 0);
  const rawChaosMaxHit = stats.ChaosMaximumHitTaken;
  const chaosHitInf =
    (typeof rawChaosMaxHit === "number" && !Number.isFinite(rawChaosMaxHit)) ||
    (typeof rawChaosMaxHit === "string" && /^inf/i.test(rawChaosMaxHit.trim()));
  const lifeVal = hasStatNum(stats, "Life") ? readStatNum(stats, "Life", 0) : null;
  const esVal = readStatNum(stats, "EnergyShield", 0);
  const chaosImmune =
    options.chaosImmune === true ||
    stats.chaosImmune === true ||
    stats.isCI === true ||
    chaosHitInf ||
    (lifeVal !== null && lifeVal <= 1 && (esVal > 0 || chaosRes >= 100));
  const chaosMax = chaosImmune ? 100 : resolveResMax(stats, "Chaos", chaosRes, chaosOver);
  const chaosTotal = chaosImmune
    ? 100
    : hasStatNum(stats, "ChaosResistTotal")
      ? readStatNum(stats, "ChaosResistTotal", chaosRes + chaosOver)
      : chaosRes + chaosOver;

  const spiritTotal = readStatNum(stats, "Spirit", 0);
  const spiritUnres = readStatNum(stats, "SpiritUnreserved", spiritTotal);
  const rawReserved = readStatNum(stats, "SpiritReserved", Math.max(0, spiritTotal - spiritUnres));
  // PoB2 clamps `SpiritReserved` to `Spirit` when overloaded (unreserved < 0); compute effective reserved so pool math stays consistent.
  const spiritReserved = Math.max(rawReserved, Math.max(0, spiritTotal - spiritUnres));
  const trueUnreserved = Math.min(spiritUnres, spiritTotal - spiritReserved);

  const combinedDps = readStatNum(stats, "CombinedDPS", 0) || readStatNum(stats, "TotalDPS", 0);
  const totalEhp = readStatNum(stats, "TotalEHP", 0);
  const mana = hasStatNum(stats, "Mana") ? readStatNum(stats, "Mana", 0) : undefined;
  const manaUnreserved = hasStatNum(stats, "ManaUnreserved")
    ? readStatNum(stats, "ManaUnreserved", 0)
    : undefined;
  const manaRegenRecovery = hasStatNum(stats, "ManaRegenRecovery")
    ? readStatNum(stats, "ManaRegenRecovery", 0)
    : undefined;
  const manaRecoup = hasStatNum(stats, "ManaRecoup")
    ? readStatNum(stats, "ManaRecoup", 0)
    : undefined;
  const sharedMindOverMatter = hasStatNum(stats, "sharedMindOverMatter")
    ? readStatNum(stats, "sharedMindOverMatter", 0)
    : undefined;

  const reqStr = Math.max(readStatNum(stats, "ReqStr", 0), options.maxItemOrGemReq?.str ?? 0);
  const reqDex = Math.max(readStatNum(stats, "ReqDex", 0), options.maxItemOrGemReq?.dex ?? 0);
  const reqInt = Math.max(readStatNum(stats, "ReqInt", 0), options.maxItemOrGemReq?.int ?? 0);

  const ws2 = options.ws2Stats ?? null;
  return {
    level: options.level ?? 90,
    ascendancy: options.ascendancy ?? "",
    strVal: readStatNum(stats, "Str", 0),
    reqStr,
    dexVal: readStatNum(stats, "Dex", 0),
    reqDex,
    intVal: readStatNum(stats, "Int", 0),
    reqInt,
    fireTotal,
    fireMax,
    coldTotal,
    coldMax,
    lightningTotal,
    lightningMax,
    chaosTotal,
    chaosMax,
    ...(chaosImmune ? { chaosImmune: true as const } : {}),
    spiritTotal,
    spiritReserved,
    spiritUnreserved: trueUnreserved,
    combinedDps,
    totalEhp,
    ...(mana !== undefined ? { mana } : {}),
    ...(manaUnreserved !== undefined ? { manaUnreserved } : {}),
    ...(manaRegenRecovery !== undefined ? { manaRegenRecovery } : {}),
    ...(manaRecoup !== undefined ? { manaRecoup } : {}),
    ...(sharedMindOverMatter !== undefined ? { sharedMindOverMatter } : {}),
    giantsBlood: options.giantsBlood === true,
    ws2ReqStr: ws2 !== null ? readStatNum(ws2, "ReqStr", 0) : 0,
    ws2ReqDex: ws2 !== null ? readStatNum(ws2, "ReqDex", 0) : 0,
    ws2ReqInt: ws2 !== null ? readStatNum(ws2, "ReqInt", 0) : 0,
    ws2StrVal: ws2 !== null ? readStatNum(ws2, "Str", 0) : null,
    ws2DexVal: ws2 !== null ? readStatNum(ws2, "Dex", 0) : null,
    ws2IntVal: ws2 !== null ? readStatNum(ws2, "Int", 0) : null,
  };
}

export interface StrippedRunesResult {
  readonly strippedRawText: string;
  readonly strippedRunes: readonly string[];
  readonly preservedBoundRunes: readonly string[];
}

/**
 * Strip replaceable runes from PoB2 item raw text while protecting Mirrored items and
 * `isSocketBound` augments (mirroring Python `strip_replaceable_runes_from_item_raw`).
 */
export function stripReplaceableRunesFromItemRaw(
  rawText: string,
  catalog: RuneInstillCatalog,
  opts: {
    readonly itemType?: string | undefined;
    readonly subType?: string | undefined;
    readonly baseName?: string | undefined;
    readonly isShaman?: boolean | undefined;
  } = {},
): StrippedRunesResult {
  const parity = resolveItemAugmentTypes({
    itemType: opts.itemType ?? "",
    subType: opts.subType,
    rawText,
    baseName: opts.baseName,
    socketBoundNames: catalog.socketBoundNames,
  });
  if (parity.isMirrored) {
    return {
      strippedRawText: rawText,
      strippedRunes: [],
      preservedBoundRunes: [...parity.existingRunes],
    };
  }

  const kept: string[] = [];
  const stripped: string[] = [];
  for (const rname of parity.existingRunes) {
    if (catalog.socketBoundNames.has(rname)) {
      kept.push(rname);
    } else {
      stripped.push(rname);
    }
  }
  if (stripped.length === 0) {
    return {
      strippedRawText: rawText,
      strippedRunes: [],
      preservedBoundRunes: kept,
    };
  }

  const res = applyRunesToItemRaw(rawText, kept, catalog, {
    itemType: opts.itemType,
    subType: opts.subType,
    baseName: opts.baseName,
    charLevel: 100,
    isShaman: opts.isShaman,
    allowOverwriteBound: true,
  });
  return {
    strippedRawText: res.ok ? res.value : rawText,
    strippedRunes: stripped,
    preservedBoundRunes: kept,
  };
}
