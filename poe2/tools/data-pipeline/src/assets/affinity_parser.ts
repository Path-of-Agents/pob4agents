// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { decodeHtmlEntities } from "../common/text_security.js";
import { isRecord } from "../types.js";

const AFFINITY_STAT_PREFIXES = [
  "explicit.stat_1867001943|",
  "explicit.stat_3850797892|",
  "explicit.stat_2541588780|",
] as const;

export const AFFINITY_STAT_ID_RE =
  /^explicit\.stat_(?:1867001943|3850797892|2541588780)\|[1-9]\d*$/;

export const AffinityTierSchema = z.enum(["lesser", "moderate", "greater"]);
export const AffinityTagSchema = z.enum([
  "Ailment",
  "Armour",
  "Attack",
  "Aura",
  "Caster",
  "Chaos",
  "Cold",
  "Critical",
  "Curse",
  "Energy Shield",
  "Evasion",
  "Fire",
  "Life",
  "Lightning",
  "Mana",
  "Minion",
  "Physical",
  "Resistance",
  "Speed",
]);
export const AffinityConflictFlagSchema = z.enum([
  "ignore_fire_res_at_5",
  "ignore_cold_res_at_5",
  "ignore_lightning_res_at_5",
  "ignite_fire_res_reduction_at_5",
  "zero_chaos_res_at_6",
  "rage_generation_at_1",
  "spell_life_cost_at_1",
  "life_scaling_at_1",
  "low_life_trigger_at_5",
  "low_life_trigger_at_6",
  "chaos_res_scaling_at_1",
  "chaos_res_scaling_at_2",
]);

export type PipelineAffinityTier = z.infer<typeof AffinityTierSchema>;
export type PipelineAffinityTag = z.infer<typeof AffinityTagSchema>;
export type PipelineAffinityConflictFlag = z.infer<typeof AffinityConflictFlagSchema>;

export interface ParsedPoe2DbAffinityCard {
  readonly name: string;
  readonly tag: string;
  readonly thresholds: readonly { readonly minItems: number; readonly effect: string }[];
}

export interface ParsedPoe2DbAffinityPage {
  readonly ruleText: string;
  readonly cards: readonly ParsedPoe2DbAffinityCard[];
}

export interface RawTrade2AffinityEntry {
  readonly id: string;
  readonly text: string;
  readonly type: string;
}

function isHtmlBreakTagAt(raw: string, openIdx: number): boolean {
  if (openIdx + 2 >= raw.length) {
    return false;
  }
  const c1 = raw.charCodeAt(openIdx + 1);
  const c2 = raw.charCodeAt(openIdx + 2);
  if ((c1 !== 98 && c1 !== 66) || (c2 !== 114 && c2 !== 82)) {
    return false;
  }
  if (openIdx + 3 >= raw.length) {
    return true;
  }
  const c3 = raw.charCodeAt(openIdx + 3);
  return c3 === 62 || c3 === 47 || c3 === 32 || c3 === 9 || c3 === 10 || c3 === 13;
}

function stripHtmlTags(raw: string): string {
  let plain = "";
  let inTag = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === undefined) {
      continue;
    }
    if (!inTag) {
      if (ch === "<") {
        if (isHtmlBreakTagAt(raw, i)) {
          plain += " ";
        }
        inTag = true;
      } else if (ch !== ">") {
        plain += ch;
      }
    } else if (ch === ">") {
      inTag = false;
    }
  }
  const decoded = decodeHtmlEntities(plain);
  let sanitized = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const ch = decoded[i];
    if (ch !== undefined && ch !== "<" && ch !== ">") {
      sanitized += ch;
    }
  }
  return sanitized.replace(/\s+/g, " ").trim();
}

function extractKeywordBodyRule(htmlText: string): string {
  const marker = '<div class="keyword-body">';
  const startIdx = htmlText.indexOf(marker);
  if (startIdx === -1) {
    return "";
  }
  const contentStart = startIdx + marker.length;
  const endIdx = htmlText.indexOf("</div>", contentStart);
  if (endIdx === -1) {
    return "";
  }
  return stripHtmlTags(htmlText.slice(contentStart, endIdx));
}

export function parsePoe2DbAffinityPage(htmlText: string): ParsedPoe2DbAffinityPage {
  const ruleText = extractKeywordBodyRule(htmlText);
  const cards: ParsedPoe2DbAffinityCard[] = [];
  const parts = htmlText.split('<div class="d-flex border-top rounded">').slice(1);
  const bodyMarker = '<div class="flex-grow-1 ms-2">';
  for (const part of parts) {
    const chunk = part.split('<div class="col">')[0] ?? "";
    const bodyIdx = chunk.indexOf(bodyMarker);
    if (bodyIdx === -1) {
      continue;
    }
    const body = chunk.slice(bodyIdx + bodyMarker.length);
    const firstDivIdx = body.indexOf("<div");
    if (firstDivIdx <= 0) {
      continue;
    }
    const rawName = body.slice(0, firstDivIdx).trim();
    if (rawName.length === 0 || rawName.includes("<")) {
      continue;
    }
    const name = decodeHtmlEntities(rawName).trim();
    let tag = "";
    const thresholds: { minItems: number; effect: string }[] = [];
    let cursor = firstDivIdx;
    while (cursor < body.length) {
      const openIdx = body.indexOf("<div>", cursor);
      if (openIdx === -1) {
        break;
      }
      const closeIdx = body.indexOf("</div>", openIdx + 5);
      if (closeIdx === -1) {
        break;
      }
      const text = stripHtmlTags(body.slice(openIdx + 5, closeIdx));
      const tagMatch = /^(?:Tag|标签|標籤):\s*(.+)$/.exec(text);
      if (tagMatch?.[1] !== undefined) {
        tag = tagMatch[1].trim();
      } else {
        const thrMatch = /^(\d+):\s*(.+)$/.exec(text);
        if (thrMatch?.[1] !== undefined && thrMatch[2] !== undefined) {
          const minItems = Number.parseInt(thrMatch[1], 10);
          if (Number.isInteger(minItems) && minItems >= 1 && minItems <= 7) {
            thresholds.push({ minItems, effect: thrMatch[2].trim() });
          }
        }
      }
      cursor = closeIdx + 6;
    }
    if (name.length > 0 && tag.length > 0 && thresholds.length > 0) {
      cards.push({ name, tag, thresholds });
    }
  }
  return { ruleText, cards };
}

export function isAffinityStatId(statId: string): boolean {
  return AFFINITY_STAT_PREFIXES.some((prefix) => statId.startsWith(prefix));
}

function compareStatIds(a: { readonly id: string }, b: { readonly id: string }): number {
  const [pa = "", ia = "0"] = a.id.split("|");
  const [pb = "", ib = "0"] = b.id.split("|");
  const tierOrder = (p: string): number =>
    p === "explicit.stat_1867001943" ? 0 : p === "explicit.stat_3850797892" ? 1 : 2;
  const dt = tierOrder(pa) - tierOrder(pb);
  if (dt !== 0) {
    return dt;
  }
  return Number.parseInt(ia, 10) - Number.parseInt(ib, 10);
}

export function extractAffinityTradeEntries(statsDoc: unknown): RawTrade2AffinityEntry[] {
  if (!isRecord(statsDoc) || !Array.isArray(statsDoc.result)) {
    return [];
  }
  const byId = new Map<string, RawTrade2AffinityEntry>();
  for (const grp of statsDoc.result) {
    if (!isRecord(grp) || !Array.isArray(grp.entries)) {
      continue;
    }
    for (const entry of grp.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const text = typeof entry.text === "string" ? entry.text.trim() : "";
      const type = typeof entry.type === "string" ? entry.type.trim() : "explicit";
      if (isAffinityStatId(id) && text.length > 0 && !byId.has(id)) {
        byId.set(id, { id, text, type });
      }
    }
  }
  return [...byId.values()].sort(compareStatIds);
}

export function tierFromStatId(statId: string): PipelineAffinityTier {
  if (statId.startsWith("explicit.stat_1867001943|")) {
    return "lesser";
  }
  if (statId.startsWith("explicit.stat_3850797892|")) {
    return "moderate";
  }
  if (statId.startsWith("explicit.stat_2541588780|")) {
    return "greater";
  }
  throw new Error(`Unexpected affinity statId prefix: ${statId}`);
}

export function deriveAffinityConflictFlags(
  tag: PipelineAffinityTag,
  thresholds: readonly { readonly minItems: number; readonly effectEn: string }[],
): PipelineAffinityConflictFlag[] {
  const flags = new Set<PipelineAffinityConflictFlag>();
  const hasPhysTakenAsChaos = thresholds.some((t) =>
    t.effectEn.toLowerCase().includes("taken as chaos damage"),
  );
  for (const t of thresholds) {
    const low = t.effectEn.toLowerCase();
    if (t.minItems === 5 && low.includes("ignore enemy fire resistance")) {
      flags.add("ignore_fire_res_at_5");
    }
    if (t.minItems === 5 && low.includes("ignore enemy cold resistance")) {
      flags.add("ignore_cold_res_at_5");
    }
    if (t.minItems === 5 && low.includes("ignore enemy lightning resistance")) {
      flags.add("ignore_lightning_res_at_5");
    }
    if (
      t.minItems === 5 &&
      low.includes("enemies ignited by you have") &&
      low.includes("fire resistance")
    ) {
      flags.add("ignite_fire_res_reduction_at_5");
    }
    if (t.minItems === 6 && low.includes("chaos resistance of enemies in your presence is 0")) {
      flags.add("zero_chaos_res_at_6");
    }
    if (t.minItems === 1 && /\bgain\s+\d+\s+rage\b/.test(low)) {
      flags.add("rage_generation_at_1");
    }
    if (t.minItems === 1 && low.includes("spell mana cost converted to life cost")) {
      flags.add("spell_life_cost_at_1");
    }
    if (t.minItems === 5 && low.includes("while you are on low life")) {
      flags.add("low_life_trigger_at_5");
    }
    if (t.minItems === 6 && low.includes("when you reach low life")) {
      flags.add("low_life_trigger_at_6");
    }
    if (!hasPhysTakenAsChaos && t.minItems === 1 && /\+\d+%\s+to\s+chaos\s+resistance/.test(low)) {
      flags.add("chaos_res_scaling_at_1");
    }
    if (!hasPhysTakenAsChaos && t.minItems === 2 && /\+\d+%\s+to\s+chaos\s+resistance/.test(low)) {
      flags.add("chaos_res_scaling_at_2");
    }
  }
  if (tag === "Life" && !flags.has("spell_life_cost_at_1")) {
    flags.add("life_scaling_at_1");
  }
  return [...flags].sort();
}

export function makeAffinityKey(nameEn: string): string {
  let base = nameEn.trim().toLowerCase();
  if (base.endsWith(" affinity")) {
    base = base.slice(0, base.length - " affinity".length).trimEnd();
  }
  const replaced = base.replace(/[^a-z0-9]+/g, "_");
  let start = 0;
  let end = replaced.length;
  while (start < end && replaced.charCodeAt(start) === 95) {
    start += 1;
  }
  while (end > start && replaced.charCodeAt(end - 1) === 95) {
    end -= 1;
  }
  return replaced.slice(start, end);
}
