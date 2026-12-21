// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Darkness vs Rage emotion-resource conflict auditor.
 * Zero-overhead fast path: returns `null` immediately on all non-Darkness builds
 * (including legacy Nightguard / `Embrace the Night` #14793 builds).
 */

import { isRecord, readStringOr } from "@pob4agents/core";
import {
  classifyActiveSkillEmotionConflict,
  classifyKnownRageUnique,
  classifySupportEmotionConflict,
  type DarknessItemInput,
  detectDarknessBuildState,
  extractAllocatedNodeIdsFromTree,
  extractAllocatedPassiveTextsFromTree,
  extractDarknessSkillsFromGroups,
  isToggleableActiveItemSlot,
  matchPlayerRageGainMod,
  normalizeWrappedModLines,
} from "@pob4agents/game-data";
import { getGameDataStore, resolvePassiveNodesByIds } from "@pob4agents/game-store";
import type {
  DarknessRageAuditResult,
  DarknessRageConflictEntry,
  DiagnoseFinding,
} from "@pob4agents/schema";
import { readFiniteNumber, readRecord, readRecordArray } from "../worker_adapter.js";
import type { EquippedItemDetail } from "./flask_synergy.js";

export interface DarknessRageAuditContext {
  readonly equippedItems: readonly EquippedItemDetail[];
  readonly skillGroups: readonly Readonly<Record<string, unknown>>[];
  readonly mainSocketGroup?: number | undefined;
  readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly statsPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly configPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly probe?: Readonly<Record<string, unknown>> | undefined;
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
}

function selectActivePlayerItems(
  equippedItems: readonly EquippedItemDetail[],
): readonly EquippedItemDetail[] {
  return equippedItems.filter(
    (item) =>
      item.inactive !== true &&
      item.shown !== false &&
      !(isToggleableActiveItemSlot(item.slotName) && item.active === false),
  );
}

function resolveAuditPassiveTexts(
  allocatedNodeIds: readonly number[],
  ctx: DarknessRageAuditContext,
): ReturnType<typeof extractAllocatedPassiveTextsFromTree> {
  const inlineTexts = extractAllocatedPassiveTextsFromTree(ctx.treePayload, ctx.probe);
  if (allocatedNodeIds.length === 0) {
    return inlineTexts;
  }
  const seenIds = new Set<number>();
  for (const node of inlineTexts) {
    if (node.id !== undefined && node.id > 0) {
      seenIds.add(node.id);
    }
  }
  const missingIds = allocatedNodeIds.filter((id) => !seenIds.has(id));
  if (missingIds.length === 0) {
    return inlineTexts;
  }
  try {
    const store = getGameDataStore({ engineDir: ctx.engineDir, assetsDir: ctx.assetsDir });
    const resolved = resolvePassiveNodesByIds(store, missingIds);
    if (resolved.length === 0) {
      return inlineTexts;
    }
    return [...inlineTexts, ...resolved];
  } catch {
    return inlineTexts;
  }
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
      const isSupport = gem.support === true;
      const isMain = groupIndex === mainSocketGroup;

      if (!isSupport) {
        const activeSkill = classifyActiveSkillEmotionConflict({
          name: gemName,
          skillId,
          gemId,
          isSupport: false,
        });
        if (activeSkill !== null) {
          const displayName = gemName || activeSkill.canonicalName;
          const dedupKey = `active_skill:${groupIndex}:${activeSkill.canonicalName.toLowerCase()}`;
          if (!seen.has(dedupKey)) {
            seen.add(dedupKey);
            conflicts.push({
              kind: "skill",
              severity: isMain ? "critical" : "warning",
              code: "darkness_rage_skill_conflict",
              source: `Group #${groupIndex} (${groupLabel}) / ${displayName}`,
              detail: `${activeSkill.canonicalName}: ${activeSkill.detail}`,
              message: `技能组 #${groupIndex}（${groupLabel}）启用产怒火主动/持续技能 \`${displayName}\`（${activeSkill.detail}），与 1.0 黑暗（Darkness）情绪池互斥：获得怒火会等量扣除黑暗并打断 \`Eclipse\`（PoB2 未建模该冲突）。`,
            });
          }
          continue;
        }
      }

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
      if (known !== null) {
        const dedupKey = `known_unique:${item.slotName.toLowerCase()}:${known.name.toLowerCase()}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          if (known.defaultRequiredStr !== undefined) {
            conflicts.push(
              buildStrGatedEntry({
                slotName: item.slotName,
                itemName: item.itemName,
                line: `${known.name} 1.0 Life Flask Rage trigger (requires >= ${known.defaultRequiredStr} Strength)`,
                requiredStr: known.defaultRequiredStr,
                currentStr,
              }),
            );
          } else {
            const detail = `${known.name} grants Rage (mutually exclusive with PoE2 1.0 Darkness)`;
            conflicts.push({
              kind: "item",
              severity: "warning",
              code: "darkness_rage_item_conflict",
              source: `${item.slotName} (${item.itemName})`,
              detail,
              slot: item.slotName,
              message: `槽位 ${item.slotName}（${item.itemName}）为已知产怒火暗金（${known.name}），与 1.0 黑暗（Darkness）情绪池互斥：获得怒火会等量抵消黑暗（PoB2 未建模）。`,
            });
          }
        }
      }
    }
  }
}

function scanPassiveRageSources(
  passives: ReturnType<typeof extractAllocatedPassiveTextsFromTree>,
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
  const allocatedNodeIds = extractAllocatedNodeIdsFromTree(ctx.treePayload);
  const passiveTexts = resolveAuditPassiveTexts(allocatedNodeIds, ctx);
  const itemInputs: DarknessItemInput[] = activeItems.map((it) => ({
    slotName: it.slotName,
    itemName: it.itemName,
    ...(it.nameZh !== undefined ? { nameZh: it.nameZh } : {}),
    rawText: it.rawText,
  }));

  const darkness = detectDarknessBuildState({
    allocatedNodeIds,
    allocatedNodeTexts: passiveTexts,
    enabledSkills: extractDarknessSkillsFromGroups(ctx.skillGroups),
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
