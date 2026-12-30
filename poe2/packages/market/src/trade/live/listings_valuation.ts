// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  roundDecimals as roundTo,
  stripRichLinks,
} from "@pob4agents/core";
import {
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  resolveCxCanonicalKey,
} from "../../prices/cx_valuation.js";
import {
  computeCombinedWeightScore,
  findUnverifiedOptionStatIds,
  matchesAllWeightGroupBounds,
  type WeightGroupSpec,
} from "../weight_group_bounds.js";
import { MOD_KINDS, recordStructuredRoll, type StatRolls, statValuesById } from "./rolled_stats.js";
import { extractTradeSocketHeaders } from "./socketed_runes.js";

const PROPERTY_LINE_MAP: Readonly<Record<string, string>> = {
  Armour: "Armour",
  "Evasion Rating": "Evasion",
  "Energy Shield": "Energy Shield",
  Spirit: "Spirit",
  "Charm Slots": "Charm Slots",
  Radius: "Radius",
  "Limited to": "Limited to",
};

export interface CompactListingRow {
  readonly id: string;
  readonly accountKey: string;
  readonly name: string;
  readonly baseType: string;
  readonly rarity: string;
  readonly ilvl: number | null;
  readonly corrupted: boolean;
  readonly priceAmount: number | null;
  readonly priceCurrency: string;
  readonly priceEx: number | null;
  readonly goldFee: number | null;
  readonly indexed: string;
  readonly mods: readonly string[];
  readonly statValuesById: Readonly<Record<string, number>>;
  readonly localScore?: number | undefined;
  readonly outlierSuspected?: boolean | undefined;
}

export interface DeduplicatedListingsResult {
  readonly rawCount: number;
  readonly distinctAccounts: number;
  readonly rows: readonly CompactListingRow[];
}

export interface RobustPriceBand {
  readonly floorEx: number | null;
  readonly p25Ex: number | null;
  readonly medianEx: number | null;
  readonly p75Ex: number | null;
  readonly sampleCount: number;
  readonly distinctAccounts: number;
  readonly outlierSuspectedCount: number;
  readonly avgGoldFee: number | null;
  readonly rows: readonly CompactListingRow[];
}

export function stripTradeMarkup(text: string): string {
  return stripRichLinks(text, { strictPipe: true });
}

function modEntryText(mod: unknown): string {
  if (isRecord(mod)) {
    return readOptionalString(mod, "description") ?? "";
  }
  return typeof mod === "string" ? mod : "";
}

function firstPropValue(prop: Readonly<Record<string, unknown>>): string {
  if (!Array.isArray(prop.values) || prop.values.length === 0) {
    return "";
  }
  const first = prop.values[0];
  if (!Array.isArray(first) || first.length === 0) {
    return "";
  }
  const val = first[0];
  return typeof val === "string" || typeof val === "number" ? String(val) : "";
}

export function convertPriceToExalted(
  amount: number | null,
  currency: string,
  pricesByKey?: Readonly<Record<string, number>> | undefined,
): number | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0 || currency.trim().length === 0) {
    return null;
  }
  const key = resolveCxCanonicalKey(currency);
  if (key === "exalted_orb") {
    return roundTo(amount, 4);
  }
  if (key === "divine_orb") {
    const rate = pricesByKey?.divine_orb ?? DEFAULT_DIVINE_RATE_EX;
    return roundTo(amount * rate, 4);
  }
  if (key === "chaos_orb") {
    const rate = pricesByKey?.chaos_orb ?? DEFAULT_CHAOS_RATE_EX;
    return roundTo(amount * rate, 4);
  }
  const unitRate = pricesByKey?.[key];
  return unitRate !== undefined && unitRate > 0 ? roundTo(amount * unitRate, 4) : null;
}

function buildTextCountMap(texts: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of texts) {
    const key = t.trim().toLowerCase();
    if (key.length > 0) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function consumeDuplicateText(counts: Map<string, number>, text: string): boolean {
  const key = text.trim().toLowerCase();
  const prev = counts.get(key) ?? 0;
  if (prev <= 0) {
    return false;
  }
  if (prev === 1) {
    counts.delete(key);
  } else {
    counts.set(key, prev - 1);
  }
  return true;
}

/**
 * Compact a raw Trade2 fetch entry into a privacy-safe row (NEVER exposes seller whisper string!).
 */
export function compactTradeListing(
  entry: unknown,
  pricesByKey?: Readonly<Record<string, number>> | undefined,
): CompactListingRow | null {
  if (!isRecord(entry)) {
    return null;
  }
  const id = readOptionalString(entry, "id") ?? "";
  const listing = isRecord(entry.listing) ? entry.listing : {};
  const item = isRecord(entry.item) ? entry.item : {};
  const price = isRecord(listing.price) ? listing.price : {};
  const account = isRecord(listing.account) ? listing.account : {};

  // Privacy: use account name strictly as an internal lowercase dedup key, never expose whispers.
  const acctName = (readOptionalString(account, "name") ?? "").trim().toLowerCase();
  const accountKey = acctName.length > 0 ? acctName : id;

  const rawFracturedTexts: string[] = [];
  if (Array.isArray(item.fracturedMods)) {
    for (const m of item.fracturedMods) {
      const text = stripTradeMarkup(modEntryText(m)).trim();
      if (text.length > 0) {
        rawFracturedTexts.push(text);
      }
    }
  }
  const fracturedOverlapCounts = buildTextCountMap(rawFracturedTexts);

  const rolls: StatRolls = new Map();
  const mods: string[] = [];
  for (const kind of MOD_KINDS) {
    const rawMods = item[`${kind}Mods`];
    if (!isUnknownArray(rawMods)) {
      continue;
    }
    for (const m of rawMods) {
      const text = stripTradeMarkup(modEntryText(m)).trim();
      if (text.length === 0) {
        continue;
      }
      recordStructuredRoll(rolls, m, kind, text);
      if (kind === "explicit" && consumeDuplicateText(fracturedOverlapCounts, text)) {
        continue;
      }
      mods.push(kind === "explicit" ? text : `${text} (${kind})`);
    }
  }

  const nameParts = [readOptionalString(item, "name"), readOptionalString(item, "typeLine")].filter(
    (p): p is string => p !== undefined && p.trim().length > 0,
  );
  const priceAmount = readOptionalNumber(price, "amount") ?? null;
  const priceCurrency = readOptionalString(price, "currency") ?? "";
  const ilvl = readOptionalNumber(item, "ilvl");
  const goldFee = readOptionalNumber(listing, "fee") ?? null;

  return {
    id,
    accountKey,
    name: nameParts.join(" ").trim(),
    baseType: readOptionalString(item, "baseType") ?? readOptionalString(item, "typeLine") ?? "",
    rarity: readOptionalString(item, "rarity") ?? "",
    ilvl: ilvl !== undefined && Number.isInteger(ilvl) ? ilvl : null,
    corrupted: readOptionalBoolean(item, "corrupted") === true,
    priceAmount,
    priceCurrency,
    priceEx: convertPriceToExalted(priceAmount, priceCurrency, pricesByKey),
    goldFee,
    indexed: readOptionalString(listing, "indexed") ?? "",
    mods,
    statValuesById: statValuesById(rolls, item.extended),
  };
}

/**
 * Convert one Trade2 fetch entry into PoB2 raw item text (preserves `Sockets:`, `Rune:`,
 * `grantedSkills`, `{enchant}`, `{enchant}{rune}`, `fractured`, `desecrated`, `crafted`,
 * `Twice Corrupted`, `Sanctified`).
 */
export function tradeListingToPob2ItemText(entry: unknown): string {
  const item = isRecord(entry) && isRecord(entry.item) ? entry.item : {};
  const lines: string[] = [`Rarity: ${readOptionalString(item, "rarity") ?? "Rare"}`];
  const name = readOptionalString(item, "name") ?? "";
  if (name.length > 0) {
    lines.push(name);
  }
  lines.push(readOptionalString(item, "typeLine") ?? readOptionalString(item, "baseType") ?? "");

  const props = new Map<string, string>();
  if (Array.isArray(item.properties)) {
    for (const raw of item.properties) {
      if (!isRecord(raw)) {
        continue;
      }
      const pName = stripTradeMarkup(readOptionalString(raw, "name") ?? "");
      const pVal = firstPropValue(raw);
      if (pName.length > 0 && pVal.length > 0) {
        props.set(pName, pVal);
      }
    }
  }
  for (const key of ["Charm Slots", "Spirit", "Armour", "Evasion Rating", "Energy Shield"]) {
    const val = props.get(key);
    if (val !== undefined) {
      lines.push(`${ownValue(PROPERTY_LINE_MAP, key) ?? key}: ${val}`);
    }
  }
  const ilvl = readOptionalNumber(item, "ilvl");
  if (ilvl !== undefined) {
    lines.push(`Item Level: ${ilvl}`);
  }
  const qual = props.get("Quality");
  if (qual !== undefined) {
    lines.push(`Quality: ${qual.replace(/[+%]/g, "")}`);
  }
  const sockets = extractTradeSocketHeaders(item);
  if (sockets.runeSocketCount > 0) {
    lines.push(`Sockets: ${Array<string>(sockets.runeSocketCount).fill("S").join(" ")}`);
    for (const runeName of sockets.runeNames) {
      lines.push(`Rune: ${runeName}`);
    }
  }
  if (sockets.jewelSocketCount > 0) {
    lines.push(`Sockets: ${Array<string>(sockets.jewelSocketCount).fill("J").join(" ")}`);
  }
  if (Array.isArray(item.requirements)) {
    for (const raw of item.requirements) {
      if (isRecord(raw) && readOptionalString(raw, "name") === "Level") {
        const lv = firstPropValue(raw);
        if (lv.length > 0) {
          lines.push(`LevelReq: ${lv}`);
        }
      }
    }
  }
  for (const key of ["Radius", "Limited to"]) {
    const val = props.get(key);
    if (val !== undefined) {
      lines.push(`${ownValue(PROPERTY_LINE_MAP, key) ?? key}: ${val}`);
    }
  }

  const readMods = (kind: string): string[] => {
    const arr = item[`${kind}Mods`];
    if (!Array.isArray(arr)) {
      return [];
    }
    return arr.map((m) => stripTradeMarkup(modEntryText(m)).trim()).filter((s) => s.length > 0);
  };
  const grantedSkills: string[] = [];
  if (Array.isArray(item.grantedSkills)) {
    for (const raw of item.grantedSkills) {
      if (!isRecord(raw)) {
        continue;
      }
      const val = firstPropValue(raw);
      if (
        val.length > 0 &&
        stripTradeMarkup(readOptionalString(raw, "name") ?? "") === "Grants Skill"
      ) {
        grantedSkills.push(`Grants Skill: ${stripTradeMarkup(val)}`);
      }
    }
  }

  const enchants = readMods("enchant");
  const runes = readMods("rune");
  const implicits = [...grantedSkills, ...readMods("implicit")];
  lines.push(`Implicits: ${enchants.length + runes.length + implicits.length}`);
  lines.push(...enchants.map((m) => `{enchant}${m}`));
  lines.push(...runes.map((m) => `{enchant}{rune}${m}`));
  lines.push(...implicits);

  const fracturedMods = readMods("fractured");
  const fracturedCounts = buildTextCountMap(fracturedMods);
  for (const mod of readMods("explicit")) {
    if (!consumeDuplicateText(fracturedCounts, mod)) {
      lines.push(mod);
    }
  }
  lines.push(...fracturedMods.map((m) => `{fractured}${m}`));
  for (const kind of ["desecrated", "crafted"]) {
    lines.push(...readMods(kind));
  }
  if (readOptionalBoolean(item, "mirrored") === true) {
    lines.push("Mirrored");
  }
  if (readOptionalBoolean(item, "doubleCorrupted") === true) {
    lines.push("Twice Corrupted");
  } else if (readOptionalBoolean(item, "corrupted") === true) {
    lines.push("Corrupted");
  }
  if (readOptionalBoolean(item, "sanctified") === true) {
    lines.push("Sanctified");
  }
  return lines.join("\n");
}

/**
 * Same-account deduplication (1 representative listing per seller account).
 * - `mode: "price"` keeps the lowest-priced listing per account.
 * - `mode: "score"` keeps the highest `localScore` listing per account.
 */
export function deduplicateListingsByAccount(
  rows: readonly CompactListingRow[],
  mode: "price" | "score" | "first" = "price",
): DeduplicatedListingsResult {
  const bestByAccount = new Map<string, CompactListingRow>();
  for (const row of rows) {
    const key = row.accountKey || row.id;
    const prev = bestByAccount.get(key);
    if (prev === undefined) {
      bestByAccount.set(key, row);
      continue;
    }
    if (mode === "first") {
      continue;
    }
    if (mode === "score") {
      if ((row.localScore ?? 0) > (prev.localScore ?? 0)) {
        bestByAccount.set(key, row);
      }
    } else {
      const rP = row.priceEx ?? Number.POSITIVE_INFINITY;
      const pP = prev.priceEx ?? Number.POSITIVE_INFINITY;
      if (rP < pP) {
        bestByAccount.set(key, row);
      }
    }
  }
  const deduped = [...bestByAccount.values()];
  return {
    rawCount: rows.length,
    distinctAccounts: deduped.length,
    rows: deduped,
  };
}

export interface GuestWeightRerankResult {
  readonly rows: CompactListingRow[];
  readonly filteredCount: number;
  readonly unverifiedOptionedListings: number;
  readonly unverifiedOptionStatIds: readonly string[];
}

function hasAnyOptionTaggedRoll(rows: readonly CompactListingRow[], baseStatId: string): boolean {
  const exactPrefix = `${baseStatId}|`;
  const variantSuffix = baseStatId.startsWith("explicit.")
    ? `${baseStatId.slice("explicit.".length)}|`
    : null;
  for (const row of rows) {
    for (const statId of Object.keys(row.statValuesById)) {
      if (statId.startsWith(exactPrefix)) {
        return true;
      }
      if (
        variantSuffix !== null &&
        (statId.startsWith(`fractured.${variantSuffix}`) ||
          statId.startsWith(`crafted.${variantSuffix}`) ||
          statId.startsWith(`desecrated.${variantSuffix}`))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Validate every active `weight` group's per-group `min`/`max` bounds locally on Guest L1
 * listings, then rank the surviving listings using unrounded scores (rounding `localScore`
 * only in the returned output rows).
 */
export function rerankListingsByWeightGroups(
  rows: readonly CompactListingRow[],
  weightGroups: readonly WeightGroupSpec[],
  options?: {
    readonly sortGroupIndex?: number | null | undefined;
    readonly sortDirection?: "asc" | "desc" | undefined;
  },
): GuestWeightRerankResult {
  const sortGroupIndex = options?.sortGroupIndex ?? null;
  const sortDirection = options?.sortDirection ?? "desc";
  const scored: Array<{ readonly row: CompactListingRow; readonly score: number }> = [];
  const unverifiedIds = new Set<string>();
  let unverifiedOptionedListings = 0;
  let filteredCount = 0;

  for (const row of rows) {
    const rowUnverified = findUnverifiedOptionStatIds(row.statValuesById, weightGroups);
    if (rowUnverified.length > 0) {
      unverifiedOptionedListings += 1;
      for (const id of rowUnverified) {
        unverifiedIds.add(id);
      }
    }
    if (!matchesAllWeightGroupBounds(row.statValuesById, weightGroups)) {
      filteredCount += 1;
      continue;
    }
    const score = computeCombinedWeightScore(row.statValuesById, weightGroups, sortGroupIndex);
    scored.push({ row, score });
  }

  if (unverifiedIds.size === 0 && filteredCount > 0 && rows.length > 0) {
    for (const group of weightGroups) {
      for (const filter of group.filters) {
        if (
          filter.option !== undefined &&
          !filter.id.includes("|") &&
          !hasAnyOptionTaggedRoll(rows, filter.id)
        ) {
          unverifiedIds.add(filter.id);
        }
      }
    }
  }

  scored.sort((a, b) => (sortDirection === "asc" ? a.score - b.score : b.score - a.score));

  return {
    rows: scored.map(({ row, score }) => ({ ...row, localScore: roundTo(score, 3) })),
    filteredCount,
    unverifiedOptionedListings,
    unverifiedOptionStatIds: [...unverifiedIds],
  };
}

/**
 * Guest L1 sends a count query. A pseudoMods Sum belongs to the exact weighted query that
 * produced it, so guest scores always come from the individual rolls.
 */
export function rerankListingsLocally(
  rows: readonly CompactListingRow[],
  localWeights: Readonly<Record<string, number>>,
): CompactListingRow[] {
  return rows
    .map((row) => {
      let score = 0;
      for (const [statId, val] of Object.entries(row.statValuesById)) {
        // A generic explicit filter also matches these variants. Score each roll once.
        const weight =
          ownValue(localWeights, statId) ??
          ownValue(localWeights, statId.replace(/^(fractured|crafted|desecrated)\./, "explicit."));
        if (weight !== undefined) {
          score += val * weight;
        }
      }
      return { row, score };
    })
    .sort((a, b) => b.score - a.score)
    .map(({ row, score }) => ({ ...row, localScore: roundTo(score, 3) }));
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) {
    return null;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  const val = sorted[idx];
  return val !== undefined ? roundTo(val, 4) : null;
}

/**
 * Same-account deduplication + price-fixing bait outlier trimming (`p[0] < 0.5 * median(p[1..3])`
 * when `distinctAccounts >= 4`) -> robust Exalted price band.
 */
export function computeRobustPriceBand(rows: readonly CompactListingRow[]): RobustPriceBand {
  const dedup = deduplicateListingsByAccount(rows, "price");
  const priced = dedup.rows
    .filter((r) => r.priceEx !== null && r.priceEx > 0)
    .sort((a, b) => (a.priceEx ?? 0) - (b.priceEx ?? 0));

  let outlierSuspectedCount = 0;
  const annotated: CompactListingRow[] = [...priced];
  const validPrices: number[] = [];

  if (annotated.length >= 4) {
    const p0 = annotated[0]?.priceEx ?? 0;
    const p1 = annotated[1]?.priceEx ?? 0;
    const p2 = annotated[2]?.priceEx ?? 0;
    const p3 = annotated[3]?.priceEx ?? 0;
    const refMedian = p2;
    if (p0 > 0 && refMedian > 0 && p0 < 0.5 * refMedian && p1 > 0 && p3 > 0) {
      const first = annotated[0];
      if (first !== undefined) {
        annotated[0] = { ...first, outlierSuspected: true };
        outlierSuspectedCount = 1;
      }
    }
  }

  for (const r of annotated) {
    if (r.outlierSuspected !== true && r.priceEx !== null) {
      validPrices.push(r.priceEx);
    }
  }

  const floorEx =
    validPrices.length >= 2
      ? roundTo(((validPrices[0] ?? 0) + (validPrices[1] ?? 0)) / 2, 4)
      : validPrices[0] !== undefined
        ? roundTo(validPrices[0], 4)
        : null;

  const fees = dedup.rows
    .map((r) => r.goldFee)
    .filter((f): f is number => f !== null && Number.isFinite(f) && f >= 0);
  const avgGoldFee =
    fees.length > 0 ? Math.round(fees.reduce((acc, v) => acc + v, 0) / fees.length) : null;

  return {
    floorEx,
    p25Ex: percentile(validPrices, 0.25),
    medianEx: percentile(validPrices, 0.5),
    p75Ex: percentile(validPrices, 0.75),
    sampleCount: validPrices.length,
    distinctAccounts: dedup.distinctAccounts,
    outlierSuspectedCount,
    avgGoldFee,
    rows: annotated,
  };
}
