// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Pale Sovereign's Demand (苍白王谕) Affinity slot-tag audit & build conflict detector.
 * Zero-overhead fast path: returns `null` immediately when no Pale Sovereign / Affinity jewel is equipped.
 */

import { foldHan, isRecord, readBooleanOr, readStringOr } from "@pob4agents/core";
import type { CraftDataStore } from "@pob4agents/craft";
import {
  type AffinityCatalogIndex,
  isPaleSovereignItem,
  looksLikeAffinityGrantLine,
} from "@pob4agents/game-data";
import { loadAffinityCatalog } from "@pob4agents/game-store";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type {
  AffinityAuditResult,
  AffinityConflictAlert,
  AffinityEvaluatedEntry,
  AffinityMatchedSlot,
  DiagnoseFinding,
  EnemyEleResistsContext,
} from "@pob4agents/schema";
import { loadCraftEngineFromDir } from "../ssot_loaders.js";
import { readRecord, readRecordArray } from "../worker_adapter.js";
import {
  collectUnparsedAffinityNamesFromProbeItems,
  computeAffinityEngineSettlement,
  parseAffinityEngineStatusMap,
} from "./affinity_red_text.js";
import {
  AFFINITY_ELIGIBLE_SLOTS,
  buildEquippedTagSlotIndex,
  extractItemModifierLines,
  selectActiveAffinityEquippedItems,
} from "./affinity_tags.js";
import type { EquippedItemDetail } from "./flask_synergy.js";

export { AFFINITY_ELIGIBLE_SLOTS };

const JEWEL_SLOT_RE = /^jewel\b/i;
const PRIMAL_HUNGER_NODE_ID = 37484;

export interface AffinityAuditBuildContext {
  readonly equippedItems: readonly EquippedItemDetail[];
  readonly skillGroups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly treePayload?: Readonly<Record<string, unknown>> | undefined;
  readonly probe?: Readonly<Record<string, unknown>> | undefined;
  readonly redTextProbe?: Readonly<Record<string, unknown>> | undefined;
  readonly enemyEleResists?: EnemyEleResistsContext | null | undefined;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
  readonly craftStore?: CraftDataStore | undefined;
  readonly assetsDir?: string | undefined;
}

interface BuildConflictSignals {
  readonly hasRakiatasFlow: boolean;
  readonly rakiataSources: readonly string[];
  readonly hasOriginalSin: boolean;
  readonly hasPrimalHunger: boolean;
  readonly hasChaosInoculation: boolean;
}

function collectBuildConflictSignals(ctx: AffinityAuditBuildContext): BuildConflictSignals {
  const rakiataSources: string[] = [];
  let hasRakiatasFlow = (ctx.enemyEleResists?.hitsInvertEleResChance ?? 0) > 0;
  for (let gi = 0; gi < (ctx.skillGroups?.length ?? 0); gi += 1) {
    const grp = ctx.skillGroups?.[gi];
    if (grp === undefined || grp.enabled === false) continue;
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) continue;
      const name = readStringOr(gem, "nameSpec") || readStringOr(gem, "name");
      const skillId = readStringOr(gem, "skillId");
      const folded = foldHan(`${name} ${skillId}`).toLowerCase();
      if (folded.includes("rakiata") || folded.includes("拉其塔") || folded.includes("莱基亚塔")) {
        hasRakiatasFlow = true;
        rakiataSources.push(name || skillId || `Group #${gi + 1}`);
      }
    }
  }

  let hasOriginalSin = false;
  let hasPrimalHunger = false;
  let hasChaosInoculation = false;

  for (const item of ctx.equippedItems) {
    if (item.inactive === true || item.shown === false) {
      continue;
    }
    const titleFolded = foldHan(`${item.itemName} ${item.nameZh ?? ""}`).toLowerCase();
    const rawLow = item.rawText.toLowerCase();
    if (
      titleFolded.includes("original sin") ||
      titleFolded.includes("原初之罪") ||
      titleFolded.includes("原罪") ||
      rawLow.includes("100% of elemental damage converted to chaos damage")
    ) {
      hasOriginalSin = true;
    }
    if (
      rawLow.includes("no rage effect") ||
      (rawLow.includes("primal hunger") && !rawLow.includes("passives in radius of primal hunger"))
    ) {
      hasPrimalHunger = true;
    }
    if (rawLow.includes("maximum life becomes 1")) {
      hasChaosInoculation = true;
    }
  }

  if (ctx.treePayload !== undefined) {
    const alloc = ctx.treePayload.allocatedNodes;
    if (Array.isArray(alloc)) {
      for (const n of alloc) {
        if (typeof n === "number" && Math.trunc(n) === PRIMAL_HUNGER_NODE_ID) {
          hasPrimalHunger = true;
        }
      }
    }
    for (const node of readRecordArray(ctx.treePayload, "nodes")) {
      if (node.allocated === false) continue;
      const nm = foldHan(readStringOr(node, "name") || readStringOr(node, "dn")).toLowerCase();
      if (nm === "primal hunger" || nm === "原始饥渴") hasPrimalHunger = true;
      if (nm === "chaos inoculation" || nm === "异灵之体") hasChaosInoculation = true;
    }
    const keystones = ctx.treePayload.keystones;
    if (Array.isArray(keystones)) {
      for (const k of keystones) {
        const nm = foldHan(
          typeof k === "string" ? k : isRecord(k) ? readStringOr(k, "name") : "",
        ).toLowerCase();
        if (nm === "primal hunger" || nm === "原始饥渴") hasPrimalHunger = true;
        if (nm === "chaos inoculation" || nm === "异灵之体") hasChaosInoculation = true;
      }
    }
  }

  if (ctx.probe !== undefined) {
    const esCi = readRecord(ctx.probe, "esChaosCi");
    if (readBooleanOr(esCi, "isCI", false)) {
      hasChaosInoculation = true;
    }
  }

  return {
    hasRakiatasFlow,
    rakiataSources,
    hasOriginalSin,
    hasPrimalHunger,
    hasChaosInoculation,
  };
}

function evaluateAffinityConflicts(
  evaluated: readonly AffinityEvaluatedEntry[],
  catalogIndex: AffinityCatalogIndex,
  signals: BuildConflictSignals,
  enemyEleResists?: EnemyEleResistsContext | null | undefined,
): AffinityConflictAlert[] {
  const alerts: AffinityConflictAlert[] = [];
  for (const item of evaluated) {
    const entry = catalogIndex.lookupByStatId(item.statId);
    if (entry === null || item.unlockedThreshold <= 0) continue;
    const flags = new Set(entry.conflictFlags);
    const thr = item.unlockedThreshold;

    if (thr >= 5 && enemyEleResists !== undefined && enemyEleResists !== null) {
      const penElem = flags.has("ignore_fire_res_at_5")
        ? { el: "Fire" as const, code: "affinity_penetration_wasted_ignore_fire_res", name: "火焰" }
        : flags.has("ignore_cold_res_at_5")
          ? {
              el: "Cold" as const,
              code: "affinity_penetration_wasted_ignore_cold_res",
              name: "冰霜",
            }
          : flags.has("ignore_lightning_res_at_5")
            ? {
                el: "Lightning" as const,
                code: "affinity_penetration_wasted_ignore_lightning_res",
                name: "闪电",
              }
            : null;
      if (penElem !== null) {
        const penVal = enemyEleResists.elements[penElem.el].penetration;
        if (penVal > 0) {
          alerts.push({
            code: penElem.code,
            severity: "warning",
            affinityStatId: item.statId,
            affinityNameEn: item.nameEn,
            activeThreshold: 5,
            conflictingMechanic: `${penVal}% ${penElem.el} Penetration`,
            message: `\`${item.nameEn}\` 已解锁 5 档（无视敌人${penElem.name}抗性），击中时敌人该抗性视作 0%，导致当前构筑的 ${penVal}% ${penElem.name}穿透（含元素穿透）收益归零，建议改换非穿透词条或辅助。`,
          });
        }
      }
    }

    if (signals.hasRakiatasFlow && thr >= 5) {
      const elem = flags.has("ignore_fire_res_at_5")
        ? { code: "affinity_rakiata_ignore_fire_res", name: "火焰抗性 (Fire)" }
        : flags.has("ignore_cold_res_at_5")
          ? { code: "affinity_rakiata_ignore_cold_res", name: "冰霜抗性 (Cold)" }
          : flags.has("ignore_lightning_res_at_5")
            ? { code: "affinity_rakiata_ignore_lightning_res", name: "闪电抗性 (Lightning)" }
            : null;
      if (elem !== null) {
        const srcNote =
          signals.rakiataSources.length > 0 ? signals.rakiataSources.join(", ") : "Rakiata's Flow";
        alerts.push({
          code: elem.code,
          severity: "critical",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: 5,
          conflictingMechanic: srcNote,
          message: `\`${item.nameEn}\` 已解锁 5 档（无视敌人${elem.name}），与 \`${srcNote}\`（反转敌人元素抗性）互斥：无视抗性会将目标抗性视为 0%，导致抗性反转收益归零。`,
        });
      }
    }

    if (signals.hasOriginalSin) {
      if (
        thr >= 5 &&
        (flags.has("ignore_fire_res_at_5") ||
          flags.has("ignore_cold_res_at_5") ||
          flags.has("ignore_lightning_res_at_5"))
      ) {
        alerts.push({
          code: "affinity_original_sin_ignore_ele_res",
          severity: "warning",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: 5,
          conflictingMechanic: "Original Sin",
          message: `\`${item.nameEn}\` 已解锁 5 档无视元素抗性，但已装备 \`Original Sin\`（100% 元素伤害转化为混沌伤害），转化后的击中结算目标混沌抗性，无视元素抗性失效。`,
        });
      }
      if (thr >= 5 && flags.has("ignite_fire_res_reduction_at_5")) {
        alerts.push({
          code: "affinity_original_sin_fire_res_debuff",
          severity: "advisory",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: 5,
          conflictingMechanic: "Original Sin",
          message: `\`${item.nameEn}\` 5 档提供的敌人 -5% 火焰抗性在 \`Original Sin\`（全部元素转混沌）下对主击中混沌伤害无效。`,
        });
      }
    }

    if (signals.hasPrimalHunger && thr >= 1 && flags.has("rage_generation_at_1")) {
      alerts.push({
        code: "affinity_primal_hunger_no_rage_effect",
        severity: "warning",
        affinityStatId: item.statId,
        affinityNameEn: item.nameEn,
        activeThreshold: 1,
        conflictingMechanic: "Primal Hunger",
        message: `\`${item.nameEn}\` 提供盛怒获取/上限，但已点取核心天赋 \`Primal Hunger\`（原始饥渴：\`No Rage effect\`），移除了盛怒自带的攻击伤害加成；该亲和仅对消耗盛怒技能或 5 档满怒技能速度生效。`,
      });
    }

    if (signals.hasChaosInoculation) {
      if (thr >= 1 && flags.has("spell_life_cost_at_1")) {
        alerts.push({
          code: "affinity_ci_spell_life_cost",
          severity: "critical",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: 1,
          conflictingMechanic: "Chaos Inoculation",
          message: `\`${item.nameEn}\` 1 档将 25% 法术魔力消耗转化为生命消耗，与 \`Chaos Inoculation\`（异灵之体，生命上限固定为 1）严重冲突，可能导致无法施法。`,
        });
      }
      if (thr >= 1 && flags.has("life_scaling_at_1")) {
        alerts.push({
          code: "affinity_ci_life_scaling_wasted",
          severity: "warning",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: 1,
          conflictingMechanic: "Chaos Inoculation",
          message: `\`${item.nameEn}\` 提供的生命上限/回复/偷取加成在 \`Chaos Inoculation\`（生命固定为 1）下无效。`,
        });
      }
      if (
        (thr >= 5 && flags.has("low_life_trigger_at_5")) ||
        (thr >= 6 && flags.has("low_life_trigger_at_6"))
      ) {
        alerts.push({
          code: "affinity_ci_low_life_unreachable",
          severity: "warning",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: flags.has("low_life_trigger_at_5") ? 5 : 6,
          conflictingMechanic: "Chaos Inoculation",
          message: `\`${item.nameEn}\` 的低血触发档位在 \`Chaos Inoculation\`（1/1 满血状态）下永远无法触发。`,
        });
      }
      if (
        (thr >= 1 && flags.has("chaos_res_scaling_at_1")) ||
        (thr >= 2 && flags.has("chaos_res_scaling_at_2"))
      ) {
        alerts.push({
          code: "affinity_ci_chaos_res_dead",
          severity: "advisory",
          affinityStatId: item.statId,
          affinityNameEn: item.nameEn,
          activeThreshold: flags.has("chaos_res_scaling_at_1") ? 1 : 2,
          conflictingMechanic: "Chaos Inoculation",
          message: `\`${item.nameEn}\` 提供的混沌抗性/混沌抗性上限在 \`Chaos Inoculation\`（免疫混沌伤害）下为无效词条。`,
        });
      }
    }
  }
  return alerts;
}

/**
 * Audit Pale Sovereign's Demand (`苍白王谕`) Affinities against all eligible equipped items and
 * active build mechanics. Returns `null` with zero extra work if no Pale Sovereign jewel is equipped.
 */
export function auditBuildAffinities(ctx: AffinityAuditBuildContext): AffinityAuditResult | null {
  const paleJewels = ctx.equippedItems.filter((item) => {
    if (item.inactive === true || item.shown === false) {
      return false;
    }
    if (isPaleSovereignItem(item.rawText, item.itemName, item.nameZh)) {
      return true;
    }
    if (JEWEL_SLOT_RE.test(item.slotName.trim())) {
      return item.rawText.split(/\r?\n/).some((line) => looksLikeAffinityGrantLine(line));
    }
    return false;
  });

  if (paleJewels.length === 0) {
    return null;
  }

  let catalogIndex: AffinityCatalogIndex;
  try {
    catalogIndex = ctx.affinityCatalog ?? loadAffinityCatalog({ assetsDir: ctx.assetsDir });
  } catch {
    return null;
  }

  const eligibleItems = selectActiveAffinityEquippedItems(ctx.equippedItems);
  let craftStore = ctx.craftStore;
  if (craftStore === undefined) {
    try {
      const assets = locatePoe2Assets({ assetsDir: ctx.assetsDir });
      craftStore = loadCraftEngineFromDir(assets.dataDir).store;
    } catch {
      craftStore = undefined;
    }
  }
  const matchesByTag = buildEquippedTagSlotIndex(eligibleItems, craftStore);

  const statusMap = parseAffinityEngineStatusMap(ctx.redTextProbe);
  const unparsedAffinityNames = collectUnparsedAffinityNamesFromProbeItems(ctx.redTextProbe);
  const affinities: AffinityEvaluatedEntry[] = [];
  const unresolvedAffinityLines: string[] = [];
  const seenSourceStat = new Set<string>();

  for (const jewel of paleJewels) {
    for (const line of extractItemModifierLines(jewel.rawText)) {
      const entry = catalogIndex.lookupByText(line);
      if (entry === null) {
        if (looksLikeAffinityGrantLine(line)) {
          unresolvedAffinityLines.push(line);
        }
        continue;
      }
      const dedupKey = `${jewel.slotName}|${entry.statId}`;
      if (seenSourceStat.has(dedupKey)) continue;
      seenSourceStat.add(dedupKey);

      const matchedSlotMap = new Map<string, AffinityMatchedSlot>();
      for (const reqTag of entry.requiredTags) {
        const tagMatches = matchesByTag.get(reqTag);
        if (tagMatches === undefined) continue;
        for (const [slotName, match] of tagMatches) {
          if (!matchedSlotMap.has(slotName)) {
            matchedSlotMap.set(slotName, match);
          }
        }
      }

      const matchedSlots = [...matchedSlotMap.values()];
      const matchedSlotCount = matchedSlots.length;
      const sortedThresholds = [...entry.thresholds].sort((a, b) => a.minItems - b.minItems);
      const maxThreshold = sortedThresholds[sortedThresholds.length - 1]?.minItems ?? 1;
      const unlockedEffects = sortedThresholds.filter((t) => matchedSlotCount >= t.minItems);
      const unlockedThreshold = unlockedEffects[unlockedEffects.length - 1]?.minItems ?? 0;
      const nextEffect = sortedThresholds.find((t) => t.minItems > matchedSlotCount) ?? null;
      const nextThreshold = nextEffect?.minItems ?? null;
      const missingForNext =
        nextThreshold !== null ? Math.max(0, nextThreshold - matchedSlotCount) : 0;

      const engineSettlement = computeAffinityEngineSettlement(
        { nameEn: entry.nameEn, unlockedEffects },
        statusMap,
        unparsedAffinityNames,
      );

      affinities.push({
        sourceSlot: jewel.slotName,
        sourceItemName: jewel.itemName,
        statId: entry.statId,
        tier: entry.tier,
        key: entry.key,
        nameEn: entry.nameEn,
        nameCn: entry.nameCn,
        requiredTags: [...entry.requiredTags],
        matchedSlotCount,
        matchedSlots,
        unlockedThreshold,
        maxThreshold,
        nextThreshold,
        missingForNext,
        unlockedEffects,
        nextEffect,
        ...(engineSettlement !== undefined ? { engineSettlement } : {}),
      });
    }
  }

  const signals = collectBuildConflictSignals(ctx);
  const conflicts = evaluateAffinityConflicts(
    affinities,
    catalogIndex,
    signals,
    ctx.enemyEleResists,
  );

  return {
    hasPaleSovereign: true,
    jewelSlots: paleJewels.map((j) => j.slotName),
    eligibleSlotCount: eligibleItems.length,
    eligibleSlots: eligibleItems.map((i) => i.slotName),
    affinities,
    conflicts,
    unresolvedAffinityLines,
  };
}

/** Convert affinity audit conflicts and unreached-cap hints into standard `DiagnoseFinding[]`. */
export function buildAffinityAuditFindings(
  audit: AffinityAuditResult | null | undefined,
): DiagnoseFinding[] {
  if (audit === null || audit === undefined || !audit.hasPaleSovereign) {
    return [];
  }
  const findings: DiagnoseFinding[] = [];
  for (const conflict of audit.conflicts) {
    findings.push({
      category: "affinity_conflict",
      severity: conflict.severity,
      code: conflict.code,
      message: conflict.message,
      details: {
        affinityStatId: conflict.affinityStatId,
        affinityNameEn: conflict.affinityNameEn,
        activeThreshold: conflict.activeThreshold,
        conflictingMechanic: conflict.conflictingMechanic,
      },
    });
  }
  for (const aff of audit.affinities) {
    if (aff.nextThreshold !== null && aff.missingForNext > 0) {
      findings.push({
        category: "affinity_threshold_gap",
        severity: "advisory",
        code: `affinity_gap_${aff.key}`,
        message: `\`${aff.nameEn}\`（Tag: ${aff.requiredTags.join("/")}）当前命中 ${aff.matchedSlotCount} 件装备（已解锁 ${aff.unlockedThreshold}/${aff.maxThreshold} 档），距下一档（${aff.nextThreshold} 件：${aff.nextEffect?.effectCn ?? aff.nextEffect?.effectEn ?? ""}）还差 ${aff.missingForNext} 件。`,
        details: {
          statId: aff.statId,
          tier: aff.tier,
          requiredTags: aff.requiredTags,
          matchedSlotCount: aff.matchedSlotCount,
          unlockedThreshold: aff.unlockedThreshold,
          maxThreshold: aff.maxThreshold,
          nextThreshold: aff.nextThreshold,
          missingForNext: aff.missingForNext,
        },
      });
    }
  }
  return findings;
}

/** Run `auditBuildAffinities`, append any findings, and return the audit result (or `null`). */
export function runAndAppendAffinityAudit(
  findings: DiagnoseFinding[],
  ctx: AffinityAuditBuildContext,
): AffinityAuditResult | null {
  const audit = auditBuildAffinities(ctx);
  if (audit !== null) {
    findings.push(...buildAffinityAuditFindings(audit));
  }
  return audit;
}
