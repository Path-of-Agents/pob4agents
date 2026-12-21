// SPDX-License-Identifier: GPL-3.0-only

import { readStringOr } from "@pob4agents/core";
import { detectUniqueOnlyVerisiumBase, formatUniqueOnlyBaseMessage } from "@pob4agents/game-data";
import type { DiagnoseFinding } from "@pob4agents/schema";

export interface EquippedItemBaseAuditInput {
  readonly slotName: string;
  readonly itemName: string;
  readonly baseName: string;
  readonly rarity: string;
  readonly rawText: string;
}

export interface UniqueOnlyBaseAuditResult {
  readonly findings: readonly DiagnoseFinding[];
  readonly warnings: readonly string[];
}

function parseColonHeaderField(
  line: string,
): { readonly key: string; readonly value: string } | null {
  const asciiColon = line.indexOf(":");
  const fullColon = line.indexOf("：");
  const colonIdx =
    asciiColon >= 0 && fullColon >= 0
      ? Math.min(asciiColon, fullColon)
      : Math.max(asciiColon, fullColon);
  if (colonIdx <= 0) {
    return null;
  }
  return {
    key: line.slice(0, colonIdx).trim(),
    value: line.slice(colonIdx + 1).trim(),
  };
}

function compactWhitespaceLower(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (ch !== " " && ch !== "\t" && ch !== "\u3000") {
      out += ch;
    }
  }
  return out.toLowerCase();
}

function parseHeaderFromRawText(rawText: string): {
  readonly rarity: string;
  readonly baseName: string;
} {
  let rarity = "";
  const headerLines: string[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    if (line.startsWith("--------")) {
      break;
    }
    const field = parseColonHeaderField(line);
    if (field !== null) {
      const compactKey = compactWhitespaceLower(field.key);
      if (compactKey === "rarity" || compactKey === "稀有度") {
        rarity = field.value;
        continue;
      }
      if (compactKey === "itemclass" || compactKey === "物品类别" || compactKey === "物品種類") {
        continue;
      }
    }
    headerLines.push(line);
    if (headerLines.length >= 2) {
      break;
    }
  }
  const baseName = headerLines.length >= 2 ? (headerLines[1] ?? "") : (headerLines[0] ?? "");
  return { rarity, baseName };
}

function normalizeRarityLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const low = trimmed.toLowerCase();
  if (low === "unique" || low === "relic" || /传奇|傳奇/.test(trimmed)) {
    return "UNIQUE";
  }
  if (low === "rare" || /稀有/.test(trimmed)) {
    return "RARE";
  }
  if (low === "magic" || /魔法/.test(trimmed)) {
    return "MAGIC";
  }
  if (low === "normal" || /普通/.test(trimmed)) {
    return "NORMAL";
  }
  return trimmed.toUpperCase();
}

/**
 * Audit equipped build items for non-Unique (`NORMAL`/`MAGIC`/`RARE`) items sitting on
 * PoE2 1.0 Verisium unique-only Runeforged/Runemastered upgrade bases.
 * Legal `UNIQUE` carriers (e.g. Brynhand's Mark, Frostbreath, Mjölner, Thunderstep) pass cleanly.
 */
export function auditUniqueOnlyVerisiumBases(
  equippedItems: readonly EquippedItemBaseAuditInput[],
): UniqueOnlyBaseAuditResult {
  const findings: DiagnoseFinding[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (const item of equippedItems) {
    const parsed = item.rawText.length > 0 ? parseHeaderFromRawText(item.rawText) : null;
    const rarity = normalizeRarityLabel(item.rarity || parsed?.rarity || "");
    if (rarity === "UNIQUE" || rarity.length === 0) {
      continue;
    }
    const baseCandidate = item.baseName.trim() || parsed?.baseName || "";
    if (baseCandidate.length === 0) {
      continue;
    }
    const hit = detectUniqueOnlyVerisiumBase(baseCandidate);
    if (hit === null) {
      continue;
    }
    const dedupKey = `${item.slotName.toLowerCase()}:${hit.canonicalEn.toLowerCase()}:${rarity}`;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    const label = item.itemName.trim() || hit.canonicalEn;
    const baseMsg = formatUniqueOnlyBaseMessage(hit, { rarity });
    const message = `装备槽位 ${item.slotName}（${label}）：${baseMsg}`;
    warnings.push(message);
    findings.push({
      category: "unique_only_verisium_base",
      severity: "warning",
      code: "unique_only_verisium_base",
      message,
      details: {
        slotName: item.slotName,
        itemName: label,
        baseName: hit.canonicalEn,
        rarity,
        tier: hit.tier,
        uniqueCarriers: [...hit.uniqueCarriers],
      },
    });
  }

  return { findings, warnings };
}

/** Run unique-only Verisium base audit and append findings into `findings`, returning warnings. */
export function runAndAppendUniqueOnlyBaseAudit(
  findings: DiagnoseFinding[],
  equippedItems: readonly EquippedItemBaseAuditInput[],
): readonly string[] {
  const res = auditUniqueOnlyVerisiumBases(equippedItems);
  for (const f of res.findings) {
    findings.push(f);
  }
  return res.warnings;
}

/** Lightweight item-listing scan used by `inspectEquippedItems` (`pob2 items`). */
export function auditEquippedItemRecordsForUniqueOnlyBases(
  slots: readonly Readonly<Record<string, unknown>>[],
  items: readonly Readonly<Record<string, unknown>>[],
): readonly string[] {
  const slotNameByItemId = new Map<number, string>();
  for (const sl of slots) {
    const slotName = readStringOr(sl, "name").trim();
    const rawId = sl.selItemId ?? sl.selectedId ?? sl.itemId;
    const id = typeof rawId === "number" && Number.isFinite(rawId) ? Math.trunc(rawId) : 0;
    if (slotName.length > 0 && id > 0 && !slotNameByItemId.has(id)) {
      slotNameByItemId.set(id, slotName);
    }
  }
  const inputs: EquippedItemBaseAuditInput[] = [];
  for (const item of items) {
    const rawId = item.id;
    const id = typeof rawId === "number" && Number.isFinite(rawId) ? Math.trunc(rawId) : 0;
    const slotName = slotNameByItemId.get(id) ?? (readStringOr(item, "slot").trim() || "Equipped");
    const baseName = readStringOr(item, "baseName").trim();
    const itemName = readStringOr(item, "name").trim() || baseName || `Item #${id}`;
    const rarity = readStringOr(item, "rarity").trim();
    const rawText = readStringOr(item, "raw");
    inputs.push({ slotName, itemName, baseName, rarity, rawText });
  }
  return auditUniqueOnlyVerisiumBases(inputs).warnings;
}
