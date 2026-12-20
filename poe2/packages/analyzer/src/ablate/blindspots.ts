// SPDX-License-Identifier: GPL-3.0-only
/**
 * 0-delta blindspot annotator for `pob2 ablate`.
 *
 * Indexes `UnsupportedModsAudit` entries by passive node (`nodeId` & name),
 * equipped item (`slot` & item name), and gem/skill name so 0-delta ablation
 * rows caused by unparsed red text, unsimulated mechanics, or cross-dimension
 * (EHP vs DPS) contributions receive an explicit `blindspotNote` instead of
 * looking like wasted points.
 */
import type { RedTextModEntry, UnsupportedModsAudit } from "@pob4agents/schema";
import type { AblateCandidate, AblateMetric } from "./candidates.js";
import type { AblateRow } from "./rank.js";

const ZERO_LOSS_EPS = 1e-4;
const CROSS_DIM_ABS_MIN = 1;
const CROSS_DIM_PCT_MIN = 0.1;

export interface AblateBlindspotIndex {
  readonly byNodeId: ReadonlyMap<number, readonly RedTextModEntry[]>;
  readonly byNodeName: ReadonlyMap<string, readonly RedTextModEntry[]>;
  readonly bySlot: ReadonlyMap<string, readonly RedTextModEntry[]>;
  readonly byItemName: ReadonlyMap<string, readonly RedTextModEntry[]>;
  readonly byGemName: ReadonlyMap<string, readonly RedTextModEntry[]>;
}

function normalizeKey(raw: string | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function pushMapEntry<K>(map: Map<K, RedTextModEntry[]>, key: K, entry: RedTextModEntry): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(entry);
  } else {
    map.set(key, [entry]);
  }
}

function stripAscendancyPrefix(name: string): string {
  const colonIdx = name.indexOf(":");
  if (colonIdx < 0) return name;
  return name.slice(colonIdx + 1).trim();
}

export function buildAblateBlindspotIndex(
  unsupportedMods: UnsupportedModsAudit | undefined,
): AblateBlindspotIndex {
  const byNodeId = new Map<number, RedTextModEntry[]>();
  const byNodeName = new Map<string, RedTextModEntry[]>();
  const bySlot = new Map<string, RedTextModEntry[]>();
  const byItemName = new Map<string, RedTextModEntry[]>();
  const byGemName = new Map<string, RedTextModEntry[]>();

  if (unsupportedMods === undefined) {
    return { byNodeId, byNodeName, bySlot, byItemName, byGemName };
  }

  const allEntries: readonly RedTextModEntry[] = [
    ...unsupportedMods.coreSuspects,
    ...unsupportedMods.impactful,
    ...(unsupportedMods.lowRelevance ?? []),
  ];

  for (const entry of allEntries) {
    if (
      entry.sourceKind === "ascendancy" ||
      entry.sourceKind === "keystone" ||
      entry.sourceKind === "passive_notable" ||
      entry.sourceKind === "passive_small"
    ) {
      if (entry.nodeId !== undefined && entry.nodeId > 0) {
        pushMapEntry(byNodeId, entry.nodeId, entry);
      }
      const fullNorm = normalizeKey(entry.sourceName);
      if (fullNorm.length > 0) pushMapEntry(byNodeName, fullNorm, entry);
      const shortNorm = normalizeKey(stripAscendancyPrefix(entry.sourceName));
      if (shortNorm.length > 0 && shortNorm !== fullNorm) {
        pushMapEntry(byNodeName, shortNorm, entry);
      }
      const zhNorm = normalizeKey(entry.sourceNameZh);
      if (zhNorm.length > 0) pushMapEntry(byNodeName, zhNorm, entry);
    } else if (
      entry.sourceKind === "unique_item" ||
      entry.sourceKind === "rare_or_magic_item" ||
      entry.sourceKind === "jewel" ||
      entry.sourceKind === "flask_or_charm"
    ) {
      const slotNorm = normalizeKey(entry.slot);
      if (slotNorm.length > 0) pushMapEntry(bySlot, slotNorm, entry);
      const itemNorm = normalizeKey(entry.sourceName);
      if (itemNorm.length > 0) pushMapEntry(byItemName, itemNorm, entry);
      const zhNorm = normalizeKey(entry.sourceNameZh);
      if (zhNorm.length > 0) pushMapEntry(byItemName, zhNorm, entry);
    } else if (entry.sourceKind === "skill_loop") {
      const gemNorm = normalizeKey(entry.sourceName);
      if (gemNorm.length > 0) pushMapEntry(byGemName, gemNorm, entry);
      const zhNorm = normalizeKey(entry.sourceNameZh);
      if (zhNorm.length > 0) pushMapEntry(byGemName, zhNorm, entry);
    }
  }

  return { byNodeId, byNodeName, bySlot, byItemName, byGemName };
}

function matchCandidateBlindspots(
  row: AblateRow,
  candidate: AblateCandidate | undefined,
  index: AblateBlindspotIndex,
): readonly RedTextModEntry[] {
  if (row.kind === "node") {
    const nodeId = candidate?.spec.treeNode;
    if (typeof nodeId === "number" && nodeId > 0) {
      const byId = index.byNodeId.get(nodeId);
      if (byId !== undefined && byId.length > 0) return byId;
    }
    const labelNorm = normalizeKey(row.label);
    return index.byNodeName.get(labelNorm) ?? [];
  }
  if (row.kind === "item") {
    const slotKey = normalizeKey(candidate?.spec.unequipSlot ?? row.detail);
    if (slotKey.length > 0) {
      const bySlot = index.bySlot.get(slotKey);
      if (bySlot !== undefined && bySlot.length > 0) return bySlot;
    }
    const colonIdx = row.label.indexOf(":");
    const itemName = colonIdx >= 0 ? row.label.slice(colonIdx + 1) : row.label;
    return index.byItemName.get(normalizeKey(itemName)) ?? [];
  }
  if (row.kind === "gem") {
    const slashIdx = row.label.lastIndexOf("/");
    const gemName = slashIdx >= 0 ? row.label.slice(slashIdx + 1) : row.label;
    const direct = index.byGemName.get(normalizeKey(gemName));
    if (direct !== undefined && direct.length > 0) return direct;
    return index.byGemName.get(normalizeKey(row.label)) ?? [];
  }
  return [];
}

function formatRedTextBlindspotNote(entries: readonly RedTextModEntry[]): string {
  const first = entries[0];
  if (first === undefined) return "";
  const snippet = first.line.length > 72 ? `${first.line.slice(0, 69)}...` : first.line;
  const kindLabel =
    first.kind === "unsimulated_mechanic" || first.kind === "cookbook_gate"
      ? "未模拟机制"
      : first.kind === "untranslated_item"
        ? "未翻译词条"
        : "未解析红字";
  const extraCount = entries.length > 1 ? `（共 ${entries.length} 条）` : "";
  return `[盲区提醒] 该项存在 PoB2 ${kindLabel}${extraCount}：「${snippet}」；0 变动不代表无效或废点，切勿直接删点/拆装。`;
}

function formatCrossDimensionNote(row: AblateRow, metric: AblateMetric): string | undefined {
  if (metric === "dps") {
    const hasEhp =
      (row.ehp !== null && Math.abs(row.ehp) >= CROSS_DIM_ABS_MIN) ||
      (row.ehpPct !== null && Math.abs(row.ehpPct) >= CROSS_DIM_PCT_MIN);
    if (hasEhp) {
      const pctStr =
        row.ehpPct !== null ? ` (${row.ehpPct >= 0 ? "+" : ""}${row.ehpPct.toFixed(2)}%)` : "";
      const absStr = row.ehp !== null ? `${row.ehp >= 0 ? "+" : ""}${row.ehp.toFixed(0)}` : "N/A";
      return `[跨维贡献] 当前按 DPS 排序呈 0 变动，但移除该项会影响防御 EHP（变化 ${absStr}${pctStr}），属防御/生存向投入，非废点。`;
    }
  } else {
    const hasDps =
      (row.dps !== null && Math.abs(row.dps) >= CROSS_DIM_ABS_MIN) ||
      (row.dpsPct !== null && Math.abs(row.dpsPct) >= CROSS_DIM_PCT_MIN);
    if (hasDps) {
      const pctStr =
        row.dpsPct !== null ? ` (${row.dpsPct >= 0 ? "+" : ""}${row.dpsPct.toFixed(2)}%)` : "";
      const absStr = row.dps !== null ? `${row.dps >= 0 ? "+" : ""}${row.dps.toFixed(0)}` : "N/A";
      return `[跨维贡献] 当前按 EHP 排序呈 0 变动，但移除该项会影响输出 DPS（变化 ${absStr}${pctStr}），属输出向投入，非废点。`;
    }
  }
  return undefined;
}

/**
 * Attach `blindspotNote` onto 0-delta `AblateRow` entries so agents never mistake
 * unparsed red-text / unsimulated core mechanics or other-dimension investments for dead points.
 */
export function annotateAblateBlindspots(
  rows: readonly AblateRow[],
  candidates: readonly AblateCandidate[],
  metric: AblateMetric,
  unsupportedMods: UnsupportedModsAudit | undefined,
): readonly AblateRow[] {
  const index = buildAblateBlindspotIndex(unsupportedMods);
  const candidateById = new Map(candidates.map((c) => [c.id, c]));

  return rows.map((row) => {
    if (Math.abs(row.loss) >= ZERO_LOSS_EPS) {
      return row;
    }
    const candidate = candidateById.get(row.id);
    const matched = matchCandidateBlindspots(row, candidate, index);
    const notes: string[] = [];
    if (matched.length > 0) {
      notes.push(formatRedTextBlindspotNote(matched));
    }
    const crossNote = formatCrossDimensionNote(row, metric);
    if (crossNote !== undefined) {
      notes.push(crossNote);
    }
    if (notes.length === 0) {
      return row;
    }
    return {
      ...row,
      blindspotNote: notes.join(" "),
    };
  });
}
