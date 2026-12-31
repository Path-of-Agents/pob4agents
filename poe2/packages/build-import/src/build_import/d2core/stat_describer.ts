// SPDX-License-Identifier: GPL-3.0-only
import { stripRichLinks } from "@pob4agents/core";
import {
  extractLuaTableBody,
  matchingBraceEnd,
  splitTopLevelLuaEntries,
} from "@pob4agents/game-data";

export interface StatLimitBound {
  readonly kind: "range" | "not";
  readonly min: number | null;
  readonly max: number | null;
}

export interface StatSpecialFormatter {
  readonly k: string;
  readonly v: number;
}

export interface StatDescVariant {
  readonly limits: readonly StatLimitBound[];
  readonly formatters: readonly StatSpecialFormatter[];
  readonly text: string;
  readonly isGemQuality: boolean;
}

export interface StatDescEntry {
  readonly order: number;
  readonly stats: readonly string[];
  readonly variants: readonly StatDescVariant[];
}

export interface D2CoreStatDescIndex {
  readonly byStat: ReadonlyMap<string, readonly StatDescEntry[]>;
}

export interface D2CoreAffinityLookups {
  readonly lesserById: ReadonlyMap<number, string>;
  readonly moderateById: ReadonlyMap<number, string>;
  readonly greaterById: ReadonlyMap<number, string>;
}

export interface StatDescribeResolvers {
  readonly nodeNameByHash?: ReadonlyMap<number, string> | undefined;
  readonly specificSkillById?: ReadonlyMap<number, string> | undefined;
  readonly affinityLookups?: D2CoreAffinityLookups | undefined;
  readonly onUnresolvedFormatter?: ((formatterKey: string, value: number) => void) | undefined;
}

const ENTRY_START_RE = /^\t\[(\d+)\]=\{$/gm;
const QUOTED_STR_RE = /"((?:\\[\s\S]|[^"\\])*)"/g;
const SPECIAL_K_RE = /\bk="([^"]+)"/;
const SPECIAL_V_RE = /\bv=(-?\d+|true|false)/;
const TEXT_FIELD_RE = /\btext="((?:\\[\s\S]|[^"\\])*)"/;
const GEM_QUALITY_RE = /\bgem_quality=true\b/;

function unescapeLuaString(raw: string): string {
  if (!raw.includes("\\")) {
    return raw;
  }
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw.charAt(i + 1);
      i += 1;
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else if (next === '"') out += '"';
      else if (next === "'") out += "'";
      else if (next === "\\") out += "\\";
      else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

function parseLimitPair(pairBody: string): StatLimitBound {
  const m1 = /\[1\]=([^\s,}]+)/.exec(pairBody);
  const m2 = /\[2\]=([^\s,}]+)/.exec(pairBody);
  const raw1 = m1?.[1] ?? '"#"';
  const raw2 = m2?.[1] ?? '"#"';
  if (raw1 === '"!"') {
    const n = Number(raw2);
    return { kind: "not", min: Number.isFinite(n) ? n : null, max: null };
  }
  const min = raw1 === '"#"' ? null : Number(raw1);
  const max = raw2 === '"#"' ? null : Number(raw2);
  return {
    kind: "range",
    min: min !== null && Number.isFinite(min) ? min : null,
    max: max !== null && Number.isFinite(max) ? max : null,
  };
}

function parseVariantBlock(block: string): StatDescVariant | null {
  const textMatch = TEXT_FIELD_RE.exec(block);
  if (textMatch?.[1] === undefined) {
    return null;
  }
  const text = unescapeLuaString(textMatch[1]);
  const limitBody = extractLuaTableBody(block, "limit");
  const limits: StatLimitBound[] = [];
  if (limitBody !== null) {
    for (const pair of splitTopLevelLuaEntries(limitBody)) {
      limits.push(parseLimitPair(pair));
    }
  }
  const formatters: StatSpecialFormatter[] = [];
  for (const sub of splitTopLevelLuaEntries(block)) {
    const km = SPECIAL_K_RE.exec(sub);
    if (km?.[1] === undefined) {
      continue;
    }
    const vm = SPECIAL_V_RE.exec(sub);
    const rawV = vm?.[1] ?? "1";
    const vNum = rawV === "true" || rawV === "false" ? 1 : Number.parseInt(rawV, 10);
    formatters.push({ k: km[1], v: Number.isFinite(vNum) ? vNum : 1 });
  }
  return {
    limits,
    formatters,
    text,
    isGemQuality: GEM_QUALITY_RE.test(block),
  };
}

function extractFirstIndexedTable(body: string): string | null {
  const idx = body.indexOf("[1]={");
  if (idx < 0) {
    return null;
  }
  const braceStart = idx + 4;
  const braceEnd = matchingBraceEnd(body, braceStart);
  return braceEnd > braceStart ? body.slice(braceStart + 1, braceEnd) : null;
}

/**
 * Parse PoB2 `Data/StatDescriptions/*.lua` into a fast statId -> descriptor index.
 */
export function parseStatDescriptionsLua(luaText: string): D2CoreStatDescIndex {
  const byStat = new Map<string, StatDescEntry[]>();
  ENTRY_START_RE.lastIndex = 0;
  let match = ENTRY_START_RE.exec(luaText);
  while (match !== null) {
    const rawOrder = match[1];
    if (rawOrder === undefined) {
      match = ENTRY_START_RE.exec(luaText);
      continue;
    }
    const order = Number.parseInt(rawOrder, 10);
    const braceStart = match.index + match[0].length - 1;
    const braceEnd = matchingBraceEnd(luaText, braceStart);
    if (braceEnd < 0) {
      break;
    }
    const block = luaText.slice(braceStart + 1, braceEnd);
    const statsBody = extractLuaTableBody(block, "stats");
    if (statsBody !== null) {
      const stats: string[] = [];
      QUOTED_STR_RE.lastIndex = 0;
      let sm = QUOTED_STR_RE.exec(statsBody);
      while (sm !== null) {
        if (sm[1] !== undefined) {
          stats.push(unescapeLuaString(sm[1]));
        }
        sm = QUOTED_STR_RE.exec(statsBody);
      }
      const langBody = extractFirstIndexedTable(block);
      if (stats.length > 0 && langBody !== null) {
        const variants: StatDescVariant[] = [];
        for (const vBlock of splitTopLevelLuaEntries(langBody)) {
          const parsed = parseVariantBlock(vBlock);
          if (parsed !== null) {
            variants.push(parsed);
          }
        }
        if (variants.length > 0) {
          const entry: StatDescEntry = { order, stats, variants };
          for (const st of stats) {
            const list = byStat.get(st);
            if (list === undefined) {
              byStat.set(st, [entry]);
            } else {
              list.push(entry);
            }
          }
        }
      }
    }
    ENTRY_START_RE.lastIndex = braceEnd + 1;
    match = ENTRY_START_RE.exec(luaText);
  }
  return { byStat };
}

export function mergeStatDescIndices(indices: readonly D2CoreStatDescIndex[]): D2CoreStatDescIndex {
  const byStat = new Map<string, StatDescEntry[]>();
  for (const idx of indices) {
    for (const [stat, entries] of idx.byStat.entries()) {
      const list = byStat.get(stat);
      if (list === undefined) {
        byStat.set(stat, [...entries]);
      } else {
        list.push(...entries);
      }
    }
  }
  return { byStat };
}

interface FormattedStatValue {
  num: number;
  str?: string | undefined;
  fixedDp?: number | undefined;
  unresolved?: boolean | undefined;
}

function roundTo(val: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(val * factor) / factor;
}

function floorTo(val: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.floor(val * factor) / factor;
}

function applyFormatter(
  vals: FormattedStatValue[],
  spec: StatSpecialFormatter,
  resolvers: StatDescribeResolvers,
): void {
  const slot = vals[spec.v - 1];
  if (slot === undefined) {
    return;
  }
  switch (spec.k) {
    case "negate":
      slot.num = -slot.num;
      return;
    case "invert_chance":
      slot.num = 100 - slot.num;
      return;
    case "negate_and_double":
      slot.num = -2 * slot.num;
      return;
    case "double":
      slot.num *= 2;
      return;
    case "times_one_point_five":
      slot.num *= 1.5;
      return;
    case "multiply_by_four":
      slot.num *= 4;
      return;
    case "multiply_by_four_and_negate":
      slot.num = -4 * slot.num;
      return;
    case "multiply_by_ten":
      slot.num *= 10;
      return;
    case "times_twenty":
      slot.num *= 20;
      return;
    case "multiply_by_one_hundred":
      slot.num *= 100;
      return;
    case "plus_two_hundred":
      slot.num += 200;
      return;
    case "subtract_one":
      slot.num -= 1;
      return;
    case "add_one":
      slot.num += 1;
      return;
    case "divide_by_two_0dp":
      slot.num = Math.round(slot.num / 2);
      return;
    case "divide_by_three":
      slot.num = roundTo(slot.num / 3, 2);
      return;
    case "divide_by_four":
      slot.num = roundTo(slot.num / 4, 2);
      return;
    case "divide_by_five":
      slot.num = roundTo(slot.num / 5, 2);
      return;
    case "divide_by_six":
      slot.num = roundTo(slot.num / 6, 2);
      return;
    case "divide_by_ten_0dp":
      slot.num = Math.round(slot.num / 10);
      return;
    case "divide_by_ten_1dp":
    case "divide_by_ten_1dp_if_required":
      slot.num = roundTo(slot.num / 10, 1);
      return;
    case "divide_by_twelve":
      slot.num = roundTo(slot.num / 12, 2);
      return;
    case "divide_by_fifteen_0dp":
      slot.num = Math.round(slot.num / 15);
      return;
    case "divide_by_twenty":
      slot.num = roundTo(slot.num / 20, 2);
      return;
    case "divide_by_twenty_then_double_0dp":
      slot.num = Math.round(slot.num / 20) * 2;
      return;
    case "divide_by_fifty":
      slot.num = roundTo(slot.num / 50, 2);
      return;
    case "divide_by_one_hundred":
    case "divide_by_one_hundred_2dp":
    case "divide_by_one_hundred_2dp_if_required":
      slot.num = roundTo(slot.num / 100, 2);
      return;
    case "divide_by_one_hundred_0dp":
      slot.num = Math.round(slot.num / 100);
      return;
    case "divide_by_one_hundred_1dp":
      slot.num = roundTo(slot.num / 100, 1);
      return;
    case "divide_by_one_hundred_and_negate":
      slot.num = roundTo(-slot.num / 100, 2);
      return;
    case "divide_by_one_thousand":
      slot.num = roundTo(slot.num / 1000, 2);
      return;
    case "divide_by_ten_thousand_1dp":
      slot.num = roundTo(slot.num / 10000, 1);
      return;
    case "per_minute_to_per_second":
      slot.num = floorTo(slot.num / 60, 1);
      return;
    case "per_minute_to_per_second_0dp":
      slot.num = Math.round(slot.num / 60);
      return;
    case "per_minute_to_per_second_1dp":
      slot.num = roundTo(slot.num / 60, 1);
      return;
    case "per_minute_to_per_second_2dp":
    case "per_minute_to_per_second_2dp_if_required":
      slot.num = roundTo(slot.num / 60, 2);
      return;
    case "milliseconds_to_seconds":
    case "milliseconds_to_seconds_2dp":
    case "milliseconds_to_seconds_2dp_if_required":
      slot.num = roundTo(slot.num / 1000, 2);
      return;
    case "milliseconds_to_seconds_0dp":
      slot.num = Math.round(slot.num / 1000);
      return;
    case "milliseconds_to_seconds_1dp":
      slot.num = roundTo(slot.num / 1000, 1);
      return;
    case "milliseconds_to_seconds_halved":
      slot.num = roundTo(slot.num / 2000, 2);
      return;
    case "deciseconds_to_seconds":
      slot.num = roundTo(slot.num / 10, 2);
      slot.fixedDp = 2;
      return;
    case "30%_of_value":
      slot.num = roundTo(slot.num * 0.3, 2);
      return;
    case "60%_of_value":
      slot.num = roundTo(slot.num * 0.6, 2);
      return;
    case "one_hundred_divide_by_value":
      if (slot.num !== 0) slot.num = roundTo(100 / slot.num, 2);
      return;
    case "multiplicative_damage_modifier":
      slot.num = 100 + slot.num;
      return;
    case "multiplicative_permyriad_damage_modifier":
      slot.num = roundTo(100 + slot.num / 100, 2);
      return;
    case "passive_hash": {
      const name = resolvers.nodeNameByHash?.get(Math.trunc(slot.num));
      if (name !== undefined) slot.str = name;
      return;
    }
    case "specific_skill": {
      const skillName = resolvers.specificSkillById?.get(Math.trunc(slot.num));
      if (skillName !== undefined) slot.str = skillName;
      return;
    }
    case "lesser_affinity": {
      const id = Math.trunc(slot.num);
      const name = resolvers.affinityLookups?.lesserById.get(id);
      if (name !== undefined) {
        slot.str = name;
      } else {
        slot.unresolved = true;
        resolvers.onUnresolvedFormatter?.(spec.k, id);
      }
      return;
    }
    case "medium_affinity":
    case "moderate_affinity": {
      const id = Math.trunc(slot.num);
      const name = resolvers.affinityLookups?.moderateById.get(id);
      if (name !== undefined) {
        slot.str = name;
      } else {
        slot.unresolved = true;
        resolvers.onUnresolvedFormatter?.(spec.k, id);
      }
      return;
    }
    case "greater_affinity": {
      const id = Math.trunc(slot.num);
      const name = resolvers.affinityLookups?.greaterById.get(id);
      if (name !== undefined) {
        slot.str = name;
      } else {
        slot.unresolved = true;
        resolvers.onUnresolvedFormatter?.(spec.k, id);
      }
      return;
    }
    default:
      return;
  }
}

function formatSlot(slot: FormattedStatValue | undefined, signFlag: string): string {
  if (slot === undefined) return "0";
  if (slot.str !== undefined) return slot.str;
  const numStr = slot.fixedDp !== undefined ? slot.num.toFixed(slot.fixedDp) : String(slot.num);
  if (signFlag === "+" && slot.num >= 0 && !numStr.startsWith("+")) {
    return `+${numStr}`;
  }
  return numStr;
}

function matchVariant(
  variants: readonly StatDescVariant[],
  rawVals: readonly number[],
): StatDescVariant | null {
  for (const v of variants) {
    if (v.isGemQuality) continue;
    let ok = true;
    for (let i = 0; i < v.limits.length; i += 1) {
      const lim = v.limits[i];
      const val = rawVals[i] ?? 0;
      if (lim === undefined) continue;
      if (lim.kind === "not") {
        if (lim.min !== null && val === lim.min) {
          ok = false;
          break;
        }
      } else {
        if (lim.min !== null && val < lim.min) {
          ok = false;
          break;
        }
        if (lim.max !== null && val > lim.max) {
          ok = false;
          break;
        }
      }
    }
    if (ok) return v;
  }
  return null;
}

function renderTemplateText(template: string, vals: readonly FormattedStatValue[]): string {
  return template
    .replace(/\{(\d+):([+-]?)[d%]?\}/g, (_m, idxStr: string, sign: string) =>
      formatSlot(vals[Number.parseInt(idxStr, 10)], sign),
    )
    .replace(/\{:([+-]?)[d%]?\}/g, (_m, sign: string) => formatSlot(vals[0], sign))
    .replace(/\{(\d+)\}/g, (_m, idxStr: string) =>
      formatSlot(vals[Number.parseInt(idxStr, 10)], ""),
    )
    .replace(/\{\}/g, () => formatSlot(vals[0], ""))
    .replaceAll("%%", "%");
}

/**
 * Render exact English PoB2 mod lines for a `statId -> value` map using PoB2 `stat_descriptions.lua`.
 */
export function describeD2CoreStats(
  values: ReadonlyMap<string, number>,
  index: D2CoreStatDescIndex,
  resolvers: StatDescribeResolvers = {},
): string[] {
  const chosen = new Map<string, StatDescEntry>();
  for (const [statId, num] of values.entries()) {
    if (num === 0) continue;
    const candidates = index.byStat.get(statId);
    if (candidates === undefined || candidates.length === 0) continue;
    // Prefer candidates whose variant limits actually match the provided values, breaking ties by overlap.
    let best: StatDescEntry | undefined;
    let bestOverlap = -1;
    for (const cand of candidates) {
      const candRawVals = cand.stats.map((s) => values.get(s) ?? 0);
      if (matchVariant(cand.variants, candRawVals) === null) continue;
      let overlap = 0;
      for (const s of cand.stats) {
        if (values.has(s)) overlap += 1;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = cand;
      }
    }
    if (best !== undefined && best.stats[0] !== undefined) {
      chosen.set(`${best.stats[0]}#${best.order}`, best);
    }
  }

  const ordered = [...chosen.values()].sort((a, b) => a.order - b.order);
  const lines: string[] = [];
  for (const entry of ordered) {
    const rawVals = entry.stats.map((s) => values.get(s) ?? 0);
    const variant = matchVariant(entry.variants, rawVals);
    if (variant === null) continue;
    const formatted: FormattedStatValue[] = rawVals.map((num) => ({ num }));
    for (const spec of variant.formatters) {
      applyFormatter(formatted, spec, resolvers);
    }
    if (formatted.some((slot) => slot.unresolved === true)) {
      continue;
    }
    const rendered = stripRichLinks(renderTemplateText(variant.text, formatted), {
      strictPipe: true,
    });
    for (const part of rendered.split("\n")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        lines.push(trimmed);
      }
    }
  }
  return lines;
}
