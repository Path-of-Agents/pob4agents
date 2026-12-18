// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Darkness vs Rage emotion-resource conflict auditor.
 * Zero-overhead fast path: returns `null` immediately on all non-Darkness builds
 * (including legacy Nightguard / `Embrace the Night` #14793 builds).
 */

import {
  classifyKnownRageUnique,
  classifySupportEmotionConflict,
  type DarknessItemInput,
  type DarknessPassiveTextInput,
  type DarknessSkillInput,
  detectDarknessBuildState,
  isRecord,
  isSquireEquipmentSlotName,
  matchPlayerRageGainMod,
  normalizeWrappedModLines,
  readStringOr,
} from "@pob4agents/core";
import type {
  DarknessRageAuditResult,
  DarknessRageConflictEntry,
  DiagnoseFinding,
} from "@pob4agents/schema";
import { readFiniteNumber, readInteger, readRecord, readRecordArray } from "../worker_adapter.js";
import type { EquippedItemDetail } from "./flask_synergy.js";

export interface DarknessRageAuditContext {
  readonly equippedItems: readonly EquippedItemDetail[];
  readonly skillGroups: readonly Readonly<Record<string, unknown>>[];
  readonly mainSocketGroup?: number | undefined;
  readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly statsPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly configPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly probe?: Readonly<Record<string, unknown>> | undefined;
}

function extractAllocatedNodeIds(
  treePayload: Readonly<Record<string, unknown>> | undefined,
): number[] {
  if (treePayload === undefined || !Array.isArray(treePayload.allocatedNodes)) {
    return [];
  }
  const out: number[] = [];
  for (const raw of treePayload.allocatedNodes) {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      out.push(Math.trunc(raw));
    }
  }
  return out;
}

function extractAllocatedPassiveTexts(
  treePayload: Readonly<Record<string, unknown>> | undefined,
  probe: Readonly<Record<string, unknown>> | undefined,
): DarknessPassiveTextInput[] {
  const out: DarknessPassiveTextInput[] = [];
  if (treePayload !== undefined) {
    for (const node of readRecordArray(treePayload, "nodes")) {
      if (node.allocated === false) {
        continue;
      }
      const id = readInteger(node, "id", 0);
      const name = readStringOr(node, "name") || readStringOr(node, "dn");
      const rawStats = Array.isArray(node.stats)
        ? node.stats.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : [];
      const line = readStringOr(node, "line").trim();
      const stats = line.length > 0 ? [...rawStats, line] : rawStats;
      if (name.length > 0 || stats.length > 0 || id > 0) {
        out.push({
          ...(id > 0 ? { id } : {}),
          ...(name.length > 0 ? { name } : {}),
          stats,
        });
      }
    }
  }
  if (probe !== undefined) {
    for (const node of readRecordArray(probe, "passives")) {
      const id = readInteger(node, "id", 0);
      const name = readStringOr(node, "dn") || readStringOr(node, "name");
      const line = readStringOr(node, "line").trim();
      if (line.length > 0) {
        out.push({
          ...(id > 0 ? { id } : {}),
          ...(name.length > 0 ? { name } : {}),
          stats: [line],
        });
      }
    }
  }
  return out;
}

function extractEnabledSkills(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
): DarknessSkillInput[] {
  const out: DarknessSkillInput[] = [];
  for (const grp of skillGroups) {
    if (grp.enabled === false) {
      continue;
    }
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const gemId = readStringOr(gem, "gemId").trim();
      if (name.length > 0 || skillId.length > 0 || gemId.length > 0) {
        out.push({
          ...(name.length > 0 ? { name } : {}),
          ...(skillId.length > 0 ? { skillId } : {}),
          ...(gemId.length > 0 ? { gemId } : {}),
          isSupport: gem.support === true,
        });
      }
    }
  }
  return out;
}

function selectActivePlayerItems(
  equippedItems: readonly EquippedItemDetail[],
): readonly EquippedItemDetail[] {
  return equippedItems.filter(
    (item) =>
      item.inactive !== true && item.shown !== false && !isSquireEquipmentSlotName(item.slotName),
  );
}

function extractCurrentStr(
  statsPayload: Readonly<Record<string, unknown>> | undefined,
): number | null {
  if (statsPayload === undefined) {
    return null;
  }
  const inner = isRecord(statsPayload.stats) ? statsPayload.stats : statsPayload;
  const raw = inner.Str;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  return null;
}

function extractConfiguredRageStacks(
  configPayload: Readonly<Record<string, unknown>> | undefined,
): number {
  if (configPayload === undefined) {
    return 0;
  }
  const checkRecord = (rec: Readonly<Record<string, unknown>>): number => {
    const val = rec.multiplierRage;
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return val;
    }
    return 0;
  };
  const fromVars = checkRecord(readRecord(configPayload, "vars"));
  if (fromVars > 0) {
    return fromVars;
  }
  const fromInputs = checkRecord(readRecord(configPayload, "inputs"));
  if (fromInputs > 0) {
    return fromInputs;
  }
  for (const sec of readRecordArray(configPayload, "sections")) {
    for (const item of readRecordArray(sec, "items")) {
      if (readStringOr(item, "var").trim() === "multiplierRage") {
        const val = readFiniteNumber(item, "value", 0);
        if (val > 0) {
          return val;
        }
      }
    }
  }
  return 0;
}

function scanSkillRageSources(
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  mainSocketGroup: number,
  conflicts: DarknessRageConflictEntry[],
  bridges: DarknessRageConflictEntry[],
  seen: Set<string>,
): void {
  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupIndex = gi + 1;
    const groupLabel = readStringOr(grp, "label") || `Group #${groupIndex}`;
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const gemName = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const gemId = readStringOr(gem, "gemId").trim();
      const kind = classifySupportEmotionConflict({ name: gemName, skillId, gemId });
      if (kind === null) {
        continue;
      }
      const displayName = gemName || skillId || gemId;
      const dedupKey = `skill:${groupIndex}:${kind}:${displayName.toLowerCase()}`;
      if (seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      if (kind === "darkness_to_rage_bridge") {
        bridges.push({
          kind: "bridge_support",
          severity: "info",
          code: "darkness_inner_rage_bridge",
          source: `Group #${groupIndex} (${groupLabel}) / ${displayName}`,
          detail: "Converts consumed Darkness into Rage (100%)",
          message: `技能组 #${groupIndex}（${groupLabel}）中的 \`${displayName}\` 为刻意的 Darkness->Rage 桥接辅助（消耗黑暗时按 100% 转化为怒火），属资源置换而非误配冲突。`,
        });
      } else {
        const isMain = groupIndex === mainSocketGroup;
        conflicts.push({
          kind: "support",
          severity: isMain ? "critical" : "warning",
          code: "darkness_rage_support_conflict",
          source: `Group #${groupIndex} (${groupLabel}) / ${displayName}`,
          detail: `Rage-gaining support \`${displayName}\``,
          message: `技能组 #${groupIndex}（${groupLabel}）挂载产怒火辅助 \`${displayName}\`，与 1.0 黑暗（Darkness）情绪池互斥：获得怒火会等量扣除黑暗并可能提前打断 \`Eclipse\`（PoB2 未建模该冲突）。`,
        });
      }
    }
  }
}

function buildStrGatedEntry(params: {
  readonly slotName: string;
  readonly itemName: string;
  readonly line: string;
  readonly requiredStr: number;
  readonly currentStr: number | null;
}): DarknessRageConflictEntry {
  const { slotName, itemName, line, requiredStr, currentStr } = params;
  if (currentStr !== null && currentStr >= requiredStr) {
    return {
      kind: "gated_item_active",
      severity: "warning",
      code: "darkness_rage_gated_item_active",
      source: `${slotName} (${itemName})`,
      detail: line,
      slot: slotName,
      requiredStr,
      currentStr,
      message: `槽位 ${slotName}（${itemName}）的产怒火词缀已满足力量门控（当前 Str=${currentStr} >= ${requiredStr}）：\`${line}\`，触发怒火将扣除黑暗并干扰 \`Eclipse\`（PoB2 未建模）。`,
    };
  }
  const strNote =
    currentStr !== null
      ? `当前 Str=${currentStr} < ${requiredStr}，目前处于休眠状态不会触发`
      : `未能读取当前力量值，请核对是否低于 ${requiredStr} 力量阈值`;
  return {
    kind: "gated_item_dormant",
    severity: "advisory",
    code: "darkness_rage_gated_item_dormant",
    source: `${slotName} (${itemName})`,
    detail: line,
    slot: slotName,
    requiredStr,
    ...(currentStr !== null ? { currentStr } : {}),
    message: `槽位 ${slotName}（${itemName}）含条件产怒火词缀（\`${line}\`），${strNote}；后续配装/天赋切勿将力量堆至 ${requiredStr}+ 以免激活怒火挤掉黑暗。`,
  };
}

function scanItemRageSources(
  activeItems: readonly EquippedItemDetail[],
  currentStr: number | null,
  conflicts: DarknessRageConflictEntry[],
  seen: Set<string>,
): void {
  for (const item of activeItems) {
    let matchedExplicitMod = false;
    for (const line of normalizeWrappedModLines(item.rawText)) {
      const match = matchPlayerRageGainMod(line);
      if (match === null) {
        continue;
      }
      matchedExplicitMod = true;
      const dedupKey = `item:${item.slotName.toLowerCase()}:${match.line.toLowerCase()}`;
      if (seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      if (match.requiredStr !== undefined) {
        conflicts.push(
          buildStrGatedEntry({
            slotName: item.slotName,
            itemName: item.itemName,
            line: match.line,
            requiredStr: match.requiredStr,
            currentStr,
          }),
        );
      } else {
        conflicts.push({
          kind: "item",
          severity: "warning",
          code: "darkness_rage_item_conflict",
          source: `${item.slotName} (${item.itemName})`,
          detail: match.line,
          slot: item.slotName,
          message: `槽位 ${item.slotName}（${item.itemName}）含产怒火词缀 \`${match.line}\`，与 1.0 黑暗（Darkness）情绪池互斥：获得怒火会等量抵消黑暗（PoB2 未建模）。`,
        });
      }
    }

    if (!matchedExplicitMod) {
      const known = classifyKnownRageUnique(`${item.itemName} ${item.nameZh ?? ""}`);
      if (known?.defaultRequiredStr !== undefined) {
        const dedupKey = `known_unique:${item.slotName.toLowerCase()}:${known.name.toLowerCase()}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          conflicts.push(
            buildStrGatedEntry({
              slotName: item.slotName,
              itemName: item.itemName,
              line: `${known.name} 1.0 Life Flask Rage trigger (requires >= ${known.defaultRequiredStr} Strength)`,
              requiredStr: known.defaultRequiredStr,
              currentStr,
            }),
          );
        }
      }
    }
  }
}

function scanPassiveRageSources(
  passives: readonly DarknessPassiveTextInput[],
  conflicts: DarknessRageConflictEntry[],
  seen: Set<string>,
): void {
  for (const node of passives) {
    const label = node.name ?? (node.id !== undefined ? `Node #${node.id}` : "Passive");
    for (const stat of node.stats ?? []) {
      const match = matchPlayerRageGainMod(stat);
      if (match === null) {
        continue;
      }
      const dedupKey = `passive:${label.toLowerCase()}:${match.line.toLowerCase()}`;
      if (seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      conflicts.push({
        kind: "passive",
        severity: "warning",
        code: "darkness_rage_passive_conflict",
        source: label,
        detail: match.line,
        message: `已点天赋 \`${label}\` 含产怒火词缀 \`${match.line}\`，与 1.0 黑暗（Darkness）情绪池互斥：获得怒火会等量抵消黑暗（PoB2 未建模）。`,
      });
    }
  }
}

/**
 * Audit a PoE2 1.0 build for Darkness vs Rage emotion-resource conflicts.
 * Returns `null` with zero allocations when the build has no active 1.0 Darkness signals.
 */
export function auditDarknessRageConflict(
  ctx: DarknessRageAuditContext,
): DarknessRageAuditResult | null {
  const activeItems = selectActivePlayerItems(ctx.equippedItems);
  const passiveTexts = extractAllocatedPassiveTexts(ctx.treePayload, ctx.probe);
  const itemInputs: DarknessItemInput[] = activeItems.map((it) => ({
    slotName: it.slotName,
    itemName: it.itemName,
    ...(it.nameZh !== undefined ? { nameZh: it.nameZh } : {}),
    rawText: it.rawText,
  }));

  const darkness = detectDarknessBuildState({
    allocatedNodeIds: extractAllocatedNodeIds(ctx.treePayload),
    allocatedNodeTexts: passiveTexts,
    enabledSkills: extractEnabledSkills(ctx.skillGroups),
    equippedItems: itemInputs,
  });

  if (!darkness.active) {
    return null;
  }

  const currentStr = extractCurrentStr(ctx.statsPayload);
  const conflicts: DarknessRageConflictEntry[] = [];
  const bridges: DarknessRageConflictEntry[] = [];
  const seen = new Set<string>();

  scanSkillRageSources(ctx.skillGroups, ctx.mainSocketGroup ?? 1, conflicts, bridges, seen);
  scanItemRageSources(activeItems, currentStr, conflicts, seen);
  scanPassiveRageSources(passiveTexts, conflicts, seen);

  const cfgRage = extractConfiguredRageStacks(ctx.configPayload);
  if (cfgRage > 0) {
    conflicts.push({
      kind: "config",
      severity: "advisory",
      code: "darkness_rage_config_conflict",
      source: "Configuration (multiplierRage)",
      detail: `multiplierRage=${cfgRage}`,
      message: `PoB2 Configuration 勾选了 \`multiplierRage=${cfgRage}\`，但当前构筑已激活 1.0 黑暗（Darkness）；二者情绪池互斥且 PoB2 未建模，面板怒火增伤可能虚高。`,
    });
  }

  const hasActiveConflict = conflicts.some(
    (entry) => entry.severity === "critical" || entry.severity === "warning",
  );

  return {
    active: true,
    signals: darkness.signals,
    currentStr,
    conflicts,
    bridges,
    hasActiveConflict,
  };
}

/** Convert `DarknessRageAuditResult` conflicts & bridges into standard `DiagnoseFinding[]`. */
export function buildDarknessRageAuditFindings(
  audit: DarknessRageAuditResult | null | undefined,
): DiagnoseFinding[] {
  if (audit === null || audit === undefined) {
    return [];
  }
  const findings: DiagnoseFinding[] = [];
  for (const entry of [...audit.conflicts, ...audit.bridges]) {
    findings.push({
      category: "darkness_rage_conflict",
      severity: entry.severity,
      code: entry.code,
      message: entry.message,
      details: {
        kind: entry.kind,
        source: entry.source,
        detail: entry.detail,
        ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
        ...(entry.requiredStr !== undefined ? { requiredStr: entry.requiredStr } : {}),
        ...(entry.currentStr !== undefined ? { currentStr: entry.currentStr } : {}),
      },
    });
  }
  return findings;
}

/** Run `auditDarknessRageConflict`, append findings when present, and return result or `null`. */
export function runAndAppendDarknessRageAudit(
  findings: DiagnoseFinding[],
  ctx: DarknessRageAuditContext,
): DarknessRageAuditResult | null {
  const audit = auditDarknessRageConflict(ctx);
  if (audit !== null) {
    findings.push(...buildDarknessRageAuditFindings(audit));
  }
  return audit;
}
